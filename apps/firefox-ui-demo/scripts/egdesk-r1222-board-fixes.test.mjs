import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function compile(name, env) {
  const start = source.indexOf(`  function ${name}(`);
  const end = source.indexOf('\n  }', start);
  return Function(...Object.keys(env), `${source.slice(start, end + 4)}; return ${name}`)(...Object.values(env));
}
function fixture() {
  const original = { agenda: { id: 'a', title: 'Alpha' }, savedAt: 1, cards: [], shapes: [] };
  const store = { agendas: { a: original }, meta: { a: {} }, activeAgendaId: 'a' };
  const state = { agenda: { activeAgendaId: 'a' }, boards: { projections: {} } };
  const env = {
    state, cloneJson: structuredClone, coerceAgendaStore: () => store, newAgendaId: () => 'copy',
    serializeAgendaSnapshot: () => null, normalizeAgendaTitle: (_, fallback) => fallback,
    writeAgendaStoreAndSync: next => Boolean(Object.assign(store, next)), restoreAgendaSnapshot() {},
    scheduleDeskSessionSave() {}, syncViewportAgendaRail() {}, boardNotice() {}, syncBoardToStore() {},
    safeLocalBoardSnapshot: x => x, BoardLifecycle: { isBoardArchived: () => false, isBoardTrashed: meta => !!meta?.trashedAt },
  };
  return { env, store, original };
}

test('duplicate a stored current board without a projection, keeping the original intact', () => {
  const { env, store, original } = fixture();
  assert.equal(compile('duplicateAgenda', env)('a'), 'copy');
  assert.equal(store.agendas.copy.agenda.title, 'Alpha 사본');
  assert.notEqual(store.agendas.copy.cards, original.cards);
  assert.equal(original.agenda.id, 'a');
});

test('duplicate uses the current unsaved board rather than the older saved version', () => {
  const { env, store, original } = fixture();
  env.serializeAgendaSnapshot = () => ({ ...original, cards: [{ id: 'fresh' }] });
  compile('duplicateAgenda', env)('a');
  assert.deepEqual(store.agendas.copy.cards, [{ id: 'fresh' }]);
});

test('save the current empty board without capturing unrelated desk cards', () => {
  const { env, store, original } = fixture();
  const saved = compile('saveCurrentAgendaState', env)();
  assert.equal(saved.agenda.id, 'a');
  assert.ok(saved.savedAt > original.savedAt);
  assert.deepEqual(store.agendas.a.cards, []);
});

test('a Board that could not be written is said so once, and the Board stays unsaved', () => {
  const { env, store, original } = fixture(), said = [];
  const save = compile('saveCurrentAgendaState', { ...env, writeAgendaStoreAndSync: () => false, boardNotice: text => said.push(text) });
  assert.equal(save(), null);
  assert.deepEqual([said.length, said[0].startsWith('보드를 저장하지 못했습니다.')], [1, true]);
  assert.equal(store.agendas.a, original);
});

test('a missing explicit target, closed board or nonempty unmounted board cannot be overwritten', () => {
  const { env, store, original } = fixture();
  const save = compile('saveCurrentAgendaState', env);
  assert.equal(save({ projectionId: 'missing' }), null);
  store.meta.a.closedAt = 5;
  assert.equal(save(), null);
  delete store.meta.a.closedAt;
  original.cards.push({ id: 'keep' });
  assert.equal(save(), null);
  assert.equal(store.agendas.a, original);
});

test('wheel over a floating panel stays there; ordinary canvas still pans', () => {
  const start = source.indexOf('    const shouldAllowHudScroll =');
  class Element {
    constructor(selector) { this.selector = selector; }
    closest(query) { return query.split(',').map(s => s.trim()).includes(this.selector) ? this : null; }
  }
  const allow = Function('Element', 'getComputedStyle', `${source.slice(start, source.indexOf('    const wheelSession =', start))};return shouldAllowHudScroll`)(Element, node => ({ zIndex: node.layer }));
  for (const panel of ['#egd-agenda-switcher', '.egd-board-menu', '#egd-joint-panel', '.egd-store-panel', '.egd-browser-menu', '#egd-rail-search-results', '#egd-resource-detail', '#egd-desk-minimap', '#egd-dock-menu', '#egd-proc-panel', '#egd-board-agent-ask-dialog']) {
    assert.equal(allow(new Element(panel)), true, panel);
  }
  for (const desk of ['#egd-canvas-layer', '.egd-board-region', '.egd-memo-card']) assert.equal(allow(new Element(desk)), false);
  // The list of a file card is a panel only while it lies over the words. In a place of its own the wheel moves the Desk, as over the rest of the card.
  const list = new Element('[data-folds]');
  assert.equal(allow(Object.assign(list, { layer: '1' })), true);
  assert.equal(allow(Object.assign(list, { layer: 'auto' })), false);
});

