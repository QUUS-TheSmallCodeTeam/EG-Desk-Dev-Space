// 임시 이름 (Lane QBARN2, 2026-12-15): P7 reaudit N-2 option
// (EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR, capability quickbarHideWhenChromeBar, default off).
// Verifies:
//   1. Flag registration (strictly === 'on', default off), BRIDGE_COMPOSITION registration,
//      uc.js wiring, untouched existing Option B flag & frozen boundaries.
//   2. Pure helpers: isQuickbarHideWhenChromeBarCapEnabled, resolveQuickbarChromeBarDensity,
//      shouldHideQuickbarForChromeBar across all density/semantic/height boundaries.
//   3. Three-way behavior (OFF vs Option B vs Option N-2) across 0.25x / 0.4x / 1x / 2x:
//      - OFF: byte-identical to HEAD EGDeskCardChromeOverlays.sys.mjs.
//      - Option B: unchanged (visible < 1x, hidden >= 1x).
//      - Option N-2: hidden when chrome bar is full or compact (including 0.4x),
//        visible for outline / marker / narrow / tight / chromeless cards,
//        while rings & scroll rail remain intact (negative control) and runtime toggle / round-trip work.
//   4. Coordinated EGDeskCardChromeLayer + EGDeskCardChromeOverlays + N3OPT-D interaction (decision 39-3).
//   5. Headless Gecko layout/computed-style proof for OFF vs Option B vs Option N-2 across 0.25x / 0.4x / 1x / 2x + narrow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const overlaysSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createMockDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();

  class MockNode {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
      };
      this.hidden = false;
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
      const self = this;
      this.classList = {
        add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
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
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return this._offsetWidth || parseFloat(this.style.width) || this.clientWidth || 0; }
    set offsetWidth(v) { this._offsetWidth = v; }
    get offsetHeight() { return this._offsetHeight || parseFloat(this.style.height) || this.clientHeight || 0; }
    set offsetHeight(v) { this._offsetHeight = v; }
    setAttribute(k, v) {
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
      if (k === 'class') return this.className;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    append(...kids) { for (const k of kids) this.appendChild(k); }
    removeChild(child) {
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
      if (s.includes(' ')) {
        const parts = s.split(/\s+/);
        if (!this.matchesSimple(parts[parts.length - 1])) return false;
        let cur = this.parentNode;
        for (let i = parts.length - 2; i >= 0; i -= 1) {
          while (cur && !cur.matchesSimple(parts[i])) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      }
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.id === s.slice(1);
      const attr = s.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
      if (attr) {
        const val = this.getAttribute(attr[1]);
        return attr[2] === undefined ? val !== null : val === attr[2];
      }
      return this.localName === s.toLowerCase();
    }
    closest(sel) {
      const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
      let cur = this;
      while (cur) {
        if (parts.some(p => cur.matchesSimple(p))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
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
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type, init = {}) {
      const ev = {
        type,
        button: 0,
        target: this,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...init,
      };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      return ev;
    }
    getBoundingClientRect() {
      const l = parseFloat(this.style.left) || 0;
      const t = parseFloat(this.style.top) || 0;
      const w = parseFloat(this.style.width) || this.clientWidth || 0;
      const h = parseFloat(this.style.height) || this.clientHeight || 0;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    }
  }

  const doc = {
    documentElement: new MockNode('html'),
    createElement: (tag) => new MockNode(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  doc.documentElement.classList.add('egd-design-virtual');
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  const chromeLayer = doc.createElement('div');
  chromeLayer.id = 'egd-card-chrome-layer';
  viewport.append(layer, chromeLayer);
  doc.documentElement.appendChild(viewport);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
  };
  return { doc, win, viewport, layer, chromeLayer };
}

function makeCard(doc, camera, {
  id,
  cls = 'egd-canvas-card egd-chat-card',
  left = 120,
  top = 120,
  width = 472,
  height = 520,
  zIndex = 40010,
  withHeader = true,
  withScroller = false,
} = {}) {
  const card = doc.createElement('section');
  card.id = id;
  card.className = cls;
  Object.assign(card.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, zIndex: String(zIndex) });
  card.offsetWidth = width;
  card.offsetHeight = height;
  card.getBoundingClientRect = () => {
    const l = camera.pan.x + left * camera.zoom;
    const t = camera.pan.y + top * camera.zoom;
    const w = width * camera.zoom;
    const h = height * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };
  if (withHeader) {
    const h = doc.createElement('div');
    h.className = cls.includes('egd-chat-card') ? 'egd-chat-card-header' : 'egd-card-header';
    const closeDot = doc.createElement('button');
    closeDot.className = 'egd-card-dot egd-card-dot-close';
    const maxDot = doc.createElement('button');
    maxDot.className = 'egd-card-dot egd-card-dot-max';
    h.append(closeDot, maxDot);
    card.appendChild(h);
  }
  if (withScroller) {
    const scroller = doc.createElement('div');
    scroller.className = 'egd-codex-messages';
    scroller.scrollHeight = 1600;
    scroller.clientHeight = 360;
    scroller.clientWidth = 440;
    card.appendChild(scroller);
  }
  return card;
}

test('1. Flag registration (default off), BRIDGE_COMPOSITION, uc.js wiring, and untouched boundaries', () => {
  const n2Line = `...(process.env.EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR === 'on' ? { quickbarHideWhenChromeBar: true } : {}),`;
  const optBLine = `...(process.env.EGDESK_QUICKBAR_HIDE_AT_1X === 'on' ? { quickbarHideAtZoomOne: true } : {}),`;
  assert.ok(bridgeSrc.includes(optBLine), 'existing Option B bridge capability spread remains untouched');
  assert.ok(bridgeSrc.includes(n2Line), 'N-2 bridge capability spread must gate quickbarHideWhenChromeBar on === "on"');

  const spread = (env) => new Function('process', `return { ${n2Line.replace(/,$/, '')} };`)({ env });
  assert.deepEqual(spread({}), {}, 'unset omits N-2 capability');
  for (const v of ['', 'off', '0', 'false', 'no', 'disabled', '1', 'true', 'ON', 'yes', 'n2']) {
    assert.deepEqual(spread({ EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR: v }), {}, `EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR=${JSON.stringify(v)} stays off`);
  }
  assert.deepEqual(
    spread({ EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR: 'on' }),
    { quickbarHideWhenChromeBar: true },
    'only === "on" enables N-2 capability',
  );

  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR'),
    'BRIDGE_COMPOSITION.notReproduced.flags must register EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR',
  );
  assert.equal(
    BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR').length,
    1,
    'EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR registered exactly once',
  );

  assert.match(surfaceJs, /quickbarHideWhenChromeBarCapEnabled/);
  assert.match(surfaceJs, /setHideQuickbarWhenChromeBar/);
  assert.match(surfaceJs, /initialHideQuickbarWhenChromeBar/);
  assert.doesNotMatch(overlaysSrc, /^\s*import\s+/m, 'EGDeskCardChromeOverlays.sys.mjs keeps zero static imports');
  assert.doesNotMatch(overlaysSrc, /chromeBarDensities/, 'EGDeskCardChromeOverlays.sys.mjs removes dead shared.chromeBarDensities read (0 write sites)');

  // Frozen files & ChromeLayer / CSS untouched in working tree
  for (const rel of [
    'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/resources/EGDeskCardChromeLayer.sys.mjs',
  ]) {
    const diff = execFileSync('git', ['diff', '--', rel], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(diff, '', `${rel} must remain byte-for-byte untouched`);
  }
});

test('2. Pure helpers: capability predicate, density thresholds, and N-2 hide matrix', () => {
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_HIDE_WHEN_CHROME_BAR_FLAG, 'EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR');
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_HIDE_WHEN_CHROME_BAR_CAPABILITY, 'quickbarHideWhenChromeBar');
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_NARROW_WIDTH_PX, CardChromeLayer.CARD_CHROME_NARROW_WIDTH_PX);
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_TIGHT_WIDTH_PX, CardChromeLayer.CARD_CHROME_TIGHT_WIDTH_PX);
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_COMPACT_WIDTH_PX, CardChromeLayer.CARD_CHROME_COMPACT_WIDTH_PX);

  for (const bs of [
    undefined,
    null,
    {},
    { capabilities: {} },
    { capabilities: { quickbarHideWhenChromeBar: false } },
    { capabilities: { quickbarHideWhenChromeBar: 'on' } },
    { capabilities: { quickbarHideWhenChromeBar: 1 } },
  ]) {
    assert.equal(ChromeOverlays.isQuickbarHideWhenChromeBarCapEnabled(bs), false);
  }
  assert.equal(ChromeOverlays.isQuickbarHideWhenChromeBarCapEnabled({ capabilities: { quickbarHideWhenChromeBar: true } }), true);

  // Width density table matches EGDeskCardChromeLayer.computeChromeLayoutState
  for (const [w, expected] of [
    [0, 'narrow'],
    [80, 'narrow'],
    [119.9, 'narrow'],
    [120, 'tight'],
    [149.9, 'tight'],
    [150, 'compact'],
    [188.8, 'compact'],
    [259.9, 'compact'],
    [260, 'full'],
    [472, 'full'],
    [944, 'full'],
  ]) {
    assert.equal(
      ChromeOverlays.resolveQuickbarChromeBarDensity({ width: w, height: 200 }),
      expected,
      `width=${w} -> ${expected}`,
    );
  }

  // Flag OFF never hides regardless of chrome bar / density
  for (const w of [100, 140, 188.8, 472, 944]) {
    assert.equal(
      ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: false, hasChromeBar: true, screenRect: { width: w, height: 200 } }),
      false,
      `OFF width=${w} stays visible`,
    );
  }

  // Flag ON + no visible chrome bar (outline, marker, chromeless) -> stays visible even if wide
  for (const w of [100, 188.8, 472, 944]) {
    assert.equal(
      ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: false, screenRect: { width: w, height: 200 } }),
      false,
      `ON hasChromeBar=false width=${w} stays visible`,
    );
  }

  // Flag ON + visible chrome bar -> hidden only for full & compact, visible for narrow & tight
  assert.equal(ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 118, height: 130 } }), false, 'narrow -> visible');
  assert.equal(ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 140, height: 180 } }), false, 'tight -> visible');
  assert.equal(ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 150, height: 180 } }), true, 'compact lower edge (150px) -> hidden');
  assert.equal(ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 188.8, height: 208 } }), true, 'compact 0.4x chat (188.8px) -> hidden');
  assert.equal(ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 260, height: 300 } }), true, 'full lower edge (260px) -> hidden');
  assert.equal(ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 472, height: 520 } }), true, 'full 1x -> hidden');

  // Low-zoom hybrid 6px grip rail has no action buttons -> visible; 24px compact bar has buttons -> hidden
  assert.equal(
    ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 188.8, height: 208 }, barHeight: 6 }),
    false,
    '6px grip rail -> visible',
  );
  assert.equal(
    ChromeOverlays.shouldHideQuickbarForChromeBar({ enabled: true, hasChromeBar: true, screenRect: { width: 188.8, height: 208 }, barHeight: 24 }),
    true,
    '24px compact bar -> hidden',
  );
});

