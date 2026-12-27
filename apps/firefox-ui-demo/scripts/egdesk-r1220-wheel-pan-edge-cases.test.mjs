// Round 20261220 lane wheel review follow-up (F3a, F3b, F3c, focusStageAnimator cancel origin sync):
//  - F3a: mouseup with buttons === 0 (or pan button bit released) recovers a stuck pan if original mouseup was lost.
//  - F3b: unrelated button mouseup while left button is still held does not cancel pendingLeftPan.
//  - F3c: Ctrl/Cmd+0 camera reset during active pan shifts active pan origin so next 1px move starts from 0.
//  - focusStageAnimator.cancel() inside zoomCanvasByFactor includes the cancel snap in pan origin delta.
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
    querySelectorAll() { return []; },
    querySelector() { return null; },
    contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
  };
  return node;
}

function mountHarness({ leftDragFlag = null, zoom = 1, panX = 0, panY = 0, targetX = panX, targetY = panY, focusAnimatorActive = false } = {}) {
  const zoomBlock = M.cutBlock(src, 'const zoomCanvasByFactor = (factor, cx, cy) => {').text;
  const ptrStart = src.indexOf('    const beginCanvasPan = (ev) => {');
  const ptrEnd = src.indexOf('\n    // Global wheel capture:', ptrStart);
  const pointerBlock = src.slice(ptrStart, ptrEnd);
  const keyBlock = M.cutBlock(src, 'const handleCanvasZoomKeydown = (ev) => {').text;

  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  const marquee = makeNode('div', { id: 'egd-selection-marquee', style: { display: 'none' } });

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
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ev };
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
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
  };
  const state = {
    activeTool: 'select',
    panModifier: false,
    pan: { x: panX, y: panY },
    panTarget: { x: targetX, y: targetY },
    zoom,
    zoomTarget: zoom,
    activeEntityId: null,
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    codex: { boardDrawUi: false },
    expandCanvasSelection: hits => hits,
  };
  let animatorActive = focusAnimatorActive;
  const focusStageAnimator = {
    isActive: () => animatorActive,
    cancel: () => { animatorActive = false; },
  };
  const deps = {
    viewport, layer, marquee, window: win, document: doc, state, frame: 0,
    focusStageAnimator,
    ZOOM_MIN: 0.01, ZOOM_MAX: 4,
    ViewportExtras: { ZOOM_STEP: 1.25 },
    ChromeUtils: { importESModule: () => CanvasMarquee },
    SurfaceState: { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: pts => pts },
    DOCK_ANNOTATION_SELECTOR: '.egd-canvas-shape',
    dockAnnotationsHidden: () => false,
    isCardFullscreen: () => false,
    syncPanModeCursor: () => {},
    scheduleAnimate: () => {},
    apply: () => {},
    exitCardFullscreen: () => {},
    enterLocalDesk: () => {},
    finishCanvasLabelEdits: () => false,
    setActiveEntity: () => {},
    setSelectedEntities: () => {},
    boardDrawBegins: () => false,
    activeToolIsShape: () => false,
    shapeTypeForTool: () => 'rect',
    viewportToCanvasPoint: (x, y) => ({ x, y }),
    createCanvasShape: () => makeNode('div'),
    beginCanvasLabelEdit: () => {},
    updateCanvasPathGeometry: () => {},
    updateCanvasShapeGeometry: () => {},
    markAgendaDirty: () => {},
    readSurfacePref: (key) => (key === 'egdesk.leftDragPan' ? leftDragFlag : null),
  };
  const body = `${zoomBlock}\n${pointerBlock}\n${keyBlock}\nreturn { zoomCanvasByFactor, handleCanvasZoomKeydown };`;
  const api = new Function(...Object.keys(deps), body)(...Object.values(deps));
  return { ...api, win, doc, state, fireViewport };
}

