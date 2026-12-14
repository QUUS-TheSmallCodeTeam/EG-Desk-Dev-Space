// Lane P2: Camera-only Focus View & Continuous Zoom-out Reveal tests.
// Verifies card world rect invariance during enter / pinch / wheel / Cmd- / Esc,
// monotonic zoom-out with zero 88% boundary rect jump, prefers-reduced-motion parity,
// green-dot maximized parity, 2-pane split preservation, and CSS / contract hygiene.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
const surfaceCss = readApp('overlay/CSS/eg-desk-surface.uc.css');

function extractFunction(src, name) {
  const marker = `  function ${name}(`;
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `expected function ${name}`);
  let depth = 0;
  let i = src.indexOf('{', src.indexOf(')', start));
  assert.ok(i > start, `expected opening brace for ${name}`);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

function makeTrackedCard(id, kindClass, rect) {
  const classes = new Set(['egd-canvas-card', kindClass]);
  const writes = [];
  const rawStyle = {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    maxWidth: rect.maxWidth || '',
    maxHeight: rect.maxHeight || '',
    zIndex: String(rect.zIndex ?? 40010),
  };
  const style = new Proxy(rawStyle, {
    set(target, prop, value) {
      writes.push({ prop: String(prop), from: target[prop], to: value });
      target[prop] = value;
      return true;
    },
  });
  const attrs = new Map();
  return {
    id,
    isConnected: true,
    dataset: {},
    style,
    rawStyle,
    writes,
    classes,
    attrs,
    classList: {
      add: (...names) => names.forEach(n => n && classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: n => classes.has(n),
      toggle: (n, force) => {
        const on = force === undefined ? !classes.has(n) : !!force;
        if (on) classes.add(n);
        else classes.delete(n);
        return on;
      },
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: k => attrs.delete(k),
    querySelector: () => null,
  };
}

function createCameraFocusRuntimeHarness({ reducedMotion = false, initialZoom = 0.65, initialPan = { x: 40, y: 30 } } = {}) {
  const rootClasses = new Set();
  const rootProps = new Map();
  const rootEl = {
    dataset: reducedMotion ? { egdMotion: 'reduce' } : {},
    classList: {
      add: (...names) => names.forEach(n => n && rootClasses.add(n)),
      remove: (...names) => names.forEach(n => rootClasses.delete(n)),
      contains: n => rootClasses.has(n),
      toggle: (n, force) => {
        const on = force === undefined ? !rootClasses.has(n) : !!force;
        if (on) rootClasses.add(n);
        else rootClasses.delete(n);
        return on;
      },
    },
    style: {
      setProperty: (k, v) => rootProps.set(k, String(v)),
      removeProperty: k => rootProps.delete(k),
      getPropertyValue: k => rootProps.get(k) || '',
    },
  };

  const chatCard = makeTrackedCard('card-chat-1', 'egd-chat-card', {
    x: 800, y: 54, width: 472, height: 580, maxWidth: '720px', maxHeight: '640px', zIndex: 40020,
  });
  const fileCard = makeTrackedCard('card-file-1', 'egd-file-card', {
    x: 84, y: 54, width: 680, height: 580, zIndex: 40010,
  });
  const cards = new Map([[chatCard.id, chatCard], [fileCard.id, fileCard]]);

  let now = 1000;
  let nextId = 1;
  const rafs = new Map();
  const timers = new Map();
  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    performance: { now: () => now },
    matchMedia: () => ({ matches: reducedMotion }),
    requestAnimationFrame: fn => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => { rafs.delete(id); },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
  };
  const documentObj = {
    documentElement: rootEl,
    activeElement: null,
    getElementById: id => cards.get(id) || null,
  };

  let crispFocusCalls = 0;
  let crispSplitCalls = 0;
  const guardedFocusStage = {
    ...FocusStage,
    computeCrispFocusFrame(...args) {
      crispFocusCalls += 1;
      return FocusStage.computeCrispFocusFrame(...args);
    },
    computeCrispFocusSplitFrames(...args) {
      crispSplitCalls += 1;
      return FocusStage.computeCrispFocusSplitFrames(...args);
    },
  };

  const revealBegin = surfaceJs.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN');
  const revealEnd = surfaceJs.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-END');
  assert.ok(revealBegin > 0 && revealEnd > revealBegin);
  const revealBlock = surfaceJs.slice(revealBegin, revealEnd);

  const zoomFactorMatch = surfaceJs.match(/    const zoomCanvasByFactor = \(factor, cx, cy\) => \{([\s\S]*?)\n    \};\n    const zoomCanvasByWheel/);
  assert.ok(zoomFactorMatch, 'zoomCanvasByFactor exists');

  const state = {
    pan: { ...initialPan },
    panTarget: { ...initialPan },
    zoom: initialZoom,
    zoomTarget: initialZoom,
    surface: { initialBrowserFocus: false, browserCardId: null },
    cardFullscreen: null,
    cardFocusIntent: null,
    activeEntityId: null,
    canvasUserCameraRevision: 0,
    setCanvasViewportTarget(next) {
      if (next?.pan) {
        state.pan = { x: next.pan.x, y: next.pan.y };
        state.panTarget = { x: next.pan.x, y: next.pan.y };
      }
      if (Number.isFinite(next?.zoom)) {
        state.zoom = next.zoom;
        state.zoomTarget = next.zoom;
      }
      api.deskRevealSyncVisuals();
    },
  };

  const safeViewportRect = (options = {}) => {
    const margin = Number.isFinite(options.margin) ? options.margin : 24;
    if (margin === 0) return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
    return { left: 123 + margin, top: 52 + margin, right: 1280 - margin, bottom: 720 - 58 - margin, width: 1280 - 123 - margin * 2, height: 720 - 52 - 58 - margin * 2 };
  };

  const persistentEntityGeometry = c => ({
    x: Number.parseFloat(c.style.left) || 0,
    y: Number.parseFloat(c.style.top) || 0,
    width: Number.parseFloat(c.style.width) || 400,
    height: Number.parseFloat(c.style.height) || 300,
  });

  const compiledSrc = `
    let cardZ = 40100;
    let focusStageAnimator = null;
    let frame = 0;
    const apply = () => { deskRevealSyncVisuals(); };
    const scheduleAnimate = () => {
      state.pan.x = state.panTarget.x;
      state.pan.y = state.panTarget.y;
      state.zoom = state.zoomTarget;
      apply();
    };
    const prefersReducedMotion = () => focusReducedMotionNow();
    ${revealBlock}
    ${extractFunction(surfaceJs, 'isCardFullscreen')}
    ${extractFunction(surfaceJs, 'getCardRect')}
    ${extractFunction(surfaceJs, 'applyCardRect')}
    ${extractFunction(surfaceJs, 'focusReducedMotionNow')}
    ${extractFunction(surfaceJs, 'ensureFocusStageAnimator')}
    ${extractFunction(surfaceJs, 'focusStageSyncFrame')}
    ${extractFunction(surfaceJs, 'focusStageCleanup')}
    ${extractFunction(surfaceJs, 'focusStageAnimateExit')}
    ${extractFunction(surfaceJs, 'syncCardFullscreenLayout')}
    ${extractFunction(surfaceJs, 'enterCardFullscreen')}
    ${extractFunction(surfaceJs, 'exitCardFullscreen')}
    ${extractFunction(surfaceJs, 'enterCardFocusView')}
    ${extractFunction(surfaceJs, 'exitFocusSplit')}
    const zoomCanvasByFactor = (factor, cx, cy) => {${zoomFactorMatch[1]}
    };
    return {
      bridgeDeskRevealTransitionField,
      deskRevealSyncVisuals,
      deskRevealZoomStep,
      deskRevealHandleKeyZoom,
      deskRevealHandleEscape,
      enterCardFullscreen,
      enterCardFocusView,
      exitCardFullscreen,
      syncCardFullscreenLayout,
      focusStageSyncFrame,
      focusStageCleanup,
      exitFocusSplit,
      zoomCanvasByFactor,
      getAnimator: () => focusStageAnimator,
    };
  `;

  const api = compileFunction(
    compiledSrc,
    [
      'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState',
      'FocusStage', 'CameraFocus', 'persistentEntityGeometry', 'designVirtualWatch',
      'scheduleDeskSessionSave', 'syncStartPageDeskEntry', 'ZOOM_MIN', 'ZOOM_MAX', 'performance',
      'parsePxNumber', 'safeViewportRect', 'setActiveEntity', 'setHudPresentationHidden',
      'closeDeskMinimap', 'syncViewportAgendaRail', 'syncSideDockTriggers',
      'restoreHudAfterCardFullscreen', 'toggleDeskMinimap', 'enterLocalDesk', 'sideDockInstance',
    ],
  )(
    { importESModule: () => DeskReveal }, console, '[test]', windowObj, documentObj, state, FirstRun, SurfaceState,
    guardedFocusStage, CameraFocus, persistentEntityGeometry, { isOn: () => true },
    () => {}, () => {}, 0.01, 4, { now: () => now },
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    safeViewportRect, c => { state.activeEntityId = c?.id || null; }, () => {},
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, null,
  );

  api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });

  const stepRaf = (dt = 25) => {
    now += dt;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  };
  const drainRafs = (maxSteps = 30, dt = 25) => {
    let steps = 0;
    while (rafs.size > 0 && steps < maxSteps) {
      stepRaf(dt);
      steps += 1;
    }
    return steps;
  };
  const flushTimers = (advanceMs = 300) => {
    now += advanceMs;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) {
        timers.delete(id);
        entry.fn();
      }
    }
  };

  return {
    api, state, chatCard, fileCard, rootClasses, rootProps, rafs, timers,
    stepRaf, drainRafs, flushTimers,
    get crispFocusCalls() { return crispFocusCalls; },
    get crispSplitCalls() { return crispSplitCalls; },
  };
}

