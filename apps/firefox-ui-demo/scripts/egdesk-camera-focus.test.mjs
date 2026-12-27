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
import * as DesignVirtual from '../overlay/resources/EGDeskDesignVirtual.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { execFileSync } from 'node:child_process';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

const surfaceJs = readApp('overlay/JS/eg-desk-surface.uc.js');
const surfaceCss = readApp('overlay/CSS/eg-desk-surface.uc.css');

// 임시 이름 (Lane TESTREAL): bundle real .sys.mjs ES modules (resolving relative ./ imports) into data: URLs for Headless Gecko real-path execution.
function bundleResourceDataUrl(relPath, cache = new Map()) {
  const absPath = path.resolve(APP_DIR, relPath);
  if (cache.has(absPath)) return cache.get(absPath);
  const dir = path.dirname(absPath);
  let src = fs.readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
  src = src.replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g, (_, pre, spec, post) => {
    const childAbs = path.resolve(dir, spec);
    const childRel = path.relative(APP_DIR, childAbs);
    const childUrl = bundleResourceDataUrl(childRel, cache);
    return `${pre}${childUrl}${post}`;
  });
  const url = `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
  cache.set(absPath, url);
  return url;
}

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

// Lane P2F: `source` lets the same harness run the pre-P2 surface (git show) for the flag-off equivalence test; `cameraFocusZoom` is how the bridge reports
// EGDESK_CAMERA_FOCUS_ZOOM (true = capability key present, false = key absent = flag off, 'unreported' = no bridge state yet = default on); `chatRect` swaps the focused card's size.
function createCameraFocusRuntimeHarness({
  reducedMotion = false,
  initialZoom = 0.65,
  initialPan = { x: 40, y: 30 },
  source = surfaceJs,
  cameraFocusZoom = true,
  lookOn = true,
  designVirtualWatch = null,
  chatRect = null,
  chromeLayerOn = false,
  viewportWidth = 1280,
  viewportHeight = 720,
  sideDockLeft = 0,
  focusCapsuleRect = null,
  focusExitRect = null,
} = {}) {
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

  const chatCard = makeTrackedCard('card-chat-1', 'egd-chat-card', chatRect || {
    x: 800, y: 54, width: 472, height: 580, maxWidth: '720px', maxHeight: '640px', zIndex: 40020,
  });
  const fileCard = makeTrackedCard('card-file-1', 'egd-file-card', {
    x: 84, y: 54, width: 680, height: 580, zIndex: 40010,
  });
  const cards = new Map([[chatCard.id, chatCard], [fileCard.id, fileCard]]);
  const makePillEl = (id, rect, initiallyHidden) => {
    const el = {
      id,
      hidden: initiallyHidden,
      getBoundingClientRect() {
        if (el.hidden) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        return { ...rect };
      },
    };
    return el;
  };
  const focusCapsuleEl = focusCapsuleRect ? makePillEl(FocusStage.FOCUS_CAPSULE_ID, focusCapsuleRect, true) : null;
  const focusExitEl = focusExitRect ? makePillEl('egd-focus-view-exit', focusExitRect, false) : null;
  if (focusCapsuleEl) cards.set(focusCapsuleEl.id, focusCapsuleEl);
  if (focusExitEl) cards.set(focusExitEl.id, focusExitEl);

  let now = 1000;
  let nextId = 1;
  const rafs = new Map();
  const timers = new Map();
  const windowObj = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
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
  const cameraOnlyGateCalls = [];
  const guardedCameraFocus = {
    ...CameraFocus,
    shouldUseCameraOnlyFocus(arg) {
      const result = CameraFocus.shouldUseCameraOnlyFocus(arg);
      cameraOnlyGateCalls.push({ arg: { ...arg }, result });
      return result;
    },
  };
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

  const revealBegin = source.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN');
  const revealEnd = source.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-END');
  assert.ok(revealBegin > 0 && revealEnd > revealBegin);
  const revealBlock = source.slice(revealBegin, revealEnd);
  // Lane P2F: the pre-P2 surface has no flag helpers; the current one does, and the harness slices them like every other function.
  const hasFlagHelpers = source.includes('  function cameraFocusZoomOn(');

  const zoomFactorMatch = source.match(/    const zoomCanvasByFactor = \(factor, cx, cy\) => \{([\s\S]*?)\n    \};\n    const zoomCanvasByWheel/);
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
    if (margin === 0) {
      const left = sideDockLeft;
      const width = viewportWidth - left;
      return { left, top: 0, right: viewportWidth, bottom: viewportHeight, width, height: viewportHeight };
    }
    const left = Math.max(123, sideDockLeft) + margin;
    return {
      left,
      top: 52 + margin,
      right: viewportWidth - margin,
      bottom: viewportHeight - 58 - margin,
      width: viewportWidth - left - margin,
      height: viewportHeight - 52 - 58 - margin * 2,
    };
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
    ${hasFlagHelpers ? `let cameraFocusZoomCapEnabled = true;\n${extractFunction(source, 'cameraFocusZoomOn')}\n${extractFunction(source, 'bridgeCameraFocusZoomField')}` : ''}
    ${hasFlagHelpers ? `let cardChromeLayerOnNow = ${chromeLayerOn ? 'true' : 'false'}; const cardChromeLayerOn = () => cardChromeLayerOnNow;` : ''}
    ${revealBlock}
    ${extractFunction(source, 'isCardFullscreen')}
    ${extractFunction(source, 'getCardRect')}
    ${extractFunction(source, 'applyCardRect')}
    ${extractFunction(source, 'focusReducedMotionNow')}
    ${extractFunction(source, 'ensureFocusStageAnimator')}
    ${extractFunction(source, 'focusStageSyncFrame')}
    ${extractFunction(source, 'focusStageCleanup')}
    ${extractFunction(source, 'focusStageAnimateExit')}
    ${extractFunction(source, 'syncCardFullscreenLayout')}
    ${extractFunction(source, 'enterCardFullscreen')}
    ${extractFunction(source, 'exitCardFullscreen')}
    ${extractFunction(source, 'enterCardFocusView')}
    ${extractFunction(source, 'exitFocusSplit')}
    const zoomCanvasByFactor = (factor, cx, cy) => {${zoomFactorMatch[1]}
    };
    return {
      ${hasFlagHelpers ? 'bridgeCameraFocusZoomField, cameraFocusZoomOn,' : ''}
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

  const syncSideDockTriggersMock = () => {
    if (focusCapsuleEl) {
      focusCapsuleEl.hidden = !(state.cardFullscreen?.mode === 'focus' && !state.surface?.initialBrowserFocus);
    }
  };
  let lookOnNow = lookOn !== false;
  const virtualWatch = typeof designVirtualWatch === 'function'
    ? designVirtualWatch(rootEl)
    : (designVirtualWatch || { isOn: () => lookOnNow });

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
    guardedFocusStage, guardedCameraFocus, persistentEntityGeometry, virtualWatch,
    () => {}, () => {}, 0.01, 4, { now: () => now },
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    safeViewportRect, c => { state.activeEntityId = c?.id || null; }, () => {},
    () => {}, () => {}, syncSideDockTriggersMock, () => {}, () => {}, () => {}, null,
  );

  api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  if (hasFlagHelpers && cameraFocusZoom !== 'unreported') {
    api.bridgeCameraFocusZoomField({ capabilities: cameraFocusZoom ? { cameraFocusZoom: true } : {} });
  }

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
    api, state, chatCard, fileCard, rootEl, rootClasses, rootProps, rafs, timers,
    virtualWatch,
    setLookOn: (next) => { lookOnNow = Boolean(next); },
    stepRaf, drainRafs, flushTimers,
    get crispFocusCalls() { return crispFocusCalls; },
    get crispSplitCalls() { return crispSplitCalls; },
    cameraOnlyGateCalls,
    safeViewportRect,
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

  // Lane P2F: before, the surface JS had no computeCrispFocusFrame call at all (assert.doesNotMatch(surfaceJs, /FocusStage\.computeCrispFocusFrame\(/, '1x computeCrispFocusFrame call disconnected')).
  // The 1x path is now reconnected only behind EGDESK_CAMERA_FOCUS_ZOOM=off, so the same pin is kept at the same strength by position: exactly one call in the whole
  // surface, inside the `else if (!cameraOnly)` branch of focusStageSyncFrame (the runtime tests below still count zero calls with the flag on).
  assert.equal((surfaceJs.match(/FocusStage\.computeCrispFocusFrame\(/g) || []).length, 1, 'exactly one 1x computeCrispFocusFrame call remains');
  const syncFrameSrc = extractFunction(surfaceJs, 'focusStageSyncFrame');
  const legacyBranchStart = syncFrameSrc.indexOf('} else if (!cameraOnly) {');
  const cameraBranchStart = syncFrameSrc.indexOf('} else {', legacyBranchStart);
  assert.ok(legacyBranchStart > 0 && cameraBranchStart > legacyBranchStart, 'focusStageSyncFrame has the flag-off 1x branch before the camera-only branch');
  assert.match(syncFrameSrc.slice(legacyBranchStart, cameraBranchStart), /FocusStage\.computeCrispFocusFrame\(worldOrigin, safe\)/, 'the only 1x call sits in the flag-off branch');
  assert.doesNotMatch(syncFrameSrc.slice(cameraBranchStart), /FocusStage\.computeCrispFocusFrame\(/, 'the camera-only branch never calls the 1x frame');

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
  assert.equal(surfaceCss.slice(endIdx + endMarker.length, lookEndIdx).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '',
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

  // 3. Runtime integration with cardChromeLayerOn() === true (and Lane PILLSAFE bottomClearance)
  const focusStageSrc = extractFunction(surfaceJs, 'focusStageSyncFrame');
  assert.match(focusStageSrc, /computeCameraFocusPose\(world,\s*safe,\s*ZOOM_MAX,\s*\{\s*chromeBarHeight:\s*focusChromeClearance,\s*bottomClearance:\s*focusPillClearance\s*\}\)/);
});

// ---- 4. Lane P2F (임시 이름): EGDESK_CAMERA_FOCUS_ZOOM revert flag, zoom cap, shouldUseCameraOnlyFocus as the real gate ----

const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
// First parent of the P2 merge cb4d0455: the integration state right before P2, i.e. the surface with the 1x crisp focus stage and no camera-only framing.
const PRE_P2_COMMIT = 'dca4c1d3f8d5f38622c069a963a8315503b33938';

test('P2F 1. flag registration: EGDESK_CAMERA_FOCUS_ZOOM is default-on in the bridge with opt-out, listed in BRIDGE_COMPOSITION, and the screen reads cameraFocusZoom from both capability merges', () => {
  assert.equal(CameraFocus.CAMERA_FOCUS_ZOOM_FLAG, 'EGDESK_CAMERA_FOCUS_ZOOM');
  assert.equal(CameraFocus.CAMERA_FOCUS_ZOOM_CAPABILITY, 'cameraFocusZoom');
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(CameraFocus.CAMERA_FOCUS_ZOOM_FLAG), 'BRIDGE_COMPOSITION.notReproduced.flags must list EGDESK_CAMERA_FOCUS_ZOOM');
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(flag => flag === CameraFocus.CAMERA_FOCUS_ZOOM_FLAG).length, 1);

  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  const capPattern = /\.\.\.\((isDefaultOnFlag\(process\.env\.EGDESK_CAMERA_FOCUS_ZOOM\)\s*\?\s*\{\s*cameraFocusZoom:\s*true\s*\}\s*:\s*\{\})\),/;
  const match = bridgeSrc.match(capPattern);
  assert.ok(match, 'bridge must expose cameraFocusZoom via isDefaultOnFlag(process.env.EGDESK_CAMERA_FOCUS_ZOOM)');
  const evalCap = env => new Function('process', `${helperDecl}; return { ...(${match[1]}) };`)({ env });
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap(onVal === undefined ? {} : { EGDESK_CAMERA_FOCUS_ZOOM: onVal }), { cameraFocusZoom: true }, `EGDESK_CAMERA_FOCUS_ZOOM=${String(onVal)} keeps the capability`);
  }
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ']) {
    const caps = evalCap({ EGDESK_CAMERA_FOCUS_ZOOM: offVal });
    assert.deepEqual(caps, {}, `EGDESK_CAMERA_FOCUS_ZOOM=${offVal} omits the capability`);
    assert.equal(Object.hasOwn(caps, 'cameraFocusZoom'), false);
  }

  // The module reads the same capability: nothing reported yet = on, reported with the key = on, reported without the key = off.
  assert.equal(CameraFocus.isCameraFocusZoomCapEnabled(undefined), true);
  assert.equal(CameraFocus.isCameraFocusZoomCapEnabled({}), true);
  assert.equal(CameraFocus.isCameraFocusZoomCapEnabled({ capabilities: { cameraFocusZoom: true } }), true);
  assert.equal(CameraFocus.isCameraFocusZoomCapEnabled({ capabilities: {} }), false);

  // The screen defaults to on and merges the field in both places where the other capability fields are merged.
  assert.match(surfaceJs, /let cameraFocusZoomCapEnabled = true;/);
  const spreads = surfaceJs.match(/\.\.\.\(typeof bridgeCameraFocusZoomField === 'function' \? bridgeCameraFocusZoomField\(bridgeState\) : \{\}\)/g) || [];
  assert.equal(spreads.length, 2, 'bridgeCameraFocusZoomField is merged next to bridgeCardChromeLayerField in both capability merges');
  assert.equal((surfaceJs.match(/\.\.\.\(typeof bridgeCardChromeLayerField === 'function'/g) || []).length, 2);
});

test('P2F 2. runtime: unreported or reported capability turns camera framing on, a missing key turns it off, and a running focus session keeps the framing it started with', () => {
  for (const [reported, expectCamera] of [['unreported', true], [true, true], [false, false]]) {
    const h = createCameraFocusRuntimeHarness({ cameraFocusZoom: reported, reducedMotion: true });
    h.api.enterCardFocusView(h.chatCard);
    assert.equal(h.state.cardFullscreen._cameraFocusZoom, expectCamera, `reported=${String(reported)} decides the session framing`);
    assert.equal(h.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), expectCamera);
    assert.equal(h.crispFocusCalls, expectCamera ? 0 : 1);
  }

  // The flag flips while a session runs: reframes and exit keep the framing of the session (no half-1x half-camera state).
  const on = createCameraFocusRuntimeHarness({ reducedMotion: true });
  const onOrig = { ...on.chatCard.rawStyle };
  on.api.enterCardFocusView(on.chatCard);
  on.api.bridgeCameraFocusZoomField({ capabilities: {} });
  on.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(on.crispFocusCalls, 0, 'a camera session stays camera-only after the flag turns off');
  assert.equal(on.state.cardFullscreen._cameraFocusZoom, true);
  assert.equal(on.chatCard.style.width, onOrig.width);
  on.api.exitCardFullscreen(on.chatCard);
  assert.equal(on.chatCard.style.maxWidth, onOrig.maxWidth);

  const off = createCameraFocusRuntimeHarness({ cameraFocusZoom: false, reducedMotion: true });
  const offOrig = { ...off.chatCard.rawStyle };
  off.api.enterCardFocusView(off.chatCard);
  off.api.bridgeCameraFocusZoomField({ capabilities: { cameraFocusZoom: true } });
  off.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(off.crispFocusCalls, 2, 'a 1x session stays 1x after the flag turns on');
  assert.equal(off.state.cardFullscreen._cameraFocusZoom, false);
  assert.equal(off.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), false);
  off.api.exitCardFullscreen(off.chatCard);
  for (const key of ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight']) assert.equal(off.chatCard.style[key], offOrig[key], `1x session restores ${key}`);
});

test('P2F 3. flag off keeps the 1x crisp focus stage of before P2: card resized to the safe area at zoom 1, max bounds cleared then restored, Esc leaves through the Desk Reveal exit target and Maximize exit returns the previous camera', () => {
  for (const mode of ['focus', 'maximized']) {
    const h = createCameraFocusRuntimeHarness({ cameraFocusZoom: false, reducedMotion: false, initialZoom: 0.65, initialPan: { x: 40, y: 30 } });
    const orig = { ...h.chatCard.rawStyle };
    if (mode === 'focus') h.api.enterCardFocusView(h.chatCard);
    else h.api.enterCardFullscreen(h.chatCard);

    assert.equal(h.state.cardFullscreen?.mode, mode);
    assert.equal(h.crispFocusCalls, 1, `${mode}: the 1x frame is computed`);
    assert.equal(h.state.cardFullscreen.focusCamera, undefined, `${mode}: no camera-only focus camera is recorded`);
    assert.equal(h.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), false, `${mode}: no camera-focus class`);
    assert.equal(h.rootClasses.has(FocusStage.FOCUS_STAGE_CLASS), mode === 'focus', `${mode}: stage class only for edge Focus`);
    assert.equal(h.chatCard.classes.has(FocusStage.FOCUS_FRAMED_CLASS), mode === 'focus', `${mode}: framed class only for edge Focus`);
    assert.ok(h.rafs.size > 0, `${mode}: the enter glide still runs`);
    h.drainRafs();

    const safe = h.safeViewportRect({ margin: mode === 'focus' ? 0 : 10 });
    assert.equal(h.chatCard.style.left, orig.left, `${mode}: world origin x is kept`);
    assert.equal(h.chatCard.style.top, orig.top, `${mode}: world origin y is kept`);
    assert.equal(h.chatCard.style.width, `${Math.round(safe.width)}px`, `${mode}: card width is the safe width`);
    assert.equal(h.chatCard.style.height, `${Math.round(safe.height)}px`, `${mode}: card height is the safe height`);
    assert.equal(h.chatCard.style.maxWidth, '', `${mode}: max width is cleared while framed at 1x`);
    assert.equal(h.chatCard.style.maxHeight, '', `${mode}: max height is cleared while framed at 1x`);
    assert.ok(Math.abs(h.state.zoom - 1) < 1e-9, `${mode}: camera zoom is 1`);
    assert.ok(Math.abs(h.state.pan.x - (safe.left - 800)) < 1e-6, `${mode}: pan.x puts the card origin on the safe left`);
    assert.ok(Math.abs(h.state.pan.y - (safe.top - 54)) < 1e-6, `${mode}: pan.y puts the card origin on the safe top`);

    // Esc in Focus View goes through the Desk Reveal exit (before P2: zoom out to the reveal target, then commit); Maximize has no reveal and returns the previous camera.
    let expectedCamera = { zoom: 0.65, pan: { x: 40, y: 30 } };
    if (mode === 'focus') {
      const viewport = { width: 1280, height: 720 };
      const framed = { x: Number.parseFloat(h.chatCard.style.left), y: Number.parseFloat(h.chatCard.style.top), width: Number.parseFloat(h.chatCard.style.width), height: Number.parseFloat(h.chatCard.style.height) };
      expectedCamera = DeskReveal.computeRevealTargetCamera({
        // The Desk Reveal of before P2 measures from the camera at the moment Focus View started (zoom 0.65 here), not from the framed 1x camera.
        focusCamera: { pan: { x: 40, y: 30 }, zoom: 0.65 },
        deskFitCamera: SurfaceState.fitSurfaceCamera(framed, DeskReveal.computeDeskSafeRect({ viewport })),
        preferredCamera: h.state.cardFullscreen.previousCamera,
        viewport,
      });
      assert.equal(h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null), true);
      h.drainRafs();
    } else {
      assert.equal(h.api.exitCardFullscreen(h.chatCard), true);
      h.drainRafs();
    }
    assert.equal(h.state.cardFullscreen, null, `${mode}: exited`);
    for (const key of ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight']) {
      assert.equal(h.chatCard.style[key], orig[key], `${mode}: ${key} is restored on exit`);
    }
    assert.ok(Math.abs(h.state.zoom - expectedCamera.zoom) < 1e-6, `${mode}: exit camera zoom is the pre-P2 exit target (${h.state.zoom} vs ${expectedCamera.zoom})`);
    assert.ok(Math.abs(h.state.pan.x - expectedCamera.pan.x) < 1e-4 && Math.abs(h.state.pan.y - expectedCamera.pan.y) < 1e-4, `${mode}: exit camera pan is the pre-P2 exit target`);
    assert.equal(h.rootClasses.has(FocusStage.FOCUS_STAGE_CLASS), false, `${mode}: stage class removed`);
    assert.equal(h.chatCard.classes.has(FocusStage.FOCUS_FRAMED_CLASS), false, `${mode}: framed class removed`);
  }
});

// The pre-P2 surface comes out of git (a fixed commit) and runs the same inputs through the same harness as the current surface with the flag off.
function loadPreP2Surface() {
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: APP_DIR, encoding: 'utf8' }).trim();
  const rel = path.relative(repoRoot, path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'));
  return execGitSyncCached(['show', `${PRE_P2_COMMIT}:${rel}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 }).replace(/\r\n/g, '\n');
}

