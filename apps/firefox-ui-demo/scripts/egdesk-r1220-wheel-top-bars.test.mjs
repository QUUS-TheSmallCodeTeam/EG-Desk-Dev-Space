// Round 20261220 lane wheel: top fixed bars (#egd-edge-context-bar, #egd-desk-rail)
// plain + Ctrl/Cmd wheel isolation, and orphan Layer-2 chrome bar isolation in wheelByInput.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as W from '../overlay/resources/EGDeskWheelByInput.sys.mjs';

const src = M.surfaceSource();
const core = M.cutWheelCore(src);

class SEl extends M.FakeEl {
  constructor(tag = 'div', opts = {}) {
    super(tag, opts);
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.scrollWidth = 0;
    this.clientWidth = 0;
    this.style = {};
  }
  get parentNode() { return this.parent; }
  matches(sel) {
    return sel.split(',').some((raw) => {
      const part = raw.trim();
      if (part === '*') return true;
      const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attr) { const v = this.getAttribute(attr[1]); return attr[2] === undefined ? v !== null : v === attr[2]; }
      if (/^#[\w-]+$/.test(part)) return this.id === part.slice(1);
      const m = /^([a-z][\w-]*)?((?:\.[\w-]+)*)$/.exec(part);
      if (!m || (!m[1] && !m[2])) return super.matches(part);
      if (m[1] && this.localName !== m[1]) return false;
      return (m[2] ? m[2].slice(1).split('.') : []).every(c => this.classList.contains(c));
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const k of n.children) { if (k.matches(sel)) out.push(k); walk(k); } };
    walk(this);
    return out;
  }
}

function makeHarness({ wheelByInput = '', mode = 'desk', edgeBarInsideViewport = false } = {}) {
  const root = new SEl('html');
  const viewport = new SEl('div', { id: 'egd-canvas-viewport' });
  const layer = new SEl('div', { id: 'egd-canvas-layer' });
  viewport.append(layer);

  const chat = new SEl('div', { id: 'chat-1', classes: ['egd-canvas-card', 'egd-desk-window', 'egd-chat-card'] });
  chat.isConnected = true;
  const chatBody = new SEl('div', { classes: ['egd-chat-card-body'] });
  const messages = new SEl('div', { classes: ['egd-codex-messages'] });
  Object.assign(messages, { scrollTop: 100, scrollHeight: 1600, clientHeight: 300, clientWidth: 400 });
  messages.style = { overflowX: 'hidden', overflowY: 'auto' };
  chatBody.append(messages);
  chat.append(chatBody);
  layer.append(chat);

  const chromeHost = new SEl('div', { id: 'egd-card-chrome-layer', classes: ['egd-card-chrome-layer'] });
  const validItem = new SEl('div', { classes: ['egd-card-chrome-item'], dataset: { cardId: 'chat-1' } });
  const validTitle = new SEl('div', { classes: ['egd-card-chrome-title'] });
  validItem.append(validTitle);
  const orphanItem = new SEl('div', { classes: ['egd-card-chrome-item'], dataset: { cardId: 'deleted-card' } });
  const orphanTitle = new SEl('div', { classes: ['egd-card-chrome-title'] });
  orphanItem.append(orphanTitle);
  const missingIdItem = new SEl('div', { classes: ['egd-card-chrome-item'] });
  const missingIdTitle = new SEl('div', { classes: ['egd-card-chrome-title'] });
  missingIdItem.append(missingIdTitle);
  chromeHost.append(validItem, orphanItem, missingIdItem);
  viewport.append(chromeHost);

  const deskRail = new SEl('div', { id: 'egd-desk-rail' });
  const deskRailBtn = new SEl('button', { classes: ['egd-rail-icon'] });
  deskRail.append(deskRailBtn);

  const edgeBar = new SEl('div', { id: 'egd-edge-context-bar' });
  const edgeBarBtn = new SEl('button', { classes: ['egd-ecb-btn'] });
  const edgeBarUrl = new SEl('input', { classes: ['egd-ecb-url-input'] });
  edgeBar.append(edgeBarBtn, edgeBarUrl);

  root.append(viewport, deskRail);
  if (edgeBarInsideViewport) viewport.append(edgeBar);
  else root.append(edgeBar);

  let cardFullscreen = null;
  if (mode === 'focus') {
    chat.classList.add('egd-card-fullscreen');
    cardFullscreen = { cardId: 'chat-1', mode: 'focus', split: null };
  }

  const flagRegion = src.slice(
    src.indexOf("const WHEEL_BY_INPUT_PREF = 'egdesk.wheelByInput';"),
    src.indexOf("  try {\n    if (typeof window !== 'undefined' && typeof window?.addEventListener === 'function') {\n      window.addEventListener('wheel', recordWheelInputMode"),
  );
  const modBlock = 'let wheelByInputModule = null;\n' + M.cutBlock(src, 'function wheelByInputMod() {').text;
  const decideRegion = src.slice(
    src.indexOf('const wheelByInputPassed = new WeakSet();'),
    src.indexOf('    // WHEELDEV-ROUTER-END'),
  );
  let now = 1000;
  const calls = { pan: 0, zoom: 0, drive: [] };
  const prefs = {
    'egdesk.wheelByInput': wheelByInput,
    'egdesk.deskWheelUnified': '',
    'egdesk.sideDockWheel': '',
  };
  const byId = new Map([['chat-1', chat]]);
  const env = {
    state: { activeEntityId: 'chat-1', cardFullscreen, humCard() {} },
    document: { getElementById: id => byId.get(id) || null },
    Element: M.FakeEl,
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto', overflowX: 'hidden' }) },
    performance: { now: () => now },
    readSurfacePref: key => prefs[key] ?? '',
    servicesRef: () => ({ prefs: { getStringPref: (k, f) => prefs[k] ?? f } }),
    WHEEL_SESSION_IDLE_MS: core.idleMs,
    panCanvasByWheel: () => { calls.pan++; },
    zoomCanvasByWheel: () => { calls.zoom++; },
    cardChromeLayerOn: () => true,
    cardChromeLayerModule: ChromeLayer,
    ChromeUtils: {
      importESModule: (uri) => {
        if (uri.endsWith('EGDeskWheelByInput.sys.mjs')) return W;
        if (uri.endsWith('EGDeskCardScrollRail.sys.mjs')) return ScrollRail;
        return {};
      },
    },
    driveBrowserCardScroll: (card, payload) => { calls.drive.push({ cardId: card.id, ...payload }); return Promise.resolve({}); },
  };
  const pieces = [
    core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane,
    core.guard, core.allowActive, core.allowHud,
    core.session, core.reset, core.resolveOwner,
    flagRegion, modBlock, decideRegion, core.router,
    'return { routeCanvasWheel, wheelSession, shouldAllowHudScroll };',
  ];
  const api = M.compileInEnv('', pieces.join('\n'), env);
  return {
    ...api,
    calls,
    nodes: { layer, chat, messages, deskRail, deskRailBtn, edgeBar, edgeBarBtn, edgeBarUrl, validTitle, orphanTitle, missingIdTitle },
    advance: (ms) => { now += ms; },
  };
}