// ---- 1. Pure unit tests for EGDeskCameraFocus.sys.mjs ----

test('EGDeskCameraFocus pure helpers compute camera-only focus pose, monotonic zoom-out steps, and exit target cleanly', () => {
  assert.equal(CameraFocus.shouldUseCameraOnlyFocus({ mode: 'focus', initialBrowserFocus: false, hasSplit: false }), true);
  assert.equal(CameraFocus.shouldUseCameraOnlyFocus({ mode: 'maximized', initialBrowserFocus: false, hasSplit: false }), true);
  assert.equal(CameraFocus.shouldUseCameraOnlyFocus({ mode: 'focus', initialBrowserFocus: true, hasSplit: false }), false);
  assert.equal(CameraFocus.shouldUseCameraOnlyFocus({ mode: 'focus', initialBrowserFocus: false, hasSplit: true }), false);
  assert.equal(CameraFocus.shouldUseCameraOnlyFocus({ mode: null }), false);

  const chatWorld = { x: 800, y: 54, width: 472, height: 580 };
  const safe = { left: 0, top: 0, width: 1280, height: 720 };
  const pose = CameraFocus.computeCameraFocusPose(chatWorld, safe, 4);
  const expected = SurfaceState.fitSurfaceCamera(chatWorld, safe, 4);
  assert.deepEqual(pose, expected);
  assert.ok(pose.zoom > 1.2 && pose.zoom < 1.3, 'tall chat card zooms in to fill 720px height');
  assert.ok(Math.abs((chatWorld.y * pose.zoom + pose.pan.y) - 0) < 1e-9, 'top fits flush to safe.top');
  assert.ok(Math.abs(((chatWorld.y + chatWorld.height) * pose.zoom + pose.pan.y) - 720) < 1e-9, 'bottom fits flush to safe.bottom');

  // Cmd- zoom-out step continues from focusZoom instead of jumping to distant previousCamera
  const step1 = CameraFocus.computeZoomOutStepCamera({
    currentCamera: pose,
    focusZoom: pose.zoom,
    viewport: { width: 1280, height: 720 },
  });
  assert.ok(step1.zoom < pose.zoom, 'zoom strictly decreases on step 1');
  assert.ok(step1.zoom <= pose.zoom * 0.85 + 1e-9, 'clears 88% reveal threshold');
  const step2 = CameraFocus.computeZoomOutStepCamera({
    currentCamera: step1,
    focusZoom: pose.zoom,
    viewport: { width: 1280, height: 720 },
  });
  assert.ok(step2.zoom < step1.zoom, 'subsequent step continues monotonically');

  // Esc / button exit returns exact previousCamera even if previousCamera was zoomed in close
  const prevClose = { pan: { x: -120, y: 15 }, zoom: 1.2 };
  assert.deepEqual(
    CameraFocus.computeZoomExitTargetCamera({ isInitial: false, previousCamera: prevClose, fallbackCamera: step1 }),
    prevClose,
  );
  assert.deepEqual(
    CameraFocus.computeZoomExitTargetCamera({ isInitial: true, previousCamera: prevClose, fallbackCamera: step1 }),
    step1,
  );
});

