// 임시 이름: Lane PERF regression tests for Layer 2 screen-coordinate sync coalescing,
// read/write separation (zero inter-layer layout thrashing), camera-only metadata skip,
// and observer/rAF/listener cleanup across EGDeskCardChromeLayer, EGDeskCardChromeOverlays,
// EGDeskCardScrollRail, and EGDeskScreenLabels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as ScreenLabels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function createInstrumentedDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();
  const rafQueue = new Map();
  const activeObservers = new Set();
  const cancelledRafs = [];
  const clearedTimeouts = [];
  let nextRaf = 1;
  let nextTimer = 1;
  let layoutDirty = false;
  let forcedLayouts = 0;
  let viewportGbcrCalls = 0;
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
    insertBefore(child, ref) {
      markWrite();
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx < 0) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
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
      if (this.classList.contains('egd-canvas-card') && this.id) {
        cardGbcrCalls.set(this.id, (cardGbcrCalls.get(this.id) || 0) + 1);
      }
      const l = parseFloat(this._styleStore.left) || 0;
      const t = parseFloat(this._styleStore.top) || 0;
      const w = parseFloat(this._styleStore.width) || this.clientWidth || 100;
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
    viewportGbcrCalls += 1;
    return { left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight };
  };
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    MutationObserver: FakeMutationObserver,
    getComputedStyle: () => { markRead(); return { overflowY: 'auto', display: 'block', visibility: 'visible' }; },
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      cancelledRafs.push(id);
      rafQueue.delete(id);
    },
    setTimeout(fn) { return nextTimer++; },
    clearTimeout(id) { clearedTimeouts.push(id); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    listenerCount(type) { return winListeners.get(type)?.size || 0; },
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
    viewportGbcrCalls = 0;
    cardGbcrCalls.clear();
    cardQueryCalls.clear();
  };

  return {
    doc, win, viewport, layer, activeObservers, cancelledRafs, clearedTimeouts,
    resetCounters,
    getForcedLayouts: () => forcedLayouts,
    getViewportGbcrCalls: () => viewportGbcrCalls,
    getCardGbcrCalls: (id) => cardGbcrCalls.get(id) || 0,
    getCardQueryCalls: (id) => cardQueryCalls.get(id) || 0,
    markWrite,
  };
}

function makeCard(doc, { id, left, top, width = 360, height = 300, active = false, title = '메모' }) {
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
  body.scrollHeight = 1200;
  body.clientHeight = 220;
  body.clientWidth = 340;

  card.append(header, body);
  card._deskWindowShell = { resizeHits: [] };
  return { card, header, titleEl };
}

test('1. Coordinated Layer 2 sync coalesces into 1 rAF with <= 1 forced layout and zero redundant card/viewport reads', async () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer } = env;
  const camera = { pan: { x: 20, y: 40 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null, surface: {} };

  const cards = [];
  for (let i = 0; i < 12; i++) {
    const c = makeCard(doc, { id: `card-${i}`, left: 40 + (i % 4) * 380, top: 60 + Math.floor(i / 4) * 340, active: i === 0, title: `메모 #${i}` });
    c.card.getBoundingClientRect = () => {
      env.resetCounters; // keep ref
      const l = camera.pan.x + (40 + (i % 4) * 380) * camera.zoom;
      const t = camera.pan.y + (60 + Math.floor(i / 4) * 340) * camera.zoom;
      const w = 360 * camera.zoom;
      const h = 300 * camera.zoom;
      // Trigger instrumented prototype read path
      Object.getPrototypeOf(c.card).getBoundingClientRect.call(c.card);
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    };
    layer.appendChild(c.card);
    cards.push(c);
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

  // Initial mount flush
  win.flushRaf();
  await railCtrl.syncImmediate();
  assert.equal(chromeLayer.getEntryCount(), 12);
  assert.equal(overlays.getRingCount(), 1);
  assert.equal(railCtrl.element.dataset.visible, '1');

  // Simulate a camera pan frame: transform write -> coordinated scheduleCameraSync + scheduleSync
  env.resetCounters();
  camera.pan.x = 85;
  camera.pan.y = 70;
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  (chromeLayer.scheduleCameraSync || chromeLayer.scheduleSync)();
  overlays.scheduleSync();

  assert.equal(win.pendingRafCount(), 1, 'CardChromeLayer and CardChromeOverlays must coalesce into a single rAF');

  win.flushRaf();

  assert.equal(env.getForcedLayouts(), 1, 'single read-then-write pass must incur at most 1 forced layout across all 3 layers (no inter-layer thrashing)');
  assert.equal(env.getViewportGbcrCalls(), 1, 'viewport.getBoundingClientRect() must be read once and shared');
  assert.equal(env.getCardGbcrCalls('card-0'), 1, 'active card getBoundingClientRect() must be read once and shared by chrome, ring, quickbar, and scroll rail');

  // Verify screen positions updated accurately
  assert.equal(chromeLayer.getItemForCard('card-0').style.left, `${85 + 40}px`);
  assert.equal(overlays.getRingForCard('card-0').style.left, `${85 + 40}px`);
  assert.equal(railCtrl.element.style.left, `${85 + 40 + 360 + 8}px`);

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
});

