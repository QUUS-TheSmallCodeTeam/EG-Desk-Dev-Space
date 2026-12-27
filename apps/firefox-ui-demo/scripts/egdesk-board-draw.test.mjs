import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Draw from '../overlay/resources/EGDeskBoardDraw.sys.mjs';

const rect = (x, y, width, height) => ({ x, y, width, height });
const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
const decl = name => {
  const start = Math.max(source.indexOf(`  function ${name}(`), source.indexOf(`  async function ${name}(`) + 8 > 8 ? source.indexOf(`  async function ${name}(`) + 2 : -1);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
};
const compile = (names, result, deps) => new Function(...Object.keys(deps), `${names.map(decl).join('\n')}\nreturn ${result};`)(...Object.values(deps));

// ---------------------------------------------------------------- rectangle
test('drawRect orders the corners and refuses a drag that is too small', () => {
  assert.deepEqual(Draw.drawRect({ x: 300, y: 200 }, { x: 100, y: 50 }), rect(100, 50, 200, 150));
  assert.equal(Draw.drawRect({ x: 0, y: 0 }, { x: 47, y: 300 }), null);
  assert.equal(Draw.drawRect({ x: 0, y: 0 }, { x: 300, y: 47 }), null);
  assert.deepEqual(Draw.drawRect({ x: 0, y: 0 }, { x: 48, y: 48 }), rect(0, 0, 48, 48));
  assert.equal(Draw.drawRect(null, { x: 1, y: 1 }), null);
  assert.equal(Draw.drawRect({ x: NaN, y: 0 }, { x: 100, y: 100 }), null);
});

test('only Views completely inside the rectangle belong to the new Board', () => {
  const drawn = rect(0, 0, 400, 300);
  const views = [
    { id: 'in', rect: rect(10, 10, 100, 100) },
    { id: 'edge', rect: rect(300, 200, 100, 100) },
    { id: 'sticks-out-right', rect: rect(350, 10, 100, 100) },
    { id: 'sticks-out-top', rect: rect(10, -5, 100, 100) },
    { id: 'outside', rect: rect(500, 500, 50, 50) },
    { id: 'bad', rect: { x: 1 } },
  ];
  assert.deepEqual(Draw.containedViewIds(drawn, views), ['in', 'edge']);
  assert.deepEqual(Draw.containedViewIds(null, views), []);
  assert.deepEqual(Draw.containedViewIds(drawn, null), []);
});

// ------------------------------------------------------------------- parent
test('the parent is the innermost Board region that holds the rectangle', () => {
  const regions = [
    { boardId: 'A사', rect: rect(0, 0, 1000, 800) },
    { boardId: '전산', rect: rect(100, 100, 400, 300) },
    { boardId: '다른곳', rect: rect(2000, 0, 300, 300) },
  ];
  assert.equal(Draw.parentBoardForRect(rect(120, 120, 100, 100), regions), '전산');
  assert.equal(Draw.parentBoardForRect(rect(600, 500, 100, 100), regions), 'A사');
  assert.equal(Draw.parentBoardForRect(rect(3000, 3000, 100, 100), regions), null);
  // sticking out of the inner one: the next outer one holds it
  assert.equal(Draw.parentBoardForRect(rect(450, 120, 100, 100), regions), 'A사');
  // order in the list does not matter
  assert.equal(Draw.parentBoardForRect(rect(120, 120, 100, 100), [...regions].reverse()), '전산');
  assert.equal(Draw.parentBoardForRect(rect(120, 120, 100, 100), []), null);
});

// --------------------------------------------------------------------- name
test('Enter confirms only a name, Esc cancels, composing keys do nothing', () => {
  assert.deepEqual(Draw.nameKeyAction('Enter', '  전산  '), { action: 'confirm', name: '전산' });
  assert.deepEqual(Draw.nameKeyAction('Enter', '   '), { action: 'invalid' });
  assert.deepEqual(Draw.nameKeyAction('Enter', ''), { action: 'invalid' });
  assert.deepEqual(Draw.nameKeyAction('Enter', 'x'.repeat(81)), { action: 'invalid' });
  assert.deepEqual(Draw.nameKeyAction('Enter', 'x'.repeat(80)), { action: 'confirm', name: 'x'.repeat(80) });
  assert.deepEqual(Draw.nameKeyAction('Escape', '전산'), { action: 'cancel' });
  assert.deepEqual(Draw.nameKeyAction('Enter', '전산', { composing: true }), { action: 'none' });
  assert.deepEqual(Draw.nameKeyAction('Escape', '전산', { composing: true }), { action: 'none' });
  assert.deepEqual(Draw.nameKeyAction('a', '전산'), { action: 'none' });
  assert.equal(Draw.confirmedBoardName(undefined), null);
});

// ------------------------------------------------------------------- region
test('a drawn Board keeps its rectangle and widens to a member that moved out', () => {
  assert.deepEqual(Draw.drawnRegionRect(rect(0, 0, 100, 100), []), rect(0, 0, 100, 100));
  assert.deepEqual(Draw.drawnRegionRect(rect(0, 0, 100, 100), [rect(10, 10, 20, 20)]), rect(0, 0, 100, 100));
  assert.deepEqual(Draw.drawnRegionRect(rect(0, 0, 100, 100), [rect(80, 80, 60, 40)]), rect(0, 0, 140, 120));
  assert.equal(Draw.drawnRegionRect(null, []), null);
  assert.deepEqual(Draw.savedRegion({ x: 1.4, y: 2, width: 30, height: 40 }), rect(1, 2, 30, 40));
  assert.equal(Draw.savedRegion({ x: 1, y: 2, width: 0, height: 40 }), null);
  assert.equal(Draw.savedRegion('x'), null);
  assert.equal(Draw.savedRegion(undefined), null);
});

