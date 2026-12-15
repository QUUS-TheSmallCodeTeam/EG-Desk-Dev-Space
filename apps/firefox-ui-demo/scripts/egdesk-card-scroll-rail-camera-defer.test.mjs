// 임시 이름 (Lane PERFRAIL): EGDESK_SCROLL_RAIL_CAMERA_DEFER 단위 시험.
// 기본 꺼짐 음성 대조(꺼짐 = 기존과 동일), 켬에서 카메라 이동 중 재측정 0회 및 정착 뒤 1회,
// 켬/끔 최종 레일 위치·크기 일치, 카드 안 스크롤·크기 바뀜·내용 바뀜·카드 전환 등 즉시 무효화 검증.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  SCROLL_RAIL_CAMERA_DEFER_CAPABILITY,
  SCROLL_RAIL_CAMERA_DEFER_FLAG,
  createDeskCardScrollRailController,
  isScrollRailCameraDeferCapEnabled,
  projectRailScreenGeometryFromWorld,
} from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import {
  computeScrollRailScreenGeometry,
} from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const BRIDGE_SRC = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
const REAL_ENGINE_SRC = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
const SURFACE_SRC = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function createHarness({
  chromeHostEnabled = true,
  initialCameraDefer = false,
  initialTranslatePosition = false,
  cardBox = { left: 40, top: 70, width: 450, height: 420, zIndex: 40080 },
  scrollHeight = 1400,
  clientHeight = 350,
  trackClientHeight = 352,
  cardType = 'chat',
} = {}) {
  const counts = {
    scrollHeight: 0,
    clientHeight: 0,
    trackClientHeight: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    getComputedStyle: 0,
    computeChromeGeometry: 0,
    queryBrowserScroll: 0,
  };
  const resetCounts = () => {
    for (const k of Object.keys(counts)) counts[k] = 0;
  };

  let rafSeq = 1;
  const rafQueue = new Map();
  let intervalSeq = 1;
  const intervals = new Map();
  const mutationObservers = [];
  const resizeObservers = [];

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.opts = null;
      this.disconnected = false;
      mutationObservers.push(this);
    }
    observe(target, opts) {
      this.target = target;
      this.opts = opts;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(records) {
      if (!this.disconnected) this.cb(records);
    }
  }

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = new Set();
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.targets.add(target);
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
      this.targets.clear();
    }
    trigger(entries) {
      if (!this.disconnected) this.cb(entries);
    }
  }

  function makeNode(tag, {
    id = '',
    className = '',
    style = {},
    isCard = false,
    isScroller = false,
    isTrack = false,
    sh = 0,
    ch = 0,
    cw = 400,
    ow = 0,
    oh = 0,
  } = {}) {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const children = [];
    const attrs = new Map();
    let _sh = sh;
    let _ch = ch;
    let _ow = ow;
    let _oh = oh;
    let _scrollTop = 0;

    const node = {
      localName: tag,
      tagName: tag.toUpperCase(),
      id,
      parentNode: null,
      get parentElement() { return this.parentNode; },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        contains: (c) => classes.has(c),
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      },
      dataset: {},
      style: {
        ...style,
        setProperty(k, v) { this[k] = v; },
        getPropertyValue(k) { return this[k] || ''; },
      },
      isConnected: true,
      hidden: false,
      disabled: false,
      clientWidth: cw,
      get scrollTop() { return _scrollTop; },
      set scrollTop(v) { _scrollTop = v; },
      get scrollHeight() {
        if (isScroller) counts.scrollHeight += 1;
        return _sh;
      },
      set scrollHeight(v) { _sh = v; },
      get clientHeight() {
        if (isScroller) counts.clientHeight += 1;
        if (isTrack) counts.trackClientHeight += 1;
        return _ch;
      },
      set clientHeight(v) { _ch = v; },
      get offsetWidth() {
        if (isCard) counts.offsetWidth += 1;
        return _ow || parseFloat(this.style.width) || 0;
      },
      set offsetWidth(v) { _ow = v; },
      get offsetHeight() {
        if (isCard) counts.offsetHeight += 1;
        return _oh || parseFloat(this.style.height) || 0;
      },
      set offsetHeight(v) { _oh = v; },
      textContent: '',
      children,
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        if (child.parentNode && Array.isArray(child.parentNode.children)) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx >= 0) child.parentNode.children.splice(idx, 1);
        }
        children.push(child);
        child.parentNode = node;
        return child;
      },
      append(...kids) { kids.forEach((k) => node.appendChild(k)); },
      remove() { node.isConnected = false; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatch(type, ev = {}) {
        const event = {
          type,
          button: 0,
          target: node,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.propagationStopped = true; },
          ...ev,
        };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
        return event;
      },
      getBoundingClientRect() {
        if (isCard) {
          const l = state.pan.x + (parseFloat(node.style.left) || 0) * state.zoom;
          const t = state.pan.y + (parseFloat(node.style.top) || 0) * state.zoom;
          const w = (parseFloat(node.style.width) || _ow || 400) * state.zoom;
          const h = (parseFloat(node.style.height) || _oh || 400) * state.zoom;
          return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
        }
        return { left: 0, top: 0, width: 18, height: parseFloat(node.style.height) || _ch || 200 };
      },
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (n) => {
          for (const c of n.children) {
            if (cls && c.classList.contains(cls)) return c;
            const found = walk(c);
            if (found) return found;
          }
          return null;
        };
        return walk(node);
      },
      querySelectorAll() {
        const out = [];
        const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
        walk(node);
        return out;
      },
    };
    return node;
  }

  const cards = new Map();
  const layer = makeNode('div', { id: 'egd-canvas-layer', style: { transform: 'translate(40px, 60px) scale(1)' } });
  const chromeHost = makeNode('div', { id: 'egd-card-chrome-rail-slot' });
  const docElement = makeNode('html', { className: 'egd-design-virtual' });
  let createdTrack = null;

  const doc = {
    documentElement: docElement,
    createElement(tag) {
      const n = makeNode(tag);
      return new Proxy(n, {
        set(target, prop, value) {
          target[prop] = value;
          if (prop === 'className' && String(value).includes('egd-card-scroll-rail-track')) {
            createdTrack = target;
            Object.defineProperty(target, 'clientHeight', {
              configurable: true,
              get() {
                counts.trackClientHeight += 1;
                const h = parseFloat(ctrl?.element?.style?.height);
                return Number.isFinite(h) && h > 68 ? Math.round(h - 68) : trackClientHeight;
              },
            });
          }
          return true;
        },
      });
    },
    getElementById: (id) => cards.get(id) || null,
  };

  const state = {
    activeEntityId: 'card-1',
    pan: { x: 40, y: 60 },
    zoom: 1,
    zoomTarget: 1,
    cardFullscreen: null,
    surface: {},
  };

  const card1 = makeNode('section', {
    id: 'card-1',
    className: cardType === 'browser' ? 'egd-canvas-card egd-browser-card' : 'egd-canvas-card egd-chat-card',
    style: {
      left: `${cardBox.left}px`,
      top: `${cardBox.top}px`,
      width: `${cardBox.width}px`,
      height: `${cardBox.height}px`,
      zIndex: String(cardBox.zIndex),
    },
    isCard: true,
    ow: cardBox.width,
    oh: cardBox.height,
  });
  const scroller1 = makeNode('div', {
    className: 'egd-codex-messages',
    isScroller: true,
    sh: scrollHeight,
    ch: clientHeight,
  });
  const altPane1 = makeNode('div', {
    className: 'egdesk-file-tree-panel',
    isScroller: true,
    sh: 900,
    ch: 300,
  });
  const zoomOutBar = makeNode('div', { className: 'egd-zoom-out-controls' });
  const semanticProxy = makeNode('button', { className: 'egd-semantic-proxy' });
  card1.append(scroller1, altPane1, zoomOutBar, semanticProxy);
  layer.appendChild(card1);
  cards.set('card-1', card1);

  const card2 = makeNode('section', {
    id: 'card-2',
    className: 'egd-canvas-card egd-chat-card',
    style: { left: '540px', top: '90px', width: '380px', height: '360px', zIndex: '40085' },
    isCard: true,
    ow: 380,
    oh: 360,
  });
  const scroller2 = makeNode('div', {
    className: 'egd-codex-messages',
    isScroller: true,
    sh: 1100,
    ch: 280,
  });
  card2.appendChild(scroller2);
  layer.appendChild(card2);
  cards.set('card-2', card2);

  let cameraMoving = false;
  let hostOn = chromeHostEnabled;
  let browserMetrics = { scrollTop: 120, scrollHeight: 1600, clientHeight: 400, maxScroll: 1200, scrollable: true };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    MutationObserver: FakeMutationObserver,
    ResizeObserver: FakeResizeObserver,
    getComputedStyle() {
      counts.getComputedStyle += 1;
      return { overflowY: 'auto', display: 'block', visibility: 'visible' };
    },
    requestAnimationFrame(fn) {
      const id = rafSeq++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    setInterval(fn) {
      const id = intervalSeq++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(fn) {
      return setTimeout(fn, 0);
    },
    clearTimeout(id) {
      clearTimeout(id);
    },
  };

  const computeChromeGeometry = (card) => {
    counts.computeChromeGeometry += 1;
    const geom = computeScrollRailScreenGeometry(
      card,
      { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight },
      { pan: { ...state.pan }, zoom: state.zoom },
    );
    return geom ? { ...geom, cardId: card.id } : null;
  };

  const ctrl = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    getChromeHost: () => (hostOn ? chromeHost : null),
    computeChromeGeometry,
    isLookOn: () => true,
    initialTranslatePosition,
    initialCameraDefer,
    isCameraMoving: () => cameraMoving,
    queryBrowserScroll: async () => {
      counts.queryBrowserScroll += 1;
      return { ...browserMetrics };
    },
  });

  const flushRaf = async () => {
    const fns = [...rafQueue.values()];
    rafQueue.clear();
    for (const fn of fns) {
      await fn();
    }
  };

  const setCamera = (panX, panY, zoom) => {
    state.pan.x = panX;
    state.pan.y = panY;
    state.zoom = zoom;
    state.zoomTarget = zoom;
    layer.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  };

  const activeCardObserver = () => mutationObservers.find((o) => !o.disconnected && o.target === card1) || null;
  const activeResizeObserver = () => resizeObservers.find((o) => !o.disconnected && o.targets.has(card1)) || null;

  return {
    ctrl,
    counts,
    resetCounts,
    state,
    layer,
    chromeHost,
    card1,
    scroller1,
    altPane1,
    zoomOutBar,
    semanticProxy,
    card2,
    scroller2,
    win,
    rafQueue,
    intervals,
    flushRaf,
    setCamera,
    setCameraMoving: (v) => { cameraMoving = Boolean(v); },
    setChromeHostEnabled: (v) => { hostOn = Boolean(v); },
    setBrowserMetrics: (m) => { browserMetrics = m; },
    activeCardObserver,
    activeResizeObserver,
    makeNode,
    getTrack: () => createdTrack,
  };
}

