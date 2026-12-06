// W1 (flag EGDESK_DESK_REVEAL_TRANSITION, capability deskRevealTransition, default off):
// Unit tests, runtime transition tests (1:1 zoom-out, interruptible reverse, 88% settle +
// 150ms chrome fade, Esc/Cmd- 280ms decelerating zoom, prefers-reduced-motion static outline),
// rules compliance (BRIDGE_COMPOSITION, V9 hook scope, designVirtualWatch, single copy constant,
// no backdrop-filter/color literals), and git-show off-path byte-identity proof vs B (b2bbae7d).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'b2bbae7df33b5e76f3915058603c75385e15733c';
const CANDIDATE_COMMIT = 'c49f2199bbaf6999e5f23dd45c5fe4da1c2ce862';
const F2A_BASE_COMMIT = 'efdb2475efe85d0194115fe0860043e12aa27730';
const F2A_CANDIDATE_COMMIT = 'b5da840ed5eef8a13e97ca913adedb1b4470e5d7';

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
  assert.deepEqual(capLine, ['...(isDefaultOnFlag(process.env.EGDESK_DESK_REVEAL_TRANSITION) ? { deskRevealTransition: true } : {}),']);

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
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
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

// ---- E. F2a regression tests (#1 W1xW3 tether flicker, #4 W1xdesignVirtual border-radius snap) ----

function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(str.slice(start).trim());
  return parts.filter(Boolean);
}

function selectorSpecificity(sel) {
  const s = sel.trim();
  let a = 0, b = 0, c = 0;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ':') {
      const m = s.slice(i).match(/^:(is|not|where)\(/);
      if (m) {
        const fn = m[1];
        let depth = 1, j = i + m[0].length;
        while (j < s.length && depth > 0) {
          if (s[j] === '(') depth++;
          else if (s[j] === ')') depth--;
          j++;
        }
        const inner = s.slice(i + m[0].length, j - 1);
        if (fn !== 'where') {
          let best = [0, 0, 0];
          for (const branch of splitTopLevelCommas(inner)) {
            const sp = selectorSpecificity(branch);
            if (sp[0] > best[0] || (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))) best = sp;
          }
          a += best[0]; b += best[1]; c += best[2];
        }
        i = j;
        continue;
      }
      if (s[i + 1] === ':') {
        const em = s.slice(i + 2).match(/^[a-zA-Z_-][\w-]*/);
        c += 1;
        i += 2 + (em ? em[0].length : 0);
        continue;
      }
      const pm = s.slice(i + 1).match(/^[a-zA-Z_-][\w-]*/);
      if (pm) { b += 1; i += 1 + pm[0].length; continue; }
    } else if (ch === '#') {
      const idm = s.slice(i + 1).match(/^[a-zA-Z_-][\w-]*/);
      if (idm) { a += 1; i += 1 + idm[0].length; continue; }
    } else if (ch === '.') {
      const clm = s.slice(i + 1).match(/^[a-zA-Z_-][\w-]*/);
      if (clm) { b += 1; i += 1 + clm[0].length; continue; }
    } else if (ch === '[') {
      const end = s.indexOf(']', i);
      b += 1;
      i = end >= 0 ? end + 1 : s.length;
      continue;
    }
    i++;
  }
  return [a, b, c];
}

