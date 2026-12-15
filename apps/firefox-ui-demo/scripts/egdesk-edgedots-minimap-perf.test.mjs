// 임시 이름 (Lane EDGEDOTS): Regression tests for layout-read & forced-layout spike elimination
// across persistentEntityGeometry, renderEdgeDots, refreshDeskMinimap, renderSemanticProjections,
// memoAnchorObserver, and EGDeskCardChromeLayer.getKnownClientRect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
const MinimapLayout = CanvasLayout;

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function extractSection(src, startNeedle, endNeedle, from = 0) {
  const a = src.indexOf(startNeedle, from);
  assert.ok(a >= 0, `expected marker: ${startNeedle}`);
  const b = src.indexOf(endNeedle, a + startNeedle.length);
  assert.ok(b > a, `expected end marker: ${endNeedle}`);
  return src.slice(a, b);
}

function extractFunction(src, name) {
  const re = new RegExp(`^  function ${name}\\(`, 'm');
  const m = re.exec(src);
  assert.ok(m, `expected function ${name}`);
  const start = m.index;
  let i = src.indexOf('(', start);
  let pDepth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { i += 1; break; }
    }
  }
  i = src.indexOf('{', i);
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

test('1. persistentEntityGeometry evaluates offset* lazily when style.* is finite (0 reads on 60 cards)', () => {
  const fnSrc = `${extractFunction(surfaceJs, 'parsePxNumber')}\n${extractFunction(surfaceJs, 'persistentEntityGeometry')}\nreturn persistentEntityGeometry;`;
  const state = { cardFullscreen: null };
  const persistentEntityGeometry = new Function('state', 'cameraBatchEnabled', fnSrc)(state, true);

  let offsetReads = 0;
  const makeCard = (i, omitSize = false) => {
    const card = {
      id: `card-${i}`,
      style: {
        left: `${60 + (i % 10) * 396}px`,
        top: `${70 + Math.floor(i / 10) * 356}px`,
        width: omitSize ? '' : '360px',
        height: omitSize ? '' : '300px',
        zIndex: String(40010 + i),
      },
    };
    for (const [prop, val] of [['offsetLeft', 11], ['offsetTop', 22], ['offsetWidth', 333], ['offsetHeight', 222]]) {
      Object.defineProperty(card, prop, {
        get() { offsetReads += 1; return val; },
      });
    }
    return card;
  };

  for (let i = 0; i < 60; i += 1) {
    const g = persistentEntityGeometry(makeCard(i));
    assert.equal(g.width, 360);
    assert.equal(g.height, 300);
  }
  assert.equal(offsetReads, 0, 'explicit style.* must trigger 0 offset* reads across 60 cards');

  const fallbackCard = makeCard(99, true);
  const gFallback = persistentEntityGeometry(fallbackCard);
  assert.deepEqual({ w: gFallback.width, h: gFallback.height }, { w: 333, h: 222 });
  assert.equal(offsetReads, 2, 'only missing width/height should fall back to offsetWidth/offsetHeight');
});

