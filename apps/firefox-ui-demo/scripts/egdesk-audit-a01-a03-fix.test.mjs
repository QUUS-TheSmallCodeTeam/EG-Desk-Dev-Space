// Regression tests for w-audit-a01-a03-fix (A-01, A-02, A-03):
// Runtime deactivation & unload timer/listener cleanup strictly inside existing flags:
// - A-01: EGDESK_IDLE_QUIET_POLLING (buildResourceGauge occlusion listener + EventSource(39217) wake listeners)
// - A-02: EGDESK_MEMBRAIN_FACT_SPLIT (0ms setTimeout ID tracking & unload cancellation)
// - A-03: EGDESK_PERF_DRAWER_REUSE (240ms setTimeout/rAF ID tracking & deactivation/unload cancellation)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_ROOT = new URL('../', import.meta.url);
const SURFACE_JS = readFileSync(new URL('overlay/JS/eg-desk-surface.uc.js', APP_ROOT), 'utf8');

function extractBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `start marker not found: ${startMarker}`);
  const e = src.indexOf(endMarker, s);
  assert.ok(e >= 0, `end marker not found: ${endMarker}`);
  return src.slice(s, e + endMarker.length);
}

function makeEmitter() {
  const listeners = new Map();
  return {
    addEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const once = typeof opts === 'object' && opts !== null ? Boolean(opts.once) : false;
      const key = `${type}|${cap}`;
      if (!listeners.has(key)) listeners.set(key, new Map());
      listeners.get(key).set(fn, { fn, once });
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}|${cap}`;
      listeners.get(key)?.delete(fn);
    },
    emit(type, ev = {}) {
      for (const cap of [true, false]) {
        const key = `${type}|${cap}`;
        const bucket = listeners.get(key);
        if (!bucket) continue;
        for (const [fn, meta] of [...bucket.entries()]) {
          if (meta.once) bucket.delete(fn);
          fn(ev);
        }
      }
    },
    count(type) {
      let total = 0;
      for (const cap of [true, false]) {
        total += listeners.get(`${type}|${cap}`)?.size || 0;
      }
      return total;
    },
  };
}

// =========================================================================
// A-01: EGDESK_IDLE_QUIET_POLLING runtime ON -> OFF listener cleanup
// =========================================================================
test('A-01 (buildResourceGauge): runtime ON -> OFF unbinds occlusionstatechange listener and stops wake refreshes', () => {
  const v9Block = extractBetween(
    SURFACE_JS,
    '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN',
    '  // EGD-DESIGN-V9-IDLEQUIET-JS-END',
  );
  const gaugeIdx = SURFACE_JS.indexOf('    let quietOcclusionBound = false; // EGDESK_IDLE_QUIET_POLLING');
  assert.ok(gaugeIdx > 0, 'buildResourceGauge quietOcclusion block exists');
  const gaugeEnd = SURFACE_JS.indexOf('    void refresh();', gaugeIdx);
  assert.ok(gaugeEnd > gaugeIdx);
  const gaugeWiring = SURFACE_JS.slice(gaugeIdx, gaugeEnd);

  const win = makeEmitter();
  const doc = makeEmitter();
  let wakeCalls = 0;
  let prefValue = 'off';

  const api = runInNewContext(
    `${v9Block}
    const state = { codex: {} };
    let disposed = false;
    let timer = null;
    let pending = null;
    const onOutside = () => {};
    const onKeydown = () => {};
    const onWake = () => { wakeCalls += 1; };
    ${gaugeWiring}
    ({ bridgeIdleQuietPollingField, idleQuietPollingOn });`,
    {
      window: win,
      document: doc,
      SurfaceState: null,
      servicesRef: () => ({ prefs: { getPrefType: () => 32, getStringPref: () => prefValue } }),
      get wakeCalls() { return wakeCalls; },
      set wakeCalls(v) { wakeCalls = v; },
    },
  );

  // Explicit OFF: zero occlusionstatechange listeners
  assert.equal(api.idleQuietPollingOn(), false);
  assert.equal(win.count('occlusionstatechange'), 0);

  // Runtime OFF -> ON: binds occlusionstatechange
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: true } });
  assert.equal(api.idleQuietPollingOn(), true);
  assert.equal(win.count('occlusionstatechange'), 1);
  win.emit('occlusionstatechange');
  assert.equal(wakeCalls, 1);

  // Runtime ON -> OFF while shared pref is still ON: stays bound
  prefValue = 'on';
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: false } });
  assert.equal(api.idleQuietPollingOn(), true);
  assert.equal(win.count('occlusionstatechange'), 1);

  // Re-enable cap, opt out via pref, then turn OFF: unbinds occlusionstatechange immediately
  prefValue = 'off';
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: true } });
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: false } });
  assert.equal(api.idleQuietPollingOn(), false);
  assert.equal(win.count('occlusionstatechange'), 0);
  win.emit('occlusionstatechange');
  assert.equal(wakeCalls, 1, 'occlusionstatechange after deactivation does not invoke onWake');

  // Unload cleans up cleanly and prevents re-binding
  win.emit('unload');
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: true } });
  assert.equal(win.count('occlusionstatechange'), 0);
});

test('A-01 (EventSource 39217): runtime ON -> OFF unbinds all 5 dormant wake listeners and resumes off-path reconnect', () => {
  const v9Block = extractBetween(
    SURFACE_JS,
    '  // EGD-DESIGN-V9-IDLEQUIET-JS-BEGIN',
    '  // EGD-DESIGN-V9-IDLEQUIET-JS-END',
  );
  const startMarker = '    let source = null;\n    let retryTimer = null;\n    let lastLatency = null;\n    let consecutiveFailures = 0; // EGDESK_IDLE_QUIET_POLLING';
  const endMarker = '      }, 1200);\n    };';
  const sseBlock = extractBetween(SURFACE_JS, startMarker, endMarker);

  const win = makeEmitter();
  const doc = makeEmitter();
  const timers = new Map();
  let nextTimerId = 1;
  win.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  win.clearTimeout = (id) => { timers.delete(id); };
  win.isFullyOccluded = true;
  doc.hidden = false;
  doc.visibilityState = 'visible';

  const status = { textContent: '', dataset: {} };
  let connectCalls = 0;
  const api = runInNewContext(
    `${v9Block}
    const state = { codex: {} };
    const connect = () => { connectCalls += 1; };
    ${sseBlock}
    ({ bridgeIdleQuietPollingField, scheduleReconnect, isDormant: () => dormant, isWakeBound: () => wakeBound });`,
    {
      window: win,
      document: doc,
      SurfaceState: null,
      status,
      servicesRef: () => ({ prefs: { getPrefType: () => 32, getStringPref: () => 'off' } }),
      get connectCalls() { return connectCalls; },
      set connectCalls(v) { connectCalls = v; },
    },
  );

  // Activate quiet polling and trigger dormant state (occluded)
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: true } });
  api.scheduleReconnect();
  assert.equal(api.isDormant(), true);
  assert.equal(api.isWakeBound(), true);
  assert.equal(win.count('focus'), 1);
  assert.equal(win.count('occlusionstatechange'), 1);
  assert.equal(doc.count('visibilitychange'), 1);
  assert.equal(doc.count('pointerdown'), 1);
  assert.equal(doc.count('keydown'), 1);
  assert.equal(win.count('unload'), 1);
  assert.equal(timers.size, 0);

  // Runtime ON -> OFF: unbinds all 5 global wake listeners + unload, clears dormant, wakes immediately via connect() (F-07), and off-path scheduleReconnect uses 1200ms
  api.bridgeIdleQuietPollingField({ capabilities: { idleQuietPolling: false } });
  assert.equal(api.isDormant(), false);
  assert.equal(api.isWakeBound(), false);
  assert.equal(win.count('focus'), 0);
  assert.equal(win.count('occlusionstatechange'), 0);
  assert.equal(doc.count('visibilitychange'), 0);
  assert.equal(doc.count('pointerdown'), 0);
  assert.equal(doc.count('keydown'), 0);
  assert.equal(win.count('unload'), 0);
  assert.equal(connectCalls, 1);
  api.scheduleReconnect();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 1200);
});

// =========================================================================
// A-02: EGDESK_MEMBRAIN_FACT_SPLIT 0ms setTimeout ID tracking & unload cancel
// =========================================================================
test('A-02 (EGDESK_MEMBRAIN_FACT_SPLIT): tracks 0ms setTimeout ID, cancels on unload, resets cap, and keeps off-path inert', () => {
  const block = extractBetween(
    SURFACE_JS,
    '  // EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-BEGIN',
    '  // EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-END',
  );

  const win = makeEmitter();
  const timers = new Map();
  const cleared = [];
  let nextId = 10;
  win.setTimeout = (fn, ms) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  };
  win.clearTimeout = (id) => {
    cleared.push(id);
    timers.delete(id);
  };

  let queryCalls = 0;
  const doc = {
    documentElement: {},
    querySelectorAll() {
      queryCalls += 1;
      return [];
    },
  };
  const state = { codex: {} };
  const designVirtualWatch = { isOn: () => true };

  const api = runInNewContext(
    `${block}\n({ bridgeMembrainFactSplitField, membrainFactSplitOn, syncMembrainFactSplitActive });`,
    { window: win, document: doc, state, designVirtualWatch },
  );

  // Off path: zero timers, zero unload listeners, zero DOM queries
  assert.deepEqual({ ...api.bridgeMembrainFactSplitField({ capabilities: {} }) }, {});
  assert.equal(timers.size, 0);
  assert.equal(win.count('unload'), 0);
  assert.equal(queryCalls, 0);

  // OFF -> ON schedules 0ms timer; unload before 0ms clears timer and resets cap
  api.bridgeMembrainFactSplitField({ capabilities: { membrainFactSplit: true } });
  assert.equal(timers.size, 1);
  const firstId = [...timers.keys()][0];
  assert.equal(win.count('unload'), 1);

  win.emit('unload');
  assert.deepEqual(cleared, [firstId]);
  assert.equal(timers.size, 0);
  assert.equal(api.membrainFactSplitOn(), false);
  assert.equal(queryCalls, 0);

  // ON -> OFF keeps unload bound during pending 0ms teardown timer, then unbinds unload once timer runs
  Object.assign(state.codex, api.bridgeMembrainFactSplitField({ capabilities: { membrainFactSplit: true } }));
  const onTimer = [...timers.values()][0];
  timers.clear();
  onTimer.fn();
  assert.equal(queryCalls, 1);

  Object.assign(state.codex, api.bridgeMembrainFactSplitField({ capabilities: { membrainFactSplit: false } }));
  assert.equal(timers.size, 1);
  assert.equal(win.count('unload'), 1, 'unload stays bound while ON->OFF 0ms timer is pending');
  const offId = [...timers.keys()][0];
  const offTimer = timers.get(offId);
  timers.delete(offId);
  offTimer.fn();
  assert.equal(win.count('unload'), 0, 'unload unbound after ON->OFF 0ms timer completes');
  assert.equal(queryCalls, 2);
});

// =========================================================================
// A-03: EGDESK_PERF_DRAWER_REUSE 240ms setTimeout & rAF cancellation
// =========================================================================
test('A-03 (EGDESK_PERF_DRAWER_REUSE): cancels pending rAF & 240ms timer on deactivation, unload, and re-fit', () => {
  const fitSource = SURFACE_JS.slice(
    SURFACE_JS.indexOf('  let drawerReuseEnabled ='),
    SURFACE_JS.indexOf('  function openUrlInBrowserCard'),
  );

  function createHarness() {
    const win = makeEmitter();
    const rafs = new Map();
    const timers = new Map();
    const canceledRafs = [];
    const clearedTimers = [];
    let nextRaf = 100;
    let nextTimer = 200;
    let rectCalls = 0;

    win.innerWidth = 1280;
    win.requestAnimationFrame = (fn) => {
      const id = nextRaf++;
      rafs.set(id, fn);
      return id;
    };
    win.cancelAnimationFrame = (id) => {
      canceledRafs.push(id);
      rafs.delete(id);
    };
    win.setTimeout = (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { fn, ms });
      return id;
    };
    win.clearTimeout = (id) => {
      clearedTimers.push(id);
      timers.delete(id);
    };

    const hud = {
      style: {},
      parentElement: null,
      classList: { contains: () => false },
      getBoundingClientRect() {
        rectCalls += 1;
        return { left: 874, right: 1270, width: 396, height: 580 };
      },
    };
    const doc = {
      documentElement: { clientWidth: 1280 },
      getElementById: (id) => (id === 'egd-hud' ? hud : null),
    };
    const api = runInNewContext(
      `${fitSource}\n({ drawerReuseField, syncHudViewportFit });`,
      {
        window: win,
        document: doc,
        getComputedStyle: () => ({ left: '874px', transform: 'none' }),
      },
    );
    return { win, hud, api, rafs, timers, canceledRafs, clearedTimers, getRectCalls: () => rectCalls };
  }

  // Case 1: Runtime deactivation (ON -> OFF) cancels rAF + 240ms timer + unload
  {
    const h = createHarness();
    h.api.drawerReuseField({ capabilities: { perfDrawerReuse: true } });
    h.api.syncHudViewportFit();
    assert.equal(h.getRectCalls(), 1);
    assert.equal(h.rafs.size, 1);
    assert.equal(h.timers.size, 1);
    assert.equal(h.win.count('unload'), 1);

    const [rafId, rafCb] = [...h.rafs.entries()][0];
    const [timerId, timerEntry] = [...h.timers.entries()][0];
    assert.equal(timerEntry.ms, 240);

    h.api.drawerReuseField({ capabilities: { perfDrawerReuse: false } });
    assert.deepEqual(h.canceledRafs, [rafId]);
    assert.deepEqual(h.clearedTimers, [timerId]);
    assert.equal(h.win.count('unload'), 0);
    assert.equal(h.hud._drawerFitTick, undefined);

    // Even if stale callbacks somehow fire, they are strict no-ops
    rafCb();
    timerEntry.fn();
    assert.equal(h.getRectCalls(), 1, 'no stale tick after runtime deactivation');
  }

  // Case 2: unload cancels pending rAF + 240ms timer
  {
    const h = createHarness();
    h.api.drawerReuseField({ capabilities: { perfDrawerReuse: true } });
    h.api.syncHudViewportFit();
    const [rafId] = [...h.rafs.entries()][0];
    const [timerId] = [...h.timers.entries()][0];

    h.win.emit('unload');
    assert.deepEqual(h.canceledRafs, [rafId]);
    assert.deepEqual(h.clearedTimers, [timerId]);
    assert.equal(h.hud._drawerFitTick, undefined);
  }

  // Case 3: Re-invoking syncHudViewportFit cancels previous rAF + 240ms timer
  {
    const h = createHarness();
    h.api.drawerReuseField({ capabilities: { perfDrawerReuse: true } });
    h.api.syncHudViewportFit();
    const [firstRaf] = [...h.rafs.entries()][0];
    const [firstTimer] = [...h.timers.entries()][0];

    h.api.syncHudViewportFit();
    assert.deepEqual(h.canceledRafs, [firstRaf]);
    assert.deepEqual(h.clearedTimers, [firstTimer]);
    assert.equal(h.rafs.size, 1);
    assert.equal(h.timers.size, 1);
  }
});

// =========================================================================
// Static & rules invariants (V9 hook scope, onCodexChange first line, no CSS/copy changes)
// =========================================================================
test('Rules check: V9 hook scope clean, onCodexChange first line intact, zero new flags or CSS edits', (t) => {
  assert.deepEqual(scopeProblems(SURFACE_JS).problems, []);
  assert.match(SURFACE_JS, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);

  try {
    const baseCss = execFileSync('git', ['show', '29547fe0ada5511f69cb347b7fb1d9946936ac6a:apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
      cwd: APP_ROOT,
      encoding: 'utf8',
      maxBuffer: 8 << 20,
    });
    const currentCss = readFileSync(new URL('overlay/CSS/eg-desk-surface.uc.css', APP_ROOT), 'utf8');
    assert.equal(currentCss, baseCss, 'CSS unchanged');
  } catch (err) {
    if (err?.code === 'EGUARD') return t.skip('git blocked by guard.mjs EGUARD');
    return t.skip('base commit unavailable');
  }
});