function railSnapshot(ctrl) {
  const rail = ctrl.element;
  const thumb = rail.children[1].children[0];
  return {
    visible: rail.dataset.visible,
    hidden: rail.hidden,
    cardId: rail.dataset.cardId,
    chromeFixed: rail.dataset.chromeFixed || '',
    left: rail.style.left || '',
    top: rail.style.top || '',
    height: rail.style.height || '',
    transform: rail.style.transform || '',
    zIndex: rail.style.zIndex || '',
    counterScale: rail.style.getPropertyValue('--egd-rail-counter-scale') || '',
    thumbHeight: thumb.style.height || '',
    thumbTransform: thumb.style.transform || '',
  };
}

test('1. Flag registration (default OFF): EGDESK_SCROLL_RAIL_CAMERA_DEFER strictly gated on === "on" across bridge, allowlist, and surface', () => {
  assert.equal(SCROLL_RAIL_CAMERA_DEFER_FLAG, 'EGDESK_SCROLL_RAIL_CAMERA_DEFER');
  assert.equal(SCROLL_RAIL_CAMERA_DEFER_CAPABILITY, 'scrollRailCameraDefer');
  assert.equal(isScrollRailCameraDeferCapEnabled(null), false);
  assert.equal(isScrollRailCameraDeferCapEnabled({ capabilities: {} }), false);
  assert.equal(isScrollRailCameraDeferCapEnabled({ capabilities: { scrollRailCameraDefer: 'on' } }), false);
  assert.equal(isScrollRailCameraDeferCapEnabled({ capabilities: { scrollRailCameraDefer: true } }), true);

  assert.match(BRIDGE_SRC, /\.\.\.\(process\.env\.EGDESK_SCROLL_RAIL_CAMERA_DEFER === 'on' \? \{ scrollRailCameraDefer: true \} : \{\}\),/);
  assert.match(REAL_ENGINE_SRC, /'EGDESK_SCROLL_RAIL_CAMERA_DEFER'/);
  assert.match(SURFACE_SRC, /let scrollRailCameraDeferCapEnabled = false;/);
  assert.match(SURFACE_SRC, /state\.cardScrollRail\?\.setCameraDeferEnabled\?\.\(scrollRailCameraDeferCapEnabled\)/);
  assert.match(SURFACE_SRC, /initialCameraDefer: typeof scrollRailCameraDeferCapEnabled !== 'undefined' \? scrollRailCameraDeferCapEnabled : false/);
  assert.match(SURFACE_SRC, /state\?\.cardScrollRail\?\.onCameraSettled\?\.\(\)/);
});

