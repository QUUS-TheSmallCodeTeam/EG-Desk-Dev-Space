// Round 20261220 lane wheel: active pan origin preservation across zoom/wheel-pan (Section 5),
// window blur cleanup for non-left-drag pans, and button-matched mouseup (Section 5.1).
import assert from 'node:assert/strict';
import test from 'node:test';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';

const src = M.surfaceSource();

function makeClassList(initial = '') {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...names) => { for (const n of names) if (n) set.add(n); },
    remove: (...names) => { for (const n of names) set.delete(n); },
    contains: (name) => set.has(name),
  };
}

function makeNode(tag, props = {}) {
  const node = {
    tag,
    id: props.id || '',
    dataset: {},
    style: { ...(props.style || {}) },
    classList: makeClassList(props.class || ''),
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: false,
    listeners: new Map(),
    _rect: props.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    getBoundingClientRect() { return this._rect; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some((part) => {
        const classes = part.split('.').slice(1);
        return classes.length > 0 && classes.every(c => this.classList.contains(c));
      });
    },
    closest(selector) { let cur = this; while (cur) { if (cur.matches?.(selector)) return cur; cur = cur.parentNode; } return null; },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.isConnected && c.matches(selector)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
  };
  return node;
}

function mountPanZoomHarness({ leftDragFlag = null, zoom = 0.55, panX = 0, panY = 0 } = {}) {
  const panByWheelBlock = M.cutBlock(src, 'const panCanvasByWheel = (ev) => {').text;
  const zoomBlock = M.cutBlock(src, 'const zoomCanvasByFactor = (factor, cx, cy) => {').text;
  const ptrStart = src.indexOf('    const beginCanvasPan = (ev) => {');
  const ptrEnd = src.indexOf('\n    // Global wheel capture:', ptrStart);
  assert.ok(ptrStart > 0 && ptrEnd > ptrStart, 'pointer block found');
  const pointerBlock = src.slice(ptrStart, ptrEnd);

  const blurStart = src.indexOf("    window.addEventListener('blur', () => {", ptrEnd);
  assert.ok(blurStart > ptrEnd, 'blur listener found');
  const blurOpen = src.indexOf('{', blurStart);
  const blurClose = M.matchBrace(src, blurOpen);
  const blurBlock = src.slice(blurStart, blurClose + 3); // include `);`

  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  const marquee = makeNode('div', { id: 'egd-selection-marquee', style: { display: 'none' } });
  const card1 = makeNode('div', { id: 'card-1', class: 'egd-canvas-card', rect: { left: 100, top: 100, right: 260, bottom: 220, width: 160, height: 120 } });
  layer.appendChild(card1);

  const winListeners = new Map();
  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    cancelAnimationFrame() {},
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    fire(type, ev = {}) {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev };
      for (const fn of winListeners.get(type) || []) fn(event);
      return event;
    },
  };
  const fireViewport = (ev) => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, target: viewport, ...ev };
    for (const fn of viewport.listeners.get('mousedown') || []) fn(event);
    return event;
  };
  const doc = {
    documentElement: { dataset: {} },
    querySelectorAll: (sel) => layer.querySelectorAll(sel),
    querySelector: (sel) => layer.querySelector(sel),
    getElementById: (id) => (id === 'card-1' ? card1 : null),
  };
  const state = {
    activeTool: 'select',
    panModifier: false,
    pan: { x: panX, y: panY },
    panTarget: { x: panX, y: panY },
    zoom,
    zoomTarget: zoom,
    activeEntityId: 'card-1',
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    codex: { boardDrawUi: false },
    expandCanvasSelection: hits => hits,
  };
  let frame = 0;
  const log = { animates: 0, wheelResets: 0 };
  const deps = {
    viewport, layer, marquee, window: win, document: doc, state, frame,
    ZOOM_MIN: 0.01, ZOOM_MAX: 4, WHEEL_PAN_SPEED: 1.15,
    normalizeWheelDelta: () => 1,
    ChromeUtils: { importESModule: () => CanvasMarquee },
    SurfaceState: { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: pts => pts },
    DOCK_ANNOTATION_SELECTOR: '.egd-canvas-shape, .egd-memo-card',
    dockAnnotationsHidden: () => false,
    isCardFullscreen: () => false,
    syncPanModeCursor: () => {},
    scheduleAnimate: () => { log.animates += 1; },
    apply: () => {},
    exitCardFullscreen: () => {},
    enterLocalDesk: () => {},
    resetWheelSession: () => { log.wheelResets += 1; },
    finishCanvasLabelEdits: () => false,
    setActiveEntity: (entity) => { state.activeEntityId = entity?.id || null; },
    setSelectedEntities: () => {},
    boardDrawBegins: () => false,
    activeToolIsShape: () => false,
    shapeTypeForTool: () => 'rect',
    viewportToCanvasPoint: (x, y) => ({ x, y }),
    createCanvasShape: () => makeNode('div', { class: 'egd-canvas-shape' }),
    beginCanvasLabelEdit: () => {},
    updateCanvasPathGeometry: () => {},
    updateCanvasShapeGeometry: () => {},
    markAgendaDirty: () => {},
    readSurfacePref: (key) => (key === 'egdesk.leftDragPan' ? leftDragFlag : null),
  };
  const body = `${panByWheelBlock}\n${zoomBlock}\n${pointerBlock}\n${blurBlock}\nreturn { panCanvasByWheel, zoomCanvasByFactor };`;
  const api = new Function(...Object.keys(deps), body)(...Object.values(deps));
  return { ...api, win, doc, state, marquee, fireViewport, log };
}

