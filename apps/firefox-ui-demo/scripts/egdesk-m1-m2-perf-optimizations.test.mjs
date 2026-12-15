// Regression tests for Round 20261216 Lane m1-m2-perf-1216:
// 1. apply() runs renderSemanticProjections() + refreshDeskMinimap() before writing inherited
//    viewport/layer CSS custom properties (--egd-camera-*, --egd-board-label-scale).
// 2. renderDeskMinimapWorld() reuses existing board/entity/viewport DOM nodes in place when
//    bounds expand/shift during pan/zoom (0 map.textContent clears, 0 appendChild rebuilds),
//    falls back cleanly via DocumentFragment on structural changes, and matches fresh DOM 100%.
// 3. edgeDotsAvoidCards() fast-paths unobstructed dots and terminates early on first zero-overlap
//    placement while matching the exact original candidate-sort output across 300+ fuzz cases.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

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

function extractApplyText(src) {
  const start = src.indexOf('    function apply() {', src.indexOf('  function installCanvasPanZoom('));
  const end = src.indexOf('    let frame = 0;', start);
  assert.ok(start > 0 && end > start, 'apply() bounds found');
  return src.slice(start, end);
}

test('1. apply() runs semantic projections and minimap BEFORE inherited viewport/layer CSS var writes', () => {
  const applySrc = extractApplyText(surfaceJs);
  const events = [];
  let viewportVarsDirty = false;
  let layerVarsDirty = false;
  let renderSawDirtyVars = false;
  let minimapSawDirtyVars = false;

  const viewport = {
    style: {
      setProperty(name, value) {
        viewportVarsDirty = true;
        events.push(`vp:${name}=${value}`);
      },
    },
  };
  const layer = {
    dataset: {},
    style: {
      set transform(v) { events.push(`layer:transform=${v}`); },
      setProperty(name, value) {
        layerVarsDirty = true;
        events.push(`layer:${name}=${value}`);
      },
    },
  };
  const state = {
    pan: { x: -120, y: 45 },
    zoom: 0.72,
    renderSemanticProjections() {
      renderSawDirtyVars = viewportVarsDirty || layerVarsDirty;
      events.push('renderSemanticProjections');
    },
    cardChromeLayer: {
      isEnabled: () => true,
      syncCameraNow() { events.push('cardChromeLayer.syncCameraNow'); },
    },
    cardChromeOverlays: { isEnabled: () => true },
  };
  const refreshDeskMinimap = () => {
    minimapSawDirtyVars = viewportVarsDirty || layerVarsDirty;
    events.push('refreshDeskMinimap');
  };
  const noop = () => {};
  const apply = new Function(
    'state', 'layer', 'viewport', 'zoomValue', 'SurfaceState',
    'syncReturnButton', 'scheduleEdgeDots', 'syncCardFullscreenLayout',
    'refreshDeskMinimap', 'scheduleViewportBoardSync',
    `${applySrc}\nreturn apply;`,
  )(state, layer, viewport, { textContent: '' }, SurfaceState, noop, noop, noop, refreshDeskMinimap, noop);

  apply();

  assert.equal(renderSawDirtyVars, false, 'renderSemanticProjections must run before inherited CSS var writes');
  assert.equal(minimapSawDirtyVars, false, 'refreshDeskMinimap must run before inherited CSS var writes');

  const idxTransform = events.findIndex((e) => e.startsWith('layer:transform='));
  const idxRender = events.indexOf('renderSemanticProjections');
  const idxMinimap = events.indexOf('refreshDeskMinimap');
  const idxFirstVpVar = events.findIndex((e) => e.startsWith('vp:--egd-camera-'));
  const idxBoardVar = events.findIndex((e) => e.startsWith('layer:--egd-board-label-scale='));
  const idxChromeSync = events.indexOf('cardChromeLayer.syncCameraNow');

  assert.ok(idxTransform >= 0 && idxTransform < idxRender, 'layer.style.transform must still precede renderSemanticProjections');
  assert.ok(idxRender < idxMinimap, 'renderSemanticProjections precedes refreshDeskMinimap');
  assert.ok(idxMinimap < idxFirstVpVar, 'both render & minimap must precede viewport CSS var writes');
  assert.ok(idxFirstVpVar < idxBoardVar, 'viewport CSS vars precede --egd-board-label-scale (preserves perfZoomComposite log order)');
  assert.ok(idxBoardVar < idxChromeSync, 'CSS vars still precede cardChromeLayer.syncCameraNow');
  assert.ok(events.includes('vp:--egd-camera-pan-x=-120px'));
  assert.ok(events.includes('vp:--egd-camera-pan-y=45px'));
  assert.ok(events.includes('vp:--egd-camera-zoom=0.72'));
});