test('2. Negative control (Flag OFF): preserves existing re-measurement during camera movement and leaves onCameraSettled as a no-op', async () => {
  for (const chromeHostEnabled of [true, false]) {
    const h = createHarness({ chromeHostEnabled, initialCameraDefer: false });
    assert.equal(h.ctrl.isCameraDeferEnabled(), false);
    await h.ctrl.syncImmediate();
    h.resetCounts();

    h.setCameraMoving(true);
    h.setCamera(10, 20, 0.5);
    await h.ctrl.syncImmediate();
    assert.ok(h.counts.scrollHeight > 0, `OFF(chrome=${chromeHostEnabled}) still measures scrollHeight during motion`);
    assert.ok(h.counts.clientHeight > 0, `OFF(chrome=${chromeHostEnabled}) still measures clientHeight during motion`);
    if (chromeHostEnabled) {
      assert.ok(h.counts.computeChromeGeometry > 0, 'OFF(chrome=true) still calls computeChromeGeometry');
    } else {
      assert.ok(h.counts.offsetWidth > 0 && h.counts.offsetHeight > 0, 'OFF(chrome=false) still reads offsetWidth/offsetHeight');
    }

    h.resetCounts();
    h.setCameraMoving(false);
    h.ctrl.onCameraSettled();
    assert.equal(h.rafQueue.size, 0, 'OFF: onCameraSettled schedules no extra rAF');
    assert.equal(h.activeResizeObserver(), null, 'OFF: no ResizeObserver attached');
    h.ctrl.dispose();
  }
});

