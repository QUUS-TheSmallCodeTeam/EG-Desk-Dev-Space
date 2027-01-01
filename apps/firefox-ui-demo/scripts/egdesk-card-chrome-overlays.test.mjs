// Lane P1F-b (임시 이름: EGDeskCardChromeOverlays):
// Verifies moving selection ring (P7 #5), scroll rail (P7 #8), and zoom-out quickbar (P7 #7)
// into a dedicated container (#egd-card-chrome-overlays) inside Layer 2 (#egd-card-chrome-layer):
//   - Fixed screen thickness/width/size across 0.25x / 0.4x / 1x / 2x zoom (Headless Gecko proof)
//   - Preserved scroll rail scrolling & wheel passthrough while in Layer 2
//   - Clean OFF fallback restoring legacy Layer 1 behavior
//   - Strict CSS block hygiene & frozen-line invariants
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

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
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.id === s.slice(1);
      const attr = s.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
      if (attr) {
        const val = this.getAttribute(attr[1]);
        return attr[2] === undefined ? val !== null : val === attr[2];
      }
      return this.localName === s.toLowerCase();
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

test('1. CSS block EGD-DESIGN-V9-CHROMEOVERLAYS obeys token/scope/hygiene rules and frozen ranges remain byte-identical', () => {
  const beginMark = '/* EGD-DESIGN-V9-CHROMEOVERLAYS-BEGIN */';
  const endMark = '/* EGD-DESIGN-V9-CHROMEOVERLAYS-END */';
  const lookEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const start = surfaceCss.indexOf(beginMark);
  const end = surfaceCss.indexOf(endMark);
  const virtualEnd = surfaceCss.lastIndexOf(lookEnd);

  assert.ok(start > 0 && end > start && end < virtualEnd, 'CHROMEOVERLAYS block sits before EGD-DESIGN-VIRTUAL-END');
  const blockText = surfaceCss.slice(start, end + endMark.length);
  assert.match(blockText, /임시 이름/, 'block carries temporary name comment');
  const bare = blockText.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'token-only colors');
  assert.doesNotMatch(bare, /outline(?:-width|-style)?\s*:\s*(?:none|0)\b/i, 'never uses outline: none or outline: 0');
  assert.doesNotMatch(bare, /!important/i, 'no !important');
  assert.doesNotMatch(bare, /backdrop-filter|prefers-color-scheme|data-egd-theme/i);

  const rules = readCssRules(blockText);
  assert.ok(rules.length >= 12);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `selector must be scoped: ${sel}`);
    }
  }
  assert.match(polishTestSrc, /EXTRA_STRIP_BLOCK_NAMES\s*=\s*\[[^\]]*'CHROMEOVERLAYS'/, 'CHROMEOVERLAYS added to EXTRA_STRIP_BLOCK_NAMES');
  assert.match(surfaceJs, /EGDeskCardChromeOverlays\.sys\.mjs/);

  // Frozen byte-identity check: lines 1..17856 of CSS and helper/egdesk-desk-http.mjs
  const headCss = execFileSync('git', ['show', 'HEAD:apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  }).replace(/\r\n/g, '\n');
  const headFrozen = headCss.split('\n').slice(0, 17856).join('\n');
  const curFrozen = surfaceCss.split('\n').slice(0, 17856).join('\n');
  assert.equal(curFrozen, headFrozen, 'CSS lines 1..17856 remain byte-for-byte identical');

  const httpDiff = execFileSync('git', ['diff', '--', 'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(httpDiff, '', 'helper/egdesk-desk-http.mjs remains untouched');
});

test('2. Pure geometry helpers keep screen-fixed metrics across 0.25x / 0.4x / 1x / 2x zoom', () => {
  const card = {
    id: 'card-chat-1',
    isConnected: true,
    hidden: false,
    parentElement: { id: 'egd-canvas-layer' },
    classList: { contains: (c) => c === 'egd-canvas-card' || c === 'egd-entity-active' },
    dataset: { egdSemanticLevel: 'outline' },
    style: { left: '100px', top: '100px', width: '480px', height: '520px', zIndex: '40010' },
    offsetWidth: 480,
    offsetHeight: 520,
  };
  // Even at semantic outline (0.25x), active card still gets a ring!
  assert.equal(ChromeOverlays.computeSelectionRingState(card, { activeEntityId: 'card-chat-1' }), 'active');

  const vp = { left: 0, top: 0, width: 1280, height: 720 };
  for (const zoom of [0.25, 0.4, 1.0, 2.0]) {
    const cam = { pan: { x: 200, y: 120 }, zoom };
    const rail = ChromeOverlays.computeScrollRailScreenGeometry(card, vp, cam);
    assert.ok(rail, `zoom ${zoom}: rail geometry computed`);
    assert.equal(rail.width, ChromeOverlays.CARD_CHROME_RAIL_WIDTH_PX, `zoom ${zoom}: fixed rail width 18px`);
    assert.ok(rail.height >= ChromeOverlays.CARD_CHROME_RAIL_MIN_HEIGHT_PX, `zoom ${zoom}: rail height >= 80px`);
    const screenRect = ChromeOverlays.computeOverlayCardScreenRect(card, vp, cam);
    assert.equal(rail.left, Math.round(screenRect.right + ChromeOverlays.CARD_CHROME_RAIL_OFFSET_X_PX), `zoom ${zoom}: fixed 8px right screen gap`);
  }

  // Quickbar placement: above at 0.4x, avoids topbar/dock at 1x, pinned-top at 2x
  const above = ChromeOverlays.computeQuickbarPlacement({ left: 440, top: 260, right: 630, bottom: 476, width: 190, height: 216 }, {
    viewportWidth: 1280, viewportHeight: 720, hasChromeBar: true,
  });
  assert.equal(above.placement, 'above');
  assert.equal(above.top, 260 - 32 - 8 - 36);

  const belowNudged = ChromeOverlays.computeQuickbarPlacement({ left: 132, top: 112, right: 604, bottom: 652, width: 472, height: 540 }, {
    viewportWidth: 1280, viewportHeight: 720, hasChromeBar: true,
    dockRect: { left: 468, top: 664, right: 812, bottom: 710, width: 344, height: 46 },
  });
  assert.equal(belowNudged.placement, 'below');
  assert.ok(belowNudged.left + 212 <= 468, 'below quickbar clears bottom dock');

  const pinned2x = ChromeOverlays.computeQuickbarPlacement({ left: -386, top: -133, right: 558, bottom: 707, width: 944, height: 840 }, {
    viewportWidth: 1280, viewportHeight: 720, hasChromeBar: true,
  });
  assert.equal(pinned2x.placement, 'pinned-top');
  assert.equal(pinned2x.top, ChromeOverlays.CARD_CHROME_TOPBAR_SAFE_Y_PX);
});

test('3. Controller mounts overlays inside #egd-card-chrome-layer, keeps rail scrolling working, and restores legacy DOM when OFF', async () => {
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 80, y: 120 }, zoom: 0.4 };
  const state = { activeEntityId: 'card-chat', zoom: 0.4, pan: camera.pan, cardFullscreen: null, surface: {} };

  const chatCard = doc.createElement('section');
  chatCard.id = 'card-chat';
  chatCard.className = 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected';
  Object.assign(chatCard.style, { left: '100px', top: '100px', width: '480px', height: '500px', zIndex: '40010' });
  chatCard.offsetWidth = 480;
  chatCard.offsetHeight = 500;
  // Override getBoundingClientRect to reflect camera pan/zoom
  chatCard.getBoundingClientRect = () => {
    const l = camera.pan.x + 100 * camera.zoom;
    const t = camera.pan.y + 100 * camera.zoom;
    const w = 480 * camera.zoom;
    const h = 500 * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };
  const header = doc.createElement('div');
  header.className = 'egd-chat-card-header';
  const scroller = doc.createElement('div');
  scroller.className = 'egd-codex-messages';
  scroller.scrollHeight = 1600;
  scroller.clientHeight = 360;
  scroller.clientWidth = 440;
  chatCard.append(header, scroller);

  const selectedCard = doc.createElement('section');
  selectedCard.id = 'card-browser';
  selectedCard.className = 'egd-canvas-card egd-browser-card egd-entity-selected';
  Object.assign(selectedCard.style, { left: '620px', top: '100px', width: '500px', height: '500px', zIndex: '40009' });
  selectedCard.offsetWidth = 500;
  selectedCard.offsetHeight = 500;
  selectedCard.getBoundingClientRect = () => {
    const l = camera.pan.x + 620 * camera.zoom;
    const t = camera.pan.y + 100 * camera.zoom;
    const w = 500 * camera.zoom;
    const h = 500 * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };
  layer.append(chatCard, selectedCard);

  const actionLog = [];
  let canvasPans = 0;
  let overlays = null;
  const railCtrl = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    isCanvasWheelInProgress: () => false,
    onWheelPassthrough: () => { canvasPans += 1; },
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
    initialEnabled: true,
  });

  overlays.syncNow();
  await railCtrl.syncImmediate();

  // Overlays sit inside #egd-card-chrome-layer and OUTSIDE #egd-canvas-layer
  assert.equal(chromeLayer.contains(overlays.host), true);
  assert.equal(layer.contains(overlays.host), false);

  // Selection rings for both active and multi-selected cards
  assert.equal(overlays.getRingCount(), 2);
  assert.equal(overlays.getRingForCard('card-chat').getAttribute('data-ring-state'), 'active');
  assert.equal(overlays.getRingForCard('card-browser').getAttribute('data-ring-state'), 'selected');

  // Scroll rail reparented into Layer 2 chrome slot with screen coordinates and counter-scale = 1
  assert.equal(chromeLayer.contains(railCtrl.element), true);
  assert.equal(layer.contains(railCtrl.element), false);
  assert.equal(railCtrl.element.dataset.chromeFixed, '1');
  assert.equal(railCtrl.element.dataset.visible, '1');
  assert.equal(railCtrl.element.style['--egd-rail-counter-scale'], '1');
  assert.equal(railCtrl.element.style.left, `${Math.round(80 + (100 + 480) * 0.4 + 8)}px`);

  // Scroll rail wheel + button scrolling + Ctrl+wheel passthrough still work in Layer 2!
  const wheelEv = railCtrl.element.dispatch('wheel', { deltaY: 120 });
  assert.equal(wheelEv.defaultPrevented, true);
  assert.equal(scroller.scrollTop, 120);
  assert.equal(canvasPans, 0);

  const downBtn = railCtrl.element.children[2];
  downBtn.dispatch('click');
  assert.ok(scroller.scrollTop > 300, 'step-down button scrolls active card');

  const zoomEv = railCtrl.element.dispatch('wheel', { deltaY: 40, ctrlKey: true });
  assert.equal(zoomEv.defaultPrevented, true);
  assert.equal(canvasPans, 1, 'Ctrl+wheel over rail still passes through to canvas zoom');

  // Quickbar actions fire cleanly for active card
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(overlays.quickbar.getAttribute('data-card-id'), 'card-chat');
  overlays.quickbar.querySelector('[data-action="focus"]').dispatch('click');
  overlays.quickbar.querySelector('[data-action="side-dock"]').dispatch('click');
  overlays.quickbar.querySelector('[data-action="close"]').dispatch('click');
  assert.deepEqual(actionLog, ['focus:card-chat', 'side-dock:card-chat', 'close:card-chat']);

  // Turning chrome layer OFF restores legacy Layer 1 behavior cleanly
  overlays.setEnabled(false);
  await railCtrl.syncImmediate();
  assert.equal(overlays.getRingCount(), 0);
  assert.equal(overlays.quickbar.hidden, true);
  assert.equal(overlays.host.hidden, true);
  assert.equal(overlays.getRailHost(), null);
  assert.equal(railCtrl.element.parentNode, layer, 'scroll rail returns to #egd-canvas-layer when chrome layer is OFF');
  assert.equal(railCtrl.element.dataset.chromeFixed, undefined);
  assert.equal(railCtrl.element.style.left, `${100 + 480 + 8}px`, 'legacy world left coordinate restored');

  railCtrl.dispose();
  overlays.destroy();
});

