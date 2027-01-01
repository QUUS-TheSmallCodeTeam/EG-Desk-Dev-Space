// The real person controls (Dock, memo tool, duplicate), close path and history steps run here; only the DOM and the card factory are small stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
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
// A whole function of the surface; empty when this source does not have it yet.
function fn(name) {
  const i = source.indexOf(`  function ${name}(`);
  return i < 0 ? '' : source.slice(i, source.indexOf('\n  }\n', i) + 5);
}
const NOTICE = '되돌릴 배치가 그 뒤에 바뀌어서 건너뛰었습니다.';

function desk() {
  const cards = new Map(), handlers = {}, notices = [], frames = [], timers = [];
  let selected = [], refuse = null;
  const layer = { id: 'egd-canvas-layer', insertBefore() {}, get children() { return [...cards.values()]; } };
  const dock = { id: 'egd-dock', appendChild() {} };
  const viewport = { focus() { document.activeElement = viewport; } };
  const dockButton = { matches: () => false, closest: q => (q.includes('#egd-dock') ? {} : null) };
  const document = { documentElement: {}, body: {}, activeElement: null,
    getElementById: id => (id === 'egd-board-notice' ? shown : id === dock.id ? dock : id === layer.id ? layer : id === 'egd-canvas-viewport' ? viewport : cards.get(id) || null),
    querySelector: q => [...cards.values()].find(card => q === `.egd-${card.type}-card`) || null,
    querySelectorAll: q => (q.includes('selected') ? selected : q === '.egd-memo-card' ? [...cards.values()].filter(card => card.type === 'memo') : [...cards.values()]) };
  let shown = null; // the notice on screen
  const hands = [], keydowns = [], window = { addEventListener: (key, fn, opts) => { if (opts?.once) hands.push({ key, fn, opts }); else handlers[key] = fn; }, removeEventListener() {}, requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {} };
  class MutationObserver { observe() {} disconnect() {} }
  const rectOf = card => (card?.isConnected ? { ...card.geometry } : null);
  const raw = CanvasConnectors.createCanvasConnectorStore();
  const frameStore = createEntityFrameStore({ getCardRect: id => rectOf(cards.get(id)) });
  const state = { codex: {}, agenda: {}, surface: {}, boards: { projections: {} }, canvasGroups: [], panTarget: { x: 0, y: 0 }, zoomTarget: 1, setCanvasViewportTarget: view => { state.panTarget = { ...view.pan }; state.zoomTarget = view.zoom; }, canvasLayoutHistory: CanvasLayout.createLayoutHistory(),
    groupableCanvasIds: () => [...cards.keys()],
    canvasConnectors: { list: raw.listConnectors, add: raw.addConnector, remove: raw.removeConnector, update: raw.updateConnector, serialize: raw.serialize, syncAll() {},
      removeForTarget: raw.removeConnectorsForTarget },
    entityFrames: { getFrame: frameStore.getFrame, getFrameForCard: frameStore.getFrameForCard, unbindCard: id => frameStore.unbindCardFromFrame(null, id),
      serialize: frameStore.serialize, hydrate: frameStore.hydrate, removeFrame: id => { const ok = frameStore.removeFrame(id); raw.removeConnectorsForTarget('frame', id); return ok; },
      restoreFrame: spec => frameStore.promoteSubjectToFrame({ skipLeftNudge: true, ...spec }), syncAll() {} } };
  function open(record) {
    if (refuse === record.id) throw new Error('refused');
    const card = { id: record.id, type: record.type || 'memo', geometry: { ...record.geometry }, text: record.text, isConnected: true, dataset: {}, style: {},
      parentElement: layer, classList: { contains: name => name === 'egd-canvas-card' || name === `egd-${record.type || 'memo'}-card` }, contains: () => false,
      remove() { this.isConnected = false; if (cards.get(this.id) === this) cards.delete(this.id); } };
    if (card.type === 'memo') {
      card._memoRecord = record.memo || MemoState.createMemoRecord({ id: `memo-${card.id}`, point: card.geometry, now: 1 });
      Object.defineProperties(card, { offsetLeft: { get: () => card.geometry.x }, offsetTop: { get: () => card.geometry.y } });
    }
    cards.set(card.id, card);
    return card;
  }
  const deps = { ViewportExtras, state, document, window, layer, MutationObserver, CanvasLayout, CanvasConnectors, history: state.canvasLayoutHistory, cloneJson: structuredClone,
    boardNotice: text => { notices.push(text); shown = { firstChild: { textContent: text }, remove() { shown = null; } }; },
    boardDoneNotice: text => { if (!/보드(로|를) 저장했습니다/.test(text)) deps.boardNotice(text); }, console: { warn() {} }, TAG: '', viewport, placementMenu: null, placementDialog: null,
    serializeCardState: ({ id, type, geometry, text, _memoRecord }) => ({ id, type, geometry: { ...geometry }, text, memo: _memoRecord }), restoreCardFromState: open,
    spawnVisualWidgetCard: ({ id, geometry }) => open({ id, type: 'widget', geometry }),
    persistentEntityGeometry: card => card.geometry, applyPersistentEntityGeometry: (card, next) => Object.assign(card.geometry, next), rectOf,
    safeViewportWorldRect: () => ({ left: -9999, right: 9999, top: -9999, bottom: 9999 }), MemoState, cardLabelForViewportRail: card => card.id, syncMemoCardFrame() {}, renderMemoCard() {}, syncMemoCardPosition() {}, syncMemoLinkUi() {}, syncRestoredMemoReferences() {}, markAgendaDirty() {}, scheduleDeskSessionSave() {},
    refreshDeskMinimap() {}, isCardFullscreen: () => false, exitCardFullscreen() {}, ErrorText: { extractErrorText: () => '' }, unregisterSourceRefCard() {}, setActiveEntity() {}, syncOntologyPresentationState() {},
    groupableCards: () => [...cards.values()], liveCards: () => [...cards.values()], arrangeUI: null, VIEW_BAR_FOCUS_SELECTOR: '.none', listenUndo: (key, fn) => keydowns.push(fn), isDeskCanvasCard: card => !!card?.isConnected,
    el: () => ({ dataset: {}, style: {}, isConnected: true, remove() {} }) };
  let seq = 0;
  let reveal = null;
  const fresh = (type, extra = {}) => {
    const card = open({ id: `${type}-${++seq}`, type, text: '', geometry: { x: seq * 200, y: 0, width: 100, height: 80 }, ...extra });
    if (reveal) { const to = reveal; window.setTimeout(() => { state.panTarget = { ...to }; }, 0); }
    return card;
  };
  const single = type => document.querySelector(`.egd-${type}-card`) || fresh(type);
  Object.assign(deps, { setDockTool() {}, closeDockMenu() {}, openDockMenu() {}, deleteSelectedEntities() {}, dismissChatReturnCue() {}, toggleHUD() {}, closeWidgetMenu() {},
    spawnBrowserCard: () => fresh('browser'), spawnTerminalCard: () => fresh('terminal'), spawnMemoFromDock: () => fresh('memo'),
    spawnFileCard: () => single('file'), spawnSettingsCard: () => single('settings'), spawnOntologyMapCard: () => single('ontology'), spawnCodexChatCard: () => single('chat'),
    openBoardProjectFile: async () => ({ status: 'opened', cardId: single('file').id }), focusCanvasCard() {}, revealOpenCanvasCard() {},
    servicesRef: () => ({ appinfo: { OS: 'Darwin' } }), closeRailSearchPanel() {}, codexBridge: {}, activeThread: {}, message: {},
    openAnswerResultCard: () => new Promise(done => { deps.answer = () => done(fresh('result')); }),
    browserPopupSource: () => deps.source, browserPopupExternalAllowed: () => true, source: { id: 'page', dataset: {} },
    browserCardControl: (card, action, how) => { if (action === 'duplicate') fresh('browser'); else deps.controlled?.(card, action, how); } });
  state.railSearch = {};
  const api = new Function(...Object.keys(deps), `
    ${section('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
    ${section('  function closeCanvasCard(card, cleanup) {', '  // CU-05: Ctrl+Alt+Shift+.')}
    ${section('    const frames = new Map();\n    let frameRaf = 0;', '    // Members move through many paths')}
    ${section('    const viewBarHasFocus =', '    // Sync Layer-2 chrome bar, overlays, frames, and connectors immediately after a window-header keyboard move').replace("window.addEventListener('keydown'", "listenUndo('keydown'")}
    ${section('  function openFileFromUserAction() {', '  // ============ Bottom: Dock')}
    ${['memoCards', 'memoAnchorCandidates', 'memoLinkStep', 'applyMemoLinkStep', 'relinkMemoTo', 'updateMemoRecord', 'recordConnectorStep', 'applyConnectorStep', 'editEntityFrame'].map(fn).join('\n')}
    ${/^  const memoTies = .*$/m.exec(source)?.[0] || ''}
    ${/^  const connectorTie = .*$/m.exec(source)?.[0] || ''}
    const persistConnectors = () => {}, syncMemoTethers = () => {};
    const lineChanged = ({ before, after }) => {${handler('const controller = CanvasConnectors.createCanvasConnectorController({', ' => {\n        persistConnectors();')}};
    const unlink = (root, choice, close = () => {}, anchor = null, ev = { stopPropagation() {} }) => {${handler("testid: 'memo-unlink'", 'onclick: (ev) => {')}};
    const dock = (item, kind = 'left', ev = { currentTarget: null }) => {${handler("...(item.id === 'shelf' ? { testid: 'file-dock-open' }", 'onclick: (ev) => {')}};
    const memoTool = (ev = { currentTarget: null }) => {${handler("testid: 'design-tool-memo'", 'onclick: (ev) => {')}};
    const duplicate = (card, ev = { stopPropagation() {} }) => {${handler("browserToolbarButton('duplicate', {", 'onclick: (ev) => {')}};
    ${section('  function installDeskCloseShortcut() {', '    // A capturing listener also sees the unload').replace("window.addEventListener('keydown'", "listenUndo('close'")} return onKeyDown; }
    ${['executeRailSearchResult', 'openUrlInBrowserCard', 'spawnBrowserPopup'].map(fn).join('\n')}
    const closedByPage = card => { const xulBrowser = {}; card._popupOpenerCardId ||= 'page'; card._reportPopupClosed = () => {}; ((ev) => {${handler('const onBrowserWindowClose = ', '(ev) => {')}})({ target: xulBrowser, preventDefault() {}, stopPropagation() {} }); };
    const fromLibrary = (url, { background }) => {${handler('const nextSession = createBrowserLibraryRouting({', 'openCard: (url, { background }) => {')}};
    const keepAsCard = (ev = { preventDefault() {}, stopPropagation() {} }) => { const thread = activeThread; ${handler('const keepAsCard = ', '(thread, message, ev) => {')}};
    const { openWeb } = { ${/\n      (openWeb: .*),\n/.exec(source)[1]} };
    const saveCurrentAgendaState = ({ memberIds }) => ({ cards: memberIds }), newAgendaId = () => 'board-1';
    const BoardDraw = { containedViewIds: () => [], parentBoardForRect: () => null }, boardDrawRegions = () => [], canSaveLocalBoardView = () => true;
    ${['recordBoardMade', 'boardDrawCommit'].map(fn).join('\n')}
    const chooseBoardScope = (name, included) => { const candidates = () => [...included].map(id => ({ id })), close = () => {}, render = () => {}, error = {}, ev = { preventDefault() {} };
      (() => {${handler('const commitScope = ', 'ev => {')}})(); };
    const closeKey = installDeskCloseShortcut();
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    return { closeCanvasCard, reopenNewest, renderGroupFrames, dock, memoTool, duplicate, relinkMemoTo, unlink, updateMemoRecord, closeKey, executeRailSearchResult, openUrlInBrowserCard, spawnBrowserPopup, editEntityFrame, closedByPage, fromLibrary, keepAsCard, openWeb, lineChanged, boardDrawCommit, chooseBoardScope,
      recordConnectorStep: typeof recordConnectorStep === 'function' ? recordConnectorStep : undefined };
  `)(...Object.values(deps));
  const settle = () => { api.renderGroupFrames(); while (frames.length) frames.shift()(); while (timers.length) { const item = timers.shift(); if (!item.ms) item.fn(); } };
  const settled = async () => { for (let i = 0; i < 12; i += 1) await null; settle(); };
  // The keyboard path, with the focus where the person left it.
  const key = (shiftKey, active = null) => { let taken = false; document.activeElement = active;
    keydowns[0]({ key: 'z', code: 'KeyZ', metaKey: true, shiftKey, preventDefault() { taken = true; }, stopImmediatePropagation() {} }); settle(); return taken; };
  return { deps, notice: () => shown?.firstChild.textContent || '', lineStore: raw, fresh, reveal: to => { reveal = to; }, camera: () => [state.panTarget.x, state.panTarget.y, state.zoomTarget].join(' '),
    hand: key => { for (const item of hands.splice(0)) if (item.key === key && !item.opts.signal?.aborted) item.fn(); },
    closeKey: (id, isTrusted = true) => { state.activeEntityId = id; api.closeKey({ key: 'w', code: 'KeyW', metaKey: true, repeat: false, isTrusted, preventDefault() {}, stopImmediatePropagation() {} }); settle(); },
    state, cards, notices, settled, key, document, dockButton,
    dock: async id => { api.dock({ id }); await settled(); }, memoTool: async () => { api.memoTool(); await settled(); },
    duplicate: async id => { api.duplicate(cards.get(id)); await settled(); }, history: state.canvasLayoutHistory, api, open, settle,
    add: (id, x, type = 'memo') => open({ id, type, text: id, geometry: { x, y: 0, width: 100, height: 80 } }),
    link: (id, from, to, kind = 'card') => assert.ok(state.canvasConnectors.add({ id, from: { kind: 'card', id: from, side: 'right' }, to: { kind, id: to }, label: id }).ok),
    group: (id, ...viewIds) => { state.canvasGroups = CanvasLayout.normalizeCanvasGroups([...state.canvasGroups, { id, viewIds }]); },
    frame: (id, ...cardIds) => frameStore.promoteSubjectToFrame({ frameId: id, subjectId: id, label: id, cardIds }), removeFrame: id => frameStore.removeFrame(id), frameStore,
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

const ids = w => w.ids().join(' ');
test('the duplicated browser is what undo closes, not the older chart; redo puts it back in place', async () => {
  const w = desk();
  w.add('b', 0, 'browser'); w.add('chart', 200, 'widget');
  w.state.recordAtomicUndoGroup('make', { before: {}, after: { createdCards: [{ id: 'chart', kind: 'widget', widget: {}, geometry: { x: 200, y: 0, width: 100, height: 80 } }] } });
  await w.duplicate('b');
  assert.equal(ids(w), 'b browser-1 chart');
  const at = { ...w.cards.get('browser-1').geometry };
  for (let i = 0; i < 2; i += 1) {
    assert.ok(w.key(false)); assert.equal(ids(w), 'b chart');
    assert.ok(w.key(true)); assert.equal(ids(w), 'b browser-1 chart'); assert.deepEqual(w.cards.get('browser-1').geometry, at);
  }
  w.key(false); w.key(false); assert.equal(ids(w), 'b');
  assert.deepEqual(w.notices, []);
});
test('every card the Dock, the new card menu and the memo tool open is one step', async () => {
  for (const [id, type] of [['browser'], ['terminal'], ['settings'], ['shelf', 'file'], ['ide', 'file'], ['memo'], ['ontology'], ['chat']]) {
    const w = desk(); w.add('a', 0); w.move('a', 50);
    await w.dock(id); assert.equal(w.cards.size, 2, id); assert.ok([...w.cards.values()].some(card => card.type === (type || id)));
    w.undo(); assert.equal(ids(w), 'a', id); assert.equal(w.cards.get('a').geometry.x, 50, id);
    w.redo(); assert.equal(w.cards.size, 2, id);
  }
  const w = desk(); w.add('a', 0); w.move('a', 50);
  await w.memoTool(); w.undo(); assert.equal(ids(w), 'a'); assert.equal(w.cards.get('a').geometry.x, 50);
});
test('text typed into the new memo comes back, and a move after opening is undone first', async () => {
  const w = desk(); await w.dock('memo');
  w.cards.get('memo-1').text = '납기 확인'; w.move('memo-1', 700);
  w.undo(); assert.equal(w.cards.get('memo-1').geometry.x, 200);
  w.undo(); assert.equal(ids(w), '');
  w.redo(); assert.equal(w.cards.get('memo-1').text, '납기 확인'); assert.equal(w.cards.get('memo-1').geometry.x, 200);
  w.redo(); assert.equal(w.cards.get('memo-1').geometry.x, 700);
  await w.dock('memo'); w.undo(); assert.equal(ids(w), 'memo-1');
});
test('focusing an open chat, restoring and an Agent-made card add no step', async () => {
  const w = desk(); w.add('c', 0, 'chat');
  await w.dock('chat'); assert.equal(w.history.canUndo(), false);
  w.state.agenda.restoreInProgress = true; await w.dock('browser'); w.state.agenda.restoreInProgress = false;
  w.add('by-agent', 900); await w.settled();
  assert.equal(w.history.canUndo(), false);
  await w.dock('memo'); assert.deepEqual(w.history.size(), { undo: 1, redo: 0 });
});
test('a card opened, closed by hand and undone twice goes back to before it was opened', async () => {
  const w = desk(); await w.dock('memo'); w.close('memo-1');
  w.undo(); assert.equal(ids(w), 'memo-1');
  w.undo(); assert.equal(ids(w), '');
  w.redo(); assert.equal(ids(w), 'memo-1');
  w.redo(); assert.equal(ids(w), '');
  assert.deepEqual(w.notices, []);
});
test('a window that asks first keeps its step when the person says no, and closes on yes', async () => {
  const w = desk(); w.add('a', 0); w.move('a', 50); await w.dock('terminal');
  const card = w.cards.get('terminal-1'); let answer = false, asked = 0;
  card._beforeClose = async () => { asked += 1; return answer; };
  w.undo(); await w.settled();
  assert.equal(asked, 1); assert.equal(ids(w), 'a terminal-1'); assert.deepEqual(w.history.size(), { undo: 2, redo: 0 });
  answer = true; w.undo(); await w.settled();
  assert.equal(asked, 2); assert.equal(ids(w), 'a'); assert.deepEqual(w.history.size(), { undo: 1, redo: 1 });
  w.redo(); assert.equal(ids(w), 'a terminal-1');
});
test('an opened card that is gone another way is announced and the older step is still there', async () => {
  const w = desk(); w.add('a', 0); w.move('a', 50); await w.dock('memo');
  w.api.closeCanvasCard(w.cards.get('memo-1'));
  w.undo(); assert.deepEqual(w.notices, [NOTICE]); assert.equal(w.cards.get('a').geometry.x, 50);
  w.undo(); assert.equal(w.cards.get('a').geometry.x, 0);
});
test('undo works from the Dock button that opened the card, never from a text field', async () => {
  const at = selector => ({ matches: () => false, classList: { contains: () => false }, closest: q => (q.includes(selector) ? {} : null) });
  const w = desk(); await w.dock('terminal');
  assert.equal(w.key(false, at('input')), false); assert.equal(ids(w), 'terminal-1');
  assert.ok(w.key(false, at('#egd-dock'))); assert.equal(ids(w), '');
  assert.ok(w.key(true, at('#egd-dock'))); assert.equal(ids(w), 'terminal-1');
});
test('a web card opened from the Dock takes the keys in its address, and undo still closes it until something is written there', async () => {
  const w = desk(), asked = [], on = {};
  // The real focus of the address, over a field that stands in for the one on the card.
  const address = { matches: () => false, classList: { contains: () => false }, closest: q => (q.includes('input') ? address : null), selected: 0,
    addEventListener(type, run) { (on[type] ||= []).push(run); }, focus(options) { this.how = options; w.document.activeElement = this; }, select() { this.selected += 1; } };
  const fire = type => on[type].forEach(run => run());
  w.deps.controlled = (card, action, how) => { asked.push([card.id, action]); w.focusAddress = new Function('card', 'urlInput',
    `${section('    const focusBrowserAddress = ', '    card._browserControls = {')}
    ${section("    for (const type of ['input', 'blur']) urlInput.addEventListener(", "    urlInput.addEventListener('copy'")} return focusBrowserAddress;`)(card, address); w.focusAddress(how); };
  await w.dock('browser');
  assert.deepEqual(asked, [['browser-1', 'focusAddress']]);
  assert.equal(w.document.activeElement, address); assert.equal(address.selected, 1); assert.deepEqual(address.how, { preventScroll: true });
  assert.ok(w.key(false, address)); assert.equal(ids(w), '');
  // Written in, or left and come back to: the field has its own undo again.
  for (const type of ['input', 'blur']) {
    for (const list of Object.values(on)) list.length = 0;
    await w.dock('browser'); const open = ids(w); assert.notEqual(open, '');
    fire(type); assert.equal(w.key(false, address), false, type); assert.equal(ids(w), open);
    assert.ok(w.key(false, w.dockButton)); assert.equal(ids(w), '');
  }
  // The key for the address of a card that was open already changes nothing about undo.
  await w.dock('browser'); fire('blur'); w.focusAddress(); assert.equal(w.key(false, address), false);
});
test('undo takes back a drawing or a move while a tool of the Dock still has the focus', () => {
  const tool = { matches: () => false, classList: { contains: () => false }, closest: q => (q.includes('#egd-dock') ? {} : null) };
  const w = desk(); w.add('a', 0); w.move('a', 50);
  assert.ok(w.key(false, tool)); assert.equal(w.cards.get('a').geometry.x, 0);
  assert.ok(w.key(true, tool)); assert.equal(w.cards.get('a').geometry.x, 50);
});
test('after undoing from the Dock button the next press goes on to the older step', async () => {
  const w = desk(); w.add('a', 0); w.move('a', 50); await w.dock('terminal');
  assert.ok(w.key(false, w.dockButton)); assert.equal(ids(w), 'a');
  assert.ok(w.key(false, w.document.activeElement)); assert.equal(w.cards.get('a').geometry.x, 0);
  assert.ok(w.key(true, w.document.activeElement)); assert.ok(w.key(true, w.document.activeElement));
  assert.equal(ids(w), 'a terminal-1'); assert.equal(w.cards.get('a').geometry.x, 50);
});

// What a memo is tied to: the window it is pinned to, then its extra lines.
const ties = (w, id = 'm') => { const { anchor, links } = w.cards.get(id)._memoRecord; return [anchor.cardId || anchor.kind, ...links.map(link => link.targetViewId)].join(' '); };
test('linking and unlinking a memo are the step undo takes, not an older close', () => {
  const w = desk(); w.add('m', 0); w.add('chart', 200, 'widget'); w.add('old', 500, 'widget'); w.close('old');
  const m = w.cards.get('m');
  w.api.relinkMemoTo(m, w.cards.get('chart'), 'link'); assert.equal(ties(w), 'canvas chart');
  w.api.unlink(m, { kind: 'link', targetId: 'chart' }); assert.equal(ties(w), 'canvas');
  for (let i = 0; i < 2; i += 1) {
    assert.ok(w.undo()); assert.equal(ties(w), 'canvas chart'); assert.ok(w.undo()); assert.equal(ties(w), 'canvas');
    assert.equal(ids(w), 'chart m');
    assert.ok(w.redo()); assert.equal(ties(w), 'canvas chart'); assert.ok(w.redo()); assert.equal(ties(w), 'canvas');
  }
  w.undo(); w.undo(); w.undo(); assert.equal(ids(w), 'chart m old');
  assert.deepEqual(w.notices, []);
});
test('a memo pinned to a window goes back to its fixed place and to the window it was on before', () => {
  const w = desk(); w.add('m', 0); w.add('a', 200, 'widget'); w.add('b', 400, 'widget');
  const m = w.cards.get('m');
  w.api.relinkMemoTo(m, w.cards.get('a')); const onA = m._memoRecord.anchor;
  w.api.relinkMemoTo(m, w.cards.get('b')); w.api.unlink(m, { kind: 'anchor' });
  assert.equal(ties(w), 'canvas');
  w.undo(); assert.equal(ties(w), 'b'); w.undo(); assert.deepEqual(m._memoRecord.anchor, onA);
  w.undo(); assert.deepEqual(m._memoRecord.anchor, { kind: 'canvas', x: 0, y: 0 });
  w.redo(); assert.deepEqual(m._memoRecord.anchor, onA); w.redo(); w.redo(); assert.equal(ties(w), 'canvas');
});
test('undoing a link keeps the text written since and the place of the memo', () => {
  const w = desk(); w.add('m', 0); w.add('a', 200, 'widget'); const m = w.cards.get('m');
  w.api.relinkMemoTo(m, w.cards.get('a'));
  w.api.updateMemoRecord(m, MemoState.editMemoText(m._memoRecord, '납기 확인')); m.geometry.x = 30;
  w.undo(); assert.equal(m._memoRecord.text, '납기 확인'); assert.deepEqual(m._memoRecord.anchor, { kind: 'canvas', x: 30, y: 0 });
});
test('a link outlives closing and reopening its memo; choosing the same window again adds no step', () => {
  const w = desk(); w.add('m', 0); w.add('a', 200, 'widget');
  w.api.relinkMemoTo(w.cards.get('m'), w.cards.get('a'), 'link'); w.api.relinkMemoTo(w.cards.get('m'), w.cards.get('a'), 'link');
  assert.equal(w.history.size().undo, 1);
  w.close('m'); w.undo(); assert.equal(ties(w), 'canvas a'); w.undo(); assert.equal(ties(w), 'canvas');
  w.redo(); assert.equal(ties(w), 'canvas a');
});
test('a tie changed by something else since is announced, not overwritten', () => {
  const w = desk(); w.add('m', 0); w.add('a', 200, 'widget'); w.add('b', 400, 'widget'); const m = w.cards.get('m');
  w.api.relinkMemoTo(m, w.cards.get('a'), 'link');
  w.api.updateMemoRecord(m, MemoState.linkMemo(m._memoRecord, 'b', 'b'));
  w.undo(); assert.deepEqual(w.notices, [NOTICE]); assert.equal(ties(w), 'canvas a b');
});

test('a card closed with the close key comes back as one step, like one closed with its close button', () => {
  const w = desk(); w.add('a', 0); w.add('b', 200); w.move('b', 250); w.link('line', 'a', 'b');
  w.closeKey('b'); assert.equal(ids(w), 'a');
  w.undo(); assert.equal(ids(w), 'a b'); assert.equal(w.cards.get('b').geometry.x, 250); assert.deepEqual(w.links(), ['line']);
  w.redo(); assert.equal(ids(w), 'a'); w.undo(); w.undo(); assert.equal(w.cards.get('b').geometry.x, 200);
  assert.deepEqual(w.notices, []);
});
test('the close key keeps its step through a question, and a scripted key adds none', async () => {
  const w = desk(); w.add('a', 0); let answer = false; w.cards.get('a')._beforeClose = async () => answer;
  w.closeKey('a'); await w.settled(); assert.equal(ids(w), 'a'); assert.equal(w.history.size().undo, 0);
  answer = true; w.closeKey('a'); await w.settled(); assert.equal(ids(w), ''); w.undo(); assert.equal(ids(w), 'a');
  const x = desk(); x.add('a', 0); x.closeKey('a', false); assert.equal(ids(x), ''); assert.equal(x.history.size().undo, 0);
});
test('an answer kept as a card, a search result and a pressed link are each the step undo takes', async () => {
  const link = { hasValidUserGestureActivation: true };
  for (const [name, open] of [
    ['answer', w => { w.api.keepAsCard(); w.deps.answer(); }],
    ['search', w => w.api.executeRailSearchResult({ type: 'web', execute: () => w.fresh('browser') })],
    ['link in an answer', w => w.api.openWeb('https://example.test/')],
    ['link in a page', w => w.api.spawnBrowserPopup({ spec: 'https://example.test/' }, link, null, { deferInitialLoad: true })],
  ]) {
    const w = desk(); w.add('a', 0); w.add('old', 200); w.close('old');
    open(w); await w.settled(); assert.equal(w.cards.size, 2, name);
    w.undo(); assert.equal(ids(w), 'a', name); w.redo(); assert.equal(w.cards.size, 2, name);
    w.undo(); w.undo(); assert.equal(ids(w), 'a old', name);
  }
});
test('undo works from the link in an answer that opened the card and then goes on to the older step; another link takes none', async () => {
  const link = () => ({ matches: q => q === 'a, button', closest: q => (q.includes('.egd-chat-card-body') ? {} : null) });
  const w = desk(); w.add('a', 0); w.move('a', 50); const pressed = link(), other = link();
  w.document.activeElement = pressed; w.api.openWeb('https://example.test/'); await w.settled(); assert.equal(w.cards.size, 2);
  assert.ok(!w.key(false, other)); assert.equal(w.cards.size, 2);
  assert.ok(w.key(false, pressed)); assert.equal(ids(w), 'a');
  assert.ok(w.key(false, w.document.activeElement)); assert.equal(w.cards.get('a').geometry.x, 0);
});
test('after a search opened a card the keys are with the Desk; a search that opened nothing leaves them', async () => {
  const w = desk(), field = { value: 'x', matches: () => false, closest: () => ({}) }; w.document.querySelector = () => field; w.document.activeElement = field;
  w.api.executeRailSearchResult({ type: 'card', execute: () => true }); await w.settled(); assert.equal(w.document.activeElement, field);
  w.api.executeRailSearchResult({ type: 'web', execute: () => w.fresh('browser') }); await w.settled();
  assert.ok(w.key(false, w.document.activeElement)); assert.equal(w.cards.size, 0);
});
test('a card already open that a search chose takes the keys as a press on it does', async () => {
  const w = desk(), field = { value: 'x', matches: () => false, closest: () => ({}) }; w.add('a', 0); w.add('b', 200); w.document.querySelector = () => field;
  // What choosing a card on the Desk leaves behind, also when that card was the chosen one already.
  const pick = id => () => { w.state.activeEntityId = id; w.state.canvasSelectionRevision = (w.state.canvasSelectionRevision || 0) + 1; };
  const run = async (type, key, execute) => { w.document.activeElement = field; w.api.executeRailSearchResult({ type, key, execute }); await w.settled(); return w.document.activeElement; };
  const viewport = w.document.getElementById('egd-canvas-viewport');
  assert.equal(await run('card', 'card:a', pick('a')), viewport);
  assert.equal(await run('card', 'card:a', pick('a')), viewport);
  assert.equal(await run('tool', 'action:settings', pick('b')), viewport);
  // In the side panel its title row takes them, and the card chosen on the Desk stays out of it.
  const title = { focus(options) { assert.deepEqual(options, { preventScroll: true }); w.document.activeElement = title; } };
  Object.assign(w.cards.get('b'), { classList: { contains: name => name === 'egd-side-dock-card' }, querySelector: () => title });
  assert.equal(await run('card', 'card:b', () => {}), title);
  // Another Desk and a card that is gone leave the words where they are typed; a place that took the keys itself keeps them.
  assert.equal(await run('agenda', 'agenda:x', pick('a')), field);
  assert.equal(await run('card', 'card:gone', () => {}), field);
  const composer = {}; assert.equal(await run('thread', 'thread:x', () => { pick('a')(); w.document.activeElement = composer; }), composer);
  assert.equal(await run('thread', 'thread:x', () => { pick('a')(); Promise.resolve().then(() => { w.document.activeElement = composer; }); }), composer);
});
test('cards another Desk brings, a window without a press and one an Agent pressed open add no step', async () => {
  for (const open of [
    w => w.api.executeRailSearchResult({ type: 'agenda', execute: () => w.fresh('browser') }),
    w => w.api.spawnBrowserPopup({ spec: 'https://example.test/' }, {}, null, { deferInitialLoad: true }),
    w => { w.deps.source.dataset = { egdAgentControl: 'operating' }; w.api.spawnBrowserPopup({ spec: 'https://example.test/' }, { hasValidUserGestureActivation: true }, null, { deferInitialLoad: true }); },
  ]) { const w = desk(); open(w); await w.settled(); assert.equal(w.cards.size, 1); assert.equal(w.history.size().undo, 0); }
});
test('closing or undoing the card just opened takes the camera back to where it was; redo shows the card again', async () => {
  for (const close of [w => w.undo(), w => w.close('terminal-1'), w => w.closeKey('terminal-1')]) {
    const w = desk(); w.add('a', 0); w.reveal({ x: -400, y: 30 });
    await w.dock('terminal'); assert.equal(w.camera(), '-400 30 1');
    close(w); assert.equal(ids(w), 'a'); assert.equal(w.camera(), '0 0 1');
  }
  const w = desk(); w.reveal({ x: -400, y: 30 }); await w.dock('terminal');
  for (let i = 0; i < 2; i += 1) { w.undo(); assert.equal(w.camera(), '0 0 1'); w.redo(); assert.equal(w.camera(), '-400 30 1'); }
});
test('a card a link in a page opened takes the camera back too', async () => {
  const w = desk(); w.reveal({ x: -400, y: 30 });
  w.api.spawnBrowserPopup({ spec: 'https://example.test/' }, { hasValidUserGestureActivation: true }, null, { deferInitialLoad: true }); await w.settled();
  assert.equal(w.camera(), '-400 30 1'); w.undo(); assert.equal(w.cards.size, 0); assert.equal(w.camera(), '0 0 1');
});
test('a camera the person moved stays where they put it', async () => {
  const w = desk(); w.reveal({ x: -400, y: 30 });
  await w.dock('terminal'); w.state.panTarget = { x: -500, y: 30 }; w.close('terminal-1'); assert.equal(w.camera(), '-500 30 1');
  const x = desk(); x.reveal({ x: -400, y: 30 }); await x.dock('terminal'); x.state.zoomTarget = 0.8; x.undo(); assert.equal(x.camera(), '-400 30 0.8');
  // Moved while a slow answer card was still on its way.
  const y = desk(); y.reveal({ x: -400, y: 30 }); y.api.keepAsCard(); y.hand('wheel'); y.state.panTarget = { x: 70, y: 0 }; y.deps.answer(); await y.settled();
  y.undo(); assert.equal(y.cards.size, 0); assert.equal(y.camera(), '-400 30 1');
});
test('several cards opened in a row walk the camera back one at a time', async () => {
  const w = desk(); w.reveal({ x: -100, y: 0 }); await w.dock('browser'); w.reveal({ x: -300, y: 0 }); await w.dock('terminal');
  w.undo(); assert.equal(w.camera(), '-100 0 1'); w.undo(); assert.equal(w.camera(), '0 0 1');
});

// The real duplicate and menu code of a browser card, with its real placement.
function browserMenu({ size = { width: 420, height: 300 }, room = 1440, more = {} } = {}) {
  const document = { body: {}, activeElement: null, getElementById: id => (id === 'egd-canvas-viewport' ? viewport : null), querySelector: () => null, querySelectorAll: () => [card], documentElement: { appendChild(node) { node.isConnected = true; } } };
  const node = extra => ({ isConnected: true, querySelector: () => null, style: {}, dataset: {}, setAttribute() {}, addEventListener() {}, removeEventListener() {}, contains: () => false, focus() { document.activeElement = this; },
    remove() { this.isConnected = false; document.activeElement = document.body; }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 9, bottom: 9 }), ...extra });
  const viewport = node(), address = node(), menuButton = node(), card = node({ geometry: { x: 40, y: 40, ...size } }), copy = node({ querySelector: () => address });
  let placed = null;
  const deps = { document, card, menuButton, SurfaceState, window: { addEventListener() {}, removeEventListener() {}, setTimeout() {} }, browserState: { uri: 'https://example.test/' }, state: { codex: {} },
    el: (tag, attrs = {}, ...children) => node({ ...attrs, children, append(...added) { this.children.push(...added); } }), persistentEntityGeometry: item => item.geometry, safeViewportWorldRect: () => ({ left: 0, top: 0, right: room, bottom: 800 }),
    viewportToCanvasPoint: () => null, resolveFloatingMenuPlacement: () => ({ left: 0, top: 0 }), browserToolGrantFor: () => null, isCardFullscreen: () => false, boardNotice: text => assert.fail(text), ...more };
  const api = new Function(...Object.keys(deps), 'copied', `let browserMenuPanel = null;
    ${fn('resolveCanvasCardPlacement')}
    const spawnBrowserCard = (url, options = {}) => { const placement = options.firstUse${section('\n      ? { x: 0, y: 0, width: window.innerWidth', '\n    const deskWindow = spawnDeskWindowShell({')} return copied(placement); };
    ${section('    const duplicateBrowser = () => spawnBrowserCard(', '    const selectBrowserForChat =')}
    const selectBrowserForChat = () => {};
    ${section('    const showBrowserMenu =', '    card._browserState =')}
    return { showBrowserMenu, spawnBrowserCard };`)(...Object.values(deps), placement => { placed = placement; return copy; });
  return { api, document, viewport, address, placed: () => placed, pick: detail => { api.showBrowserMenu().children[0].onclick({ detail, stopPropagation() {} }); } };
}
test('a duplicate opens at the size of its original, also a small one, a tall one and one wider than the window', () => {
  for (const size of [{ width: 420, height: 300 }, { width: 700, height: 1100 }, { width: 1900, height: 500 }]) {
    const m = browserMenu({ size }); m.pick(1);
    assert.deepEqual({ width: m.placed().width, height: m.placed().height }, size);
  }
  const m = browserMenu(); m.api.spawnBrowserCard('about:blank');
  const usual = SurfaceState.canvasViewSize('browser', { width: 1440, height: 800 });
  assert.deepEqual([m.placed().width, m.placed().height], [usual.width, usual.height], 'a new browser card keeps the usual size');
});
test('with two conversations on the Desk, the menu of a web card says which one it is handed to; with one it says no name', () => {
  const lines = (cards, title) => {
    const m = browserMenu({ more: { state: { codex: { activeThreadId: 'b' } }, chatCardsOnDesk: () => cards, getCodexThreadById: (codex, id) => ({ id, title }), browserToolGrantFor: () => ({ permission: 'interact' }),
      ChatState: { clientThreadBinding: thread => thread.id, roomShownName: thread => thread.title } } });
    return m.api.showBrowserMenu().children.map(item => item.children.join('')).filter(text => /대화|조작/.test(text));
  };
  assert.deepEqual(lines([{}], '견적 비교'), ['대화에 읽기 첨부', '대화 조작 허용', '조작 허용 해제']);
  assert.deepEqual(lines([{}, {}], '견적 비교'), ['대화에 읽기 첨부 · 견적 비교', '대화 조작 허용 · 견적 비교', '조작 허용 해제 · 견적 비교']);
  assert.match(lines([{}, {}], '바다산업과 하늘테크의 설치비를 비교하고 정리해 줘')[1], /^대화 조작 허용 · 바다산업과 하늘테크의 설치비를…$/, 'a long name is cut and says so');
});
test('duplicating from the menu, with the pointer or the keyboard, leaves the keys with the Desk, not in the address field', () => {
  for (const detail of [1, 0]) { const m = browserMenu(); m.pick(detail); assert.equal(m.document.activeElement, m.viewport, `detail ${detail}`); }
});

