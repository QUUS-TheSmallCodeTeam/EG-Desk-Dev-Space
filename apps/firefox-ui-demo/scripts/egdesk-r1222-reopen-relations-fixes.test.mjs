// The real close path (closeCanvasCard), history steps and stores run here; only the DOM and the card factory are small stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { createEntityFrameStore } from '../overlay/resources/EGDeskEntityFrames.sys.mjs';

const source = readFileSync(process.env.EGD_REOPEN_SOURCE || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(first, last) {
  const i = source.indexOf(first), j = source.indexOf(last, i);
  assert.ok(i >= 0 && j > i, first);
  return source.slice(i, j);
}
const NOTICE = '되돌릴 배치가 그 뒤에 바뀌어서 건너뛰었습니다.';

function desk() {
  const cards = new Map(), handlers = {}, notices = [], frames = [], timers = [];
  let selected = [], refuse = null;
  const layer = { id: 'egd-canvas-layer', insertBefore() {} };
  const dock = { id: 'egd-dock', appendChild() {} };
  const document = { documentElement: {}, body: {}, activeElement: null,
    getElementById: id => (id === dock.id ? dock : cards.get(id) || null),
    querySelector: q => [...cards.values()].find(card => q === `.egd-${card.type}-card`) || null,
    querySelectorAll: q => (q.includes('selected') ? selected : [...cards.values()]) };
  const window = { addEventListener: (key, fn) => { handlers[key] = fn; }, requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {} };
  class MutationObserver { observe() {} disconnect() {} }
  const rectOf = card => (card?.isConnected ? { ...card.geometry } : null);
  const raw = CanvasConnectors.createCanvasConnectorStore();
  const frameStore = createEntityFrameStore({ getCardRect: id => rectOf(cards.get(id)) });
  const state = { codex: {}, agenda: {}, surface: {}, boards: { projections: {} }, canvasGroups: [], canvasLayoutHistory: CanvasLayout.createLayoutHistory(),
    groupableCanvasIds: () => [...cards.keys()],
    canvasConnectors: { list: raw.listConnectors, add: raw.addConnector, remove: raw.removeConnector, update: raw.updateConnector, syncAll() {},
      removeForTarget: raw.removeConnectorsForTarget },
    entityFrames: { getFrame: frameStore.getFrame, getFrameForCard: frameStore.getFrameForCard, unbindCard: id => frameStore.unbindCardFromFrame(null, id),
      restoreFrame: spec => frameStore.promoteSubjectToFrame({ skipLeftNudge: true, ...spec }), syncAll() {} } };
  function open(record) {
    if (refuse === record.id) throw new Error('refused');
    const card = { id: record.id, type: record.type || 'memo', geometry: { ...record.geometry }, text: record.text, isConnected: true, dataset: {}, style: {},
      parentElement: layer, classList: { contains: name => name === 'egd-canvas-card' }, contains: () => false,
      remove() { this.isConnected = false; if (cards.get(this.id) === this) cards.delete(this.id); } };
    cards.set(card.id, card);
    return card;
  }
  const deps = { state, document, window, layer, MutationObserver, CanvasLayout, CanvasConnectors, history: state.canvasLayoutHistory, cloneJson: structuredClone,
    boardNotice: text => notices.push(text), console: { warn() {} }, TAG: '', viewport: {}, placementMenu: null, placementDialog: null,
    serializeCardState: ({ id, type, geometry, text }) => ({ id, type, geometry: { ...geometry }, text }), restoreCardFromState: open,
    spawnVisualWidgetCard: ({ id, geometry }) => open({ id, type: 'widget', geometry }),
    persistentEntityGeometry: card => card.geometry, applyPersistentEntityGeometry: (card, next) => Object.assign(card.geometry, next), rectOf,
    safeViewportWorldRect: () => ({ left: -9999, right: 9999, top: -9999, bottom: 9999 }), memoCards: () => [], markAgendaDirty() {}, scheduleDeskSessionSave() {},
    refreshDeskMinimap() {}, isCardFullscreen: () => false, unregisterSourceRefCard() {}, setActiveEntity() {}, syncOntologyPresentationState() {},
    groupableCards: () => [...cards.values()], liveCards: () => [...cards.values()], arrangeUI: null, isDeskCanvasCard: card => !!card?.isConnected,
    el: () => ({ dataset: {}, style: {}, isConnected: true, remove() {} }) };
  const api = new Function(...Object.keys(deps), `
    ${section('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
    ${section('  function closeCanvasCard(card, cleanup) {', '  // CU-05: Ctrl+Alt+Shift+.')}
    ${section('    const frames = new Map();\n    let frameRaf = 0;', '    // Members move through many paths')}
    ${section('    const applyHistoryStep =', '    window.addEventListener(\'keydown\'')}
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    return { closeCanvasCard, reopenNewest, renderGroupFrames };
  `)(...Object.values(deps));
  const settle = () => { api.renderGroupFrames(); while (frames.length) frames.shift()(); };
  return { state, cards, notices, history: state.canvasLayoutHistory, api, open, settle,
    add: (id, x, type = 'memo') => open({ id, type, text: id, geometry: { x, y: 0, width: 100, height: 80 } }),
    link: (id, from, to, kind = 'card') => assert.ok(state.canvasConnectors.add({ id, from: { kind: 'card', id: from, side: 'right' }, to: { kind, id: to }, label: id }).ok),
    group: (id, ...viewIds) => { state.canvasGroups = CanvasLayout.normalizeCanvasGroups([...state.canvasGroups, { id, viewIds }]); },
    frame: (id, ...cardIds) => frameStore.promoteSubjectToFrame({ frameId: id, subjectId: id, label: id, cardIds }), removeFrame: id => frameStore.removeFrame(id),
    move(id, x) { const card = cards.get(id), before = rectOf(card); card.geometry.x = x; state.canvasLayoutHistory.record({ label: 'move', items: [{ id, before, after: rectOf(card) }] }); },
    // One press on the Dock close button with these cards selected.
    close(...ids) {
      selected = ids.map(id => cards.get(id));
      const event = { eventPhase: 1, target: { closest: q => (q.includes('#egd-dock') ? {} : null) } };
      handlers.click(event); for (const card of selected) api.closeCanvasCard(card); event.eventPhase = 0; selected = [];
      settle();
    },
    undo() { const ok = state.undoCanvasLayout(); settle(); return ok; }, redo() { const ok = state.redoCanvasLayout(); settle(); return ok; },
    reopen() { let stopped = false; handlers.keydown({ key: 'T', metaKey: true, shiftKey: true, preventDefault() {}, stopImmediatePropagation() { stopped = true; } }); settle(); return stopped; },
    refuse: id => { refuse = id; },
    ids: () => [...cards.keys()].sort(), links: () => state.canvasConnectors.list().map(item => item.id).sort(),
    groups: () => state.canvasGroups.map(group => [group.id, [...group.viewIds].sort(), ...(group.groupIds ? [group.groupIds] : [])]).sort(),
    framed: id => frameStore.getFrameForCard(id)?.frameId || null, bounds: id => frameStore.getFrame(id).bounds };
}

test('a chat that cannot come back is announced once and the memo closed before it comes back', () => {
  const w = desk();
  w.add('m', 0); w.add('c', 200, 'chat');
  w.close('m'); w.close('c'); w.add('c2', 200, 'chat');
  assert.ok(w.undo());
  assert.deepEqual(w.notices, [NOTICE]);
  assert.ok(w.undo());
  assert.deepEqual(w.ids(), ['c2', 'm']);
  assert.equal(w.notices.length, 1);
  // The skipped chat is still there for the reopen shortcut once the other chat is gone.
  w.cards.get('c2').remove();
  assert.ok(w.reopen());
  assert.deepEqual(w.ids(), ['c', 'm']);
});
test('the reopen shortcut passes over a chat that cannot come back, and says so when nothing can', () => {
  const w = desk();
  w.add('m', 0); w.add('c', 200, 'chat');
  w.close('m'); w.close('c'); w.add('c2', 200, 'chat');
  assert.ok(w.reopen());
  assert.deepEqual(w.ids(), ['c2', 'm']);
  assert.deepEqual(w.notices, []);
  assert.ok(w.reopen());
  assert.deepEqual(w.notices, [NOTICE]);
});
test('a close whose window fails to open says so and the one before it still comes back', () => {
  const w = desk();
  w.add('a', 0); w.add('b', 200);
  w.close('a'); w.close('b'); w.refuse('b');
  assert.ok(w.undo()); assert.deepEqual(w.notices, [NOTICE]);
  assert.ok(w.undo()); assert.deepEqual(w.ids(), ['a']);
});

test('lines, frame and group leave with the card, return with undo and leave again with redo', () => {
  const w = desk();
  w.add('m', 0); w.add('chart', 200, 'widget'); w.add('x', 400);
  w.link('m-chart', 'm', 'chart'); w.link('x-m', 'x', 'm'); w.link('x-chart', 'x', 'chart');
  w.group('g', 'm', 'chart'); w.frame('f', 'm', 'chart');
  const lines = JSON.stringify(w.state.canvasConnectors.list().map(({ id, from, to, label }) => ({ id, from, to, label })).sort((a, b) => a.id.localeCompare(b.id)));
  const box = w.bounds('f');
  const gone = () => { assert.deepEqual(w.links(), ['x-chart']); assert.deepEqual(w.groups(), []); assert.equal(w.framed('m'), null); };
  const back = () => {
    assert.equal(JSON.stringify(w.state.canvasConnectors.list().map(({ id, from, to, label }) => ({ id, from, to, label })).sort((a, b) => a.id.localeCompare(b.id))), lines);
    assert.deepEqual(w.groups(), [['g', ['chart', 'm']]]); assert.equal(w.framed('m'), 'f'); assert.deepEqual(w.bounds('f'), box);
  };
  w.close('m'); gone();
  for (let i = 0; i < 2; i += 1) { assert.ok(w.undo()); back(); assert.ok(w.redo()); gone(); }
  assert.ok(w.reopen()); back();
});
test('a line to a card or frame that is gone is left out; the rest returns', () => {
  const w = desk();
  w.add('m', 0); w.add('a', 200); w.add('b', 400);
  w.frame('f', 'b'); w.link('m-a', 'm', 'a'); w.link('m-b', 'm', 'b'); w.link('m-f', 'm', 'f', 'frame');
  w.close('m');
  w.api.closeCanvasCard(w.cards.get('a')); w.removeFrame('f');
  assert.ok(w.undo());
  assert.deepEqual(w.links(), ['m-b']);
});
test('two linked cards closed with one press come back one by one with their line, group and frame', () => {
  for (const ids of [['a', 'b'], ['b', 'a']]) {
    const w = desk();
    w.add('a', 0); w.add('b', 200);
    w.link('a-b', 'a', 'b'); w.group('g', 'a', 'b'); w.frame('f', 'a', 'b');
    w.close(...ids);
    assert.deepEqual(w.ids(), []);
    w.undo(); assert.deepEqual(w.ids(), [ids[1]]); assert.deepEqual(w.links(), []); assert.equal(w.framed(ids[1]), 'f');
    w.undo(); assert.deepEqual(w.links(), ['a-b']); assert.deepEqual(w.groups(), [['g', ['a', 'b']]]); assert.equal(w.framed(ids[0]), 'f');
    w.redo(); w.redo(); assert.deepEqual(w.ids(), []);
    w.undo(); w.undo(); assert.deepEqual(w.links(), ['a-b']); assert.deepEqual(w.groups(), [['g', ['a', 'b']]]);
  }
});
test('when the later close has to wait, the line and group wait for it too', () => {
  const w = desk();
  w.add('m', 0); w.add('c', 200, 'chat'); w.link('m-c', 'm', 'c'); w.group('g', 'm', 'c');
  w.close('m'); w.close('c'); const other = w.add('c2', 400, 'chat');
  w.reopen(); assert.deepEqual(w.ids(), ['c2', 'm']); assert.deepEqual(w.links(), []); assert.deepEqual(w.groups(), []);
  other.remove(); w.reopen();
  assert.deepEqual(w.ids(), ['c', 'm']); assert.deepEqual(w.links(), ['m-c']); assert.deepEqual(w.groups(), [['g', ['c', 'm']]]);
});
test('a nested group comes back whole, and a newer grouping is never overwritten', () => {
  const nested = () => {
    const w = desk();
    for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) w.add(id, i * 200);
    w.state.canvasGroups = CanvasLayout.normalizeCanvasGroups([{ id: 'in', viewIds: ['a', 'b'] }, { id: 'out', viewIds: ['c'], groupIds: ['in'] }]);
    return w;
  };
  const w = nested(), before = w.groups();
  w.close('a'); assert.deepEqual(w.groups(), []); w.undo(); assert.deepEqual(w.groups(), before);
  const v = nested();
  v.close('a'); v.group('new', 'b', 'd'); v.reopen();
  assert.deepEqual(v.groups(), [['new', ['b', 'd']]]);
});