// --------------------------------------------------------------------- path
test('the path reads from the top Board down and stops at a missing parent or a loop', () => {
  const boards = [
    { id: 'a', title: 'A사', parentBoardId: null },
    { id: 'b', title: '전산', parentBoardId: 'a' },
    { id: 'c', title: '서버', parentBoardId: 'b' },
    { id: 'lost', title: '떨어진', parentBoardId: 'gone' },
    { id: 'x', title: 'X', parentBoardId: 'y' }, { id: 'y', title: 'Y', parentBoardId: 'x' },
  ];
  assert.deepEqual(Draw.boardPathTitles(boards, 'b'), ['A사', '전산']);
  assert.deepEqual(Draw.boardPathTitles(boards, 'c'), ['A사', '전산', '서버']);
  assert.deepEqual(Draw.boardPathTitles(boards, 'a'), ['A사']);
  assert.deepEqual(Draw.boardPathTitles(boards, 'lost'), ['떨어진']);
  assert.equal(Draw.boardPathTitles(boards, 'x').length, 2);
  assert.deepEqual(Draw.boardPathTitles(boards, 'nope'), []);
  assert.deepEqual(Draw.boardPathTitles([{ id: 'n', title: '  ', parentBoardId: null }], 'n'), ['Board']);
});

test('a long path loses its top first and always keeps the last Board', () => {
  assert.equal(Draw.boardPathText(['A사', '전산']), 'A사 › 전산');
  assert.equal(Draw.boardPathText(['A사']), 'A사');
  assert.equal(Draw.boardPathText([]), '');
  assert.equal(Draw.boardPathText(['가나다라마바사', '아자차카타파하', '전산팀', '서버실'], { maxChars: 20 }), '… › 전산팀 › 서버실');
  assert.equal(Draw.boardPathText(['가나다라마바사', '아자차카타파하', '전산팀', '서버실'], { maxChars: 26 }), '… › 아자차카타파하 › 전산팀 › 서버실');
  assert.equal(Draw.boardPathText(['A사', '가'.repeat(40)], { maxChars: 10 }), `${'가'.repeat(9)}…`);
  for (const max of [8, 12, 20, 28]) {
    const text = Draw.boardPathText(['회사이름이길어요', '부서이름도길어요', '팀이름', '프로젝트'], { maxChars: max });
    assert.ok(text.length <= max, `${max}: ${text}`);
    assert.ok(text.endsWith('프로젝트') || text.endsWith('…'), text);
  }
});

test('every new phrase is kept in one constant', () => {
  assert.deepEqual(Object.keys(Draw.BOARD_DRAW_TEXT).sort(), ['nameInvalid', 'nameLabel', 'namePlaceholder', 'pathEllipsis', 'pathSeparator', 'saveFailed']);
  assert.ok(Object.isFrozen(Draw.BOARD_DRAW_TEXT));
});

// ------------------------------------------------- flag off = today's screen
test('with the flag off (or no flag) the new Board window opens exactly as before', () => {
  for (const codex of [undefined, {}, { boardDrawUi: false }, { boardDrawUi: 'on' }]) {
    const calls = [];
    const createNewAgenda = compile(['createNewAgenda'], 'createNewAgenda', {
      state: { codex }, startBoardDraw: () => calls.push('draw'), showBoardScopeChooser: () => (calls.push('form'), 'dialog'),
      saveCurrentAgendaState: o => calls.push(['save', o]), newAgendaId: () => 'id',
    });
    assert.equal(createNewAgenda(), 'dialog');
    assert.deepEqual(calls, ['form']);
  }
});

test('with the flag on, "+" and "Board로 저장" start drawing instead of the form; explicit members still save directly', () => {
  const calls = [];
  const createNewAgenda = compile(['createNewAgenda'], 'createNewAgenda', {
    state: { codex: { boardDrawUi: true } }, startBoardDraw: () => (calls.push('draw'), true), showBoardScopeChooser: () => calls.push('form'),
    saveCurrentAgendaState: o => (calls.push(['save', o.agendaId]), 'saved'), newAgendaId: () => 'new-id',
  });
  assert.equal(createNewAgenda(), true);
  assert.equal(createNewAgenda({ memberIds: ['v1'] }), 'saved');
  assert.deepEqual(calls, ['draw', ['save', 'new-id']]);
});

test('a snapshot without the drawn options is the same as before; drawn options add region and parent only', () => {
  const view = id => ({ id, isConnected: true });
  const deps = { state: { boards: { projections: {} } }, document: { getElementById: id => view(id) }, canSaveLocalBoardView: () => true,
    serializeCardState: v => ({ id: v.id }), boardGroupsForMembers: () => [], SurfaceState: {} };
  const serialize = compile(['serializeAgendaSnapshot'], 'serializeAgendaSnapshot', deps);
  const plain = serialize({ memberIds: ['a'], agendaId: 'n', title: '이름' });
  assert.deepEqual(plain.agenda, { id: 'n', title: '이름', memberCardIds: ['a'], contextBindings: [] });
  const drawn = serialize({ memberIds: ['a'], agendaId: 'n', title: '이름', region: rect(1, 2, 3, 4), parentBoardId: 'p' });
  assert.deepEqual(drawn.agenda, { id: 'n', title: '이름', memberCardIds: ['a'], contextBindings: [], parentBoardId: 'p', region: rect(1, 2, 3, 4) });
  const top = serialize({ memberIds: [], agendaId: 'n', title: '이름', region: rect(1, 2, 30, 40) });
  assert.equal('parentBoardId' in top.agenda, false);
});

