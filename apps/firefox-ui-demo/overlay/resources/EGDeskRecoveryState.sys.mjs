import { CARD_KIND_LABELS as SHARED_CARD_KIND_LABELS } from './EGDeskDockLayout.sys.mjs';
import { recoverDeskSnapshot, remapMemberReferences } from './EGDeskSurfaceState.sys.mjs';

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const cloneJson = value => (value == null ? value : JSON.parse(JSON.stringify(value)));

export const DESK_COMPACT_VERSION = 1;

export function isCompactedDeskSnapshot(snapshot) {
  return isPlainObject(snapshot) && Object.hasOwn(snapshot, '_deskCompact');
}

export function reconstructCompactedMemberRecord(live, projection, member, inverseIdMap = null) {
  const rebuilt = cloneJson(live);
  rebuilt.id = member.sourceId;
  if (isPlainObject(rebuilt.geometry)) {
    const ox = Number.isFinite(projection?.offset?.x) ? projection.offset.x : 0;
    const oy = Number.isFinite(projection?.offset?.y) ? projection.offset.y : 0;
    if (Number.isFinite(rebuilt.geometry.x)) {
      const nx = rebuilt.geometry.x - ox;
      rebuilt.geometry.x = nx === 0 ? 0 : nx;
    }
    if (Number.isFinite(rebuilt.geometry.y)) {
      const ny = rebuilt.geometry.y - oy;
      rebuilt.geometry.y = ny === 0 ? 0 : ny;
    }
  }
  if (rebuilt.type === 'memo' && Object.hasOwn(rebuilt, 'runtimeState') && isPlainObject(projection?.idMap)) {
    const inverse = inverseIdMap || Object.fromEntries(Object.entries(projection.idMap).map(([src, view]) => [view, src]));
    rebuilt.runtimeState = remapMemberReferences(rebuilt.runtimeState, inverse);
  }
  return rebuilt;
}