test('2. Camera-only pan/zoom skips clean header metadata querySelector scans, but updates immediately on header mutation', () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null };

  const c0 = makeCard(doc, { id: 'card-0', left: 100, top: 100, active: true, title: '초기 제목' });
  layer.appendChild(c0.card);

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });
  win.flushRaf();
  assert.equal(chromeLayer.getItemForCard('card-0').querySelector('.egd-card-chrome-title').textContent, '초기 제목');

  // Pure camera pan frame: zero card.querySelector() calls expected
  env.resetCounters();
  camera.pan.x = 60;
  (chromeLayer.scheduleCameraSync || chromeLayer.scheduleSync)();
  win.flushRaf();
  assert.equal(env.getCardQueryCalls('card-0'), 0, 'pure camera pan must not re-run header/button querySelector on clean cards');

  // Header mutation via card's MutationObserver immediately marks card dirty and updates title
  c0.titleEl.textContent = '바뀐 제목';
  for (const obs of activeObservers) {
    if (obs._targets.some(t => t.target === c0.card || t.target === c0.header)) {
      obs.trigger([{ type: 'characterData', target: c0.titleEl }]);
    }
  }
  win.flushRaf();
  assert.equal(chromeLayer.getItemForCard('card-0').querySelector('.egd-card-chrome-title').textContent, '바뀐 제목');

  chromeLayer.destroy();
});

