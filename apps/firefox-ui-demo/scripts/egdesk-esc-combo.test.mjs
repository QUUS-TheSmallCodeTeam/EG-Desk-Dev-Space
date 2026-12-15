// egdesk-esc-combo.test.mjs (임시 이름: Lane ESCCOMBO — 기본 꺼짐 Esc 플래그 조합 충돌 방지 및 꺼짐 음성 대조 검증).
// Mounts the real production slices of installEscapeLayers, installCanvasPlacementOps,
// installCardDragSnapAndEdgePan, installEntityFrames, and installSpatialStoryline from
// overlay/JS/eg-desk-surface.uc.js in exact boot registration order using a DOM-spec
// event dispatcher (where stopPropagation stops capture->bubble but NOT sibling capture
// listeners on the same window target).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as SpatialTour from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const surfaceSrc = readFileSync(
  new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected markers ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

function sliceTopFn(name) {
  const start = surfaceSrc.indexOf(`  function ${name}(`);
  assert.ok(start > 0, `${name} must exist in eg-desk-surface.uc.js`);
  const end = surfaceSrc.indexOf('\n  }\n', start) + 4;
  assert.ok(end > start, `${name} must end at two-space indentation`);
  return surfaceSrc.slice(start, end);
}

function makeClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...names) => { for (const n of names) if (n) set.add(n); },
    remove: (...names) => { for (const n of names) set.delete(n); },
    contains: (name) => set.has(name),
    toggle: (name, force) => (force === undefined
      ? (set.has(name) ? (set.delete(name), false) : (set.add(name), true))
      : (force ? (set.add(name), true) : (set.delete(name), false))),
    toString: () => [...set].join(' '),
  };
}

function matchesSimple(node, rawSelector) {
  const sel = rawSelector.trim().replace(/^:scope\s*>\s*/, '');
  if (!sel || !node) return false;
  const parts = sel.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
  if (!parts || parts.join('') !== sel) return false;
  for (const part of parts) {
    if (part.startsWith('.')) { if (!node.classList?.contains?.(part.slice(1))) return false; }
    else if (part.startsWith('#')) { if (node.id !== part.slice(1)) return false; }
    else if (part.startsWith('[')) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
      if (!m) return false;
      const val = node.getAttribute?.(m[1]);
      if (m[2] === undefined ? val == null : val !== m[2]) return false;
    } else {
      if (String(node.localName || '').toLowerCase() !== part.toLowerCase()) return false;
    }
  }
  return true;
}

