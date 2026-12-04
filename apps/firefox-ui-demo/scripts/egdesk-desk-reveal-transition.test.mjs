// W1 (flag EGDESK_DESK_REVEAL_TRANSITION, capability deskRevealTransition, default off):
// Unit tests, runtime transition tests (1:1 zoom-out, interruptible reverse, 88% settle +
// 150ms chrome fade, Esc/Cmd- 280ms decelerating zoom, prefers-reduced-motion static outline),
// rules compliance (BRIDGE_COMPOSITION, V9 hook scope, designVirtualWatch, single copy constant,
// no backdrop-filter/color literals), and git-show off-path byte-identity proof vs B (b2bbae7d).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'b2bbae7df33b5e76f3915058603c75385e15733c';
const CANDIDATE_COMMIT = 'c49f2199bbaf6999e5f23dd45c5fe4da1c2ce862';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

// ---- A. Pure module unit tests ----

test('deskRevealEnabled is true only for explicit capabilities.deskRevealTransition === true', () => {
  assert.equal(DeskReveal.deskRevealEnabled(null), false);
  assert.equal(DeskReveal.deskRevealEnabled({}), false);
  assert.equal(DeskReveal.deskRevealEnabled({ capabilities: {} }), false);
  assert.equal(DeskReveal.deskRevealEnabled({ capabilities: { deskRevealTransition: false } }), false);
  assert.equal(DeskReveal.deskRevealEnabled({ capabilities: { deskRevealTransition: 'on' } }), false);
  assert.equal(DeskReveal.deskRevealEnabled({ capabilities: { deskRevealTransition: true } }), true);
});

test('applyDeskRevealClass never mutates an untouched root when off', () => {
  let adds = 0, removes = 0;
  const classes = new Set();
  const root = {
    classList: {
      add: c => { adds++; classes.add(c); },
      remove: c => { removes++; classes.delete(c); },
      contains: c => classes.has(c),
    },
  };
  assert.equal(DeskReveal.applyDeskRevealClass(root, false), false);
  assert.equal(adds, 0);
  assert.equal(removes, 0);
  assert.equal(DeskReveal.applyDeskRevealClass(root, true), true);
  assert.equal(adds, 1);
  assert.ok(classes.has(DeskReveal.DESK_REVEAL_CLASS));
  assert.equal(DeskReveal.applyDeskRevealClass(root, false), false);
  assert.equal(removes, 1);
  assert.equal(classes.has(DeskReveal.DESK_REVEAL_CLASS), false);
});

test('easeOutDecel is strictly monotonic decelerating with zero overshoot or bounce', () => {
  assert.equal(DeskReveal.easeOutDecel(-1), 0);
  assert.equal(DeskReveal.easeOutDecel(0), 0);
  assert.equal(DeskReveal.easeOutDecel(1), 1);
  assert.equal(DeskReveal.easeOutDecel(2), 1);
  let prev = 0;
  for (let i = 1; i <= 20; i++) {
    const u = DeskReveal.easeOutDecel(i / 20);
    assert.ok(u > prev, `monotonic at step ${i}`);
    assert.ok(u <= 1, `no overshoot at step ${i}`);
    prev = u;
  }
  assert.ok(DeskReveal.easeOutDecel(0.5) > 0.7, 'decelerates smoothly after fast start');
});

test('revealProgress and surroundOpacity derive 1:1 from focus scale down to 88%', () => {
  assert.equal(DeskReveal.revealProgress(1.0, 1.0), 0);
  assert.equal(DeskReveal.revealProgress(1.2, 1.0), 0);
  assert.ok(Math.abs(DeskReveal.revealProgress(0.94, 1.0) - 0.5) < 1e-9);
  assert.equal(DeskReveal.revealProgress(0.88, 1.0), 1);
  assert.equal(DeskReveal.revealProgress(0.60, 1.0), 1);
  assert.ok(Math.abs(DeskReveal.revealProgress(1.41, 1.5) - 0.5) < 1e-9, 'works for non-1.0 focusZoom');
  assert.equal(DeskReveal.revealProgress(0, 1), 0);
  assert.equal(DeskReveal.revealProgress(1, 0), 0);
  assert.equal(DeskReveal.surroundOpacity(0), 0);
  assert.ok(DeskReveal.surroundOpacity(0.175) > 0.49 && DeskReveal.surroundOpacity(0.175) < 0.51);
  assert.equal(DeskReveal.surroundOpacity(0.35), 1);
  assert.equal(DeskReveal.surroundOpacity(1), 1);
});