test('3. Observer, listener, and rAF teardown: disabled layers leave 0 active observers, rail.dispose cancels pending rAF, gadget HUD releases on detached slot', () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers, cancelledRafs } = env;
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null, surface: {} };
  const c0 = makeCard(doc, { id: 'card-0', left: 80, top: 80, active: true });
  layer.appendChild(c0.card);

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
  });
  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host, state,
  });
  win.flushRaf();
  assert.ok(activeObservers.size >= 4, 'observers active while enabled');

  // Disabling both layers must disconnect all observers (including layerObservers)
  overlays.setEnabled(false);
  chromeLayer.setEnabled(false);
  assert.equal(activeObservers.size, 0, 'disabling Layer 2 controllers must leave 0 active MutationObservers');

  // Re-enabling reconnects observers cleanly
  chromeLayer.setEnabled(true);
  overlays.setEnabled(true);
  win.flushRaf();
  assert.ok(activeObservers.size >= 4, 're-enabling reconnects observers');

  overlays.destroy();
  chromeLayer.destroy();
  assert.equal(activeObservers.size, 0, 'destroy() leaves 0 active MutationObservers');

  // ScrollRail dispose cancels pending rAF
  const railCtrl = createDeskCardScrollRailController({
    document: doc, window: win, layer, state,
  });
  railCtrl.sync();
  assert.equal(win.pendingRafCount(), 1);
  railCtrl.dispose();
  assert.equal(win.pendingRafCount(), 0, 'rail.dispose() must cancel pending rAF');
  assert.ok(cancelledRafs.length >= 1);

  // EGDeskScreenLabels resourceGadgetHud releases observers & resize listener when slot is detached
  doc.documentElement.setAttribute(ScreenLabels.SCREEN_LABELS_CHROME_ATTR, '1');
  const toolbar = doc.createElement('div');
  doc.documentElement.appendChild(toolbar);
  const gadget = doc.createElement('div');
  gadget.offsetWidth = 120;
  gadget.offsetHeight = 30;
  doc.documentElement.appendChild(gadget);

  const hud = ScreenLabels.createResourceGadgetHud({
    document: doc, window: win,
    getLayer: () => layer,
    getZoom: () => 1,
    getHostParent: () => doc.documentElement,
    MutationObserverCtor: win.MutationObserver,
  });
  assert.equal(hud.sync({ gadget, toolbar }), true);
  assert.equal(activeObservers.size, 1, 'gadget HUD observes layer while holding');
  assert.equal(win.listenerCount('resize'), 1, 'gadget HUD listens to resize while holding');

  // Detach toolbar (simulating focused browser card closed out from under HUD) and trigger scheduled place()
  toolbar.remove();
  hud.schedule();
  win.flushRaf();
  assert.equal(activeObservers.size, 0, 'detached slot must auto-release MutationObserver');
  assert.equal(win.listenerCount('resize'), 0, 'detached slot must auto-remove window resize listener');
  hud.destroy();
});

test('4. Surface wiring uses coordinated Layer 2 sync and tears down screenLabelsUnwatch, resourceGadgetHud, and cardScrollRail', () => {
  assert.match(surfaceJs, /state\.cardChromeOverlays\.setFrameCoordinator\?\.\(state\.cardChromeLayer\)/);
  assert.match(surfaceJs, /state\.cardChromeLayer\.setSyncPartner\?\.\(state\.cardChromeOverlays\)/);
  assert.match(surfaceJs, /screenLabelsUnwatch\s*=\s*screenLabelsMod\(\)\?\.watchChromeLayerAttr\?\.\(document, \(\) => \{ apply\(\); syncViewportAgendaRail\(\); \}\);/);
  const teardownIdx = surfaceJs.indexOf('function teardownWave34Runtimes()');
  assert.ok(teardownIdx > 0);
  const teardownBody = surfaceJs.slice(teardownIdx, surfaceJs.indexOf('\n  }\n', teardownIdx)); // the whole function and nothing after it
  assert.match(teardownBody, /state\.cardScrollRail\?\.dispose\?\.\(\)/);
  assert.match(teardownBody, /screenLabelsUnwatch\(\)/);
  assert.match(teardownBody, /resourceGadgetHud\.destroy\?\.\(\)/);
});

test('5. P1F-d occlusion computes in Phase 1 READ reusing card rects (1 gBCR per card, <= 1 forced layout) and writes clip-path in Phase 2', () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer } = env;
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'front-card', cardFullscreen: null };

  const back = makeCard(doc, { id: 'back-card', left: 100, top: 100, width: 360, height: 300, active: false, title: '뒤 카드' });
  back.card.style.zIndex = '40010';
  const front = makeCard(doc, { id: 'front-card', left: 180, top: 50, width: 360, height: 300, active: true, title: '앞 카드' });
  front.card.style.zIndex = '40020';
  layer.append(back.card, front.card);

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });
  win.flushRaf();

  env.resetCounters();
  layer.style.transform = 'translate(10px, 10px) scale(1)';
  chromeLayer.scheduleCameraSync();
  win.flushRaf();

  assert.equal(env.getForcedLayouts(), 1, 'occlusion read + clip-path write must stay within 1 forced layout');
  assert.equal(env.getCardGbcrCalls('back-card'), 1, 'back-card getBoundingClientRect() must be read once and reused for occlusion');
  assert.equal(env.getCardGbcrCalls('front-card'), 1, 'front-card getBoundingClientRect() must be read once and reused for occlusion');
  const backItem = chromeLayer.getItemForCard('back-card');
  assert.equal(backItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', 'back card chrome is clipped by front card');
  assert.match(backItem.style.clipPath, /^polygon\(evenodd,/);

  chromeLayer.destroy();
});

