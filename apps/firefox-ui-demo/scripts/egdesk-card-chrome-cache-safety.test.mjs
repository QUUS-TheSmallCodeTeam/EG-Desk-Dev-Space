// 임시 이름 (Lane R6CACHE): SAMEFRAME 캐시 안전망(L1: 카메라 정지 후 1회 재측정) 및 Dock 사각형 캐시 무효화(L8) 재현·회귀 시험.
// 수정 전에는 낡은 캐시 장면(CSS 전용 transform/border 변화, 브리핑 모드 scale: 0.9 등)이 그대로 남아 실패하고,
// 수정 후에는 정상 카메라 프레임에서 레이아웃 읽기 0을 유지하면서 L1(정지 후 1회 이하 재측정)과 L8(즉시 무효화)이 통과해야 한다.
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
  const timerQueue = new Map();
  const activeObservers = new Set();
  const clearedTimers = [];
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
          if (prop === 'getPropertyValue') {
            return (k) => String(target[k] || '');
          }
          if (prop === 'removeProperty') {
            return (k) => {
              markWrite();
              const prev = String(target[k] || '');
              delete target[k];
              return prev;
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
    setTimeout(fn, delay = 0) {
      const id = nextTimer++;
      timerQueue.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      if (timerQueue.delete(id)) clearedTimers.push(id);
    },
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
    flushTimers() {
      const batch = [...timerQueue.entries()];
      timerQueue.clear();
      for (const [, rec] of batch) rec.fn();
      return batch.length;
    },
    pendingRafCount() { return rafQueue.size; },
    pendingTimerCount() { return timerQueue.size; },
    pendingTimerDelays() { return [...timerQueue.values()].map(r => r.delay); },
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
    doc, win, viewport, layer, dock, activeObservers, clearedTimers, resetCounters,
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

function makeCard(doc, camera, {
  id,
  left,
  top,
  width = 360,
  height = 300,
  active = false,
  title = '메모',
  cssDelta = null,
}) {
  const card = doc.createElement('section');
  card.id = id;
  card.className = `egd-canvas-card egd-desk-window egd-memo-card${active ? ' egd-entity-active egd-entity-selected' : ''}`;
  card.dataset.deskWindowKind = 'memo';
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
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
    const delta = typeof cssDelta === 'function' ? cssDelta() : { dx: 0, dy: 0, dw: 0, dh: 0 };
    const wl = (parseFloat(card.style.left) || 0) + (delta.dx || 0);
    const wt = (parseFloat(card.style.top) || 0) + (delta.dy || 0);
    const ww = (parseFloat(card.style.width) || 360) + (delta.dw || 0);
    const wh = (parseFloat(card.style.height) || 300) + (delta.dh || 0);
    const l = camera.pan.x + wl * camera.zoom;
    const t = camera.pan.y + wt * camera.zoom;
    const w = ww * camera.zoom;
    const h = wh * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };

  return { card, header, titleEl };
}

test('1. L1: CSS-only geometry change (physics transform & focus-stage border) is repaired by 1 post-stop settle re-measure with 0 reads during motion', async () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  const camera = { pan: { x: 40, y: 80 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null, surface: {} };
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

  // Simulate CSS-only geometry driven by :root classes (never mutates card.style or card.className):
  // - :root.egd-desk-object-physics adds translateY(-3px) on dragging card
  // - :root.egd-card-focus-stage drops 1px border on each side (-2px width, -2px height)
  doc.documentElement.classList.add('egd-desk-object-physics');
  const cssShiftForCard0 = () => {
    const physicsLift = doc.documentElement.classList.contains('egd-desk-object-physics') ? -3 : 0;
    const focusBorderDrop = doc.documentElement.classList.contains('egd-card-focus-stage') ? -2 : 0;
    return { dx: 0, dy: physicsLift, dw: focusBorderDrop, dh: focusBorderDrop };
  };

  const c0 = makeCard(doc, camera, {
    id: 'card-0', left: 100, top: 120, width: 360, height: 300, active: true, title: '카드 0',
    cssDelta: cssShiftForCard0,
  });
  const c1 = makeCard(doc, camera, {
    id: 'card-1', left: 520, top: 120, width: 360, height: 300, active: false, title: '카드 1',
  });
  layer.append(c0.card, c1.card);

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

  win.flushRaf();
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  // Initial cached geometry reflects physicsLift = -3 (world top 117 -> screen top 197) and full width 360.
  assert.equal(chromeLayer.getItemForCard('card-0').style.top, '197px');
  assert.equal(overlays.getRingForCard('card-0').style.width, '360px');

  // Now CSS-only geometry changes via :root classes (card.style and card.className are untouched!).
  doc.documentElement.classList.remove('egd-desk-object-physics');
  doc.documentElement.classList.add('egd-card-focus-stage');

  // Run 4 consecutive fast camera frames.
  const poses = [
    { x: 60, y: 90, z: 1.0 },
    { x: 90, y: 110, z: 1.0 },
    { x: 110, y: 130, z: 1.25 },
    { x: 120, y: 140, z: 1.5 },
  ];
  for (const p of poses) {
    env.resetCounters();
    camera.pan.x = p.x;
    camera.pan.y = p.y;
    camera.zoom = p.z;
    state.zoom = p.z;
    layer.style.transform = `translate(${p.x}px, ${p.y}px) scale(${p.z})`;
    chromeLayer.syncCameraNow();
    for (const obs of activeObservers) {
      if (obs._targets.some(t => t.target === layer)) {
        obs.trigger([{ type: 'attributes', attributeName: 'style', target: layer }]);
      }
    }
    assert.equal(win.pendingRafCount(), 0, 'during fastCamera motion, 0 follow-up rAFs are scheduled');
    assert.equal(env.getForcedLayouts(), 0, 'during fastCamera motion, 0 forced layouts');
    assert.equal(env.getTotalGbcrCalls(), 0, 'during fastCamera motion, 0 gBCR reads on cards/viewport/quickbar');
    assert.equal(win.pendingTimerCount(), 1, 'debounce keeps at most 1 pending camera-settle safety timer');
  }
  // Confirm 3 earlier timers were cancelled while debouncing across 4 poses.
  assert.ok(env.clearedTimers.length >= 3, 'continuous camera ticks debounce the settle timer');

  // Camera stops: fire settle timer -> schedules 1 clean rAF -> non-fast re-measurement repairs bar, ring, and rail.
  env.resetCounters();
  const firedTimers = win.flushTimers();
  assert.equal(firedTimers, 1, 'exactly 1 settle timer fires after camera stops');
  assert.equal(win.pendingRafCount(), 1, 'settle timer schedules 1 clean rAF');
  win.flushRaf();

  assert.equal(env.getForcedLayouts(), 0, 'settle re-measure runs at clean rAF start with 0 forced layouts');
  assert.equal(env.getViewportGbcrCalls(), 1, 'settle re-measure performs 1 viewport gBCR read');
  assert.equal(env.getCardGbcrCalls('card-0'), 1, 'settle re-measure performs 1 gBCR read on card-0');
  assert.equal(env.getCardGbcrCalls('card-1'), 1, 'settle re-measure performs 1 gBCR read on card-1');
  assert.equal(env.getCardQueryCalls('card-0'), 0, 'settle re-measure stays cameraOnly (0 header querySelector scans)');
  assert.equal(win.pendingTimerCount(), 0, 'non-fast settle pass does not schedule another settle timer');
  assert.equal(win.pendingRafCount(), 0, 'no further rAFs pending after settle pass');

  // Verify repaired geometry for pose { x: 120, y: 140, z: 1.5 }:
  // Real world rect of card-0 is now { left: 100, top: 120, width: 358, height: 298 }.
  const expLeft = Math.round((120 + 100 * 1.5) * 10) / 10; // 270
  const expTop = Math.round((140 + 120 * 1.5) * 10) / 10; // 320 (stale would be 140 + 117 * 1.5 = 315.5!)
  const expW = Math.round((358 * 1.5) * 10) / 10; // 537 (stale would be 360 * 1.5 = 540!)
  const expH = Math.round((298 * 1.5) * 10) / 10; // 447 (stale would be 300 * 1.5 = 450!)
  const item = chromeLayer.getItemForCard('card-0');
  const ring = overlays.getRingForCard('card-0');
  assert.equal(item.style.left, `${expLeft}px`, 'bar left matches real geometry after settle');
  assert.equal(item.style.top, `${expTop}px`, 'bar top repaired from stale physics transform after settle');
  assert.equal(item.style.width, `${expW}px`, 'bar width repaired from stale focus-stage border after settle');
  assert.equal(ring.style.top, `${expTop}px`, 'selection ring top repaired after settle');
  assert.equal(ring.style.width, `${expW}px`, 'selection ring width repaired after settle');
  assert.equal(ring.style.height, `${expH}px`, 'selection ring height repaired after settle');
  const expRail = ChromeOverlays.computeScrollRailScreenGeometry(c0.card, { left: 0, top: 0, width: 1280, height: 720 }, camera, {
    screenRect: { left: expLeft, top: expTop, width: expW, height: expH, right: expLeft + expW, bottom: expTop + expH },
  });
  assert.equal(railCtrl.element.style.left, `${expRail.left}px`, 'scroll rail left repaired from stale width after settle');
  assert.equal(railCtrl.element.style.height, `${expRail.height}px`, 'scroll rail height repaired after settle');

  // Subsequent fastCamera move uses the refreshed cache (0 gBCR reads) and stays exact.
  env.resetCounters();
  camera.pan.x = 130;
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  chromeLayer.syncCameraNow();
  assert.equal(env.getTotalGbcrCalls(), 0, 'subsequent fastCamera uses refreshed cache with 0 gBCR reads');
  assert.equal(item.style.top, `${expTop}px`);
  assert.equal(item.style.width, `${expW}px`);

  // A full sync before settle cancels the pending settle timer (0 extra settle passes).
  assert.equal(win.pendingTimerCount(), 1);
  chromeLayer.syncNow();
  assert.equal(win.pendingTimerCount(), 0, 'non-fast syncNow cancels pending camera-settle timer');

  // Disabling or destroying cancels pending settle timer cleanly.
  camera.pan.x = 135;
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  chromeLayer.syncCameraNow();
  assert.equal(win.pendingTimerCount(), 1);
  chromeLayer.setEnabled(false);
  assert.equal(win.pendingTimerCount(), 0, 'setEnabled(false) cancels pending camera-settle timer');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
});

test('2. L8: Dock rect cache invalidates immediately on briefing mode scale, hover/focus return, side-dock shift/var, progressive disclosure, inline style, and Dock child mutations', () => {
  const env = createInstrumentedDom({ viewportWidth: 1280, viewportHeight: 720 });
  const { doc, win, viewport, layer, dock } = env;
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-bottom', cardFullscreen: null, surface: {} };
  layer.style.transform = 'translate(0px, 0px) scale(1)';

  // Place a tall active card (top: 64, height: 560 -> bottom: 624) so aboveY = -12 < topSafeY(56),
  // forcing quickbar to evaluate belowY = 632 (spanning 632..668) against dockRect:
  // - Full-size Dock (left: 468..812, top: 660..708) overlaps centered belowY (668 > 660 - 4) and leaves no side fit
  //   inside card visLeft(460)..visRight(820) -> quickbar falls back to 'pinned-top'!
  // - Briefing-mode scaled Dock (scale: 0.9, top: 676..719) clears belowY (668 <= 676 - 4) -> quickbar places 'below'!
  let dockHoverOrFocus = false;
  dock.matches = (sel) => (sel.includes(':hover') || sel.includes(':focus-within')) && dockHoverOrFocus;
  let currentDockRect = { left: 468, top: 660, width: 344, height: 48, right: 812, bottom: 708 };
  const origDockGbcr = dock.getBoundingClientRect.bind(dock);
  dock.getBoundingClientRect = () => {
    origDockGbcr();
    return { ...currentDockRect };
  };

  const c0 = makeCard(doc, camera, {
    id: 'card-bottom', left: 490, top: 64, width: 300, height: 560, active: true, title: '하단 카드',
  });
  layer.appendChild(c0.card);

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });
  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host,
    state,
    getCamera: () => camera,
  });
  overlays.setFrameCoordinator?.(chromeLayer);
  chromeLayer.setSyncPartner?.(overlays);

  // Settle initial mount + quickbar size measurement.
  win.flushRaf();
  chromeLayer.syncNow();
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(overlays.quickbar.dataset.placement, 'pinned-top', 'full-size Dock blocks below -> quickbar pins to top');

  // Steady-state fastCamera frame: Dock cache hits (0 dock gBCR calls).
  env.resetCounters();
  camera.pan.x = 4;
  layer.style.transform = 'translate(4px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 0, 'steady-state fastCamera hits dockRectCache (0 gBCR)');
  assert.equal(overlays.quickbar.dataset.placement, 'pinned-top');

  // L8a: Enter briefing mode (:root[data-egd-chrome-mode="briefing"]). Dock className & hidden do NOT change!
  env.resetCounters();
  doc.documentElement.setAttribute('data-egd-chrome-mode', 'briefing');
  currentDockRect = { left: 468, top: 676, width: 309.6, height: 43.2, right: 777.6, bottom: 719.2 };
  camera.pan.x = 8;
  layer.style.transform = 'translate(8px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'briefing mode root attr invalidates dockRectCache immediately');
  assert.equal(overlays.quickbar.dataset.placement, 'below', 'quickbar immediately sees shrunk briefing Dock and places below');

  // Steady-state while still in briefing mode -> cache hits again (0 dock gBCR).
  env.resetCounters();
  camera.pan.x = 12;
  layer.style.transform = 'translate(12px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 0, 'steady-state briefing mode reuses updated dockRectCache (0 gBCR)');

  // L8b: Hover/focus Dock during briefing mode -> CSS :not(:hover, :focus-within) stops matching -> scale returns to 1.
  env.resetCounters();
  dockHoverOrFocus = true;
  currentDockRect = { left: 468, top: 660, width: 344, height: 48, right: 812, bottom: 708 };
  camera.pan.x = 16;
  layer.style.transform = 'translate(16px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'briefing mode Dock :hover/:focus-within change invalidates dockRectCache');
  assert.equal(overlays.quickbar.dataset.placement, 'pinned-top', 'quickbar avoids expanded hovered Dock again');

  // Exit briefing mode.
  dockHoverOrFocus = false;
  doc.documentElement.removeAttribute('data-egd-chrome-mode');

  // L8c: Side-dock opens (:root.egd-side-dock-open) shifting Dock left out from under the card, then width CSS var changes.
  env.resetCounters();
  doc.documentElement.classList.add('egd-side-dock-open');
  currentDockRect = { left: 100, top: 660, width: 344, height: 48, right: 444, bottom: 708 };
  camera.pan.x = 20;
  layer.style.transform = 'translate(20px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'root class change (egd-side-dock-open) invalidates dockRectCache');
  assert.equal(overlays.quickbar.dataset.placement, 'below', 'shifted Dock clears card -> quickbar places below');

  env.resetCounters();
  doc.documentElement.style.setProperty('--egd-side-dock-width', '320px');
  currentDockRect = { left: 468, top: 660, width: 344, height: 48, right: 812, bottom: 708 };
  camera.pan.x = 24;
  layer.style.transform = 'translate(24px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'root --egd-side-dock-width change invalidates dockRectCache');
  assert.equal(overlays.quickbar.dataset.placement, 'pinned-top', 'repositioned full-size Dock blocks below -> quickbar pins to top again');

  // L8d: Progressive disclosure root attr & Dock child mutation (reopen chip added / hidden) & Dock inline style.
  env.resetCounters();
  doc.documentElement.setAttribute('data-egd-pd-manipulation', '0');
  camera.pan.x = 28;
  layer.style.transform = 'translate(28px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'progressive disclosure root attr invalidates dockRectCache');

  env.resetCounters();
  const chip = doc.createElement('button');
  chip.className = 'egd-reopen-chip';
  dock.appendChild(chip);
  camera.pan.x = 32;
  layer.style.transform = 'translate(32px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'appending Dock child invalidates dockRectCache');

  env.resetCounters();
  chip.hidden = true;
  camera.pan.x = 36;
  layer.style.transform = 'translate(36px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'hiding Dock child invalidates dockRectCache');

  env.resetCounters();
  dock.style.scale = '0.9';
  camera.pan.x = 40;
  layer.style.transform = 'translate(40px, 0px) scale(1)';
  chromeLayer.syncCameraNow();
  assert.equal(env.getDockGbcrCalls(), 1, 'Dock inline style.scale change invalidates dockRectCache');

  overlays.destroy();
  chromeLayer.destroy();
});