test('3. Three-way behavior (OFF vs Option B vs Option N-2) across 0.25x / 0.4x / 1x / 2x, plus outline/marker/narrow/chromeless & negative controls', async () => {
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 100, y: 120 }, zoom: 0.4 };
  const state = { activeEntityId: 'card-chat', zoom: 0.4, pan: camera.pan, cardFullscreen: null, surface: {} };

  const chatCard = makeCard(doc, camera, {
    id: 'card-chat',
    cls: 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected',
    left: 120,
    top: 120,
    width: 472,
    height: 520,
    zIndex: 40010,
    withHeader: true,
    withScroller: true,
  });
  const browserCard = makeCard(doc, camera, {
    id: 'card-browser',
    cls: 'egd-canvas-card egd-browser-card egd-entity-selected',
    left: 640,
    top: 120,
    width: 500,
    height: 520,
    zIndex: 40009,
    withHeader: true,
  });
  const narrowCard = makeCard(doc, camera, {
    id: 'card-narrow',
    cls: 'egd-canvas-card egd-memo-card',
    left: 120,
    top: 680,
    width: 260, // at 0.4x -> 104px (< 120px narrow)
    height: 220,
    zIndex: 40008,
    withHeader: true,
  });
  const chromelessCard = makeCard(doc, camera, {
    id: 'card-chromeless',
    cls: 'egd-canvas-card egd-widget-chromeless',
    left: 420,
    top: 160,
    width: 400,
    height: 260,
    zIndex: 40007,
    withHeader: false,
  });
  chromelessCard.dataset.chromeless = 'true';
  layer.append(chatCard, browserCard, narrowCard, chromelessCard);

  const actionLog = [];
  let overlays = null;
  const railCtrl = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    isCanvasWheelInProgress: () => false,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
  });
  overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
    enterFocusView: (c) => actionLog.push(`focus:${c.id}`),
    pinToSideDock: (c) => actionLog.push(`side-dock:${c.id}`),
    closeCard: (c) => actionLog.push(`close:${c.id}`),
    onRailHostChange: () => { railCtrl.syncGeometry(); },
    onSyncGeometry: () => { railCtrl.syncGeometry(); },
    initialEnabled: true,
  });

  const setActive = (card) => {
    for (const c of [chatCard, browserCard, narrowCard, chromelessCard]) {
      c.classList.remove('egd-entity-active');
    }
    card.classList.add('egd-entity-active');
    state.activeEntityId = card.id;
  };

  const syncZoom = (z, sem = 'detail') => {
    camera.zoom = z;
    state.zoom = z;
    if (sem) chatCard.setAttribute('data-egd-semantic-level', sem);
    else chatCard.removeAttribute('data-egd-semantic-level');
    overlays.syncNow();
    return {
      hidden: overlays.quickbar.hidden,
      ariaHidden: overlays.quickbar.getAttribute('aria-hidden'),
      cardId: overlays.quickbar.getAttribute('data-card-id'),
      ringCount: overlays.getRingCount(),
      activeRing: Boolean(overlays.getRingForCard(state.activeEntityId)),
      railHosted: chromeLayer.contains(railCtrl.element),
    };
  };

  try {
    await railCtrl.syncImmediate();
    assert.equal(overlays.isHideQuickbarAtZoomOne(), false);
    assert.equal(overlays.isHideQuickbarWhenChromeBar(), false);

    // Mode 1: OFF -> quickbar visible at 0.25x (outline), 0.4x (compact), 1x (full), 2x (full)
    assert.equal(syncZoom(0.25, 'outline').hidden, false, 'OFF 0.25x outline: visible');
    assert.equal(syncZoom(0.4, 'detail').hidden, false, 'OFF 0.4x detail: visible');
    assert.equal(syncZoom(1.0, 'detail').hidden, false, 'OFF 1x detail: visible');
    assert.equal(syncZoom(2.0, 'detail').hidden, false, 'OFF 2x detail: visible');

    // Mode 2: Option B (EGDESK_QUICKBAR_HIDE_AT_1X) -> visible at 0.25x & 0.4x, hidden at 1x & 2x
    overlays.setHideQuickbarAtZoomOne(true);
    assert.equal(syncZoom(0.25, 'outline').hidden, false, 'Option B 0.25x outline: visible');
    assert.equal(syncZoom(0.4, 'detail').hidden, false, 'Option B 0.4x detail: visible');
    assert.equal(syncZoom(1.0, 'detail').hidden, true, 'Option B 1x detail: hidden');
    assert.equal(syncZoom(2.0, 'detail').hidden, true, 'Option B 2x detail: hidden');

    // Mode 3: Option N-2 (EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR)
    overlays.setHideQuickbarAtZoomOne(false);
    overlays.setHideQuickbarWhenChromeBar(true);
    assert.equal(overlays.isHideQuickbarWhenChromeBar(), true);

    // 0.25x outline -> visible & clickable
    const s025Outline = syncZoom(0.25, 'outline');
    assert.equal(s025Outline.hidden, false, 'N-2 0.25x outline: visible');
    assert.equal(s025Outline.cardId, 'card-chat');
    overlays.quickbar.querySelector('[data-action="focus"]').dispatch('click');
    assert.deepEqual(actionLog, ['focus:card-chat']);

    // 0.25x marker -> visible
    assert.equal(syncZoom(0.25, 'marker').hidden, false, 'N-2 0.25x marker: visible');

    // 0.25x even if detail (472 * 0.25 = 118px < 120px narrow) -> visible
    assert.equal(syncZoom(0.25, 'detail').hidden, false, 'N-2 0.25x detail narrow (118px): visible');

    // 0.4x detail (472 * 0.4 = 188.8px compact) -> HIDDEN! Negative controls (rings + scroll rail) remain intact!
    const s040 = syncZoom(0.4, 'detail');
    assert.equal(s040.hidden, true, 'N-2 0.4x detail compact (188.8px): hidden');
    assert.equal(s040.ariaHidden, 'true');
    assert.equal(s040.cardId, null);
    assert.equal(s040.ringCount, 2, 'N-2 0.4x negative control: rings intact');
    assert.equal(s040.activeRing, true, 'N-2 0.4x negative control: active ring intact');
    assert.equal(s040.railHosted, true, 'N-2 0.4x negative control: scroll rail still in Layer 2');
    const scroller = chatCard.querySelector('.egd-codex-messages');
    const beforeScroll = scroller.scrollTop;
    railCtrl.element.dispatch('wheel', { deltaY: 50 });
    assert.equal(scroller.scrollTop, beforeScroll + 50, 'N-2 0.4x negative control: scroll rail wheel works');

    // 1x & 2x detail (full) -> HIDDEN
    assert.equal(syncZoom(1.0, 'detail').hidden, true, 'N-2 1x full: hidden');
    assert.equal(syncZoom(2.0, 'detail').hidden, true, 'N-2 2x full: hidden');

    // 0.4x narrow card (260 * 0.4 = 104px < 120px) -> VISIBLE
    setActive(narrowCard);
    narrowCard.setAttribute('data-egd-semantic-level', 'detail');
    camera.zoom = 0.4;
    state.zoom = 0.4;
    overlays.syncNow();
    assert.equal(overlays.quickbar.hidden, false, 'N-2 0.4x narrow card (104px): visible');
    assert.equal(overlays.quickbar.getAttribute('data-card-id'), 'card-narrow');

    // 1x chromeless card -> VISIBLE (no chrome bar)
    setActive(chromelessCard);
    camera.zoom = 1.0;
    state.zoom = 1.0;
    overlays.syncNow();
    assert.equal(overlays.quickbar.hidden, false, 'N-2 1x chromeless card: visible');
    assert.equal(overlays.quickbar.getAttribute('data-card-id'), 'card-chromeless');

    // Live runtime toggle at 0.4x on chatCard
    setActive(chatCard);
    assert.equal(syncZoom(0.4, 'detail').hidden, true, 'N-2 ON at 0.4x: hidden');
    overlays.setHideQuickbarWhenChromeBar(false);
    assert.equal(overlays.quickbar.hidden, false, 'N-2 toggled OFF at 0.4x: restored immediately');
    overlays.setHideQuickbarWhenChromeBar(true);
    assert.equal(overlays.quickbar.hidden, true, 'N-2 toggled ON at 0.4x: hidden again');
  } finally {
    railCtrl.dispose();
    overlays.destroy();
  }
});

