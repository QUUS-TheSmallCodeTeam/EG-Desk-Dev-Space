import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS, 'utf8');

function extractHandleCanvasZoomKeydown() {
  const match = surfaceSource.match(/    const handleCanvasZoomKeydown = \(ev\) => \{([\s\S]*?)\n    \};\n    \/\/ 리셋/);
  assert.ok(match, 'handleCanvasZoomKeydown body must be extractable');
  return match[1];
}

function makeHarness({ revealThrows = false, animatorThrows = false, cardFullscreen = null } = {}) {
  const body = extractHandleCanvasZoomKeydown();
  const state = {
    pan: { x: 40, y: 20 },
    zoom: 0.9,
    panTarget: { x: 170, y: 80 },
    zoomTarget: 0.55,
    cardFullscreen,
    agentCameraFollow: { onUserInput() {} },
    canvasUserCameraRevision: 0,
  };
  let scheduled = 0;
  let cancelCalled = false;
  const deskReveal = { active: revealThrows, exiting: revealThrows };
  const deskRevealCommitIfActive = () => {
    if (revealThrows) throw new Error('deskReveal commit boom');
    return true;
  };
  const focusStageAnimator = {
    isActive: () => animatorThrows || revealThrows,
    cancel: () => {
      cancelCalled = true;
      if (animatorThrows) throw new Error('animator cancel boom');
    },
  };
  const fn = new Function(
    'state',
    'syncPanModeCursor',
    'zoomCanvasByFactor',
    'window',
    'scheduleAnimate',
    'ViewportExtras',
    'deskReveal',
    'deskRevealCommitIfActive',
    'focusStageAnimator',
    'deskRevealHandleKeyZoom',
    'preziArcPlayerInstance',
    `return function handleCanvasZoomKeydown(ev) {${body}\n    };`,
  );
  const handler = fn(
    state,
    () => {},
    () => {},
    { innerWidth: 1280, innerHeight: 800 },
    () => { scheduled += 1; },
    { ZOOM_STEP: 1.25 },
    deskReveal,
    deskRevealCommitIfActive,
    focusStageAnimator,
    () => false,
    null,
  );
  return { handler, state, getScheduled: () => scheduled, wasCancelCalled: () => cancelCalled };
}

test('Cmd/Ctrl+0 still resets camera and prevents default if deskRevealCommitIfActive throws', () => {
  const h = makeHarness({ revealThrows: true, cardFullscreen: null });
  let prevented = false;
  assert.doesNotThrow(() => h.handler({ key: '0', metaKey: true, preventDefault() { prevented = true; } }));
  assert.equal(h.wasCancelCalled(), true, 'focusStageAnimator.cancel should still run after deskReveal throw');
  assert.deepEqual(h.state.panTarget, { x: 40 / 0.9, y: 20 / 0.9 });
  assert.equal(h.state.zoomTarget, 1);
  assert.equal(h.getScheduled(), 1);
  assert.equal(prevented, true);
});

test('Cmd/Ctrl+0 still resets camera and prevents default if focusStageAnimator.cancel throws', () => {
  const h = makeHarness({ animatorThrows: true, cardFullscreen: null });
  let prevented = false;
  assert.doesNotThrow(() => h.handler({ key: '0', ctrlKey: true, preventDefault() { prevented = true; } }));
  assert.equal(h.wasCancelCalled(), true);
  assert.deepEqual(h.state.panTarget, { x: 40 / 0.9, y: 20 / 0.9 });
  assert.equal(h.state.zoomTarget, 1);
  assert.equal(h.getScheduled(), 1);
  assert.equal(prevented, true);
});
