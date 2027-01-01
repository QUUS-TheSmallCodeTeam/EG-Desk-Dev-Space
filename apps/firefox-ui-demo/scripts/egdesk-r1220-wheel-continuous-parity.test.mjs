// Round 20261220 lane wheel review follow-up (F1b, F1c, F1d, F1e):
// Continuous wheel parity with fresh gestures on R3-M1 chrome bars, non-forwarded horizontal/Shift
// chrome-bar wheels, Side-Dock stack headers, and sub-pixel accumulator idle/reversal reset.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';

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

class ScrollEl extends M.FakeEl {
  constructor(tag = 'div', opts = {}) {
    super(tag, opts);
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.scrollWidth = 0;
    this.clientWidth = 0;
  }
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
  const body = new ScrollEl('div', { classes: ['egd-card-body'] });
  root.append(header, body);
  let scroller = null;
  if (rootClass === 'egd-browser-card') {
    const wrap = new ScrollEl('div', { classes: ['egd-card-wrap'] });
    wrap.append(new ScrollEl('browser'));
    body.append(wrap, new ScrollEl('div', { classes: ['egd-card-body-capture'], hidden: true }));
  } else {
    scroller = new ScrollEl('div', { classes: ['egd-result-body'] });
    Object.assign(scroller, { scrollTop: 100, scrollHeight: 2000, clientHeight: 400, clientWidth: 600 });
    body.append(scroller);
  }
  return { root, header, body, scroller };
}

function makeHarness({ cards, state, barWheel = '', sideDock = '' }) {
  const bar = cutBarWheel(src);
  let now = 1000;
  const calls = { pan: 0, zoom: 0, hum: 0, drive: [] };
  const byId = new Map(cards.map(c => [c.id, c]));
  const prefs = {
    'egdesk.deskWheelUnified': '',
    'egdesk.chromeBarWheel': barWheel,
    'egdesk.sideDockWheel': sideDock,
  };
  const env = {
    state: Object.assign({ activeEntityId: null, cardFullscreen: null, humCard: () => { calls.hum++; } }, state),
    document: { getElementById: id => byId.get(id) || null },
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
    ChromeUtils: { importESModule: () => ScrollRail },
    driveBrowserCardScroll: (card, payload) => { calls.drive.push({ cardId: card.id, ...payload }); return Promise.resolve({}); },
  };
  const pieces = [
    core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane,
    bar.pref, bar.forward, core.guard, core.allowActive, core.allowHud,
    core.session, core.reset, core.resolveOwner, core.router,
    'return { routeCanvasWheel, wheelSession, resetWheelSession };',
  ];
  const api = M.compileInEnv('', pieces.join('\n'), env);
  return {
    ...api,
    calls,
    advance: (ms) => { now += ms; },
  };
}

function wheel(target, { dy = 40, dx = 0, shiftKey = false } = {}) {
  return {
    target, deltaX: dx, deltaY: dy, deltaMode: 0,
    ctrlKey: false, metaKey: false, shiftKey, altKey: false,
    clientX: 20, clientY: 20, cancelable: true,
    preventDefault() {}, stopPropagation() {},
  };
}

