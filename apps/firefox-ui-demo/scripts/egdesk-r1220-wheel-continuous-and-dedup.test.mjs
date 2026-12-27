// Round 20261220 lane wheel: continuous wheel routing, sub-pixel chrome-bar carry,
// and single-event non-duplication across document + card listeners.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as W from '../overlay/resources/EGDeskWheelByInput.sys.mjs';

const src = M.surfaceSource();
const core = M.cutWheelCore(src);

function cutBarWheel(source) {
  const prefStart = source.indexOf("const CHROME_BAR_WHEEL_PREF = 'egdesk.chromeBarWheel';");
  const fwdStart = source.indexOf('let chromeBarWheelRailModule = null;');
  assert.ok(prefStart > 0 && fwdStart > prefStart);
  return {
    pref: source.slice(prefStart, M.cutBlock(source, 'function chromeBarWheelToBodyOn() {', { from: prefStart }).end),
    forward: source.slice(fwdStart, M.cutBlock(source, 'function forwardChromeBarWheelToCardBody(ev) {', { from: fwdStart }).end),
  };
}

function cutDocumentWheelListener(source) {
  const start = source.indexOf("    document.addEventListener('wheel', (ev) => {");
  assert.ok(start > 0);
  const end = source.indexOf('\n    }, { passive: false, capture: true });', start);
  assert.ok(end > start);
  return source.slice(start, end + '\n    }, { passive: false, capture: true });'.length);
}

