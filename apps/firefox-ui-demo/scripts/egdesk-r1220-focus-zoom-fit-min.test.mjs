import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFitHandler(cards, safe) {
  const fitStart = surfaceSource.indexOf("    zoomFitButton.addEventListener('click', () => {");
  assert.ok(fitStart >= 0, 'zoomFitButton click handler must exist');
  const fitEnd = surfaceSource.indexOf('\n    });', fitStart);
  assert.ok(fitEnd > fitStart, 'zoomFitButton click handler end must exist');
  const body = surfaceSource.slice(surfaceSource.indexOf('{', fitStart) + 1, fitEnd);
  let target = null;
  const state = {
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    canvasUserCameraRevision: 0,
    rememberCanvasReturnView() {},
  };
  const setCanvasViewportTarget = (next) => {
    const zoom = Math.max(0.01, Math.min(4, next.zoom));
    target = { pan: { ...next.pan }, zoom };
    state.panTarget = { ...target.pan };
    state.zoomTarget = target.zoom;
  };
  const fn = new Function(
    'state',
    'layer',
    'window',
    'setCanvasViewportTarget',
    'SurfaceState',
    'persistentEntityGeometry',
    'safeViewportRect',
    `return () => {${body}\n};`,
  );
  const run = fn(
    state,
    { querySelectorAll: () => cards },
    { getComputedStyle: () => ({ visibility: 'visible' }) },
    setCanvasViewportTarget,
    SurfaceState,
    (card) => card.geometry,
    () => safe,
  );
  return { run, getTarget: () => target };
}

test('zoomFitButton centers pan at ZOOM_MIN when extent exceeds min zoom', () => {
  const cards = [
    { isConnected: true, hidden: false, getClientRects: () => [{}], geometry: { x: 0, y: 0, width: 400, height: 400 } },
    { isConnected: true, hidden: false, getClientRects: () => [{}], geometry: { x: 119600, y: 0, width: 400, height: 400 } },
  ];
  const safe = { left: 0, top: 0, width: 1000, height: 600 };
  const { run, getTarget } = extractFitHandler(cards, safe);
  run();
  const t = getTarget();
  assert.equal(t.zoom, 0.01);
  // World [0, 120000] at zoom 0.01 spans 1200px in a 1000px viewport -> centered pan.x = -100 (projects [-100, 1100]).
  assert.equal(t.pan.x, -100, `expected centered pan.x=-100 at ZOOM_MIN, got ${t.pan.x}`);
  assert.equal(t.pan.y, 298, `expected centered pan.y=298 at ZOOM_MIN, got ${t.pan.y}`);
});

test('zoomFitButton keeps normal fit unchanged when fitted zoom is at or above ZOOM_MIN', () => {
  const cards = [
    { isConnected: true, hidden: false, getClientRects: () => [{}], geometry: { x: 0, y: 0, width: 2000, height: 400 } },
  ];
  const safe = { left: 0, top: 0, width: 1000, height: 600 };
  const { run, getTarget } = extractFitHandler(cards, safe);
  run();
  const expected = SurfaceState.fitSurfaceCamera({ x: 0, y: 0, width: 2000, height: 400 }, safe, 0.9);
  assert.deepEqual(getTarget(), expected);
});