test('4. Coordinated CardChromeLayer + CardChromeOverlays + N3OPT-D interaction (Decision 39-3)', () => {
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 80, y: 100 }, zoom: 0.4 };
  const state = { activeEntityId: 'card-std', zoom: 0.4, pan: camera.pan, cardFullscreen: null, surface: {} };

  const stdCard = makeCard(doc, camera, {
    id: 'card-std',
    cls: 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected',
    left: 100,
    top: 100,
    width: 472, // 0.25x -> 118px (narrow), 0.4x -> 188.8px (compact)
    height: 480,
    zIndex: 40010,
  });
  const wideCard = makeCard(doc, camera, {
    id: 'card-wide',
    cls: 'egd-canvas-card egd-browser-card',
    left: 700,
    top: 100,
    width: 640, // 0.25x -> 160px (compact), 0.4x -> 256px (compact)
    height: 480,
    zIndex: 40009,
  });
  layer.append(stdCard, wideCard);
  chromeLayer.remove(); // let CardChromeLayer create its own host cleanly

  const chromeCtrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialLowZoomGripHybrid: false,
    isLookOn: () => true,
  });
  const overlaysCtrl = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeCtrl.host,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialHideQuickbarWhenChromeBar: true,
  });
  overlaysCtrl.setFrameCoordinator(chromeCtrl);
  chromeCtrl.setSyncPartner(overlaysCtrl);

  try {
    // N3OPT-D OFF + N-2 ON:
    // 0.25x outline -> chrome bar hidden -> quickbar VISIBLE even on wideCard (640*0.25=160px)
    wideCard.classList.add('egd-entity-active');
    stdCard.classList.remove('egd-entity-active');
    state.activeEntityId = 'card-wide';
    camera.zoom = 0.25;
    state.zoom = 0.25;
    wideCard.setAttribute('data-egd-semantic-level', 'outline');
    chromeCtrl.syncNow();
    assert.equal(overlaysCtrl.quickbar.hidden, false, 'N3OPT-D OFF + N-2 ON @0.25x outline wideCard: quickbar visible');

    // N3OPT-D ON + N-2 ON (Decision 39-3):
    // wideCard at 0.25x outline gets 24px compact active bar (160px >= 150px) -> quickbar HIDDEN!
    chromeCtrl.setLowZoomGripHybrid(true);
    chromeCtrl.syncNow();
    assert.equal(overlaysCtrl.quickbar.hidden, true, 'N3OPT-D ON + N-2 ON @0.25x outline wideCard (160px compact 24px bar): quickbar hidden');

    // stdCard at 0.25x outline gets 24px bar, but width 118px < 120px (narrow, focus hidden) -> quickbar VISIBLE!
    wideCard.classList.remove('egd-entity-active');
    stdCard.classList.add('egd-entity-active');
    state.activeEntityId = 'card-std';
    stdCard.setAttribute('data-egd-semantic-level', 'outline');
    chromeCtrl.syncNow();
    assert.equal(overlaysCtrl.quickbar.hidden, false, 'N3OPT-D ON + N-2 ON @0.25x outline stdCard (118px narrow): quickbar visible');

    // stdCard at 0.4x detail (188.8px compact 24px bar) -> quickbar HIDDEN!
    camera.zoom = 0.4;
    state.zoom = 0.4;
    stdCard.setAttribute('data-egd-semantic-level', 'detail');
    chromeCtrl.syncNow();
    assert.equal(overlaysCtrl.quickbar.hidden, true, 'N3OPT-D ON + N-2 ON @0.4x detail stdCard (188.8px compact): quickbar hidden');
  } finally {
    overlaysCtrl.destroy();
    chromeCtrl.destroy();
  }
});