function focusTrace(h) {
  const s = h.chatCard.rawStyle;
  return {
    zoom: Number(h.state.zoom.toFixed(6)),
    pan: { x: Number(h.state.pan.x.toFixed(4)), y: Number(h.state.pan.y.toFixed(4)) },
    card: { left: s.left, top: s.top, width: s.width, height: s.height, maxWidth: s.maxWidth, maxHeight: s.maxHeight, zIndex: s.zIndex },
    cardClasses: [...h.chatCard.classes].sort(),
    rootClasses: [...h.rootClasses].sort(),
    rootProps: [...h.rootProps.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
    fullscreen: h.state.cardFullscreen ? { cardId: h.state.cardFullscreen.cardId, mode: h.state.cardFullscreen.mode } : null,
    crisp: [h.crispFocusCalls, h.crispSplitCalls],
    rafsPending: h.rafs.size,
  };
}

const FLAG_OFF_SCENARIOS = {
  'Focus enter, glide, Esc, glide'(h) {
    const out = [];
    h.api.enterCardFocusView(h.chatCard); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    return out;
  },
  'Maximize enter, glide, exit button, glide'(h) {
    const out = [];
    h.api.enterCardFullscreen(h.chatCard); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    h.api.exitCardFullscreen(h.chatCard); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    return out;
  },
  'Focus enter, glide, Cmd- zoom out to the end'(h) {
    const out = [];
    h.api.enterCardFocusView(h.chatCard);
    h.drainRafs(); out.push(focusTrace(h));
    h.api.deskRevealHandleKeyZoom(true); out.push(focusTrace(h));
    for (let i = 0; i < 40 && h.rafs.size > 0; i += 1) { h.stepRaf(20); out.push(focusTrace(h)); }
    h.flushTimers(400); out.push(focusTrace(h));
    return out;
  },
  'Focus enter, glide, pinch zoom out through the 88% commit'(h) {
    const out = [];
    h.api.enterCardFocusView(h.chatCard);
    h.drainRafs(); out.push(focusTrace(h));
    for (const factor of [0.95, 0.95, 0.95, 0.9, 0.9, 0.9, 0.9]) {
      h.api.zoomCanvasByFactor(factor, 640, 360); out.push(focusTrace(h));
      h.flushTimers(30); out.push(focusTrace(h));
    }
    h.flushTimers(400); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    return out;
  },
  'Focus enter, one glide frame, then Esc (user takes over from the enter glide)'(h) {
    const out = [];
    h.api.enterCardFocusView(h.chatCard); out.push(focusTrace(h));
    h.stepRaf(30); out.push(focusTrace(h));
    h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    return out;
  },
  'Focus enter, one glide frame, then pinch zoom out (user takes over from the enter glide)'(h) {
    const out = [];
    h.api.enterCardFocusView(h.chatCard); out.push(focusTrace(h));
    h.stepRaf(30); out.push(focusTrace(h));
    h.api.zoomCanvasByFactor(0.9, 640, 360); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    h.flushTimers(400); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    return out;
  },
  'Focus enter, one glide frame, then Cmd- (user takes over from the enter glide)'(h) {
    const out = [];
    h.api.enterCardFocusView(h.chatCard); out.push(focusTrace(h));
    h.stepRaf(30); out.push(focusTrace(h));
    h.api.deskRevealHandleKeyZoom(true); out.push(focusTrace(h));
    h.drainRafs(); out.push(focusTrace(h));
    return out;
  },
};

test('P2F 4. flag off is the surface of before P2: the same inputs give the same camera, card style, classes and root variables as the pre-P2 commit, frame by frame', t => {
  let preP2Source;
  try {
    preP2Source = loadPreP2Surface();
  } catch (error) {
    if (error?.code !== 'EGUARD') throw error;
    t.skip('git is blocked by the test guard');
    return;
  }
  assert.ok(!preP2Source.includes('function cameraFocusZoomOn('), 'the reference really is the surface before the P2F flag');
  assert.ok(!preP2Source.includes('EGDeskCameraFocus.sys.mjs'), 'the reference really is the surface before P2');
  const variants = [
    { reducedMotion: false, initialZoom: 0.65, initialPan: { x: 40, y: 30 } },
    { reducedMotion: true, initialZoom: 0.42, initialPan: { x: -85, y: 48 } },
    { reducedMotion: false, initialZoom: 1.2, initialPan: { x: -300, y: 15 } },
  ];
  for (const [name, scenario] of Object.entries(FLAG_OFF_SCENARIOS)) {
    for (const variant of variants) {
      const before = scenario(createCameraFocusRuntimeHarness({ ...variant, source: preP2Source }));
      const flagOff = scenario(createCameraFocusRuntimeHarness({ ...variant, cameraFocusZoom: false }));
      assert.deepEqual(flagOff, before, `${name} (reducedMotion=${variant.reducedMotion}, start zoom ${variant.initialZoom}) matches the pre-P2 surface`);
    }
  }
  // Sanity: with the flag on the same scenarios differ from the pre-P2 surface, so the comparison above can tell the two framings apart.
  const camera = FLAG_OFF_SCENARIOS['Focus enter, glide, Esc, glide'](createCameraFocusRuntimeHarness({ reducedMotion: false }));
  const legacy = FLAG_OFF_SCENARIOS['Focus enter, glide, Esc, glide'](createCameraFocusRuntimeHarness({ reducedMotion: false, source: preP2Source }));
  assert.notDeepEqual(camera, legacy, 'camera framing differs from the 1x frame');
});

test('P2F 5. zoom cap: one constant, a small card is not enlarged past it, a large card still shrinks below 1x to fit, a card that fits under the cap is unchanged', () => {
  const cap = CameraFocus.CAMERA_FOCUS_ZOOM_CAP;
  assert.ok(Number.isFinite(cap) && cap >= 1 && cap < 4, `the cap (${cap}) is a finite zoom between 1x and the camera maximum`);
  // One place: the module defines it; the surface and this file never hold a second copy of the number.
  assert.equal((readApp('overlay/resources/EGDeskCameraFocus.sys.mjs').match(/CAMERA_FOCUS_ZOOM_CAP\s*=/g) || []).length, 1);
  assert.doesNotMatch(surfaceJs, /CAMERA_FOCUS_ZOOM_CAP\s*=/);
  assert.match(extractFunction(surfaceJs, 'focusStageSyncFrame'), /computeCameraFocusPose\(world,\s*safe,\s*ZOOM_MAX,/, 'the surface still passes only the camera maximum; the cap is applied inside the pose function');

  const safe = { left: 0, top: 0, width: 1280, height: 720 };
  const fit = (world, area = safe) => Math.min(area.width / world.width, area.height / world.height);
  const tiny = { x: 100, y: 100, width: 200, height: 150 };
  const small = { x: 100, y: 100, width: 320, height: 240 };
  const mid = { x: 800, y: 54, width: 472, height: 580 };
  const large = { x: 0, y: 0, width: 1760, height: 900 };

  // Before the cap a tiny card reached the camera maximum (4x); now it stops at the cap.
  assert.equal(SurfaceState.fitSurfaceCamera(tiny, safe, 4).zoom, Math.min(4, fit(tiny)), 'reference: without a cap the tiny card would be enlarged to the camera maximum');
  assert.ok(fit(tiny) > cap + 1e-9, 'the tiny card fits far above the cap');
  assert.equal(CameraFocus.computeCameraFocusPose(tiny, safe, 4).zoom, cap, 'tiny card stops at the cap');
  assert.equal(CameraFocus.computeCameraFocusPose(tiny, safe, 10).zoom, cap, 'a looser camera maximum does not lift the cap');
  assert.equal(CameraFocus.computeCameraFocusPose(tiny, safe, 1.2).zoom, 1.2, 'a tighter camera maximum still wins over the cap');
  assert.ok(fit(small) > cap + 1e-9);
  assert.equal(CameraFocus.computeCameraFocusPose(small, safe, 4).zoom, cap, 'small card stops at the cap');
  // The pose still centres the capped card inside the safe area.
  const cappedPose = CameraFocus.computeCameraFocusPose(small, safe, 4);
  assert.ok(Math.abs((small.x + small.width / 2) * cappedPose.zoom + cappedPose.pan.x - 640) < 1e-9, 'capped card stays centred horizontally');
  assert.ok(Math.abs((small.y + small.height / 2) * cappedPose.zoom + cappedPose.pan.y - 360) < 1e-9, 'capped card stays centred vertically');
  // A card that fits below the cap is exactly the plain fit.
  assert.equal(CameraFocus.computeCameraFocusPose(mid, safe, 4).zoom, Math.min(cap, fit(mid)));
  assert.deepEqual(CameraFocus.computeCameraFocusPose(large, safe, 4), SurfaceState.fitSurfaceCamera(large, safe, 4), 'a large card is exactly the plain fit');
  // The lower side is not capped: a card larger than the safe area shrinks below 1x to fit.
  const largePose = CameraFocus.computeCameraFocusPose(large, safe, 4);
  assert.ok(largePose.zoom < 1 && Math.abs(largePose.zoom - fit(large)) < 1e-12, 'large card shrinks below 1x to fit');

  // Runtime through the production focusStageSyncFrame: Focus View and Maximize, with the chrome clearance too.
  for (const mode of ['focus', 'maximized']) {
    for (const chromeLayerOn of [false, true]) {
      const area = mode === 'focus' ? safe : { left: 133, top: 62, width: 1137, height: 590 };
      const clearance = chromeLayerOn ? CameraFocus.applyChromeBarTopClearance(area, { chromeBarHeight: CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX }) : area;
      for (const [label, rect, expected] of [
        ['tiny', { x: 300, y: 200, width: 200, height: 150, zIndex: 40020 }, cap],
        ['large', { x: 40, y: 20, width: 1760, height: 900, zIndex: 40020 }, fit({ width: 1760, height: 900 }, clearance)],
      ]) {
        const h = createCameraFocusRuntimeHarness({ reducedMotion: true, chatRect: rect, chromeLayerOn });
        const orig = { ...h.chatCard.rawStyle };
        h.chatCard.writes.length = 0;
        if (mode === 'focus') h.api.enterCardFocusView(h.chatCard); else h.api.enterCardFullscreen(h.chatCard);
        assert.ok(Math.abs(h.state.zoom - expected) < 1e-9, `${mode}/${label}/chrome=${chromeLayerOn}: zoom ${h.state.zoom} equals ${expected}`);
        if (label === 'tiny') assert.ok(h.state.zoom < 4, `${mode}/tiny: no longer enlarged to the camera maximum`);
        else assert.ok(h.state.zoom < 1, `${mode}/large: still shrinks below 1x to fit`);
        assert.deepEqual(h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop)), [], `${mode}/${label}: card geometry untouched`);
        assert.equal(h.chatCard.style.width, orig.width);
      }
    }
  }
});

test('P2F 6. shouldUseCameraOnlyFocus is the real gate: focusStageSyncFrame asks it with mode, initialBrowserFocus, hasSplit and the session flag and follows its answer', () => {
  // Truth table of the helper, now including the flag.
  const gate = CameraFocus.shouldUseCameraOnlyFocus;
  assert.equal(gate({ mode: 'focus' }), true);
  assert.equal(gate({ mode: 'maximized' }), true);
  assert.equal(gate({ mode: 'focus', enabled: true }), true);
  assert.equal(gate({ mode: 'focus', enabled: false }), false);
  assert.equal(gate({ mode: 'maximized', enabled: false }), false);
  assert.equal(gate({ mode: 'focus', initialBrowserFocus: true }), false);
  assert.equal(gate({ mode: 'focus', hasSplit: true }), false);
  assert.equal(gate({ mode: null }), false);
  assert.equal(gate({ mode: 'peek' }), false);

  // The product path calls it, and nothing else decides the single-card branch.
  const syncFrameSrc = extractFunction(surfaceJs, 'focusStageSyncFrame');
  assert.match(syncFrameSrc, /CameraFocus\.shouldUseCameraOnlyFocus\(\{\s*mode: fullscreen\.mode,\s*initialBrowserFocus: !!state\.surface\?\.initialBrowserFocus,\s*hasSplit: hasLiveSplit,\s*enabled: cameraZoomSession,\s*\}\)/);
  assert.match(syncFrameSrc, /\} else if \(!cameraOnly\) \{/);

  // Runtime: the real function consults the helper and obeys the answer in every case.
  const lastGate = h => h.cameraOnlyGateCalls.at(-1);
  for (const mode of ['focus', 'maximized']) {
    const on = createCameraFocusRuntimeHarness({ reducedMotion: true });
    if (mode === 'focus') on.api.enterCardFocusView(on.chatCard); else on.api.enterCardFullscreen(on.chatCard);
    assert.deepEqual(lastGate(on), { arg: { mode, initialBrowserFocus: false, hasSplit: false, enabled: true }, result: true }, `${mode}: asked once per frame with the session state`);
    assert.equal(on.crispFocusCalls, 0);

    const off = createCameraFocusRuntimeHarness({ reducedMotion: true, cameraFocusZoom: false });
    if (mode === 'focus') off.api.enterCardFocusView(off.chatCard); else off.api.enterCardFullscreen(off.chatCard);
    assert.deepEqual(lastGate(off), { arg: { mode, initialBrowserFocus: false, hasSplit: false, enabled: false }, result: false }, `${mode}: flag off is passed as enabled=false`);
    assert.equal(off.crispFocusCalls, 1, `${mode}: the answer false takes the 1x branch`);
  }

  const split = createCameraFocusRuntimeHarness({ reducedMotion: true });
  split.api.enterCardFocusView(split.chatCard);
  split.state.cardFullscreen.split = { cardId: split.fileCard.id, rect: { ...split.fileCard.rawStyle }, _savedMaxWidth: '', _savedMaxHeight: '', ratio: 0.5, activePane: 'primary' };
  split.api.syncCardFullscreenLayout({ reframe: true });
  assert.deepEqual(lastGate(split), { arg: { mode: 'focus', initialBrowserFocus: false, hasSplit: true, enabled: true }, result: false }, 'a live split is passed as hasSplit=true');
  assert.equal(split.crispSplitCalls, 1);
  assert.equal(split.crispFocusCalls, 0);

  // The first Browser focus never reaches the gate: shouldUseCrispFocusStage keeps its pinned fit.
  const first = createCameraFocusRuntimeHarness({ reducedMotion: true });
  first.api.enterCardFocusView(first.chatCard);
  const callsBefore = first.cameraOnlyGateCalls.length;
  first.state.surface.initialBrowserFocus = true;
  assert.equal(first.api.focusStageSyncFrame(first.chatCard, first.state.cardFullscreen, first.safeViewportRect({ margin: 0 })), false);
  assert.equal(first.cameraOnlyGateCalls.length, callsBefore);
});

