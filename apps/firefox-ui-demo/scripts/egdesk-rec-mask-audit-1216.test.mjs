// 임시 이름(승인 대기): egdesk-rec-mask-audit-1216.test.mjs
// Round 20261216 Lane recording-mask-hud-audit-1216 — Pure-Node regression suite &
// negative/mutation controls for EG-Desk recording mask, screenshot mask, screen labels/map,
// recording camera, recording HUD, record status, screen recorder, and timeline coordinator/actors.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import {
  RECORDING_MASK_DEFAULTS,
  collectWindowMaskBoxes,
  createRecordingMaskProducer,
} from '../overlay/resources/EGDeskRecordingMask.sys.mjs';
import {
  cardCoverBoxes,
  createScreenRecorder,
  scaleBoxes,
} from '../overlay/resources/EGDeskScreenRecorder.sys.mjs';
import {
  createRecordingHudController,
} from '../overlay/resources/EGDeskRecordingHud.sys.mjs';
import {
  RECORD_STATUS_INITIAL,
  nextRecordStatus,
  recordClock,
  recordStatusView,
} from '../overlay/resources/EGDeskRecordStatus.sys.mjs';
import {
  SCREEN_MAP_LIMITS,
  buildScreenSummary,
  readScreenSummary,
} from '../overlay/resources/EGDeskScreenMap.sys.mjs';
import * as ScreenLabels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';
import {
  RECORDING_CAMERA_PREF,
  RECORDING_CAMERA_STATES,
  createRecordingCameraController,
} from '../overlay/resources/EGDeskRecordingCamera.sys.mjs';
import {
  createRecordingTimelineController,
} from '../overlay/resources/EGDeskRecordingTimeline.sys.mjs';
import {
  EGDeskRecordingTimelineParent,
  registerTimelineParentController,
} from '../overlay/resources/EGDeskRecordingTimelineParent.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESOURCES_DIR = path.join(APP_DIR, 'overlay', 'resources');

// Register synchronous resolve hook so pure Node tests can load chrome://userchrome/content/* actors directly.
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('chrome://userchrome/content/')) {
      const rel = specifier.slice('chrome://userchrome/content/'.length);
      return {
        shortCircuit: true,
        url: pathToFileURL(path.join(RESOURCES_DIR, rel)).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const validReport = (regions = [], viewport = { width: 400, height: 300 }) => ({
  complete: true,
  incompleteReason: null,
  documentId: 'doc-audit-1',
  revision: 1,
  viewport,
  regions,
});

const validMetrics = {
  screenX: 40,
  screenY: 30,
  mozInnerScreenX: 40,
  mozInnerScreenY: 30,
  innerWidth: 1200,
  innerHeight: 800,
  outerWidth: 1200,
  outerHeight: 800,
  devicePixelRatio: 2,
  screen: { left: 0, top: 0, width: 1512, height: 982 },
};

// ── RMA-01: EGDeskScreenshotMask prototype-key crash ────────────────────────

test('RMA-01 (EGDeskScreenshotMask): prototype-key region.kind fails closed without throwing TypeError', () => {
  for (const kind of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
    const rep = validReport([
      { kind, reason: 'password', rect: { left: 10, top: 10, width: 100, height: 20 } },
    ]);
    assert.deepEqual(
      ScreenshotMask.normalizeMaskReport(rep),
      { ok: false, reason: 'mask-unavailable' },
      `normalizeMaskReport must fail closed for kind=${kind}`,
    );
    assert.deepEqual(
      ScreenshotMask.screenshotDecision({ before: rep, after: rep, image: { width: 400, height: 300 } }),
      { send: false, reason: 'mask-unavailable' },
      `screenshotDecision must fail closed for kind=${kind}`,
    );
    const policy = ScreenshotMask.previewThumbnailPolicy({ url: 'https://example.test/page', maskReport: rep });
    assert.equal(policy.allowSnapshot, false);
    assert.equal(policy.sensitive, true);
    assert.equal(policy.reason, 'mask-unavailable');
  }

  // Positive/benign control: genuine sensitive-field region still validates and masks.
  const good = validReport([
    { kind: 'sensitive-field', reason: 'password', rect: { left: 10, top: 10, width: 100, height: 20 } },
  ]);
  const norm = ScreenshotMask.normalizeMaskReport(good);
  assert.equal(norm.ok, true);
  assert.equal(norm.report.regions.length, 1);
});

// ── RMA-02: EGDeskScreenshotMask scaleMasks negative/zero dims fail-open ────

test('RMA-02 (EGDeskScreenshotMask): scaleMasks rejects negative or zero mask dimensions fail-closed', () => {
  const capture = { width: 720, height: 480 };
  const output = { width: 720, height: 480 };
  for (const badMask of [
    { x: 100, y: 100, width: -0.5, height: 20 },
    { x: 100, y: 100, width: 20, height: -0.2 },
    { x: 100, y: 100, width: 0, height: 20 },
    { x: 100, y: 100, width: 20, height: 0 },
  ]) {
    assert.equal(
      ScreenshotMask.scaleMasks([badMask], capture, output),
      null,
      `scaleMasks must return null for ${JSON.stringify(badMask)}`,
    );
  }

  // Benign control: valid positive mask scales outward normally.
  assert.deepEqual(
    ScreenshotMask.scaleMasks([{ x: 10, y: 20, width: 100, height: 40 }], capture, { width: 360, height: 240 }),
    [{ x: 4, y: 9, width: 52, height: 22 }],
  );
});

// ── RMA-03: EGDeskRecordingMask moving-box union overflow fail-open ─────────

test('RMA-03 (EGDeskRecordingMask): moving-box union exceeding maxBoxes fails closed to whole-window cover instead of truncating', async () => {
  const reports = [];
  const timers = [];
  let shiftX = 0;

  const makeFields = (count, offsetX) => Array.from({ length: count }, (_, i) => ({
    kind: 'sensitive-field',
    reason: 'password',
    rect: {
      left: 10 + offsetX + (i % 10) * 35,
      top: 10 + Math.floor(i / 10) * 20,
      width: 20,
      height: 12,
    },
  }));

  const producer = createRecordingMaskProducer({
    windowMetrics: () => validMetrics,
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; },
    frames: () => [{
      id: 'card-many',
      rect: { left: 50, top: 40, width: 500, height: 400 },
      query: async () => validReport(makeFields(120, shiftX), { width: 500, height: 400 }),
    }],
    chromeCovers: () => [],
    report: async payload => { reports.push(payload); },
  });

  const runNext = async () => {
    const t = timers.filter(x => !x.cleared).pop();
    assert.ok(t, 'expected scheduled tick');
    t.cleared = true;
    await t.fn();
  };

  producer.start({ id: 'rec-20261216-union1', display: { width: 1512, height: 982 }, fps: 5 });
  // Tick 1: 120 boxes (< 200) -> normal report.
  await runNext();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].fallback, undefined);
  assert.equal(reports[0].boxes.length, 120);

  // Tick 2: fields move -> union would be 240 > maxBoxes (200) -> MUST fail closed to whole-window fallback, NOT truncate to 200!
  shiftX = 15;
  await runNext();
  assert.equal(reports.length, 2);
  assert.equal(reports[1].fallback, true, 'overflowing union must fail closed instead of dropping boxes');
  assert.equal(reports[1].reason, 'box-limit-exceeded');
  assert.equal(reports[1].boxes.length, 1);
  assert.ok(reports[1].boxes[0].width >= 1200 && reports[1].boxes[0].height >= 800, 'fallback must cover whole Desk window');

  // Tick 3: stationary at new position -> settles back to 120 normal boxes cleanly.
  await runNext();
  assert.equal(reports.length, 3);
  assert.equal(reports[2].fallback, undefined);
  assert.equal(reports[2].boxes.length, 120);

  producer.stop();
  assert.equal(RECORDING_MASK_DEFAULTS.maxBoxes, 200);
});

