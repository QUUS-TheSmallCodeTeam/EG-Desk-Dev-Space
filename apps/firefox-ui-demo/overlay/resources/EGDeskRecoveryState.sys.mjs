import { CARD_KIND_LABELS as SHARED_CARD_KIND_LABELS } from './EGDeskDockLayout.sys.mjs';
import { recoverDeskSnapshot, remapMemberReferences } from './EGDeskSurfaceState.sys.mjs';

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const cloneJson = value => (value == null ? value : JSON.parse(JSON.stringify(value)));
const RECOVERY_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RECOVERY_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;
const RECOVERY_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const RECOVERY_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const RECOVERY_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const RECOVERY_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const RECOVERY_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const RECOVERY_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const RECOVERY_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const RECOVERY_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const RECOVERY_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const RECOVERY_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

function safeRecoveryStr(value) {
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  if (typeof value === 'string') return value;
  try { return String(value); } catch { return ''; }
}

function redactRecoverySecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !RECOVERY_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(RECOVERY_SECRET_PEM_RE, placeholder)
    .replace(RECOVERY_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(RECOVERY_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(RECOVERY_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(RECOVERY_SECRET_JWT_RE, placeholder)
    .replace(RECOVERY_SECRET_TOKEN_RE, placeholder)
    .replace(RECOVERY_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(RECOVERY_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(RECOVERY_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function sanitizeRecoveryText(value) {
  if (typeof value !== 'string' || !value) return '';
  return redactRecoverySecrets(value.replace(RECOVERY_UNSAFE_CTRL_RE, '').replace(RECOVERY_LONE_SURROGATE_RE, '')).trim();
}

function safeInverseIdMap(idMap) {
  if (!isPlainObject(idMap)) return null;
  const inv = Object.create(null);
  for (const [src, view] of Object.entries(idMap)) {
    if (typeof view === 'string' && view && !RECOVERY_FORBIDDEN_KEYS.has(view) && !RECOVERY_FORBIDDEN_KEYS.has(src)) {
      inv[view] = src;
    }
  }
  return inv;
}

export const DESK_COMPACT_VERSION = 1;

export function isCompactedDeskSnapshot(snapshot) {
  try {
    return isPlainObject(snapshot) && Object.hasOwn(snapshot, '_deskCompact');
  } catch { return false; }
}

export function reconstructCompactedMemberRecord(live, projection, member, inverseIdMap = null) {
  if (!isPlainObject(live) || !isPlainObject(member)) return null;
  let rebuilt;
  try { rebuilt = cloneJson(live); } catch { return null; }
  rebuilt.id = member.sourceId;
  if (isPlainObject(rebuilt.geometry)) {
    const ox = Number.isFinite(projection?.offset?.x) ? projection.offset.x : 0;
    const oy = Number.isFinite(projection?.offset?.y) ? projection.offset.y : 0;
    if (Number.isFinite(rebuilt.geometry.x)) {
      const nx = rebuilt.geometry.x - ox;
      if (Number.isFinite(nx)) rebuilt.geometry.x = nx === 0 ? 0 : nx;
    }
    if (Number.isFinite(rebuilt.geometry.y)) {
      const ny = rebuilt.geometry.y - oy;
      if (Number.isFinite(ny)) rebuilt.geometry.y = ny === 0 ? 0 : ny;
    }
  }
  if (rebuilt.type === 'memo' && Object.hasOwn(rebuilt, 'runtimeState') && isPlainObject(projection?.idMap)) {
    const inverse = inverseIdMap || safeInverseIdMap(projection.idMap);
    if (inverse) rebuilt.runtimeState = remapMemberReferences(rebuilt.runtimeState, inverse);
  }
  return rebuilt;
}

export function hydrateCompactedDeskSnapshot(snapshot) {
  let hasCompact = false;
  let compact;
  try {
    hasCompact = isPlainObject(snapshot) && Object.hasOwn(snapshot, '_deskCompact');
    if (!hasCompact) return snapshot;
    compact = snapshot._deskCompact;
  } catch {
    return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
  }
  try {
    if (!isPlainObject(compact) || compact.v !== DESK_COMPACT_VERSION || !isPlainObject(compact.projections)) {
      return { unreadable: true, compactError: 'UNSUPPORTED_COMPACT_VERSION' };
    }
    for (const key of Object.keys(compact)) {
      if (key !== 'v' && key !== 'projections') {
        return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      }
    }
  } catch {
    return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
  }
  let hydrated;
  try { hydrated = cloneJson(snapshot); }
  catch { return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' }; }
  const compactEntries = Object.entries(hydrated._deskCompact.projections);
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
    const inverseIdMap = safeInverseIdMap(projection.idMap);
    for (const [idxStr, spec] of Object.entries(meta.members)) {
      if (!/^(0|[1-9]\d*)$/.test(idxStr)) return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
      const idx = Number(idxStr);
      if (!Number.isSafeInteger(idx) || idx >= projection.members.length) {
        return { unreadable: true, compactError: 'COMPACT_LIVE_MISSING' };
      }
      const member = projection.members[idx];
      const live = isPlainObject(member)
        ? (member.kind === 'shape' ? liveShapesById : liveCardsById).get(member.viewId)
        : null;
      if (!isPlainObject(member) || !isPlainObject(live)) {
        return { unreadable: true, compactError: 'COMPACT_LIVE_MISSING' };
      }
      const rebuilt = reconstructCompactedMemberRecord(live, projection, member, inverseIdMap);
      if (!rebuilt) return { unreadable: true, compactError: 'INVALID_COMPACT_SPEC' };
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
  const list = () => {
    let keys = [];
    try { const rawKeys = listKeys(prefix); keys = Array.isArray(rawKeys) ? rawKeys : []; } catch { keys = []; }
    return keys.map(get).filter(Boolean).sort((a, b) => (Number.isFinite(b.savedAt) ? b.savedAt : 0) - (Number.isFinite(a.savedAt) ? a.savedAt : 0));
  };
  // A window updates only the scratch copy it created. Other windows and
  // immutable recovery originals must never share its key, even for equal text.
  let windowKey = null;
  const preserve = (raw, reason, windowCopy = false) => {
    if (typeof raw !== 'string') throw new Error('복구 원본을 읽지 못했습니다.');
    const existing = !windowCopy && reason !== 'desk-window-conflict' && list().find(record => record.raw === raw && record.reason !== 'desk-window-conflict');
    if (existing) return existing;
    const baseId = makeId();
    let key = `${prefix}${baseId}`;
    let attempt = 0;
    while (read(key) != null) {
      attempt += 1;
      if (attempt >= 64) throw new Error('복구 원본의 별도 저장을 확인하지 못했습니다.');
      const nextId = attempt < 8 ? makeId() : `${baseId}-${attempt}`;
      key = nextId === baseId ? `${prefix}${baseId}-${attempt}` : `${prefix}${nextId}`;
    }
    if (windowCopy && windowKey && get(windowKey)?.reason === reason) key = windowKey;
    const record = { version: 1, raw, reason, savedAt: now() };
    write(key, JSON.stringify(record));
    const verified = get(key);
    if (!verified || verified.raw !== raw) throw new Error('복구 원본의 별도 저장을 확인하지 못했습니다.');
    if (windowCopy) windowKey = key;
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
      let msg = '';
      try { msg = typeof error?.message === 'string' && error.message ? error.message : safeRecoveryStr(error); } catch { msg = ''; }
      return { ...result, backupKey: null, recoveryProtected: true, reason: sanitizeRecoveryText(msg) || '복구 원본의 별도 저장을 확인하지 못했습니다.' };
    }
  };
  return { get, list, preserve, recover, saveWindowCopy: raw => preserve(raw, 'desk-window-conflict', true),
    isWindowCopy: key => !!key && key === windowKey, keepWindowCopy: () => { windowKey = null; } };
}

// ── One Desk record, several windows ──
// Each item is compared three ways: what this window last saw, what it draws now and what is saved.
// Whatever stays undecided throws, and the window guard then keeps a separate copy instead of joining.
const undecided = () => { throw new Error('desk merge undecided'); };

// A restored window writes null, '' or an empty list where an older record had nothing.
function comparable(value) {
  if (Array.isArray(value)) return value.length ? value.map(item => comparable(item) ?? null) : undefined;
  if (isPlainObject(value)) {
    const out = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const item = comparable(value[key]);
      if (item !== undefined) out[key] = item;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value === null || value === '' ? undefined : value;
}
const same = (a, b) => a === b || JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));

function pickSide(before, local, saved, loose = false) {
  if (same(local, before) || same(local, saved)) return saved;
  return loose || same(saved, before) ? local : undecided();
}

function mergeFields(before, local, saved, { loose = [], custom = {} } = {}) {
  const out = {};
  for (const key of new Set([...Object.keys(saved || {}), ...Object.keys(local || {})])) {
    const value = Object.hasOwn(custom, key) ? custom[key](before?.[key], local?.[key], saved?.[key])
      : pickSide(before?.[key], local?.[key], saved?.[key], loose === true || loose.includes(key));
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function mergeIds(before, local, saved) {
  const had = new Set(before || []), has = new Set(local || []);
  return [...new Set([...(saved || []).filter(id => has.has(id) || !had.has(id)), ...[...has].filter(id => !had.has(id))])];
}

// Removed on one side stays removed unless the other side changed what the item holds.
function mergeRows(before, local, saved, { key = 'id', edited = (row, old) => !same(row, old), merge = pickSide } = {}) {
  const index = (rows, strict) => {
    const out = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = row?.[key];
      if (typeof id === 'string' && id && !out.has(id)) out.set(id, row);
      else if (strict) undecided();
    }
    return out;
  };
  const old = index(before), mine = index(local, true), theirs = index(saved, true);
  const out = [];
  for (const id of new Set([...theirs.keys(), ...mine.keys()])) {
    const was = old.get(id), here = mine.get(id), there = theirs.get(id);
    if (here && there) out.push(merge(was, here, there));
    else if (!was || edited(here || there, was)) out.push(here || there);
  }
  return out;
}

// Values a page, a window or a counter changes by itself are not a person's edit of the card.
const VIEW_ONLY_FIELDS = {
  browser: ['title', 'firstUseBrowser', 'fixedLogicalHeight', 'recentPages'],
  memo: ['version', 'seq', 'anchor', 'expanded', 'foldedSize', 'author', 'revision', 'createdAt'],
  file: ['name', 'scrollTop', 'sourceRevision', 'bufferRevision', 'savedRevision'],
};
const viewOnly = (type, key) => type === 'chat' || type === 'ontology' || key === 'updatedAt' || !!VIEW_ONLY_FIELDS[type]?.includes(key);
const rectOf = view => ['x', 'y', 'width', 'height'].map(key => view.geometry?.[key]);

// So is what is kept about who laid it (agentMark): it goes on by itself, and a card without it is still the same card.
function viewContent(view, shape = false) {
  const { id, geometry, annotations, shapes, runtimeState, agentMark, ...rest } = view;
  const state = shape || !isPlainObject(runtimeState) ? runtimeState
    : Object.fromEntries(Object.entries(runtimeState).filter(([key, value]) => !viewOnly(view.type, key)
      && !(view.type === 'memo' && value === false)));
  return [rest, state, shape ? rectOf(view).slice(2) : null];
}
// A link or mark that went away with its target holds nothing to keep; a new one does.
const viewEdited = shape => (view, old) => {
  const held = card => (card.type === 'memo' ? card.runtimeState?.links || [] : []).concat(card.annotations || [], card.shapes || []);
  const bare = card => (card.type === 'memo' ? { ...card, runtimeState: { ...card.runtimeState, links: null } } : card);
  return !same(viewContent(bare(view), shape), viewContent(bare(old), shape)) || held(view).some(row => !held(old).some(was => same(was, row)));
};

// Returns null when both windows changed what the same card or shape holds.
function mergeView(before, local, saved, shape) {
  const part = keys => {
    const pick = view => keys.map(key => view?.geometry?.[key]);
    return Object.fromEntries(keys.map(key => [key, (same(pick(local), pick(before)) ? saved : local).geometry?.[key]])
      .filter(([, value]) => value !== undefined));
  };
  const content = view => (view ? viewContent(view, shape) : null);
  const both = !same(content(local), content(before)) && !same(content(saved), content(before)) && !same(content(local), content(saved));
  if (both && local.type !== 'memo') return null;
  const rows = { links: 'targetViewId', replies: 'id', asks: 'askId' };
  const wrote = !same(local.runtimeState?.text, before?.runtimeState?.text);
  const memo = local.type !== 'memo' ? {} : {
    ...Object.fromEntries(Object.entries(rows).map(([name, key]) => [name, (a, b, c) => mergeRows(a, b, c, { key })])),
    seq: (a, b, c) => c ?? b,
    resolved: (a, b, c) => pickSide(a === true, b === true, c === true),
    revision: (a, b, c) => (wrote ? b : c),
    updatedAt: (a, b, c) => Math.max(b || 0, c || 0) || undefined,
  };
  try {
    return mergeFields(before, local, saved, { custom: {
      geometry: () => ({ ...saved.geometry, ...part(['x', 'y']), ...part(['width', 'height']), ...part(['zIndex']) }),
      annotations: (a, b, c) => mergeRows(a, b, c),
      shapes: (a, b, c) => mergeRows(a, b, c),
      agentMark: (a, b, c) => pickSide(a, b, c, true),
      runtimeState: (a, b, c) => (isPlainObject(b) && isPlainObject(c) && !shape
        ? mergeFields(a, b, c, { loose: [...Object.keys(b), ...Object.keys(c)].filter(key => viewOnly(local.type, key)), custom: memo })
        : pickSide(a, b, c)),
    } });
  } catch { return local.type === 'chat' ? undecided() : null; }
}

const viewsOf = desk => [...(desk.cards || []), ...(desk.shapes || [])];
const memoIdOf = (view, renamed) => {
  const id = view?.type === 'memo' && typeof view.runtimeState?.id === 'string' ? view.runtimeState.id : null;
  return id && renamed?.get(id) || id;
};
// Never a counter: another open window may still draw a deleted card under the next number.
const freshId = (id, used) => {
  let made;
  do { made = `${id}-w${Math.random().toString(36).slice(2, 10)}`; } while (used.has(made));
  used.add(made);
  return made;
};

// A card counter is per window, so the same id can stand for two cards. Finds the saved id of every view of this window.
function matchViews(local, previous, shared, names) {
  const saved = new Map(viewsOf(shared).map(view => [view.id, view]));
  const memoAt = new Map();
  for (const card of shared.cards) if (memoIdOf(card) && !memoAt.has(memoIdOf(card))) memoAt.set(memoIdOf(card), card.id);
  const before = new Map(viewsOf(previous).map(view => [view.id, view]));
  const used = new Set([...saved.keys(), ...before.keys(), ...viewsOf(local).map(view => view.id), ...names.views.values()]);
  const shapeIds = new Set([previous, local].flatMap(desk => (desk.shapes || []).map(item => item.id)));
  const shape = view => shapeIds.has(view.id);
  const chats = shared.cards.filter(card => card.type === 'chat');
  const find = view => {
    const memo = memoIdOf(view, names.memos), id = names.views.get(view.id) || view.id, there = saved.get(id);
    if (memo) return memoIdOf(there) === memo ? id : memoAt.get(memo) || null;
    if (there?.type === view.type && !memoIdOf(there)) {
      if (before.get(view.id)?.type === view.type) return id;
      if (view.type === 'chat' || same(viewContent(view, shape(view)), viewContent(there, shape(view))) && same(rectOf(view), rectOf(there))) return id;
      return null;
    }
    return view.type === 'chat' && chats.length === 1 && !before.has(view.id) ? chats[0].id : null;
  };
  const taken = new Set(), mine = new Map();
  for (const view of viewsOf(local)) {
    const id = find(view);
    if (id && !taken.has(id)) { taken.add(id); mine.set(view.id, id); }
  }
  const place = view => {
    const id = names.views.get(view.id) || view.id;
    const free = saved.has(id) || taken.has(id) ? freshId(view.id, used) : id;
    taken.add(free);
    return free;
  };
  const drawn = new Map(viewsOf(local).map(view => [view.id, view]));
  for (const view of drawn.values()) if (!mine.has(view.id)) mine.set(view.id, place(view));
  const last = new Map();
  for (const view of before.values()) {
    const now = drawn.get(view.id);
    last.set(view.id, now?.type === view.type && memoIdOf(now) === memoIdOf(view) ? mine.get(view.id) : find(view) || place(view));
  }
  return { mine, last };
}

// An older record holds the bare list; the canvas reads both.
const connectorRecord = (record, map = item => item) => (Array.isArray(record) ? { version: 1, connectors: record.map(map) }
  : { ...record, connectors: (record.connectors || []).map(map) });

function renameViews(desk, map, memos = new Map()) {
  const ids = Object.fromEntries([...map].filter(([from, to]) => from !== to));
  if (!Object.keys(ids).length && !memos.size) return desk;
  const name = id => (typeof id === 'string' && Object.hasOwn(ids, id) ? ids[id] : id);
  const refs = value => remapMemberReferences(value, ids);
  const out = { ...desk };
  out.cards = desk.cards.map(card => {
    const next = { ...card, id: name(card.id) };
    if (card.annotations) next.annotations = refs(card.annotations);
    if (card.type === 'memo' || card.type === 'widget') next.runtimeState = refs(card.runtimeState);
    if (memoIdOf(card) && memos.has(memoIdOf(card))) next.runtimeState.id = memos.get(memoIdOf(card));
    return next;
  });
  if (desk.shapes) out.shapes = desk.shapes.map(item => ({ ...item, id: name(item.id) }));
  for (const key of ['annotations', 'groups', 'entityFrames', 'chat']) if (desk[key]) out[key] = refs(desk[key]);
  const end = point => (isPlainObject(point) && point.kind !== 'frame' ? { ...point, id: name(point.id) } : point);
  if (desk.canvasConnectors) out.canvasConnectors = connectorRecord(desk.canvasConnectors, item => ({ ...item, from: end(item?.from), to: end(item?.to) }));
  if (desk.desk) out.desk = { ...desk.desk, activeCardId: name(desk.desk.activeCardId),
    ...(Array.isArray(desk.desk.collapsedViewIds) ? { collapsedViewIds: desk.desk.collapsedViewIds.map(name) } : {}) };
  if (desk.surface) out.surface = { ...desk.surface, browserCardId: name(desk.surface.browserCardId) };
  return out;
}

// This window names its own version of a split card where the record still names the shared one: not an edit of the line or link.
const acrossSplit = (splits, edited) => {
  const plain = value => (typeof value === 'string' ? splits.get(value) || value : Array.isArray(value) ? value.map(plain)
    : isPlainObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)])) : value);
  return splits.size ? (row, old) => edited(plain(row), plain(old)) : edited;
};

// Opening a window alone rewrites these room fields; the conversation text itself lives in the bridge.
const ROOM_STATE_FIELDS = ['clientBindingId', 'bindingAccountKey', 'retainedNativeBinding', 'earlierNativeBindings', 'bindingState', 'resuming', 'preparingInput',
  'sendError', 'updatedAt', 'createdAt', 'unreadCount', 'coverage', 'stateless', 'forkedFrom', 'routing', 'clientThreadId', 'conversationId',
  'localConversationId', 'engineProfileId', 'contextToolsAvailable', 'status', 'subtitle', 'participants', 'participantRoles'];
const ROOM_WORDS = ['title', 'inputSources', 'briefingInputs', 'systemPrompt', 'requestProjectTarget'];
const roomEdited = (room, old) => !same(room.draft, old.draft) || ROOM_WORDS.some(key => !same(room.thread[key], old.thread[key]))
  || (room.thread.messages || []).some(item => !(old.thread.messages || []).some(was => was.id === item.id && same(was.content, item.content)));

function mergeMessages(before, local, saved) {
  if (same(local, before) || same(local, saved)) return saved;
  if (same(saved, before) || !saved?.length) return local;
  if (!local?.length) return saved;
  return mergeRows(before, local, saved, { edited: (item, old) => !same(item?.content, old?.content), merge: (was, here, there) => {
    if (same(here.content, there.content)) return here;
    const [short, long] = String(here.content || '').length < String(there.content || '').length ? [here, there] : [there, here];
    return typeof long.content === 'string' && long.content.startsWith(String(short.content || '')) ? long : undecided();
  } });
}

const roomsOf = chat => (chat?.threads || []).map(thread => ({ id: thread?.id, thread, draft: chat.threadDrafts?.[thread?.id] }));
function mergeChat(before, local, saved) {
  if (!local || !saved) return local || saved;
  const rooms = mergeRows(roomsOf(before), roomsOf(local), roomsOf(saved), { edited: roomEdited, merge: (was, here, there) => ({ id: there.id,
    draft: pickSide(was?.draft, here.draft, there.draft),
    thread: mergeFields(was?.thread, here.thread, there.thread, { loose: ROOM_STATE_FIELDS, custom: { messages: mergeMessages } }) }) });
  const open = new Set(rooms.map(room => room.id)), listed = new Set([before, local, saved].flatMap(chat => (chat?.threads || []).map(t => t?.id)));
  const loneDrafts = chat => Object.fromEntries(Object.entries(chat?.threadDrafts || {}).filter(([id]) => !listed.has(id)));
  return mergeFields(before, local, saved, { loose: true, custom: {
    threads: () => rooms.map(room => room.thread),
    draftsInFlight: () => undefined, // which window's draft was kept is not known here, so none is taken as sent
    threadDrafts: () => ({ ...mergeFields(loneDrafts(before), loneDrafts(local), loneDrafts(saved)),
      ...Object.fromEntries(rooms.filter(room => room.draft !== undefined).map(room => [room.id, room.draft])) }),
    activeThreadId: (a, b, c) => [pickSide(a, b, c, true), c, b].find(id => open.has(id)) ?? pickSide(a, b, c, true),
  } });
}

const connectorEdited = (row, old) => ['from', 'to', 'label', 'direction', 'kind'].some(key => !same(row[key], old[key]));
const frameEdited = (row, old) => ['label', 'subjectId', 'layerDescription', 'factSummary', 'cardIds'].some(key => !same(row[key], old[key]));
// The canvas keeps 128 connectors and drops the rest when it opens.
const CONNECTOR_LIMIT = 128;
const GROUP_DEPTH = 8;

// What names a view: [owner, view id] of every connector, group, frame and memo link.
const viewRefs = desk => [
  ...(desk.canvasConnectors?.connectors || []).flatMap(row => [row?.from, row?.to].filter(end => end?.kind !== 'frame').map(end => [row?.id, end?.id])),
  ...(desk.groups || []).flatMap(row => (row?.viewIds || []).map(id => [row.id, id])),
  ...(desk.entityFrames?.frames || []).flatMap(row => (row?.cardIds || []).map(id => [row.frameId, id])),
  ...desk.cards.filter(card => card.type === 'memo').flatMap(card => (card.runtimeState?.links || []).map(link => [card.id, link?.targetViewId])),
];

// Except a memo, a card has no identity beyond its counter. One that holds something else at another place may be a new card
// that took the number of a deleted one, so a line drawn to the old one is not moved onto it.
function checkReplaced(before, here, shared, shapeIds) {
  const old = new Map(viewsOf(before).map(view => [view.id, view]));
  const replaced = new Set(viewsOf(shared).filter(view => {
    const was = old.get(view.id), shape = shapeIds.has(view.id);
    return was && !memoIdOf(view) && !same(viewContent(view, shape), viewContent(was, shape)) && !same(rectOf(view).slice(0, 2), rectOf(was).slice(0, 2));
  }).map(view => view.id));
  if (!replaced.size) return;
  const drawn = new Set(viewRefs(before).map(ref => ref.join('\n')));
  if (viewRefs(here).some(ref => replaced.has(ref[1]) && !drawn.has(ref.join('\n')))) undecided();
}

// Groups, frames and connectors name views; a view that is gone leaves them the way closing it on the canvas does.
function mergeStructure(before, local, saved, kept, known, splits) {
  const stays = id => kept.has(id) || !known.has(id);
  const clean = desk => ({
    groups: (desk.groups || []).map(row => ({ ...row, viewIds: (row?.viewIds || []).filter(stays) })),
    frames: (desk.entityFrames?.frames || []).map(row => ({ ...row, cardIds: (row?.cardIds || []).filter(stays) })),
    links: desk.entityFrames?.conceptLinks || [],
    connectors: (desk.canvasConnectors?.connectors || [])
      .filter(row => [row?.from, row?.to].every(end => !end || end.kind === 'frame' || stays(typeof end === 'object' ? end.id : end))),
  });
  const [a, b, c] = [before, local, saved].map(clean);
  const once = lists => { const all = lists.flat(); if (new Set(all).size !== all.length) undecided(); };

  let groups = mergeRows(a.groups, b.groups, c.groups, { edited: acrossSplit(splits, (row, old) => !same(row, old)), merge: (was, here, there) =>
    mergeFields(was, here, there, { custom: { viewIds: mergeIds, groupIds: mergeIds } }) });
  for (let size = -1; size !== groups.length;) {
    size = groups.length;
    const ids = new Set(groups.map(row => row.id));
    groups = groups.map(row => (row.groupIds?.some(id => !ids.has(id)) ? { ...row, groupIds: row.groupIds.filter(id => ids.has(id)) } : row))
      .filter(row => row.viewIds.length + (row.groupIds?.length || 0) >= 2);
  }
  once(groups.map(row => row.viewIds));
  once(groups.map(row => row.groupIds || []));
  const parent = new Map(groups.flatMap(row => (row.groupIds || []).map(id => [id, row.id])));
  for (const row of groups) {
    let depth = 1;
    for (let id = row.id; parent.has(id); id = parent.get(id)) if (++depth > GROUP_DEPTH) undecided();
  }

  const frames = mergeRows(a.frames, b.frames, c.frames, { key: 'frameId', edited: acrossSplit(splits, frameEdited), merge: (was, here, there) =>
    mergeFields(was, here, there, { loose: ['bounds', 'collapsed', 'collapsedSize', 'colorTone', 'factCount', 'createdAt', 'updatedAt', 'agentMark'],
      custom: { cardIds: mergeIds } }) });
  once(frames.map(row => row.cardIds));
  const frameIds = new Set(frames.map(row => row.frameId));
  const knownFrames = new Set([a, b, c].flatMap(desk => desk.frames.map(row => row.frameId)));
  const frameStays = id => frameIds.has(id) || !knownFrames.has(id);
  const links = mergeRows(a.links, b.links, c.links).filter(row => frameStays(row.fromFrameId) && frameStays(row.toFrameId));

  const pairs = new Map();
  const connectors = mergeRows(a.connectors, b.connectors, c.connectors, { edited: acrossSplit(splits, connectorEdited), merge: (was, here, there) =>
    mergeFields(was, here, there, { loose: ['state', 'createdAt', 'updatedAt', 'agentMark'] }) }).filter(row => {
    if ([row.from, row.to].some(end => end?.kind === 'frame' && !frameStays(end.id))) return false;
    const pair = JSON.stringify([row.from, row.to].map(end => [end?.kind === 'frame', end?.id ?? end]));
    const twin = pairs.get(pair);
    // The canvas keeps one connector per direction; two equal ones are the same connection.
    if (twin && connectorEdited({ ...row, from: twin.from, to: twin.to }, twin)) undecided();
    if (!twin) pairs.set(pair, row);
    return !twin;
  });
  if (connectors.length > CONNECTOR_LIMIT && connectors.length > c.connectors.length) undecided();
  return { groups, frames, links, connectors };
}

// The board guard joins nothing: it only tells a window that merely opened from one that changed the Desk.
function deskEdited(saved, before) {
  const rows = (list, edited, key = 'id') => (now, was) => {
    const old = new Map((list(was) || []).map(row => [row?.[key], row])), next = list(now) || [];
    return old.size !== next.length || next.some(row => !old.has(row?.[key]) || edited(row, old.get(row[key])));
  };
  // A person deletes a highlight inside a card; it does not go away by itself.
  const moved = shape => (view, old) => viewEdited(shape)(view, old) || !same(view.shapes, old.shapes) || !same(rectOf(view), rectOf(old));
  return [
    rows(desk => desk.cards, moved(false)), rows(desk => desk.shapes, moved(true)),
    rows(desk => desk.annotations, (row, old) => !same(row, old)), rows(desk => desk.groups, (row, old) => !same(row, old)),
    rows(desk => desk.entityFrames?.frames, (row, old) => frameEdited(row, old) || !same(row.bounds, old.bounds), 'frameId'),
    rows(desk => desk.entityFrames?.conceptLinks, (row, old) => !same(row, old)),
    rows(desk => desk.canvasConnectors?.connectors, connectorEdited), rows(desk => roomsOf(desk.chat), roomEdited),
    (now, was) => !same([...(now.desk?.collapsedViewIds || [])].sort(), [...(was.desk?.collapsedViewIds || [])].sort()),
  ].some(changed => changed(saved, before));
}

const DESK_FIELDS = new Set(['version', 'savedAt', 'desk', 'agenda', 'cards', 'shapes', 'annotations', 'groups', 'surface',
  'boardProjections', 'entityFrames', 'canvasConnectors', 'chat']);

// Which saved id this window's own cards and shapes got, and which of them were split from a card both windows changed.
const noNames = () => ({ views: new Map(), memos: new Map(), splits: new Map() });

// `own`: this window wrote the shared record last, so chat that differs from its drawing is what it joined itself, not a conflict.
function reconcileDeskWindows(local, previous, shared, names, own = false) {
  const valid = desk => {
    if (desk?.version !== 1 || !own && desk.agenda?.id !== local.agenda?.id || !Array.isArray(desk.cards) || desk._deskCompact || desk.unreadable) return false;
    const views = viewsOf(desk);
    return desk.cards.every(view => view?.type && view.geometry) && views.every(view => view?.id) && new Set(views.map(view => view.id)).size === views.length;
  };
  if (!local.agenda?.id || ![local, previous, shared].every(valid)) undecided();
  if (!same(shared.boardProjections, previous.boardProjections)) undecided();
  [local, previous, shared] = [local, previous, shared].map(desk => (Array.isArray(desk.canvasConnectors)
    ? { ...desk, canvasConnectors: connectorRecord(desk.canvasConnectors) } : desk));
  const views = new Map(names.views), memos = new Map(names.memos), splits = new Map(names.splits);
  // Making or opening a Board changes the agenda id.
  if (shared.agenda?.id !== local.agenda.id || Object.keys(shared.boardProjections?.projections || {}).length || !same(local.boardProjections, previous.boardProjections)) {
    const { last } = matchViews(local, previous, shared, names);
    const was = renameViews(previous, last, memos);
    if (deskEdited(own ? { ...shared, chat: was.chat } : shared, was)) undecided();
    return { joined: { ...local, ...(local.chat || shared.chat ? { chat: mergeChat(previous.chat, local.chat, shared.chat) } : {}) },
      names: noNames() };
  }
  for (let round = 0; round < 3; round += 1) {
    const { mine, last } = matchViews(local, previous, shared, { views, memos });
    const here = renameViews(local, mine, memos), before = renameViews(previous, last, memos);
    const split = [];
    const list = (name, shape) => mergeRows(before[name], here[name], shared[name], { edited: acrossSplit(splits, viewEdited(shape)), merge: (was, now, there) => {
      const view = mergeView(was, now, there, shape);
      if (!view) split.push(now.id);
      return view;
    } });
    const cards = list('cards', false), shapes = list('shapes', true);
    if (split.length) {
      // Both windows changed the same card: this window's version goes on under its own id.
      const own = new Map([...mine].map(([from, to]) => [to, from]));
      const used = new Set([shared, local, previous, here, before].flatMap(viewsOf).map(view => view.id).concat([...views.values()]));
      const usedMemos = new Set([shared, local, previous].flatMap(desk => desk.cards.map(card => memoIdOf(card))).concat([...memos.values()]));
      for (const id of split) {
        const drawn = viewsOf(local).find(view => view.id === own.get(id));
        const made = freshId(drawn.id, used);
        views.set(drawn.id, made);
        splits.set(made, splits.get(id) || id);
        if (memoIdOf(drawn)) memos.set(memoIdOf(drawn), freshId(memoIdOf(drawn).slice(0, 100), usedMemos));
      }
      continue;
    }
    checkReplaced(before, here, shared, new Set((shared.shapes || []).map(view => view.id)));
    const kept = new Set([...cards, ...shapes].map(view => view.id));
    const known = new Set([shared, here, before].flatMap(viewsOf).map(view => view.id));
    const gone = id => known.has(id) && !kept.has(id);
    const savedIds = new Set(shared.cards.map(card => card.id));
    const numbers = new Set(cards.filter(card => card.type === 'memo' && savedIds.has(card.id)).map(card => card.runtimeState?.seq));
    const drawnCards = cards.map(card => {
      if (card.type !== 'memo' || !isPlainObject(card.runtimeState)) return card;
      const state = { ...card.runtimeState };
      if (state.links?.some(link => gone(link?.targetViewId))) state.links = state.links.filter(link => !gone(link?.targetViewId));
      if (!savedIds.has(card.id) && Number.isSafeInteger(state.seq)) {
        if (numbers.has(state.seq)) state.seq = Math.max(...[...numbers].filter(Number.isSafeInteger)) + 1;
        numbers.add(state.seq);
      }
      return { ...card, runtimeState: state };
    });
    const { groups, frames, links, connectors } = mergeStructure(before, here, shared, kept, known, splits);
    const has = key => [here, shared].some(desk => desk[key] !== undefined);
    const present = id => (gone(id) ? null : id);
    const camera = same([here.desk?.pan, here.desk?.zoom], [before.desk?.pan, before.desk?.zoom]) ? shared.desk : here.desk;
    const joined = {
      ...mergeFields(before, here, shared, { custom: Object.fromEntries([...DESK_FIELDS].map(key => [key, (a, b, c) => c ?? b])) }),
      savedAt: local.savedAt, cards: drawnCards,
      ...(has('desk') ? { desk: mergeFields(before.desk, here.desk, shared.desk, { loose: true, custom: {
        pan: () => camera?.pan, zoom: () => camera?.zoom, activeCardId: (a, b, c) => present(pickSide(a, b, c, true)),
        collapsedViewIds: (a, b, c) => mergeIds(a, b, c).filter(id => !gone(id)), expandedSpatialBriefIds: mergeIds } }) } : {}),
      agenda: { ...mergeFields(before.agenda, here.agenda, shared.agenda, { loose: true }), memberCardIds: cards.map(card => card.id) },
      ...(has('shapes') ? { shapes } : {}),
      ...(has('annotations') ? { annotations: mergeRows(before.annotations, here.annotations, shared.annotations) } : {}),
      ...(has('groups') ? { groups } : {}),
      ...(has('surface') ? { surface: mergeFields(before.surface, here.surface, shared.surface, { loose: true,
        custom: { browserCardId: (a, b, c) => present(pickSide(a, b, c, true)) } }) } : {}),
      ...(has('entityFrames') ? { entityFrames: mergeFields(before.entityFrames, here.entityFrames, shared.entityFrames, {
        custom: { frames: () => frames, conceptLinks: () => (links.length ? links : undefined) } }) } : {}),
      ...(has('canvasConnectors') ? { canvasConnectors: mergeFields(before.canvasConnectors, here.canvasConnectors, shared.canvasConnectors, {
        custom: { connectors: () => connectors } }) } : {}),
      ...(has('chat') ? { chat: mergeChat(before.chat, here.chat, shared.chat) } : {}),
    };
    const drawnMemos = new Set(local.cards.map(card => memoIdOf(card)));
    return { joined, names: { views: new Map([...mine].filter(([from, to]) => from !== to)),
      memos: new Map([...memos].filter(([from]) => drawnMemos.has(from))), splits } };
  }
  return undecided();
}

// [지금 작업에 합치기]: a memo that is on the Desk now is never added again as an older version of itself.
export function prepareDeskRecoveryMerge(incoming, current) {
  const boardViews = new Set([incoming, current].flatMap(desk => Object.values(desk.boardProjections?.projections || {})
    .flatMap(projection => projection.members?.map(member => member.viewId) || [])));
  const live = new Map(viewsOf(current).map(view => [view.id, view]));
  const memoAt = new Map(current.cards.filter(card => memoIdOf(card)).map(card => [memoIdOf(card), card.id]));
  const used = new Set([...live.keys(), ...viewsOf(incoming).map(view => view.id)]);
  const names = new Map(), skipped = new Set();
  for (const card of incoming.cards) {
    if (boardViews.has(card.id) || card.type === 'chat') continue;
    const memo = memoIdOf(card);
    if (memo && memoAt.has(memo)) { skipped.add(card.id); names.set(card.id, memoAt.get(memo)); continue; }
    const there = live.get(card.id);
    // A copy whose highlights are not all on the current card is another card, so none of them is dropped.
    const equal = other => other.type === card.type && same(viewContent(other), viewContent(card))
      && (card.shapes || []).every(mark => (other.shapes || []).some(now => same(now, mark)));
    if (!there || equal(there) && !memo) continue;
    const match = !memo && current.cards.find(other => other.id.startsWith(`${card.id}-`) && equal(other));
    names.set(card.id, match ? match.id : freshId(card.id, used));
  }
  const desk = renameViews(incoming, names);
  const numbers = new Set(current.cards.filter(card => card.type === 'memo').map(card => card.runtimeState?.seq).filter(Number.isSafeInteger));
  const cards = desk.cards.filter((card, index) => !skipped.has(incoming.cards[index].id)).map(card => {
    const seq = card.runtimeState?.seq;
    if (card.type !== 'memo' || !Number.isSafeInteger(seq) || live.has(card.id) || boardViews.has(card.id)) return card;
    const next = numbers.has(seq) ? Math.max(...numbers) + 1 : seq;
    numbers.add(next);
    return next === seq ? card : { ...card, runtimeState: { ...card.runtimeState, seq: next } };
  });
  return { ...desk, cards };
}

// Exact shared preference text, not timestamps (two saves may share a millisecond).
// Only a successful primary write advances this window's baseline.
export function createDeskWindowGuard({ read, recovery, notify }) {
  let baseline = read();
  let lastDrawing = null, staged = null, names = noNames(), taking = false;
  const prepare = local => {
    staged = null;
    try {
      const raw = read();
      if (taking) {
        const shared = JSON.parse(raw), before = lastDrawing || JSON.parse(baseline);
        const chat = local.chat || shared.chat ? { chat: mergeChat(before.chat, local.chat, shared.chat) } : {};
        staged = { joined: { ...local, ...chat }, names: noNames(), raw, local };
        return staged.joined;
      }
      if (raw === baseline && !lastDrawing) return local;
      staged = { ...reconcileDeskWindows(local, lastDrawing || JSON.parse(baseline), JSON.parse(raw), names, raw === baseline), raw, local };
      return staged.joined;
    } catch { /* Preserve the stale window separately when a merge is unsafe. */ }
    return local;
  };
  let lastCopySaved = null;
  const current = () => {
    try { return read() === baseline; } catch { return false; }
  };
  const protect = snapshot => {
    if (staged?.joined === snapshot) {
      try { if (staged.raw === read()) return false; } catch { /* Preserve locally. */ }
    }
    if (!lastDrawing && current()) return false;
    let kept = false;
    try { recovery.saveWindowCopy(JSON.stringify(snapshot)); kept = true; } catch { /* Never fall through to the shared record. */ }
    if (lastCopySaved !== kept) {
      lastCopySaved = kept;
      notify(kept);
    }
    return true;
  };
  const record = key => {
    const copy = recovery.get(key);
    if (copy?.reason !== 'desk-window-conflict') return null;
    try {
      const state = hydrateCompactedDeskSnapshot(JSON.parse(copy.raw));
      if (!state?.agenda?.id || state.unreadable || !Array.isArray(state.cards)) return null;
      return { generation: key, local: true, createdAt: copy.savedAt, state, preview: deskStatePreview(state) };
    } catch { return null; }
  };
  const rows = () => recovery.list().filter(copy => copy.reason === 'desk-window-conflict').flatMap(copy => {
    const item = record(copy.key);
    if (!item) return [];
    const [row] = deskGenerationRows({ generations: [{ ...item.preview, generation: copy.key, createdAt: copy.savedAt }] });
    return [{ ...row, reason: '이전 책상 복구 기록', local: true }];
  });
  const accepted = snapshot => {
    baseline = JSON.stringify(snapshot);
    lastCopySaved = null;
    if (taking) { taking = false; recovery.keepWindowCopy(); } // a later conflict starts a copy of its own
    if (staged?.joined === snapshot) {
      lastDrawing = staged.local;
      names = staged.names;
      staged = null;
    }
  };
  // The person chose a kept copy over the shared Desk: the next save replaces the Desk instead of joining it. Chat is still joined.
  const takeOver = () => { taking = true; };
  return { current, prepare, protect, accepted, rows, record, takeOver, isMine: key => recovery.isWindowCopy(key), get copySaved() { return lastCopySaved === true; } };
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
    key && (key === '__proto__' || PRIVATE_KEY_SET.has(String(key).toLowerCase().replace(/[_-]/g, ''))) ? undefined : part)));
}