function mountCombo({ escClearSelection = false, marqueeShapeFollow = false, marqueeEnv = '' } = {}) {
  const allNodes = [];
  const ids = new Map();
  const doc = {
    activeElement: null,
    body: null,
    documentElement: null,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => allNodes.find(n => n.isConnected && n.id === id) || null,
    querySelectorAll: (sel) => {
      const alts = String(sel).split(',').map(s => s.trim()).filter(Boolean);
      return allNodes.filter(n => n.isConnected && alts.some(alt => matchesSimple(n, alt)));
    },
    querySelector: (sel) => doc.querySelectorAll(sel)[0] || null,
    elementFromPoint: () => null,
  };

  function makeNode(tag, props = {}, ...children) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      localName: String(tag || 'div').toLowerCase(),
      tagName: String(tag || 'div').toUpperCase(),
      id: props.id || '',
      ownerDocument: doc,
      parentNode: null,
      children: [],
      isConnected: true,
      hidden: Boolean(props.hidden),
      isContentEditable: Boolean(props.isContentEditable),
      dataset: { ...(props.data || {}) },
      style: { ...(props.style || {}) },
      classList: makeClassList(props.class || ''),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k === 'id') { node.id = String(v); ids.set(node.id, node); }
        if (k === 'class') node.classList = makeClassList(String(v));
      },
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      appendChild(c) { if (c && typeof c === 'object') { c.parentNode = this; this.children.push(c); } return c; },
      insertBefore(c) { if (c && typeof c === 'object') { c.parentNode = this; this.children.unshift(c); } return c; },
      replaceChildren(...items) { this.children = []; for (const i of items) if (i && typeof i === 'object') this.appendChild(i); },
      remove() { this.isConnected = false; if (this.id && ids.get(this.id) === this) ids.delete(this.id); },
      focus() { doc.activeElement = this; },
      blur() { if (doc.activeElement === this) doc.activeElement = doc.body; },
      matches: (sel) => String(sel).split(',').map(s => s.trim()).some(alt => matchesSimple(node, alt)),
      closest(sel) { let cur = this; while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentNode; } return null; },
      contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (c.isConnected && c.matches(sel)) out.push(c); walk(c); } };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) { const l = listeners.get(type) || []; l.push(fn); listeners.set(type, l); },
      removeEventListener(type, fn) { const l = listeners.get(type) || []; listeners.set(type, l.filter(f => f !== fn)); },
      getBoundingClientRect() {
        const x = parseFloat(this.style.left || '0') || 0;
        const y = parseFloat(this.style.top || '0') || 0;
        const w = parseFloat(this.style.width || '200') || 200;
        const h = parseFloat(this.style.height || '100') || 100;
        return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
      },
    };
    if (props.id) ids.set(props.id, node);
    for (const c of children) if (c && typeof c === 'object') node.appendChild(c);
    allNodes.push(node);
    return node;
  }

  doc.documentElement = makeNode('html');
  doc.body = makeNode('body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  doc.body.appendChild(viewport);

  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
    takeRecords() { return []; }
    trigger() { if (this.target) this.cb([{ target: this.target }]); }
  }

  const winListeners = [];
  const win = {
    innerWidth: 1280, innerHeight: 720,
    performance: { now: () => 1000 },
    getComputedStyle: (el) => ({ display: el?.hidden ? 'none' : 'block', visibility: 'visible', opacity: '1', minWidth: '320px', minHeight: '250px' }),
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    setTimeout: () => 1, clearTimeout: () => {},
    addEventListener(type, fn, opts = false) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, opts = false) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = winListeners.findIndex(e => e.type === type && e.fn === fn && e.capture === capture);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    dispatchReal(type, init = {}) {
      const ev = {
        type, target: doc.activeElement || doc.body,
        defaultPrevented: false, propagationStopped: false, immediateStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.propagationStopped = true; this.immediateStopped = true; },
        ...init,
      };
      for (const entry of winListeners.slice()) {
        if (entry.type === type && entry.capture) {
          if (ev.immediateStopped) break;
          entry.fn(ev);
        }
      }
      if (!ev.propagationStopped) {
        for (const entry of winListeners.slice()) {
          if (entry.type === type && !entry.capture) {
            if (ev.immediateStopped) break;
            entry.fn(ev);
          }
        }
      }
      return ev;
    },
  };

  let frameDragging = false;
  const state = {
    pan: { x: 0, y: 0 }, zoom: 1, panTarget: { x: 0, y: 0 }, zoomTarget: 1,
    panModifier: false, canvasSnapEnabled: false, activeEntityId: null,
    canvasSelectionRevision: 0, canvasGroups: [], cardFullscreen: null,
    surface: { initialBrowserFocus: false }, railSearch: { open: false },
    agenda: { switcherOpen: false, activeAgendaId: 'b1' },
    boards: { activeProjectionId: null, projections: {} },
    codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
    codexBridge: {
      closeMemberMenu() { state.codex.memberMenu = null; },
      closeThreadMenu() { state.codex.threadMenu = null; },
      closeEngineMenu() { state.codex.engineMenu = null; },
      closeMessageMenu() { state.codex.messageMenu = null; },
      closeAgentPeek() { state.codex.agentPeek = null; },
    },
    canvasConnectors: { isConnectMode: () => false, syncAll() {} },
    entityFrames: {
      updateDropTargetForCard() {}, setDropHighlight() {}, setDropTarget() {},
      syncAll() {}, listFrames: () => [],
      isDragging: () => frameDragging,
    },
    resetWheelSession() {}, cardScrollRail: { sync() {} }, cardChromeOverlays: { scheduleSync() {} },
    setCanvasViewportTarget(cam) { if (cam?.pan) state.pan = { ...cam.pan }; if (cam?.zoom) state.zoom = cam.zoom; },
    refreshSemanticProjections() {},
  };

  let deskMenu = null;
  const prefs = {
    PREF_INVALID: 0, PREF_STRING: 32, PREF_INT: 64, PREF_BOOL: 128,
    getPrefType: (k) => (k === 'egdesk.escClearSelection' || k === 'egdesk.marqueeShapeFollow' ? 128 : 0),
    getBoolPref: (k, fb = false) => (k === 'egdesk.escClearSelection' ? escClearSelection : k === 'egdesk.marqueeShapeFollow' ? marqueeShapeFollow : fb),
    getStringPref: (_k, fb = '') => fb,
  };
  const prevServices = globalThis.Services;
  globalThis.Services = {
    prefs,
    env: { get: (k) => (k === CanvasMarquee.MARQUEE_SHAPE_FOLLOW_FLAG ? marqueeEnv : '') },
  };

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const registerEscapeLayer = (l) => { SurfaceKeys.registeredEscapeLayer(l.id, l.kind); const id = escapeLayers.push(l); return () => escapeLayers.remove(id); };

  const geomSrc = [sliceTopFn('parsePxNumber'), sliceTopFn('persistentEntityGeometry'), sliceTopFn('applyPersistentEntityGeometry')].join('\n');
  const selSrc = sliceBetween(surfaceSrc, '  function setActiveEntity(entity) {', '\n  function viewportToCanvasPoint(');
  const escHelperSrc = sliceBetween(surfaceSrc, '  const ESC_CLEAR_SELECTION_PREF =', '\n  // ---- Escape layers (UX-06) ----');
  const installEscSrc = sliceBetween(surfaceSrc, '  function installEscapeLayers() {', '\n  installEscapeLayers();');
  const placementSrc = sliceTopFn('installCanvasPlacementOps');
  const dragSnapSrc = sliceTopFn('installCardDragSnapAndEdgePan');
  const storylineSrc = sliceBetween(surfaceSrc, '  let spatialStorylineInstance = null;', '\n  let wave34UnloadBound = false;');

  let edgeRunning = false;
  const EdgePan = {
    createEdgePanLoop: () => ({
      isRunning: () => edgeRunning,
      start: () => { edgeRunning = true; },
      stop: () => { edgeRunning = false; },
    }),
    computeEdgePanVelocity: () => null,
  };
  const DragSnap = {
    createDragSnapPreview: () => ({ isVisible: () => false, show() {}, hide() {}, destroy() {}, getCurrent: () => null }),
    resolveDragSnapZone: () => null,
  };

  const baseEnv = {
    el: makeNode, document: doc, window: win, state, CSS: { escape: s => String(s) },
    EscapeLayerStack, escapeLayers, registerEscapeLayer, SurfaceKeys, SpatialTour, CanvasLayout, SurfaceState,
    DragSnap, EdgePan,
    ChromeUtils: { importESModule: () => CanvasMarquee },
    MutationObserver: FakeMutationObserver,
    servicesRef: () => ({ prefs, uuid: { generateUUID: () => ({ toString: () => 'u1' }) } }),
    isDeskCanvasCard: (n) => Boolean(n?.classList?.contains?.('egd-canvas-card')),
    isCardFullscreen: (c) => Boolean(state.cardFullscreen?.cardId === c?.id),
    cardLabelForViewportRail: n => n?.id || '',
    markAgendaDirty: () => {}, scheduleDeskSessionSave: () => {}, boardNotice: () => {},
    viewportToCanvasPoint: (x, y) => ({ x, y }), safeViewportRect: () => ({ left: 0, top: 44, width: 1280, height: 676 }),
    canvasZoom: () => 1, prefersReducedMotion: () => false, zoomRailCardClearanceSync: () => {},
    syncViewportAgendaRail: () => {}, syncBrowserCardWheelLock: () => {}, refreshDeskMinimap: () => {},
    ViewportExtras: { snapToggleView: () => ({ menuLabel: '', menuTitle: '' }), shiftClickSelection: () => ({ ids: [], activeId: null }) },
    boardRegionMenu: null,
    closeDeskMenu: () => { deskMenu = null; },
    closeBoardRegionMenu: () => {}, closeMinimapStack: () => {}, closeAgendaCloseGuard: () => {},
    closeRailSearchPanel: () => { state.railSearch.open = false; }, closeAgendaSwitcher: () => { state.agenda.switcherOpen = false; },
    closeBoardHistoryPanel: () => {}, closeDeskHistoryPanel: () => {}, closeDeskMinimap: () => {},
    setHudPresentationHidden: () => {}, exitCardFullscreen: () => { state.cardFullscreen = null; },
    closeMaximizeHudPeek: () => {}, memoRelink: null, forwardingEscape: false,
    closeBoardAgentAsk: () => {}, closeReviewDialog: () => {},
    cardChromeLayerOn: () => false,
    findSurfaceChatDropTarget: () => null,
    KeyboardEvent: class { constructor(t, i) { Object.assign(this, { type: t, ...i, defaultPrevented: false }); } preventDefault() { this.defaultPrevented = true; } stopPropagation() {} },
    viewport, layer,
  };
  const withEnv = Object.assign(Object.create(null), baseEnv);
  Object.defineProperty(withEnv, 'deskMenu', { get: () => deskMenu, enumerable: true, configurable: true });

  const api = new Function(
    '__env',
    `with (__env) {
      let cardZ = 0, cardDragSnapRuntime = null;
      ${geomSrc}
      ${selSrc}
      ${escHelperSrc}
      ${installEscSrc}
      ${placementSrc}
      ${dragSnapSrc}
      ${storylineSrc}
      installEscapeLayers();
      installCanvasPlacementOps(viewport, layer);
      installCardDragSnapAndEdgePan(viewport, layer);
      const storyline = installSpatialStoryline();
      return { setSelectedEntities, setActiveEntity, storyline, parsePxNumber };
    }`,
  )(withEnv);

  const h1 = makeNode('div', { class: 'egd-card-header' });
  const c1 = makeNode('div', { id: 'card-1', class: 'egd-canvas-card egd-memo-card', style: { left: '100px', top: '100px', width: '240px', height: '180px' } }, h1);
  c1.cancelCalls = 0; c1._egdCancelDrag = () => { c1.cancelCalls++; };
  const h2 = makeNode('div', { class: 'egd-card-header' });
  const c2 = makeNode('div', { id: 'card-2', class: 'egd-canvas-card egd-memo-card', style: { left: '400px', top: '100px', width: '240px', height: '180px' } }, h2);
  const s1 = makeNode('div', { id: 'shape-1', class: 'egd-canvas-shape egd-canvas-shape-rect', style: { left: '120px', top: '360px', width: '140px', height: '88px' } });
  layer.appendChild(c1); layer.appendChild(c2); layer.appendChild(s1);

  const selectedIds = () => doc.querySelectorAll('.egd-entity-selected').map(n => n.id);
  const cleanup = () => {
    try { api.storyline?.dispose?.(); } catch {}
    if (prevServices === undefined) delete globalThis.Services;
    else globalThis.Services = prevServices;
  };

  return {
    ...api, win, doc, state, escapeLayers, c1, h1, c2, s1, observers, selectedIds, cleanup,
    setDeskMenu: (v) => { deskMenu = v; },
    getDeskMenu: () => deskMenu,
    setFrameDragging: (v) => { frameDragging = Boolean(v); },
    isEdgeRunning: () => edgeRunning,
    moveCard: (card, x, y) => {
      card.style.left = `${x}px`; card.style.top = `${y}px`;
      for (const o of observers) if (o.target === card) o.trigger();
    },
  };
}