// ---- 5. Lane SPLITBAR (임시 이름): 2-pane Focus Split reserves 32px chrome bar top clearance ----

test('SPLITBAR 1. runtime: 2-pane Focus Split reserves 32px top clearance when Layer 2 chrome is active, keeps single Focus clearance invariant, and restores original rects on split/focus exit', () => {
  const barH = CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX;
  assert.equal(barH, 32);

  for (const vp of [
    { width: 1280, height: 720, sideDockLeft: 0 },
    { width: 1512, height: 982, sideDockLeft: 0 },
    { width: 1512, height: 982, sideDockLeft: 420 },
  ]) {
    const h = createCameraFocusRuntimeHarness({
      reducedMotion: true,
      chromeLayerOn: true,
      viewportWidth: vp.width,
      viewportHeight: vp.height,
      sideDockLeft: vp.sideDockLeft,
    });
    const origChat = { ...h.chatCard.rawStyle };
    const origFile = { ...h.fileCard.rawStyle };

    // 1. Single Focus View: baseline clearance (bar top >= 4, card top >= 36)
    h.api.enterCardFocusView(h.chatCard);
    const singleZoomBeforeSplit = h.state.zoom;
    const singlePanBeforeSplit = { ...h.state.pan };
    const singleCardTop = Number.parseFloat(origChat.top) * singleZoomBeforeSplit + singlePanBeforeSplit.y;
    assert.ok(singleCardTop >= barH + CameraFocus.CAMERA_FOCUS_CHROME_TOP_GAP_PX - 1e-9,
      `${vp.width}x${vp.height}: single Focus reserves bar+gap top clearance`);

    // 2. Enter 2-pane Split View
    h.state.cardFullscreen.split = {
      cardId: h.fileCard.id,
      rect: { ...origFile },
      _savedMaxWidth: '',
      _savedMaxHeight: '',
      ratio: 0.5,
      activePane: 'primary',
    };
    h.api.syncCardFullscreenLayout({ reframe: true });

    const expectedH = vp.height - barH;
    assert.equal(h.state.zoom, 1, `${vp.width}x${vp.height}: split stays crisp 1x`);
    assert.equal(Number.parseFloat(h.chatCard.style.height), expectedH, `${vp.width}x${vp.height}: primary height reduced by 32px`);
    assert.equal(Number.parseFloat(h.fileCard.style.height), expectedH, `${vp.width}x${vp.height}: secondary height reduced by 32px`);

    const primaryScreenTop = Number.parseFloat(h.chatCard.style.top) * h.state.zoom + h.state.pan.y;
    const secondaryScreenTop = Number.parseFloat(h.fileCard.style.top) * h.state.zoom + h.state.pan.y;
    const primaryScreenLeft = Number.parseFloat(h.chatCard.style.left) * h.state.zoom + h.state.pan.x;
    assert.equal(primaryScreenTop, barH, `${vp.width}x${vp.height}: primary card top sits at 32px so bar top is 0`);
    assert.equal(secondaryScreenTop, barH, `${vp.width}x${vp.height}: secondary card top sits at 32px so bar top is 0`);
    assert.equal(primaryScreenTop - barH, 0, `${vp.width}x${vp.height}: primary chrome bar top >= 0`);
    assert.equal(secondaryScreenTop - barH, 0, `${vp.width}x${vp.height}: secondary chrome bar top >= 0`);
    assert.equal(primaryScreenLeft, vp.sideDockLeft, `${vp.width}x${vp.height}: Side-Dock left inset preserved`);
    assert.equal(h.state.cardFullscreen.split._lastDividerRect.top, barH, `${vp.width}x${vp.height}: divider top aligns with cards`);
    assert.equal(h.state.cardFullscreen.split._lastDividerRect.height, expectedH, `${vp.width}x${vp.height}: divider height matches cards`);

    // 3. Exit Split -> single Focus clearance and both card rects restored cleanly
    h.api.exitFocusSplit({ reframe: true, restoreRect: true });
    assert.equal(h.chatCard.style.left, origChat.left);
    assert.equal(h.chatCard.style.top, origChat.top);
    assert.equal(h.chatCard.style.width, origChat.width);
    assert.equal(h.chatCard.style.height, origChat.height);
    assert.equal(h.fileCard.style.left, origFile.left);
    assert.equal(h.fileCard.style.top, origFile.top);
    assert.equal(h.fileCard.style.width, origFile.width);
    assert.equal(h.fileCard.style.height, origFile.height);
    assert.ok(Math.abs(h.state.zoom - singleZoomBeforeSplit) < 1e-9, `${vp.width}x${vp.height}: single Focus zoom invariant after split exit`);
    assert.ok(Math.abs(h.state.pan.x - singlePanBeforeSplit.x) < 1e-9 && Math.abs(h.state.pan.y - singlePanBeforeSplit.y) < 1e-9,
      `${vp.width}x${vp.height}: single Focus pan invariant after split exit`);
  }

  // 4. Chrome layer OFF -> split uses full height without extra clearance
  const off = createCameraFocusRuntimeHarness({ reducedMotion: true, chromeLayerOn: false, viewportWidth: 1280, viewportHeight: 720 });
  off.api.enterCardFocusView(off.chatCard);
  off.state.cardFullscreen.split = {
    cardId: off.fileCard.id,
    rect: { ...off.fileCard.rawStyle },
    _savedMaxWidth: '',
    _savedMaxHeight: '',
    ratio: 0.5,
    activePane: 'primary',
  };
  off.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(Number.parseFloat(off.chatCard.style.height), 720, 'chromeLayerOn=false keeps full 720px height');
  assert.equal(Number.parseFloat(off.chatCard.style.top) + off.state.pan.y, 0, 'chromeLayerOn=false keeps top at 0');

  // 5. Mixed chromeless + normal card still reserves 32px; both chromeless uses full 720px
  const mixed = createCameraFocusRuntimeHarness({ reducedMotion: true, chromeLayerOn: true, viewportWidth: 1280, viewportHeight: 720 });
  mixed.chatCard.dataset.chromeless = 'true';
  mixed.api.enterCardFocusView(mixed.chatCard);
  mixed.state.cardFullscreen.split = {
    cardId: mixed.fileCard.id,
    rect: { ...mixed.fileCard.rawStyle },
    _savedMaxWidth: '',
    _savedMaxHeight: '',
    ratio: 0.5,
    activePane: 'primary',
  };
  mixed.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(Number.parseFloat(mixed.fileCard.style.height), 688, 'one non-chromeless pane still reserves 32px bar clearance');
  mixed.fileCard.dataset.chromeless = 'true';
  mixed.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(Number.parseFloat(mixed.fileCard.style.height), 720, 'both chromeless panes use full 720px height');
});

// 임시 이름 (Lane TESTREAL): Node-only real-path proof pairing real eg-desk-surface.uc.js focusStageSyncFrame with real EGDeskCardChromeLayer (runs even when Gecko is unavailable).
test('SPLITBAR 1b. real-path (no Gecko): real focusStageSyncFrame + real EGDeskCardChromeLayer keep 2-pane Split chrome bars at top=0 (card top=32) with clickable forwarded buttons', () => {
  const makeFakeDom = ({ viewportWidth, viewportHeight }) => {
    const byId = new Map();
    const rafs = new Map();
    let nextRaf = 1;
    class FakeMO {
      observe() {}
      disconnect() {}
    }
    class FakeNode {
      constructor(tag) {
        this.localName = String(tag || 'div').toLowerCase();
        this.tagName = this.localName.toUpperCase();
        this._id = '';
        this._classes = new Set();
        this.children = [];
        this.parentNode = null;
        this.attrs = new Map();
        this.dataset = {};
        this._style = Object.create(null);
        this.style = new Proxy(this._style, {
          set(t, p, v) { t[p] = v; return true; },
          get(t, p) {
            if (p === 'setProperty') return (k, v) => { t[k] = String(v); };
            if (p === 'removeProperty') return (k) => { delete t[k]; };
            if (p === 'getPropertyValue') return (k) => t[k] || '';
            return t[p];
          },
        });
        this.hidden = false;
        this.textContent = '';
        this.title = '';
        this.listeners = new Map();
        const self = this;
        this.classList = {
          add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
          remove(...cs) { for (const c of cs) self._classes.delete(c); },
          contains(c) { return self._classes.has(c); },
          toggle(c, force) {
            const on = force === undefined ? !self._classes.has(c) : Boolean(force);
            if (on) self._classes.add(c); else self._classes.delete(c);
            return on;
          },
        };
      }
      get id() { return this._id; }
      set id(v) {
        if (this._id && byId.get(this._id) === this) byId.delete(this._id);
        this._id = String(v || '');
        if (this._id) byId.set(this._id, this);
      }
      get className() { return [...this._classes].join(' '); }
      set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
      get parentElement() { return this.parentNode; }
      get isConnected() {
        let cur = this;
        while (cur) { if (cur === doc.documentElement) return true; cur = cur.parentNode; }
        return false;
      }
      get offsetLeft() { return Number.parseFloat(this._style.left) || 0; }
      get offsetTop() { return Number.parseFloat(this._style.top) || 0; }
      get offsetWidth() { return Number.parseFloat(this._style.width) || 0; }
      get offsetHeight() { return Number.parseFloat(this._style.height) || 0; }
      setAttribute(k, v) {
        const s = String(v);
        this.attrs.set(k, s);
        if (k === 'id') this.id = s;
        if (k === 'class') this.className = s;
        if (k === 'title') this.title = s;
        if (k.startsWith('data-')) {
          this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s;
        }
      }
      getAttribute(k) { return k === 'id' ? (this.id || null) : (this.attrs.has(k) ? this.attrs.get(k) : null); }
      hasAttribute(k) { return this.attrs.has(k); }
      removeAttribute(k) {
        this.attrs.delete(k);
        if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())];
      }
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      append(...kids) { for (const k of kids) this.appendChild(k); }
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        if (child) child.parentNode = null;
        return child;
      }
      remove() { if (this.parentNode) this.parentNode.removeChild(this); }
      contains(other) { let c = other; while (c) { if (c === this) return true; c = c.parentNode; } return false; }
      matchesSimple(sel) {
        const s = sel.trim();
        if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
        if (s.startsWith('.')) return this.classList.contains(s.slice(1));
        if (s.startsWith('#')) return this.id === s.slice(1);
        const attr = s.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
        if (attr) {
          const val = this.getAttribute(attr[1]);
          return attr[2] === undefined ? val !== null : val === attr[2];
        }
        return this.localName === s.toLowerCase();
      }
      querySelectorAll(sel) {
        const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
        const directOnly = parts.every(p => p.startsWith(':scope > '));
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (parts.some(p => c.matchesSimple(p))) out.push(c);
            if (!directOnly) walk(c);
          }
        };
        walk(this);
        return out;
      }
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      }
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
      click() {
        const ev = { type: 'click', target: this, stopPropagation() {}, preventDefault() {} };
        for (const fn of this.listeners.get('click') || []) fn(ev);
      }
      getBoundingClientRect() {
        const l = Number.parseFloat(this._style.left) || 0;
        const t = Number.parseFloat(this._style.top) || 0;
        const w = Number.parseFloat(this._style.width) || 0;
        const h = Number.parseFloat(this._style.height) || 0;
        return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
      }
    }
    const doc = {
      documentElement: null,
      activeElement: null,
      createElement: (tag) => new FakeNode(tag),
      getElementById: (id) => byId.get(id) || null,
    };
    doc.documentElement = new FakeNode('html');
    doc.documentElement.classList.add('egd-design-virtual');
    doc.documentElement.dataset.egdMotion = 'reduce';

    const viewport = doc.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });
    const layer = doc.createElement('div');
    layer.id = 'egd-canvas-layer';
    viewport.appendChild(layer);
    doc.documentElement.appendChild(viewport);

    const win = {
      innerWidth: viewportWidth,
      innerHeight: viewportHeight,
      performance: { now: () => 1000 },
      matchMedia: () => ({ matches: true }),
      MutationObserver: FakeMO,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      requestAnimationFrame: (fn) => { const id = nextRaf++; rafs.set(id, fn); return id; },
      cancelAnimationFrame: (id) => { rafs.delete(id); },
      setTimeout: () => 1,
      clearTimeout: () => {},
      addEventListener() {},
      removeEventListener() {},
    };
    return { doc, win, viewport, layer };
  };

  for (const vp of [
    { width: 1280, height: 720, sideDockLeft: 0 },
    { width: 1512, height: 982, sideDockLeft: 0 },
    { width: 1512, height: 982, sideDockLeft: 420 },
  ]) {
    const { doc, win, viewport, layer } = makeFakeDom({ viewportWidth: vp.width, viewportHeight: vp.height });
    const state = {
      pan: { x: 40, y: 30 },
      panTarget: { x: 40, y: 30 },
      zoom: 0.75,
      zoomTarget: 0.75,
      surface: { initialBrowserFocus: false, browserCardId: null },
      cardFullscreen: null,
      cardFocusIntent: null,
      activeEntityId: null,
      cardChromeLayer: null,
      setCanvasViewportTarget(next) {
        if (next?.pan) {
          state.pan = { x: next.pan.x, y: next.pan.y };
          state.panTarget = { x: next.pan.x, y: next.pan.y };
        }
        if (Number.isFinite(next?.zoom)) {
          state.zoom = next.zoom;
          state.zoomTarget = next.zoom;
        }
        layer.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
        state.cardChromeLayer?.syncCameraNow?.();
      },
    };

    const clicks = [];
    const mountRealCard = (id, kindCls, rect, titleText) => {
      const card = doc.createElement('section');
      card.id = id;
      card.className = `egd-canvas-card egd-desk-window ${kindCls}`;
      card.style.left = `${rect.x}px`;
      card.style.top = `${rect.y}px`;
      card.style.width = `${rect.width}px`;
      card.style.height = `${rect.height}px`;
      card.style.zIndex = String(rect.zIndex);
      const header = doc.createElement('div');
      header.className = kindCls.includes('chat') ? 'egd-chat-card-header' : 'egd-card-header';
      const titleEl = doc.createElement('span');
      titleEl.className = kindCls.includes('chat') ? 'egd-chat-card-title' : 'egd-memo-title';
      titleEl.textContent = titleText;
      for (const [cls, act] of [
        ['egd-card-dot-max', 'maximize'],
        ['egd-desk-window-pin-side', 'pin'],
        ['egd-card-dot-min', 'minimize'],
        ['egd-card-dot-close', 'close'],
      ]) {
        const b = doc.createElement('button');
        b.className = cls;
        b.addEventListener('click', () => clicks.push(`${id}:${act}`));
        header.appendChild(b);
      }
      header.appendChild(titleEl);
      card.appendChild(header);
      card.getBoundingClientRect = () => {
        const wl = Number.parseFloat(card.style.left) || 0;
        const wt = Number.parseFloat(card.style.top) || 0;
        const ww = Number.parseFloat(card.style.width) || 0;
        const wh = Number.parseFloat(card.style.height) || 0;
        const l = state.pan.x + wl * state.zoom;
        const t = state.pan.y + wt * state.zoom;
        const w = ww * state.zoom;
        const h = wh * state.zoom;
        return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
      };
      layer.appendChild(card);
      return card;
    };

    const primary = mountRealCard('split-real-p1', 'egd-chat-card', { x: 800, y: 54, width: 472, height: 580, zIndex: 40020 }, 'Primary');
    const secondary = mountRealCard('split-real-p2', 'egd-browser-card', { x: 84, y: 54, width: 680, height: 580, zIndex: 40010 }, 'Secondary');
    const origPrimary = { left: primary.style.left, top: primary.style.top, width: primary.style.width, height: primary.style.height };
    const origSecondary = { left: secondary.style.left, top: secondary.style.top, width: secondary.style.width, height: secondary.style.height };

    const chromeLayer = CardChromeLayer.createCardChromeLayerController({
      window: win,
      document: doc,
      viewport,
      layer,
      state,
      getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
      isLookOn: () => CardChromeLayer.isCardChromeLookOn(doc),
      initialEnabled: true,
    });
    state.cardChromeLayer = chromeLayer;
    chromeLayer.syncNow();

    const safeViewportRect = (options = {}) => {
      const margin = Number.isFinite(options.margin) ? options.margin : 24;
      if (margin === 0) {
        const left = vp.sideDockLeft;
        return { left, top: 0, right: vp.width, bottom: vp.height, width: vp.width - left, height: vp.height };
      }
      const left = Math.max(123, vp.sideDockLeft) + margin;
      return {
        left,
        top: 52 + margin,
        right: vp.width - margin,
        bottom: vp.height - 58 - margin,
        width: vp.width - left - margin,
        height: vp.height - 52 - 58 - margin * 2,
      };
    };

    const surfaceApi = compileFunction(
      `
        let cardZ = 40100;
        let focusStageAnimator = null;
        let cameraFocusZoomCapEnabled = true;
        ${extractFunction(surfaceJs, 'cardChromeLayerOn')}
        ${extractFunction(surfaceJs, 'cameraFocusZoomOn')}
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
        ${extractFunction(surfaceJs, 'enterCardFocusView')}
        ${extractFunction(surfaceJs, 'exitFocusSplit')}
        return { cardChromeLayerOn, cameraFocusZoomOn, enterCardFocusView, syncCardFullscreenLayout, focusStageSyncFrame, exitFocusSplit };
      `,
      [
        'window', 'document', 'state', 'FirstRun', 'SurfaceState', 'FocusStage', 'CameraFocus',
        'designVirtualWatch', 'ZOOM_MAX', 'parsePxNumber', 'safeViewportRect', 'setActiveEntity',
        'setHudPresentationHidden', 'closeDeskMinimap', 'syncViewportAgendaRail',
        'syncSideDockTriggers', 'sideDockInstance', 'syncAllBrowserCardWheelLocks',
      ],
    )(
      win, doc, state, FirstRun, SurfaceState, FocusStage, CameraFocus,
      { isOn: () => doc.documentElement.classList.contains('egd-design-virtual') },
      4, (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
      safeViewportRect, c => { state.activeEntityId = c?.id || null; }, () => {},
      () => {}, () => {}, () => {}, null, () => {},
    );

    assert.equal(surfaceApi.cardChromeLayerOn(), true, 'real cardChromeLayerOn reflects live CardChromeLayer');
    assert.equal(surfaceApi.cameraFocusZoomOn(), true, 'real cameraFocusZoomOn reflects live virtual look');
    surfaceApi.enterCardFocusView(primary);
    state.cardFullscreen.split = {
      cardId: secondary.id,
      rect: { ...origSecondary },
      _savedMaxWidth: '',
      _savedMaxHeight: '',
      ratio: 0.5,
      activePane: 'primary',
    };
    surfaceApi.syncCardFullscreenLayout({ reframe: true });
    chromeLayer.syncNow();

    const barH = CardChromeLayer.CARD_CHROME_BAR_HEIGHT_PX;
    assert.equal(barH, 32);
    for (const [side, card] of [['primary', primary], ['secondary', secondary]]) {
      const item = chromeLayer.getItemForCard(card.id);
      assert.ok(item, `${vp.width}x${vp.height} (dock=${vp.sideDockLeft}) ${side}: real CardChromeLayer mounted item`);
      const itemTop = Number.parseFloat(item.style.top);
      const itemHeight = Number.parseFloat(item.style.height);
      const barTop = itemTop - barH;
      assert.equal(itemTop, 32, `${vp.width}x${vp.height} ${side}: real chrome item top === 32`);
      assert.equal(barTop, 0, `${vp.width}x${vp.height} ${side}: real chrome bar sits flush at viewport top (0 >= 0)`);
      assert.equal(itemHeight, vp.height - 32, `${vp.width}x${vp.height} ${side}: real chrome item height === ${vp.height - 32}`);
      if (side === 'primary') {
        assert.equal(Number.parseFloat(item.style.left), vp.sideDockLeft, `${vp.width}x${vp.height}: primary chrome item preserves Side-Dock left inset`);
      }
      for (const action of ['maximize', 'pin', 'minimize', 'close']) {
        const btn = item.querySelector(`[data-chrome-action="${action}"]`);
        assert.ok(btn && !btn.hidden, `${vp.width}x${vp.height} ${side} ${action}: real chrome button visible`);
        btn.click();
      }
    }
    assert.deepEqual(clicks, [
      'split-real-p1:maximize',
      'split-real-p1:pin',
      'split-real-p1:minimize',
      'split-real-p1:close',
      'split-real-p2:maximize',
      'split-real-p2:pin',
      'split-real-p2:minimize',
      'split-real-p2:close',
    ], `${vp.width}x${vp.height}: all 8 real chrome bar clicks forwarded to legacy card controls`);

    surfaceApi.exitFocusSplit({ reframe: true, restoreRect: true });
    assert.equal(primary.style.height, origPrimary.height);
    assert.equal(secondary.style.height, origSecondary.height);

    // Chrome layer disabled via real controller -> cardChromeLayerOn() turns false -> full height split.
    if (vp.width === 1280 && vp.sideDockLeft === 0) {
      chromeLayer.setEnabled(false);
      assert.equal(surfaceApi.cardChromeLayerOn(), false);
      state.cardFullscreen.split = {
        cardId: secondary.id,
        rect: { ...origSecondary },
        _savedMaxWidth: '',
        _savedMaxHeight: '',
        ratio: 0.5,
        activePane: 'primary',
      };
      surfaceApi.syncCardFullscreenLayout({ reframe: true });
      assert.equal(Number.parseFloat(primary.style.height), 720, 'disabled CardChromeLayer restores full 720px split height');
      assert.equal(Number.parseFloat(secondary.style.height), 720);
    }

    chromeLayer.destroy();
  }
});

