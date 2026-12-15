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
  const user = (messages || []).filter(m => m?.role === 'user').at(-1);
  const message = String(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  return { message, turn: { conversationId: run.conversationId, runId: run.runId, answerId: run.answerId } };
}

// Flag EGDESK_MEMBRAIN_AUTO: the bridge already confirmed (result.auto) or reverted by the person's words; the chip is a one-line receipt, never a question.
const receiptText = result => (typeof result?.receiptText === 'string' && result.receiptText ? result.receiptText : '');
export const MEMBRAIN_FAIL_TEXT = Object.freeze({ line: '기억하려 했지만 남기지 못했습니다' });
export const MEMBRAIN_UNSURE_TEXT = Object.freeze({ line: '기억할 내용인지 확실하지 않아 남기지 않았습니다', keep: '기록하기' });
export const entryFromPropose = (result, unsure = false) => (unsure === true && result?.status === 'uncertain' && typeof result.unsure?.token === 'string' && result.unsure.token ? { status: 'unsure', token: result.unsure.token }
  : result?.auto === true && result.jobId && receiptText(result) ? { status: 'auto', jobId: result.jobId, text: receiptText(result) }
  : result?.status === 'reverted' && receiptText(result) ? { status: 'receipt', text: receiptText(result) }
  : result?.status === 'proposal' && result.proposalId && typeof result.confirmText === 'string'
  ? { status: 'proposal', proposalId: result.proposalId, text: result.confirmText, ...(result.scope === 'agent' ? { scope: 'agent' } : {}) } : { status: 'none' });

