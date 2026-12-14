// 임시 이름 (Lane SAMEFRAME): Same-frame Layer 2 card chrome + overlays + scroll rail camera sync regression tests.
// Verifies:
//   1. Camera updates inside rAF (pan, zoom, focus glide) sync chrome bar, selection ring, quickbar, and scroll rail
//      in the EXACT same frame (0px lag, zero 1-frame trailing).
//   2. Zero extra forced layouts per camera frame (fastCamera path achieves 0 forced layouts & 0 gBCR reads on steady-state
//      pan/zoom frames while preserving single-pass Phase 1 READ -> Phase 2 WRITE on dirty/full frames).
//   3. Layer MutationObserver does not enqueue redundant follow-up rAFs after syncCameraNow().
//   4. Headless Gecko real-DOM proof across pan, zoom, and focus animations (plus negative control proving rAF scheduling lags).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const chromeLayerSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
const chromeOverlaysSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8');
const scrollRailSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8')
  .replace(/import\s*\{\s*setSystemTimeout\s*\}\s*from\s*['"]\.\/EGDeskSystemTimer\.sys\.mjs['"];?/, 'const setSystemTimeout = (fn, ms) => setTimeout(fn, ms);');

const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const chromeLayerDataUrl = toDataUrl(chromeLayerSrc);
const chromeOverlaysDataUrl = toDataUrl(chromeOverlaysSrc);
const scrollRailDataUrl = toDataUrl(scrollRailSrc);

function createInstrumentedDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();
  const rafQueue = new Map();
  const activeObservers = new Set();
  let nextRaf = 1;
  let nextTimer = 1;
  let layoutDirty = false;
  let forcedLayouts = 0;
  let totalGbcrCalls = 0;
  let viewportGbcrCalls = 0;
  let dockGbcrCalls = 0;
  let quickbarGbcrCalls = 0;
  let computedStyleCalls = 0;
  const cardGbcrCalls = new Map();
  const cardQueryCalls = new Map();

  const markWrite = () => { layoutDirty = true; };
  const markRead = () => {
    if (layoutDirty) {
      forcedLayouts += 1;
      layoutDirty = false;
    }
  };

  class FakeMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this._targets = [];
      this._active = false;
    }
    observe(target, opts) {
      this._targets.push({ target, opts });
      this._active = true;
      activeObservers.add(this);
    }
    disconnect() {
      this._targets = [];
      this._active = false;
      activeObservers.delete(this);
    }
    trigger(records = []) {
      if (this._active) this._cb(records, this);
    }
  }

  class Node {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this._styleStore = Object.create(null);
      const self = this;
      this.style = new Proxy(this._styleStore, {
        set(target, prop, value) {
          markWrite();
          target[prop] = value;
          return true;
        },
        get(target, prop) {
          if (prop === 'setProperty') {
            return (k, v) => {
              markWrite();
              target[k] = String(v);
            };
          }
          return target[prop];
        },
      });
      this._hidden = false;
      this.disabled = false;
      this.textContent = '';
      this.title = '';
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.clientHeight = 0;
      this.clientWidth = 0;
      this._offsetWidth = 0;
      this._offsetHeight = 0;
      this.listeners = new Map();
      this.classList = {
        add(...cs) { markWrite(); for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { markWrite(); for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
    get hidden() { return this._hidden; }
    set hidden(v) { markWrite(); this._hidden = Boolean(v); }
    get parentElement() { return this.parentNode; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this._styleStore.left) || 0; }
    get offsetTop() { return parseFloat(this._styleStore.top) || 0; }
    get offsetWidth() { return this._offsetWidth || parseFloat(this._styleStore.width) || this.clientWidth || 0; }
    set offsetWidth(v) { this._offsetWidth = v; }
    get offsetHeight() { return this._offsetHeight || parseFloat(this._styleStore.height) || this.clientHeight || 0; }
    set offsetHeight(v) { this._offsetHeight = v; }
    setAttribute(k, v) {
      markWrite();
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k === 'title') this.title = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      markWrite();
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      markWrite();
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...kids) { for (const k of kids) this.appendChild(k); }
    removeChild(child) {
      markWrite();
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matchesSimple(sel) {
      const s = sel.trim();
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.id === s.slice(1);
      const attr = s.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
      if (attr) {
        const val = this.getAttribute(attr[1]);
        return attr[2] === undefined ? val !== null : val === attr[2];
      }
      return this.localName === s.toLowerCase();
    }
    querySelectorAll(sel) {
      if (this.classList.contains('egd-canvas-card') && this.id) {
        cardQueryCalls.set(this.id, (cardQueryCalls.get(this.id) || 0) + 1);
      }
      const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
      const directOnly = parts.every(p => p.startsWith(':scope > '));
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (parts.some(p => c.matchesSimple(p))) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    getBoundingClientRect() {
      markRead();
      totalGbcrCalls += 1;
      if (this.id === 'egd-dock') dockGbcrCalls += 1;
      if (this.id === 'egd-card-chrome-quickbar') quickbarGbcrCalls += 1;
      if (this.classList.contains('egd-canvas-card') && this.id) {
        cardGbcrCalls.set(this.id, (cardGbcrCalls.get(this.id) || 0) + 1);
      }
      const l = parseFloat(this._styleStore.left) || 0;
      const t = parseFloat(this._styleStore.top) || 0;
      const w = parseFloat(this._styleStore.width) || this.clientWidth || 212;
      const h = parseFloat(this._styleStore.height) || this.clientHeight || 36;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    }
  }

  const doc = {
    documentElement: null,
    createElement: (tag) => new Node(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  doc.documentElement = new Node('html');
  doc.documentElement.classList.add('egd-design-virtual');

  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => {
    markRead();
    totalGbcrCalls += 1;
    viewportGbcrCalls += 1;
    return { left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight };
  };
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);

  const dock = doc.createElement('div');
  dock.id = 'egd-dock';
  dock.style.left = '468px';
  dock.style.top = '664px';
  dock.style.width = '344px';
  dock.style.height = '46px';
  doc.documentElement.append(viewport, dock);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    MutationObserver: FakeMutationObserver,
    getComputedStyle: () => {
      markRead();
      computedStyleCalls += 1;
      return { overflowY: 'auto', display: 'block', visibility: 'visible' };
    },
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    setTimeout() { return nextTimer++; },
    clearTimeout() {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    flushRaf() {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of batch) fn();
      return batch.length;
    },
    pendingRafCount() { return rafQueue.size; },
  };

  const resetCounters = () => {
    layoutDirty = false;
    forcedLayouts = 0;
    totalGbcrCalls = 0;
    viewportGbcrCalls = 0;
    dockGbcrCalls = 0;
    quickbarGbcrCalls = 0;
    computedStyleCalls = 0;
    cardGbcrCalls.clear();
    cardQueryCalls.clear();
  };

  return {
    doc, win, viewport, layer, dock, activeObservers, resetCounters,
    getForcedLayouts: () => forcedLayouts,
    getTotalGbcrCalls: () => totalGbcrCalls,
    getViewportGbcrCalls: () => viewportGbcrCalls,
    getDockGbcrCalls: () => dockGbcrCalls,
    getQuickbarGbcrCalls: () => quickbarGbcrCalls,
    getComputedStyleCalls: () => computedStyleCalls,
    getCardGbcrCalls: (id) => cardGbcrCalls.get(id) || 0,
    getCardQueryCalls: (id) => cardQueryCalls.get(id) || 0,
  };
}

function makeCard(doc, camera, { id, left, top, width = 360, height = 300, maxHeight = '', active = false, title = '메모' }) {
  const card = doc.createElement('section');
  card.id = id;
  card.className = `egd-canvas-card egd-desk-window egd-memo-card${active ? ' egd-entity-active egd-entity-selected' : ''}`;
  card.dataset.deskWindowKind = 'memo';
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  if (maxHeight) card.style.maxHeight = maxHeight;
  card.style.zIndex = '40010';
  card.offsetWidth = width;
  card.offsetHeight = height;

  const header = doc.createElement('div');
  header.className = 'egd-card-header egd-desk-window-header';
  const titleEl = doc.createElement('strong');
  titleEl.className = 'egd-memo-title';
  titleEl.textContent = title;
  const closeBtn = doc.createElement('span');
  closeBtn.className = 'egd-card-dot egd-card-dot-close';
  closeBtn.setAttribute('aria-label', '카드 닫기');
  header.append(closeBtn, titleEl);

  const body = doc.createElement('div');
  body.className = 'egd-memo-body';
  body.scrollHeight = 1400;
  body.clientHeight = 240;
  body.clientWidth = 340;
  card.append(header, body);
  card._deskWindowShell = { resizeHits: [] };

  card.getBoundingClientRect = () => {
    Object.getPrototypeOf(card).getBoundingClientRect.call(card);
    const wl = parseFloat(card.style.left) || 0;
    const wt = parseFloat(card.style.top) || 0;
    const ww = parseFloat(card.style.width) || 360;
    const whRaw = parseFloat(card.style.height) || 300;
    const wMaxH = parseFloat(card.style.maxHeight);
    const wh = Number.isFinite(wMaxH) ? Math.min(whRaw, wMaxH) : whRaw;
    const l = camera.pan.x + wl * camera.zoom;
    const t = camera.pan.y + wt * camera.zoom;
    const w = ww * camera.zoom;
    const h = wh * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };

  return { card, header, titleEl };
}

test('1. syncCameraNow updates bar, ring, quickbar, and scroll rail in the same tick with 0 forced layouts and 0 redundant rAFs', async () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  const camera = { pan: { x: 40, y: 80 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null, surface: {} };

  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

  for (let i = 0; i < 12; i += 1) {
    const c = makeCard(doc, camera, {
      id: `card-${i}`,
      left: 80 + (i % 4) * 400,
      top: 120 + Math.floor(i / 4) * 340,
      active: i === 0,
      title: `카드 #${i}`,
    });
    layer.appendChild(c.card);
  }

  let overlays = null;
  const railCtrl = createDeskCardScrollRailController({
    document: doc, window: win, layer, state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
  });

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });

  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host,
    state,
    getCamera: () => camera,
    onRailHostChange: () => { railCtrl.syncGeometry(); },
    onSyncGeometry: (precomputed) => { railCtrl.syncGeometry(precomputed); },
  });

  overlays.setFrameCoordinator?.(chromeLayer);
  chromeLayer.setSyncPartner?.(overlays);

  // Initial full sync populates world-rect cache and mounts all Layer 2 items; second settled sync measures the now-visible quickbar once.
  win.flushRaf();
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  assert.equal(chromeLayer.getEntryCount(), 12);
  assert.equal(overlays.getRingCount(), 1);
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(railCtrl.element.dataset.visible, '1');

  // Simulate consecutive pan & zoom camera ticks (including fractional right-edge poses) WITHOUT flushing any extra rAF.
  const card0 = doc.getElementById('card-0');
  const vpRect = { left: 0, top: 0, width: 1280, height: 720 };
  const poses = [
    { pan: { x: 110, y: 140 }, zoom: 1.0 },
    { pan: { x: 185, y: 195 }, zoom: 1.0 },
    { pan: { x: -40, y: 60 }, zoom: 1.45 },
    { pan: { x: 220, y: 180 }, zoom: 0.45 },
    { pan: { x: 60, y: 110 }, zoom: 1.8 },
    // R6 L6: fractional right-edge poses where Math.round would round down into the 8px east resize handle
    // while product code (EGDeskCardChromeOverlays.sys.mjs:computeScrollRailScreenGeometry) uses Math.ceil(... - 1e-6).
    { pan: { x: 60.4, y: 110.2 }, zoom: 1.0 },
    { pan: { x: 35, y: 90 }, zoom: 0.41 },
    { pan: { x: 50.2, y: 95.4 }, zoom: 1.63 },
  ];

  for (const pose of poses) {
    env.resetCounters();
    camera.pan.x = pose.pan.x;
    camera.pan.y = pose.pan.y;
    camera.zoom = pose.zoom;
    state.zoom = pose.zoom;
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

    chromeLayer.syncCameraNow();

    // Trigger style-only MutationObservers on layer (simulating microtask right after apply()).
    for (const obs of activeObservers) {
      if (obs._targets.some(t => t.target === layer)) {
        obs.trigger([{ type: 'attributes', attributeName: 'style', target: layer }]);
      }
    }

    assert.equal(win.pendingRafCount(), 0, 'syncCameraNow + style-only layerObserver must schedule 0 follow-up rAFs');
    assert.equal(env.getForcedLayouts(), 0, 'steady-state syncCameraNow incurs 0 forced layouts');
    assert.equal(env.getTotalGbcrCalls(), 0, 'steady-state syncCameraNow performs 0 getBoundingClientRect calls');
    assert.equal(env.getComputedStyleCalls(), 0, 'steady-state syncCameraNow performs 0 getComputedStyle calls');
    assert.equal(env.getCardQueryCalls('card-0'), 0, 'steady-state syncCameraNow performs 0 header querySelector calls');

    const rawLeft = pose.pan.x + 80 * pose.zoom;
    const rawTop = pose.pan.y + 120 * pose.zoom;
    const rawW = 360 * pose.zoom;
    const rawH = 300 * pose.zoom;
    const expLeft = Math.round(rawLeft * 10) / 10;
    const expTop = Math.round(rawTop * 10) / 10;
    const expW = Math.round(rawW * 10) / 10;
    const expH = Math.round(rawH * 10) / 10;

    const item = chromeLayer.getItemForCard('card-0');
    const ring = overlays.getRingForCard('card-0');
    assert.equal(item.style.left, `${expLeft}px`, `zoom ${pose.zoom}: bar item left matches immediately`);
    assert.equal(item.style.top, `${expTop}px`, `zoom ${pose.zoom}: bar item top matches immediately`);
    assert.equal(item.style.width, `${expW}px`, `zoom ${pose.zoom}: bar item width matches immediately`);
    assert.equal(ring.style.left, `${expLeft}px`, `zoom ${pose.zoom}: selection ring left matches immediately`);
    assert.equal(ring.style.top, `${expTop}px`, `zoom ${pose.zoom}: selection ring top matches immediately`);
    assert.equal(ring.style.width, `${expW}px`, `zoom ${pose.zoom}: selection ring width matches immediately`);
    assert.equal(ring.style.height, `${expH}px`, `zoom ${pose.zoom}: selection ring height matches immediately`);
    const expScreenRect = {
      left: rawLeft,
      top: rawTop,
      width: rawW,
      height: rawH,
      right: rawLeft + rawW,
      bottom: rawTop + rawH,
    };
    const expRail = ChromeOverlays.computeScrollRailScreenGeometry(card0, vpRect, pose, { screenRect: expScreenRect });
    assert.ok(expRail, `zoom ${pose.zoom}: expected scroll rail geometry computed`);
    assert.equal(expRail.left, Math.ceil(expScreenRect.right + 8 - 1e-6), `zoom ${pose.zoom}: scroll rail left follows Math.ceil rule`);
    assert.ok(expRail.left >= expScreenRect.right + 8 - 1e-6, `zoom ${pose.zoom}: scroll rail clears 8px east handle`);
    assert.equal(railCtrl.element.style.left, `${expRail.left}px`, `zoom ${pose.zoom}: scroll rail left matches immediately`);
  }

  // Dynamic card geometry change (e.g. fitCodexChatCardToReadableViewport mutating maxHeight) invalidates world cache and re-measures cleanly.
  env.resetCounters();
  card0.style.maxHeight = '220px';
  camera.pan.x = 75;
  camera.zoom = 1.0;
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  chromeLayer.syncCameraNow();
  assert.equal(env.getCardGbcrCalls('card-0'), 1, 'card with mutated maxHeight re-measures once');
  assert.equal(env.getCardGbcrCalls('card-1'), 0, 'clean sibling cards still use cached world rect (0 gBCR)');
  assert.equal(env.getForcedLayouts(), 1, 'single Phase 1 read -> Phase 2 write keeps forced layouts <= 1');
  assert.equal(chromeLayer.getItemForCard('card-0').style.height, '220px', 'chrome item reflects updated maxHeight immediately');
  assert.equal(overlays.getRingForCard('card-0').style.height, '220px', 'selection ring reflects updated maxHeight immediately');

  // Hide quickbar (e.g. middle-button pan clears active entity) and re-activate same card -> data-card-id restored.
  state.activeEntityId = null;
  card0.classList.remove('egd-entity-active');
  chromeLayer.syncNow();
  assert.equal(overlays.quickbar.hidden, true);
  assert.equal(overlays.quickbar.dataset.cardId, undefined);
  state.activeEntityId = 'card-0';
  card0.classList.add('egd-entity-active');
  chromeLayer.syncNow();
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(overlays.quickbar.dataset.cardId, 'card-0', 'quickbar dataset.cardId restored after hide/re-show on same card');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
});

