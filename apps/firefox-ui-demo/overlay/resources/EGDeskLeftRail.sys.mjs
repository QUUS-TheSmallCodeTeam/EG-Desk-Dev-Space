// What the left Desk rail, the Board list's empty state and the empty Canvas
// hint say. Pure rules over the Board list entries the screen already keeps
// ({ id, title, saved, closed, dirty, count } from agendaListEntries); the
// screen draws the result and wires the clicks to its existing actions.
//
// - The rail lists the Boards the person saved, under Desk and 파일. A row
//   opens that Board on the same Canvas; nothing in the rail is an example.
// - Rows keep a name order, so opening a Board never moves the row that was
//   just pressed.
// - The empty Canvas hint only points at Edges that already exist (search on
//   top, the rail on the left, the Dock below). It never points right, never
//   asks for a click, and is not an accessible control.

import { withRo } from './EGDeskPlaceNav.sys.mjs';

const nameOrder = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
const titleOf = entry => typeof entry?.title === 'string' && entry.title.trim() ? entry.title.trim() : '보드';
const countOf = value => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
};

// Rows of the rail's saved Board list.
//   current — the Board being worked in (selected and open on the Canvas)
//   open    — open on the Canvas; pressing the row moves to it
function flatBoardRailRows(entries, { openBoardIds = [], activeBoardId = null } = {}) {
  const open = new Set(Array.isArray(openBoardIds) ? openBoardIds.filter(id => id != null) : []);
  return (Array.isArray(entries) ? entries : [])
    .filter(entry => entry && entry.id != null && entry.saved)
    .map(entry => {
      const label = titleOf(entry);
      const isOpen = open.has(entry.id);
      const current = isOpen && activeBoardId != null && entry.id === activeBoardId;
      const count = countOf(entry.count);
      return {
        id: entry.id,
        label,
        current,
        open: isOpen,
        count,
        dirty: isOpen && !!entry.dirty,
        ariaLabel: current ? `보드 ${label}, 지금 작업 중` : isOpen ? `보드 ${withRo(label)} 이동` : `보드 ${label} 열기`,
        tooltip: [
          label,
          current ? '지금 작업 중' : isOpen ? '캔버스에 열려 있음' : null,
          isOpen && entry.dirty ? '저장 안 됨' : null,
          `항목 ${count}개`,
        ].filter(Boolean).join(' · '),
      };
    })
    .sort((a, b) => nameOrder.compare(a.label, b.label) || String(a.id).localeCompare(String(b.id)));
}

// Board tree on the rail (flag EGDESK_BOARD_DRAW; the screen puts parentBoardId on the entries only while it is on).
// Without a parent link between two listed rows the result is the flat list above, untouched. A child sits right under its
// parent (names in the same order within one parent); a parent that is not listed (trashed, unsaved, unknown) or a loop makes the
// Board a top row. Indent stops at RAIL_INDENT_MAX levels; deeper rows share the last one. Rows with a parent carry the path
// ('A사 › 전산') in their aria label and tooltip so equal names stay apart.
export const RAIL_INDENT_MAX = 3;
const PATH_SEPARATOR = ' › ';

export function boardRailRows(entries, options = {}) {
  const rows = flatBoardRailRows(entries, options);
  const list = Array.isArray(entries) ? entries : [];
  const parentOf = new Map(list.filter(entry => entry && entry.id != null && typeof entry.parentBoardId === 'string' && entry.parentBoardId)
    .map(entry => [entry.id, entry.parentBoardId]));
  const byId = new Map(rows.map(row => [row.id, row]));
  const parentRow = id => { const parent = parentOf.get(id); return parent != null && parent !== id && byId.has(parent) ? parent : null; };
  if (!rows.some(row => parentRow(row.id) != null)) return rows;
  // Loops: a Board whose climb returns to itself is a top row.
  const climbs = id => { const seen = new Set([id]); let cursor = parentRow(id); while (cursor != null) { if (seen.has(cursor)) return false; seen.add(cursor); cursor = parentRow(cursor); } return true; };
  const effectiveParent = id => (climbs(id) ? parentRow(id) : null);
  const children = new Map();
  for (const row of rows) { // rows are already in name order
    const parent = effectiveParent(row.id);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row);
  }
  const out = [], placed = new Set();
  const walk = (row, depth, titles) => {
    if (placed.has(row.id)) return;
    placed.add(row.id);
    const path = [...titles, row.label];
    const next = { ...row, depth, indent: Math.min(depth, RAIL_INDENT_MAX) };
    if (depth > 0) {
      const text = path.join(PATH_SEPARATOR);
      next.path = text;
      next.ariaLabel = row.current ? `보드 ${text}, 지금 작업 중` : row.open ? `보드 ${withRo(text)} 이동` : `보드 ${text} 열기`;
      next.tooltip = text + row.tooltip.slice(row.label.length);
    }
    out.push(next);
    for (const child of children.get(row.id) || []) walk(child, depth + 1, path);
  };
  for (const row of children.get(null) || []) walk(row, 0, []);
  for (const row of rows) if (!placed.has(row.id)) walk(row, 0, []);
  return out;
}

