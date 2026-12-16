// Round i (L64, flag EGDESK_BOARD_DRAW, default off): drawing a Board on the canvas.
// Pure rules only: a dragged rectangle -> the Views fully inside it, the parent Board (the innermost region
// that holds the rectangle), the region a drawn Board keeps, and the 'A사 › 전산' path text of the top bar.
// The screen (eg-desk-surface.uc.js) owns events, DOM and saving. Rectangles are { x, y, width, height } in Desk px.

// Every new person-facing word of this flow lives here (not approved yet). All of them are existing words;
// the ones marked [new] have no earlier use. Nothing else in the flow writes visible text.
export const BOARD_DRAW_TEXT = Object.freeze({
  namePlaceholder: '보드 이름',                       // existing (new Board window)
  nameLabel: '보드 이름',                             // existing
  nameInvalid: '보드 이름을 1~80자로 입력하세요.',     // existing
  saveFailed: '저장하지 못했습니다. 다시 시도하세요.',    // existing wording, shortened
  pathSeparator: ' › ',                                // [new] symbol only, from the owner's example 'A사 › 전산'
  pathEllipsis: '…',                                   // [new] symbol only, marks the dropped top of a long path
});

export const BOARD_NAME_MAX = 80;
export const MIN_DRAW_SIZE = 48;       // a drag smaller than this (either side) draws nothing
export const PATH_MAX_CHARS = 28;      // longer paths lose their top first
export const MAX_BOARD_DEPTH = 8;      // the same limit the Desk store checks

const MAX_COORD = 1e9;
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_BIDI_TEST_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const CONTROL_BIDI_STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
};
const validId = id => (typeof id === 'string' && id.length > 0 && !PROTO_KEYS.has(id) && !CONTROL_BIDI_TEST_RE.test(id) && id.isWellFormed())
  || (typeof id === 'number' && Number.isFinite(id));
const cleanTitle = value => (typeof value === 'string'
  ? value.replace(CONTROL_BIDI_STRIP_RE, '').replace(/[\uD800-\uDFFF]/gu, '').trim()
  : '');
const finite = rect => {
  try {
    if (!rect || typeof rect !== 'object') return false;
    const { x, y, width, height } = rect;
    return [x, y, width, height, x + width, y + height].every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD)
      && width >= 0 && height >= 0;
  } catch {
    return false;
  }
};
const area = rect => rect.width * rect.height;

/** The rectangle between two points, or null when it is too small to be a region. */
export function drawRect(a, b, opts = {}) {
  const { minSize = MIN_DRAW_SIZE } = opts && typeof opts === 'object' ? opts : {};
  const ax = safeProp(a, 'x'), ay = safeProp(a, 'y'), bx = safeProp(b, 'x'), by = safeProp(b, 'y');
  if (![ax, ay, bx, by].every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD)) return null;
  const min = Number.isFinite(minSize) && minSize >= 0 ? minSize : MIN_DRAW_SIZE;
  const x = Math.round(Math.min(ax, bx)), y = Math.round(Math.min(ay, by));
  const width = Math.round(Math.abs(ax - bx)), height = Math.round(Math.abs(ay - by));
  if (![x, y, width, height, x + width, y + height].every(v => Number.isFinite(v) && Math.abs(v) <= MAX_COORD)) return null;
  return width >= min && height >= min ? { x, y, width, height } : null;
}

/** true when `inner` lies completely inside `outer` (touching the edge counts). */
export function rectContains(outer, inner) {
  return finite(outer) && finite(inner)
    && inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

/** Ids of the Views completely inside the rectangle. `views` = [{ id, rect }]. A View sticking out is not taken. */
export function containedViewIds(rect, views) {
  if (!finite(rect)) return [];
  return (Array.isArray(views) ? views : [])
    .filter(view => validId(safeProp(view, 'id')) && rectContains(rect, safeProp(view, 'rect')))
    .map(view => view.id);
}

/**
 * The parent for a new Board drawn at `rect`: the innermost existing Board region that holds it completely, else null.
 * `regions` = [{ boardId, rect }]. Innermost = smallest area; a tie goes to the later one in the list.
 */
export function parentBoardForRect(rect, regions) {
  if (!finite(rect)) return null;
  let best = null;
  for (const region of Array.isArray(regions) ? regions : []) {
    const boardId = safeProp(region, 'boardId');
    const regRect = safeProp(region, 'rect');
    if (!validId(boardId) || !rectContains(regRect, rect)) continue;
    if (!best || area(regRect) <= area(best.rect)) best = { boardId, rect: regRect };
  }
  return best ? best.boardId : null;
}

/** The name a person typed: trimmed, 1..80 chars, else null (the Board is not confirmed). */
export function confirmedBoardName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > BOARD_NAME_MAX || CONTROL_BIDI_TEST_RE.test(name) || !name.isWellFormed()) return null;
  return name;
}

