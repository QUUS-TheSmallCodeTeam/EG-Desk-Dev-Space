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

function makeHarness({ playing = true, stopThrows = false, hasStoryline = true } = {}) {
  const body = extractHandleCanvasZoomKeydown();
  const events = [];
  let isPlaying = playing;
  const storyline = hasStoryline ? {
    isPlaying: () => isPlaying,
    stop: (opts) => {
      events.push({ type: 'storyline.stop', opts });
      if (stopThrows) throw new Error('stop cleanup boom');
      isPlaying = false;
      return true;
    },
  } : undefined;
  const preziArcPlayerInstance = {
    cancel: () => events.push({ type: 'preziArc.cancel' }),
  };
  const state = {
    pan: { x: 120, y: 60 },
    zoom: 1.4,
    panTarget: { x: 120, y: 60 },
    zoomTarget: 1.4,
    cardFullscreen: null,
    agentCameraFollow: { onUserInput: (reason) => events.push({ type: 'agentFollow.onUserInput', reason }) },
    canvasUserCameraRevision: 0,
    ...(hasStoryline ? { spatialStoryline: storyline } : {}),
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
    (factor) => events.push({ type: 'zoom', factor }),
    { innerWidth: 1280, innerHeight: 800 },
    () => events.push({ type: 'scheduleAnimate' }),
    { ZOOM_STEP: 1.25 },
    { active: false, exiting: false },
    () => false,
    { isActive: () => false, cancel() {} },
    () => false,
    preziArcPlayerInstance,
  );
  return { handler, state, events, isPlaying: () => isPlaying };
}

test('Cmd/Ctrl+0 stops playing spatialStoryline and cancels preziArcPlayerInstance', () => {
  const h = makeHarness({ playing: true });
  h.handler({ key: '0', metaKey: true, preventDefault() {} });
  const stopEv = h.events.find(e => e.type === 'storyline.stop');
  assert.ok(stopEv, 'must stop playing spatialStoryline on Cmd/Ctrl+0');
  assert.equal(stopEv.opts?.keepHud, true);
  assert.ok(h.events.some(e => e.type === 'preziArc.cancel'), 'must cancel preziArcPlayerInstance on Cmd/Ctrl+0');
  assert.deepEqual(h.state.panTarget, { x: 120 / 1.4, y: 60 / 1.4 });
  assert.equal(h.state.zoomTarget, 1);
});

test('Cmd/Ctrl+- and Cmd/Ctrl++ stop playing spatialStoryline and cancel preziArcPlayerInstance', () => {
  for (const key of ['-', '=']) {
    const h = makeHarness({ playing: true });
    let stopped = false;
    h.handler({ key, ctrlKey: true, preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
    const stopEv = h.events.find(e => e.type === 'storyline.stop');
    assert.ok(stopEv, `must stop playing spatialStoryline on Ctrl+${key}`);
    assert.equal(stopEv.opts?.keepHud, true);
    assert.ok(h.events.some(e => e.type === 'preziArc.cancel'), `must cancel preziArcPlayerInstance on Ctrl+${key}`);
    assert.ok(h.events.some(e => e.type === 'zoom'), `must run zoom on Ctrl+${key}`);
    assert.equal(stopped, true);
  }
});

test('storyline.stop throwing does not block Cmd/Ctrl+0 or Cmd/Ctrl+- zoom handling', () => {
  const h0 = makeHarness({ playing: true, stopThrows: true });
  assert.doesNotThrow(() => h0.handler({ key: '0', metaKey: true, preventDefault() {} }));
  assert.deepEqual(h0.state.panTarget, { x: 120 / 1.4, y: 60 / 1.4 });
  assert.equal(h0.state.zoomTarget, 1);

  const hm = makeHarness({ playing: true, stopThrows: true });
  assert.doesNotThrow(() => hm.handler({ key: '-', metaKey: true, preventDefault() {}, stopImmediatePropagation() {} }));
  assert.ok(hm.events.some(e => e.type === 'zoom'));
});

test('idle or absent spatialStoryline does not trigger stop on zoom keys', () => {
  const hIdle = makeHarness({ playing: false });
  hIdle.handler({ key: '0', metaKey: true, preventDefault() {} });
  hIdle.handler({ key: '+', metaKey: true, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(hIdle.events.some(e => e.type === 'storyline.stop'), false);

  const hNone = makeHarness({ hasStoryline: false });
  assert.doesNotThrow(() => hNone.handler({ key: '0', metaKey: true, preventDefault() {} }));
  assert.doesNotThrow(() => hNone.handler({ key: '-', metaKey: true, preventDefault() {}, stopImmediatePropagation() {} }));
});

test('IME composing ignores zoom keys and leaves storyline and preziArc untouched', () => {
  const h = makeHarness({ playing: true });
  h.handler({ key: '0', metaKey: true, isComposing: true, preventDefault() {} });
  h.handler({ key: '-', metaKey: true, keyCode: 229, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(h.events.length, 0);
  assert.equal(h.isPlaying(), true);
});
