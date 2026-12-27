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

function makeKeydownHarness(overrides = {}) {
  const body = extractHandleCanvasZoomKeydown();
  const state = overrides.state ?? {
    pan: { x: 170, y: 80 },
    zoom: 0.55,
    panTarget: { x: 170, y: 80 },
    zoomTarget: 0.55,
    cardFullscreen: null,
    agentCameraFollow: { onUserInput() {} },
    canvasUserCameraRevision: 0,
  };
  let scheduled = 0;
  const calls = [];
  const deskReveal = overrides.deskReveal ?? { active: false, exiting: false };
  const deskRevealCommitIfActive = overrides.deskRevealCommitIfActive ?? (() => {
    calls.push('deskRevealCommitIfActive');
    deskReveal.active = false;
    deskReveal.exiting = false;
    state.cardFullscreen = null;
    return true;
  });
  let animatorActive = Boolean(overrides.animatorActive);
  const focusStageAnimator = overrides.focusStageAnimator ?? {
    isActive: () => animatorActive,
    cancel: () => {
      calls.push('focusStageAnimator.cancel');
      animatorActive = false;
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
    'safeViewportRect',
    `return function handleCanvasZoomKeydown(ev) {${body}\n    };`,
  );
  const handler = fn(
    state,
    () => {},
    (factor) => calls.push(`zoom:${factor}`),
    { innerWidth: 1280, innerHeight: 800 },
    () => { scheduled += 1; calls.push('scheduleAnimate'); },
    { ZOOM_STEP: 1.25 },
    deskReveal,
    deskRevealCommitIfActive,
    focusStageAnimator,
    () => false,
    overrides.preziArcPlayerInstance ?? null,
    () => ({ left: 100, top: 40, width: 1100, height: 700 }),
  );
  return {
    handler,
    state,
    calls,
    deskReveal,
    get scheduled() { return scheduled; },
    isAnimatorActive: () => animatorActive,
  };
}

test('Cmd/Ctrl+0 commits an exiting DeskReveal transition so exit frames cannot overwrite reset', () => {
  const h = makeKeydownHarness({
    state: {
      pan: { x: 40, y: 20 },
      zoom: 0.9,
      panTarget: { x: 170, y: 80 },
      zoomTarget: 0.55,
      cardFullscreen: { cardId: 'card-a', mode: 'focus' },
      agentCameraFollow: { onUserInput() {} },
      canvasUserCameraRevision: 0,
    },
    deskReveal: { active: true, exiting: true },
  });
  let prevented = false;
  h.handler({ key: '0', metaKey: true, ctrlKey: false, altKey: false, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(h.calls.includes('deskRevealCommitIfActive'), 'must commit exiting deskReveal before scheduling reset');
  assert.equal(h.deskReveal.active, false);
  assert.equal(h.deskReveal.exiting, false);
  assert.deepEqual(h.state.panTarget, { x: 650 - (650 - 170) / 0.55, y: 390 - (390 - 80) / 0.55 }, 'the middle of the view stays');
  assert.equal(h.state.zoomTarget, 1);
  assert.equal(h.scheduled, 1);
  assert.ok(
    h.calls.indexOf('deskRevealCommitIfActive') < h.calls.indexOf('scheduleAnimate'),
    'deskReveal must commit before scheduleAnimate',
  );
});

test('Cmd/Ctrl+0 does not commit a non-exiting DeskReveal gesture', () => {
  const h = makeKeydownHarness({
    state: {
      pan: { x: 40, y: 20 },
      zoom: 0.9,
      panTarget: { x: 40, y: 20 },
      zoomTarget: 0.9,
      cardFullscreen: { cardId: 'card-a', mode: 'focus' },
      agentCameraFollow: { onUserInput() {} },
      canvasUserCameraRevision: 0,
    },
    deskReveal: { active: true, exiting: false },
  });
  h.handler({ key: '0', ctrlKey: true, metaKey: false, altKey: false, preventDefault() {} });
  assert.equal(h.calls.includes('deskRevealCommitIfActive'), false);
  assert.equal(h.deskReveal.active, true);
});

test('Cmd/Ctrl+0 cancels an active FocusStage exit glide when cardFullscreen is null', () => {
  const h = makeKeydownHarness({
    state: {
      pan: { x: 50, y: 30 },
      zoom: 0.85,
      panTarget: { x: 170, y: 80 },
      zoomTarget: 0.55,
      cardFullscreen: null,
      agentCameraFollow: { onUserInput() {} },
      canvasUserCameraRevision: 0,
    },
    animatorActive: true,
  });
  h.handler({ key: '0', ctrlKey: true, metaKey: false, altKey: false, preventDefault() {} });
  assert.ok(h.calls.includes('focusStageAnimator.cancel'), 'must cancel direct-exit focusStageAnimator');
  assert.equal(h.isAnimatorActive(), false);
  assert.deepEqual(h.state.panTarget, { x: 650 - (650 - 50) / 0.85, y: 390 - (390 - 30) / 0.85 }, 'the middle of the view the glide stopped at stays');
  assert.equal(h.state.zoomTarget, 1);
  assert.equal(h.scheduled, 1);
});

test('Cmd/Ctrl+0 does not cancel FocusStage enter glide while cardFullscreen is still active', () => {
  const h = makeKeydownHarness({
    state: {
      pan: { x: 50, y: 30 },
      zoom: 0.85,
      panTarget: { x: 50, y: 30 },
      zoomTarget: 0.85,
      cardFullscreen: { cardId: 'card-a', mode: 'focus' },
      agentCameraFollow: { onUserInput() {} },
      canvasUserCameraRevision: 0,
    },
    animatorActive: true,
  });
  h.handler({ key: '0', metaKey: true, ctrlKey: false, altKey: false, preventDefault() {} });
  assert.equal(h.calls.includes('focusStageAnimator.cancel'), false);
  assert.equal(h.isAnimatorActive(), true);
});

test('Cmd/Ctrl+0 during IME composition leaves exiting transitions untouched', () => {
  const h = makeKeydownHarness({
    state: {
      pan: { x: 40, y: 20 },
      zoom: 0.9,
      panTarget: { x: 170, y: 80 },
      zoomTarget: 0.55,
      cardFullscreen: { cardId: 'card-a', mode: 'focus' },
      agentCameraFollow: { onUserInput() {} },
      canvasUserCameraRevision: 0,
    },
    deskReveal: { active: true, exiting: true },
    animatorActive: true,
  });
  h.handler({ key: '0', metaKey: true, isComposing: true, preventDefault() {} });
  assert.equal(h.calls.length, 0);
  assert.equal(h.deskReveal.active, true);
  assert.equal(h.isAnimatorActive(), true);
});

test('Cmd/Ctrl+0 on already-reset camera does not bump canvasUserCameraRevision', () => {
  const h = makeKeydownHarness({
    state: {
      pan: { x: 0, y: 0 },
      zoom: 1,
      panTarget: { x: 0, y: 0 },
      zoomTarget: 1,
      cardFullscreen: null,
      agentCameraFollow: { onUserInput() {} },
      canvasUserCameraRevision: 7,
    },
    animatorActive: false,
  });
  h.handler({ key: '0', metaKey: true, preventDefault() {} });
  assert.equal(h.state.canvasUserCameraRevision, 7);
});

test('Cmd/Ctrl+0 at 100% leaves the camera where it is, however far from the origin', () => {
  const at = { x: -5200, y: 3100 };
  const h = makeKeydownHarness({ state: { pan: { ...at }, zoom: 1, panTarget: { ...at }, zoomTarget: 1, cardFullscreen: null, agentCameraFollow: { onUserInput() {} }, canvasUserCameraRevision: 7 } });
  h.handler({ key: '0', metaKey: true, preventDefault() {} });
  assert.deepEqual(h.state.panTarget, at);
  assert.equal(h.state.canvasUserCameraRevision, 7);
});

test('Cmd/Ctrl+0 that would show an empty Desk brings the nearest card into view, and only then', () => {
  const safe = { left: 100, top: 40, width: 1100, height: 700 };
  const reopenShow = surfaceSource.slice(surfaceSource.indexOf('  function reopenShow('), surfaceSource.indexOf('  // What ⌘Z can change, by id'));
  const press = (rects, pan, zoom, others = {}) => {
    const state = { pan: { ...pan }, zoom, panTarget: { ...pan }, zoomTarget: zoom, cardFullscreen: null };
    state.setCanvasPanTarget = next => { state.panTarget = next; };
    const world = () => ({ left: (safe.left - state.panTarget.x) / state.zoomTarget, top: (safe.top - state.panTarget.y) / state.zoomTarget,
      right: (safe.left + safe.width - state.panTarget.x) / state.zoomTarget, bottom: (safe.top + safe.height - state.panTarget.y) / state.zoomTarget });
    const node = rect => ({ rect, hidden: false, getClientRects: () => [{}] });
    const found = selector => (selector.includes('.egd-canvas-card') ? rects.map(node) : selector.startsWith('.egd-canvas-shape') ? (others.shapes || []).filter(shape => !selector.includes(`.egd-canvas-shape-${shape.kind}`)).map(node)
      : (others.names || []).map(name => ({ ...node(null), parentNode: node(name.frame), offsetLeft: 12, offsetTop: 10, offsetWidth: 180, offsetHeight: 28 })));
    new Function('state', 'safeViewportRect', 'safeViewportWorldRect', 'document', 'persistentEntityGeometry', 'scheduleAnimate', 'syncPanModeCursor', 'window',
      `${reopenShow} return ev => {${extractHandleCanvasZoomKeydown()}\n};`)(state, () => safe, world, { querySelectorAll: found }, card => card.rect, () => {}, () => {}, {})({ key: '0', metaKey: true, preventDefault() {} });
    const view = world();
    return { state, shown: rects.filter(r => r.x < view.right && r.x + r.width > view.left && r.y < view.bottom && r.y + r.height > view.top) };
  };
  const near = { x: 4000, y: 2000, width: 400, height: 300 }, far = { x: 12000, y: 2000, width: 400, height: 300 };
  // From afar both cards were in view, at 100% the middle between them is bare.
  const bare = press([far, near], { x: 100 - 2500 * 0.1, y: 40 - 500 * 0.1 }, 0.1);
  assert.equal(bare.state.zoomTarget, 1);
  assert.deepEqual(bare.shown, [near]);
  const kept = press([far, near], { x: 650 - 4100 * 0.5, y: 390 - 2100 * 0.5 }, 0.5);
  assert.deepEqual(kept.state.panTarget, { x: 650 - 4100, y: 390 - 2100 });
  assert.deepEqual(press([], { x: 0, y: 0 }, 0.5).state.panTarget, { x: 650 - 1300, y: 390 - 780 });
  // Only a shape, or only the name of a frame, in the middle of the view: that is what the person looks at.
  const bareView = { x: 650 - 8000, y: 390 - 2100 }, spot = { x: 7950, y: 2050, width: 120, height: 90 };
  assert.deepEqual(press([near], bareView, 1).shown, [near]);
  assert.deepEqual(press([near], bareView, 1, { shapes: [{ ...spot, kind: 'rect' }] }).state.panTarget, bareView);
  assert.deepEqual(press([near], bareView, 1, { shapes: [{ ...spot, kind: 'label' }] }).state.panTarget, bareView, 'words on the Desk');
  assert.deepEqual(press([near], bareView, 1, { shapes: [{ ...spot, kind: 'highlight' }] }).shown, [near], 'a highlight alone keeps nothing');
  assert.deepEqual(press([near], bareView, 1, { names: [{ frame: { x: 7900, y: 2000, width: 900, height: 600 } }] }).state.panTarget, bareView);
  assert.deepEqual(press([near], bareView, 1, { names: [{ frame: { x: 7900, y: 9000, width: 900, height: 600 } }] }).shown, [near], 'a name out of view keeps nothing');
});
