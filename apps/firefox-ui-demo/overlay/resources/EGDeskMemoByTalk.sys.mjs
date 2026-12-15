import { BRIDGE_BASE, RECEIPT_RETRY_MS } from './EGDeskMembrainOntology.sys.mjs';

// Flag EGDESK_MEMO_BY_TALK (bridge capability memoByTalk, default off; round p lane MEMOBYTALK): in a DM the person's words may ask to keep something as a memo
// ("방금 답 메모로 남겨줘") or to take that memo back ("방금 그 메모 지워줘"). The bridge asks the decision model once per finished turn and answers
// { status: 'create'|'undo', memoId, source, receiptText, apply }. This is the screen's part as pure rules plus the once-per-turn asker. The memo's text is never
// sent: the screen takes it from its own conversation (the person's words, the answer given before the message, or the answer to this message) when the bridge says which.
const MARKER_URL = 'chrome://userchrome/content/egdesk-ontology-binding.json';
const HEX = /^[a-f0-9]{64}$/;
export const MEMO_TALK_MAX_CHARS = 2000; // MemoState's memo text limit
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

export const memoTalkEnabled = bridgeState => bridgeState?.capabilities?.memoByTalk === true;

/** The words of the memo from a text of the conversation: whole text, trimmed, cut to the memo limit; '' when there is none. */
export function memoTalkText(value) {
  const body = text(value);
  return body.length > MEMO_TALK_MAX_CHARS ? body.slice(0, MEMO_TALK_MAX_CHARS).trimEnd() : body;
}

/** The answer just given for a turn: the last assistant message of that run (or of that answer), as { text } or null. */
export function memoTalkAnswer({ thread, run } = {}) {
  const rows = (thread?.messages || []).filter(m => m?.role === 'assistant' && ((run?.runId && m.runId === run.runId) || (run?.answerId && m.answerId === run.answerId)));
  const last = rows.at(-1);
  const body = memoTalkText(last?.text ?? last?.content);
  return body ? { text: body } : null;
}

/** The answer the assistant gave BEFORE the person's current message: the last assistant message that stands before the last human message, as { text } or null. */
export function memoTalkBefore({ thread } = {}) {
  const rows = thread?.messages || [];
  let at = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]?.role === 'user') { at = i; break; }
  if (at < 0) return null;
  for (let i = at - 1; i >= 0; i -= 1) {
    if (rows[i]?.role !== 'assistant') continue;
    const body = memoTalkText(rows[i].text ?? rows[i].content);
    if (body) return { text: body };
  }
  return null;
}

/** After a memo was made by talk the person's typing must not move: true when the element that had focus lost it and can take it back. */
export function memoTalkFocusLost({ before, after, body } = {}) {
  return !!before && before !== body && before !== after && before.isConnected === true && typeof before.focus === 'function';
}

/**
 * The request for a finished turn of a DM, and the three texts the screen keeps for itself: { body, texts: { words, before, answer } }, or null when there is nothing to ask
 * (a Board Thread, an unfinished turn, no human words). open: the ids of the memo cards open now; memoId: the id a new memo of this turn would get.
 */
export function memoTalkRequest({ run, thread, dm = false, clientThreadId, open = [], memoId } = {}) {
  if (!run || run.status !== 'completed' || !run.runId || dm !== true || !text(clientThreadId) || !text(memoId)) return null;
  const user = (thread?.messages || []).filter(m => m?.role === 'user').at(-1);
  const message = String(user?.text ?? user?.content ?? '').trim();
  if (!message || message.length > 4000) return null;
  const answer = memoTalkAnswer({ thread, run });
  const before = memoTalkBefore({ thread });
  const ids = (Array.isArray(open) ? open : []).map(text).filter(Boolean).slice(0, 200);
  return {
    body: { message, clientThreadId, hasAnswer: !!answer, hasBefore: !!before, memoId, open: ids, turn: { ...(run.conversationId ? { conversationId: run.conversationId } : {}), runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } },
    texts: { words: memoTalkText(message), before: before?.text || '', answer: answer?.text || '' },
  };
}

/** What a bridge answer means on this screen: { action: 'create', memoId, text } (text from the conversation), { action: 'undo', memoId }, or null when the text is empty. */
export function memoTalkTarget(result, texts = {}) {
  if (!text(result?.memoId)) return null;
  if (result.status === 'undo') return { action: 'undo', memoId: result.memoId };
  if (result.status !== 'create') return null;
  const body = result.source === 'answer' ? text(texts.answer) : result.source === 'before' ? text(texts.before) : result.source === 'words' ? text(texts.words) : '';
  return body ? { action: 'create', memoId: result.memoId, text: body } : null;
}

/**
 * Round p lane MEMOFLY: where a memo made by talk came from, as one of the bubbles the Chat card shows (pure: the lists are handed in, oldest first).
 * 'words' is the person's newest message, 'answer' the newest answer, 'before' the answer before it; null when there is none (or the source is unknown).
 */
export function memoFlightSource(source, bubbles = {}) {
  const user = Array.isArray(bubbles.user) ? bubbles.user : [], assistant = Array.isArray(bubbles.assistant) ? bubbles.assistant : [];
  if (source === 'words') return user.length ? user[user.length - 1] : null;
  if (source === 'answer') return assistant.length ? assistant[assistant.length - 1] : null;
  if (source === 'before') return assistant.length > 1 ? assistant[assistant.length - 2] : null;
  return null;
}

/** True when the middle of rect lies inside clip (a bubble scrolled out of its chat is not a place to fly from). Both are { left, top, width, height }. */
export function rectCentreWithin(rect, clip) {
  const n = v => typeof v === 'number' && Number.isFinite(v);
  if (![rect?.left, rect?.top, rect?.width, rect?.height, clip?.left, clip?.top, clip?.width, clip?.height].every(n) || rect.width <= 0 || rect.height <= 0 || clip.width <= 0 || clip.height <= 0) return false;
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  return x >= clip.left && x <= clip.left + clip.width && y >= clip.top && y <= clip.top + clip.height;
}