// ---- 2. Production surface runtime integration tests ----

test('runtime: Focus View and Maximize keep card rect strictly immutable and disconnect 1x computeCrispFocusFrame', () => {
  for (const mode of ['focus', 'maximized']) {
    const h = createCameraFocusRuntimeHarness({ reducedMotion: false, initialZoom: 0.65, initialPan: { x: 40, y: 30 } });
    const origRect = { ...h.chatCard.rawStyle };
    h.chatCard.writes.length = 0;

    if (mode === 'focus') h.api.enterCardFocusView(h.chatCard);
    else h.api.enterCardFullscreen(h.chatCard);

    assert.equal(h.state.cardFullscreen?.mode, mode);
    assert.equal(h.crispFocusCalls, 0, `${mode}: computeCrispFocusFrame must NOT be called`);
    assert.equal(h.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), true);
    assert.equal(h.rootClasses.has(FocusStage.FOCUS_STAGE_CLASS), false);
    assert.equal(h.chatCard.classes.has(FocusStage.FOCUS_FRAMED_CLASS), false);

    // Smooth rAF enter animation runs when reduced motion is off
    assert.ok(h.rafs.size > 0, `${mode}: smooth enter glide uses rAF`);
    const frames = h.drainRafs();
    assert.ok(frames >= 2, `${mode}: multi-frame camera glide completes`);

    // Card world geometry was NEVER written
    const rectWrites = h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop));
    assert.deepEqual(rectWrites, [], `${mode}: zero writes to card geometry or max bounds`);
    assert.equal(h.chatCard.style.left, origRect.left);
    assert.equal(h.chatCard.style.top, origRect.top);
    assert.equal(h.chatCard.style.width, origRect.width);
    assert.equal(h.chatCard.style.height, origRect.height);

    // Camera actually zoomed in to fit the unchanged card
    const safe = mode === 'focus'
      ? { left: 0, top: 0, width: 1280, height: 720 }
      : { left: 133, top: 62, width: 1137, height: 590 };
    const expectedPose = SurfaceState.fitSurfaceCamera({ x: 800, y: 54, width: 472, height: 580 }, safe, 4);
    assert.ok(Math.abs(h.state.zoom - expectedPose.zoom) < 1e-6, `${mode}: camera zoom matches fitSurfaceCamera`);
    assert.ok(Math.abs(h.state.pan.x - expectedPose.pan.x) < 1e-4, `${mode}: camera pan.x matches fitSurfaceCamera`);
    assert.ok(Math.abs(h.state.pan.y - expectedPose.pan.y) < 1e-4, `${mode}: camera pan.y matches fitSurfaceCamera`);
  }
});

