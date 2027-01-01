// Canvas memos (sticky notes) and their reply threads: anchor, body, replies,
// resolved state, links to cards and the 'ask an Agent' draft. Pure data: no
// DOM, no sending, no waiting. A memo ask only drafts a Chat message; the
// caller sends it and records the ask only after the send succeeded.
//
// Patterns followed (no code copied):
// - Penpot (MPL-2.0, pattern only): a comment thread pinned to a position
//   inside a frame, a per-file sequence number, a resolved flag and a first
//   comment kept apart from later replies (backend/src/app/rpc/commands/
//   comments.clj create-comment-thread / update-comment-thread; frontend
//   workspace comments update-comment-thread-position re-finds the frame).
// - Two fixed frames instead of a free size (CNV-06 decision): folded
//   240×160 shows the body, expanded 320×280 adds the reply thread and
//   [Agent에게 묻기]. The body scrolls inside the frame.
// - CopilotKit (MIT, Copyright (c) Atai Barkai): a response is only live
//   while its request is still executing (packages/react-core/src/v2/hooks/
//   use-human-in-the-loop.tsx). Here: an Agent answer joins a memo only while
//   that memo's ask is pending.
// - JSON Canvas 1.0 (MIT): edges fromNode/toNode/toEnd/label.
// Contract and product rules: docs/AI_CANVAS_ANNOTATION_LAYER.md (메모 section).

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const token = value => typeof value === 'string' && TOKEN.test(value) ? value : null;
// Chat's answer identity is an opaque run key (conversationId/runId).
// The helper permits up to 300 characters per native ID; no other memo ID
// gets this longer, two-part grammar, and the value is never treated as a path.
const CHAT_ANSWER_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,299}\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,299}$/;
const answerIdentifier = value => token(value) || (typeof value === 'string' && CHAT_ANSWER_ID.test(value) ? value : null);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const msTime = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const safeNow = value => msTime(value) ?? Date.now();
const memoRevision = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const knownMemoBasis = memo => [...memo.asks, ...memo.replies].some(item => memoRevision(item.basedOnMemoRevision) !== null);
const round1 = value => Math.round(value * 10) / 10;
const round4 = value => Math.round(value * 10000) / 10000;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const MEMO_LIMITS = Object.freeze({
  text: 2000, reply: 2000, replies: 200, asks: 50, links: 8,
  name: 40, linkLabel: 80, question: 500, askText: 4000, askContextReplies: 3, askContextReply: 300,
  target: 80, coordinate: 1e7,
});
export const MEMO_FRAME = Object.freeze({
  folded: Object.freeze({ width: 240, height: 160 }),
  expanded: Object.freeze({ width: 320, height: 280 }),
});

// When the Desk is full, put the folded memo where it covers the least card
// area. Intersection area is bilinear between card edges, so extrema are at
// the edges (and the preferred point breaks ties on flat stretches).
// A card's close button weighs far more than blank paper, so it stays in reach.
const CLOSE_CORNER = Object.freeze({ width: 48, height: 40, weight: 8 });
export function leastCoveredMemoPoint(safe, target, cards, preferNearby = false) {
  const { width, height } = MEMO_FRAME.folded;
  const left = Math.ceil(safe.left), top = Math.ceil(safe.top);
  const right = Math.max(left, Math.floor(safe.right - width));
  const bottom = Math.max(top, Math.floor(safe.bottom - height));
  const visible = cards.filter(rect => validRect(rect) && rect.x < safe.right && rect.x + rect.width > safe.left
    && rect.y < safe.bottom && rect.y + rect.height > safe.top).flatMap(rect => {
    const cornerWidth = Math.min(CLOSE_CORNER.width, rect.width);
    return [rect, { x: rect.x + rect.width - cornerWidth, y: rect.y, width: cornerWidth,
      height: Math.min(CLOSE_CORNER.height, rect.height), weight: CLOSE_CORNER.weight }];
  });
  const axis = (start, size, min, max, coordinate, extent) => {
    const edges = visible.flatMap(rect => {
      const first = rect[coordinate], last = first + rect[extent];
      return [first - size, first, last - size, last];
    });
    return [...new Set([min, max, Math.round(start), ...edges].map(value => clamp(value, min, max)))];
  };
  const xs = axis(target.x, width, left, right, 'x', 'width');
  const ys = axis(target.y, height, top, bottom, 'y', 'height');
  const nearby = [];
  const tolerance = width * height / 100;
  let best = { x: left, y: top }, minArea = Infinity, minDistance = Infinity;
  for (const x of xs) for (const y of ys) {
    const area = visible.reduce((sum, rect) => sum + (rect.weight || 1)
      * Math.max(0, Math.min(x + width, rect.x + rect.width) - Math.max(x, rect.x))
      * Math.max(0, Math.min(y + height, rect.y + rect.height) - Math.max(y, rect.y)), 0);
    const distance = Math.hypot(x - target.x, y - target.y);
    if (preferNearby && area <= minArea + tolerance) nearby.push({ x, y, area, distance });
    if (area < minArea || (area === minArea && distance < minDistance)) {
      best = { x, y }; minArea = area; minDistance = distance;
    }
  }
  // An uncovered spot always wins. Otherwise only a sliver of extra overlap
  // can trade for proximity to the press, measured from the true minimum.
  if (minArea > 0) for (const { x, y, area, distance } of nearby) {
    if (area <= minArea + tolerance && distance < minDistance) {
      best = { x, y }; minDistance = distance;
    }
  }
  return best;
}
// failed: the run ended without an answer (error, interrupted, unavailable);
// the memo keeps a row with [다시 묻기] until the user closes it (CNV-06).
export const MEMO_ASK_STATUSES = Object.freeze(['pending', 'answered', 'cancelled', 'failed']);
// How far (world px) a memo may sit outside the window it is pinned to.
export const MEMO_ANCHOR_REACH = 4000;