test('negative control (ALL_OFF): baseline parity for storyline, card drag, menu, and selection', () => {
  const m = mountCombo({ escClearSelection: false, marqueeShapeFollow: false });
  try {
    m.setSelectedEntities([m.c1, m.c2, m.s1], m.c1);
    assert.equal(m.escapeLayers.top(), null, 'OFF: selection layer is not open');

    // Storyline: Esc1 stops playing, Esc2 dismisses HUD, selection untouched
    m.storyline.register({ id: 'sl', title: 'SL', steps: [{ targetId: 'card-1', targetKind: 'card', dwellMs: 4000 }] });
    m.storyline.start();
    const e1 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e1.defaultPrevented, true);
    assert.equal(m.storyline.isPlaying(), false);
    assert.equal(m.storyline.isRegistered(), true);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1']);

    const e2 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e2.defaultPrevented, true);
    assert.equal(m.storyline.isRegistered(), false);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1']);

    // Card drag + menu: Esc closes menu only, card stays where dragged, shapes stay put
    m.win.dispatchReal('pointerdown', { target: m.h1, button: 0, isPrimary: true, pointerId: 1, clientX: 110, clientY: 110 });
    m.moveCard(m.c1, 180, 140);
    m.setDeskMenu({ contains: () => false });
    const eMenu = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(eMenu.defaultPrevented, true);
    assert.equal(m.getDeskMenu(), null);
    assert.equal(m.c1.style.left, '180px');
    assert.equal(m.s1.style.left, '120px');
    assert.equal(m.c1.cancelCalls, 0);
    m.win.dispatchReal('pointerup', { button: 0, pointerId: 1 });
    assert.equal(m.state.canvasLayoutHistory.size().undo, 1);
  } finally {
    m.cleanup();
  }
});