test('revealStyleVars derives token variables for both virtual and classic looks', () => {
  const virtualMid = DeskReveal.revealStyleVars(0.5, { designOn: true });
  assert.equal(virtualMid['--egd-reveal-progress'], '0.5000');
  assert.equal(virtualMid['--egd-reveal-surround'], '1.0000');
  assert.equal(virtualMid['--egd-reveal-edge-pct'], '50%');
  assert.equal(virtualMid['--egd-reveal-shadow-pct'], '12%');
  assert.equal(virtualMid['--egd-reveal-radius'], '18px');
  assert.equal(virtualMid['--egd-reveal-header-radius'], '17px');
  const classicZero = DeskReveal.revealStyleVars(0, { designOn: false });
  assert.equal(classicZero['--egd-reveal-progress'], '0.0000');
  assert.equal(classicZero['--egd-reveal-surround'], '0.0000');
  assert.equal(classicZero['--egd-reveal-radius'], '9px');
  assert.equal(classicZero['--egd-reveal-header-radius'], '8px');
});

test('interpolateRevealCamera moves card corners along a straight line with zero overshoot', () => {
  const from = { pan: { x: 0, y: 0 }, zoom: 1.0 };
  const to = { pan: { x: 160, y: 80 }, zoom: 0.78 };
  assert.deepEqual(DeskReveal.interpolateRevealCamera(from, to, 0), from);
  const end = DeskReveal.interpolateRevealCamera(from, to, 1);
  assert.ok(Math.abs(end.zoom - to.zoom) < 1e-9);
  assert.ok(Math.abs(end.pan.x - to.pan.x) < 1e-9);
  assert.ok(Math.abs(end.pan.y - to.pan.y) < 1e-9);
  const mid = DeskReveal.interpolateRevealCamera(from, to, 0.5);
  assert.ok(mid.zoom < from.zoom && mid.zoom > to.zoom);
  // Straight-line screen-space check for world corner (1280, 776)
  const sx = c => 1280 * c.zoom + c.pan.x;
  const sy = c => 776 * c.zoom + c.pan.y;
  const fracX = (sx(mid) - sx(from)) / (sx(to) - sx(from));
  const fracY = (sy(mid) - sy(from)) / (sy(to) - sy(from));
  assert.ok(Math.abs(fracX - fracY) < 1e-9, 'card corner travels along a straight line');
});

test('computeDeskSafeRect falls back to canonical Desk chrome insets when chrome is hidden', () => {
  const hidden = DeskReveal.computeDeskSafeRect({ viewport: { width: 1280, height: 776 } });
  assert.deepEqual(hidden, { left: 147, top: 76, right: 1256, bottom: 694, width: 1109, height: 618 });
  const visible = DeskReveal.computeDeskSafeRect({
    viewport: { width: 1440, height: 900 },
    railRect: { height: 50, bottom: 50 },
    dockRect: { height: 48, top: 840 },
    bagRect: { width: 90, right: 110 },
  });
  assert.deepEqual(visible, { left: 134, top: 74, right: 1416, bottom: 816, width: 1282, height: 742 });
});

test('computeRevealTargetCamera stays at or below 85% of focusZoom unless honoring a Desk previousCamera', () => {
  const focus = { pan: { x: 0, y: 0 }, zoom: 1.0 };
  const tooClose = DeskReveal.computeRevealTargetCamera({
    focusCamera: focus,
    deskFitCamera: { pan: { x: 20, y: 20 }, zoom: 0.95 },
    viewport: { width: 1280, height: 776 },
  });
  assert.ok(tooClose.zoom <= 0.85 + 1e-9);
  const restored = DeskReveal.computeRevealTargetCamera({
    focusCamera: focus,
    deskFitCamera: { pan: { x: 20, y: 20 }, zoom: 0.80 },
    preferredCamera: { pan: { x: -40, y: 10 }, zoom: 0.65 },
    viewport: { width: 1280, height: 776 },
  });
  assert.equal(restored.zoom, 0.65);
  assert.deepEqual(restored.pan, { x: -40, y: 10 });
});

