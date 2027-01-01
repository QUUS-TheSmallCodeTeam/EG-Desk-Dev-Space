// Lane DESKCHECK (round n): the Desk keeps what the person left. A card's place (left/top/width/height), its stacking order,
// the camera, its Board and its memo anchor are separate facts. Holds, against the real surface source:
// (1) a Board change (View bar menu path, and the by-talk path EGDESK_BOARD_MEMBERSHIP_BY_TALK that calls it) writes no card
//     geometry, no stacking order, no camera, no selection; only the Board's own outline box follows its members;
// (2) a memo attached to a card keeps its place when that card changes its Board;
// (3) focusing an open window (the path an already open ontology window takes) changes its stacking order only;
// (4) a window resize moves nothing when no card is shown large, and never asks for a save;
// (5) the round's view-layer switches (header one line, arrange gap, loose grid) contain no geometry or camera write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const decl = (name, text = source) => {
  const start = text.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `found: ${name}`);
  return text.slice(start, text.indexOf('\n  }', start) + 4);
};
const compile = (names, result, deps, text = source) => new Function(...Object.keys(deps), `${names.map(name => decl(name, text)).join('\n')}\nreturn ${result};`)(...Object.values(deps));
// The surface as it stood before this lane (int/n 2c078b4f), for the flag-off comparison.
const BASE = '2c078b4f';
// Round n (MERGE6): later lanes change the same file, so the flag-off comparison reads this lane's own commit, not the moving tree.
const LANE = 'edec5df8';
const gitSource = commit => { try { return execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
// One clock for every world: a change note carries a time (ts), and two worlds compared whole must not differ by a millisecond.
class FixedDate extends Date { static now() { return 1796134718000; } }
const WORLD_NAMES = [
  'parsePxNumber', 'persistentEntityGeometry', 'applyBoardMembershipPatches', 'bindViewToBoard', 'unbindViewFromBoard', 'markBoardMembershipDirty',
  'viewBoardRecord', 'addViewToBoard', 'removeViewFromBoard', 'dismissBoardMembershipSuggestion', 'markAgendaDirty', 'refreshBoardRegion',
  'syncRestoredMemoReferences', 'syncMemoCardPosition', 'memoCards', 'memoAnchorCandidates', 'applyBoardMembershipTalk',
];

// Writes that would move, resize, restack a card or move the camera.
const MOVES = /applyPersistentEntityGeometry\(|setCanvasPanTarget|setCanvasViewportTarget|panTarget\s*=[^=]|zoomTarget\s*=[^=]|\+\+cardZ|raiseCardZ\(|focusCanvasCard\(|setActiveEntity\(|revealPlacedCanvasCard\(|scrollIntoView|\.style\.(left|top|width|height|zIndex|transform)\s*=/;

const GEOMETRY_KEYS = ['left', 'top', 'width', 'height', 'zIndex', 'transform'];
function element(id, classes, box = null) {
  const writes = [];
  const style = new Proxy(box ? { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, zIndex: String(box.z ?? 1) } : {}, {
    set(target, key, value) { if (target[key] !== value) writes.push(String(key)); target[key] = value; return true; },
  });
  return { id, style, writes, dataset: {}, isConnected: true, _deskWindowShell: {},
    classList: { contains: name => classes.includes(name) }, classes,
    querySelector: () => null, addEventListener() {}, setAttribute() {}, getAttribute: () => null, contains: () => false };
}
const boxOf = node => GEOMETRY_KEYS.map(key => node.style[key]).join('|');

function world({ talk = undefined, text = source, names = [...WORLD_NAMES, 'memoAnchorScopeFollowsCard'] } = {}) {
  const cards = {
    c1: element('c1', ['egd-canvas-card', 'egd-desk-window', 'egd-browser-card'], { x: 100, y: 120, width: 400, height: 300, z: 3 }),
    c2: element('c2', ['egd-canvas-card', 'egd-desk-window', 'egd-file-card'], { x: 300, y: 200, width: 360, height: 260, z: 5 }), // overlaps c1 on purpose
    c3: element('c3', ['egd-canvas-card', 'egd-desk-window', 'egd-chat-card'], { x: 1500, y: 900, width: 420, height: 520, z: 4 }),
    m1: element('m1', ['egd-canvas-card', 'egd-desk-window', 'egd-memo-card'], { x: 180, y: 150, width: 220, height: 40, z: 6 }),
  };
  cards.m1._memoRecord = { id: 'memo-1', anchor: { kind: 'card', cardId: 'c1', x: 0.2, y: 0.1, at: { x: 180, y: 150 } } };
  const regions = { 'egd-board-a': element('egd-board-a', ['egd-board-region']), 'egd-board-b': element('egd-board-b', ['egd-board-region']) };
  const member = (id, box) => ({ sourceId: id, viewId: id, kind: 'card', record: { id, type: 'browser', geometry: box } });
  const projections = {
    'egd-board-a': { id: 'egd-board-a', boardId: 'A', title: '기획', offset: { x: 0, y: 0 }, idMap: { c1: 'c1', m1: 'm1' }, bindings: [], source: {},
      members: [member('c1', { x: 100, y: 120, width: 400, height: 300 }), member('m1', { x: 180, y: 150, width: 220, height: 40 })] },
    'egd-board-b': { id: 'egd-board-b', boardId: 'B', title: '자료', offset: { x: 1400, y: 800 }, idMap: { c3: 'c3' }, bindings: [], source: {},
      members: [member('c3', { x: 100, y: 100, width: 420, height: 520 })] },
  };
  cards.c1.dataset.projectionId = 'egd-board-a'; cards.c1.dataset.boardId = 'A'; cards.c1.dataset.memberId = 'c1';
  cards.m1.dataset.projectionId = 'egd-board-a'; cards.m1.dataset.boardId = 'A'; cards.m1.dataset.memberId = 'm1';
  cards.m1._memoAnchorProjectionId = 'egd-board-a'; cards.m1.dataset.memoAnchor = 'attached'; // as the last draw left it
  cards.c3.dataset.projectionId = 'egd-board-b'; cards.c3.dataset.boardId = 'B'; cards.c3.dataset.memberId = 'c3';
  const stateWrites = [];
  const camera = { pan: Object.freeze({ x: -240, y: 80 }), panTarget: Object.freeze({ x: -240, y: 80 }), zoom: 0.8, zoomTarget: 0.8 };
  const state = new Proxy({ ...camera, activeEntityId: 'c2', cardFullscreen: null, codex: { chatCardEntityId: 'c3', ...(talk === undefined ? {} : { boardMembershipTalkUi: talk }) },
    boards: { projections, activeProjectionId: 'egd-board-a' },
    agenda: { dirty: false, dirtyRevision: 0, dirtyReasons: [], suppressDirty: false, restoreInProgress: false }, surface: { restoring: false } },
  { set(target, key, value) { stateWrites.push(String(key)); target[key] = value; return true; } });
  const calls = { select: 0, saves: 0, notices: [] };
  const all = Object.values(cards);
  const document = {
    getElementById: id => cards[id] || regions[id] || (id === 'egd-canvas-layer' ? { children: all } : null),
    querySelectorAll: selector => selector === '.egd-memo-card' ? [cards.m1] : selector === '.egd-desk-window' ? all : [],
  };
  const api = compile(names, '{ addViewToBoard, removeViewFromBoard, applyBoardMembershipTalk, syncMemoCardPosition }', {
    BoardMembership, SurfaceState, MemoState, state, document, jointDesk: null, Date: FixedDate,
    serializeCardState: card => ({ id: card.id, type: 'browser', geometry: api.geometry(card) }), serializeShapeState: () => null,
    syncDeskWindowBoardMetadata() {}, syncAllDeskWindowBoardMetadata() {}, refreshDeskMinimap() {}, syncBoardRegionMarks() {}, syncBoardRegionProject() {},
    boardDrawnRegion: () => null, scheduleViewportBoardSync() {}, scheduleDeskSessionSave: () => { calls.saves += 1; }, observeFileProjectAssociation() {},
    syncViewportAgendaRail() {}, cardLabelForViewportRail: card => card.id, selectBoardProjection: () => { calls.select += 1; },
    boardNotice: text => calls.notices.push(text),
  }, text);
  api.geometry = card => ({ x: parseFloat(card.style.left), y: parseFloat(card.style.top), width: parseFloat(card.style.width), height: parseFloat(card.style.height) });
  const snapshot = () => Object.fromEntries(all.map(card => [card.id, boxOf(card)]));
  // everything a Board change may leave behind on the screen side, for whole-world comparisons
  const dump = () => JSON.stringify({ cards: all.map(card => [card.id, { ...card.style }, { ...card.dataset }, card._memoAnchorProjectionId ?? null, card.writes]),
    regions: Object.values(regions).map(region => [region.id, { ...region.style }]), projections, calls,
    agenda: state.agenda, active: state.activeEntityId, stateWrites });
  return { cards, regions, projections, state, stateWrites, camera, calls, api, snapshot, all, dump };
}

const assertDeskKept = (w, before, label) => {
  assert.deepEqual(w.snapshot(), before, `${label}: every card keeps left/top/width/height/zIndex`);
  for (const card of w.all) assert.deepEqual(card.writes.filter(key => GEOMETRY_KEYS.includes(key)), [], `${label}: no geometry write on ${card.id}`);
  assert.deepEqual({ pan: w.state.pan, panTarget: w.state.panTarget, zoom: w.state.zoom, zoomTarget: w.state.zoomTarget }, w.camera, `${label}: camera`);
  assert.deepEqual(w.stateWrites, [], `${label}: no top-level surface state is replaced (camera, selection, large view)`);
  assert.equal(w.state.activeEntityId, 'c2', `${label}: the card in use stays the card in use`);
  assert.equal(w.calls.select, 0, `${label}: the Board in use is not switched`);
};

test('putting a card into another Board keeps every card where it is (menu path)', () => {
  const w = world(), before = w.snapshot();
  assert.equal(w.api.addViewToBoard(w.cards.c2, 'egd-board-b'), true);
  assert.equal(w.cards.c2.dataset.projectionId, 'egd-board-b');
  assertDeskKept(w, before, 'add a free card');
  assert.equal(w.api.addViewToBoard(w.cards.c1, 'egd-board-b'), true, 'a member of A moves to B in one step');
  assert.equal(w.cards.c1.dataset.projectionId, 'egd-board-b');
  assert.equal(w.projections['egd-board-a'].members.some(item => item.viewId === 'c1'), false);
  assertDeskKept(w, before, 'move between Boards');
  assert.ok(w.calls.saves > 0, 'the change is recorded');
});

test('taking a card out of its Board keeps every card where it is', () => {
  const w = world(), before = w.snapshot();
  assert.equal(w.api.removeViewFromBoard(w.cards.c1), true);
  assert.equal(w.cards.c1.dataset.projectionId, undefined);
  assertDeskKept(w, before, 'remove');
});

test('a Board change by talk goes through the same path and moves nothing', () => {
  const w = world(), before = w.snapshot();
  assert.equal(w.api.applyBoardMembershipTalk({ cardId: 'c2', boardId: 'B' }), true);
  assert.equal(w.cards.c2.dataset.projectionId, 'egd-board-b');
  assertDeskKept(w, before, 'talk add');
  assert.equal(w.api.applyBoardMembershipTalk({ cardId: 'c2', boardId: null }), true);
  assert.equal(w.cards.c2.dataset.projectionId, undefined);
  assertDeskKept(w, before, 'talk remove (take back)');
  assert.equal(w.api.applyBoardMembershipTalk({ cardId: 'c2', boardId: 'closed-board' }), false, 'a Board that is not open changes nothing');
  assertDeskKept(w, before, 'talk, Board not open');
});

test('only the Board outline follows its members; it is drawn from their places, never the reverse', () => {
  const w = world(), before = w.snapshot();
  w.api.addViewToBoard(w.cards.c2, 'egd-board-b');
  const region = w.regions['egd-board-b'];
  const members = [w.cards.c2, w.cards.c3].map(w.api.geometry);
  const outline = { x: parseFloat(region.style.left), y: parseFloat(region.style.top), width: parseFloat(region.style.width), height: parseFloat(region.style.height) };
  for (const box of members) {
    assert.ok(outline.x <= box.x && outline.y <= box.y && outline.x + outline.width >= box.x + box.width && outline.y + outline.height >= box.y + box.height, 'the outline holds its members as they stand');
  }
  assert.deepEqual(w.snapshot(), before);
});

test('a memo attached to a card keeps its place when that card or the memo changes its Board', () => {
  const w = world(), before = w.snapshot();
  w.api.addViewToBoard(w.cards.c1, 'egd-board-b');
  assert.equal(boxOf(w.cards.m1), before.m1, 'the memo stays when its card moves to another Board');
  w.api.removeViewFromBoard(w.cards.c1);
  assert.equal(boxOf(w.cards.m1), before.m1, 'and when its card leaves every Board');
  w.api.addViewToBoard(w.cards.m1, 'egd-board-b');
  assert.equal(boxOf(w.cards.m1), before.m1, 'and when the memo itself is put into a Board (its card did not move)');
  assertDeskKept(w, before, 'memo');
});

test('focusing an open window (an ontology window that is already open) restacks it and nothing else', () => {
  const card = element('o1', ['egd-canvas-card', 'egd-ontology-card'], { x: 40, y: 60, width: 700, height: 460, z: 2 });
  const other = element('c9', ['egd-canvas-card'], { x: 500, y: 300, width: 300, height: 200, z: 7 });
  const state = { activeEntityId: 'c9', panModifier: false, panTarget: Object.freeze({ x: 5, y: 6 }), zoomTarget: 1 };
  const camera = JSON.stringify([state.panTarget, state.zoomTarget]);
  const focus = new Function('state', 'setActiveEntity', 'isCardFullscreen', 'findOpenCardBySourceRef',
    `let cardZ = 7;\n${decl('focusCanvasCard')}\n${decl('focusOpenSourceCard')}\nreturn focusOpenSourceCard;`)(
    state, entity => { state.activeEntityId = entity.id; }, () => false, () => card);
  assert.equal(focus({ kind: 'ontology-map' }), card);
  assert.deepEqual(card.writes, ['zIndex'], 'stacking order only');
  assert.equal(card.style.zIndex, '8');
  assert.equal([card.style.left, card.style.top, card.style.width, card.style.height].join('|'), '40px|60px|700px|460px');
  assert.deepEqual(other.writes, []);
  assert.equal(JSON.stringify([state.panTarget, state.zoomTarget]), camera, 'the camera stays');
  // a new window is placed by a pure rule: the placement resolvers write nothing to cards that are already there
  for (const name of ['resolveCanvasCardPlacement', 'resolveBesideOpenerPlacement']) assert.doesNotMatch(decl(name), MOVES, name);
});

test('a window resize moves nothing and saves nothing; only a card shown large is framed again', () => {
  const at = source.indexOf("window.addEventListener('resize', () => {\n      syncCardFullscreenLayout({ reframe: true });");
  assert.ok(at > 0, 'the canvas resize listener');
  const listener = source.slice(at, source.indexOf('\n    });', at));
  assert.deepEqual([...listener.matchAll(/^\s+([A-Za-z.?]+)\(/gm)].map(match => match[1]),
    ['syncCardFullscreenLayout', 'state.refreshSemanticProjections?.', 'refreshDeskMinimap'], 'nothing else runs on resize');
  assert.doesNotMatch(listener, /scheduleDeskSessionSave|markAgendaDirty|arrange|placeCanvasView/);
  // no card shown large: the first statement returns before any read of a card or the camera
  const writes = [];
  const state = new Proxy({ cardFullscreen: null, panTarget: Object.freeze({ x: 1, y: 2 }), zoomTarget: 1 }, { set(target, key, value) { writes.push(String(key)); target[key] = value; return true; } });
  const forbidden = () => { throw new Error('the Desk was touched on resize'); };
  const sync = compile(['syncCardFullscreenLayout'], 'syncCardFullscreenLayout', { state,
    document: { getElementById: forbidden, documentElement: { classList: { remove: forbidden, add: forbidden } } },
    syncViewportAgendaRail: forbidden, safeViewportRect: forbidden, parsePxNumber: forbidden });
  sync({ reframe: true });
  assert.deepEqual(writes, []);
  // every other resize listener in the surface closes or refits its own panel
  const others = [...source.matchAll(/window\.addEventListener\('resize', ([A-Za-z_.]+)\)/g)].map(match => match[1]).sort();
  assert.deepEqual(others, ['closeBackgroundBrowserPopover', 'onResize', 'onViewportMutate', 'panel._resizeHandler', 'syncHudViewportFit', 'syncStorylineReopenGap'], 'a new resize listener must be checked against the Desk rule here');
  // one closes its own popover, the other lifts the step HUD above the dock button; neither reaches a card, the camera or what is saved
  for (const name of ['closeBackgroundBrowserPopover', 'syncStorylineReopenGap']) assert.doesNotMatch(decl(name), /panTarget|zoomTarget|scheduleDeskSessionSave|markAgendaDirty|arrange|placeCanvasView|style\.(?:left|top|width|height)|egd-canvas-card/, name);
});

test('this round\'s view switches hold no geometry or camera write', () => {
  // header one line: the class changes, then open Browser cards read their head height again (page fit inside the card)
  assert.doesNotMatch(decl('bridgeStructHeaderOneField'), MOVES);
  assert.match(source, /presentation\.remeasureHead = \(\) => \{ nominalHeaderHeight = 0; lastCardSize = ''; updateFitScale\(\); \};/);
  const fitAt = source.indexOf('const updateFitScale = ');
  assert.ok(fitAt > 0, 'updateFitScale');
  const fit = source.slice(fitAt, source.indexOf('presentation.layout = updateFitScale;', fitAt));
  assert.doesNotMatch(fit, /card\.style\.(left|top|width|height|zIndex)\s*=|applyPersistentEntityGeometry\(|setCanvasPanTarget|setCanvasViewportTarget/, 'the page is fitted inside the card box; the box is not written');
  // arrange gap and loose grid: the bridge fields only remember a value or switch a class
  for (const name of ['arrangeGapWorldNow', 'bridgeArrangeGapField', 'bridgeLooseGridField', 'bridgeBoardMembershipTalkField', 'boardMembershipTalkFacts', 'applyBoardMembershipTalk']) {
    assert.doesNotMatch(decl(name), MOVES, name);
  }
  // the Board change path itself (and what it calls on the screen side)
  for (const name of ['addViewToBoard', 'removeViewFromBoard', 'bindViewToBoard', 'unbindViewFromBoard', 'markBoardMembershipDirty', 'applyBoardMembershipPatches',
    'syncDeskWindowBoardMetadata', 'markAgendaDirty']) assert.doesNotMatch(decl(name), MOVES, name);
  // the outline is the one box a Board change may write, and it writes the region element only
  const region = decl('refreshBoardRegion');
  assert.equal((region.match(/\.style/g) || []).length, 1);
  assert.match(region, /Object\.assign\(region\.style, \{ left:/);
});

// ---- the memo and its card (fix of this lane, behind EGDESK_BOARD_MEMBERSHIP_BY_TALK) ----
const steps = [
  w => w.api.addViewToBoard(w.cards.c1, 'egd-board-b'),              // the card of the memo moves to another Board
  w => w.api.applyBoardMembershipTalk({ cardId: 'c2', boardId: 'B' }),
  w => w.api.removeViewFromBoard(w.cards.c1),                         // and leaves every Board
  w => w.api.addViewToBoard(w.cards.m1, 'egd-board-b'),              // the memo itself changes its Board
  w => w.api.removeViewFromBoard(w.cards.m1),
  w => w.api.addViewToBoard(w.cards.c1, 'egd-board-a'),
];

test('flag on: a memo on a card stays on that card through Board changes of either, and never jumps', () => {
  const w = world({ talk: true }), before = w.snapshot();
  const memo = w.cards.m1;
  w.api.addViewToBoard(w.cards.c1, 'egd-board-b');
  assert.equal(memo.dataset.memoAnchor, 'attached', 'the card is still there: the memo does not say its card is gone');
  assert.equal(memo._memoAnchorProjectionId, 'egd-board-b', 'it looks for its card where the card is');
  assert.equal(memo.dataset.projectionId, 'egd-board-a', 'the Board of the memo did not change');
  assertDeskKept(w, before, 'card to B');
  // the person drags the card; the memo follows as an attached memo does
  w.cards.c1.style.left = '900px'; w.cards.c1.writes.length = 0;
  w.api.syncMemoCardPosition(memo);
  assert.equal(memo.style.left, '980px', 'follows its card (0.2 of 400 from the left)');
  const moved = w.snapshot(); memo.writes.length = 0;
  w.api.addViewToBoard(memo, 'egd-board-b');
  assert.deepEqual(w.snapshot(), moved, 'a Board change of the memo moves nothing');
  assert.equal(memo.dataset.memoAnchor, 'attached');
  w.api.removeViewFromBoard(w.cards.c1);
  assert.equal(memo._memoAnchorProjectionId, undefined, 'a card in no Board is looked for on the whole Desk');
  w.api.syncMemoCardPosition(memo);
  assert.equal(memo.dataset.memoAnchor, 'attached');
  w.api.addViewToBoard(memo, 'egd-board-a');
  assert.equal(memo.dataset.memoAnchor, 'attached', 'the memo in a Board, its card in none: still on its card');
  assert.deepEqual(w.snapshot(), moved);
  assert.deepEqual(memo.writes.filter(key => GEOMETRY_KEYS.includes(key)), []);
});

test('flag on: a memo that already lost its card, or a free memo, is left as it is', () => {
  const w = world({ talk: true });
  w.cards.m1.dataset.memoAnchor = 'missing';
  w.api.addViewToBoard(w.cards.c1, 'egd-board-b');
  assert.equal(w.cards.m1._memoAnchorProjectionId, 'egd-board-a', 'not attached before: no new search');
  const free = world({ talk: true });
  free.cards.m1._memoRecord.anchor = { kind: 'canvas', x: 180, y: 150 };
  const before = free.snapshot();
  free.api.addViewToBoard(free.cards.m1, 'egd-board-b');
  assert.equal(free.cards.m1._memoAnchorProjectionId, 'egd-board-b', 'the old rule');
  assert.deepEqual(free.snapshot(), before);
});

test('flag off or absent: every step leaves the same world as the surface before this lane', t => {
  const base = gitSource(BASE), lane = gitSource(LANE);
  if (!base || !lane) return t.skip('base or lane commit not in this checkout');
  assert.equal(lane.includes('memoAnchorScopeFollowsCard'), true);
  assert.equal(base.includes('memoAnchorScopeFollowsCard'), false, 'the base has no such function');
  for (const talk of [undefined, false]) {
    const now = world({ talk, text: lane }), old = world({ talk, text: base, names: WORLD_NAMES });
    assert.equal(now.dump(), old.dump(), 'start');
    steps.forEach((step, index) => {
      assert.equal(step(now), step(old), `step ${index} result (talk ${talk})`);
      assert.equal(now.dump(), old.dump(), `step ${index} world (talk ${talk})`);
    });
  }
  // and the flag makes a difference only in where a memo looks for its card
  const on = world({ talk: true }), off = world({ talk: false });
  steps[0](on); steps[0](off);
  assert.equal(off.cards.m1.dataset.memoAnchor, 'missing');
  assert.equal(on.cards.m1.dataset.memoAnchor, 'attached');
  assert.deepEqual(on.snapshot(), off.snapshot(), 'places are the same either way');
});

test('the fix is one guarded helper: off returns before any read of a memo, harness-safe calls, nothing saved', () => {
  const helper = decl('memoAnchorScopeFollowsCard');
  assert.match(helper, /^  function memoAnchorScopeFollowsCard\(view\) \{\n    if \(state\.codex\?\.boardMembershipTalkUi !== true \|\| !view\?\.id\) return;/);
  assert.doesNotMatch(helper, MOVES);
  assert.doesNotMatch(helper, /scheduleDeskSessionSave|markAgendaDirty|_memoRecord\.[A-Za-z]+\s*=[^=]/, 'no save, the memo record is not written');
  assert.equal((source.match(/typeof memoAnchorScopeFollowsCard === 'function'\) memoAnchorScopeFollowsCard\(view\)/g) || []).length, 2);
  assert.equal((source.match(/memoAnchorScopeFollowsCard/g) || []).length, 5, 'two guarded calls and the declaration');
});

test('flag on: while a saved Board is being opened the old rule stands', () => {
  for (const flag of ['agenda', 'surface']) {
    const w = world({ talk: true });
    if (flag === 'agenda') w.state.agenda.restoreInProgress = true; else w.state.surface.restoring = true;
    w.api.addViewToBoard(w.cards.c1, 'egd-board-b');
    assert.equal(w.cards.m1._memoAnchorProjectionId, 'egd-board-a', flag);
  }
});

// Round o (lane SHOWBYTALK): the person who says "메모 카드 보여줘" asked for exactly one thing, to see that card. That request is the one talk path allowed to move the camera.
test('the camera moves for a talk request only when the person asked to see a card: one function, one pan target, one stacking write, called only by that request\'s own controller', () => {
  const begin = source.indexOf('// EGD-DESIGN-V9-SHOWBYTALK-JS-BEGIN');
  const end = source.indexOf('// EGD-DESIGN-V9-SHOWBYTALK-JS-END');
  assert.ok(begin > 0 && end > begin, 'marked section');
  const section = source.slice(begin, end);
  const apply = decl('applyShowByTalk', section);
  assert.equal((apply.match(/setCanvasPanTarget/g) || []).length, 1, 'the camera: the smallest pan only (never the zoom, never a viewport)');
  assert.equal((apply.match(/\+\+cardZ/g) || []).length, 1, 'the card shown goes to the front: stacking only');
  assert.doesNotMatch(apply, /applyPersistentEntityGeometry\(|\.style\.(left|top|width|height|transform)\s*=|setCanvasViewportTarget|zoomTarget\s*=[^=]|setActiveEntity\(|focusCanvasCard\(/);
  // every other talk path (Board membership, bind, settings, procedure) still moves nothing: the ban on unrequested moves is unchanged
  assert.doesNotMatch(decl('applyBoardMembershipTalk'), MOVES);
  assert.doesNotMatch(decl('boardMembershipTalkFacts'), MOVES);
  // applyShowByTalk is reached only as the apply callback of the show controller, which acts only on a fresh, sure answer for a DM turn seen running
  const callers = source.split('\n').filter(line => /applyShowByTalk\b/.test(line) && !/function applyShowByTalk/.test(line));
  assert.equal(callers.length, 1);
  assert.match(callers[0], /createShowByTalkController\(\{ fetch: \(\.\.\.args\) => fetch\(\.\.\.args\), apply: applyShowByTalk \}\)/);
});

// Round p (lane MEMOBYTALK): "방금 답 메모로 남겨줘" makes one new memo beside the Chat card. No existing card moves, nothing is focused, and the camera is only asked
// (lane MEMOFIX: the memo only comes to the front by one stacking line, keepFocus keeps the Chat input focused)
// through the existing reveal rule of a View opened from a Chat (which does nothing when the memo is wholly on screen); the one direct camera call is the receipt link the person presses.
test('a memo made by talk moves no existing card and no camera of its own: placement + the existing reveal rule; its undo only closes it; the one pan is the pressed link', () => {
  const begin = source.indexOf('// EGD-DESIGN-V9-MEMOBYTALK-JS-BEGIN');
  const end = source.indexOf('// EGD-DESIGN-V9-MEMOBYTALK-JS-END');
  assert.ok(begin > 0 && end > begin, 'marked section');
  const section = source.slice(begin, end);
  for (const name of ['memoByTalkSpawn', 'applyMemoByTalk', 'memoByTalkRoot', 'memoByTalkLine', 'memoByTalkPlace', 'memoByTalkDraw']) {
    const body = decl(name, section);
    assert.doesNotMatch(body.replace(/revealPlacedCanvasCard\(root, placement, \{ kind: 'memo'[^\n]*\n/, '').replace(/^ *root\.style\.zIndex = String\(\+\+cardZ\);\n/m, ''), MOVES, name);
  }
  assert.equal((decl('memoByTalkSpawn', section).match(/revealPlacedCanvasCard\(/g) || []).length, 0, 'updated by MEMONOREVEAL: no reveal at all');
  const reveal = decl('memoByTalkReveal', section);
  assert.equal((reveal.match(/setCanvasPanTarget/g) || []).length, 1);
  assert.equal((reveal.match(/\+\+cardZ/g) || []).length, 1);
  assert.doesNotMatch(reveal, /applyPersistentEntityGeometry\(|\.style\.(left|top|width|height|transform)\s*=|setCanvasViewportTarget|zoomTarget\s*=[^=]|setActiveEntity\(|focusCanvasCard\(/);
  const callers = source.split('\n').filter(line => /\bapplyMemoByTalk\b/.test(line) && !/function applyMemoByTalk/.test(line));
  assert.equal(callers.length, 1);
  assert.match(callers[0], /createMemoByTalkController\(\{ fetch: \(\.\.\.args\) => fetch\(\.\.\.args\), apply: applyMemoByTalk,/);
});