// ── RMA-04: EGDeskRecordingMask malformed frame / chromeCovers fail-open ────

test('RMA-04 (EGDeskRecordingMask): malformed frame rect or chromeCovers rect fails closed to whole-window cover', async () => {
  for (const badRect of [
    null,
    { left: NaN, top: 20, width: 400, height: 300 },
    { left: 10, top: Infinity, width: 400, height: 300 },
    { left: 10, top: 20, width: -10, height: 300 },
  ]) {
    const producer = createRecordingMaskProducer({
      windowMetrics: () => validMetrics,
      frames: () => [{ id: 'card-bad', cover: 'private', rect: badRect }],
      chromeCovers: () => [],
    });
    const init = await producer.collectInitialMask({ width: 1512, height: 982 });
    assert.equal(init.fallback, true, `bad frame rect ${JSON.stringify(badRect)} must trigger fallback`);
    assert.equal(init.reason, 'mask-collection-failed');
    assert.equal(init.boxes.length, 1);
    assert.ok(init.boxes[0].width >= 1200 && init.boxes[0].height >= 800);
  }

  for (const badChrome of [
    null,
    { left: NaN, top: 10, width: 100, height: 24 },
    { left: 10, top: 10, width: Infinity, height: 24 },
    { left: 10, top: 10, width: -5, height: 24 },
  ]) {
    const producer = createRecordingMaskProducer({
      windowMetrics: () => validMetrics,
      frames: () => [],
      chromeCovers: () => [badChrome],
    });
    const init = await producer.collectInitialMask({ width: 1512, height: 982 });
    assert.equal(init.fallback, true, `bad chromeCover ${JSON.stringify(badChrome)} must trigger fallback`);
    assert.equal(init.reason, 'mask-collection-failed');
    assert.equal(init.boxes.length, 1);
    assert.ok(init.boxes[0].width >= 1200 && init.boxes[0].height >= 800);
  }

  // Benign control: valid zero-size hidden chrome field is harmlessly skipped.
  const hidden = await collectWindowMaskBoxes({
    frames: () => [],
    chromeCovers: () => [{ left: 0, top: 0, width: 0, height: 0 }],
  });
  assert.deepEqual(hidden.boxes, []);
});

// ── RMA-05: EGDeskRecordingMask resize duplicate timer storm ────────────────

test('RMA-05 (EGDeskRecordingMask): repeated resize events never spawn duplicate concurrent polling timers', async () => {
  const activeTimers = new Set();
  const resizeListeners = [];
  const win = {
    addEventListener(type, fn) { if (type === 'resize') resizeListeners.push(fn); },
    removeEventListener(type, fn) {
      if (type === 'resize') {
        const i = resizeListeners.indexOf(fn);
        if (i >= 0) resizeListeners.splice(i, 1);
      }
    },
  };
  let nextId = 0;
  const producer = createRecordingMaskProducer({
    window: win,
    windowMetrics: () => validMetrics,
    setTimeout: (fn, ms) => {
      const h = { id: ++nextId, fn, ms };
      activeTimers.add(h);
      return h;
    },
    clearTimeout: h => { activeTimers.delete(h); },
    frames: () => [],
    chromeCovers: () => [],
    report: async () => {},
  });

  producer.start({ id: 'rec-20261216-resize', display: { width: 1512, height: 982 }, fps: 5 });
  assert.equal(activeTimers.size, 1);
  // Run initial tick
  const first = [...activeTimers][0];
  activeTimers.delete(first);
  await first.fn();
  assert.equal(activeTimers.size, 1);

  // Fire 10 resize events sequentially; at no point should more than 1 timer be armed!
  assert.equal(resizeListeners.length, 1);
  for (let i = 0; i < 10; i++) {
    resizeListeners[0]();
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    assert.equal(activeTimers.size, 1, `resize #${i + 1} must not leak extra polling timers (got ${activeTimers.size})`);
  }

  producer.stop();
  assert.equal(activeTimers.size, 0, 'stop() must leave zero active timers');
  assert.equal(resizeListeners.length, 0);
});

// ── RMA-06: EGDeskScreenRecorder fractional card position fail-open shrink ──

test('RMA-06 (EGDeskScreenRecorder): cardCoverBoxes expands outward on fractional card coordinates so right/bottom edges never go unmasked', () => {
  const fracRect = { left: 100.9, top: 50.8, width: 400, height: 300 };
  const field = { kind: 'sensitive-field', reason: 'password', rect: { left: 10, top: 20, width: 80, height: 20 } };
  const edgeField = { kind: 'sensitive-field', reason: 'password', rect: { left: 390, top: 290, width: 10, height: 10 } };

  const resZeroMargin = cardCoverBoxes({ rect: fracRect }, validReport([field]), { marginPx: 0 });
  assert.equal(resZeroMargin.whole, false);
  const b0 = resZeroMargin.boxes[0];
  // True window CSS span: x=[110.9, 190.9], y=[70.8, 90.8]
  assert.ok(b0.x <= 110.9, `x (${b0.x}) must cover left edge 110.9`);
  assert.ok(b0.x + b0.width >= 190.9, `right (${b0.x + b0.width}) must cover right edge 190.9`);
  assert.ok(b0.y <= 70.8, `y (${b0.y}) must cover top edge 70.8`);
  assert.ok(b0.y + b0.height >= 90.8, `bottom (${b0.y + b0.height}) must cover bottom edge 90.8`);

  // Edge field clipped to viewport right=400, bottom=300 in window coords: [500.9, 350.8]
  const resEdge = cardCoverBoxes({ rect: fracRect }, validReport([edgeField]));
  const be = resEdge.boxes[0];
  assert.ok(be.x + be.width >= 100.9 + 400, `edge box right (${be.x + be.width}) must cover 500.9`);
  assert.ok(be.y + be.height >= 50.8 + 300, `edge box bottom (${be.y + be.height}) must cover 350.8`);

  // Benign control: integer card position keeps exact width/height with no extra pixel inflation.
  const intRes = cardCoverBoxes({ rect: { left: 100, top: 50, width: 400, height: 300 } }, validReport([field]), { marginPx: 0 });
  assert.deepEqual(intRes.boxes[0], { x: 110, y: 70, width: 80, height: 20, kind: 'sensitive-field' });
});