/** Same content, same key, as the store compares it: key order and savedAt do not count. */
function boardContentKey(body) {
  const { savedAt, ...content } = storeSafeCopy(body) || {};
  const text = JSON.stringify(content, (_key, part) => (isPlainObject(part)
    ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return `${text.length}:${(a ^ (a >>> 16)) >>> 0}:${(b ^ (b >>> 13)) >>> 0}`;
}

/** The Board list can rename a Board after its save; anything else that differs is another save. */
function sameBoardButName(a, b) {
  const unnamed = body => boardContentKey({ ...body, agenda: { ...body?.agenda, title: null } });
  return unnamed(a) === unnamed(b);
}

/** Only what the Desk drawing depends on: panning, the Board label and Chat text are left out. */
export function deskLayoutKey(state) {
  return JSON.stringify([
    state?.cards || [],
    state?.shapes || [],
    state?.boardProjections?.projections || {},
    state?.entityFrames || null,
    state?.canvasConnectors || null,
    state?.groups || [],
    state?.annotations || [],
    state?.desk?.collapsedViewIds || [],
  ]);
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
      try {
        const entryMeta = Object.hasOwn(meta, boardId) ? meta[boardId] : null;
        const rawOrder = Number(entryMeta?.updatedAt || body.savedAt || 0);
        const safeBody = storeSafeCopy(body);
        const serialized = JSON.stringify(safeBody);
        if (textBytes(serialized) > DESK_STORE_LIMITS.boardBodyBytes) return null;
        return { boardId, title: entryMeta?.title, body: safeBody, order: Number.isFinite(rawOrder) ? rawOrder : 0 };
      } catch { return null; }
    })
    .filter(Boolean)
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
    .map(projection => sanitizeRecoveryText(projection?.title)).filter(Boolean))];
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
  const title = sanitizeRecoveryText(body?.agenda?.title) || '보드';
  return { title, cardCount: cards.length, shapeCount: shapes.length, kinds: cardKindsText(cards) };
}