test('4. Headless Gecko measurement proof: ring thickness (2px), rail width (18px), and quickbar size stay identical at 0.25x / 0.4x / 1x / 2x', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-overlays-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const result = await gecko.eval(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
    document.documentElement.setAttribute('data-egd-zoom-controls', 'active');

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    const chromeLayer = document.createElement('div');
    chromeLayer.id = 'egd-card-chrome-layer';
    chromeLayer.className = 'egd-card-chrome-layer';
    viewport.append(layer, chromeLayer);
    document.body.appendChild(viewport);

    // Cards inside #egd-canvas-layer
    const chatCard = document.createElement('div');
    chatCard.id = 'meas-chat';
    chatCard.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    chatCard.style.cssText = 'position:absolute; left:120px; top:120px; width:472px; height:520px;';
    chatCard.innerHTML =
      '<div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div>' +
      '<div class="egd-chat-card-body"></div>' +
      '<div class="egd-zoom-out-controls"><button class="egd-zoom-out-control-btn">집중 보기</button></div>';

    const browserCard = document.createElement('div');
    browserCard.id = 'meas-browser';
    browserCard.className = 'egd-canvas-card egd-desk-window egd-browser-card egd-entity-selected';
    browserCard.style.cssText = 'position:absolute; left:640px; top:120px; width:500px; height:520px;';
    browserCard.innerHTML = '<div class="egd-card-header"></div><div class="egd-card-body"></div>';
    layer.append(chatCard, browserCard);

    // Layer 2 overlays container inside #egd-card-chrome-layer
    const overlays = document.createElement('div');
    overlays.id = 'egd-card-chrome-overlays';
    overlays.className = 'egd-card-chrome-overlays';

    const ringsHost = document.createElement('div');
    ringsHost.id = 'egd-card-chrome-rings';
    ringsHost.className = 'egd-card-chrome-rings';
    const ring = document.createElement('div');
    ring.className = 'egd-card-chrome-ring';
    ring.setAttribute('data-card-id', 'meas-chat');
    ring.setAttribute('data-ring-state', 'active');
    ringsHost.appendChild(ring);

    const railSlot = document.createElement('div');
    railSlot.id = 'egd-card-chrome-rail-slot';
    railSlot.className = 'egd-card-chrome-rail-slot';
    const rail = document.createElement('div');
    rail.id = 'egd-card-scroll-rail';
    rail.className = 'egd-card-scroll-rail';
    rail.dataset.visible = '1';
    rail.dataset.chromeFixed = '1';
    rail.innerHTML =
      '<button type="button" class="egd-card-scroll-rail-btn">▲</button>' +
      '<div class="egd-card-scroll-rail-track"><div class="egd-card-scroll-rail-thumb" style="height:40px;"></div></div>' +
      '<button type="button" class="egd-card-scroll-rail-btn">▼</button>';
    railSlot.appendChild(rail);

    const quickbar = document.createElement('div');
    quickbar.id = 'egd-card-chrome-quickbar';
    quickbar.className = 'egd-card-chrome-quickbar';
    quickbar.setAttribute('data-card-id', 'meas-chat');
    quickbar.innerHTML =
      '<button type="button" class="egd-card-chrome-quickbar-btn" data-action="focus">집중 보기</button>' +
      '<button type="button" class="egd-card-chrome-quickbar-btn" data-action="side-dock">사이드 고정</button>' +
      '<button type="button" class="egd-card-chrome-quickbar-btn" data-action="close" data-tone="danger">닫기</button>';

    overlays.append(ringsHost, railSlot, quickbar);
    chromeLayer.appendChild(overlays);

    const round2 = (n) => Math.round(n * 100) / 100;
    const samples = [];
    for (const z of [0.25, 0.4, 1.0, 2.0]) {
      layer.style.transform = 'translate(120px, 100px) scale(' + z + ')';
      viewport.style.setProperty('--egd-camera-zoom', String(z));
      if (z <= 0.25) chatCard.setAttribute('data-egd-semantic-level', 'outline');
      else chatCard.removeAttribute('data-egd-semantic-level');

      const vpRect = viewport.getBoundingClientRect();
      const cardRect = chatCard.getBoundingClientRect();
      const left = cardRect.left - vpRect.left;
      const top = cardRect.top - vpRect.top;

      ring.style.left = left + 'px';
      ring.style.top = top + 'px';
      ring.style.width = cardRect.width + 'px';
      ring.style.height = cardRect.height + 'px';

      rail.style.left = Math.round(left + cardRect.width + 8) + 'px';
      rail.style.top = Math.round(top) + 'px';
      rail.style.height = Math.max(80, Math.round(cardRect.height)) + 'px';

      quickbar.style.left = Math.max(8, Math.round(left + cardRect.width / 2 - 106)) + 'px';
      quickbar.style.top = Math.max(56, Math.round(top - 44)) + 'px';

      const ringCs = getComputedStyle(ring);
      const railRect = rail.getBoundingClientRect();
      const qbRect = quickbar.getBoundingClientRect();
      const chatCs = getComputedStyle(chatCard);
      const browserCs = getComputedStyle(browserCard);
      const legacyBarDisplay = getComputedStyle(chatCard.querySelector('.egd-zoom-out-controls')).display;

      samples.push({
        zoom: z,
        ringInCanvas: layer.contains(ring),
        ringInChrome: chromeLayer.contains(ring),
        ringBorderTopPx: parseFloat(ringCs.borderTopWidth),
        ringBorderLeftPx: parseFloat(ringCs.borderLeftWidth),
        ringPointerEvents: ringCs.pointerEvents,
        railInCanvas: layer.contains(rail),
        railInChrome: chromeLayer.contains(rail),
        railWidthPx: round2(railRect.width),
        quickbarInCanvas: layer.contains(quickbar),
        quickbarInChrome: chromeLayer.contains(quickbar),
        quickbarWidthPx: round2(qbRect.width),
        quickbarHeightPx: round2(qbRect.height),
        legacyChatOutlineColor: chatCs.outlineColor,
        legacyBrowserOutlineColor: browserCs.outlineColor,
        legacyBarDisplay,
      });
    }

    // Verify OFF restores legacy in-card selection outline & zoom-out bar
    document.documentElement.removeAttribute('data-egd-card-chrome-layer');
    chatCard.removeAttribute('data-egd-semantic-level');
    viewport.style.setProperty('--egd-camera-zoom', '0.4');
    layer.style.transform = 'translate(120px, 100px) scale(0.4)';
    const offLegacyChatOutlineColor = getComputedStyle(chatCard).outlineColor;
    const offLegacyBarDisplay = getComputedStyle(chatCard.querySelector('.egd-zoom-out-controls')).display;

    return { samples, offLegacyChatOutlineColor, offLegacyBarDisplay };
  })()`);

  assert.equal(result.samples.length, 4);
  const refQbW = result.samples[0].quickbarWidthPx;
  const refQbH = result.samples[0].quickbarHeightPx;

  for (const s of result.samples) {
    assert.equal(s.ringInCanvas, false, `zoom ${s.zoom}: ring outside #egd-canvas-layer`);
    assert.equal(s.ringInChrome, true, `zoom ${s.zoom}: ring inside #egd-card-chrome-layer`);
    assert.equal(s.ringBorderTopPx, 2, `zoom ${s.zoom}: fixed 2px ring border top`);
    assert.equal(s.ringBorderLeftPx, 2, `zoom ${s.zoom}: fixed 2px ring border left`);
    assert.equal(s.ringPointerEvents, 'none', `zoom ${s.zoom}: ring never intercepts pointer`);

    assert.equal(s.railInCanvas, false, `zoom ${s.zoom}: rail outside #egd-canvas-layer`);
    assert.equal(s.railInChrome, true, `zoom ${s.zoom}: rail inside #egd-card-chrome-layer`);
    assert.equal(s.railWidthPx, 18, `zoom ${s.zoom}: fixed 18px rail width`);

    assert.equal(s.quickbarInCanvas, false, `zoom ${s.zoom}: quickbar outside #egd-canvas-layer`);
    assert.equal(s.quickbarInChrome, true, `zoom ${s.zoom}: quickbar inside #egd-card-chrome-layer`);
    assert.equal(s.quickbarHeightPx, 36, `zoom ${s.zoom}: fixed 36px quickbar height`);
    assert.equal(s.quickbarWidthPx, refQbW, `zoom ${s.zoom}: identical quickbar width (${s.quickbarWidthPx} vs ${refQbW})`);
    assert.equal(s.quickbarHeightPx, refQbH, `zoom ${s.zoom}: identical quickbar height`);

    assert.equal(s.legacyBarDisplay, 'none', `zoom ${s.zoom}: legacy in-card zoom-out bar hidden`);
    assert.equal(s.legacyBrowserOutlineColor, 'rgba(0, 0, 0, 0)', `zoom ${s.zoom}: legacy browser selection outline suppressed`);
    if (s.zoom > 0.25) {
      assert.equal(s.legacyChatOutlineColor, 'rgba(0, 0, 0, 0)', `zoom ${s.zoom}: legacy chat active outline suppressed`);
    }
  }

  // When chrome layer is OFF, legacy outline & legacy zoom-out bar are restored (position:absolute blockifies inline-flex -> flex)
  assert.notEqual(result.offLegacyChatOutlineColor, 'rgba(0, 0, 0, 0)', 'OFF restores legacy active outline');
  assert.equal(result.offLegacyBarDisplay, 'flex', 'OFF restores legacy zoom-out bar');
});