// ── RMA-07: EGDeskScreenRecorder malformed rects & scaleBoxes fail-closed ───

test('RMA-07 (EGDeskScreenRecorder): malformed frame/chrome rects drop the frame before drawImage, and scaleBoxes rejects invalid boxes', async () => {
  assert.throws(
    () => scaleBoxes([{ x: NaN, y: 0, width: 20, height: 20 }], 0.5, 0.5, { width: 400, height: 300 }),
    /invalid-mask-box/,
  );
  assert.throws(
    () => scaleBoxes([{ x: 0, y: 0, width: -10, height: 20 }], 0.5, 0.5, { width: 400, height: 300 }),
    /invalid-mask-box/,
  );

  async function runOneTick({ frames, chromeCovers }) {
    const drawn = [];
    const timers = [];
    class FakeRecorder {
      static isTypeSupported() { return true; }
      constructor() { this.state = 'inactive'; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.onstop?.(); }
    }
    const ctx = {
      drawImage: () => drawn.push('drawImage'),
      fillRect: () => drawn.push('fillRect'),
      set fillStyle(_) {},
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      captureStream: () => ({ getVideoTracks: () => [{}], getTracks: () => [{ stop() {} }] }),
    };
    const doc = {
      createElementNS: (_ns, tag) => (tag === 'canvas' ? canvas : { setAttribute() {}, id: '' }),
      getElementById: () => null,
      documentElement: { appendChild() {} },
    };
    const rec = createScreenRecorder({
      window: { innerWidth: 800, innerHeight: 600 },
      document: doc,
      IOUtils: {
        makeDirectory: async () => {},
        exists: async () => false,
        writeJSON: async () => {},
        write: async () => {},
        stat: async () => ({ size: 0 }),
      },
      MediaRecorder: FakeRecorder,
      crypto: { subtle: { digest: async () => new Uint8Array(32) } },
      now: () => 1_765_800_000_000,
      setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
      clearTimeout: t => { if (t) t.cleared = true; },
      capture: async () => ({ width: 400, height: 300, close() {} }),
      frames,
      chromeCovers,
      report: async () => {},
      runtime: () => ({}),
    });
    const started = await rec.start({ id: 'rec-20261216-mask07', dir: '/tmp/fake-rec' });
    assert.equal(started.ok, true);
    const tickTimer = timers.find(t => !t.cleared && t.ms === 0);
    tickTimer.cleared = true;
    await tickTimer.fn();
    const status = rec.status();
    await rec.stop();
    return { drawn, status };
  }

  // Malformed private card rect -> frame dropped, zero drawImage calls!
  const badFrame = await runOneTick({
    frames: () => [{ id: 'c-priv', cover: 'private', rect: { left: NaN, top: 10, width: 400, height: 300 } }],
    chromeCovers: () => [],
  });
  assert.equal(badFrame.drawn.length, 0, 'must never draw unmasked frame when card rect is NaN');
  assert.equal(badFrame.status.framesDrawn, 0);
  assert.equal(badFrame.status.dropReasons['mask-failed'], 1);

  // Malformed chrome password rect -> frame dropped, zero drawImage calls!
  const badChrome = await runOneTick({
    frames: () => [],
    chromeCovers: () => [{ left: NaN, top: 10, width: 120, height: 24 }],
  });
  assert.equal(badChrome.drawn.length, 0, 'must never draw unmasked frame when chrome cover rect is NaN');
  assert.equal(badChrome.status.framesDrawn, 0);
  assert.equal(badChrome.status.dropReasons['mask-failed'], 1);

  // Benign control: valid chrome field draws bitmap + mask normally.
  const okRun = await runOneTick({
    frames: () => [],
    chromeCovers: () => [{ left: 10, top: 10, width: 100, height: 20 }],
  });
  assert.equal(okRun.status.framesDrawn, 1);
  assert.deepEqual(okRun.drawn, ['drawImage', 'fillRect']);
});

// ── RMA-08: EGDeskScreenRecorder concurrent start() & recorder.start() throw ─

test('RMA-08 (EGDeskScreenRecorder): concurrent start() refuses cleanly with zero track leaks, and recorder.start() throw cleans up instead of wedging', async () => {
  let releaseMkdir;
  const mkdirGate = new Promise(r => { releaseMkdir = r; });
  let recorderInstances = 0;
  let throwOnStart = false;
  const trackStops = [];

  class FakeRecorder {
    static isTypeSupported() { return true; }
    constructor() { recorderInstances += 1; this.state = 'inactive'; }
    start() {
      if (throwOnStart) throw new Error('NotSupportedError');
      this.state = 'recording';
    }
    stop() { this.state = 'inactive'; this.onstop?.(); }
  }
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {}, fillRect() {}, set fillStyle(_) {} }),
    captureStream: () => {
      const idx = trackStops.length;
      const t1 = { stop() { trackStops.push(`s${idx}-t1`); if (throwOnStart) throw new Error('track1-err'); } };
      const t2 = { stop() { trackStops.push(`s${idx}-t2`); } };
      return { getVideoTracks: () => [t1], getTracks: () => [t1, t2] };
    },
  };
  const doc = {
    createElementNS: (_ns, tag) => (tag === 'canvas' ? canvas : { setAttribute() {}, id: '' }),
    getElementById: () => null,
    documentElement: { appendChild() {} },
  };
  const timers = [];
  const rec = createScreenRecorder({
    window: { innerWidth: 800, innerHeight: 600 },
    document: doc,
    IOUtils: {
      makeDirectory: async () => { await mkdirGate; },
      exists: async () => false,
      writeJSON: async () => {},
      write: async () => {},
      stat: async () => ({ size: 0 }),
    },
    MediaRecorder: FakeRecorder,
    crypto: { subtle: { digest: async () => new Uint8Array(32) } },
    now: () => 1_765_800_000_000,
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; },
    capture: async () => ({ width: 400, height: 300, close() {} }),
    frames: () => [],
    chromeCovers: () => [],
    report: async () => {},
    runtime: () => ({}),
  });

  // 1) Concurrent start() race while IOUtils.makeDirectory is awaiting.
  const p1 = rec.start({ id: 'rec-20261216-race01', dir: '/tmp/fake-rec' });
  const p2 = rec.start({ id: 'rec-20261216-race02', dir: '/tmp/fake-rec' });
  releaseMkdir();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'already-recording');
  assert.equal(recorderInstances, 1, 'second concurrent start must not instantiate a second MediaRecorder');
  await rec.stop();
  assert.equal(timers.filter(t => !t.cleared).length, 0);

  // 2) recorder.start() throws -> tracks (including track2 after track1 throws) are stopped and run is NOT wedged!
  throwOnStart = true;
  const failed = await rec.start({ id: 'rec-20261216-throw1', dir: '/tmp/fake-rec' });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'start-failed');
  assert.equal(rec.active(), false);
  assert.ok(trackStops.some(s => s.endsWith('-t2')), 'second track must still be stopped even if first track.stop() throws');

  // Subsequent start succeeds cleanly (not wedged with already-recording).
  throwOnStart = false;
  const recovered = await rec.start({ id: 'rec-20261216-recov1', dir: '/tmp/fake-rec' });
  assert.equal(recovered.ok, true);
  await rec.stop();
});