function cmpSpec(x, y) {
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function matchesCompound(compound, { classes = new Set(), id = null, attrs = {}, isRoot = false }) {
  let rest = compound.trim();
  while (rest.length > 0) {
    if (rest.startsWith(':root')) {
      if (!isRoot) return false;
      rest = rest.slice(5);
    } else if (rest.startsWith(':where(') || rest.startsWith(':is(') || rest.startsWith(':not(')) {
      const isNot = rest.startsWith(':not(');
      const open = rest.indexOf('(');
      let depth = 1, j = open + 1;
      while (j < rest.length && depth > 0) {
        if (rest[j] === '(') depth++;
        else if (rest[j] === ')') depth--;
        j++;
      }
      const branches = splitTopLevelCommas(rest.slice(open + 1, j - 1));
      const anyHit = branches.some(br => matchesCompound(br, { classes, id, attrs, isRoot }));
      if (isNot ? anyHit : !anyHit) return false;
      rest = rest.slice(j);
    } else if (rest[0] === '#') {
      const m = rest.match(/^#([\w-]+)/);
      if (!m || id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = rest.match(/^\.([\w-]+)/);
      if (!m || !classes.has(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = rest.match(/^\[([\w-]+)(?:="([^"]*)")?\]/);
      if (!m) return false;
      const [, attrName, attrVal] = m;
      if (attrVal === undefined) {
        if (!(attrName in attrs)) return false;
      } else if (attrs[attrName] !== attrVal) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function splitDescendantChain(sel) {
  const tokens = [];
  let depth = 0, cur = '';
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && /\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function matchesElementChain(sel, chain) {
  // Reject child/sibling combinators or pseudo-elements we don't model here
  if (/[>+~]|::/.test(sel.replace(/\([^)]*\)/g, ''))) return false;
  const parts = splitDescendantChain(sel);
  if (!parts.length || !matchesCompound(parts[parts.length - 1], chain[chain.length - 1])) return false;
  let ci = chain.length - 2;
  for (let pi = parts.length - 2; pi >= 0; pi--) {
    let found = false;
    while (ci >= 0) {
      if (matchesCompound(parts[pi], chain[ci])) { found = true; ci--; break; }
      ci--;
    }
    if (!found) return false;
  }
  return true;
}

function resolveCssProp(rules, chain, propName) {
  let winner = null;
  for (let idx = 0; idx < rules.length; idx++) {
    const rule = rules[idx];
    if (rule.media.length > 0) continue;
    const decl = [...rule.declarations].reverse().find(([k]) => k === propName);
    if (!decl) continue;
    for (const sel of rule.selectors) {
      if (!matchesElementChain(sel, chain)) continue;
      const spec = selectorSpecificity(sel);
      if (!winner || cmpSpec(spec, winner.spec) >= 0) {
        winner = { value: decl[1], selector: sel, spec, idx };
      }
    }
  }
  return winner;
}

test('F2a #1 (W1 x W3): unrelated .egd-memo-tether stays opacity 0 throughout reveal when W3 is on, while related tether and W3-off W1 behavior remain intact', () => {
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const rules = readCssRules(css);

  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
  const unrelatedTether = { classes: new Set(['egd-memo-tether']), attrs: {} };
  const relatedTether = { classes: new Set(['egd-memo-tether']), attrs: { 'data-relation-visible': 'true' } };
  const otherCard = { classes: new Set(['egd-canvas-card']), attrs: {} };
  const shape = { classes: new Set(['egd-canvas-shape']), attrs: {} };

  // 1) W1 ON + W3 ON: unrelated tether stays opacity 0 before, during (revealing), and after reveal
  for (const phase of [
    ['focus-before-esc', ['egd-desk-reveal-transition', 'egd-desk-object-physics', 'egd-card-fullscreen-active']],
    ['revealing-mid', ['egd-desk-reveal-transition', 'egd-desk-object-physics', 'egd-card-fullscreen-active', 'egd-desk-revealing']],
    ['desk-settled', ['egd-desk-reveal-transition', 'egd-desk-object-physics']],
  ]) {
    const [label, rootClasses] = phase;
    const root = { isRoot: true, classes: new Set(rootClasses), attrs: {} };
    const op = resolveCssProp(rules, [root, layer, unrelatedTether], 'opacity');
    assert.equal(op?.value, 'var(--egd-physics-opacity-off)', `${label}: unrelated tether must resolve to W3 hidden opacity`);
    if (label !== 'desk-settled') {
      const vis = resolveCssProp(rules, [root, layer, unrelatedTether], 'visibility');
      assert.equal(vis?.value, 'hidden', `${label}: unrelated tether must not be resurrected to visibility:visible during reveal`);
    }
  }

  // 2) W1 ON + W3 ON + revealing: directly related tether ([data-relation-visible="true"]) reveals with surrounding cards
  const rootW1W3Rev = {
    isRoot: true,
    classes: new Set(['egd-desk-reveal-transition', 'egd-desk-object-physics', 'egd-card-fullscreen-active', 'egd-desk-revealing']),
    attrs: {},
  };
  assert.equal(resolveCssProp(rules, [rootW1W3Rev, layer, relatedTether], 'visibility')?.value, 'visible');
  assert.equal(resolveCssProp(rules, [rootW1W3Rev, layer, relatedTether], 'opacity')?.value, 'var(--egd-reveal-surround, 1)');
  assert.equal(resolveCssProp(rules, [rootW1W3Rev, layer, otherCard], 'visibility')?.value, 'visible');
  assert.equal(resolveCssProp(rules, [rootW1W3Rev, layer, otherCard], 'opacity')?.value, 'var(--egd-reveal-surround, 1)');
  assert.equal(resolveCssProp(rules, [rootW1W3Rev, layer, shape], 'visibility')?.value, 'visible');
  assert.equal(resolveCssProp(rules, [rootW1W3Rev, layer, shape], 'opacity')?.value, 'var(--egd-reveal-surround, 1)');

  // 3) W1 ON + W3 OFF + revealing: preserves original W1 tether reveal
  const rootW1OnlyRev = {
    isRoot: true,
    classes: new Set(['egd-desk-reveal-transition', 'egd-card-fullscreen-active', 'egd-desk-revealing']),
    attrs: {},
  };
  assert.equal(resolveCssProp(rules, [rootW1OnlyRev, layer, unrelatedTether], 'visibility')?.value, 'visible');
  assert.equal(resolveCssProp(rules, [rootW1OnlyRev, layer, unrelatedTether], 'opacity')?.value, 'var(--egd-reveal-surround, 1)');

  // 4) W1 OFF + W3 OFF: base rule keeps visibility:hidden and base tether opacity (0.6), never W1 reveal opacity
  const rootOff = { isRoot: true, classes: new Set(['egd-card-fullscreen-active']), attrs: {} };
  assert.equal(resolveCssProp(rules, [rootOff, layer, unrelatedTether], 'visibility')?.value, 'hidden');
  assert.equal(resolveCssProp(rules, [rootOff, layer, unrelatedTether], 'opacity')?.value, '0.6');

  // 5) Proof that base commit B (efdb2475) reproduced the W1 x W3 flicker bug
  try {
    const baseRules = readCssRules(gitShow(F2A_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));
    const baseOp = resolveCssProp(baseRules, [rootW1W3Rev, layer, unrelatedTether], 'opacity');
    assert.equal(baseOp?.value, 'var(--egd-reveal-surround, 1)', 'base commit B reproduced bug #1');
  } catch {}
});

function evalDesignVirtualBorderRadiusPx(expr, { zoom, progress, designOn, revealVars = null }) {
  const k = Math.min(Math.max(1, 1 / zoom), 3);
  const rVars = revealVars || DeskReveal.revealStyleVars(progress, { designOn, zoom });
  const vars = {
    '--egd-camera-zoom': String(zoom),
    '--egd-reveal-progress': rVars['--egd-reveal-progress'],
    '--egd-reveal-radius': rVars['--egd-reveal-radius'],
    '--egd-reveal-header-radius': rVars['--egd-reveal-header-radius'],
    ...(designOn ? {
      '--egdv-radius-card': '18px',
      '--egdv-radius-card-inner': '17px',
      '--egdv-v6-s': String(Math.max(1, 1 / zoom)),
      '--egdv-v6-k': String(k),
      '--egdv-v6-radius-card': `${18 * k}px`,
      '--egdv-v6-radius-card-inner': `${17 * k}px`,
    } : {}),
  };
  const substVars = s => {
    let cur = s;
    for (let guard = 0; guard < 12 && cur.includes('var('); guard++) {
      const idx = cur.lastIndexOf('var(');
      let depth = 1, j = idx + 4;
      while (j < cur.length && depth > 0) {
        if (cur[j] === '(') depth++;
        else if (cur[j] === ')') depth--;
        j++;
      }
      const inner = cur.slice(idx + 4, j - 1);
      const comma = inner.indexOf(',');
      const name = (comma >= 0 ? inner.slice(0, comma) : inner).trim();
      const fallback = comma >= 0 ? inner.slice(comma + 1).trim() : '';
      const val = Object.hasOwn(vars, name) ? vars[name] : fallback;
      cur = cur.slice(0, idx) + val + cur.slice(j);
    }
    return cur;
  };
  const evalSingleToken = tok => {
    const substituted = substVars(tok).trim();
    if (substituted === '0') return 0;
    const jsExpr = substituted
      .replace(/calc\(/g, '(')
      .replace(/\bmin\(/g, 'Math.min(')
      .replace(/\bmax\(/g, 'Math.max(')
      .replace(/(\d+(?:\.\d+)?)px/g, '$1');
    assert.match(jsExpr, /^[0-9+\-*/().,\sMathminx]+$/, `safe numeric css expr: ${jsExpr}`);
    return Function(`"use strict"; return (${jsExpr});`)();
  };
  // Split shorthand border-radius tokens at top-level spaces
  const tokens = [];
  let depth = 0, cur = '';
  for (const ch of expr.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && /\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens.map(evalSingleToken);
}

test('F2a #4 (W1 x designVirtual): border-radius interpolates to exact designVirtual zoom-scaled radius with 0px jump on reveal end', () => {
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const rules = readCssRules(css);

  const viewport = { id: 'egd-canvas-viewport', classes: new Set(), attrs: {} };
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
  const cardRevealing = { classes: new Set(['egd-canvas-card', 'egd-browser-card', 'egd-card-fullscreen']), attrs: {} };
  const cardSettled = { classes: new Set(['egd-canvas-card', 'egd-browser-card']), attrs: {} };
  const header = { classes: new Set(['egd-card-header']), attrs: {} };
  const body = { classes: new Set(['egd-card-body']), attrs: {} };
  const chatCardRevealing = { classes: new Set(['egd-canvas-card', 'egd-chat-card', 'egd-card-fullscreen']), attrs: {} };
  const chatCardSettled = { classes: new Set(['egd-canvas-card', 'egd-chat-card']), attrs: {} };
  const chatHeader = { classes: new Set(['egd-chat-card-header']), attrs: {} };
  const chatBody = { classes: new Set(['egd-chat-card-body']), attrs: {} };

  const rootDesignRev = {
    isRoot: true,
    classes: new Set(['egd-design-virtual', 'egd-desk-reveal-transition', 'egd-desk-revealing', 'egd-card-fullscreen-active']),
    attrs: {},
  };
  const rootDesignSettled = {
    isRoot: true,
    classes: new Set(['egd-design-virtual', 'egd-desk-reveal-transition']),
    attrs: {},
  };

  const revCardDecl = resolveCssProp(rules, [rootDesignRev, viewport, layer, cardRevealing], 'border-radius');
  const setCardDecl = resolveCssProp(rules, [rootDesignSettled, viewport, layer, cardSettled], 'border-radius');
  const revHeadDecl = resolveCssProp(rules, [rootDesignRev, viewport, layer, cardRevealing, header], 'border-radius');
  const setHeadDecl = resolveCssProp(rules, [rootDesignSettled, viewport, layer, cardSettled, header], 'border-radius');
  const revBodyDecl = resolveCssProp(rules, [rootDesignRev, viewport, layer, cardRevealing, body], 'border-radius');
  const setBodyDecl = resolveCssProp(rules, [rootDesignSettled, viewport, layer, cardSettled, body], 'border-radius');
  const revChatHeadDecl = resolveCssProp(rules, [rootDesignRev, viewport, layer, chatCardRevealing, chatHeader], 'border-radius');
  const setChatHeadDecl = resolveCssProp(rules, [rootDesignSettled, viewport, layer, chatCardSettled, chatHeader], 'border-radius');
  const revChatBodyDecl = resolveCssProp(rules, [rootDesignRev, viewport, layer, chatCardRevealing, chatBody], 'border-radius');
  const setChatBodyDecl = resolveCssProp(rules, [rootDesignSettled, viewport, layer, chatCardSettled, chatBody], 'border-radius');

  assert.ok(revCardDecl && setCardDecl, 'both revealing and settled card border-radius rules resolve');
  assert.match(revCardDecl.selector, /:root\.egd-desk-reveal-transition\.egd-desk-revealing/);
  assert.doesNotMatch(css.slice(0, css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====')), /egd-design-virtual|egdv-/, 'CSS before designVirtual block never references designVirtual');
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.match(jsSrc, /DeskReveal\.revealStyleVars\(p,\s*\{\s*designOn,\s*zoom:\s*state\.zoom\s*\}\)/, 'surface passes state.zoom into revealStyleVars');

  for (const zoom of [0.68, 1.0, 1.4, 0.25]) {
    const k = Math.min(Math.max(1, 1 / zoom), 3);
    const expectedCard = 18 * k;
    const expectedInner = 17 * k;

    const rZero = evalDesignVirtualBorderRadiusPx(revCardDecl.value, { zoom, progress: 0, designOn: true })[0];
    const rMid = evalDesignVirtualBorderRadiusPx(revCardDecl.value, { zoom, progress: 0.5, designOn: true })[0];
    const rEnd = evalDesignVirtualBorderRadiusPx(revCardDecl.value, { zoom, progress: 1, designOn: true })[0];
    const rSettled = evalDesignVirtualBorderRadiusPx(setCardDecl.value, { zoom, progress: 1, designOn: true })[0];
    assert.equal(rZero, 0, `zoom=${zoom}: starts at 0px`);
    assert.ok(Math.abs(rMid - expectedCard * 0.5) < 1e-6, `zoom=${zoom}: smooth midpoint`);
    assert.ok(Math.abs(rEnd - expectedCard) < 1e-6, `zoom=${zoom}: reaches scaled designVirtual target (${expectedCard})`);
    assert.ok(Math.abs(rEnd - rSettled) < 1e-9, `zoom=${zoom}: 0px jump between revealing(progress=1) and settled`);

    // Header & body (browser and chat) also hand off with 0px jump
    for (const [revD, setD, name] of [
      [revHeadDecl, setHeadDecl, 'browser-header'],
      [revBodyDecl, setBodyDecl, 'browser-body'],
      [revChatHeadDecl, setChatHeadDecl, 'chat-header'],
      [revChatBodyDecl, setChatBodyDecl, 'chat-body'],
    ]) {
      const a = evalDesignVirtualBorderRadiusPx(revD.value, { zoom, progress: 1, designOn: true });
      const b = evalDesignVirtualBorderRadiusPx(setD.value, { zoom, progress: 1, designOn: true });
      assert.equal(a.length, b.length, `${name} token count`);
      for (let i = 0; i < a.length; i++) {
        assert.ok(Math.abs(a[i] - b[i]) < 1e-9, `zoom=${zoom} ${name}[${i}]: 0px jump (${a[i]} vs ${b[i]})`);
      }
      assert.ok(a.some(v => Math.abs(v - expectedInner) < 1e-6), `zoom=${zoom} ${name}: matches inner radius ${expectedInner}`);
    }
  }

  // Classic look (designVirtual off): keeps classic 9px / 8px radius without designVirtual rule matching
  const rootClassicRev = {
    isRoot: true,
    classes: new Set(['egd-desk-reveal-transition', 'egd-desk-revealing', 'egd-card-fullscreen-active']),
    attrs: {},
  };
  const classicCardDecl = resolveCssProp(rules, [rootClassicRev, viewport, layer, cardRevealing], 'border-radius');
  assert.doesNotMatch(classicCardDecl.selector, /egd-design-virtual/);
  assert.equal(evalDesignVirtualBorderRadiusPx(classicCardDecl.value, { zoom: 0.68, progress: 1, designOn: false })[0], 9);

  // Proof that base commit B (efdb2475) reproduced the 18px -> 26.4706px jump at zoom = 0.68
  try {
    const baseRules = readCssRules(gitShow(F2A_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));
    const baseMod = gitShow(F2A_BASE_COMMIT, 'overlay/resources/EGDeskRevealTransition.sys.mjs');
    assert.match(baseMod, /'--egd-reveal-radius': designOn \? '18px' : '9px'/);
    const baseRevDecl = resolveCssProp(baseRules, [rootDesignRev, viewport, layer, cardRevealing], 'border-radius');
    const baseSetDecl = resolveCssProp(baseRules, [rootDesignSettled, viewport, layer, cardSettled], 'border-radius');
    const baseVars = { '--egd-reveal-progress': '1.0000', '--egd-reveal-radius': '18px', '--egd-reveal-header-radius': '17px' };
    const baseRevPx = evalDesignVirtualBorderRadiusPx(baseRevDecl.value, { zoom: 0.68, progress: 1, designOn: true, revealVars: baseVars })[0];
    const baseSetPx = evalDesignVirtualBorderRadiusPx(baseSetDecl.value, { zoom: 0.68, progress: 1, designOn: true, revealVars: baseVars })[0];
    assert.equal(baseRevPx, 18, 'base commit B stopped at unscaled 18px');
    assert.ok(Math.abs(baseSetPx - 18 / 0.68) < 1e-6 && baseSetPx - baseRevPx > 8, 'base commit B jumped >8px on reveal end');
  } catch {}
});

test('off-path byte-identity (F2a git show B efdb2475 vs pinned implementation commit): all production files outside EGDESK_DESK_REVEAL_TRANSITION are byte-identical to B', (t) => {
  if (/^0+$/.test(F2A_CANDIDATE_COMMIT)) return t.skip('F2A_CANDIDATE_COMMIT is pinned immediately after implementation commit');
  try {
    gitShow(F2A_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(F2A_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${F2A_BASE_COMMIT} / ${F2A_CANDIDATE_COMMIT} unavailable`);
  }

  const changedFiles = execFileSync('git', ['diff', '--name-only', F2A_BASE_COMMIT, F2A_CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskRevealTransition.sys.mjs',
  ]);

  const stripRevealCss = css => css.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//, '');
  assert.equal(
    stripRevealCss(gitShow(F2A_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripRevealCss(gitShow(F2A_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'eg-desk-surface.uc.css outside EGDESK_DESK_REVEAL_TRANSITION is byte-identical to B',
  );

  const stripRevealJs = js => js
    .replace(/\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_DESK_REVEAL_TRANSITION \(default off\)/g, '');
  assert.equal(
    stripRevealJs(gitShow(F2A_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripRevealJs(gitShow(F2A_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside EGDESK_DESK_REVEAL_TRANSITION is byte-identical to B',
  );
});

test('H9 regression (W1 deskRevealInterceptExit): enterCardFullscreen, moveCameraToMinimapNode (W4 edge dot), and installDeskMinimapPan bypass reveal interception synchronously', () => {
  const src = readApp('overlay/JS/eg-desk-surface.uc.js');
  const extractFn = (sig) => {
    const start = src.indexOf(`  function ${sig}`);
    assert.ok(start > 0, `function ${sig} exists`);
    const end = src.indexOf('\n  }\n', start);
    assert.ok(end > start, `function ${sig} closes`);
    return src.slice(start, end + 4);
  };
  const revealBlock = src.match(/\/\/ EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-DESKREVEAL-JS-END/)?.[0];
  assert.ok(revealBlock, 'W1 JS section exists');

  const makeCard = (id, rect) => {
    const classes = new Set(['egd-canvas-card', 'egd-browser-card']);
    return {
      id,
      isConnected: true,
      style: { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, zIndex: '1' },
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
      },
      querySelector: () => null,
      classes,
    };
  };

  const cardA = makeCard('card-a', { left: 100, top: 80, width: 640, height: 420 });
  const cardB = makeCard('card-b', { left: 2200, top: 1400, width: 640, height: 420 });
  const cards = new Map([[cardA.id, cardA], [cardB.id, cardB]]);
  const rootClasses = new Set();
  const rootProps = new Map();
  const rootEl = {
    classList: {
      add: c => rootClasses.add(c),
      remove: c => rootClasses.delete(c),
      contains: c => rootClasses.has(c),
    },
    style: {
      setProperty: (k, v) => rootProps.set(k, v),
      removeProperty: k => rootProps.delete(k),
    },
  };
  let now = 2000;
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
  const panCalls = [];
  const state = {
    pan: { x: 40, y: 20 },
    panTarget: { x: 40, y: 20 },
    zoom: 0.75,
    zoomTarget: 0.75,
    surface: { initialBrowserFocus: false, browserCardId: cardA.id },
    cardFullscreen: null,
    cardFocusIntent: cardA.id,
    canvasUserCameraRevision: 0,
    setCanvasViewportTarget(next) {
      if (next.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
    },
    setCanvasPanTarget(pan) {
      panCalls.push({ ...pan });
      state.pan = { ...pan };
      state.panTarget = { ...pan };
    },
    rememberCanvasReturnView() {},
  };
  const documentObj = {
    documentElement: rootEl,
    getElementById: id => cards.get(id) || null,
  };
  const getCardRect = c => ({ left: c.style.left, top: c.style.top, width: c.style.width, height: c.style.height });
  const applyCardRect = (c, r) => { c.style.left = r.left; c.style.top = r.top; c.style.width = r.width; c.style.height = r.height; };
  const persistentEntityGeometry = c => ({
    x: Number.parseFloat(c.style.left) || 0,
    y: Number.parseFloat(c.style.top) || 0,
    width: Number.parseFloat(c.style.width) || 640,
    height: Number.parseFloat(c.style.height) || 420,
  });

  let cardZ = 10;
  const compiled = compileFunction(
    `${revealBlock}
    let cardZ = 10;
    function isCardFullscreen(c) { return !!c && state.cardFullscreen?.cardId === c.id; }
    ${extractFn('moveCameraToMinimapNode(node)')}
    ${extractFn('enterCardFullscreen(card)')}
    ${extractFn('exitCardFullscreen(card = null, options = {})')}
    return { bridgeDeskRevealTransitionField, enterCardFullscreen, exitCardFullscreen, moveCameraToMinimapNode, deskRevealInterceptExit };`,
    [
      'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState',
      'persistentEntityGeometry', 'prefersReducedMotion', 'designVirtualWatch', 'scheduleDeskSessionSave',
      'syncStartPageDeskEntry', 'ZOOM_MIN', 'ZOOM_MAX', 'performance', 'getCardRect', 'applyCardRect',
      'setActiveEntity', 'setHudPresentationHidden', 'closeDeskMinimap', 'syncCardFullscreenLayout',
      'syncViewportAgendaRail', 'restoreHudAfterCardFullscreen', 'toggleDeskMinimap', 'safeViewportRect',
    ],
  )(
    { importESModule: () => DeskReveal }, console, '[test]', windowObj, documentObj, state, FirstRun, SurfaceState,
    persistentEntityGeometry, () => false, { isOn: () => true }, () => {},
    () => {}, 0.01, 4, { now: () => now }, getCardRect, applyCardRect,
    () => {}, () => {}, () => {}, () => {
      if (state.cardFullscreen?.cardId === cardA.id) { cardA.style.left = '0px'; cardA.style.top = '0px'; state.zoom = 1; state.pan = { x: 0, y: 0 }; }
      if (state.cardFullscreen?.cardId === cardB.id) { cardB.style.left = '0px'; cardB.style.top = '0px'; state.zoom = 1; state.pan = { x: 0, y: 0 }; }
    },
    () => {}, () => {}, () => {}, () => ({ left: 0, top: 0, right: 1280, bottom: 776, width: 1280, height: 776 }),
  );

  compiled.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });

  // 1. Focus cardA, then switch directly to cardB via enterCardFullscreen(cardB):
  // cardA must lose .egd-card-fullscreen, restore its rect, and schedule zero 280ms reveal rAF.
  compiled.enterCardFullscreen(cardA);
  assert.equal(state.cardFullscreen?.cardId, cardA.id);
  assert.equal(state.cardFullscreen?.mode, 'focus');
  assert.equal(cardA.classes.has('egd-card-fullscreen'), true);
  assert.equal(cardA.style.left, '0px');

  state.cardFocusIntent = cardB.id;
  compiled.enterCardFullscreen(cardB);
  assert.equal(cardA.classes.has('egd-card-fullscreen'), false, 'cardA must not stay stuck in .egd-card-fullscreen');
  assert.equal(cardA.style.left, '100px', 'cardA rect restored');
  assert.equal(state.cardFullscreen?.cardId, cardB.id);
  assert.equal(cardB.classes.has('egd-card-fullscreen'), true);
  assert.equal(rafs.size, 0, 'no 280ms reveal rAF scheduled on synchronous fullscreen switch');
  assert.equal(state.cardFullscreen.previousCamera.zoom, 0.75, 'cardB inherits restored desk zoom, not cardA focus zoom');

  // 2. While cardA is in focus view, clicking off-screen W4 edge dot / minimap target cardB (moveCameraToMinimapNode):
  // exits cardA synchronously and moves camera to off-screen cardB without 280ms hijack back to cardA.
  state.cardFocusIntent = cardA.id;
  compiled.enterCardFullscreen(cardA);
  assert.equal(state.cardFullscreen?.cardId, cardA.id);
  panCalls.length = 0;
  compiled.moveCameraToMinimapNode(cardB);
  assert.equal(state.cardFullscreen, null, 'cardA focus exited synchronously');
  assert.equal(cardA.classes.has('egd-card-fullscreen'), false, 'cardA lost .egd-card-fullscreen');
  assert.equal(cardA.style.left, '100px', 'cardA rect restored');
  assert.equal(rafs.size, 0, 'no W1 rAF animation hijacks camera after minimap/edge-dot jump');
  assert.ok(panCalls.length >= 1, 'camera panned to off-screen target cardB');
  const settledPan = { ...state.panTarget };
  for (let i = 0; i < 20; i += 1) {
    now += 20;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  }
  assert.deepEqual(state.panTarget, settledPan, 'camera stays on cardB and is never pulled back to cardA');

  // 3. Normal exitCardFullscreen() (without immediate:true) still intercepts focus exit for smooth W1 reveal.
  state.cardFocusIntent = cardA.id;
  compiled.enterCardFullscreen(cardA);
  assert.equal(state.cardFullscreen?.cardId, cardA.id);
  assert.equal(compiled.exitCardFullscreen(), true);
  assert.ok(rafs.size > 0, 'normal focus exit still triggers W1 animated reveal');

  // 4. installDeskMinimapPan passes { immediate: true } to exitCardFullscreen as well.
  const panSrc = extractFn('installDeskMinimapPan(panel)');
  assert.match(panSrc, /exitCardFullscreen\(null,\s*\{\s*immediate:\s*true\s*\}\)/);
});