test('canEscapeTriggerReveal gates Esc properly for initial focus, focus mode, fields and modals', () => {
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, zone: 'chrome' }), true);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, zone: 'content' }), true);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, zone: 'field', isUrlFieldEmpty: true }), true);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, zone: 'field', isUrlFieldEmpty: false }), false);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, topKind: 'dialog' }), false);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, composing: true }), false);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: true, defaultPrevented: true }), false);
  assert.equal(DeskReveal.canEscapeTriggerReveal({ key: 'Escape', initialBrowserFocus: false, focusMode: false }), false);
});

test('FirstRun.startPageDeskReveal marks only the first Browser when flag is on', () => {
  assert.equal(FirstRun.START_PAGE_REVEAL_ATTRIBUTE, 'data-desk-reveal');
  assert.equal(FirstRun.startPageDeskReveal({ initialBrowserFocus: true, browserCardId: 'b1', cardId: 'b1', deskRevealTransition: false }), '');
  assert.equal(FirstRun.startPageDeskReveal({ initialBrowserFocus: true, browserCardId: 'b1', cardId: 'b1' }), '');
  assert.equal(FirstRun.startPageDeskReveal({ initialBrowserFocus: true, browserCardId: 'b1', cardId: 'b1', deskRevealTransition: true }), 'on');
  assert.equal(FirstRun.startPageDeskReveal({ initialBrowserFocus: false, browserCardId: 'b1', cardId: 'b1', deskRevealTransition: true }), '');
  assert.equal(FirstRun.startPageDeskReveal({ initialBrowserFocus: true, browserCardId: 'b1', cardId: 'b2', deskRevealTransition: true }), '');
});

// ---- B. Runtime transition tests against the production V9 JS block ----

function createRevealHarness({ reducedMotion = false, designOn = true } = {}) {
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const begin = js.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN');
  const end = js.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-END');
  assert.ok(begin > 0 && end > begin, 'V9 DESKREVEAL JS block exists');
  const block = js.slice(begin, end);

  const rootClasses = new Set(['egd-initial-browser-focus', 'egd-card-fullscreen-active', 'egd-browser-fullscreen-active', 'egd-card-focus-active']);
  const rootProps = new Map();
  const rootEl = {
    classList: {
      add: c => rootClasses.add(c),
      remove: c => rootClasses.delete(c),
      contains: c => rootClasses.has(c),
    },
    style: {
      setProperty: (k, v) => rootProps.set(k, String(v)),
      removeProperty: k => rootProps.delete(k),
      getPropertyValue: k => rootProps.get(k) || '',
    },
  };
  const startAttrs = new Map([['data-desk-entry', 'available']]);
  const startDoc = {
    documentElement: {
      setAttribute: (k, v) => startAttrs.set(k, String(v)),
      removeAttribute: k => startAttrs.delete(k),
      hasAttribute: k => startAttrs.has(k),
      getAttribute: k => startAttrs.get(k) ?? null,
    },
  };
  const entryBtn = { title: 'Desk 시작', dataset: {} };
  const cardClasses = new Set(['egd-canvas-card', 'egd-browser-card', 'egd-card-fullscreen']);
  const card = {
    id: 'browser-1',
    isConnected: true,
    classList: {
      add: c => cardClasses.add(c),
      remove: c => cardClasses.delete(c),
      contains: c => cardClasses.has(c),
    },
    querySelector: sel => sel === '.egd-first-run-desk' ? entryBtn : null,
  };
  let now = 1000;
  let nextId = 1;
  const rafs = new Map();
  const timers = new Map();
  const windowObj = {
    innerWidth: 1280,
    innerHeight: 776,
    requestAnimationFrame: fn => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => { rafs.delete(id); },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
  };
  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 1,
    zoomTarget: 1,
    surface: { initialBrowserFocus: true, browserCardId: 'browser-1' },
    cardFullscreen: { cardId: 'browser-1', mode: 'focus', rect: { left: '0px', top: '0px', width: '1280px', height: '776px' } },
    setCanvasViewportTarget(next) {
      if (next.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
      api.deskRevealSyncVisuals();
    },
  };
  const exits = [];
  let saved = 0;
  const exitCardFullscreen = (targetCard, options = {}) => {
    if (api.deskRevealInterceptExit(state.cardFullscreen, options)) return true;
    exits.push({ cardId: targetCard?.id || null, options });
    const wasInitial = state.surface.initialBrowserFocus;
    state.surface.initialBrowserFocus = false;
    state.cardFullscreen = null;
    for (const c of ['egd-initial-browser-focus', 'egd-card-fullscreen-active', 'egd-browser-fullscreen-active', 'egd-card-focus-active']) {
      rootClasses.delete(c);
    }
    cardClasses.delete('egd-card-fullscreen');
    api.deskRevealAfterExit(card, wasInitial, options);
    return true;
  };
  const documentObj = {
    documentElement: rootEl,
    getElementById: id => id === 'browser-1' ? card : null,
  };
  const syncStartPageDeskEntry = () => { api.syncDeskRevealStartPage(card, startDoc); };
  const api = compileFunction(
    `${block}\nreturn { bridgeDeskRevealTransitionField, deskRevealTransitionOn, deskRevealOnFocusStart, deskRevealSyncVisuals, deskRevealZoomStep, deskRevealHandleKeyZoom, deskRevealHandleEscape, deskRevealInterceptExit, deskRevealAfterExit, syncDeskRevealStartPage, syncDeskRevealEntryButton, deskRevealCommitIfActive };`,
    ['ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState', 'persistentEntityGeometry',
      'prefersReducedMotion', 'designVirtualWatch', 'exitCardFullscreen', 'scheduleDeskSessionSave', 'syncStartPageDeskEntry',
      'ZOOM_MIN', 'ZOOM_MAX', 'performance'],
  )(
    { importESModule: () => DeskReveal }, console, '[test]', windowObj, documentObj, state, FirstRun, SurfaceState,
    () => ({ x: 0, y: 0, width: 1280, height: 776 }), () => reducedMotion,
    { isOn: () => designOn }, exitCardFullscreen, () => { saved++; }, syncStartPageDeskEntry,
    0.01, 4, { now: () => now },
  );
  const stepRaf = (dt = 16) => {
    now += dt;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  };
  const flushTimers = (advanceMs = 1000) => {
    now += advanceMs;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) { timers.delete(id); entry.fn(); }
    }
  };
  return { api, state, rootClasses, rootProps, cardClasses, startAttrs, entryBtn, exits, stepRaf, flushTimers, rafs, timers, get saved() { return saved; }, exitCardFullscreen };
}