class ScrollEl extends M.FakeEl {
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

function makeCard(rootClass, id) {
  const root = new ScrollEl('div', { id, classes: ['egd-canvas-card', 'egd-desk-window', rootClass] });
  root.isConnected = true;
  const header = new ScrollEl('div', { classes: ['egd-card-header'] });
  const isChat = rootClass === 'egd-chat-card';
  const body = new ScrollEl('div', { classes: [isChat ? 'egd-chat-card-body' : 'egd-card-body'] });
  root.append(header, body);
  let scroller = null;
  let wrap = null;
  let page = null;
  let capture = null;
  if (rootClass === 'egd-browser-card') {
    wrap = new ScrollEl('div', { classes: ['egd-card-wrap'] });
    page = new ScrollEl('browser');
    capture = new ScrollEl('div', { classes: ['egd-card-body-capture'], hidden: true });
    wrap.append(page);
    body.append(wrap, capture);
  } else {
    scroller = new ScrollEl('div', { classes: [isChat ? 'egd-codex-messages' : 'egd-result-body'] });
    Object.assign(scroller, { scrollTop: 100, scrollHeight: 2000, clientHeight: 400, clientWidth: 600 });
    body.append(scroller);
  }
  return { root, header, body, scroller, wrap, page, capture };
}

function makeHarness({ cards, state, unifiedPref = '', barWheel = '', sideDock = '', wheelByInput = '' }) {
  const bar = cutBarWheel(src);
  const docListenerSrc = cutDocumentWheelListener(src);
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
  const calls = { pan: 0, zoom: 0, hum: 0, drive: [] };
  const byId = new Map(cards.map(c => [c.id, c]));
  const docListeners = {};
  const prefs = {
    'egdesk.deskWheelUnified': unifiedPref,
    'egdesk.chromeBarWheel': barWheel,
    'egdesk.sideDockWheel': sideDock,
    'egdesk.wheelByInput': wheelByInput,
  };
  const env = {
    state: Object.assign({ activeEntityId: null, cardFullscreen: null, humCard: () => { calls.hum++; } }, state),
    document: {
      getElementById: id => byId.get(id) || null,
      addEventListener(type, fn) { docListeners[type] = fn; },
    },
    Element: M.FakeEl,
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto', overflowX: 'hidden' }) },
    performance: { now: () => now },
    readSurfacePref: key => prefs[key] ?? '',
    servicesRef: () => ({ prefs: { getStringPref: (k, f) => prefs[k] ?? f, getBoolPref: (_k, f) => f } }),
    WHEEL_SESSION_IDLE_MS: core.idleMs,
    panCanvasByWheel: () => { calls.pan++; },
    zoomCanvasByWheel: () => { calls.zoom++; },
    cardChromeLayerOn: () => true,
    cardChromeLayerModule: ChromeLayer,
    ChromeUtils: {
      importESModule: (uri) => {
        if (uri.endsWith('EGDeskCardScrollRail.sys.mjs')) return ScrollRail;
        if (uri.endsWith('EGDeskWheelByInput.sys.mjs')) return W;
        return {};
      },
    },
    driveBrowserCardScroll: (card, payload) => { calls.drive.push({ cardId: card.id, ...payload }); return Promise.resolve({}); },
  };
  const pieces = [
    core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane,
    bar.pref, bar.forward, core.guard, core.allowActive, core.allowHud,
    core.session, core.reset, core.resolveOwner,
    flagRegion, modBlock, decideRegion, core.router,
    'const terminalFrameWheelResults = new WeakMap();',
    core.terminalRoute,
    docListenerSrc,
    'return { routeCanvasWheel, wheelSession, resetWheelSession, forwardChromeBarWheelToCardBody };',
  ];
  const api = M.compileInEnv('', pieces.join('\n'), env);
  return {
    ...api,
    calls,
    state: env.state,
    docWheel: (ev) => docListeners.wheel(ev),
    setNow: (ms) => { now = ms; },
    advance: (ms) => { now += ms; },
  };
}

function makeWheelEvent(target, opts = {}) {
  const ev = {
    target,
    currentTarget: target,
    deltaX: opts.dx ?? 0,
    deltaY: opts.dy ?? 40,
    deltaMode: opts.deltaMode ?? 0,
    ctrlKey: !!opts.ctrlKey,
    metaKey: !!opts.metaKey,
    shiftKey: !!opts.shiftKey,
    altKey: !!opts.altKey,
    clientX: opts.clientX ?? 20,
    clientY: opts.clientY ?? 20,
    cancelable: true,
    defaultPrevented: !!opts.defaultPrevented,
    stopped: false,
    preventDefault() { ev.defaultPrevented = true; },
    stopPropagation() { ev.stopped = true; },
  };
  return ev;
}

test('1. Focus 2-split: continuous wheel from active Card A body to inactive Card B body within 60ms is not swallowed', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  const cardB = makeCard('egd-memo-card', 'card-b');
  cardA.root.classList.add('egd-card-fullscreen');
  cardB.root.classList.add('egd-card-focus-split-secondary');
  const h = makeHarness({
    cards: [cardA.root, cardB.root],
    state: { activeEntityId: 'card-a', cardFullscreen: { cardId: 'card-a', mode: 'focus', split: { cardId: 'card-b' } } },
  });

  h.setNow(1000);
  assert.equal(h.routeCanvasWheel(makeWheelEvent(cardA.scroller)), false, 'active Card A body scrolls natively');
  assert.equal(h.wheelSession.owner, 'entity');
  assert.equal(h.wheelSession.entityId, 'card-a');

  // 60ms later (< 140ms idle window): pointer crosses directly to split Card B body
  for (const dt of [60, 60, 60]) {
    h.advance(dt);
    const consumed = h.routeCanvasWheel(makeWheelEvent(cardB.scroller));
    assert.equal(consumed, false, 'continuous wheel onto Focus split Card B must yield to Card B, not be swallowed');
  }
  assert.equal(h.calls.pan, 0, 'no canvas pan');
  assert.equal(h.calls.zoom, 0, 'no canvas zoom');
});