// ── RMA-09: EGDeskRecordingHud async lifecycle / destroy / early-stop races ─

test('RMA-09 (EGDeskRecordingHud): destroy, setEnabled(false), and early SSE stop during in-flight click/sync never leak intervals or resurrect recording', async () => {
  const makeHudEnv = () => {
    const intervals = new Set();
    const notices = [];
    const resolvers = {};
    let nextIntId = 0;
    const win = {
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      dispatchEvent: () => true,
    };
    const makeNode = () => ({
      attrs: new Map(),
      children: [],
      hidden: false,
      disabled: false,
      textContent: '',
      parentNode: null,
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      removeAttribute(k) { this.attrs.delete(k); },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      addEventListener() {},
      querySelector: () => null,
      remove() { this.parentNode = null; },
    });
    const doc = { createElementNS: () => makeNode(), createElement: () => makeNode() };
    const hud = createRecordingHudController({
      window: win,
      document: doc,
      now: () => 1_765_800_000_000,
      setInterval: fn => { const id = ++nextIntId; intervals.add(id); return id; },
      clearInterval: id => { intervals.delete(id); },
      requestUrl: p => p,
      notify: msg => notices.push(msg),
      fetch: url => new Promise(resolve => { resolvers[url] = resolve; }),
    });
    return { hud, intervals, notices, resolvers, root: makeNode() };
  };

  // (a) destroy() while click() start fetch is in flight -> zero leaked intervals, zero post-destroy notices.
  {
    const e = makeHudEnv();
    e.hud.mount(e.root);
    e.hud.setEnabled(true);
    const clickP = e.hud.click();
    e.hud.destroy();
    e.resolvers['/v1/recording/start']?.({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'recording',
        recording: { id: 'rec-destroy-1', startedAtMs: 1_765_800_000_000, mic: { enabled: true, active: false } },
      }),
    });
    const res = await clickP;
    assert.equal(res.ok, false);
    assert.equal(e.intervals.size, 0, 'destroyed HUD must not leak setInterval');
    assert.equal(e.hud.status().phase, 'idle');
    assert.equal(e.notices.length, 0, 'destroyed HUD must not emit notices');
  }

  // (b) destroy() while syncFromBridge() is in flight -> zero leaked intervals.
  {
    const e = makeHudEnv();
    e.hud.setEnabled(true);
    const syncP = e.hud.syncFromBridge();
    e.hud.destroy();
    e.resolvers['/v1/recording']?.({
      ok: true,
      status: 200,
      json: async () => ({ status: 'recording', recording: { id: 'rec-sync-1', startedAtMs: 1_765_800_000_000 }, dir: '/tmp' }),
    });
    await syncP;
    assert.equal(e.intervals.size, 0, 'destroyed HUD must not start interval from stale syncFromBridge');
    assert.equal(e.hud.status().phase, 'idle');
  }

  // (c) setEnabled(false) while click() start fetch is in flight -> zero leaked intervals.
  {
    const e = makeHudEnv();
    e.hud.setEnabled(true);
    const clickP = e.hud.click();
    e.hud.setEnabled(false);
    e.resolvers['/v1/recording/start']?.({
      ok: true,
      status: 200,
      json: async () => ({ status: 'recording', recording: { id: 'rec-off-1', startedAtMs: 1_765_800_000_000 } }),
    });
    const res = await clickP;
    assert.equal(res.ok, false);
    assert.equal(e.intervals.size, 0, 'disabled HUD must not start interval from in-flight click');
    assert.equal(e.hud.status().phase, 'idle');
    e.hud.destroy();
  }

  // (d) SSE started + stopped arrive BEFORE HTTP POST /v1/recording/start resolves -> must NOT resurrect stopped recording.
  {
    const e = makeHudEnv();
    e.hud.setEnabled(true);
    const clickP = e.hud.click();
    e.hud.onSessionEvent({ type: 'recording', state: 'started', id: 'rec-fast-stop', startedAtMs: 1_765_800_000_000, dir: '/tmp/rec', userInitiated: true });
    e.hud.onSessionEvent({ type: 'recording', state: 'stopped', id: 'rec-fast-stop', startedAtMs: 1_765_800_000_000, dir: '/tmp/rec', saved: false, reason: 'recorder-exit-1' });
    assert.equal(e.hud.status().phase, 'idle');
    e.resolvers['/v1/recording/start']?.({
      ok: true,
      status: 200,
      json: async () => ({ status: 'recording', recording: { id: 'rec-fast-stop', startedAtMs: 1_765_800_000_000 } }),
    });
    const res = await clickP;
    assert.equal(res.ok, false);
    assert.equal(e.hud.status().phase, 'idle');
    assert.equal(e.hud.status().active, null);
    assert.equal(e.intervals.size, 0, 'already-stopped recording must not resurrect elapsed timer');
    e.hud.destroy();
  }
});

// ── RMA-10: EGDeskRecordingHud system-scope bare setInterval safety ─────────

test('RMA-10 (EGDeskRecordingHud): system scope without global or window setInterval does not throw ReferenceError', () => {
  const prevSet = globalThis.setInterval;
  const prevClear = globalThis.clearInterval;
  const hadSet = Object.hasOwn(globalThis, 'setInterval');
  const hadClear = Object.hasOwn(globalThis, 'clearInterval');
  try {
    delete globalThis.setInterval;
    delete globalThis.clearInterval;
    assert.doesNotThrow(() => {
      const hud = createRecordingHudController({
        window: { CustomEvent: class {}, dispatchEvent: () => true },
        document: {},
        fetch: async () => ({ ok: false, status: 503 }),
      });
      hud.destroy();
    });
  } finally {
    if (hadSet) globalThis.setInterval = prevSet;
    if (hadClear) globalThis.clearInterval = prevClear;
  }
});

// ── RMA-11: EGDeskRecordStatus out-of-range finite timestamp NaN:NaN bug ────

test('RMA-11 (EGDeskRecordStatus): out-of-range finite timestamps never render NaN:NaN', () => {
  for (const badAt of [1e16, Number.MAX_SAFE_INTEGER, 8_640_000_000_000_001, Number.MAX_VALUE]) {
    assert.equal(recordClock(badAt), '', `recordClock(${badAt}) must return empty string, not NaN:NaN`);
    assert.equal(recordClock(badAt, { seconds: true }), '');
    const view = recordStatusView({ savedAt: badAt, failed: false });
    assert.equal(view.state, 'none');
    assert.equal(view.text, '자동 저장 확인 전');
    assert.equal(`${view.text}${view.title}`.includes('NaN'), false);
    assert.equal(nextRecordStatus(RECORD_STATUS_INITIAL, { saved: true, at: badAt }), RECORD_STATUS_INITIAL);
  }

  // Benign control: valid timestamp formats cleanly.
  const okAt = new Date(2026, 10, 14, 9, 5, 7).getTime();
  assert.equal(recordClock(okAt), '09:05');
  assert.equal(recordClock(okAt, { seconds: true }), '09:05:07');
});