test('T13: a vertical gesture in a long relation list stays there, and a Desk glide crossing it stays on the Desk', () => {
  const map = M.buildCard('egd-ontology-card', 'map');
  const list = new ScrollEl('div', { classes: ['egd-ontology-graph-node-card-scroll'] });
  const label = new ScrollEl('span');
  list.append(label);
  map.stage.append(list);
  Object.assign(list, { clientHeight: 390, scrollHeight: 540 });
  const h = makeHarness({ cards: [map.root], state: { activeEntityId: map.root.id } });
  const fresh = ev => { h.resetWheelSession(); return h.routeCanvasWheel(ev); };
  assert.equal(fresh(wheel(label)), false, 'a nested label scrolls its list natively');
  list.scrollTop = 150;
  h.advance(30);
  assert.equal(h.routeCanvasWheel(wheel(list)), false, 'the end of the list keeps the gesture');
  h.advance(30);
  assert.equal(h.routeCanvasWheel(wheel(map.stage)), true, 'leaving the list does not zoom the graph');
  assert.equal(h.calls.pan, 0, 'the Desk did not move');
  assert.equal(fresh(wheel(map.stage)), true);
  h.advance(30);
  assert.equal(h.routeCanvasWheel(wheel(label)), true);
  assert.equal(h.calls.pan, 2, 'a gesture begun over the graph keeps moving the Desk');
  assert.equal(fresh({ ...wheel(label), ctrlKey: true }), true);
  assert.equal(h.calls.zoom, 1);
  for (const ev of [{ ...wheel(label), metaKey: true }, wheel(label, { dx: 50, dy: 4 }), wheel(label, { shiftKey: true })]) {
    assert.equal(fresh(ev), true, 'modified and horizontal gestures stay with the Desk');
  }
  assert.equal(h.calls.pan, 5);
  map.root.dataset.egdCardLease = 'agent';
  assert.equal(fresh(wheel(label)), true);
  delete map.root.dataset.egdCardLease;
  list.scrollHeight = list.clientHeight;
  assert.equal(fresh(wheel(label)), true);
  assert.equal(h.calls.pan, 7, 'neither a leased card nor a short list can catch the wheel');
  list.scrollHeight = 540;
  assert.equal(fresh(wheel(label)), false);
  h.advance(50);
  assert.equal(h.routeCanvasWheel(wheel(new ScrollEl('div', { id: 'egd-canvas-layer' }))), true);
  assert.equal(h.calls.pan, 8, 'an intentional move over blank Desk recovers the same way as other scrolls');
});

test('F1b: chromeBarWheel=off, continuous wheel from active Focus Card A body to split Card B chrome bar matches fresh gesture (returns false, pan=0)', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  const cardB = makeCard('egd-memo-card', 'card-b');
  cardA.root.classList.add('egd-card-fullscreen');
  cardB.root.classList.add('egd-card-focus-split-secondary');
  const barB = M.buildChromeBar('card-b');
  const h = makeHarness({
    cards: [cardA.root, cardB.root],
    barWheel: '',
    state: { activeEntityId: 'card-a', cardFullscreen: { cardId: 'card-a', mode: 'focus', split: { cardId: 'card-b' } } },
  });

  // Fresh gesture baseline on Card B chrome bar
  const fresh = h.routeCanvasWheel(wheel(barB.title, { dy: 40 }));
  assert.equal(fresh, false);

  // Continuous gesture: Card A body -> 60ms -> Card B chrome bar
  h.advance(500);
  assert.equal(h.routeCanvasWheel(wheel(cardA.scroller, { dy: 40 })), false);
  assert.equal(h.wheelSession.owner, 'entity');
  h.advance(60);
  const cont = h.routeCanvasWheel(wheel(barB.title, { dy: 40 }));
  assert.equal(cont, fresh, 'continuous wheel on R3-M1 chrome bar must match fresh gesture');
  assert.equal(h.calls.pan, 0);
});

test('F1c: chromeBarWheel=on, continuous pure-horizontal or Shift wheel onto Focus chrome bar matches fresh gesture (returns false, pan=0)', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  cardA.root.classList.add('egd-card-fullscreen');
  const barA = M.buildChromeBar('card-a');
  const h = makeHarness({
    cards: [cardA.root],
    barWheel: 'on',
    state: { activeEntityId: 'card-a', cardFullscreen: { cardId: 'card-a', mode: 'focus', split: null } },
  });

  for (const opts of [{ dx: 40, dy: 0 }, { dx: 0, dy: 40, shiftKey: true }]) {
    h.advance(500);
    const fresh = h.routeCanvasWheel(wheel(barA.title, opts));
    assert.equal(fresh, false);

    h.advance(500);
    assert.equal(h.routeCanvasWheel(wheel(cardA.scroller, { dy: 40 })), false);
    assert.equal(h.wheelSession.owner, 'entity');
    h.advance(60);
    const cont = h.routeCanvasWheel(wheel(barA.title, opts));
    assert.equal(cont, fresh, `continuous non-forwarded chrome-bar wheel must match fresh gesture (${JSON.stringify(opts)})`);
    assert.equal(h.calls.pan, 0);
  }
});