test('2. renderEdgeDots reuses known card rects (0 card gBCR & 0 offset* on 60 cards) with identical dot DOM', () => {
  const parseSrc = extractFunction(surfaceJs, 'parsePxNumber');
  const geomSrc = extractFunction(surfaceJs, 'persistentEntityGeometry');
  const batchSrc = extractSection(surfaceJs, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const edgeSrc = extractSection(surfaceJs, '    let edgeDotsFrame =', '    state.refreshCanvasEdgeDots =');

  function runEdgeDotsScenario({ cameraBatchOn, useKnownRects }) {
    const counters = { cardGbcr: 0, cardOffsets: 0, dockGbcr: 0, safeCalls: 0, styleWrites: 0 };
    const byId = new Map();
    const state = {
      pan: { x: 24, y: 54 },
      zoom: 0.72,
      cardFullscreen: null,
      surface: {},
      agenda: {},
      cardChromeLayer: null,
    };

    const cards = [];
    for (let i = 0; i < 60; i += 1) {
      const col = i % 10;
      const row = Math.floor(i / 10);
      const x = 60 + col * 396;
      const y = 70 + row * 356;
      const w = 360;
      const h = 300;
      const card = {
        id: `perf-card-memo-${i}`,
        isConnected: true,
        hidden: false,
        dataset: {},
        style: { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, zIndex: String(40010 + i), maxHeight: '' },
        classList: { contains: (c) => c === 'egd-canvas-card' },
        getBoundingClientRect() {
          counters.cardGbcr += 1;
          const left = state.pan.x + x * state.zoom;
          const top = state.pan.y + y * state.zoom;
          return { left, top, right: left + w * state.zoom, bottom: top + h * state.zoom, width: w * state.zoom, height: h * state.zoom };
        },
      };
      for (const k of ['offsetLeft', 'offsetTop', 'offsetWidth', 'offsetHeight']) {
        Object.defineProperty(card, k, { get() { counters.cardOffsets += 1; return 0; } });
      }
      cards.push(card);
      byId.set(card.id, card);
    }

    if (useKnownRects) {
      state.cardChromeLayer = {
        getKnownClientRect(card) {
          const x = parseFloat(card.style.left);
          const y = parseFloat(card.style.top);
          const w = parseFloat(card.style.width);
          const h = parseFloat(card.style.height);
          const left = state.pan.x + x * state.zoom;
          const top = state.pan.y + y * state.zoom;
          return { left, top, right: left + w * state.zoom, bottom: top + h * state.zoom };
        },
      };
    }

    const dockNode = {
      id: 'egd-dock',
      getBoundingClientRect() {
        counters.dockGbcr += 1;
        return { left: 400, top: 668, right: 880, bottom: 712, width: 480, height: 44 };
      },
    };
    byId.set('egd-dock', dockNode);

    const hostChildren = [];
    const edgeDotsHost = {
      appendChild(n) { hostChildren.push(n); return n; },
    };
    const makeDotNode = () => {
      const styleBacking = Object.create(null);
      const attrs = new Map();
      const style = new Proxy(styleBacking, {
        set(t, k, v) { counters.styleWrites += 1; t[k] = v; return true; },
      });
      const n = {
        dataset: {},
        style,
        textContent: '',
        title: '',
        addEventListener() {},
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        remove() {
          const idx = hostChildren.indexOf(n);
          if (idx >= 0) hostChildren.splice(idx, 1);
        },
      };
      return n;
    };

    const layer = { querySelectorAll: () => cards };
    const document = { getElementById: (id) => byId.get(id) || null };
    const window = { innerWidth: 1280, innerHeight: 720, requestAnimationFrame: () => 1, cancelAnimationFrame() {} };

    const api = new Function(
      'state', 'layer', 'document', 'window', 'ViewportExtras', 'CanvasLayout', 'SurfaceKeys', 'SurfaceState',
      'safeViewportRect', 'minimapEntityTitle', 'windowAttentionSets', 'edgeDotsHost', 'el', 'moveCameraToMinimapNode',
      'agentOnsitePresenceOn', 'TAG', 'console',
      `${parseSrc}\n${geomSrc}\n${batchSrc}\n${edgeSrc}\nreturn { renderEdgeDots, setBatch: (en, mv) => { cameraBatchEnabled = en; cameraBatchMoving = mv; cameraBatchInsideTick = mv; }, endBatch: () => cameraBatchEnd() };`,
    )(
      state, layer, document, window, ViewportExtras, CanvasLayout, { windowPriorityRank: () => 2 }, SurfaceState,
      () => { counters.safeCalls += 1; return { left: 12, top: 48, right: 1268, bottom: 656, width: 1256, height: 608 }; },
      (node) => `메모 #${Number(node.id.split('-').pop()) + 1}`,
      () => ({}),
      edgeDotsHost,
      () => makeDotNode(),
      () => {},
      () => false,
      '[TEST]',
      console,
    );

    api.setBatch(cameraBatchOn, false);
    api.renderEdgeDots();
    const snap1 = hostChildren.map((n) => ({
      targetId: n.dataset.targetId, side: n.dataset.side, kind: n.dataset.kind,
      text: n.textContent, title: n.title, aria: n.getAttribute('aria-label'),
      left: n.style.left, top: n.style.top,
    })).sort((a, b) => a.targetId.localeCompare(b.targetId));

    const writesAfterFirst = counters.styleWrites;
    api.renderEdgeDots();
    const writesOnRepeat = counters.styleWrites - writesAfterFirst;

    // Also test moving-glide chrome cache across 3 consecutive ticks
    counters.safeCalls = 0;
    counters.dockGbcr = 0;
    api.setBatch(cameraBatchOn, true);
    api.renderEdgeDots();
    state.pan.x -= 20;
    api.renderEdgeDots();
    state.pan.x -= 20;
    api.renderEdgeDots();
    const movingChromeReads = { safe: counters.safeCalls, dock: counters.dockGbcr };
    api.endBatch();

    return { snap1, counters, writesOnRepeat, movingChromeReads };
  }

  const legacy = runEdgeDotsScenario({ cameraBatchOn: false, useKnownRects: false });
  const fast = runEdgeDotsScenario({ cameraBatchOn: true, useKnownRects: true });

  assert.ok(legacy.snap1.length > 0, 'fixture must produce visible edge dots');
  assert.deepEqual(fast.snap1, legacy.snap1, 'fast path must produce byte-identical edge-dot DOM');
  assert.equal(fast.counters.cardGbcr, 0, 'fast path must trigger 0 card.getBoundingClientRect() calls across 60 cards');
  assert.equal(fast.counters.cardOffsets, 0, 'fast path must trigger 0 offset* reads across 60 cards');
  assert.equal(fast.writesOnRepeat, 0, 'unchanged edge dots must perform 0 redundant style.left/top writes');
  assert.deepEqual(fast.movingChromeReads, { safe: 1, dock: 1 }, 'consecutive moving ticks must read safe/dock chrome only once per glide');
});

test('3. refreshDeskMinimap caches targets during camera glide (0 gCS/gCR, 0 marker rebuilds) and matches full DOM on settle', () => {
  const fns = [
    'clampNumber', 'parsePxNumber', 'viewportWorldRect', 'entityWorldRect',
    'minimapTargetAvailable', 'boardRegionWorldRects', 'minimapDeskBounds',
    'minimapDimensionsForBounds', 'applyMinimapDynamicSizing', 'minimapWorldModel',
    'worldRectToMinimapStyle', 'minimapEntityTitle', 'buildMinimapEntityMarker',
    'buildMinimapBoardRegion', 'renderDeskMinimapWorld', 'buildDeskMinimapEntityRows',
    'refreshDeskMinimap',
  ].map((n) => extractFunction(surfaceJs, n)).join('\n');

  const counters = { gcs: 0, gcr: 0, clientSize: 0, styleWrites: 0, markerBuilds: 0, forcedLayouts: 0 };
  let dirty = false;
  const markWrite = () => { dirty = true; };
  const markRead = () => { if (dirty) { counters.forcedLayouts += 1; dirty = false; } };

  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.inert = false;
      this._textContent = '';
      this._title = '';
      this.scrollTop = 0;
      this._clientWidth = 320;
      this._clientHeight = 196;
      const store = Object.create(null);
      this.style = new Proxy(store, {
        set(t, k, v) { counters.styleWrites += 1; markWrite(); t[k] = v; return true; },
      });
      this.classList = {
        contains: (c) => this._classes.has(c),
        add: (...cs) => { markWrite(); cs.forEach((c) => c && this._classes.add(c)); },
        remove: (...cs) => { markWrite(); cs.forEach((c) => this._classes.delete(c)); },
      };
    }
    get id() { return this._id; }
    set id(v) { this._id = String(v || ''); }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get isConnected() { return true; }
    get textContent() { return this._textContent; }
    set textContent(v) {
      markWrite();
      this._textContent = String(v ?? '');
      if (this._textContent === '') this.children = [];
    }
    get title() { return this._title; }
    set title(v) { markWrite(); this._title = String(v ?? ''); }
    get clientWidth() { counters.clientSize += 1; markRead(); return this._clientWidth; }
    get clientHeight() { counters.clientSize += 1; markRead(); return this._clientHeight; }
    setAttribute(k, v) { markWrite(); this.attrs.set(k, String(v)); if (k === 'id') this.id = v; if (k === 'class') this.className = v; }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    appendChild(child) { markWrite(); child.parentNode = this; this.children.push(child); return child; }
    replaceChildren(...kids) { markWrite(); this.children = []; for (const k of kids) this.appendChild(k); }
    closest(sel) {
      if (sel === '#egd-desk-minimap') {
        let cur = this;
        while (cur) { if (cur.id === 'egd-desk-minimap') return cur; cur = cur.parentNode; }
      }
      return null;
    }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    }
    getClientRects() { counters.gcr += 1; markRead(); return [{ width: 360, height: 300 }]; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (
            (sel === '.egd-minimap-map' && c.classList.contains('egd-minimap-map'))
            || (sel === '.egd-minimap-caption' && c.classList.contains('egd-minimap-caption'))
            || (sel === '.egd-minimap-viewport' && c.classList.contains('egd-minimap-viewport'))
            || (sel === '.egd-minimap-entity' && c.classList.contains('egd-minimap-entity'))
            || (sel === '.egd-minimap-list' && c.classList.contains('egd-minimap-list'))
            || (sel === '.egd-minimap-search-status' && c.classList.contains('egd-minimap-search-status'))
            || (sel === '.egd-minimap-stack' && c.classList.contains('egd-minimap-stack'))
            || (sel === '[data-testid="minimap-search-row"]' && c.dataset.testid === 'minimap-search-row')
          ) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const el = (tag, props = {}, ...children) => {
    const n = new FakeEl(tag);
    if (props.class) n.className = props.class;
    if (props.id) n.id = props.id;
    if (props.title) n.title = props.title;
    if (props.data) Object.assign(n.dataset, props.data);
    if (props.style) Object.assign(n.style, props.style);
    if (props.class && String(props.class).includes('egd-minimap-entity')) counters.markerBuilds += 1;
    for (const c of children) {
      if (typeof c === 'string') n.textContent += c;
      else if (c) n.appendChild(c);
    }
    return n;
  };

  const layer = new FakeEl('div'); layer.id = 'egd-canvas-layer';
  const cards = [];
  for (let i = 0; i < 60; i += 1) {
    const c = new FakeEl('div');
    c.id = `card-${i}`;
    c.className = 'egd-canvas-card';
    c.style.left = `${60 + (i % 10) * 396}px`;
    c.style.top = `${70 + Math.floor(i / 10) * 356}px`;
    c.style.width = '360px';
    c.style.height = '300px';
    c.style.zIndex = String(40010 + i);
    layer.appendChild(c);
    cards.push(c);
  }

  const panel = new FakeEl('div'); panel.id = 'egd-desk-minimap';
  const map = new FakeEl('div'); map.className = 'egd-minimap-map';
  const caption = new FakeEl('div'); caption.className = 'egd-minimap-caption';
  const list = new FakeEl('div'); list.className = 'egd-minimap-list';
  const status = new FakeEl('div'); status.className = 'egd-minimap-search-status';
  panel.appendChild(map); panel.appendChild(caption); panel.appendChild(list); panel.appendChild(status);
  panel._minimapSearch = { query: '', visibleLimit: 24, notice: '', rows: [], signature: '' };

  const state = {
    pan: { x: -400, y: -300 }, panTarget: { x: -400, y: -300 }, zoom: 0.72, zoomTarget: 0.72,
    activeEntityId: 'card-0', cardFullscreen: null, boards: { projections: {}, activeProjectionId: null },
    codex: {}, _minimapGlideMoving: false,
  };
  const document = {
    activeElement: null,
    getElementById: (id) => (id === 'egd-desk-minimap' ? panel : id === 'egd-canvas-layer' ? layer : null),
    querySelectorAll: (sel) => (sel === '.egd-canvas-card, .egd-canvas-shape' ? cards : []),
  };
  const window = {
    innerWidth: 1280, innerHeight: 720,
    getComputedStyle: () => { counters.gcs += 1; markRead(); return { visibility: 'visible' }; },
  };

  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'MinimapLayout', 'el', 'cardLabelForViewportRail',
    'CANVAS_SHAPE_TITLES', 'MINIMAP_SEARCH_PAGE_SIZE', 'goToMinimapTarget',
    `${fns}\nreturn { refreshDeskMinimap };`,
  )(state, document, window, SurfaceState, MinimapLayout, el, (c) => c.id, {}, 24, () => {});

  // 1. Initial full refresh populates map + cache
  api.refreshDeskMinimap();
  const initialMarkers = map.querySelectorAll('.egd-minimap-entity');
  assert.equal(initialMarkers.length, 60);

  // 2. Camera glide pan (10 frames inside bounds): 0 gCS, 0 gCR, 0 clientWidth/Height, 0 marker rebuilds, 0 forced layouts!
  counters.gcs = 0; counters.gcr = 0; counters.clientSize = 0; counters.markerBuilds = 0; counters.forcedLayouts = 0; dirty = false;
  state._minimapGlideMoving = true;
  for (let f = 1; f <= 10; f += 1) {
    state.pan.x -= 15; state.panTarget.x -= 15;
    state.pan.y -= 8; state.panTarget.y -= 8;
    api.refreshDeskMinimap();
  }
  assert.equal(counters.gcs, 0, 'glide frames must perform 0 getComputedStyle reads');
  assert.equal(counters.gcr, 0, 'glide frames must perform 0 getClientRects reads');
  assert.equal(counters.clientSize, 0, 'glide frames with unchanged sizing must reuse cached clientWidth/Height');
  assert.equal(counters.markerBuilds, 0, 'viewport-only pan must NOT destroy/recreate 60 entity markers');
  assert.equal(counters.forcedLayouts, 0, 'glide frames must trigger 0 forced layouts');
  assert.deepEqual(map.querySelectorAll('.egd-minimap-entity'), initialMarkers, 'entity marker DOM nodes must stay identical');

  // 3. Settle: full refresh reconciles cleanly and matches a completely fresh render
  state._minimapGlideMoving = false;
  api.refreshDeskMinimap();
  const settledVp = map.querySelector('.egd-minimap-viewport');
  const settledSnapshot = {
    width: panel.style.width, height: map.style.height, caption: caption.textContent,
    vp: { left: settledVp.style.left, top: settledVp.style.top, width: settledVp.style.width, height: settledVp.style.height, title: settledVp.title },
    entityCount: map.querySelectorAll('.egd-minimap-entity').length,
    rowCount: list.querySelectorAll('[data-testid="minimap-search-row"]').length,
  };
  // Force completely fresh uncached render at exact same pose and compare
  delete panel._minimapGlideTargets;
  delete map._egdeskMinimapSignature;
  delete map._egdeskMinimapWorldSignature;
  delete map._egdeskMinimapClientSize;
  panel._minimapSearch.signature = '';
  api.refreshDeskMinimap();
  const freshVp = map.querySelector('.egd-minimap-viewport');
  const freshSnapshot = {
    width: panel.style.width, height: map.style.height, caption: caption.textContent,
    vp: { left: freshVp.style.left, top: freshVp.style.top, width: freshVp.style.width, height: freshVp.style.height, title: freshVp.title },
    entityCount: map.querySelectorAll('.egd-minimap-entity').length,
    rowCount: list.querySelectorAll('[data-testid="minimap-search-row"]').length,
  };
  assert.deepEqual(settledSnapshot, freshSnapshot, 'settled minimap DOM must exactly match a fresh uncached render');
});

