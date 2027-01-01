// The real frame edits, history steps, close path and desk swap run here; only the DOM and the card factory are small stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import { createEntityFrameStore } from '../overlay/resources/EGDeskEntityFrames.sys.mjs';

const source = readFileSync(process.env.EGD_REOPEN_SOURCE || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(first, last) {
  const i = source.indexOf(first), j = source.indexOf(last, i);
  assert.ok(i >= 0 && j > i, first);
  return source.slice(i, j);
}
function handler(anchor, open) {
  const from = source.indexOf(anchor), i = source.indexOf(open, from) + open.length;
  assert.ok(from >= 0 && i > from, anchor);
  let depth = 1, j = i;
  for (; depth; j += 1) { if (source[j] === '{') depth += 1; else if (source[j] === '}') depth -= 1; }
  return source.slice(i, j - 1);
}
const fn = name => { const at = new RegExp(`^  (?:async )?function ${name}\\(`, 'm').exec(source).index; return source.slice(at, source.indexOf('\n  }\n', at) + 5); };

function desk() {
  const cards = new Map(), handlers = {}, notices = [], frames = [], timers = [];
  let selected = [], seq = 0;
  const layer = { id: 'egd-canvas-layer', insertBefore() {}, get children() { return [...cards.values()]; } };
  const document = { documentElement: {}, body: {}, activeElement: null,
    getElementById: id => (id === layer.id ? layer : cards.get(id) || null),
    querySelector: q => [...cards.values()].find(card => q === `.egd-${card.type}-card`) || null,
    querySelectorAll: q => (q.includes('selected') ? selected : q === '.egd-canvas-shape' ? [] : q === '.egd-memo-card' ? [...cards.values()].filter(card => card.type === 'memo') : [...cards.values()]) };
  const window = { addEventListener: (key, run) => { handlers[key] = run; }, removeEventListener() {}, requestAnimationFrame: run => frames.push(run), cancelAnimationFrame() {},
    setTimeout: (run, ms) => timers.push({ run, ms }), clearTimeout() {} };
  class MutationObserver { observe() {} disconnect() {} }
  const rectOf = card => (card?.isConnected ? { ...card.geometry } : null);
  const lines = CanvasConnectors.createCanvasConnectorStore();
  const store = createEntityFrameStore({ getCardRect: id => rectOf(cards.get(id)) });
  const state = { codex: {}, agenda: {}, surface: {}, sourceRefs: {}, boards: { projections: {} }, canvasGroups: [], panTarget: { x: 0, y: 0 }, zoomTarget: 1,
    canvasLayoutHistory: CanvasLayout.createLayoutHistory(), groupableCanvasIds: () => [...cards.keys()],
    canvasConnectors: { list: lines.listConnectors, add: lines.addConnector, remove: lines.removeConnector, update: lines.updateConnector, syncAll() {}, removeForTarget: lines.removeConnectorsForTarget },
    entityFrames: { getFrame: store.getFrame, getFrameForCard: store.getFrameForCard, listFrames: store.listFrames, unbindCard: id => store.unbindCardFromFrame(null, id),
      serialize: store.serialize, hydrate: store.hydrate, promoteSubject: spec => store.promoteSubjectToFrame({ skipLeftNudge: true, ...spec }),
      restoreFrame: spec => store.promoteSubjectToFrame({ skipLeftNudge: true, ...spec }), syncAll() {} } };
  let w = null;
  function open(record) {
    const type = record.type || 'memo';
    const card = { id: record.id, type, geometry: { ...record.geometry }, text: record.text, isConnected: true, dataset: {}, style: {}, parentElement: layer,
      classList: { contains: name => name === 'egd-canvas-card' || name === `egd-${type}-card` }, contains: () => false,
      remove() { this.isConnected = false; if (cards.get(this.id) === this) cards.delete(this.id); } };
    if (type === 'memo') card._memoRecord = record.memo || MemoState.createMemoRecord({ id: `memo-${card.id}`, point: card.geometry, now: 1 });
    cards.set(card.id, card);
    w?.onOpen?.(card);
    return card;
  }
  const none = () => {};
  const deps = { ViewportExtras, state, document, window, layer, MutationObserver, CanvasLayout, CanvasConnectors, MemoState, history: state.canvasLayoutHistory, cloneJson: structuredClone,
    boardNotice: text => notices.push(text), boardDoneNotice: none, console: { warn: none }, TAG: '', viewport: {}, placementMenu: null, placementDialog: null,
    serializeCardState: ({ id, type, geometry, text, _memoRecord }) => ({ id, type, geometry: { ...geometry }, text, memo: _memoRecord }), restoreCardFromState: open,
    persistentEntityGeometry: card => card.geometry, applyPersistentEntityGeometry: (card, next) => Object.assign(card.geometry, next), rectOf,
    safeViewportWorldRect: () => ({ left: -9999, right: 9999, top: -9999, bottom: 9999 }), syncMemoLinkUi: none, syncRestoredMemoReferences: none, markAgendaDirty: none, scheduleDeskSessionSave: none,
    refreshDeskMinimap: none, isCardFullscreen: () => false, exitCardFullscreen: none, ErrorText: { extractErrorText: () => '' }, unregisterSourceRefCard: none, setActiveEntity: none, syncOntologyPresentationState: none,
    groupableCards: () => [...cards.values()], liveCards: () => [...cards.values()], arrangeUI: null, VIEW_BAR_FOCUS_SELECTOR: '.none', listenUndo: none, isDeskCanvasCard: card => !!card?.isConnected,
    memoCards: () => [...cards.values()].filter(card => card.type === 'memo'), entityFramesRuntime: null, closeWidgetMenu: none,
    el: () => ({ dataset: {}, style: {}, isConnected: true, remove() {} }),
    setDockTool: none, closeDockMenu: none, openDockMenu: none, deleteSelectedEntities: none, dismissChatReturnCue: none, toggleHUD: none,
    spawnMemoFromDock: () => open({ id: `memo-${++seq}`, text: '', geometry: { x: seq * 200, y: 0, width: 100, height: 80 } }) };
  const api = new Function(...Object.keys(deps), `
    ${section('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
    ${section('  function closeCanvasCard(card, cleanup) {', '  // CU-05: Ctrl+Alt+Shift+.')}
    ${section('    const frames = new Map();\n    let frameRaf = 0;', '    // Members move through many paths')}
    ${section('    const viewBarHasFocus =', '    // Sync Layer-2 chrome bar, overlays, frames, and connectors immediately after a window-header keyboard move').replace("window.addEventListener('keydown'", "listenUndo('keydown'")}
    ${fn('editEntityFrame')}
    ${fn('clearCanvasEntitiesForRestore')}
    const dock = (item, kind = 'left', ev = { currentTarget: null }) => {${handler("...(item.id === 'shelf' ? { testid: 'file-dock-open' }", 'onclick: (ev) => {')}};
    const bundle = () => {${handler("testid: 'design-tool-frame'", 'onclick: () => {')}};
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    return { editEntityFrame, closeCanvasCard, clearCanvasEntitiesForRestore, dock, bundle, kept: () => reopenSession.stack.length };
  `)(...Object.values(deps));
  const settle = () => { while (frames.length) frames.shift()(); while (timers.length) { const item = timers.shift(); if (!item.ms) item.run(); } };
  const settled = async () => { for (let i = 0; i < 12; i += 1) await null; settle(); };
  w = { api, state, store, notices, settled,
    ids: () => [...cards.keys()].sort().join(' '),
    add: (id, x, type = 'browser') => open({ id, type, text: id, geometry: { x, y: 0, width: 100, height: 80 } }),
    frame: (id, ...cardIds) => store.promoteSubjectToFrame({ frameId: id, subjectId: id, label: id, cardIds, skipLeftNudge: true }),
    move: (id, to) => Object.assign(cards.get(id).geometry, to),
    rename: (id, label) => api.editEntityFrame(id, all => all.updateFrameMetadata(id, { label })),
    ungroup: id => api.editEntityFrame(id, all => all.removeFrame(id)),
    bundle(...pick) { selected = pick.map(id => cards.get(id)); api.bundle(); selected = []; settle(); },
    shown: () => store.listFrames().map(f => `${f.label}[${[...f.cardIds].sort().join(' ')}]${f.collapsed ? ' folded' : ''}`).sort(),
    openMemo: async () => { api.dock({ id: 'memo' }); await settled(); },
    close(id) {
      selected = [cards.get(id)];
      const event = { eventPhase: 1, target: { closest: q => (q.includes('#egd-dock') ? {} : null) } };
      handlers.click(event); api.closeCanvasCard(selected[0]); event.eventPhase = 0; selected = []; settle();
    },
    rect: id => rectOf(cards.get(id)),
    pressTileClose(id) {
      const card = cards.get(id), button = { closest: q => (q === '.egd-canvas-card' ? card : null) };
      const event = { eventPhase: 1, target: { closest: q => (q.includes('.egd-minimized-tile-close') ? button : null) } };
      handlers.click(event); api.closeCanvasCard(card); event.eventPhase = 0; settle();
    },
    async undo() { const ok = state.undoCanvasLayout(); settle(); await settled(); return ok; },
    async redo() { const ok = state.redoCanvasLayout(); settle(); await settled(); return ok; },
    reopen() { let taken = false; handlers.keydown({ key: 'T', metaKey: true, shiftKey: true, preventDefault() {}, stopImmediatePropagation() { taken = true; } }); settle(); return taken; } };
  // The store edits below are thin wrappers of the frame controller.
  Object.assign(state.entityFrames, { updateFrameMetadata: store.updateFrameMetadata, removeFrame: store.removeFrame });
  w.add('b', 0); w.add('t', 300, 'terminal'); w.add('z', 900, 'widget');
  return w;
}

test('⌘Z on a renamed frame gives the name back and leaves another frame as it was folded later', async () => {
  const w = desk(); w.frame('F', 'b', 't'); w.frame('G', 'z');
  w.rename('F', 'N'); w.store.toggleFrameCollapsed('G', true);
  await w.undo(); assert.deepEqual(w.shown(), ['F[b t]', 'G[z] folded']);
  await w.redo(); assert.deepEqual(w.shown(), ['G[z] folded', 'N[b t]']);
});

test('the renamed frame itself stays folded when it was folded after the rename', async () => {
  const w = desk(); w.frame('F', 'b', 't');
  w.rename('F', 'N'); w.store.toggleFrameCollapsed('F', true);
  await w.undo(); assert.deepEqual(w.shown(), ['F[b t] folded']);
  await w.redo(); assert.deepEqual(w.shown(), ['N[b t] folded']);
});

test('⌘Z on an ungrouping keeps a frame made since, with the cards it holds', async () => {
  const w = desk(); w.frame('F', 'b', 't');
  w.ungroup('F'); w.frame('G', 'b', 'z');
  await w.undo(); assert.deepEqual(w.shown(), ['F[t]', 'G[b z]']);
  await w.redo(); assert.deepEqual(w.shown(), ['G[b z]']);
});

test('an ungrouping alone still comes back whole: name, cards, fold and links', async () => {
  const w = desk(); w.frame('F', 'b', 't'); w.frame('G', 'z'); w.store.toggleFrameCollapsed('F', true);
  w.store.setConceptLinks([{ id: 'link', fromFrameId: 'F', toFrameId: 'G' }]);
  const before = w.store.serialize();
  w.ungroup('F'); assert.deepEqual(w.shown(), ['G[z]']);
  await w.undo(); assert.deepEqual(w.store.serialize(), before);
  await w.redo(); assert.deepEqual(w.shown(), ['G[z]']); assert.deepEqual(w.store.listConceptLinks(), []);
});

test('⌘Z on 묶기 takes back that frame only and returns a card it took from another frame', async () => {
  const w = desk(); w.frame('F', 'b', 't'); w.frame('G', 'z');
  w.bundle('b'); const made = w.shown().find(name => name.endsWith('[b]')); assert.ok(made);
  w.store.toggleFrameCollapsed('G', true);
  await w.undo(); assert.deepEqual(w.shown(), ['F[b t]', 'G[z] folded']);
  await w.redo(); assert.deepEqual(w.shown(), ['F[t]', 'G[z] folded', made].sort());
});

test('⌘Z on a card dragged out of a frame puts it back and leaves the frame as it was folded later', async () => {
  const w = desk(); w.frame('F', 'b', 't');
  const was = w.store.serialize().frames; w.store.unbindCardFromFrame(null, 'b'); const now = w.store.serialize().frames;
  const rect = { x: 0, y: 0, width: 100, height: 80 }, away = { ...rect, x: 4000 };
  w.move('b', away); w.state.canvasLayoutHistory.record({ label: 'move', items: [{ id: 'b', before: rect, after: away }] });
  assert.ok(w.state.canvasLayoutHistory.extendTop('move', { before: { entityFrames: was }, after: { entityFrames: now } }));
  w.store.toggleFrameCollapsed('F', true);
  await w.undo(); assert.deepEqual(w.shown(), ['F[b t] folded']);
});

test('twelve opened memos taken back one by one all return with redo', async () => {
  const w = desk(), empty = w.ids();
  for (let i = 0; i < 12; i += 1) await w.openMemo();
  const all = w.ids();
  for (let i = 0; i < 12; i += 1) await w.undo();
  assert.equal(w.ids(), empty);
  for (let i = 0; i < 12; i += 1) await w.redo();
  assert.equal(w.ids(), all); assert.deepEqual(w.notices, []); assert.equal(w.api.kept(), 0);
});

test('closed cards are still kept to ten: a new close ends redo and what redo held counts again', async () => {
  const w = desk();
  for (let i = 0; i < 12; i += 1) await w.openMemo();
  for (let i = 0; i < 12; i += 1) await w.undo();
  assert.equal(w.api.kept(), 12);
  w.close('b'); assert.equal(w.api.kept(), 10);
  for (const id of ['t', 'z']) w.close(id);
  assert.equal(w.api.kept(), 10);
});

test('after the desk is swapped ⌘⇧T opens nothing from the desk that left', async () => {
  const w = desk(); w.close('b'); assert.equal(w.api.kept(), 1);
  assert.equal(await w.api.clearCanvasEntitiesForRestore(), true);
  w.add('other', 0);
  assert.equal(w.reopen(), false); assert.equal(w.ids(), 'other'); assert.equal(w.api.kept(), 0);
  w.close('other'); assert.equal(w.reopen(), true); assert.equal(w.ids(), 'other');
});

test('a card closed with the × on its folded tile comes back with ⌘Z, folded, where it was', async () => {
  const w = desk(), card = w.add('m', 600, 'memo');
  let folded = true;
  const base = card.classList.contains;
  card.classList.contains = name => (name === 'egd-card-collapsed' ? folded : base(name));
  w.pressTileClose('m');
  assert.equal(w.ids(), 'b t z');
  const refold = [];
  w.onOpen = view => { view._deskWindowShell = { setCollapsed: (on, options) => refold.push([view.id, on, options]) }; };
  await w.undo();
  assert.equal(w.ids(), 'b m t z'); assert.equal(w.rect('m').x, 600);
  assert.deepEqual(refold, [['m', true, { quiet: true }]]);
  folded = false; await w.redo(); assert.equal(w.ids(), 'b t z');
});

test('a folded card dragged by its tile leaves one move step; its buttons and a pan leave none', () => {
  const run = (target, { collapsed = true, pan = false } = {}) => {
    const began = [], heard = {};
    const card = { id: 'c', dataset: {}, classList: { contains: name => collapsed && name === 'egd-card-collapsed' }, contains: () => true };
    new Function('window', 'state', 'isCardFullscreen', 'cardOf', 'beginGesture', 'NO_DRAG_SELECTOR',
      section('    // A folded card is dragged by its whole tile.', '    // --- 임시 이름 (Lane MARQUEESHAPE'))(
      { addEventListener: (type, listener) => { heard[type] = listener; } }, { panModifier: pan }, () => false, () => card, (view, mode) => began.push([view.id, mode]), 'button');
    heard.pointerdown({ button: 0, target: { closest: q => (target.includes(q) ? {} : null) } });
    return began;
  };
  assert.deepEqual(run(['.egd-minimized-tile']), [['c', 'move']]);
  assert.deepEqual(run(['.egd-minimized-tile', 'button']), []);
  assert.deepEqual(run(['.egd-minimized-tile'], { pan: true }), []);
  assert.deepEqual(run(['.egd-minimized-tile'], { collapsed: false }), []);
});

test('⌘Z on something that is entirely out of sight brings it into view, and anything in sight keeps the view still', () => {
  const nodes = new Map(), lines = [], frames = [], remembered = [];
  const put = (id, x, y = 100, cardId = null) => nodes.set(id, { id, at: { x, y, width: 200, height: 100 }, _memoRecord: cardId ? { anchor: { kind: 'card', cardId } } : null });
  const state = { panTarget: { x: 0, y: 0 }, zoomTarget: 1, setCanvasPanTarget: pan => { state.panTarget = pan; }, rememberCanvasReturnView: () => remembered.push({ ...state.panTarget }),
    entityFrames: { serialize: () => ({ frames: structuredClone(frames) }) }, canvasConnectors: { serialize: () => ({ connectors: structuredClone(lines) }) } };
  const deps = { state, ViewportExtras, document: { querySelectorAll: () => [...nodes.values()] }, persistentEntityGeometry: node => ({ ...node.at }),
    safeViewportWorldRect: () => ({ left: -state.panTarget.x, top: -state.panTarget.y, right: 1000 - state.panTarget.x, bottom: 800 - state.panTarget.y }) };
  const view = new Function(...Object.keys(deps), `${section('  // The camera is where it is going, not where a glide is now.', '  // A card the person opened is one step, the mirror image of a close.')}
    ${fn('reopenShow')} ${fn('reopenPlaces')} ${fn('reopenStepView')} return reopenStepView;`)(...Object.values(deps));
  const step = run => { state.panTarget = { x: 0, y: 0 }; remembered.length = 0; const show = view(); run(); show?.(); return state.panTarget.x; };
  put('here', 100); put('far', 4000); put('further', 9000); put('memo', 4100, 100, 'far');

  assert.equal(step(() => { nodes.get('far').at.x = 4300; }), -3500, 'just far enough to show all of it');
  assert.deepEqual(remembered, [{ x: 0, y: 0 }], 'and the way back is kept');
  assert.equal(step(() => { nodes.get('far').at.x = 4000; nodes.get('further').at.x = 9100; }), -3200, 'of several, the nearest');
  assert.equal(step(() => { nodes.get('memo')._memoRecord.anchor = null; }), -3300, 'a memo tie');
  assert.equal(step(() => { lines.push({ id: 'l', from: { id: 'far' }, to: { id: 'further' }, updatedAt: 1 }); }), -3200, 'a line that comes back');
  assert.equal(step(() => { frames.push({ frameId: 'F', label: 'F', cardIds: ['further'], bounds: { x: 9000, y: 50, width: 400, height: 300 } }); }), -8400, 'a bundle');
  assert.equal(step(() => { frames.pop(); }), -8400, 'a bundle that goes away');

  assert.equal(step(() => { nodes.get('here').at.x = 160; nodes.get('far').at.x = 4200; }), 0, 'one of them is in sight');
  assert.equal(step(() => { nodes.get('here').at.x = 5000; }), 0, 'it was in sight before the step');
  assert.equal(step(() => { nodes.get('here').at.x = 100; }), 0, 'it is in sight after the step');
  assert.equal(step(() => { lines[0].updatedAt = 2; lines[0].state = 'running'; }), 0, 'nothing the step changed');
  put('left', -4000); lines.push({ id: 'cross', from: { id: 'left' }, to: { id: 'far' } });
  assert.equal(step(() => { lines.pop(); }), 0, 'a line crossing the screen is in sight');
  assert.equal(step(() => { nodes.get('far').at.x = 7000; state.panTarget = { x: -20, y: 0 }; }), -20, 'the step moved the view itself');
  assert.deepEqual(remembered, []);
  state.cardFullscreen = { cardId: 'here' }; assert.equal(view(), null, 'a card shown large keeps its view');
});

test('the ⌘Z and ⌘⇧Z keys both go through it', () => {
  const keys = section("    window.addEventListener('keydown', ev => {\n      if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.isComposing", '    // Sync Layer-2 chrome bar, overlays, frames, and connectors immediately after a window-header keyboard move');
  assert.match(keys, /const show = [^\n]*reopenStepView\(\)[^\n]*\n\s*if \(!\(ev\.shiftKey \? redoLayout\(\) : undoLayout\(\)\)\) return;\n\s*show\?\.\(\);/);
});

test("'돌아가기' after several ⌘Z and ⌘⇧Z in a row leads to where the person was looking first", async () => {
  const nodes = new Map([['far', 4000], ['further', 9000], ['left', -6000]].map(([id, x]) => [id, { id, at: { x, y: 100, width: 200, height: 100 } }]));
  const camera = x => ({ pan: { x, y: 0 }, zoom: 1 });
  const state = { panTarget: { x: 0, y: 0 }, zoomTarget: 1, surface: {}, setCanvasPanTarget: pan => { state.panTarget = pan; }, setCanvasViewportTarget: to => { state.panTarget = to.pan; state.zoomTarget = to.zoom; } };
  const zoomReturnButton = { isConnected: true, setAttribute() {}, addEventListener: (type, run) => { zoomReturnButton.press = run; } };
  const deps = { state, ViewportExtras, zoomReturnButton, setCanvasViewportTarget: to => state.setCanvasViewportTarget(to), document: { querySelectorAll: () => [...nodes.values()] }, persistentEntityGeometry: node => ({ ...node.at }),
    safeViewportWorldRect: () => ({ left: -state.panTarget.x, top: -state.panTarget.y, right: 1000 - state.panTarget.x, bottom: 800 - state.panTarget.y }) };
  const { view, glide } = new Function(...Object.keys(deps), `${section('    const returnView = ViewportExtras.createReturnView();', "      syncReturnButton();\n    });\n")}      syncReturnButton();\n    });
    ${section('  // The camera is where it is going, not where a glide is now.', '  // A card the person opened is one step, the mirror image of a close.')}
    ${fn('reopenShow')} ${fn('reopenPlaces')} ${fn('reopenStepView')} return { view: reopenStepView, glide: reopenMoveCamera };`)(...Object.values(deps));
  const settle = async () => { for (let i = 0; i < 4; i += 1) await null; };
  const step = async (id, by) => { const show = view(); nodes.get(id).at.x += by; show(); await settle(); return state.panTarget.x; };
  const goBack = () => { zoomReturnButton.press(); return state.panTarget.x; };
  const look = x => { state.panTarget = { x, y: 0 }; };

  assert.deepEqual([await step('far', 300), await step('further', 100), await step('far', -300)], [-3500, -8300, -4000]);
  assert.equal(goBack(), 0, 'undo, undo, redo: one trip');
  assert.equal(zoomReturnButton.disabled, true);

  await step('far', 300); look(-3300); await step('further', 100);
  assert.equal(goBack(), -3300, 'the person moved the camera in between: that is the place now');

  look(0); await step('far', -300); const shown = state.panTarget.x;
  assert.equal(glide(camera(shown), camera(shown + 1500)), true);
  await step('further', 100);
  assert.equal(goBack(), 0, 'a step that brings its own view back is part of the trip');

  // 전체 보기 from there and back again uses the way back up; the next step starts a new trip.
  look(0); await step('far', 300); const at = state.panTarget.x;
  state.rememberCanvasReturnView(); look(-20000); await settle();
  assert.equal(goBack(), at);
  await step('further', 100);
  assert.equal(goBack(), at);
});

test('dragging a highlight is one step: ⌘Z puts it back where it was instead of taking it away', () => {
  const windowOn = {}, on = {}, dirty = [], history = CanvasLayout.createLayoutHistory();
  const shape = { id: 's', isConnected: true, dataset: { shapeType: 'highlight' }, style: { left: '100px', top: '50px', width: '160px', height: '70px' }, addEventListener: (type, run) => { on[type] = run; } };
  const read = () => ({ x: Math.round(parseFloat(shape.style.left)), y: Math.round(parseFloat(shape.style.top)), width: 160, height: 70 });
  const state = { canvasLayoutHistory: history };
  const deps = { state, window: { addEventListener: (type, run) => { windowOn[type] = run; }, removeEventListener() {} }, setActiveEntity() {}, beginCanvasLabelEdit() {}, canvasZoom: () => 0.5, cardZ: 0,
    persistentEntityGeometry: read, markAgendaDirty: (...a) => dirty.push(a[0]) };
  new Function(...Object.keys(deps), `${fn('installShapeInteractions')} installShapeInteractions(${'arguments[arguments.length - 1]'});`)(...Object.values(deps), shape);
  const drag = (dx, dy) => { on.mousedown({ button: 0, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }); windowOn.mousemove({ clientX: 10 + dx, clientY: 10 + dy }); windowOn.mouseup({}); };
  drag(0, 0); assert.equal(history.size().undo, 0, 'a press alone is no step');
  windowOn.mouseup({}); assert.equal(history.size().undo, 0, 'nor is a press somewhere else');
  drag(30, 12.3);
  assert.deepEqual([history.size().undo, read()], [1, { x: 160, y: 75, width: 160, height: 70 }]);
  const back = history.undo(read);
  assert.deepEqual([back.label, back.rects.map(({ id, x, y }) => [id, x, y])], ['move', [['s', 100, 50]]]);
  assert.deepEqual(dirty, ['move-shape', 'move-shape']);
});

test('a text mark moved and then retyped goes back on ⌘Z and forth on ⌘⇧Z; only its place counts, for it alone', () => {
  const make = (id, name, x) => ({ id, isConnected: true, dataset: {}, _labelText: 'a', style: { left: `${x}px`, top: '0px', width: '', height: '' }, classList: { contains: c => c === name } });
  const label = make('l', 'egd-canvas-shape-label', 300), mark = make('h', 'egd-canvas-shape-highlight', 300), nodes = { l: label, h: mark }, notices = [];
  mark.style.width = '55px'; mark.style.height = '28px';
  let typed = 55;
  const px = (value, auto) => (value === '' ? auto : parseFloat(value));
  const geometry = node => ({ x: px(node.style.left), y: px(node.style.top), width: px(node.style.width, typed), height: px(node.style.height, 28) });
  const history = CanvasLayout.createLayoutHistory();
  const deps = { history, state: { applyAtomicUndoGroup() {} }, document: { getElementById: id => nodes[id] || null }, isCardFullscreen: () => false, arrangeUI: null, cardZ: 0, atomicUndoSnapshots: new Map(),
    persistentEntityGeometry: geometry, rectOf: node => (node ? geometry(node) : null), markAgendaDirty() {}, scheduleGroupFrames() {}, scheduleDeskSessionSave() {}, boardNotice: text => notices.push(text) };
  const api = new Function(...Object.keys(deps), `${fn('applyPersistentEntityGeometry')}
    ${section('    const applyHistoryStep = ', '    const atomicUndoSnapshots = new Map();')}
    ${section('    const keepRiddenLabelsAutoSized = ', '    window.addEventListener(')}
    ${section('    const runHistoryStep = ', '    const undoLayout = ')} return { run: runHistoryStep, read: readLiveRect };`)(...Object.values(deps));
  const press = way => { api.run(history[way](api.read), ''); return [label.style.left, label.style.width]; };
  for (const extra of [null, { before: { atomicUndoGroup: true, direction: 'undo' }, after: { atomicUndoGroup: true, direction: 'redo' } }]) {
    typed = 55; label.style.left = '300px';
    history.record({ label: 'move', extra, items: [{ id: 'l', before: { x: 100, y: 0, width: 55, height: 28 }, after: { x: 300, y: 0, width: 55, height: 28 } }] });
    typed = 180;
    assert.deepEqual([press('undo'), press('redo'), press('undo')], [['100px', ''], ['300px', ''], ['100px', '']], 'it still sizes to its text');
    press('redo'); label.style.left = '340px';
    assert.deepEqual([press('undo'), notices.splice(0).length], [['340px', ''], 1], 'moved since by something else: still skipped, and said so');
  }
  history.record({ label: 'move', items: [{ id: 'h', before: { x: 100, y: 0, width: 55, height: 28 }, after: { x: 300, y: 0, width: 55, height: 28 } }] });
  mark.style.width = '90px'; press('undo');
  assert.deepEqual([mark.style.left, notices.length], ['300px', 1], 'a mark with a size of its own is compared whole');
});

test('making a text mark, typing in it and emptying it are each one step: ⌘Z and ⌘⇧Z walk the words and the place in turn', () => {
  const nodes = {}, notices = [];
  const make = (id, type, words = '') => {
    const text = { textContent: words };
    return (nodes[id] = { id, isConnected: true, dataset: { shapeType: type }, _labelText: words, querySelector: () => text, text, appendChild(node) { this.field = node; }, remove() { this.isConnected = false; delete nodes[id]; } });
  };
  const history = CanvasLayout.createLayoutHistory();
  const groups = [];
  const deps = { history, state: { canvasLayoutHistory: history, recordAtomicUndoGroup: (token, step) => groups.push([token.replace(/-[^-]*$/, ''), step.before.createdShapes?.map(s => s.text), step.after.createdShapes?.map(s => s.text)]) },
    SurfaceState: { normalizeCanvasLabelText: value => String(value || '').trim() }, document: { getElementById: id => nodes[id] || null }, window: {}, setActiveEntity() {}, markAgendaDirty() {}, el: () => ({ style: {}, addEventListener() {}, removeEventListener() {}, focus() {}, remove() {} }),
    serializeShapeState: shape => (shape._labelText ? { id: shape.id, text: shape._labelText } : null), applyHistoryStep: (result, verb) => { notices.push(`${verb}:${result.status}`); return false; } };
  const api = new Function(...Object.keys(deps), `${fn('beginCanvasLabelEdit')} ${['recordShapeTextStep', 'applyShapeTextStep'].map(name => (source.includes(`function ${name}(`) ? fn(name) : '')).join(' ')}
    ${section('    const runHistoryStep = ', '    const undoLayout = ')} return { edit: beginCanvasLabelEdit, run: runHistoryStep };`)(...Object.values(deps));
  const type = (shape, words, options) => { api.edit(shape, options); shape.field.value = words; shape._finishLabelEdit(true); };
  const press = way => { api.run(history[way](() => null), way); return nodes.m?._labelText; };
  const label = make('l', 'label');
  type(label, 'one', { created: true });
  assert.deepEqual(groups.splice(0), [['design-shape-l', undefined, ['one']]], 'a new text mark is a step, like any drawn mark');
  type(label, '');
  assert.deepEqual(groups.splice(0), [['design-delete-l', ['one'], undefined]], 'emptied, it goes; the step holds its words');
  type(make('n', 'label'), '', { created: true });
  assert.deepEqual([groups.length, history.size().undo], [0, 0], 'opened and left empty: nothing happened');
  const mark = make('m', 'label', 'a');
  type(mark, 'a'); assert.equal(history.size().undo, 0, 'the same words are no step');
  type(mark, 'b'); type(mark, 'c');
  assert.deepEqual([press('undo'), press('undo'), press('redo'), press('redo'), mark.text.textContent], ['b', 'a', 'b', 'c', 'c']);
  mark.dataset.shapeType = 'highlight'; type(mark, '');
  assert.deepEqual([press('undo'), mark.isConnected], ['c', true], 'an emptied highlight stays, and its words come back');
  mark._labelText = 'by another hand';
  assert.deepEqual([press('undo'), notices], ['by another hand', ['undo:stale']], 'words changed since are not overwritten');
});