function storeTitle(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.normalize('NFC').trim();
  const length = Array.from(text).length;
  // search() starts at 0 every time; test() on these shared /g patterns goes on from the last name that matched.
  return length && length <= 80 && text.search(RECOVERY_UNSAFE_CTRL_RE) < 0 && text.search(RECOVERY_LONE_SURROGATE_RE) < 0 ? text : undefined;
}

export const DESK_STORE_NOTICES = Object.freeze({
  importFailed: '이전 책상과 보드 기록을 새 저장소로 옮기지 못했습니다. 지금처럼 이 컴퓨터 설정에 계속 저장합니다.',
  importSkipped: count => `보드 ${count}개는 크기나 이름 때문에 새 저장소로 옮기지 않고 이 컴퓨터 설정에만 남겨 두었습니다.`,
  deskTooLarge: '책상이 너무 커서 복구 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.',
  deskPrivate: '보호가 필요한 값이 들어 있어 이번 책상은 이 컴퓨터 설정에만 저장했습니다.',
  deskFailed: '책상을 복구 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.',
  boardFailed: '보드를 버전 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.',
});

/** Which open window carries on with each unsent Board save; one Map for all windows of this run. */
export const boardSaveClaims = new Map();

/**
 * createDeskStoreSync({request, readRawDesk, readAgendaStore, now, onNotice, onChange})
 * readBoardMarks/writeBoardMarks keep, beside the Board list, the version each
 * Board was made on and which saves the store does not have yet, for the next
 * start. boardClaims is shared by the windows of one run, so that one of them
 * (isOpen) carries on with an unsent save.
 * request(method, path, body?, {timeoutMs}) → {status, body}; it throws when
 * the bridge cannot be reached (offline, timeout). Every method resolves; none
 * throws to the screen. A result with stored:'prefs' means only the
 * preference value holds this save.
 */