test('5. P7FIX (N-1): overlays cardHasVisibleChromeBar matches CardChromeLayer across detail/outline/marker and card states', async () => {
  const CardChromeLayer = await import('../overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  const { doc, layer } = createMockDom();
  const memo = doc.createElement('section');
  memo.id = 'card-memo-shared';
  memo.className = 'egd-canvas-card egd-memo-card';
  const hdr = doc.createElement('div');
  hdr.className = 'egd-card-header';
  memo.appendChild(hdr);
  layer.appendChild(memo);

  for (const [sem, expected] of [['', true], ['detail', true], ['outline', false], ['marker', false]]) {
    if (sem) memo.setAttribute('data-egd-semantic-level', sem);
    else memo.removeAttribute('data-egd-semantic-level');
    assert.equal(ChromeOverlays.cardHasVisibleChromeBar(memo), expected, `overlays sem=${sem || 'none'}`);
    assert.equal(CardChromeLayer.cardHasVisibleChromeBar(memo), expected, `layer helper sem=${sem || 'none'}`);
    assert.equal(CardChromeLayer.isCardEligibleForChromeLayer(memo), expected, `layer eligible sem=${sem || 'none'}`);
  }
  memo.removeAttribute('data-egd-semantic-level');
  memo.classList.add('egd-card-collapsed');
  assert.equal(ChromeOverlays.cardHasVisibleChromeBar(memo), false, 'collapsed hidden in overlays');
  assert.equal(CardChromeLayer.cardHasVisibleChromeBar(memo), false, 'collapsed hidden in layer');
});

// ---------------------------------------------------------------------------
// Lane P1FE (임시 이름: overlay occlusion clipping reusing P1F-d helpers)
// ---------------------------------------------------------------------------

const p1feToDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const p1feChromeLayerSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
const p1feChromeOverlaysSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8');
const p1feSystemTimerSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskSystemTimer.sys.mjs'), 'utf8');
const p1feScrollRailSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8');
const p1feChromeLayerDataUrl = p1feToDataUrl(p1feChromeLayerSrc);
// No import rewrite needed: EGDeskCardChromeOverlays.sys.mjs has zero static imports so standalone data-URL/copy tests work.
const p1feChromeOverlaysDataUrl = p1feToDataUrl(p1feChromeOverlaysSrc);
const p1feScrollRailDataUrl = p1feToDataUrl(
  p1feScrollRailSrc.replace("from './EGDeskSystemTimer.sys.mjs'", `from '${p1feToDataUrl(p1feSystemTimerSrc)}'`),
);

test('5. P1FE pure occlusion helper reuses injected P1F-d computeChromeOcclusion without static imports or duplication', () => {
  // Reuse & standalone-import guard: zero static imports in EGDeskCardChromeOverlays.sys.mjs, zero duplicated occlusion math, surface JS injects P1F-d helpers.
  assert.doesNotMatch(p1feChromeOverlaysSrc, /^\s*import\s+/m, 'overlays module must have zero static imports');
  assert.doesNotMatch(p1feChromeOverlaysSrc, /function\s+computeChromeOcclusionHoles|function\s+buildChromeOcclusionClipPath/);
  assert.match(surfaceJs, /occlusionHelpers:\s*typeof cardChromeLayerModule/);
  assert.match(surfaceJs, /computeChromeOcclusion:\s*cardChromeLayerModule\.computeChromeOcclusion/);

  const backCard = { id: 'back' };
  const frontCard = { id: 'front' };
  const frontCard2 = { id: 'front-2' };
  const lowerCard = { id: 'lower' };
  const backTarget = { card: backCard, z: 40015, order: 0 };
  const occluders = [
    { card: backCard, screenRect: { left: 180, top: 260, width: 472, height: 420 }, z: 40015, order: 0 },
    { card: frontCard, screenRect: { left: 420, top: 80, width: 460, height: 420 }, z: 40050, order: 1 },
    { card: lowerCard, screenRect: { left: 0, top: 0, width: 1280, height: 720 }, z: 40000, order: 2 },
  ];
  const computeOcclusion = CardChromeLayer.computeChromeOcclusion;

  // Without injected computeOcclusion -> safely skips clipping.
  const skippedOcc = ChromeOverlays.computeOverlayElementOcclusion(backTarget, { left: 180, top: 260, width: 472, height: 420 }, occluders);
  assert.equal(skippedOcc.occluded, false);
  assert.equal(skippedOcc.clipPath, '');

  // 1) Selection ring (element origin = ring top-left, outset = 0)
  const ringRect = { left: 180, top: 260, width: 472, height: 420 };
  const ringOcc = ChromeOverlays.computeOverlayElementOcclusion(backTarget, ringRect, occluders, { outset: 0, computeOcclusion });
  assert.equal(ringOcc.occluded, true);
  assert.deepEqual(ringOcc.holes, [{ left: 240, top: 0, right: 472, bottom: 240 }]);
  assert.match(ringOcc.clipPath, /^polygon\(evenodd, 0px 0px, 472px 0px, 472px 420px, 0px 420px, 0px 0px, 240px 0px, 472px 0px, 472px 240px, 240px 240px, 240px 0px, 0px 0px\)$/);

  // Same z: later DOM order occludes, earlier DOM order does not.
  assert.equal(
    ChromeOverlays.computeOverlayElementOcclusion(backTarget, ringRect, [
      { card: frontCard, screenRect: { left: 420, top: 80, width: 460, height: 420 }, z: 40015, order: 1 },
    ], { outset: 0, computeOcclusion }).occluded,
    true,
  );
  assert.equal(
    ChromeOverlays.computeOverlayElementOcclusion(backTarget, ringRect, [
      { card: frontCard, screenRect: { left: 420, top: 80, width: 460, height: 420 }, z: 40015, order: -1 },
    ], { outset: 0, computeOcclusion }).occluded,
    false,
  );

  // 2) Quickbar (element origin = quickbar top-left, outset = 16)
  const qbRect = { left: 314, top: 184, width: 204, height: 36 };
  const qbOcc = ChromeOverlays.computeOverlayElementOcclusion(backTarget, qbRect, occluders, {
    outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
    computeOcclusion,
  });
  assert.equal(qbOcc.occluded, true);
  assert.deepEqual(qbOcc.holes, [{ left: 106, top: -16, right: 220, bottom: 52 }]);
  assert.match(qbOcc.clipPath, /^polygon\(evenodd, -16px -16px, /);

  // Fully covered quickbar -> hole equals full region (entire bar clipped out).
  const fullCoverOcc = ChromeOverlays.computeOverlayElementOcclusion(backTarget, qbRect, [
    { card: frontCard, screenRect: { left: 200, top: 100, width: 500, height: 200 }, z: 40050, order: 1 },
  ], { outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX, computeOcclusion });
  assert.equal(fullCoverOcc.occluded, true);
  assert.deepEqual(fullCoverOcc.holes, [fullCoverOcc.region]);

  // Far occluder -> no occlusion.
  const farOcc = ChromeOverlays.computeOverlayElementOcclusion(backTarget, qbRect, [
    { card: frontCard, screenRect: { left: 950, top: 100, width: 200, height: 200 }, z: 40050, order: 1 },
  ], { outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX, computeOcclusion });
  assert.equal(farOcc.occluded, false);
  assert.equal(farOcc.clipPath, '');

  // 3) Scroll rail slot (viewport origin { left: 0, top: 0 }, outset = 16) with two overlapping higher cards -> disjoint holes
  const railRect = { left: 660, top: 260, width: 22, height: 420 };
  const railOcc = ChromeOverlays.computeOverlayElementOcclusion(backTarget, railRect, [
    ...occluders,
    { card: frontCard2, screenRect: { left: 650, top: 450, width: 200, height: 150 }, z: 40060, order: 3 },
  ], {
    outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
    origin: { left: 0, top: 0 },
    computeOcclusion,
  });
  assert.equal(railOcc.occluded, true);
  assert.ok(railOcc.holes.length >= 1);
  for (let i = 0; i < railOcc.holes.length; i += 1) {
    for (let j = i + 1; j < railOcc.holes.length; j += 1) {
      const a = railOcc.holes[i];
      const b = railOcc.holes[j];
      const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      assert.equal(ix * iy, 0, 'rail slot holes never overlap');
    }
  }
  // Vertical slab merge: [644..650] has y 244..500, [650..698] merges frontCard + frontCard2 to y 244..600.
  assert.deepEqual(railOcc.holes, [{ left: 644, top: 244, right: 650, bottom: 500 }, { left: 650, top: 244, right: 698, bottom: 600 }]);
});

test('6. P1FE controller clips ring, quickbar, and scroll rail slot and recomputes on move, resize, zoom, stacking, chromeless occluder, and OFF', async () => {
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 60, y: 100 }, zoom: 1 };
  const state = { activeEntityId: 'card-back', zoom: 1, pan: camera.pan, cardFullscreen: null, surface: {} };

  const makeCard = (id, cls, geom, { headerClass = 'egd-card-header', withScroller = false } = {}) => {
    const card = doc.createElement('section');
    card.id = id;
    card.className = cls;
    Object.assign(card.style, {
      left: `${geom.left}px`,
      top: `${geom.top}px`,
      width: `${geom.width}px`,
      height: `${geom.height}px`,
      zIndex: String(geom.zIndex),
    });
    card.offsetWidth = geom.width;
    card.offsetHeight = geom.height;
    card.getBoundingClientRect = () => {
      const wl = parseFloat(card.style.left) || 0;
      const wt = parseFloat(card.style.top) || 0;
      const ww = parseFloat(card.style.width) || 0;
      const wh = parseFloat(card.style.height) || 0;
      const l = camera.pan.x + wl * camera.zoom;
      const t = camera.pan.y + wt * camera.zoom;
      const w = ww * camera.zoom;
      const h = wh * camera.zoom;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    };
    if (headerClass) {
      const header = doc.createElement('div');
      header.className = headerClass;
      card.appendChild(header);
    }
    if (withScroller) {
      const scroller = doc.createElement('div');
      scroller.className = 'egd-codex-messages';
      scroller.scrollHeight = 1600;
      scroller.clientHeight = 320;
      scroller.clientWidth = 440;
      card.appendChild(scroller);
    }
    layer.appendChild(card);
    return card;
  };

  const backCard = makeCard('card-back', 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected', {
    left: 120, top: 160, width: 472, height: 380, zIndex: 40015,
  }, { headerClass: 'egd-chat-card-header', withScroller: true });
  const frontCard = makeCard('card-front', 'egd-canvas-card egd-browser-card', {
    left: 360, top: -20, width: 460, height: 420, zIndex: 40050,
  });

  let overlays = null;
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
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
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

  overlays.syncNow();
  await railCtrl.syncImmediate();

  const backRing = () => overlays.getRingForCard('card-back');
  assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(backRing().style.clipPath, /^polygon\(evenodd, /);
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(overlays.quickbar.style.clipPath, /^polygon\(evenodd, /);
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(overlays.railSlot.style.clipPath, /^polygon\(evenodd, /);
  assert.ok(parseInt(overlays.railSlot.style.zIndex, 10) >= 40050, 'clipped rail slot preserves stacking z-index');

  // Move front card away: all three overlays unclip cleanly.
  frontCard.style.left = '1100px';
  overlays.syncNow();
  assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(backRing().style.clipPath, '');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.quickbar.style.clipPath, '');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.railSlot.style.clipPath, '');
  assert.equal(overlays.railSlot.style.zIndex, '');

  // Resize front card: put back near quickbar only (width 180, height 180 -> covers quickbar, misses rail).
  frontCard.style.left = '360px';
  frontCard.style.width = '180px';
  frontCard.style.height = '180px';
  overlays.syncNow();
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', 'resized front card covers quickbar');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', 'narrower front card does not reach rail');

  // Expand front card width & height again -> covers rail too.
  frontCard.style.width = '460px';
  frontCard.style.height = '420px';
  overlays.syncNow();
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');

  // Zoom recomputation across 0.4x / 0.64x / 1x / 2x.
  const clipsByZoom = new Map();
  for (const z of [0.4, 0.64, 1, 2]) {
    camera.zoom = z;
    state.zoom = z;
    overlays.syncNow();
    assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `zoom ${z}: ring occluded`);
    assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `zoom ${z}: quickbar occluded`);
    assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `zoom ${z}: railSlot occluded`);
    clipsByZoom.set(z, overlays.railSlot.style.clipPath);
  }
  assert.equal(new Set(clipsByZoom.values()).size, 4, 'clip-path recomputes distinct screen geometry at 0.4x / 0.64x / 1x / 2x');

  // Quickbar hidden at zoom >= 1x: quickbar clears occlusion while railSlot & ring remain occluded.
  camera.zoom = 1;
  state.zoom = 1;
  overlays.setHideQuickbarAtZoomOne(true);
  overlays.syncNow();
  assert.equal(overlays.quickbar.hidden, true);
  assert.equal(overlays.quickbar.style.clipPath, '');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  overlays.setHideQuickbarAtZoomOne(false);
  overlays.syncNow();

  // Stacking change: raise back card above front card -> all three unclip.
  backCard.style.zIndex = '40080';
  overlays.syncNow();
  assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');

  // Chromeless widget higher than backCard still occludes overlays; hidden clears it.
  const widget = makeCard('widget-chromeless', 'egd-canvas-card egd-widget-chromeless', {
    left: 340, top: 60, width: 320, height: 320, zIndex: 40095,
  }, { headerClass: null });
  widget.dataset.chromeless = 'true';
  overlays.syncNow();
  assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  widget.hidden = true;
  overlays.syncNow();
  assert.equal(backRing().getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');

  // OFF clears clip-path cleanly.
  widget.hidden = false;
  overlays.syncNow();
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  overlays.setEnabled(false);
  assert.equal(overlays.railSlot.style.clipPath, '');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
  assert.equal(overlays.quickbar.style.clipPath, '');

  railCtrl.dispose();
  overlays.destroy();

  // Standalone fallback: without occlusionHelpers (and not coordinated), overlay occlusion is safely skipped (legacy parity).
  const plainDom = createMockDom();
  const plainBack = plainDom.doc.createElement('section');
  plainBack.id = 'card-back';
  plainBack.className = 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected';
  Object.assign(plainBack.style, { left: '120px', top: '160px', width: '472px', height: '380px', zIndex: '40015' });
  plainBack.offsetWidth = 472;
  plainBack.offsetHeight = 380;
  const plainFront = plainDom.doc.createElement('section');
  plainFront.id = 'card-front';
  plainFront.className = 'egd-canvas-card egd-browser-card';
  Object.assign(plainFront.style, { left: '360px', top: '-20px', width: '460px', height: '420px', zIndex: '40050' });
  plainFront.offsetWidth = 460;
  plainFront.offsetHeight = 420;
  plainDom.layer.append(plainBack, plainFront);
  const plainOverlays = ChromeOverlays.createCardChromeOverlaysController({
    window: plainDom.win,
    document: plainDom.doc,
    viewport: plainDom.viewport,
    layer: plainDom.layer,
    chromeLayerHost: plainDom.chromeLayer,
    state: { activeEntityId: 'card-back', zoom: 1, pan: { x: 60, y: 100 }, cardFullscreen: null, surface: {} },
    getCamera: () => ({ pan: { x: 60, y: 100 }, zoom: 1 }),
    initialEnabled: true,
  });
  plainOverlays.syncNow();
  assert.equal(plainOverlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), null);
  assert.equal(plainOverlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), null);
  assert.equal(plainOverlays.getRingForCard('card-back').getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), null);
  plainOverlays.destroy();
});