test('2. Surface apply() runs syncCameraNow synchronously after renderSemanticProjections', () => {
  const applyStart = surfaceJs.indexOf('    function apply() {');
  assert.ok(applyStart > 0, 'apply() exists in eg-desk-surface.uc.js');
  const applyEnd = surfaceJs.indexOf('    let frame = 0;', applyStart);
  assert.ok(applyEnd > applyStart, 'apply() body located');
  const applyBody = surfaceJs.slice(applyStart, applyEnd);
  const renderIdx = applyBody.indexOf('state.renderSemanticProjections?.();');
  const syncIdx = applyBody.indexOf('state.cardChromeLayer?.syncCameraNow');
  assert.ok(renderIdx > 0, 'apply() calls renderSemanticProjections');
  assert.ok(syncIdx > renderIdx, 'apply() invokes syncCameraNow after renderSemanticProjections in the same frame');
});

test('3. Headless Gecko proof: 0px lag for chrome bar, selection ring, quickbar, and scroll rail on every camera-change frame across pan, zoom, and focus animations', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-sameframe-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');

    const mod = await import(${JSON.stringify(chromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(chromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(scrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; width:0; height:0; transform-origin:0 0; transform:translate(50px, 110px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const makeRealCard = (id, title, left, top, width, height, active) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window egd-chat-card' + (active ? ' egd-entity-active egd-entity-selected' : '');
      card.style.cssText = 'position:absolute; left:' + left + 'px; top:' + top + 'px; width:' + width + 'px; height:' + height + 'px; z-index:' + (active ? 40020 : 40015) + '; background:Canvas;';
      card.innerHTML =
        '<div class="egd-chat-card-head"><div class="egd-chat-card-header" style="height:36px;">' +
          '<span class="egd-card-dot egd-card-dot-max" aria-label="카드 최대화"></span>' +
          '<span class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></span>' +
          '<span class="egd-chat-card-title">' + title + '</span>' +
        '</div></div>' +
        '<div class="egd-chat-card-body"><div class="egd-codex-messages" style="height:300px; overflow-y:auto;"><div style="height:1400px; min-height:1400px;">긴 내용</div></div></div>';
      layer.appendChild(card);
      return card;
    };

    const chatCard = makeRealCard('card-sf-chat', '동일프레임 채팅', 100, 100, 472, 480, true);
    const browserCard = makeRealCard('card-sf-browser', '동일프레임 브라우저', 640, 100, 500, 480, false);

    const camera = { pan: { x: 50, y: 110 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-sf-chat', cardFullscreen: null, surface: {} };

    let overlays = null;
    let rail = null;
    const chromeLayer = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => mod.isCardChromeLookOn(document),
      initialEnabled: true,
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeLayer.host,
      state,
      getCamera: () => camera,
      onRailHostChange: () => { rail?.syncGeometry?.(); rail?.sync?.(); },
      onSyncGeometry: (geom) => { rail?.syncGeometry?.(geom); },
      initialEnabled: true,
      occlusionHelpers: {
        computeChromeOcclusion: mod.computeChromeOcclusion,
        collectChromeOccluders: mod.collectChromeOccluders,
        outset: mod.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: mod.CARD_CHROME_OCCLUDED_ATTR,
      },
    });
    rail = railMod.createDeskCardScrollRailController({
      document, window, layer, state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
      isLookOn: () => mod.isCardChromeLookOn(document),
    });
    overlays.setFrameCoordinator?.(chromeLayer);
    chromeLayer.setSyncPartner?.(overlays);

    chromeLayer.syncNow();
    await rail.syncImmediate();
    chromeLayer.syncNow();
    // Wait for the rail's 150ms initial opacity fade-in (in place at translateX(0) after RAILRESIZE) to settle before starting camera glides.
    await new Promise((r) => setTimeout(r, 220));

    const waitNextTask = () => new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close(); ch.port2.close(); resolve(); };
      ch.port2.postMessage(null);
    });

    const measureNow = () => {
      const vpR = viewport.getBoundingClientRect();
      const chatR = chatCard.getBoundingClientRect();
      const brR = browserCard.getBoundingClientRect();
      const chatItem = chromeLayer.getItemForCard('card-sf-chat');
      const brItem = chromeLayer.getItemForCard('card-sf-browser');
      const chatBarR = chatItem.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
      const brBarR = brItem.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
      const ringEl = overlays.getRingForCard('card-sf-chat');
      const ringR = ringEl ? ringEl.getBoundingClientRect() : null;
      const qb = overlays.quickbar;
      const qbR = (!qb.hidden) ? qb.getBoundingClientRect() : null;
      const railEl = rail.element;
      const railR = (!railEl.hidden && railEl.dataset.visible === '1') ? railEl.getBoundingClientRect() : null;

      const barBottomErr = Math.max(Math.abs(chatBarR.bottom - chatR.top), Math.abs(brBarR.bottom - brR.top));
      const barLeftErr = Math.max(Math.abs(chatBarR.left - chatR.left), Math.abs(brBarR.left - brR.left));
      const barWidthErr = Math.max(Math.abs(chatBarR.width - chatR.width), Math.abs(brBarR.width - brR.width));
      const ringErr = ringR ? Math.max(Math.abs(ringR.left - chatR.left), Math.abs(ringR.top - chatR.top), Math.abs(ringR.width - chatR.width), Math.abs(ringR.height - chatR.height)) : null;

      let qbErr = null;
      if (qbR && qbR.width > 0 && qbR.height > 0) {
        const relChat = { left: chatR.left - vpR.left, top: chatR.top - vpR.top, right: chatR.right - vpR.left, bottom: chatR.bottom - vpR.top, width: chatR.width, height: chatR.height };
        const expQb = overlaysMod.computeQuickbarPlacement(relChat, { viewportWidth: vpR.width, viewportHeight: vpR.height, hasChromeBar: true, barWidth: qbR.width, barHeight: qbR.height });
        qbErr = Math.max(Math.abs((qbR.left - vpR.left) - expQb.left), Math.abs((qbR.top - vpR.top) - expQb.top));
      }

      let railErr = null;
      if (railR && railR.width > 0 && railR.height > 0) {
        const relChat = { left: chatR.left - vpR.left, top: chatR.top - vpR.top, right: chatR.right - vpR.left, bottom: chatR.bottom - vpR.top, width: chatR.width, height: chatR.height };
        const expRail = overlaysMod.computeScrollRailScreenGeometry(chatCard, vpR, camera, { screenRect: relChat });
        railErr = Math.max(Math.abs((railR.left - vpR.left) - expRail.left), Math.abs((railR.top - vpR.top) - expRail.top), Math.abs(railR.height - expRail.height));
      }

      return { barBottomErr, barLeftErr, barWidthErr, ringErr, qbErr, railErr };
    };

    const runSequence = async (poses, mode) => {
      const samples = [];
      for (const p of poses) {
        await new Promise((resolve) => {
          requestAnimationFrame(() => {
            camera.pan.x = p.x;
            camera.pan.y = p.y;
            camera.zoom = p.z;
            state.zoom = p.z;
            if (p.fs === true && !state.cardFullscreen) {
              state.cardFullscreen = { cardId: 'card-sf-chat', mode: 'focus' };
              chatCard.classList.add('egd-card-fullscreen');
              rail.hide();
            } else if (p.fs === false && state.cardFullscreen) {
              state.cardFullscreen = null;
              chatCard.classList.remove('egd-card-fullscreen');
            }
            layer.style.transform = 'translate(' + p.x + 'px, ' + p.y + 'px) scale(' + p.z + ')';
            if (mode === 'syncCameraNow') {
              chromeLayer.syncCameraNow();
            } else {
              chromeLayer.scheduleCameraSync();
            }
            resolve();
          });
        });
        // Immediately after the rAF turn (same frame Gecko paints, BEFORE the next rAF):
        await waitNextTask();
        samples.push(measureNow());
      }
      return samples;
    };

    const panPoses = Array.from({ length: 8 }, (_, i) => ({ x: 50 - (i + 1) * 32, y: 110 - (i + 1) * 18, z: 1 }));
    const zoomPoses = [1.15, 1.35, 1.65, 1.95, 1.5, 1.1, 0.75, 0.55, 0.42, 0.85].map((z, i) => ({
      x: 640 - 336 * z + i * 8,
      y: 360 - 340 * z + i * 5,
      z,
    }));
    const focusPoses = [
      { x: 240, y: 150, z: 0.72, fs: true },
      { x: 290, y: 110, z: 0.96, fs: true },
      { x: 330, y: 80, z: 1.16, fs: true },
      { x: 350, y: 60, z: 1.27, fs: true },
      { x: 260, y: 115, z: 0.92, fs: false },
      { x: 160, y: 140, z: 0.65, fs: false },
      { x: 80, y: 120, z: 0.50, fs: false },
    ];

    const sameframePan = await runSequence(panPoses, 'syncCameraNow');
    const sameframeZoom = await runSequence(zoomPoses, 'syncCameraNow');
    const sameframeFocus = await runSequence(focusPoses, 'syncCameraNow');

    // Negative control: calling scheduleCameraSync() inside rAF lags by 1 frame.
    const laggedZoom = await runSequence([
      { x: 100, y: 100, z: 1.0 },
      { x: -120, y: -40, z: 1.6 },
      { x: -260, y: -120, z: 2.0 },
    ], 'scheduleCameraSync');

    rail.dispose();
    overlays.destroy();
    chromeLayer.destroy();
    return { sameframePan, sameframeZoom, sameframeFocus, laggedZoom };
  })()`);

  const maxOf = (arr, key) => {
    const vals = arr.map((s) => s[key]).filter((v) => v != null);
    return vals.length ? Math.max(...vals) : null;
  };

  // Pan: bar, ring, quickbar, scroll rail all 0px lag on every frame
  assert.ok(maxOf(result.sameframePan, 'barBottomErr') <= 0.15, `pan barBottomErr=${maxOf(result.sameframePan, 'barBottomErr')}`);
  assert.ok(maxOf(result.sameframePan, 'barLeftErr') <= 0.15, `pan barLeftErr=${maxOf(result.sameframePan, 'barLeftErr')}`);
  assert.ok(maxOf(result.sameframePan, 'barWidthErr') <= 0.15, `pan barWidthErr=${maxOf(result.sameframePan, 'barWidthErr')}`);
  assert.ok(maxOf(result.sameframePan, 'ringErr') <= 0.15, `pan ringErr=${maxOf(result.sameframePan, 'ringErr')}`);
  assert.ok(maxOf(result.sameframePan, 'qbErr') <= 1.0, `pan qbErr=${maxOf(result.sameframePan, 'qbErr')}`);
  assert.ok(maxOf(result.sameframePan, 'railErr') <= 1.0, `pan railErr=${maxOf(result.sameframePan, 'railErr')}`);

  // Zoom (0.42x..1.95x): bar, ring, quickbar, scroll rail all 0px lag on every frame
  assert.ok(maxOf(result.sameframeZoom, 'barBottomErr') <= 0.15, `zoom barBottomErr=${maxOf(result.sameframeZoom, 'barBottomErr')}`);
  assert.ok(maxOf(result.sameframeZoom, 'barLeftErr') <= 0.15, `zoom barLeftErr=${maxOf(result.sameframeZoom, 'barLeftErr')}`);
  assert.ok(maxOf(result.sameframeZoom, 'barWidthErr') <= 0.15, `zoom barWidthErr=${maxOf(result.sameframeZoom, 'barWidthErr')}`);
  assert.ok(maxOf(result.sameframeZoom, 'ringErr') <= 0.15, `zoom ringErr=${maxOf(result.sameframeZoom, 'ringErr')}`);
  assert.ok(maxOf(result.sameframeZoom, 'qbErr') <= 1.0, `zoom qbErr=${maxOf(result.sameframeZoom, 'qbErr')}`);
  assert.ok(maxOf(result.sameframeZoom, 'railErr') <= 1.0, `zoom railErr=${maxOf(result.sameframeZoom, 'railErr')}`);

  // Focus zoom-in + zoom-out animation: bar & ring 0px lag on every frame
  assert.ok(maxOf(result.sameframeFocus, 'barBottomErr') <= 0.15, `focus barBottomErr=${maxOf(result.sameframeFocus, 'barBottomErr')}`);
  assert.ok(maxOf(result.sameframeFocus, 'barLeftErr') <= 0.15, `focus barLeftErr=${maxOf(result.sameframeFocus, 'barLeftErr')}`);
  assert.ok(maxOf(result.sameframeFocus, 'barWidthErr') <= 0.15, `focus barWidthErr=${maxOf(result.sameframeFocus, 'barWidthErr')}`);
  assert.ok(maxOf(result.sameframeFocus, 'ringErr') <= 0.15, `focus ringErr=${maxOf(result.sameframeFocus, 'ringErr')}`);

  // Negative control proves the harness genuinely catches 1-frame lag when rAF scheduling is used inside rAF
  assert.ok(maxOf(result.laggedZoom, 'barBottomErr') > 20, `negative control must detect 1-frame lag (got ${maxOf(result.laggedZoom, 'barBottomErr')})`);
});

test('4. OVERLAYOCC x SAMEFRAME: syncCameraNow recomputes ring, quickbar, and scroll rail occlusion across zoom 0.4/1/2 with 0 forced layouts, 0 gBCR, and 0 follow-up rAFs', async () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  const camera = { pan: { x: 60, y: 110 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-back', cardFullscreen: null, surface: {} };

  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

  const back = makeCard(doc, camera, { id: 'card-back', left: 100, top: 150, width: 472, height: 390, active: true, title: '뒤 활성 카드' });
  back.card.style.zIndex = '40015';
  const front = makeCard(doc, camera, { id: 'card-front', left: 350, top: 20, width: 470, height: 420, active: false, title: '앞 카드' });
  front.card.style.zIndex = '40050';
  layer.append(back.card, front.card);

  let overlays = null;
  const railCtrl = createDeskCardScrollRailController({
    document: doc, window: win, layer, state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
  });

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });

  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host,
    state,
    getCamera: () => camera,
    pinToSideDock: () => {},
    onRailHostChange: () => { railCtrl.syncGeometry(); },
    onSyncGeometry: (precomputed) => { railCtrl.syncGeometry(precomputed); },
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
  });

  overlays.setFrameCoordinator?.(chromeLayer);
  chromeLayer.setSyncPartner?.(overlays);

  // Settle initial mount + quickbar width measurement once.
  win.flushRaf();
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(railCtrl.element.dataset.visible, '1');

  const poses = [
    { zoom: 0.4, pan: { x: 240, y: 180 } },
    { zoom: 1.0, pan: { x: 60, y: 110 } },
    { zoom: 2.0, pan: { x: -240, y: -110 } },
  ];
  const seenQbClips = new Set();
  const seenRailClips = new Set();
  const seenRingClips = new Set();

  for (const pose of poses) {
    env.resetCounters();
    camera.pan.x = pose.pan.x;
    camera.pan.y = pose.pan.y;
    camera.zoom = pose.zoom;
    state.zoom = pose.zoom;
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

    chromeLayer.syncCameraNow();

    for (const obs of activeObservers) {
      if (obs._targets.some(t => t.target === layer)) {
        obs.trigger([{ type: 'attributes', attributeName: 'style', target: layer }]);
      }
    }

    assert.equal(win.pendingRafCount(), 0, `zoom ${pose.zoom}: 0 follow-up rAFs`);
    assert.equal(env.getForcedLayouts(), 0, `zoom ${pose.zoom}: 0 forced layouts`);
    assert.equal(env.getTotalGbcrCalls(), 0, `zoom ${pose.zoom}: 0 gBCR calls`);
    assert.equal(env.getComputedStyleCalls(), 0, `zoom ${pose.zoom}: 0 getComputedStyle calls`);

    const ring = overlays.getRingForCard('card-back');
    assert.equal(ring.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `zoom ${pose.zoom}: ring occluded`);
    assert.match(ring.style.clipPath, /^polygon\(evenodd, /, `zoom ${pose.zoom}: ring clipPath updated`);
    assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `zoom ${pose.zoom}: quickbar occluded`);
    assert.match(overlays.quickbar.style.clipPath, /^polygon\(evenodd, /, `zoom ${pose.zoom}: quickbar clipPath updated`);
    assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `zoom ${pose.zoom}: railSlot occluded`);
    assert.match(overlays.railSlot.style.clipPath, /^polygon\(evenodd, /, `zoom ${pose.zoom}: railSlot clipPath updated`);

    seenRingClips.add(ring.style.clipPath);
    seenQbClips.add(overlays.quickbar.style.clipPath);
    seenRailClips.add(overlays.railSlot.style.clipPath);
  }

  assert.equal(seenRingClips.size, 3, 'ring clip-path recomputes distinct geometry across 0.4x / 1x / 2x');
  assert.equal(seenQbClips.size, 3, 'quickbar clip-path recomputes distinct geometry across 0.4x / 1x / 2x');
  assert.equal(seenRailClips.size, 3, 'railSlot clip-path recomputes distinct geometry across 0.4x / 1x / 2x');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
});