test('4. renderSemanticProjections separates authorVisible reads from writes (<=1 FL on 60 cards) and ignores egd-camera-moving', () => {
  const semanticStart = surfaceJs.indexOf('  function installSemanticZoom(');
  const authorSrc = extractSection(surfaceJs, '    const authorVisible =', '    const briefingFrame =', semanticStart);
  const obsSrc = extractSection(surfaceJs, '    const ancestorVisibilityObserver =', '    coarsePointer?.addEventListener', semanticStart);
  const briefingSrc = extractSection(surfaceJs, '    const setBriefingIdentity =', '    const render = () => {', semanticStart);
  const renderSrc = extractSection(surfaceJs, '    const render = () => {', '    const promoteFocusedCardSemanticDetail =', semanticStart);

  let dirty = false;
  let forcedLayouts = 0;
  let removeTabindexCalls = 0;
  let sourceHiddenWrites = 0;
  let requestCalls = 0;
  const markWrite = () => { dirty = true; };
  const markRead = () => { if (dirty) { forcedLayouts += 1; dirty = false; } };

  const observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.opts = []; observers.push(this); }
    observe(target, opts) { this.opts.push({ target, opts }); }
  }

  const viewport = { className: 'egd-canvas-viewport' };
  const layer = { className: 'egd-canvas-layer' };
  const document = {
    documentElement: { className: 'egd-design-virtual' },
    activeElement: null,
    getElementById: () => null,
  };
  const window = {
    innerWidth: 1280, innerHeight: 720,
    getComputedStyle: () => { markRead(); return { display: 'block', visibility: 'visible' }; },
  };

  const entries = new Map();
  for (let i = 0; i < 60; i += 1) {
    const attrs = new Map();
    let srcHidden = true;
    const proxy = {
      hidden: true,
      dataset: {},
      style: {},
      hasAttribute: (k) => attrs.has(k),
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => { markWrite(); attrs.set(k, String(v)); },
      removeAttribute: (k) => { markWrite(); if (k === 'tabindex') removeTabindexCalls += 1; attrs.delete(k); },
    };
    const source = {
      textContent: '',
      get hidden() { return srcHidden; },
      set hidden(v) { markWrite(); sourceHiddenWrites += 1; srcHidden = Boolean(v); },
    };
    const card = {
      id: `card-${i}`,
      isConnected: true,
      hidden: false,
      dataset: {},
      style: { left: `${i * 400}px`, top: '70px', width: '360px', height: '300px', zIndex: String(40010 + i) },
      closest: () => null,
      getAttribute: () => null,
      hasAttribute: () => false,
      getClientRects: () => { markRead(); return [{ width: 360, height: 300 }]; },
      querySelector: () => null,
    };
    entries.set(card, {
      card, proxy, kind: 'memo', level: 'detail', visibilityDirty: true, authorVisible: true,
      bodyFontPx: 14, label: { textContent: `메모 #${i}` }, source, icon: { textContent: '', replaceChildren() {} },
      defaultIcon: {}, briefingIdentity: null, briefingNumber: null,
    });
  }

  const state = { zoom: 1, pan: { x: 0, y: 0 }, codex: {}, cardFullscreen: null };
  const api = new Function(
    'window', 'document', 'viewport', 'layer', 'state', 'entries', 'clusterButtons', 'MutationObserver',
    'SurfaceState', 'coarsePointer', 'detailWidth', 'detailHeight', 'typeLabels', 'titleFor', 'syncEntries',
    'isCardFullscreen', 'screenRect', 'restoreBriefingReadingFocus', 'syncProjectionAccessibility',
    'syncReadingViewport', 'watchReadingGeometry', 'request',
    `${authorSrc}\n${obsSrc}\n${briefingSrc}\n${renderSrc}\nreturn { render };`,
  )(
    window, document, viewport, layer, state, entries, new Map(), FakeMO,
    SurfaceState, null, 240, 180, {}, (e) => `메모 #${e.card.id.split('-')[1]}`, () => {},
    () => false, () => ({ x: 0, y: 0, width: 360, height: 300 }), () => {}, () => {},
    () => null, () => {}, () => { requestCalls += 1; },
  );

  // Full render with all 60 entries visibilityDirty=true must separate reads before writes -> 0 forced layouts
  dirty = false;
  api.render();
  assert.equal(forcedLayouts, 0, 'Phase 1 authorVisible read + guarded writes must yield 0 forced layouts across 60 cards');
  assert.equal(removeTabindexCalls, 0, 'setBriefingIdentity must not call removeAttribute(tabindex) when absent');
  assert.equal(sourceHiddenWrites, 0, 'entry.source.hidden must not be rewritten when unchanged');

  // Toggling egd-camera-moving on viewport must NOT dirty visibilityDirty or schedule render
  viewport.className = 'egd-canvas-viewport egd-camera-moving';
  observers[0].cb([{ target: viewport, attributeName: 'class', oldValue: 'egd-canvas-viewport' }]);
  assert.equal(requestCalls, 0, 'egd-camera-moving class toggle must not trigger ancestorVisibilityObserver request()');
  for (const entry of entries.values()) {
    assert.equal(entry.visibilityDirty, false, 'egd-camera-moving toggle must not dirty card visibilityDirty');
  }

  // Real visibility class change still dirties and requests render
  viewport.className = 'egd-canvas-viewport egd-other-mode';
  observers[0].cb([{ target: viewport, attributeName: 'class', oldValue: 'egd-canvas-viewport egd-camera-moving' }]);
  assert.equal(requestCalls, 1, 'non-camera-moving class changes must still trigger ancestorVisibilityObserver');
});

