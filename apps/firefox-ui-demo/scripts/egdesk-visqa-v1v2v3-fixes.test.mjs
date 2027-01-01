// 임시 이름(승인 대기): Lane visqa-v1-v2-v3-fixes-1216
// Root-cause regression & negative-mutation proof for visual QA defects V1, V2, V3:
//   V1: Scroll rail height & overlay occlusion rect never exceed card screen height at low zoom (0.25x -> 0px protrusion).
//   V2: W14 / W6 board-region label collision avoidance accounts for Layer 2 card chrome bars (0.4x overlap 1,035.94 -> 0 px²; 1.0x unchanged).
//   V3: Restored missing-member cards (.egd-board-missing, incl. terminal) get Layer 2 chrome bar with drag & close controls (without mutating internal DOM).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const chromeLayerSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');
const overlaysSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');
const scrollRailSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');
const detailPolishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;

function rectOverlapArea(a, b) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0;
}

function createMockDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();

  class MockEl {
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
        _props: new Map(),
        setProperty(k, v) {
          this._props.set(k, String(v));
          this[k] = String(v);
        },
        getPropertyValue(k) {
          return this._props.get(k) ?? this[k] ?? '';
        },
        removeProperty(k) {
          this._props.delete(k);
          delete this[k];
        },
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
        toggle(c, force) {
          const on = force === undefined ? !self._classes.has(c) : Boolean(force);
          if (on) self._classes.add(c);
          else self._classes.delete(c);
          return on;
        },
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
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx > 0 ? this.parentNode.children[idx - 1] : null;
    }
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
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (camel in this.dataset) return String(this.dataset[camel]);
      }
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (camel in this.dataset) return true;
      }
      return this.attrs.has(k);
    }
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
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatch(type, props = {}) {
      const ev = {
        type,
        target: props.target || this,
        button: props.button ?? 0,
        clientX: props.clientX ?? 0,
        clientY: props.clientY ?? 0,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...props,
      };
      let cur = this;
      while (cur) {
        for (const fn of [...(cur.listeners.get(type) || [])]) fn(ev);
        if (ev.stopped) break;
        cur = cur.parentNode;
      }
      return ev;
    }
    click() { return this.dispatch('click'); }
    matches(selector) {
      return String(selector).split(',').map((s) => s.trim()).some((raw) => {
        const s = raw.replace(/^:scope\s*>\s*/, '');
        if (!s) return false;
        if (s === '*') return true;
        const parts = s.split(/(?=[.#\[])/);
        for (const p of parts) {
          if (p.startsWith('.')) {
            if (!this.classList.contains(p.slice(1))) return false;
          } else if (p.startsWith('#')) {
            if (this.id !== p.slice(1)) return false;
          } else if (p.startsWith('[')) {
            const m = p.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            if (!m) return false;
            const val = this.getAttribute(m[1]);
            if (m[2] !== undefined ? val !== m[2] : val == null) return false;
          } else if (p && this.localName !== p.toLowerCase()) {
            return false;
          }
        }
        return true;
      });
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const directOnly = String(selector).trim().startsWith(':scope >');
      const out = [];
      const visit = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) out.push(ch);
          if (!directOnly) visit(ch);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const root = new MockEl('html');
  root.classList.add('egd-design-virtual');
  const viewport = new MockEl('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });
  const layer = new MockEl('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const doc = {
    documentElement: root,
    createElement: (tag) => new MockEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto', opacity: '1' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchWindow(type, props = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn({ type, ...props });
    },
    requestAnimationFrame: (fn) => { fn(0); return 1; },
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };

  return { doc, win, root, viewport, layer, MockEl };
}

test('1. Frozen contracts & EGD-DESIGN-V9-VISQAFIX CSS block hygiene', () => {
  // Frozen helper HTTP file untouched
  const httpDiff = execFileSync('git', ['diff', '--', 'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(httpDiff, '', 'helper/egdesk-desk-http.mjs must have 0B diff');

  // Frozen CSS lines 1..17856 untouched (via git diff --unified=0 line inspection, never git show)
  const cssHunks = execFileSync('git', ['diff', '--unified=0', '--', 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  for (const m of cssHunks.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldStart = Number(m[1]);
    assert.ok(oldStart > 17856, `CSS edit hunk starts at line ${oldStart}, must be > 17856 (frozen range)`);
  }

  // EGD-DESIGN-V9-VISQAFIX block placement, token hygiene, no .egd-board-missing selector leak, registered before CARDEDGE
  const begin = '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */';
  const end = '/* EGD-DESIGN-V9-VISQAFIX-END */';
  const virtualEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const bIdx = surfaceCss.indexOf(begin);
  const eIdx = surfaceCss.indexOf(end);
  const vIdx = surfaceCss.indexOf(virtualEnd);
  assert.ok(bIdx > 0 && eIdx > bIdx && vIdx > eIdx, 'EGD-DESIGN-V9-VISQAFIX sits before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.slice(vIdx + virtualEnd.length).trim(), '', 'nothing follows EGD-DESIGN-VIRTUAL-END');

  const block = surfaceCss.slice(bIdx, eIdx + end.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /egd-board-missing/, 'CSS must use [data-testid="board-missing-member"], never .egd-board-missing');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|!important|outline\s*:\s*none|backdrop-filter/i, 'token-only clean CSS');
  for (const rule of readCssRules(block)) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `selector scoped under :root.egd-design-virtual: ${sel}`);
    }
  }
  assert.match(
    detailPolishTestSrc,
    /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'VISQAFIX',\s*'CARDEDGE'\]/,
    'VISQAFIX registered in EXTRA_STRIP_BLOCK_NAMES right before CARDEDGE',
  );
});

test('2. V1: Scroll rail height & overlay occlusion rect never exceed card screen height at 0.25x (with negative mutation control)', async () => {
  const vp = { left: 0, top: 0, width: 1280, height: 720 };
  // Exact 0.25x telemetry geometry for card-p7-file: screen height = 70.5px (< 80px CARD_CHROME_RAIL_MIN_HEIGHT_PX)
  const shortCard = {
    id: 'card-p7-file',
    style: { left: '462px', top: '96px', width: '398px', height: '282px', zIndex: '40012' },
    getBoundingClientRect: () => ({ left: 535.5, top: 209, width: 99.5, height: 70.5, right: 635, bottom: 279.5 }),
  };
  const cam025 = { pan: { x: 420, y: 185 }, zoom: 0.25 };
  const worldRect025 = { left: 462, top: 96, width: 398, height: 282, zIndex: 40050 };

  const geom = ChromeOverlays.computeScrollRailScreenGeometry(shortCard, vp, cam025);
  const projected = ScrollRail.projectRailScreenGeometryFromWorld(worldRect025, cam025, vp);
  assert.ok(geom, '0.25x rail geometry computed');
  assert.deepEqual(projected, geom, 'projectRailScreenGeometryFromWorld matches computeScrollRailScreenGeometry at 0.25x short card');
  assert.ok(geom.height <= 70.5, `rail height (${geom.height}) must never exceed card screen height (70.5)`);
  assert.equal(geom.height, 70, 'clamped cleanly to floor(70.5) = 70px (0px protrusion)');
  assert.equal(geom.top, 209, 'rail top stays aligned to card top (209px, not shifted up to 204px)');
  assert.ok(geom.top + geom.height <= 279.5, 'rail bottom (279) does not protrude below card bottom (279.5)');

  // Tiny cards also stay strictly <= card height; tall/normal cards stay unchanged
  for (const h of [12, 30, 48, 70.5, 79.9, 80, 130, 168, 420]) {
    const c = {
      id: `card-h-${h}`,
      style: { zIndex: '40010' },
      getBoundingClientRect: () => ({ left: 200, top: 180, width: 120, height: h, right: 320, bottom: 180 + h }),
    };
    const g = ChromeOverlays.computeScrollRailScreenGeometry(c, vp, cam025);
    assert.ok(g, `h=${h}: geometry computed`);
    assert.ok(g.height <= h + 1e-6, `h=${h}: rail height (${g.height}) <= card height (${h})`);
    assert.equal(g.top, 180, `h=${h}: rail top aligned to card top`);
    if (h >= 80) assert.equal(g.height, Math.floor(h + 1e-6), `h=${h}: normal card keeps exact full height`);
  }

  // Controller compact mode & overlay occlusion rect verification at 0.25x
  const { doc, win, viewport, layer } = createMockDom();
  const state = { activeEntityId: 'card-p7-file', zoom: 0.25, pan: cam025.pan, cardFullscreen: null, surface: {} };
  const cardEl = doc.createElement('section');
  cardEl.id = 'card-p7-file';
  cardEl.className = 'egd-canvas-card egd-file-card egd-entity-active';
  Object.assign(cardEl.style, { left: '462px', top: '96px', width: '398px', height: '282px', zIndex: '40012' });
  cardEl.getBoundingClientRect = () => ({ left: 535.5, top: 209, width: 99.5, height: 70.5, right: 635, bottom: 279.5 });
  const header = doc.createElement('div');
  header.className = 'egd-card-header';
  const scroller = doc.createElement('div');
  scroller.className = 'egdesk-file-tree-panel';
  scroller.scrollHeight = 900;
  scroller.clientHeight = 220;
  scroller.clientWidth = 180;
  cardEl.append(header, scroller);

  // Adjacent front card overlapping the rail's X band only at y: 160..192:
  // with shared 16px occlusion outset, OLD 80px rail (top=204 -> outsetTop=188) falsely intersects y:160..192,
  // while NEW clamped 70px rail (top=209 -> outsetTop=193) stays completely clear!
  const frontAbove = doc.createElement('section');
  frontAbove.id = 'card-front-above';
  frontAbove.className = 'egd-canvas-card egd-browser-card';
  Object.assign(frontAbove.style, { left: '600px', top: '10px', width: '100px', height: '100px', zIndex: '40050' });
  frontAbove.getBoundingClientRect = () => ({ left: 640, top: 160, width: 60, height: 32, right: 700, bottom: 192 });
  const frontHeader = doc.createElement('div');
  frontHeader.className = 'egd-card-header';
  frontAbove.appendChild(frontHeader);
  layer.append(cardEl, frontAbove);

  const chromeLayer = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => cam025,
    initialEnabled: true,
  });
  let overlays = null;
  const railCtrl = ScrollRail.createDeskCardScrollRailController({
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
    getCamera: () => cam025,
    onRailHostChange: () => railCtrl.syncGeometry(),
    onSyncGeometry: (geomArg) => railCtrl.syncGeometry(geomArg),
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: 0,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
    initialEnabled: true,
  });
  overlays.setFrameCoordinator(chromeLayer);
  chromeLayer.setSyncPartner(overlays);

  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  assert.equal(railCtrl.element.dataset.visible, '1', 'short 0.25x rail stays visible for scrollable card');
  assert.equal(railCtrl.element.style.height, '70px', 'rendered rail height === 70px (<= 70.5px card height)');
  assert.equal(railCtrl.element.style.top, '209px', 'rendered rail top === 209px');
  assert.equal(railCtrl.element.dataset.compact, '1', 'compact mode enabled below 92px so arrow buttons do not overflow');
  assert.equal(overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', 'clamped 70px rail occlusion box (y:209..279, outsetTop=193) does not falsely intersect y:160..192 card above');

  // Expanding card back to 1.0x clears compact mode
  cardEl.getBoundingClientRect = () => ({ left: 462, top: 96, width: 398, height: 282, right: 860, bottom: 378 });
  await railCtrl.syncImmediate();
  chromeLayer.syncNow();
  assert.equal(railCtrl.element.style.height, '282px', '1.0x rail matches full 282px card height');
  assert.equal(railCtrl.element.dataset.compact, undefined, 'compact mode cleared when height >= 92px');

  railCtrl.dispose();
  overlays.destroy();
  chromeLayer.destroy();

  // Negative mutation control: unpatched 2cdf0cf5 logic (height < minHeight -> height = minHeight) MUST FAIL the exact check
  const mutatedOverlaysSrc = overlaysSrc
    .replace('const effectiveMinHeight = Math.min(minHeight, maxCardHeight);', 'const effectiveMinHeight = minHeight;')
    .replace('let height = Math.min(Math.round(rect.height), maxCardHeight);', 'let height = Math.round(rect.height);');
  assert.notEqual(mutatedOverlaysSrc, overlaysSrc, 'mutation control modified overlays source');
  const unpatchedOverlays = await import(toDataUrl(mutatedOverlaysSrc));
  const buggy = unpatchedOverlays.computeScrollRailScreenGeometry(shortCard, vp, cam025);
  assert.equal(buggy.height, 80, 'unpatched 2cdf0cf5 reproduces 80px height');
  assert.equal(buggy.top, 204, 'unpatched 2cdf0cf5 reproduces 204px shifted top');
  assert.ok(buggy.height > 70.5, 'negative control confirms unpatched code fails railHeight <= cardScreenHeight by +9.5px');
});

test('3. V2: Board region head avoids member card Layer 2 chrome bar at 0.4x (0 px² overlap), keeps 1.0x untouched, and fails on unpatched mutation', () => {
  const w14Match = surfaceJs.match(/\/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/);
  const w6Match = surfaceJs.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/);
  assert.ok(w14Match && w6Match, 'W14 and W6 JS blocks exist in eg-desk-surface.uc.js');

  function runBoardLabelScenario({ w14Block, w6Block = w6Match[0], chromeLayerOn = true, hybridOn = false, memberActive = false, zoom = 0.4, w14Enabled = true, w6Enabled = true }) {
    const { doc, win, root, layer } = createMockDom({ viewportWidth: 1280, viewportHeight: 720 });
    if (chromeLayerOn) root.setAttribute('data-egd-card-chrome-layer', '1');
    if (hybridOn) root.setAttribute('data-egd-n3opt-d', '1');

    const state = {
      codex: {},
      activeEntityId: memberActive ? 'proj-board-b-member-0' : 'card-p7-chat',
      cardFullscreen: null,
      refreshSemanticProjections() {},
    };

    // Exact 02-desk-default-04x vs 01-desk-default-1x geometry from telemetry.json
    const is04 = zoom < 0.5;
    const chatRect = is04
      ? { x: 171.2, y: 156.4, width: 128, height: 168 }
      : { x: 108, y: 96, width: 320, height: 420 };
    const member0Rect = is04
      ? { x: 171.2, y: 438, width: 201.6, height: 121.6 }
      : { x: 108, y: 800, width: 504, height: 304 };
    const member1Rect = is04
      ? { x: 387.2, y: 438, width: 201.6, height: 121.6 }
      : { x: 648, y: 800, width: 504, height: 304 };
    const headBase = is04
      ? { x: 162.4, y: 378.8, width: 126.52, height: 36 }
      : { x: 85, y: 705, width: 126.52, height: 36 };
    const regionRect = is04
      ? { x: 162.4, y: 414.8, width: 435.2, height: 153.6 }
      : { x: 85, y: 741, width: 1088, height: 384 };

    const makeCard = (id, cls, rect, active = false) => {
      const card = doc.createElement('section');
      card.id = id;
      card.className = `egd-canvas-card ${cls}${active ? ' egd-entity-active' : ''}`;
      const hdr = doc.createElement('div');
      hdr.className = cls.includes('egd-chat-card') ? 'egd-chat-card-header' : 'egd-card-header';
      card.appendChild(hdr);
      card.getBoundingClientRect = () => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height, right: rect.x + rect.width, bottom: rect.y + rect.height });
      layer.appendChild(card);
      return card;
    };

    const chatCard = makeCard('card-p7-chat', 'egd-chat-card', chatRect, !memberActive);
    const member0 = makeCard('proj-board-b-member-0', 'egd-widget-card', member0Rect, memberActive);
    const member1 = makeCard('proj-board-b-member-1', 'egd-widget-card', member1Rect, false);

    const region = doc.createElement('div');
    region.id = 'proj-board-b';
    region.className = 'egd-board-region';
    region.getBoundingClientRect = () => ({ left: regionRect.x, top: regionRect.y, width: regionRect.width, height: regionRect.height, right: regionRect.x + regionRect.width, bottom: regionRect.y + regionRect.height });
    const head = doc.createElement('div');
    head.className = 'egd-board-region-head';
    head.getBoundingClientRect = () => {
      const quiet = head.dataset.egdFocusQuietLabelOffset === 'true' && head._egdFocusQuietLabelOffset ? head._egdFocusQuietLabelOffset : null;
      const w6 = head.dataset.egdLandmarkLabelOffset === 'true' && head._egdLandmarkLabelOffset ? head._egdLandmarkLabelOffset : null;
      const applied = quiet || w6 || { tx: 0, ty: 0 };
      const l = headBase.x + (Number(applied.tx) || 0) * zoom;
      const t = headBase.y + (Number(applied.ty) || 0) * zoom;
      return { left: l, top: t, width: headBase.width, height: headBase.height, right: l + headBase.width, bottom: t + headBase.height };
    };
    const title = doc.createElement('button');
    title.className = 'egd-board-region-title';
    title.textContent = '보드 B · 층 비교';
    head.appendChild(title);
    region.appendChild(head);
    layer.appendChild(region);

    const entries = new Map([
      [chatCard, { card: chatCard, level: 'detail', inView: true, rect: chatRect }],
      [member0, { card: member0, level: 'detail', inView: true, rect: member0Rect }],
      [member1, { card: member1, level: 'detail', inView: true, rect: member1Rect }],
    ]);

    const screenLabelsBoardScale = (z) => (chromeLayerOn ? { far: true, scale: 1 / z } : null);
    const w6Api = new Function(
      'state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch',
      'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG',
      `${w6Block}\nreturn { bridgeZoomContentLandmarksField, zoomLandmarksResolveOverlaps, zoomLandmarksResetHead };`,
    )(
      state, doc, win, (t) => doc.createElement(t), () => doc.createElement('i'), SurfaceState,
      null, { isOn: () => true }, () => false, '', () => false, { importESModule: () => null }, console, 'test',
    );
    const w14Api = new Function(
      'state', 'document', 'window', 'SurfaceState', 'designVirtualWatch', 'screenLabelsBoardScale', 'zoomLandmarksResetHead',
      `${w14Block}\nreturn { bridgeFocusViewQuietChromeField, focusViewQuietChromeResolveBoardLabels };`,
    )(
      state, doc, win, SurfaceState, { isOn: () => true }, screenLabelsBoardScale, w6Api.zoomLandmarksResetHead,
    );

    if (w6Enabled) w6Api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
    if (w14Enabled) w14Api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

    if (w6Enabled) {
      w6Api.zoomLandmarksResolveOverlaps({ entries, clusterButtons: new Map(), layer, pan: { x: 128, y: 118 }, zoom, place: () => {} });
    }
    if (w14Enabled) {
      w14Api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer, zoom });
    }

    const finalHeadR = head.getBoundingClientRect();
    const finalHead = { x: finalHeadR.left, y: finalHeadR.top, width: finalHeadR.width, height: finalHeadR.height };
    const barH = hybridOn && zoom <= 0.405 ? (memberActive ? 24 : 6) : 32;
    const member0Bar = { x: member0Rect.x, y: member0Rect.y - barH, width: member0Rect.width, height: barH };
    return {
      head,
      finalHead,
      member0Bar,
      chatRect,
      overlapMember0Bar: rectOverlapArea(finalHead, member0Bar),
      overlapChat: rectOverlapArea(finalHead, chatRect),
    };
  }

  // 1) Patched 0.4x default (W6 + W14 + Layer 2 chrome): overlap drops from 1,035.94 px² -> 0 px² using W14 rounded pill!
  const res04 = runBoardLabelScenario({ w14Block: w14Match[0], zoom: 0.4 });
  assert.equal(res04.overlapMember0Bar, 0, '0.4x board head vs member0 Layer 2 chrome bar overlap must be 0 px²');
  assert.equal(res04.overlapChat, 0, '0.4x shifted board head stays clear of chat card above');
  assert.equal(res04.head.dataset.egdFocusQuietLabelOffset, 'true', 'W14 rounded pill handles offset (no W6 D14 0px square-corner preemption)');
  assert.equal(res04.head.dataset.egdLandmarkLabelOffset, undefined, 'W6 does not pre-empt W14 when W14 is active');

  // 2) Patched 1.0x default: zero layout change (board head already 27px clear above 32px bar)
  const res1x = runBoardLabelScenario({ w14Block: w14Match[0], zoom: 1.0 });
  assert.equal(res1x.overlapMember0Bar, 0, '1.0x overlap is 0 px²');
  assert.equal(res1x.head.dataset.egdFocusQuietLabelOffset, undefined, '1.0x layout remains completely unshifted');
  assert.equal(res1x.finalHead.y, 705, '1.0x head stays at natural y=705');

  // 3) W6 standalone (W14 OFF, W6 ON, Layer 2 chrome ON) at 0.4x: W6 also avoids Layer 2 chrome bar!
  const resW6Only = runBoardLabelScenario({ w14Block: w14Match[0], zoom: 0.4, w14Enabled: false, w6Enabled: true });
  assert.equal(resW6Only.overlapMember0Bar, 0, 'W6 standalone avoids member0 Layer 2 chrome bar (0 px² overlap)');
  assert.equal(resW6Only.head.dataset.egdLandmarkLabelOffset, 'true', 'W6 standalone shifts head cleanly');

  // 4) Layer 2 chrome OFF: no extra bar obstacle injected
  const resChromeOff = runBoardLabelScenario({ w14Block: w14Match[0], chromeLayerOn: false, zoom: 0.4 });
  assert.equal(resChromeOff.head.dataset.egdFocusQuietLabelOffset, undefined, 'chrome layer OFF leaves legacy placement untouched');

  // 5) N3OPT-D low-zoom hybrid at 0.4x: inactive 6px rail clears head (no shift), active 24px bar shifts head to 0 overlap
  const resHybridInactive = runBoardLabelScenario({ w14Block: w14Match[0], hybridOn: true, memberActive: false, zoom: 0.4 });
  assert.equal(resHybridInactive.overlapMember0Bar, 0);
  assert.equal(resHybridInactive.head.dataset.egdFocusQuietLabelOffset, undefined, 'inactive 6px rail leaves head unshifted');
  const resHybridActive = runBoardLabelScenario({ w14Block: w14Match[0], hybridOn: true, memberActive: true, zoom: 0.4 });
  assert.equal(resHybridActive.overlapMember0Bar, 0, 'active 24px compact bar cleared with 0 px² overlap');
  assert.equal(resHybridActive.head.dataset.egdFocusQuietLabelOffset, 'true');

  // 6) Negative mutation control: removing Layer 2 chrome bar obstacles from W14 reproduces the exact 1,035.94 px² overlap!
  const mutatedW14 = w14Match[0].replace(
    /const barBox = focusViewQuietChromeCardChromeBarRect\([^)]*\);\n\s*if \(barBox\) obstacles\.push\(barBox\);/g,
    '/* mutated: unpatched 2cdf0cf5 */',
  );
  assert.notEqual(mutatedW14, w14Match[0], 'mutation control stripped W14 chrome-bar obstacle hook');
  const buggy04 = runBoardLabelScenario({ w14Block: mutatedW14, zoom: 0.4 });
  assert.ok(
    Math.abs(buggy04.overlapMember0Bar - 1035.936) < 0.1,
    `unpatched 2cdf0cf5 reproduces ~1,035.94 px² overlap (got ${buggy04.overlapMember0Bar.toFixed(2)})`,
  );
});