test('6. R4-L6: coordinated overlays scopes its #egd-canvas-layer observer to connect-mode attributes only (no duplicate style/childList observer)', () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer, activeObservers } = env;
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null, surface: {} };
  const c0 = makeCard(doc, { id: 'card-0', left: 100, top: 100, active: true });
  layer.appendChild(c0.card);

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });
  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host, state,
    getCamera: () => camera,
  });

  const layerTargetOpts = () => [...activeObservers]
    .flatMap(obs => obs._targets.filter(t => t.target === layer).map(t => ({ obs, opts: t.opts })));

  // Standalone before coordination: both controllers observe childList + style on layer.
  const beforeOpts = layerTargetOpts();
  assert.equal(beforeOpts.filter(x => x.opts.childList).length, 2, 'standalone overlays observes childList before coordination');
  assert.equal(beforeOpts.filter(x => x.opts.attributeFilter?.includes('style')).length, 2, 'standalone overlays observes style before coordination');

  // Once coordinated with chromeLayer, only chromeLayer watches childList & style on layer;
  // overlays watches only its own connect-mode attributes.
  overlays.setFrameCoordinator(chromeLayer);
  chromeLayer.setSyncPartner(overlays);
  win.flushRaf();
  assert.equal(overlays.quickbar.hidden, false);

  const coordOpts = layerTargetOpts();
  assert.equal(coordOpts.filter(x => x.opts.childList).length, 1, 'only 1 observer watches layer childList when coordinated');
  assert.equal(coordOpts.filter(x => x.opts.attributeFilter?.includes('style')).length, 1, 'only 1 observer watches layer style when coordinated');
  const overlaysLayerObs = coordOpts.find(x => x.opts.attributeFilter?.includes('data-desk-connect-mode'));
  assert.ok(overlaysLayerObs, 'overlays still observes connect-mode attributes');
  assert.deepEqual(overlaysLayerObs.opts, { attributes: true, attributeFilter: ['data-desk-connect-mode', 'data-desk-connecting'] });

  // Behavior equivalence: connect-mode mutation still hides and restores quickbar.
  layer.setAttribute('data-desk-connect-mode', 'true');
  overlaysLayerObs.obs.trigger([{ type: 'attributes', attributeName: 'data-desk-connect-mode', target: layer }]);
  win.flushRaf();
  assert.equal(overlays.quickbar.hidden, true, 'connect-mode attribute hides quickbar while coordinated');
  layer.removeAttribute('data-desk-connect-mode');
  overlaysLayerObs.obs.trigger([{ type: 'attributes', attributeName: 'data-desk-connect-mode', target: layer }]);
  win.flushRaf();
  assert.equal(overlays.quickbar.hidden, false, 'clearing connect-mode restores quickbar');

  // Detaching coordinator restores standalone observation on layer.
  overlays.setFrameCoordinator(null);
  const detachedOpts = layerTargetOpts();
  assert.equal(detachedOpts.filter(x => x.opts.childList).length, 2, 'detaching coordinator restores standalone childList observation');
  assert.equal(detachedOpts.filter(x => x.opts.attributeFilter?.includes('style')).length, 2, 'detaching coordinator restores standalone style observation');

  overlays.destroy();
  chromeLayer.destroy();
  assert.equal(activeObservers.size, 0, 'destroy leaves 0 active observers');
});