import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
function reopen(occupied, offset, focus = false, pan = { x: 100, y: 120 }, moves = [], raised = []) {
  const { env, store, original } = fixture();
  original.cards = [{ id: 'm', type: 'memo', geometry: { x: 35, y: 80, width: 225, height: 125 } }];
  env.ensureAgendaMeta = compile('ensureAgendaMeta', env);
  compile('markAgendaClosed', env)('a', null, offset);
  const disk = JSON.stringify(store);
  const next = { ...env, coerceAgendaStore: () => JSON.parse(disk), SurfaceState,
    cardSeq: 0, document: { getElementById: () => null, querySelectorAll: () => occupied },
    persistentEntityGeometry: rect => rect, safeViewportWorldRect: () => ({ left: 0, top: 0, right: 1400, bottom: 900 }),
    closeAgendaSwitcher() {}, mountBoardMember() {}, restoreBoardGroups() {}, syncRestoredMemoReferences() {},
    refreshBoardRegion() {}, selectBoardProjection() {}, raiseBoardViews: views => raised.push(views),
  };
  next.refreshBoardRegion = p => ({ x: p.offset.x + 10, y: p.offset.y + 20, width: 300, height: 210 });
  next.safeViewportRect = next.safeViewportWorldRect;
  Object.assign(next.state, { panTarget: pan, zoomTarget: 1, setCanvasPanTarget: pos => moves.push(pos) });
  next.openBoardSnapshot = compile('openBoardSnapshot', next);
  return compile('switchAgenda', next)('a', { focus }).offset;
}

test('ordinary close survives a fresh load without changing world coordinates', () => {
  for (const offset of [{ x: 0, y: 0 }, { x: 31, y: -17 }]) assert.deepEqual(reopen([], offset), offset);
});

test('a new occupant stays put and a closed board returns above it', () => {
  const other = Object.freeze({ x: 50, y: 100, width: 300, height: 155 });
  assert.deepEqual(reopen([other], { x: 0, y: 0 }), { x: 0, y: 0 });
});

test('existing overlap survives close and restart with a nonzero offset', () => {
  const overlap = { x: 200, y: 100, width: 300, height: 155 };
  const prior = { x: 90, y: -25 };
  assert.deepEqual(reopen([overlap], prior), prior);
});

test('only manual reopen reveals a distant board; visible boards keep the camera', () => {
  const far = { x: -2000, y: -3000 };
  const near = { x: 120, y: 100 };
  const offset = { x: 0, y: 0 };
  const moves = [];
  reopen([], offset, false, far, moves);
  assert.deepEqual(moves, []);
  reopen([], offset, true, far, moves);
  assert.deepEqual(moves.pop(), { x: -10, y: -20 });
  reopen([], offset, true, near, moves);
  assert.deepEqual(moves.pop(), near);
});

test('a Board opened again by hand comes to the front, and hides no card that was put down in its place meanwhile', () => {
  const raised = [];
  reopen([], { x: 0, y: 0 }, false, undefined, [], raised);
  assert.equal(raised.length, 0);
  reopen([], { x: 0, y: 0 }, true, undefined, [], raised);
  assert.equal(raised.length, 1);
  const card = (id, x, y, width, height, z) => ({ id, offsetWidth: width, offsetHeight: height, style: { zIndex: `${z}` }, rect: Object.freeze({ x, y, width, height, zIndex: z }) });
  const order = (members, loose, inside = []) => {
    let top = 50;
    const env = { SurfaceState, persistentEntityGeometry: one => one.rect, raiseCardZ: () => ++top, state: { entityFrames: { getFrame: () => ({ cardIds: inside.map(one => one.id) }) } },
      document: { querySelectorAll: () => loose, getElementById: id => inside.find(one => one.id === id) } };
    for (const name of ['cardsInFoldedGroup', 'raiseInOrder']) env[name] = compile(name, env);
    compile('raiseBoardViews', env)([...members]);
    return [...members, ...loose, ...inside].sort((a, b) => a.style.zIndex - b.style.zIndex).map(one => one.id);
  };
  const page = () => card('page', 115, 117, 477, 326, 3), table = () => card('table', 662, 117, 461, 288, 4);
  assert.deepEqual(order([page(), table()], [card('today', 202, 180, 290, 182, 9)]), ['page', 'table', 'today']);
  assert.deepEqual(order([page(), table()], [card('peeks out', 202, 280, 290, 190, 9)]), ['peeks out', 'page', 'table'], 'what a hand can still take hold of stays where it was in the pile');
  assert.deepEqual(order([page(), table()], [card('over both', 300, 130, 700, 200, 9)]), ['over both', 'page', 'table'], 'the ground between the two shows it');
  assert.deepEqual(order([page(), card('note', 220, 190, 240, 160, 5)], [card('today', 202, 180, 290, 182, 9)]), ['page', 'today', 'note'], 'both can be read');
  assert.equal(SurfaceState.isBuried({ x: 0, y: 0, width: 200, height: 100 }, [{ x: -5, y: -5, width: 120, height: 120 }, { x: 100, y: -5, width: 120, height: 120 }]), true, 'two cards together');
  // A folded group is one thing in the pile: its cards go up with it, so it opens where it lies.
  const strip = (x, y, z) => ({ ...card('strip', x, y, 240, 84, z), dataset: { frameId: 'g' }, classList: { contains: name => name === 'egd-entity-frame' } });
  const inside = (id, z, more = {}) => ({ id, style: { zIndex: `${z}` }, dataset: { egdEntityFrameHidden: 'true', ...more } });
  assert.deepEqual(order([page(), table()], [strip(160, 200, 9)], [inside('one', 7), inside('two', 9)]), ['page', 'table', 'one', 'two', 'strip']);
  assert.deepEqual(order([page()], [strip(180, 85, 9)], [inside('one', 7), inside('two', 9)]), ['page', 'one', 'two', 'strip'], 'half of its one line is no use');
  assert.deepEqual(order([page()], [strip(620, 200, 9)], [inside('one', 7), inside('two', 9)]), ['one', 'strip', 'two', 'page'], 'nothing of the Board lies on it');
  assert.deepEqual(order([page()], [strip(160, 200, 9)], [inside('one', 7, { projectionId: 'other' })]), ['one', 'strip', 'page'], 'the group of another Board comes back with that Board');
});