/** controller: watch(key) while the turn runs, ensure(key, request) once finished; apply(target) is called only for a fresh answer. */
// A memo made by talk must not make the desk move: a free spot of `size` fully inside `safe` (the visible part, bars already taken out) that overlaps no rect of
// `occupied` (kept `gap` clear), the one closest to the Chat card (rect-to-rect distance, then nearest to the spot right of the Chat, level with its top).
// Pure: rects are { x, y, width, height }, in any one coordinate space. Null when the view has no such room: the caller then keeps today's way (standard spot, reveal).
export function memoViewSpot({ size, safe, occupied = [], chat, gap = 12 } = {}) {
  const w = size?.width, h = size?.height;
  const ok = r => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
  if (!Number.isFinite(w) || !Number.isFinite(h) || !(w > 0 && h > 0) || !safe || ![safe.left, safe.top, safe.right, safe.bottom].every(Number.isFinite) || !ok(chat) || !Number.isFinite(gap) || !(gap >= 0)) return null;
  const minX = Math.ceil(safe.left), maxX = Math.floor(safe.right - w), minY = Math.ceil(safe.top), maxY = Math.floor(safe.bottom - h);
  if (maxX < minX || maxY < minY) return null;
  const rects = (Array.isArray(occupied) ? occupied : []).filter(ok);
  const prefer = { x: chat.x + chat.width + 24, y: chat.y + 48 };
  const edges = (lo, hi, list, want) => [...new Set([lo, hi, Math.min(hi, Math.max(lo, Math.round(want))), ...list].map(Math.round))].filter(v => Number.isFinite(v) && v >= lo && v <= hi);
  const xs = edges(minX, maxX, rects.flatMap(r => [r.x - gap - w, r.x + r.width + gap]), prefer.x);
  const ys = edges(minY, maxY, rects.flatMap(r => [r.y - gap - h, r.y + r.height + gap]), prefer.y);
  const free = (x, y) => rects.every(r => x + w + gap <= r.x || x >= r.x + r.width + gap || y + h + gap <= r.y || y >= r.y + r.height + gap);
  let best = null;
  for (const x of xs) for (const y of ys) {
    if (!free(x, y)) continue;
    const dx = Math.max(chat.x - (x + w), x - (chat.x + chat.width), 0), dy = Math.max(chat.y - (y + h), y - (chat.y + chat.height), 0);
    const key = [Math.hypot(dx, dy), Math.hypot(x - prefer.x, y - prefer.y), y, x];
    const less = !best || (() => { for (let i = 0; i < key.length; i++) if (key[i] !== best.key[i]) return key[i] < best.key[i]; return false; })();
    if (less) best = { x, y, key };
  }
  return best ? { x: best.x, y: best.y, width: w, height: h, inView: true } : null;
}

export function createMemoByTalkController({ fetch: doFetch, apply = () => {}, invalidate = () => {}, now = Date.now } = {}) {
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
  async function loadReceipts(clientThreadId) {
    const prior = slots.get(clientThreadId);
    if (!clientThreadId || (prior && !(prior.failedAt && now() - prior.failedAt >= RECEIPT_RETRY_MS))) return;
    const slot = { byAnswer: new Map(), failedAt: 0 };
    slots.set(clientThreadId, slot);
    try {
      const response = await doFetch(`${BRIDGE_BASE}/ontology/memo-by-talk-receipts?clientThreadId=${encodeURIComponent(clientThreadId)}`, { cache: 'no-store', credentials: 'omit', headers: await headers() });
      if (!response.ok) throw new Error('bridge');
      const found = await response.json();
      for (const row of Array.isArray(found?.receipts) ? found.receipts : []) if (typeof row?.answerId === 'string' && row.answerId && typeof row.text === 'string' && row.text && typeof row.memoId === 'string') slot.byAnswer.set(row.answerId, { text: row.text, action: row.action || null, memoId: row.memoId });
      if (slot.byAnswer.size) { try { invalidate(); } catch { /* drawing only */ } }
    } catch { slot.failedAt = now() || 1; }
  }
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
      if (!slot || (slot.failedAt && now() - slot.failedAt >= RECEIPT_RETRY_MS)) { void loadReceipts(clientThreadId); return slot?.byAnswer.get(answerId) || null; }
      return slot.byAnswer.get(answerId) || null;
    },
    loadReceipts,
    async ensure(key, request) {
      const body = request?.body;
      if (!watched.has(key) || entries.has(key) || !body) return;
      entries.set(key, { status: 'asking' });
      try {
        const response = await doFetch(`${BRIDGE_BASE}/ontology/memo-by-talk-intent`, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: await headers(), body: JSON.stringify(body) });
        if (!response.ok) throw new Error('bridge');
        const result = await response.json();
        const target = (result?.status === 'create' || result?.status === 'undo') && typeof result.receiptText === 'string' && result.receiptText ? memoTalkTarget(result, request.texts) : null;
        if (target) {
          let applied = result.apply !== true;
          if (result.apply === true) { try { applied = apply(target, { source: result.source }) !== false; } catch { applied = false; /* the receipt still tells what was asked for */ } }
          entries.set(key, { status: 'receipt', text: result.receiptText, memoId: result.memoId, action: target.action, applied });
          slots.delete(body.clientThreadId);
        } else entries.set(key, { status: 'none' });
      } catch { entries.set(key, { status: 'none' }); }
      try { invalidate(); } catch { /* drawing only */ }
    },
  };
}
