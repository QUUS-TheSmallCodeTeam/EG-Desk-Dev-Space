// 임시 이름(승인 대기): Cycle AI Perf Wave 2 Regressions (P1-1, P2-2, P2-3), Unified Debug Drawer Sidebar Clip (P2-4) & Board History Empty-ID Warning (P2-5)
// Pure-Node regression suite (0 browser launches; supports EGDESK_PERF_REG_APP_DIR for positive vs negative control against base 7cdbc6c7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_PERF_REG_APP_DIR
  ? path.resolve(process.env.EGDESK_PERF_REG_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const ontologySrc = readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8').replace(/\r\n/g, '\n');

const cacheBust = `?t=${Date.now()}_${Math.random().toString(36).slice(2)}`;
const CardChromeLayer = await import(`${pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs')).href}${cacheBust}`);
const ChatHistoryView = await import(`${pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskChatHistoryView.sys.mjs')).href}${cacheBust}`);
const { readCssRules } = await import(`${pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskDesignTokens.sys.mjs')).href}${cacheBust}`);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

// ---------------------------------------------------------------------------
// 1. P1-1: Pre-rAF Same-Frame HUD Top-Clamp & W10-09c Inset During NW Resize / Upward Drag
// ---------------------------------------------------------------------------
test('P1-1: syncActivePointerEntrySameFrame preserves HUD top-clamp & W10-09c inset pre-rAF on NW resize and clears cleanly below HUD (0 gBCR/gCS)', () => {
  const byId = new Map();
  const winListeners = new Map();
  const rafQueue = [];
  let nextRaf = 1;
  let gbcrCount = 0;
  let gcsCount = 0;
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };

  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this.listeners = new Map();
      this._id = '';
      this._classes = new Set();
      const styleMap = new Map();
      this.style = new Proxy({
        setProperty: (k, v) => styleMap.set(String(k), String(v)),
        getPropertyValue: (k) => styleMap.get(String(k)) || '',
        removeProperty: (k) => styleMap.delete(String(k)),
      }, {
        get(target, prop) {
          if (prop in target) return target[prop];
          return styleMap.get(String(prop)) ?? '';
        },
        set(target, prop, val) {
          if (prop in target) { target[prop] = val; return true; }
          styleMap.set(String(prop), String(val));
          return true;
        },
      });
      const self = this;
      this.classList = {
        add(...ns) { for (const n of ns) if (n) self._classes.add(n); },
        remove(...ns) { for (const n of ns) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
        toggle(n, f) { const on = f === undefined ? !self._classes.has(n) : !!f; if (on) self._classes.add(n); else self._classes.delete(n); return on; },
      };
    }
    get parentElement() { return this.parentNode; }
    get isConnected() { let c = this; while (c) { if (c === doc.documentElement) return true; c = c.parentNode; } return false; }
    get id() { return this._id; }
    set id(v) { if (this._id && byId.get(this._id) === this) byId.delete(this._id); this._id = String(v || ''); if (this._id) byId.set(this._id, this); }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(v);
    }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())];
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    appendChild(child) { if (child.parentNode) child.remove(); child.parentNode = this; this.children.push(child); return child; }
    append(...kids) { for (const k of kids) if (k && typeof k === 'object') this.appendChild(k); }
    insertBefore(child, ref) { if (child.parentNode) child.remove(); child.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, child); else this.children.push(child); return child; }
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } this.parentNode = null; }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { const arr = this.listeners.get(t); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
    dispatchEvent(ev) {
      const e = { target: this, currentTarget: this, button: 0, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of (this.listeners.get(e.type) || []).slice()) fn(e);
      return true;
    }
    contains(n) { let c = n; while (c) { if (c === this) return true; c = c.parentNode; } return false; }
    closest(sel) { let c = this; while (c) { if (c._matches(sel)) return c; c = c.parentNode; } return null; }
    _matches(sel) {
      return String(sel || '').split(',').map((s) => s.trim()).filter(Boolean).some((s) => {
        if (s.startsWith(':scope > ')) s = s.slice(9);
        if (s.startsWith('#')) return this.id === s.slice(1);
        if (s.startsWith('.')) return this.classList.contains(s.slice(1));
        const m = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        if (m) { const val = this.getAttribute(m[1]); return m[2] === undefined ? val !== null : val === m[2]; }
        return this.tagName.toLowerCase() === s.toLowerCase();
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c._matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    getBoundingClientRect() {
      gbcrCount += 1;
      if (this.id === 'egd-canvas-viewport') return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
      if (this.id === 'egd-desk-rail') return { left: 0, top: 0, width: 1280, height: 52, right: 1280, bottom: 52 };
      if (this.classList.contains('egd-canvas-card')) {
        const l = camera.pan.x + (parseFloat(this.style.left) || 0) * camera.zoom;
        const t = camera.pan.y + (parseFloat(this.style.top) || 0) * camera.zoom;
        const w = (parseFloat(this.style.width) || 0) * camera.zoom;
        const h = (parseFloat(this.style.height) || 0) * camera.zoom;
        return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
      }
      return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
    }
  }

  const root = new MiniEl('html');
  root.classList.add('egd-design-virtual');
  const rail = new MiniEl('header');
  rail.id = 'egd-desk-rail';
  root.appendChild(rail);
  const viewport = new MiniEl('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = new MiniEl('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const card = new MiniEl('section');
  card.id = 'card-nw-clamp';
  card.classList.add('egd-canvas-card', 'egd-browser-card');
  card.style.left = '260px';
  card.style.top = '120px';
  card.style.width = '400px';
  card.style.height = '280px';
  card.style.zIndex = '40020';
  const header = new MiniEl('div');
  header.classList.add('egd-card-header');
  const titleEl = new MiniEl('span');
  titleEl.classList.add('egd-card-title');
  titleEl.textContent = 'NW Clamp Card';
  header.appendChild(titleEl);
  card.appendChild(header);
  layer.appendChild(card);

  const doc = {
    documentElement: root,
    activeElement: null,
    createElement: (tag) => new MiniEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame(fn) { const id = nextRaf++; rafQueue.push({ id, fn }); return id; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
    removeEventListener(t, fn) { const arr = winListeners.get(t); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatchWindow(ev) { for (const fn of (winListeners.get(ev.type) || []).slice()) fn({ preventDefault() {}, stopPropagation() {}, ...ev }); },
    getComputedStyle() { gcsCount += 1; return { display: 'flex', visibility: 'visible', opacity: '1', zIndex: '40020' }; },
    flushRaf() { const q = rafQueue.splice(0, rafQueue.length); for (const item of q) item.fn(16); },
  };

  const state = { pan: camera.pan, zoom: camera.zoom, activeEntityId: card.id, cardFullscreen: null, canvasSnapEnabled: false };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state,
    getCamera: () => camera,
    focusCard: () => {},
    initialHudTopClamp: true,
  });
  ctrl.syncNow();

  const item = ctrl.getItemForCard(card.id);
  const bar = item.querySelector('.egd-card-chrome-bar');
  const nwHandle = item.querySelector('[data-resize-edge="nw"]');
  assert.ok(item && bar && nwHandle, 'chrome item, bar, and NW handle mounted');

  // Begin NW resize and cross y=84 HUD clamp boundary up to y=80 (then y=72) WITHOUT flushing rAF
  nwHandle.dispatchEvent({ type: 'mousedown', button: 0, clientX: 260, clientY: 120, target: nwHandle });

  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 260, clientY: 80 });
  assert.equal(gbcrCount, 0, 'NW resize pre-rAF executes 0 gBCR');
  assert.equal(gcsCount, 0, 'NW resize pre-rAF executes 0 gCS');
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), '1', 'pre-rAF sets data-egd-hud-top-clamped="1" at y=80');
  assert.equal(bar.style.top, '-28px', 'pre-rAF clamps bar.style.top=-28px (y=52, NOT empty top drop!)');
  assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), '1', 'W10-09c inset attr set pre-rAF');
  assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), '4px', 'W10-09c inset var === 4px pre-rAF');

  // Flush rAF -> post-rAF MUST match pre-rAF identically
  win.flushRaf();
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), '1');
  assert.equal(bar.style.top, '-28px');
  assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), '4px');

  // CRITICAL regression check: next mousemove while ALREADY clamped (y=80 -> y=72) MUST NOT wipe bar.style.top!
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 260, clientY: 72 });
  assert.equal(gbcrCount, 0, 'second clamped mousemove executes 0 gBCR');
  assert.equal(gcsCount, 0, 'second clamped mousemove executes 0 gCS');
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), '1', 'stays HUD-clamped pre-rAF');
  assert.equal(bar.style.top, '-20px', 'bar.style.top updates cleanly to -20px (52 - 72), never wiped to empty string');
  assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), '12px', 'W10-09c inset updates to 12px pre-rAF');

  // Move NW handle back DOWN below y=84 (y=72 -> y=110) WITHOUT flushing rAF -> clamp & inset MUST clear synchronously!
  gbcrCount = 0; gcsCount = 0;
  win.dispatchWindow({ type: 'mousemove', clientX: 260, clientY: 110 });
  assert.equal(gbcrCount, 0, 'unclamped return mousemove executes 0 gBCR');
  assert.equal(gcsCount, 0, 'unclamped return mousemove executes 0 gCS');
  assert.equal(item.getAttribute('data-egd-hud-top-clamped'), null, 'data-egd-hud-top-clamped removed synchronously pre-rAF');
  assert.equal(bar.style.top, '', 'bar.style.top cleared cleanly when unclamped');
  assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), null, 'W10-09c inset attr cleared synchronously pre-rAF');
  assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), '', 'W10-09c inset var cleared synchronously pre-rAF');

  assert.equal(typeof ctrl.isPointerOpActive, 'function', 'controller exposes isPointerOpActive()');
  assert.equal(ctrl.isPointerOpActive(), true, 'isPointerOpActive() === true during NW resize');
  win.dispatchWindow({ type: 'mouseup', clientX: 260, clientY: 110 });
  assert.equal(ctrl.isPointerOpActive(), false, 'isPointerOpActive() === false after mouseup');
  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// 2. P2-2: Coalesced rAF + Gesture-Deferred + Signature-Cached Design-Bar Clearance