test('runtime: continuous pinch/wheel zoom-out across 100% -> 90% -> 88% -> 80% -> 60% has monotonic zoom and zero rect jump at 88%', () => {
  const h = createCameraFocusRuntimeHarness({ reducedMotion: false, initialZoom: 0.45, initialPan: { x: 10, y: 10 } });
  const origRect = { ...h.chatCard.rawStyle };

  h.api.enterCardFocusView(h.chatCard);
  h.drainRafs();
  const focusZoom = h.state.zoom;
  assert.ok(focusZoom > 1.2, `expected chat focusZoom > 1.2, got ${focusZoom}`);
  h.chatCard.writes.length = 0;

  // Step continuously from 100% down through 95%, 90%, 88%, 84%, 80%, 70%, 60%
  const targetRatios = [0.95, 0.90, 0.88, 0.84, 0.80, 0.70, 0.60];
  let prevZoom = focusZoom;
  for (const ratio of targetRatios) {
    const stepFactor = (focusZoom * ratio) / prevZoom;
    h.api.zoomCanvasByFactor(stepFactor, 640, 360);
    assert.ok(h.state.zoom < prevZoom, `zoom monotonically decreases at ratio ${ratio}`);
    assert.ok(Math.abs(h.state.zoom - focusZoom * ratio) < 1e-6, `continuous 1:1 zoom at ratio ${ratio}`);

    // At 88% boundary, trigger the 90ms settle commit and verify zero rect/camera jump!
    if (ratio === 0.88) {
      const zoomBeforeCommit = h.state.zoom;
      const panBeforeCommit = { ...h.state.pan };
      h.flushTimers(DeskReveal.REVEAL_SETTLE_MS + 20);
      assert.equal(h.state.cardFullscreen, null, 'focus state commits cleanly past 88%');
      assert.equal(h.state.zoom, zoomBeforeCommit, 'zero camera zoom jump on 88% commit');
      assert.deepEqual(h.state.pan, panBeforeCommit, 'zero camera pan jump on 88% commit');
    }

    assert.equal(h.chatCard.style.left, origRect.left);
    assert.equal(h.chatCard.style.top, origRect.top);
    assert.equal(h.chatCard.style.width, origRect.width);
    assert.equal(h.chatCard.style.height, origRect.height);
    prevZoom = h.state.zoom;
  }

  const rectWrites = h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop));
  assert.deepEqual(rectWrites, [], 'zero card geometry writes across entire pinch zoom-out and 88% commit');
});

