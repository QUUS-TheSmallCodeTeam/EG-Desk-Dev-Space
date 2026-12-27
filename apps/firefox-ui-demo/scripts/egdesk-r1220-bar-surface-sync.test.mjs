import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const SURFACE_PATH = path.join(ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const source = fs.readFileSync(SURFACE_PATH, 'utf8');

function extractSlice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `start marker not found: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return source.slice(start, end);
}

test('r1220 bar-surface: findCardElById ignores chrome-bar and edge-context-bar nodes', () => {
  const snippet = extractSlice('  function findCardElById(cardId) {', '  function ensureOption1EdgeContextBar() {');
  const proxyBar = { id: 'card-x', closest: (sel) => (sel.includes('#egd-card-chrome-layer') ? {} : null) };
  const edgeBar = { id: 'card-y', closest: (sel) => (sel.includes('#egd-edge-context-bar') ? {} : null) };
  const realCard = { id: 'card-real', closest: (sel) => (sel.includes('#egd-canvas-layer') ? {} : null) };
  const queries = [];
  const doc = {
    getElementById: (id) => {
      if (id === 'card-x') return proxyBar;
      if (id === 'card-y') return edgeBar;
      if (id === 'card-real') return realCard;
      return null;
    },
    querySelector: (sel) => {
      queries.push(sel);
      if (sel === '#egd-canvas-layer [data-card-id="card-missing"]') return realCard;
      if (sel.includes('#egd-canvas-layer')) return null;
      return edgeBar;
    },
  };
  const fn = vm.runInNewContext(`(function(document, CSS){ ${snippet}; return findCardElById; })`)(doc, { escape: (s) => s });

  assert.equal(fn('card-real'), realCard);
  assert.equal(fn('card-missing'), realCard);
  assert.ok(queries.every((q) => q.startsWith('#egd-canvas-layer ')), `fallback query must be scoped to #egd-canvas-layer: ${queries.join(', ')}`);
  assert.equal(fn('card-x'), null, 'must not return chrome-layer proxy node as card');
  assert.equal(fn('card-y'), null, 'must not return edge-context-bar node as card');
});