test('3. Flag ON (Chrome Layer ON): 0 re-measurements during camera pan/zoom, screen projection moves rail, and exactly 1 re-measurement after settle', async () => {
  const h = createHarness({ chromeHostEnabled: true, initialCameraDefer: true });
  assert.equal(h.ctrl.isCameraDeferEnabled(), true);
  await h.ctrl.syncImmediate();
  assert.equal(h.ctrl.element.dataset.visible, '1');
  assert.equal(h.ctrl.element.style.left, '538px');
  assert.equal(h.ctrl.element.style.top, '130px');
  assert.equal(h.ctrl.element.style.height, '420px');

  h.resetCounts();
  h.setCameraMoving(true);

  const poses = [
    [468.529, 267.441, 0.3],
    [450.529, 255.441, 0.3],
    [220, 140, 0.4],
    [40, 60, 1.0],
    [-578.365, -249.183, 2.026],
  ];
  for (const [px, py, z] of poses) {
    h.setCamera(px, py, z);
    // Simulate syncGeometry(null), standalone syncGeometry(), camera-overlay MO churn, and syncImmediate() during movement
    h.ctrl.syncGeometry(null);
    h.ctrl.syncGeometry();
    h.activeCardObserver()?.trigger([
      { type: 'attributes', target: h.zoomOutBar, attributeName: 'style' },
      { type: 'attributes', target: h.semanticProxy, attributeName: 'hidden' },
    ]);
    await h.ctrl.syncImmediate();
    await h.flushRaf();
  }

  // Zero re-measurements during the entire camera motion!
  assert.equal(h.counts.scrollHeight, 0, '0 scrollHeight reads during motion');
  assert.equal(h.counts.clientHeight, 0, '0 clientHeight reads during motion');
  assert.equal(h.counts.trackClientHeight, 0, '0 track.clientHeight reads during motion');
  assert.equal(h.counts.getComputedStyle, 0, '0 getComputedStyle reads during motion');
  assert.equal(h.counts.computeChromeGeometry, 0, '0 computeChromeGeometry(gBCR) reads during motion');
  assert.equal(h.counts.offsetWidth, 0, '0 offsetWidth reads during motion');
  assert.equal(h.counts.offsetHeight, 0, '0 offsetHeight reads during motion');

  // Rail was accurately projected to the final 2.026x clipped pose during motion!
  assert.equal(h.ctrl.element.style.left, '423px');
  assert.equal(h.ctrl.element.style.top, '56px');
  assert.equal(h.ctrl.element.style.height, '652px');

  // Settle: cameraBatchEnd() calls onCameraSettled(), then settle apply() calls syncGeometry() (0 reads on settle apply!),
  // then 1 rAF runs the single post-settle re-measurement!
  h.setCameraMoving(false);
  h.ctrl.onCameraSettled();
  h.ctrl.syncGeometry();
  assert.equal(h.counts.computeChromeGeometry, 0, 'settle apply() syncGeometry causes 0 forced reflow reads');
  assert.equal(h.counts.scrollHeight, 0, 're-measurement deferred cleanly to the 1 post-settle rAF');

  await h.flushRaf();
  assert.equal(h.counts.computeChromeGeometry, 1, 'exactly 1 geometry measurement after settle');
  assert.equal(h.counts.getComputedStyle, 1, 'exactly 1 primary scroller check after settle');
  assert.ok(h.counts.scrollHeight >= 1, 'scrollHeight re-measured once after settle');
  assert.equal(h.counts.trackClientHeight, 1, 'track.clientHeight measured once after settle');

  // Calling onCameraSettled() again with no intervening move does 0 extra re-measurements
  h.resetCounts();
  h.ctrl.onCameraSettled();
  await h.flushRaf();
  assert.equal(h.counts.scrollHeight, 0);
  assert.equal(h.counts.computeChromeGeometry, 0);

  h.ctrl.dispose();
});

