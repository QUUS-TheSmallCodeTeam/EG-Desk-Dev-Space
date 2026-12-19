// Wave 43: Unconditional Pan/Zoom Zero-Reflow Perf + Top-Rail macOS Fit-to-Screen Fixes
// Verifies:
//   Deliverable 1 (4 unconditional pan/zoom bottlenecks):
//     1. syncZoomOutControlScaleCss quantizes on 1.04^k ladder during motion, skips unchanged writes,
//        eliminates :root restyle storm during glide, and writes exact values on settle / >= 0.65 reset.
//     2. EGDeskEntityFrames.sys.mjs syncZoomLod / positionFlowLabels / syncFlowEdges execute 0 forced
//        synchronous layout queries (offsetWidth/offsetHeight/clientWidth/clientHeight/getBoundingClientRect)
//        under throwing-getter guards across meso<->macro LOD crossings and inverse-zoom label rescaling.
//     3. Phase 2 onSyncGeometry defers positionAttentionNoticeClearOfChrome(att) during active camera glide
//        into a single coalesced settle callback (0 sync reflows during glide, 1 reposition on settle).
//     4. Active camera motion pauses live frosted backdrop-filter on open overlays (restoring on settle)
//        and EGD-DESIGN-V9-VISQAFIX adds contain: layout style on #egd-card-chrome-layer/.egd-card-chrome-item
//        plus sibling camera-moving opaque surface stabilization using approved tokens only.
//   Deliverable 2 (3 #egd-desk-rail macOS double-click fit-to-screen bugs):
//     1. rail dblclick ignores non-zero ev.button, excludes all interactive/popover descendants,
//        and calls preventDefault + stopPropagation + stopImmediatePropagation.
//     2. handleWindowControl('fit') never synchronously calls moveTo/resizeTo right after window.maximize(),
//        debounces rapid re-entrant triggers (< 120ms), and uses a single cancellable 80ms fallback check.
//     3. Startup/session-restored near-fit window (STATE_NORMAL, null _egdFitRestoreBounds) cleanly
//        un-fits to a centered 84% fallback rect (min 960x640, bounded by availW x availH) instead of no-op restore().
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as ZoomOutControls from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');

const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

function extractDeclaration(src, name) {
  const re = new RegExp(`^  function ${name}\\b`, 'm');
  const m = src.match(re);
  assert.ok(m, `expected function ${name}`);
  const start = m.index;
  let i = src.indexOf('(', start);
  let pDepth = 0;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '(') pDepth += 1;
    else if (ch === ')') {
      pDepth -= 1;
      if (pDepth === 0) { i += 1; break; }
    }
  }
  i = src.indexOf('{', i);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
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
    if (ch === '\'' || ch === '"' || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function makeFakeEntityDoc() {
  function makeClassList() {
    const set = new Set();
    return {
      add(...names) { for (const n of names) if (n) set.add(n); },
      remove(...names) { for (const n of names) set.delete(n); },
      contains(name) { return set.has(name); },
      toggle(name, force) {
        const on = force === undefined ? !set.has(name) : Boolean(force);
        if (on) set.add(name);
        else set.delete(name);
        return on;
      },
      toArray() { return Array.from(set); },
    };
  }
  const doc = {
    defaultView: {
      CustomEvent: class FakeCustomEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.bubbles = Boolean(init.bubbles);
          this.cancelable = Boolean(init.cancelable);
          this.detail = init.detail;
        }
      },
    },
  };
  function createElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: doc,
      style: {},
      dataset: {},
      hidden: false,
      parentNode: null,
      isConnected: true,
      children,
      childNodes: children,
      get firstChild() { return children[0] || null; },
      get textContent() {
        return children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
      },
      set textContent(val) {
        children.length = 0;
        if (val !== undefined && val !== null && String(val) !== '') children.push(String(val));
      },
      get className() { return el.classList.toArray().join(' '); },
      set className(val) {
        for (const existing of el.classList.toArray()) el.classList.remove(existing);
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) el.classList.add(part);
      },
      setAttribute(name, value) {
        const key = String(name);
        const str = String(value);
        attrs.set(key, str);
        if (key === 'class') el.className = str;
        if (key === 'hidden') el.hidden = true;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = str;
        }
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) {
        const key = String(name);
        attrs.delete(key);
        if (key === 'hidden') el.hidden = false;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete el.dataset[camel];
        }
      },
      appendChild(child) {
        if (child == null || child === false) return child;
        if (typeof child === 'object') {
          if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild(child);
          child.parentNode = el;
        }
        children.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) el.appendChild(n); },
      replaceChildren(...nodes) {
        for (const c of children) if (c && typeof c === 'object') c.parentNode = null;
        children.length = 0;
        for (const n of nodes) el.appendChild(n);
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
        el.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      querySelectorAll(sel) {
        const out = [];
        const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (node) => {
          if (!node || typeof node !== 'object') return;
          if (testIdMatch && node.dataset?.testid === testIdMatch[1]) out.push(node);
          else if (cls && node.classList?.contains(cls)) out.push(node);
          for (const c of node.children || []) walk(c);
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    };
    el.classList = makeClassList();
    return el;
  }
  doc.createElement = createElement;
  doc.createElementNS = (_ns, tag) => createElement(tag);
  doc.body = createElement('body');
  doc.documentElement = createElement('html');
  doc.documentElement.appendChild(doc.body);
  return doc;
}