/** What Enter and Esc do in the name field. Esc cancels (nothing is made), Enter confirms only a valid name. */
export function nameKeyAction(key, value, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const isComposing = safeProp(safeOpts, 'composing') === true
    || safeProp(safeOpts, 'keyCode') === 229
    || safeProp(safeOpts, 'which') === 229
    || key === 'Process';
  if (isComposing) return { action: 'none' };
  if (key === 'Escape') return { action: 'cancel' };
  if (key === 'Enter') {
    const name = confirmedBoardName(value);
    return name ? { action: 'confirm', name } : { action: 'invalid' };
  }
  return { action: 'none' };
}

/** The region a drawn Board shows: the drawn rectangle, widened to take in any member that has since moved out of it. */
export function drawnRegionRect(drawn, memberRects = []) {
  if (!finite(drawn)) return null;
  const all = [drawn, ...(Array.isArray(memberRects) ? memberRects : []).filter(finite)];
  const x = Math.min(...all.map(r => r.x)), y = Math.min(...all.map(r => r.y));
  const right = Math.max(...all.map(r => r.x + r.width)), bottom = Math.max(...all.map(r => r.y + r.height));
  const width = right - x, height = bottom - y;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return { x, y, width, height };
}

/** A region read back from a saved Board body (agenda.region), or null when it is not a usable rectangle. */
export function savedRegion(value) {
  if (!finite(value) || value.width < 1 || value.height < 1) return null;
  return { x: Math.round(value.x), y: Math.round(value.y), width: Math.round(value.width), height: Math.round(value.height) };
}

/**
 * Titles from the top Board down to `boardId`. `boards` = [{ id, title, parentBoardId }] (the Board list).
 * A missing parent or a loop ends the climb there (that Board is then the top), the same as the Desk store.
 */
export function boardPathTitles(boards, boardId) {
  if (!validId(boardId)) return [];
  const byId = new Map();
  for (const board of Array.isArray(boards) ? boards : []) {
    const id = safeProp(board, 'id');
    if (validId(id)) byId.set(id, board);
  }
  const titles = [], seen = new Set();
  let cursor = byId.get(boardId);
  while (cursor && !seen.has(cursor.id) && titles.length < MAX_BOARD_DEPTH + 1) {
    seen.add(cursor.id);
    const cleaned = cleanTitle(safeProp(cursor, 'title'));
    titles.unshift(cleaned || 'Board');
    const parentId = safeProp(cursor, 'parentBoardId');
    cursor = validId(parentId) ? byId.get(parentId) : null;
  }
  return titles;
}

function truncatePathPart(str, limit, dots) {
  if (str.length <= limit) return str;
  const budget = Math.max(1, limit - dots.length);
  let out = '';
  for (const ch of Array.from(str)) {
    if (out.length + ch.length > budget) break;
    out += ch;
  }
  return `${out || Array.from(str)[0] || ''}${dots}`;
}

/** 'A사 › 전산'. Too long: the top is cut first ('… › 전산'); the last title always stays, cut with '…' only if alone it is too long. */
export function boardPathText(titles, opts = {}) {
  const { maxChars = PATH_MAX_CHARS } = opts && typeof opts === 'object' ? opts : {};
  const list = (Array.isArray(titles) ? titles : []).map(cleanTitle).filter(Boolean);
  if (!list.length) return '';
  const limit = Number.isFinite(maxChars) && maxChars >= 1 ? Math.floor(maxChars) : PATH_MAX_CHARS;
  const { pathSeparator: sep, pathEllipsis: dots } = BOARD_DRAW_TEXT;
  const full = list.join(sep);
  if (full.length <= limit || list.length === 1) {
    return truncatePathPart(full, limit, dots);
  }
  let kept = [list[list.length - 1]];
  for (let i = list.length - 2; i >= 0; i--) {
    const next = [list[i], ...kept];
    if (`${dots}${sep}${next.join(sep)}`.length > limit) break;
    kept = next;
  }
  const text = `${dots}${sep}${kept.join(sep)}`;
  if (text.length <= limit) return text;
  const last = list[list.length - 1];
  return truncatePathPart(last, limit, dots);
}

// The Desk store's refusals of a Board body (helper/egdesk-desk-store.mjs). Any other failure keeps today's behaviour
// (the Board stays in this PC's settings); only these mean the Board itself is not acceptable.
export const BOARD_STORE_REJECTIONS = Object.freeze(['BOARD_PARENT_CYCLE', 'BOARD_PARENT_MISSING', 'BOARD_DEPTH_LIMIT', 'INVALID_BOARD_AGENTS']);

/** The refusal code in a save result ({ stored, error }), or null when the save was not refused for the Board's content. */
export function storeRejection(result) {
  const code = safeProp(result, 'error');
  return typeof code === 'string' && BOARD_STORE_REJECTIONS.includes(code) ? code : null;
}

/**
 * Boards that open together with `parentId`: its direct children only, one step (no grandchildren), in list order,
 * leaving out Boards already open. `boards` = [{ id, title, parentBoardId }] (live Boards: trashed and archived are not in it).
 */