test('4. Flag ON (Chrome Layer OFF): 0 offsetWidth/offsetHeight and 0 scroll metric reads during zoom/pan, and 1 re-measurement after settle', async () => {
  const h = createHarness({ chromeHostEnabled: false, initialCameraDefer: true });
  await h.ctrl.syncImmediate();
  assert.equal(h.ctrl.element.dataset.visible, '1');
  assert.equal(h.ctrl.element.style.left, '498px');

  h.resetCounts();
  h.setCameraMoving(true);

  const zooms = [0.9, 0.7, 0.5, 0.4, 0.3, 0.6, 1.0, 1.5, 2.0];
  for (const z of zooms) {
    h.setCamera(40 - z * 30, 60 - z * 20, z);
    h.ctrl.syncGeometry();
    h.activeCardObserver()?.trigger([{ type: 'attributes', target: h.zoomOutBar, attributeName: 'hidden' }]);
    await h.ctrl.syncImmediate();
    await h.flushRaf();
  }

  assert.equal(h.counts.offsetWidth, 0, '0 offsetWidth reads during camera motion');
  assert.equal(h.counts.offsetHeight, 0, '0 offsetHeight reads during camera motion');
  assert.equal(h.counts.scrollHeight, 0, '0 scrollHeight reads during camera motion');
  assert.equal(h.counts.clientHeight, 0, '0 clientHeight reads during camera motion');
  assert.equal(h.counts.trackClientHeight, 0, '0 track.clientHeight reads during camera motion');
  assert.equal(h.counts.getComputedStyle, 0, '0 getComputedStyle reads during camera motion');

  // Settle: apply() calls syncGeometry() with 0 offset reads, then 1 rAF re-measures once
  h.setCameraMoving(false);
  h.ctrl.onCameraSettled();
  h.ctrl.syncGeometry();
  assert.equal(h.counts.offsetWidth, 0, 'settle apply() syncGeometry reads 0 offsetWidth');
  assert.equal(h.counts.offsetHeight, 0, 'settle apply() syncGeometry reads 0 offsetHeight');

  await h.flushRaf();
  assert.equal(h.counts.offsetWidth, 1, 'exactly 1 offsetWidth read after settle');
  assert.equal(h.counts.offsetHeight, 1, 'exactly 1 offsetHeight read after settle');
  assert.equal(h.counts.getComputedStyle, 1, 'exactly 1 primary scroller check after settle');
  assert.equal(h.counts.trackClientHeight, 1, 'exactly 1 track.clientHeight read after settle');

  h.ctrl.dispose();
});