const MEMO_BODY_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const MEMO_LINE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const MEMO_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function sliceUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function body(value) {
  if (typeof value !== 'string') return '';
  let out = value.replace(/\r\n?/g, '\n').replace(MEMO_BODY_CTRL_RE, '').replace(MEMO_LONE_SURROGATE_RE, '');
  if (/[\u1100-\u11ff]/.test(out)) {
    try { out = out.normalize('NFC'); } catch {}
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}
function oneLine(value, max) {
  if (typeof value !== 'string') return null;
  let out = value.replace(MEMO_LINE_CTRL_RE, ' ').replace(MEMO_LONE_SURROGATE_RE, '');
  if (/[\u1100-\u11ff]/.test(out)) {
    try { out = out.normalize('NFC'); } catch {}
  }
  const clean = out.replace(/\s+/g, ' ').trim();
  return clean ? sliceUtf16Safe(clean, max) : null;
}
const worldPoint = raw => raw && finite(raw.x) && finite(raw.y) && Math.abs(raw.x) <= MEMO_LIMITS.coordinate && Math.abs(raw.y) <= MEMO_LIMITS.coordinate
  ? { x: round1(raw.x), y: round1(raw.y) } : null;
const validRect = rect => rect && finite(rect.x) && finite(rect.y) && finite(rect.width) && finite(rect.height) && rect.width > 0 && rect.height > 0;

// A memo is pinned to the card under it (as a 0..1 ratio of the card, so it
// follows move and resize) or to the free Canvas. A card anchor also keeps
// the last world point, so the memo stays visible when the card is closed.
// offset: a memo placed beside its card keeps that world distance from the
// card's nearest edge point (the ratio), so the gap survives a resize.
// label: the card's name when the memo was pinned, shown only on the memo
// itself once that card is closed ('대상 없음'). Never part of an Agent ask.
function normAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.kind === 'card') {
    const cardId = token(raw.cardId);
    if (!cardId || !finite(raw.x) || !finite(raw.y)) return null;
    const anchor = { kind: 'card', cardId, x: round4(clamp(raw.x, 0, 1)), y: round4(clamp(raw.y, 0, 1)) };
    const at = worldPoint(raw.at);
    if (at) anchor.at = at;
    if (finite(raw.offset?.x) && finite(raw.offset?.y)) {
      const offset = { x: round1(clamp(raw.offset.x, -MEMO_ANCHOR_REACH, MEMO_ANCHOR_REACH)), y: round1(clamp(raw.offset.y, -MEMO_ANCHOR_REACH, MEMO_ANCHOR_REACH)) };
      if (offset.x || offset.y) anchor.offset = offset;
    }
    const label = oneLine(raw.label, MEMO_LIMITS.target);
    if (label) anchor.label = label;
    return anchor;
  }
  const point = worldPoint(raw);
  return raw.kind === 'canvas' && point ? { kind: 'canvas', ...point } : null;
}

function normAuthor(raw) {
  if (raw?.kind === 'user') return { kind: 'user' };
  if (raw?.kind !== 'agent') return null;
  const agentId = token(raw.agentId);
  if (!agentId) return null;
  const author = { kind: 'agent', agentId };
  const name = oneLine(raw.name, MEMO_LIMITS.name);
  if (name) author.name = name;
  return author;
}

function normReply(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = token(raw.id);
  const author = normAuthor(raw.author);
  const text = body(raw.text);
  if (!id || !author || !text) return null;
  const reply = { id, author, text: sliceUtf16Safe(text, MEMO_LIMITS.reply) };
  if (author.kind === 'agent') {
    const answerId = answerIdentifier(raw.answerId);
    if (!answerId) return null;
    reply.answerId = answerId;
    for (const key of ['askId', 'runId']) {
      const value = token(raw[key]);
      if (value) reply[key] = value;
    }
    const basedOn = memoRevision(raw.basedOnMemoRevision);
    if (reply.askId && basedOn !== null) reply.basedOnMemoRevision = basedOn;
    if (raw.truncated === true || text.length > MEMO_LIMITS.reply) reply.truncated = true;
  }
  const createdAt = msTime(raw.createdAt);
  if (createdAt !== null) reply.createdAt = createdAt;
  return reply;
}

