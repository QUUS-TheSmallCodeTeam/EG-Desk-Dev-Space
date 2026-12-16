// CNV-03 Board membership of Desk Windows, decided 2026-10-24:
//   D-V1 one View belongs to one Board at most;
//   D-V2 a new View is never added to a Board on its own — opening it inside a
//        Board region, or dropping it there, only suggests the membership;
//   D-V3 the suggestion is a chip the person accepts or declines;
//   D-V4 a new Board saved from open Views binds those Views where they are,
//        nothing is copied.
// Pure rules over Board projections ({ id, boardId, title, members, idMap,
// offset, ... } as the screen keeps them). The membership edits themselves are
// EGDeskCanvasLayout's addProjectionMember / removeProjectionMember; this
// module turns them into patches the screen applies to its live objects, and
// decides what the View bar menu and the suggestion chip say.
import { addProjectionMember, removeProjectionMember, regionDropSuggestion } from './EGDeskCanvasLayout.sys.mjs';
import { planBoardProjection } from './EGDeskSurfaceState.sys.mjs';

export const NO_OPEN_BOARD_LABEL = '열린 보드가 없습니다';

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value, maxLen = 200) => (typeof value === 'string'
  ? value.toWellFormed().normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g, '')
    .trim().slice(0, maxLen).toWellFormed().trim()
  : '');
const cleanId = value => {
  if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return '';
  return value.trim();
};
const projectionList = projections => Array.isArray(projections)
  ? projections.filter(item => item?.id != null)
  : isPlainObject(projections) ? Object.values(projections).filter(item => item?.id != null) : [];
const titleOf = projection => cleanText(projection?.title) || '보드';
const copy = value => {
  if (value == null) return value;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
};

// Rows of the View bar's Board menu. The current Board's '빼기' comes first,
// then every other open Board as '넣기' (D-V1: joining one leaves the other).
// Other Boards are ordered: the active Board, then the most recently selected,
// then by title.
export function membershipMenuItems(options = {}) {
  const { projections, ownerId = null, activeId = null, recentIds = [] } = isPlainObject(options) ? options : {};
  const list = projectionList(projections);
  const owner = ownerId != null ? list.find(item => item.id === ownerId) || null : null;
  const recent = Array.isArray(recentIds) ? recentIds : [];
  const rank = projection => projection.id === activeId ? -1
    : recent.indexOf(projection.id) >= 0 ? recent.indexOf(projection.id) : Number.MAX_SAFE_INTEGER;
  const items = [];
  if (owner) {
    items.push({ action: 'remove', projectionId: owner.id, label: `'${titleOf(owner)}'에서 빼기`,
      title: `이 카드를 보드 '${titleOf(owner)}'에서 뺍니다. 카드는 책상에 남습니다.`, testid: 'window-board-remove' });
  }
  const others = list.filter(item => item.id !== owner?.id)
    .sort((a, b) => rank(a) - rank(b) || titleOf(a).localeCompare(titleOf(b), 'ko'));
  for (const projection of others) {
    items.push({ action: owner ? 'move' : 'add', projectionId: projection.id, label: `'${titleOf(projection)}'에 넣기`,
      title: owner ? `이 카드를 보드 '${titleOf(owner)}'에서 '${titleOf(projection)}'(으)로 옮깁니다.` : `이 카드를 보드 '${titleOf(projection)}'에 넣습니다.`,
      testid: 'window-board-add' });
  }
  return { items, empty: items.length ? null : NO_OPEN_BOARD_LABEL };
}

export function suggestionCopy(options = {}) {
  const { action = 'add', title = '보드', fromTitle = null } = isPlainObject(options) ? options : {};
  const safeTitle = cleanText(title) || '보드';
  const safeFrom = cleanText(fromTitle) || '보드';
  if (action === 'move') {
    return { message: `'${safeFrom}'에서 '${safeTitle}'(으)로 옮길까요?`, accept: '옮기기', decline: '아니요' };
  }
  return { message: `'${safeTitle}'에 넣을까요?`, accept: '넣기', decline: '아니요' };
}