test('runtime: Cmd- zooms out smoothly from focus zoom (never snaps to distant previousCamera) and keeps card rect invariant', () => {
  const h = createCameraFocusRuntimeHarness({ reducedMotion: false, initialZoom: 0.35, initialPan: { x: 200, y: 120 } });
  const origRect = { ...h.chatCard.rawStyle };

  h.api.enterCardFocusView(h.chatCard);
  h.drainRafs();
  const focusZoom = h.state.zoom;
  h.chatCard.writes.length = 0;

  assert.equal(h.api.deskRevealHandleKeyZoom(true), true);
  let prevZoom = h.state.zoom;
  let samples = 0;
  while (h.rafs.size > 0 && samples < 30) {
    h.stepRaf(20);
    assert.ok(h.state.zoom <= prevZoom + 1e-9, 'Cmd- zoom-out is strictly monotonic');
    prevZoom = h.state.zoom;
    samples += 1;
  }
  assert.equal(h.state.cardFullscreen, null, 'Cmd- commits focus exit smoothly');
  assert.ok(h.state.zoom > 0.9 && h.state.zoom <= focusZoom * 0.85 + 1e-6,
    `Cmd- lands one step below focusZoom (${h.state.zoom.toFixed(3)}), NOT teleporting to distant previousCamera 0.35`);
  const rectWrites = h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop));
  assert.deepEqual(rectWrites, [], 'zero card geometry writes during Cmd- zoom-out');
  assert.equal(h.chatCard.style.width, origRect.width);
  assert.equal(h.chatCard.style.height, origRect.height);
});