test('r1220 bar-surface: ensureOption1EdgeContextBar filters hidden active fallback, resolves widget/browser titles, separates chat sidepanel vs pin, and rolls back attr on load failure', () => {
  const snippet = extractSlice('  var edgeContextBarModule = null;', '  function screenLabelsGadgetSync(');

  // 1) Load failure must roll back data-egd-edge-context-bar attr that it added (and keep explicit user "0").
  const attrs = new Map();
  const root = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
  };
  const docFail = {
    documentElement: root,
    body: {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const ensureFail = vm.runInNewContext(`(function(document, CSS, ChromeUtils, state, Services){ ${snippet}; return ensureOption1EdgeContextBar; })`)(
    docFail,
    { escape: (s) => s },
    { importESModule: () => { throw new Error('module unavailable'); } },
    {},
    {},
  );
  assert.equal(ensureFail(), null);
  assert.equal(attrs.has('data-egd-edge-context-bar'), false, 'must roll back auto-added attr when module load fails');

  // 2) Capture options passed to createEdgeContextBar.
  let capturedOpts = null;
  let clicked = [];
  const doc = {
    documentElement: {
      hasAttribute: () => true,
      getAttribute: () => '1',
      setAttribute: () => {},
      removeAttribute: () => {},
    },
    body: {},
    getElementById: (id) => nodesById.get(id) || null,
    querySelector: (sel) => queryMap.get(sel) || null,
    querySelectorAll: (sel) => queryAllMap.get(sel) || [],
  };
  const nodesById = new Map();
  const queryMap = new Map();
  const queryAllMap = new Map();
  const state = { activeEntityId: 'hidden-card' };

  const hiddenCard = {
    id: 'hidden-card',
    hidden: true,
    isConnected: true,
    dataset: { egdEntityFrameHidden: 'true' },
    closest: (sel) => (sel.includes('#egd-canvas-layer') ? {} : null),
    classList: { contains: () => false },
    querySelector: () => null,
  };
  nodesById.set('hidden-card', hiddenCard);

  const generalCard = {
    id: 'gen-1',
    isConnected: true,
    hidden: false,
    dataset: {},
    classList: { contains: () => false },
    closest: (sel) => (sel.includes('#egd-canvas-layer') ? {} : null),
    querySelector: (sel) => {
      if (sel.includes('.egd-desk-window-pin-side')) return pinBtn;
      if (sel.includes('.egd-widget-card-title')) return { textContent: '실제 위젯 제목' };
      return null;
    },
  };
  const pinBtn = { hidden: false, disabled: false, click: () => clicked.push('pin') };
  const hiddenSidepanelBtn = { hidden: true, disabled: false, click: () => clicked.push('hidden-sidepanel') };
  nodesById.set('gen-1', generalCard);
  queryMap.set('#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="gen-1"] .egd-card-chrome-btn-sidepanel', hiddenSidepanelBtn);

  const chatCard = {
    id: 'chat-1',
    isConnected: true,
    hidden: false,
    dataset: { cardKind: 'chat' },
    classList: { contains: (c) => c === 'egd-chat-card' },
    closest: (sel) => (sel.includes('#egd-canvas-layer') ? {} : null),
    querySelector: (sel) => (sel.includes('chat-move-to-panel') ? chatDockBtn : sel.includes('.egd-desk-window-pin-side') ? chatPinBtn : null),
  };
  const chatDockBtn = { hidden: false, disabled: false, click: () => clicked.push('chat-dock') };
  const chatPinBtn = { hidden: false, disabled: false, click: () => clicked.push('chat-pin') };
  nodesById.set('chat-1', chatCard);

  const browserCard = {
    id: 'br-1',
    isConnected: true,
    hidden: false,
    dataset: { cardKind: 'browser' },
    classList: { contains: (c) => c === 'egd-browser-card' },
    closest: (sel) => (sel.includes('#egd-canvas-layer') ? {} : null),
    querySelector: (sel) => (sel.includes('.egd-card-page-title') ? { textContent: '실제 페이지 제목' } : null),
  };
  nodesById.set('br-1', browserCard);

  const ensureOk = vm.runInNewContext(`(function(document, CSS, ChromeUtils, state, Services){ ${snippet}; return ensureOption1EdgeContextBar; })`)(
    doc,
    { escape: (s) => s },
    {
      importESModule: () => ({
        createEdgeContextBar: (opts) => {
          capturedOpts = opts;
          return { sync: () => {}, getElement: () => ({ isConnected: true }) };
        },
      }),
    },
    state,
    {},
  );
  ensureOk();
  assert.ok(capturedOpts);

  // Hidden activeEntityId fallback must return []
  assert.equal(Array.from(capturedOpts.getSelectedCards()).length, 0, 'hidden frame-collapsed active card must not be returned');

  // Widget and browser titles
  assert.equal(capturedOpts.getTitle(generalCard), '실제 위젯 제목');
  assert.equal(capturedOpts.getTitle(browserCard), '실제 페이지 제목');

  // Non-chat card sideDock must click pin button, NOT hidden chat sidepanel button!
  capturedOpts.actions.onSideDock('gen-1');
  assert.deepEqual(Array.from(clicked), ['pin'], 'non-chat card onSideDock must trigger pin, not hidden sidepanel');

  // One name on the bar, one place: a chat goes to the same side panel as every other card, not to the chat window.
  clicked = [];
  capturedOpts.actions.onSideDock('chat-1');
  assert.deepEqual(Array.from(clicked), ['chat-pin'], 'the bar button named for the side panel never opens the chat window');
});

test('r1220 bar-surface: selection sync is isolated from earlier chrome/connector throws', () => {
  const fnSrc = extractSlice('  function setActiveEntity(entity) {', '  function viewportToCanvasPoint(');
  const isolatedCalls = fnSrc.match(/try\s*\{\s*state\.edgeContextBar\?\.\s*sync\?\.\(\);\s*\}\s*catch/g) || [];
  assert.ok(isolatedCalls.length >= 4, `expected edgeContextBar.sync() in its own try/catch in all 4 branches, found ${isolatedCalls.length}`);
});

test('r1220 bar-surface: group mousedown bubble, frame collapse, and focus enter sync edgeContextBar', () => {
  const groupBubble = extractSlice("    window.addEventListener('mousedown', ev => {\n      if (ev.button !== 0 || state.panModifier) return;\n      const card = cardOf(ev.target);", '    // --- the pointer gesture:');
  assert.match(groupBubble, /edgeContextBar\?\.\s*sync\?\.\(\)/, 'group member mousedown bubble must sync edgeContextBar');

  const chromeGroupBubble = extractSlice("    window.addEventListener('mousedown', ev => {\n      if (ev.button !== 0 || state.panModifier) return;\n      const chromeHit =", '    const viewBarHasFocus =');
  assert.match(chromeGroupBubble, /edgeContextBar\?\.\s*sync\?\.\(\)/, 'chrome handle group mousedown bubble must sync edgeContextBar');

  const shapeBubble = extractSlice("    window.addEventListener('mousedown', ev => {\n      const ride = shapeRide;", "    window.addEventListener('keydown', ev => {\n      const ride = shapeRide;");
  assert.match(shapeBubble, /edgeContextBar\?\.\s*sync\?\.\(\)/, 'companion shape mousedown bubble must sync edgeContextBar');

  const collapseBlock = extractSlice('      onCardVisibilityChange: (cardId, collapsed) => {', '      onLayoutOrVisibilityChange: () => {');
  assert.match(collapseBlock, /egd-entity-active/, 'frame collapse must clear egd-entity-active');
  assert.match(collapseBlock, /activeEntityId\s*=\s*null/, 'frame collapse must clear state.activeEntityId');
  assert.match(collapseBlock, /edgeContextBar\?\.\s*sync\?\.\(\)/, 'frame collapse must sync edgeContextBar');

  const focusEnter = extractSlice("    card.classList.add('egd-card-fullscreen');", '  function exitCardFullscreen(');
  assert.match(focusEnter, /edgeContextBar\?\.\s*sync\?\.\(\)/, 'focus enter must sync edgeContextBar after adding egd-card-fullscreen');
});

test('r1223 bar-surface: a card sent to the side panel leaves no bar of its own on the Desk, whichever way it went', () => {
  const snippet = extractSlice('  function pinCardToSideDock(card, options = {}) {', '  function sendChatCardToSideStack(');
  const card = { id: 'memo-a', isConnected: true, place: 'desk' };
  // The bar shows the chosen card while that card stands on the Desk; it asks only when told to.
  let bar = 'memo-a', takes = true;
  const dock = {
    isPinned: item => item.place === 'panel',
    pinCard: item => { if (takes) item.place = 'panel'; return takes; },
    unpinCard: item => { item.place = 'desk'; return true; },
  };
  const state = { edgeContextBar: { sync: () => { bar = card.place === 'desk' ? card.id : null; } } };
  const { pin, toggle } = vm.runInNewContext(`(function(state, sideDockInstance, deskSideDock, isCardFullscreen, syncSideDockTriggers){ ${snippet}; return { pin: pinCardToSideDock, toggle: toggleCardSideDockPin }; })`)(
    state, dock, () => dock, () => false, () => {});
  assert.equal(pin(card), true);
  assert.equal(bar, null, 'the row of a search, the buttons of the empty panel and a drop all end here');
  card.place = 'desk'; bar = 'memo-a';
  toggle(card);
  assert.equal(bar, null, 'the pin on the head');
  card.place = 'desk'; bar = 'memo-a'; takes = false;
  assert.equal(pin(card), false);
  assert.equal(bar, 'memo-a', 'a card the panel did not take keeps its bar');
  // Its tab closed, the card is on the Desk again and still the chosen one.
  const hooks = vm.runInNewContext(`(function(state, markAgendaDirty){ return { ${extractSlice('      onUnpinCard: (card, { focus }) => {', '      onLayoutChange: (info = {}) => {')} }; })`)(state, () => {});
  card.place = 'desk'; bar = null;
  hooks.onUnpinCard(card, { focus: false });
  assert.equal(bar, 'memo-a', 'a card back from the panel has its bar');
});