// The chip to show when a View is opened inside, or dropped into, a Board
// region it does not belong to (D-V2, D-V3). `quiet` is true while the Desk or
// a Board is being restored: restored Views keep their recorded membership and
// get no chip. `regions` are [{ id, rect }] in world px; `projections` the
// live Board projections.
export function membershipSuggestion(options = {}) {
  const { viewRect, point = null, regions = [], projections = {}, ownerId = null, quiet = false } = isPlainObject(options) ? options : {};
  if (quiet) return null;
  const hit = regionDropSuggestion({ viewRect, point, regions, ownerId });
  if (!hit) return null;
  const list = projectionList(projections);
  const target = list.find(item => item.id === hit.projectionId);
  if (!target) return null;
  const from = hit.fromId != null ? list.find(item => item.id === hit.fromId) || null : null;
  const title = titleOf(target);
  const fromTitle = from ? titleOf(from) : null;
  return { ...hit, title, fromTitle, ...suggestionCopy({ action: hit.action, title, fromTitle }) };
}

// Plans 'add' (join a Board, leaving any other) or 'remove' without touching
// the live projection objects: `patches` carry the next members/idMap of every
// projection that changed, so the screen can assign them in place. Menus, Board
// regions and restore code hold the same projection objects, which is why they
// are never replaced.
export function planMembershipChange(projections, options = {}) {
  const { action = 'add', projectionId = null, viewId = null, kind = 'card', record = null } = isPlainObject(options) ? options : {};
  const empty = { changed: false, from: null, to: null, member: null, patches: [] };
  if (action !== 'add' && action !== 'move' && action !== 'remove') return empty;
  if (typeof viewId === 'string' && !cleanId(viewId)) return empty;
  const before = new Map(projectionList(projections).map(item => [item.id, item]));
  const result = action === 'remove'
    ? removeProjectionMember(projections, { viewId, projectionId })
    : addProjectionMember(projections, { projectionId, viewId, kind, record });
  const base = { changed: !!result.changed, from: result.from ?? null, to: result.to ?? null, member: result.member ?? null, patches: [] };
  if (!result.changed) return base;
  base.patches = projectionList(result.projections)
    .filter(item => before.get(item.id) !== item)
    .map(item => ({ id: item.id, members: item.members, idMap: item.idMap }));
  return base;
}

// D-V4: the projection of a Board just saved from open Views. The snapshot's
// records are the Views as they stand (Desk coordinates, so the offset is 0),
// and each member keeps its View id as its source id, so the Views are bound
// where they are and the next save maps them 1:1. Nothing opens anew.
export function inPlaceBoardProjection(snapshot, projectionId) {
  const rawBindings = Array.isArray(snapshot?.agenda?.contextBindings) ? copy(snapshot.agenda.contextBindings) : [];
  const safeBindings = Array.isArray(rawBindings) ? rawBindings : [];
  const safeSnapshot = isPlainObject(snapshot) && isPlainObject(snapshot.agenda)
    ? { ...snapshot, agenda: { ...snapshot.agenda, contextBindings: safeBindings } }
    : snapshot;
  const projection = planBoardProjection(safeSnapshot, projectionId);
  projection.idMap = Object.fromEntries(Object.keys(projection.idMap || {}).map(id => [id, id]));
  for (const member of projection.members) member.viewId = member.sourceId;
  projection.bindings = safeBindings;
  projection.offset = { x: 0, y: 0 };
  projection.dirty = false;
  return projection;
}

// Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK (bridge capability boardMembershipByTalk, default off): in a DM the person's words may put the focused card or the
// conversation's own chat card into an open Board, take it out, or take that back. The bridge asks the decision model once per finished turn; this is
// the screen's part as pure rules: which cards and Boards are offered, and which menu action an answer means. Nothing here changes a Board on its own (D-V2).
export const membershipTalkEnabled = bridgeState => { try { return bridgeState?.capabilities?.boardMembershipByTalk === true; } catch { return false; } };
const talkText = value => cleanText(value, 256);
/** A Board's key in talk requests and receipts: its saved Board id (holds over a restart), else its projection id. */
export const membershipTalkBoardKey = projection => cleanId(projection?.boardId) || cleanId(projection?.id) || null;
const talkBoards = projections => projectionList(projections).filter(item => !item.jointAccess && membershipTalkBoardKey(item));