test('4b. Dead-read cleanup: readWithContext never accesses shared.chromeBarDensities and keeps exact fallback parity', () => {
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { activeEntityId: 'card-probe', zoom: 1, pan: camera.pan, cardFullscreen: null, surface: {} };
  const probeCard = makeCard(doc, camera, {
    id: 'card-probe',
    cls: 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected',
    left: 100,
    top: 100,
    width: 472,
    height: 300,
    zIndex: 40010,
    withHeader: true,
  });
  layer.appendChild(probeCard);

  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
    enterFocusView: () => {},
    pinToSideDock: () => {},
    closeCard: () => {},
    initialEnabled: true,
  });

  try {
    const cases = [
      { enabled: false, width: 472, barHeight: 32, expectHidden: false },
      { enabled: true, width: 118, barHeight: 32, expectHidden: false },
      { enabled: true, width: 140, barHeight: 32, expectHidden: false },
      { enabled: true, width: 150, barHeight: 32, expectHidden: true },
      { enabled: true, width: 188.8, barHeight: 24, expectHidden: true },
      { enabled: true, width: 188.8, barHeight: 6, expectHidden: false },
      { enabled: true, width: 260, barHeight: 32, expectHidden: true },
      { enabled: true, width: 472, barHeight: 32, expectHidden: true },
    ];
    for (const c of cases) {
      overlays.setHideQuickbarWhenChromeBar(c.enabled);
      const screenRect = { left: 100, top: 100, width: c.width, height: 220, right: 100 + c.width, bottom: 320 };
      const shared = {
        vpRect: { left: 0, top: 0, width: 1280, height: 720 },
        camera,
        screenRects: new Map([['card-probe', screenRect]]),
        directCards: [probeCard],
        eligibleCardIds: new Set(['card-probe']),
        chromeBarHeights: new Map([['card-probe', c.barHeight]]),
      };
      Object.defineProperty(shared, 'chromeBarDensities', {
        enumerable: true,
        get() {
          throw new Error('dead shared.chromeBarDensities property must not be read');
        },
      });
      const snap = overlays.readWithContext(shared);
      overlays.writeWithContext(snap);
      assert.equal(
        overlays.quickbar.hidden,
        c.expectHidden,
        `enabled=${c.enabled} width=${c.width} barHeight=${c.barHeight} -> hidden=${c.expectHidden}`,
      );
      assert.equal(
        overlays.quickbar.getAttribute('data-card-id'),
        c.expectHidden ? null : 'card-probe',
        `enabled=${c.enabled} width=${c.width} barHeight=${c.barHeight} data-card-id`,
      );
    }
  } finally {
    overlays.destroy();
  }
});