// ── RMA-12: EGDeskScreenMap RangeError, unlisted-window order, limits=0, null ─

test('RMA-12 (EGDeskScreenMap): handles out-of-range now, orders unlisted window controls after listed windows, honors windows=0 limit, and tolerates null root/ctx', () => {
  // 1) Out-of-range finite now must not throw RangeError
  assert.equal(buildScreenSummary({ now: 1e16 }).capturedAt, null);
  assert.equal(buildScreenSummary({ now: -1e16 }).capturedAt, null);
  assert.equal(buildScreenSummary({ now: Number.MAX_SAFE_INTEGER }).capturedAt, null);
  assert.equal(buildScreenSummary({ now: 1_765_800_000_000 }).capturedAt, new Date(1_765_800_000_000).toISOString());

  // 2) Unlisted window controls must sort AFTER listed windows and BEFORE outside controls
  const win = (id, z) => ({ id, kind: 'chat', title: id, rect: { x: 0, y: 0, width: 100, height: 100 }, z });
  const ctl = (label, windowId, y = 0) => ({ label, kind: 'button', windowId, rect: { x: 0, y, width: 10, height: 10 } });
  const summary = buildScreenSummary({
    windows: [win('back', 1), win('front', 5)],
    controls: [
      ctl('outside', '', 0),
      ctl('unlisted-b', 'capped-2', 2),
      ctl('unlisted-a', 'capped-1', 1),
      ctl('back-btn', 'back', 0),
      ctl('front-btn', 'front', 0),
    ],
  });
  assert.deepEqual(
    summary.controls.map(c => c.label),
    ['front-btn', 'back-btn', 'unlisted-a', 'unlisted-b', 'outside'],
    'unlisted window controls must appear after listed windows and before outside controls',
  );

  // 3) limits.windows === 0 returns 0 windows (not all windows via slice(-0))
  const capped0 = buildScreenSummary(
    { windows: [win('w1', 1), win('w2', 2)] },
    { ...SCREEN_MAP_LIMITS, windows: 0 },
  );
  assert.equal(capped0.windows.length, 0);
  assert.equal(capped0.truncated, true);

  // 4) null root / null ctx / throwing getComputedStyle do not crash
  assert.deepEqual(readScreenSummary(null, null).windows, []);
  const throwingNode = {
    id: 'w-detached',
    hidden: false,
    dataset: {},
    style: {},
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }),
  };
  const root = { querySelectorAll: sel => (sel.includes('egd-desk-window') ? [throwingNode] : []) };
  const view = { innerWidth: 1000, innerHeight: 800, getComputedStyle: () => { throw new Error('detached'); } };
  assert.deepEqual(readScreenSummary(root, { view }).windows, []);
});

// ── RMA-13: EGDeskScreenLabels MutationObserver leak, layer swap, null style ─

test('RMA-13 (EGDeskScreenLabels): disconnects MutationObserver on partial attach throw, rebinds on layer swap, and handles null getComputedStyle', () => {
  const makeNode = tag => ({
    tagName: tag,
    children: [],
    parentElement: null,
    attrs: new Map(),
    style: {},
    hidden: false,
    className: '',
    id: '',
    offsetWidth: 120,
    offsetHeight: 30,
    isConnected: true,
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    insertBefore(c) { c.parentElement = this; this.children.push(c); return c; },
    remove() { this.parentElement = null; },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; },
    removeAttribute(k) { this.attrs.delete(k); },
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 100, top: 20, width: 120, height: 30 }),
  });

  const root = makeNode('html');
  root.classList = { contains: c => c === ScreenLabels.SCREEN_LABELS_LOOK_CLASS };
  root.setAttribute(ScreenLabels.SCREEN_LABELS_CHROME_ATTR, '1');
  const doc = { documentElement: root, createElement: makeNode };

  const observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.target = null; this.disconnected = false; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.disconnected = true; }
  }

  // (a) addEventListener('resize') throws after observer.observe() -> observer MUST be disconnected!
  const layer1 = makeNode('div');
  const toolbar = makeNode('div');
  const gadget = makeNode('div');
  const hudThrow = ScreenLabels.createResourceGadgetHud({
    document: doc,
    window: {
      addEventListener() { throw new Error('window-dying'); },
      removeEventListener() {},
      getComputedStyle: () => null, // also verifies null getComputedStyle does not throw
    },
    getLayer: () => layer1,
    getZoom: () => 1,
    getHostParent: () => root,
    MutationObserverCtor: FakeMO,
  });
  assert.equal(hudThrow.sync({ gadget, toolbar }), true);
  assert.equal(observers.length, 1);
  assert.equal(observers[0].disconnected, true, 'observer must be disconnected if addEventListener throws');
  hudThrow.destroy();

  // (b) Layer swap between sync() calls -> disconnects old observer and observes new layer!
  observers.length = 0;
  let currentLayer = makeNode('div');
  const layer2 = makeNode('div');
  const hudSwap = ScreenLabels.createResourceGadgetHud({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({ display: 'flex' }) },
    getLayer: () => currentLayer,
    getZoom: () => 1,
    getHostParent: () => root,
    MutationObserverCtor: FakeMO,
  });
  hudSwap.sync({ gadget, toolbar });
  assert.equal(observers.length, 1);
  assert.equal(observers[0].target, currentLayer);
  assert.equal(observers[0].disconnected, false);

  currentLayer = layer2;
  hudSwap.sync({ gadget, toolbar });
  assert.equal(observers.length, 2, 'layer swap must create a new observer for the replacement layer');
  assert.equal(observers[0].disconnected, true, 'previous layer observer must be disconnected on swap');
  assert.equal(observers[1].target, layer2);
  hudSwap.destroy();
  assert.equal(observers[1].disconnected, true);
});

// ── RMA-14: EGDeskRecordingCamera dispose guards, sessionSeq race, drag leak ─