test('ESCSEL_ONLY: paused Storyline HUD closes on Esc2 before canvas selection clears on Esc3 (top-down one-per-Esc)', () => {
  const m = mountCombo({ escClearSelection: true, marqueeShapeFollow: false });
  try {
    m.setSelectedEntities([m.c1, m.c2], m.c1);
    m.storyline.register({ id: 'sl', title: 'SL', steps: [{ targetId: 'card-1', targetKind: 'card', dwellMs: 4000 }] });
    m.storyline.start();
    m.setDeskMenu({ contains: () => false });

    // Esc1: menu closes ONLY; storyline still playing, selection preserved
    const e1 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e1.defaultPrevented, true);
    assert.equal(m.getDeskMenu(), null);
    assert.equal(m.storyline.isPlaying(), true);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2']);

    // Esc2: playing storyline stops (HUD stays open); selection preserved
    const e2 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e2.defaultPrevented, true);
    assert.equal(m.storyline.isPlaying(), false);
    assert.equal(m.storyline.isRegistered(), true);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2']);

    // Esc3: paused Storyline HUD dismisses; selection STILL preserved!
    const e3 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e3.defaultPrevented, true);
    assert.equal(m.storyline.isRegistered(), false);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2']);

    // Esc4: now canvas selection clears!
    const e4 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e4.defaultPrevented, true);
    assert.deepEqual(m.selectedIds(), []);
    assert.equal(m.state.activeEntityId, null);
  } finally {
    m.cleanup();
  }
});