// The real line controller and name editor over the same store and history; only the DOM nodes are stand-ins.
function lineDesk() {
  const w = desk(), store = w.lineStore, listeners = {};
  w.add('a', 0); w.add('b', 400); w.add('c', 800);
  class Node {
    constructor(tag) { Object.assign(this, { tag, style: {}, dataset: {}, children: [], attrs: {}, on: {}, isConnected: true, names: new Set() }); const names = this.names;
      this.classList = { add: (...list) => list.forEach(name => names.add(name)), remove: (...list) => list.forEach(name => names.delete(name)), contains: name => names.has(name),
        toggle: (name, force = !names.has(name)) => { if (force) names.add(name); else names.delete(name); return force; } }; }
    get className() { return [...this.names].join(' '); } set className(value) { this.names.clear(); for (const name of String(value).split(' ')) if (name) this.names.add(name); }
    get firstChild() { return this.children[0] || null; }
    setAttribute(key, value) { this.attrs[key] = String(value); if (key === 'class') this.className = value; }
    getAttribute(key) { return this.attrs[key] ?? null; } removeAttribute(key) { delete this.attrs[key]; }
    appendChild(child) { child.parentNode?.removeChild(child); child.parentNode = this; child.isConnected = true; this.children.push(child); return child; }
    insertBefore(child) { return this.appendChild(child); }
    removeChild(child) { this.children = this.children.filter(item => item !== child); child.parentNode = null; return child; }
    replaceChildren(...list) { for (const child of [...this.children]) child.remove(); list.forEach(child => this.appendChild(child)); }
    remove() { this.parentNode?.removeChild(this); this.isConnected = false; }
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); } removeEventListener() {} focus() {} select() {}
    fire(type, ev = {}) { for (const fn of [...(this.on[type] || [])]) fn({ type, button: 0, preventDefault() {}, stopPropagation() {}, ...ev }); w.settle(); }
    querySelectorAll(q) { return this.children.flatMap(child => [...((q[0] === '.' ? child.names.has(q.slice(1)) : child.tag === q) ? [child] : []), ...child.querySelectorAll(q)]); }
    querySelector(q) { return this.querySelectorAll(q)[0] || null; }
  }
  const layer = new Node('div'), views = Object.fromEntries(['a', 'b', 'c', 'F'].map(id => [id, new Node('div')]));
  const document = { createElement: tag => new Node(tag), createElementNS: (_ns, tag) => new Node(tag), querySelector: () => layer.querySelector('.egd-desk-connector-pill'), querySelectorAll: () => [] };
  const window = { addEventListener: (type, fn) => { (listeners[type] ||= new Set()).add(fn); }, removeEventListener: (type, fn) => listeners[type]?.delete(fn) };
  const rect = (kind, id) => (kind === 'frame' ? w.frameStore.getFrame(id)?.bounds || null : w.cards.get(id)?.geometry || null);
  let openName;
  const controller = CanvasConnectors.createCanvasConnectorController({ document, window, canvasLayer: layer, store, getTargetRect: rect, clientToWorld: (x, y) => ({ x, y }),
    listTargets: () => [...[...w.cards.keys()].map(id => ['card', id]), ...w.frameStore.listFrames().map(frame => ['frame', frame.frameId])].map(([kind, id]) => ({ kind, id, element: views[id], rect: rect(kind, id) })), onChange: change => w.api.lineChanged(change), onLabelEdit: line => openName(line) });
  const el = (tag, { class: name = '', value = '' } = {}) => Object.assign(new Node(tag), { className: name, value });
  openName = new Function('document', 'el', 'CSS', 'controller', 'store', 'persistConnectors', 'recordConnectorStep', `let inlineEditorEl = null, imeEndedAt = 0;
    const closeInlineLabelEditor = () => { inlineEditorEl?.remove(); inlineEditorEl = null; };
    ${section('    const openInlineLabelEditor = (connector) => {', '    const syncMemoTethers = () => {')} return openInlineLabelEditor;`)(document, el, { escape: String }, controller, store, () => {}, w.api.recordConnectorStep);
  for (const id of Object.keys(views)) controller.attachMagneticPorts(views[id], id === 'F' ? 'frame' : 'card', id);
  const press = (name, ev) => { controller.syncAll(); layer.querySelector(name).fire('click', ev); };
  return Object.assign(w, {
    lines: () => store.listConnectors().map(({ from, to, label, state, direction }) => `${from.id}>${to.id} ${label || '-'} ${state} ${direction}`).join(', '),
    drawTool(from, to) { controller.setConnectMode(true); for (const id of [from, to]) controller.handleTargetClickInConnectMode(w.frameStore.getFrame(id) ? 'frame' : 'card', id); controller.setConnectMode(false); w.settle(); },
    drawPort(from, to) {
      const at = w.cards.get(to)?.geometry || w.frameStore.getFrame(to).bounds, point = { clientX: at.x + (w.cards.has(to) ? 50 : 4), clientY: at.y + (w.cards.has(to) ? 40 : 4), preventDefault() {}, stopPropagation() {} };
      views[from].querySelectorAll('.egd-desk-port')[0].fire('pointerdown', { clientX: 0, clientY: 0 });
      for (const type of ['pointermove', 'pointerup']) for (const fn of [...(listeners[type] || [])]) fn({ type, ...point });
      w.settle();
    },
    cut: ev => press('.egd-conn-remove-btn', ev), mark: ev => press('.egd-desk-connector-dot', ev),
    name(text) { press('.egd-desk-connector-label-btn'); const input = layer.querySelector('.egd-conn-inline-input'); input.value = text; input.fire('input'); input.fire('keydown', { key: 'Enter' }); },
  });
}
const lineButton = { closest: q => (q === '.egd-desk-connector-pill' ? {} : null), matches: () => false, classList: { contains: () => false } };

