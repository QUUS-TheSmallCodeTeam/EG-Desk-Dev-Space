import { explicitBridgePort, rebaseBridgeUrl } from './EGDeskBridgePort.sys.mjs';
// Round j (L71, flag EGDESK_MEMBRAIN_ONTOLOGY, default off): the small confirmation line under an answer when the person reported that
// a plan is done or dropped ("회사 서버를 서버 랙으로 옮겼어"). Pure rules and a controller with injected fetch; the screen
// (eg-desk-surface.uc.js) only draws the chip and passes plain values in.
//
// When the line appears is the decision model's call: the bridge marks the turn's decisionContext activity with detail.timelineUpdate
// only when the turn-context answer_type was 'timeline_update'. No word matching here. The line's sentence is the bridge's fixed
// planTimelineTransition sentence; this module adds only the words below.

// Every new person-facing word of this flow. '확인' '닫기' '되돌리기' and the failure sentence are existing words;
// the two marked [new] have no earlier use (not approved yet).
export const MEMBRAIN_TEXT = Object.freeze({
  confirm: '확인',
  dismiss: '닫기',
  decline: '아니요',                                  // existing wording (EGDeskBoardMembership: '넣기' / '아니요')
  undo: '되돌리기',
  running: '반영 중…',                                // [new] (pattern of '로그인 중…')
  done: '반영했습니다',                                // [new]
  failed: '저장하지 못했습니다. 다시 시도하세요.',      // existing wording
  promote: '공통으로 올리기',                         // [new] round l (L104): shown only for an Agent-only proposal (flag EGDESK_ONTOLOGY_AGENT_SCOPE); same word as helper AGENT_SCOPE_TEXT.promote
});

export const BRIDGE_BASE = rebaseBridgeUrl('http://127.0.0.1:39218', explicitBridgePort(globalThis.Services?.prefs)); // pref egdesk.bridge.port, default 39218
export const JOB_POLL_MS = 600;
export const JOB_POLL_MAX = 200;
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;
const MB_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;
const MB_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const MB_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const MB_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const MB_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const MB_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const MB_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const MB_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const MB_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const MB_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const MB_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;
const MB_PROHIBITED_POLICIES = new Set(['prohibited', 'forbidden', 'forbid', 'do_not_remember', 'tombstone', 'tombstoned']);

function safeMbStr(value) {
  if (value === null || value === undefined || typeof value === 'symbol') return '';
  if (typeof value === 'string') return value;
  try { return String(value); } catch { return ''; }
}

function redactMbSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !MB_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(MB_SECRET_PEM_RE, placeholder)
    .replace(MB_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(MB_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(MB_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(MB_SECRET_JWT_RE, placeholder)
    .replace(MB_SECRET_TOKEN_RE, placeholder)
    .replace(MB_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(MB_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(MB_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function sanitizeMbText(value) {
  if (typeof value !== 'string' || !value) return '';
  return redactMbSecrets(value.replace(MB_UNSAFE_CTRL_RE, '').replace(MB_LONE_SURROGATE_RE, '')).trim();
}

function isProhibitedRecord(obj) {
  if (!obj || typeof obj !== 'object') return false;
  try {
    if (obj.prohibited === true || obj.forbidden === true || obj.doNotRemember === true || obj.tombstoned === true || obj.tombstone === true) return true;
    for (const field of ['memoryPolicy', 'policy', 'state', 'status']) {
      const val = typeof obj[field] === 'string' ? obj[field].trim().toLowerCase() : '';
      if (val && MB_PROHIBITED_POLICIES.has(val)) return true;
    }
    return false;
  } catch { return true; }
}

function setBoundedMap(map, key, value, max) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

function safeAvatarPhotoUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || MB_UNSAFE_CTRL_RE.test(trimmed) || MB_LONE_SURROGATE_RE.test(trimmed)) return null;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return trimmed;
  if (/^(?:https?|file|chrome|blob):/i.test(trimmed)) return trimmed;
  return null;
}

/** True only while the bridge lists the capability (EGDESK_MEMBRAIN_ONTOLOGY=on). */
/** True only while the bridge lists the creation capability (EGDESK_MEMBRAIN_CREATE=on besides the ontology flag). */
export const membrainCreateEnabled = bridgeState => bridgeState?.capabilities?.membrainCreate === true;

export const membrainUiEnabled = bridgeState => bridgeState?.capabilities?.membrainOntology === true;

/** The decisionContext activity the bridge marked for a plan-change report, or null. */
export function timelineUpdateActivity(run) {
  return (run?.activities || []).find(a => a?.kind === 'decisionContext' && a.detail?.timelineUpdate === true) || null;
}

/** What to send to propose for this run: the person's last message and the turn identity. Null unless the finished run was marked. */
// Round l (L101, create: the bridge lists capabilities.membrainCreate): every finished turn may be a creation report, so the mark is not needed; the decision model still decides there.
export function proposeRequest({ run, messages, create = false } = {}) {
  if (!run || run.status !== 'completed' || (create !== true && !timelineUpdateActivity(run))) return null;
  if (!run.conversationId || !run.runId || !run.answerId) return null;
  const user = (Array.isArray(messages) ? messages : []).filter(m => m?.role === 'user').at(-1);
  const message = safeMbStr(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  return { message, turn: { conversationId: run.conversationId, runId: run.runId, answerId: run.answerId } };
}

// Flag EGDESK_MEMBRAIN_AUTO: the bridge already confirmed (result.auto) or reverted by the person's words; the chip is a one-line receipt, never a question.
const receiptText = result => sanitizeMbText(result?.receiptText);
export const MEMBRAIN_FAIL_TEXT = Object.freeze({ line: '기억하려 했지만 남기지 못했습니다',
  // Antigravity never writes the words of a new memory, so there it is not a failure that may pass: the person is told where to say it.
  antigravity: '기억하려 했지만 남기지 못했습니다. Antigravity 대화에서는 새 기억을 만들 수 없으니 Codex나 Claude 대화에서 말해 주세요.' });
export const MEMBRAIN_UNSURE_TEXT = Object.freeze({ line: '기억할 내용인지 확실하지 않아 남기지 않았습니다', keep: '기록하기' });
export const entryFromPropose = (result, unsure = false) => {
  if (!result || typeof result !== 'object' || isProhibitedRecord(result)) return { status: 'none' };
  if (unsure === true && result.status === 'uncertain' && typeof result.unsure?.token === 'string' && result.unsure.token) {
    return { status: 'unsure', token: result.unsure.token };
  }
  const rt = receiptText(result);
  if (result.auto === true && result.jobId && rt) return { status: 'auto', jobId: result.jobId, text: rt };
  if (result.status === 'reverted' && rt) return { status: 'receipt', text: rt };
  const ct = sanitizeMbText(result.confirmText);
  if (result.status === 'proposal' && result.proposalId && ct) {
    return { status: 'proposal', proposalId: result.proposalId, text: ct, ...(result.scope === 'agent' ? { scope: 'agent' } : {}) };
  }
  return { status: 'none' };
};

/** The same chip as one quiet record line: what is already written carries only its undo. A question keeps a way to say no, and a failure a way to put it away. */
export function quietChipView(entry) {
  const view = chipView(entry);
  if (!view) return null;
  if (view.tone === 'ask') return { ...view, buttons: view.buttons.map(button => button.id === 'dismiss' ? { ...button, label: MEMBRAIN_TEXT.decline } : button) };
  return view.tone === 'done' ? { ...view, buttons: view.buttons.filter(button => button.id !== 'dismiss') } : view;
}

/** The chip's content for an entry: { text, tone, buttons: [{ id, label }] } or null when nothing is shown. */
export function chipView(entry) {
  switch (entry?.status) {
    case 'proposal': return { text: entry.text, tone: 'ask', buttons: [{ id: 'confirm', label: MEMBRAIN_TEXT.confirm }, ...(entry.scope === 'agent' ? [{ id: 'promote', label: MEMBRAIN_TEXT.promote }] : []), { id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    case 'receipt': return { text: entry.text, tone: 'done', buttons: [] };
    case 'running': return { text: MEMBRAIN_TEXT.running, tone: 'working', buttons: [] };
    case 'done': return { text: typeof entry.doneText === 'string' && entry.doneText ? entry.doneText : MEMBRAIN_TEXT.done, tone: 'done', buttons: entry.changeId ? [{ id: 'undo', label: MEMBRAIN_TEXT.undo }, { id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] : [{ id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    // '기록하기' that can no longer be pressed again (no token left) does not say to try again.
    case 'failed': return { text: entry.kept && !entry.token ? MEMBRAIN_FAIL_TEXT.line : MEMBRAIN_TEXT.failed, tone: 'error', buttons: [{ id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    default: return null;
  }
}

/**
 * createMembrainController({ fetch, invalidate, refreshOntology, sleep? })
 *   invalidate(): redraw the chat; refreshOntology(): reload the open ontology windows.
 */
/**
 * makeSleep(scope?) → ms => Promise. A .sys.mjs has no window, and a bare setTimeout is undefined in Firefox's system scope
 * (round j iso run: the first job poll threw, so every confirmation looked failed while the bridge job went on and wrote).
 * Node and windows have scope.setTimeout; Firefox's system scope gets the timer from Timer.sys.mjs; with neither it resolves at once.
 */
export function makeSleep(scope = globalThis) {
  return ms => new Promise(resolve => {
    let timer = typeof scope?.setTimeout === 'function' ? scope.setTimeout.bind(scope) : null;
    if (!timer) { try { timer = scope?.ChromeUtils?.importESModule?.('resource://gre/modules/Timer.sys.mjs')?.setTimeout ?? null; } catch { timer = null; } }
    if (typeof timer === 'function') timer(resolve, ms); else resolve();
  });
}

export const RECEIPT_RETRY_MS = 5000;
export const RECEIPT_VALUE_MARK = ' · '; // lane RCPTVALUE: the same separator the receipt line already uses between its parts

// Lane ONTOLINK (flag EGDESK_MEMBRAIN_AUTO, philosophy P2: a quiet receipt that can be found again). The receipt line opens what it recorded in the ontology window,
// and the window links back to the answer that recorded it. Every new person-facing word of this lane (one place; not approved yet). None depends on a last syllable.
export const RECORD_LINK_TEXT = Object.freeze({
  openHint: '기억 지도에서 보기',      // hover/assistive name of the receipt link
  fromTalk: '이 대화에서 기록',        // the link in the ontology window back to the answer
  fromTalkHint: '기록한 답으로 이동',  // its hover/assistive name
  reverted: '되돌린 기록',            // state shown when the opened record was reverted
});
export const RECORD_FLASH_MS = 1600;
// Lane ONTOLINK2: how long the answer a record came from keeps its ring
export const RECORD_ANSWER_FLASH_MS = 1200;
const recordBox = rect => !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
const recordSafe = safe => !!safe && [safe.left, safe.top, safe.right, safe.bottom].every(Number.isFinite) && safe.right > safe.left && safe.bottom > safe.top;
// Lane ONTOLINK2: is an open window (world px) on screen enough that the camera should stay? Wholly inside the visible area, or at least 75% of its visible fitting width and
// height inside the safe area (so corner slivers or half-clipped cards still pan cleanly into view). Unusable input counts as shown: the camera never moves on a guess.
export function recordCardShown(rect, safe) {
  if (!recordBox(rect) || !recordSafe(safe)) return true;
  const w = Math.min(rect.x + rect.width, safe.right) - Math.max(rect.x, safe.left), h = Math.min(rect.y + rect.height, safe.bottom) - Math.max(rect.y, safe.top);
  if (!(w > 0 && h > 0)) return false;
  const needW = Math.min(rect.width, safe.right - safe.left) * 0.75, needH = Math.min(rect.height, safe.bottom - safe.top) * 0.75;
  return w >= needW && h >= needH;
}
// Lane ONTOLINK2: where the ontology window opens when a receipt in a Chat card asks for it and no such window is open. It never covers the Chat: its size is the room beside the
// Chat (never under the window's minimum, never over its usual size; as high as the Chat), and the spot is the Desk's own 'beside the opener' rule (placeBeside =
// SurfaceState.placeBesideOpener: right, left, below, above, free of every occupied rect). A spot on screen is preferred, at the minimum size when the first size has none.
// Nothing that exists is moved: occupied rects are only read. Null for unusable input (the caller then opens the window the usual way).
// The order, first that holds: an empty spot on screen (the room's size, then the minimum); an empty spot off screen that the camera can frame together with the Chat
// (frames(placed) === true, the Desk's paired camera); on a crowded Desk a spot beside the Chat that lies over another card (the new window is simply in front of it, as any
// window a person opens; that card keeps its place) on screen, then one the camera can frame with the Chat; last the first empty spot (the usual reveal then applies).
export function recordWindowPlacement({ opener, safe, occupied = [], gap = 24, base, placeBeside, frames = null } = {}) {
  if (!recordBox(opener) || !recordSafe(safe) || typeof placeBeside !== 'function' || !Number.isFinite(base?.width) || !Number.isFinite(base?.height) || !(base.width > 0 && base.height > 0) || !Number.isFinite(gap)) return null;
  const minWidth = Number.isFinite(base.minWidth) && base.minWidth > 0 ? Math.min(base.minWidth, base.width) : base.width;
  const minHeight = Number.isFinite(base.minHeight) && base.minHeight > 0 ? Math.min(base.minHeight, base.height) : base.height;
  const room = Math.max(safe.right - (opener.x + opener.width) - gap, opener.x - safe.left - gap);
  const size = { width: Math.round(Math.max(minWidth, Math.min(base.width, room))), height: Math.round(Math.max(minHeight, Math.min(base.height, safe.bottom - safe.top, opener.height))) };
  const others = (Array.isArray(occupied) ? occupied : []).filter(recordBox);
  const place = (at, around) => { try { const spot = placeBeside({ size: at, opener, safe, occupied: around, gap }); return recordBox(spot) ? spot : null; } catch { return null; } };
  const framed = spot => { try { return typeof frames === 'function' && frames({ x: spot.x, y: spot.y, width: spot.width, height: spot.height }) === true; } catch { return false; } };
  const small = { width: minWidth, height: minHeight };
  const free = [place(size, others), place(small, others)].filter(Boolean), over = others.length ? [place(small, [])].filter(Boolean) : [];
  const placed = free.find(spot => spot.inView) || free.find(framed) || over.find(spot => spot.inView) || over.find(framed) || free[0] || null;
  return placed ? { x: placed.x, y: placed.y, width: placed.width, height: placed.height, inView: placed.inView === true } : null;
}
const RECORD_ID_CHARS = 200;
const recordId = value => (typeof value === 'string' && value && value.length <= RECORD_ID_CHARS && !MB_UNSAFE_CTRL_RE.test(value) && !MB_LONE_SURROGATE_RE.test(value) ? value : '');
/** recordLink(stored) → { changeId, conceptId, snapshotId, reverted } for a stored receipt whose bridge row names a target, else null. */
export function recordLink(stored) {
  const target = stored?.target && typeof stored.target === 'object' ? stored.target : null;
  const conceptId = recordId(target?.conceptId), snapshotId = recordId(target?.snapshotId);
  if (!conceptId && !snapshotId) return null;
  return { changeId: recordId(stored.changeId), conceptId, snapshotId, reverted: stored.state === 'reverted' };
}
/**
 * linkReceipt(block, stored, open) → the words of the stored MemBrain line in a placed receipt block, turned into a quiet link (text with the link role, not a button), or null.
 * Only a stored record whose bridge row names a target is linked; the block and every other line stay exactly as placeReceipts made them. A click or Enter/Space calls open(link).
 */
export function linkReceipt(block, stored, open) {
  const link = recordLink(stored);
  if (!block || !link || typeof open !== 'function') return null;
  const line = Array.from(block.children || []).find(node => node?.dataset?.testid === 'chat-membrain-receipt' && node.dataset.state === (stored.state || 'recorded'));
  const words = line?.firstElementChild || line?.children?.[0] || null;
  if (!words || typeof words.setAttribute !== 'function' || typeof words.addEventListener !== 'function') return null;
  const go = ev => { try { ev?.stopPropagation?.(); ev?.preventDefault?.(); } catch { /* a plain call */ } try { open(link); } catch { /* opening is best effort; the line stays */ } };
  try { words.classList?.add('egd-codex-receipt-link'); } catch { /* the class only carries the look */ }
  words.setAttribute('role', 'link'); words.setAttribute('tabindex', '0'); words.setAttribute('title', typeof stored.detail === 'string' && stored.detail ? stored.detail + '\n' + RECORD_LINK_TEXT.openHint : line.dataset?.receiptValue === 'true' && words.textContent ? words.textContent + '\n' + RECORD_LINK_TEXT.openHint : RECORD_LINK_TEXT.openHint); // MERGE5: the words cover the line, so the line's whole recorded text (lane ONTOLABEL) is kept in the link's own tooltip
  if (words.style) words.style.cursor = 'pointer';
  if (words.dataset) Object.assign(words.dataset, { testid: 'chat-membrain-receipt-link', changeId: link.changeId, conceptId: link.conceptId, snapshotId: link.snapshotId, state: link.reverted ? 'reverted' : 'recorded' });
  words.addEventListener('click', go);
  words.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229) return; if (ev?.key === 'Enter' || ev?.key === ' ') go(ev); });
  return words;
}
/** recordOpenRequest(link, { conversationId, answerId }) → what the ontology window is asked to open: the target, the record's state and the answer it came from; null without a target. */
export function recordOpenRequest(link, { conversationId = '', answerId = '' } = {}) {
  const conceptId = recordId(link?.conceptId), snapshotId = recordId(link?.snapshotId);
  if (!conceptId && !snapshotId) return null;
  return { changeId: recordId(link.changeId), conceptId, snapshotId, reverted: link.reverted === true, conversationId: recordId(conversationId), answerId: recordId(answerId) };
}
/** recordSource(entry) → { conversationId, answerId } of the turn a change-log entry stored (provenance.turn), else null. */
export function recordSource(entry) {
  const turn = entry?.provenance?.turn && typeof entry.provenance.turn === 'object' ? entry.provenance.turn : null;
  const conversationId = recordId(turn?.conversationId), answerId = recordId(typeof turn?.answerId === 'number' ? String(turn.answerId) : turn?.answerId);
  return conversationId && answerId ? { conversationId, answerId } : null;
}

// Round n: every quiet receipt of one answer (automatic record, talk-made setting) sits in ONE block right under the answer bubble, above the suggestion buttons.
/** receiptLines({ membrain, talk, liveMembrain, liveTalk }) → [{ testid, text, state }]: the stored line wins over the live one of the same kind; no text, no line. */
export function receiptLines({ membrain = null, talk = null, liveMembrain = null, liveTalk = null } = {}) {
  // lane ONTOLABEL: a line may carry the whole recorded text (detail) for its tooltip; without it the line is exactly as before
  // lane RCPTVALUE (flag EGDESK_RECEIPT_VALUE): the bridge sends value only while the flag is on; the line then reads "<line> · <the fact's own value>" (the line's own separator, no new word)
  const line = (testid, found, state) => {
    if (!found || typeof found !== 'object' || isProhibitedRecord(found)) return null;
    const cleanText = sanitizeMbText(found.text);
    if (!cleanText) return null;
    const cleanValue = sanitizeMbText(found.value);
    const cleanDetail = sanitizeMbText(found.detail);
    return { testid, text: cleanValue ? cleanText + RECEIPT_VALUE_MARK + cleanValue : cleanText, state, ...(cleanDetail ? { detail: cleanDetail } : {}), ...(cleanValue ? { valued: true } : {}) };
  }; // lane RCPTVALUE2: valued marks a line that carries a value (the look keeps it one line)
  return [
    line('chat-membrain-receipt', membrain, membrain?.state || 'recorded') || line('chat-membrain-receipt', liveMembrain, 'live'),
    line('chat-settings-talk-receipt', talk, 'stored') || line('chat-settings-talk-receipt', liveTalk, 'live'),
  ].filter(Boolean);
}
/**
 * placeReceipts(stack, lines, { el, after, answerId }) → the block element or null. The block goes right after `after` (the last row that belongs to the bubble itself);
 * rows added to the stack later that must sit directly under the bubble are inserted before the block by their own code. No lines: nothing is added.
 */
export function placeReceipts(stack, lines, { el, after = null, answerId = '' } = {}) {
  if (!stack || typeof el !== 'function' || !Array.isArray(lines) || !lines.length) return null;
  const block = el('div', { class: 'egd-codex-receipts', data: { testid: 'chat-receipts', answerId, count: String(lines.length) } },
    ...lines.map(item => el('div', { class: 'egd-codex-run-status', role: 'status', ...(item.detail ? { title: item.detail } : item.valued ? { title: item.text } : {}), data: { testid: item.testid, answerId, state: item.state, ...(item.valued ? { receiptValue: 'true' } : {}) } }, el('span', {}, item.text))));
  stack.insertBefore(block, after && after.parentNode === stack ? after.nextSibling : stack.firstChild);
  return block;
}

/** The stored record line of an answer carries its own undo. A line already taken back, or a question, has none. */
export function placeReceiptUndo(block, stored, { el, undo } = {}) {
  if (!block || typeof el !== 'function' || typeof undo !== 'function' || stored?.state !== 'recorded' || !stored.changeId) return null;
  const line = Array.from(block.children || []).find(node => node?.dataset?.testid === 'chat-membrain-receipt' && node.dataset.state === 'recorded');
  if (!line) return null;
  if (stored.undoFailed) line.appendChild(el('span', { role: 'alert' }, MEMBRAIN_TEXT.failed));
  const button = el('button', { class: 'egd-codex-receipt-undo', type: 'button', disabled: stored.undoing ? 'true' : null,
    data: { testid: 'chat-membrain-receipt-undo', changeId: stored.changeId, focusKey: `memory-undo-${stored.changeId}` },
    onclick: ev => { ev?.stopPropagation?.(); undo(); } }, MEMBRAIN_TEXT.undo);
  line.appendChild(button);
  return button;
}

// A job failure is not a stored receipt; this line belongs to the answer in this window only.
export function placeFailLine(stack, block, { el, after, answerId, entry }) {
  if (entry?.status !== 'autoFailed') return block;
  return placeLine(stack, block, { testid: 'chat-membrain-fail-line', state: entry.status, text: entry.text || MEMBRAIN_FAIL_TEXT.line }, { el, after, answerId });
}

/** One quiet line under an answer: first in the block that is already there, or a block of its own. */
export function placeLine(stack, block, item, { el, after, answerId }) {
  if (!block) return placeReceipts(stack, [item], { el, after, answerId });
  const line = el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: item.testid, answerId, state: item.state } }, el('span', {}, item.text));
  block.insertBefore(line, block.firstChild); block.dataset.count = String(block.children.length);
  return block;
}

// Live only. Running and failed use the same views as a manual write, even if this is no longer the newest answer.
export function placeUnsure(stack, block, { el, after, answerId, entry, keep, dismiss }) {
  if (entry?.status !== 'unsure' && entry?.kept !== true) return block;
  const view = chipView(entry);
  const offered = entry.status === 'unsure';
  if (!offered && !view) return block;
  // While it is being kept there is nothing to press: the line holds the keys that were on '기록하기', which has them again if it can be pressed again.
  const focusKey = `memory-keep-${answerId}`, keeping = entry.status === 'running';
  const data = { testid: 'chat-membrain-unsure', answerId, state: entry.status, ...(keeping ? { focusKey } : {}) };
  const line = el('div', { class: 'egd-codex-run-status', role: view?.tone === 'error' ? 'alert' : 'status', ...(keeping ? { tabindex: '-1' } : {}), data }, el('span', {}, offered ? MEMBRAIN_UNSURE_TEXT.line : view.text));
  if (entry.status === 'failed' && typeof dismiss === 'function') line.appendChild(el('button', { type: 'button', onclick: dismiss }, MEMBRAIN_TEXT.dismiss));
  if (offered || (entry.status === 'failed' && entry.token)) { // a failure that can be pressed again keeps the same words at the same end of the line
    const link = el('span', { class: 'egd-codex-receipt-link', role: 'link', tabindex: '0', data: { focusKey } }, MEMBRAIN_UNSURE_TEXT.keep);
    const act = ev => { try { ev?.stopPropagation?.(); ev?.preventDefault?.(); } catch { /* plain call */ } try { if (typeof keep === 'function') keep(); } catch { /* best effort */ } };
    link.addEventListener('click', act);
    link.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229 || ev?.which === 229) return; if (ev?.key !== 'Enter' && ev?.key !== ' ') return; if (ev.repeat) ev.preventDefault?.(); else act(ev); }); // still held down since the press before: nothing is asked for again
    line.appendChild(link);
  }
  if (!block) {
    block = el('div', { class: 'egd-codex-receipts', data: { testid: 'chat-receipts', answerId } });
    stack.insertBefore(block, after?.parentNode === stack ? after.nextSibling : stack.firstChild);
  }
  block.insertBefore(line, block.firstChild); block.dataset.count = String(block.children.length);
  return block;
}

// EGD-RCPTNOW-BEGIN (round n, lane RCPTNOW): each receipt line of an answer is shown when its own fact is known. A card Board change made by talk
// used to be drawn at the end of the conversation first and joined the block under its answer only later; with both receipts on it now goes
// straight into that block, and the block grows by one line when a later fact (the automatic record) arrives. Lines keep the order in which this
// window first saw them, so a line already on screen never moves down for a newer one. Facts only: no new words, no stored format.
export const MEMBERSHIP_RECEIPT_TESTID = 'chat-board-membership-talk-receipt';
/** createReceiptArrival() → { order(key, kinds) }: the kinds of one answer sorted by when this window first saw each; kinds first seen together keep the given order. */
export function createReceiptArrival({ cap = 400 } = {}) {
  const safeCap = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 400;
  const seen = new Map(); // answer key → Map(kind → rank)
  return {
    order(key, kinds) {
      const list = Array.from(new Set(Array.isArray(kinds) ? kinds : []));
      if (!key) return list;
      let ranks = seen.get(key);
      if (!ranks) { if (seen.size >= safeCap) seen.delete(seen.keys().next().value); seen.set(key, ranks = new Map()); }
      for (const kind of list) if (!ranks.has(kind)) ranks.set(kind, ranks.size);
      return list.sort((a, b) => ranks.get(a) - ranks.get(b));
    },
  };
}
/**
 * joinReceiptNow(stack, block, { el, after, answerId, live, arrival, key }) → { block, liveDrawn }.
 * The membership line of this answer joins the receipt block: a stored line drawn loose in the stack moves into it, and a line known only in this
 * window (live: { text }) is added when no stored one is there. Without a block one is made where the loose line is, else right after `after` (the last row that belongs to the bubble).
 * Then the lines are put in arrival order. Nothing to show: nothing is added and the given block is returned as it was.
 */
export function joinReceiptNow(stack, block = null, { el, after = null, answerId = '', live = null, arrival = null, key = '' } = {}) {
  if (!stack || typeof el !== 'function') return { block: block || null, liveDrawn: false };
  const kids = node => Array.from(node?.children || []);
  const own = node => node?.dataset?.testid === MEMBERSHIP_RECEIPT_TESTID;
  const loose = kids(stack).find(own) || null;
  const inBlock = block ? kids(block).some(own) : false;
  const liveText = !loose && !inBlock && typeof live?.text === 'string' && live.text ? live.text : '';
  if (!block && !loose && !liveText) return { block: null, liveDrawn: false };
  if (!block) {
    block = el('div', { class: 'egd-codex-receipts', data: { testid: 'chat-receipts', answerId, count: '0' } });
    stack.insertBefore(block, loose || (after && after.parentNode === stack ? after.nextSibling : stack.firstChild));
  }
  if (loose) { stack.removeChild(loose); block.appendChild(loose); }
  if (liveText) block.appendChild(el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: MEMBERSHIP_RECEIPT_TESTID, answerId, state: 'live' } }, el('span', {}, liveText)));
  const lines = kids(block);
  if (arrival && typeof arrival.order === 'function') {
    const order = arrival.order(key, lines.map(line => line?.dataset?.testid || ''));
    const sorted = lines.map((line, at) => ({ line, at })).sort((a, b) => (order.indexOf(a.line?.dataset?.testid || '') - order.indexOf(b.line?.dataset?.testid || '')) || (a.at - b.at)).map(item => item.line);
    if (sorted.some((line, at) => line !== lines[at])) for (const line of sorted) block.appendChild(line);
  }
  if (block.dataset) block.dataset.count = String(lines.length);
  return { block, liveDrawn: Boolean(liveText) };
}
// EGD-RCPTNOW-END

// EGD-LONGTASK-BEGIN (round p, lane LONGTASK; philosophy P17, gap V11): the entry states of the talk controllers that mean "the request was sent and has not settled".
// 'asking' (Board membership, Board bind, procedure edit, answer effort), 'proposing' (the MemBrain decision) and 'auto' (the automatic record is being written).
// A settled entry is 'receipt', 'none', 'ask' (a question waits for the person) or the person's own click ('answering'); none of those count. Facts only.
export const TALK_WAIT_STATES = Object.freeze(['asking', 'proposing', 'auto']);
/** talkJudging(entries) → true when any given controller entry is still waiting for its judgment (a missing entry is not waiting). */
export function talkJudging(entries) {
  return (Array.isArray(entries) ? entries : []).some(entry => TALK_WAIT_STATES.includes(entry?.status));
}
// EGD-LONGTASK-END

// Round n (lane RCPT4): what one draw already placed under its own answer. The end-of-conversation chip asks this instead of a capability.
export const storedReceiptKey = (conversationId, answerId) => `stored/${conversationId}/${answerId}`;
/** receiptAlreadyDrawn(entry, drawn, { key, conversationId, answerId }) → true when the entry is a receipt and this draw's block under its answer already shows it (live or stored). */
export function receiptAlreadyDrawn(entry, drawn, { key = '', conversationId = '', answerId = '' } = {}) {
  if (entry?.kept && drawn?.has?.(`unsure/${key}`)) return true;
  if (entry?.status !== 'receipt' || !drawn || typeof drawn.has !== 'function') return false;
  return Boolean((key && drawn.has(`membrain/${key}`)) || (conversationId && answerId && drawn.has(storedReceiptKey(conversationId, answerId))));
}

// changed(kind, { key, conversationId }) (lane ONTOFX): told right before the redraw of an automatic record that was written ('recorded') or taken
// back by the person's words ('reverted'), both only with EGDESK_MEMBRAIN_AUTO. It draws nothing itself and may fail without any effect here.
export function createMembrainController({ unsureOn = () => false, failLineOn = () => false, antigravityRoom = () => false, fetch: doFetch, invalidate = () => {}, refreshOntology = () => {}, sleep = makeSleep(), now = Date.now, changed = null } = {}) {
  let disposed = false;
  const entries = new Map();
  const watched = new Set(); // lane MBSEEN: runs this window saw unfinished (not from local history); only those are proposed once finished
  const tell = (kind, key, conversationId) => { if (disposed || typeof changed !== 'function') return; try { changed(kind, { key, conversationId: conversationId || null }); } catch { /* drawing only */ } };
  const receiptSlots = new Map(); // conversationId → { loading, failedAt, byAnswer: Map(answerId → { state, text, changeId }) }
  let markerPromise = null;
  const set = (key, entry) => { if (disposed) return; setBoundedMap(entries, key, entry, 400); try { invalidate(); } catch { /* drawing only */ } };
  async function headers() {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  }
  async function call(method, path, body) {
    if (disposed) throw new Error('disposed');
    const response = await doFetch(`${BRIDGE_BASE}/ontology/transitions/${path}`, { method, cache: 'no-store', credentials: 'omit', headers: await headers(), ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw Object.assign(new Error('bridge'), { status: response.status });
    return response.json();
  }
  return {
    entry: key => (disposed ? null : entries.get(key) || null),
    // Trade-off: a turn that finished while no window was open is never proposed (its stored receipt, if any, still draws); a late decision call is worse than a missed record.
    watch(key) { if (!disposed && key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    due: key => !disposed && watched.has(key) && !entries.has(key),
    /** Asks the bridge once per run (the decision model picks the plan there). Nothing is shown unless it proposes. */
    async ensure(key, request) {
      if (disposed || entries.has(key) || !request) return;
      setBoundedMap(entries, key, { status: 'proposing' }, 400);
      try {
        const next = entryFromPropose(await call('POST', 'propose', request), watched.has(key) && unsureOn());
        if (disposed) return;
        if (next.status === 'receipt') tell('reverted', key, request?.turn?.conversationId);
        set(key, next);
        if (next.status === 'auto') await this.waitAuto(key, next, request?.turn?.conversationId);
        else if (next.status === 'receipt') { try { refreshOntology(); } catch { /* later */ } void this.loadReceipts(request?.turn?.conversationId); }
      } catch { if (!disposed) set(key, { status: 'none' }); }
    },
    async keep(key, conversationId) {
      if (disposed) return;
      const entry = entries.get(key);
      if (!['unsure', 'failed'].includes(entry?.status) || !entry.token || !unsureOn()) return;
      set(key, { status: 'running', kept: true });
      let again = false; // the token is kept only while the bridge still holds the offer
      try {
        const result = await call('POST', 'keep', { token: entry.token }), next = entryFromPropose(result);
        if (disposed) return;
        if (next.status === 'auto') return await this.waitAuto(key, next, conversationId, entry.token);
        again = result?.retry === true;
      } catch (error) { again = ![403, 404, 409].includes(error?.status); /* refused or expired; an answer that never came leaves the offer where it was */ }
      if (!disposed) set(key, { status: 'failed', kept: true, ...(again ? { token: entry.token } : {}) });
    },
    // The bridge is writing on its own: nothing shows until the job is done, then one receipt line without buttons; failure stays silent by default. kept: the token of a pressed '기록하기'.
    async waitAuto(key, entry, conversationId, kept = false) {
      try {
        for (let i = 0; i < JOB_POLL_MAX; i++) {
          if (disposed) return;
          await sleep(JOB_POLL_MS);
          if (disposed) return;
          const job = await call('GET', `jobs/${encodeURIComponent(entry.jobId)}`);
          if (disposed) return;
          if (isProhibitedRecord(job)) return set(key, { status: 'none' });
          if (job?.status === 'done') {
            const rt = sanitizeMbText(job.receiptText) || entry.text;
            const rd = sanitizeMbText(job.receiptDetail);
            const rv = sanitizeMbText(job.receiptValue);
            tell('recorded', key, conversationId);
            set(key, { status: 'receipt', text: rt, ...(rd ? { detail: rd } : {}), ...(rv ? { value: rv } : {}) });
            try { refreshOntology(); } catch { /* later */ }
            void this.loadReceipts(conversationId);
            return;
          }
          if (job?.status === 'failed' && job.reason === 'taken_back') return set(key, { status: 'none' }); // the person took it back before it was written: not a failure
          if (job?.status === 'failed' && !kept && job.reason === 'engine_unavailable' && watched.has(key) && antigravityRoom(conversationId)) return set(key, { status: 'autoFailed', text: MEMBRAIN_FAIL_TEXT.antigravity });
          if (job?.status === 'failed' && !kept && failLineOn() && watched.has(key)) return set(key, { status: 'autoFailed' });
          if (job?.status === 'failed') return set(key, kept ? { status: 'failed', kept: true, ...(job.retry === true ? { token: kept } : {}) } : { status: 'none' });
        }
      } catch { /* silent */ }
      if (!disposed) set(key, kept ? { status: 'failed', kept: true } : { status: 'none' });
    },
    // Flag EGDESK_MEMBRAIN_AUTO: the persisted receipt of an answer (read from the bridge's change log, once per conversation), or null. Asking never blocks drawing.
    receiptFor(conversationId, answerId) {
      if (disposed || !conversationId || !answerId) return null;
      const slot = receiptSlots.get(conversationId);
      if (slot?.off) return null; // 404: the bridge has no receipts route (AUTO off); never asked again in this window
      if (!slot || (!slot.loading && slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; }
      return slot.byAnswer.get(answerId) || null;
    },
    /** Lane RCPTNOW: true once the bridge has listed this conversation's automatic records (EGDESK_MEMBRAIN_AUTO is on there); asks nothing. */
    receiptsOn: conversationId => !disposed && receiptSlots.get(conversationId)?.on === true,
    async loadReceipts(conversationId) {
      if (disposed || !conversationId) return;
      const slot = receiptSlots.get(conversationId) || { loading: false, failedAt: 0, byAnswer: new Map() };
      setBoundedMap(receiptSlots, conversationId, slot, 128);
      if (slot.loading || slot.off) return;
      slot.loading = true;
      try {
        const found = await call('GET', `receipts?conversationId=${encodeURIComponent(conversationId)}`);
        if (disposed) return;
        const next = new Map();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          if (isProhibitedRecord(row)) continue;
          const cleanText = sanitizeMbText(row?.text);
          if (typeof row?.answerId === 'string' && row.answerId && cleanText && (row.state === 'recorded' || row.state === 'reverted' || row.state === 'question')) {
            const target = recordLink({ target: row.target }); // lane ONTOLINK: kept only when the bridge named one
            const cleanDetail = sanitizeMbText(row.detail);
            const cleanValue = sanitizeMbText(row.value);
            next.set(row.answerId, { state: row.state, text: cleanText, changeId: row.changeId || null, ...(cleanDetail ? { detail: cleanDetail } : {}), ...(cleanValue ? { value: cleanValue } : {}), ...(target ? { target: { ...(target.conceptId ? { conceptId: target.conceptId } : {}), ...(target.snapshotId ? { snapshotId: target.snapshotId } : {}) } } : {}) });
          }
        }
        const changed = JSON.stringify([...next]) !== JSON.stringify([...slot.byAnswer]);
        slot.byAnswer = next; slot.failedAt = 0; slot.on = true; // lane RCPTNOW: the bridge lists automatic records for this conversation
        if (changed && !disposed) { try { invalidate(); } catch { /* drawing only */ } }
      } catch (error) { if (error?.status === 404) slot.off = true; else slot.failedAt = now(); } finally { slot.loading = false; }
    },
    // scope 'common' (the promote button, Agent-only proposals only): write to the common layer instead of the Agent's own record
    promote(key, turn) { return this.confirm(key, turn, 'common'); },
    async confirm(key, turn, scope) {
      if (disposed) return;
      const entry = entries.get(key);
      if (entry?.status !== 'proposal') return;
      set(key, { status: 'running', proposalId: entry.proposalId });
      try {
        const started = await call('POST', 'confirm', { proposalId: entry.proposalId, turn, ...(scope === 'common' && entry.scope === 'agent' ? { scope: 'common' } : {}) });
        if (disposed) return;
        if (started?.status !== 'running' || !started.jobId) return set(key, { status: 'failed', reason: started?.status || 'bridge' });
        for (let i = 0; i < JOB_POLL_MAX; i++) {
          if (disposed) return;
          await sleep(JOB_POLL_MS);
          if (disposed) return;
          const job = await call('GET', `jobs/${encodeURIComponent(started.jobId)}`);
          if (disposed) return;
          if (job?.status === 'done') {
            const doneText = sanitizeMbText(job.doneText);
            set(key, { status: 'done', changeId: job.changeId || null, ...(doneText ? { doneText } : {}) });
            try { refreshOntology(); } catch { /* the window reloads itself later */ }
            return;
          }
          if (job?.status === 'failed') return set(key, { status: 'failed', reason: job.reason || 'failed' });
        }
        set(key, { status: 'failed', reason: 'timeout' });
      } catch { if (!disposed) set(key, { status: 'failed', reason: 'bridge' }); }
    },
    async undo(key) {
      if (disposed) return;
      const entry = entries.get(key);
      if (entry?.status !== 'done' || !entry.changeId) return;
      try {
        const result = await call('POST', 'revert', { changeId: entry.changeId });
        if (disposed) return;
        if (result?.status !== 'reverted') return set(key, { status: 'failed', reason: result?.reason || 'revert' });
        set(key, { status: 'dismissed' }); try { refreshOntology(); } catch { /* later */ }
      } catch { if (!disposed) set(key, { status: 'failed', reason: 'bridge' }); }
    },
    /** Takes back the stored automatic record of one answer, by the same route as a confirmed one. */
    async undoReceipt(conversationId, answerId) {
      const row = receiptSlots.get(conversationId)?.byAnswer.get(answerId);
      if (disposed || row?.state !== 'recorded' || !row.changeId || row.undoing) return;
      const mark = patch => { if (disposed) return; Object.assign(row, patch); try { invalidate(); } catch { /* drawing only */ } };
      mark({ undoing: true, undoFailed: false });
      try {
        const result = await call('POST', 'revert', { changeId: row.changeId });
        if (disposed) return;
        if (result?.status !== 'reverted') return mark({ undoing: false, undoFailed: true });
        tell('reverted', `${conversationId}/${answerId}`, conversationId);
        try { refreshOntology(); } catch { /* later */ }
        await this.loadReceipts(conversationId);
        if (receiptSlots.get(conversationId)?.byAnswer.get(answerId) === row) mark({ undoing: false, state: 'reverted' });
      } catch { mark({ undoing: false, undoFailed: true }); }
    },
    dismiss(key) { set(key, { status: 'dismissed' }); },
    dispose() {
      disposed = true;
      entries.clear();
      watched.clear();
      receiptSlots.clear();
      markerPromise = null;
    },
  };
}

// Flag EGDESK_CHAT_SETTINGS_BY_TALK (bridge capability chatSettingsTalk): a finished turn's message may ask this conversation to answer more carefully
// or faster. The bridge asks the decision model once per turn and answers { status: 'raise'|'lower', effort, receiptText, apply }; the screen applies
// the effort through the same setter the AI settings panel uses and shows the receipt as one quiet line (no buttons).
export const chatSettingsTalkEnabled = bridgeState => bridgeState?.capabilities?.chatSettingsTalk === true;
/** The request for a finished turn: the person's message and the current setting (engine name, effort, offered efforts low to high); null when there is nothing to ask. */
export function settingsTalkRequest({ run, messages, engine, effort, levels } = {}) {
  if (!run || run.status !== 'completed' || !run.conversationId || !run.runId) return null;
  if (typeof engine !== 'string' || typeof effort !== 'string' || !Array.isArray(levels) || levels.length < 2 || !levels.includes(effort)) return null;
  const user = (Array.isArray(messages) ? messages : []).filter(m => m?.role === 'user').at(-1);
  const message = safeMbStr(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  return { message, engine, effort, levels, turn: { conversationId: run.conversationId, runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
}
/** controller: ask once per turn; apply(effort) is called only for a fresh change; entry(key) is { text } for the receipt line. */
export function createSettingsTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {}, now = Date.now } = {}) {
  let disposed = false;
  const entries = new Map();
  const slots = new Map();
  let markerPromise = null;
  const headers = async () => {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  return {
    entry: key => (disposed ? null : entries.get(key) || null),
    // The persisted receipt of an answer (read once per conversation), or null; asking never blocks drawing.
    receiptFor(conversationId, answerId) {
      if (disposed || !conversationId || !answerId) return null;
      const slot = slots.get(conversationId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      const prior = slots.get(conversationId);
      if (disposed || !conversationId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      setBoundedMap(slots, conversationId, slot, 128);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/chat-settings-receipts?conversationId=${encodeURIComponent(conversationId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          const cleanText = sanitizeMbText(row?.text);
          if (typeof row?.answerId === 'string' && row.answerId && cleanText) slot.byAnswer.set(row.answerId, { text: cleanText, effort: row.effort || null });
        }
        if (slot.byAnswer.size && !disposed) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slot.failedAt = now() || 1; }
    },
    async ensure(key, request, threadId) {
      if (disposed || entries.has(key) || !request) return;
      setBoundedMap(entries, key, { status: 'asking' }, 400);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/chat-settings-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const rt = sanitizeMbText(result?.receiptText);
        const changed = (result?.status === 'raise' || result?.status === 'lower') && typeof result.effort === 'string' && rt;
        if (changed) {
          if (result.apply === true) { try { apply(result.effort, threadId); } catch { /* the receipt still tells what was asked for */ } }
          setBoundedMap(entries, key, { status: 'receipt', text: rt }, 400);
          slots.delete(request?.turn?.conversationId);
        } else setBoundedMap(entries, key, { status: 'none' }, 400);
      } catch { if (!disposed) setBoundedMap(entries, key, { status: 'none' }, 400); }
      if (!disposed) { try { invalidate(); } catch { /* drawing only */ } }
    },
    dispose() {
      disposed = true;
      entries.clear();
      slots.clear();
      markerPromise = null;
    },
  };
}

// Flag EGDESK_BOARD_BIND_BY_TALK (bridge capability boardBindByTalk): a finished turn's message of a Board Thread may ask to connect it to a Board,
// disconnect it or take that back. The bridge asks the decision model once per turn and answers { status: 'bind'|'clear'|'undo', boardId, receiptText, apply };
// the screen saves the Board through the same path the Board menu used and shows the receipt as one quiet line (no buttons).
/** controller: ask once per turn; apply(boardId, threadId) is called only for a fresh change; entry(key) is { text } for the receipt line. */
export function createBoardBindTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {}, now = Date.now } = {}) {
  let disposed = false;
  const entries = new Map();
  const slots = new Map();
  const watched = new Set(); // turns this window saw running: only those are asked once finished (an old turn found after a restart is never judged)
  let markerPromise = null;
  const headers = async () => {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  const CHANGES = ['bind', 'clear', 'undo'];
  return {
    entry: key => (disposed ? null : entries.get(key) || null),
    watch(key) { if (!disposed && key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: key => !disposed && watched.has(key) && !entries.has(key),
    skip(key) { if (!disposed && key && !entries.has(key)) setBoundedMap(entries, key, { status: 'none' }, 400); },
    // The persisted receipt of an answer (read once per Board Thread), or null; asking never blocks drawing.
    receiptFor(clientThreadId, answerId) {
      if (disposed || !clientThreadId || !answerId) return null;
      const slot = slots.get(clientThreadId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(clientThreadId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(clientThreadId) {
      const prior = slots.get(clientThreadId);
      if (disposed || !clientThreadId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      setBoundedMap(slots, clientThreadId, slot, 128);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-bind-receipts?clientThreadId=${encodeURIComponent(clientThreadId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          const cleanText = sanitizeMbText(row?.text);
          if (typeof row?.answerId === 'string' && row.answerId && cleanText) slot.byAnswer.set(row.answerId, { text: cleanText, action: row.action || null });
        }
        if (slot.byAnswer.size && !disposed) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slot.failedAt = now() || 1; }
    },
    async ensure(key, request, threadId) {
      if (disposed || !watched.has(key) || entries.has(key) || !request) return;
      setBoundedMap(entries, key, { status: 'asking' }, 400);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-bind-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const rt = sanitizeMbText(result?.receiptText);
        const changed = CHANGES.includes(result?.status) && (result.boardId === null || typeof result.boardId === 'string') && rt;
        if (changed) {
          if (result.apply === true) { try { apply(result.boardId, threadId); } catch { /* the receipt still tells what was asked for */ } }
          setBoundedMap(entries, key, { status: 'receipt', text: rt }, 400);
          slots.delete(request?.clientThreadId);
        } else setBoundedMap(entries, key, { status: 'none' }, 400);
      } catch { if (!disposed) setBoundedMap(entries, key, { status: 'none' }, 400); }
      if (!disposed) { try { invalidate(); } catch { /* drawing only */ } }
    },
    dispose() {
      disposed = true;
      entries.clear();
      slots.clear();
      watched.clear();
      markerPromise = null;
    },
  };
}

// Flag EGDESK_RUN_PROJECT_BY_TALK (bridge capability runProjectTalk, default off): the person does not configure the run project, they say it.
// (1) On or off: while a Board's or the room's default decides the run project, or nothing does, the composer shows no project; the room's '···' menu names it and opens the panel.
// (2) Right before a send, the bridge asks the decision model once (run_project_pick: at most 8 other projects, or none) whether the message asks to do
//     this request in one of them. A room without a run project takes the pick at once; one that has a project asks the person once, with both folders in sight.
//     It becomes this request's run project through the same verified per-request target the panel sets, and one receipt line stays under that answer (no buttons). The run folder is a permission scope: it changes only on the person's own words.
// (3) Nothing here opens the existing send block: a room whose project cannot be confirmed stays blocked exactly as before.
// Every new person-facing sentence of this flow (one place; not approved yet). The bridge helper (helper/egdesk-run-project-talk.mjs) reads the same constant.
export const RUN_PROJECT_TALK_TEXT = Object.freeze({
  /** The receipt under the answer of a request whose run project was changed by talk. */
  receipt: name => `이 요청은 ${name}에서 실행합니다`,
  /** Asked once, before the send, when the room has a run project already; under it each choice shows its folder's whole location. */
  ask: name => `이 요청은 ${name}에서 실행할까요?`,
  /** The line a room keeps when the request whose question was open was not sent because the person had left the room (same room: the existing 'input changed' line). */
  unsent: '확인하던 요청은 보내지 않았습니다. 초안은 그대로입니다.',
});
export const RUN_PROJECT_MAX_CANDIDATES = 8;
/** How many Boards' project links are read (local reads) to find the candidates. */
export const RUN_PROJECT_READ_MAX = 16;
export const runProjectTalkEnabled = bridgeState => bridgeState?.capabilities?.runProjectTalk === true;
const runProjectName = value => (typeof value === 'string' && value.trim() && value.length <= 120 && !MB_UNSAFE_CTRL_RE.test(value) && !MB_LONE_SURROGATE_RE.test(value) ? value.trim() : null);

/**
 * Whether this send is asked at all, from facts only: an ordinary DM send with text, no per-request choice yet, a room whose default is confirmed
 * (connected or none; a loading or unconfirmed room keeps today's block and is not asked) and at least one other Board. → { message, current,
 * currentProjectId, boards: [{ boardId, title }] (at most RUN_PROJECT_READ_MAX) } or null. Boards whose title appears in the message as written come first
 * (a comparison with the person's own data, not a word list); the rest keep their order. Which one is meant is the decision model's call.
 */
export function runProjectAskPlan({ on, threadType, content, requestSelected, requestInvalid, room, boards, busy, reserved } = {}) {
  if (on !== true || threadType !== 'dm' || busy || reserved || requestSelected || requestInvalid) return null;
  const message = safeMbStr(content).trim();
  if (!message || message.length > 4000) return null;
  if (room?.status !== 'ready' || !['connected', 'none'].includes(room.value?.status)) return null;
  const currentBoard = room.value.source === 'board' ? room.value.inheritance?.boardId ?? null : null;
  const seen = new Set();
  const list = [];
  for (const board of Array.isArray(boards) ? boards : []) {
    const title = runProjectName(board?.title);
    if (typeof board?.boardId !== 'string' || !board.boardId || board.boardId === currentBoard || seen.has(board.boardId) || !title) continue;
    seen.add(board.boardId); list.push({ boardId: board.boardId, title });
  }
  if (!list.length) return null;
  const lower = message.normalize('NFC').toLowerCase();
  const named = list.filter(board => lower.includes(board.title.normalize('NFC').toLowerCase()));
  const ordered = [...named, ...list.filter(board => !named.includes(board))].slice(0, RUN_PROJECT_READ_MAX);
  return { message, current: runProjectName(room.value.project?.title), currentProjectId: room.value.project?.projectId ?? null, boards: ordered };
}

/**
 * The candidates the question lists: the plan's Boards whose project link was just read as connected (targets[i] is the verified per-request target of
 * plan.boards[i], or null), without the current project and without the same project twice; at most 8. → [{ board, project, target }].
 */
export function runProjectCandidates(plan, targets) {
  const out = [];
  const seen = new Set();
  (plan?.boards || []).forEach((board, index) => {
    const target = targets?.[index];
    if (out.length >= RUN_PROJECT_MAX_CANDIDATES || !target || target.boardId !== board.boardId || typeof target.projectId !== 'string' || !target.projectId
      || target.projectId === plan.currentProjectId || seen.has(target.projectId)) return;
    seen.add(target.projectId);
    out.push({ board: board.title, project: runProjectName(target.title), target });
  });
  return out;
}

/**
 * The screen's side of the flow. One question per press (asking); a pick waits with its thread until the send is accepted (hold/held/drop), then follows
 * the request (attach/liveFor) and is recorded once under the turn the request became (record); receiptFor reads the persisted lines of a conversation.
 */
export function createRunProjectTalkController({ fetch: doFetch, invalidate = () => {}, now = Date.now } = {}) {
  let disposed = false;
  const asking = new Set();
  const held = new Map();
  const questions = new Map();
  const byRequest = new Map();
  const slots = new Map();
  let markerPromise = null;
  const headers = async () => {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  const redraw = () => { if (!disposed) { try { invalidate(); } catch { /* drawing only */ } } };
  return {
    asking: threadId => !disposed && asking.has(threadId),
    begin(threadId) { if (!disposed) asking.add(threadId); },
    end(threadId) { asking.delete(threadId); },
    hold(threadId, entry) { if (!disposed) setBoundedMap(held, threadId, entry, 64); },
    held: threadId => (disposed ? null : held.get(threadId) || null),
    drop(threadId) { held.delete(threadId); },
    /** The question a room's send waits on, and what it needs once answered; null closes it. */
    ask(threadId, entry) { if (!disposed && entry) setBoundedMap(questions, threadId, entry, 64); else questions.delete(threadId); },
    question: threadId => (disposed ? null : questions.get(threadId) || null),
    /** → { index, pickId, text } for an accepted pick of one of the listed candidates, otherwise null (not asked, none, unsure, failed). */
    async pick({ message, current, candidates } = {}) {
      if (disposed || !Array.isArray(candidates) || !candidates.length || candidates.length > RUN_PROJECT_MAX_CANDIDATES) return null;
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/run-project-pick`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(),
          body: JSON.stringify({ message, current: current ?? null, candidates: candidates.map(c => ({ board: c.board, project: c.project ?? null })) }) });
        if (disposed || !response.ok) return null;
        const result = await response.json();
        const rt = sanitizeMbText(result?.receiptText);
        return result?.status === 'pick' && Number.isInteger(result.index) && result.index >= 0 && result.index < candidates.length
          && typeof result.pickId === 'string' && result.pickId && rt
          ? { index: result.index, pickId: result.pickId, text: rt } : null;
      } catch { return null; }
    },
    attach(requestId, entry) {
      if (disposed || typeof requestId !== 'string' || !requestId || !entry) return;
      setBoundedMap(byRequest, requestId, { pickId: entry.pickId, text: sanitizeMbText(entry.text), folder: sanitizeMbText(entry.target?.displayPath) || '', recorded: false }, 50);
      redraw();
    },
    liveFor: requestId => (!disposed && typeof requestId === 'string' ? byRequest.get(requestId) || null : null),
    async record(requestId, turn) {
      const entry = byRequest.get(requestId);
      if (disposed || !entry || entry.recorded || !turn?.conversationId || !turn.runId || !turn.answerId) return;
      entry.recorded = true;
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/run-project-receipt`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(),
          body: JSON.stringify({ pickId: entry.pickId, turn: { conversationId: turn.conversationId, runId: turn.runId, answerId: turn.answerId } }) });
        if (disposed || !response.ok) throw new Error('bridge');
        if ((await response.json())?.status === 'recorded') { slots.delete(turn.conversationId); redraw(); }
      } catch { /* the live line still shows until the window closes */ }
    },
    receiptFor(conversationId, answerId) {
      if (disposed || !conversationId || !answerId) return null;
      const slot = slots.get(conversationId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      const prior = slots.get(conversationId);
      if (disposed || !conversationId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      setBoundedMap(slots, conversationId, slot, 128);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/run-project-receipts?conversationId=${encodeURIComponent(conversationId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          const cleanText = sanitizeMbText(row?.text);
          if (typeof row?.answerId === 'string' && row.answerId && cleanText) slot.byAnswer.set(row.answerId, { text: cleanText, runId: typeof row.runId === 'string' ? row.runId : null });
        }
        if (slot.byAnswer.size) redraw();
      } catch { slot.failedAt = now() || 1; }
    },
    dispose() {
      disposed = true;
      asking.clear();
      held.clear();
      questions.clear();
      byRequest.clear();
      slots.clear();
      markerPromise = null;
    },
  };
}

// Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK (bridge capability boardMembershipByTalk): a finished DM turn's message may ask to put the focused card or the
// conversation's own chat card into a Board, take it out or take that back. The bridge asks the decision model once per turn and answers
// { status: 'add'|'remove'|'undo', cardId, boardId, receiptText, apply }; the screen changes the membership through the View bar menu's path and shows
// the receipt as one quiet line (no buttons). Only a turn this window saw running is asked: an old turn found finished (restart, reopened conversation)
// is never judged against today's focus.
/** controller: watch(key) while the turn runs, ensure(key, request) once it is finished; apply(result) is called only for a fresh change. */
export function createBoardMembershipTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {}, now = Date.now } = {}) {
  let disposed = false;
  const entries = new Map();
  const slots = new Map();
  const watched = new Set();
  let markerPromise = null;
  const headers = async () => {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  };
  const CHANGES = ['add', 'remove', 'undo'];
  return {
    entry: key => (disposed ? null : entries.get(key) || null),
    watch(key) { if (!disposed && key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: key => !disposed && watched.has(key) && !entries.has(key),
    skip(key) { if (!disposed && key && !entries.has(key)) setBoundedMap(entries, key, { status: 'none' }, 400); },
    // The persisted receipt of an answer (read once per conversation), or null; asking never blocks drawing.
    receiptFor(clientThreadId, answerId) {
      if (disposed || !clientThreadId || !answerId) return null;
      const slot = slots.get(clientThreadId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(clientThreadId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(clientThreadId) {
      const prior = slots.get(clientThreadId);
      if (disposed || !clientThreadId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      setBoundedMap(slots, clientThreadId, slot, 128);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-membership-receipts?clientThreadId=${encodeURIComponent(clientThreadId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          const cleanText = sanitizeMbText(row?.text);
          if (typeof row?.answerId === 'string' && row.answerId && cleanText) slot.byAnswer.set(row.answerId, { text: cleanText, action: row.action || null });
        }
        if (slot.byAnswer.size && !disposed) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slot.failedAt = now() || 1; }
    },
    async ensure(key, request) {
      if (disposed || !watched.has(key) || entries.has(key) || !request) return;
      setBoundedMap(entries, key, { status: 'asking' }, 400);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-membership-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (disposed) return;
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const rt = sanitizeMbText(result?.receiptText);
        const changed = CHANGES.includes(result?.status) && typeof result.cardId === 'string' && result.cardId && (result.boardId === null || typeof result.boardId === 'string') && rt;
        if (changed) {
          if (result.apply === true) { try { apply({ status: result.status, cardId: result.cardId, boardId: result.boardId }); } catch { /* the receipt still tells what was asked for */ } }
          setBoundedMap(entries, key, { status: 'receipt', text: rt }, 400);
          slots.delete(request?.clientThreadId);
        } else setBoundedMap(entries, key, { status: 'none' }, 400);
      } catch { if (!disposed) setBoundedMap(entries, key, { status: 'none' }, 400); }
      if (!disposed) { try { invalidate(); } catch { /* drawing only */ } }
    },
    dispose() {
      disposed = true;
      entries.clear();
      slots.clear();
      watched.clear();
      markerPromise = null;
    },
  };
}

// EGD-RCPTACTOR-BEGIN (round p, lane RCPTACTOR; philosophy P16, gap V16): in a room where more than one Agent has answered, the receipt block under
// an answer starts with the face of the Agent that answered. Facts only: the Agent is the author of the answer the block belongs to; no words.
/** multiAgentRoom(messages, labelOf) → true when answers of two or more different authors are in the room. */
export function multiAgentRoom(messages, labelOf) {
  if (!Array.isArray(messages) || typeof labelOf !== 'function') return false;
  const names = new Set();
  for (const message of messages) {
    if (message?.role !== 'assistant') continue;
    try {
      names.add(safeMbStr(labelOf(message)));
    } catch { continue; }
    if (names.size > 1) return true;
  }
  return false;
}
/** placeReceiptActor(block, { el, name, photo, text, toneClass }) → the mark (first child of the block) or null. One mark per block. */
export function placeReceiptActor(block, { el, name = '', photo = null, text = '', toneClass = '' } = {}) {
  const cleanName = sanitizeMbText(name);
  if (!block || typeof el !== 'function' || !cleanName) return null;
  if (block.querySelector?.(':scope > [data-testid="chat-receipt-actor"]')) return null;
  const safePhoto = safeAvatarPhotoUrl(photo);
  const mark = el('span', { class: `egd-codex-message-avatar egd-codex-receipt-actor${toneClass}`, role: 'img', 'aria-label': cleanName, title: cleanName, data: { testid: 'chat-receipt-actor' } },
    safePhoto ? el('img', { class: 'egd-profile-avatar-image', src: safePhoto, alt: '', draggable: 'false' }) : text);
  block.insertBefore(mark, block.firstChild);
  return mark;
}
// EGD-RCPTACTOR-END