test('runtime: flag off leaves root, start page, button and zoom/exit hooks untouched', () => {
  const h = createRevealHarness();
  assert.deepEqual(h.api.bridgeDeskRevealTransitionField({ capabilities: {} }), {});
  assert.equal(h.api.deskRevealTransitionOn(), false);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_REVEAL_CLASS), false);
  assert.equal(h.startAttrs.has('data-desk-reveal'), false);
  assert.equal(h.entryBtn.dataset.deskReveal, undefined);
  assert.equal(h.api.deskRevealZoomStep(0.95, 640, 388, 0.95, 1.0), false);
  assert.equal(h.api.deskRevealHandleKeyZoom(true), false);
  assert.equal(h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null), false);
  assert.equal(h.api.deskRevealInterceptExit(h.state.cardFullscreen, {}), false);
});

test('runtime: 1:1 pinch zoom-out derives progress, reverses cleanly on zoom-in, and commits + 150ms chrome fade below 88%', () => {
  const h = createRevealHarness();
  h.api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  assert.equal(h.api.deskRevealTransitionOn(), true);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_REVEAL_CLASS));
  assert.equal(h.startAttrs.get('data-desk-reveal'), 'on');
  assert.equal(h.entryBtn.dataset.deskReveal, 'quiet');
  assert.equal(h.entryBtn.title, DeskReveal.DESK_REVEAL_TEXT.entryButtonTitle);

  // Pull back 6%: midway reveal, surrounding cards visible, corners 50% rounded, chrome still hidden
  assert.equal(h.api.deskRevealZoomStep(0.94, 640, 388, 0.94, 1.0), true);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS));
  assert.ok(h.state.cardFullscreen, 'cardFullscreen stays alive so gesture is interruptible');
  assert.equal(h.rootProps.get('--egd-reveal-progress'), '0.5000');
  assert.equal(h.rootProps.get('--egd-reveal-surround'), '1.0000');
  assert.equal(h.exits.length, 0);

  // Interrupt and reverse back in -> returns cleanly to 100% focus
  assert.equal(h.api.deskRevealZoomStep(1.06, 640, 388, 0.9964, 0.94), true);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), false);
  assert.equal(h.state.zoom, 1.0);
  assert.ok(h.state.cardFullscreen, 'still in focus after reversing');
  assert.equal(h.exits.length, 0);

  // Pull back below 88% (to 84%) and settle -> commits Desk and fades in 4-sided chrome in 150ms
  assert.equal(h.api.deskRevealZoomStep(0.84, 640, 388, 0.84, 1.0), true);
  assert.equal(h.rootProps.get('--egd-reveal-progress'), '1.0000');
  assert.equal(h.exits.length, 0, 'waits briefly to settle below 88%');
  h.flushTimers(DeskReveal.REVEAL_SETTLE_MS + 10);
  assert.equal(h.exits.length, 1);
  assert.equal(h.exits[0].options.preserveCamera, true);
  assert.equal(h.exits[0].options.deskRevealCommit, true);
  assert.equal(h.state.surface.initialBrowserFocus, false);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTER_FROM_CLASS));
  h.stepRaf(16);
  h.stepRaf(16);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTER_FROM_CLASS), false);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTERING_CLASS));
  h.flushTimers(DeskReveal.CHROME_FADE_MS + 40);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTERING_CLASS), false);

  // Even when rAF is throttled (backgrounded window), the fallback timer completes the 150ms fade
  const hBg = createRevealHarness();
  hBg.api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  hBg.api.deskRevealZoomStep(0.84, 640, 388, 0.84, 1.0);
  hBg.flushTimers(DeskReveal.REVEAL_SETTLE_MS + 10);
  assert.ok(hBg.rootClasses.has(DeskReveal.DESK_CHROME_ENTER_FROM_CLASS));
  hBg.flushTimers(40);
  assert.equal(hBg.rootClasses.has(DeskReveal.DESK_CHROME_ENTER_FROM_CLASS), false);
  assert.ok(hBg.rootClasses.has(DeskReveal.DESK_CHROME_ENTERING_CLASS));
  hBg.flushTimers(DeskReveal.CHROME_FADE_MS + 40);
  assert.equal(hBg.rootClasses.has(DeskReveal.DESK_CHROME_ENTERING_CLASS), false);
});