/** The chip's content for an entry: { text, tone, buttons: [{ id, label }] } or null when nothing is shown. */
export function chipView(entry) {
  switch (entry?.status) {
    case 'proposal': return { text: entry.text, tone: 'ask', buttons: [{ id: 'confirm', label: MEMBRAIN_TEXT.confirm }, ...(entry.scope === 'agent' ? [{ id: 'promote', label: MEMBRAIN_TEXT.promote }] : []), { id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    case 'receipt': return { text: entry.text, tone: 'done', buttons: [] };
    case 'running': return { text: MEMBRAIN_TEXT.running, tone: 'working', buttons: [] };
    case 'done': return { text: typeof entry.doneText === 'string' && entry.doneText ? entry.doneText : MEMBRAIN_TEXT.done, tone: 'done', buttons: entry.changeId ? [{ id: 'undo', label: MEMBRAIN_TEXT.undo }, { id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] : [{ id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
    case 'failed': return { text: MEMBRAIN_TEXT.failed, tone: 'error', buttons: [{ id: 'dismiss', label: MEMBRAIN_TEXT.dismiss }] };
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
  if (!recordBox(opener) || !recordSafe(safe) || typeof placeBeside !== 'function' || !(base?.width > 0 && base?.height > 0) || !Number.isFinite(gap)) return null;
  const minWidth = base.minWidth > 0 ? Math.min(base.minWidth, base.width) : base.width, minHeight = base.minHeight > 0 ? Math.min(base.minHeight, base.height) : base.height;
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
const recordId = value => (typeof value === 'string' && value && value.length <= RECORD_ID_CHARS ? value : '');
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
  words.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229) return; if (ev?.key === 'Enter' || ev?.key === ' ') go(ev); });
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
  const line = (testid, found, state) => (found && typeof found.text === 'string' && found.text ? { testid, text: typeof found.value === 'string' && found.value ? found.text + RECEIPT_VALUE_MARK + found.value : found.text, state, ...(typeof found.detail === 'string' && found.detail ? { detail: found.detail } : {}), ...(typeof found.value === 'string' && found.value ? { valued: true } : {}) } : null); // lane RCPTVALUE2: valued marks a line that carries a value (the look keeps it one line)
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

// A job failure is not a stored receipt; this line belongs to the answer in this window only.
export function placeFailLine(stack, block, { el, after, answerId, entry }) {
  if (entry?.status !== 'autoFailed') return block;
  const item = { testid: 'chat-membrain-fail-line', state: entry.status, text: MEMBRAIN_FAIL_TEXT.line };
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
  const data = { testid: 'chat-membrain-unsure', answerId, state: entry.status };
  const line = el('div', { class: view?.tone === 'error' ? 'egd-codex-error egd-codex-run-error' : 'egd-codex-run-status', role: view?.tone === 'error' ? 'alert' : 'status', data }, el('span', {}, offered ? MEMBRAIN_UNSURE_TEXT.line : view.text));
  if (offered) {
    const link = el('span', { class: 'egd-codex-receipt-link', role: 'link', tabindex: '0' }, MEMBRAIN_UNSURE_TEXT.keep);
    const act = ev => { ev.stopPropagation(); ev.preventDefault(); keep(); };
    link.addEventListener('click', act);
    link.addEventListener('keydown', ev => { if (ev?.isComposing || ev?.keyCode === 229) return; if (ev.key === 'Enter' || ev.key === ' ') act(ev); });
    line.appendChild(link);
  } else if (entry.status === 'failed') line.appendChild(el('button', { class: 'egd-codex-chip', onclick: dismiss }, MEMBRAIN_TEXT.dismiss));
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
  const seen = new Map(); // answer key → Map(kind → rank)
  return {
    order(key, kinds) {
      const list = Array.from(new Set(Array.isArray(kinds) ? kinds : []));
      if (!key) return list;
      let ranks = seen.get(key);
      if (!ranks) { if (seen.size >= cap) seen.delete(seen.keys().next().value); seen.set(key, ranks = new Map()); }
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
export function createMembrainController({ unsureOn = () => false, failLineOn = () => false, fetch: doFetch, invalidate = () => {}, refreshOntology = () => {}, sleep = makeSleep(), now = Date.now, changed = null } = {}) {
  const entries = new Map();
  const watched = new Set(); // lane MBSEEN: runs this window saw unfinished (not from local history); only those are proposed once finished
  const tell = (kind, key, conversationId) => { if (typeof changed !== 'function') return; try { changed(kind, { key, conversationId: conversationId || null }); } catch { /* drawing only */ } };
  const receiptSlots = new Map(); // conversationId → { loading, failedAt, byAnswer: Map(answerId → { state, text, changeId }) }
  let markerPromise = null;
  const set = (key, entry) => { entries.set(key, entry); try { invalidate(); } catch { /* drawing only */ } };
  async function headers() {
    markerPromise ||= doFetch(MARKER_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error('marker')))).then(m => {
      if (m?.version !== 1 || !HEX.test(m.profileId || '') || !HEX.test(m.token || '')) throw new Error('marker');
      return { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': m.profileId, 'X-EGDesk-Ontology-Token': m.token };
    });
    try { return await markerPromise; } catch (error) { markerPromise = null; throw error; }
  }
  async function call(method, path, body) {
    const response = await doFetch(`${BRIDGE_BASE}/ontology/transitions/${path}`, { method, cache: 'no-store', credentials: 'omit', headers: await headers(), ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw Object.assign(new Error('bridge'), { status: response.status });
    return response.json();
  }
  return {
    entry: key => entries.get(key) || null,
    // Trade-off: a turn that finished while no window was open is never proposed (its stored receipt, if any, still draws); a late decision call is worse than a missed record.
    watch(key) { if (key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    due: key => watched.has(key) && !entries.has(key),
    /** Asks the bridge once per run (the decision model picks the plan there). Nothing is shown unless it proposes. */
    async ensure(key, request) {
      if (entries.has(key) || !request) return;
      entries.set(key, { status: 'proposing' });
      try {
        const next = entryFromPropose(await call('POST', 'propose', request), watched.has(key) && unsureOn());
        if (next.status === 'receipt') tell('reverted', key, request?.turn?.conversationId);
        set(key, next);
        if (next.status === 'auto') await this.waitAuto(key, next, request?.turn?.conversationId);
        else if (next.status === 'receipt') { try { refreshOntology(); } catch { /* later */ } void this.loadReceipts(request?.turn?.conversationId); }
      } catch { set(key, { status: 'none' }); }
    },
    async keep(key, conversationId) {
      const entry = entries.get(key);
      if (entry?.status !== 'unsure' || !unsureOn()) return;
      set(key, { status: 'running', kept: true });
      try {
        const next = entryFromPropose(await call('POST', 'keep', { token: entry.token }));
        if (next.status === 'auto') return await this.waitAuto(key, next, conversationId, true);
      } catch { /* expired or unreachable */ }
      set(key, { status: 'failed', kept: true });
    },
    // The bridge is writing on its own: nothing shows until the job is done, then one receipt line without buttons; failure stays silent by default.
    async waitAuto(key, entry, conversationId, kept = false) {
      try {
        for (let i = 0; i < JOB_POLL_MAX; i++) {
          await sleep(JOB_POLL_MS);
          const job = await call('GET', `jobs/${encodeURIComponent(entry.jobId)}`);
          if (job?.status === 'done') { tell('recorded', key, conversationId); set(key, { status: 'receipt', text: typeof job.receiptText === 'string' && job.receiptText ? job.receiptText : entry.text, ...(typeof job.receiptDetail === 'string' && job.receiptDetail ? { detail: job.receiptDetail } : {}), ...(typeof job.receiptValue === 'string' && job.receiptValue ? { value: job.receiptValue } : {}) }); try { refreshOntology(); } catch { /* later */ } void this.loadReceipts(conversationId); return; }
          if (job?.status === 'failed' && !kept && failLineOn() && watched.has(key)) return set(key, { status: 'autoFailed' });
          if (job?.status === 'failed') return set(key, kept ? { status: 'failed', kept: true } : { status: 'none' });
        }
      } catch { /* silent */ }
      set(key, kept ? { status: 'failed', kept: true } : { status: 'none' });
    },
    // Flag EGDESK_MEMBRAIN_AUTO: the persisted receipt of an answer (read from the bridge's change log, once per conversation), or null. Asking never blocks drawing.
    receiptFor(conversationId, answerId) {
      if (!conversationId || !answerId) return null;
      const slot = receiptSlots.get(conversationId);
      if (slot?.off) return null; // 404: the bridge has no receipts route (AUTO off); never asked again in this window
      if (!slot || (!slot.loading && slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; }
      return slot.byAnswer.get(answerId) || null;
    },
    /** Lane RCPTNOW: true once the bridge has listed this conversation's automatic records (EGDESK_MEMBRAIN_AUTO is on there); asks nothing. */
    receiptsOn: conversationId => receiptSlots.get(conversationId)?.on === true,
    async loadReceipts(conversationId) {
      if (!conversationId) return;
      const slot = receiptSlots.get(conversationId) || { loading: false, failedAt: 0, byAnswer: new Map() };
      receiptSlots.set(conversationId, slot);
      if (slot.loading || slot.off) return;
      slot.loading = true;
      try {
        const found = await call('GET', `receipts?conversationId=${encodeURIComponent(conversationId)}`);
        const next = new Map();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) {
          if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text && (row.state === 'recorded' || row.state === 'reverted' || row.state === 'question')) {
            const target = recordLink({ target: row.target }); // lane ONTOLINK: kept only when the bridge named one
            next.set(row.answerId, { state: row.state, text: row.text, changeId: row.changeId || null, ...(typeof row.detail === 'string' && row.detail ? { detail: row.detail } : {}), ...(typeof row.value === 'string' && row.value ? { value: row.value } : {}), ...(target ? { target: { ...(target.conceptId ? { conceptId: target.conceptId } : {}), ...(target.snapshotId ? { snapshotId: target.snapshotId } : {}) } } : {}) });
          }
        }
        const changed = JSON.stringify([...next]) !== JSON.stringify([...slot.byAnswer]);
        slot.byAnswer = next; slot.failedAt = 0; slot.on = true; // lane RCPTNOW: the bridge lists automatic records for this conversation
        if (changed) { try { invalidate(); } catch { /* drawing only */ } }
      } catch (error) { if (error?.status === 404) slot.off = true; else slot.failedAt = now(); } finally { slot.loading = false; }
    },
    // scope 'common' (the promote button, Agent-only proposals only): write to the common layer instead of the Agent's own record
    promote(key, turn) { return this.confirm(key, turn, 'common'); },
    async confirm(key, turn, scope) {
      const entry = entries.get(key);
      if (entry?.status !== 'proposal') return;
      set(key, { status: 'running', proposalId: entry.proposalId });
      try {
        const started = await call('POST', 'confirm', { proposalId: entry.proposalId, turn, ...(scope === 'common' && entry.scope === 'agent' ? { scope: 'common' } : {}) });
        if (started?.status !== 'running' || !started.jobId) return set(key, { status: 'failed', reason: started?.status || 'bridge' });
        for (let i = 0; i < JOB_POLL_MAX; i++) {
          await sleep(JOB_POLL_MS);
          const job = await call('GET', `jobs/${encodeURIComponent(started.jobId)}`);
          if (job?.status === 'done') { set(key, { status: 'done', changeId: job.changeId || null, ...(typeof job.doneText === 'string' && job.doneText ? { doneText: job.doneText } : {}) }); try { refreshOntology(); } catch { /* the window reloads itself later */ } return; }
          if (job?.status === 'failed') return set(key, { status: 'failed', reason: job.reason || 'failed' });
        }
        set(key, { status: 'failed', reason: 'timeout' });
      } catch { set(key, { status: 'failed', reason: 'bridge' }); }
    },
    async undo(key) {
      const entry = entries.get(key);
      if (entry?.status !== 'done' || !entry.changeId) return;
      try {
        const result = await call('POST', 'revert', { changeId: entry.changeId });
        if (result?.status !== 'reverted') return set(key, { status: 'failed', reason: result?.reason || 'revert' });
        set(key, { status: 'dismissed' }); try { refreshOntology(); } catch { /* later */ }
      } catch { set(key, { status: 'failed', reason: 'bridge' }); }
    },
    dismiss(key) { set(key, { status: 'dismissed' }); },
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
  const user = (messages || []).filter(m => m?.role === 'user').at(-1);
  const message = String(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  return { message, engine, effort, levels, turn: { conversationId: run.conversationId, runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
}
/** controller: ask once per turn; apply(effort) is called only for a fresh change; entry(key) is { text } for the receipt line. */
export function createSettingsTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {}, now = Date.now } = {}) {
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
    entry: key => entries.get(key) || null,
    // The persisted receipt of an answer (read once per conversation), or null; asking never blocks drawing.
    receiptFor(conversationId, answerId) {
      if (!conversationId || !answerId) return null;
      const slot = slots.get(conversationId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      const prior = slots.get(conversationId);
      if (!conversationId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      slots.set(conversationId, slot);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/chat-settings-receipts?conversationId=${encodeURIComponent(conversationId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text, effort: row.effort || null });
        if (slot.byAnswer.size) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slot.failedAt = now() || 1; }
    },
    async ensure(key, request, threadId) {
      if (entries.has(key) || !request) return;
      entries.set(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/chat-settings-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const changed = (result?.status === 'raise' || result?.status === 'lower') && typeof result.effort === 'string' && typeof result.receiptText === 'string' && result.receiptText;
        if (changed) {
          if (result.apply === true) apply(result.effort, threadId);
          entries.set(key, { status: 'receipt', text: result.receiptText });
          slots.delete(request?.turn?.conversationId);
        } else entries.set(key, { status: 'none' });
      } catch { entries.set(key, { status: 'none' }); }
      try { invalidate(); } catch { /* drawing only */ }
    },
  };
}

// Flag EGDESK_BOARD_BIND_BY_TALK (bridge capability boardBindByTalk): a finished turn's message of a Board Thread may ask to connect it to a Board,
// disconnect it or take that back. The bridge asks the decision model once per turn and answers { status: 'bind'|'clear'|'undo', boardId, receiptText, apply };
// the screen saves the Board through the same path the Board menu used and shows the receipt as one quiet line (no buttons).
/** controller: ask once per turn; apply(boardId, threadId) is called only for a fresh change; entry(key) is { text } for the receipt line. */
export function createBoardBindTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {}, now = Date.now } = {}) {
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
    entry: key => entries.get(key) || null,
    watch(key) { if (key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: key => watched.has(key) && !entries.has(key),
    skip(key) { if (key && !entries.has(key)) entries.set(key, { status: 'none' }); },
    // The persisted receipt of an answer (read once per Board Thread), or null; asking never blocks drawing.
    receiptFor(clientThreadId, answerId) {
      if (!clientThreadId || !answerId) return null;
      const slot = slots.get(clientThreadId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(clientThreadId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(clientThreadId) {
      const prior = slots.get(clientThreadId);
      if (!clientThreadId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      slots.set(clientThreadId, slot);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-bind-receipts?clientThreadId=${encodeURIComponent(clientThreadId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text, action: row.action || null });
        if (slot.byAnswer.size) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slot.failedAt = now() || 1; }
    },
    async ensure(key, request, threadId) {
      if (!watched.has(key) || entries.has(key) || !request) return;
      entries.set(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-bind-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const changed = CHANGES.includes(result?.status) && (result.boardId === null || typeof result.boardId === 'string') && typeof result.receiptText === 'string' && result.receiptText;
        if (changed) {
          if (result.apply === true) apply(result.boardId, threadId);
          entries.set(key, { status: 'receipt', text: result.receiptText });
          slots.delete(request?.clientThreadId);
        } else entries.set(key, { status: 'none' });
      } catch { entries.set(key, { status: 'none' }); }
      try { invalidate(); } catch { /* drawing only */ }
    },
  };
}

// Flag EGDESK_RUN_PROJECT_BY_TALK (bridge capability runProjectTalk, default off): the person does not configure the run project, they say it.
// (1) While a Board's or the room's default decides the run project, the project chip and its panel are replaced by one quiet origin line.
// (2) Right before a send, the bridge asks the decision model once (run_project_pick: at most 8 other projects, or none) whether the message asks to do
//     this request in one of them. A pick becomes this request's run project through the same verified per-request target the panel sets, and one
//     receipt line stays under that answer (no buttons). The run folder is a permission scope: it changes only on the person's own words.
// (3) Nothing here opens the existing send block: a room whose project cannot be confirmed stays blocked exactly as before.
// Every new person-facing sentence of this flow (one place; not approved yet). The bridge helper (helper/egdesk-run-project-talk.mjs) reads the same constant.
export const RUN_PROJECT_TALK_TEXT = Object.freeze({
  /** The one quiet line in place of the project chip while a Board or room default decides the run project. */
  origin: name => `${name} 폴더에서 실행`,
  /** The receipt under the answer of a request whose run project was changed by talk. */
  receipt: name => `이 요청은 ${name}에서 실행합니다`,
  /** The line a room keeps when the request whose question was open was not sent because the person had left the room (same room: the existing 'input changed' line). */
  unsent: '확인하던 요청은 보내지 않았습니다. 초안은 그대로입니다.',
});
export const RUN_PROJECT_MAX_CANDIDATES = 8;
/** How many Boards' project links are read (local reads) to find the candidates. */
export const RUN_PROJECT_READ_MAX = 16;
export const runProjectTalkEnabled = bridgeState => bridgeState?.capabilities?.runProjectTalk === true;
const runProjectName = value => (typeof value === 'string' && value.trim() && value.length <= 120 && !/[\0\n\r]/.test(value) ? value.trim() : null);

/**
 * The origin line: { source: 'board'|'room', name, text, path } while the run project is decided by Board inheritance or the room default and this draft has
 * no per-request choice; otherwise null (the chip and panel stay: nothing decided, loading, reconnect needed, or a per-request choice the person can remove).
 */
export function runProjectOriginView({ on, requestSelected, room } = {}) {
  if (on !== true || requestSelected || room?.status !== 'ready') return null;
  const value = room.value;
  if (value?.status !== 'connected' || (value.source !== 'board' && value.source !== 'room')) return null;
  const name = runProjectName(value.project?.title);
  if (!name) return null;
  return { source: value.source, name, text: RUN_PROJECT_TALK_TEXT.origin(name), path: typeof value.project.displayPath === 'string' ? value.project.displayPath : '' };
}

/**
 * Whether this send is asked at all, from facts only: an ordinary DM send with text, no per-request choice yet, a room whose default is confirmed
 * (connected or none; a loading or unconfirmed room keeps today's block and is not asked) and at least one other Board. → { message, current,
 * currentProjectId, boards: [{ boardId, title }] (at most RUN_PROJECT_READ_MAX) } or null. Boards whose title appears in the message as written come first
 * (a comparison with the person's own data, not a word list); the rest keep their order. Which one is meant is the decision model's call.
 */
export function runProjectAskPlan({ on, threadType, content, requestSelected, requestInvalid, room, boards, busy, reserved } = {}) {
  if (on !== true || threadType !== 'dm' || busy || reserved || requestSelected || requestInvalid) return null;
  const message = String(content ?? '').trim();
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
  const lower = message.toLowerCase();
  const named = list.filter(board => lower.includes(board.title.toLowerCase()));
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
  const asking = new Set();
  const held = new Map();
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
  const redraw = () => { try { invalidate(); } catch { /* drawing only */ } };
  return {
    asking: threadId => asking.has(threadId),
    begin(threadId) { asking.add(threadId); },
    end(threadId) { asking.delete(threadId); },
    hold(threadId, entry) { held.set(threadId, entry); },
    held: threadId => held.get(threadId) || null,
    drop(threadId) { held.delete(threadId); },
    /** → { index, pickId, text } for an accepted pick of one of the listed candidates, otherwise null (not asked, none, unsure, failed). */
    async pick({ message, current, candidates } = {}) {
      if (!Array.isArray(candidates) || !candidates.length || candidates.length > RUN_PROJECT_MAX_CANDIDATES) return null;
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/run-project-pick`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(),
          body: JSON.stringify({ message, current: current ?? null, candidates: candidates.map(c => ({ board: c.board, project: c.project ?? null })) }) });
        if (!response.ok) return null;
        const result = await response.json();
        return result?.status === 'pick' && Number.isInteger(result.index) && result.index >= 0 && result.index < candidates.length
          && typeof result.pickId === 'string' && result.pickId && typeof result.receiptText === 'string' && result.receiptText
          ? { index: result.index, pickId: result.pickId, text: result.receiptText } : null;
      } catch { return null; }
    },
    attach(requestId, entry) {
      if (typeof requestId !== 'string' || !requestId || !entry) return;
      byRequest.set(requestId, { pickId: entry.pickId, text: entry.text, recorded: false });
      if (byRequest.size > 50) byRequest.delete(byRequest.keys().next().value);
      redraw();
    },
    liveFor: requestId => (typeof requestId === 'string' ? byRequest.get(requestId) || null : null),
    async record(requestId, turn) {
      const entry = byRequest.get(requestId);
      if (!entry || entry.recorded || !turn?.conversationId || !turn.runId || !turn.answerId) return;
      entry.recorded = true;
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/run-project-receipt`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(),
          body: JSON.stringify({ pickId: entry.pickId, turn: { conversationId: turn.conversationId, runId: turn.runId, answerId: turn.answerId } }) });
        if (!response.ok) throw new Error('bridge');
        if ((await response.json())?.status === 'recorded') { slots.delete(turn.conversationId); redraw(); }
      } catch { /* the live line still shows until the window closes */ }
    },
    receiptFor(conversationId, answerId) {
      if (!conversationId || !answerId) return null;
      const slot = slots.get(conversationId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(conversationId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(conversationId) {
      const prior = slots.get(conversationId);
      if (!conversationId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      slots.set(conversationId, slot);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/run-project-receipts?conversationId=${encodeURIComponent(conversationId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text });
        if (slot.byAnswer.size) redraw();
      } catch { slot.failedAt = now() || 1; }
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
    entry: key => entries.get(key) || null,
    watch(key) { if (key && !watched.has(key)) { watched.add(key); if (watched.size > 400) watched.delete(watched.values().next().value); } },
    /** May this finished turn be asked now: seen running in this window and not asked yet. */
    due: key => watched.has(key) && !entries.has(key),
    skip(key) { if (key && !entries.has(key)) entries.set(key, { status: 'none' }); },
    // The persisted receipt of an answer (read once per conversation), or null; asking never blocks drawing.
    receiptFor(clientThreadId, answerId) {
      if (!clientThreadId || !answerId) return null;
      const slot = slots.get(clientThreadId);
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void this.loadReceipts(clientThreadId); return slot?.byAnswer.get(answerId) || null; } // after a failure: the same 5 s wait as createMembrainController
      return slot.byAnswer.get(answerId) || null;
    },
    async loadReceipts(clientThreadId) {
      const prior = slots.get(clientThreadId);
      if (!clientThreadId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
      const slot = { byAnswer: new Map(), failedAt: 0 };
      slots.set(clientThreadId, slot);
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-membership-receipts?clientThreadId=${encodeURIComponent(clientThreadId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
        if (!response.ok) throw new Error('bridge');
        const found = await response.json();
        for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text) slot.byAnswer.set(row.answerId, { text: row.text, action: row.action || null });
        if (slot.byAnswer.size) { try { invalidate(); } catch { /* drawing only */ } }
      } catch { slot.failedAt = now() || 1; }
    },
    async ensure(key, request) {
      if (!watched.has(key) || entries.has(key) || !request) return;
      entries.set(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/board-membership-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(request) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const changed = CHANGES.includes(result?.status) && typeof result.cardId === 'string' && result.cardId && (result.boardId === null || typeof result.boardId === 'string') && typeof result.receiptText === 'string' && result.receiptText;
        if (changed) {
          if (result.apply === true) { try { apply({ status: result.status, cardId: result.cardId, boardId: result.boardId }); } catch { /* the receipt still tells what was asked for */ } }
          entries.set(key, { status: 'receipt', text: result.receiptText });
          slots.delete(request?.clientThreadId);
        } else entries.set(key, { status: 'none' });
      } catch { entries.set(key, { status: 'none' }); }
      try { invalidate(); } catch { /* drawing only */ }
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
    names.add(String(labelOf(message) ?? ''));
    if (names.size > 1) return true;
  }
  return false;
}
/** placeReceiptActor(block, { el, name, photo, text, toneClass }) → the mark (first child of the block) or null. One mark per block. */
export function placeReceiptActor(block, { el, name = '', photo = null, text = '', toneClass = '' } = {}) {
  if (!block || typeof el !== 'function' || !name) return null;
  if (block.querySelector?.(':scope > [data-testid="chat-receipt-actor"]')) return null;
  const mark = el('span', { class: `egd-codex-message-avatar egd-codex-receipt-actor${toneClass}`, role: 'img', 'aria-label': name, title: name, data: { testid: 'chat-receipt-actor' } },
    photo ? el('img', { class: 'egd-profile-avatar-image', src: photo, alt: '', draggable: 'false' }) : text);
  block.insertBefore(mark, block.firstChild);
  return mark;
}
// EGD-RCPTACTOR-END