test('RMA-14 (EGDeskRecordingCamera): guards setEnabled/resetPosition after dispose, increments sessionSeq on !getUserMedia, and cleans up overlapping/blur drags', async () => {
  const makeTarget = () => {
    const map = new Map();
    return {
      addEventListener(type, fn, opts) {
        if (!map.has(type)) map.set(type, []);
        map.get(type).push({ fn, once: Boolean(opts?.once) });
      },
      removeEventListener(type, fn) {
        const arr = map.get(type);
        if (arr) map.set(type, arr.filter(x => x.fn !== fn));
      },
      dispatchEvent(ev) {
        for (const e of [...(map.get(ev.type) || [])]) {
          if (e.once) this.removeEventListener(ev.type, e.fn);
          e.fn(ev);
        }
        return true;
      },
      count(type) { return (map.get(type) || []).length; },
    };
  };
  const makeEl = (tag, doc) => {
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(), id: '', hidden: false, style: {}, dataset: {}, children: [], parentNode: null, srcObject: null,
      play: () => Promise.resolve(), pause() {},
      setAttribute(k, v) { if (k === 'id') this.id = String(v); },
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
      appendChild(c) { c.parentNode = el; el.children.push(c); if (c.id) doc._byId.set(c.id, c); return c; },
      remove() { if (this.id) doc._byId.delete(this.id); this.parentNode = null; },
      closest: () => null,
      getBoundingClientRect: () => ({ left: 100, top: 100, width: 148, height: 148 }),
      ...makeTarget(),
    };
    return el;
  };
  const makeEnv = (getUserMedia) => {
    const doc = { _byId: new Map(), createElementNS: (_ns, t) => makeEl(t, doc), createElement: t => makeEl(t, doc), getElementById: id => doc._byId.get(id) || null };
    doc.documentElement = makeEl('html', doc);
    const prefsStore = new Map();
    const prefs = {
      prefHasUserValue: k => prefsStore.has(k),
      getPrefType: k => (prefsStore.has(k) ? 128 : 0),
      getBoolPref: (k, d) => (prefsStore.has(k) ? prefsStore.get(k) : d),
      setBoolPref: (k, v) => prefsStore.set(k, Boolean(v)),
      _store: prefsStore,
    };
    const win = { innerWidth: 1280, innerHeight: 720, navigator: { mediaDevices: { getUserMedia } }, ...makeTarget() };
    return { win, doc, prefs };
  };

  // (a) Post-dispose setEnabled / resetPosition must be no-ops (no pref write, no status callback).
  {
    const statuses = [];
    const { win, doc, prefs } = makeEnv(async () => ({ getTracks: () => [{ kind: 'video', stop() {} }] }));
    const ctrl = createRecordingCameraController({ window: win, document: doc, prefs, onStatusChange: s => statuses.push(s) });
    await ctrl.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-disp-1' });
    ctrl.dispose();
    const countAfterDispose = statuses.length;
    await ctrl.setEnabled(false);
    ctrl.resetPosition();
    assert.equal(prefs._store.has(RECORDING_CAMERA_PREF), false, 'disposed controller must not write prefs');
    assert.equal(statuses.length, countAfterDispose, 'disposed controller must not emit status changes');
    assert.equal(ctrl.getStatus().userInitiated, false);
  }

  // (b) Slow getUserMedia raced by !getUserMedia -> late stream must be stopped & state stay UNAVAILABLE.
  {
    let resolveSlow;
    const lateTrack = { kind: 'video', stopped: 0, stop() { this.stopped += 1; } };
    const { win, doc, prefs } = makeEnv(() => new Promise(r => { resolveSlow = r; }));
    const ctrl = createRecordingCameraController({ window: win, document: doc, prefs });
    const p1 = ctrl.handleRecordingState({ state: 'started', userInitiated: true, id: 'rec-seq-1' });
    // MediaDevices disappears and a new session (or setEnabled(true)) triggers !getUserMedia
    win.navigator = {};
    const s2 = await ctrl.setEnabled(true, { persist: false });
    assert.equal(s2.state, RECORDING_CAMERA_STATES.UNAVAILABLE);
    assert.equal(s2.reason, 'media-unavailable');
    resolveSlow({ getTracks: () => [lateTrack], getVideoTracks: () => [lateTrack] });
    await p1;
    assert.equal(lateTrack.stopped, 1, 'stale stream arriving after !getUserMedia must be stopped immediately');
    assert.equal(ctrl.getStatus().state, RECORDING_CAMERA_STATES.UNAVAILABLE);
    ctrl.dispose();
  }

  // (c) Duplicate pointerdown + window blur cleans up drag listeners without leaking.
  {
    const { win, doc, prefs } = makeEnv(async () => ({ getTracks: () => [{ kind: 'video', stop() {} }] }));
    const ctrl = createRecordingCameraController({ window: win, document: doc, prefs });
    const down = { type: 'pointerdown', button: 0, pointerId: 1, clientX: 120, clientY: 120, target: ctrl.element, preventDefault() {}, stopPropagation() {} };
    ctrl.element.dispatchEvent(down);
    ctrl.element.dispatchEvent({ ...down, pointerId: 2 });
    assert.equal(win.count('pointermove'), 1, 'second pointerdown must close prior drag before attaching listeners');
    win.dispatchEvent({ type: 'blur' });
    assert.equal(win.count('pointermove'), 0, 'window blur must end active drag and remove pointermove');
    assert.equal(win.count('pointerup'), 0);
    assert.equal(ctrl.element.classList.contains('egd-recording-camera-dragging'), false);
    ctrl.dispose();
  }
});

// ── RMA-15 & RMA-16: Real EGDeskRecordingTimelineChild actor tests ──────────

async function loadTimelineChildWithHarness() {
  const obsLog = { added: [], removed: [] };
  const apiListeners = [];
  const errListeners = [];
  let throwApiStart = false;

  class FakeConsoleAPIListener {
    constructor(innerId) { this.innerId = innerId; this.handlers = new Map(); this.destroyed = false; apiListeners.push(this); }
    on(ev, fn) { this.handlers.set(ev, fn); }
    startListening() { if (throwApiStart) throw new Error('startListening-boom'); }
    destroy() { this.destroyed = true; }
    emit(ev, data) { this.handlers.get(ev)?.(ev, data); }
  }
  class FakeConsoleListener {
    constructor(innerId) { this.innerId = innerId; this.handlers = new Map(); this.destroyed = false; errListeners.push(this); }
    on(ev, fn) { this.handlers.set(ev, fn); }
    startListening() {}
    destroy() { this.destroyed = true; }
    emit(ev, data) { this.handlers.get(ev)?.(ev, data); }
  }

  const prevCU = globalThis.ChromeUtils;
  const prevServices = globalThis.Services;
  const prevCi = globalThis.Ci;

  globalThis.ChromeUtils = {
    defineESModuleGetters(target) {
      target.ConsoleAPIListener = FakeConsoleAPIListener;
      target.ConsoleListener = FakeConsoleListener;
    },
    getClassName: () => 'Object',
  };
  globalThis.Services = {
    obs: {
      addObserver(obs, topic) { obsLog.added.push([obs, topic]); },
      removeObserver(obs, topic) { obsLog.removed.push([obs, topic]); },
    },
    tm: { dispatchToMainThread() {} },
  };
  globalThis.Ci = {
    nsIIdentChannel: 'nsIIdentChannel',
    nsIHttpChannel: 'nsIHttpChannel',
    nsIContentPolicy: { TYPE_FETCH: 1 },
  };

  const mod = await import(`../overlay/resources/EGDeskRecordingTimelineChild.sys.mjs?audit=${Date.now()}-${Math.random()}`);
  return {
    EGDeskRecordingTimelineChild: mod.EGDeskRecordingTimelineChild,
    obsLog,
    apiListeners,
    errListeners,
    setThrowApiStart: v => { throwApiStart = v; },
    restore() {
      if (prevCU === undefined) delete globalThis.ChromeUtils; else globalThis.ChromeUtils = prevCU;
      if (prevServices === undefined) delete globalThis.Services; else globalThis.Services = prevServices;
      if (prevCi === undefined) delete globalThis.Ci; else globalThis.Ci = prevCi;
    },
  };
}