test('a line drawn with the tool or from the edge of a card is one step, not the card closed long before', () => {
  for (const draw of ['drawTool', 'drawPort']) {
    const w = lineDesk(); w.close('c'); w[draw]('a', 'b');
    assert.equal(w.lines(), 'a>b - idle forward', draw);
    for (let i = 0; i < 2; i += 1) {
      assert.ok(w.key(false)); assert.equal(w.lines(), ''); assert.equal(ids(w), 'a b');
      assert.ok(w.key(true)); assert.equal(w.lines(), 'a>b - idle forward');
    }
    w.key(false); w.key(false); assert.equal(ids(w), 'a b c'); assert.deepEqual(w.notices, []);
  }
});
test('naming, marking and cutting a line are each one step; a cut line returns with its name, state and direction', () => {
  const w = lineDesk();
  w.state.canvasConnectors.add({ id: 'l', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' }, direction: 'bidirectional' });
  const seen = [w.lines()];
  for (const act of [() => w.name('견적 전달'), () => w.mark(), () => w.mark(), () => w.cut()]) { act(); seen.push(w.lines()); }
  assert.deepEqual(seen, ['a>b - idle bidirectional', 'a>b 견적 전달 idle bidirectional', 'a>b 견적 전달 active bidirectional', 'a>b 견적 전달 done bidirectional', '']);
  for (const want of seen.slice(0, -1).reverse()) { assert.ok(w.key(false, lineButton)); assert.equal(w.lines(), want); }
  for (const want of seen.slice(1)) { assert.ok(w.key(true, lineButton)); assert.equal(w.lines(), want); }
  assert.deepEqual(w.links(), []); w.key(false); assert.deepEqual(w.links(), ['l']);
});
test('drawing over a line that is there gives back its state, and a name left as it was adds no step', () => {
  const w = lineDesk(); w.link('l', 'a', 'b'); w.lineStore.updateConnector('l', { state: 'done' });
  const was = w.lines(); w.name('l'); assert.equal(w.history.canUndo(), false);
  w.drawTool('a', 'b'); assert.notEqual(w.lines(), was);
  w.key(false); assert.equal(w.lines(), was); assert.equal(w.history.canUndo(), false);
});
test('draw, close the card, undo twice: the line comes back once with the card and then goes', () => {
  for (const id of ['a', 'b']) {
    const w = lineDesk(); w.drawPort('a', 'b'); w.name('근거'); const line = w.lines(), [key] = w.links();
    w.close(id); assert.equal(w.lines(), '');
    w.key(false); assert.equal(ids(w), 'a b c'); assert.equal(w.lines(), line); assert.deepEqual(w.links(), [key]);
    w.key(false); w.key(false); assert.equal(w.lines(), ''); assert.equal(ids(w), 'a b c');
    w.key(true); w.key(true); assert.equal(w.lines(), line); w.key(true); assert.equal(w.lines(), ''); assert.equal(w.cards.has(id), false);
    w.key(false); assert.equal(w.lines(), line); assert.deepEqual(w.notices, []);
  }
  const w = lineDesk(); w.drawTool('a', 'b'); const line = w.lines(); w.close('a'); w.close('b');
  w.key(false); assert.equal(w.lines(), ''); w.key(false); assert.equal(w.lines(), line); w.key(false); assert.equal(w.lines(), ''); assert.deepEqual(w.notices, []);
});
test('cut, close the card, undo twice: the card first, then the line', () => {
  const w = lineDesk(); w.link('l', 'a', 'b'); const line = w.lines();
  w.cut(); w.close('b'); w.key(false); assert.equal(w.lines(), ''); assert.ok(w.cards.has('b'));
  w.key(false); assert.equal(w.lines(), line); assert.deepEqual(w.notices, []);
});
test('a line changed without a press by the person adds no person step and is not overwritten', () => {
  const w = lineDesk(); w.move('c', 900);
  w.link('l', 'a', 'b'); w.state.canvasConnectors.update('l', { label: '검토' }); w.mark({ isTrusted: false });
  assert.deepEqual(w.history.size(), { undo: 1, redo: 0 });
  const line = w.lines(); w.key(false); assert.equal(w.lines(), line); assert.equal(w.cards.get('c').geometry.x, 800);
  w.cut({ isTrusted: false }); assert.deepEqual(w.history.size(), { undo: 0, redo: 1 });
  // The person's line was renamed by something else since: said, not overwritten.
  const v = lineDesk(); v.drawTool('a', 'b'); v.state.canvasConnectors.update(v.links()[0], { label: '검토' });
  v.key(false); assert.equal(v.lines(), 'a>b 검토 idle forward'); assert.deepEqual(v.notices, [NOTICE]);
});
test('a line the Agent drew stays its own step, apart from the lines the person drew before and after it', () => {
  const w = lineDesk(), agent = { from: { kind: 'card', id: 'b' }, to: { kind: 'card', id: 'c' }, label: '검토' };
  w.drawTool('a', 'b'); const mine = w.lines();
  const { connector } = w.state.canvasConnectors.add({ id: 'agent', ...agent }), connectorChanges = [{ id: 'agent', before: null, after: connector }];
  w.state.recordAtomicUndoGroup('agent-turn', { before: { connectorChanges }, after: { connectorChanges } });
  const both = w.lines(); w.drawPort('a', 'c');
  assert.deepEqual(w.history.size(), { undo: 3, redo: 0 });
  w.key(false); assert.equal(w.lines(), both); w.key(false); assert.equal(w.lines(), mine); w.key(false); assert.equal(w.lines(), '');
  w.key(true); assert.equal(w.lines(), mine); w.key(true); assert.equal(w.lines(), both); assert.deepEqual(w.notices, []);
});
test('a cut line does not come back to a card that is gone or next to a newer line between the same cards', () => {
  const w = lineDesk(); w.link('l', 'a', 'b'); w.cut(); w.api.closeCanvasCard(w.cards.get('b')); w.settle();
  w.key(false); assert.equal(w.lines(), ''); assert.deepEqual(w.notices, [NOTICE]);
  const v = lineDesk(); v.link('l', 'a', 'b'); v.cut(); v.link('n', 'a', 'b');
  v.key(false); assert.deepEqual(v.links(), ['n']); assert.deepEqual(v.notices, [NOTICE]);
});

test('a link from another app and an address picked in the Library are each the step undo takes', async () => {
  const outside = w => { w.deps.source = null; return w.api.spawnBrowserPopup({ spec: 'https://example.test/' }, null, null, { externalRequest: {} }); };
  for (const [name, open] of [['another app', outside], ['bookmark or history', w => w.api.fromLibrary('https://example.test/', { background: false })],
    ['in the background', w => w.api.fromLibrary('https://example.test/', { background: true })]]) {
    const w = desk(); w.add('a', 0); w.move('a', 50); open(w); await w.settled(); assert.equal(w.cards.size, 2, name);
    w.undo(); assert.equal(ids(w), 'a', name); w.redo(); assert.equal(w.cards.size, 2, name);
    w.undo(); w.undo(); assert.equal(w.cards.get('a').geometry.x, 0, name); assert.deepEqual(w.notices, []);
  }
});
test('several addresses opened from the Library at once close one at a time, the last first', async () => {
  const w = desk(); for (const url of ['https://a.test/', 'https://b.test/']) w.api.fromLibrary(url, { background: true });
  await w.settled(); assert.equal(ids(w), 'browser-1 browser-2');
  w.undo(); assert.equal(ids(w), 'browser-1'); w.undo(); assert.equal(ids(w), '');
});
test('undo works right after an address was picked in the Library; one opened in the background leaves the keys', async () => {
  const field = { matches: () => false, classList: { contains: () => false }, closest: q => (q.includes('input') ? {} : null) };
  const w = desk(); w.document.activeElement = field; w.api.fromLibrary('https://a.test/', { background: false }); await w.settled();
  assert.ok(w.key(false, w.document.activeElement)); assert.equal(ids(w), '');
  w.document.activeElement = field; w.api.fromLibrary('https://a.test/', { background: true }); await w.settled(); assert.equal(w.document.activeElement, field);
});

test('a window its page closed itself, like a sign-in window, takes its steps along; undo goes on to the older step without a word', async () => {
  const w = desk(); w.add('a', 0); w.move('a', 50);
  const popup = async () => { w.api.spawnBrowserPopup({ spec: 'https://example.test/' }, { hasValidUserGestureActivation: true }, null, { deferInitialLoad: true }); await w.settled(); return [...w.cards.values()].at(-1); };
  const login = await popup(); w.move(login.id, 700); w.move('a', 90);
  w.api.closedByPage(login); w.settle(); assert.equal(ids(w), 'a');
  w.undo(); assert.equal(w.cards.get('a').geometry.x, 50); w.undo(); assert.equal(w.cards.get('a').geometry.x, 0);
  assert.deepEqual(w.notices, []);
  w.redo(); w.redo(); assert.equal(w.cards.get('a').geometry.x, 90); assert.deepEqual(w.notices, []);
  // Closed by the person instead: it comes back, and the step that opened it is still there.
  const kept = await popup(); w.close(kept.id); w.undo(); assert.equal(ids(w), `a ${kept.id}`); w.undo(); assert.equal(ids(w), 'a');
});

// F holds b and c; a stands outside it.
const framedLines = () => { const w = lineDesk(); w.move('a', -900); w.history.clear(); w.frame('F', 'b', 'c'); return w; };
test('a line between a card and a frame is one step however it was drawn, and in either direction', () => {
  for (const draw of ['drawTool', 'drawPort']) for (const [from, to] of [['a', 'F'], ['F', 'a']]) {
    const w = framedLines(), name = `${draw} ${from}>${to}`; w[draw](from, to); const drawn = `${from}>${to} - idle forward`;
    assert.equal(w.lines(), drawn, name); assert.deepEqual(w.history.size(), { undo: 1, redo: 0 }, name);
    for (let i = 0; i < 2; i += 1) { assert.ok(w.key(false)); assert.equal(w.lines(), '', name); assert.ok(w.key(true)); assert.equal(w.lines(), drawn, name); }
    assert.deepEqual(w.state.canvasConnectors.list()[0][from === 'F' ? 'from' : 'to'].kind, 'frame', name); assert.deepEqual(w.notices, []);
  }
});
test('naming, marking and cutting a line to a frame each go back one at a time', () => {
  const w = framedLines(), seen = []; w.drawTool('a', 'F'); seen.push(w.lines());
  w.name('검토'); seen.push(w.lines()); w.mark(); seen.push(w.lines()); w.cut(); assert.equal(w.lines(), ''); assert.equal(new Set(seen).size, 3);
  for (const was of [...seen].reverse()) { w.key(false); assert.equal(w.lines(), was); }
  w.key(false); assert.equal(w.lines(), '');
  for (const was of [...seen, '']) { w.key(true); assert.equal(w.lines(), was); } assert.deepEqual(w.notices, []);
});
test('ungrouping a frame takes its line along; undo brings both back, then the line goes by its own step', () => {
  const w = framedLines(); w.drawTool('a', 'F'); w.name('검토'); const named = w.lines();
  w.api.editEntityFrame('F', frames => frames.removeFrame('F')); assert.equal(w.lines(), ''); assert.equal(w.framed('b'), null);
  for (let i = 0; i < 2; i += 1) {
    w.key(false); assert.equal(w.lines(), named); assert.equal(w.framed('b'), 'F');
    w.key(false); w.key(false); assert.equal(w.lines(), ''); assert.equal(w.framed('b'), 'F');
    w.key(true); w.key(true); assert.equal(w.lines(), named); w.key(true); assert.equal(w.lines(), ''); assert.equal(w.framed('b'), null);
  }
  assert.deepEqual(w.notices, []);
});
test('a line to a frame outlives folding the frame, closing its other end, and does not come back to a frame that is gone', () => {
  const w = framedLines(); w.drawTool('a', 'F'); const drawn = w.lines(); w.frameStore.toggleFrameCollapsed('F', true);
  w.close('a'); assert.equal(w.lines(), ''); w.undo(); assert.equal(w.lines(), drawn);
  w.undo(); assert.equal(w.lines(), ''); assert.equal(w.frameStore.getFrame('F').collapsed, true); w.redo(); assert.equal(w.lines(), drawn); assert.deepEqual(w.notices, []);
  const v = framedLines(); v.drawTool('a', 'F'); v.cut(); v.removeFrame('F');
  v.key(false); assert.equal(v.lines(), ''); assert.deepEqual(v.notices, [NOTICE]);
});
test('a card brought back with the reopen button stays on undo, and every other step still goes both ways once', () => {
  const w = desk(); w.add('a', 0); w.add('b', 300); w.move('a', 50); w.close('a'); w.move('b', 400); w.reopen();
  const look = () => `${ids(w)} ${w.cards.get('a')?.geometry.x} ${w.cards.get('b').geometry.x}`;
  // Redo closes it again, after what was done since; from there undo brings it back first.
  const walk = ['b undefined 400', 'a b 50 400', 'a b 50 300', 'a b 0 300'];
  assert.equal(look(), walk[1]);
  for (let i = 0; i < 2; i += 1) {
    for (const at of walk.slice(i ? 1 : 2)) { assert.ok(w.key(false)); assert.equal(look(), at); }
    assert.equal(w.key(false), false);
    for (const at of walk.toReversed().slice(1)) { assert.ok(w.key(true)); assert.equal(look(), at); }
    assert.equal(w.key(true), false);
  }
  assert.deepEqual(w.notices, []);
});
test('closed again after the button it is one step; the button after an undo makes no second card, and no undo closes what it brought back', async () => {
  const w = desk(); await w.dock('memo'); w.close('memo-1'); w.reopen(); w.close('memo-1');
  assert.deepEqual(w.history.size(), { undo: 1, redo: 0 });
  w.undo(); assert.equal(ids(w), 'memo-1'); assert.equal(w.undo(), false); assert.equal(ids(w), 'memo-1');
  w.redo(); assert.equal(ids(w), ''); w.undo(); w.redo(); assert.equal(ids(w), '');
  w.reopen(); assert.equal(ids(w), 'memo-1'); assert.equal(w.reopen(), false);
  assert.equal(w.undo(), false); assert.equal(ids(w), 'memo-1'); w.redo(); assert.equal(ids(w), ''); w.undo(); assert.equal(ids(w), 'memo-1'); assert.deepEqual(w.notices, []);
});
// What the Agent, or the 위젯 menu, makes in one go is one step; `made` stand on the Desk already, as they do when the step is recorded.
const makes = (w, token, made, more = {}) => w.state.recordAtomicUndoGroup(token, { movedItems: more.movedItems || [], before: { frames: more.frames?.[0] || null, connectorChanges: more.lines },
  after: { frames: more.frames?.[1] || null, connectorChanges: more.lines, createdCards: made.map(id => ({ id, kind: 'widget', widget: {}, geometry: { ...w.cards.get(id).geometry } })) } });
test('a card the Agent made, closed and brought back by hand, is not closed by the ⌘Z that follows, nor are the others made with it', () => {
  // One card, as the 위젯 menu makes it: nothing is left to take back.
  const one = desk(); one.add('chart', 200, 'widget'); makes(one, 'design-widget', ['chart']); one.close('chart'); one.reopen();
  assert.equal(one.undo(), false); assert.equal(ids(one), 'chart');
  one.redo(); assert.equal(ids(one), ''); one.reopen(); one.close('chart'); one.undo(); one.close('chart'); one.reopen(); assert.equal(one.undo(), false); assert.equal(ids(one), 'chart');
  // Three with a line and a frame between them, and a memo closed before.
  const w = desk(); w.add('memo', 0); w.close('memo');
  ['x', 'y', 'z'].forEach((id, i) => w.add(id, 200 * (i + 1), 'widget'));
  const none = w.state.entityFrames.serialize(); w.link('x-y', 'x', 'y'); w.frame('F', 'x', 'y', 'z');
  makes(w, 'agent', ['x', 'y', 'z'], { frames: [none, w.state.entityFrames.serialize()], lines: [{ id: 'x-y', before: null, after: w.state.canvasConnectors.list()[0] }] });
  w.close('y'); w.reopen(); assert.ok(w.undo());
  const all = () => [ids(w), w.links().join(), ['x', 'y', 'z'].map(w.framed).join('')];
  assert.deepEqual(all(), ['memo x y z', 'x-y', 'FFF'], 'the memo comes back and all three stay as they were');
  assert.equal(w.undo(), false); w.redo(); assert.equal(ids(w), 'x y z'); w.redo(); assert.equal(ids(w), 'x z');
  w.undo(); w.undo(); assert.deepEqual(all(), ['memo x y z', 'x-y', 'FFF']); assert.deepEqual([...one.notices, ...w.notices], []);
});
test('what the Agent changed besides keeps its turn on undo, both ways, and what it goes on to make is a step of its own', () => {
  const w = desk(); w.add('memo', 0); w.add('a', 100); w.close('memo'); w.add('x', 300, 'widget'); w.add('y', 500, 'widget'); w.link('x-a', 'x', 'a');
  const before = { ...w.cards.get('a').geometry }; w.cards.get('a').geometry.x = 900;
  makes(w, 'agent', ['x', 'y'], { movedItems: [{ id: 'a', before, after: { ...w.cards.get('a').geometry } }], lines: [{ id: 'x-a', before: null, after: w.state.canvasConnectors.list()[0] }] });
  w.close('y'); w.reopen();
  w.add('z', 700, 'widget'); makes(w, 'agent', ['z']);
  const look = () => `${ids(w)} ${w.cards.get('a').geometry.x} ${w.links()}`;
  const walk = ['a x y z 900 x-a', 'a x y 900 x-a', 'a x y 100 x-a', 'a memo x y 100 x-a'];
  assert.equal(look(), walk[0]);
  for (let i = 0; i < 2; i += 1) {
    for (const at of walk.slice(1)) { assert.ok(w.undo()); assert.equal(look(), at); }
    assert.equal(w.undo(), false);
    for (const at of walk.toReversed().slice(1)) { assert.ok(w.redo()); assert.equal(look(), at); }
    assert.equal(w.redo(), false);
  }
  assert.deepEqual(w.notices, []);
  // Left alone, what it made goes in one step as before.
  const v = desk(); v.add('x', 0, 'widget'); v.add('y', 200, 'widget'); makes(v, 'agent', ['x', 'y']); v.add('b', 400); v.close('b'); v.reopen();
  v.undo(); assert.equal(ids(v), 'b'); v.redo(); assert.equal(ids(v), 'b x y'); assert.deepEqual(v.notices, []);
});
test('after making a Board, drawn or chosen from the list, the first undo only says so; the next takes back the work before it', () => {
  for (const make of [w => w.api.boardDrawCommit({ x: 0, y: 0, width: 900, height: 900 }, '견적'), w => w.api.chooseBoardScope({ value: '견적' }, new Set(['a']))]) {
    const w = desk(); w.add('a', 0); w.move('a', 50); make(w);
    assert.ok(w.key(false)); assert.equal(w.cards.get('a').geometry.x, 50);
    assert.deepEqual(w.notices, ['보드 만들기는 되돌리지 않습니다. 한 번 더 누르면 그 앞일을 되돌립니다.']);
    assert.equal(w.key(true), false); assert.equal(w.cards.get('a').geometry.x, 50);
    assert.ok(w.key(false)); assert.equal(w.cards.get('a').geometry.x, 0); assert.ok(w.key(true)); assert.equal(w.cards.get('a').geometry.x, 50);
    assert.equal(w.notices.length, 1);
  }
});
test('the notice about the Board goes with the next undo; another notice stays', () => {
  const w = desk(); w.add('a', 0); w.move('a', 50); w.move('a', 90); w.api.boardDrawCommit({ x: 0, y: 0, width: 900, height: 900 }, '견적');
  w.key(false); assert.equal(w.notice(), w.notices[0]);
  w.key(false); assert.equal(w.notice(), ''); assert.equal(w.cards.get('a').geometry.x, 50);
  w.deps.boardNotice('저장했습니다.'); w.key(false); assert.equal(w.notice(), '저장했습니다.');
});
