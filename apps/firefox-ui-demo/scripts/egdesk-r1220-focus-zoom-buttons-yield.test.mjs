import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS, 'utf8');

function extractZoomAtSafeCenter() {
  const match = surfaceSource.match(/    const zoomAtSafeCenter = factor => \{([\s\S]*?)\n    \};/);
  assert.ok(match, 'zoomAtSafeCenter must be extractable');
  return new Function(
    'state',
    'preziArcPlayerInstance',
    'safeViewportRect',
    'zoomCanvasByFactor',
    `return factor => {${match[1]}\n};`,
  );
}

function extractZoomFitHandler() {
  const fitStart = surfaceSource.indexOf("    zoomFitButton.addEventListener('click', () => {");
  assert.ok(fitStart >= 0, 'zoomFitButton click handler must exist');
  const fitEnd = surfaceSource.indexOf('\n    });', fitStart);
  assert.ok(fitEnd > fitStart);
  const body = surfaceSource.slice(surfaceSource.indexOf('{', fitStart) + 1, fitEnd);
  return new Function(
    'state',
    'layer',
    'window',
    'setCanvasViewportTarget',
    'SurfaceState',
    'persistentEntityGeometry',
    'safeViewportRect',
    'preziArcPlayerInstance',
    'ZOOM_MIN',
    `return () => {${body}\n};`,
  );
}

test('zoomAtSafeCenter (zoom in/out buttons) stops storyline and cancels preziArc before zooming', () => {
  const order = [];
  let playing = true;
  const state = {
    spatialStoryline: {
      isPlaying: () => playing,
      stop: (opts) => {
        order.push({ type: 'storyline.stop', opts });
        playing = false;
      },
    },
  };
  const prezi = { cancel: () => order.push({ type: 'preziArc.cancel' }) };
  const fn = extractZoomAtSafeCenter()(
    state,
    prezi,
    () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    (factor) => order.push({ type: 'zoomCanvasByFactor', factor }),
  );
  fn(1.25);
  assert.equal(playing, false);
  assert.equal(order[0].type, 'storyline.stop');
  assert.equal(order[0].opts?.keepHud, true);
  assert.equal(order[1].type, 'preziArc.cancel');
  assert.equal(order[2].type, 'zoomCanvasByFactor');
});

test('zoomAtSafeCenter survives storyline.stop and preziArc.cancel errors', () => {
  let zoomed = false;
  const state = {
    spatialStoryline: {
      isPlaying: () => true,
      stop: () => { throw new Error('stop boom'); },
    },
  };
  const prezi = { cancel: () => { throw new Error('cancel boom'); } };
  const fn = extractZoomAtSafeCenter()(
    state,
    prezi,
    () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    () => { zoomed = true; },
  );
  assert.doesNotThrow(() => fn(0.8));
  assert.equal(zoomed, true);
});

test('zoomFitButton yields agentCameraFollow, stops storyline, and cancels preziArc', () => {
  const order = [];
  let playing = true;
  const state = {
    panTarget: { x: 100, y: 50 },
    zoomTarget: 1.5,
    canvasUserCameraRevision: 0,
    rememberCanvasReturnView() {},
    agentCameraFollow: { onUserInput: (reason) => order.push({ type: 'af.yield', reason }) },
    spatialStoryline: {
      isPlaying: () => playing,
      stop: (opts) => {
        order.push({ type: 'storyline.stop', opts });
        playing = false;
      },
    },
  };
  const prezi = { cancel: () => order.push({ type: 'preziArc.cancel' }) };
  const fn = extractZoomFitHandler()(
    state,
    { querySelectorAll: () => [] },
    { getComputedStyle: () => ({ visibility: 'visible' }) },
    (next) => {
      order.push({ type: 'setViewport', next });
      state.panTarget = { ...next.pan };
      state.zoomTarget = next.zoom;
    },
    SurfaceState,
    (card) => card.geometry,
    () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    prezi,
    0.01,
  );
  fn();
  assert.equal(playing, false);
  assert.deepEqual(order.map(e => e.type), ['af.yield', 'storyline.stop', 'preziArc.cancel', 'setViewport']);
  assert.equal(order[0].reason, 'zoom');
  assert.equal(order[1].opts?.keepHud, true);
});

test('zoomOutButton and zoomInButton listeners keep expected wiring without modifying zoomCanvasByFactor', () => {
  assert.match(surfaceSource, /zoomOutButton\.addEventListener\('click', \(\) => zoomAtSafeCenter\(1 \/ ViewportExtras\.ZOOM_STEP\)\)/);
  assert.match(surfaceSource, /zoomInButton\.addEventListener\('click', \(\) => zoomAtSafeCenter\(ViewportExtras\.ZOOM_STEP\)\)/);
  const factorMatch = surfaceSource.match(/    const zoomCanvasByFactor = \(factor, cx, cy\) => \{([\s\S]*?)\n    \};/);
  assert.ok(factorMatch);
  assert.equal(factorMatch[1].includes('spatialStoryline'), false, 'wheel-shared zoomCanvasByFactor must remain untouched');
});