test('2. renderDeskMinimapWorld reuses board/entity/viewport DOM nodes across bounds expansion and matches fresh render', () => {
  const fns = [
    'clampNumber', 'parsePxNumber', 'viewportWorldRect', 'entityWorldRect',
    'minimapTargetAvailable', 'boardRegionWorldRects', 'minimapDeskBounds',
    'minimapDimensionsForBounds', 'applyMinimapDynamicSizing', 'minimapWorldModel',
    'worldRectToMinimapStyle', 'minimapEntityTitle', 'buildMinimapEntityMarker',
    'buildMinimapBoardRegion', 'renderDeskMinimapWorld',
  ].map((n) => extractFunction(surfaceJs, n)).join('\n');

  function createEnv(cardCount = 60, includeBoards = true) {
    const counters = { textClears: 0, mapAppends: 0, markerBuilds: 0, titleQueries: 0, fragAppends: 0 };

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
        this._clientWidth = 320;
        this._clientHeight = 196;
        this.style = Object.create(null);
        this.classList = {
          contains: (c) => this._classes.has(c),
          add: (...cs) => cs.forEach((c) => c && this._classes.add(c)),
          remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
        };
      }
      get id() { return this._id; }
      set id(v) { this._id = String(v || ''); }
      get className() { return [...this._classes].join(' '); }
      set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
      get isConnected() { return true; }
      get textContent() { return this._textContent; }
      set textContent(v) {
        this._textContent = String(v ?? '');
        if (this._textContent === '') {
          if (this.classList.contains('egd-minimap-map')) counters.textClears += 1;
          for (const c of this.children) c.parentNode = null;
          this.children = [];
        }
      }
      get title() { return this._title; }
      set title(v) { this._title = String(v ?? ''); }
      get clientWidth() { return this._clientWidth; }
      get clientHeight() { return this._clientHeight; }
      setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'id') this.id = v; if (k === 'class') this.className = v; }
      getAttribute(k) { return this.attrs.get(k) ?? null; }
      addEventListener() {}
      focus() { doc.activeElement = this; }
      appendChild(child) {
        if (child._isFrag) {
          if (this.classList.contains('egd-minimap-map')) {
            counters.mapAppends += 1;
            counters.fragAppends += 1;
          }
          for (const k of child.children) {
            k.parentNode = this;
            this.children.push(k);
          }
          child.children = [];
          return child;
        }
        if (this.classList.contains('egd-minimap-map')) counters.mapAppends += 1;
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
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
      getClientRects() { return [{ width: 360, height: 300 }]; }
      querySelector(sel) {
        if (this.classList.contains('egd-canvas-card')) counters.titleQueries += 1;
        if (sel === '.egd-card-page-title' && this._pageTitle) return { textContent: this._pageTitle };
        return this.querySelectorAll(sel)[0] || null;
      }
      querySelectorAll(sel) {
        const out = [];
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (node) => {
          for (const c of node.children) {
            if (cls && c.classList.contains(cls)) out.push(c);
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
      for (const [k, v] of Object.entries(props)) {
        if (k.startsWith('aria-') && v != null) n.setAttribute(k, v);
      }
      if (props.class && String(props.class).includes('egd-minimap-entity')) counters.markerBuilds += 1;
      for (const c of children) {
        if (typeof c === 'string') n.textContent += c;
        else if (c) n.appendChild(c);
      }
      return n;
    };

    const cards = [];
    for (let i = 0; i < cardCount; i += 1) {
      const c = new FakeEl('div');
      c.id = `card-${i}`;
      c.className = 'egd-canvas-card';
      c._pageTitle = `카드 제목 #${i}`;
      c.style.left = `${60 + (i % 10) * 396}px`;
      c.style.top = `${70 + Math.floor(i / 10) * 356}px`;
      c.style.width = '360px';
      c.style.height = '300px';
      c.style.zIndex = String(40010 + i);
      if (includeBoards && i < 10) c.dataset.projectionId = 'board-a';
      cards.push(c);
    }

    const regions = new Map();
    const projections = {};
    if (includeBoards) {
      for (const [id, title, x, y, w, h] of [
        ['board-a', '주간 보드 A', 40, 50, 1200, 700],
        ['board-b', '설계 보드 B', 1400, 50, 900, 600],
      ]) {
        const r = new FakeEl('div');
        r.id = id;
        r.className = 'egd-board-region';
        r.style.left = `${x}px`; r.style.top = `${y}px`; r.style.width = `${w}px`; r.style.height = `${h}px`;
        regions.set(id, r);
        projections[id] = { id, title };
      }
    }

    const panel = new FakeEl('div'); panel.id = 'egd-desk-minimap';
    const map = new FakeEl('div'); map.className = 'egd-minimap-map';
    const caption = new FakeEl('div'); caption.className = 'egd-minimap-caption';
    const search = new FakeEl('input'); search.className = 'egd-minimap-search';
    panel.appendChild(map); panel.appendChild(caption); panel.appendChild(search);

    const state = {
      pan: { x: 24, y: 54 }, panTarget: { x: 24, y: 54 }, zoom: 0.72, zoomTarget: 0.72,
      activeEntityId: 'card-0', cardFullscreen: null,
      boards: { projections, activeProjectionId: includeBoards ? 'board-a' : null },
      codex: {},
    };
    const doc = {
      activeElement: null,
      createDocumentFragment() { return { _isFrag: true, children: [], appendChild(c) { this.children.push(c); return c; } }; },
      getElementById: (id) => (id === 'egd-desk-minimap' ? panel : regions.get(id) || null),
      querySelectorAll: (sel) => (sel === '.egd-canvas-card, .egd-canvas-shape' ? cards : []),
    };
    const win = { innerWidth: 1280, innerHeight: 720, getComputedStyle: () => ({ visibility: 'visible' }) };

    const renderDeskMinimapWorld = new Function(
      'state', 'document', 'window', 'SurfaceState', 'el', 'cardLabelForViewportRail', 'CANVAS_SHAPE_TITLES', 'goToMinimapTarget',
      `${fns}\nreturn renderDeskMinimapWorld;`,
    )(state, doc, win, SurfaceState, el, (c) => c.id, {}, () => {});

    const snapshotMap = () => ({
      panelWidth: panel.style.width,
      mapHeight: map.style.height,
      boards: map.querySelectorAll('.egd-minimap-board').map((b) => ({
        id: b.dataset.projectionId,
        active: b.dataset.active,
        style: { left: b.style.left, top: b.style.top, width: b.style.width, height: b.style.height },
        label: b.children[0] ? {
          title: b.children[0].title,
          aria: b.children[0].getAttribute('aria-label'),
          compact: b.children[0].dataset.compact,
          text: b.children[0].textContent,
        } : null,
      })),
      entities: map.querySelectorAll('.egd-minimap-entity').map((e) => ({
        id: e.dataset.entityId,
        className: e.className,
        title: e.title,
        style: { left: e.style.left, top: e.style.top, width: e.style.width, height: e.style.height },
      })),
      viewport: (() => {
        const vp = map.querySelector('.egd-minimap-viewport');
        return vp ? {
          title: vp.title,
          style: { left: vp.style.left, top: vp.style.top, width: vp.style.width, height: vp.style.height },
        } : null;
      })(),
      targets: map._egdeskMinimapTargets,
    });

    return { renderDeskMinimapWorld, panel, map, state, cards, regions, projections, doc, counters, snapshotMap, FakeEl };
  }

  // Initial render: builds 2 boards + 60 entities + 1 viewport via single DocumentFragment append
  const env = createEnv(60, true);
  env.renderDeskMinimapWorld(env.panel);
  assert.equal(env.counters.textClears, 1, 'initial render clears map once');
  assert.equal(env.counters.mapAppends, 1, 'initial render inserts all 63 nodes via 1 DocumentFragment append');
  assert.equal(env.counters.fragAppends, 1);
  assert.equal(env.counters.markerBuilds, 60);
  // Title lookup: 1x per card (not 3x) -> 60 querySelector calls total (each hits first selector .egd-card-page-title)
  assert.equal(env.counters.titleQueries, 60, 'minimapEntityTitle runs once per card per render, not 3x');

  const initialBoardNodes = [...env.map.querySelectorAll('.egd-minimap-board')];
  const initialEntityNodes = [...env.map.querySelectorAll('.egd-minimap-entity')];
  const initialVpNode = env.map.querySelector('.egd-minimap-viewport');
  const firstLabelBtn = initialBoardNodes[0].children[0];
  firstLabelBtn.focus();

  // Pan viewport FAR OUTSIDE card bounds on 10 consecutive frames (bounds expand EVERY frame!)
  // Also flip activeEntityId, activeProjectionId, and cardFullscreen to verify every reused attribute updates.
  env.counters.textClears = 0;
  env.counters.mapAppends = 0;
  env.counters.markerBuilds = 0;
  const sigsSeen = new Set();
  for (let f = 1; f <= 10; f += 1) {
    env.state.pan.x = 200 + f * 90;
    env.state.panTarget.x = env.state.pan.x;
    env.state.pan.y = 180 + f * 60;
    env.state.panTarget.y = env.state.pan.y;
    if (f === 5) {
      env.state.activeEntityId = 'card-7';
      env.state.boards.activeProjectionId = 'board-b';
      env.state.cardFullscreen = { cardId: 'card-3' };
    }
    env.renderDeskMinimapWorld(env.panel);
    sigsSeen.add(env.map._egdeskMinimapWorldSignature);
  }

  assert.equal(sigsSeen.size, 10, 'worldSignature actually changed on all 10 bounds-expanding frames');
  assert.equal(env.counters.textClears, 0, 'bounds-expanding pan must perform 0 map.textContent clears');
  assert.equal(env.counters.mapAppends, 0, 'bounds-expanding pan must perform 0 map.appendChild rebuilds');
  assert.equal(env.counters.markerBuilds, 0, 'bounds-expanding pan must build 0 replacement entity markers');
  assert.equal(env.doc.activeElement, firstLabelBtn, 'keyboard focus on board label button stays intact in place');

  // Verify exact same DOM node references were reused
  const reusedBoardNodes = [...env.map.querySelectorAll('.egd-minimap-board')];
  const reusedEntityNodes = [...env.map.querySelectorAll('.egd-minimap-entity')];
  assert.equal(reusedBoardNodes.length, initialBoardNodes.length);
  for (let i = 0; i < initialBoardNodes.length; i += 1) assert.strictEqual(reusedBoardNodes[i], initialBoardNodes[i]);
  for (let i = 0; i < initialEntityNodes.length; i += 1) assert.strictEqual(reusedEntityNodes[i], initialEntityNodes[i]);
  assert.strictEqual(env.map.querySelector('.egd-minimap-viewport'), initialVpNode);

  // Compare final reused DOM snapshot against a completely fresh uncached environment at identical state!
  const fresh = createEnv(60, true);
  fresh.state.pan = { ...env.state.pan };
  fresh.state.panTarget = { ...env.state.panTarget };
  fresh.state.activeEntityId = env.state.activeEntityId;
  fresh.state.boards.activeProjectionId = env.state.boards.activeProjectionId;
  fresh.state.cardFullscreen = { ...env.state.cardFullscreen };
  fresh.renderDeskMinimapWorld(fresh.panel);

  assert.deepEqual(env.snapshotMap(), fresh.snapshotMap(), 'in-place reused minimap DOM must match fresh uncached render 100%');

  // Structural change (adding a 61st card) cleanly falls back to rebuild via 1 DocumentFragment append
  const extra = new env.FakeEl('div');
  extra.id = 'card-60';
  extra.className = 'egd-canvas-card';
  extra._pageTitle = '새 카드 #60';
  extra.style.left = '2500px'; extra.style.top = '1200px'; extra.style.width = '360px'; extra.style.height = '300px'; extra.style.zIndex = '40100';
  env.cards.push(extra);
  env.renderDeskMinimapWorld(env.panel);
  assert.equal(env.counters.textClears, 1, 'structural entity addition triggers rebuild');
  assert.equal(env.counters.mapAppends, 1, 'structural rebuild inserts via 1 DocumentFragment append');
  assert.equal(env.map.querySelectorAll('.egd-minimap-entity').length, 61);
});