// ---------------------------------------------------------------------------
test('P2-2: design bar clearance coalesces rAF, defers during active drag/glide/ontology-drag, skips unchanged layout signatures, and flushes once on settle', () => {
  // Verify wiring in eg-desk-surface.uc.js and EGDeskSurfaceOntology.mjs
  const onSyncGeomSlice = sliceBetween(surfaceJs, '          onSyncGeometry: (precomputedGeom) => {', '          initialEnabled:');
  assert.match(onSyncGeomSlice, /state\.canvasDesignBar\?\.scheduleClearance\?\.\(\)/, 'onSyncGeometry uses coalesced scheduleClearance()');
  assert.doesNotMatch(onSyncGeomSlice, /state\.canvasDesignBar\?\.syncClearance\?\.\(\)/, 'onSyncGeometry must NOT call synchronous syncClearance()');
  assert.match(ontologySrc, /_ontologyGraphDragActive = true/, 'EGDeskSurfaceOntology marks _ontologyGraphDragActive on beginDrag');
  assert.match(ontologySrc, /_ontologyGraphDragActive = false/, 'EGDeskSurfaceOntology clears _ontologyGraphDragActive on stopActiveDrag');

  // Extract scheduling machinery right after syncDesignBarClearance and run behaviorally
  const schedSrc = sliceBetween(
    surfaceJs,
    '    let designBarClearanceRaf = 0;',
    '    scheduleDesignBarClearance();\n    return bar;',
  );

  let syncCalls = 0;
  let rafQueue = [];
  let nextRaf = 1;
  let winListeners = new Map();
  let pointerOpActive = false;
  let cameraGliding = false;
  let vw = 1280;
  let vh = 720;

  const card1 = {
    id: 'card-1',
    hidden: false,
    dataset: {},
    style: { left: '120px', top: '120px', width: '400px', height: '300px' },
    classList: { contains: (c) => c === 'egd-canvas-card' },
  };
  const layerEl = { children: [card1] };
  const hudDock = { id: 'egd-dock', isConnected: true, hidden: false };
  const byId = new Map([['egd-canvas-layer', layerEl], ['egd-dock', hudDock]]);
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    cardChromeLayer: { isPointerOpActive: () => pointerOpActive },
    _canvasCameraGliding: () => cameraGliding,
    _minimapGlideMoving: false,
    _focusStageTransitionInFlight: false,
    _ontologyGraphDragActive: false,
  };
  const win = {
    get innerWidth() { return vw; },
    get innerHeight() { return vh; },
    requestAnimationFrame(fn) { const id = nextRaf++; rafQueue.push({ id, fn }); return id; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
    removeEventListener(t, fn) { const arr = winListeners.get(t); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatch(type, ev = {}) { for (const fn of (winListeners.get(type) || []).slice()) fn(ev); },
    flushRaf() { const q = rafQueue.splice(0, rafQueue.length); for (const item of q) item.fn(16); },
  };
  const doc = {
    documentElement: { className: 'egd-design-virtual' },
    getElementById: (id) => byId.get(id) || null,
  };

  runInNewContext(`${schedSrc}`, {
    state,
    bar: { id: 'egd-canvas-design-bar' },
    window: win,
    document: doc,
    ResizeObserver: undefined,
    syncDesignBarClearance: () => { syncCalls += 1; },
    syncBarState: () => {},
    closeWidgetMenu: () => {},
    onDesignBarKeyDown: () => {},
    positionAttentionNoticeClearOfChrome: () => {},
  });

  const designBar = state.canvasDesignBar;
  assert.equal(typeof designBar.scheduleClearance, 'function', 'exposes scheduleClearance');
  assert.equal(typeof designBar.flushDeferredClearance, 'function', 'exposes flushDeferredClearance');

  // 1) Coalesce 10 rapid idle scheduleClearance calls -> 0 sync calls, 1 rAF call
  for (let i = 0; i < 10; i += 1) designBar.scheduleClearance();
  assert.equal(syncCalls, 0, 'scheduleClearance never executes synchronously');
  assert.equal(rafQueue.length, 1, '10 calls coalesce into 1 rAF');
  win.flushRaf();
  assert.equal(syncCalls, 1, 'runs once on rAF');

  // 2) Unchanged geometry signature -> 0 extra rAFs, 0 extra syncDesignBarClearance calls!
  designBar.scheduleClearance();
  assert.equal(rafQueue.length, 0, 'unchanged layout signature schedules 0 rAF');
  win.dispatch('pointerup', {});
  win.flushRaf();
  assert.equal(syncCalls, 1, 'non-handle pointerup (e.g. ontology SVG pan) runs 0 clearance scans');

  // 3) Active card drag: 30 scheduleClearance calls -> 0 rAFs, 0 syncs during drag -> 1 sync on drop!
  pointerOpActive = true;
  for (let step = 1; step <= 30; step += 1) {
    card1.style.left = `${120 + step * 8}px`;
    designBar.scheduleClearance();
  }
  assert.equal(rafQueue.length, 0, '0 rAFs scheduled during 30 drag steps');
  assert.equal(syncCalls, 1, '0 clearance scans during 30 drag steps');
  pointerOpActive = false;
  designBar.flushDeferredClearance();
  assert.equal(rafQueue.length, 1, 'flushes once after drag ends');
  win.flushRaf();
  assert.equal(syncCalls, 2, 'exactly 1 clearance scan after 30-step drag settles');

  // 4) Active camera glide + ontology node drag -> 0 scans mid-flight -> 1 scan after settle!
  cameraGliding = true;
  state.pan.x = -80;
  for (let i = 0; i < 15; i += 1) designBar.scheduleClearance();
  assert.equal(syncCalls, 2, '0 scans during 15-frame camera glide');
  cameraGliding = false;
  state._ontologyGraphDragActive = true;
  designBar.flushDeferredClearance();
  win.flushRaf();
  assert.equal(syncCalls, 2, 'still deferred while ontology node drag is active');
  state._ontologyGraphDragActive = false;
  designBar.flushDeferredClearance();
  win.flushRaf();
  assert.equal(syncCalls, 3, 'flushes once after ontology drag finishes');

  // 5) Direct programmatic syncClearance() / syncClearance({ immediate: true }) settles synchronously!
  designBar.syncClearance();
  assert.equal(syncCalls, 4, 'direct syncClearance() settles immediately');
  designBar.syncClearance({ immediate: false });
  assert.equal(syncCalls, 4, 'syncClearance({ immediate: false }) does not execute synchronously');

  // 6) dispose() removes all window listeners cleanly
  designBar.dispose();
  assert.equal((winListeners.get('pointerdown') || []).length, 0, 'dispose removes pointerdown listener');
  assert.equal((winListeners.get('pointerup') || []).length, 0, 'dispose removes pointerup listener');
});

// ---------------------------------------------------------------------------
// 3. P2-3: syncJumpBottom() Short-Circuits O(N) gBCR Loop When atBottom === true
// ---------------------------------------------------------------------------
test('P2-3: syncJumpBottom executes 0 gBCR when atBottom === true while preserving W9-D8 anchor capture when atBottom === false', () => {
  const fnSrc = sliceBetween(
    surfaceJs,
    '          syncJumpBottom = () => {',
    '          msgEl.appendChild(jumpDock);',
  );

  let msgGbcrCount = 0;
  let itemGbcrCount = 0;
  const items = Array.from({ length: 40 }, (_, i) => ({
    dataset: { messageId: `m-${i}` },
    getBoundingClientRect() {
      itemGbcrCount += 1;
      const top = i * 50 - msgEl.scrollTop;
      return { top, bottom: top + 44 };
    },
  }));
  const msgEl = {
    isConnected: true,
    dataset: { threadId: 'thread-perf', lastUserMessageId: 'u-1', lastAnswerId: 'a-1' },
    scrollHeight: 2000,
    clientHeight: 400,
    scrollTop: 1600, // distance = 0 -> atBottom === true
    getBoundingClientRect() {
      msgGbcrCount += 1;
      return { top: 100, bottom: 500 };
    },
    querySelectorAll: () => items,
  };
  const jumpDock = { hidden: true };
  const body = {};

  const syncJumpBottom = new Function(
    'msgEl', 'jumpDock', 'newMessageNotice', 'pendingMessageScroll', 'ChatHistoryView', 'body',
    `let syncJumpBottom;\n${fnSrc}\nreturn syncJumpBottom;`,
  )(msgEl, jumpDock, null, null, ChatHistoryView, body);

  // 1) Streaming at bottom (20 scroll events): 0 gBCR on container AND 0 gBCR on all 40 message rows!
  for (let i = 0; i < 20; i += 1) syncJumpBottom();
  assert.equal(msgGbcrCount, 0, '0 container gBCR while atBottom === true');
  assert.equal(itemGbcrCount, 0, '0 child-message gBCR while atBottom === true');
  assert.equal(jumpDock.hidden, true);
  const bottomSaved = body._egdThreadScrollMemory.get('thread-perf');
  assert.equal(bottomSaved.atBottom, true);
  assert.equal(bottomSaved.anchor, null);

  // 2) Reading above in history (atBottom === false): W9-D8 anchor preserved without duplicate gBCR on matched row!
  msgEl.scrollTop = 400; // item i=10 has top=100, bottom=144 > 100
  syncJumpBottom();
  assert.equal(jumpDock.hidden, false, 'jump-bottom button shown when >160px above bottom');
  assert.equal(msgGbcrCount, 1, 'reads container rect once when scrolled up');
  assert.equal(itemGbcrCount, 11, 'stops on first visible item (i=0..10) with 0 duplicate gBCR on matched row');
  const midSaved = body._egdThreadScrollMemory.get('thread-perf');
  assert.equal(midSaved.atBottom, false);
  assert.equal(midSaved.top, 400);
  assert.deepEqual(midSaved.anchor, { id: 'm-10', offset: 0 });
});

// ---------------------------------------------------------------------------
// 4. P2-4: Unified Debug Drawer .egd-ontology-mapv2-sidebar Multi-Row Clearance Override
// ---------------------------------------------------------------------------
test('P2-4: CSS tail raises #egd-unified-debug-drawer .egd-ontology-mapv2-sidebar max-height without editing frozen L1..17856', () => {
  const begin = '/* -- Perf Wave 2 Regressions & Unified Debug Drawer Sidebar Fixes BEGIN -- */';
  const end = '/* -- Perf Wave 2 Regressions & Unified Debug Drawer Sidebar Fixes END -- */';
  const block = sliceBetween(surfaceCss, begin, end);
  assert.ok(surfaceCss.indexOf(begin) > surfaceCss.indexOf('/* -- Wave 10 Responsive & Cold-Restart Fixes END -- */'), 'appended after Wave 10 block');
  assert.ok(surfaceCss.indexOf(end) < surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */'), 'inside VISQAFIX tail');

  const rules = readCssRules(block).map((r) => ({
    selectors: r.selectors || [],
    selectorText: (r.selectors || []).join(', '),
    decls: new Map(r.declarations || []),
  }));
  const sbRule = rules.find((r) => r.selectorText.includes('#egd-unified-debug-drawer') && r.selectorText.includes('.egd-ontology-mapv2-sidebar'));
  assert.ok(sbRule, 'Unified Debug Drawer sidebar override rule present');
  for (const sel of sbRule.selectors) {
    assert.ok(sel.startsWith(':root.egd-design-virtual'), `selector scoped to :root.egd-design-virtual: ${sel}`);
  }
  const mh = sbRule.decls.get('max-height') || '';
  assert.ok(mh && mh !== '96px', `max-height overrides frozen 96px (got ${mh})`);
  const pxMatch = mh.match(/(\d+)px/);
  assert.ok(!pxMatch || Number(pxMatch[1]) >= 144, `max-height (${mh}) comfortably fits >=2 wrapped subject rows (115px)`);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false, 'no raw hex color literals');
  assert.equal(/\brgba?\s*\(/.test(block), false, 'no raw rgb/rgba color literals');
  assert.equal(/!important/.test(block), false, 'no !important');
  assert.equal(/forced-color-adjust\s*:\s*none/.test(block), false, 'no forced-color-adjust: none');
});

// ---------------------------------------------------------------------------
// 5. P2-5: closeBoardHistoryPanel() Never Calls document.getElementById('')
// ---------------------------------------------------------------------------
test('P2-5: closeBoardHistoryPanel guards empty projection id so document.getElementById("") is never called while preserving focus restoration', () => {
  const fnSrc = sliceBetween(
    surfaceJs,
    '  function closeBoardHistoryPanel(',
    '\n  async function openBoardHistoryPanel(',
  );

  const getByIdCalls = [];
  let panelRemoved = 0;
  let menuFocused = 0;
  const fakePanel = { remove: () => { panelRemoved += 1; } };
  const fakeProjEl = {
    querySelector: (sel) => (sel === '.egd-board-region-menu-button' ? { focus: () => { menuFocused += 1; } } : null),
  };

  const makeCloser = (projections, boardId) => new Function(
    'document', 'state', 'boardHistory',
    `${fnSrc}\nreturn closeBoardHistoryPanel;`,
  )(
    {
      getElementById(id) {
        getByIdCalls.push(id);
        if (id === 'egd-board-history') return fakePanel;
        if (id === 'proj-open-1') return fakeProjEl;
        return null;
      },
    },
    { boards: { projections } },
    { boardId },
  );

  // Case A: No open projection for boardHistory.boardId -> MUST NOT call getElementById('')!
  makeCloser({}, 'board-closed-1')({ restoreFocus: true });
  assert.equal(panelRemoved, 1, 'panel removed');
  assert.equal(getByIdCalls.includes(''), false, 'document.getElementById("") must NEVER be called');
  assert.deepEqual(getByIdCalls, ['egd-board-history'], 'only queries #egd-board-history when projection is absent');

  // Case B: Projection exists with empty id -> still MUST NOT call getElementById('')!
  getByIdCalls.length = 0;
  makeCloser({ p: { id: '', boardId: 'board-empty-id' } }, 'board-empty-id')({ restoreFocus: true });
  assert.equal(getByIdCalls.includes(''), false, 'empty projection.id is guarded');

  // Case C: Open projection exists -> restores focus to its menu button!
  getByIdCalls.length = 0;
  makeCloser({ p: { id: 'proj-open-1', boardId: 'board-open-1' } }, 'board-open-1')({ restoreFocus: true });
  assert.equal(getByIdCalls.includes(''), false);
  assert.deepEqual(getByIdCalls, ['egd-board-history', 'proj-open-1']);
  assert.equal(menuFocused, 1, 'restores focus to open board projection menu button');
});