export function directChildBoardIds(boards, parentId, opts = {}) {
  const { open = [] } = opts && typeof opts === 'object' ? opts : {};
  if (!validId(parentId)) return [];
  const skip = new Set(Array.isArray(open) ? open : []);
  const seen = new Set();
  const ids = [];
  for (const board of Array.isArray(boards) ? boards : []) {
    const id = safeProp(board, 'id');
    const pId = safeProp(board, 'parentBoardId');
    if (!validId(id) || id === parentId || pId !== parentId || skip.has(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Where a Board with a drawn region opens, as the shift from its saved Desk position:
 * with its parent open, the parent's shift (so it stays inside the parent); alone, its saved position when that
 * place is free of what is open ({ x: 0, y: 0 }); otherwise null (the ordinary closest-empty-spot rule decides).
 */
export function drawnOpenOffset(opts = {}) {
  const { region, parentOffset = null, occupied = [] } = opts && typeof opts === 'object' ? opts : {};
  const saved = savedRegion(region);
  if (!saved) return null;
  const px = safeProp(parentOffset, 'x'), py = safeProp(parentOffset, 'y');
  if (typeof px === 'number' && typeof py === 'number' && Number.isFinite(px) && Number.isFinite(py) && Math.abs(px) <= MAX_COORD && Math.abs(py) <= MAX_COORD) {
    return { x: px, y: py };
  }
  return (Array.isArray(occupied) ? occupied : []).some(rect => finite(rect) && intersects(saved, rect)) ? null : { x: 0, y: 0 };
}

/**
 * One Board list from several sources (earlier lists first): for each id the first usable title and the first parent
 * found win, so a Board whose parent is missing in one source (a restored Desk, this PC's saved list, the Board list
 * from the bridge) still gets it from another.
 */
export function mergeBoardLists(...lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const board of Array.isArray(list) ? list : []) {
      const id = safeProp(board, 'id');
      if (!validId(id)) continue;
      const have = byId.get(id) || { id, title: null, parentBoardId: null };
      const title = cleanTitle(safeProp(board, 'title'));
      if (!have.title && title) have.title = title;
      const parentId = safeProp(board, 'parentBoardId');
      if (!have.parentBoardId && typeof parentId === 'string' && validId(parentId)) have.parentBoardId = parentId;
      byId.set(id, have);
    }
  }
  return [...byId.values()];
}

/**
 * Dragging a Board's title row (flag EGDESK_BOARD_DRAW): which open Boards move with it, and where each lands.
 * `boards` = [{ id, parentBoardId }] (merged list: open Boards first, then this PC's saved list), `open` = the Boards on the Desk:
 * [{ boardId, region (saved agenda.region, or null), members: [{ id, rect }] }]. Every open descendant of `rootBoardId`
 * (child, grandchild, ...; a closed Board in between does not stop the climb) moves by the same whole-pixel distance, so each
 * region and each member card keeps its place inside the root. Closed descendants are not touched. A card is moved once.
 * Returns { boardIds, dx, dy, boards: [{ boardId, region, members: [{ id, x, y }] }] } (root first), or null.
 */
export function boardMovePlan(opts = {}) {
  const { boards = [], open = [], rootBoardId, dx = 0, dy = 0 } = opts && typeof opts === 'object' ? opts : {};
  if (!validId(rootBoardId) || typeof dx !== 'number' || typeof dy !== 'number'
      || !Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > MAX_COORD || Math.abs(dy) > MAX_COORD) return null;
  const openById = new Map();
  for (const item of Array.isArray(open) ? open : []) {
    const bId = safeProp(item, 'boardId');
    if (validId(bId) && !openById.has(bId)) openById.set(bId, item);
  }
  if (!openById.has(rootBoardId)) return null;
  const parentOf = new Map();
  for (const board of Array.isArray(boards) ? boards : []) {
    const id = safeProp(board, 'id');
    const pId = safeProp(board, 'parentBoardId');
    if (validId(id) && validId(pId) && !parentOf.has(id)) parentOf.set(id, pId);
  }
  const underRoot = id => {
    const seen = new Set([id]);
    for (let at = parentOf.get(id); at; at = parentOf.get(at)) {
      if (at === rootBoardId) return true;
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return false;
  };
  const boardIds = [rootBoardId, ...[...openById.keys()].filter(id => id !== rootBoardId && underRoot(id))];
  const moveX = Math.round(dx), moveY = Math.round(dy);
  const taken = new Set();
  const moved = boardIds.map(boardId => {
    const item = openById.get(boardId);
    const region = savedRegion(safeProp(item, 'region'));
    const nextRegion = region && Number.isFinite(region.x + moveX) && Number.isFinite(region.y + moveY)
      ? { ...region, x: region.x + moveX, y: region.y + moveY }
      : null;
    const members = [];
    const rawMembers = safeProp(item, 'members');
    for (const member of Array.isArray(rawMembers) ? rawMembers : []) {
      const mId = safeProp(member, 'id');
      const mRect = safeProp(member, 'rect');
      if (!validId(mId) || taken.has(mId) || !finite(mRect)) continue;
      const nx = mRect.x + moveX, ny = mRect.y + moveY;
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
      taken.add(mId);
      members.push({ id: mId, x: nx, y: ny });
    }
    return { boardId, region: nextRegion, members };
  });
  return { boardIds, dx: moveX, dy: moveY, boards: moved };
}