test('runtime: Esc and exit button return purely via camera movement to previousCamera with card rect invariant', () => {
  for (const prevZoom of [0.42, 1.2]) {
    const prevPan = { x: -85, y: 48 };
    const h = createCameraFocusRuntimeHarness({ reducedMotion: false, initialZoom: prevZoom, initialPan: prevPan });
    const origRect = { ...h.chatCard.rawStyle };

    h.api.enterCardFocusView(h.chatCard);
    h.drainRafs();
    h.chatCard.writes.length = 0;

    assert.equal(h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null), true);
    h.drainRafs();

    assert.equal(h.state.cardFullscreen, null);
    assert.ok(Math.abs(h.state.zoom - prevZoom) < 1e-6, `Esc returns exact previousCamera.zoom=${prevZoom}`);
    assert.ok(Math.abs(h.state.pan.x - prevPan.x) < 1e-4, 'Esc returns exact previousCamera.pan.x');
    assert.ok(Math.abs(h.state.pan.y - prevPan.y) < 1e-4, 'Esc returns exact previousCamera.pan.y');
    const rectWrites = h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop));
    assert.deepEqual(rectWrites, [], 'zero card geometry writes during Esc exit');
    assert.equal(h.chatCard.style.left, origRect.left);
    assert.equal(h.chatCard.style.width, origRect.width);
    assert.equal(h.chatCard.style.height, origRect.height);
  }
});

test('runtime: prefers-reduced-motion enters, zooms out, and Esc-exits in 0ms with zero rAF frames and immutable card rect', () => {
  const prevPan = { x: 55, y: 25 };
  const h = createCameraFocusRuntimeHarness({ reducedMotion: true, initialZoom: 0.6, initialPan: prevPan });
  const origRect = { ...h.chatCard.rawStyle };

  // 1. Reduced-motion Enter -> 0 rAF frames, camera snapped to focus pose, rect immutable
  h.api.enterCardFocusView(h.chatCard);
  assert.equal(h.rafs.size, 0, 'reduced-motion enter uses zero rAF frames');
  assert.ok(h.state.zoom > 1.2);
  assert.equal(h.chatCard.style.width, origRect.width);
  assert.equal(h.chatCard.style.height, origRect.height);

  // 2. Reduced-motion Esc -> 0 rAF frames, camera snapped back to previousCamera, rect immutable
  assert.equal(h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null), true);
  assert.equal(h.rafs.size, 0, 'reduced-motion Esc uses zero rAF frames');
  assert.equal(h.state.cardFullscreen, null);
  assert.equal(h.state.zoom, 0.6);
  assert.deepEqual(h.state.pan, prevPan);
  assert.ok(h.chatCard.classes.has(DeskReveal.DESK_REDUCED_OUTLINE_CLASS));

  // 3. Reduced-motion pinch zoom-out -> commits immediately without rAF and preserves rect
  h.api.enterCardFocusView(h.chatCard);
  const fz = h.state.zoom;
  h.api.zoomCanvasByFactor(0.95, 640, 360);
  assert.equal(h.rafs.size, 0, 'reduced-motion zoom-out uses zero rAF frames');
  assert.equal(h.state.cardFullscreen, null);
  assert.ok(h.state.zoom < fz && h.state.zoom <= fz * 0.85 + 1e-6);
  const rectWrites = h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop));
  assert.deepEqual(rectWrites, [], 'zero card geometry writes under reduced motion');
});