test('5. Flag ON vs Flag OFF final settled rail position and size match identically (Chrome ON/OFF, with/without translate3d)', async () => {
  const scenarios = [
    { chromeHostEnabled: true, initialTranslatePosition: false, finalPose: [468.529, 267.441, 0.3] },
    { chromeHostEnabled: true, initialTranslatePosition: true, finalPose: [468.529, 267.441, 0.3] },
    { chromeHostEnabled: true, initialTranslatePosition: false, finalPose: [-578.365, -249.183, 2.026] },
    { chromeHostEnabled: true, initialTranslatePosition: true, finalPose: [-578.365, -249.183, 2.026] },
    { chromeHostEnabled: false, initialTranslatePosition: false, finalPose: [468.529, 267.441, 0.3] },
    { chromeHostEnabled: false, initialTranslatePosition: false, finalPose: [-578.365, -249.183, 2.026] },
  ];

  for (const sc of scenarios) {
    const run = async (deferOn) => {
      const h = createHarness({
        chromeHostEnabled: sc.chromeHostEnabled,
        initialTranslatePosition: sc.initialTranslatePosition,
        initialCameraDefer: deferOn,
      });
      await h.ctrl.syncImmediate();
      h.setCameraMoving(true);
      h.setCamera(200, 120, 0.5);
      h.ctrl.syncGeometry();
      h.setCamera(...sc.finalPose);
      h.ctrl.syncGeometry();
      h.setCameraMoving(false);
      h.ctrl.onCameraSettled();
      h.ctrl.syncGeometry();
      await h.flushRaf();
      if (!deferOn) await h.ctrl.syncImmediate();
      const snap = railSnapshot(h.ctrl);
      h.ctrl.dispose();
      return snap;
    };

    const offSnap = await run(false);
    const onSnap = await run(true);
    assert.deepEqual(
      onSnap,
      offSnap,
      `settled rail parity mismatch for chrome=${sc.chromeHostEnabled} translate=${sc.initialTranslatePosition} pose=${sc.finalPose.join(',')}`,
    );
  }
});