/**
 * membershipTalkFacts({ projections, views, focusedId, selfId }) → { cards, boards, membership }.
 * views: the open Desk Windows as [{ id, kind, title, projectionId, eligible }] (eligible: may change its Board through the View bar menu).
 * cards: only the focused card and the conversation's own chat card (one entry when they are the same card), each with its name for the receipt.
 * boards: the open Boards the View bar menu offers. membership: { viewId: boardKey|null } of every eligible view (a fact check for taking back).
 */
export function membershipTalkFacts(options = {}) {
  const { projections, views = [], focusedId = null, selfId = null } = isPlainObject(options) ? options : {};
  const open = talkBoards(projections);
  const keyOf = projectionId => { const owner = projectionId != null ? open.find(item => item.id === projectionId) : null; return owner ? membershipTalkBoardKey(owner) : null; };
  const boards = open.map(item => ({ id: membershipTalkBoardKey(item), title: titleOf(item) }));
  const cards = [];
  const membership = {};
  const cleanFocused = cleanId(focusedId);
  const cleanSelf = cleanId(selfId);
  for (const view of Array.isArray(views) ? views : []) {
    const viewId = cleanId(view?.id);
    if (!viewId || view.eligible !== true || Object.hasOwn(membership, viewId)) continue;
    const boardId = keyOf(view.projectionId);
    Object.defineProperty(membership, viewId, { value: boardId, enumerable: true, writable: true, configurable: true });
    const focused = !!cleanFocused && viewId === cleanFocused;
    const self = !!cleanSelf && viewId === cleanSelf;
    const title = talkText(view.title);
    if ((focused || self) && title) cards.push({ id: viewId, kind: talkText(view.kind) || 'card', focused, self, boardId, title });
  }
  return { cards, boards, membership };
}

/** The request for a finished turn of a DM: the person's message and the facts above; null when there is nothing to ask (a Board Thread, an unfinished turn, nothing that could change). */
export function membershipTalkRequest(options = {}) {
  try {
    const { run, thread, dm = false, clientThreadId, facts } = isPlainObject(options) ? options : {};
    const safeClientThreadId = cleanId(clientThreadId);
    if (!run || run.status !== 'completed' || !cleanId(String(run.runId ?? '')) || dm !== true || !safeClientThreadId || !isPlainObject(facts)) return null;
    const messages = Array.isArray(thread?.messages) ? thread.messages : [];
    const user = messages.filter(m => m?.role === 'user').at(-1);
    const rawMsg = user?.text ?? user?.content ?? '';
    const message = typeof rawMsg === 'string' ? rawMsg.toWellFormed().trim() : '';
    if (!message || message.length > 4000) return null;
    const boards = Array.isArray(facts.boards) ? facts.boards : [];
    const cards = Array.isArray(facts.cards) ? facts.cards : [];
    const membership = isPlainObject(facts.membership) ? facts.membership : {};
    if (!boards.length && !Object.values(membership).some(Boolean)) return null;
    return { message, clientThreadId: safeClientThreadId, cards, boards, membership, turn: { ...(run.conversationId ? { conversationId: run.conversationId } : {}), runId: run.runId, ...(run.answerId ? { answerId: run.answerId } : {}) } };
  } catch {
    return null;
  }
}

/** What a bridge answer means on this screen: { action: 'add', viewId, projectionId } or { action: 'remove', viewId }, or null when the Board is not open any more. */
export function membershipTalkTarget(result, projections) {
  const cardId = cleanId(result?.cardId);
  if (!cardId) return null;
  if (result.boardId === null) return { action: 'remove', viewId: cardId };
  const boardId = cleanId(result.boardId);
  if (!boardId) return null;
  const target = talkBoards(projections).find(item => membershipTalkBoardKey(item) === boardId);
  return target ? { action: 'add', viewId: cardId, projectionId: target.id } : null;
}