test('a confirmed name saves the contained Views in place under the innermost parent', () => {
  const saves = [], notices = [];
  const views = [{ id: 'in', r: rect(10, 10, 50, 50) }, { id: 'out', r: rect(500, 500, 50, 50) }];
  const regionEl = { id: 'egd-board-1' };
  const commit = compile(['boardDrawCommit', 'boardDrawRegions'], 'boardDrawCommit', {
    BoardDraw: Draw, canSaveLocalBoardView: () => true, newAgendaId: () => 'new-board',
    document: { querySelectorAll: () => views.map(v => ({ id: v.id, r: v.r })), getElementById: id => (id === 'egd-board-1' ? regionEl : null) },
    persistentEntityGeometry: node => node === regionEl ? rect(0, 0, 1000, 800) : node.r,
    state: { boards: { projections: { 'egd-board-1': { id: 'egd-board-1', boardId: 'company' } } } },
    saveCurrentAgendaState: o => (saves.push(o), { cards: o.memberIds.map(() => ({})) }), boardDoneNotice: m => notices.push(m),
  });
  assert.equal(commit(rect(0, 0, 100, 100), '전산'), true);
  assert.deepEqual(saves, [{ agendaId: 'new-board', title: '전산', memberIds: ['in'], region: rect(0, 0, 100, 100), boardDrawOwners: { in: null }, parentBoardId: 'company' }]);
  assert.deepEqual(notices, ['카드 1개를 보드로 저장했습니다.']);
  assert.equal(commit(rect(2000, 2000, 100, 100), '새 곳'), true);
  assert.deepEqual(saves[1], { agendaId: 'new-board', title: '새 곳', memberIds: [], region: rect(2000, 2000, 100, 100), boardDrawOwners: {} });
  assert.equal(notices[1], '빈 보드를 저장했습니다.');
});

test('the top bar names a child Board from the top and a top Board by its own title', () => {
  const store = {
    agendas: { a: { agenda: { id: 'a' } }, b: { agenda: { id: 'b', parentBoardId: 'a' } } },
    meta: { a: { title: 'A사' }, b: { title: '전산' } },
  };
  const make = (codex, parentBoardId, useStore = store) => {
    const projection = { id: 'p', boardId: 'b', title: '전산', source: { agenda: { id: 'b', ...(parentBoardId ? { parentBoardId } : {}) } }, members: [] };
    return compile(['viewportBoardLabel', 'boardDrawPathLabel', 'boardDrawBoardList'], 'viewportBoardLabel', {
      state: { codex, boards: { projections: { p: projection } } }, BoardDraw: Draw, BoardLifecycle: { isBoardTrashed: m => !!m?.deletedAt },
      coerceAgendaStore: () => useStore, boardDrawListCache: { at: 0, boards: [] }, viewportBoardResolution: () => ({ primaryId: 'p', visibleIds: ['p'], extraCount: 0 }),
    });
  };
  assert.deepEqual(make({ boardDrawUi: true }, 'a')(), { text: 'A사 › 전산', title: 'A사 › 전산' });
  const topStore = { agendas: { a: { agenda: { id: 'a' } }, b: { agenda: { id: 'b' } } }, meta: store.meta };
  assert.deepEqual(make({ boardDrawUi: true }, null, topStore)(), { text: '전산', title: '전산' });
  assert.deepEqual(make({}, 'a')(), { text: '전산', title: '전산' });
  assert.deepEqual(make(undefined, 'a')(), { text: '전산', title: '전산' });
});