test('6. Immediate invalidation during camera movement: internal scroll, size change (style & ResizeObserver), content change, pane switch, active card switch', async () => {
  const h = createHarness({ chromeHostEnabled: true, initialCameraDefer: true });
  await h.ctrl.syncImmediate();
  h.setCameraMoving(true);
  h.setCamera(100, 80, 0.8);
  h.ctrl.syncGeometry();

  // (a) Internal card scroll while camera is moving -> immediate thumb update!
  h.resetCounts();
  h.scroller1.scrollTop = 525; // 50% of (1400 - 350 = 1050)
  h.scroller1.dispatch('scroll');
  assert.ok(h.counts.scrollHeight > 0, 'card scroll reads fresh scrollHeight immediately during motion');
  assert.equal(h.ctrl.element.children[1].getAttribute('aria-valuenow'), '50', 'aria-valuenow updated immediately on scroll');

  // (b) Card size change via inline style while camera is moving -> immediate re-measure!
  h.resetCounts();
  h.card1.style.height = '560px';
  h.card1.offsetHeight = 560;
  h.activeCardObserver().trigger([{ type: 'attributes', target: h.card1, attributeName: 'style' }]);
  await h.flushRaf();
  assert.ok(h.counts.computeChromeGeometry >= 1, 'card style size change invalidates geometry immediately during motion');
  assert.ok(h.counts.scrollHeight >= 1, 'card style size change re-measures scrollHeight immediately during motion');

  // (c) Card size change via ResizeObserver while camera is moving -> immediate re-measure!
  const ro = h.activeResizeObserver();
  assert.ok(ro, 'ResizeObserver attached when flag ON');
  // Initial baseline callback (no change)
  ro.trigger([{ target: h.card1, contentRect: { width: 450, height: 560 } }]);
  h.resetCounts();
  // Real resize callback
  ro.trigger([{ target: h.card1, contentRect: { width: 450, height: 620 } }]);
  await h.flushRaf();
  assert.ok(h.counts.computeChromeGeometry >= 1, 'ResizeObserver size change invalidates immediately during motion');
  assert.ok(h.counts.scrollHeight >= 1, 'ResizeObserver size change re-measures metrics immediately during motion');

  // (d) Card content change (childList & characterData) while camera is moving -> immediate re-measure!
  h.resetCounts();
  h.scroller1.scrollHeight = 2400;
  const msgNode = h.makeNode('div', { className: 'egd-msg' });
  h.scroller1.appendChild(msgNode);
  h.activeCardObserver().trigger([{ type: 'childList', target: h.scroller1, addedNodes: [msgNode], removedNodes: [] }]);
  await h.flushRaf();
  assert.ok(h.counts.scrollHeight >= 1, 'childList content change re-measures immediately during motion');

  h.resetCounts();
  h.activeCardObserver().trigger([{ type: 'characterData', target: msgNode }]);
  await h.flushRaf();
  assert.ok(h.counts.scrollHeight >= 1, 'characterData content change re-measures immediately during motion');

  // (e) Multi-pane scroller switch (mousedown inside another scrollable pane) while moving -> immediate re-measure!
  h.resetCounts();
  h.card1.dispatch('mousedown', { target: h.altPane1 });
  await h.flushRaf();
  assert.ok(h.counts.scrollHeight >= 1, 'pane switch re-measures immediately during motion');

  // (f) Active card switch while moving -> immediate re-measure of new card!
  h.resetCounts();
  h.state.activeEntityId = 'card-2';
  await h.ctrl.syncImmediate();
  assert.equal(h.ctrl.element.dataset.cardId, 'card-2');
  assert.ok(h.counts.computeChromeGeometry >= 1, 'active card switch re-measures geometry immediately during motion');
  assert.ok(h.counts.scrollHeight >= 1, 'active card switch re-measures scroll metrics immediately during motion');

  h.ctrl.dispose();
});

test('7. Browser card poll pauses during camera movement and runs once after settle', async () => {
  const h = createHarness({ chromeHostEnabled: true, initialCameraDefer: true, cardType: 'browser' });
  await h.ctrl.syncImmediate();
  assert.equal(h.counts.queryBrowserScroll, 1);
  assert.equal(h.intervals.size, 1, 'browser poll interval registered');
  const pollFn = [...h.intervals.values()][0];

  h.resetCounts();
  h.setCameraMoving(true);
  pollFn();
  pollFn();
  pollFn();
  await h.flushRaf();
  assert.equal(h.counts.queryBrowserScroll, 0, 'browser poll skipped while camera is moving');

  h.setCameraMoving(false);
  h.ctrl.onCameraSettled();
  await h.flushRaf();
  assert.equal(h.counts.queryBrowserScroll, 1, 'browser scroll re-queried once after settle');

  h.ctrl.dispose();
});

