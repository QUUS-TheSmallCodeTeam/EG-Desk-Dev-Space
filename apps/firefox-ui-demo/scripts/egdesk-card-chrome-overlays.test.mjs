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