test('ESCSEL_ONLY: Esc during active card drag or entity-frame drag never clears selection mid-drag', () => {
  const m = mountCombo({ escClearSelection: true, marqueeShapeFollow: false });
  try {
    m.setSelectedEntities([m.c1], m.c1);

    // Before 4px move (hadSnapOrPan === false)
    m.win.dispatchReal('pointerdown', { target: m.h1, button: 0, isPrimary: true, pointerId: 1, clientX: 110, clientY: 110 });
    m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.deepEqual(m.selectedIds(), ['card-1'], 'Esc before 4px move must not clear selection mid-drag');
    assert.equal(m.state.activeEntityId, 'card-1');

    // Move >= 4px -> Esc1 cancels edge-pan -> Esc2 while still dragging must ALSO preserve selection
    m.win.dispatchReal('pointermove', { target: m.h1, button: 0, isPrimary: true, pointerId: 1, clientX: 180, clientY: 150 });
    m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.deepEqual(m.selectedIds(), ['card-1']);
    m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.deepEqual(m.selectedIds(), ['card-1'], 'second Esc during drag must not clear selection mid-drag');

    // Release drag -> now Esc clears selection cleanly
    m.win.dispatchReal('pointerup', { button: 0, pointerId: 1 });
    m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.deepEqual(m.selectedIds(), [], 'Esc after drag release clears selection');

    // Entity frame drag also blocks selection clear mid-drag
    m.setSelectedEntities([m.c1, m.c2], m.c1);
    m.setFrameDragging(true);
    m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2'], 'Esc during frame drag preserves selection');
    m.setFrameDragging(false);
    m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.deepEqual(m.selectedIds(), []);
  } finally {
    m.cleanup();
  }
});