test('4. V3: Restored terminal/missing card (.egd-board-missing) exposes Layer 2 chrome bar with drag & close controls (with negative mutation control)', async () => {
  const { doc, win, viewport, layer } = createMockDom();
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = { activeEntityId: null, zoom: 1, pan: camera.pan, cardFullscreen: null, surface: {} };

  // Build exact .egd-board-missing DOM from eg-desk-surface.uc.js:10278-10299 (zero .egd-card-header inside!)
  const makeMissingCard = (id, { savedType = 'terminal', title = '터미널', isTerminal = true, left = 1260, top = 96, width = 340, height = 250 } = {}) => {
    const card = doc.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-board-missing';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', '보드 구성원 연결 확인');
    card.setAttribute('data-testid', 'board-missing-member');
    Object.assign(card.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, zIndex: '40014' });
    card._savedBoardMember = { type: savedType };
    card.getBoundingClientRect = () => {
      const l = parseFloat(card.style.left) || 0;
      const t = parseFloat(card.style.top) || 0;
      const w = parseFloat(card.style.width) || width;
      const h = parseFloat(card.style.height) || height;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    };
    const strong = doc.createElement('strong');
    strong.textContent = title;
    const p = doc.createElement('p');
    p.textContent = '이전 터미널 연결은 이어지지 않았습니다.';
    const actionBtn = doc.createElement('button');
    actionBtn.setAttribute('data-testid', isTerminal ? 'board-new-terminal' : 'board-member-retry');
    actionBtn.textContent = isTerminal ? '새 터미널 세션 열기' : '다시 확인';
    card.append(strong, p, actionBtn);
    return card;
  };

  const termMissing = makeMissingCard('card-p7-terminal', { left: 400, top: 120 });
  const browserMissing = makeMissingCard('card-missing-browser', {
    savedType: 'browser',
    title: 'example.com/spec',
    isTerminal: false,
    left: 800,
    top: 120,
  });
  layer.append(termMissing, browserMissing);

  // Pure helper parity across EGDeskCardChromeLayer & EGDeskCardChromeOverlays
  assert.equal(CardChromeLayer.detectCardKind(termMissing), 'terminal');
  assert.equal(CardChromeLayer.detectCardKind(browserMissing), 'browser');
  assert.equal(CardChromeLayer.extractCardTitle(termMissing, 'terminal'), '터미널');
  assert.equal(CardChromeLayer.extractCardTitle(browserMissing, 'browser'), 'example.com/spec');
  assert.equal(CardChromeLayer.cardHasVisibleChromeBar(termMissing), true);
  assert.equal(ChromeOverlays.cardHasVisibleChromeBar(termMissing), true, 'Overlays & Layer parity on .egd-board-missing');
  assert.equal(CardChromeLayer.isCardEligibleForChromeLayer(termMissing), true);

  // Monotonic semantic hiding preserved at outline / marker (0.25x)
  for (const sem of ['outline', 'marker']) {
    termMissing.setAttribute('data-egd-semantic-level', sem);
    assert.equal(CardChromeLayer.cardHasVisibleChromeBar(termMissing), false, `sem=${sem} hides bar in Layer`);
    assert.equal(ChromeOverlays.cardHasVisibleChromeBar(termMissing), false, `sem=${sem} hides bar in Overlays`);
  }
  termMissing.removeAttribute('data-egd-semantic-level');

  // Controller lifecycle: drag grip moves card, close button invokes closeCard, no bogus resize handles
  const dirtyReasons = [];
  const closedIds = [];
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    markAgendaDirty: (reason, c) => dirtyReasons.push(`${reason}:${c?.id}`),
    closeCard: (c) => {
      closedIds.push(c.id);
      c.remove();
    },
    initialEnabled: true,
  });
  ctrl.syncNow();

  const termItem = ctrl.getItemForCard('card-p7-terminal');
  assert.ok(termItem, 'restored terminal card gets Layer 2 chrome item');
  assert.equal(termItem.hidden, false);
  assert.equal(termItem.getAttribute('data-card-kind'), 'terminal');
  assert.equal(termItem.querySelector('.egd-card-chrome-title').textContent, '터미널');
  const grip = termItem.querySelector('.egd-card-chrome-grip');
  assert.ok(grip, 'drag grip rendered');
  const closeBtn = termItem.querySelector('.egd-card-chrome-btn-close');
  assert.ok(closeBtn && closeBtn.hidden === false, 'close button visible on restored terminal card');
  assert.equal(closeBtn.getAttribute('aria-label'), '카드 닫기', 'uses existing approved default close label');
  const maxBtn = termItem.querySelector('.egd-card-chrome-btn-max');
  assert.equal(maxBtn.hidden, true, 'no non-existent native maximize button shown');
  for (const hit of termItem.querySelectorAll('.egd-card-chrome-resize')) {
    assert.equal(hit.hidden, true, 'no bogus resize handle on non-resizable .egd-board-missing');
  }

  // Dragging grip moves card and marks agenda dirty
  grip.dispatch('mousedown', { button: 0, clientX: 410, clientY: 100 });
  win.dispatchWindow('mousemove', { clientX: 470, clientY: 145 });
  win.dispatchWindow('mouseup');
  assert.equal(termMissing.style.left, '460px', 'grip drag updates left (+60px)');
  assert.equal(termMissing.style.top, '165px', 'grip drag updates top (+45px)');
  assert.ok(dirtyReasons.includes('move-card:card-p7-terminal'), 'drag commits move-card dirty reason');

  // Clicking Layer 2 close button closes & removes card cleanly
  closeBtn.click();
  assert.deepEqual(closedIds, ['card-p7-terminal'], 'closeCard invoked with restored terminal card');
  assert.equal(termMissing.isConnected, false, 'restored terminal card removed from DOM');
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('card-p7-terminal'), null, 'chrome item cleaned up after close');

  // Replacing .egd-board-missing with a live card sharing the same id cleanly rebuilds the chrome item
  const liveReplacement = doc.createElement('section');
  liveReplacement.id = 'card-missing-browser';
  liveReplacement.className = 'egd-canvas-card egd-browser-card';
  Object.assign(liveReplacement.style, { left: '800px', top: '120px', width: '400px', height: '300px', zIndex: '40014' });
  liveReplacement.getBoundingClientRect = () => ({ left: 800, top: 120, width: 400, height: 300, right: 1200, bottom: 420 });
  const liveHeader = doc.createElement('div');
  liveHeader.className = 'egd-card-header';
  const liveTitle = doc.createElement('span');
  liveTitle.className = 'egd-card-page-title';
  liveTitle.textContent = '실제 브라우저 페이지';
  const liveClose = doc.createElement('button');
  liveClose.className = 'egd-card-dot-close';
  liveHeader.append(liveTitle, liveClose);
  liveReplacement.appendChild(liveHeader);
  browserMissing.remove();
  layer.appendChild(liveReplacement);
  ctrl.syncNow();
  const rebuilt = ctrl.getItemForCard('card-missing-browser');
  assert.ok(rebuilt, 'same-id replacement card retains chrome item');
  assert.equal(rebuilt.querySelector('.egd-card-chrome-title').textContent, '실제 브라우저 페이지', 'chrome item rebuilt for live card');

  // Verify surface wiring passes closeCard to createCardChromeLayerController
  const layerInitIdx = surfaceJs.indexOf('state.cardChromeLayer = chromeLayerModule.createCardChromeLayerController({');
  assert.ok(layerInitIdx > 0);
  const layerInitBlock = surfaceJs.slice(layerInitIdx, layerInitIdx + 1200);
  const closeCardSource = layerInitBlock.match(/closeCard: (\(card\) => [\s\S]*?),\n\s*startPanDrag:/)?.[1];
  assert.ok(closeCardSource, 'closeCard is wired');
  const surfaceClose = (card) => {
    const calls = [];
    const asked = card._backgroundClose && { requestBrowserClose: () => { calls.push('ask'); return false; } };
    new Function('closeCanvasCard', `return ${closeCardSource};`)((c) => calls.push(`close:${c.id}`))({ ...card, ...(asked ? { _backgroundClose: asked } : {}) });
    return calls;
  };
  assert.deepEqual(surfaceClose({ id: 'card-p7-terminal' }), ['close:card-p7-terminal'], '되살린 카드는 바로 닫힌다');
  // 살아 있는 브라우저 카드는 진행 중인 일이 있는지 스스로 확인하고 닫는다. 여기서 먼저 닫아 버리면 묻지 못한다.
  assert.deepEqual(surfaceClose({ id: 'card-browser', _backgroundClose: true }), ['ask']);
  assert.doesNotThrow(() => new Function(`return ${closeCardSource};`)()({ id: 'early' }), 'closeCanvasCard가 아직 없어도 멈추지 않는다');

  ctrl.destroy();

  // Negative mutation control: reverting .egd-board-missing eligibility reproduces barVisible === false!
  const mutatedChromeLayerSrc = chromeLayerSrc
    .replace("return Boolean(card.querySelector?.('.egd-chat-card-header, .egd-card-header') || cl?.contains?.('egd-board-missing'));", "return Boolean(card.querySelector?.('.egd-chat-card-header, .egd-card-header'));")
    .replace("if (card?.classList?.contains?.('egd-board-missing')) return true;\n", '');
  assert.notEqual(mutatedChromeLayerSrc, chromeLayerSrc, 'mutation control reverted V3 chrome eligibility');
  const unpatchedLayer = await import(toDataUrl(mutatedChromeLayerSrc));
  const checkCard = makeMissingCard('card-check-mut', { left: 400, top: 120 });
  layer.appendChild(checkCard);
  assert.equal(unpatchedLayer.cardHasVisibleChromeBar(checkCard), false, 'unpatched 2cdf0cf5 rejects .egd-board-missing');
  assert.equal(unpatchedLayer.isCardEligibleForChromeLayer(checkCard), false, 'negative control confirms unpatched code fails V3');
});