function wheel(target, { dy = 40, dx = 0, deltaMode = 0, ctrlKey = false, metaKey = false } = {}) {
  const ev = {
    target, deltaX: dx, deltaY: dy, deltaMode, ctrlKey, metaKey, shiftKey: false, altKey: false,
    clientX: 400, clientY: 70, cancelable: true,
    preventDefault() { ev.defaultPrevented = true; },
    stopPropagation() { ev.stopped = true; },
  };
  return ev;
}

test('1. #egd-edge-context-bar plain wheel never pans canvas or scrolls active card (both outside and inside viewport, wheelByInput off/on)', () => {
  for (const wheelByInput of ['', 'on']) {
    for (const edgeBarInsideViewport of [false, true]) {
      for (const deltaMode of [0, 1, 2]) {
        const h = makeHarness({ wheelByInput, edgeBarInsideViewport });
        for (const target of [h.nodes.edgeBar, h.nodes.edgeBarBtn, h.nodes.edgeBarUrl]) {
          h.advance(500);
          const beforeTop = h.nodes.messages.scrollTop;
          const consumed = h.routeCanvasWheel(wheel(target, { dy: deltaMode === 0 ? 40 : 3, deltaMode }));
          assert.equal(consumed, false, `plain wheel on edge bar yields (wbi=${wheelByInput}, inVp=${edgeBarInsideViewport}, mode=${deltaMode})`);
          assert.equal(h.calls.pan, 0, 'edge bar plain wheel must not pan canvas');
          assert.equal(h.calls.zoom, 0, 'edge bar plain wheel must not zoom canvas');
          assert.equal(h.nodes.messages.scrollTop, beforeTop, 'edge bar plain wheel must not scroll active card');
          assert.equal(h.wheelSession.owner, null, 'wheel session reset on edge bar');
        }
      }
    }
  }
});

test('2. Top fixed bars (#egd-edge-context-bar and #egd-desk-rail) block Ctrl+wheel and Cmd+wheel from zooming or panning canvas in Desk and Focus', () => {
  for (const mode of ['desk', 'focus']) {
    for (const wheelByInput of ['', 'on']) {
      const h = makeHarness({ mode, wheelByInput });
      for (const target of [h.nodes.edgeBar, h.nodes.edgeBarBtn, h.nodes.edgeBarUrl, h.nodes.deskRail, h.nodes.deskRailBtn]) {
        for (const mods of [{ ctrlKey: true }, { metaKey: true }, { ctrlKey: true, metaKey: true }]) {
          h.advance(500);
          const consumed = h.routeCanvasWheel(wheel(target, { dy: -40, ...mods }));
          assert.equal(consumed, true, `modifier wheel on top bar consumed to block native browser zoom (${mode}, wbi=${wheelByInput})`);
          assert.equal(h.calls.zoom, 0, `no canvas zoom on top bar (${mode}, wbi=${wheelByInput})`);
          assert.equal(h.calls.pan, 0, `no canvas pan on top bar (${mode}, wbi=${wheelByInput})`);
          assert.equal(h.wheelSession.owner, null, 'wheel session reset on top bar modifier wheel');
        }
      }
    }
  }
});

