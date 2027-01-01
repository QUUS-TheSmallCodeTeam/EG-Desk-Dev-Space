// A question about the Desk shows what an answer makes of it: what is there now and what would be there
// lie beside each other, small, before anything is pressed. The words, the buttons and their places stay.
//
// - A tidying on offer: the window as it is, and as it would be.
// - A Board with changes that are not saved: as it lies now, and as it was saved last.
// - A Board that was changed elsewhere: mine, and the newest.
// - A Board that goes to the bin, or for good: that Board.
// A command, a change of files, a network access or a plan is told in words: nothing on the Desk looks another way after it.

import { changedPapers, drawSides } from './EGDeskThenAndNow.sys.mjs';

const TILE = 96; // a folded card is a square of this side (EGDeskCardMinimize)
const SIDES = ['x', 'y', 'width', 'height'];
const listOf = value => (Array.isArray(value) ? value : []);
const boxOf = rect => ({ left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height });
const cover = boxes => boxes.reduce((all, box) => ({ left: Math.min(all.left, box.left), top: Math.min(all.top, box.top), right: Math.max(all.right, box.right), bottom: Math.max(all.bottom, box.bottom) }));
const meets = (paper, box) => paper.x < box.right && paper.x + paper.width > box.left && paper.y < box.bottom && paper.y + paper.height > box.top;

/** What a tidying makes of the papers: plan { targets: [{ id, rect, z? }], collapse: [{ id, value }] } -> { papers, changed: id -> 'moved' | 'raised' | 'folded' }. */
export function papersAfter(papers, plan) {
  const places = new Map(listOf(plan?.targets).map(target => [target.id, target])), folds = new Map(listOf(plan?.collapse).map(fold => [fold.id, fold.value === true])), changed = new Map();
  const after = papers.map(paper => {
    const target = places.get(paper.id), next = { ...paper };
    if (target?.rect) {
      for (const side of SIDES) next[side] = target.rect[side];
      if (SIDES.some(side => Math.abs(paper[side] - next[side]) > 1)) changed.set(paper.id, 'moved');
    }
    if (Number.isFinite(target?.z)) {
      next.z = target.z;
      if (!changed.has(paper.id)) changed.set(paper.id, 'raised');
    }
    if (!folds.get(paper.id)) return next;
    changed.set(paper.id, 'folded');
    return { ...next, width: Math.min(TILE, next.width), height: Math.min(TILE, next.height), title: 0, rows: [], bars: [], picture: null };
  });
  return { papers: after, changed };
}

const TIDY_WORDS = { moved: '자리가 바뀌는 카드', raised: '앞으로 오는 카드', folded: '접히는 카드' };
const SAVED_WORDS = { gone: '저장된 모습에만 있는 것', moved: '옮긴 것', written: '내용이 바뀐 것', new: '저장되지 않은 새 것' };
const MINE_WORDS = { gone: '최신에만 있는 것', moved: '자리가 다른 것', written: '내용이 다른 것', new: '내 것에만 있는 것' };
const said = (changed, words) => Object.entries(words).map(([kind, name]) => [name, [...changed.values()].filter(one => one === kind).length])
  .filter(([, number]) => number > 0).map(([name, number]) => `${name} ${number}개`).join(' · ');

/**
 * mini: the module that draws small papers (EGDeskBoardMini). deskPapers() -> the papers that lie on the Desk now, id and card with each.
 * projections() -> the open Boards; now(projectionId) -> what one of them holds; saved(boardId) -> the body a Board was saved with last, or null.
 * on() -> false leaves every question in words. Each of these gives an element, or null where there is nothing to show.
 */
export function createAskPictures({ document, mini, deskPapers, projections = () => ({}), now = () => null, saved = () => null, on = () => true }) {
  const openBoard = boardId => Object.values(projections() || {}).find(board => board?.boardId === boardId) || null;
  // Two bodies of one Board. A paper goes by the name of its card on the Desk, so the one answers to the other.
  function bodies(boardId, [left, right], [mine, other], words) {
    if (!mine || !other) return null;
    const changed = changedPapers(other, mine), members = openBoard(boardId)?.members;
    const papers = body => mini.papersOfBody(body, id => listOf(members).find(member => member?.sourceId === id)?.viewId || `saved:${id}`);
    return drawSides(document, mini, [{ words: left, papers: papers(mine) }, { words: right, papers: papers(other) }], changed, { label: `${left}, ${right}: ${said(changed, words) || '놓인 모습이 같습니다'}` });
  }
  return {
    /** The view of the tidying panel; view.world is the part of the Desk the window shows, as { x, y, width, height }. */
    tidying(view) {
      const now = view?.world;
      if (!on() || !view?.plan || !now) return null;
      const papers = deskPapers(), { papers: after, changed } = papersAfter(papers, view.plan), next = view.plan.framing;
      const touched = all => all.filter(paper => changed.has(paper.id)).map(boxOf);
      const frame = next ? boxOf(now) : cover([boxOf(now), ...touched(papers), ...touched(after)]), nextFrame = next ? boxOf(next) : frame;
      const side = (words, all, part) => ({ words, papers: all.filter(paper => meets(paper, part)), frame: part });
      return drawSides(document, mini, [side('지금', papers, frame), side('적용한 뒤', after, nextFrame)], changed, { label: `지금, 적용한 뒤: ${said(changed, TIDY_WORDS) || (next ? '카드는 그대로 두고 보는 자리만 바뀝니다' : '바뀌는 것이 없습니다')}` });
    },
    /** An open Board as it lies now, and as it would open again when it is closed without saving. */
    unsaved(projectionId) {
      const board = projections()?.[projectionId];
      return on() && board ? bodies(board.boardId, ['지금', '저장된 모습'], [now(projectionId), saved(board.boardId) || {}], SAVED_WORDS) : null;
    },
    /** What this window holds of a Board, and the newest version, saved elsewhere. words: what that one is called. */
    newer: (boardId, mine, latest, words) => (on() ? bodies(boardId, ['내 것', words], [mine, latest], MINE_WORDS) : null),
    /** One Board, flat, so what is in it is seen before it goes. */
    board(boardId) {
      const open = openBoard(boardId), body = !on() ? null : open ? now(open.id) : saved(boardId);
      if (!body) return null;
      const box = document.createElement('div');
      box.className = 'egd-ask-board';
      box.append(mini.drawBoardMini(document, mini.boardMiniModel(mini.papersOfBody(body), { size: 'both', open: true })));
      return box;
    },
  };
}