test('runtime: Esc and Cmd- run 280ms decelerating zoom-out with zero bounce and interruptible Cmd+ reverse', () => {
  const h = createRevealHarness();
  h.api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  assert.equal(h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null), true);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS));
  const zooms = [h.state.zoom];
  h.stepRaf(70); zooms.push(h.state.zoom);
  h.stepRaf(70); zooms.push(h.state.zoom);
  // Interrupt mid-flight with Cmd+ -> reverses smoothly back to 100% focus
  assert.equal(h.api.deskRevealHandleKeyZoom(false), true);
  for (let i = 0; i < 15; i++) h.stepRaf(20);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), false);
  assert.ok(Math.abs(h.state.zoom - 1.0) < 1e-6);
  assert.equal(h.exits.length, 0);

  // Now press Cmd- and let it finish the full 280ms deceleration
  assert.equal(h.api.deskRevealHandleKeyZoom(true), true);
  let prevZ = h.state.zoom;
  for (let i = 0; i < 20 && h.exits.length === 0; i++) {
    h.stepRaf(20);
    assert.ok(h.state.zoom <= prevZ + 1e-9, 'monotonic zoom-out without bounce');
    prevZ = h.state.zoom;
  }
  assert.equal(h.exits.length, 1);
  assert.ok(h.state.zoom <= 0.85 + 1e-6);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTER_FROM_CLASS));
  h.stepRaf(16);
  h.stepRaf(16);
  assert.ok(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTERING_CLASS));
});

test('runtime: prefers-reduced-motion switches immediately with a brief static outline and zero animation', () => {
  const h = createRevealHarness({ reducedMotion: true });
  h.api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
  assert.equal(h.api.deskRevealHandleEscape({ key: 'Escape' }, 'chrome', null), true);
  assert.equal(h.rafs.size, 0, 'no zoom animation frames in reduced motion');
  assert.equal(h.exits.length, 1);
  assert.equal(h.exits[0].options.deskRevealReduced, true);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTER_FROM_CLASS), false);
  assert.equal(h.rootClasses.has(DeskReveal.DESK_CHROME_ENTERING_CLASS), false);
  assert.ok(h.cardClasses.has(DeskReveal.DESK_REDUCED_OUTLINE_CLASS));
  h.flushTimers(DeskReveal.REDUCED_OUTLINE_MS + 10);
  assert.equal(h.cardClasses.has(DeskReveal.DESK_REDUCED_OUTLINE_CLASS), false);
});

// ---- C. Rules & philosophy compliance ----