test('runtime: 2-pane Focus Split still works via computeCrispFocusSplitFrames and restores original rect on split close', () => {
  const h = createCameraFocusRuntimeHarness({ reducedMotion: true, initialZoom: 0.7, initialPan: { x: 0, y: 0 } });
  const origChat = { ...h.chatCard.rawStyle };
  const origFile = { ...h.fileCard.rawStyle };

  h.api.enterCardFocusView(h.chatCard);
  assert.equal(h.crispFocusCalls, 0);
  assert.equal(h.crispSplitCalls, 0);

  // Activate 2-pane split with fileCard
  h.state.cardFullscreen.split = {
    cardId: h.fileCard.id,
    rect: { ...origFile },
    _savedMaxWidth: '',
    _savedMaxHeight: '',
    ratio: 0.5,
    activePane: 'primary',
  };
  h.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(h.crispSplitCalls, 1, '2-pane split uses computeCrispFocusSplitFrames');
  assert.equal(h.crispFocusCalls, 0, 'computeCrispFocusFrame remains disconnected');
  assert.equal(h.rootClasses.has(FocusStage.FOCUS_SPLIT_CLASS), true);
  assert.equal(h.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), false);

  // Close split -> restores BOTH cards to original canvas rect and returns to camera-only Focus!
  h.api.exitFocusSplit({ reframe: true, restoreRect: true });
  assert.equal(h.chatCard.style.width, origChat.width, 'primary card width restored on split close');
  assert.equal(h.chatCard.style.height, origChat.height, 'primary card height restored on split close');
  assert.equal(h.fileCard.style.left, origFile.left, 'secondary card left restored on split close');
  assert.equal(h.fileCard.style.width, origFile.width, 'secondary card width restored on split close');
  assert.equal(h.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), true, 'returns to camera-only focus');
  assert.ok(h.state.zoom > 1.2, 'camera re-fits unchanged primary card');
});

// ---- 3. CSS & contract compliance ----

test('Lane P2 CSS block sits inside EGD-DESIGN-VIRTUAL right before VIRTUAL-END, scopes every selector to :root.egd-design-virtual, uses only tokens, preserves card chrome, and reveals surrounding cards', () => {
  // EGDeskFocusStage 1x path kept intact (not deleted)
  assert.equal(typeof FocusStage.computeCrispFocusFrame, 'function');
  assert.equal(typeof FocusStage.computeCrispFocusSplitFrames, 'function');

  // Surface JS no longer calls computeCrispFocusFrame
  assert.doesNotMatch(surfaceJs, /FocusStage\.computeCrispFocusFrame\(/, '1x computeCrispFocusFrame call disconnected');

  const beginMarker = '/* EGD-DESIGN-V9-CAMFOCUS-BEGIN */';
  const endMarker = '/* EGD-DESIGN-V9-CAMFOCUS-END */';
  const lookBeginMarker = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
  const lookEndMarker = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const beginIdx = surfaceCss.indexOf(beginMarker);
  const endIdx = surfaceCss.indexOf(endMarker);
  const lookBeginIdx = surfaceCss.indexOf(lookBeginMarker);
  const lookEndIdx = surfaceCss.indexOf(lookEndMarker);
  assert.ok(lookBeginIdx > 0 && beginIdx > lookBeginIdx && endIdx > beginIdx && endIdx < lookEndIdx,
    'EGD-DESIGN-V9-CAMFOCUS block sits inside EGD-DESIGN-VIRTUAL before VIRTUAL-END');
  // Round 20261215 (Main): several lanes add V9 blocks before the look end, so CAMFOCUS is followed only by other V9 marked blocks.
  assert.equal(surfaceCss.slice(endIdx + endMarker.length, lookEndIdx).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '',
    'only V9 marked blocks sit between EGD-DESIGN-V9-CAMFOCUS and EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.slice(lookEndIdx + lookEndMarker.length).trim(), '',
    'nothing follows EGD-DESIGN-VIRTUAL-END');

  const p2Css = surfaceCss.slice(beginIdx, endIdx + endMarker.length);
  const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const bare = stripComments(p2Css);

  assert.doesNotMatch(bare, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|backdrop-filter|@keyframes|prefers-reduced-motion|outline\s*:\s*none/,
    'no raw colors, banned effects, outline:none, or duplicate reduced-motion media block');
  assert.doesNotMatch(bare, /\.egd-card-header|\.egd-chat-card-header|\.egd-card-dot/, 'Lane P2 does not touch card chrome');

  const rules = readCssRules(p2Css);
  assert.ok(rules.length >= 5, 'CAMFOCUS block defines all camera-focus rules');
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `selector must be scoped to :root.egd-design-virtual: ${sel}`);
    }
  }
  const hasSurroundVisible = rules.some(r =>
    r.selectors.some(s => s.startsWith(':root.egd-design-virtual.egd-camera-focus-active') && s.includes('.egd-canvas-card:not(.egd-card-fullscreen)'))
    && r.declarations.some(([k, v]) => k === 'visibility' && v === 'visible')
    && r.declarations.some(([k, v]) => k === 'opacity' && v === '1'));
  assert.ok(hasSurroundVisible, 'surrounding canvas cards remain visible under camera-only Focus');
});