test('moves and closes undo and redo in the order they happened', () => {
  const w = desk();
  w.add('a', 0); w.add('b', 200); w.link('a-b', 'a', 'b');
  w.move('a', 50); w.close('a'); w.move('b', 300); w.close('b');
  const at = () => Object.fromEntries([...w.cards.values()].map(card => [card.id, card.geometry.x]));
  const steps = [{ b: 300 }, { b: 200 }, { a: 50, b: 200 }, { a: 0, b: 200 }];
  for (const step of steps) { assert.ok(w.undo()); assert.deepEqual(at(), step); }
  assert.deepEqual(w.links(), ['a-b']);
  for (const step of [...steps.slice(0, -1).reverse(), {}]) { assert.ok(w.redo()); assert.deepEqual(at(), step); }
  assert.deepEqual(w.notices, []);
});
test('a chart an Agent made, then closed, undoes past its creation and redoes both', () => {
  const w = desk();
  w.add('m', 0); w.add('chart', 200, 'widget'); w.link('e', 'm', 'chart');
  const line = w.state.canvasConnectors.list()[0];
  w.state.recordAtomicUndoGroup('make', { before: {}, after: {
    createdCards: [{ id: 'chart', kind: 'widget', widget: {}, geometry: { x: 200, y: 0, width: 100, height: 80 } }],
    connectorChanges: [{ id: 'e', before: null, after: line }] } });
  w.close('chart');
  for (let i = 0; i < 2; i += 1) {
    assert.ok(w.undo()); assert.deepEqual(w.ids(), ['chart', 'm']); assert.deepEqual(w.links(), ['e']);
    assert.ok(w.undo()); assert.deepEqual(w.ids(), ['m']); assert.deepEqual(w.links(), []);
    assert.ok(w.redo()); assert.deepEqual(w.ids(), ['chart', 'm']); assert.deepEqual(w.links(), ['e']);
    assert.ok(w.redo()); assert.deepEqual(w.ids(), ['m']);
  }
  assert.deepEqual(w.notices, []);
});