test('MARQUEE_ONLY & ALL_ON: menu open + shape-ride drag closes menu on Esc1 without simultaneously cancelling drag; Esc2 cancels drag; Esc3 clears selection when ALL_ON', () => {
  for (const cfg of [
    { label: 'MARQUEE_ONLY (pref)', escClearSelection: false, marqueeShapeFollow: true },
    { label: 'ALL_ON (pref)', escClearSelection: true, marqueeShapeFollow: true },
    { label: 'ALL_ON (env)', escClearSelection: true, marqueeShapeFollow: false, marqueeEnv: '1' },
  ]) {
    const m = mountCombo(cfg);
    try {
      m.setSelectedEntities([m.c1, m.c2, m.s1], m.c1);
      m.win.dispatchReal('pointerdown', { target: m.h1, button: 0, isPrimary: true, pointerId: 1, clientX: 110, clientY: 110 });
      m.c1._egdLayerChromeDragActive = true;
      m.moveCard(m.c1, 180, 140);
      assert.equal(m.s1.style.left, '200px', `${cfg.label}: shape followed card`);
      m.setDeskMenu({ contains: () => false });

      // Esc1: closes menu ONLY; shape-ride drag must NOT also cancel on the same Esc!
      const e1 = m.win.dispatchReal('keydown', { key: 'Escape' });
      assert.equal(e1.defaultPrevented, true, `${cfg.label}: Esc1 handled`);
      assert.equal(m.getDeskMenu(), null, `${cfg.label}: menu closed on Esc1`);
      assert.equal(m.c1.cancelCalls, 0, `${cfg.label}: shape-ride drag NOT cancelled on same Esc as menu`);
      assert.equal(m.c1._egdLayerChromeDragActive, true, `${cfg.label}: drag flag still active until drag cancelled`);
      assert.equal(m.c1.style.left, '180px', `${cfg.label}: card stays at dragged pos after menu Esc`);
      assert.equal(m.s1.style.left, '200px', `${cfg.label}: shape stays at dragged pos after menu Esc`);
      assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1']);

      // Esc2: cancels shape-ride drag & restores card + mate + shape, undo = 0, selection preserved
      const e2 = m.win.dispatchReal('keydown', { key: 'Escape' });
      assert.equal(e2.defaultPrevented, true, `${cfg.label}: Esc2 handled by shapeRide`);
      assert.equal(m.c1.cancelCalls, 1, `${cfg.label}: card drag cancelled on Esc2`);
      assert.equal(Boolean(m.c1._egdLayerChromeDragActive), false, `${cfg.label}: _egdLayerChromeDragActive cleaned up on Esc cancel`);
      assert.equal(m.c1.style.left, '100px');
      assert.equal(m.c2.style.left, '400px');
      assert.equal(m.s1.style.left, '120px');
      assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1'], `${cfg.label}: selection preserved on shape-ride cancel`);

      // Release pointer: no undo recorded
      m.win.dispatchReal('pointerup', { button: 0, pointerId: 1 });
      assert.equal(m.state.canvasLayoutHistory.size().undo, 0, `${cfg.label}: cancelled drag records 0 undo`);

      // Esc3 after pointerup: clears selection ONLY when escClearSelection is ON
      const e3 = m.win.dispatchReal('keydown', { key: 'Escape' });
      if (cfg.escClearSelection) {
        assert.equal(e3.defaultPrevented, true);
        assert.deepEqual(m.selectedIds(), [], `${cfg.label}: Esc3 clears selection`);
      } else {
        assert.equal(e3.defaultPrevented, false);
        assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1'], `${cfg.label}: Esc3 leaves selection untouched`);
      }
    } finally {
      m.cleanup();
    }
  }
});