test('SPLITBAR 2. Headless Gecko proof: 2-pane Focus Split chrome bars sit inside viewport (top >= 0) and window buttons are clickable via elementFromPoint at 1280x720 and 1512x982', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'splitbar-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const barH = CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX;
  const viewports = [
    { width: 1280, height: 720 },
    { width: 1512, height: 982 },
  ];
  const plans = viewports.map(vp => {
    const safe = { left: 0, top: 0, right: vp.width, bottom: vp.height, width: vp.width, height: vp.height };
    const splitSafe = CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: barH, topGap: 0 });
    const frames = FocusStage.computeCrispFocusSplitFrames({ x: 84, y: 54 }, splitSafe, 0.5);
    return { vp, splitSafe, frames };
  });

  await gecko.exec(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual', 'egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-stage', 'egd-card-focus-split');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
  })()`);

  const result = [];
  for (const plan of plans) {
    await gecko.setViewport(plan.vp.width, plan.vp.height);
    const row = await gecko.eval(`(() => {
      const plan = ${JSON.stringify(plan)};
      document.body.innerHTML = '';
      const viewport = document.createElement('div');
      viewport.id = 'egd-canvas-viewport';
      viewport.style.cssText = 'position:fixed; left:0; top:0; width:' + plan.vp.width + 'px; height:' + plan.vp.height + 'px; overflow:hidden;';
      const layer = document.createElement('div');
      layer.id = 'egd-canvas-layer';
      layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform:translate(' + plan.frames.camera.pan.x + 'px, ' + plan.frames.camera.pan.y + 'px) scale(' + plan.frames.camera.zoom + ');';
      viewport.appendChild(layer);

      const chromeLayer = document.createElement('div');
      chromeLayer.id = 'egd-card-chrome-layer';
      chromeLayer.className = 'egd-card-chrome-layer';
      viewport.appendChild(chromeLayer);

      const divider = document.createElement('div');
      divider.id = 'egd-focus-split-divider';
      divider.style.cssText = 'left:' + plan.frames.divider.left + 'px; top:' + plan.frames.divider.top + 'px; width:' + plan.frames.divider.width + 'px; height:' + plan.frames.divider.height + 'px;';

      document.body.appendChild(viewport);
      document.body.appendChild(divider);

      const clicks = [];
      const mountPane = (id, cls, rect, title) => {
        const card = document.createElement('div');
        card.id = id;
        card.className = 'egd-canvas-card ' + cls;
        card.style.cssText = 'position:absolute; left:' + rect.x + 'px; top:' + rect.y + 'px; width:' + rect.width + 'px; height:' + rect.height + 'px;';
        layer.appendChild(card);

        const cr = card.getBoundingClientRect();
        const item = document.createElement('div');
        item.className = 'egd-card-chrome-item';
        item.setAttribute('data-card-id', id);
        item.setAttribute('data-active', '1');
        item.style.cssText = 'left:' + cr.left + 'px; top:' + cr.top + 'px; width:' + cr.width + 'px; height:' + cr.height + 'px;';
        item.innerHTML =
          '<div class="egd-card-chrome-bar">' +
            '<span class="egd-card-chrome-grip"></span>' +
            '<div class="egd-card-chrome-title">' + title + '</div>' +
            '<div class="egd-card-chrome-actions">' +
              '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-max" data-chrome-action="maximize"></button>' +
              '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-pin" data-chrome-action="pin"></button>' +
              '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-min" data-chrome-action="minimize"></button>' +
              '<button type="button" class="egd-card-chrome-btn egd-card-chrome-btn-close" data-chrome-action="close"></button>' +
            '</div>' +
          '</div>';
        for (const btn of item.querySelectorAll('.egd-card-chrome-btn')) {
          btn.addEventListener('click', () => clicks.push(id + ':' + btn.getAttribute('data-chrome-action')));
        }
        chromeLayer.appendChild(item);
        return { card, item };
      };

      const p1 = mountPane('split-primary', 'egd-chat-card egd-card-fullscreen egd-card-focus-framed', plan.frames.primary, 'Primary');
      const p2 = mountPane('split-secondary', 'egd-browser-card egd-card-focus-split-secondary', plan.frames.secondary, 'Secondary');

      const inspectPane = (pane) => {
        const cardRect = pane.card.getBoundingClientRect();
        const bar = pane.item.querySelector('.egd-card-chrome-bar');
        const barRect = bar.getBoundingClientRect();
        const overlapY = Math.max(0, Math.min(barRect.bottom, cardRect.bottom) - Math.max(barRect.top, cardRect.top));
        const buttonHits = {};
        for (const btn of bar.querySelectorAll('.egd-card-chrome-btn')) {
          const action = btn.getAttribute('data-chrome-action');
          const br = btn.getBoundingClientRect();
          const cx = Math.round(br.left + br.width / 2);
          const cy = Math.round(br.top + br.height / 2);
          const hit = document.elementFromPoint(cx, cy);
          const hitsSelf = Boolean(hit && (hit === btn || btn.contains(hit)));
          if (hitsSelf) hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
          buttonHits[action] = { top: br.top, bottom: br.bottom, cx, cy, hitsSelf };
        }
        return {
          cardTop: cardRect.top,
          cardBottom: cardRect.bottom,
          barTop: barRect.top,
          barBottom: barRect.bottom,
          barHeight: barRect.height,
          overlapY,
          buttonHits,
        };
      };

      return {
        vp: plan.vp,
        primary: inspectPane(p1),
        secondary: inspectPane(p2),
        clicks,
      };
    })()`);
    result.push(row);
  }

  for (const row of result) {
    const label = `${row.vp.width}x${row.vp.height}`;
    for (const [side, pane] of [['primary', row.primary], ['secondary', row.secondary]]) {
      assert.ok(pane.barTop >= 0, `${label} ${side}: barTop (${pane.barTop}) >= 0`);
      assert.equal(pane.barHeight, 32, `${label} ${side}: barHeight === 32`);
      assert.equal(pane.cardTop, 32, `${label} ${side}: cardTop === 32`);
      assert.equal(pane.cardBottom, row.vp.height, `${label} ${side}: cardBottom === ${row.vp.height}`);
      assert.equal(pane.overlapY, 0, `${label} ${side}: zero overlap between chrome bar and card body`);
      for (const action of ['maximize', 'pin', 'minimize', 'close']) {
        assert.equal(pane.buttonHits[action].hitsSelf, true, `${label} ${side} ${action}: elementFromPoint hits button`);
      }
    }
    assert.deepEqual(row.clicks, [
      'split-primary:maximize',
      'split-primary:pin',
      'split-primary:minimize',
      'split-primary:close',
      'split-secondary:maximize',
      'split-secondary:pin',
      'split-secondary:minimize',
      'split-secondary:close',
    ], `${label}: all 8 split chrome bar buttons fired click via elementFromPoint`);
  }

  // 임시 이름 (Lane TESTREAL, R5 L8): Real surface focusStageSyncFrame + real EGDeskCardChromeLayer proof inside Headless Gecko
  // (no hand-computed split frames and no hand-built chrome DOM; exercises actual eg-desk-surface.uc.js + EGDeskCardChromeLayer.sys.mjs).
  const modUrls = {
    cameraFocus: bundleResourceDataUrl('overlay/resources/EGDeskCameraFocus.sys.mjs'),
    focusStage: bundleResourceDataUrl('overlay/resources/EGDeskFocusStage.sys.mjs'),
    surfaceState: bundleResourceDataUrl('overlay/resources/EGDeskSurfaceState.sys.mjs'),
    chromeLayer: bundleResourceDataUrl('overlay/resources/EGDeskCardChromeLayer.sys.mjs'),
  };
  const realSurfaceSnippet = [
    extractFunction(surfaceJs, 'cardChromeLayerOn'),
    extractFunction(surfaceJs, 'cameraFocusZoomOn'),
    extractFunction(surfaceJs, 'isCardFullscreen'),
    extractFunction(surfaceJs, 'getCardRect'),
    extractFunction(surfaceJs, 'applyCardRect'),
    extractFunction(surfaceJs, 'focusReducedMotionNow'),
    extractFunction(surfaceJs, 'ensureFocusStageAnimator'),
    extractFunction(surfaceJs, 'focusStageSyncFrame'),
    extractFunction(surfaceJs, 'focusStageCleanup'),
    extractFunction(surfaceJs, 'focusStageAnimateExit'),
    extractFunction(surfaceJs, 'syncCardFullscreenLayout'),
    extractFunction(surfaceJs, 'enterCardFullscreen'),
    extractFunction(surfaceJs, 'enterCardFocusView'),
    extractFunction(surfaceJs, 'exitFocusSplit'),
    extractFunction(surfaceJs, 'safeViewportRect'),
  ].join('\n');

  const realResult = [];
  for (const vp of viewports) {
    await gecko.setViewport(vp.width, vp.height);
    const row = await gecko.eval(`(async () => {
      const vp = ${JSON.stringify(vp)};
      const modUrls = ${JSON.stringify(modUrls)};
      const [CameraFocus, FocusStage, SurfaceState, CardChromeLayer] = await Promise.all([
        import(modUrls.cameraFocus),
        import(modUrls.focusStage),
        import(modUrls.surfaceState),
        import(modUrls.chromeLayer),
      ]);

      document.body.innerHTML = '';
      document.documentElement.className = 'egd-design-virtual';
      document.documentElement.dataset.egdMotion = 'reduce';
      document.documentElement.removeAttribute('data-egd-card-chrome-layer');

      const viewport = document.createElement('div');
      viewport.id = 'egd-canvas-viewport';
      viewport.style.cssText = 'position:fixed; left:0; top:0; width:' + vp.width + 'px; height:' + vp.height + 'px; overflow:hidden;';
      const layer = document.createElement('div');
      layer.id = 'egd-canvas-layer';
      layer.style.cssText = 'position:absolute; left:0; top:0; width:0; height:0; transform-origin:0 0; transform:translate(40px, 30px) scale(0.75);';
      viewport.appendChild(layer);
      document.body.appendChild(viewport);

      const realClicks = [];
      const mountCard = (id, kindCls, rect, title) => {
        const card = document.createElement('section');
        card.id = id;
        card.className = 'egd-canvas-card egd-desk-window ' + kindCls;
        card.style.cssText = 'position:absolute; left:' + rect.x + 'px; top:' + rect.y + 'px; width:' + rect.width + 'px; height:' + rect.height + 'px; z-index:' + rect.zIndex + ';';
        const headerCls = kindCls.includes('chat') ? 'egd-chat-card-header' : 'egd-card-header';
        const titleCls = kindCls.includes('chat') ? 'egd-chat-card-title' : 'egd-memo-title';
        card.innerHTML =
          '<div class="' + headerCls + '">' +
            '<button type="button" class="egd-card-dot egd-card-dot-max" aria-label="카드 최대화"></button>' +
            '<button type="button" class="egd-desk-window-pin-side" aria-label="사이드에 고정"></button>' +
            '<button type="button" class="egd-card-dot egd-card-dot-min" aria-label="카드 접기"></button>' +
            '<button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button>' +
            '<span class="' + titleCls + '">' + title + '</span>' +
          '</div>';
        for (const [sel, act] of [
          ['.egd-card-dot-max', 'maximize'],
          ['.egd-desk-window-pin-side', 'pin'],
          ['.egd-card-dot-min', 'minimize'],
          ['.egd-card-dot-close', 'close'],
        ]) {
          card.querySelector(sel).addEventListener('click', () => realClicks.push(id + ':' + act));
        }
        layer.appendChild(card);
        return card;
      };

      const primary = mountCard('split-real-primary', 'egd-chat-card', { x: 800, y: 54, width: 472, height: 580, zIndex: 40020 }, 'Primary');
      const secondary = mountCard('split-real-secondary', 'egd-browser-card', { x: 84, y: 54, width: 680, height: 580, zIndex: 40010 }, 'Secondary');

      const state = {
        pan: { x: 40, y: 30 },
        panTarget: { x: 40, y: 30 },
        zoom: 0.75,
        zoomTarget: 0.75,
        surface: { initialBrowserFocus: false, browserCardId: null },
        cardFullscreen: null,
        cardFocusIntent: null,
        activeEntityId: null,
        cardChromeLayer: null,
        setCanvasViewportTarget(next) {
          if (next?.pan) {
            state.pan = { x: next.pan.x, y: next.pan.y };
            state.panTarget = { x: next.pan.x, y: next.pan.y };
          }
          if (Number.isFinite(next?.zoom)) {
            state.zoom = next.zoom;
            state.zoomTarget = next.zoom;
          }
          layer.style.transform = 'translate(' + state.pan.x + 'px, ' + state.pan.y + 'px) scale(' + state.zoom + ')';
          state.cardChromeLayer?.syncCameraNow?.();
        },
      };

      const chromeLayer = CardChromeLayer.createCardChromeLayerController({
        window,
        document,
        viewport,
        layer,
        state,
        getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
        isLookOn: () => CardChromeLayer.isCardChromeLookOn(document),
        initialEnabled: true,
      });
      state.cardChromeLayer = chromeLayer;
      chromeLayer.syncNow();

      const buildSurface = new Function(
        'window', 'document', 'state', 'SurfaceState', 'FocusStage', 'CameraFocus',
        'designVirtualWatch', 'ZOOM_MAX', 'parsePxNumber', 'setActiveEntity', 'setHudPresentationHidden',
        'closeDeskMinimap', 'syncViewportAgendaRail', 'syncSideDockTriggers', 'sideDockInstance',
        'syncAllBrowserCardWheelLocks',
        \`
          let cardZ = 40100;
          let focusStageAnimator = null;
          let cameraFocusZoomCapEnabled = true;
          ${realSurfaceSnippet.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}
          return { cardChromeLayerOn, cameraFocusZoomOn, enterCardFocusView, syncCardFullscreenLayout, focusStageSyncFrame, exitFocusSplit, getCardRect };
        \`
      );
      const surfaceApi = buildSurface(
        window, document, state, SurfaceState, FocusStage, CameraFocus,
        { isOn: () => document.documentElement.classList.contains('egd-design-virtual') },
        4, (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
        c => { state.activeEntityId = c?.id || null; }, () => {},
        () => {}, () => {}, () => {}, null, () => {},
      );

      // Drive 2-pane Focus Split through real eg-desk-surface.uc.js functions!
      const origPrimaryRect = { ...surfaceApi.getCardRect(primary) };
      const origSecondaryRect = { ...surfaceApi.getCardRect(secondary) };
      const cameraFocusEnabled = surfaceApi.cameraFocusZoomOn();
      surfaceApi.enterCardFocusView(primary);
      state.cardFullscreen.split = {
        cardId: secondary.id,
        rect: origSecondaryRect,
        _savedMaxWidth: '',
        _savedMaxHeight: '',
        ratio: 0.5,
        activePane: 'primary',
      };
      surfaceApi.syncCardFullscreenLayout({ reframe: true });
      chromeLayer.syncNow();

      const dividerRect = state.cardFullscreen.split._lastDividerRect;
      const divider = document.createElement('div');
      divider.id = 'egd-focus-split-divider';
      divider.style.cssText = 'left:' + dividerRect.left + 'px; top:' + dividerRect.top + 'px; width:' + dividerRect.width + 'px; height:' + dividerRect.height + 'px;';
      document.body.appendChild(divider);

      const inspectRealPane = (card) => {
        const item = chromeLayer.getItemForCard(card.id);
        const cardRect = card.getBoundingClientRect();
        const bar = item.querySelector('.egd-card-chrome-bar');
        const barRect = bar.getBoundingClientRect();
        const overlapY = Math.max(0, Math.min(barRect.bottom, cardRect.bottom) - Math.max(barRect.top, cardRect.top));
        const buttonHits = {};
        for (const action of ['maximize', 'pin', 'minimize', 'close']) {
          const btn = bar.querySelector('[data-chrome-action="' + action + '"]');
          const br = btn.getBoundingClientRect();
          const cx = Math.round(br.left + br.width / 2);
          const cy = Math.round(br.top + br.height / 2);
          const hit = document.elementFromPoint(cx, cy);
          const hitsSelf = Boolean(hit && (hit === btn || btn.contains(hit)));
          if (hitsSelf) hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
          buttonHits[action] = { top: br.top, bottom: br.bottom, cx, cy, hidden: btn.hidden, hitsSelf };
        }
        return {
          cardTop: cardRect.top,
          cardBottom: cardRect.bottom,
          barTop: barRect.top,
          barBottom: barRect.bottom,
          barHeight: barRect.height,
          overlapY,
          buttonHits,
        };
      };

      const p1 = inspectRealPane(primary);
      const p2 = inspectRealPane(secondary);
      const hasSplitClass = document.documentElement.classList.contains('egd-card-focus-split');
      const chromeLayerEnabled = surfaceApi.cardChromeLayerOn();

      surfaceApi.exitFocusSplit({ reframe: true, restoreRect: true });
      const restoredPrimaryHeight = primary.style.height;
      const restoredSecondaryHeight = secondary.style.height;
      const splitClassAfterExit = document.documentElement.classList.contains('egd-card-focus-split');

      chromeLayer.destroy();
      return {
        vp,
        chromeLayerEnabled,
        cameraFocusEnabled,
        hasSplitClass,
        splitClassAfterExit,
        dividerRect,
        primary: p1,
        secondary: p2,
        realClicks,
        restoredPrimaryHeight,
        restoredSecondaryHeight,
        origPrimaryHeight: origPrimaryRect.height,
        origSecondaryHeight: origSecondaryRect.height,
      };
    })()`);
    realResult.push(row);
  }

  for (const row of realResult) {
    const label = `${row.vp.width}x${row.vp.height} [real surface+CardChromeLayer]`;
    assert.equal(row.chromeLayerEnabled, true, `${label}: real cardChromeLayerOn() is true`);
    assert.equal(row.cameraFocusEnabled, true, `${label}: real cameraFocusZoomOn() is true with virtual look`);
    assert.equal(row.hasSplitClass, true, `${label}: real focusStageSyncFrame applied egd-card-focus-split`);
    assert.equal(row.splitClassAfterExit, false, `${label}: real exitFocusSplit cleared egd-card-focus-split`);
    assert.equal(row.dividerRect.top, 32, `${label}: real dividerRect.top === 32`);
    assert.equal(row.dividerRect.height, row.vp.height - 32, `${label}: real dividerRect.height === ${row.vp.height - 32}`);
    for (const [side, pane] of [['primary', row.primary], ['secondary', row.secondary]]) {
      assert.ok(pane.barTop >= -0.5 && pane.barTop <= 0.5, `${label} ${side}: real barTop (${pane.barTop}) sits inside viewport at 0`);
      assert.ok(Math.abs(pane.barHeight - 32) <= 0.5, `${label} ${side}: real barHeight (${pane.barHeight}) === 32`);
      assert.ok(Math.abs(pane.cardTop - 32) <= 0.5, `${label} ${side}: real cardTop (${pane.cardTop}) === 32`);
      assert.ok(Math.abs(pane.cardBottom - row.vp.height) <= 0.5, `${label} ${side}: real cardBottom (${pane.cardBottom}) === ${row.vp.height}`);
      assert.equal(pane.overlapY, 0, `${label} ${side}: zero overlap between real chrome bar and card body`);
      for (const action of ['maximize', 'pin', 'minimize', 'close']) {
        assert.equal(pane.buttonHits[action].hidden, false, `${label} ${side} ${action}: real button visible`);
        assert.equal(pane.buttonHits[action].hitsSelf, true, `${label} ${side} ${action}: elementFromPoint hits real CardChromeLayer button`);
      }
    }
    assert.deepEqual(row.realClicks, [
      'split-real-primary:maximize',
      'split-real-primary:pin',
      'split-real-primary:minimize',
      'split-real-primary:close',
      'split-real-secondary:maximize',
      'split-real-secondary:pin',
      'split-real-secondary:minimize',
      'split-real-secondary:close',
    ], `${label}: all 8 real CardChromeLayer buttons forwarded clicks to legacy controls via elementFromPoint`);
    assert.equal(row.restoredPrimaryHeight, row.origPrimaryHeight, `${label}: exitFocusSplit restored primary height`);
    assert.equal(row.restoredSecondaryHeight, row.origSecondaryHeight, `${label}: exitFocusSplit restored secondary height`);
  }
});