test('RMA-15 (EGDeskRecordingTimelineChild): survives InvalidStateError from destroyed contentWindow on Start, console events, and teardown without leaking observers', async t => {
  const h = await loadTimelineChildWithHarness();
  t.after(() => h.restore());

  // (a) Start IPC arrives after actor contentWindow is already destroyed (getter throws InvalidStateError)
  const deadChild = new h.EGDeskRecordingTimelineChild();
  Object.defineProperty(deadChild, 'contentWindow', {
    get() { throw new DOMException('Cannot access contentWindow after actor destroyed', 'InvalidStateError'); },
  });
  const startRes = deadChild.receiveMessage({ name: 'EGDeskRecordingTimeline:Start', data: { id: 'rec-dead-1', cardId: 'card-1', startedAtMs: 1000 } });
  assert.deepEqual(startRes, { ok: true, active: false });

  // (b) Live actor whose contentWindow begins throwing InvalidStateError during console events & didDestroy()
  const child = new h.EGDeskRecordingTimelineChild();
  const sent = [];
  let winDead = false;
  const fakeWin = {
    document: { hasValidTransientUserGestureActivation: false },
    windowGlobalChild: { innerWindowId: 42 },
    addEventListener() {},
    removeEventListener() {},
  };
  Object.defineProperty(child, 'contentWindow', {
    get() {
      if (winDead) throw new DOMException('Cannot access contentWindow after actor destroyed', 'InvalidStateError');
      return fakeWin;
    },
  });
  child.manager = { innerWindowId: 42 };
  child.browsingContext = { id: 9 };
  child.sendAsyncMessage = (name, data) => sent.push({ name, data });

  const res = child.receiveMessage({
    name: 'EGDeskRecordingTimeline:Start',
    data: { id: 'rec-live-1', cardId: 'card-1', startedAtMs: 1000 },
  });
  assert.deepEqual(res, { ok: true, active: true });
  assert.equal(h.apiListeners.length, 1);
  assert.equal(h.errListeners.length, 1);
  assert.equal(h.obsLog.added.length, 4);

  // Window dies while actor still receives console message & error callbacks
  winDead = true;
  assert.doesNotThrow(() => h.apiListeners[0].emit('message', { level: 'log', arguments: ['hi'], timeStamp: 1500 }));
  assert.doesNotThrow(() => h.errListeners[0].emit('error', { message: 'boom', timeStamp: 1600 }));
  assert.equal(sent.filter(m => m.name === 'EGDeskRecordingTimeline:Event').length, 2);

  // didDestroy tears down console listeners and all 4 Services.obs observers cleanly
  assert.doesNotThrow(() => child.didDestroy());
  assert.equal(h.apiListeners[0].destroyed, true);
  assert.equal(h.errListeners[0].destroyed, true);
  assert.equal(h.obsLog.removed.length, 4);
});

test('RMA-16 (EGDeskRecordingTimelineChild): caps #altStacks under burst traffic (>200 within TTL) and destroys console listener if startListening() throws', async t => {
  const h = await loadTimelineChildWithHarness();
  t.after(() => h.restore());

  // (a) Partial ConsoleAPIListener startListening() throw must destroy the listener
  h.setThrowApiStart(true);
  const childFail = new h.EGDeskRecordingTimelineChild();
  childFail.contentWindow = { addEventListener() {}, removeEventListener() {}, document: {} };
  childFail.manager = { innerWindowId: 77 };
  childFail.browsingContext = { id: 7 };
  childFail.sendAsyncMessage = () => {};
  childFail.receiveMessage({ name: 'EGDeskRecordingTimeline:Start', data: { id: 'rec-fail-cl', startedAtMs: 1000 } });
  assert.equal(h.apiListeners.length, 1);
  assert.equal(h.apiListeners[0].destroyed, true, 'ConsoleAPIListener must be destroyed if startListening() throws');
  childFail.didDestroy();

  // (b) Burst of 350 alternate-stack notifications within 10ms must evict oldest past MAX_ALT_STACKS (200)
  h.setThrowApiStart(false);
  h.obsLog.added.length = 0;
  const child = new h.EGDeskRecordingTimelineChild();
  const sent = [];
  child.contentWindow = { addEventListener() {}, removeEventListener() {}, document: {} };
  child.manager = { innerWindowId: 88 };
  child.browsingContext = { id: 8 };
  child.sendAsyncMessage = (name, data) => sent.push({ name, data });
  child.receiveMessage({ name: 'EGDeskRecordingTimeline:Start', data: { id: 'rec-burst-1', startedAtMs: 1000 } });

  const altObs = h.obsLog.added.find(([, topic]) => topic === 'network-monitor-alternate-stack')?.[0];
  const openObs = h.obsLog.added.find(([, topic]) => topic === 'http-on-opening-request')?.[0];
  assert.ok(altObs && openObs);

  const mkChannel = (id) => ({
    channelId: id,
    requestMethod: 'GET',
    URI: { spec: `https://example.test/item/${id}` },
    loadInfo: { browsingContextID: 8, externalContentPolicyType: 1, isTopLevelLoad: false, hasValidUserGestureActivation: false },
    QueryInterface() { return this; },
  });

  for (let i = 1; i <= 350; i++) {
    const stackJson = JSON.stringify({ source: `https://example.test/s${i}.js`, line: i, column: 1, functionDisplayName: `fn${i}`, asyncCause: 'async' });
    altObs.observe(mkChannel(i), 'network-monitor-alternate-stack', stackJson);
  }

  // Channel #1 (oldest, beyond 200 cap) must have been evicted (no topFrame from s1.js);
  // Channel #350 (newest) must still have its alt stack (topFrame from s350.js).
  openObs.observe(mkChannel(1), 'http-on-opening-request', '');
  openObs.observe(mkChannel(350), 'http-on-opening-request', '');

  const reqEvents = sent.filter(m => m.name === 'EGDeskRecordingTimeline:Event' && m.data.kind === 'network.request');
  assert.equal(reqEvents.length, 2);
  const ev1 = reqEvents.find(m => m.data.data.channelId === '1');
  const ev350 = reqEvents.find(m => m.data.data.channelId === '350');
  assert.equal(ev1.data.data.attribution?.topFrame?.filename, undefined, 'oldest altStack past MAX_ALT_STACKS (200) must be evicted');
  assert.equal(ev350.data.data.attribution?.topFrame?.filename, 'https://example.test/s350.js', 'recent altStack must remain cached');

  child.didDestroy();
});

// ── RMA-17: EGDeskRecordingTimelineParent destroyed actor & window isolation ─