export function createDeskStoreSync({ request, readRawDesk = () => null, readAgendaStore = () => null, now = Date.now,
  canPublish = () => true, readBoardMarks = () => null, writeBoardMarks = () => {}, boardClaims = new Map(), isOpen = () => true,
  onNotice = () => {}, onChange = () => {}, saveTimeoutMs = 15000, importTimeoutMs = 60000, retryAfterMs = 30000 } = {}) {
  if (typeof request !== 'function') throw new TypeError('request is required');
  const status = { mode: 'unknown', generation: null, lastSavedAt: null, lastError: null, imported: null };
  const heads = new Map();
  const basis = new Map(); // boardId → the head this window's Board was made on; a reconnect alone does not move it
  const unsent = new Map(); // boardId → its newest save until the store has it, with the head it was made on
  const lost = new Map(); // boardId → Map(content key → save order) of saves sent without an answer: the store may hold one of them
  const noticed = new Set();
  let available = false, lastHandshakeAt = -Infinity, lastLayout = null;
  // A reconnect can report the same Desk generation but owns different pending work.
  const newConnection = () => ({ boardSaves: new Map(), savedHeads: new Map(), deskEpoch: 0 });
  let connection = newConnection();
  let saveOrder = 0;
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
    if (noticed.size >= 128) noticed.delete(noticed.values().next().value);
    noticed.add(key);
    try { onNotice(message); } catch { /* Same. */ }
  };
  const safeReadAgendaStore = () => { try { return readAgendaStore(); } catch { return null; } };
  const safeReadRawDesk = () => { try { return readRawDesk(); } catch { return null; } };
  const readMarks = () => { try { const marks = readBoardMarks(); return isPlainObject(marks) ? marks : {}; } catch { return {}; } };
  const savedTime = body => (Number.isFinite(body?.savedAt) ? body.savedAt : 0);
  // The version a Board was made on outlives this window. Read as the window opens, with the Board list it shows:
  // what another window saves before this one connects has not been seen here.
  const marksAtOpen = readMarks();
  let connectedBefore = false;
  for (const [boardId, mark] of Object.entries(marksAtOpen)) {
    if (Number.isSafeInteger(mark?.rev)) basis.set(boardId, mark.rev);
    if (mark?.unsent === true && !boardClaims.get(boardId)?.()) rememberLost(boardId, mark.lost, 0);
  }
  // A build without marks saves a Board and leaves its mark behind. The Board list then holds a later save than the
  // mark: a head with that same content has been seen here.
  const savedPastMark = new Map(Object.entries(safeReadAgendaStore()?.agendas || {})
    .filter(([boardId, body]) => marksAtOpen[boardId] && savedTime(body) > (marksAtOpen[boardId].at ?? 0)));
  function rememberLost(boardId, keys, order) {
    if (Array.isArray(keys) && keys.length) lost.set(boardId, new Map(keys.map(key => [key, order])));
  }
  function markBoard(boardId, body, rev = basis.get(boardId)) {
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId)) return;
    const marks = readMarks(), save = unsent.get(boardId);
    const at = body ? savedTime(body) : now();
    if (marks[boardId]?.at > (save ? savedTime(save.body) : at)) return; // another window saved after this
    if (save) marks[boardId] = { rev: save.base, at: savedTime(save.body), unsent: true, lost: [...(lost.get(boardId) || new Map()).keys()], ...(save.refused ? { refused: true } : {}) };
    else if (Number.isSafeInteger(rev)) marks[boardId] = { rev, at };
    else delete marks[boardId];
    try { writeBoardMarks(marks); } catch { /* The Board list itself is already saved. */ }
  }
  /**
   * Saves the last run, or a window closed since, could not send. A window that was already open
   * then has not seen them: it only passes them on (order Infinity) and its own Board stays where it was.
   */
  function takeUnsent() {
    const marks = Object.entries(readMarks()).filter(([boardId, mark]) => mark?.unsent === true && !unsent.has(boardId) && !boardClaims.get(boardId)?.());
    if (!marks.length) return;
    const list = safeReadAgendaStore();
    for (const [boardId, mark] of marks) {
      const body = list?.agendas?.[boardId];
      if (!body) continue;
      boardClaims.set(boardId, isOpen);
      const rev = Number.isSafeInteger(mark.rev) ? mark.rev : null;
      const order = marksAtOpen[boardId]?.at === mark.at ? 0 : Infinity;
      if (order === 0) { if (rev === null) basis.delete(boardId); else basis.set(boardId, rev); }
      rememberLost(boardId, mark.lost, order);
      unsent.set(boardId, { body, title: list.meta?.[boardId]?.title, order, from: [], base: rev, late: mark.refused !== true, refused: mark.refused === true, sending: null, before: null });
    }
  }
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
      const checked = deskImportBody({ rawDesk: safeReadRawDesk(), agendaStore: safeReadAgendaStore(), reportOversizedDesk: true });
      if (checked?.deskTooLarge) notice('desk-too-large', DESK_STORE_NOTICES.deskTooLarge);
    }
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    if (current.body?.generation == null && current.body?.lastImport == null) {
      const prepared = deskImportBody({ rawDesk: safeReadRawDesk(), agendaStore: safeReadAgendaStore() });
      if (prepared) {
        const carried = new Map(unsent);
        const imported = await call('POST', '/v1/desk/import', prepared.body, { timeoutMs: importTimeoutMs });
        if (owner !== connection) return { ready: false, mode: owner.closed };
        if (!ok(imported)) {
          if (unreachable(imported)) return fallback(imported);
          // 413, 400 (unreadable, private field) or a Board limit: keep preferences only.
          set({ mode: 'import-failed', lastError: codeOf(imported) });
          notice('import-failed', DESK_STORE_NOTICES.importFailed);
          return { ready: false, mode: 'import-failed' };
        }
        const importedBoards = Array.isArray(imported.body?.boards) ? imported.body.boards : [];
        for (const board of importedBoards) {
          const save = carried.get(board?.boardId);
          if (board?.status !== 'imported' || !save || unsent.get(board.boardId) !== save) continue;
          unsent.delete(board.boardId);
          if (Number.isSafeInteger(board.revision)) basis.set(board.boardId, board.revision);
          markBoard(board.boardId, save.body, board.revision);
        }
        status.imported = { desk: imported.body?.desk?.status || null, boards: importedBoards.map(board => board?.status ?? null) };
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
    for (const board of Array.isArray(boards.body?.boards) ? boards.body.boards : []) {
      if (typeof board?.boardId === 'string' && DESK_STORE_BOARD_ID.test(board.boardId)) rememberHead(owner, board.boardId, board.headRevision);
    }
    takeUnsent();
    // Only a Board from before the marks existed starts from the head. One that came later is compared by what it was made from.
    if (!connectedBefore) for (const [boardId, head] of heads) if (!basis.has(boardId) && !unsent.has(boardId) && marksAtOpen[boardId]?.unsent !== true) basis.set(boardId, head);
    connectedBefore = true;
    // Versions only go up. A lower or missing head is another store (rebuilt or restored), not a change to this Board.
    const inStore = (boardId, rev) => (rev === null || heads.get(boardId) >= rev ? rev : heads.get(boardId) ?? null);
    for (const [boardId, rev] of basis) {
      if (inStore(boardId, rev) === null) basis.delete(boardId);
      else basis.set(boardId, inStore(boardId, rev));
    }
    for (const [boardId, save] of unsent) save.base = inStore(boardId, save.base);
    const marks = readMarks(), unmarked = [...basis].filter(([boardId]) => !marks[boardId]);
    if (unmarked.length) try { writeBoardMarks({ ...marks, ...Object.fromEntries(unmarked.map(([boardId, rev]) => [boardId, { rev }])) }); } catch { /* Same as markBoard. */ }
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
    // A queued write can outlive ownership of the shared preference.
    if (!canPublish()) return { conflict: true };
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
    if (!canPublish()) return { conflict: true };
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
    if (!canPublish()) return { conflict: true };
    if (!ready()) return { unavailable: true };
    if (!Number.isSafeInteger(id) || id < 1) return { missing: true };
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
    if (owner !== connection) return { unavailable: true };
    if (!ok(current) || !isPlainObject(current.body?.state)) return { error: codeOf(current) };
    const state = hydrateCompactedDeskSnapshot(current.body.state);
    if (state?.unreadable) return { error: state.compactError || 'DESK_STATE_UNREADABLE' };
    const restoredGen = response.body?.generation;
    const currentGen = current.body?.generation;
    if (!Number.isSafeInteger(restoredGen) || !Number.isSafeInteger(currentGen)) {
      return { error: 'DESK_GENERATION_CONFLICT' };
    }
    if (currentGen !== restoredGen) {
      if (currentGen > restoredGen) set({ generation: currentGen });
      return { conflict: true, generation: currentGen, restoredGeneration: restoredGen };
    }
    const result = { restored: true, generation: currentGen, unchanged: response.body?.unchanged === true, state };
    lastLayout = null;
    // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
    lastTooLargeKey = null;
    // EGD-DESK-AUTOSAVE-413-NOTICE-END
    set({ generation: currentGen, lastSavedAt: now() });
    return result;
  }

  function rememberSent(boardId, body, order) {
    try { lost.set(boardId, new Map([...lost.get(boardId) || [], [boardContentKey(body), order]].slice(-8))); } catch { /* An unreadable body was never sent. */ }
  }

  async function putBoard(boardId, body, title, expectedRevision, order) {
    const owner = connection;
    const name = storeTitle(title);
    const payload = { body: storeSafeCopy(body), expectedRevision, ...(name ? { title: name } : {}) };
    const response = await call('PUT', `/v1/boards/${encodeURIComponent(boardId)}`, payload, { timeoutMs: saveTimeoutMs });
    if (ok(response)) {
      const head = response.body?.board?.headRevision ?? response.body?.revision;
      rememberHead(owner, boardId, head);
      lost.delete(boardId);
      if (Number.isSafeInteger(head) && order !== Infinity) {
        if (!(owner.savedHeads.get(boardId)?.head > head)) owner.savedHeads.set(boardId, { head, order });
        basis.set(boardId, Math.max(head, basis.get(boardId) ?? head));
        // A save made while this one was on its way is built on it.
        const next = unsent.get(boardId);
        if (next && next.base === expectedRevision) next.base = head;
      }
      return { stored: 'both', revision: response.body?.revision ?? null, headRevision: head ?? null,
        unchanged: response.body?.unchanged === true, boardCreated: response.body?.boardCreated === true };
    }
    if (response.status === 409 && response.body?.code === 'BOARD_REVISION_CONFLICT') {
      return { stored: 'prefs', conflict: true, headRevision: response.body.headRevision ?? null };
    }
    if (unreachable(response)) {
      rememberSent(boardId, payload.body, order);
      if (owner === connection) set({ mode: 'offline', lastError: codeOf(response) });
      return { stored: 'prefs', offline: true };
    }
    const failed = { stored: 'prefs', error: codeOf(response), ...(response.status < 500 ? { refused: true } : {}) };
    if (owner !== connection) return failed;
    set({ lastError: codeOf(response) });
    notice(`board-failed:${codeOf(response)}`, DESK_STORE_NOTICES.boardFailed);
    return failed;
  }

  /** Board save (saveCurrentAgendaState): built on the version this window's Board was made on, null for a new Board. */
  async function sendBoard(boardId, save, earlier) {
    if (!ready()) return notReady();
    if (!DESK_STORE_BOARD_ID.test(boardId || '')) return { stored: 'prefs', skipped: 'board-id' };
    return putOnOwnHead(boardId, save.body, save.title, save.base, { earlier, order: save.order, from: save.from });
  }
  /** A head this window wrote is not a change made elsewhere: an earlier save in a row, or one whose answer was lost. */
  async function putOnOwnHead(boardId, body, title, expected, { earlier, order, from }) {
    const owner = connection;
    try {
      let result = await putBoard(boardId, body, title, expected, order), checked = false;
      if (result.conflict) await earlier;
      while (result.conflict) {
        const mine = owner.savedHeads.get(boardId);
        let next = mine?.head >= result.headRevision && mine.head !== expected ? mine.head : null;
        if (next !== null && (mine.order > order || order === Infinity)) return { stored: 'prefs', superseded: true }; // a newer save is already there
        if (next === null && !checked) {
          checked = true;
          next = await ownHead(boardId, order, from, body);
          if (next === null && owner.savedHeads.get(boardId) !== mine) continue;
        }
        if (owner !== connection || next === undefined) return { stored: 'prefs', offline: true };
        if (next === null) break;
        expected = next;
        result = await putBoard(boardId, body, title, expected, order);
      }
      return result;
    } catch { return { stored: 'prefs', error: 'BOARD_BODY_UNREADABLE' }; }
  }
  /** The store's head when it holds exactly what this window sent, up to this save, without hearing back, or what its Board was made from; else null. undefined when it could not be read. */
  async function ownHead(boardId, order, from, mine) {
    const keys = lost.get(boardId);
    if (!keys && !from.length) return null;
    const latest = await latestBoard(boardId);
    if (latest.error || latest.unavailable) return undefined;
    if (!latest.body || !Number.isSafeInteger(latest.headRevision)) return null;
    const key = boardContentKey(latest.body);
    // Only the name differs: a later name from elsewhere stands unless this save already has it.
    const name = body => body?.agenda?.title, theirs = name(latest.body);
    const seen = body => sameBoardButName(body, latest.body)
      && (name(body) === theirs || name(mine) === theirs || !(savedTime(latest.body) > savedTime(body)));
    return keys?.get(key) <= order || from.some(seen) ? latest.headRevision : null;
  }
  function saveBoard(boardId, body, options = {}) {
    const { boardSaves } = connection, prior = unsent.get(boardId), order = ++saveOrder;
    const save = { body, title: options.title, order, from: [...new Set([prior?.from[0], options.from || savedPastMark.get(boardId)])].filter(Boolean), base: basis.get(boardId) ?? prior?.base ?? null, late: false, sending: null,
      before: prior && (prior.sending || prior.before) ? Promise.all([prior.sending, prior.before]).then(() => {}) : null };
    unsent.set(boardId, save);
    if (prior?.sending) rememberSent(boardId, prior.body, prior.order); // the app may close before its answer
    boardClaims.set(boardId, isOpen);
    markBoard(boardId, body);
    return trackUnsent(boardId, save, sendBoard(boardId, save, boardSaves.get(boardId)));
  }
  function trackUnsent(boardId, save, pending) {
    const settled = pending.then(result => {
      save.sending = null;
      save.late = result.offline === true || Boolean(result.mode);
      save.refused = result.refused === true || result.error === 'BOARD_BODY_UNREADABLE'; // the next start does not send it again by itself
      if (unsent.get(boardId) === save && (result.stored === 'both' || result.superseded || result.skipped)) unsent.delete(boardId);
      if (!unsent.has(boardId) && boardClaims.get(boardId) === isOpen) boardClaims.delete(boardId);
      markBoard(boardId, save.body, result.stored === 'both' ? result.headRevision : undefined);
      return result;
    });
    save.sending = settled;
    return trackBoardSave(boardId, settled);
  }
  /**
   * Sends the newest save the store does not have once more, as the Board list on this PC holds it now.
   * Never over a head it was not made on. null when there is nothing to send.
   */
  async function resendBoard(boardId, { lateOnly = false } = {}) {
    const save = unsent.get(boardId);
    if (!save) return null;
    const { sending } = save;
    if (sending || save.before) {
      const [sent] = await Promise.all([sending, save.before]);
      if (sent?.stored === 'both') return sent;
      save.before = null;
      return resendBoard(boardId, { lateOnly });
    }
    if (lateOnly && !save.late) return null;
    if (!ready()) return notReady();
    const list = safeReadAgendaStore();
    const local = list?.agendas ? list.agendas[boardId] : save.body;
    if (!local || local.savedAt < save.body?.savedAt) { unsent.delete(boardId); markBoard(boardId, save.body); return null; }
    if (local.savedAt !== save.body?.savedAt && !sameBoardButName(local, save.body)) {
      save.late = false; // the list holds another window's save: that window sends it, this one asks at its next save
      return { stored: 'prefs' };
    }
    return trackUnsent(boardId, save, putOnOwnHead(boardId, local, list?.meta?.[boardId]?.title || save.title, save.base, { order: save.order, from: save.from }));
  }
  /** The person opened this version instead of their own: the next save is built on exactly this one. */
  function openedLatestBoard(boardId, head) {
    unsent.delete(boardId);
    lost.delete(boardId);
    if (!Number.isSafeInteger(head)) return;
    heads.set(boardId, head);
    basis.set(boardId, head);
    markBoard(boardId);
  }
  /** After a reconnect: Boards saved while the connection was down go to the version history, each once. */
  function sendLateBoards(run = (_boardId, send) => send()) {
    return Promise.all([...unsent].filter(([, save]) => save.late || save.sending)
      .map(([boardId]) => run(boardId, () => resendBoard(boardId, { lateOnly: true }))));
  }
  function trackBoardSave(boardId, pending) {
    const { boardSaves } = connection;
    boardSaves.set(boardId, pending);
    void pending.then(() => { if (boardSaves.get(boardId) === pending) boardSaves.delete(boardId); });
    return pending;
  }
  /** RT-03: the newest save of this Board still on its way (null when none), so an export waits for it. */
  function pendingBoardSave(boardId) {
    return connection.boardSaves.get(boardId) || null;
  }

  /** After a conflict the person chose to keep theirs: a new version on top of the latest head. */
  function saveBoardAsNewVersion(boardId, body, options = {}) {
    const save = unsent.get(boardId);
    return trackBoardSave(boardId, sendNewVersion(boardId, body, options).then(result => {
      if (result.stored === 'both' && unsent.get(boardId) === save && !save?.sending) unsent.delete(boardId);
      markBoard(boardId, body);
      return result;
    }));
  }
  async function sendNewVersion(boardId, body, { title, headRevision } = {}, order = ++saveOrder) {
    if (!ready()) return notReady();
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId)) return { stored: 'prefs', skipped: 'board-id' };
    try { return await putBoard(boardId, body, title, Number.isSafeInteger(headRevision) ? headRevision : (heads.get(boardId) ?? null), order); }
    catch { return { stored: 'prefs', error: 'BOARD_BODY_UNREADABLE' }; }
  }

  async function latestBoard(boardId) {
    if (!ready()) return { unavailable: true };
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId)) return { missing: true };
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
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId)) return { error: 'INVALID_BOARD_ID', topics: [] };
    const response = await call('GET', `/v1/boards/${encodeURIComponent(boardId)}/place-topics`);
    if (!ok(response)) return { error: codeOf(response), topics: [] };
    return { topics: Array.isArray(response.body?.topics) ? response.body.topics : [] };
  }

  async function boardRevisions(boardId, { before } = {}) {
    if (!ready()) return { unavailable: true, rows: [] };
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId)) return { missing: true, rows: [], revisions: [], headRevision: null };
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
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId) || !Number.isSafeInteger(revision) || revision < 1) return { missing: true };
    const response = await call('GET', `/v1/boards/${encodeURIComponent(boardId)}/revisions/${revision}`);
    if (response.status === 404) return { missing: true };
    if (!ok(response)) return { error: codeOf(response) };
    return { ...response.body, preview: boardBodyPreview(response.body?.body) };
  }

  /** Publish an earlier version as a new version; the head moves forward, never back. */
  async function revertBoard(boardId, revision) {
    if (!ready()) return { unavailable: true };
    if (typeof boardId !== 'string' || !DESK_STORE_BOARD_ID.test(boardId) || !Number.isSafeInteger(revision) || revision < 1) return { missing: true };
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
    if (Number.isSafeInteger(response.body?.revision)) basis.set(boardId, response.body.revision);
    unsent.delete(boardId);
    lost.delete(boardId);
    markBoard(boardId);
    return { reverted: true, revision: response.body?.revision ?? null, revertedFrom: response.body?.revertedFrom ?? null,
      unchanged: response.body?.unchanged === true };
  }

  /**
   * RT-03: after a .egdesk import wrote the store, read it back before the next
   * autosave: the Desk to draw (state null when the import left it alone) and
   * the Board heads, so later saves build on the imported versions.
   */
  async function reloadAfterImport({ desk = true, expectedGeneration = null } = {}) {
    if (!ready()) return { unavailable: true };
    const owner = connection;
    let generation = status.generation;
    let state = null;
    let deskFailure = null;
    if (desk) {
      const current = await call('GET', '/v1/desk/current');
      if (owner !== connection) return { unavailable: true };
      let currentGen = null;
      if (!ok(current) || !isPlainObject(current.body?.state)) {
        deskFailure = { error: codeOf(current) };
      } else {
        state = hydrateCompactedDeskSnapshot(current.body.state);
        if (state?.unreadable) {
          deskFailure = { error: state.compactError || 'DESK_STATE_UNREADABLE' };
          state = null;
        } else {
          currentGen = current.body?.generation;
          if (Number.isSafeInteger(expectedGeneration)) {
            if (!Number.isSafeInteger(currentGen)) {
              state = null;
              deskFailure = { error: 'DESK_GENERATION_CONFLICT' };
            } else if (currentGen !== expectedGeneration) {
              const knownGen = Number.isSafeInteger(status.generation) ? status.generation : 0;
              if (currentGen > Math.max(expectedGeneration, knownGen)) set({ generation: currentGen });
              state = null;
              deskFailure = { conflict: true, generation: currentGen, expectedGeneration };
            }
          }
        }
      }
      if (!deskFailure) {
        owner.deskEpoch += 1;
        owner.queued = null;
        lastLayout = null;
        // EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN
        lastTooLargeKey = null;
        // EGD-DESK-AUTOSAVE-413-NOTICE-END
        generation = currentGen ?? status.generation;
        set({ generation, lastSavedAt: now() });
      }
    }
    if (owner !== connection) return { unavailable: true };
    const boards = await call('GET', '/v1/boards');
    if (owner !== connection) return { unavailable: true };
    if (ok(boards)) {
      for (const board of Array.isArray(boards.body?.boards) ? boards.body.boards : []) {
        if (typeof board?.boardId === 'string' && DESK_STORE_BOARD_ID.test(board.boardId)) rememberHead(owner, board.boardId, board.headRevision);
      }
    }
    if (deskFailure) return deskFailure;
    if (!ok(boards)) return { error: codeOf(boards), state };
    return { reloaded: true, state, generation: owner === connection ? status.generation : generation };
  }

  return {
    observeBridge, markOffline, saveDesk, generations, generation, restoreGeneration, reloadAfterImport,
    saveBoard, pendingBoardSave, sendLateBoards, resendBoard, openedLatestBoard, saveBoardAsNewVersion, latestBoard, placeTopics, boardRevisions, boardRevision, revertBoard,
    status: snapshot, knownHead: boardId => heads.get(boardId) ?? null,
  };
}