// ---- 6. Lane PILLSAFE (임시 이름): Focus View bottom pill clearance (6 card sizes + 2-pane split + negative controls) ----

test('PILLSAFE 1. pure math: bottomClearance keeps card bottom strictly above the focus pill across all 6 card sizes while preserving zoom cap 2 and large-card shrink, with negative control', () => {
  const safe = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  const barH = CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX;
  const gap = CameraFocus.CAMERA_FOCUS_CHROME_TOP_GAP_PX;
  const pillTop = 666; // #egd-focus-capsule (bottom: 14px, height: 40px) at 1280x720
  const pillClearance = (720 - pillTop) + gap; // 58px (matches FocusStage.computeFocusPopoverClamp().bottomPx)
  assert.equal(pillClearance, FocusStage.computeFocusPopoverClamp(1280, 720).bottomPx);

  // applyChromeBarTopClearance handles top + bottom, bottom-only, zero/invalid, and clamping cleanly
  const both = CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: barH, bottomClearance: pillClearance });
  assert.deepEqual(both, { left: 0, top: 36, width: 1280, height: 626, right: 1280, bottom: 662 });
  const bottomOnly = CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: 0, bottomClearance: pillClearance });
  assert.deepEqual(bottomOnly, { left: 0, top: 0, width: 1280, height: 662, right: 1280, bottom: 662 });
  const unchanged = CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: 0, bottomClearance: -10 });
  assert.deepEqual(unchanged, safe);
  const clamped = CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: barH, bottomClearance: 2000 });
  assert.equal(clamped.height, 1, 'excessive bottomClearance clamps height to at least 1px');

  const sizes = [
    { key: 'tiny', width: 240, height: 160, expectOverlapWithout: false },
    { key: 'small', width: 320, height: 420, expectOverlapWithout: true },
    { key: 'chat', width: 472, height: 540, expectOverlapWithout: true },
    { key: 'mid', width: 720, height: 560, expectOverlapWithout: true },
    { key: 'wide', width: 960, height: 640, expectOverlapWithout: true },
    { key: 'large', width: 1760, height: 900, expectOverlapWithout: true },
  ];

  for (const s of sizes) {
    const world = { x: 84, y: 54, width: s.width, height: s.height };

    // Positive: with bottomClearance, card bottom stays <= pillTop - gap (zero overlap) and chrome bar stays >= gap
    const pose = CameraFocus.computeCameraFocusPose(world, safe, 4, {
      chromeBarHeight: barH,
      bottomClearance: pillClearance,
    });
    const cardTop = world.y * pose.zoom + pose.pan.y;
    const cardBottom = (world.y + world.height) * pose.zoom + pose.pan.y;
    assert.ok(cardTop - barH >= gap - 1e-9, `${s.key}: chrome bar top (${cardTop - barH}) >= ${gap}`);
    assert.ok(cardBottom <= pillTop - gap + 1e-9, `${s.key}: card bottom (${cardBottom}) clears pill top (${pillTop}) by at least ${gap}px`);
    if (s.key === 'tiny') {
      assert.equal(pose.zoom, CameraFocus.CAMERA_FOCUS_ZOOM_CAP, 'tiny card preserves CAMERA_FOCUS_ZOOM_CAP = 2');
    }
    if (s.key === 'large') {
      assert.ok(pose.zoom < 1, `large card still shrinks below 1x (${pose.zoom})`);
    }

    // Negative control: without bottomClearance, every non-tiny card reaches past pillTop (666)
    const poseNoPill = CameraFocus.computeCameraFocusPose(world, safe, 4, { chromeBarHeight: barH });
    const cardBottomNoPill = (world.y + world.height) * poseNoPill.zoom + poseNoPill.pan.y;
    if (s.expectOverlapWithout) {
      assert.ok(cardBottomNoPill > pillTop + 1, `${s.key} negative control: without bottomClearance card bottom (${cardBottomNoPill}) overlaps pill top (${pillTop})`);
    } else {
      assert.ok(cardBottomNoPill < pillTop, `${s.key}: tiny card under cap 2 already clears pill`);
    }
  }
});