test('rules: BRIDGE_COMPOSITION, V9 hook scope, designVirtualWatch, single copy constant, CSS hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_DESK_REVEAL_TRANSITION'));
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  const capLine = bridgeSrc.split('\n').map(l => l.trim()).filter(l => l.includes('EGDESK_DESK_REVEAL_TRANSITION') && !l.startsWith('//'));
  assert.deepEqual(capLine, ["...(process.env.EGDESK_DESK_REVEAL_TRANSITION === 'on' ? { deskRevealTransition: true } : {}),"]);

  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  const v9Begin = jsSrc.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN');
  const v9End = jsSrc.indexOf('  // EGD-DESIGN-V9-DESKREVEAL-JS-END');
  const v9Block = jsSrc.slice(v9Begin, v9End);
  const modSrc = readApp('overlay/resources/EGDeskRevealTransition.sys.mjs');
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION */');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), 'CSS flag block sits before virtual design');
  const cssBlock = cssSrc.slice(cssBegin, cssEnd);
  const startHtml = readApp('overlay/resources/egdesk-start.html');
  const startFlagBlock = startHtml.slice(startHtml.indexOf('/* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION */'), startHtml.indexOf('/* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION */'));

  // Never read egd-design-virtual directly in JS; use designVirtualWatch?.isOn?.()
  assert.doesNotMatch(modSrc, /egd-design-virtual/);
  assert.doesNotMatch(v9Block, /egd-design-virtual/);
  assert.match(v9Block, /designVirtualWatch\?\.isOn\?\.\(\) === true/);

  // Single copy constant in module, zero hardcoded Korean in V9 JS block
  assert.equal((modSrc.match(/DESK_REVEAL_TEXT = Object\.freeze/g) || []).length, 1);
  const v9CodeOnly = v9Block.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(v9CodeOnly, /[가-힣]/);

  // Philosophy Don'ts: no backdrop-filter, no @keyframes bounce, no color literals in rules
  const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(stripComments(cssBlock), /backdrop-filter|@keyframes|#[0-9A-Fa-f]{3,8}\b|rgba?\(/);
  assert.doesNotMatch(stripComments(startFlagBlock), /backdrop-filter|@keyframes|#[0-9A-Fa-f]{3,8}\b|rgba?\(/);

  // Hygiene: no em dash or personal home path
  for (const text of [modSrc, v9Block, cssBlock, startFlagBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

test('off-path byte-identity (git show B vs pinned implementation commit): all modified files outside EGDESK_DESK_REVEAL_TRANSITION are byte-identical to B', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned immediately after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. eg-desk-surface.uc.css outside EGD-FLAG block
  const strippedCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//, '');
  assert.equal(strippedCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  // 2. egdesk-start.html outside EGD-FLAG block
  const strippedStart = gitShow(CANDIDATE_COMMIT, 'overlay/resources/egdesk-start.html')
    .replace(/\n\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//, '');
  assert.equal(strippedStart, gitShow(BASE_COMMIT, 'overlay/resources/egdesk-start.html'));

  // 3. EGDeskFirstRun.sys.mjs outside EGDESK_DESK_REVEAL_TRANSITION additions
  const strippedFirstRun = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskFirstRun.sys.mjs')
    .replace(/\nexport const START_PAGE_REVEAL_ATTRIBUTE = 'data-desk-reveal'; \/\/ EGDESK_DESK_REVEAL_TRANSITION \(default off\)/, '')
    .replace(/\n\n\/\/ EGDESK_DESK_REVEAL_TRANSITION \(default off\):[^\n]*\nexport function startPageDeskReveal[\s\S]*?\n\}/, '');
  assert.equal(strippedFirstRun, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskFirstRun.sys.mjs'));

  // 4. eg-desk-surface.uc.js outside V9 DESKREVEAL block and flagged hooks
  const strippedJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_DESK_REVEAL_TRANSITION \(default off\)/g, '');
  assert.equal(strippedJs, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  // 5. codex-bridge-server.mjs outside capability line
  const strippedBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W1 \(EGDESK_DESK_REVEAL_TRANSITION[^\n]*\n +\.\.\.\(process\.env\.EGDESK_DESK_REVEAL_TRANSITION === 'on' \? \{ deskRevealTransition: true \} : \{\}\),/, '');
  assert.equal(strippedBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  // 6. egdesk-real-engine-check.mjs outside flag registration
  const strippedCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_DESK_REVEAL_TRANSITION',[^\n]*/, '');
  assert.equal(strippedCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));
});
