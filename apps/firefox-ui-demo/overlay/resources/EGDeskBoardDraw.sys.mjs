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

const finite = rect => !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width >= 0 && rect.height >= 0;
const area = rect => rect.width * rect.height;

/** The rectangle between two points, or null when it is too small to be a region. */
export function drawRect(a, b, { minSize = MIN_DRAW_SIZE } = {}) {
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;
  const min = Number.isFinite(minSize) && minSize >= 0 ? minSize : MIN_DRAW_SIZE;
  const x = Math.round(Math.min(a.x, b.x)), y = Math.round(Math.min(a.y, b.y));
  const width = Math.round(Math.abs(a.x - b.x)), height = Math.round(Math.abs(a.y - b.y));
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
  return (Array.isArray(views) ? views : []).filter(view => view?.id && rectContains(rect, view.rect)).map(view => view.id);
}

/**
 * The parent for a new Board drawn at `rect`: the innermost existing Board region that holds it completely, else null.
 * `regions` = [{ boardId, rect }]. Innermost = smallest area; a tie goes to the later one in the list.
 */
export function parentBoardForRect(rect, regions) {
  if (!finite(rect)) return null;
  let best = null;
  for (const region of Array.isArray(regions) ? regions : []) {
    if (!region?.boardId || !rectContains(region.rect, rect)) continue;
    if (!best || area(region.rect) <= area(best.rect)) best = region;
  }
  return best ? best.boardId : null;
}

/** The name a person typed: trimmed, 1..80 chars, else null (the Board is not confirmed). */
export function confirmedBoardName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= BOARD_NAME_MAX ? name : null;
}

/** What Enter and Esc do in the name field. Esc cancels (nothing is made), Enter confirms only a valid name. */
export function nameKeyAction(key, value, { composing = false } = {}) {
  if (composing) return { action: 'none' };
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
  return { x, y, width: right - x, height: bottom - y };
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
  const byId = new Map((Array.isArray(boards) ? boards : []).filter(board => board?.id).map(board => [board.id, board]));
  const titles = [], seen = new Set();
  let cursor = byId.get(boardId);
  while (cursor && !seen.has(cursor.id) && titles.length < MAX_BOARD_DEPTH + 1) {
    seen.add(cursor.id);
    titles.unshift(typeof cursor.title === 'string' && cursor.title.trim() ? cursor.title.trim() : 'Board');
    cursor = cursor.parentBoardId ? byId.get(cursor.parentBoardId) : null;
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
export function boardPathText(titles, { maxChars = PATH_MAX_CHARS } = {}) {
  const list = (Array.isArray(titles) ? titles : []).filter(title => typeof title === 'string' && title);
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
  const code = result && typeof result === 'object' ? result.error : null;
  return typeof code === 'string' && BOARD_STORE_REJECTIONS.includes(code) ? code : null;
}

/**
 * Boards that open together with `parentId`: its direct children only, one step (no grandchildren), in list order,
 * leaving out Boards already open. `boards` = [{ id, title, parentBoardId }] (live Boards: trashed and archived are not in it).
 */
export function directChildBoardIds(boards, parentId, { open = [] } = {}) {
  if (!parentId) return [];
  const skip = new Set(Array.isArray(open) ? open : []);
  const seen = new Set();
  const ids = [];
  for (const board of Array.isArray(boards) ? boards : []) {
    if (!board?.id || board.id === parentId || board.parentBoardId !== parentId || skip.has(board.id) || seen.has(board.id)) continue;
    seen.add(board.id);
    ids.push(board.id);
  }
  return ids;
}

const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Where a Board with a drawn region opens, as the shift from its saved Desk position:
 * with its parent open, the parent's shift (so it stays inside the parent); alone, its saved position when that
 * place is free of what is open ({ x: 0, y: 0 }); otherwise null (the ordinary closest-empty-spot rule decides).
 */
export function drawnOpenOffset({ region, parentOffset = null, occupied = [] } = {}) {
  const saved = savedRegion(region);
  if (!saved) return null;
  if (parentOffset && Number.isFinite(parentOffset.x) && Number.isFinite(parentOffset.y)) return { x: parentOffset.x, y: parentOffset.y };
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
      if (!board?.id) continue;
      const have = byId.get(board.id) || { id: board.id, title: null, parentBoardId: null };
      if (!have.title && typeof board.title === 'string' && board.title.trim()) have.title = board.title;
      if (!have.parentBoardId && typeof board.parentBoardId === 'string' && board.parentBoardId) have.parentBoardId = board.parentBoardId;
      byId.set(board.id, have);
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
export function boardMovePlan({ boards = [], open = [], rootBoardId, dx = 0, dy = 0 } = {}) {
  if (!rootBoardId || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const openById = new Map();
  for (const item of Array.isArray(open) ? open : []) if (item?.boardId && !openById.has(item.boardId)) openById.set(item.boardId, item);
  if (!openById.has(rootBoardId)) return null;
  const parentOf = new Map();
  for (const board of Array.isArray(boards) ? boards : []) if (board?.id && board.parentBoardId && !parentOf.has(board.id)) parentOf.set(board.id, board.parentBoardId);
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
    const region = savedRegion(item.region);
    const members = [];
    for (const member of Array.isArray(item.members) ? item.members : []) {
      if (member?.id == null || taken.has(member.id) || !finite(member.rect)) continue;
      taken.add(member.id);
      members.push({ id: member.id, x: member.rect.x + moveX, y: member.rect.y + moveY });
    }
    return { boardId, region: region ? { ...region, x: region.x + moveX, y: region.y + moveY } : null, members };
  });
  return { boardIds, dx: moveX, dy: moveY, boards: moved };
}