test('PILLSAFE 2. runtime: focusStageSyncFrame reads #egd-focus-capsule rect for single Focus (6 sizes) and 2-pane Split, while keeping Maximize, flag-off 1x, and absent-pill paths unaffected', () => {
  const pillRect = { left: 440.5, top: 666, right: 839.5, bottom: 706, width: 399, height: 40 };
  const barH = CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX;
  const gap = CameraFocus.CAMERA_FOCUS_CHROME_TOP_GAP_PX;
  const sizes = [
    { key: 'tiny', width: 240, height: 160 },
    { key: 'small', width: 320, height: 420 },
    { key: 'chat', width: 472, height: 540 },
    { key: 'mid', width: 720, height: 560 },
    { key: 'wide', width: 960, height: 640 },
    { key: 'large', width: 1760, height: 900 },
  ];

  // 1. Single-card Focus View across all 6 card sizes with real-shaped #egd-focus-capsule (initially hidden before enter)
  for (const s of sizes) {
    const h = createCameraFocusRuntimeHarness({
      reducedMotion: true,
      chromeLayerOn: true,
      chatRect: { x: 84, y: 54, width: s.width, height: s.height, zIndex: 40020 },
      focusCapsuleRect: pillRect,
    });
    const orig = { ...h.chatCard.rawStyle };
    h.chatCard.writes.length = 0;
    h.api.enterCardFocusView(h.chatCard);

    const cardTop = 54 * h.state.zoom + h.state.pan.y;
    const cardBottom = (54 + s.height) * h.state.zoom + h.state.pan.y;
    assert.ok(cardTop - barH >= gap - 1e-9, `${s.key}: chrome bar top stays inside viewport`);
    assert.ok(cardBottom <= pillRect.top - gap + 1e-9, `${s.key}: card bottom (${cardBottom.toFixed(2)}) sits above capsule top (${pillRect.top})`);
    if (s.key === 'tiny') assert.equal(h.state.zoom, CameraFocus.CAMERA_FOCUS_ZOOM_CAP, 'tiny keeps zoom cap 2');
    if (s.key === 'large') assert.ok(h.state.zoom < 1, 'large keeps shrink below 1x');
    assert.deepEqual(h.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop)), [], `${s.key}: card geometry untouched`);
    assert.equal(h.chatCard.style.width, orig.width);
  }

  // 2. 2-pane Focus Split with #egd-focus-capsule clears BOTH top chrome bar (32px) and bottom pill (58px)
  const splitH = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    chromeLayerOn: true,
    focusCapsuleRect: pillRect,
  });
  const origChat = { ...splitH.chatCard.rawStyle };
  const origFile = { ...splitH.fileCard.rawStyle };
  splitH.api.enterCardFocusView(splitH.chatCard);
  const singleZoom = splitH.state.zoom;
  const singlePan = { ...splitH.state.pan };
  splitH.state.cardFullscreen.split = {
    cardId: splitH.fileCard.id,
    rect: { ...origFile },
    _savedMaxWidth: '',
    _savedMaxHeight: '',
    ratio: 0.5,
    activePane: 'primary',
  };
  const splitAttrs = new Map();
  splitH.rootEl.setAttribute = (name, value) => splitAttrs.set(name, String(value));
  splitH.api.syncCardFullscreenLayout({ reframe: true });
  const expectedSplitH = 720 - barH - ((720 - pillRect.top) + gap); // 630px
  assert.equal(expectedSplitH, 630);
  assert.equal(Number.parseFloat(splitH.chatCard.style.height), expectedSplitH, 'split primary height clears top bar and bottom pill');
  assert.equal(Number.parseFloat(splitH.fileCard.style.height), expectedSplitH, 'split secondary height clears top bar and bottom pill');
  const splitPrimaryBottom = Number.parseFloat(splitH.chatCard.style.top) + splitH.state.pan.y + expectedSplitH;
  assert.equal(splitPrimaryBottom, pillRect.top - gap, 'split primary bottom sits strictly above capsule');
  assert.equal(splitH.state.cardFullscreen.split._lastDividerRect.height, expectedSplitH, 'split divider matches cleared pane height');
  assert.equal(splitAttrs.get('data-egd-focus-pill-cleared'), '1', 'a shortened pane tells the sheet its body needs no second 58px');
  splitH.api.exitFocusSplit({ reframe: true, restoreRect: true });
  assert.equal(splitH.chatCard.style.height, origChat.height);
  assert.equal(splitH.fileCard.style.height, origFile.height);
  assert.ok(Math.abs(splitH.state.zoom - singleZoom) < 1e-9 && Math.abs(splitH.state.pan.y - singlePan.y) < 1e-9, 'single focus pose restored after split exit');

  // 3. Negative control: Maximize mode (capsule is NOT shown in Maximize) must NOT subtract pill clearance
  const maxWithPill = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    chromeLayerOn: true,
    chatRect: { x: 84, y: 54, width: 1760, height: 900, zIndex: 40020 },
    focusCapsuleRect: pillRect,
  });
  const maxNoPill = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    chromeLayerOn: true,
    chatRect: { x: 84, y: 54, width: 1760, height: 900, zIndex: 40020 },
  });
  maxWithPill.api.enterCardFullscreen(maxWithPill.chatCard);
  maxNoPill.api.enterCardFullscreen(maxNoPill.chatCard);
  assert.equal(maxWithPill.state.zoom, maxNoPill.state.zoom, 'Maximize ignores focus capsule clearance');
  assert.deepEqual(maxWithPill.state.pan, maxNoPill.state.pan, 'Maximize pan identical with or without capsule in DOM');

  // 4. Negative control: EGDESK_CAMERA_FOCUS_ZOOM=off (flag off, legacy 1x path) must stay identical even when #egd-focus-capsule is mounted
  const flagOffWithPill = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    cameraFocusZoom: false,
    focusCapsuleRect: pillRect,
  });
  flagOffWithPill.api.enterCardFocusView(flagOffWithPill.chatCard);
  assert.equal(flagOffWithPill.crispFocusCalls, 1);
  assert.equal(flagOffWithPill.chatCard.style.height, '720px', 'flag-off 1x Focus keeps full 720px height unchanged');
  assert.equal(flagOffWithPill.state.zoom, 1);

  const offAttrs = new Map();
  flagOffWithPill.rootEl.setAttribute = (name, value) => offAttrs.set(name, String(value));
  flagOffWithPill.state.cardFullscreen.split = { cardId: flagOffWithPill.fileCard.id, rect: { ...origFile }, _savedMaxWidth: '', _savedMaxHeight: '', ratio: 0.5, activePane: 'primary' };
  flagOffWithPill.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(offAttrs.get('data-egd-focus-pill-cleared'), '0', 'a full height 1x pane keeps the 58px inside the card body');
  assert.match(readApp('overlay/CSS/eg-desk-surface.uc.css'), /:where\(:not\(\.egd-card-focus-split\[data-egd-focus-pill-cleared="1"\]\)\) \.egd-canvas-card:not\(\.egd-browser-card\):is\([^)]*\) > :is\([^)]*\) \{\s*padding-bottom: 58px;/);

  // 5. Fallback element: #egd-focus-view-exit alone (without #egd-focus-capsule) still clears the exit button
  const exitOnly = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    chromeLayerOn: true,
    chatRect: { x: 84, y: 54, width: 1760, height: 900, zIndex: 40020 },
    focusExitRect: { left: 580, top: 676, right: 700, bottom: 706, width: 120, height: 30 },
  });
  exitOnly.api.enterCardFocusView(exitOnly.chatCard);
  const exitOnlyBottom = (54 + 900) * exitOnly.state.zoom + exitOnly.state.pan.y;
  assert.ok(exitOnlyBottom <= 676 - gap + 1e-9, `fallback #egd-focus-view-exit clears exit button (${exitOnlyBottom} <= 672)`);

  // 6. Negative control: zero-height pill rect yields zero bottom clearance
  const zeroPill = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    chromeLayerOn: true,
    chatRect: { x: 84, y: 54, width: 1760, height: 900, zIndex: 40020 },
    focusCapsuleRect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
  });
  const noPill = createCameraFocusRuntimeHarness({
    reducedMotion: true,
    chromeLayerOn: true,
    chatRect: { x: 84, y: 54, width: 1760, height: 900, zIndex: 40020 },
  });
  zeroPill.api.enterCardFocusView(zeroPill.chatCard);
  noPill.api.enterCardFocusView(noPill.chatCard);
  assert.equal(zeroPill.state.zoom, noPill.state.zoom, 'zero-height capsule adds zero bottom clearance');
});