test('P1F-a: Focus View and Maximize reserve chrome bar top clearance when Layer 2 chrome is active so chrome bar and card content rect never overlap', () => {
  const chatWorld = { x: 800, y: 54, width: 472, height: 580 };
  const barH = CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX;
  assert.equal(barH, 32);

  // 1. Focus mode (edge-to-edge safeRect { top: 0, height: 720 })
  const focusSafe = { left: 0, top: 0, width: 1280, height: 720 };
  const clearedFocusSafe = CameraFocus.applyChromeBarTopClearance(focusSafe, { chromeBarHeight: barH });
  assert.ok(clearedFocusSafe.top >= barH, 'focus safeRect top reserves at least chrome bar height');
  assert.equal(clearedFocusSafe.bottom, 720);

  const focusPose = CameraFocus.computeCameraFocusPose(chatWorld, focusSafe, 4, { chromeBarHeight: barH });
  const cardScreenTop = chatWorld.y * focusPose.zoom + focusPose.pan.y;
  const cardScreenBottom = (chatWorld.y + chatWorld.height) * focusPose.zoom + focusPose.pan.y;
  const chromeBarTop = cardScreenTop - barH;
  const chromeBarBottom = cardScreenTop;
  const overlapY = Math.max(0, Math.min(chromeBarBottom, cardScreenBottom) - Math.max(chromeBarTop, cardScreenTop));
  assert.ok(chromeBarTop >= 0, `chrome bar top (${chromeBarTop}) stays inside viewport`);
  assert.ok(chromeBarBottom <= cardScreenTop + 1e-9, 'chrome bar sits strictly above card top edge');
  assert.equal(overlapY, 0, 'zero vertical overlap between chrome bar and card content rect at focus end');
  assert.ok(cardScreenBottom <= 720 + 1e-9, 'card bottom stays inside viewport');

  // 2. Maximize mode (safeRect below 52px topbar + 10px margin = top 62)
  const maxSafe = { left: 133, top: 62, width: 1137, height: 590 };
  const maxPose = CameraFocus.computeCameraFocusPose(chatWorld, maxSafe, 4, { chromeBarHeight: barH });
  const maxCardTop = chatWorld.y * maxPose.zoom + maxPose.pan.y;
  const maxBarTop = maxCardTop - barH;
  assert.ok(maxBarTop >= 62 - 1e-9, `maximized chrome bar top (${maxBarTop}) stays clear of 52px topbar`);
  assert.ok(maxCardTop >= maxBarTop + barH - 1e-9, 'maximized chrome bar never overlaps card content');

  // 3. Runtime integration with cardChromeLayerOn() === true
  const focusStageSrc = extractFunction(surfaceJs, 'focusStageSyncFrame');
  assert.match(focusStageSrc, /computeCameraFocusPose\(world,\s*safe,\s*ZOOM_MAX,\s*\{\s*chromeBarHeight:\s*focusChromeClearance\s*\}\)/);
});