test('2. Focus mode: continuous wheel from active Card A body onto Card A header or chrome bar (chromeBarWheel=on) is not lost', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  const cardB = makeCard('egd-memo-card', 'card-b');
  cardA.root.classList.add('egd-card-fullscreen');
  cardB.root.classList.add('egd-card-focus-split-secondary');
  const barA = M.buildChromeBar('card-a');
  const barB = M.buildChromeBar('card-b');
  const h = makeHarness({
    cards: [cardA.root, cardB.root],
    barWheel: 'on',
    state: { activeEntityId: 'card-a', cardFullscreen: { cardId: 'card-a', mode: 'focus', split: { cardId: 'card-b' } } },
  });

  h.setNow(1000);
  assert.equal(h.routeCanvasWheel(makeWheelEvent(cardA.scroller)), false);
  assert.equal(h.wheelSession.owner, 'entity');

  // 60ms later onto Card A's in-card header
  h.advance(60);
  assert.equal(h.routeCanvasWheel(makeWheelEvent(cardA.header)), false, 'Focus Card A header yields like a fresh gesture without panning');
  assert.equal(h.calls.pan, 0);

  // 60ms later onto Card A's Layer 2 chrome bar with chromeBarWheel=on -> scrolls Card A body
  h.advance(60);
  const beforeA = cardA.scroller.scrollTop;
  assert.equal(h.routeCanvasWheel(makeWheelEvent(barA.title, { dy: 60 })), true);
  assert.equal(cardA.scroller.scrollTop, beforeA + 60, 'Card A chrome bar forwards continuous wheel to Card A body');

  // 60ms later onto Card B's Layer 2 chrome bar with chromeBarWheel=on -> scrolls Card B body
  h.advance(60);
  const beforeB = cardB.scroller.scrollTop;
  assert.equal(h.routeCanvasWheel(makeWheelEvent(barB.title, { dy: 80 })), true);
  assert.equal(cardB.scroller.scrollTop, beforeB + 80, 'Card B chrome bar forwards continuous wheel to Card B body');
  assert.equal(h.calls.pan, 0);
});

test('3. Mid-flight safety preserved: Desk mode (unified=off) active entity session grazing non-fullscreen overlay still blocks accidental canvas pan', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  const cardB = makeCard('egd-memo-card', 'card-b');
  const h = makeHarness({
    cards: [cardA.root, cardB.root],
    unifiedPref: 'off',
    state: { activeEntityId: 'card-a', cardFullscreen: null },
  });

  h.setNow(1000);
  assert.equal(h.routeCanvasWheel(makeWheelEvent(cardA.scroller)), false);
  assert.equal(h.wheelSession.owner, 'entity');

  // 30ms later pointer grazes Desk Card B (not a fullscreen pane): must stay swallowed (no sudden canvas pan)
  h.advance(30);
  assert.equal(h.routeCanvasWheel(makeWheelEvent(cardB.scroller)), true);
  assert.equal(h.calls.pan, 0, 'grazing another Desk card mid-flight never switches to canvas pan');
});

test('4. forwardChromeBarWheelToCardBody accumulates sub-pixel trackpad deltas instead of rounding each 0.3px tick to 0', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  const browserB = makeCard('egd-browser-card', 'browser-b');
  cardA.root.classList.add('egd-card-fullscreen');
  browserB.root.classList.add('egd-card-focus-split-secondary');
  const barA = M.buildChromeBar('card-a');
  const barB = M.buildChromeBar('browser-b');
  const h = makeHarness({
    cards: [cardA.root, browserB.root],
    barWheel: 'on',
    state: { activeEntityId: 'card-a', cardFullscreen: { cardId: 'card-a', mode: 'focus', split: { cardId: 'browser-b' } } },
  });

  // 4 ticks of 0.3px = 1.2px -> must advance by 1px instead of 0px
  const startTop = cardA.scroller.scrollTop;
  for (let i = 0; i < 4; i++) {
    h.advance(20);
    assert.equal(h.routeCanvasWheel(makeWheelEvent(barA.title, { dy: 0.3 })), true);
  }
  assert.equal(cardA.scroller.scrollTop, startTop + 1, 'sub-pixel ticks accumulate to 1px on DOM scroller');

  // Browser card: 3 ticks of 0.3px * 1.35 = 1.215px -> must send at least 1px via actor queue
  for (let i = 0; i < 3; i++) {
    h.advance(20);
    assert.equal(h.routeCanvasWheel(makeWheelEvent(barB.title, { dy: 0.3 })), true);
  }
  const totalBrowserDelta = h.calls.drive.reduce((sum, item) => sum + item.value, 0);
  assert.ok(totalBrowserDelta >= 1, `sub-pixel ticks accumulate for Browser card (got ${totalBrowserDelta})`);
});