test('5. Headless Gecko proof: OFF vs Option B vs Option N-2 computed display & layout at 0.25x / 0.4x / 1x / 2x + narrow', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'qbar-n2-hide-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const moduleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8')
    .replace(/^export\s+/gm, '');

  const result = await gecko.eval(`(() => {
    ${moduleSrc}
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0;';
    const chromeLayer = document.createElement('div');
    chromeLayer.id = 'egd-card-chrome-layer';
    chromeLayer.className = 'egd-card-chrome-layer';
    viewport.append(layer, chromeLayer);
    document.body.appendChild(viewport);

    const chatCard = document.createElement('div');
    chatCard.id = 'meas-chat';
    chatCard.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    chatCard.style.cssText = 'position:absolute; left:160px; top:140px; width:472px; height:520px; z-index:40010;';
    chatCard.innerHTML = '<div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div><div class="egd-chat-card-body"></div>';
    layer.appendChild(chatCard);

    const narrowCard = document.createElement('div');
    narrowCard.id = 'meas-narrow';
    narrowCard.className = 'egd-canvas-card egd-desk-window egd-memo-card';
    narrowCard.style.cssText = 'position:absolute; left:720px; top:140px; width:260px; height:220px; z-index:40009;';
    narrowCard.innerHTML = '<div class="egd-card-header"></div><div class="egd-card-body"></div>';
    layer.appendChild(narrowCard);

    const camera = { pan: { x: 120, y: 100 }, zoom: 0.4 };
    const state = { activeEntityId: 'meas-chat', zoom: 0.4, pan: camera.pan, cardFullscreen: null, surface: {} };
    const ctrl = createCardChromeOverlaysController({
      window,
      document,
      viewport,
      layer,
      chromeLayerHost: chromeLayer,
      state,
      getCamera: () => camera,
      enterFocusView: () => {},
      pinToSideDock: () => {},
      closeCard: () => {},
      initialEnabled: true,
    });

    const sampleForMode = ({ hideAt1x, hideWhenChrome }) => {
      ctrl.setHideQuickbarAtZoomOne(hideAt1x);
      ctrl.setHideQuickbarWhenChromeBar(hideWhenChrome);
      chatCard.classList.add('egd-entity-active');
      narrowCard.classList.remove('egd-entity-active');
      state.activeEntityId = 'meas-chat';
      const rows = [];
      for (const step of [
        { zoom: 0.25, sem: 'outline' },
        { zoom: 0.4, sem: 'detail' },
        { zoom: 1.0, sem: 'detail' },
        { zoom: 2.0, sem: 'detail' },
      ]) {
        camera.zoom = step.zoom;
        state.zoom = step.zoom;
        chatCard.setAttribute('data-egd-semantic-level', step.sem);
        layer.style.transform = 'translate(120px, 100px) scale(' + step.zoom + ')';
        viewport.style.setProperty('--egd-camera-zoom', String(step.zoom));
        ctrl.syncNow();
        const qbCs = getComputedStyle(ctrl.quickbar);
        const qbRect = ctrl.quickbar.getBoundingClientRect();
        const ringEl = ctrl.getRingForCard('meas-chat');
        rows.push({
          zoom: step.zoom,
          sem: step.sem,
          hidden: ctrl.quickbar.hidden,
          display: qbCs.display,
          width: Math.round(qbRect.width * 100) / 100,
          height: Math.round(qbRect.height * 100) / 100,
          ringPresent: Boolean(ringEl),
        });
      }
      // Also check narrow card at 0.4x (260 * 0.4 = 104px < 120px)
      chatCard.classList.remove('egd-entity-active');
      narrowCard.classList.add('egd-entity-active');
      state.activeEntityId = 'meas-narrow';
      camera.zoom = 0.4;
      state.zoom = 0.4;
      narrowCard.setAttribute('data-egd-semantic-level', 'detail');
      layer.style.transform = 'translate(120px, 100px) scale(0.4)';
      ctrl.syncNow();
      const nCs = getComputedStyle(ctrl.quickbar);
      const nRect = ctrl.quickbar.getBoundingClientRect();
      return {
        rows,
        narrow040: {
          hidden: ctrl.quickbar.hidden,
          display: nCs.display,
          height: Math.round(nRect.height * 100) / 100,
        },
      };
    };

    const off = sampleForMode({ hideAt1x: false, hideWhenChrome: false });
    const optionB = sampleForMode({ hideAt1x: true, hideWhenChrome: false });
    const optionN2 = sampleForMode({ hideAt1x: false, hideWhenChrome: true });
    ctrl.destroy();
    return { off, optionB, optionN2 };
  })()`);

  // OFF: visible at all 4 zooms
  for (const row of result.off.rows) {
    assert.equal(row.hidden, false, `OFF ${row.zoom}x: visible`);
    assert.equal(row.display, 'flex', `OFF ${row.zoom}x: display flex`);
    assert.equal(row.height, 36, `OFF ${row.zoom}x: 36px height`);
    assert.equal(row.ringPresent, true);
  }

  // Option B: visible at 0.25x & 0.4x, hidden at 1x & 2x
  for (const row of result.optionB.rows) {
    assert.equal(row.ringPresent, true);
    if (row.zoom < 1) {
      assert.equal(row.hidden, false, `Option B ${row.zoom}x: visible`);
      assert.equal(row.display, 'flex');
    } else {
      assert.equal(row.hidden, true, `Option B ${row.zoom}x: hidden`);
      assert.equal(row.display, 'none');
    }
  }

  // Option N-2: visible at 0.25x (outline), HIDDEN at 0.4x (compact) / 1x (full) / 2x (full), visible on 0.4x narrow card
  for (const row of result.optionN2.rows) {
    assert.equal(row.ringPresent, true, `Option N-2 ${row.zoom}x negative control: ring present`);
    if (row.zoom === 0.25) {
      assert.equal(row.hidden, false, 'Option N-2 0.25x outline: visible');
      assert.equal(row.display, 'flex');
      assert.equal(row.height, 36);
    } else {
      assert.equal(row.hidden, true, `Option N-2 ${row.zoom}x detail: hidden`);
      assert.equal(row.display, 'none');
      assert.equal(row.width, 0);
      assert.equal(row.height, 0);
    }
  }
  assert.equal(result.optionN2.narrow040.hidden, false, 'Option N-2 0.4x narrow card: visible');
  assert.equal(result.optionN2.narrow040.display, 'flex');
  assert.equal(result.optionN2.narrow040.height, 36);
});