test('ALL_ON: Focus view -> Storyline HUD -> canvas selection cascade, plus input and IME protection', () => {
  const m = mountCombo({ escClearSelection: true, marqueeShapeFollow: true });
  try {
    m.setSelectedEntities([m.c1, m.c2, m.s1], m.c1);
    m.storyline.register({ id: 'sl', title: 'SL', steps: [{ targetId: 'card-1', targetKind: 'card', dwellMs: 4000 }] });
    // Registered-only (never started, no Escape listener bound): must NOT deadlock Esc selection clear
    const eRegOnly = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(eRegOnly.defaultPrevented, true, 'registered-only storyline does not deadlock selection clear');
    assert.deepEqual(m.selectedIds(), []);

    // Re-select, start then pause Storyline (now paused HUD Escape listener is active), then enter Focus View
    m.setSelectedEntities([m.c1, m.c2, m.s1], m.c1);
    m.storyline.start();
    m.storyline.stop({ reason: 'focus-enter', keepHud: true });
    m.state.cardFullscreen = { cardId: 'card-1', mode: 'focus' };
    m.doc.documentElement.classList.add('egd-card-focus-active');

    // IME composing Esc in Focus View: nothing closes
    const eImeFocus = m.win.dispatchReal('keydown', { key: 'Escape', isComposing: true, keyCode: 229, which: 229 });
    assert.equal(eImeFocus.defaultPrevented, false);
    assert.equal(m.state.cardFullscreen?.cardId, 'card-1');
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1']);

    // Esc1: exits Focus View ONLY
    const e1 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e1.defaultPrevented, true);
    assert.equal(m.state.cardFullscreen, null);
    m.doc.documentElement.classList.remove('egd-card-focus-active');
    assert.equal(m.storyline.isRegistered(), true, 'Storyline HUD remains open after exiting Focus View');
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1'], 'selection preserved after exiting Focus View');

    // Esc2: dismisses paused Storyline HUD ONLY
    const e2 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e2.defaultPrevented, true);
    assert.equal(m.storyline.isRegistered(), false);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1'], 'selection preserved after dismissing Storyline HUD');

    // Plain input focused: Esc does NOT clear canvas selection
    const inp = m.doc.createElement('input');
    m.doc.body.appendChild(inp);
    inp.focus();
    const eInp = m.win.dispatchReal('keydown', { key: 'Escape', target: inp });
    assert.equal(eInp.defaultPrevented, false);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1'], 'input focus protects selection');
    inp.blur();
    inp.remove();

    // IME composing Esc on idle desk: does NOT clear selection
    const eImeIdle = m.win.dispatchReal('keydown', { key: 'Escape', isComposing: true, keyCode: 229, which: 229 });
    assert.equal(eImeIdle.defaultPrevented, false);
    assert.deepEqual(m.selectedIds(), ['card-1', 'card-2', 'shape-1'], 'IME composing protects selection');

    // Esc3 on idle desk: clears selection
    const e3 = m.win.dispatchReal('keydown', { key: 'Escape' });
    assert.equal(e3.defaultPrevented, true);
    assert.deepEqual(m.selectedIds(), []);
    assert.equal(m.state.activeEntityId, null);
  } finally {
    m.cleanup();
  }
});