test('3. Headless Gecko proof: real CSS physics transform & focus-stage border (L1) and briefing mode Dock scale: 0.9 (L8)', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-cache-safety-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)}
      + '\\n#egd-dock { transition: none !important; }'
      + '\\n.egd-canvas-card { transition: none !important; box-sizing: content-box; }'
      + '\\n.egd-canvas-card.egd-card-focus-framed { border: 2px solid transparent; }';
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual', 'egd-desk-object-physics');

    const mod = await import(${JSON.stringify(chromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(chromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(scrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; width:0; height:0; transform-origin:0 0; transform:translate(40px, 20px) scale(1);';
    viewport.appendChild(layer);

    const dock = document.createElement('div');
    dock.id = 'egd-dock';
    dock.style.cssText = 'position:fixed; left:468px; bottom:12px; width:344px; height:48px; box-sizing:border-box;';
    document.body.append(viewport, dock);

    const makeRealCard = (id, title, left, top, width, height, extraCls, active) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window egd-chat-card ' + extraCls + (active ? ' egd-entity-active egd-entity-selected' : '');
      card.style.cssText = 'position:absolute; left:' + left + 'px; top:' + top + 'px; width:' + width + 'px; height:' + height + 'px; z-index:' + (active ? 40020 : 40015) + '; background:Canvas;';
      card.innerHTML =
        '<div class="egd-chat-card-head"><div class="egd-chat-card-header" style="height:36px;">' +
          '<span class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></span>' +
          '<span class="egd-chat-card-title">' + title + '</span>' +
        '</div></div>' +
        '<div class="egd-chat-card-body"><div class="egd-codex-messages" style="height:220px; overflow-y:auto;"><div style="height:1200px; min-height:1200px;">긴 내용</div></div></div>';
      layer.appendChild(card);
      return card;
    };

    // Card 1: starts with physics translateY(-3px) + focus-framed border:2px
    const cardA = makeRealCard('card-r6-a', '물리+포커스 카드', 420, 290, 360, 300, 'egd-card-dragging egd-card-focus-framed', true);

    const camera = { pan: { x: 40, y: 20 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-r6-a', cardFullscreen: null, surface: {} };

    let overlays = null;
    let rail = null;
    const chromeLayer = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => mod.isCardChromeLookOn(document),
      initialEnabled: true,
      cameraSettleMs: 60,
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeLayer.host,
      state,
      getCamera: () => camera,
      onRailHostChange: () => { rail?.syncGeometry?.(); rail?.sync?.(); },
      onSyncGeometry: (geom) => { rail?.syncGeometry?.(geom); },
      initialEnabled: true,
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
    // Drain any initial mount rAF/MutationObserver callbacks before starting steady-state measurement.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    // Instrument cardA and dock gBCR calls to measure reads during motion vs settle.
    let cardGbcrCount = 0;
    let dockGbcrCount = 0;
    const origCardGbcr = cardA.getBoundingClientRect.bind(cardA);
    cardA.getBoundingClientRect = () => { cardGbcrCount += 1; return origCardGbcr(); };
    const origDockGbcr = dock.getBoundingClientRect.bind(dock);
    dock.getBoundingClientRect = () => { dockGbcrCount += 1; return origDockGbcr(); };

    const beforeCardR = origCardGbcr();
    const beforeDockR = origDockGbcr();

    // Mutate ONLY :root (no card.style, no card.className, no dock.className, no dock.hidden):
    // 1) Remove physics class -> cardA shifts down by +3px (translateY(-3px) -> none)
    // 2) Add focus-stage class -> cardA border drops to 0 (width/height shrink by 4px)
    // 3) Set briefing chrome mode -> real CSS scales #egd-dock by 0.9 (width shrinks ~10%, top shifts down ~4.8px)
    document.documentElement.classList.remove('egd-desk-object-physics');
    document.documentElement.classList.add('egd-card-focus-stage');
    document.documentElement.setAttribute('data-egd-chrome-mode', 'briefing');

    const afterRootCardR = origCardGbcr();
    const afterRootDockR = origDockGbcr();
    // Drain unrelated root-class observers (e.g. scroll rail's lookObserver) before measuring fastCamera motion.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    // Run 4 fastCamera frames (resetting counters before motion).
    cardGbcrCount = 0;
    dockGbcrCount = 0;
    const motionPoses = [
      { x: 10, y: 12, z: 1.0 },
      { x: 20, y: 24, z: 1.0 },
      { x: 30, y: 36, z: 1.2 },
      { x: 40, y: 40, z: 1.2 },
    ];
    for (const p of motionPoses) {
      await new Promise((resolve) => requestAnimationFrame(() => {
        camera.pan.x = p.x;
        camera.pan.y = p.y;
        camera.zoom = p.z;
        state.zoom = p.z;
        layer.style.transform = 'translate(' + p.x + 'px, ' + p.y + 'px) scale(' + p.z + ')';
        chromeLayer.syncCameraNow();
        resolve();
      }));
    }
    const duringMotionCardGbcr = cardGbcrCount;
    const duringMotionDockGbcr = dockGbcrCount;

    // Wait for camera settle safety net (60ms + rAFs).
    await new Promise((r) => setTimeout(r, 140));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const afterSettleCardGbcr = cardGbcrCount - duringMotionCardGbcr;
    const afterSettleDockGbcr = dockGbcrCount - duringMotionDockGbcr;

    const vpR = viewport.getBoundingClientRect();
    const liveCardR = origCardGbcr();
    const liveDockR = origDockGbcr();
    const itemBarR = chromeLayer.getItemForCard('card-r6-a').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const ringR = overlays.getRingForCard('card-r6-a').getBoundingClientRect();
    const railR = rail.element.getBoundingClientRect();
    const qbR = overlays.quickbar.getBoundingClientRect();
    const relCard = {
      left: liveCardR.left - vpR.left,
      top: liveCardR.top - vpR.top,
      right: liveCardR.right - vpR.left,
      bottom: liveCardR.bottom - vpR.top,
      width: liveCardR.width,
      height: liveCardR.height,
    };
    const relDock = {
      left: liveDockR.left - vpR.left,
      top: liveDockR.top - vpR.top,
      right: liveDockR.right - vpR.left,
      bottom: liveDockR.bottom - vpR.top,
      width: liveDockR.width,
      height: liveDockR.height,
    };
    const expRail = overlaysMod.computeScrollRailScreenGeometry(cardA, vpR, camera, { screenRect: relCard });
    const expQb = overlaysMod.computeQuickbarPlacement(relCard, {
      viewportWidth: vpR.width,
      viewportHeight: vpR.height,
      hasChromeBar: true,
      barWidth: qbR.width,
      barHeight: qbR.height,
      dockRect: relDock,
    });

    const out = {
      cssCardTopShift: afterRootCardR.top - beforeCardR.top,
      cssCardWidthShift: afterRootCardR.width - beforeCardR.width,
      cssDockWidthRatio: afterRootDockR.width / beforeDockR.width,
      duringMotionCardGbcr,
      duringMotionDockGbcr,
      afterSettleCardGbcr,
      afterSettleDockGbcr,
      barBottomErr: Math.abs(itemBarR.bottom - liveCardR.top),
      barWidthErr: Math.abs(itemBarR.width - liveCardR.width),
      ringErr: Math.max(
        Math.abs(ringR.left - liveCardR.left),
        Math.abs(ringR.top - liveCardR.top),
        Math.abs(ringR.width - liveCardR.width),
        Math.abs(ringR.height - liveCardR.height),
      ),
      railErr: Math.max(
        Math.abs((railR.left - vpR.left) - expRail.left),
        Math.abs((railR.top - vpR.top) - expRail.top),
        Math.abs(railR.height - expRail.height),
      ),
      qbErr: Math.max(
        Math.abs((qbR.left - vpR.left) - expQb.left),
        Math.abs((qbR.top - vpR.top) - expQb.top),
      ),
    };

    rail.dispose();
    overlays.destroy();
    chromeLayer.destroy();
    return out;
  })()`);

  // Confirm real Gecko CSS actually produced the expected shifts!
  assert.ok(Math.abs(result.cssCardTopShift - 3) <= 0.25, `real CSS physics top shift expected ~3px, got ${result.cssCardTopShift}`);
  assert.ok(Math.abs(result.cssCardWidthShift + 4) <= 0.25, `real CSS focus-stage width shift expected ~-4px, got ${result.cssCardWidthShift}`);
  assert.ok(Math.abs(result.cssDockWidthRatio - 0.9) <= 0.02, `real CSS briefing Dock scale expected ~0.9, got ${result.cssDockWidthRatio}`);

  // Budget checks:
  assert.equal(result.duringMotionCardGbcr, 0, '0 card gBCR reads during fastCamera motion');
  assert.equal(result.duringMotionDockGbcr, 1, 'L8: exactly 1 Dock gBCR read on briefing mode transition, 0 on remaining 3 frames');
  assert.equal(result.afterSettleCardGbcr, 1, 'L1: exactly 1 card gBCR read after camera stops');
  assert.ok(result.afterSettleDockGbcr <= 1, `at most 1 Dock gBCR read on settle, got ${result.afterSettleDockGbcr}`);

  // Accuracy checks after settle:
  assert.ok(result.barBottomErr <= 0.2, `barBottomErr=${result.barBottomErr}`);
  assert.ok(result.barWidthErr <= 0.2, `barWidthErr=${result.barWidthErr}`);
  assert.ok(result.ringErr <= 0.2, `ringErr=${result.ringErr}`);
  assert.ok(result.railErr <= 1.0, `railErr=${result.railErr}`);
  assert.ok(result.qbErr <= 1.0, `qbErr=${result.qbErr}`);
});