test('7. R4-L7: Phase 2 onSyncGeometry(null or mismatched cardId) defers rail sync to next rAF with 0 forced reflow, while standalone syncGeometry() stays synchronous', async () => {
  const env = createInstrumentedDom();
  const { doc, win, viewport, layer } = env;
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-0', cardFullscreen: null, surface: {} };

  const c0 = makeCard(doc, { id: 'card-0', left: 60, top: 80, active: true, title: '카드 0' });
  const c1 = makeCard(doc, { id: 'card-1', left: 500, top: 80, active: false, title: '카드 1' });
  layer.append(c0.card, c1.card);

  let overlays = null;
  let computeChromeGeomCalls = 0;
  const railCtrl = createDeskCardScrollRailController({
    document: doc, window: win, layer, state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => {
      computeChromeGeomCalls += 1;
      return overlays?.computeRailGeometry?.(card) || null;
    },
  });
  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
  });
  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win, document: doc, viewport, layer,
    chromeLayerHost: chromeLayer.host, state,
    getCamera: () => camera,
    onRailHostChange: () => { railCtrl.syncGeometry(); },
    onSyncGeometry: (precomputed) => { railCtrl.syncGeometry(precomputed); },
  });
  overlays.setFrameCoordinator(chromeLayer);
  chromeLayer.setSyncPartner(overlays);

  win.flushRaf();
  await railCtrl.syncImmediate();
  assert.equal(railCtrl.element.dataset.visible, '1');
  assert.equal(railCtrl.element.dataset.cardId, 'card-0');

  // Case A: Phase 2 passes precomputed geometry for card-1 while railCtrl is still bound to card-0.
  c0.card.classList.remove('egd-entity-active', 'egd-entity-selected');
  c1.card.classList.add('egd-entity-active', 'egd-entity-selected');
  state.activeEntityId = 'card-1';
  env.resetCounters();
  computeChromeGeomCalls = 0;
  layer.style.transform = 'translate(10px, 0px) scale(1)';
  chromeLayer.scheduleSync();
  win.flushRaf();

  assert.equal(computeChromeGeomCalls, 0, 'mismatched Phase 2 railGeometry must not call computeChromeGeometry synchronously');
  assert.equal(env.getViewportGbcrCalls(), 1, 'viewport.getBoundingClientRect() read only once in Phase 1 (zero Phase 2 reflow)');
  assert.equal(env.getForcedLayouts(), 1, 'no write-then-read forced layout in Phase 2');
  assert.equal(win.pendingRafCount(), 1, 'rail defers reconciliation to next rAF');

  // Flushing deferred rAF binds rail to card-1 cleanly.
  win.flushRaf();
  await Promise.resolve();
  assert.equal(railCtrl.element.dataset.cardId, 'card-1');
  assert.equal(railCtrl.element.dataset.visible, '1');

  // Case B: Phase 2 passes explicit null (e.g. active card cleared before railCtrl.sync() runs, so Phase 1 railGeometry is null).
  c1.card.classList.remove('egd-entity-active', 'egd-entity-selected');
  state.activeEntityId = null;
  env.resetCounters();
  computeChromeGeomCalls = 0;
  layer.style.transform = 'translate(20px, 0px) scale(1)';
  chromeLayer.scheduleSync();
  win.flushRaf();

  assert.equal(computeChromeGeomCalls, 0, 'null Phase 2 railGeometry must not call computeChromeGeometry synchronously');
  assert.equal(env.getViewportGbcrCalls(), 1, 'zero extra viewport read in Phase 2 when railGeometry is null');
  assert.equal(env.getForcedLayouts(), 1, 'zero write-then-read forced layout when railGeometry is null');
  assert.equal(win.pendingRafCount(), 1, 'rail schedules deferred sync when Phase 2 railGeometry is null');
  win.flushRaf();
  await Promise.resolve();
  assert.equal(railCtrl.element.dataset.visible, '0', 'deferred rail sync hides rail once active card is cleared');

  // Case C: Standalone 0-arg railCtrl.syncGeometry() still computes synchronously.
  c1.card.classList.add('egd-entity-active', 'egd-entity-selected');
  state.activeEntityId = 'card-1';
  await railCtrl.syncImmediate();
  computeChromeGeomCalls = 0;
  railCtrl.syncGeometry();
  assert.equal(computeChromeGeomCalls, 1, 'standalone syncGeometry() with no precomputed slot still runs computeChromeGeometry synchronously');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();
});