test('RMA-17 (EGDeskRecordingTimelineParent): survives InvalidStateError on destroyed browsingContext and isolates multi-window card events', () => {
  const winA = { id: 'winA' };
  const winB = { id: 'winB' };
  const gotA = [];
  const gotB = [];
  const unregA = registerTimelineParentController({
    window: winA,
    onChildActorReady: (_actor, info) => gotA.push(['ready', info.cardId]),
    onBrowserActorEvent: (info, payload) => gotA.push(['event', info.cardId, payload.kind]),
  });
  const unregB = registerTimelineParentController({
    window: winB,
    onChildActorReady: (_actor, info) => gotB.push(['ready', info.cardId]),
    onBrowserActorEvent: (info, payload) => gotB.push(['event', info.cardId, payload.kind]),
  });
  try {
    // (a) Destroyed actor whose browsingContext getter throws InvalidStateError -> returns null safely.
    const deadParent = new EGDeskRecordingTimelineParent();
    Object.defineProperty(deadParent, 'browsingContext', {
      get() { throw new DOMException('Actor destroyed', 'InvalidStateError'); },
    });
    assert.equal(deadParent.receiveMessage({ name: 'EGDeskRecordingTimeline:ChildReady', data: {} }), null);
    assert.equal(deadParent.receiveMessage(null), null);

    // (b) Browser card in winA must ONLY notify winA's controller, NOT winB's controller!
    const parentA = new EGDeskRecordingTimelineParent();
    const cardA = { id: 'card-in-A', ownerGlobal: winA };
    const browserA = { ownerGlobal: winA, closest: sel => (sel === '.egd-browser-card' ? cardA : null) };
    const bcA = { id: 10, embedderElement: browserA };
    bcA.top = bcA;
    parentA.browsingContext = bcA;

    parentA.receiveMessage({ name: 'EGDeskRecordingTimeline:ChildReady', data: {} });
    parentA.receiveMessage({ name: 'EGDeskRecordingTimeline:Event', data: { sessionId: 'rec-a', kind: 'console', data: {} } });

    assert.deepEqual(gotA, [['ready', 'card-in-A'], ['event', 'card-in-A', 'console']]);
    assert.deepEqual(gotB, [], 'Window B controller must NEVER receive Browser Card events from Window A');
  } finally {
    unregA();
    unregB();
  }
});

// ── RMA-18: EGDeskRecordingTimeline async start race, post-destroy, net/timer ─

test('RMA-18 (EGDeskRecordingTimeline): prevents async startSession races & post-destroy zombie sessions, guards channel.loadInfo, and avoids bare timers', async () => {
  const counts = { actorAcquire: 0, actorRelease: 0, observerCreated: 0, observerDestroyed: 0 };
  const winListeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, new Set()); winListeners.get(type).add(fn); },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    listenerCount() { let n = 0; for (const s of winListeners.values()) n += s.size; return n; },
    setTimeout,
    clearTimeout,
  };
  const layerListeners = new Map();
  const layer = {
    nodeType: 1,
    addEventListener(type, fn) { if (!layerListeners.has(type)) layerListeners.set(type, new Set()); layerListeners.get(type).add(fn); },
    removeEventListener(type, fn) { layerListeners.get(type)?.delete(fn); },
    count() { let n = 0; for (const s of layerListeners.values()) n += s.size; return n; },
  };
  let blockNextFetch = false;
  const pendingFetches = [];
  let capturedNetOpts = null;
  const ctrl = createRecordingTimelineController({
    window: fakeWindow,
    document: { getElementById: () => layer, querySelectorAll: () => [] },
    fetch: () => {
      if (!blockNextFetch) return Promise.resolve({ ok: true, status: 200 });
      return new Promise(resolve => { pendingFetches.push(() => resolve({ ok: true, status: 200 })); });
    },
    now: () => 1_765_800_000_000,
    isEnabled: () => true,
    ensureActor: () => { counts.actorAcquire += 1; return true; },
    releaseActor: () => { counts.actorRelease += 1; },
    createNetworkObserver: opts => {
      capturedNetOpts = opts;
      counts.observerCreated += 1;
      return { destroy() { counts.observerDestroyed += 1; } };
    },
  });

  const dir = '/tmp/egd-tl-audit';
  // Start session 1
  const s1 = await ctrl.onRecordingEvent({ state: 'started', id: 'rec-20261216000001-aaaaaa', startedAtMs: 1000, dir }, 'bridge');
  assert.equal(s1.ok, true);

  // Fire two concurrent replacement starts while stopSession(s1) is blocked on bridge flush!
  blockNextFetch = true;
  const p2 = ctrl.onRecordingEvent({ state: 'started', id: 'rec-20261216000002-bbbbbb', startedAtMs: 2000, dir }, 'bridge');
  const p3 = ctrl.onRecordingEvent({ state: 'started', id: 'rec-20261216000003-cccccc', startedAtMs: 3000, dir }, 'bridge');
  await new Promise(r => setImmediate(r));
  blockNextFetch = false;
  while (pendingFetches.length) pendingFetches.shift()();
  const [r2, r3] = await Promise.all([p2, p3]);
  assert.equal(r3.ok, true, 'latest start must win');
  assert.equal(r2.ok, false, 'superseded concurrent start must abort without overwriting');
  assert.equal(ctrl.status().id, 'rec-20261216000003-cccccc');
  assert.deepEqual(ctrl.attachments(), { networkObserver: 1, deskListeners: 2, canvasObserver: 0, parentController: 1, sessionUnload: 1 });
  assert.equal(layer.count(), 2, 'exactly 2 desk listeners (no leak from superseded start)');
  assert.equal(counts.observerCreated - counts.observerDestroyed, 1, 'exactly 1 live NetworkObserver');
  assert.equal(counts.actorAcquire - counts.actorRelease, 1, 'exactly 1 live actor ref');

  // Guard throwing channel.loadInfo in onNetworkEvent
  const brokenChannel = {
    get loadInfo() { throw new Error('channel-gone'); },
    channelId: 'ch-dead',
    requestMethod: 'GET',
    URI: { spec: 'https://example.test/' },
  };
  assert.doesNotThrow(() => {
    const owner = capturedNetOpts.onNetworkEvent({}, brokenChannel);
    owner.addEventTimings(-5);
  });

  // Destroy controller and verify late started event cannot resurrect a zombie session
  const destroyP = ctrl.destroy();
  while (pendingFetches.length) pendingFetches.shift()();
  await destroyP;
  assert.equal(ctrl.active(), false);
  assert.equal(counts.observerCreated, counts.observerDestroyed);
  assert.equal(counts.actorAcquire, counts.actorRelease);
  assert.equal(layer.count(), 0);
  assert.equal(fakeWindow.listenerCount(), 0);

  const late = await ctrl.onRecordingEvent({ state: 'started', id: 'rec-20261216000004-dddddd', startedAtMs: 4000, dir }, 'bridge');
  assert.equal(late.ok, false);
  assert.equal(late.reason, 'destroyed');
  assert.equal(ctrl.active(), false);
  assert.deepEqual(ctrl.attachments(), { networkObserver: 0, deskListeners: 0, canvasObserver: 0, parentController: 0, sessionUnload: 0 });

  // System-scope safety: EGDeskRecordingTimeline.sys.mjs must not rely on bare setTimeout/clearTimeout
  const tlSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'EGDeskRecordingTimeline.sys.mjs'), 'utf8');
  const code = tlSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  const bare = code.match(/(^|[^.\w$'"`])(setTimeout|clearTimeout|setInterval|clearInterval)\b/gm) || [];
  assert.deepEqual(bare, [], `bare timers found in EGDeskRecordingTimeline.sys.mjs: ${bare}`);
});