// Exact pre-optimization reference implementation of edgeDotsAvoidCards (pinned for equivalence proof).
function referenceEdgeDotsAvoidCards(dots = [], { cards = [], viewport = null, gutter = 8, step = 6, gap = 26 } = {}) {
  const list = Array.isArray(dots) ? dots : [];
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0) || !list.length) return list;
  const boxes = (Array.isArray(cards) ? cards : []).filter(c => c && [c.left, c.top, c.right, c.bottom].every(Number.isFinite) && c.right > c.left && c.bottom > c.top);
  if (!boxes.length) return list;
  const half = dot => ({ w: dot.type === 'more' || dot.count > 1 ? 22 : 12, h: 12 });
  const area = (dot, x, y) => {
    const { w, h } = half(dot);
    let sum = 0;
    for (const c of boxes) {
      const ox = Math.min(x + w, c.right) - Math.max(x - w, c.left), oy = Math.min(y + h, c.bottom) - Math.max(y - h, c.top);
      if (ox > 0 && oy > 0) sum += ox * oy;
    }
    return sum;
  };
  const vertical = dot => dot.side === 'left' || dot.side === 'right';
  const placed = [];
  const out = new Map();
  const order = [...list].sort((a, b) => (vertical(a) ? a.y : a.x) - (vertical(b) ? b.y : b.x));
  for (const dot of order) {
    const along = vertical(dot) ? 'y' : 'x', across = vertical(dot) ? 'x' : 'y';
    const low = gutter + (along === 'x' ? half(dot).w : half(dot).h), high = (along === 'x' ? viewport.width : viewport.height) - low;
    const apart = value => placed.every(other => other.side !== dot.side || Math.abs(other[along] - value) >= gap);
    const acrossHome = dot[across];
    const acrossGutter = across === 'x' ? (dot.side === 'left' ? gutter + half(dot).w : viewport.width - gutter - half(dot).w) : (dot.side === 'top' ? gutter + half(dot).h : viewport.height - gutter - half(dot).h);
    const candidates = [];
    for (const perp of [...new Set([acrossHome, acrossGutter])]) {
      for (let delta = 0; delta <= Math.max(viewport.width, viewport.height); delta += step) {
        for (const sign of delta === 0 ? [1] : [1, -1]) {
          const value = dot[along] + sign * delta;
          if (value < low || value > high) continue;
          candidates.push({ [along]: value, [across]: perp, delta: delta + (perp === acrossHome ? 0 : 1) });
        }
      }
    }
    const scored = candidates.filter(c => apart(c[along])).map(c => ({ ...c, covered: area(dot, c.x, c.y) }));
    let best = scored.filter(c => c.covered === 0).sort((a, b) => a.delta - b.delta)[0];
    if (!best) best = scored.sort((a, b) => a.covered - b.covered || a.delta - b.delta)[0];
    const moved = best && (best.x !== dot.x || best.y !== dot.y) && area(dot, dot.x, dot.y) > 0 ? { ...dot, x: best.x, y: best.y } : dot;
    placed.push(moved);
    out.set(dot, moved);
  }
  return list.map(dot => out.get(dot) ?? dot);
}