// ============================================================================
// Deliverable 1.1: syncZoomOutControlScaleCss zero-:root-restyle-storm during glide
// ============================================================================
test('D1.1: syncZoomOutControlScaleCss quantizes on 1.04^k during motion, avoids :root writes mid-glide, and settles exact', () => {
  const rootWrites = [];
  const vpWrites = [];
  const rootAttrs = new Map();
  const vpClasses = new Set();

  const rootEl = {
    style: {
      _map: new Map(),
      setProperty(k, v) { this._map.set(k, String(v)); rootWrites.push({ k, v: String(v) }); },
      getPropertyValue(k) { return this._map.get(k) || ''; },
    },
    setAttribute(k, v) { rootAttrs.set(k, String(v)); },
    removeAttribute(k) { rootAttrs.delete(k); },
    getAttribute(k) { return rootAttrs.has(k) ? rootAttrs.get(k) : null; },
  };
  const viewport = {
    id: 'egd-canvas-viewport',
    classList: {
      add: (c) => vpClasses.add(c),
      remove: (c) => vpClasses.delete(c),
      contains: (c) => vpClasses.has(c),
    },
    style: {
      _map: new Map(),
      setProperty(k, v) { this._map.set(k, String(v)); vpWrites.push({ k, v: String(v) }); },
      getPropertyValue(k) { return this._map.get(k) || ''; },
    },
  };
  const doc = {
    documentElement: rootEl,
    getElementById: (id) => (id === 'egd-canvas-viewport' ? viewport : null),
  };

  const state = { _minimapGlideMoving: false, _focusStageTransitionInFlight: false };
  const fnSrc = extractDeclaration(surfaceJs, 'syncZoomOutControlScaleCss');
  const syncZoomOutControlScaleCss = new Function(
    'document', 'state', 'ZoomOutControls',
    `let lastZoomControlScaleStr = ''; let lastZoomControlActive = null;\n${fnSrc}\nreturn syncZoomOutControlScaleCss;`,
  )(doc, state, ZoomOutControls);

  // Initial rest at 1.0x
  syncZoomOutControlScaleCss(1.0, viewport);
  assert.equal(rootEl.style.getPropertyValue('--egd-zoom-control-scale'), '1');
  assert.equal(viewport.style.getPropertyValue('--egd-zoom-control-scale'), '1');
  assert.equal(rootEl.getAttribute('data-egd-zoom-controls'), null);
  rootWrites.length = 0;
  vpWrites.length = 0;

  // Simulate 30-frame zoom glide from 0.648 down to 0.460 while camera is moving
  vpClasses.add('egd-camera-moving');
  state._minimapGlideMoving = true;
  const glideSteps = 30;
  for (let i = 0; i < glideSteps; i += 1) {
    const z = 0.648 - (i / (glideSteps - 1)) * (0.648 - 0.46);
    syncZoomOutControlScaleCss(z, viewport, { moving: true });
  }

  // Zero :root CSS variable writes during the entire 30-frame glide!
  assert.equal(rootWrites.length, 0, `expected 0 :root style writes during active glide, got ${rootWrites.length}`);
  // Viewport writes must be quantized far below 30 frames (0.648 -> 0.46 spans ~9 steps of 1.04^k)
  assert.ok(vpWrites.length > 0 && vpWrites.length <= 12,
    `expected quantized viewport writes (<= 12 for 30 frames), got ${vpWrites.length}`);
  // No duplicate consecutive writes on viewport
  for (let i = 1; i < vpWrites.length; i += 1) {
    assert.notEqual(vpWrites[i].v, vpWrites[i - 1].v, 'viewport skips duplicate quantized scale strings');
  }
  assert.equal(rootEl.getAttribute('data-egd-zoom-controls'), 'active');

  // Settle at exact 0.50x (even while egd-camera-moving class waits 1 release rAF!)
  state._minimapGlideMoving = false;
  syncZoomOutControlScaleCss(0.5, viewport, { moving: false });
  assert.equal(viewport.style.getPropertyValue('--egd-zoom-control-scale'), '2', 'settled viewport gets exact 1/0.5 = 2');
  assert.equal(rootEl.style.getPropertyValue('--egd-zoom-control-scale'), '2', 'settled :root syncs exact 2 once');
  assert.equal(rootWrites.length, 1, 'exactly 1 :root sync write on settle');

  // Zooming back >= 0.65 during motion resets cleanly to '1' and removes data-egd-zoom-controls
  vpClasses.delete('egd-camera-moving');
  syncZoomOutControlScaleCss(0.75, viewport, { moving: false });
  assert.equal(viewport.style.getPropertyValue('--egd-zoom-control-scale'), '1');
  assert.equal(rootEl.style.getPropertyValue('--egd-zoom-control-scale'), '1');
  assert.equal(rootEl.getAttribute('data-egd-zoom-controls'), null);

  // Static wiring check: apply() passes { moving } flag to syncZoomOutControlScaleCss
  const applyStart = surfaceJs.indexOf('    function apply() {', surfaceJs.indexOf('  function installCanvasPanZoom('));
  const applyEnd = surfaceJs.indexOf('    let frame = 0;', applyStart);
  const applySrc = surfaceJs.slice(applyStart, applyEnd);
  assert.match(applySrc, /syncZoomOutControlScaleCss\(state\.zoom,\s*viewport,\s*\{\s*moving:/,
    'apply() passes active moving flag to syncZoomOutControlScaleCss');
});

// ============================================================================
// Deliverable 1.2: EGDeskEntityFrames zero forced sync layout reads on zoom/pan
// ============================================================================
test('D1.2: EGDeskEntityFrames syncZoomLod & positionFlowLabels execute 0 forced layout reads under throwing getters', () => {
  const doc = makeFakeEntityDoc();
  const baseCreate = doc.createElement;
  let throwOnLayoutRead = false;
  let layoutReadCount = 0;

  const guardNode = (node, { spanWidth = 112, spanHeight = 26 } = {}) => {
    for (const prop of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
      Object.defineProperty(node, prop, {
        configurable: true,
        get() {
          layoutReadCount += 1;
          if (throwOnLayoutRead) {
            throw new Error(`Forced synchronous layout read ${prop} on <${node.tagName} class="${node.className}"> during zoom!`);
          }
          if (node.tagName === 'SPAN') return prop.endsWith('Width') ? spanWidth : spanHeight;
          return 0;
        },
      });
    }
    node.getBoundingClientRect = () => {
      layoutReadCount += 1;
      if (throwOnLayoutRead) {
        throw new Error(`Forced synchronous getBoundingClientRect() on <${node.tagName}> during zoom!`);
      }
      return { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 };
    };
    return node;
  };

  doc.createElement = (tag) => guardNode(baseCreate(tag));

  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({
    frames: [
      { frameId: 'f1', label: '요구 정리', bounds: { x: 100, y: 160, width: 420, height: 260 }, cardIds: ['c1'] },
      { frameId: 'f2', label: '설계 비교', bounds: { x: 700, y: 160, width: 420, height: 260 }, cardIds: ['c2'] },
      { frameId: 'f3', label: '최종 배포', bounds: { x: 1300, y: 160, width: 420, height: 260 }, cardIds: ['c3'] },
    ],
    conceptLinks: [
      { id: 'e1', fromFrameId: 'f1', toFrameId: 'f2', label: '안건 전달', kind: 'causal' },
      { id: 'e2', fromFrameId: 'f2', toFrameId: 'f3', label: '승인 후 배포', kind: 'temporal' },
    ],
  });

  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();

  // Turn on throwing getters for the entire zoom sweep across meso <-> macro LOD crossings!
  layoutReadCount = 0;
  throwOnLayoutRead = true;

  for (const zoom of [1.0, 0.85, 0.72, 0.58, 0.52, 0.42, 0.30, 0.25, 0.48, 0.62, 0.90, 1.0]) {
    assert.doesNotThrow(() => ctrl.syncZoomLod(zoom), `syncZoomLod(${zoom}) must not trigger forced layout`);
  }
  assert.equal(layoutReadCount, 0, `expected 0 layout queries during entire zoom sweep, got ${layoutReadCount}`);

  // Labels remain mounted and positioned cleanly
  const pills = doc.body.querySelectorAll('[data-testid="entity-frame-flow-label"]');
  assert.equal(pills.length, 2, 'flow labels remain mounted');
  for (const p of pills) {
    assert.notEqual(p.style.visibility, 'hidden', `${p.textContent} stays visible`);
    assert.ok(Number.isFinite(parseFloat(p.style.left)) && Number.isFinite(parseFloat(p.style.top)), 'finite coordinates');
  }

  // Also verify cold-start syncZoomLod BEFORE syncAll (unmeasured pills) triggers 0 layout reads
  const doc2 = makeFakeEntityDoc();
  const baseCreate2 = doc2.createElement;
  let coldReads = 0;
  doc2.createElement = (tag) => {
    const node = baseCreate2(tag);
    for (const prop of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
      Object.defineProperty(node, prop, {
        configurable: true,
        get() { coldReads += 1; throw new Error(`Cold zoom layout read: ${prop}`); },
      });
    }
    return node;
  };
  const store2 = EntityFrames.createEntityFrameStore();
  store2.hydrate({
    frames: [
      { frameId: 'a', label: 'A', bounds: { x: 0, y: 0, width: 320, height: 220 }, cardIds: ['k1'] },
      { frameId: 'b', label: 'B', bounds: { x: 480, y: 0, width: 320, height: 220 }, cardIds: ['k2'] },
    ],
    conceptLinks: [{ id: 'ab', fromFrameId: 'a', toFrameId: 'b', label: '연결 관계', kind: 'causal' }],
  });
  const ctrl2 = EntityFrames.createEntityFrameController(doc2, { store: store2, container: doc2.body });
  assert.doesNotThrow(() => ctrl2.syncZoomLod(0.42), 'cold-start syncZoomLod falls back to text-length estimate without reflow');
  assert.equal(coldReads, 0, 'cold-start syncZoomLod triggers 0 layout reads');

  // Also verify zero-link boards skip dom.root.offsetWidth/offsetHeight even during syncAll
  const doc3 = makeFakeEntityDoc();
  const baseCreate3 = doc3.createElement;
  let zeroLinkReads = 0;
  doc3.createElement = (tag) => {
    const node = baseCreate3(tag);
    for (const prop of ['offsetWidth', 'offsetHeight']) {
      Object.defineProperty(node, prop, {
        configurable: true,
        get() { zeroLinkReads += 1; throw new Error(`Zero-link layout read: ${prop}`); },
      });
    }
    return node;
  };
  const store3 = EntityFrames.createEntityFrameStore();
  store3.hydrate({
    frames: [{ frameId: 'solo', label: '단독', bounds: { x: 40, y: 40, width: 320, height: 220 }, cardIds: ['s1'] }],
    conceptLinks: [],
  });
  const ctrl3 = EntityFrames.createEntityFrameController(doc3, { store: store3, container: doc3.body });
  assert.doesNotThrow(() => ctrl3.syncAll(), 'zero-link syncAll skips frame offsetWidth/offsetHeight reads');
  assert.equal(zeroLinkReads, 0, 'zero-link syncAll triggers 0 layout reads');

  ctrl.destroy();
  ctrl2.destroy();
  ctrl3.destroy();
});

// ============================================================================
// Deliverable 1.3: Defer positionAttentionNoticeClearOfChrome during glide
// ============================================================================
test('D1.3: onSyncGeometry defers positionAttentionNoticeClearOfChrome during active glide and flushes once on settle', () => {
  // Extract the attention-notice settle helpers + onSyncGeometry body from installCanvasPanZoom
  const panZoomStart = surfaceJs.indexOf('  function installCanvasPanZoom(viewport, layer) {');
  const helperStart = surfaceJs.indexOf('    let attentionNoticeSettleRaf = 0;', panZoomStart);
  const helperEnd = surfaceJs.indexOf('    window.addEventListener?.(\'unload\', cleanupPanZoom', helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart, 'attention notice settle helpers present in installCanvasPanZoom');

  const onSyncStart = surfaceJs.indexOf('          onSyncGeometry: (precomputedGeom) => {', panZoomStart);
  const onSyncEnd = surfaceJs.indexOf('          initialEnabled:', onSyncStart);
  assert.ok(onSyncStart > 0 && onSyncEnd > onSyncStart, 'onSyncGeometry block found');

  const helperSrc = surfaceJs.slice(helperStart, helperEnd);
  const onSyncSrc = surfaceJs.slice(onSyncStart, onSyncEnd).trim().replace(/^onSyncGeometry:\s*/, '').replace(/,\s*$/, '');

  // Also verify animateToTargets settle calls flushDeferredAttentionNotice()
  const animStart = surfaceJs.indexOf('    const animateToTargets = () => {', panZoomStart);
  const animEnd = surfaceJs.indexOf('    const scheduleAnimate = () => {', animStart);
  const animSrc = surfaceJs.slice(animStart, animEnd);
  assert.match(animSrc, /flushDeferredAttentionNotice\?\.\(\)|typeof flushDeferredAttentionNotice === 'function'/,
    'animateToTargets settle flushes deferred attention notice positioning');

  const rafs = [];
  let nextRaf = 1;
  const win = {
    requestAnimationFrame(fn) { const id = nextRaf++; rafs.push({ id, fn }); return id; },
    cancelAnimationFrame(id) { const idx = rafs.findIndex((r) => r.id === id); if (idx >= 0) rafs.splice(idx, 1); },
    flushRaf() {
      const batch = rafs.splice(0, rafs.length);
      for (const item of batch) item.fn(16);
    },
  };
  const attNode = { id: 'egd-attention-notice', isConnected: true };
  const vpClasses = new Set();
  const viewport = {
    classList: {
      add: (c) => vpClasses.add(c),
      remove: (c) => vpClasses.delete(c),
      contains: (c) => vpClasses.has(c),
    },
  };
  const doc = {
    getElementById: (id) => (id === 'egd-attention-notice' ? attNode : null),
  };
  const state = {
    _minimapGlideMoving: false,
    cardScrollRail: { syncGeometry() {} },
    canvasDesignBar: { scheduleClearance() {} },
  };
  let gliding = false;
  let positionCalls = 0;

  const api = new Function(
    'window', 'document', 'viewport', 'state', 'isCanvasCameraGliding', 'positionAttentionNoticeClearOfChrome',
    `let panZoomDisposed = false;\n${helperSrc}\nconst onSyncGeometry = ${onSyncSrc};\nreturn { onSyncGeometry, flushDeferredAttentionNotice };`,
  )(win, doc, viewport, state, () => gliding, (node) => {
    assert.equal(node, attNode);
    positionCalls += 1;
  });

  // 1) Active glide: 25 frames of onSyncGeometry -> 0 sync calls, at most 1 coalesced rAF!
  gliding = true;
  state._minimapGlideMoving = true;
  vpClasses.add('egd-camera-moving');
  for (let i = 0; i < 25; i += 1) {
    api.onSyncGeometry(null);
  }
  assert.equal(positionCalls, 0, '0 synchronous positionAttentionNoticeClearOfChrome calls during 25 glide frames');
  assert.equal(rafs.length, 1, '25 glide frames coalesce into 1 pending settle rAF');

  // If rAF fires while glide is still active, still 0 calls
  win.flushRaf();
  assert.equal(positionCalls, 0, 'still 0 calls while glide has not settled');

  // 2) Settle flush runs positionAttentionNoticeClearOfChrome exactly once
  gliding = false;
  state._minimapGlideMoving = false;
  vpClasses.delete('egd-camera-moving');
  api.flushDeferredAttentionNotice();
  assert.equal(positionCalls, 1, 'runs exactly once on settle flush');
  api.flushDeferredAttentionNotice();
  assert.equal(positionCalls, 1, 'second flush is a no-op');

  // 3) Class-only moving case (egd-camera-moving set externally): defers to rAF, then flushes once
  vpClasses.add('egd-camera-moving');
  api.onSyncGeometry(null);
  api.onSyncGeometry(null);
  assert.equal(positionCalls, 1, 'deferred while egd-camera-moving class is present');
  assert.equal(rafs.length, 1, 'single coalesced rAF queued');
  vpClasses.delete('egd-camera-moving');
  win.flushRaf();
  assert.equal(positionCalls, 2, 'rAF callback repositions notice once motion stops');

  // 4) Negative control: resting (not gliding, no moving class) runs synchronously
  api.onSyncGeometry(null);
  assert.equal(positionCalls, 3, 'resting onSyncGeometry repositions synchronously');
});

// ============================================================================
// Deliverable 1.4: Pause frosted backdrop-filter during motion + VISQAFIX CSS containment
// ============================================================================
test('D1.4: VISQAFIX adds Layer-2 containment + sibling camera-moving chrome rules (token-only) and JS pauses open frosted blur during glide', () => {
  const visBegin = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.ok(visBegin > 0 && visEnd > visBegin, 'VISQAFIX block exists');
  const visBlock = surfaceCss.slice(visBegin, visEnd);
  const bare = visBlock.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict hygiene inside EGD-DESIGN-V9-VISQAFIX
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|oklch\(/i, 'zero raw colors');
  assert.doesNotMatch(bare, /!important|@container|outline\s*:\s*none|(?<![a-z-])filter\s*:|backdrop-filter/i, 'zero forbidden CSS constructs');

  const rules = readCssRules(visBlock);
  const findRule = (pred) => rules.find((r) => r.media.length === 0 && r.selectors.some(pred));

  // Layer 2 containment: layout style (never paint, never overflow:hidden clipping focus rings)
  const layerContain = findRule((s) => s === ':root.egd-design-virtual #egd-card-chrome-layer');
  const itemContain = findRule((s) => s === ':root.egd-design-virtual .egd-card-chrome-item');
  assert.ok(layerContain, '#egd-card-chrome-layer containment rule declared in VISQAFIX');
  assert.ok(itemContain, '.egd-card-chrome-item containment rule declared in VISQAFIX');
  assert.equal(Object.fromEntries(layerContain.declarations).contain, 'layout style');
  assert.equal(Object.fromEntries(itemContain.declarations).contain, 'layout style');
  assert.equal(Object.fromEntries(itemContain.declarations).overflow, undefined, 'must not add overflow clipping on .egd-card-chrome-item');

  // Verify DOM ancestry in boot(): #egd-canvas-viewport precedes #egd-zoom-indicator, #egd-dock, #egd-preset-bag, #egd-hud
  const bootStart = surfaceJs.indexOf('  function boot() {');
  const bootSrc = surfaceJs.slice(bootStart);
  const vpAppend = bootSrc.indexOf('host.appendChild(canvasViewport)');
  const dockAppend = bootSrc.indexOf('host.appendChild(buildDock())');
  const bagAppend = bootSrc.indexOf('host.appendChild(buildPresetBag())');
  const hudAppend = bootSrc.indexOf('host.appendChild(buildHUD())');
  assert.ok(vpAppend > 0 && dockAppend > vpAppend && bagAppend > vpAppend && hudAppend > vpAppend,
    '#egd-canvas-viewport is an earlier sibling of #egd-dock, #egd-preset-bag, and #egd-hud under documentElement');

  // Sibling selector matches real DOM ancestry and uses approved --egd-surface-elevated token
  const motionSurfaceRule = findRule((s) => s.includes('#egd-canvas-viewport.egd-camera-moving ~'));
  assert.ok(motionSurfaceRule, 'sibling selector #egd-canvas-viewport.egd-camera-moving ~ ... declared in VISQAFIX');
  assert.equal(Object.fromEntries(motionSurfaceRule.declarations).background, 'var(--egd-surface-elevated)');

  // Verify V3-T already ensures backdrop-filter: none on #egd-dock, #egd-preset-bag, #egd-zoom-indicator
  assert.match(surfaceCss, /:root\.egd-design-virtual :is\(#egd-dock, #egd-preset-bag, #egd-zoom-indicator\)\s*\{[^}]*backdrop-filter:\s*none;/,
    'V3-T keeps dock/preset-bag/zoom-indicator at backdrop-filter: none');

  // Behavioral check: syncCameraMotionFrostedBackdrop pauses open frosted overlays once on glide start and restores on settle
  const panZoomStart = surfaceJs.indexOf('  function installCanvasPanZoom(viewport, layer) {');
  const frostStart = surfaceJs.indexOf('    const CAMERA_MOTION_FROSTED_IDS =', panZoomStart);
  const frostEnd = surfaceJs.indexOf('    let attentionNoticeSettleRaf = 0;', frostStart);
  assert.ok(frostStart > 0 && frostEnd > frostStart, 'syncCameraMotionFrostedBackdrop helper found');
  const frostSrc = surfaceJs.slice(frostStart, frostEnd);

  const hudOpen = { id: 'egd-hud', hidden: false, classList: { contains: () => false }, style: { backdropFilter: '', webkitBackdropFilter: '' } };
  const minimapOpen = { id: 'egd-desk-minimap', hidden: false, classList: { contains: () => false }, style: { backdropFilter: '', webkitBackdropFilter: '' } };
  const hiddenNotice = { id: 'egd-board-notice', hidden: true, classList: { contains: () => false }, style: { backdropFilter: 'blur(8px)', webkitBackdropFilter: '' } };
  const byId = new Map([['egd-hud', hudOpen], ['egd-desk-minimap', minimapOpen], ['egd-board-notice', hiddenNotice]]);
  let lookupCount = 0;
  const doc = { getElementById: (id) => { lookupCount += 1; return byId.get(id) || null; } };

  const syncCameraMotionFrostedBackdrop = new Function(
    'document',
    `${frostSrc}\nreturn syncCameraMotionFrostedBackdrop;`,
  )(doc);

  // Frame 1: pauses open HUD + minimap, ignores hidden notice
  syncCameraMotionFrostedBackdrop(true);
  assert.equal(hudOpen.style.backdropFilter, 'none');
  assert.equal(hudOpen.style.webkitBackdropFilter, 'none');
  assert.equal(minimapOpen.style.backdropFilter, 'none');
  assert.equal(hiddenNotice.style.backdropFilter, 'blur(8px)', 'hidden overlay untouched');
  const afterFirst = lookupCount;

  // Frames 2..20: O(1) guard, zero DOM lookups
  for (let i = 0; i < 19; i += 1) syncCameraMotionFrostedBackdrop(true);
  assert.equal(lookupCount, afterFirst, 'subsequent glide frames do 0 DOM lookups');

  // Settle: restores exact original inline styles cleanly
  syncCameraMotionFrostedBackdrop(false);
  assert.equal(hudOpen.style.backdropFilter, '');
  assert.equal(hudOpen.style.webkitBackdropFilter, '');
  assert.equal(minimapOpen.style.backdropFilter, '');
});

// ============================================================================
// Deliverable 2.1: #egd-desk-rail dblclick exclusions, button guard, stopImmediatePropagation
// ============================================================================
test('D2.1: rail dblclick ignores non-primary buttons & interactive/popover descendants and stops Cocoa race on empty space', () => {
  const buildRailStart = surfaceJs.indexOf('  function buildDeskRail() {');
  const railIdx = surfaceJs.indexOf("    rail.addEventListener('dblclick', (ev) => {", buildRailStart);
  const railEnd = surfaceJs.indexOf('\n    const left =', railIdx);
  assert.ok(buildRailStart > 0 && railIdx > buildRailStart && railEnd > railIdx, 'rail dblclick block located');

  // Preserve egdesk-live-ux-perf-fixes.test.mjs 360-char slice invariant!
  assert.match(surfaceJs.slice(railIdx, railIdx + 360), /handleWindowControl\('fit'\)/,
    'handleWindowControl(\'fit\') remains inside the first 360 chars of rail dblclick listener');

  const listenerBlock = surfaceJs.slice(surfaceJs.indexOf('    const rail =', buildRailStart), railEnd);
  let dblHandler = null;
  let fitCalls = 0;
  const fakeRail = {
    addEventListener(type, fn) { if (type === 'dblclick') dblHandler = fn; },
  };
  new Function('el', 'handleWindowControl', listenerBlock)(
    () => fakeRail,
    (action) => { if (action === 'fit') fitCalls += 1; },
  );
  assert.equal(typeof dblHandler, 'function', 'dblclick handler registered');

  const makeTarget = (matchedSelectors = []) => ({
    closest(sel) {
      const list = sel.split(',').map((s) => s.trim());
      return matchedSelectors.some((m) => list.includes(m)) ? {} : null;
    },
  });
  const fire = ({ target, button = 0 } = {}) => {
    const ev = {
      button,
      target,
      defaultPrevented: false,
      stopped: false,
      stoppedImmediate: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stoppedImmediate = true; },
    };
    dblHandler(ev);
    return ev;
  };

  // 1) Non-zero mouse buttons (middle=1, right=2) must be ignored
  for (const btn of [1, 2]) {
    const ev = fire({ target: makeTarget([]), button: btn });
    assert.equal(fitCalls, 0, `button=${btn} must not trigger fit`);
    assert.equal(ev.defaultPrevented, false);
  }

  // 2) All interactive / popover descendants must be excluded (including nested text nodes via parentElement)
  const excluded = [
    'button', 'input', 'textarea', 'a', 'select',
    '#egd-window-controls', '.egd-rail-search', '#egd-resource-detail',
    '.egd-resource-gadget', '.egd-vpc-host-pill', '.egd-rail-record-status',
    '.egd-rail-presentation', '[role="dialog"]', '[role="menu"]',
  ];
  for (const sel of excluded) {
    const ev = fire({ target: makeTarget([sel]), button: 0 });
    assert.equal(fitCalls, 0, `${sel} must be excluded from rail fit dblclick`);
    assert.equal(ev.defaultPrevented, false);
    // Nested text node inside excluded element (no .closest on Text, uses parentElement)
    const textEv = fire({ target: { parentElement: makeTarget([sel]) }, button: 0 });
    assert.equal(fitCalls, 0, `text node inside ${sel} must be excluded`);
    assert.equal(textEv.defaultPrevented, false);
  }

  // 3) Empty rail space with primary button invokes preventDefault + stopPropagation + stopImmediatePropagation + fit
  const okEv = fire({ target: makeTarget([]), button: 0 });
  assert.equal(fitCalls, 1, 'empty rail dblclick triggers handleWindowControl(\'fit\')');
  assert.equal(okEv.defaultPrevented, true, 'preventDefault called');
  assert.equal(okEv.stopped, true, 'stopPropagation called');
  assert.equal(okEv.stoppedImmediate, true, 'stopImmediatePropagation called');
});

// ============================================================================
// Deliverable 2.2 & 2.3: Async macOS maximize race elimination, debounce, and dead un-fit fallback
// ============================================================================
test('D2.2: handleWindowControl("fit") avoids synchronous maximize+resizeTo race, debounces <120ms, and runs single 80ms fallback', () => {
  const fnStart = surfaceJs.indexOf('  function handleWindowControl(action) {');
  const fnEnd = surfaceJs.indexOf('\n  function buildWindowControls()', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'handleWindowControl extracted');
  const fnSrc = surfaceJs.slice(fnStart, fnEnd);

  const makeAsyncEnv = ({ screen = { availLeft: 0, availTop: 25, availWidth: 1512, availHeight: 957 }, initial = { x: 120, y: 80, w: 1100, h: 740, windowState: 3 } } = {}) => {
    let now = 1000;
    let nextTimer = 1;
    const timers = new Map();
    const calls = [];
    const win = {
      fullScreen: false,
      windowState: initial.windowState,
      STATE_MAXIMIZED: 1,
      screenX: initial.x,
      screenY: initial.y,
      outerWidth: initial.w,
      outerHeight: initial.h,
      screen,
      performance: { now: () => now },
      maximize() {
        // Authentic macOS async Cocoa zoom: does NOT synchronously mutate outerWidth/windowState!
        calls.push('maximize');
      },
      restore() {
        calls.push('restore');
        this.windowState = 3;
      },
      moveTo(x, y) { calls.push(['moveTo', x, y]); this.screenX = x; this.screenY = y; },
      resizeTo(w, h) { calls.push(['resizeTo', w, h]); this.outerWidth = w; this.outerHeight = h; },
      setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
      clearTimeout(id) { timers.delete(id); },
      close() { calls.push('close'); },
      minimize() { calls.push('minimize'); },
    };
    const state = {};
    const handleWindowControl = new Function('window', 'state', `${fnSrc}\nreturn handleWindowControl;`)(win, state);
    return {
      win, state, calls, timers, handleWindowControl,
      advance(ms) { now += ms; },
      flushTimers() {
        const list = [...timers.entries()];
        timers.clear();
        for (const [, t] of list) t.fn();
      },
    };
  };

  // Case A: Cocoa completes maximize asynchronously before 80ms -> ZERO moveTo/resizeTo fight!
  {
    const env = makeAsyncEnv();
    env.handleWindowControl('fit');
    assert.deepEqual(env.calls, ['maximize'], 'must NOT call moveTo/resizeTo synchronously after maximize()');
    assert.deepEqual(env.state._egdFitRestoreBounds, { x: 120, y: 80, w: 1100, h: 740 });
    assert.equal(env.timers.size, 1, 'schedules exactly 1 fallback timer');
    assert.equal([...env.timers.values()][0].ms, 80, 'fallback timer delay is 80ms');

    // Re-entrant duplicate trigger 40ms later (< 120ms) is ignored!
    env.advance(40);
    env.handleWindowControl('fit');
    assert.deepEqual(env.calls, ['maximize'], 're-entrant fit within 120ms is debounced');

    // Cocoa finishes zooming before 80ms
    env.win.windowState = 1;
    env.win.outerWidth = 1512;
    env.win.outerHeight = 957;
    env.advance(40);
    env.flushTimers();
    assert.deepEqual(env.calls, ['maximize'], '80ms fallback is a no-op once Cocoa maximized');

    // Genuine second double-click at +200ms cleanly restores saved bounds
    env.advance(200);
    env.handleWindowControl('fit');
    assert.deepEqual(env.calls, ['maximize', 'restore', ['moveTo', 120, 80], ['resizeTo', 1100, 740]]);
    assert.equal(env.state._egdFitRestoreBounds, null);
  }

  // Case B: maximize() is a no-op (e.g. borderless window) -> 80ms fallback cleanly moves & resizes once
  {
    const env = makeAsyncEnv();
    env.handleWindowControl('fit');
    assert.deepEqual(env.calls, ['maximize'], 'no synchronous resize');
    env.advance(80);
    env.flushTimers();
    assert.deepEqual(env.calls, ['maximize', ['moveTo', 0, 25], ['resizeTo', 1512, 957]],
      '80ms fallback applies availL/availT/availW/availH when maximize() did not resize');
  }

  // Case C: Action before 80ms cancels stale fallback timer so it can never re-maximize
  {
    const env = makeAsyncEnv();
    env.handleWindowControl('fit');
    assert.equal(env.timers.size, 1);
    env.handleWindowControl('minimize');
    assert.equal(env.timers.size, 0, 'minimize cancels pending fit fallback timer');
  }
});

test('D2.3: startup/session-restored near-fit window (STATE_NORMAL, no saved bounds) un-fits to centered 84% fallback rect', () => {
  const fnStart = surfaceJs.indexOf('  function handleWindowControl(action) {');
  const fnEnd = surfaceJs.indexOf('\n  function buildWindowControls()', fnStart);
  const fnSrc = surfaceJs.slice(fnStart, fnEnd);

  const runNearFit = (screen) => {
    const calls = [];
    const win = {
      fullScreen: false,
      windowState: 3, // STATE_NORMAL (not STATE_MAXIMIZED!)
      STATE_MAXIMIZED: 1,
      screenX: screen.availLeft,
      screenY: screen.availTop,
      outerWidth: screen.availWidth,
      outerHeight: screen.availHeight,
      screen,
      maximize() { calls.push('maximize'); },
      restore() { calls.push('restore'); }, // silent no-op on macOS when STATE_NORMAL
      moveTo(x, y) { calls.push(['moveTo', x, y]); this.screenX = x; this.screenY = y; },
      resizeTo(w, h) { calls.push(['resizeTo', w, h]); this.outerWidth = w; this.outerHeight = h; },
    };
    const state = {}; // _egdFitRestoreBounds is undefined/null
    const handleWindowControl = new Function('window', 'state', `${fnSrc}\nreturn handleWindowControl;`)(win, state);
    handleWindowControl('fit');
    return { win, state, calls };
  };

  // 1) MacBook Pro 14" (1512 x 957, availTop = 25)
  const mbp = runNearFit({ availLeft: 0, availTop: 25, availWidth: 1512, availHeight: 957 });
  assert.deepEqual(mbp.calls, [['moveTo', 121, 102], ['resizeTo', 1270, 804]],
    '1512x957 near-fit window un-fits to centered 84% (1270x804 at 121,102) without no-op restore()');

  // 2) Small screen (1024 x 700): 84% (860x588) clamps up to sensible minimum 960x640
  const small = runNearFit({ availLeft: 0, availTop: 25, availWidth: 1024, availHeight: 700 });
  assert.deepEqual(small.calls, [['moveTo', 32, 55], ['resizeTo', 960, 640]],
    '1024x700 clamps fallback un-fit cleanly to 960x640 centered');

  // 3) Secondary monitor offset (availLeft = 1512, 2560 x 1415)
  const ext = runNearFit({ availLeft: 1512, availTop: 0, availWidth: 2560, availHeight: 1415 });
  assert.deepEqual(ext.calls, [['moveTo', 1717, 113], ['resizeTo', 2150, 1189]],
    'secondary monitor respects availLeft/availTop when centering 84% fallback rect');

  // 4) Tiny display (< 960x640) stays bounded by availW x availH
  const tiny = runNearFit({ availLeft: 0, availTop: 0, availWidth: 800, availHeight: 560 });
  assert.equal(tiny.win.outerWidth, 800);
  assert.equal(tiny.win.outerHeight, 560);
});

// ============================================================================
// Frozen Contracts & Hygiene Guard
// ============================================================================
test('Frozen contracts: 0B diff on CSS L1..17856 and all 5 other frozen files, EGDESK_PERF_ZOOM_COMPOSITE hook count = 8', () => {
  const cssDiff = execFileSync('git', ['diff', '-U0', '--', 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  for (const m of cssDiff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldStart = Number(m[1]);
    assert.ok(oldStart > 17856, `frozen CSS L1..17856 untouched (hunk starts at ${oldStart})`);
  }
  for (const frozen of [
    'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs',
    'apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskBrowserChrome.sys.mjs',
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
  ]) {
    const diff = execFileSync('git', ['diff', '--', frozen], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(diff, '', `${frozen} has 0B diff`);
  }
  const outside = surfaceJs.replace(/\n {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-BEGIN[\s\S]*?\n {2}\/\/ EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-END/, '');
  const tagged = outside.split('\n').filter((l) => l.includes('EGDESK_PERF_ZOOM_COMPOSITE'));
  assert.equal(tagged.length, 8, `EGDESK_PERF_ZOOM_COMPOSITE outside-block hook count stays 8 (got ${tagged.length})`);
});