test('7. P1FE Headless Gecko proof + negative control: overlapping points hit front card, uncovered overlay parts stay interactive across 0.4x / 0.64x / 1x / 2x, observer-driven recompute on move/resize/stacking', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-p1fe-occl-' });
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

    const layerMod = await import(${JSON.stringify(p1feChromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(p1feChromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(p1feScrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(60px, 100px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const back = document.createElement('div');
    back.id = 'card-back';
    back.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    back.style.cssText = 'position:absolute; left:120px; top:160px; width:472px; height:380px; z-index:40015; background: var(--egd-surface-elevated);';
    back.innerHTML =
      '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-chat-card-title">뒤 카드</span></div></div>' +
      '<div class="egd-chat-card-body"><div class="egd-codex-messages" style="height:280px; overflow-y:auto;"><div style="height:1600px; min-height:1600px; flex:none;">긴 대화 내용</div></div></div>';

    const front = document.createElement('div');
    front.id = 'card-front';
    front.className = 'egd-canvas-card egd-desk-window egd-browser-card';
    front.style.cssText = 'position:absolute; left:360px; top:-20px; width:460px; height:420px; z-index:40050; background: var(--egd-surface-elevated);';
    front.innerHTML =
      '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><strong class="egd-card-page-title">앞 카드</strong></div></div>' +
      '<div class="egd-card-body egd-desk-window-body" style="height:100%;"><p>앞 카드 본문</p></div>';

    layer.append(back, front);

    const camera = { pan: { x: 60, y: 100 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-back', cardFullscreen: null, surface: {} };
    const focusClicks = [];
    let overlays = null;
    let railCtrl = null;

    const chromeCtrl = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
      initialEnabled: true,
    });
    railCtrl = railMod.createDeskCardScrollRailController({
      document, window, layer, state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeCtrl.host,
      state,
      getCamera: () => camera,
      enterFocusView: (c) => focusClicks.push(c.id),
      pinToSideDock: () => {},
      closeCard: () => {},
      onRailHostChange: () => { railCtrl.syncGeometry(); railCtrl.sync(); },
      onSyncGeometry: (precomputed) => { railCtrl.syncGeometry(precomputed); },
      occlusionHelpers: {
        computeChromeOcclusion: layerMod.computeChromeOcclusion,
        collectChromeOccluders: layerMod.collectChromeOccluders,
        outset: layerMod.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: layerMod.CARD_CHROME_OCCLUDED_ATTR,
      },
      initialEnabled: true,
    });
    overlays.setFrameCoordinator(chromeCtrl);
    chromeCtrl.setSyncPartner(overlays);

    chromeCtrl.syncNow();
    await railCtrl.syncImmediate();
    chromeCtrl.syncNow();

    const frames = (n = 3) => new Promise((resolve) => {
      const step = (k) => (k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)));
      step(n);
    });
    const intersect = (a, b) => {
      const left = Math.max(a.left, b.left);
      const top = Math.max(a.top, b.top);
      const right = Math.min(a.right, b.right);
      const bottom = Math.min(a.bottom, b.bottom);
      if (right - left < 2 || bottom - top < 2) return null;
      return { left, top, right, bottom };
    };
    const owner = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit) return 'none';
      if (overlays.quickbar.contains(hit)) return 'quickbar';
      if (railCtrl.element.contains(hit)) return 'rail';
      if (front.contains(hit)) return 'front-card';
      const item = hit.closest?.('.egd-card-chrome-item');
      if (item && item.getAttribute('data-card-id') === 'card-front') return 'front-chrome';
      if (back.contains(hit)) return 'back-card';
      if (item) return 'chrome:' + item.getAttribute('data-card-id');
      return hit.id || hit.className || hit.tagName;
    };

    const setCam = async (zoom, panX, panY) => {
      camera.zoom = zoom;
      camera.pan.x = panX;
      camera.pan.y = panY;
      state.zoom = zoom;
      layer.style.transform = 'translate(' + panX + 'px, ' + panY + 'px) scale(' + zoom + ')';
      await frames(3);
      await railCtrl.syncImmediate();
      await frames(2);
    };

    const zoomConfigs = [
      { zoom: 0.4, panX: 260, panY: 200 },
      { zoom: 0.64, panX: 180, panY: 150 },
      { zoom: 1.0, panX: 60, panY: 100 },
      { zoom: 2.0, panX: -260, panY: -140 },
    ];
    const zoomSamples = [];
    for (const cfg of zoomConfigs) {
      await setCam(cfg.zoom, cfg.panX, cfg.panY);
      const fr = front.getBoundingClientRect();
      const qbr = overlays.quickbar.getBoundingClientRect();
      const rr = railCtrl.element.getBoundingClientRect();
      const ring = overlays.getRingForCard('card-back');
      const qbOv = intersect(qbr, fr);
      const railOv = intersect(rr, fr);
      const qbUncoveredX = qbr.left < fr.left - 8 ? (qbr.left + Math.min(qbr.right, fr.left)) / 2 : null;
      const railUncoveredY = rr.bottom > fr.bottom + 8 ? (Math.max(rr.top, fr.bottom) + rr.bottom) / 2 : null;
      zoomSamples.push({
        zoom: cfg.zoom,
        quickbarOccluded: overlays.quickbar.getAttribute('data-chrome-occluded'),
        quickbarClip: getComputedStyle(overlays.quickbar).clipPath,
        quickbarOverlapOwner: qbOv ? owner((qbOv.left + qbOv.right) / 2, (qbOv.top + qbOv.bottom) / 2) : null,
        quickbarUncoveredOwner: qbUncoveredX !== null ? owner(qbUncoveredX, (qbr.top + qbr.bottom) / 2) : null,
        railSlotOccluded: overlays.railSlot.getAttribute('data-chrome-occluded'),
        railSlotClip: getComputedStyle(overlays.railSlot).clipPath,
        railOverlapOwner: railOv ? owner((railOv.left + railOv.right) / 2, (railOv.top + railOv.bottom) / 2) : null,
        railUncoveredOwner: railUncoveredY !== null ? owner((rr.left + rr.right) / 2, railUncoveredY) : null,
        ringOccluded: ring?.getAttribute('data-chrome-occluded') || null,
        ringClip: ring ? getComputedStyle(ring).clipPath : null,
      });
    }

    // Back to 1x: verify uncovered quickbar click and uncovered rail wheel still work.
    await setCam(1.0, 60, 100);
    const fr1 = front.getBoundingClientRect();
    const qbr1 = overlays.quickbar.getBoundingClientRect();
    const rr1 = railCtrl.element.getBoundingClientRect();
    const qbOv1 = intersect(qbr1, fr1);
    const railOv1 = intersect(rr1, fr1);
    const qbOvPt = { x: (qbOv1.left + qbOv1.right) / 2, y: (qbOv1.top + qbOv1.bottom) / 2 };
    const railOvPt = { x: (railOv1.left + railOv1.right) / 2, y: (railOv1.top + railOv1.bottom) / 2 };
    const uncoveredQbHit = document.elementFromPoint((qbr1.left + fr1.left) / 2, (qbr1.top + qbr1.bottom) / 2);
    uncoveredQbHit?.click?.();
    const scroller = back.querySelector('.egd-codex-messages');
    const scrollBefore = scroller.scrollTop;
    const uncoveredRailHit = document.elementFromPoint((rr1.left + rr1.right) / 2, (fr1.bottom + rr1.bottom) / 2);
    uncoveredRailHit?.dispatchEvent?.(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 140 }));
    const scrollAfter = scroller.scrollTop;

    // Observer-driven recompute: move front away -> resize back to cover -> raise back card.
    front.style.left = '1100px';
    await frames(3);
    const afterMove = {
      qbOcc: overlays.quickbar.getAttribute('data-chrome-occluded'),
      railOcc: overlays.railSlot.getAttribute('data-chrome-occluded'),
      ringOcc: overlays.getRingForCard('card-back')?.getAttribute('data-chrome-occluded'),
      qbPtOwner: owner(qbOvPt.x, qbOvPt.y),
      railPtOwner: owner(railOvPt.x, railOvPt.y),
    };

    front.style.left = '200px';
    front.style.width = '340px';
    await frames(3);
    const afterResizeNarrow = {
      qbOcc: overlays.quickbar.getAttribute('data-chrome-occluded'),
      railOcc: overlays.railSlot.getAttribute('data-chrome-occluded'),
      qbPtOwner: owner(qbOvPt.x, qbOvPt.y),
      railPtOwner: owner(railOvPt.x, railOvPt.y),
    };

    front.style.width = '540px';
    await frames(3);
    const afterResizeWide = {
      qbOcc: overlays.quickbar.getAttribute('data-chrome-occluded'),
      railOcc: overlays.railSlot.getAttribute('data-chrome-occluded'),
      qbPtOwner: owner(qbOvPt.x, qbOvPt.y),
      railPtOwner: owner(railOvPt.x, railOvPt.y),
    };

    // Restore original front geometry before stacking test
    front.style.left = '360px';
    front.style.width = '460px';
    back.style.zIndex = '40080';
    await frames(3);
    const afterRaise = {
      qbOcc: overlays.quickbar.getAttribute('data-chrome-occluded'),
      railOcc: overlays.railSlot.getAttribute('data-chrome-occluded'),
      ringOcc: overlays.getRingForCard('card-back')?.getAttribute('data-chrome-occluded'),
      qbPtOwner: owner(qbOvPt.x, qbOvPt.y),
      railPtOwner: owner(railOvPt.x, railOvPt.y),
    };

    // Negative control: put back card behind front again, confirm clipped -> then clear overlay clip-path (reverting P1FE fix) and prove overlap points are stolen back by quickbar & rail.
    back.style.zIndex = '40015';
    await frames(3);
    const withFix = {
      qbOwner: owner(qbOvPt.x, qbOvPt.y),
      railOwner: owner(railOvPt.x, railOvPt.y),
    };
    overlays.quickbar.style.clipPath = '';
    overlays.railSlot.style.clipPath = '';
    const ringEl = overlays.getRingForCard('card-back');
    if (ringEl) ringEl.style.clipPath = '';
    const revertedFix = {
      qbOwner: owner(qbOvPt.x, qbOvPt.y),
      railOwner: owner(railOvPt.x, railOvPt.y),
    };

    railCtrl.dispose();
    overlays.destroy();
    chromeCtrl.destroy();
    return {
      zoomSamples,
      focusClicks,
      scrollDelta: scrollAfter - scrollBefore,
      afterMove,
      afterResizeNarrow,
      afterResizeWide,
      afterRaise,
      withFix,
      revertedFix,
    };
  })()`);

  assert.equal(result.zoomSamples.length, 4);
  for (const s of result.zoomSamples) {
    assert.equal(s.quickbarOccluded, '1', `zoom ${s.zoom}: quickbar occluded`);
    assert.match(s.quickbarClip, /^polygon\(evenodd/, `zoom ${s.zoom}: quickbar clip-path`);
    assert.ok(s.quickbarOverlapOwner === 'front-card' || s.quickbarOverlapOwner === 'front-chrome', `zoom ${s.zoom}: quickbar overlap point hits front (${s.quickbarOverlapOwner})`);
    assert.equal(s.quickbarUncoveredOwner, 'quickbar', `zoom ${s.zoom}: uncovered quickbar stays clickable`);

    assert.equal(s.railSlotOccluded, '1', `zoom ${s.zoom}: railSlot occluded`);
    assert.match(s.railSlotClip, /^polygon\(evenodd/, `zoom ${s.zoom}: railSlot clip-path`);
    assert.equal(s.railOverlapOwner, 'front-card', `zoom ${s.zoom}: rail overlap point hits front card`);
    assert.equal(s.railUncoveredOwner, 'rail', `zoom ${s.zoom}: uncovered rail stays clickable`);

    assert.equal(s.ringOccluded, '1', `zoom ${s.zoom}: ring occluded`);
    assert.match(s.ringClip, /^polygon\(evenodd/, `zoom ${s.zoom}: ring clip-path`);
  }

  assert.deepEqual(result.focusClicks, ['card-back'], 'clicking uncovered quickbar button still triggers action');
  assert.ok(result.scrollDelta > 0, `wheeling uncovered scroll rail still scrolls back card (delta=${result.scrollDelta})`);

  assert.equal(result.afterMove.qbOcc, '0');
  assert.equal(result.afterMove.railOcc, '0');
  assert.equal(result.afterMove.ringOcc, '0');
  assert.equal(result.afterMove.qbPtOwner, 'quickbar');
  assert.equal(result.afterMove.railPtOwner, 'rail');

  assert.equal(result.afterResizeNarrow.qbOcc, '1');
  assert.equal(result.afterResizeNarrow.railOcc, '0');
  assert.equal(result.afterResizeNarrow.qbPtOwner, 'front-card');
  assert.equal(result.afterResizeNarrow.railPtOwner, 'rail');

  assert.equal(result.afterResizeWide.qbOcc, '1');
  assert.equal(result.afterResizeWide.railOcc, '1');
  assert.equal(result.afterResizeWide.qbPtOwner, 'front-card');
  assert.equal(result.afterResizeWide.railPtOwner, 'front-card');

  assert.equal(result.afterRaise.qbOcc, '0');
  assert.equal(result.afterRaise.railOcc, '0');
  assert.equal(result.afterRaise.ringOcc, '0');
  assert.equal(result.afterRaise.qbPtOwner, 'quickbar');
  assert.equal(result.afterRaise.railPtOwner, 'rail');

  // Negative control proof: with fix -> front-card; without clip-path -> stolen by quickbar & rail.
  assert.equal(result.withFix.qbOwner, 'front-card');
  assert.equal(result.withFix.railOwner, 'front-card');
  assert.equal(result.revertedFix.qbOwner, 'quickbar', 'negative control: removing quickbar clip-path reproduces click theft');
  assert.equal(result.revertedFix.railOwner, 'rail', 'negative control: removing railSlot clip-path reproduces click theft');
});

test('8. OVERLAYOCC: quickbar 2-button (jointManaged) <-> 3-button layout transitions preserve exact occlusion clip-path (0 click theft, 0 uncovered close-btn clipping) and bound unmeasured follow-up rAF to 1', async (t) => {
  // Part A: Unit / mock DOM verification of per-layout width cache & bounded 1-shot follow-up rAF
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 60, y: 110 }, zoom: 1 };
  const state = { activeEntityId: 'card-back', zoom: 1, pan: camera.pan, cardFullscreen: null, surface: {} };
  const rafs = [];
  let nextRafId = 1;
  win.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafs.push({ id, fn });
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    const idx = rafs.findIndex(r => r.id === id);
    if (idx >= 0) rafs.splice(idx, 1);
  };
  const flushAllRafs = (maxSteps = 5) => {
    let ran = 0;
    while (rafs.length > 0 && ran < maxSteps) {
      const batch = rafs.splice(0, rafs.length);
      for (const item of batch) item.fn();
      ran += 1;
    }
    return ran;
  };

  const makeCard = (id, cls, geom) => {
    const card = doc.createElement('section');
    card.id = id;
    card.className = cls;
    Object.assign(card.style, {
      left: `${geom.left}px`,
      top: `${geom.top}px`,
      width: `${geom.width}px`,
      height: `${geom.height}px`,
      zIndex: String(geom.zIndex),
    });
    card.offsetWidth = geom.width;
    card.offsetHeight = geom.height;
    card.getBoundingClientRect = () => {
      const l = camera.pan.x + (parseFloat(card.style.left) || 0) * camera.zoom;
      const t = camera.pan.y + (parseFloat(card.style.top) || 0) * camera.zoom;
      const w = (parseFloat(card.style.width) || 0) * camera.zoom;
      const h = (parseFloat(card.style.height) || 0) * camera.zoom;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    };
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    card.appendChild(header);
    layer.appendChild(card);
    return card;
  };

  const backCard = makeCard('card-back', 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected', {
    left: 100, top: 150, width: 472, height: 390, zIndex: 40015,
  });
  // Front card at world left=421 -> screen left=481, overlapping only the right side of the 3-button quickbar (left=294..499).
  const frontCard = makeCard('card-front', 'egd-canvas-card egd-browser-card', {
    left: 421, top: 20, width: 420, height: 420, zIndex: 40050,
  });

  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
    pinToSideDock: () => {},
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
    initialEnabled: true,
  });

  // Mock realistic rendered widths: 123.5px when side-dock btn hidden (2 btns), 204.6px when visible (3 btns).
  overlays.quickbar.getBoundingClientRect = () => {
    const sideBtn = overlays.quickbar.querySelector('[data-action="side-dock"]');
    const w = sideBtn?.hidden ? 123.5 : 204.6;
    const l = parseFloat(overlays.quickbar.style.left) || 0;
    const t = parseFloat(overlays.quickbar.style.top) || 0;
    return { left: l, top: t, width: w, height: 36, right: l + w, bottom: t + 36 };
  };

  // Initial mount: 3-button layout unmeasured -> schedules at most 1 follow-up rAF to measure 204.6px.
  const initialSteps = flushAllRafs(6);
  assert.ok(initialSteps <= 2, `initial unmeasured quickbar settles within 2 rAFs (ran ${initialSteps})`);
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');

  // Switch to jointManaged (2-button layout, 123.5px) and settle its layout cache.
  backCard.dataset.jointManaged = 'true';
  overlays.scheduleSync();
  flushAllRafs(6);
  assert.equal(overlays.quickbar.querySelector('[data-action="side-dock"]').hidden, true);
  assert.equal(overlays.quickbar.style.left, '334px', '2-button quickbar centers using 123.5px width');

  // Hide quickbar, remove jointManaged, and re-activate backCard (3-button layout, 204.6px).
  state.activeEntityId = null;
  backCard.classList.remove('egd-entity-active');
  overlays.syncNow();
  assert.equal(overlays.quickbar.hidden, true);

  delete backCard.dataset.jointManaged;
  state.activeEntityId = 'card-back';
  backCard.classList.add('egd-entity-active');
  overlays.syncNow();
  // On the VERY FIRST frame after re-show, 3-button cached width (204.6px) is used immediately — NOT stale 2-button 123.5px!
  assert.equal(overlays.quickbar.style.left, '294px', '3-button quickbar restores 3-button placement on first frame');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', 'right edge covered by front card is occluded immediately');
  assert.match(overlays.quickbar.style.clipPath, /220\.6px/, 'outer clip region spans full 3-button width (204.6 + 16)');
  assert.equal(rafs.length, 0, 'already-measured 3-button layout requires 0 follow-up rAFs');

  // Even when a mock DOM returns 0 width, unmeasured follow-up rAF never loops infinitely.
  overlays.setEnabled(false);
  overlays.quickbar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 });
  overlays.setEnabled(true);
  const zeroWidthSteps = flushAllRafs(6);
  assert.ok(zeroWidthSteps <= 2, `0-width mock DOM never loops rAFs (ran ${zeroWidthSteps})`);
  assert.equal(rafs.length, 0);

  overlays.destroy();

  // Part B: Headless Gecko real-DOM proof for both right-edge click theft and left-cover close-button clipping
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-overlayocc-layout-' });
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

    const layerMod = await import(${JSON.stringify(p1feChromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(p1feChromeOverlaysDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(60px, 110px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const back = document.createElement('div');
    back.id = 'card-back';
    back.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    back.style.cssText = 'position:absolute; left:100px; top:150px; width:472px; height:390px; z-index:40015; background: var(--egd-surface-elevated);';
    back.innerHTML = '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-chat-card-title">뒤 카드</span></div></div>';

    const front = document.createElement('div');
    front.id = 'card-front';
    front.className = 'egd-canvas-card egd-desk-window egd-browser-card';
    front.style.cssText = 'position:absolute; left:421px; top:20px; width:420px; height:420px; z-index:40050; background: var(--egd-surface-elevated);';
    front.innerHTML = '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><strong class="egd-card-page-title">앞 카드</strong></div></div>';
    layer.append(back, front);

    const camera = { pan: { x: 60, y: 110 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-back', cardFullscreen: null, surface: {} };

    const chromeCtrl = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
      initialEnabled: true,
    });
    const overlaysCtrl = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeCtrl.host,
      state,
      getCamera: () => camera,
      pinToSideDock: () => {},
      occlusionHelpers: {
        computeChromeOcclusion: layerMod.computeChromeOcclusion,
        collectChromeOccluders: layerMod.collectChromeOccluders,
        outset: layerMod.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: layerMod.CARD_CHROME_OCCLUDED_ATTR,
      },
      initialEnabled: true,
    });
    overlaysCtrl.setFrameCoordinator(chromeCtrl);
    chromeCtrl.setSyncPartner(overlaysCtrl);

    const frames = (n = 3) => new Promise((resolve) => {
      const step = (k) => (k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)));
      step(n);
    });
    const classify = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit) return 'none';
      if (overlaysCtrl.quickbar.contains(hit)) return 'quickbar';
      if (front.contains(hit)) return 'front-card';
      return hit.id || hit.className || hit.tagName;
    };
    const intersect = (a, b) => {
      const left = Math.max(a.left, b.left);
      const top = Math.max(a.top, b.top);
      const right = Math.min(a.right, b.right);
      const bottom = Math.min(a.bottom, b.bottom);
      return (right - left >= 2 && bottom - top >= 2) ? { left, top, right, bottom } : null;
    };

    // Start with jointManaged (2-button quickbar) -> measure 2-button width first
    back.dataset.jointManaged = 'true';
    chromeCtrl.syncNow();
    await frames(3);

    // Hide quickbar, clear jointManaged, and re-activate backCard (3-button quickbar) with front covering ONLY right edge
    state.activeEntityId = null;
    back.classList.remove('egd-entity-active', 'egd-entity-selected');
    chromeCtrl.syncNow();
    await frames(2);

    delete back.dataset.jointManaged;
    state.activeEntityId = 'card-back';
    back.classList.add('egd-entity-active', 'egd-entity-selected');
    chromeCtrl.scheduleSync();
    await frames(3);

    const qbrRight = overlaysCtrl.quickbar.getBoundingClientRect();
    const frRight = front.getBoundingClientRect();
    const ovRight = intersect(qbrRight, frRight);
    let rightOverlapFrontHits = 0;
    let rightOverlapTotal = 0;
    if (ovRight) {
      for (let r = 0; r < 5; r += 1) {
        const y = ovRight.top + ((r + 0.5) / 5) * (ovRight.bottom - ovRight.top);
        for (let c = 0; c < 5; c += 1) {
          const x = ovRight.left + ((c + 0.5) / 5) * (ovRight.right - ovRight.left);
          rightOverlapTotal += 1;
          if (classify(x, y) === 'front-card') rightOverlapFrontHits += 1;
        }
      }
    }
    const rightOccluded = overlaysCtrl.quickbar.getAttribute('data-chrome-occluded');

    // Now move front to cover ONLY the left edge of quickbar and verify the uncovered close button stays clickable
    front.style.left = '-59px';
    front.style.width = '320px';
    await frames(3);
    const closeRect = overlaysCtrl.quickbar.querySelector('[data-action="close"]').getBoundingClientRect();
    const closeCenterOwner = classify((closeRect.left + closeRect.right) / 2, (closeRect.top + closeRect.bottom) / 2);
    const closeRightOwner = classify(closeRect.right - 2, (closeRect.top + closeRect.bottom) / 2);

    overlaysCtrl.destroy();
    chromeCtrl.destroy();
    return { rightOccluded, rightOverlapTotal, rightOverlapFrontHits, closeCenterOwner, closeRightOwner };
  })()`);

  assert.equal(geckoRes.rightOccluded, '1', 'expanded 3-button quickbar detects right-edge front overlap');
  assert.equal(geckoRes.rightOverlapTotal, 25);
  assert.equal(geckoRes.rightOverlapFrontHits, 25, '0/25 right-edge overlap points stolen by expanded quickbar');
  assert.equal(geckoRes.closeCenterOwner, 'quickbar', 'uncovered close button center stays clickable');
  assert.equal(geckoRes.closeRightOwner, 'quickbar', 'uncovered close button right edge is not clipped off');
});

