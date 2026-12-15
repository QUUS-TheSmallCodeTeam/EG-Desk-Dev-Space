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
import { compileFunction } from 'node:vm';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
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

// 임시 이름 (Lane TESTREAL): bundle real .sys.mjs ES modules (resolving relative ./ imports) into data: URLs for Headless Gecko real-path execution.
function bundleResourceDataUrl(relPath, cache = new Map()) {
  const absPath = path.resolve(appDir, relPath);
  if (cache.has(absPath)) return cache.get(absPath);
  const dir = path.dirname(absPath);
  let src = readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
  src = src.replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g, (_, pre, spec, post) => {
    const childAbs = path.resolve(dir, spec);
    const childRel = path.relative(appDir, childAbs);
    const childUrl = bundleResourceDataUrl(childRel, cache);
    return `${pre}${childUrl}${post}`;
  });
  const url = toDataUrl(src);
  cache.set(absPath, url);
  return url;
}

function extractSurfaceFunction(src, name) {
  const re = new RegExp(`^ {2,4}function ${name}\\(`, 'm');
  const m = re.exec(src);
  assert.ok(m, `expected function ${name} in eg-desk-surface.uc.js`);
  const start = m.index;
  let depth = 0;
  let i = src.indexOf('{', src.indexOf(')', start));
  assert.ok(i > start, `expected opening brace for ${name}`);
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

function extractConstArrow(src, name) {
  const marker = `    const ${name} = (`;
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `expected const ${name} in eg-desk-surface.uc.js`);
  let depth = 0;
  let i = src.indexOf('{', src.indexOf('=>', start));
  assert.ok(i > start, `expected opening brace for ${name}`);
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        const end = src[i + 1] === ';' ? i + 2 : i + 1;
        return src.slice(start, end);
      }
    }
  }
  throw new Error(`unclosed const ${name}`);
}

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
          if (prop === 'removeProperty') {
            return (k) => {
              markWrite();
              delete target[k];
            };
          }
          if (prop === 'getPropertyValue') {
            return (k) => target[k] || '';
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
        toggle(c, force) {
          markWrite();
          const on = force === undefined ? !self._classes.has(c) : Boolean(force);
          if (on) self._classes.add(c);
          else self._classes.delete(c);
          return on;
        },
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

test('2. Surface apply() runs syncCameraNow synchronously after renderSemanticProjections', async () => {
  const applyStart = surfaceJs.indexOf('    function apply() {');
  assert.ok(applyStart > 0, 'apply() exists in eg-desk-surface.uc.js');
  const applyEnd = surfaceJs.indexOf('    let frame = 0;', applyStart);
  assert.ok(applyEnd > applyStart, 'apply() body located');
  const applyBody = surfaceJs.slice(applyStart, applyEnd);
  const renderIdx = applyBody.indexOf('state.renderSemanticProjections?.();');
  const syncIdx = applyBody.indexOf('state.cardChromeLayer?.syncCameraNow');
  assert.ok(renderIdx > 0, 'apply() calls renderSemanticProjections');
  assert.ok(syncIdx > renderIdx, 'apply() invokes syncCameraNow after renderSemanticProjections in the same frame');

  // 임시 이름 (Lane TESTREAL, R6 L7): Real-path runtime proof (runs without Gecko) executing actual
  // eg-desk-surface.uc.js apply() and enterCardFocusView()/enterCardFullscreen()/exitCardFullscreen()
  // wired to real CardChromeLayer, ChromeOverlays, and ScrollRail controllers.
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  let simNow = 1000;
  win.performance = { now: () => simNow };
  win.matchMedia = () => ({ matches: false });

  const state = {
    pan: { x: 40, y: 80 },
    panTarget: { x: 40, y: 80 },
    zoom: 1,
    zoomTarget: 1,
    activeEntityId: 'card-0',
    cardFullscreen: null,
    cardFocusIntent: null,
    surface: { initialBrowserFocus: false, browserCardId: null },
    cardChromeLayer: null,
    cardChromeOverlays: null,
    cardScrollRail: null,
    renderSemanticProjections: null,
    setCanvasViewportTarget: null,
  };
  const liveCamera = { get pan() { return state.pan; }, get zoom() { return state.zoom; } };

  layer.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
  const cards = [];
  for (let i = 0; i < 4; i += 1) {
    const c = makeCard(doc, liveCamera, {
      id: `card-${i}`,
      left: 80 + i * 400,
      top: 120,
      width: 360,
      height: 300,
      active: i === 0,
      title: `실경로 카드 #${i}`,
    });
    layer.appendChild(c.card);
    cards.push(c.card);
  }
  const chatCard = cards[0];

  let overlays = null;
  const railCtrl = createDeskCardScrollRailController({
    document: doc, window: win, layer, state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
  });
  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
    initialEnabled: true,
  });
  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    onRailHostChange: () => { railCtrl.syncGeometry(); },
    onSyncGeometry: (precomputed) => { railCtrl.syncGeometry(precomputed); },
    initialEnabled: true,
  });
  overlays.setFrameCoordinator?.(chromeLayer);
  chromeLayer.setSyncPartner?.(overlays);
  state.cardChromeLayer = chromeLayer;
  state.cardChromeOverlays = overlays;
  state.cardScrollRail = railCtrl;

  // Instrument call order without altering behavior: verifies renderSemanticProjections -> syncCameraNow
  // and that layer.style.transform was already written by real apply() before syncCameraNow runs.
  const orderTrace = [];
  let transformSeenInSync = '';
  state.renderSemanticProjections = () => { orderTrace.push('renderSemanticProjections'); };
  const origSyncCameraNow = chromeLayer.syncCameraNow;
  chromeLayer.syncCameraNow = (...args) => {
    orderTrace.push('syncCameraNow');
    transformSeenInSync = layer.style.transform;
    return origSyncCameraNow(...args);
  };

  const zoomValue = doc.createElement('span');
  const realSurface = compileFunction(
    `
      let cardZ = 40100;
      let frame = 0;
      let focusStageAnimator = null;
      let cameraFocusZoomCapEnabled = true;
      const ZOOM_MIN = 0.01;
      const ZOOM_MAX = 4;
      const scheduleAnimate = () => {
        state.pan = { ...state.panTarget };
        state.zoom = state.zoomTarget;
        apply();
      };
      const prefersReducedMotion = () => focusReducedMotionNow();
      ${extractSurfaceFunction(surfaceJs, 'cardChromeLayerOn')}
      ${extractSurfaceFunction(surfaceJs, 'cameraFocusZoomOn')}
      ${extractSurfaceFunction(surfaceJs, 'isCardFullscreen')}
      ${extractSurfaceFunction(surfaceJs, 'getCardRect')}
      ${extractSurfaceFunction(surfaceJs, 'applyCardRect')}
      ${extractSurfaceFunction(surfaceJs, 'focusReducedMotionNow')}
      ${extractSurfaceFunction(surfaceJs, 'ensureFocusStageAnimator')}
      ${extractSurfaceFunction(surfaceJs, 'focusStageSyncFrame')}
      ${extractSurfaceFunction(surfaceJs, 'focusStageCleanup')}
      ${extractSurfaceFunction(surfaceJs, 'focusStageAnimateExit')}
      ${extractSurfaceFunction(surfaceJs, 'syncCardFullscreenLayout')}
      ${extractSurfaceFunction(surfaceJs, 'enterCardFullscreen')}
      ${extractSurfaceFunction(surfaceJs, 'exitCardFullscreen')}
      ${extractSurfaceFunction(surfaceJs, 'enterCardFocusView')}
      ${extractSurfaceFunction(surfaceJs, 'exitFocusSplit')}
      ${extractSurfaceFunction(surfaceJs, 'apply')}
      ${extractConstArrow(surfaceJs, 'setCanvasViewportTarget')}
      state.setCanvasViewportTarget = setCanvasViewportTarget;
      return { apply, cameraFocusZoomOn, enterCardFocusView, enterCardFullscreen, exitCardFullscreen, syncCardFullscreenLayout, getAnimator: () => focusStageAnimator };
    `,
    [
      'window', 'document', 'viewport', 'layer', 'zoomValue', 'state',
      'FirstRun', 'SurfaceState', 'FocusStage', 'CameraFocus', 'designVirtualWatch',
      'parsePxNumber', 'safeViewportRect', 'persistentEntityGeometry',
      'setActiveEntity', 'setHudPresentationHidden', 'closeDeskMinimap',
      'syncViewportAgendaRail', 'syncSideDockTriggers', 'restoreHudAfterCardFullscreen',
      'toggleDeskMinimap', 'scheduleDeskSessionSave', 'sideDockInstance',
      'syncAllBrowserCardWheelLocks', 'syncReturnButton', 'scheduleEdgeDots',
      'refreshDeskMinimap', 'scheduleViewportBoardSync',
    ],
  )(
    win, doc, viewport, layer, zoomValue, state,
    FirstRun, SurfaceState, FocusStage, CameraFocus,
    { isOn: () => doc.documentElement.classList.contains('egd-design-virtual') },
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    (opts = {}) => {
      const m = Number.isFinite(opts.margin) ? opts.margin : 24;
      if (m === 0) return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
      return { left: m, top: 52 + m, right: 1280 - m, bottom: 720 - 58 - m, width: 1280 - m * 2, height: 720 - 110 - m * 2 };
    },
    (c) => ({ x: Number.parseFloat(c.style.left) || 0, y: Number.parseFloat(c.style.top) || 0, width: Number.parseFloat(c.style.width) || 360, height: Number.parseFloat(c.style.height) || 300 }),
    (c) => { state.activeEntityId = c?.id || null; }, () => {}, () => {},
    () => {}, () => {}, () => {}, () => {}, () => {}, null,
    () => {}, () => {}, () => {}, () => {}, () => {},
  );

  win.flushRaf();
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  assert.equal(chromeLayer.getEntryCount(), 4);
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(railCtrl.element.dataset.visible, '1');

  // 2a. Pan & zoom through REAL surface apply() (zero manual layer.style.transform or direct syncCameraNow calls).
  for (const pose of [
    { pan: { x: 115, y: 145 }, zoom: 1.0 },
    { pan: { x: -35, y: 65 }, zoom: 1.45 },
    { pan: { x: 210, y: 175 }, zoom: 0.55 },
    { pan: { x: 60, y: 110 }, zoom: 1.75 },
  ]) {
    orderTrace.length = 0;
    transformSeenInSync = '';
    env.resetCounters();
    state.pan.x = pose.pan.x;
    state.pan.y = pose.pan.y;
    state.zoom = pose.zoom;
    realSurface.apply();

    for (const obs of activeObservers) {
      if (obs._targets.some(t => t.target === layer)) {
        obs.trigger([{ type: 'attributes', attributeName: 'style', target: layer }]);
      }
    }

    assert.deepEqual(orderTrace, ['renderSemanticProjections', 'syncCameraNow'], `zoom ${pose.zoom}: real apply() called renderSemanticProjections strictly before syncCameraNow`);
    assert.equal(transformSeenInSync, `translate(${pose.pan.x}px, ${pose.pan.y}px) scale(${pose.zoom})`, `zoom ${pose.zoom}: layer.style.transform written before syncCameraNow`);
    assert.equal(win.pendingRafCount(), 0, `zoom ${pose.zoom}: real apply() + style MutationObserver queues 0 redundant rAFs`);
    assert.equal(env.getForcedLayouts(), 0, `zoom ${pose.zoom}: real apply() incurs 0 forced layouts`);
    assert.equal(env.getTotalGbcrCalls(), 0, `zoom ${pose.zoom}: real apply() performs 0 gBCR calls`);

    const expLeft = Math.round((pose.pan.x + 80 * pose.zoom) * 10) / 10;
    const expTop = Math.round((pose.pan.y + 120 * pose.zoom) * 10) / 10;
    const expW = Math.round((360 * pose.zoom) * 10) / 10;
    const expH = Math.round((300 * pose.zoom) * 10) / 10;
    const item = chromeLayer.getItemForCard('card-0');
    const ring = overlays.getRingForCard('card-0');
    assert.equal(item.style.left, `${expLeft}px`);
    assert.equal(item.style.top, `${expTop}px`);
    assert.equal(item.style.width, `${expW}px`);
    assert.equal(ring.style.left, `${expLeft}px`);
    assert.equal(ring.style.top, `${expTop}px`);
    assert.equal(ring.style.width, `${expW}px`);
    assert.equal(ring.style.height, `${expH}px`);
    const expRail = ChromeOverlays.computeScrollRailScreenGeometry(chatCard, { left: 0, top: 0, width: 1280, height: 720 }, { pan: pose.pan, zoom: pose.zoom }, {
      screenRect: { left: pose.pan.x + 80 * pose.zoom, top: pose.pan.y + 120 * pose.zoom, right: pose.pan.x + 440 * pose.zoom, bottom: pose.pan.y + 420 * pose.zoom, width: 360 * pose.zoom, height: 300 * pose.zoom },
    });
    assert.equal(railCtrl.element.style.left, `${expRail.left}px`, `zoom ${pose.zoom}: scroll rail left matches real apply() immediately`);
  }

  // 2b. Real enterCardFocusView() -> enterCardFullscreen() -> focusStageSyncFrame() -> FocusStage animator -> setCanvasViewportTarget() -> real apply() -> exitCardFullscreen()!
  const preFocusCamera = { pan: { ...state.pan }, zoom: state.zoom };
  const origWinFlush = win.flushRaf;
  const stepFocusFrames = ({ expectRing }) => {
    let frames = 0;
    while (win.pendingRafCount() > 0 && frames < 30) {
      simNow += 45;
      orderTrace.length = 0;
      const ran = origWinFlush();
      if (!ran) break;
      if (!orderTrace.includes('syncCameraNow')) continue;
      frames += 1;
      const rIdx = orderTrace.indexOf('renderSemanticProjections');
      const sIdx = orderTrace.indexOf('syncCameraNow');
      assert.ok(rIdx >= 0 && sIdx > rIdx, `focus frame ${frames}: real apply() ran renderSemanticProjections before syncCameraNow`);
      const expLeft = Math.round((state.pan.x + 80 * state.zoom) * 10) / 10;
      const expTop = Math.round((state.pan.y + 120 * state.zoom) * 10) / 10;
      const expW = Math.round((360 * state.zoom) * 10) / 10;
      const expH = Math.round((300 * state.zoom) * 10) / 10;
      const item = chromeLayer.getItemForCard('card-0');
      const ring = overlays.getRingForCard('card-0');
      assert.equal(item.style.left, `${expLeft}px`, `focus frame ${frames}: bar left matches camera synchronously`);
      assert.equal(item.style.top, `${expTop}px`, `focus frame ${frames}: bar top matches camera synchronously`);
      assert.equal(item.style.width, `${expW}px`, `focus frame ${frames}: bar width matches camera synchronously`);
      if (expectRing) {
        assert.ok(ring, `focus exit frame ${frames}: selection ring restored and present`);
        assert.equal(ring.style.left, `${expLeft}px`, `focus exit frame ${frames}: ring left matches camera synchronously`);
        assert.equal(ring.style.top, `${expTop}px`, `focus exit frame ${frames}: ring top matches camera synchronously`);
        assert.equal(ring.style.width, `${expW}px`, `focus exit frame ${frames}: ring width matches camera synchronously`);
        assert.equal(ring.style.height, `${expH}px`, `focus exit frame ${frames}: ring height matches camera synchronously`);
      } else {
        assert.equal(ring, null, `focus enter frame ${frames}: real ChromeOverlays suppresses ring on fullscreen/focused card`);
      }
    }
    return frames;
  };

  assert.equal(realSurface.cameraFocusZoomOn(), true, 'real cameraFocusZoomOn reflects live virtual look');
  assert.equal(realSurface.enterCardFocusView(chatCard), true, 'real enterCardFocusView succeeded');
  assert.equal(state.cardFullscreen?.cardId, 'card-0');
  assert.equal(state.cardFullscreen?.mode, 'focus');
  assert.equal(chatCard.classList.contains('egd-card-fullscreen'), true);
  assert.equal(doc.documentElement.classList.contains('egd-card-focus-active'), true);
  assert.equal(railCtrl.element.dataset.visible, '0', 'real enterCardFullscreen hid scroll rail');
  const enterFrames = stepFocusFrames({ expectRing: false });
  assert.ok(enterFrames >= 3, `real focus enter animated across >=3 frames through apply() (got ${enterFrames})`);

  assert.equal(realSurface.exitCardFullscreen(chatCard), true, 'real exitCardFullscreen succeeded');
  assert.equal(state.cardFullscreen, null);
  assert.equal(doc.documentElement.classList.contains('egd-card-focus-active'), false);
  const exitFrames = stepFocusFrames({ expectRing: true });
  assert.ok(exitFrames >= 3, `real focus exit animated across >=3 frames through apply() (got ${exitFrames})`);
  assert.ok(Math.abs(state.pan.x - preFocusCamera.pan.x) < 1e-6 && Math.abs(state.pan.y - preFocusCamera.pan.y) < 1e-6 && Math.abs(state.zoom - preFocusCamera.zoom) < 1e-6, 'real exitCardFullscreen restored exact pre-focus camera');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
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

  // 임시 이름 (Lane TESTREAL, R6 L7): Real surface apply() + real enterCardFocusView()/enterCardFullscreen()/exitCardFullscreen()
  // Headless Gecko proof (zero manual layer.style.transform writes, zero direct syncCameraNow calls, zero faked cardFullscreen state).
  const realModUrls = {
    chromeLayer: chromeLayerDataUrl,
    chromeOverlays: chromeOverlaysDataUrl,
    scrollRail: scrollRailDataUrl,
    cameraFocus: bundleResourceDataUrl('overlay/resources/EGDeskCameraFocus.sys.mjs'),
    focusStage: bundleResourceDataUrl('overlay/resources/EGDeskFocusStage.sys.mjs'),
    surfaceState: bundleResourceDataUrl('overlay/resources/EGDeskSurfaceState.sys.mjs'),
    firstRun: bundleResourceDataUrl('overlay/resources/EGDeskFirstRun.sys.mjs'),
  };
  const realSurfaceCode = [
    extractSurfaceFunction(surfaceJs, 'cardChromeLayerOn'),
    extractSurfaceFunction(surfaceJs, 'cameraFocusZoomOn'),
    extractSurfaceFunction(surfaceJs, 'isCardFullscreen'),
    extractSurfaceFunction(surfaceJs, 'getCardRect'),
    extractSurfaceFunction(surfaceJs, 'applyCardRect'),
    extractSurfaceFunction(surfaceJs, 'focusReducedMotionNow'),
    extractSurfaceFunction(surfaceJs, 'ensureFocusStageAnimator'),
    extractSurfaceFunction(surfaceJs, 'focusStageSyncFrame'),
    extractSurfaceFunction(surfaceJs, 'focusStageCleanup'),
    extractSurfaceFunction(surfaceJs, 'focusStageAnimateExit'),
    extractSurfaceFunction(surfaceJs, 'syncCardFullscreenLayout'),
    extractSurfaceFunction(surfaceJs, 'enterCardFullscreen'),
    extractSurfaceFunction(surfaceJs, 'exitCardFullscreen'),
    extractSurfaceFunction(surfaceJs, 'enterCardFocusView'),
    extractSurfaceFunction(surfaceJs, 'exitFocusSplit'),
    extractSurfaceFunction(surfaceJs, 'safeViewportRect'),
    extractSurfaceFunction(surfaceJs, 'apply'),
    extractConstArrow(surfaceJs, 'setCanvasViewportTarget'),
  ].join('\n');

  const realResult = await gecko.eval(`(async () => {
    document.body.innerHTML = '';
    document.body.style.margin = '0';
    document.documentElement.className = 'egd-design-virtual';
    delete document.documentElement.dataset.egdMotion;
    document.documentElement.removeAttribute('data-egd-card-chrome-layer');

    const urls = ${JSON.stringify(realModUrls)};
    const [mod, overlaysMod, railMod, CameraFocus, FocusStage, SurfaceState, FirstRun] = await Promise.all([
      import(urls.chromeLayer),
      import(urls.chromeOverlays),
      import(urls.scrollRail),
      import(urls.cameraFocus),
      import(urls.focusStage),
      import(urls.surfaceState),
      import(urls.firstRun),
    ]);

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

    const chatCard = makeRealCard('card-sf-real-chat', '실경로 채팅', 100, 100, 472, 480, true);
    const browserCard = makeRealCard('card-sf-real-browser', '실경로 브라우저', 640, 100, 500, 480, false);

    const state = {
      pan: { x: 50, y: 110 },
      panTarget: { x: 50, y: 110 },
      zoom: 1,
      zoomTarget: 1,
      activeEntityId: 'card-sf-real-chat',
      cardFullscreen: null,
      cardFocusIntent: null,
      surface: { initialBrowserFocus: false, browserCardId: null },
      cardChromeLayer: null,
      cardChromeOverlays: null,
      cardScrollRail: null,
      renderSemanticProjections: null,
      setCanvasViewportTarget: null,
    };

    let overlays = null;
    let rail = null;
    const chromeLayer = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
      isLookOn: () => mod.isCardChromeLookOn(document),
      initialEnabled: true,
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeLayer.host,
      state,
      getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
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
    state.cardChromeLayer = chromeLayer;
    state.cardChromeOverlays = overlays;
    state.cardScrollRail = rail;

    const frameOrder = [];
    state.renderSemanticProjections = () => { frameOrder.push('renderSemanticProjections'); };
    const rawSyncCameraNow = chromeLayer.syncCameraNow;
    chromeLayer.syncCameraNow = (...args) => {
      frameOrder.push('syncCameraNow');
      return rawSyncCameraNow(...args);
    };

    const zoomValue = document.createElement('span');
    const buildSurface = new Function(
      'window', 'document', 'viewport', 'layer', 'zoomValue', 'state',
      'FirstRun', 'SurfaceState', 'FocusStage', 'CameraFocus', 'designVirtualWatch',
      'parsePxNumber', 'persistentEntityGeometry',
      'setActiveEntity', 'setHudPresentationHidden', 'closeDeskMinimap',
      'syncViewportAgendaRail', 'syncSideDockTriggers', 'restoreHudAfterCardFullscreen',
      'toggleDeskMinimap', 'scheduleDeskSessionSave', 'sideDockInstance',
      'syncAllBrowserCardWheelLocks', 'syncReturnButton', 'scheduleEdgeDots',
      'refreshDeskMinimap', 'scheduleViewportBoardSync',
      \`
        let cardZ = 40100;
        let frame = 0;
        let focusStageAnimator = null;
        let cameraFocusZoomCapEnabled = true;
        const ZOOM_MIN = 0.01;
        const ZOOM_MAX = 4;
        const scheduleAnimate = () => {
          state.pan = { ...state.panTarget };
          state.zoom = state.zoomTarget;
          apply();
        };
        const prefersReducedMotion = () => focusReducedMotionNow();
        // T1 load stabilization: anchor FocusStage's 220ms glide clock to the first painted rAF
        // via ensureFocusStageAnimator()'s existing startOnFirstFrame hook so heavy CPU contention
        // before the first rAF cannot collapse the enter/exit glide into a single settle frame.
        const focusClockOnFirstFrameOn = () => true;
        ${realSurfaceCode.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}
        state.setCanvasViewportTarget = setCanvasViewportTarget;
        return { apply, cameraFocusZoomOn, enterCardFocusView, enterCardFullscreen, exitCardFullscreen, syncCardFullscreenLayout, getAnimator: () => focusStageAnimator };
      \`
    );
    const surfaceApi = buildSurface(
      window, document, viewport, layer, zoomValue, state,
      FirstRun, SurfaceState, FocusStage, CameraFocus,
      { isOn: () => document.documentElement.classList.contains('egd-design-virtual') },
      (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
      (c) => ({ x: Number.parseFloat(c.style.left) || 0, y: Number.parseFloat(c.style.top) || 0, width: Number.parseFloat(c.style.width) || 472, height: Number.parseFloat(c.style.height) || 480 }),
      (c) => { state.activeEntityId = c?.id || null; }, () => {}, () => {},
      () => {}, () => {}, () => {}, () => {}, () => {}, null,
      () => {}, () => {}, () => {}, () => {}, () => {},
    );

    chromeLayer.syncNow();
    await rail.syncImmediate();
    chromeLayer.syncNow();
    await new Promise((r) => setTimeout(r, 80));

    const waitNextTask = () => new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close(); ch.port2.close(); resolve(); };
      ch.port2.postMessage(null);
    });

    const measureNow = () => {
      const vpR = viewport.getBoundingClientRect();
      const chatR = chatCard.getBoundingClientRect();
      const brR = browserCard.getBoundingClientRect();
      const chatItem = chromeLayer.getItemForCard('card-sf-real-chat');
      const brItem = chromeLayer.getItemForCard('card-sf-real-browser');
      const chatBarR = chatItem.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
      const brBarR = brItem.querySelector('.egd-card-chrome-bar').getBoundingClientRect();
      const ringEl = overlays.getRingForCard('card-sf-real-chat');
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
        const expRail = overlaysMod.computeScrollRailScreenGeometry(chatCard, vpR, { pan: state.pan, zoom: state.zoom }, { screenRect: relChat });
        railErr = Math.max(Math.abs((railR.left - vpR.left) - expRail.left), Math.abs((railR.top - vpR.top) - expRail.top), Math.abs(railR.height - expRail.height));
      }

      return { barBottomErr, barLeftErr, barWidthErr, ringErr, qbErr, railErr };
    };

    // 1. Pan & zoom through REAL surface apply() (no manual layer.style.transform or direct syncCameraNow calls).
    const runRealApply = async (poses) => {
      const samples = [];
      for (const p of poses) {
        frameOrder.length = 0;
        await new Promise((resolve) => {
          requestAnimationFrame(() => {
            state.pan.x = p.x;
            state.pan.y = p.y;
            state.zoom = p.z;
            surfaceApi.apply();
            resolve();
          });
        });
        await waitNextTask();
        samples.push({ ...measureNow(), order: [...frameOrder] });
      }
      return samples;
    };

    const panPoses = Array.from({ length: 6 }, (_, i) => ({ x: 50 - (i + 1) * 32, y: 110 - (i + 1) * 18, z: 1 }));
    const zoomPoses = [1.15, 1.45, 1.85, 1.2, 0.72, 0.48, 0.88].map((z, i) => ({
      x: 640 - 336 * z + i * 8,
      y: 360 - 340 * z + i * 5,
      z,
    }));

    const realApplyPan = await runRealApply(panPoses);
    const realApplyZoom = await runRealApply(zoomPoses);

    // 2. Real enterCardFocusView() -> enterCardFullscreen() -> focusStageSyncFrame() -> FocusStage animator -> setCanvasViewportTarget() -> real apply()!
    // Wrap state.setCanvasViewportTarget purely to capture same-frame measurements right after real apply() returns on each real rAF animation step.
    const rawSetTarget = state.setCanvasViewportTarget;
    let activeFocusLog = null;
    state.setCanvasViewportTarget = (next, opts) => {
      frameOrder.length = 0;
      const res = rawSetTarget(next, opts);
      if (activeFocusLog) {
        activeFocusLog.push({ ...measureNow(), order: [...frameOrder], zoom: state.zoom });
      }
      return res;
    };

    const waitTransitionDone = async (maxMs = 4000) => {
      const deadline = performance.now() + maxMs;
      while (performance.now() < deadline) {
        if (!document.documentElement.classList.contains(FocusStage.FOCUS_TRANSITION_CLASS)) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      await waitNextTask();
      return !document.documentElement.classList.contains(FocusStage.FOCUS_TRANSITION_CLASS);
    };

    const realFocusEnter = [];
    activeFocusLog = realFocusEnter;
    const enterOk = surfaceApi.enterCardFocusView(chatCard);
    const focusStateInFocus = {
      enterOk,
      cameraFocusEnabled: surfaceApi.cameraFocusZoomOn(),
      cardWidthInFocus: chatCard.style.width,
      mode: state.cardFullscreen?.mode || null,
      cardId: state.cardFullscreen?.cardId || null,
      hasFullscreenActive: document.documentElement.classList.contains('egd-card-fullscreen-active'),
      hasFocusActive: document.documentElement.classList.contains('egd-card-focus-active'),
      hasCardFullscreenClass: chatCard.classList.contains('egd-card-fullscreen'),
      railVisibleInFocus: rail.element.dataset.visible === '1' && !rail.element.hidden,
    };
    const enterSettled = await waitTransitionDone();
    activeFocusLog = null;

    const realFocusExit = [];
    activeFocusLog = realFocusExit;
    const exitOk = surfaceApi.exitCardFullscreen(chatCard);
    const exitSettled = await waitTransitionDone();
    activeFocusLog = null;
    const focusStateAfterExit = {
      exitOk,
      cardFullscreen: state.cardFullscreen,
      hasFocusActive: document.documentElement.classList.contains('egd-card-focus-active'),
      hasCardFullscreenClass: chatCard.classList.contains('egd-card-fullscreen'),
    };

    rail.dispose();
    overlays.destroy();
    chromeLayer.destroy();
    return { realApplyPan, realApplyZoom, realFocusEnter, realFocusExit, focusStateInFocus, focusStateAfterExit, enterSettled, exitSettled };
  })()`);

  const assertOrderOnAll = (samples, label) => {
    assert.ok(samples.length > 0, `${label}: captured at least 1 frame`);
    for (let i = 0; i < samples.length; i += 1) {
      const rIdx = samples[i].order.indexOf('renderSemanticProjections');
      const sIdx = samples[i].order.indexOf('syncCameraNow');
      assert.ok(rIdx >= 0 && sIdx > rIdx, `${label}[${i}]: real apply() ran renderSemanticProjections before syncCameraNow (got ${JSON.stringify(samples[i].order)})`);
    }
  };

  const assertMetricMax = (samples, key, limit, label) => {
    const val = maxOf(samples, key);
    assert.notEqual(val, null, `${label} ${key} must be measured (non-null)`);
    assert.ok(val <= limit, `${label} ${key}=${val} (limit ${limit})`);
  };

  assertOrderOnAll(realResult.realApplyPan, 'realApplyPan');
  assertMetricMax(realResult.realApplyPan, 'barBottomErr', 0.15, 'realApplyPan');
  assertMetricMax(realResult.realApplyPan, 'barLeftErr', 0.15, 'realApplyPan');
  assertMetricMax(realResult.realApplyPan, 'barWidthErr', 0.15, 'realApplyPan');
  assertMetricMax(realResult.realApplyPan, 'ringErr', 0.15, 'realApplyPan');
  assertMetricMax(realResult.realApplyPan, 'qbErr', 1.0, 'realApplyPan');
  assertMetricMax(realResult.realApplyPan, 'railErr', 1.0, 'realApplyPan');

  assertOrderOnAll(realResult.realApplyZoom, 'realApplyZoom');
  assertMetricMax(realResult.realApplyZoom, 'barBottomErr', 0.15, 'realApplyZoom');
  assertMetricMax(realResult.realApplyZoom, 'barLeftErr', 0.15, 'realApplyZoom');
  assertMetricMax(realResult.realApplyZoom, 'barWidthErr', 0.15, 'realApplyZoom');
  assertMetricMax(realResult.realApplyZoom, 'ringErr', 0.15, 'realApplyZoom');
  assertMetricMax(realResult.realApplyZoom, 'qbErr', 1.0, 'realApplyZoom');
  assertMetricMax(realResult.realApplyZoom, 'railErr', 1.0, 'realApplyZoom');

  assert.equal(realResult.focusStateInFocus.enterOk, true, 'real enterCardFocusView succeeded in Gecko');
  assert.equal(realResult.focusStateInFocus.cameraFocusEnabled, true, 'real cameraFocusZoomOn() is true with virtual look in Gecko');
  assert.equal(realResult.focusStateInFocus.cardWidthInFocus, '472px', 'real camera-only Focus View keeps chat card world width immutable in Gecko');
  assert.equal(realResult.focusStateInFocus.mode, 'focus', 'real enterCardFullscreen set mode=focus');
  assert.equal(realResult.focusStateInFocus.cardId, 'card-sf-real-chat');
  assert.equal(realResult.focusStateInFocus.hasFullscreenActive, true);
  assert.equal(realResult.focusStateInFocus.hasFocusActive, true);
  assert.equal(realResult.focusStateInFocus.hasCardFullscreenClass, true);
  assert.equal(realResult.focusStateInFocus.railVisibleInFocus, false, 'real enterCardFullscreen hid scroll rail in Gecko');
  assert.equal(realResult.enterSettled, true, 'realFocusEnter transition settled within waitTransitionDone(4000)');
  assert.ok(realResult.realFocusEnter.length >= 2, `realFocusEnter captured >=2 animated frames through real apply() (got ${realResult.realFocusEnter.length})`);
  assert.ok(
    Math.abs(realResult.realFocusEnter[realResult.realFocusEnter.length - 1].zoom - realResult.realFocusEnter[0].zoom) > 0.1,
    `realFocusEnter spanned distinct camera zooms (${realResult.realFocusEnter[0].zoom} -> ${realResult.realFocusEnter[realResult.realFocusEnter.length - 1].zoom})`,
  );
  assertOrderOnAll(realResult.realFocusEnter, 'realFocusEnter');
  assertMetricMax(realResult.realFocusEnter, 'barBottomErr', 0.15, 'realFocusEnter');
  assertMetricMax(realResult.realFocusEnter, 'barLeftErr', 0.15, 'realFocusEnter');
  assertMetricMax(realResult.realFocusEnter, 'barWidthErr', 0.15, 'realFocusEnter');
  assert.equal(maxOf(realResult.realFocusEnter, 'ringErr'), null, 'realFocusEnter: ChromeOverlays suppresses selection ring while card is in focus');

  assert.equal(realResult.exitSettled, true, 'realFocusExit transition settled within waitTransitionDone(4000)');
  assert.equal(realResult.focusStateAfterExit.exitOk, true, 'real exitCardFullscreen succeeded in Gecko');
  assert.equal(realResult.focusStateAfterExit.cardFullscreen, null);
  assert.equal(realResult.focusStateAfterExit.hasFocusActive, false);
  assert.equal(realResult.focusStateAfterExit.hasCardFullscreenClass, false);
  assert.ok(realResult.realFocusExit.length >= 2, `realFocusExit captured >=2 animated frames through real apply() (got ${realResult.realFocusExit.length})`);
  assert.ok(
    Math.abs(realResult.realFocusExit[realResult.realFocusExit.length - 1].zoom - realResult.realFocusExit[0].zoom) > 0.1,
    `realFocusExit spanned distinct camera zooms (${realResult.realFocusExit[0].zoom} -> ${realResult.realFocusExit[realResult.realFocusExit.length - 1].zoom})`,
  );
  assertOrderOnAll(realResult.realFocusExit, 'realFocusExit');
  assertMetricMax(realResult.realFocusExit, 'barBottomErr', 0.15, 'realFocusExit');
  assertMetricMax(realResult.realFocusExit, 'barLeftErr', 0.15, 'realFocusExit');
  assertMetricMax(realResult.realFocusExit, 'barWidthErr', 0.15, 'realFocusExit');
  assertMetricMax(realResult.realFocusExit, 'ringErr', 0.15, 'realFocusExit');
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