test('1. Section 5: holding middle-button pan, zooming 1.25x at pointer x=400, then 0px or +10px move keeps world point pinned under hand', () => {
  const h = mountPanZoomHarness({ zoom: 0.55, panX: 0, panY: 0 });
  const worldX = 400 / 0.55;

  // Grab background at screen x=400 with middle button
  h.fireViewport({ button: 1, clientX: 400, clientY: 300, buttons: 4 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');

  // Zoom 1.25x at pointer (400, 300): zoomTarget = 0.6875, panTarget.x = -100
  h.zoomCanvasByFactor(1.25, 400, 300);
  assert.ok(Math.abs(h.state.zoomTarget - 0.6875) < 1e-9);
  assert.ok(Math.abs(h.state.panTarget.x - (-100)) < 1e-9);

  // Re-notification at same x=400 (0px delta): must NOT overwrite panTarget.x back to 0
  h.win.fire('mousemove', { clientX: 400, clientY: 300, buttons: 4 });
  assert.ok(Math.abs(h.state.panTarget.x - (-100)) < 1e-9, `0px move must keep zoom anchor -100 (got ${h.state.panTarget.x})`);

  // Move +10px right to x=410: panTarget.x = -90, world point sits at screen 410 (0px drift from hand)
  h.win.fire('mousemove', { clientX: 410, clientY: 300, buttons: 4 });
  assert.ok(Math.abs(h.state.panTarget.x - (-90)) < 1e-9, `+10px move must yield -90 (got ${h.state.panTarget.x})`);
  const screenAfter = worldX * h.state.zoomTarget + h.state.panTarget.x;
  assert.ok(Math.abs(screenAfter - 410) < 1e-9, `grabbed world point must sit at hand x=410 (got ${screenAfter})`);

  h.win.fire('mouseup', { button: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
});

test('2. Section 5: keyboard center zoom (cx=600) while holding pan + 10px move preserves center-zoom offset instead of snapping back +150px', () => {
  const h = mountPanZoomHarness({ zoom: 0.55, panX: 0, panY: 0 });
  h.fireViewport({ button: 1, clientX: 400, clientY: 300, buttons: 4 });
  h.zoomCanvasByFactor(1.25, 600, 400);
  assert.ok(Math.abs(h.state.panTarget.x - (-150)) < 1e-9);

  h.win.fire('mousemove', { clientX: 410, clientY: 300, buttons: 4 });
  assert.ok(Math.abs(h.state.panTarget.x - (-140)) < 1e-9, `expected -140, got ${h.state.panTarget.x}`);
  h.win.fire('mouseup', { button: 1 });
});

test('3. Section 5: wheel-pan during drag and zoom during pendingLeftPan (<4px) both preserve pan origin', () => {
  const h1 = mountPanZoomHarness({ zoom: 1, panX: 0, panY: 0 });
  h1.fireViewport({ button: 1, clientX: 300, clientY: 300, buttons: 4 });
  h1.panCanvasByWheel({ deltaX: 40, deltaY: 0 }); // panTarget.x = -46
  const afterWheel = h1.state.panTarget.x;
  h1.win.fire('mousemove', { clientX: 305, clientY: 300, buttons: 4 });
  assert.ok(Math.abs(h1.state.panTarget.x - (afterWheel + 5)) < 1e-9, `wheel pan delta preserved (got ${h1.state.panTarget.x})`);
  h1.win.fire('mouseup', { button: 1 });

  // pendingLeftPan with leftDragPan=on: zoom before crossing 4px threshold
  const h2 = mountPanZoomHarness({ leftDragFlag: 'on', zoom: 0.55, panX: 0, panY: 0 });
  h2.fireViewport({ button: 0, clientX: 400, clientY: 300, buttons: 1 });
  h2.zoomCanvasByFactor(1.25, 400, 300); // panTarget.x = -100
  h2.win.fire('mousemove', { clientX: 410, clientY: 300, buttons: 1 }); // crosses 4px -> starts pan
  assert.ok(Math.abs(h2.state.panTarget.x - (-90)) < 1e-9, `pendingLeftPan preserves zoom anchor -90 (got ${h2.state.panTarget.x})`);
  h2.win.fire('mouseup', { button: 0 });
});

test('4. Section 5.1: window blur ends middle-button pan so returning to window neither ghost-pans nor hijacks next marquee', () => {
  const h = mountPanZoomHarness({ zoom: 1, panX: 0, panY: 0 });
  h.fireViewport({ button: 1, clientX: 400, clientY: 300, buttons: 4 });
  h.win.fire('mousemove', { clientX: 420, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');

  // Window blurs while middle button is released outside the window
  h.win.fire('blur', {});
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined, 'blur must clear pan dragging state');

  // Returning to window with no button held: mousemove must NOT ghost-pan
  h.win.fire('mousemove', { clientX: 600, clientY: 500, buttons: 0 });
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 }, 'no ghost pan after blur');

  // Next left-drag marquee must grow normally without camera movement
  h.fireViewport({ button: 0, clientX: 80, clientY: 80, buttons: 1 });
  assert.equal(h.marquee.style.display, 'block');
  h.win.fire('mousemove', { clientX: 300, clientY: 260, buttons: 1 });
  assert.equal(h.marquee.style.width, '220px', 'marquee must not be hijacked by leftover pan');
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 });
  h.win.fire('mouseup', { button: 0 });
});

test('5. Section 5.1: releasing an unrelated mouse button does not cancel an active middle-button pan', () => {
  const h = mountPanZoomHarness({ zoom: 1, panX: 0, panY: 0 });
  h.fireViewport({ button: 1, clientX: 400, clientY: 300, buttons: 4 });
  h.win.fire('mousemove', { clientX: 415, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: 15, y: 0 });

  // Unrelated left button released while middle button is still held
  h.win.fire('mouseup', { button: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true', 'left mouseup must not cancel middle-button pan');
  h.win.fire('mousemove', { clientX: 425, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: 25, y: 0 }, 'middle-button pan continues smoothly');

  // Matching middle button released -> ends pan cleanly
  h.win.fire('mouseup', { button: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);
  h.win.fire('mousemove', { clientX: 500, clientY: 300, buttons: 0 });
  assert.deepEqual(h.state.panTarget, { x: 25, y: 0 });
});