for (const mode of ['agendaListEntries', 'perfBoardScaleAgendaEntries']) {
  test(`${mode} reports changes to inactive boards without marking the active one dirty`, () => {
    const { env, store } = fixture();
    store.agendas.b = { agenda: { id: 'b', title: 'Beta' }, cards: [] };
    env.state.boards.projections.p = { boardId: 'b', dirty: true, members: [{ viewId: 'one' }] };
    Object.assign(env, { document: { querySelectorAll: () => [] }, currentViewportAgendaLabel: () => 'Alpha',
      agendaEntryMatchesFilter: () => true, agendaEntryMatchesQuery: () => true, agendaCardCountForSnapshot: s => s.cards.length });
    env.state.agenda.dirty = false;
    const list = compile(mode, env);
    const [active, other] = list({}, store);
    assert.equal(active.dirty, false);
    assert.equal(other.dirty, true);
    assert.equal(other.count, 1);
    env.state.boards.projections.p.dirty = false;
    assert.equal(list({}, store)[1].dirty, false);
  });
}

import { planLegacyTitleRowRelocations } from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

test('a visible original title row keeps its board menu when the floating chrome is hidden', () => {
  const node = (cls, ...children) => ({ classList: { contains: name => name === cls }, children });
  const button = node('egd-desk-window-board-menu');
  const row = node('egd-desk-window-titlebar', button);
  const card = node('egd-canvas-card', node('egd-card-header', row));
  assert.equal(planLegacyTitleRowRelocations(card)[0].node, button);
  card.ownerDocument = { documentElement: { getAttribute: key => key === 'data-egd-edge-context-bar' ? '1' : null } };
  assert.deepEqual(planLegacyTitleRowRelocations(card), []);
});

test('opening the board conversation shows the chat surface and selects the requested board', () => {
  const { env } = fixture();
  const calls = [];
  env.state.boards.projections.p = { boardId: 'a', title: 'Alpha' };
  env.state.codex = { boardThreadBindUi: true };
  env.state.codexBridge = { openBoardThreadFor: (...args) => calls.push(args) };
  const menu = compile('toggleBoardRegionMenu', {
    ...env, boardRegionMenu: null, closeBoardRegionMenu() {}, boardVersionHistoryReady: () => false,
    BoardThread: { BOARD_BIND_TEXT: {} }, boardProjectMenuItems: () => [], portableExportReady: () => false,
    boardAgentAskSupported: false, reviewHandoffReady: () => false, resolveFloatingMenuPlacement: () => ({}),
    el: (_, props, ...items) => ({ ...props, dataset: props.data, items, focus() {}, addEventListener() {} }),
    document: { documentElement: { appendChild() {} } }, window: { addEventListener() {} },
    openChatForAgentChip: () => calls.push('visible'),
  })('p', { isConnected: true, getBoundingClientRect() {}, setAttribute() {} });
  menu.items.find(item => item.dataset.testid === 'board-thread-open').onclick({ stopPropagation() {} });
  assert.deepEqual(calls, ['visible', ['a', 'Alpha']]);
});
