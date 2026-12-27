// 임시 이름 (Lane PERFBATCH): EGDESK_PERF_SETTLE_DEFER (capability perfSettleDefer, default off).
// The camera batch stall timer must not force the exact settle render while the next glide frame is still scheduled in a
// visible window (a late frame is not a stopped frame). Off: byte-for-byte the previous behavior (negative control against
// the base commit). On: bounded waiting, same settled pose.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const BASE_COMMIT = '9bb947ee'; // 임시 이름 (Lane PERFBATCH): the verified commit this lane started from
const overlay = 'overlay/JS/eg-desk-surface.uc.js';
const current = fs.readFileSync(new URL('../' + overlay, import.meta.url), 'utf8');
const bridgeText = fs.readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
// 9bb947ee exists only in the integration history; the published history carries the same uc.js at 40566c10 (publish rewrite, identical blob),
// so a public clone reads the same base there. Neither commit present = the original error, never a skip.
const BASE_COMMIT_PUBLIC = '40566c10';
const show = (sha, file) => {
  const revs = sha === BASE_COMMIT ? [BASE_COMMIT, BASE_COMMIT_PUBLIC] : [sha];
  let lastError;
  for (const rev of revs) {
    try { return execFileSync('git', ['show', `${rev}:apps/firefox-ui-demo/${file}`], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { lastError = error; }
  }
  throw lastError;
};
const gitOnly = check => t => {
  try { check(t); } catch (error) {
    if (error?.code !== 'EGUARD') throw error;
    t.skip('git is blocked by the test guard');
  }
};
function section(s, start, end, from = 0) {
  const a = s.indexOf(start, from), b = s.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return s.slice(a, b);
}
// The Desk slides by the time passed: a picture that comes late makes up for the ones missed (egdesk-r1224-desk-slides.test.mjs).
// The base commit is read with that one change, so everything else is still compared with it.
const slidesByTime = src => {
  const put = (text, from, to) => { assert.equal(text.split(from).length, 2, from); return text.replace(from, () => to); };
  const settled = '      const settled = Math.abs(panDx) < 0.25 && Math.abs(panDy) < 0.25 && Math.abs(zoomDelta) < zoomTolerance;\n';
  return put(put(put(src, '      state.pan.x += panDx * PAN_SMOOTHING;\n      state.pan.y += panDy * PAN_SMOOTHING;\n      state.zoom += zoomDelta * ZOOM_SMOOTHING;\n',
    section(current, '      // A picture that comes late', '\n      const zoomTolerance')), settled, `${settled}      glideAt = settled ? 0 : now;\n`),
  '    const scheduleAnimate = () => {\n', '    let glideAt = 0;\n    const scheduleAnimate = () => {\n      if (!frame) glideAt = 0;\n');
};
const CAMERA_STALL_MS = 140;
const SMALL_STEP = { dx: 2.3, dy: 1.15 }; // a slow trackpad-like pan: the glide stays within the 12 px snap window of its moving target

// ---- A deterministic event loop: one main thread, a clock, timers and vsync-aligned animation frames. ----
// Overdue timers run before a due animation frame (the worst case for the stall timer).
function makeLoop() {
  const clock = { t: 0 };
  const timers = new Map(); let timerSeq = 0;
  const frames = new Map(); let frameSeq = 0;
  const listeners = [];
  const window = {
    innerWidth: 1280, innerHeight: 720,
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { due: clock.t + Math.max(0, ms || 0), seq: id, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = ++frameSeq; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener(...args) { listeners.push(args); }, removeEventListener() {},
  };
  const VSYNC = 1000 / 60;
  const nextVsync = () => (Math.floor(clock.t / VSYNC + 1e-9) + 1) * VSYNC;
  // Runs until both queues are empty or the step budget ends. beforeFrame(i) runs at the start of each refresh tick.
  function drain({ beforeFrame = () => {}, maxSteps = 4000 } = {}) {
    let refresh = 0;
    for (let step = 0; step < maxSteps; step++) {
      const dueTimers = [...timers.entries()].filter(([, x]) => x.due <= clock.t).sort((a, b) => a[1].due - b[1].due || a[1].seq - b[1].seq);
      if (dueTimers.length) { const [id, x] = dueTimers[0]; timers.delete(id); x.fn(); continue; }
      const nextTimer = Math.min(...[...timers.values()].map(x => x.due), Infinity);
      const vs = frames.size ? nextVsync() : Infinity;
      if (!Number.isFinite(nextTimer) && !Number.isFinite(vs)) return refresh;
      if (nextTimer < vs) { clock.t = nextTimer; continue; }
      clock.t = vs;
      beforeFrame(refresh++);
      const batch = [...frames.entries()]; frames.clear();
      for (const [, fn] of batch) fn();
    }
    throw new Error('event loop did not drain');
  }
  return { clock, window, drain, timers, frames };
}

// Production animateToTargets, scheduleAnimate and apply, with the production camera batch block.
// cost.frame: main-thread work of every apply (ms); cost.render: extra work of an exact (non-batch) projection render.
function buildCamera(src, { batch = true, defer = false, cost = { frame: 0, render: 0 }, hidden = false } = {}) {
  const loop = makeLoop();
  const trace = [];
  const document = { hidden, getElementById: () => null, activeElement: null };
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, zoom: 0.3, zoomTarget: 0.3, surface: {}, agenda: {}, codex: {} };
  const node = () => ({ style: { setProperty() {} }, dataset: {}, classList: { contains: () => false, add() {}, remove() {} }, textContent: '' });
  const layer = node(), viewport = node(), zoomValue = node();
  const noop = () => {};
  const ctx = {
    state, window: loop.window, document, performance: { now: () => loop.clock.t }, SurfaceState, layer, viewport, zoomValue,
    syncReturnButton: noop, scheduleEdgeDots: noop, syncCardFullscreenLayout: noop, refreshDeskMinimap: noop, scheduleViewportBoardSync: noop,
    ambientChromeScheduleSync: noop, PAN_SMOOTHING: 0.24, ZOOM_SMOOTHING: 0.22,
    advance: ms => { loop.clock.t += ms; }, trace, cost,
  };
  const block = section(src, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const camera = section(src, '    function apply() {\n      ', '    const setCanvasPanTarget =');
  const body = `${block}
    let edgeDotsFrame = 0;
    const renderEdgeDots = () => { trace.push(['dots', Math.round(performance.now() * 1000) / 1000]); };
    // The exact projection render returns early during batch motion (as the production render does).
    state.renderSemanticProjections = () => {
      if (cameraBatchMoving) return;
      trace.push(['exact', Math.round(performance.now() * 1000) / 1000, Math.round(state.pan.x * 1000) / 1000, Math.round(state.pan.y * 1000) / 1000]);
      advance(cost.render);
    };
    state.cardChromeLayer = { syncCameraNow: () => advance(cost.frame) };
    ${camera}
    bridgeCameraBatchField({ capabilities: { perfCameraBatch: ${batch}, perfSettleDefer: ${defer} } });
    return { animateToTargets, scheduleAnimate, apply, frame: () => frame, moving: () => cameraBatchMoving,
      bridge: bridgeCameraBatchField, end: () => { if (cameraBatchMoving) cameraBatchEnd(); } };`;
  const api = Function(...Object.keys(ctx), body)(...Object.values(ctx));
  return { ...api, loop, trace, state };
}

// The bench's wheel pan: its own animation-frame chain sends one wheel event per frame for `frames` frames
// (30 one way, 30 back), independent of the camera's frame; then the glide settles.
function wheelPan(cam, { frames = 60, dx = 18 * 1.15, dy = 12 * 1.15 } = {}) {
  let i = 0;
  const drive = () => {
    if (i >= frames) return;
    const sign = i < frames / 2 ? 1 : -1;
    cam.state.panTarget.x -= sign * dx;
    cam.state.panTarget.y -= sign * dy;
    i += 1;
    cam.scheduleAnimate();
    cam.loop.window.requestAnimationFrame(drive);
  };
  cam.loop.window.requestAnimationFrame(drive);
  cam.loop.drain();
  assert.equal(i, frames, 'every wheel event was sent');
  return { final: [cam.state.pan.x, cam.state.pan.y, cam.state.zoom], target: [cam.state.panTarget.x, cam.state.panTarget.y, cam.state.zoomTarget] };
}

test('bridge: perfSettleDefer is listed only for EGDESK_PERF_SETTLE_DEFER=on (default off), and the engine check names the flag', () => {
  const lines = bridgeText.split('\n').map(line => line.trim()).filter(line => line.includes('perfSettleDefer'));
  assert.deepEqual(lines, ["...(process.env.EGDESK_PERF_SETTLE_DEFER === 'on' ? { perfSettleDefer: true } : {}),"]);
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_SETTLE_DEFER'));
  // The screen reads the key only inside the camera batch bridge field.
  const reads = current.split('\n').filter(line => line.includes('capabilities?.perfSettleDefer'));
  assert.equal(reads.length, 1);
  assert.match(section(current, '  function bridgeCameraBatchField(', '\n  }'), /perfSettleDeferEnabled = bridgeState\?\.capabilities\?\.perfSettleDefer === true;/);
});

test('off (negative control): a late frame still forces the stall settle, exactly as on the base commit', gitOnly(t => {
  const base = slidesByTime(show(BASE_COMMIT, overlay));
  for (const cost of [{ frame: 160, render: 60 }, { frame: 90, render: 120 }, { frame: 5, render: 5 }]) {
    for (const step of [{}, SMALL_STEP]) {
      const ref = buildCamera(base, { cost }), off = buildCamera(current, { cost });
      const a = wheelPan(ref, step), b = wheelPan(off, step);
      assert.deepEqual(off.trace, ref.trace, 'off path trace equals the base commit trace');
      assert.deepEqual(b, a);
      t.diagnostic(JSON.stringify({ cost, step, exact: off.trace.filter(e => e[0] === 'exact').length }));
    }
  }
  // Positive controls for the defect: slow frames (> 140 ms) keep forcing exact settle renders in the middle of the gesture,
  // and with small steady steps a slow frame (>= 60 ms) near the moving target snaps and renders exactly again and again.
  const slow = buildCamera(current, { cost: { frame: 160, render: 60 } });
  wheelPan(slow);
  assert.ok(slow.trace.filter(e => e[0] === 'exact').length >= 10, 'stall settles repeat while input continues (off)');
  const small = buildCamera(current, { cost: { frame: 70, render: 60 } });
  wheelPan(small, SMALL_STEP);
  assert.ok(small.trace.filter(e => e[0] === 'exact').length >= 10, 'near-target snaps repeat while small input continues (off)');
}));

test('on: a late but scheduled glide frame does not force the settle; the settled pose is the same', () => {
  // Frames slower than the 140 ms stall period: off settles mid-gesture again and again, on does not.
  for (const cost of [{ frame: 160, render: 60 }, { frame: 200, render: 200 }, { frame: 150, render: 0 }]) {
    const off = buildCamera(current, { cost }), on = buildCamera(current, { cost, defer: true });
    const a = wheelPan(off), b = wheelPan(on);
    assert.deepEqual(b.final, a.final, 'same settled pose');
    assert.deepEqual(b.final, b.target, 'settled at the target');
    const exactOff = off.trace.filter(e => e[0] === 'exact'), exactOn = on.trace.filter(e => e[0] === 'exact');
    assert.ok(exactOff.length > exactOn.length, `fewer exact renders on (${exactOn.length}) than off (${exactOff.length})`);
    assert.ok(exactOn.length <= 2, `on: only the final settle (and at most one direction-change snap) renders exactly (${exactOn.length})`);
    assert.deepEqual(exactOn.at(-1).slice(2), exactOff.at(-1).slice(2), 'last exact render at the same pose');
    assert.equal(on.moving(), false);
    assert.equal(on.loop.timers.size, 0);
  }
  // Frames faster than 60 ms reach neither the stall timer nor the slow-frame snap: on and off are identical.
  const fastOff = buildCamera(current, { cost: { frame: 4, render: 4 } }), fastOn = buildCamera(current, { cost: { frame: 4, render: 4 }, defer: true });
  assert.deepEqual(wheelPan(fastOn), wheelPan(fastOff));
  assert.deepEqual(fastOn.trace, fastOff.trace);
  // 90 ms frames: no stall, but the reversal snap of the moving target is skipped on; same settled pose, never more exact renders.
  const midOff = buildCamera(current, { cost: { frame: 90, render: 120 } }), midOn = buildCamera(current, { cost: { frame: 90, render: 120 }, defer: true });
  assert.deepEqual(wheelPan(midOn), wheelPan(midOff));
  assert.ok(midOn.trace.filter(e => e[0] === 'exact').length <= midOff.trace.filter(e => e[0] === 'exact').length);
});

test('on: small steady input near the target keeps gliding; the snap waits until the target stops; same settled pose', t => {
  for (const cost of [{ frame: 70, render: 60 }, { frame: 100, render: 100 }, { frame: 160, render: 60 }]) {
    const off = buildCamera(current, { cost }), on = buildCamera(current, { cost, defer: true });
    const a = wheelPan(off, SMALL_STEP), b = wheelPan(on, SMALL_STEP);
    assert.deepEqual(b.final, a.final, 'same settled pose');
    assert.deepEqual(b.final, b.target);
    const exactOff = off.trace.filter(e => e[0] === 'exact'), exactOn = on.trace.filter(e => e[0] === 'exact');
    t.diagnostic(JSON.stringify({ cost, exactOff: exactOff.length, exactOn: exactOn.length }));
    assert.ok(exactOn.length <= 2 && exactOn.length < exactOff.length, `on ${exactOn.length} vs off ${exactOff.length}`);
    assert.deepEqual(exactOn.at(-1).slice(2), exactOff.at(-1).slice(2), 'last exact render at the same pose');
  }
});

// cameraBatchTick alone: bounded waiting, hidden window, no scheduled frame, a frame that arrives, and batch end.
function tickHarness(src, { defer = true } = {}) {
  const loop = makeLoop();
  const document = { hidden: false, getElementById: () => null };
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: -400, y: 0 }, zoom: 0.3, zoomTarget: 0.3, surface: {}, agenda: {}, codex: {} };
  const block = section(src, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END');
  const api = Function('state', 'window', 'document', 'performance', 'SurfaceState', 'ambientChromeScheduleSync', `${block}
    bridgeCameraBatchField({ capabilities: { perfCameraBatch: true, perfSettleDefer: ${defer} } });
    return { tick: cameraBatchTick, moving: () => cameraBatchMoving, bridge: bridgeCameraBatchField, end: cameraBatchEnd };`)(
    state, loop.window, document, { now: () => loop.clock.t }, SurfaceState, () => {});
  return { ...api, loop, document, state };
}
const advanceTo = (h, t) => { while (true) { const due = [...h.loop.timers.entries()].sort((a, b) => a[1].due - b[1].due)[0]; if (!due || due[1].due > t) break; h.loop.clock.t = due[1].due; h.loop.timers.delete(due[0]); due[1].fn(); } h.loop.clock.t = t; };

test('on: the stall timer waits at most 3 more periods while a frame is scheduled, then settles as before', () => {
  const h = tickHarness(current);
  const settles = [];
  let pending = true;
  assert.equal(h.tick(false, () => {}, () => settles.push(h.loop.clock.t), () => pending), false);
  assert.equal(h.moving(), true);
  advanceTo(h, CAMERA_STALL_MS * 4 - 1);
  assert.deepEqual(settles, [], 'three deferrals while the frame is scheduled');
  advanceTo(h, CAMERA_STALL_MS * 4);
  assert.deepEqual(settles, [CAMERA_STALL_MS * 4], 'the fourth period settles (bounded)');
  // A frame that is no longer scheduled settles at the first period, as off does.
  const h2 = tickHarness(current), s2 = [];
  h2.tick(false, () => {}, () => s2.push(h2.loop.clock.t), () => false);
  advanceTo(h2, 1000);
  assert.deepEqual(s2, [CAMERA_STALL_MS]);
  // A window that became hidden during the glide settles at the first period.
  const h3 = tickHarness(current), s3 = [];
  h3.tick(false, () => {}, () => s3.push(h3.loop.clock.t), () => true);
  assert.equal(h3.moving(), true);
  h3.document.hidden = true;
  advanceTo(h3, 1000);
  assert.deepEqual(s3, [CAMERA_STALL_MS]);
  // No isFramePending callback (another caller): settles at the first period.
  const h4 = tickHarness(current), s4 = [];
  h4.tick(false, () => {}, () => s4.push(h4.loop.clock.t));
  advanceTo(h4, 1000);
  assert.deepEqual(s4, [CAMERA_STALL_MS]);
  pending = false;
});

test('on: an arriving frame restarts the wait; batch end or turning the flag off stops or restores the old settle', () => {
  const h = tickHarness(current), settles = [];
  const settle = () => settles.push(h.loop.clock.t);
  h.tick(false, () => {}, settle, () => true);
  advanceTo(h, 300); // two deferrals
  h.tick(false, () => {}, settle, () => true); // frame arrives at 300: count resets, timer re-armed
  advanceTo(h, 300 + CAMERA_STALL_MS * 4 - 1);
  assert.deepEqual(settles, []);
  advanceTo(h, 300 + CAMERA_STALL_MS * 4);
  assert.deepEqual(settles, [300 + CAMERA_STALL_MS * 4]);
  // Batch end clears a deferred timer.
  const h2 = tickHarness(current), s2 = [];
  h2.tick(false, () => {}, () => s2.push(h2.loop.clock.t), () => true);
  advanceTo(h2, 200);
  h2.end();
  advanceTo(h2, 2000);
  assert.deepEqual(s2, []);
  assert.equal(h2.loop.timers.size, 0);
  // Turning the flag off while waiting: the next period settles at once.
  const h3 = tickHarness(current), s3 = [];
  h3.tick(false, () => {}, () => s3.push(h3.loop.clock.t), () => true);
  advanceTo(h3, 200);
  h3.bridge({ capabilities: { perfCameraBatch: true } });
  advanceTo(h3, 2000);
  assert.deepEqual(s3, [CAMERA_STALL_MS * 2]);
});

test('on: a slow frame near the target snaps only when the target did not move since the previous batch frame', () => {
  for (const defer of [false, true]) {
    const h = tickHarness(current, { defer });
    h.state.panTarget = { x: -5, y: 0 }; h.state.pan = { x: 0, y: 0 };
    assert.equal(h.tick(false, () => {}, () => {}, () => true), false); // starts the batch (no previous frame)
    h.loop.clock.t = 100;
    h.state.panTarget.x = -7; // new input since the previous batch frame
    assert.equal(h.tick(false, () => {}, () => {}, () => true), !defer, defer ? 'on: the moving target keeps the batch' : 'off: snaps as before');
    if (!defer) { assert.equal(h.state.pan.x, -7); continue; }
    assert.equal(h.moving(), true);
    h.loop.clock.t = 200; // no new input: the next slow frame near the target snaps
    assert.equal(h.tick(false, () => {}, () => {}, () => true), true);
    assert.equal(h.state.pan.x, -7);
    assert.equal(h.moving(), false);
  }
});

test('off: cameraBatchTick ignores isFramePending and settles at the first period', () => {
  const h = tickHarness(current, { defer: false }), settles = [];
  let asked = 0;
  h.tick(false, () => {}, () => settles.push(h.loop.clock.t), () => { asked++; return true; });
  advanceTo(h, 1000);
  assert.deepEqual(settles, [CAMERA_STALL_MS]);
  assert.equal(asked, 0, 'the off path never reads the frame state');
});

test('animateToTargets hands the stall timer the scheduled-frame check (frame !== 0)', () => {
  const animate = section(current, '    const animateToTargets = () => {', '    const scheduleAnimate =');
  assert.match(animate, /apply\(\); \/\/ settle fallback\n {8}\}, \(\) => frame !== 0\);/);
  assert.match(section(current, '  function cameraBatchTick(', '\n  }'), /function cameraBatchTick\(settled, renderDots, onStallSettle, isFramePending\)/);
});