// Everything the rail draws for its rows; equal signatures need no redraw.
export function boardRailSignature(rows) {
  return JSON.stringify((Array.isArray(rows) ? rows : []).filter(Boolean).map(row => (row.depth === undefined ? [row.id, row.label, row.current, row.open, row.tooltip] : [row.id, row.label, row.current, row.open, row.tooltip, row.depth, row.path ?? null])));
}

// ↑/↓ step through the rail's buttons and stop at the ends; Home/End jump.
// Returns the index to focus, or null when the key is not the rail's.
export function railFocusIndex({ key, index, count } = {}) {
  if (!Number.isInteger(index) || !Number.isInteger(count) || count <= 0 || index < 0 || index >= count) return null;
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1);
  if (key === 'ArrowUp') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

// What the Board list shows when it has no row.
//   none-saved   — nothing saved and no search: say so, offer the two ways to start
//   no-match     — a search found nothing
//   filter-empty — Boards exist, the chosen filter has none
export const BOARD_LIST_EMPTY_COPY = Object.freeze({
  noMatch: '검색 결과가 없습니다',
  noneSaved: '저장한 보드 없음',
  closedEmpty: '닫은 보드가 없습니다',
  recentEmpty: '최근에 쓴 보드가 없습니다',
  archivedEmpty: '보관한 보드 없음',
  listEmpty: '이 목록에 보드 없음',
});

export function boardListEmptyState({ total = 0, query = '', filter = 'all', canImport = false } = {}) {
  if (String(query || '').trim()) return { kind: 'no-match', message: BOARD_LIST_EMPTY_COPY.noMatch, actions: [] };
  if (countOf(total) === 0) {
    return { kind: 'none-saved', message: BOARD_LIST_EMPTY_COPY.noneSaved, actions: canImport ? ['new', 'import'] : ['new'] };
  }
  if (filter === 'closed') return { kind: 'filter-empty', message: BOARD_LIST_EMPTY_COPY.closedEmpty, actions: [] };
  if (filter === 'recent') return { kind: 'filter-empty', message: BOARD_LIST_EMPTY_COPY.recentEmpty, actions: [] };
  if (filter === 'archived') return { kind: 'filter-empty', message: BOARD_LIST_EMPTY_COPY.archivedEmpty, actions: [] };
  return { kind: 'filter-empty', message: BOARD_LIST_EMPTY_COPY.listEmpty, actions: [] };
}

// The cues of an empty Canvas; the left one only while a saved Board stands there to open. Visible only while the Canvas holds no
// View, no drawing, no Board region and no mounted Spatial Brief.
export function emptyCanvasHint({ cards = 0, shapes = 0, boards = 0, spatialBriefs = 0, savedBoards = 0, shortcut = '⌘K' } = {}) {
  return {
    visible: countOf(cards) + countOf(shapes) + countOf(boards) + countOf(spatialBriefs) === 0,
    cues: [
      { id: 'search', direction: 'up', text: `${shortcut} 검색 또는 AI에게 요청` },
      ...(countOf(savedBoards) > 0 ? [{ id: 'board', direction: 'left', text: '왼쪽에서 저장한 보드 열기' }] : []),
      { id: 'dock', direction: 'down', text: '아래 Dock에서 대화와 카드 열기' },
    ],
  };
}