// requestId/threadId: the Chat request the question went out as, so the
// answer finds its memo again after a restart.
function normAsk(raw) {
  const askId = token(raw?.askId), agentId = token(raw?.agentId);
  if (!askId || !agentId) return null;
  const ask = { askId, agentId, status: MEMO_ASK_STATUSES.includes(raw.status) ? raw.status : 'pending' };
  for (const key of ['requestId', 'threadId']) {
    const value = token(raw[key]);
    if (value) ask[key] = value;
  }
  const answerId = answerIdentifier(raw.answerId);
  if (ask.status === 'answered' && answerId) ask.answerId = answerId;
  const askedAt = msTime(raw.askedAt);
  if (askedAt !== null) ask.askedAt = askedAt;
  const basedOn = memoRevision(raw.basedOnMemoRevision);
  if (basedOn !== null) ask.basedOnMemoRevision = basedOn;
  return ask;
}

function normLinks(raw, ownId) {
  const links = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (links.length >= MEMO_LIMITS.links) break;
    const targetViewId = token(item?.targetViewId);
    if (!targetViewId || targetViewId === ownId || seen.has(targetViewId)) continue;
    seen.add(targetViewId);
    const link = { targetViewId };
    const label = oneLine(item.label, MEMO_LIMITS.linkLabel);
    if (label) link.label = label;
    links.push(link);
  }
  return links;
}

function normFoldedSize(raw) {
  const width = Math.round(Number(raw?.width)), height = Math.round(Number(raw?.height));
  return width >= 12 && height >= 12 && width <= MEMO_LIMITS.coordinate && height <= MEMO_LIMITS.coordinate ? { width, height } : null;
}

// A memo from the screen or a saved Board. Lenient on restore (bad replies,
// asks and links are dropped, an over-long body is cut) but a memo without an
// id or a place is refused. The input is not mutated.
export function normalizeMemoRecord(raw, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  if (!raw || typeof raw !== 'object') throw new TypeError('메모가 없습니다.');
  const id = token(raw.id);
  if (!id) throw new Error('메모 id가 없습니다.');
  const anchor = normAnchor(raw.anchor);
  if (!anchor) throw new Error('메모를 둘 자리가 없습니다.');
  const memo = { version: 1, id };
  if (Number.isSafeInteger(raw.seq) && raw.seq > 0) memo.seq = raw.seq;
  memo.anchor = anchor;
  memo.expanded = raw.expanded === true;
  const foldedSize = memo.expanded ? normFoldedSize(raw.foldedSize) : null;
  if (foldedSize) memo.foldedSize = foldedSize;
  memo.author = normAuthor(raw.author) || { kind: 'user' };
  memo.text = sliceUtf16Safe(body(raw.text), MEMO_LIMITS.text);
  const revision = memoRevision(raw.revision);
  if (revision !== null) memo.revision = revision; // Legacy records stay unknown, not versioned retroactively.
  memo.resolved = raw.resolved === true;
  const ts = safeNow(now);
  memo.createdAt = msTime(raw.createdAt) ?? ts;
  memo.updatedAt = Math.max(memo.createdAt, msTime(raw.updatedAt) ?? memo.createdAt);
  const replies = [];
  const replyIds = new Set(), answerIds = new Set();
  for (const item of Array.isArray(raw.replies) ? raw.replies : []) {
    if (replies.length >= MEMO_LIMITS.replies) break;
    const reply = normReply(item);
    if (!reply || replyIds.has(reply.id) || (reply.answerId && answerIds.has(reply.answerId))) continue;
    replyIds.add(reply.id);
    if (reply.answerId) answerIds.add(reply.answerId);
    replies.push(reply);
  }
  memo.replies = replies;
  const asks = [];
  const askIds = new Set();
  for (const item of Array.isArray(raw.asks) ? raw.asks : []) {
    if (asks.length >= MEMO_LIMITS.asks) break;
    const ask = normAsk(item);
    if (!ask || askIds.has(ask.askId)) continue;
    askIds.add(ask.askId);
    asks.push(ask);
  }
  memo.asks = asks;
  for (const reply of replies) {
    if (reply.basedOnMemoRevision === undefined) continue;
    const ask = asks.find(item => item.askId === reply.askId && item.agentId === reply.author.agentId
      && item.status === 'answered' && item.answerId === reply.answerId);
    if (!ask || ask.basedOnMemoRevision !== reply.basedOnMemoRevision) delete reply.basedOnMemoRevision;
  }
  memo.links = normLinks(raw.links, id);
  return memo;
}

// Topmost card under the point wins (cards are passed in paint order, last on
// top), as Penpot re-finds the frame for a moved thread.
// cards: [{ id, rect: {x, y, width, height} }] in Canvas world coordinates.
export function memoAnchorAt(point, cards = []) {
  const at = worldPoint(point);
  if (!at) return null;
  const list = Array.isArray(cards) ? cards : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const card = list[index];
    const cardId = token(card?.id);
    const rect = card?.rect;
    if (!cardId || !validRect(rect)) continue;
    if (at.x >= rect.x && at.x <= rect.x + rect.width && at.y >= rect.y && at.y <= rect.y + rect.height) {
      return memoAnchorBeside(at, card);
    }
  }
  return { kind: 'canvas', ...at };
}