test('3. Active entity scroll session resets cleanly when pointer moves onto top fixed bar within 60ms', () => {
  const h = makeHarness({ mode: 'focus' });
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.messages, { dy: 40 })), false);
  assert.equal(h.wheelSession.owner, 'entity');

  h.advance(60);
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.edgeBarBtn, { dy: 40 })), false);
  assert.equal(h.wheelSession.owner, null);
  assert.equal(h.calls.pan, 0);
  assert.equal(h.calls.zoom, 0);

  // Also test Ctrl+wheel right after active body scroll
  h.advance(500);
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.messages, { dy: 40 })), false);
  assert.equal(h.wheelSession.owner, 'entity');
  h.advance(60);
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.deskRailBtn, { dy: -40, ctrlKey: true })), true);
  assert.equal(h.wheelSession.owner, null);
  assert.equal(h.calls.zoom, 0);
});

test('4. Orphan Layer-2 chrome bar (missing or detached data-card-id) never falls back to scrolling active card B under wheelByInput=on', () => {
  const h = makeHarness({ wheelByInput: 'on', mode: 'desk' });
  const startTop = h.nodes.messages.scrollTop;

  for (const target of [h.nodes.orphanTitle, h.nodes.missingIdTitle]) {
    h.advance(500);
    const consumed = h.routeCanvasWheel(wheel(target, { dy: 3, deltaMode: 1 }));
    assert.equal(consumed, true, 'orphan chrome bar line wheel is consumed without panning');
    assert.equal(h.calls.pan, 0);
    assert.equal(h.nodes.messages.scrollTop, startTop, 'orphan chrome bar must not scroll unrelated active card');
  }

  // Positive control: valid chrome bar for chat-1 still scrolls chat-1
  h.advance(500);
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.validTitle, { dy: 3, deltaMode: 1 })), true);
  assert.equal(h.nodes.messages.scrollTop, startTop + 60, 'valid chrome bar still scrolls its linked card');
});

test('5. Empty canvas retains normal plain pan, Ctrl zoom, and Cmd pan', () => {
  const h = makeHarness({ mode: 'desk' });
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.layer, { dy: 40 })), true);
  assert.equal(h.calls.pan, 1);
  h.advance(500);
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.layer, { dy: -40, ctrlKey: true })), true);
  assert.equal(h.calls.zoom, 1);
  h.advance(500);
  assert.equal(h.routeCanvasWheel(wheel(h.nodes.layer, { dy: 40, metaKey: true })), true);
  assert.equal(h.calls.pan, 2);
});

test('6. Over the window of the projects entrusted to an Agent a wheel scrolls its list: neither the Desk nor the messages move, and it stays open', () => {
  const pane = new SEl('div', { classes: ['egd-codex-thread-menu', 'egd-codex-projects'] }), list = new SEl('div', { classes: ['egd-codex-projects-list'] }), row = new SEl('button');
  list.append(row);
  pane.append(list);
  for (const wheelByInput of ['', 'on']) {
    for (const deltaMode of [0, 1, 2]) {
      const h = makeHarness({ wheelByInput });
      h.nodes.messages.append(pane);
      const startTop = h.nodes.messages.scrollTop, ev = wheel(row, { dy: 40, deltaMode });
      assert.equal(h.routeCanvasWheel(ev), false, `left to the list (wbi=${wheelByInput}, mode=${deltaMode})`);
      const card = M.makeCardHandler(core.cardHandlers.find(text => !/xulBrowser/.test(text)), { core, state: { activeEntityId: 'chat-1' }, card: h.nodes.chat, body: h.nodes.messages.parent });
      card.handler(ev);
      assert.deepEqual([h.calls.pan, card.calls.pan, Boolean(ev.defaultPrevented), h.nodes.messages.scrollTop], [0, 0, false, startTop]);
      h.advance(500);
      assert.equal(h.routeCanvasWheel(wheel(row, { dy: -40, ctrlKey: true })), true);
      assert.equal(h.calls.zoom, 1, 'a pinch zooms as everywhere');
    }
  }
  const closes = [], onViewportMutate = M.compileInEnv('', `${M.cutBlock(src, 'const onViewportMutate = (ev) => {').text}; return onViewportMutate;`, { onMessageScrollGesture() {}, closeFloatingMenus: () => closes.push(1) });
  onViewportMutate({ type: 'wheel', ...wheel(row) });
  assert.equal(closes.length, 0);
  onViewportMutate({ type: 'wheel', ...wheel(row, { ctrlKey: true }) });
  onViewportMutate({ type: 'wheel', ...wheel(new SEl('div')) });
  assert.equal(closes.length, 2, 'a pinch, or a wheel anywhere else, closes it');
});