// 임시 이름 (Lane R6M1FIX, R6 M1): 줌 아웃 장면에서 시맨틱 축약(outline·marker) 카드는 크롬 대상이 아니라 가림 목록에만 들어간다.
// 이 카드들도 월드 사각형 캐시를 써서 apply() 안 syncCameraNow 가 getBoundingClientRect 를 부르지 않는지, 가림 결과가 전체 실측과 같은지 본다.
test('5. R6 M1: outline/marker 카드가 섞인 줌 아웃 장면에서 syncCameraNow 는 getBoundingClientRect 0회·강제 레이아웃 0이고 가림 결과는 전체 실측과 같다', async () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  const camera = { pan: { x: 240, y: 180 }, zoom: 0.4 };
  const state = { pan: camera.pan, zoom: 0.4, activeEntityId: 'card-back', cardFullscreen: null, surface: {} };

  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

  const back = makeCard(doc, camera, { id: 'card-back', left: 100, top: 150, width: 472, height: 390, active: true, title: '뒤 활성 카드' });
  back.card.style.zIndex = '40015';
  back.card.dataset.egdSemanticLevel = 'detail';
  const side = makeCard(doc, camera, { id: 'card-side', left: 1000, top: 200, width: 360, height: 300, title: '옆 카드' });
  side.card.style.zIndex = '40012';
  side.card.dataset.egdSemanticLevel = 'detail';
  // outline 카드: 뒤 활성 카드의 바·링·퀵바·레일 영역을 위에서 가린다.
  const outlined = makeCard(doc, camera, { id: 'card-outline', left: 350, top: 20, width: 470, height: 420, title: '요약 카드' });
  outlined.card.style.zIndex = '40050';
  outlined.card.dataset.egdSemanticLevel = 'outline';
  // marker 카드: 옆 카드의 왼쪽 위를 가린다.
  const marked = makeCard(doc, camera, { id: 'card-marker', left: 940, top: 120, width: 200, height: 200, title: '표식 카드' });
  marked.card.style.zIndex = '40060';
  marked.card.dataset.egdSemanticLevel = 'marker';
  layer.append(back.card, side.card, outlined.card, marked.card);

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

  win.flushRaf();
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  assert.equal(chromeLayer.getItemForCard('card-outline'), null, 'outline card is not a chrome-bar candidate (occluder list only)');
  assert.equal(chromeLayer.getItemForCard('card-marker'), null, 'marker card is not a chrome-bar candidate (occluder list only)');
  assert.ok(chromeLayer.getItemForCard('card-back'), 'detail card keeps its chrome bar');

  const OCC = CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR;
  const describe = (node, keys) => (node ? keys.map(k => String(node.style[k] ?? '')).concat(String(node.hidden), String(node.getAttribute(OCC))).join('|') : 'none');
  const snapshotOcclusion = () => ({
    barBack: describe(chromeLayer.getItemForCard('card-back'), ['left', 'top', 'width', 'clipPath']),
    barSide: describe(chromeLayer.getItemForCard('card-side'), ['left', 'top', 'width', 'clipPath']),
    ring: describe(overlays.getRingForCard('card-back'), ['left', 'top', 'width', 'height', 'clipPath']),
    quickbar: describe(overlays.quickbar, ['left', 'top', 'clipPath']),
    railSlot: describe(overlays.railSlot, ['clipPath']),
  });
  const setPose = (pose) => {
    camera.pan.x = pose.pan.x;
    camera.pan.y = pose.pan.y;
    camera.zoom = pose.zoom;
    state.zoom = pose.zoom;
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  };
  const triggerLayerStyleObservers = () => {
    for (const obs of activeObservers) {
      if (obs._targets.some(t => t.target === layer)) {
        obs.trigger([{ type: 'attributes', attributeName: 'style', target: layer }]);
      }
    }
  };

  // 줌 아웃 연속 카메라 틱(소수 pan 포함). 첫 실측(0.4x) 캐시만으로 모든 틱을 처리한다.
  // 끝의 두 포즈는 0.05 미만 극저배율(보드 전체 보기)이다.
  const poses = [
    { zoom: 0.4, pan: { x: 260, y: 190 } },
    { zoom: 0.35, pan: { x: 300.4, y: 220.6 } },
    { zoom: 0.45, pan: { x: 200, y: 150 } },
    { zoom: 0.3, pan: { x: 330, y: 250 } },
    { zoom: 0.22, pan: { x: 380.2, y: 270.8 } },
    { zoom: 0.03, pan: { x: 610.5, y: 340.25 } },
    { zoom: 0.012, pan: { x: 630, y: 352.4 } },
  ];
  const fastSnapshots = [];
  for (const pose of poses) {
    env.resetCounters();
    setPose(pose);
    chromeLayer.syncCameraNow();
    triggerLayerStyleObservers();

    assert.equal(win.pendingRafCount(), 0, `zoom ${pose.zoom}: 0 follow-up rAFs`);
    assert.equal(env.getCardGbcrCalls('card-outline'), 0, `zoom ${pose.zoom}: outline card is projected from the world-rect cache (0 gBCR)`);
    assert.equal(env.getCardGbcrCalls('card-marker'), 0, `zoom ${pose.zoom}: marker card is projected from the world-rect cache (0 gBCR)`);
    assert.equal(env.getTotalGbcrCalls(), 0, `zoom ${pose.zoom}: apply-path syncCameraNow performs 0 getBoundingClientRect calls`);
    assert.equal(env.getForcedLayouts(), 0, `zoom ${pose.zoom}: apply-path syncCameraNow incurs 0 forced layouts`);
    assert.equal(env.getComputedStyleCalls(), 0, `zoom ${pose.zoom}: 0 getComputedStyle calls`);
    fastSnapshots.push(snapshotOcclusion());
  }

  // 같은 포즈를 전체 실측(getBoundingClientRect)으로 다시 계산해 가림·위치 결과가 같은지 비교한다.
  let ringOccludedPoses = 0;
  let barSideOccludedPoses = 0;
  poses.forEach((pose, i) => {
    env.resetCounters();
    setPose(pose);
    chromeLayer.syncNow();
    assert.ok(env.getCardGbcrCalls('card-outline') > 0, `zoom ${pose.zoom}: reference sync really measures the outline card`);
    assert.ok(env.getCardGbcrCalls('card-marker') > 0, `zoom ${pose.zoom}: reference sync really measures the marker card`);
    const reference = snapshotOcclusion();
    assert.deepEqual(fastSnapshots[i], reference, `zoom ${pose.zoom}: fast-frame occlusion and positions equal the fully measured result`);
    if (reference.ring.endsWith('|1')) ringOccludedPoses += 1;
    if (reference.barSide.endsWith('|1')) barSideOccludedPoses += 1;
  });
  assert.ok(ringOccludedPoses >= 1, 'the outline card really occludes the active selection ring in at least one pose');
  assert.ok(barSideOccludedPoses >= 1, 'the marker card really occludes the side card chrome bar in at least one pose');

  // 단계 전환(marker -> outline): 바뀐 프레임에서는 그 카드만 다시 재고(서명에 시맨틱 단계 포함), 관찰자 전체 동기화 뒤에는 다시 0회.
  setPose({ zoom: 0.4, pan: { x: 250, y: 185 } });
  chromeLayer.syncNow();
  env.resetCounters();
  marked.card.dataset.egdSemanticLevel = 'outline';
  setPose({ zoom: 0.42, pan: { x: 245, y: 182 } });
  chromeLayer.syncCameraNow();
  assert.ok(env.getCardGbcrCalls('card-marker') <= 1, 'level-change frame re-measures only the changed card');
  assert.equal(env.getCardGbcrCalls('card-outline'), 0, 'level-change frame keeps the unchanged outline card on the cache');
  assert.equal(env.getCardGbcrCalls('card-back'), 0, 'level-change frame keeps detail cards on the cache');
  for (const obs of activeObservers) {
    if (obs._targets.some(t => t.target === marked.card)) {
      obs.trigger([{ type: 'attributes', attributeName: 'data-egd-semantic-level', target: marked.card }]);
    }
  }
  win.flushRaf();
  const afterPose = { zoom: 0.38, pan: { x: 270.6, y: 200.2 } };
  env.resetCounters();
  setPose(afterPose);
  chromeLayer.syncCameraNow();
  triggerLayerStyleObservers();
  assert.equal(env.getTotalGbcrCalls(), 0, 'after the level change settles, apply-path syncCameraNow is back to 0 getBoundingClientRect calls');
  assert.equal(env.getForcedLayouts(), 0, 'after the level change settles, apply-path syncCameraNow is back to 0 forced layouts');
  const afterFast = snapshotOcclusion();
  chromeLayer.syncNow();
  assert.deepEqual(afterFast, snapshotOcclusion(), 'after the level change, fast-frame occlusion equals the fully measured result');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
});