test('F3a: lost middle mouseup without blur recovers on next mouseup with buttons === 0, while held middle button still ignores unrelated mouseup', () => {
  const h = mountHarness();
  h.fireViewport({ button: 1, buttons: 4, clientX: 400, clientY: 300 });
  h.win.fire('mousemove', { clientX: 500, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: 100, y: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');

  // While middle button IS still held (buttons=4), left button release keeps panning
  h.win.fire('mouseup', { button: 0, buttons: 4 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true');
  h.win.fire('mousemove', { clientX: 510, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: 110, y: 0 });

  // Middle mouseup was dropped (no blur); next click+release reports buttons === 0 -> recovers and clears pan
  h.win.fire('mouseup', { button: 0, buttons: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined, 'mouseup with buttons === 0 must clear stuck pan');
  h.win.fire('mousemove', { clientX: 600, clientY: 300, buttons: 0 });
  assert.deepEqual(h.state.panTarget, { x: 110, y: 0 }, 'no ghost pan after buttons === 0 recovery');
});

test('F3b: pendingLeftPan (<4px) is not cancelled by unrelated right-button mouseup while left button stays held', () => {
  const h = mountHarness({ leftDragFlag: 'on' });
  h.fireViewport({ button: 0, buttons: 1, clientX: 400, clientY: 300 });

  // Right button released while left button is still held (buttons=1)
  h.win.fire('mouseup', { button: 2, buttons: 1 });

  // Crossing 4px threshold must still activate left-drag pan
  h.win.fire('mousemove', { clientX: 420, clientY: 300, buttons: 1 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, 'true', 'pendingLeftPan must survive unrelated button release');
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 });
  h.win.fire('mouseup', { button: 0, buttons: 0 });
  assert.equal(h.doc.documentElement.dataset.egdPanDragging, undefined);

  // If left button is NOT held (buttons=0) on right-button mouseup, pendingLeftPan clears
  h.fireViewport({ button: 0, buttons: 1, clientX: 400, clientY: 300 });
  h.win.fire('mouseup', { button: 2, buttons: 0 });
  h.win.fire('mousemove', { clientX: 430, clientY: 300, buttons: 1 });
  assert.deepEqual(h.state.panTarget, { x: 20, y: 0 }, 'pendingLeftPan clears when buttons === 0');
});

test('F3c: Ctrl/Cmd+0 camera reset during active pan shifts pan origin so subsequent 1px move starts from there instead of snapping back', () => {
  const h = mountHarness();
  h.fireViewport({ button: 1, buttons: 4, clientX: 400, clientY: 300 });
  h.win.fire('mousemove', { clientX: 500, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: 100, y: 0 });

  // Press Ctrl+0 while still holding middle button, from another zoom so the reset moves the camera
  h.state.zoomTarget = 0.5;
  h.handleCanvasZoomKeydown({ key: '0', ctrlKey: true, metaKey: false, altKey: false, isComposing: false, keyCode: 48, preventDefault() {}, stopImmediatePropagation() {} });
  const reset = { ...h.state.panTarget };
  assert.notEqual(reset.x, 100);
  assert.equal(h.state.zoomTarget, 1);

  // Move +1px right: must move on from there, NOT snap back to x=101
  h.win.fire('mousemove', { clientX: 501, clientY: 300, buttons: 4 });
  assert.deepEqual(h.state.panTarget, { x: reset.x + 1, y: reset.y }, `expected ${reset.x + 1},${reset.y}, got ${JSON.stringify(h.state.panTarget)}`);
  h.win.fire('mouseup', { button: 1, buttons: 0 });
});

test('zoomCanvasByFactor includes focusStageAnimator.cancel() panTarget snap in active pan origin delta', () => {
  const h = mountHarness({ zoom: 1, panX: 40, panY: 0, targetX: 100, targetY: 0, focusAnimatorActive: true });
  h.fireViewport({ button: 1, buttons: 4, clientX: 400, clientY: 300 });

  // focusStageAnimator.cancel() snaps panTarget.x from 100 -> 40, then zooms 1.25x around 400 -> 400 - (400 - 40)*1.25 = -50
  h.zoomCanvasByFactor(1.25, 400, 300);
  assert.ok(Math.abs(h.state.panTarget.x - (-50)) < 1e-9);

  // 0px mousemove must keep -50 (not jump +60 to +10)
  h.win.fire('mousemove', { clientX: 400, clientY: 300, buttons: 4 });
  assert.ok(Math.abs(h.state.panTarget.x - (-50)) < 1e-9, `expected -50 after cancel+zoom, got ${h.state.panTarget.x}`);
  h.win.fire('mouseup', { button: 1, buttons: 0 });
});