// ------------------------------------------------------------------ wiring
test('the flag reaches the screen only through the bridge capability and every hook is gated by it', () => {
  assert.match(server, /\.\.\.\(process\.env\.EGDESK_BOARD_DRAW === 'on' \? \{ boardDraw: true \} : \{\}\)/);
  assert.match(source, /function bridgeBoardDrawField\(bridgeState\) \{\n    const on = bridgeState\?\.capabilities\?\.boardDraw === true;/);
  assert.match(source, /return \{ boardDrawUi: on \};/);
  assert.equal(source.split('...bridgeBoardDrawField(bridgeState),').length - 1, 2, 'both state updates carry the field');
  const gated = [
    /if \(state\.codex\?\.boardDrawUi === true && boardDrawBegins\(ev\)\) return;/,
    /\(projection\.source\?\.agenda\?\.region && boardDrawnRegion\(projection, rects\)\)/,
    /if \(projection\.source\?\.agenda\?\.parentBoardId\) boardDrawNestRegion\(region, projection\);/,
    /if \(state\.codex\?\.boardDrawUi === true && !options\.boardDrawChild && !options\.jointAccess\) boardDrawOpenChildren\(projection\);/,
    /if \(projection\.source\?\.agenda\?\.region && !projection\.jointAccess\) \{/,
    /state\.codex\?\.boardDrawUi === true \? boardDrawPathLabel\(projection\) : null/,
    /state\.codex\?\.boardDrawUi === true \? startBoardDraw\(\) : showBoardScopeChooser\(\)/,
  ];
  for (const pattern of gated) assert.match(source, pattern);
});

// ------------------------------------------- a refused save leaves no new Board
test('only the Desk store content refusals count as a rejection', () => {
  for (const code of ['BOARD_PARENT_CYCLE', 'BOARD_PARENT_MISSING', 'BOARD_DEPTH_LIMIT', 'INVALID_BOARD_AGENTS']) {
    assert.equal(Draw.storeRejection({ stored: 'prefs', error: code }), code);
  }
  for (const result of [null, undefined, {}, { stored: 'both' }, { stored: 'prefs', offline: true }, { stored: 'prefs', conflict: true },
    { stored: 'prefs', error: 'BOARD_BODY_UNREADABLE' }, { stored: 'prefs', skipped: 'board-id' }, 'BOARD_DEPTH_LIMIT']) {
    assert.equal(Draw.storeRejection(result), null);
  }
});

const rejectionWorld = ({ existing = false } = {}) => {
  const log = { notices: [], writes: [], removed: [], added: [], selected: [], unbound: [] };
  const parentView = { id: 'v1' };
  const projections = {
    'egd-board-company': { id: 'egd-board-company', boardId: 'company', members: [] },
    'egd-board-new': { id: 'egd-board-new', boardId: 'new', title: '전산', members: [{ viewId: 'v1' }] },
  };
  const store = { activeAgendaId: 'new', agendas: { new: { agenda: { id: 'new' } }, company: { agenda: { id: 'company' } } }, meta: { new: { title: '전산' }, company: { title: 'A사' } } };
  const prior = { snapshot: existing ? { agenda: { id: 'new', title: 'old' } } : null, meta: existing ? { title: 'old' } : null,
    activeAgendaId: 'company', activeProjectionId: 'egd-board-company' };
  const state = { codex: { boardDrawUi: true }, boards: { projections, activeProjectionId: 'egd-board-new' }, agenda: { dirty: true } };
  const regionEls = { 'egd-board-new': { remove: () => log.removed.push('egd-board-new') } };
  const handler = compile(['boardDrawStoreRejected'], 'boardDrawStoreRejected', {
    BoardDraw: Draw, state, coerceAgendaStore: () => store, writeAgendaStoreAndSync: next => (log.writes.push(structuredClone(next)), Object.assign(store, next), true),
    document: { getElementById: id => id === 'v1' ? parentView : regionEls[id] || null },
    removeViewFromBoard: view => log.unbound.push(view.id), addViewToBoard: (view, owner) => log.added.push([view.id, owner]),
    selectBoardProjection: id => (log.selected.push(id), (state.boards.activeProjectionId = id)),
    refreshBoardRegion: p => log.refreshed = p.id, syncViewportAgendaRail() {}, scheduleDeskSessionSave() {}, boardNotice: m => log.notices.push(m),
  });
  return { handler, log, state, store, prior, projections };
};

test('each refusal code leaves no new Board: saved copy, region and Board are gone and the Views go back', () => {
  for (const code of Draw.BOARD_STORE_REJECTIONS) {
    const w = rejectionWorld();
    assert.equal(w.handler('new', { stored: 'prefs', error: code }, w.prior, { boardDrawOwners: { v1: 'egd-board-company' } }), true, code);
    assert.equal('new' in w.store.agendas, false, code);
    assert.equal('new' in w.store.meta, false, code);
    assert.equal(w.store.activeAgendaId, 'company');
    assert.equal('egd-board-new' in w.projections, false, code);
    assert.deepEqual(w.log.removed, ['egd-board-new']);
    assert.deepEqual(w.log.unbound, ['v1']);
    assert.deepEqual(w.log.added, [['v1', 'egd-board-company']]);
    assert.deepEqual(w.log.selected, ['egd-board-company']);
    assert.deepEqual(w.log.notices, ['저장하지 못했습니다. 다시 시도하세요.']);
  }
});

test('a refused new Board whose Views had no Board before leaves them on the Desk', () => {
  const w = rejectionWorld();
  w.handler('new', { stored: 'prefs', error: 'BOARD_PARENT_MISSING' }, w.prior, { boardDrawOwners: { v1: null } });
  assert.deepEqual(w.log.added, []);
  assert.deepEqual(w.log.unbound, ['v1']);
});

test('a refused save of an existing Board returns its saved copy and shows it as unsaved, keeping the Views', () => {
  const w = rejectionWorld({ existing: true });
  assert.equal(w.handler('new', { stored: 'prefs', error: 'INVALID_BOARD_AGENTS' }, w.prior, {}), true);
  assert.deepEqual(w.store.agendas.new, { agenda: { id: 'new', title: 'old' } });
  assert.deepEqual(w.store.meta.new, { title: 'old' });
  assert.equal('egd-board-new' in w.projections, true);
  assert.equal(w.projections['egd-board-new'].dirty, true);
  assert.equal(w.state.agenda.dirty, true);
  assert.deepEqual(w.log.unbound, []);
  assert.deepEqual(w.log.removed, []);
  assert.deepEqual(w.log.notices, ['저장하지 못했습니다. 다시 시도하세요.']);
});

test('saves that were not refused for the Board content change nothing', () => {
  for (const result of [{ stored: 'both' }, { stored: 'prefs', offline: true }, { stored: 'prefs', conflict: true }, { stored: 'prefs', error: 'BOARD_BODY_UNREADABLE' }]) {
    const w = rejectionWorld();
    assert.equal(w.handler('new', result, w.prior, {}), false);
    assert.deepEqual(w.log, { notices: [], writes: [], removed: [], added: [], selected: [], unbound: [] });
    assert.equal('egd-board-new' in w.projections, true);
  }
});

test('with the flag off the save path keeps no prior state and the store answer is not looked at', () => {
  assert.match(source, /if \(state\.codex\?\.boardDrawUi === true\) boardDrawPending\.set\(agendaId, \{ prior: boardDrawPriorState\(store, agendaId\), options \}\);/);
  assert.match(source, /\n    void syncBoardToStore\(agendaId, snapshot, store\.meta\[agendaId\]\.title\);/);
  assert.match(source, /if \(typeof boardDrawPending !== 'undefined' && boardDrawPending\.has\(boardId\)\) \{/);
});

test('the save result of a pending drawn Board reaches the rollback once, and nothing is pending without the flag', () => {
  const calls = [];
  const pending = new Map([['b1', { prior: { p: 1 }, options: { o: 1 } }]]);
  const sync = compile(['syncBoardToStore'], 'syncBoardToStore', {
    BoardAgentAsk: { trackBoardAskLifecycleSave: async (id, run) => run(), boardAskLifecycleBusy: () => false },
    deskStoreSync: () => ({ saveBoard: async () => ({ stored: 'prefs', error: 'BOARD_DEPTH_LIMIT' }) }),
    syncBoardCanvasExport() {}, showBoardConflict() {}, loadBoardHistory() {}, document: { getElementById: () => null },
    boardDrawPending: pending, boardDrawStoreRejected: (...args) => calls.push(args),
  });
  return sync('b1', {}, 't').then(async () => {
    assert.deepEqual(calls, [['b1', { stored: 'prefs', error: 'BOARD_DEPTH_LIMIT' }, { p: 1 }, { o: 1 }]]);
    assert.equal(pending.size, 0);
    await sync('b1', {}, 't');
    assert.equal(calls.length, 1);
  });
});

test('with the flag off a pending entry is never read by the store answer (no new name is needed there)', () => {
  const calls = [];
  const sync = compile(['syncBoardToStore'], 'syncBoardToStore', {
    BoardAgentAsk: { trackBoardAskLifecycleSave: async (id, run) => run(), boardAskLifecycleBusy: () => false },
    deskStoreSync: () => ({ saveBoard: async () => ({ stored: 'prefs', error: 'BOARD_DEPTH_LIMIT' }) }),
    syncBoardCanvasExport() {}, showBoardConflict() {}, loadBoardHistory() {}, document: { getElementById: () => null },
  });
  return sync('b1', {}, 't').then(result => { assert.equal(result.error, 'BOARD_DEPTH_LIMIT'); assert.deepEqual(calls, []); });
});

// ----------------------------------------- restart restore and opening a parent
test('a drawn region is drawn from the saved body alone, so it also shows when a Desk is restored before the bridge reports the flag', () => {
  const projection = { id: 'p', boardId: 'a', title: 'A사', offset: { x: 0, y: 0 }, source: { agenda: { id: 'a', region: rect(100, 50, 600, 400) } } };
  const el = { dataset: {} };
  const draw = compile(['boardDrawnRegion'], 'boardDrawnRegion', { BoardDraw: Draw, document: { getElementById: () => el } });
  assert.deepEqual(draw(projection, []), rect(100, 50, 600, 400));
  assert.equal(el.dataset.drawn, 'true');
  assert.deepEqual(draw({ ...projection, offset: { x: 10, y: -5 } }, [rect(0, 0, 10, 10)]), rect(0, 0, 710, 445));
  assert.equal(draw({ ...projection, source: { agenda: { id: 'a' } } }, []), null);
});

test('only the direct children open with a Board, once, in list order, never a grandchild or an open Board', () => {
  const boards = [
    { id: 'a', parentBoardId: null }, { id: 'b', parentBoardId: 'a' }, { id: 'c', parentBoardId: 'b' },
    { id: 'd', parentBoardId: 'a' }, { id: 'e', parentBoardId: 'a' }, { id: 'e', parentBoardId: 'a' }, { id: 'a', parentBoardId: 'a' }, { id: 'z', parentBoardId: null },
  ];
  assert.deepEqual(Draw.directChildBoardIds(boards, 'a'), ['b', 'd', 'e']);
  assert.deepEqual(Draw.directChildBoardIds(boards, 'a', { open: ['d'] }), ['b', 'e']);
  assert.deepEqual(Draw.directChildBoardIds(boards, 'b'), ['c']);
  assert.deepEqual(Draw.directChildBoardIds(boards, 'c'), []);
  assert.deepEqual(Draw.directChildBoardIds(boards, null), []);
  assert.deepEqual(Draw.directChildBoardIds(null, 'a'), []);
});

test('a drawn Board opens inside its open parent, else at its saved place when free, else by the ordinary rule', () => {
  const region = rect(100, 100, 300, 200);
  assert.deepEqual(Draw.drawnOpenOffset({ region, parentOffset: { x: 40, y: -20 }, occupied: [rect(0, 0, 9999, 9999)] }), { x: 40, y: -20 });
  assert.deepEqual(Draw.drawnOpenOffset({ region, occupied: [rect(500, 500, 10, 10)] }), { x: 0, y: 0 });
  assert.deepEqual(Draw.drawnOpenOffset({ region, occupied: [] }), { x: 0, y: 0 });
  assert.equal(Draw.drawnOpenOffset({ region, occupied: [rect(350, 250, 100, 100)] }), null);
  assert.deepEqual(Draw.drawnOpenOffset({ region, occupied: [rect(400, 100, 50, 50)] }), { x: 0, y: 0 }, 'touching is not overlapping');
  assert.equal(Draw.drawnOpenOffset({ region: null }), null);
  assert.equal(Draw.drawnOpenOffset({}), null);
});

test('opening a Board opens its direct children, skipping Boards already open (the caller gates it by the flag)', () => {
  const run = codex => {
    const opened = [], selected = [];
    const store = { agendas: { b: { agenda: { id: 'b' } }, c: { agenda: { id: 'c' } }, d: { agenda: { id: 'd' } } } };
    const fn = compile(['boardDrawOpenChildren'], 'boardDrawOpenChildren', {
      BoardDraw: Draw, state: { codex, boards: { projections: { x: { boardId: 'a' }, y: { boardId: 'd' } } } }, boardDrawListCache: { at: 5 },
      coerceAgendaStore: () => store, boardDrawBoardList: () => [{ id: 'b', parentBoardId: 'a' }, { id: 'c', parentBoardId: 'b' }, { id: 'd', parentBoardId: 'a' }],
      openBoardSnapshot: (snap, o) => opened.push([snap.agenda.id, o]), selectBoardProjection: id => selected.push(id),
    });
    fn({ id: 'x', boardId: 'a' });
    return { opened, selected };
  };
  assert.deepEqual(run({ boardDrawUi: true }), { opened: [['b', { focus: false, boardDrawChild: true }]], selected: ['x'] });
}); 

// ------------------------------------------------ path after a restart
test('merged Board lists take the first title and the first parent found in any source', () => {
  const merged = Draw.mergeBoardLists(
    [{ id: 'b', title: '전산', parentBoardId: null }],
    [{ id: 'a', title: 'A사', parentBoardId: null }, { id: 'b', title: '옛이름', parentBoardId: 'a' }],
    [{ id: 'a', title: '다른', parentBoardId: 'zzz' }, null, { title: 'no id' }],
  );
  assert.deepEqual(merged, [{ id: 'b', title: '전산', parentBoardId: 'a' }, { id: 'a', title: 'A사', parentBoardId: 'zzz' }].map(b => b.id === 'a' ? { ...b, parentBoardId: 'zzz' } : b));
  assert.deepEqual(Draw.mergeBoardLists(), []);
  assert.deepEqual(Draw.mergeBoardLists(null, [{ id: 'x', title: ' ' }]), [{ id: 'x', title: null, parentBoardId: null }]);
});

test('a restored child names its path even when its saved body lacks the parent and the saved list lacks the parent Board', () => {
  const make = (codex, projections, store) => compile(['viewportBoardLabel', 'boardDrawPathLabel', 'boardDrawBoardList'], 'viewportBoardLabel', {
    state: { codex, boards: { projections } }, BoardDraw: Draw, BoardLifecycle: { isBoardTrashed: () => false },
    coerceAgendaStore: () => store, boardDrawListCache: { at: 0, boards: [] }, viewportBoardResolution: () => ({ primaryId: 'p2', visibleIds: ['p1', 'p2'], extraCount: 1 }),
  });
  const restored = {
    p1: { id: 'p1', boardId: 'a', title: 'A사', source: { agenda: { id: 'a' } }, members: [] },
    p2: { id: 'p2', boardId: 'b', title: '전산', source: { agenda: { id: 'b' } }, members: [] },
  };
  // parent id known only from this PC's list, title from the open Board
  const fromList = make({ boardDrawUi: true }, restored, { agendas: { b: { agenda: { id: 'b', parentBoardId: 'a' } } }, meta: {} })();
  assert.equal(fromList.text, 'A사 › 전산 · +1');
  // parent id on the open Board's body, parent absent from the saved list
  const withSource = structuredClone(restored); withSource.p2.source.agenda.parentBoardId = 'a';
  assert.equal(make({ boardDrawUi: true }, withSource, { agendas: {}, meta: {} })().text, 'A사 › 전산 · +1');
  // flag off or unknown: today's text
  assert.equal(make({}, withSource, { agendas: {}, meta: {} })().text, '전산 · +1');
  assert.equal(make(undefined, withSource, { agendas: {}, meta: {} })().text, '전산 · +1');
});

test('a flag that arrives late asks the top bar to be worked out again, once; a flag already known or off does not', () => {
  const run = (codex, capabilities) => {
    const timers = [];
    const field = compile(['bridgeBoardDrawField'], 'bridgeBoardDrawField', { state: { codex }, window: { setTimeout: fn => timers.push(fn) }, syncViewportBoardName: () => timers.push('synced') });
    const out = field({ capabilities });
    timers.filter(t => typeof t === 'function').forEach(t => t());
    return { out, timers: timers.length };
  };
  assert.deepEqual(run({}, { boardDraw: true }), { out: { boardDrawUi: true }, timers: 2 });
  assert.deepEqual(run({ boardDrawUi: true }, { boardDraw: true }), { out: { boardDrawUi: true }, timers: 0 });
  assert.deepEqual(run({}, {}), { out: { boardDrawUi: false }, timers: 0 });
  assert.deepEqual(run({}, undefined), { out: { boardDrawUi: false }, timers: 0 });
});

// ---------------------------------------------------------------- L68: dragging a parent Board moves what is inside it
test('boardMovePlan: the Board, its open children and grandchildren move together; closed and unrelated ones stay', () => {
  const boards = [{ id: 'A', parentBoardId: null }, { id: 'B', parentBoardId: 'A' }, { id: 'C', parentBoardId: 'B' }, { id: 'D', parentBoardId: 'A' }, { id: 'X', parentBoardId: null }, { id: 'Y', parentBoardId: 'X' }];
  const open = [
    { boardId: 'A', region: rect(0, 0, 800, 600), members: [{ id: 'a1', rect: rect(10, 10, 100, 80) }] },
    { boardId: 'B', region: rect(20, 120, 400, 300), members: [{ id: 'b1', rect: rect(30, 150, 100, 80) }, { id: 'b2', rect: rect(150, 150, 100, 80) }] },
    { boardId: 'C', region: rect(40, 200, 200, 150), members: [] },
    { boardId: 'X', region: rect(2000, 0, 300, 300), members: [{ id: 'x1', rect: rect(2010, 10, 100, 80) }] },
    { boardId: 'Y', region: rect(2020, 100, 100, 100), members: [{ id: 'y1', rect: rect(2030, 110, 50, 50) }] },
  ]; // D is closed
  const plan = Draw.boardMovePlan({ boards, open, rootBoardId: 'A', dx: 30.4, dy: -20.6 });
  assert.deepEqual(plan.boardIds, ['A', 'B', 'C']);
  assert.deepEqual([plan.dx, plan.dy], [30, -21]);
  assert.deepEqual(plan.boards.map(b => b.region), [rect(30, -21, 800, 600), rect(50, 99, 400, 300), rect(70, 179, 200, 150)], 'an empty Board (C) still moves its region');
  assert.deepEqual(plan.boards.flatMap(b => b.members), [{ id: 'a1', x: 40, y: -11 }, { id: 'b1', x: 60, y: 129 }, { id: 'b2', x: 180, y: 129 }]);
  assert.ok(!plan.boardIds.includes('X') && !plan.boardIds.includes('Y') && !plan.boardIds.includes('D'));
});

test('boardMovePlan: an open grandchild moves although the child between is closed; a child drag leaves the parent; a loop ends', () => {
  const boards = [{ id: 'A' }, { id: 'B', parentBoardId: 'A' }, { id: 'C', parentBoardId: 'B' }];
  const open = [{ boardId: 'A', region: null, members: [] }, { boardId: 'C', region: rect(5, 5, 50, 50), members: [] }];
  assert.deepEqual(Draw.boardMovePlan({ boards, open, rootBoardId: 'A', dx: 10, dy: 0 }).boardIds, ['A', 'C']);
  assert.deepEqual(Draw.boardMovePlan({ boards, open, rootBoardId: 'C', dx: 10, dy: 0 }).boardIds, ['C']);
  const loop = [{ id: 'P', parentBoardId: 'Q' }, { id: 'Q', parentBoardId: 'P' }, { id: 'R', parentBoardId: 'Q' }];
  const plan = Draw.boardMovePlan({ boards: loop, rootBoardId: 'Z', dx: 1, dy: 1, open: [{ boardId: 'R', members: [] }] });
  assert.equal(plan, null);
  assert.deepEqual(Draw.boardMovePlan({ boards: loop, rootBoardId: 'R', dx: 1, dy: 1, open: [{ boardId: 'R', region: null, members: [] }, { boardId: 'P', members: [] }] }).boardIds, ['R']);
  assert.equal(Draw.boardMovePlan({ boards, open, rootBoardId: 'A', dx: NaN, dy: 0 }), null);
});

test('boardMovePlan: a card is moved once, and a Board without a region keeps null', () => {
  const plan = Draw.boardMovePlan({ boards: [{ id: 'B', parentBoardId: 'A' }], rootBoardId: 'A', dx: 5, dy: 5,
    open: [{ boardId: 'A', members: [{ id: 'k', rect: rect(0, 0, 10, 10) }] }, { boardId: 'B', members: [{ id: 'k', rect: rect(0, 0, 10, 10) }] }] });
  assert.deepEqual(plan.boards.map(b => b.members.length), [1, 0]);
  assert.deepEqual(plan.boards.map(b => b.region), [null, null]);
});

test('surface: title drag of a Board moves descendants only with the flag on (off = no change)', () => {
  const begin = decl('boardMoveBegin');
  assert.match(begin, /state\.codex\?\.boardDrawUi !== true \|\|/, 'flag off: the press does nothing');
  const apply = decl('boardMoveApply');
  assert.match(apply, /boardMovePlan/);
  assert.match(apply, /agenda\.region = entry\.region/, 'the drawn region value moves too');
  assert.match(decl('boardMoveEnd'), /markAgendaDirty\('board-move'/, 'saved as unsaved like any Board change');
  // Off: nothing ever starts a drag, so the other handlers see nothing new.
  let started = null;
  const run = compile(['boardMoveBegin'], 'boardMoveBegin', { state: { codex: { boardDrawUi: false }, boards: { projections: {} } }, boardMoveProjections: () => { started = true; return null; }, viewportToCanvasPoint: () => ({ x: 0, y: 0 }) });
  run({ button: 0, target: { closest: () => ({ dataset: { projectionId: 'p' } }) } });
  assert.equal(started, null);
});

test('round j review of round i: a drawn region stands its head above the drawn edge at near zoom; a late boardAgents flag draws the Agents once more', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const rule = css.match(/#egd-canvas-layer:not\(\[data-egd-board-label="far"\]\) \.egd-board-region\[data-drawn="true"\] \.egd-board-region-head \{[^}]*\}/)?.[0] || ''
  assert.match(rule, /bottom: 100%/); assert.match(rule, /top: auto/); assert.match(rule, /z-index: 2147480000/)
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const at = src.indexOf('function bridgeBoardAgentsField(bridgeState) {')
  const fnSrc = src.slice(at, src.indexOf('\n  }\n', at) + 4)
  const run = (codex, capabilities) => {
    const timers = []; let synced = 0
    const field = new Function('state', 'window', 'BoardAgents', 'syncAllBoardRegionMarks', `${fnSrc}; return bridgeBoardAgentsField;`)(
      { codex }, { setTimeout: fn => timers.push(fn) }, { boardAgentsEnabled: b => b?.capabilities?.boardAgents === true }, () => { synced++ })
    const out = field({ capabilities }); timers.forEach(fn => fn())
    return { out, synced }
  }
  assert.deepEqual(run({}, { boardAgents: true }), { out: { boardAgentsUi: true }, synced: 1 })
  assert.deepEqual(run({ boardAgentsUi: true }, { boardAgents: true }), { out: { boardAgentsUi: true }, synced: 0 })
  assert.deepEqual(run({}, {}), { out: { boardAgentsUi: false }, synced: 0 })
})

// Ordinary Board saves: run the real local write boundary and resolve store requests in either order.
function boardSaveWorld() {
  const snapshot = (id, title) => ({ agenda: { id, title }, savedAt: 10, cards: [] });
  const projections = {}, pending = new Map(), requests = [], conflicts = [], notices = [];
  let store = { activeAgendaId: 'a', agendas: {}, meta: {} }, writable = true;
  for (const id of ['a', 'b']) {
    store.agendas[id] = snapshot(id, `${id}0`);
    store.meta[id] = { title: `${id}0` };
    projections[id] = { id, boardId: id, members: [], dirty: false };
  }
  const state = { codex: { boardDrawUi: true }, boards: { activeProjectionId: 'a', projections },
    agenda: { activeAgendaId: 'a', dirty: false }, boardSelectionRevision: 0 };
  const select = id => {
    if (state.boards.activeProjectionId !== id) state.boardSelectionRevision++;
    state.boards.activeProjectionId = state.agenda.activeAgendaId = id;
    state.agenda.dirty = projections[id].dirty;
  };
  const env = {
    state, boardDrawPending: pending, BoardDraw: Draw, cloneJson: structuredClone,
    serializeAgendaSnapshot: o => snapshot(o.projectionId, o.title), safeLocalBoardSnapshot: s => s,
    coerceAgendaStore: () => structuredClone(store), writeAgendaStoreAndSync(next) {
      if (!writable) return false;
      store = structuredClone(next);
      state.agenda.activeAgendaId = store.activeAgendaId;
      return true;
    },
    BoardAgentAsk: { trackBoardAskLifecycleSave: (_id, run) => run(), boardAskLifecycleBusy: () => false },
    deskStoreSync: () => ({ saveBoard: (id, body) => new Promise(resolve => requests.push({ id, body, resolve })) }),
    selectBoardProjection: select, syncViewportAgendaRail() {}, scheduleDeskSessionSave() {}, refreshBoardRegion() {},
    syncBoardCanvasExport() {}, showBoardConflict: c => conflicts.push(c), boardNotice: m => notices.push(m),
    document: { getElementById: () => null },
  };
  const save = compile(['saveCurrentAgendaState', 'followBoardRename', 'boardDrawPriorState', 'syncBoardToStore', 'boardDrawStoreRejected'],
    'saveCurrentAgendaState', env);
  return { state, pending, requests, projections, conflicts, notices, select, store: () => store,
    save(id, title, ok = true) { writable = ok; try { return save({ projectionId: id, title }); } finally { writable = true; } },
    async reply(i, result) { requests[i].resolve(result); await Promise.resolve(); },
  };
}

const refusedSave = { stored: 'prefs', error: 'BOARD_DEPTH_LIMIT' };
const acceptedSave = { stored: 'both', revision: 2 };

test('a failed local write starts no store request and cannot displace an earlier pending save', async () => {
  const w = boardSaveWorld();
  assert.equal(w.save('a', 'a1', false), null);
  assert.equal(w.requests.length, 0);
  assert.equal(w.pending.size, 0);
  w.save('a', 'a1');
  const first = w.pending.get('a');
  assert.equal(w.save('a', 'a2', false), null);
  assert.equal(w.pending.get('a'), first);
  assert.equal(w.requests.length, 1);
  await w.reply(0, refusedSave);
  assert.equal(w.store().meta.a.title, 'a0');
  assert.equal(w.pending.size, 0);
});

for (const first of [refusedSave, acceptedSave]) {
  test(`an earlier ${first.stored} reply cannot settle the newer save or consume its prior`, async () => {
    const w = boardSaveWorld();
    w.save('a', 'a1'); w.save('a', 'a2');
    const second = w.pending.get('a');
    await w.reply(0, first);
    assert.equal(w.store().agendas.a.agenda.title, 'a2');
    assert.equal(w.pending.get('a'), second);
    assert.equal(w.notices.length, 0);
    await w.reply(1, first === refusedSave ? acceptedSave : refusedSave);
    assert.equal(w.store().meta.a.title, first === refusedSave ? 'a2' : 'a1');
    assert.equal(w.pending.size, 0);
  });
}

for (const order of [[0, 1], [1, 0]]) {
  test(`two refused saves restore the last unrefused copy in order ${order}`, async () => {
    const w = boardSaveWorld();
    w.save('a', 'a1'); w.save('a', 'a2');
    for (const i of order) await w.reply(i, refusedSave);
    assert.equal(w.store().meta.a.title, 'a0');
    assert.equal(w.store().agendas.a.agenda.title, 'a0');
    assert.equal(w.pending.size, 0);
  });
}

for (const saveB of [false, true]) {
  test(`a delayed refusal leaves a later ${saveB ? 'save' : 'selection'} on another Board intact`, async () => {
    const w = boardSaveWorld();
    w.save('a', 'a1');
    if (saveB) w.save('b', 'b1'); else w.select('b');
    await w.reply(0, refusedSave);
    assert.equal(w.store().meta.a.title, 'a0');
    assert.equal(w.projections.a.dirty, true);
    assert.equal(w.state.agenda.dirty, false);
    assert.equal(w.state.boards.activeProjectionId, 'b');
    assert.equal(w.state.agenda.activeAgendaId, 'b');
    assert.equal(w.store().meta.b.title, saveB ? 'b1' : 'b0');
    if (saveB) await w.reply(1, acceptedSave);
    assert.equal(w.pending.size, 0);
  });
}

test('offline, conflict, denied access and absent ACK keep the local copy; retry can still be refused', async () => {
  for (const result of [{ stored: 'prefs', offline: true }, { stored: 'prefs', conflict: true, headRevision: 9 },
    { stored: 'prefs', error: 'FORBIDDEN' }, { stored: 'local' }, {}, null, undefined]) {
    const w = boardSaveWorld();
    w.save('a', 'a1'); await w.reply(0, result);
    assert.equal(w.store().meta.a.title, 'a1');
    assert.equal(w.conflicts.length, result?.conflict ? 1 : 0);
    assert.equal(w.notices.length, 0);
    assert.equal(w.pending.size, 0);
    w.save('a', 'a2'); await w.reply(1, refusedSave);
    assert.equal(w.store().meta.a.title, 'a1');
    assert.equal(w.notices.length, 1);
  }
});

test('a refusal cannot replace the current selection with the last saved Board or bring back a closed one', async () => {
  const w = boardSaveWorld();
  w.projections.c = { id: 'c', boardId: 'c', members: [], dirty: false };
  w.store().agendas.c = { agenda: { id: 'c', title: 'c0' } };
  w.save('a', 'a1'); w.save('b', 'b1'); w.select('c');
  await w.reply(0, refusedSave); await w.reply(1, acceptedSave);
  assert.equal(w.state.agenda.activeAgendaId, 'c');
  assert.equal(w.state.boards.activeProjectionId, 'c');
  assert.equal(w.store().meta.b.title, 'b1');

  const closed = boardSaveWorld();
  delete closed.store().agendas.a; delete closed.store().meta.a;
  closed.select('b'); closed.store().activeAgendaId = 'b';
  closed.save('a', 'a1');
  delete closed.projections.a;
  closed.state.boards.activeProjectionId = null;
  closed.state.agenda.activeAgendaId = 'agenda-default';
  await closed.reply(0, refusedSave);
  assert.equal(closed.state.boards.activeProjectionId, null);
  assert.equal(closed.state.agenda.activeAgendaId, 'agenda-default');
});