test('6. CHROMESMALL (R6CACHE LAYER_TRANSFORM_RE): parses Gecko-shortened pan.y=0 transform, fast path matches layout-read path identically, and real Headless Gecko verifies CSSOM serialization + 0-read fast path', async (t) => {
  // Part A: Unit & before/after equivalence for parseLayerCameraTransform
  const legacyRe = /^translate\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px\s*\)\s*scale\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*\)$/i;
  const legacyParse = (s) => {
    if (typeof s !== 'string' || !s) return null;
    const m = s.trim().match(legacyRe);
    if (!m) return null;
    const panX = parseFloat(m[1]);
    const panY = parseFloat(m[2]);
    const zoom = parseFloat(m[3]);
    if (!Number.isFinite(panX) || !Number.isFinite(panY) || !Number.isFinite(zoom) || zoom <= 0) return null;
    return { panX, panY, zoom };
  };

  // Full 2-arg form: exact before/after equivalence
  for (const s of [
    'translate(0px, 0px) scale(1)',
    'translate(120px, -45.5px) scale(1.25)',
    'translate(-0.5px, 2e2px) scale(0.4)',
    '  TRANSLATE( 12.25px , 34.75px )  SCALE( 2 ) ',
  ]) {
    assert.deepEqual(CardChromeLayer.parseLayerCameraTransform(s), legacyParse(s), `2-arg parity: ${s}`);
  }

  // Shortened 1-arg Gecko CSSOM form (pan.y = 0 omitted): legacy failed (null), new equals explicit ", 0px"
  for (const [shortForm, fullForm, expected] of [
    ['translate(0px) scale(1)', 'translate(0px, 0px) scale(1)', { panX: 0, panY: 0, zoom: 1 }],
    ['translate(120px) scale(1.25)', 'translate(120px, 0px) scale(1.25)', { panX: 120, panY: 0, zoom: 1.25 }],
    ['translate(-45.5px) scale(0.4)', 'translate(-45.5px, 0px) scale(0.4)', { panX: -45.5, panY: 0, zoom: 0.4 }],
    ['translate(-0px) scale(1)', 'translate(0px, 0px) scale(1)', { panX: 0, panY: 0, zoom: 1 }],
    ['translate(1.5e2px) scale(2)', 'translate(150px, 0px) scale(2)', { panX: 150, panY: 0, zoom: 2 }],
  ]) {
    assert.equal(legacyParse(shortForm), null, `pre-fix regex could not parse shortened form: ${shortForm}`);
    assert.deepEqual(CardChromeLayer.parseLayerCameraTransform(shortForm), expected, `shortened parse: ${shortForm}`);
    assert.deepEqual(
      CardChromeLayer.parseLayerCameraTransform(shortForm),
      CardChromeLayer.parseLayerCameraTransform(fullForm),
      `shortened form equals 2-arg form: ${shortForm}`,
    );
  }

  // Invalid / non-px / non-positive scale forms still rejected
  for (const bad of [
    '',
    'none',
    'translate(10%, 0px) scale(1)',
    'translate(10%) scale(1)',
    'translate(10px) scale(0)',
    'translate(10px) scale(-1)',
    'translate(10px) rotate(5deg)',
    'translate(10px, 20px, 30px) scale(1)',
    'translate(10px, 20%) scale(1)',
  ]) {
    assert.equal(CardChromeLayer.parseLayerCameraTransform(bad), null, `rejects invalid transform: ${bad}`);
  }

  // Part B: Fast-path vs layout-read equivalence on identical shortened pan.y=0 inputs
  const env = createInstrumentedDom({ viewportWidth: 1280, viewportHeight: 720 });
  const { doc, win, viewport, layer } = env;
  const camera = { pan: { x: 40, y: 60 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-back', cardFullscreen: null, surface: {} };
  const back = makeCard(doc, camera, { id: 'card-back', left: 100, top: 140, width: 420, height: 340, title: '뒤 카드' });
  back.card.classList.add('egd-entity-active', 'egd-entity-selected');
  back.card.style.zIndex = '40015';
  const front = makeCard(doc, camera, { id: 'card-front', left: 380, top: 80, width: 380, height: 360, title: '앞 카드' });
  front.card.style.zIndex = '40050';
  layer.append(back.card, front.card);

  let overlays = null;
  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    isLookOn: () => true,
    initialEnabled: true,
  });
  const railCtrl = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
  });
  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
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
    initialEnabled: true,
  });
  overlays.setFrameCoordinator(chromeLayer);
  chromeLayer.setSyncPartner(overlays);

  // Warm cache with an initial non-zero y pose
  camera.pan.x = 40; camera.pan.y = 60; camera.zoom = 1;
  state.pan.x = 40; state.pan.y = 60; state.zoom = 1;
  layer.style.transform = 'translate(40px, 60px) scale(1)';
  chromeLayer.syncNow();
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();

  const snapshotAll = () => {
    const snapBar = (id) => {
      const item = chromeLayer.getItemForCard(id);
      return item ? {
        left: item.style.left,
        top: item.style.top,
        width: item.style.width,
        height: item.style.height,
        zIndex: item.style.zIndex,
        clipPath: item.style.clipPath || '',
        occluded: item.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '',
      } : null;
    };
    const ring = overlays.getRingForCard(back.card.id);
    return {
      backBar: snapBar(back.card.id),
      frontBar: snapBar(front.card.id),
      ring: ring ? {
        left: ring.style.left,
        top: ring.style.top,
        width: ring.style.width,
        height: ring.style.height,
        clipPath: ring.style.clipPath || '',
        occluded: ring.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '',
      } : null,
      quickbar: {
        left: overlays.quickbar.style.left,
        top: overlays.quickbar.style.top,
        clipPath: overlays.quickbar.style.clipPath || '',
        occluded: overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '',
      },
      rail: {
        left: railCtrl.element.style.left,
        top: railCtrl.element.style.top,
        height: railCtrl.element.style.height,
        slotClipPath: overlays.railSlot.style.clipPath || '',
      },
    };
  };

  const panZeroPoses = [
    { panX: 0, zoom: 1, shortened: 'translate(0px) scale(1)' },
    { panX: 120, zoom: 1.25, shortened: 'translate(120px) scale(1.25)' },
    { panX: -80.5, zoom: 0.64, shortened: 'translate(-80.5px) scale(0.64)' },
  ];

  for (const pose of panZeroPoses) {
    camera.pan.x = pose.panX;
    camera.pan.y = 0;
    camera.zoom = pose.zoom;
    state.pan.x = pose.panX;
    state.pan.y = 0;
    state.zoom = pose.zoom;
    layer.style.transform = pose.shortened;

    // 1) Fast path via syncCameraNow(): must take 0-read fast path
    env.resetCounters();
    chromeLayer.syncCameraNow();
    assert.equal(env.getTotalGbcrCalls(), 0, `${pose.shortened}: fast path reads 0 getBoundingClientRect`);
    assert.equal(env.getForcedLayouts(), 0, `${pose.shortened}: fast path causes 0 forced layouts`);
    const fastSnap = snapshotAll();

    // 2) Full layout-read path via syncNow(): must read layout and produce identical result
    env.resetCounters();
    chromeLayer.syncNow();
    assert.ok(env.getCardGbcrCalls(back.card.id) > 0, `${pose.shortened}: layout-read path actually reads card gBCR`);
    const layoutSnap = snapshotAll();

    assert.deepEqual(fastSnap, layoutSnap, `${pose.shortened}: fast path output equals layout-read output`);
  }

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();

  // Part C: Headless Gecko CSSOM serialization & 0-read fast-path equivalence proof
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-layer-transform-re-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const geckoRes = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');

    const layerMod = await import(${JSON.stringify(chromeLayerDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0;';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    // Verify Gecko's exact CSSOM serialization when pan.y === 0
    const probeCases = [
      'translate(0px, 0px) scale(1)',
      'translate(120px, 0px) scale(1.25)',
      'translate(-45.5px, 0px) scale(0.5)',
    ];
    const serialized = [];
    for (const raw of probeCases) {
      layer.style.transform = raw;
      const out = layer.style.transform;
      serialized.push({ raw, out, parsed: layerMod.parseLayerCameraTransform(out) });
    }

    const card = document.createElement('div');
    card.id = 'gecko-card';
    card.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active';
    card.style.cssText = 'position:absolute; left:120px; top:160px; width:400px; height:300px; z-index:40015;';
    card.innerHTML = '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-chat-card-title">카드</span></div></div>';
    layer.appendChild(card);

    let cardGbcr = 0;
    let vpGbcr = 0;
    const origCardGbcr = card.getBoundingClientRect.bind(card);
    const origVpGbcr = viewport.getBoundingClientRect.bind(viewport);
    card.getBoundingClientRect = () => { cardGbcr += 1; return origCardGbcr(); };
    viewport.getBoundingClientRect = () => { vpGbcr += 1; return origVpGbcr(); };

    const camera = { pan: { x: 40, y: 60 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'gecko-card', cardFullscreen: null, surface: {} };
    layer.style.transform = 'translate(40px, 60px) scale(1)';

    const ctrl = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => true,
      initialEnabled: true,
    });
    ctrl.syncNow();

    // Move camera to pan.y = 0 -> Gecko serializes layer.style.transform to 'translate(120px) scale(1.25)'
    camera.pan.x = 120; camera.pan.y = 0; camera.zoom = 1.25;
    state.pan.x = 120; state.pan.y = 0; state.zoom = 1.25;
    layer.style.transform = 'translate(120px, 0px) scale(1.25)';
    const actualTransform = layer.style.transform;

    cardGbcr = 0; vpGbcr = 0;
    ctrl.syncCameraNow();
    const fastReads = { cardGbcr, vpGbcr };
    const item = ctrl.getItemForCard('gecko-card');
    const fastStyle = {
      left: item.style.left,
      top: item.style.top,
      width: item.style.width,
      height: item.style.height,
    };

    cardGbcr = 0; vpGbcr = 0;
    ctrl.syncNow();
    const layoutReads = { cardGbcr, vpGbcr };
    const layoutStyle = {
      left: item.style.left,
      top: item.style.top,
      width: item.style.width,
      height: item.style.height,
    };

    ctrl.destroy();
    return { serialized, actualTransform, fastReads, layoutReads, fastStyle, layoutStyle };
  })()`);

  assert.equal(geckoRes.serialized[0].out, 'translate(0px) scale(1)', 'Gecko CSSOM serializes pan.y=0 as 1-arg translate(0px)');
  assert.equal(geckoRes.serialized[1].out, 'translate(120px) scale(1.25)', 'Gecko CSSOM serializes pan.y=0 as 1-arg translate(120px)');
  assert.equal(geckoRes.serialized[2].out, 'translate(-45.5px) scale(0.5)', 'Gecko CSSOM serializes negative pan.x with pan.y=0 as 1-arg translate');
  assert.deepEqual(geckoRes.serialized[0].parsed, { panX: 0, panY: 0, zoom: 1 });
  assert.deepEqual(geckoRes.serialized[1].parsed, { panX: 120, panY: 0, zoom: 1.25 });
  assert.deepEqual(geckoRes.serialized[2].parsed, { panX: -45.5, panY: 0, zoom: 0.5 });
  assert.equal(geckoRes.actualTransform, 'translate(120px) scale(1.25)');
  assert.equal(geckoRes.fastReads.cardGbcr, 0, 'Gecko fast path performs 0 card gBCR reads when pan.y=0');
  assert.equal(geckoRes.fastReads.vpGbcr, 0, 'Gecko fast path performs 0 viewport gBCR reads when pan.y=0');
  assert.ok(geckoRes.layoutReads.cardGbcr > 0, 'Gecko layout-read syncNow reads card gBCR');
  assert.deepEqual(geckoRes.fastStyle, geckoRes.layoutStyle, 'Gecko fast path produces identical chrome geometry to layout-read path');
});