// Pin to this card wherever the memo is: on it (ratio only) or beside it
// (ratio of the card's nearest edge point plus the world offset from there).
// card: { id, rect, label? }.
export function memoAnchorBeside(point, card) {
  const at = worldPoint(point);
  const cardId = token(card?.id);
  const rect = card?.rect;
  if (!at || !cardId || !validRect(rect)) return null;
  const maxX = rect.x + rect.width;
  const maxY = rect.y + rect.height;
  if (!finite(maxX) || !finite(maxY)) return null;
  const near = { x: clamp(at.x, rect.x, maxX), y: clamp(at.y, rect.y, maxY) };
  const rx = (near.x - rect.x) / rect.width;
  const ry = (near.y - rect.y) / rect.height;
  if (!finite(rx) || !finite(ry)) return null;
  return normAnchor({ kind: 'card', cardId, x: rx, y: ry, at,
    offset: { x: at.x - near.x, y: at.y - near.y }, label: card.label });
}

// target: the window the memo is about when it opens beside it (Dock [메모]
// with a window selected). Without one the point decides, as on a drop.
export function createMemoRecord(opts) {
  const { id, seq, point, cards = [], target = null, text = '', author = null, now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const anchor = target ? memoAnchorBeside(point, target) : memoAnchorAt(point, cards);
  if (!anchor) throw new Error('메모를 둘 자리가 없습니다.');
  if (body(text).length > MEMO_LIMITS.text) throw new Error(`메모는 ${MEMO_LIMITS.text}자까지 쓸 수 있습니다.`);
  return normalizeMemoRecord({ id, seq, anchor, text, revision: 1, author: author || { kind: 'user' }, createdAt: now, updatedAt: now }, { now });
}

// The user dropped the memo somewhere else: re-pin to whatever is under it.
// A memo that sat beside its window (offset) and lands on empty Canvas stays
// linked to that window; a memo lifted off the window it lay on comes free.
export function moveMemo(memo, point, cards = [], opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const list = Array.isArray(cards) ? cards : [];
  let anchor = memoAnchorAt(point, list);
  if (!anchor) throw new Error('메모를 둘 자리가 없습니다.');
  if (anchor.kind === 'canvas' && memo.anchor?.kind === 'card' && memo.anchor.offset) {
    const current = list.find(card => card?.id === memo.anchor.cardId && validRect(card.rect));
    if (current) anchor = memoAnchorBeside(point, { ...current, label: current.label || memo.anchor.label }) || anchor;
  }
  return { ...memo, anchor, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

// [다시 연결]: pin the memo, where it is now, to the window the user chose.
export function attachMemoToCard(memo, card, point, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const anchor = token(card?.id) !== memo.id ? memoAnchorBeside(point, card) : null;
  if (!anchor) throw new Error('메모를 이을 대상을 찾을 수 없습니다.');
  return { ...memo, anchor, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

// The thin line from a memo to the window it is pinned to, in world
// coordinates: along the line between the two centres, from the memo's edge
// to the window's edge. null when the memo lies on or touches the window (the
// badge already names it). angle: degrees, for a rotated 1px box.
export function memoTetherSegment(memoRect, targetRect, opts) {
  const rawMin = opts && typeof opts === 'object' ? opts.minLength : 8;
  const minLength = finite(rawMin) && rawMin >= 0 ? rawMin : 8;
  if (!validRect(memoRect) || !validRect(targetRect)) return null;
  const from = { x: memoRect.x + memoRect.width / 2, y: memoRect.y + memoRect.height / 2 };
  const to = { x: targetRect.x + targetRect.width / 2, y: targetRect.y + targetRect.height / 2 };
  if (!finite(from.x) || !finite(from.y) || !finite(to.x) || !finite(to.y)) return null;
  const dx = to.x - from.x, dy = to.y - from.y;
  if (!finite(dx) || !finite(dy) || (!dx && !dy)) return null;
  const reach = rect => Math.min(dx ? rect.width / 2 / Math.abs(dx) : Infinity, dy ? rect.height / 2 / Math.abs(dy) : Infinity);
  const exit = reach(memoRect), enter = 1 - reach(targetRect);
  if (!finite(exit) || !finite(enter) || !(enter > exit)) return null;
  const length = (enter - exit) * Math.hypot(dx, dy);
  if (!finite(length) || length < minLength) return null;
  const x1 = round1(from.x + dx * exit);
  const y1 = round1(from.y + dy * exit);
  const x2 = round1(from.x + dx * enter);
  const y2 = round1(from.y + dy * enter);
  const roundedLen = round1(length);
  const angle = Math.round(Math.atan2(dy, dx) * 18000 / Math.PI) / 100;
  if (![x1, y1, x2, y2, roundedLen, angle].every(finite)) return null;
  return { x1, y1, x2, y2, length: roundedLen, angle };
}

// Length of the segment a-b inside a rect; a line along the rect's edge counts as outside.
function lengthInside(a, b, rect) {
  const dx = b.x - a.x, dy = b.y - a.y;
  let from = 0, to = 1;
  for (const [start, delta, low, high] of [[a.x, dx, rect.x + 1, rect.x + rect.width - 1], [a.y, dy, rect.y + 1, rect.y + rect.height - 1]]) {
    if (!delta) { if (start <= low || start >= high) return 0; continue; }
    const t1 = (low - start) / delta, t2 = (high - start) / delta;
    from = Math.max(from, Math.min(t1, t2));
    to = Math.min(to, Math.max(t1, t2));
  }
  return to > from ? (to - from) * Math.hypot(dx, dy) : 0;
}

const TETHER_EDGE_STEPS = [0.1, 0.3, 0.5, 0.7, 0.9];
const edgePoints = r => TETHER_EDGE_STEPS.flatMap(t => [
  { x: r.x + r.width * t, y: r.y, flat: true }, { x: r.x + r.width * t, y: r.y + r.height, flat: true },
  { x: r.x, y: r.y + r.height * t, flat: false }, { x: r.x + r.width, y: r.y + r.height * t, flat: false },
]);
// A line that leaves almost along an edge reads as part of that edge.
const skims = (p, dx, dy) => Math.abs(p.flat ? dy : dx) < 0.35 * Math.hypot(dx, dy);

// A line that shows only between two other cards says those two are linked. So both
// ends sit where memo and window can be seen, nothing covers the line in between, and
// it crosses as little of the other cards as possible. null: an end is fully covered.
export function memoTetherRoute(memoRect, targetRect, cards = []) {
  const base = memoTetherSegment(memoRect, targetRect);
  if (!base) return null;
  const z = rect => (finite(rect.zIndex) ? rect.zIndex : 0);
  const left = Math.min(memoRect.x, targetRect.x), right = Math.max(memoRect.x + memoRect.width, targetRect.x + targetRect.width);
  const top = Math.min(memoRect.y, targetRect.y), bottom = Math.max(memoRect.y + memoRect.height, targetRect.y + targetRect.height);
  const near = cards.filter(r => validRect(r) && r.x < right && r.x + r.width > left && r.y < bottom && r.y + r.height > top);
  const covered = (p, rect) => near.some(r => z(r) >= z(rect) && p.x > r.x && p.x < r.x + r.width && p.y > r.y && p.y < r.y + r.height);
  const crossing = (a, b) => near.reduce((sum, r) => sum + lengthInside(a, b, r), 0);
  const start = { x: base.x1, y: base.y1 }, end = { x: base.x2, y: base.y2 };
  let best = null;
  const consider = (a, b, bias) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 8 || (best && length + bias >= best.cost)) return;
    if (lengthInside(a, b, memoRect) || lengthInside(a, b, targetRect)) return;
    const cost = length + bias + crossing(a, b) * 10;
    if (!best || cost < best.cost) best = { a, b, cost };
  };
  const startSeen = !covered(start, memoRect), endSeen = !covered(end, targetRect);
  if (startSeen && endSeen) {
    consider(start, end, 0);
    if (best && !crossing(start, end)) return { ...base, zIndex: z(memoRect) };
  }
  const starts = edgePoints(memoRect).filter(p => !covered(p, memoRect));
  const ends = edgePoints(targetRect).filter(p => !covered(p, targetRect));
  if (startSeen) starts.push(start);
  if (endSeen) ends.push(end);
  for (const a of starts) for (const b of ends) {
    const dx = b.x - a.x, dy = b.y - a.y;
    consider(a, b, 24 + (a !== start && skims(a, dx, dy) ? 9000 : 0) + (b !== end && skims(b, dx, dy) ? 9000 : 0));
  }
  if (!best) return null;
  const { a, b } = best;
  const over = near.filter(r => z(r) >= z(memoRect) && lengthInside(a, b, r) > 0).map(z);
  return {
    x1: round1(a.x), y1: round1(a.y), x2: round1(b.x), y2: round1(b.y), length: round1(Math.hypot(b.x - a.x, b.y - a.y)),
    angle: Math.round(Math.atan2(b.y - a.y, b.x - a.x) * 18000 / Math.PI) / 100,
    zIndex: over.length ? Math.max(...over) + 1 : z(memoRect),
  };
}

// '답 기다리는 중' elapsed text for a pending ask. '' when the ask has no time.
export function memoWaitLabel(askedAt, now = Date.now()) {
  if (msTime(askedAt) === null || !finite(now)) return '';
  const minutes = Math.floor(Math.max(0, now - askedAt) / 60000);
  if (minutes < 1) return '방금 물음';
  if (minutes < 60) return `${minutes}분째`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}시간 ${minutes % 60}분째` : `${hours}시간째`;
  return `${Math.floor(hours / 24)}일째`;
}

// World position of the memo's top-left corner. attached: pinned to a card
// that is on the Canvas now. missing: its card is gone, last point shown.
export function memoPosition(memo, cards = []) {
  const anchor = memo?.anchor;
  if (anchor?.kind === 'canvas') {
    return finite(anchor.x) && finite(anchor.y) ? { x: anchor.x, y: anchor.y, attached: false, missing: false } : null;
  }
  if (anchor?.kind !== 'card') return null;
  if (!finite(anchor.x) || !finite(anchor.y)) return null;
  const list = Array.isArray(cards) ? cards : [];
  const card = list.find(item => {
    try { return item?.id === anchor.cardId && validRect(item.rect); } catch { return false; }
  });
  if (card) {
    const offX = finite(anchor.offset?.x) ? anchor.offset.x : 0;
    const offY = finite(anchor.offset?.y) ? anchor.offset.y : 0;
    const px = round1(card.rect.x + anchor.x * card.rect.width + offX);
    const py = round1(card.rect.y + anchor.y * card.rect.height + offY);
    return finite(px) && finite(py) ? { x: px, y: py, attached: true, missing: false } : null;
  }
  return anchor.at && finite(anchor.at.x) && finite(anchor.at.y)
    ? { x: anchor.at.x, y: anchor.at.y, attached: false, missing: true }
    : null;
}

// The frame the memo is drawn in. Folding is a view choice and leaves
// updatedAt alone: the memo's content did not change.
export function memoFrame(memo) {
  return memo?.expanded === true ? MEMO_FRAME.expanded : memo?.foldedSize || MEMO_FRAME.folded;
}

// Kept while the memo is open, so folding gives back the size it was left at.
export function keepFoldedSize(memo, size) {
  const { foldedSize, ...rest } = memo;
  const kept = memo.expanded === true ? normFoldedSize(size) : null;
  const usual = kept?.width === MEMO_FRAME.folded.width && kept?.height === MEMO_FRAME.folded.height;
  return kept && !usual ? { ...rest, foldedSize: kept } : foldedSize ? rest : memo;
}

export function setMemoExpanded(memo, expanded) {
  const next = expanded === true;
  if (next === memo.expanded) return memo;
  return { ...memo, expanded: next };
}

export function editMemoText(memo, text, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const next = body(text);
  if (next.length > MEMO_LIMITS.text) throw new Error(`메모는 ${MEMO_LIMITS.text}자까지 쓸 수 있습니다.`);
  if (next === memo.text) return memo;
  const previous = memoRevision(memo.revision) ?? Math.max(0,
    ...[...memo.asks, ...memo.replies].map(item => memoRevision(item.basedOnMemoRevision) ?? 0));
  const revision = previous + 1;
  // Never wrap an exhausted counter into a falsely matching historical version.
  return { ...memo, text: next, revision: Number.isSafeInteger(revision) ? revision : undefined, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

export function setMemoResolved(memo, resolved, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const next = resolved === true;
  if (next === memo.resolved) return memo;
  return { ...memo, resolved: next, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

// Penpot numbers threads per file; here per Board: next number after the
// highest one in use.
export function nextMemoSeq(memos = []) {
  return (Array.isArray(memos) ? memos : []).reduce((max, memo) => Number.isSafeInteger(memo?.seq) && memo.seq > max ? memo.seq : max, 0) + 1;
}

export function linkMemo(memo, targetViewId, label, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const id = token(targetViewId);
  if (!id || id === memo.id) throw new Error('메모를 이을 대상을 찾을 수 없습니다.');
  const others = memo.links.filter(link => link.targetViewId !== id);
  if (others.length >= MEMO_LIMITS.links) throw new Error(`메모 하나에는 ${MEMO_LIMITS.links}개까지 이을 수 있습니다.`);
  const links = normLinks([...others, { targetViewId: id, label }], memo.id);
  return { ...memo, links, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

export function unlinkMemo(memo, targetViewId, opts) {
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  if (!memo.links.some(link => link.targetViewId === targetViewId)) return memo;
  return { ...memo, links: memo.links.filter(link => link.targetViewId !== targetViewId), updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

// JSON Canvas 1.0 edges for export or drawing: memo node -> card node.
export function memoLinksForCanvas(memo) {
  return (Array.isArray(memo?.links) ? memo.links : []).map(link => ({ id: `${memo.id}->${link.targetViewId}`, fromNode: memo.id, toNode: link.targetViewId, toEnd: 'arrow',
    ...(link.label ? { label: link.label } : {}) }));
}

export const memoAuthorName = author => author?.kind === 'agent' ? author.name || 'Agent' : '나';

// Draft for [Agent에게 묻기]: one Chat message that carries the memo body, the
// card it sits on (target), its latest replies and the question, plus ids for
// routing the answer back. It does not change the memo; call recordMemoAsk
// after the message was sent.
export function memoAskDraft(memo, opts) {
  const { agentId, agentName, question = '', target = '' } = opts && typeof opts === 'object' ? opts : {};
  const agent = token(agentId);
  if (!agent) throw new Error('물어볼 Agent를 골라 주세요.');
  const ask = oneLine(question, MEMO_LIMITS.question + 1) || '';
  if (ask.length > MEMO_LIMITS.question) throw new Error(`질문은 ${MEMO_LIMITS.question}자까지 쓸 수 있습니다.`);
  if (!memo?.text && !ask) throw new Error('메모 내용이나 질문을 입력해 주세요.');
  const used = new Set(memo.asks.map(item => item.askId));
  let n = memo.asks.length + 1;
  while (used.has(`ask-${n}`)) n += 1;
  const recent = memo.replies.slice(-MEMO_LIMITS.askContextReplies)
    .map(reply => `${memoAuthorName(reply.author)}: ${sliceUtf16Safe(reply.text.replace(/\s+/g, ' '), MEMO_LIMITS.askContextReply)}`);
  const parts = [`[메모${memo.seq ? ` #${memo.seq}` : ''} · ${memo.id}]`, memo.text || '(내용 없음)'];
  const targetLabel = oneLine(target, MEMO_LIMITS.target);
  if (targetLabel) parts.push(`대상: ${targetLabel}`);
  if (recent.length) parts.push(`최근 답글:\n${recent.join('\n')}`);
  if (ask) parts.push(`질문: ${ask}`);
  const draft = { memoId: memo.id, askId: `ask-${n}`, agentId: agent, text: sliceUtf16Safe(parts.join('\n\n'), MEMO_LIMITS.askText),
    contextCardIds: [...new Set([...(memo.anchor?.kind === 'card' ? [memo.anchor.cardId] : []), ...memo.links.map(link => link.targetViewId)])] };
  const name = oneLine(agentName, MEMO_LIMITS.name);
  if (name) draft.agentName = name;
  // A new question observes the live body, even on an unversioned legacy memo.
  // This baseline is only for this new draft; historical missing bases stay missing.
  const revision = memoRevision(memo.revision) ?? (knownMemoBasis(memo) ? null : 0);
  if (revision !== null) draft.basedOnMemoRevision = revision;
  return draft;
}

// What a memo is called: its first line with words in it, as a person would point at a slip of paper. Nothing is stored; one with nothing
// on it is called what it looks like, for no memo shows its number. The number stays in the record and in the text sent to the engine.
export function memoName(memo, max = 40) {
  const line = String(memo?.text || '').split('\n').map(s => s.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+)/, '').replace(/\s+/g, ' ').trim()).find(Boolean);
  if (!line) return memo && !memo.replies?.length && !memo.asks?.length ? '빈 메모' : '메모';
  return line.length > max ? `${sliceUtf16Safe(line, max - 1).trimEnd()}…` : line;
}

// Lane n-memo2: the Chat bubble of a memo question, as a person reads it. The first line of memoAskDraft
// ("[메모 #1 · memo-…]") carries the record id and a number no memo shows any more; shown as "메모", with the memo's own words under it. Display only:
// the stored message and the text sent to the engine keep both. Any other text comes back unchanged.
const MEMO_ASK_HEAD = /^\[(메모)(?: #\d+)? · [A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\](?=\n|$)/;
export function memoAskDisplayText(text) {
  return typeof text === 'string' ? text.replace(MEMO_ASK_HEAD, '$1') : text;
}

// Lane n-memo2: two drafts ask the same thing (same memo, same ask slot, same words, same body version, same cards).
// askMemoAgent compares the draft it would build now with the one it started with, instead of the record object:
// a record replaced without a change the Agent would see (fold, frame, a re-read) must not refuse the send.
export function sameMemoAskDraft(a, b) {
  return !!a && !!b && a.memoId === b.memoId && a.askId === b.askId && a.agentId === b.agentId && a.text === b.text
    && a.basedOnMemoRevision === b.basedOnMemoRevision && JSON.stringify(a.contextCardIds) === JSON.stringify(b.contextCardIds);
}

// The ask message was sent: the memo now waits for that Agent's answer.
// requestId/threadId name the Chat request so the answer is routed back.
export function recordMemoAsk(memo, draft, { now = Date.now(), requestId, threadId } = {}) {
  if (draft?.memoId !== memo.id) throw new Error('다른 메모의 질문입니다.');
  const askId = token(draft.askId), agentId = token(draft.agentId);
  if (!askId || !agentId) throw new Error('질문 기록이 올바르지 않습니다.');
  if (memo.asks.some(item => item.askId === askId)) return memo;
  if (memo.asks.length >= MEMO_LIMITS.asks) throw new Error('이 메모의 질문 기록이 가득 찼습니다.');
  const ts = safeNow(now);
  const ask = { askId, agentId, status: 'pending', askedAt: ts };
  // This is the submitted draft's snapshot, not the possibly edited memo at acceptance.
  const basedOn = memoRevision(draft.basedOnMemoRevision);
  if (basedOn !== null) ask.basedOnMemoRevision = basedOn;
  if (token(requestId)) ask.requestId = requestId;
  if (token(threadId)) ask.threadId = threadId;
  const observedBody = memoRevision(memo.revision) === null && basedOn === 0 && !knownMemoBasis(memo);
  return { ...memo, ...(observedBody ? { revision: 0 } : {}), asks: [...memo.asks, ask], updatedAt: Math.max(memo.updatedAt, ts) };
}

// The memo and pending ask a Chat request belongs to, or null.
export function findPendingMemoAsk(memos, requestId) {
  const id = token(requestId);
  if (!id) return null;
  for (const memo of memos || []) {
    const ask = (memo?.asks || []).find(item => item.status === 'pending' && item.requestId === id);
    if (ask) return { memo, ask };
  }
  return null;
}

// A finished Chat run as a memo reply candidate: its answerId, runId and the
// Agent's text (assistant messages joined). null while the run is not
// completed or has no text yet.
export function memoReplyFromRun(run) {
  if (!run || run.status !== 'completed') return null;
  const answerId = answerIdentifier(run.answerId);
  if (!answerId) return null;
  if (answerId.includes('/') && (run.conversationId != null || run.runId != null)
      && (typeof run.conversationId !== 'string' || typeof run.runId !== 'string'
        || answerId !== `${run.conversationId}/${run.runId}`)) return null;
  const text = body((Array.isArray(run.messages) ? run.messages : [])
    .filter(message => message?.role === 'assistant' && !['error', 'failed'].includes(message.status))
    .map(message => typeof message.content === 'string' ? message.content : typeof message.text === 'string' ? message.text : '')
    .filter(Boolean).join('\n\n'));
  if (!text) return null;
  const reply = { answerId, text };
  const runId = token(run.runId);
  if (runId) reply.runId = runId;
  return reply;
}

export function cancelMemoAsk(memo, askId, { now = Date.now() } = {}) {
  const index = memo.asks.findIndex(item => item.askId === askId && item.status === 'pending');
  if (index < 0) return memo;
  const asks = memo.asks.slice();
  asks[index] = { ...asks[index], status: 'cancelled' };
  return { ...memo, asks, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

// The run behind a pending question ended without an answer.
export function failMemoAsk(memo, askId, { now = Date.now() } = {}) {
  const index = memo.asks.findIndex(item => item.askId === askId && item.status === 'pending');
  if (index < 0) return memo;
  const asks = memo.asks.slice();
  asks[index] = { ...asks[index], status: 'failed' };
  return { ...memo, asks, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

// [닫기] or a successful [다시 묻기] on a failed question: no row any more.
export function clearFailedMemoAsk(memo, askId, { now = Date.now() } = {}) {
  const index = memo.asks.findIndex(item => item.askId === askId && item.status === 'failed');
  if (index < 0) return memo;
  const asks = memo.asks.slice();
  asks[index] = { ...asks[index], status: 'cancelled' };
  return { ...memo, asks, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

export const failedMemoAsks = memo => (memo?.asks || []).filter(item => item.status === 'failed');

// [연결 끊기] on the anchor window: the memo stays where it is (point, world)
// and is pinned to the Canvas, no longer following that window.
export function detachMemo(memo, point, { now = Date.now() } = {}) {
  if (memo?.anchor?.kind !== 'card') return memo;
  const at = finite(point?.x) && finite(point?.y) ? { x: point.x, y: point.y } : memo.anchor.at;
  const anchor = normAnchor({ kind: 'canvas', x: at?.x, y: at?.y });
  if (!anchor) throw new Error('메모를 둘 자리가 없습니다.');
  return { ...memo, anchor, updatedAt: Math.max(memo.updatedAt, safeNow(now)) };
}

export const pendingMemoAsks = memo => (memo?.asks || []).filter(item => item.status === 'pending');

// Add one reply. A user reply needs text (over the limit is refused). An Agent
// reply needs the answerId of its Chat answer: the same answerId joins a memo
// once only, and an answer to an ask joins only while that ask is pending and
// only from the Agent that was asked. Over-long Agent text is cut and marked
// truncated; the full answer stays in Chat under answerId.
// Returns { memo, appended, reason } with reason null | 'duplicate' |
// 'ask-closed' | 'ask-mismatch'; memo is the same object when nothing changed.
export function appendMemoReply(memo, rawReply, opts) {
  const reply = rawReply && typeof rawReply === 'object' ? rawReply : {};
  const { now = Date.now() } = opts && typeof opts === 'object' ? opts : {};
  const author = normAuthor(reply.author);
  if (!author) throw new Error('답글 작성자가 올바르지 않습니다.');
  const text = body(reply.text);
  if (!text) throw new Error('답글 내용을 입력해 주세요.');
  const answerId = author.kind === 'agent' ? answerIdentifier(reply.answerId) : null;
  if (author.kind === 'agent' && !answerId) throw new Error('Agent 답글에는 답변 id가 필요합니다.');
  if (answerId && memo.replies.some(item => item.answerId === answerId)) return { memo, appended: false, reason: 'duplicate' };
  if (memo.replies.length >= MEMO_LIMITS.replies) throw new Error('이 메모의 답글이 가득 찼습니다.');
  const used = new Set(memo.replies.map(item => item.id));
  let n = memo.replies.length + 1;
  while (used.has(`reply-${n}`)) n += 1;
  const ts = safeNow(now);
  const next = { id: `reply-${n}`, author, text, createdAt: ts };
  let asks = memo.asks;
  if (author.kind === 'agent') {
    next.answerId = answerId;
    const askId = reply.askId === undefined ? null : token(reply.askId);
    if (reply.askId !== undefined) {
      const index = memo.asks.findIndex(item => item.askId === askId);
      if (index < 0 || memo.asks[index].status !== 'pending') return { memo, appended: false, reason: 'ask-closed' };
      if (memo.asks[index].agentId !== author.agentId) return { memo, appended: false, reason: 'ask-mismatch' };
      asks = memo.asks.slice();
      asks[index] = { ...asks[index], status: 'answered', answerId };
      next.askId = askId;
      const basedOn = memoRevision(memo.asks[index].basedOnMemoRevision);
      if (basedOn !== null) next.basedOnMemoRevision = basedOn;
    }
    const runId = token(reply.runId);
    if (runId) next.runId = runId;
    if (text.length > MEMO_LIMITS.reply) {
      next.text = sliceUtf16Safe(text, MEMO_LIMITS.reply);
      next.truncated = true;
    }
  } else if (text.length > MEMO_LIMITS.reply) {
    throw new Error(`답글은 ${MEMO_LIMITS.reply}자까지 쓸 수 있습니다.`);
  }
  return { memo: { ...memo, replies: [...memo.replies, next], asks, updatedAt: Math.max(memo.updatedAt, ts) }, appended: true, reason: null };
}