test('PILLSAFE 3. Headless Gecko proof: large 1760x900 card bottom composer and 2-pane Split panes sit above #egd-focus-capsule with 0px overlap and clickable input, with negative control', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'pillsafe-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const barH = CameraFocus.CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX;
  const gap = CameraFocus.CAMERA_FOCUS_CHROME_TOP_GAP_PX;

  await gecko.setViewport(1280, 720);
  await gecko.exec(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual', 'egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-camera-focus-active');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
    document.body.innerHTML = '';
    const capsule = document.createElement('div');
    capsule.id = 'egd-focus-capsule';
    capsule.className = 'egd-focus-capsule';
    capsule.style.cssText = 'left:calc(0px + (100vw - 0px) / 2); right:auto; transform:translateX(-50%);';
    capsule.innerHTML =
      '<button id="egd-focus-split-toggle" class="egd-focus-split-toggle" type="button">+ 분할 보기</button>' +
      '<button id="egd-focus-switcher-btn" class="egd-focus-switcher-btn" type="button">대화</button>' +
      '<button id="egd-focus-side-dock-toggle" class="egd-focus-side-dock-toggle" type="button">사이드 패널</button>' +
      '<button id="egd-focus-view-exit" type="button">집중 보기 종료</button>';
    document.body.appendChild(capsule);
  })()`);

  const capsuleRect = await gecko.eval(`(() => {
    const r = document.getElementById('egd-focus-capsule').getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  })()`);
  assert.ok(capsuleRect.height > 0 && capsuleRect.top > 600 && capsuleRect.bottom < 720, `rendered capsule rect is valid (${JSON.stringify(capsuleRect)})`);

  const safe = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  const pillClearance = Math.ceil(safe.bottom - capsuleRect.top) + gap;
  const largeWorld = { x: 84, y: 54, width: 1760, height: 900 };
  const poseSafe = CameraFocus.computeCameraFocusPose(largeWorld, safe, 4, { chromeBarHeight: barH, bottomClearance: pillClearance });
  const poseUnsafe = CameraFocus.computeCameraFocusPose(largeWorld, safe, 4, { chromeBarHeight: barH });
  const splitSafe = CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: barH, topGap: 0, bottomClearance: pillClearance });
  const splitFrames = FocusStage.computeCrispFocusSplitFrames({ x: 84, y: 54 }, splitSafe, 0.5);

  const probe = await gecko.eval(`(() => {
    const capsule = document.getElementById('egd-focus-capsule');
    const exitBtn = document.getElementById('egd-focus-view-exit');
    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0;';
    viewport.appendChild(layer);
    document.body.insertBefore(viewport, capsule);

    const overlap = (a, b) => {
      const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return { overlapX: ox, overlapY: oy, area: ox * oy, gapY: b.top - a.bottom };
    };

    const runLarge = (pose) => {
      layer.innerHTML = '';
      layer.style.transform = 'translate(' + pose.pan.x + 'px, ' + pose.pan.y + 'px) scale(' + pose.zoom + ')';
      const card = document.createElement('div');
      card.className = 'egd-canvas-card egd-chat-card egd-card-fullscreen';
      card.style.cssText = 'position:absolute; left:84px; top:54px; width:1760px; height:900px; display:flex; flex-direction:column; justify-content:flex-end; box-sizing:border-box; padding:12px;';
      const input = document.createElement('textarea');
      input.className = 'egd-codex-input';
      input.style.cssText = 'width:100%; height:56px; box-sizing:border-box;';
      card.appendChild(input);
      layer.appendChild(card);

      const cr = card.getBoundingClientRect();
      const ir = input.getBoundingClientRect();
      const pr = capsule.getBoundingClientRect();
      const er = exitBtn.getBoundingClientRect();
      const hitInput = document.elementFromPoint(Math.round(ir.left + ir.width / 2), Math.round(ir.top + ir.height / 2));
      const hitExit = document.elementFromPoint(Math.round(er.left + er.width / 2), Math.round(er.top + er.height / 2));
      return {
        cardBottom: cr.bottom,
        capsuleTop: pr.top,
        cardOverlap: overlap(cr, pr),
        inputOverlap: overlap(ir, pr),
        inputClickable: hitInput === input,
        exitClickable: hitExit === exitBtn || exitBtn.contains(hitExit),
      };
    };

    const safeLarge = runLarge(${JSON.stringify(poseSafe)});
    const unsafeLarge = runLarge(${JSON.stringify(poseUnsafe)});

    // 2-pane split check (using real production split root & card classes)
    const sf = ${JSON.stringify(splitFrames)};
    document.documentElement.classList.remove('egd-camera-focus-active');
    document.documentElement.classList.add('egd-card-focus-stage', 'egd-card-focus-split');
    layer.innerHTML = '';
    layer.style.transform = 'translate(' + sf.camera.pan.x + 'px, ' + sf.camera.pan.y + 'px) scale(' + sf.camera.zoom + ')';
    const mountPane = (r, extraCls) => {
      const p = document.createElement('div');
      p.className = 'egd-canvas-card ' + extraCls;
      p.style.cssText = 'position:absolute; left:' + r.x + 'px; top:' + r.y + 'px; width:' + r.width + 'px; height:' + r.height + 'px; box-sizing:border-box;';
      layer.appendChild(p);
      return p.getBoundingClientRect();
    };
    const pr1 = mountPane(sf.primary, 'egd-chat-card egd-card-fullscreen egd-card-focus-framed');
    const pr2 = mountPane(sf.secondary, 'egd-browser-card egd-card-focus-split-secondary');
    const capR = capsule.getBoundingClientRect();
    return {
      safeLarge,
      unsafeLarge,
      splitPrimaryOverlap: overlap(pr1, capR),
      splitSecondaryOverlap: overlap(pr2, capR),
      splitPrimaryBottom: pr1.bottom,
      splitSecondaryBottom: pr2.bottom,
      capsuleTop: capR.top,
    };
  })()`);

  // Positive assertions: 0px overlap and clickable bottom input + exit pill
  assert.equal(probe.safeLarge.cardOverlap.area, 0, 'safe large card has 0px² overlap with #egd-focus-capsule');
  assert.equal(probe.safeLarge.inputOverlap.area, 0, 'safe large card bottom input has 0px² overlap with #egd-focus-capsule');
  assert.ok(probe.safeLarge.cardOverlap.gapY >= gap - 0.5, `safe large card clears capsule by ~${gap}px (got ${probe.safeLarge.cardOverlap.gapY})`);
  assert.equal(probe.safeLarge.inputClickable, true, 'bottom input center is clickable via elementFromPoint');
  assert.equal(probe.safeLarge.exitClickable, true, 'exit pill remains clickable via elementFromPoint');
  assert.equal(probe.splitPrimaryOverlap.area, 0, 'split primary pane has 0px² overlap with #egd-focus-capsule');
  assert.equal(probe.splitSecondaryOverlap.area, 0, 'split secondary pane has 0px² overlap with #egd-focus-capsule');
  assert.ok(probe.splitPrimaryBottom <= probe.capsuleTop - gap + 0.5, `split primary bottom (${probe.splitPrimaryBottom}) clears capsule (${probe.capsuleTop})`);
  assert.ok(probe.splitSecondaryBottom <= probe.capsuleTop - gap + 0.5, `split secondary bottom (${probe.splitSecondaryBottom}) clears capsule (${probe.capsuleTop})`);

  // Negative control: without bottomClearance, the same 1760x900 card overlaps the capsule and blocks the input!
  assert.ok(probe.unsafeLarge.cardOverlap.overlapY > 30, `negative control: unsafe large card overlaps capsule by >30px (got ${probe.unsafeLarge.cardOverlap.overlapY})`);
  assert.ok(probe.unsafeLarge.inputOverlap.area > 0, 'negative control: unsafe large card input overlaps capsule');
  assert.equal(probe.unsafeLarge.inputClickable, false, 'negative control: capsule intercepts click at center of unsafe large card input');
});

// ---- 6. Lane LOOKOFF2FIX (임시 이름): cameraFocusZoomOn requires look ON; look OFF takes 1x path with session pinning ----

test('LOOKOFF2FIX 1. look off + cameraFocusZoom flag on takes the 1x crisp focus path (both pref and env capability), look on preserves camera zoom (negative control), and session framing stays pinned across mid-session look flips', () => {
  // 1. Real DesignVirtual.watchDesignVirtual: pref false & env capability false both turn cameraFocusZoomOn() off even when cameraFocusZoom capability is on.
  for (const [label, setupWatch] of [
    ['pref false', (rootEl) => DesignVirtual.watchDesignVirtual({ prefs: { getBoolPref: () => false }, rootEl })],
    ['env capability false (EGDESK_DESIGN_VIRTUAL=off)', (rootEl) => {
      const watch = DesignVirtual.watchDesignVirtual({ prefs: undefined, rootEl });
      watch.setCapability(false);
      return watch;
    }],
  ]) {
    for (const reported of ['unreported', true]) {
      for (const mode of ['focus', 'maximized']) {
        const h = createCameraFocusRuntimeHarness({
          reducedMotion: true,
          cameraFocusZoom: reported,
          designVirtualWatch: setupWatch,
        });
        const orig = { ...h.chatCard.rawStyle };
        assert.equal(h.rootClasses.has(DesignVirtual.DESIGN_VIRTUAL_CLASS), false, `${label}: look class absent`);
        assert.equal(h.api.cameraFocusZoomOn(), false, `${label}/${reported}: cameraFocusZoomOn is false when look is off`);

        if (mode === 'focus') h.api.enterCardFocusView(h.chatCard);
        else h.api.enterCardFullscreen(h.chatCard);

        const safe = h.safeViewportRect({ margin: mode === 'focus' ? 0 : 10 });
        assert.equal(h.state.cardFullscreen._cameraFocusZoom, false, `${label}/${reported}/${mode}: session pinned to 1x`);
        assert.equal(h.crispFocusCalls, 1, `${label}/${reported}/${mode}: 1x computeCrispFocusFrame runs`);
        assert.equal(h.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), false, `${label}/${reported}/${mode}: no camera-focus class`);
        assert.equal(h.rootClasses.has(FocusStage.FOCUS_STAGE_CLASS), mode === 'focus', `${label}/${reported}/${mode}: stage class matches 1x path`);
        assert.equal(h.chatCard.classes.has(FocusStage.FOCUS_FRAMED_CLASS), mode === 'focus', `${label}/${reported}/${mode}: framed class matches 1x path`);
        assert.equal(h.state.zoom, 1, `${label}/${reported}/${mode}: zoom stays 1x`);
        assert.equal(h.chatCard.style.width, `${Math.round(safe.width)}px`, `${label}/${reported}/${mode}: card resized to safe width`);
        assert.equal(h.chatCard.style.height, `${Math.round(safe.height)}px`, `${label}/${reported}/${mode}: card resized to safe height`);

        h.api.exitCardFullscreen(h.chatCard);
        for (const key of ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight']) {
          assert.equal(h.chatCard.style[key], orig[key], `${label}/${reported}/${mode}: restores ${key} on exit`);
        }
      }
    }
  }

  // 2. Negative control: look ON (egd-design-virtual class present) + flag ON preserves camera-only zoom framing.
  for (const mode of ['focus', 'maximized']) {
    const on = createCameraFocusRuntimeHarness({
      reducedMotion: true,
      cameraFocusZoom: true,
      designVirtualWatch: (rootEl) => DesignVirtual.watchDesignVirtual({ prefs: undefined, rootEl }),
    });
    const orig = { ...on.chatCard.rawStyle };
    assert.equal(on.rootClasses.has(DesignVirtual.DESIGN_VIRTUAL_CLASS), true, 'look-on control: look class present');
    assert.equal(on.api.cameraFocusZoomOn(), true, 'look-on control: cameraFocusZoomOn is true');
    on.chatCard.writes.length = 0;

    if (mode === 'focus') on.api.enterCardFocusView(on.chatCard);
    else on.api.enterCardFullscreen(on.chatCard);

    const expectedSafe = on.safeViewportRect({ margin: mode === 'focus' ? 0 : 10 });
    const expectedPose = CameraFocus.computeCameraFocusPose({ x: 800, y: 54, width: 472, height: 580 }, expectedSafe, 4);
    assert.equal(on.state.cardFullscreen._cameraFocusZoom, true, `look-on/${mode}: camera session active`);
    assert.equal(on.crispFocusCalls, 0, `look-on/${mode}: 1x computeCrispFocusFrame NOT called`);
    assert.equal(on.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), true, `look-on/${mode}: camera-focus class set`);
    assert.ok(on.state.zoom > 1, `look-on/${mode}: camera zoomed past 1x (${on.state.zoom})`);
    assert.ok(Math.abs(on.state.zoom - expectedPose.zoom) < 1e-6, `look-on/${mode}: camera zoom matches computeCameraFocusPose (${on.state.zoom} vs ${expectedPose.zoom})`);
    assert.deepEqual(
      on.chatCard.writes.filter(w => ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight'].includes(w.prop)),
      [],
      `look-on/${mode}: card world rect stays immutable`,
    );
    assert.equal(on.chatCard.style.width, orig.width);
    on.api.exitCardFullscreen(on.chatCard);
  }

  // 3. Session pinning across mid-session look flips (no half-1x / half-camera state).
  // 3a. Session started with look ON stays camera-only when look flips OFF mid-session; next session starts at 1x.
  const pinOn = createCameraFocusRuntimeHarness({ reducedMotion: true, cameraFocusZoom: true, lookOn: true });
  const pinOnOrig = { ...pinOn.chatCard.rawStyle };
  pinOn.api.enterCardFocusView(pinOn.chatCard);
  assert.equal(pinOn.state.cardFullscreen._cameraFocusZoom, true);
  pinOn.setLookOn(false);
  assert.equal(pinOn.api.cameraFocusZoomOn(), false, 'helper reflects look-off immediately');
  pinOn.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(pinOn.state.cardFullscreen._cameraFocusZoom, true, 'running camera session stays pinned to camera-only');
  assert.equal(pinOn.crispFocusCalls, 0, 'no mid-session jump to 1x');
  assert.equal(pinOn.chatCard.style.width, pinOnOrig.width);
  pinOn.api.exitCardFullscreen(pinOn.chatCard);
  assert.equal(pinOn.chatCard.style.maxWidth, pinOnOrig.maxWidth);
  // Next session while look is still OFF picks 1x.
  pinOn.api.enterCardFocusView(pinOn.chatCard);
  assert.equal(pinOn.state.cardFullscreen._cameraFocusZoom, false, 'next session after look-off starts on 1x path');
  assert.equal(pinOn.crispFocusCalls, 1);
  assert.equal(pinOn.state.zoom, 1);
  pinOn.api.exitCardFullscreen(pinOn.chatCard);

  // 3b. Session started with look OFF stays 1x when look flips ON mid-session; next session starts on camera zoom.
  const pinOff = createCameraFocusRuntimeHarness({ reducedMotion: true, cameraFocusZoom: true, lookOn: false });
  const pinOffOrig = { ...pinOff.chatCard.rawStyle };
  pinOff.api.enterCardFocusView(pinOff.chatCard);
  assert.equal(pinOff.state.cardFullscreen._cameraFocusZoom, false);
  assert.equal(pinOff.crispFocusCalls, 1);
  pinOff.setLookOn(true);
  assert.equal(pinOff.api.cameraFocusZoomOn(), true, 'helper reflects look-on immediately');
  pinOff.api.syncCardFullscreenLayout({ reframe: true });
  assert.equal(pinOff.state.cardFullscreen._cameraFocusZoom, false, 'running 1x session stays pinned to 1x');
  assert.equal(pinOff.crispFocusCalls, 2, 'reframe stays on 1x computeCrispFocusFrame');
  assert.equal(pinOff.rootClasses.has(CameraFocus.CAMERA_FOCUS_ACTIVE_CLASS), false);
  pinOff.api.exitCardFullscreen(pinOff.chatCard);
  for (const key of ['left', 'top', 'width', 'height', 'maxWidth', 'maxHeight']) {
    assert.equal(pinOff.chatCard.style[key], pinOffOrig[key], `1x session restores ${key} even after look flipped on`);
  }
  // Next session while look is ON picks camera-only zoom.
  pinOff.api.enterCardFocusView(pinOff.chatCard);
  assert.equal(pinOff.state.cardFullscreen._cameraFocusZoom, true, 'next session after look-on starts on camera path');
  assert.equal(pinOff.crispFocusCalls, 2, 'no additional 1x calls');
  assert.ok(pinOff.state.zoom > 1.2);
  pinOff.api.exitCardFullscreen(pinOff.chatCard);
});

test('LOOKOFF2FIX 2. look off + cameraFocusZoom flag on matches the flag-off (and pre-P2) 1x trace frame by frame', t => {
  let preP2Source = null;
  try {
    preP2Source = loadPreP2Surface();
  } catch (error) {
    if (error?.code !== 'EGUARD') throw error;
  }
  for (const [name, scenario] of Object.entries(FLAG_OFF_SCENARIOS)) {
    for (const variant of [
      { reducedMotion: false, initialZoom: 0.65, initialPan: { x: 40, y: 30 } },
      { reducedMotion: true, initialZoom: 0.42, initialPan: { x: -85, y: 48 } },
    ]) {
      const flagOff = scenario(createCameraFocusRuntimeHarness({ ...variant, cameraFocusZoom: false, lookOn: false }));
      const lookOff = scenario(createCameraFocusRuntimeHarness({ ...variant, cameraFocusZoom: true, lookOn: false }));
      assert.deepEqual(lookOff, flagOff, `${name} (reducedMotion=${variant.reducedMotion}): look-off + flag-on matches look-off + flag-off 1x trace`);
      if (preP2Source) {
        const preP2 = scenario(createCameraFocusRuntimeHarness({ ...variant, source: preP2Source, lookOn: false }));
        assert.deepEqual(lookOff, preP2, `${name} (reducedMotion=${variant.reducedMotion}): look-off + flag-on matches pre-P2 1x trace`);
      }
    }
  }
  // Negative control: look-on + flag-on differs from look-off + flag-on.
  const lookOnTrace = FLAG_OFF_SCENARIOS['Focus enter, glide, Esc, glide'](createCameraFocusRuntimeHarness({ reducedMotion: false, cameraFocusZoom: true, lookOn: true }));
  const lookOffTrace = FLAG_OFF_SCENARIOS['Focus enter, glide, Esc, glide'](createCameraFocusRuntimeHarness({ reducedMotion: false, cameraFocusZoom: true, lookOn: false }));
  assert.notDeepEqual(lookOnTrace, lookOffTrace, 'look-on camera framing differs from look-off 1x framing');
});

// ---- FOCUSFRAME: first-frame stall reduction & opt-in first-frame clock flag ----

test('FOCUSFRAME: createFocusAnimator default preserves initClock contract; startOnFirstFrame opt-in anchors to first painted rAF; onTransitionState emits lifecycle phases', () => {
  const makeAnim = (startOnFirstFrame) => {
    let now = 1000;
    let nextId = 1;
    const rafs = new Map();
    const rootClasses = new Set();
    const applied = [];
    const phases = [];
    const win = {
      performance: { now: () => now },
      requestAnimationFrame: (fn) => { const id = nextId++; rafs.set(id, fn); return id; },
      cancelAnimationFrame: (id) => { rafs.delete(id); },
    };
    const doc = {
      documentElement: {
        classList: {
          add: (c) => rootClasses.add(c),
          remove: (c) => rootClasses.delete(c),
          contains: (c) => rootClasses.has(c),
        },
      },
    };
    const animator = FocusStage.createFocusAnimator({
      window: win,
      document: doc,
      prefersReducedMotion: () => false,
      startOnFirstFrame,
      onTransitionState: (phase) => phases.push({ phase, appliedLen: applied.length, hasClass: rootClasses.has(FocusStage.FOCUS_TRANSITION_CLASS) }),
      applyCamera: (cam) => applied.push(cam),
      durationMs: 220,
    });
    const tick = (ts) => {
      now = ts;
      const batch = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of batch) fn(ts);
    };
    return { animator, applied, phases, tick, rafs, rootClasses };
  };

  const from = { pan: { x: 0, y: 0 }, zoom: 0.4 };
  const to = { pan: { x: 200, y: -90 }, zoom: 1.2667 };

  // Default (startOnFirstFrame omitted / false): a 260ms stall before first rAF finishes on frame 0 (existing contract).
  const off = makeAnim(false);
  off.animator.animate(from, to);
  assert.equal(off.phases[0].phase, 'start');
  off.tick(1260);
  assert.equal(off.applied.length, 1);
  assert.equal(off.applied[0].zoom, to.zoom);
  assert.equal(off.phases.at(-1).phase, 'settle');
  assert.equal(off.phases.at(-1).appliedLen, 0, 'settle notification runs before final applyCamera so final frame restores exact vars/projections');

  // Opt-in ON: same 260ms stall before first rAF starts cleanly at t=0 (fromCamera), then glides smoothly over 220ms.
  const on = makeAnim(() => true);
  on.animator.animate(from, to);
  on.tick(1260);
  assert.equal(on.applied.length, 1);
  assert.ok(Math.abs(on.applied[0].zoom - from.zoom) < 1e-6, `first frame starts at from.zoom (${on.applied[0].zoom})`);
  assert.equal(on.phases.at(-1).phase, 'frame');
  on.tick(1370); // +110ms (t = 0.5)
  assert.equal(on.applied.length, 2);
  assert.ok(on.applied[1].zoom > from.zoom && on.applied[1].zoom < to.zoom, 'midpoint interpolates smoothly');
  on.tick(1480); // +220ms (t = 1.0)
  assert.equal(on.applied.length, 3);
  assert.equal(on.applied[2].zoom, to.zoom);
  assert.equal(on.phases.at(-1).phase, 'settle');
  assert.equal(on.phases.at(-1).hasClass, false);

  // Mid-glide cancel emits 'cancel' once; second cancel is a no-op.
  const mid = makeAnim(() => true);
  mid.animator.animate(from, to);
  mid.tick(1050);
  mid.animator.cancel();
  mid.animator.cancel();
  assert.equal(mid.phases.filter((p) => p.phase === 'cancel').length, 1);
});

test('FOCUSFRAME: safeViewportRect skips hidden chrome gBCR in focus mode; ambientChromeSyncOverlap skips gBCR in fullscreen; focusClockOnFirstFrameOn defaults off', () => {
  // 1. safeViewportRect skips gBCR on hidden focus chrome
  let gbcrCalls = 0;
  const makeBar = (r) => ({ hidden: false, classList: { contains: () => false }, getBoundingClientRect: () => { gbcrCalls += 1; return r; } });
  const bars = {
    'egd-desk-rail': makeBar({ left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 }),
    'egd-dock': makeBar({ left: 0, top: 662, right: 1280, bottom: 720, width: 1280, height: 58 }),
    'egd-preset-bag': makeBar({ left: 0, top: 52, right: 123, bottom: 662, width: 123, height: 610 }),
    'egd-hud': makeBar({ left: 960, top: 52, right: 1280, bottom: 662, width: 320, height: 610 }),
    'egd-storyline-hud': makeBar({ left: 0, top: 52, right: 1280, bottom: 92, width: 1280, height: 40 }),
    'egd-canvas-design-bar': makeBar({ left: 1200, top: 52, right: 1280, bottom: 662, width: 80, height: 610 }),
  };
  const rootClasses = new Set(['egd-card-focus-active', 'egd-design-virtual']);
  const safeFn = compileFunction(
    `${extractFunction(surfaceJs, 'safeViewportRect')}\nreturn safeViewportRect;`,
    ['window', 'document', 'sideDockReservedInsetsNow', 'designVirtualWatch'],
  )(
    { innerWidth: 1280, innerHeight: 720 },
    { documentElement: { classList: { contains: (c) => rootClasses.has(c) } }, getElementById: (id) => bars[id] || null },
    () => ({ left: 0, right: 320 }),
    { isOn: () => rootClasses.has('egd-design-virtual') }, // the surface reads the look through designVirtualWatch (design-virtual guard)
  );
  const focusSafe = safeFn({ avoidHud: false, margin: 0 });
  assert.equal(gbcrCalls, 0, 'focus mode skips all hidden chrome gBCR reads');
  assert.deepEqual(focusSafe, { left: 0, top: 0, right: 960, bottom: 720, width: 960, height: 720 });
  rootClasses.clear();
  const deskSafe = safeFn({ avoidHud: true, margin: 10 });
  assert.ok(gbcrCalls > 0, 'desk mode still reads chrome rects');
  assert.equal(deskSafe.top, 102);

  // 2. ambientChromeSyncOverlap skips gBCR when state.cardFullscreen is set
  let cardGbcrCalls = 0;
  let barGbcrCalls = 0;
  const overlapAttrs = new Map([['egd-desk-rail', 'true']]);
  const fakeCard = {
    id: 'card-chat-1',
    isConnected: true,
    classList: { contains: (c) => c === 'egd-canvas-card' },
    getBoundingClientRect: () => { cardGbcrCalls += 1; return { left: 0, top: 0, right: 400, bottom: 400 }; },
  };
  const fakeRail = {
    getBoundingClientRect: () => { barGbcrCalls += 1; return { left: 0, top: 0, right: 1280, bottom: 52 }; },
    getAttribute: (k) => (k === 'data-overlap' ? overlapAttrs.get('egd-desk-rail') || null : null),
    hasAttribute: (k) => k === 'data-overlap' && overlapAttrs.has('egd-desk-rail'),
    setAttribute: (k, v) => overlapAttrs.set('egd-desk-rail', v),
    removeAttribute: () => overlapAttrs.delete('egd-desk-rail'),
  };
  const overlapFn = compileFunction(
    `${extractFunction(surfaceJs, 'ambientChromeSyncOverlap')}\nreturn ambientChromeSyncOverlap;`,
    ['ambientDeskChromeOn', 'state', 'document', 'AMBIENT_CHROME_OVERLAP_IDS', 'AMBIENT_CHROME_OVERLAP_ATTR', 'ambientChromeRectsOverlap'],
  )(
    () => true,
    { cardFullscreen: { cardId: 'card-chat-1', mode: 'focus' }, activeEntityId: 'card-chat-1' },
    { getElementById: (id) => (id === 'card-chat-1' ? fakeCard : id === 'egd-desk-rail' ? fakeRail : null) },
    ['egd-desk-rail'],
    'data-overlap',
    () => true,
  );
  overlapFn();
  assert.equal(cardGbcrCalls, 0, 'fullscreen entry skips activeCard.getBoundingClientRect()');
  assert.equal(barGbcrCalls, 0, 'fullscreen entry skips bar.getBoundingClientRect()');
  assert.equal(overlapAttrs.has('egd-desk-rail'), false, 'stale overlap attribute is still cleared');

  // 3. focusClockOnFirstFrameOn defaults off and honors pref/env opt-in
  let prefVal = '';
  let envVal = '';
  const clockFlagFn = compileFunction(
    `const FOCUS_CLOCK_ON_FIRST_FRAME_PREF = 'egdesk.focusClockOnFirstFrame';\n${extractFunction(surfaceJs, 'focusClockOnFirstFrameOn')}\nreturn focusClockOnFirstFrameOn;`,
    ['readSurfacePref', 'servicesRef'],
  )(
    () => null,
    () => ({ prefs: { getStringPref: () => prefVal }, env: { get: () => envVal } }),
  );
  assert.equal(clockFlagFn(), false, 'default off when pref and env are unset');
  prefVal = 'on';
  assert.equal(clockFlagFn(), true, 'pref=on enables first-frame clock');
  prefVal = '';
  envVal = 'on';
  assert.equal(clockFlagFn(), true, 'env=on enables first-frame clock');
  envVal = 'off';
  assert.equal(clockFlagFn(), false, 'non-on values stay off');
});

test('FOCUSFRAME2 (R8-M2): flag OFF still promotes focused card to detail immediately on start (proxy/zoomOutControls hidden, chat maxHeight cleared, projection a11y restored), leaves other cards untouched, and handles settle/cancel paths', () => {
  const sliceBetween = (src, startMarker, endMarker) => {
    const start = src.indexOf(startMarker);
    const end = src.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `expected markers ${startMarker} .. ${endMarker}`);
    return src.slice(start, end);
  };

  const focusClockSlice = sliceBetween(
    surfaceJs,
    "  const FOCUS_CLOCK_ON_FIRST_FRAME_PREF = 'egdesk.focusClockOnFirstFrame';",
    '\n  function syncSideDockTriggers()',
  );
  const restoreOwnedSlice = sliceBetween(
    surfaceJs,
    '    const restoreOwnedAttribute = (node, name, previous, applied) => {',
    '\n    const hideOriginalAccessibility =',
  );
  const restoreA11ySlice = sliceBetween(
    surfaceJs,
    '    const restoreProjectionAccessibility = (entry, allowFocusRestore = false, preserveFocus = false) => {',
    '\n    const syncProjectionAccessibility =',
  );
  const promoteSlice = sliceBetween(
    surfaceJs,
    '    const promoteFocusedCardSemanticDetail = () => {',
    '\n    syncEntries();',
  );

  const makeEl = (tag, { id = '', attrs = {} } = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const el = {
      tagName: tag.toUpperCase(),
      id,
      isConnected: true,
      hidden: false,
      dataset: {},
      style: {},
      children: [],
      focused: false,
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => { attrMap.set(k, String(v)); },
      removeAttribute: (k) => { attrMap.delete(k); },
      hasAttribute: (k) => attrMap.has(k),
      contains(target) {
        if (target === el) return true;
        return el.children.some((c) => c === target || c.contains?.(target));
      },
      querySelector: () => el.children.find((c) => c.tagName === 'BUTTON') || null,
      focus() {
        el.focused = true;
        documentObj.activeElement = el;
      },
    };
    return el;
  };

  let now = 2000;
  let nextId = 1;
  const rafs = new Map();
  const rootClasses = new Set();
  const viewport = makeEl('div', { id: 'egd-canvas-viewport' });

  const makeCardEntry = ({ id, kind, maxHeight, proxyFocused = false }) => {
    const card = makeEl('section', { id });
    card.dataset.egdSemanticLevel = 'marker';
    card.style.maxHeight = maxHeight;
    const bodyChild = makeEl('div', { attrs: { inert: '', 'aria-hidden': 'true' } });
    const innerBtn = makeEl('button', { attrs: { tabindex: '-1' } });
    const savedZeroBtn = makeEl('button', { attrs: { tabindex: '-1' } });
    const proxy = makeEl('button');
    proxy.dataset.lod = 'marker';
    proxy.hidden = false;
    const zoomOutControls = makeEl('div');
    zoomOutControls.hidden = false;
    card.children.push(bodyChild, innerBtn, savedZeroBtn, proxy, zoomOutControls);

    let observerDisconnected = false;
    const entry = {
      card,
      kind,
      level: 'marker',
      proxy,
      zoomOutControls,
      compact: true,
      accessibilityObserver: { disconnect() { observerDisconnected = true; } },
      tabStops: new Map([[innerBtn, null], [savedZeroBtn, '0']]),
      inertChildren: new Map([[bodyChild, null]]),
      ariaChildren: new Map([[bodyChild, null]]),
      wasProxyFocused: proxyFocused,
      focusBeforeCompact: proxyFocused ? innerBtn : null,
      isObserverDisconnected: () => observerDisconnected,
      bodyChild,
      innerBtn,
      savedZeroBtn,
    };
    return { card, entry };
  };

  const chat = makeCardEntry({ id: 'card-chat-1', kind: 'chat', maxHeight: '420px', proxyFocused: true });
  const other = makeCardEntry({ id: 'card-other-1', kind: 'chat', maxHeight: '360px', proxyFocused: false });
  const file = makeCardEntry({ id: 'card-file-1', kind: 'file', maxHeight: '500px', proxyFocused: false });

  const cardsById = new Map([
    [viewport.id, viewport],
    [chat.card.id, chat.card],
    [other.card.id, other.card],
    [file.card.id, file.card],
  ]);
  const entries = new Map([
    [chat.card, chat.entry],
    [other.card, other.entry],
    [file.card, file.entry],
  ]);

  const documentObj = {
    activeElement: chat.entry.proxy,
    documentElement: {
      classList: {
        add: (c) => rootClasses.add(c),
        remove: (c) => rootClasses.delete(c),
        contains: (c) => rootClasses.has(c),
      },
    },
    getElementById: (id) => cardsById.get(id) || null,
  };
  const windowObj = {
    performance: { now: () => now },
    requestAnimationFrame: (fn) => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { rafs.delete(id); },
  };
  const tick = (ts) => {
    now = ts;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(ts);
  };

  const perfCompositeCalls = [];
  const appliedCameras = [];
  const zoomOutScaleCalls = [];
  let renderSemanticCalls = 0;
  let refreshEdgeDotsCalls = 0;

  const state = {
    zoom: 0.4,
    cardFullscreen: null,
    _focusStageTransitionInFlight: false,
    setCanvasViewportTarget(cam) {
      appliedCameras.push(cam);
      if (Number.isFinite(cam?.zoom)) state.zoom = cam.zoom;
    },
    renderSemanticProjections() { renderSemanticCalls += 1; },
    refreshCanvasEdgeDots() { refreshEdgeDotsCalls += 1; },
  };

  const compiled = compileFunction(
    `
      let focusStageAnimator = null;
      ${focusClockSlice}
      ${restoreOwnedSlice}
      ${restoreA11ySlice}
      ${promoteSlice}
      state.promoteFocusedCardSemanticDetail = promoteFocusedCardSemanticDetail;
      return { focusClockOnFirstFrameOn, ensureFocusStageAnimator, promoteFocusedCardSemanticDetail };
    `,
    [
      'window', 'document', 'viewport', 'state', 'entries', 'FocusStage',
      'focusReducedMotionNow', 'readSurfacePref', 'servicesRef',
      'perfZoomCompositeFrame', 'syncZoomOutControlScaleCss',
    ],
  )(
    windowObj,
    documentObj,
    viewport,
    state,
    entries,
    FocusStage,
    () => false,
    () => null,
    () => ({ prefs: { getStringPref: () => '' }, env: { get: () => '' } }),
    (vp, done) => perfCompositeCalls.push({ vp, done }),
    (zoom, vp) => zoomOutScaleCalls.push({ zoom, vp }),
  );

  // Flag is OFF by default.
  assert.equal(compiled.focusClockOnFirstFrameOn(), false, 'egdesk.focusClockOnFirstFrame defaults OFF');
  const animator = compiled.ensureFocusStageAnimator();

  const from = { pan: { x: 0, y: 0 }, zoom: 0.4 };
  const to = { pan: { x: 180, y: -60 }, zoom: 1.4 };

  // 1. Enter focus view on chat card with flag OFF: start phase promotes target immediately before any rAF frame.
  state.cardFullscreen = { cardId: chat.card.id, mode: 'focus' };
  animator.animate(from, to);

  assert.equal(state._focusStageTransitionInFlight, true, 'start marks transition in-flight');
  assert.equal(chat.entry.level, 'detail', 'target entry promoted to detail on start with flag OFF');
  assert.equal(chat.card.dataset.egdSemanticLevel, 'detail', 'target data-egd-semantic-level=detail immediately on start');
  assert.equal(chat.entry.proxy.dataset.lod, 'detail', 'target proxy lod=detail');
  assert.equal(chat.entry.proxy.hidden, true, 'target proxy hidden immediately on start');
  assert.equal(chat.entry.zoomOutControls.hidden, true, 'target zoomOutControls hidden immediately on start');
  assert.equal(chat.card.style.maxHeight, '', 'target chat card maxHeight cleared immediately on start');

  // Target projection accessibility restored on start.
  assert.equal(chat.entry.compact, false, 'target compact cleared');
  assert.equal(chat.entry.isObserverDisconnected(), true, 'target accessibilityObserver disconnected');
  assert.equal(chat.entry.innerBtn.getAttribute('tabindex'), null, 'target inner button tabindex restored (removed)');
  assert.equal(chat.entry.savedZeroBtn.getAttribute('tabindex'), '0', 'target previous tabindex=0 restored');
  assert.equal(chat.entry.bodyChild.getAttribute('inert'), null, 'target inert removed');
  assert.equal(chat.entry.bodyChild.getAttribute('aria-hidden'), null, 'target aria-hidden removed');
  assert.equal(chat.entry.tabStops.size, 0);
  assert.equal(chat.entry.inertChildren.size, 0);
  assert.equal(chat.entry.ariaChildren.size, 0);
  assert.equal(documentObj.activeElement, chat.entry.innerBtn, 'focus restored from proxy to focusBeforeCompact');
  assert.equal(chat.entry.wasProxyFocused, false);
  assert.equal(chat.entry.focusBeforeCompact, null);

  // Other card stays completely untouched (negative control).
  const assertOtherCardUntouched = (phaseLabel) => {
    assert.equal(other.entry.level, 'marker', `${phaseLabel}: sibling level stays marker`);
    assert.equal(other.card.dataset.egdSemanticLevel, 'marker', `${phaseLabel}: sibling data-egd-semantic-level untouched`);
    assert.equal(other.entry.proxy.dataset.lod, 'marker', `${phaseLabel}: sibling proxy lod untouched`);
    assert.equal(other.entry.proxy.hidden, false, `${phaseLabel}: sibling proxy stays visible`);
    assert.equal(other.entry.zoomOutControls.hidden, false, `${phaseLabel}: sibling zoomOutControls stays visible`);
    assert.equal(other.card.style.maxHeight, '360px', `${phaseLabel}: sibling maxHeight untouched`);
    assert.equal(other.entry.compact, true, `${phaseLabel}: sibling stays compact`);
    assert.equal(other.entry.isObserverDisconnected(), false, `${phaseLabel}: sibling observer stays connected`);
    assert.equal(other.entry.bodyChild.getAttribute('inert'), '', `${phaseLabel}: sibling inert untouched`);
    assert.equal(other.entry.bodyChild.getAttribute('aria-hidden'), 'true', `${phaseLabel}: sibling aria-hidden untouched`);
    assert.equal(other.entry.innerBtn.getAttribute('tabindex'), '-1', `${phaseLabel}: sibling suppressed tabindex untouched`);
  };
  assertOtherCardUntouched('start');

  // 2. Intermediate frame and settle path.
  tick(2090); // +90ms (< 220ms) -> frame
  assert.equal(state._focusStageTransitionInFlight, true, 'mid-transition stays in-flight');
  assert.deepEqual(perfCompositeCalls, [{ vp: viewport, done: false }], 'frame notifies perfZoomCompositeFrame(viewport, false)');
  assert.equal(renderSemanticCalls, 0, 'frame does not trigger cancel recovery');
  assertOtherCardUntouched('frame');

  tick(2240); // +240ms (>= 220ms) -> settle
  assert.equal(state._focusStageTransitionInFlight, false, 'settle clears in-flight flag');
  assert.deepEqual(perfCompositeCalls.at(-1), { vp: viewport, done: true }, 'settle finishes perfZoomCompositeFrame(viewport, true)');
  assert.equal(appliedCameras.at(-1).zoom, to.zoom, 'settle applies target camera');
  assert.equal(chat.card.dataset.egdSemanticLevel, 'detail', 'target remains detail after settle');
  assert.equal(zoomOutScaleCalls.length, 0, 'settle does not invoke cancel-only recovery hooks');
  assert.equal(refreshEdgeDotsCalls, 0);
  assertOtherCardUntouched('settle');

  // 3. Cancel path + negative control for non-chat card maxHeight preservation.
  state.cardFullscreen = { cardId: file.card.id, mode: 'focus' };
  animator.animate(from, to);
  assert.equal(state._focusStageTransitionInFlight, true);
  assert.equal(file.card.dataset.egdSemanticLevel, 'detail', 'non-chat target promoted to detail on start');
  assert.equal(file.entry.proxy.hidden, true);
  assert.equal(file.entry.zoomOutControls.hidden, true);
  assert.equal(file.entry.compact, false, 'non-chat projection a11y restored');
  assert.equal(file.card.style.maxHeight, '500px', 'negative control: non-chat card maxHeight is NOT cleared');
  assertOtherCardUntouched('second start');

  tick(2300); // +60ms -> frame
  const compCountBeforeCancel = perfCompositeCalls.length;
  animator.cancel();
  assert.equal(state._focusStageTransitionInFlight, false, 'cancel clears in-flight flag');
  assert.equal(perfCompositeCalls.length, compCountBeforeCancel + 1, 'cancel calls perfZoomCompositeFrame once');
  assert.deepEqual(perfCompositeCalls.at(-1), { vp: viewport, done: true }, 'cancel finalizes perfZoomCompositeFrame(viewport, true)');
  assert.equal(renderSemanticCalls, 1, 'cancel runs renderSemanticProjections once');
  assert.equal(zoomOutScaleCalls.length, 1, 'cancel runs syncZoomOutControlScaleCss once');
  assert.equal(zoomOutScaleCalls[0].vp, viewport);
  assert.equal(refreshEdgeDotsCalls, 1, 'cancel runs refreshCanvasEdgeDots once');
  assertOtherCardUntouched('cancel');

  // Negative control: second cancel while idle is a complete no-op (wasMoving=false).
  animator.cancel();
  assert.equal(perfCompositeCalls.length, compCountBeforeCancel + 1);
  assert.equal(renderSemanticCalls, 1);
  assert.equal(zoomOutScaleCalls.length, 1);
  assert.equal(refreshEdgeDotsCalls, 1);

  // Negative control: promoteFocusedCardSemanticDetail with no cardFullscreen or disconnected target leaves sibling untouched.
  state.cardFullscreen = null;
  compiled.promoteFocusedCardSemanticDetail();
  assertOtherCardUntouched('no-fullscreen');

  other.card.isConnected = false;
  state.cardFullscreen = { cardId: other.card.id, mode: 'focus' };
  compiled.promoteFocusedCardSemanticDetail();
  assertOtherCardUntouched('disconnected-target');
});

test('CHROMESMALL (R8-L4): cameraFocusZoomOn exposes virtualWatch dependency, preserves exact runtime parity, and fails fast when a harness omits designVirtualWatch', () => {
  const fnSrc = extractFunction(surfaceJs, 'cameraFocusZoomOn');
  assert.match(fnSrc, /function cameraFocusZoomOn\(\s*virtualWatch\s*=\s*designVirtualWatch\s*\)/, 'signature explicitly exposes virtualWatch = designVirtualWatch');

  // 1. Before/after equivalence across full valid runtime matrix (default closure & explicit injection)
  const legacyCameraFocusZoomOn = (capEnabled, watch) => (
    capEnabled !== false && watch?.isOn?.() === true
  );
  const watches = [
    ['null (boot fallback)', null],
    ['look off', { isOn: () => false }],
    ['look on', { isOn: () => true }],
    ['empty object', {}],
  ];
  for (const capEnabled of [true, false]) {
    for (const [label, watch] of watches) {
      const expected = legacyCameraFocusZoomOn(capEnabled, watch);

      // 1a) Via closure binding (production path)
      const viaClosure = compileFunction(
        `let cameraFocusZoomCapEnabled = ${capEnabled};\n${fnSrc}\nreturn cameraFocusZoomOn;`,
        ['designVirtualWatch'],
      )(watch);
      assert.equal(viaClosure(), expected, `closure parity (cap=${capEnabled}, ${label})`);

      // 1b) Via explicit argument injection (works even without designVirtualWatch in scope)
      const viaArg = compileFunction(
        `let cameraFocusZoomCapEnabled = ${capEnabled};\n${fnSrc}\nreturn cameraFocusZoomOn;`,
        [],
      )();
      assert.equal(viaArg(watch), expected, `explicit arg parity (cap=${capEnabled}, ${label})`);
    }
  }

  // 2. Missing designVirtualWatch binding in scope fails immediately with ReferenceError (not silent false/1x)
  for (const capEnabled of [true, false]) {
    const missingBindingFn = compileFunction(
      `let cameraFocusZoomCapEnabled = ${capEnabled};\n${fnSrc}\nreturn cameraFocusZoomOn;`,
      [],
    )();
    assert.throws(
      () => missingBindingFn(),
      (err) => err instanceof ReferenceError && /designVirtualWatch/.test(err.message),
      `missing designVirtualWatch throws ReferenceError immediately (cap=${capEnabled})`,
    );
  }

  // 3. Declared-but-undefined designVirtualWatch (e.g. forgotten compileFunction arg) fails immediately with TypeError
  const undefinedBindingFn = compileFunction(
    `let cameraFocusZoomCapEnabled = true;\n${fnSrc}\nreturn cameraFocusZoomOn;`,
    ['designVirtualWatch'],
  )(undefined);
  assert.throws(
    () => undefinedBindingFn(),
    (err) => err instanceof TypeError && /virtualWatch|designVirtualWatch/.test(err.message),
    'undefined designVirtualWatch throws TypeError immediately',
  );

  // 4. End-to-end harness omission check: focusStageSyncFrame calling extracted cameraFocusZoomOn without designVirtualWatch fails fast instead of silently taking 1x
  const brokenHarness = compileFunction(
    `
      let cameraFocusZoomCapEnabled = true;
      const state = { surface: { initialBrowserFocus: false } };
      ${fnSrc}
      ${extractFunction(surfaceJs, 'focusStageSyncFrame')}
      return focusStageSyncFrame;
    `,
    ['FocusStage', 'CameraFocus', 'document', 'exitFocusSplit', 'parsePxNumber'],
  )(
    FocusStage,
    CameraFocus,
    { getElementById: () => null },
    () => {},
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
  );
  assert.throws(
    () => brokenHarness(
      { id: 'c1', style: { maxWidth: '', maxHeight: '' } },
      { mode: 'focus', rect: { left: '100px', top: '100px' }, _focusStageApplied: false },
      { left: 0, top: 0, width: 1280, height: 720 },
    ),
    (err) => err instanceof ReferenceError && /designVirtualWatch/.test(err.message),
    'harness extracting focusStageSyncFrame + cameraFocusZoomOn without designVirtualWatch fails fast',
  );
});