test('9. CHROMESMALL (P1FE-r3): quickbar first unmeasured frame uses conservative occlusion width (0 forced layout, 0 wide-bar right click theft, 0 left-occluded button clipping), then converges on frame 2', async (t) => {
  // Part A: Pure before/after equivalence of resolveQuickbarOcclusionWidth
  for (const w of [123.5, 132, 204.6, 212, 310]) {
    assert.equal(
      ChromeOverlays.resolveQuickbarOcclusionWidth(w, { widthMeasured: true }),
      w,
      `measured parity: width=${w} returns exact measured width`,
    );
    assert.equal(
      ChromeOverlays.resolveQuickbarOcclusionWidth(w, { widthMeasured: false }),
      w + ChromeOverlays.CARD_CHROME_QUICKBAR_UNMEASURED_OCCLUSION_PAD_PX,
      `unmeasured conservative width: width=${w} adds pad`,
    );
  }

  // Part B: Mock DOM Frame 1 (BEFORE follow-up rAF) with a wide 300px quickbar (> 212 + 16 = 228px)
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 60, y: 110 }, zoom: 1 };
  const state = { activeEntityId: 'card-back', zoom: 1, pan: camera.pan, cardFullscreen: null, surface: {} };
  const rafs = [];
  let nextRafId = 1;
  win.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafs.push({ id, fn });
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    const idx = rafs.findIndex(r => r.id === id);
    if (idx >= 0) rafs.splice(idx, 1);
  };
  const makeCard = (id, cls, geom) => {
    const card = doc.createElement('section');
    card.id = id;
    card.className = cls;
    Object.assign(card.style, {
      left: `${geom.left}px`,
      top: `${geom.top}px`,
      width: `${geom.width}px`,
      height: `${geom.height}px`,
      zIndex: String(geom.zIndex),
    });
    card.offsetWidth = geom.width;
    card.offsetHeight = geom.height;
    card.getBoundingClientRect = () => {
      const l = camera.pan.x + (parseFloat(card.style.left) || 0) * camera.zoom;
      const t = camera.pan.y + (parseFloat(card.style.top) || 0) * camera.zoom;
      const w = (parseFloat(card.style.width) || 0) * camera.zoom;
      const h = (parseFloat(card.style.height) || 0) * camera.zoom;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    };
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    card.appendChild(header);
    layer.appendChild(card);
    return card;
  };

  // Back card screen rect: left=160, width=472 -> centerX=396 -> fallback 212px placement left=290.
  // Front card at screen left=540 (world left=480) -> relative to quickbar left=290, front starts at x=250 (> old 212+16=228, < real 300px!).
  makeCard('card-back', 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected', {
    left: 100, top: 150, width: 472, height: 390, zIndex: 40015,
  });
  const frontCard = makeCard('card-front', 'egd-canvas-card egd-browser-card', {
    left: 480, top: 20, width: 320, height: 420, zIndex: 40050,
  });

  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
    pinToSideDock: () => {},
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
    initialEnabled: true,
  });
  let qbGbcrCalls = 0;
  overlays.quickbar.getBoundingClientRect = () => {
    qbGbcrCalls += 1;
    const l = parseFloat(overlays.quickbar.style.left) || 0;
    const t = parseFloat(overlays.quickbar.style.top) || 0;
    return { left: l, top: t, width: 300, height: 36, right: l + 300, bottom: t + 36 };
  };

  // Drain ONLY the initial mount rAF (Frame 1) — do NOT run the follow-up measurement rAF yet.
  assert.equal(rafs.length, 1);
  const frame1 = rafs.splice(0, 1)[0];
  frame1.fn();
  assert.equal(qbGbcrCalls, 0, 'Frame 1 performs 0 Phase-2 quickbar gBCR reads (zero forced layout)');
  assert.equal(overlays.quickbar.hidden, false, 'Frame 1 shows quickbar');
  assert.equal(
    overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR),
    '1',
    'Frame 1 detects front card overlapping wide quickbar at +250px (> old 212+16=228px)',
  );
  assert.match(overlays.quickbar.style.clipPath, /388px/, 'Frame 1 outer clip region spans conservative width (212 + 160 + 16)');
  assert.equal(rafs.length, 1, 'Frame 1 schedules exactly 1 follow-up rAF to measure real width');

  // Frame 2: follow-up rAF measures real 300px width and converges outer clip region to 300 + 16 = 316px.
  const frame2 = rafs.splice(0, 1)[0];
  frame2.fn();
  assert.equal(qbGbcrCalls, 1, 'Frame 2 measures quickbar once');
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(overlays.quickbar.style.clipPath, /316px/, 'Frame 2 converges to exact measured outer clip width (300 + 16)');
  assert.equal(rafs.length, 0, 'no further follow-up rAFs after convergence');

  // Verify left-edge overlap on Frame 1 after reset (resize) keeps right end [228..300] inside outer clip box
  frontCard.style.left = '-40px'; // screen left=20, width=320 -> right=340, covering only left [0..50] of quickbar at left=290
  overlays.setEnabled(false);
  overlays.setEnabled(true);
  const resetFrame1 = rafs.splice(0, 1)[0];
  resetFrame1.fn();
  assert.equal(overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1');
  assert.match(overlays.quickbar.style.clipPath, /388px/, 'left-occluded Frame 1 outer polygon keeps uncovered right end up to 388px unclipped');
  overlays.destroy();

  // Part C: Headless Gecko real-DOM Frame 1 proof (immediately after first syncNow, BEFORE any rAF!)
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-p1fe-r3-frame1-' });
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

    const layerMod = await import(${JSON.stringify(p1feChromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(p1feChromeOverlaysDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(60px, 110px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const back = document.createElement('div');
    back.id = 'card-back';
    back.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    back.style.cssText = 'position:absolute; left:100px; top:150px; width:472px; height:390px; z-index:40015; background: var(--egd-surface-elevated);';
    back.innerHTML = '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-chat-card-title">뒤 카드</span></div></div>';

    const front = document.createElement('div');
    front.id = 'card-front';
    front.className = 'egd-canvas-card egd-desk-window egd-browser-card';
    // Screen left = 60 + 476 = 536; quickbar starts at left=290 -> overlap starts at x=+246 (> old 212+16=228!)
    front.style.cssText = 'position:absolute; left:476px; top:20px; width:360px; height:420px; z-index:40050; background: var(--egd-surface-elevated);';
    front.innerHTML = '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><strong class="egd-card-page-title">앞 카드</strong></div></div>';
    layer.append(back, front);

    const camera = { pan: { x: 60, y: 110 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-back', cardFullscreen: null, surface: {} };

    const chromeCtrl = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
      initialEnabled: false,
    });
    const overlaysCtrl = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeCtrl.host,
      state,
      getCamera: () => camera,
      pinToSideDock: () => {},
      occlusionHelpers: {
        computeChromeOcclusion: layerMod.computeChromeOcclusion,
        collectChromeOccluders: layerMod.collectChromeOccluders,
        outset: layerMod.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: layerMod.CARD_CHROME_OCCLUDED_ATTR,
      },
      initialEnabled: false,
    });
    overlaysCtrl.setFrameCoordinator(chromeCtrl);
    chromeCtrl.setSyncPartner(overlaysCtrl);

    // Simulate a wider quickbar (> 270px) such as longer button labels / larger font
    const focusBtn = overlaysCtrl.quickbar.querySelector('[data-action="focus"]');
    const sideBtn = overlaysCtrl.quickbar.querySelector('[data-action="side-dock"]');
    const closeBtn = overlaysCtrl.quickbar.querySelector('[data-action="close"]');
    focusBtn.textContent = 'Focus View Mode';
    sideBtn.textContent = 'Pin to Side Dock';
    closeBtn.textContent = 'Close Card';

    chromeCtrl.setEnabled(true);
    overlaysCtrl.setEnabled(true);

    // Frame 1 ONLY (synchronous first paint, BEFORE follow-up rAF measures real width!)
    chromeCtrl.syncNow();

    const classify = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit) return 'none';
      if (overlaysCtrl.quickbar.contains(hit)) return 'quickbar';
      if (front.contains(hit)) return 'front-card';
      return hit.id || hit.className || hit.tagName;
    };
    const intersect = (a, b) => {
      const left = Math.max(a.left, b.left);
      const top = Math.max(a.top, b.top);
      const right = Math.min(a.right, b.right);
      const bottom = Math.min(a.bottom, b.bottom);
      return (right - left >= 2 && bottom - top >= 2) ? { left, top, right, bottom } : null;
    };

    const qbr1 = overlaysCtrl.quickbar.getBoundingClientRect();
    const fr1 = front.getBoundingClientRect();
    const ov1 = intersect(qbr1, fr1);
    let rightOverlapFrontHits = 0;
    let rightOverlapTotal = 0;
    if (ov1) {
      for (let r = 0; r < 5; r += 1) {
        const y = ov1.top + ((r + 0.5) / 5) * (ov1.bottom - ov1.top);
        for (let c = 0; c < 5; c += 1) {
          const x = ov1.left + ((c + 0.5) / 5) * (ov1.right - ov1.left);
          rightOverlapTotal += 1;
          if (classify(x, y) === 'front-card') rightOverlapFrontHits += 1;
        }
      }
    }
    const frame1Occluded = overlaysCtrl.quickbar.getAttribute('data-chrome-occluded');
    const frame1Width = Math.round(qbr1.width * 10) / 10;

    // Reset cache, move front to cover ONLY left edge, and test Frame 1 uncovered right-most close button
    front.style.left = '-40px';
    front.style.width = '320px';
    overlaysCtrl.setEnabled(false);
    overlaysCtrl.setEnabled(true);
    chromeCtrl.syncNow();
    const closeRect1 = closeBtn.getBoundingClientRect();
    const frame1CloseRightOwner = classify(closeRect1.right - 3, (closeRect1.top + closeRect1.bottom) / 2);

    // Let follow-up rAF measure real width and converge
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const convergedClip = overlaysCtrl.quickbar.style.clipPath;

    overlaysCtrl.destroy();
    chromeCtrl.destroy();
    return { frame1Width, frame1Occluded, rightOverlapTotal, rightOverlapFrontHits, frame1CloseRightOwner, convergedClip };
  })()`);

  assert.ok(geckoRes.frame1Width > 260, `wide quickbar exceeds old 228px bound (measured ${geckoRes.frame1Width}px)`);
  assert.equal(geckoRes.frame1Occluded, '1', 'Gecko Frame 1 occludes wide quickbar right overlap immediately');
  assert.equal(geckoRes.rightOverlapTotal, 25);
  assert.equal(geckoRes.rightOverlapFrontHits, 25, 'Gecko Frame 1: 0/25 click theft on wide quickbar right edge');
  assert.equal(geckoRes.frame1CloseRightOwner, 'quickbar', 'Gecko Frame 1: uncovered close button beyond 228px stays clickable');
  assert.match(geckoRes.convergedClip, /^polygon\(evenodd, /, 'Frame 2 converges to exact measured clip-path');
});

test('10. 화면 위 막대 하나만 쓰면, 앞 카드 위의 빈 자리가 뒤 카드의 고름 테두리를 자르지 않는다', () => {
  const clip = (oneBar, frontTop, initialOcclusionCache) => {
    const { doc, win, viewport, layer, chromeLayer } = createMockDom();
    if (oneBar) doc.documentElement.setAttribute('data-egd-edge-context-bar', '1');
    for (const [id, className, top, zIndex] of [['memo', 'egd-canvas-card egd-entity-active egd-entity-selected', 160, 10], ['table', 'egd-canvas-card', frontTop, 20]]) {
      const card = Object.assign(doc.createElement('section'), { id, className, offsetWidth: 300, offsetHeight: 200 });
      Object.assign(card.style, { left: '200px', top: `${top}px`, width: '300px', height: '200px', zIndex: String(zIndex) });
      card.appendChild(doc.createElement('div')).className = 'egd-card-header';
      layer.appendChild(card);
    }
    const overlays = ChromeOverlays.createCardChromeOverlaysController({
      window: win, document: doc, viewport, layer, chromeLayerHost: chromeLayer, initialEnabled: true, initialOcclusionCache,
      state: { activeEntityId: 'memo', zoom: 1, pan: { x: 0, y: 0 }, cardFullscreen: null, surface: {} },
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
      occlusionHelpers: { computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion, collectChromeOccluders: CardChromeLayer.collectChromeOccluders },
    });
    overlays.syncNow();
    overlays.syncNow(); // and again, from what it kept
    const { clipPath } = overlays.getRingForCard('memo').style;
    overlays.destroy();
    return clipPath;
  };
  for (const kept of [false, true]) {
    assert.match(clip(false, 372, kept), /^polygon/, 'twelve pixels under the memo stands a card with a bar of its own above it');
    assert.equal(clip(true, 372, kept), '');
    assert.match(clip(true, 300, kept), /^polygon/, 'the card itself still lies over the memo');
  }
});