test('3. edgeDotsAvoidCards matches reference output bit-for-bit across 300 fuzz cases (step=6 & step=1) and avoids redundant scans', () => {
  let seed = 20261216;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const sides = ['left', 'right', 'top', 'bottom'];

  for (let tc = 0; tc < 300; tc += 1) {
    const vp = { width: 800 + Math.floor(rand() * 800), height: 500 + Math.floor(rand() * 500) };
    const step = tc % 5 === 0 ? 1 : 6;
    const cardCount = tc % 7 === 0 ? 1 : 2 + Math.floor(rand() * 14);
    const cards = [];
    if (tc % 11 === 0) {
      // Full-edge wall forcing minimum-covered fallback
      cards.push({ left: 0, top: 0, right: vp.width, bottom: vp.height });
    } else {
      for (let i = 0; i < cardCount; i += 1) {
        const l = Math.floor(rand() * vp.width) - 40;
        const t = Math.floor(rand() * vp.height) - 40;
        const w = 60 + Math.floor(rand() * 340);
        const h = 60 + Math.floor(rand() * 280);
        cards.push({ left: l, top: t, right: l + w, bottom: t + h });
      }
    }
    const dotCount = 1 + Math.floor(rand() * 12);
    const dots = [];
    for (let i = 0; i < dotCount; i += 1) {
      const side = sides[Math.floor(rand() * 4)];
      const isMore = rand() < 0.25;
      const x = side === 'left' ? 18 + Math.floor(rand() * 30)
        : side === 'right' ? vp.width - 18 - Math.floor(rand() * 30)
          : 20 + Math.floor(rand() * (vp.width - 40));
      const y = side === 'top' ? 18 + Math.floor(rand() * 30)
        : side === 'bottom' ? vp.height - 18 - Math.floor(rand() * 30)
          : 20 + Math.floor(rand() * (vp.height - 40));
      dots.push({
        key: `d-${i}`, id: `c-${i}`, side, x, y,
        type: isMore ? 'more' : 'view', count: isMore ? 4 : 1,
      });
    }

    const opts = { cards, viewport: vp, step, gutter: 8, gap: 26 };
    const expected = referenceEdgeDotsAvoidCards(dots, opts);
    const actual = ViewportExtras.edgeDotsAvoidCards(dots, opts);
    assert.deepEqual(actual, expected, `fuzz case #${tc} (step=${step}) must match reference bit-for-bit`);
  }

  // Deterministic step=1 tie-break case: (delta=0, acrossGutter) and (delta=1, acrossHome) both have score=1 and covered=0;
  // original stable sort prefers acrossHome (rank 0) over acrossGutter (rank 1).
  {
    const tieDot = [{ key: 'tie', id: 'ct', side: 'right', x: 1240, y: 200, type: 'view', count: 1 }];
    const tieCard = [{ left: 1220, top: 180, right: 1246, bottom: 189 }];
    const tieOpts = { cards: tieCard, viewport: { width: 1280, height: 720 }, step: 1, gutter: 8, gap: 26 };
    const expTie = referenceEdgeDotsAvoidCards(tieDot, tieOpts);
    const actTie = ViewportExtras.edgeDotsAvoidCards(tieDot, tieOpts);
    assert.deepEqual(actTie, expTie, 'step=1 equal-score tie-break must prefer acrossHome over acrossGutter');
    assert.equal(actTie[0].x, 1240, 'acrossHome x preserved on score tie');
    assert.equal(actTie[0].y, 201, 'delta=1 acrossHome wins over delta=0 acrossGutter');
  }

  // Deterministic read-count proof: unobstructed dots inspect each card ONLY once (not ~426x)
  let cardReadsOpt = 0;
  let cardReadsRef = 0;
  const makeTrackedCards = (inc) => Array.from({ length: 20 }, (_, i) => {
    const raw = { left: 200 + (i % 5) * 160, top: 180 + Math.floor(i / 5) * 100, right: 320 + (i % 5) * 160, bottom: 260 + Math.floor(i / 5) * 100 };
    return {
      get left() { inc(); return raw.left; },
      get top() { return raw.top; },
      get right() { return raw.right; },
      get bottom() { return raw.bottom; },
    };
  });
  const clearDots = [
    { key: 'r1', id: 'c1', side: 'right', x: 1260, y: 120, type: 'view', count: 1 },
    { key: 'r2', id: 'c2', side: 'right', x: 1260, y: 220, type: 'view', count: 1 },
    { key: 'b1', id: 'c3', side: 'bottom', x: 120, y: 700, type: 'view', count: 1 },
    { key: 'b2', id: 'c4', side: 'bottom', x: 500, y: 700, type: 'more', count: 12 },
  ];
  const vp = { width: 1280, height: 720 };
  const outOpt = ViewportExtras.edgeDotsAvoidCards(clearDots, { cards: makeTrackedCards(() => { cardReadsOpt += 1; }), viewport: vp });
  const outRef = referenceEdgeDotsAvoidCards(clearDots, { cards: makeTrackedCards(() => { cardReadsRef += 1; }), viewport: vp });
  assert.deepEqual(outOpt, outRef);
  for (let i = 0; i < clearDots.length; i += 1) assert.strictEqual(outOpt[i], clearDots[i], 'unobstructed dot returns original object');
  // 20 cards initial filter (20) + 4 dots * 20 cards (80) = 100 reads vs reference >20,000 reads!
  assert.ok(cardReadsOpt <= 160, `unobstructed fast-path should do <=160 card reads (got ${cardReadsOpt})`);
  assert.ok(cardReadsRef > 10000, `reference does full sweep (got ${cardReadsRef} reads)`);

  // Obstructed dot with an open spot nearby stops early (far fewer reads than full sweep)
  let obsOpt = 0;
  let obsRef = 0;
  const oneObstructed = [{ key: 'r1', id: 'c1', side: 'right', x: 1255, y: 210, type: 'view', count: 1 }];
  const wallBox = (inc) => [{
    get left() { inc(); return 1220; },
    get top() { return 190; },
    get right() { return 1280; },
    get bottom() { return 230; },
  }];
  const obsOutOpt = ViewportExtras.edgeDotsAvoidCards(oneObstructed, { cards: wallBox(() => { obsOpt += 1; }), viewport: vp });
  const obsOutRef = referenceEdgeDotsAvoidCards(oneObstructed, { cards: wallBox(() => { obsRef += 1; }), viewport: vp });
  assert.deepEqual(obsOutOpt, obsOutRef);
  assert.ok(obsOpt < obsRef / 5, `early-exit on first zero-overlap spot must inspect <20% of reference (${obsOpt} vs ${obsRef})`);
});