test('F1e: sideDockWheel=on, continuous wheel from active card body onto Side-Dock stack header matches fresh gesture (returns false, pan=0)', () => {
  const cardA = makeCard('egd-result-card', 'card-a');
  const dockCard = makeCard('egd-memo-card', 'dock-b');
  cardA.root.classList.add('egd-card-fullscreen');
  dockCard.root.classList.add('egd-side-dock-card');
  const stack = M.buildSideDockStackItem(dockCard.root);
  const h = makeHarness({
    cards: [cardA.root, dockCard.root],
    sideDock: 'on',
    state: { activeEntityId: 'card-a', cardFullscreen: { cardId: 'card-a', mode: 'focus', split: null } },
  });

  const fresh = h.routeCanvasWheel(wheel(stack.head, { dy: 40 }));
  assert.equal(fresh, false);

  h.advance(500);
  assert.equal(h.routeCanvasWheel(wheel(cardA.scroller, { dy: 40 })), false);
  assert.equal(h.wheelSession.owner, 'entity');
  h.advance(60);
  const cont = h.routeCanvasWheel(wheel(stack.head, { dy: 40 }));
  assert.equal(cont, fresh, 'continuous wheel on Side-Dock stack head must match fresh gesture');
  assert.equal(h.calls.pan, 0);
});

test('F1d: chromeBarWheelSubpixel resets stale remainder after idle > WHEEL_SESSION_IDLE_MS or direction reversal', async () => {
  const browser = makeCard('egd-browser-card', 'web-1');
  const card = makeCard('egd-result-card', 'card-1');
  browser.root.classList.add('egd-card-fullscreen');
  card.root.classList.add('egd-card-focus-split-secondary');
  const barWeb = M.buildChromeBar('web-1');
  const barCard = M.buildChromeBar('card-1');
  const h = makeHarness({
    cards: [browser.root, card.root],
    barWheel: 'on',
    state: { activeEntityId: 'web-1', cardFullscreen: { cardId: 'web-1', mode: 'focus', split: { cardId: 'card-1' } } },
  });

  // 3 rapid 0.3px ticks on Browser chrome bar: 0.3 * 1.35 * 3 = 1.215 -> sends 1, remainder +0.215
  for (let i = 0; i < 3; i++) {
    h.advance(20);
    assert.equal(h.routeCanvasWheel(wheel(barWeb.title, { dy: 0.3 })), true);
  }
  await new Promise(r => setImmediate(r));
  assert.deepEqual(h.calls.drive.map(d => d.value), [1]);

  // After 10s idle, a single 0.3px tick (0.405px) must NOT inherit stale +0.215 and immediately fire 1px
  h.advance(10000);
  assert.equal(h.routeCanvasWheel(wheel(barWeb.title, { dy: 0.3 })), true);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(h.calls.drive.map(d => d.value), [1], 'stale Browser subpixel remainder must expire after idle');

  // Same for DOM scroller: 1 tick of +0.3 (rem +0.3), then 10s idle, then 1 tick of +0.3 -> still 0 movement
  const startTop = card.scroller.scrollTop;
  h.advance(20);
  assert.equal(h.routeCanvasWheel(wheel(barCard.title, { dy: 0.3 })), true);
  assert.equal(card.scroller.scrollTop, startTop);
  h.advance(10000);
  assert.equal(h.routeCanvasWheel(wheel(barCard.title, { dy: 0.3 })), true);
  assert.equal(card.scroller.scrollTop, startTop, 'stale DOM scroller subpixel remainder must expire after idle');

  // Direction reversal resets positive remainder cleanly before scrolling up
  h.advance(20);
  assert.equal(h.routeCanvasWheel(wheel(barCard.title, { dy: -0.3 })), true);
  h.advance(20);
  assert.equal(h.routeCanvasWheel(wheel(barCard.title, { dy: -0.3 })), true);
  assert.equal(card.scroller.scrollTop, startTop - 1, 'reversed direction scrolls cleanly without stale positive bias');
});