export function hydrateCompactedDeskSnapshot(snapshot) {
  if (!isCompactedDeskSnapshot(snapshot)) return snapshot;
  const compact = snapshot._deskCompact;
  if (!isPlainObject(compact) || compact.v !== DESK_COMPACT_VERSION || !isPlainObject(compact.projections)) {
    return { unreadable: true, compactError: 'UNSUPPORTED_COMPACT_VERSION' };
  }
  for (const key of Object.keys(compact)) {
    if (key !== 'v' && key !== 'projections') {
      return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
    }
  }
  let hydrated;
  try { hydrated = cloneJson(snapshot); }
  catch { return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' }; }
  const compactEntries = Object.entries(compact.projections);
  const projections = hydrated.boardProjections?.projections;
  if (compactEntries.length > 0 && !isPlainObject(projections)) {
    return { unreadable: true, compactError: 'COMPACT_PROJECTION_MISSING' };
  }
  const liveCardsById = new Map();
  if (Array.isArray(hydrated.cards)) {
    for (const card of hydrated.cards) {
      if (isPlainObject(card) && typeof card.id === 'string') liveCardsById.set(card.id, card);
    }
  }
  const liveShapesById = new Map();
  if (Array.isArray(hydrated.shapes)) {
    for (const shape of hydrated.shapes) {
      if (isPlainObject(shape) && typeof shape.id === 'string') liveShapesById.set(shape.id, shape);
    }
  }
  // Pass 1: restore compacted members[].record entries (Tier 2a and Tier 2b-Lossless).
  for (const [projId, meta] of compactEntries) {
    if (!isPlainObject(meta)) return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
    for (const key of Object.keys(meta)) {
      if (key !== 'members' && key !== 'sourceCards' && key !== 'sourceShapes') {
        return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      }
    }
    const projection = Object.hasOwn(projections, projId) ? projections[projId] : null;
    if (!isPlainObject(projection) || !Array.isArray(projection.members)) {
      return { unreadable: true, compactError: 'COMPACT_PROJECTION_MISSING' };
    }
    if (!Object.hasOwn(meta, 'members')) continue;
    if (!isPlainObject(meta.members)) return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
    const inverseIdMap = isPlainObject(projection.idMap)
      ? Object.fromEntries(Object.entries(projection.idMap).map(([src, view]) => [view, src]))
      : null;
    for (const [idxStr, spec] of Object.entries(meta.members)) {
      if (!/^(0|[1-9]\d*)$/.test(idxStr)) return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      const member = projection.members[Number(idxStr)];
      const live = isPlainObject(member)
        ? (member.kind === 'shape' ? liveShapesById : liveCardsById).get(member.viewId)
        : null;
      if (!isPlainObject(member) || !isPlainObject(live)) {
        return { unreadable: true, compactError: 'COMPACT_LIVE_MISSING' };
      }
      const rebuilt = reconstructCompactedMemberRecord(live, projection, member, inverseIdMap);
      if (spec === 'live') {
        member.record = rebuilt;
      } else if (isPlainObject(spec) && Object.hasOwn(spec, 'g') && Object.keys(spec).length === 1 && (spec.g === null || isPlainObject(spec.g))) {
        rebuilt.geometry = cloneJson(spec.g);
        member.record = rebuilt;
      } else if (isPlainObject(spec) && spec.noGeo === true && Object.keys(spec).length === 1) {
        delete rebuilt.geometry;
        member.record = rebuilt;
      } else {
        return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      }
    }
  }
  // Pass 2: restore source.cards and source.shapes from hydrated members (Tier 1).
  for (const [projId, meta] of compactEntries) {
    const projection = Object.hasOwn(projections, projId) ? projections[projId] : null;
    if (Object.hasOwn(meta, 'sourceCards')) {
      if (meta.sourceCards !== 'members') return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      if (!isPlainObject(projection.source)) return { unreadable: true, compactError: 'COMPACT_PROJECTION_MISSING' };
      projection.source.cards = projection.members
        .filter(m => isPlainObject(m) && m.kind !== 'shape' && m.record?.type !== 'missing')
        .map(m => cloneJson(m.record));
    }
    if (Object.hasOwn(meta, 'sourceShapes')) {
      if (meta.sourceShapes !== 'members') return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      if (!isPlainObject(projection.source)) return { unreadable: true, compactError: 'COMPACT_PROJECTION_MISSING' };
      projection.source.shapes = projection.members
        .filter(m => isPlainObject(m) && m.kind === 'shape' && m.record?.type !== 'missing')
        .map(m => cloneJson(m.record));
    }
  }
  delete hydrated._deskCompact;
  return hydrated;
}

// The adapter stores exact preference strings. Backups are internal recovery
// records, not new Desks or Saved Boards; this module never deletes a record.
export function createDeskRecoveryStore({ read, write, listKeys, prefix = 'egdesk.deskRecovery.v1.', now = Date.now, makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` }) {
  const get = key => {
    if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
    try {
      const record = JSON.parse(read(key));
      return typeof record?.raw === 'string' ? { ...record, key } : null;
    } catch { return null; }
  };
  const list = () => listKeys(prefix).map(get).filter(Boolean).sort((a, b) => (Number.isFinite(b.savedAt) ? b.savedAt : 0) - (Number.isFinite(a.savedAt) ? a.savedAt : 0));
  const preserve = (raw, reason) => {
    if (typeof raw !== 'string') throw new Error('복구 원본을 읽지 못했습니다.');
    const existing = list().find(record => record.raw === raw);
    if (existing) return existing;
    const baseId = makeId();
    let key = `${prefix}${baseId}`;
    let attempt = 0;
    while (read(key) != null) {
      attempt += 1;
      const nextId = attempt < 8 ? makeId() : `${baseId}-${attempt}`;
      key = nextId === baseId ? `${prefix}${baseId}-${attempt}` : `${prefix}${nextId}`;
    }
    const record = { version: 1, raw, reason, savedAt: now() };
    write(key, JSON.stringify(record));
    const verified = get(key);
    if (!verified || verified.raw !== raw) throw new Error('복구 원본의 별도 저장을 확인하지 못했습니다.');
    return verified;
  };
  const recover = (raw, restore) => {
    let snapshot = null;
    try { snapshot = raw == null ? null : hydrateCompactedDeskSnapshot(JSON.parse(raw)); }
    catch { snapshot = { unreadable: true }; }
    const result = recoverDeskSnapshot(snapshot, restore);
    if (!result.protected) return { ...result, backupKey: null, recoveryProtected: false };
    try {
      const backup = preserve(raw, result.reason);
      return { ...result, backupKey: backup.key, recoveryProtected: false };
    } catch (error) {
      return { ...result, backupKey: null, recoveryProtected: true, reason: error.message };
    }
  };
  return { get, list, preserve, recover };
}

// Retry is additive: current entities win; only absent saved view IDs are added.
export function missingDeskRecoveryViews(snapshot, existingIds) {
  const present = new Set(existingIds);
  const pick = list => {
    const out = [];
    for (const record of Array.isArray(list) ? list : []) {
      if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id || present.has(record.id)) continue;
      present.add(record.id);
      out.push(record);
    }
    return out;
  };
  return {
    cards: pick(snapshot?.cards),
    shapes: pick(snapshot?.shapes),
  };
}

// ── RT-07 / CTX-01 / CTX-02: the local bridge's Desk store ──
// The screen keeps writing its preference values on every save (the offline
// fallback) and, while the bridge reports a ready Desk store, also saves there:
// Desk saves become recovery generations, Board saves become Board versions.
// Nothing in this section reads a write or clear function for preferences, so
// it cannot remove the earlier values (egdesk.deskSession.v1,
// egdesk.agendaState.v1, egdesk.deskRecovery.v1.*).

// Same names as helper/egdesk-chat-store.mjs PRIVATE_KEYS (the store refuses
// a whole save that carries one); the test compares the two lists.
export const DESK_STORE_PRIVATE_KEYS = Object.freeze([
  'reasoning', 'rawreasoning', 'rawmodelreasoning', 'hiddenreasoning', 'reasoningcontent',
  'credential', 'credentials', 'cookie', 'cookies', 'setcookie',
  'authorization', 'authpayload', 'authtoken', 'accesstoken',
  'refreshtoken', 'sessiontoken', 'apikey', 'privatekey', 'secret',
  'password', 'passphrase', 'clientsecret', 'systemprompt',
  'privateprojectorigin', 'startcwd', 'fsidentity',
]);
export const DESK_STORE_LIMITS = Object.freeze({ deskStateBytes: 4 * 1024 * 1024, boardBodyBytes: 4 * 1024 * 1024, boards: 500 });
export const DESK_REASON_LABELS = Object.freeze({ autosave: '자동 저장', explicit: '직접 저장', import: '가져옴', restore: '복원' });
const DESK_STORE_BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PRIVATE_KEY_SET = new Set(DESK_STORE_PRIVATE_KEYS);
const CARD_KIND_LABELS = { browser: SHARED_CARD_KIND_LABELS.browser, file: SHARED_CARD_KIND_LABELS.file, chat: SHARED_CARD_KIND_LABELS.chat, terminal: SHARED_CARD_KIND_LABELS.terminal, settings: SHARED_CARD_KIND_LABELS.settings, ontology: SHARED_CARD_KIND_LABELS.ontology, result: SHARED_CARD_KIND_LABELS.result, memo: SHARED_CARD_KIND_LABELS.memo, widget: SHARED_CARD_KIND_LABELS.widget, 'input-evidence': '첨부 자료' };
const textBytes = text => new TextEncoder().encode(text).length;
const countOf = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** The bridge reports the Desk store: capabilities.desk 'local-store' or deskStorageReady. */
export function deskStoreAvailable(bridgeState) {
  const desk = bridgeState?.capabilities?.desk;
  return (Array.isArray(desk) && desk.includes('local-store')) || bridgeState?.deskStorageReady === true;
}

/**
 * JSON copy without fields the store treats as private (for example a Chat
 * room's systemPrompt). The preference value keeps them; the store never sees them.
 */
export function storeSafeCopy(value) {
  if (value === undefined || value === null) return null;
  return JSON.parse(JSON.stringify(value, (key, part) => (
    key && PRIVATE_KEY_SET.has(String(key).toLowerCase().replace(/[_-]/g, '')) ? undefined : part)));
}

/** Only what the Desk drawing depends on: panning, the Board label and Chat text are left out. */
export function deskLayoutKey(state) {
  return JSON.stringify([state?.cards || [], state?.shapes || [], state?.boardProjections?.projections || {}]);
}

/**
 * Body for the one-time POST /v1/desk/import, or null when nothing can be sent.
 * An unreadable Desk value is left out (its exact text already has a recovery
 * record); a Board the store would refuse (ID, size, more than 500) stays in
 * preferences only and is counted in skippedBoards.
 */
export function deskImportBody({ rawDesk = null, agendaStore = null } = {}) {
  // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
  const reportOversizedDesk = arguments[0]?.reportOversizedDesk === true;
  let deskTooLarge = false;
  // EGD-DESK-AUTOSAVE-413-NOTICE-END
  let deskSnapshot;
  if (typeof rawDesk === 'string') {
    try {
      const parsed = JSON.parse(rawDesk);
      if (isPlainObject(parsed) && !parsed.unreadable) {
        const text = JSON.stringify(storeSafeCopy(parsed));
        if (textBytes(text) <= DESK_STORE_LIMITS.deskStateBytes) deskSnapshot = text;
        // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
        else if (reportOversizedDesk) deskTooLarge = true;
        // EGD-DESK-AUTOSAVE-413-NOTICE-END
      }
    } catch { /* Unreadable: the recovery record keeps the exact text. */ }
  }
  const agendas = isPlainObject(agendaStore?.agendas) ? agendaStore.agendas : {};
  const meta = isPlainObject(agendaStore?.meta) ? agendaStore.meta : {};
  const entries = Object.entries(agendas);
  const accepted = entries
    .filter(([boardId, body]) => DESK_STORE_BOARD_ID.test(boardId) && isPlainObject(body))
    .map(([boardId, body]) => {
      const entryMeta = Object.hasOwn(meta, boardId) ? meta[boardId] : null;
      const rawOrder = Number(entryMeta?.updatedAt || body.savedAt || 0);
      return { boardId, title: entryMeta?.title, body: storeSafeCopy(body), order: Number.isFinite(rawOrder) ? rawOrder : 0 };
    })
    .filter(board => textBytes(JSON.stringify(board.body)) <= DESK_STORE_LIMITS.boardBodyBytes)
    .sort((a, b) => b.order - a.order)
    .slice(0, DESK_STORE_LIMITS.boards);
  const boards = accepted.map(({ boardId, title, body }) => (typeof title === 'string' ? { boardId, title, body } : { boardId, body }));
  // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
  if (reportOversizedDesk && deskTooLarge) {
    if (deskSnapshot === undefined && !boards.length) return { body: null, skippedBoards: entries.length - boards.length, deskTooLarge: true };
    return { body: { ...(deskSnapshot === undefined ? {} : { deskSnapshot }), boards }, skippedBoards: entries.length - boards.length, deskTooLarge: true };
  }
  // EGD-DESK-AUTOSAVE-413-NOTICE-END
  if (deskSnapshot === undefined && !boards.length) return null;
  return { body: { ...(deskSnapshot === undefined ? {} : { deskSnapshot }), boards }, skippedBoards: entries.length - boards.length };
}

/** Month, day and time to the second, in local time ('10월 24일 14:05:09'). */
export function deskStoreTime(ts) {
  if (!Number.isFinite(ts)) return '시각을 알 수 없음';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '시각을 알 수 없음';
  const pad = value => String(value).padStart(2, '0');
  return `${date.getMonth() + 1}월 ${date.getDate()}일 ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function cardKindsText(cards) {
  const counts = new Map();
  for (const card of cards) {
    const label = typeof card?.type === 'string' && Object.hasOwn(CARD_KIND_LABELS, card.type) ? CARD_KIND_LABELS[card.type] : null;
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts].map(([label, n]) => `${label} ${n}`).join(' · ');
}

const signed = n => (n > 0 ? `+${n}` : String(n));
/**
 * What changed since the earlier point shown just below it: card, shape and
 * Board counts ('카드 +2 · Board -1'). Equal counts still mean a different Desk
 * (a generation exists only when the content differs), so they read '개수 변화 없음'.
 * '' when there is no earlier point to compare with (the oldest row of the page).
 */
export function deskGenerationChanges(item, earlier) {
  if (!earlier) return '';
  const parts = [];
  const delta = (label, a, b) => { const n = countOf(a) - countOf(b); if (n) parts.push(`${label} ${signed(n)}`); };
  delta('카드', item?.cardCount, earlier.cardCount);
  delta('도형', item?.shapeCount, earlier.shapeCount);
  if (Number.isSafeInteger(item?.boardCount) && Number.isSafeInteger(earlier.boardCount)) delta('보드', item.boardCount, earlier.boardCount);
  return parts.length ? parts.join(' · ') : '개수 변화 없음';
}

/** What the journal keeps (D-R1), from the page's retention, in Korean; '' for an older bridge. */
export function deskRetentionText(retention) {
  if (!isPlainObject(retention) || ![retention.recent, retention.dailyDays, retention.maxBytes].every(Number.isSafeInteger)) return '';
  return `최근 ${retention.recent}개와 ${retention.dailyDays}일 동안 하루 1개를 남기고, 전체 ${Math.round(retention.maxBytes / (1024 * 1024))}MB까지 보관합니다.`;
}

/**
 * Rows for the '복구 기록' list: when, why (Korean), how much was on the Desk
 * (cards, shapes and, from a bridge that counts them, Boards) and what changed
 * since the earlier point below it.
 */
export function deskGenerationRows(page, { formatTime = deskStoreTime } = {}) {
  const generations = (Array.isArray(page?.generations) ? page.generations : []).filter(isPlainObject);
  const byId = new Map(generations.map(item => [item.generation, item]));
  return generations.map((item, index) => {
    const source = byId.get(item.restoredFrom);
    return {
      generation: item.generation,
      current: item.generation === page?.head,
      time: formatTime(item.createdAt),
      reason: typeof item.reason === 'string' && Object.hasOwn(DESK_REASON_LABELS, item.reason) ? DESK_REASON_LABELS[item.reason] : '저장',
      counts: `카드 ${countOf(item.cardCount)}개 · 도형 ${countOf(item.shapeCount)}개`,
      boards: Number.isSafeInteger(item.boardCount) ? `보드 ${countOf(item.boardCount)}개` : '',
      changes: deskGenerationChanges(item, generations[index + 1] || null),
      note: item.reason === 'restore' ? (source ? `${formatTime(source.createdAt)} 시점에서 복원` : '이전 시점에서 복원') : '',
    };
  });
}

/** A short look at a saved Desk: counts, kinds and Board names; never the saved text. */
export function deskStatePreview(state) {
  const cards = Array.isArray(state?.cards) ? state.cards : [];
  const shapes = Array.isArray(state?.shapes) ? state.shapes : [];
  const boards = [...new Set(Object.values(isPlainObject(state?.boardProjections?.projections) ? state.boardProjections.projections : {})
    .map(projection => (typeof projection?.title === 'string' ? projection.title.trim() : '')).filter(Boolean))];
  return { cardCount: cards.length, shapeCount: shapes.length, kinds: cardKindsText(cards), boards,
    boardsText: boards.length ? `보드 ${boards.join(', ')}` : '열린 보드 없음' };
}

/** Rows for a Board's '버전 기록': version, when, who wrote it, and what a revert came from. */
export function boardRevisionRows(page, { formatTime = deskStoreTime } = {}) {
  return (Array.isArray(page?.revisions) ? page.revisions : []).filter(isPlainObject).map(item => ({
    revision: item.revision,
    current: item.revision === page?.headRevision,
    label: `버전 ${item.revision}`,
    time: formatTime(item.createdAt),
    author: item.author === 'import' ? '가져옴' : '직접 저장',
    note: Number.isSafeInteger(item.revertedFrom) ? `버전 ${item.revertedFrom}에서 되돌림` : '',
  }));
}

/** A short look at one Board version: its name and what it holds. */
export function boardBodyPreview(body) {
  const cards = Array.isArray(body?.cards) ? body.cards : [];
  const shapes = Array.isArray(body?.shapes) ? body.shapes : [];
  const title = typeof body?.agenda?.title === 'string' && body.agenda.title.trim() ? body.agenda.title.trim() : '보드';
  return { title, cardCount: cards.length, shapeCount: shapes.length, kinds: cardKindsText(cards) };
}

function storeTitle(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.normalize('NFC').trim();
  const length = Array.from(text).length;
  return length && length <= 80 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(text) ? text : undefined;
}

export const DESK_STORE_NOTICES = Object.freeze({
  importFailed: '이전 책상과 보드 기록을 새 저장소로 옮기지 못했습니다. 지금처럼 이 컴퓨터 설정에 계속 저장합니다.',
  importSkipped: count => `보드 ${count}개는 크기나 이름 때문에 새 저장소로 옮기지 않고 이 컴퓨터 설정에만 남겨 두었습니다.`,
  deskTooLarge: '책상이 너무 커서 복구 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.',
  deskPrivate: '보호가 필요한 값이 들어 있어 이번 책상은 이 컴퓨터 설정에만 저장했습니다.',
  deskFailed: '책상을 복구 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.',
  boardFailed: '보드를 버전 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.',
});

/**
 * createDeskStoreSync({request, readRawDesk, readAgendaStore, now, onNotice, onChange})
 * request(method, path, body?, {timeoutMs}) → {status, body}; it throws when
 * the bridge cannot be reached (offline, timeout). Every method resolves; none
 * throws to the screen. A result with stored:'prefs' means only the
 * preference value holds this save.
 */
export function createDeskStoreSync({ request, readRawDesk = () => null, readAgendaStore = () => null, now = Date.now,
  onNotice = () => {}, onChange = () => {}, saveTimeoutMs = 15000, importTimeoutMs = 60000, retryAfterMs = 30000 } = {}) {
  if (typeof request !== 'function') throw new TypeError('request is required');
  const status = { mode: 'unknown', generation: null, lastSavedAt: null, lastError: null, imported: null };
  const heads = new Map();
  const noticed = new Set();
  let available = false, lastHandshakeAt = -Infinity, lastLayout = null;
  // A reconnect can report the same Desk generation but owns different pending work.
  const newConnection = () => ({ boardSaves: new Map(), deskEpoch: 0 });
  let connection = newConnection();
  // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
  const notice413Option = arguments[0]?.notice413 === true;
  let notice413Enabled = notice413Option;
  let lastTooLargeKey = null;
  // EGD-DESK-AUTOSAVE-413-NOTICE-END
  const snapshot = () => ({ ...status, ready: status.mode === 'ready', knownBoards: heads.size });
  const set = patch => {
    if (patch.mode === 'offline' || patch.mode === 'unavailable') {
      connection.closed = patch.mode;
      connection = newConnection();
    }
    Object.assign(status, patch);
    try { onChange(snapshot()); } catch { /* A screen listener never breaks saving. */ }
  };
  const notice = (key, message) => {
    if (noticed.has(key)) return;
    noticed.add(key);
    try { onNotice(message); } catch { /* Same. */ }
  };
  const call = async (method, path, body, options = {}) => {
    try {
      const response = await request(method, path, body, options);
      return { status: Number(response?.status) || 0, body: response?.body ?? null, offline: !response };
    } catch { return { status: 0, body: null, offline: true }; }
  };
  const ok = response => response.status >= 200 && response.status < 300;
  const unreachable = response => response.offline || response.status === 0 || response.status === 503 || response.status === 504;
  const codeOf = response => response.body?.code || (response.offline ? 'BRIDGE_UNREACHABLE' : `HTTP_${response.status}`);
  const ready = () => status.mode === 'ready';
  const notReady = () => ({ stored: 'prefs', mode: status.mode });

  function rememberHead(owner, boardId, head) {
    if (owner === connection && Number.isSafeInteger(head) && head > (heads.get(boardId) ?? -Infinity)) {
      heads.set(boardId, head);
    }
  }

  function fallback(response) {
    const mode = response.status === 503 || response.status === 404 ? 'unavailable' : 'offline';
    set({ mode, lastError: codeOf(response) });
    return { ready: false, mode };
  }

  async function connectStore(owner) {
    lastHandshakeAt = now();
    set({ mode: 'connecting' });
    let current = await call('GET', '/v1/desk/current');
    if (owner !== connection) return { ready: false, mode: owner.closed };
    if (!ok(current)) return fallback(current);
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    if (notice413Enabled && current.body?.generation == null && current.body?.lastImport == null) {
      const checked = deskImportBody({ rawDesk: readRawDesk(), agendaStore: readAgendaStore(), reportOversizedDesk: true });
      if (checked?.deskTooLarge) notice('desk-too-large', DESK_STORE_NOTICES.deskTooLarge);
    }
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    if (current.body?.generation == null && current.body?.lastImport == null) {
      const prepared = deskImportBody({ rawDesk: readRawDesk(), agendaStore: readAgendaStore() });
      if (prepared) {
        const imported = await call('POST', '/v1/desk/import', prepared.body, { timeoutMs: importTimeoutMs });
        if (owner !== connection) return { ready: false, mode: owner.closed };
        if (!ok(imported)) {
          if (unreachable(imported)) return fallback(imported);
          // 413, 400 (unreadable, private field) or a Board limit: keep preferences only.
          set({ mode: 'import-failed', lastError: codeOf(imported) });
          notice('import-failed', DESK_STORE_NOTICES.importFailed);
          return { ready: false, mode: 'import-failed' };
        }
        status.imported = { desk: imported.body?.desk?.status || null, boards: (imported.body?.boards || []).map(board => board.status) };
        if (prepared.skippedBoards > 0) notice('import-skipped', DESK_STORE_NOTICES.importSkipped(prepared.skippedBoards));
        current = await call('GET', '/v1/desk/current');
        if (owner !== connection) return { ready: false, mode: owner.closed };
        if (!ok(current)) return fallback(current);
      }
    }
    const boards = await call('GET', '/v1/boards');
    if (owner !== connection) return { ready: false, mode: owner.closed };
    if (!ok(boards)) return fallback(boards);
    heads.clear();
    for (const board of boards.body?.boards || []) {
      if (DESK_STORE_BOARD_ID.test(board?.boardId)) rememberHead(owner, board.boardId, board.headRevision);
    }
    lastLayout = null;
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    lastTooLargeKey = null;
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    set({ mode: 'ready', generation: current.body?.generation ?? null, lastError: null });
    return { ready: true, mode: 'ready', connected: true };
  }

  /** Called with each /v1/state read (null for an older bridge). Imports once per store. */
  function observeBridge(bridgeState) {
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    if (bridgeState && typeof bridgeState === 'object' && isPlainObject(bridgeState.capabilities)) {
      notice413Enabled = notice413Option || bridgeState.capabilities.deskAutosaveNotice === true;
    }
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    available = deskStoreAvailable(bridgeState);
    if (!available) {
      if (status.mode !== 'unavailable') set({ mode: 'unavailable' });
      return Promise.resolve({ ready: false, mode: 'unavailable' });
    }
    if (ready()) return Promise.resolve({ ready: true, mode: 'ready', connected: false });
    if (status.mode === 'import-failed') return Promise.resolve({ ready: false, mode: 'import-failed' });
    const owner = connection;
    if (!owner.handshake) owner.handshake = connectStore(owner).finally(() => { owner.handshake = null; });
    return owner.handshake;
  }

  /** The bridge connection dropped: preferences only until the next handshake. */
  function markOffline() {
    if (ready() || status.mode === 'connecting') set({ mode: 'offline', lastError: 'BRIDGE_UNREACHABLE' });
  }

  async function sendDesk(state, { reason = 'autosave' } = {}, epoch = connection.deskEpoch) {
    if (!ready()) return notReady();
    const owner = connection;
    const safe = storeSafeCopy(state);
    const layout = deskLayoutKey(safe);
    if (reason === 'autosave' && layout === lastLayout) return { stored: 'prefs', skipped: 'same-layout' };
    const body = { state: safe, parentGeneration: status.generation, reason: reason === 'explicit' ? 'explicit' : 'autosave' };
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    let tooLargeKey = null;
    if (notice413Enabled) {
      tooLargeKey = `${textBytes(JSON.stringify(safe))}:${layout}`;
      if (reason === 'autosave' && tooLargeKey === lastTooLargeKey) {
        return { stored: 'prefs', error: status.lastError || 'DESK_STATE_TOO_LARGE', skipped: 'too-large-unchanged' };
      }
    }
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    let response = await call('PUT', '/v1/desk/current', body, { timeoutMs: saveTimeoutMs });
    if (owner === connection && epoch === owner.deskEpoch && response.status === 409 && response.body?.code === 'DESK_GENERATION_CONFLICT') {
      // This window owns the Desk; the overwritten generation stays in the journal.
      response = await call('PUT', '/v1/desk/current', { ...body, parentGeneration: response.body.generation ?? null }, { timeoutMs: saveTimeoutMs });
    }
    if (ok(response)) {
      if (owner !== connection || epoch !== owner.deskEpoch) return { stored: 'both', generation: response.body?.generation ?? body.parentGeneration, unchanged: response.body?.unchanged === true };
      lastLayout = layout;
      // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
      if (notice413Enabled) {
        lastTooLargeKey = null;
        noticed.delete('desk-too-large');
        noticed.delete('desk-private');
        noticed.delete('desk-failed');
      }
      // EGD-DESK-AUTOSAVE-413-NOTICE-END
      set({ generation: response.body?.generation ?? status.generation, lastSavedAt: now(), lastError: null });
      return { stored: 'both', generation: status.generation, unchanged: response.body?.unchanged === true };
    }
    if (unreachable(response)) {
      if (owner === connection) set({ mode: 'offline', lastError: codeOf(response) });
      return { stored: 'prefs', offline: true };
    }
    const code = codeOf(response);
    if (response.status === 409) {
      if (owner === connection && epoch === owner.deskEpoch) set({ generation: response.body?.generation ?? status.generation, lastError: code });
      return { stored: 'prefs', conflict: true };
    }
    if (owner !== connection || epoch !== owner.deskEpoch) return { stored: 'prefs', error: code };
    set({ lastError: code });
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    if (notice413Enabled && response.status === 413) {
      lastTooLargeKey = tooLargeKey;
      if (reason === 'explicit') {
        noticed.add('desk-too-large');
        try { onNotice(DESK_STORE_NOTICES.deskTooLarge); } catch { /* Same. */ }
        return { stored: 'prefs', error: code };
      }
    }
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    if (response.status === 413) notice('desk-too-large', DESK_STORE_NOTICES.deskTooLarge);
    else if (/^PRIVATE_/.test(code)) notice('desk-private', DESK_STORE_NOTICES.deskPrivate);
    else notice('desk-failed', DESK_STORE_NOTICES.deskFailed);
    return { stored: 'prefs', error: code };
  }

  /**
   * Desk autosave (persistDeskSession) and explicit saves. One request at a
   * time; while one is out, only the newest waiting Desk is sent next.
   */
  async function saveDesk(state, options = {}) {
    const owner = connection;
    if (!ready() && available && status.mode === 'offline' && !owner.handshake && now() - lastHandshakeAt >= retryAfterMs) {
      await observeBridge({ deskStorageReady: true });
      if (owner !== connection) return { stored: 'prefs', mode: owner.closed };
    }
    if (!ready()) return notReady();
    const epoch = owner.deskEpoch;
    if (!owner.inFlight) {
      owner.inFlight = sendDesk(state, options, epoch)
        .catch(() => ({ stored: 'prefs', error: 'DESK_STATE_UNREADABLE' }))
        .finally(() => { owner.inFlight = null; });
      return owner.inFlight;
    }
    if (owner.queued) {
      owner.queued.state = state;
      const keepExplicit = owner.queued.options?.reason === 'explicit' || options?.reason === 'explicit';
      owner.queued.options = keepExplicit ? { ...options, reason: 'explicit' } : options;
      owner.queued.epoch = epoch;
      return owner.queued.promise;
    }
    const next = { state, options, epoch };
    next.promise = owner.inFlight.then(() => {
      if (owner.queued === next) owner.queued = null;
      if (owner !== connection) return { stored: 'prefs', mode: owner.closed };
      if (next.epoch !== owner.deskEpoch) return { stored: 'prefs', skipped: 'stale-epoch' };
      return saveDesk(next.state, next.options);
    });
    owner.queued = next;
    return next.promise;
  }

  const generationsPath = before => `/v1/desk/generations?limit=50${Number.isSafeInteger(before) ? `&before=${before}` : ''}`;
  async function generations({ before } = {}) {
    if (!ready()) return { unavailable: true, rows: [] };
    const owner = connection;
    const response = await call('GET', generationsPath(before));
    if (!ok(response)) {
      if (owner === connection && unreachable(response)) markOffline();
      return { error: codeOf(response), rows: [] };
    }
    return { ...response.body, rows: deskGenerationRows(response.body) };
  }

  async function generation(id) {
    if (!ready()) return { unavailable: true };
    if (!Number.isSafeInteger(id) || id < 1) return { missing: true };
    const response = await call('GET', `/v1/desk/generations/${id}`);
    if (response.status === 404) return { missing: true };
    if (!ok(response)) return { error: codeOf(response) };
    const state = hydrateCompactedDeskSnapshot(response.body?.state);
    if (state?.unreadable) return { error: state.compactError || 'DESK_STATE_UNREADABLE' };
    return { ...response.body, ...(response.body && Object.hasOwn(response.body, 'state') ? { state } : {}), preview: deskStatePreview(state) };
  }

  /** Publish an earlier generation as a new one (reason restore) and return the Desk to draw. */
  async function restoreGeneration(id) {
    if (!ready()) return { unavailable: true };
    const owner = connection;
    const response = await call('POST', '/v1/desk/restore', { generation: id, parentGeneration: status.generation });
    if (response.status === 404) return { missing: true };
    if (response.status === 409) {
      if (owner === connection) set({ generation: response.body?.generation ?? status.generation });
      return { conflict: true };
    }
    if (!ok(response)) return { error: codeOf(response) };
    if (owner !== connection) return { unavailable: true };
    owner.deskEpoch += 1;
    owner.queued = null;
    const current = await call('GET', '/v1/desk/current');
    if (!ok(current) || !isPlainObject(current.body?.state)) return { error: codeOf(current) };
    const state = hydrateCompactedDeskSnapshot(current.body.state);
    if (state?.unreadable) return { error: state.compactError || 'DESK_STATE_UNREADABLE' };
    const result = { restored: true, generation: current.body.generation, unchanged: response.body?.unchanged === true, state };
    if (owner !== connection) return result;
    lastLayout = null;
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    lastTooLargeKey = null;
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    set({ generation: current.body.generation, lastSavedAt: now() });
    return result;
  }

  async function putBoard(boardId, body, title, expectedRevision) {
    const owner = connection;
    const name = storeTitle(title);
    const payload = { body: storeSafeCopy(body), expectedRevision, ...(name ? { title: name } : {}) };
    const response = await call('PUT', `/v1/boards/${encodeURIComponent(boardId)}`, payload, { timeoutMs: saveTimeoutMs });
    if (ok(response)) {
      const head = response.body?.board?.headRevision ?? response.body?.revision;
      rememberHead(owner, boardId, head);
      return { stored: 'both', revision: response.body?.revision ?? null, headRevision: head ?? null,
        unchanged: response.body?.unchanged === true, boardCreated: response.body?.boardCreated === true };
    }
    if (response.status === 409 && response.body?.code === 'BOARD_REVISION_CONFLICT') {
      return { stored: 'prefs', conflict: true, headRevision: response.body.headRevision ?? null };
    }
    if (unreachable(response)) {
      if (owner === connection) set({ mode: 'offline', lastError: codeOf(response) });
      return { stored: 'prefs', offline: true };
    }
    if (owner !== connection) return { stored: 'prefs', error: codeOf(response) };
    set({ lastError: codeOf(response) });
    notice(`board-failed:${codeOf(response)}`, DESK_STORE_NOTICES.boardFailed);
    return { stored: 'prefs', error: codeOf(response) };
  }

  /** Board save (saveCurrentAgendaState): expectedRevision is the head this window knows, null for a new Board. */
  async function sendBoard(boardId, body, { title } = {}) {
    if (!ready()) return notReady();
    if (!DESK_STORE_BOARD_ID.test(boardId || '')) return { stored: 'prefs', skipped: 'board-id' };
    try { return await putBoard(boardId, body, title, heads.has(boardId) ? heads.get(boardId) : null); }
    catch { return { stored: 'prefs', error: 'BOARD_BODY_UNREADABLE' }; }
  }
  function saveBoard(boardId, body, options = {}) {
    const { boardSaves } = connection;
    const pending = sendBoard(boardId, body, options);
    boardSaves.set(boardId, pending);
    void pending.then(() => { if (boardSaves.get(boardId) === pending) boardSaves.delete(boardId); });
    return pending;
  }
  /** RT-03: the newest save of this Board still on its way (null when none), so an export waits for it. */
  function pendingBoardSave(boardId) {
    return connection.boardSaves.get(boardId) || null;
  }

  /** After a conflict the person chose to keep theirs: a new version on top of the latest head. */
  async function saveBoardAsNewVersion(boardId, body, { title, headRevision } = {}) {
    if (!ready()) return notReady();
    try { return await putBoard(boardId, body, title, Number.isSafeInteger(headRevision) ? headRevision : (heads.get(boardId) ?? null)); }
    catch { return { stored: 'prefs', error: 'BOARD_BODY_UNREADABLE' }; }
  }

  async function latestBoard(boardId) {
    if (!ready()) return { unavailable: true };
    const response = await call('GET', `/v1/boards/${encodeURIComponent(boardId)}`);
    if (response.status === 404) return { missing: true };
    if (!ok(response)) return { error: codeOf(response) };
    const head = response.body?.head;
    return { headRevision: response.body?.headRevision ?? head?.revision ?? null, title: response.body?.title || null,
      body: head?.body ?? null, createdAt: head?.createdAt ?? null, preview: boardBodyPreview(head?.body) };
  }

  // Round j (L70, flag EGDESK_PLACE_TOPICS): the topics recorded for a Board. The route does not exist while the flag is off (404 → no topics).
  async function placeTopics(boardId) {
    if (!ready()) return { unavailable: true, topics: [] };
    const response = await call('GET', `/v1/boards/${encodeURIComponent(boardId)}/place-topics`);
    if (!ok(response)) return { error: codeOf(response), topics: [] };
    return { topics: Array.isArray(response.body?.topics) ? response.body.topics : [] };
  }

  async function boardRevisions(boardId, { before } = {}) {
    if (!ready()) return { unavailable: true, rows: [] };
    const owner = connection;
    const query = `limit=50${Number.isSafeInteger(before) ? `&before=${before}` : ''}`;
    const response = await call('GET', `/v1/boards/${encodeURIComponent(boardId)}/revisions?${query}`);
    if (response.status === 404) return { missing: true, rows: [], revisions: [], headRevision: null };
    if (!ok(response)) return { error: codeOf(response), rows: [] };
    rememberHead(owner, boardId, response.body?.headRevision);
    return { ...response.body, rows: boardRevisionRows(response.body) };
  }

  async function boardRevision(boardId, revision) {
    if (!ready()) return { unavailable: true };
    if (!Number.isSafeInteger(revision) || revision < 1) return { missing: true };
    const response = await call('GET', `/v1/boards/${encodeURIComponent(boardId)}/revisions/${revision}`);
    if (response.status === 404) return { missing: true };
    if (!ok(response)) return { error: codeOf(response) };
    return { ...response.body, preview: boardBodyPreview(response.body?.body) };
  }

  /** Publish an earlier version as a new version; the head moves forward, never back. */
  async function revertBoard(boardId, revision) {
    if (!ready()) return { unavailable: true };
    const owner = connection;
    const expected = heads.get(boardId);
    const response = await call('POST', `/v1/boards/${encodeURIComponent(boardId)}/revert`,
      { revision, ...(Number.isSafeInteger(expected) ? { expectedRevision: expected } : {}) });
    if (response.status === 409 && response.body?.code === 'BOARD_REVISION_CONFLICT') {
      rememberHead(owner, boardId, response.body.headRevision);
      return { conflict: true, headRevision: response.body.headRevision ?? null };
    }
    if (response.status === 404) return { missing: true };
    if (!ok(response)) return { error: codeOf(response) };
    rememberHead(owner, boardId, response.body?.revision);
    return { reverted: true, revision: response.body?.revision ?? null, revertedFrom: response.body?.revertedFrom ?? null,
      unchanged: response.body?.unchanged === true };
  }

  /**
   * RT-03: after a .egdesk import wrote the store, read it back before the next
   * autosave: the Desk to draw (state null when the import left it alone) and
   * the Board heads, so later saves build on the imported versions.
   */
  async function reloadAfterImport({ desk = true } = {}) {
    if (!ready()) return { unavailable: true };
    const owner = connection;
    let generation = status.generation;
    let state = null;
    if (desk) {
      const current = await call('GET', '/v1/desk/current');
      if (!ok(current) || !isPlainObject(current.body?.state)) return { error: codeOf(current) };
      state = hydrateCompactedDeskSnapshot(current.body.state);
      if (state?.unreadable) return { error: state.compactError || 'DESK_STATE_UNREADABLE' };
      if (owner !== connection) return { unavailable: true };
      owner.deskEpoch += 1;
      owner.queued = null;
      lastLayout = null;
      // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
      lastTooLargeKey = null;
      // EGD-DESK-AUTOSAVE-413-NOTICE-END
      generation = current.body.generation ?? status.generation;
      set({ generation, lastSavedAt: now() });
    }
    if (owner !== connection) return { unavailable: true };
    const boards = await call('GET', '/v1/boards');
    if (!ok(boards)) return { error: codeOf(boards), state };
    for (const board of boards.body?.boards || []) {
      if (DESK_STORE_BOARD_ID.test(board?.boardId)) rememberHead(owner, board.boardId, board.headRevision);
    }
    return { reloaded: true, state, generation: owner === connection ? status.generation : generation };
  }

  return {
    observeBridge, markOffline, saveDesk, generations, generation, restoreGeneration, reloadAfterImport,
    saveBoard, pendingBoardSave, saveBoardAsNewVersion, latestBoard, placeTopics, boardRevisions, boardRevision, revertBoard,
    status: snapshot, knownHead: boardId => heads.get(boardId) ?? null,
  };
}