test('5. EGDeskCardChromeLayer.getKnownClientRect returns exact projected client rect with 0 gBCR calls', () => {
  let cardGbcr = 0;
  let vpGbcr = 0;
  const byId = new Map();
  class MockNode {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.attrs = new Map();
      this.style = { setProperty(k, v) { this[k] = String(v); }, removeProperty(k) { delete this[k]; } };
      this.hidden = false;
      this.classList = {
        add: (...cs) => cs.forEach((c) => c && this._classes.add(c)),
        remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
      };
    }
    get id() { return this._id; }
    set id(v) { this._id = v; if (v) byId.set(v, this); }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get parentElement() { return this.parentNode; }
    get isConnected() { return true; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'id') this.id = v; }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    insertBefore(c) { return this.appendChild(c); }
    remove() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector(sel) {
      if (sel.includes('egd-card-header')) return this._header || null;
      return null;
    }
    querySelectorAll(sel) {
      if (sel && sel.includes('egd-canvas-card')) return this.children.filter((c) => c.classList.contains('egd-canvas-card'));
      return [];
    }
  }

  const doc = {
    documentElement: new MockNode('html'),
    createElement: (t) => new MockNode(t),
    getElementById: (id) => byId.get(id) || null,
  };
  doc.documentElement.classList.add('egd-design-virtual');
  const viewport = doc.createElement('div'); viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => { vpGbcr += 1; return { left: 10, top: 20, width: 1280, height: 720, right: 1290, bottom: 740 }; };
  const layer = doc.createElement('div'); layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);

  const camera = { pan: { x: 24, y: 54 }, zoom: 0.72 };
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;

  const card = doc.createElement('div');
  card.id = 'card-known-1';
  card.className = 'egd-canvas-card egd-memo-card';
  card.style.left = '100px'; card.style.top = '200px'; card.style.width = '360px'; card.style.height = '300px';
  card._header = doc.createElement('div');
  card.getBoundingClientRect = () => {
    cardGbcr += 1;
    const left = 10 + camera.pan.x + 100 * camera.zoom;
    const top = 20 + camera.pan.y + 200 * camera.zoom;
    return { left, top, width: 360 * camera.zoom, height: 300 * camera.zoom, right: left + 360 * camera.zoom, bottom: top + 300 * camera.zoom };
  };
  layer.appendChild(card);

  const win = {
    innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    MutationObserver: class { observe() {} disconnect() {} },
  };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer,
    state: { pan: camera.pan, zoom: camera.zoom, cardFullscreen: null },
    getCamera: () => ({ pan: { ...camera.pan }, zoom: camera.zoom }),
    initialEnabled: true,
    isLookOn: () => true,
  });
  ctrl.syncNow();

  // Move camera and verify getKnownClientRect projects accurately with 0 gBCR
  camera.pan.x = -120; camera.pan.y = 80; camera.zoom = 1.25;
  layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  cardGbcr = 0; vpGbcr = 0;
  const known = ctrl.getKnownClientRect(card);
  assert.equal(cardGbcr, 0, 'getKnownClientRect must not call card.getBoundingClientRect');
  assert.equal(vpGbcr, 0, 'getKnownClientRect must not call viewport.getBoundingClientRect');
  assert.deepEqual(known, {
    left: 10 + (-120) + 100 * 1.25,
    top: 20 + 80 + 200 * 1.25,
    right: 10 + (-120) + 100 * 1.25 + 360 * 1.25,
    bottom: 20 + 80 + 200 * 1.25 + 300 * 1.25,
  });

  // Changing card style invalidates cache -> returns null so caller falls back safely
  card.style.width = '500px';
  assert.equal(ctrl.getKnownClientRect(card), null, 'stale cardGeometrySignature must return null');
  ctrl.destroy();
});

test('6. memoAnchorObserver hoists memoAnchorCandidates once per flush instead of once per memo card', () => {
  const obsSrc = extractFunction(surfaceJs, 'ensureMemoAnchorObserver');
  const posSrc = extractFunction(surfaceJs, 'syncMemoCardPosition');
  assert.match(obsSrc, /const sharedCandidates = full \? memoAnchorCandidates\(\) : null;/);
  assert.match(obsSrc, /syncMemoCardPosition\(root, sharedCandidates\)/);
  assert.match(posSrc, /function syncMemoCardPosition\(root, precomputedCandidates = null\)/);
  assert.match(posSrc, /Array\.isArray\(precomputedCandidates\) \? precomputedCandidates : memoAnchorCandidates\(\)/);
});