test('8. projectRailScreenGeometryFromWorld matches computeScrollRailScreenGeometry across 0.3x, 0.4x, 1.0x, and clipped 2.026x', () => {
  const worldRect = { left: 40, top: 70, width: 450, height: 420, zIndex: 40082 };
  const vp = { left: 0, top: 0, width: 1280, height: 720 };
  const poses = [
    { pan: { x: 468.529, y: 267.441 }, zoom: 0.3 },
    { pan: { x: 220, y: 140 }, zoom: 0.4 },
    { pan: { x: 40, y: 60 }, zoom: 1.0 },
    { pan: { x: -578.365, y: -249.183 }, zoom: 2.026 },
  ];
  for (const cam of poses) {
    const mockCard = {
      style: {
        left: `${worldRect.left}px`,
        top: `${worldRect.top}px`,
        width: `${worldRect.width}px`,
        height: `${worldRect.height}px`,
        zIndex: '40080',
      },
      getBoundingClientRect() {
        const l = cam.pan.x + worldRect.left * cam.zoom;
        const t = cam.pan.y + worldRect.top * cam.zoom;
        const w = worldRect.width * cam.zoom;
        const h = worldRect.height * cam.zoom;
        return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
      },
    };
    const expected = computeScrollRailScreenGeometry(mockCard, vp, cam);
    const projected = projectRailScreenGeometryFromWorld(worldRect, cam, vp);
    assert.deepEqual(projected, expected, `projection matches at zoom=${cam.zoom}`);
  }
});

test('9. Mid-gesture stall settle waits until camera is truly idle, non-structural class churn skips re-measure, and apply syncGeometry avoids offset reads', async () => {
  const timers = [];
  const h = createHarness({ chromeHostEnabled: false, initialCameraDefer: true });
  h.win.setTimeout = (fn) => {
    const id = timers.length + 1;
    timers.push({ id, fn, cleared: false });
    return id;
  };
  h.win.clearTimeout = (id) => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
  };

  await h.ctrl.syncImmediate();
  h.resetCounts();

  h.setCameraMoving(true);
  h.setCamera(10, 20, 0.5);
  h.ctrl.syncGeometry();

  // Non-structural class toggle while ResizeObserver is active -> 0 re-measurements
  h.card1.classList.add('egd-ambient-dim');
  h.activeCardObserver().trigger([{ type: 'attributes', target: h.card1, attributeName: 'class' }]);
  await h.flushRaf();
  assert.equal(h.counts.scrollHeight, 0, 'non-structural class toggle causes 0 scrollHeight reads during motion');
  assert.equal(h.counts.offsetWidth, 0, 'non-structural class toggle causes 0 offsetWidth reads during motion');

  // Even after an explicit inline size invalidation, syncGeometry() from apply() uses explicit style box (0 offset reads)
  h.card1.style.height = '500px';
  h.activeCardObserver().trigger([{ type: 'attributes', target: h.card1, attributeName: 'style' }]);
  h.ctrl.syncGeometry();
  assert.equal(h.counts.offsetWidth, 0, 'apply syncGeometry avoids synchronous offsetWidth forced reflow');
  assert.equal(h.counts.offsetHeight, 0, 'apply syncGeometry avoids synchronous offsetHeight forced reflow');
  await h.flushRaf();
  assert.ok(h.counts.scrollHeight >= 1, 'clean rAF still re-measures immediately after style size change');

  // Mid-gesture stall settle (onCameraSettled called while isCameraMoving is still true) waits until idle
  h.resetCounts();
  h.setCamera(20, 30, 0.6);
  h.ctrl.syncGeometry();
  h.ctrl.onCameraSettled();
  assert.equal(h.rafQueue.size, 0, 'no early re-measure while camera/wheel session is still active');
  assert.ok(timers.some((t) => !t.cleared), 'idle re-check timer scheduled');

  // Camera finally becomes idle and timer fires -> exactly 1 post-settle re-measurement
  h.setCameraMoving(false);
  for (const t of [...timers]) {
    if (!t.cleared) {
      t.cleared = true;
      t.fn();
    }
  }
  await h.flushRaf();
  assert.equal(h.counts.offsetWidth, 1, 'exactly 1 offsetWidth read after true settle');
  assert.equal(h.counts.getComputedStyle, 1, 'exactly 1 primary scroller check after true settle');

  // Card becoming ineligible (collapsed) during motion hides rail immediately
  h.setCameraMoving(true);
  h.card1.classList.add('egd-card-collapsed');
  h.activeCardObserver().trigger([{ type: 'attributes', target: h.card1, attributeName: 'class' }]);
  assert.equal(h.ctrl.element.dataset.visible, '0', 'collapsed card hides rail immediately during motion');

  h.ctrl.dispose();
});