test('5. Single wheel event never double-pans, double-scrolls, or re-handles an already defaultPrevented event across document + card listeners', () => {
  const viewport = new ScrollEl('div', { id: 'egd-canvas-viewport' });
  const browser = makeCard('egd-browser-card', 'web-1');
  viewport.append(browser.root);

  const browserCardHandlerSrc = core.cardHandlers.find(t => /xulBrowser/.test(t));
  assert.ok(browserCardHandlerSrc);

  // 5a. Pre-prevented event at document capture listener is skipped (0 pan, 0 zoom)
  const hPrevented = makeHarness({
    cards: [browser.root],
    state: { activeEntityId: 'web-1', cardFullscreen: null },
  });
  const alreadyHandled = makeWheelEvent(browser.page, { dy: 60, defaultPrevented: true });
  hPrevented.docWheel(alreadyHandled);
  assert.equal(hPrevented.calls.pan, 0, 'pre-prevented wheel must not pan a second time');
  assert.equal(hPrevented.calls.zoom, 0, 'pre-prevented wheel must not zoom a second time');

  // 5b. Full Desk chain: document capture -> card capture -> bodyCapture bubble.
  // Document capture consumes plain Desk wheel with stopPropagation(), so card listener does not run: pan === 1.
  const hDesk = makeHarness({
    cards: [browser.root],
    state: { activeEntityId: 'web-1', cardFullscreen: null },
  });
  const cardDesk = M.makeCardHandler(browserCardHandlerSrc, {
    core,
    state: hDesk.state,
    card: browser.root,
    body: browser.body,
    wrap: browser.wrap,
    page: browser.page,
    bodyCapture: browser.capture,
  });
  const deskEv = makeWheelEvent(browser.page, { dy: 40 });
  hDesk.docWheel(deskEv);
  if (!deskEv.stopped) cardDesk.handler(deskEv);
  assert.equal(hDesk.calls.pan + cardDesk.calls.pan, 1, 'Desk plain wheel pans exactly once');

  // 5c. Inactive Focus split Browser shield with sideDockWheel=on:
  // document capture yields (returns false), card capture (currentTarget=card) ignores, bodyCapture forwards ONCE.
  browser.root.classList.add('egd-card-focus-split-secondary');
  browser.capture._hidden = false;
  const hShield = makeHarness({
    cards: [browser.root],
    sideDock: 'on',
    state: { activeEntityId: 'other', cardFullscreen: { cardId: 'other', mode: 'focus', split: { cardId: 'web-1' } } },
  });
  const shieldDrives = [];
  const cardShield = M.makeCardHandler(browserCardHandlerSrc, {
    core,
    sideDockWheelPref: 'on',
    state: hShield.state,
    card: browser.root,
    body: browser.body,
    wrap: browser.wrap,
    page: browser.page,
    bodyCapture: browser.capture,
    env: {
      driveBrowserCardScroll: (card, payload) => { shieldDrives.push({ cardId: card.id, ...payload }); },
    },
  });
  const shieldEv = makeWheelEvent(browser.capture, { dy: 50 });
  hShield.docWheel(shieldEv);
  assert.equal(shieldEv.stopped, false, 'document capture yields to Focus split pane');
  // Card capture listener (currentTarget = card)
  shieldEv.currentTarget = browser.root;
  cardShield.handler(shieldEv);
  // bodyCapture bubble listener (currentTarget = bodyCapture)
  if (!shieldEv.stopped) {
    shieldEv.currentTarget = browser.capture;
    cardShield.handler(shieldEv);
  }
  assert.equal(hShield.calls.pan + cardShield.calls.pan, 0, 'no canvas pan on Focus shield');
  assert.equal(shieldDrives.length, 1, 'shield forwards browser scroll exactly once');
  assert.equal(shieldDrives[0].value, 50);
});
