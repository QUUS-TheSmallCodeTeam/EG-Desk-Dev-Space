// Round 20261215 RECPATH (임시 이름: this file, createRecordingDirFill, RECORDING_DIR_LOOKUP_MS, withRecordingDir, recordingDirFill,
// screenRecordingDirFill; bridge flag EGDESK_RECORDING_DIR_BY_ID, default off). Window side of decision 5's alternative: a recording
// broadcast without its folder (dir) gets it from the bridge by recording id over the existing loopback GET /v1/recording before it reaches
// the record button, camera, step log or window recorder. An event that carries dir (bridge flag off) goes on at once, unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as HudMod from '../overlay/resources/EGDeskRecordingHud.sys.mjs';
import { createRecordingTimelineController } from '../overlay/resources/EGDeskRecordingTimeline.sys.mjs';
import { createScreenRecorder } from '../overlay/resources/EGDeskScreenRecorder.sys.mjs';

const { createRecordingDirFill, createRecordingHudController, RECORDING_DIR_LOOKUP_MS, RECORDING_HUD_COPY } = HudMod;
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

const ID = 'rec-20261215031500-a1b2c3';
const DIR = '/tmp/egdesk-recpath-fixture/EG-Desk/bridge/recordings';
const T0 = 1_765_760_000_000;
const started = (extra = {}) => ({ type: 'recording', state: 'started', id: ID, startedAtMs: T0, userInitiated: false, ...extra });
const stopped = (extra = {}) => ({ type: 'recording', state: 'stopped', id: ID, startedAtMs: T0, ...extra });
const reply = (body, { ok = true, status = 200 } = {}) => ({ ok, status, json: async () => body });

function bridgeFetch(answer = () => reply({ status: 'recording', recording: { id: ID }, last: null, dir: DIR })) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return answer(url, init, calls.length); };
  return { fetch, calls };
}

test('RECPATH createRecordingDirFill: an event with dir (flag off) is passed on as the same object, with no request', async () => {
  const net = bridgeFetch();
  const fill = createRecordingDirFill({ requestUrl: sub => `http://127.0.0.1:39461${sub}`, fetch: net.fetch });
  for (const ev of [started({ dir: DIR }), stopped({ dir: DIR }), started({ dir: '' }), { type: 'recording', state: 'started', id: ID, dir: null }]) {
    assert.equal(await fill.fill(ev), ev, 'the same object');
    const got = [];
    await fill.queue(ev, x => got.push(x));
    assert.equal(got[0], ev);
  }
  assert.equal(net.calls.length, 0, 'no network call while every event carries dir');
  assert.equal(RECORDING_DIR_LOOKUP_MS, 3000);
});

test('RECPATH createRecordingDirFill: an event without dir gets the folder by id from GET /v1/recording, once per recording', async () => {
  const net = bridgeFetch((url, init, n) => (n === 1
    ? reply({ status: 'recording', recording: { id: ID }, last: null, dir: DIR })
    : reply({ status: 'idle', recording: null, last: { id: ID }, dir: DIR })));
  const timers = [];
  const cleared = [];
  const fill = createRecordingDirFill({ requestUrl: sub => `http://127.0.0.1:39461${sub}`, fetch: net.fetch,
    setTimeout: (fn, ms) => { timers.push(ms); return `t${timers.length}`; }, clearTimeout: id => cleared.push(id) });
  const ev = started();
  const filled = await fill.fill(ev);
  assert.deepEqual(filled, { ...ev, dir: DIR });
  assert.equal(Object.hasOwn(ev, 'dir'), false, 'the received event is not changed');
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].url, 'http://127.0.0.1:39461/v1/recording', 'the existing loopback route');
  assert.deepEqual(net.calls[0].init, { method: 'GET' }, 'a plain GET (no AbortSignal)');
  assert.deepEqual(timers, [RECORDING_DIR_LOOKUP_MS], 'bounded by a timer on the given setTimeout');
  assert.deepEqual(cleared, ['t1'], 'the timer is cleared once the bridge answers');
  assert.deepEqual(await fill.fill(stopped()), { ...stopped(), dir: DIR }, 'the stop of the same recording');
  assert.equal(net.calls.length, 1, 'kept for the rest of that recording');
  // a later recording is asked again; the bridge's last recording also counts
  const other = 'rec-20261215031900-d4e5f6';
  const net2 = bridgeFetch(() => reply({ status: 'idle', recording: null, last: { id: other }, dir: DIR }));
  const fill2 = createRecordingDirFill({ fetch: net2.fetch });
  assert.equal((await fill2.fill(stopped({ id: other }))).dir, DIR);
  assert.equal(net2.calls[0].url, '/v1/recording');
});

test('RECPATH createRecordingDirFill: no answer for this id gives dir "" (nothing is written for that recording)', async () => {
  const cases = [
    ['another recording', () => reply({ status: 'recording', recording: { id: 'rec-20261215000000-ffffff' }, last: { id: 'rec-20261215000001-eeeeee' }, dir: DIR })],
    ['bridge flag off (404)', () => reply({ status: 'off' }, { ok: false, status: 404 })],
    ['no dir in the reply', () => reply({ status: 'recording', recording: { id: ID } })],
    ['empty dir', () => reply({ status: 'recording', recording: { id: ID }, dir: '' })],
    ['network error', () => { throw new Error('connection refused'); }],
    ['bad json', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } })],
  ];
  for (const [name, answer] of cases) {
    const fill = createRecordingDirFill({ fetch: bridgeFetch(answer).fetch });
    assert.equal((await fill.fill(started())).dir, '', name);
  }
  assert.equal((await createRecordingDirFill({ fetch: null }).fill(started())).dir, '', 'no fetch');
  assert.equal((await createRecordingDirFill({ fetch: bridgeFetch().fetch }).fill(started({ id: undefined }))).dir, '', 'no id');
});

test('RECPATH createRecordingDirFill: queue keeps the order of session events, a slow or failing lookup does not reorder or block', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const net = bridgeFetch(async () => { await gate; return reply({ status: 'recording', recording: { id: ID }, dir: DIR }); });
  const fill = createRecordingDirFill({ fetch: net.fetch });
  const got = [];
  const a = fill.queue(started(), ev => got.push(['a', ev.state, ev.dir]));
  const b = fill.queue(stopped(), ev => got.push(['b', ev.state, ev.dir]));
  const c = fill.queue(started({ id: ID, dir: '/x' }), ev => got.push(['c', ev.state, ev.dir]));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(got, [], 'nothing overtakes the pending lookup');
  release();
  await Promise.all([a, b, c]);
  assert.deepEqual(got, [['a', 'started', DIR], ['b', 'stopped', DIR], ['c', 'started', '/x']]);
  // a receiver that throws: its promise rejects, the next event is still delivered
  const got2 = [];
  const fill2 = createRecordingDirFill({ fetch: bridgeFetch().fetch });
  const bad = fill2.queue(started(), () => { throw new Error('receiver'); });
  const good = fill2.queue(stopped(), ev => got2.push(ev.dir));
  await assert.rejects(bad, /receiver/);
  await good;
  assert.deepEqual(got2, [DIR]);
  // a bridge that never answers: the lookup ends at the timeout with dir '' and the queue goes on
  const hang = () => new Promise(() => {});
  const fill3 = createRecordingDirFill({ fetch: hang, timeoutMs: 20 });
  const got3 = [];
  const t0 = Date.now();
  await Promise.all([fill3.queue(started(), ev => got3.push(ev.dir)), fill3.queue(stopped({ dir: DIR }), ev => got3.push(ev.dir))]);
  assert.deepEqual(got3, ['', DIR]);
  assert.ok(Date.now() - t0 < 2000, 'bounded wait');
});

test('RECPATH createRecordingDirFill: works where AbortSignal.timeout() throws (Firefox system scope, which is not a window; seen in headless Firefox)', async () => {
  const desc = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  Object.defineProperty(AbortSignal, 'timeout', { configurable: true, writable: true, value: () => { throw new DOMException('AbortSignal.timeout: Could not find window.', 'InvalidStateError'); } });
  try {
    const net = bridgeFetch();
    const fill = createRecordingDirFill({ fetch: net.fetch });
    assert.equal((await fill.fill(started())).dir, DIR);
    assert.equal(net.calls.length, 1);
  } finally {
    Object.defineProperty(AbortSignal, 'timeout', desc);
  }
  // the record button controller hands the window's timers to the lookup
  const timers = [];
  const win = { CustomEvent: class {}, dispatchEvent: () => true, setTimeout: (fn, ms) => { timers.push(ms); return 1; }, clearTimeout: () => {} };
  const hud = createRecordingHudController({ window: win, document: {}, setInterval: () => ({}), clearInterval: () => {}, fetch: bridgeFetch().fetch });
  assert.equal((await hud.createDirFill().fill(started())).dir, DIR);
  assert.deepEqual(timers, [RECORDING_DIR_LOOKUP_MS]);
});

test('RECPATH createRecordingDirFill: a lost bridge (reset) drops events still waiting and a lookup in flight gives ""', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let n = 0;
  const fetch = async () => { n += 1; if (n === 1) await gate; return reply({ status: 'recording', recording: { id: ID }, dir: DIR }); };
  const fill = createRecordingDirFill({ fetch });
  const got = [];
  const a = fill.queue(started(), ev => got.push(['a', ev.dir]));
  const b = fill.queue(stopped(), ev => got.push(['b', ev.dir]));
  const inFlight = createRecordingDirFill({ fetch: async () => { await gate; return reply({ status: 'recording', recording: { id: ID }, dir: DIR }); } });
  const startCommand = inFlight.fill({ command: 'start', id: ID });
  await new Promise(resolve => setTimeout(resolve, 0)); // both lookups are now waiting for the bridge
  assert.equal(n, 1);
  inFlight.reset();
  fill.reset();
  release();
  await Promise.all([a, b]);
  assert.deepEqual(got, [], 'the started and stopped events queued before the loss are not delivered');
  assert.equal((await startCommand).dir, '', 'a window recorder start waiting for its folder gets none (refused as bad-dir)');
  // after reconnecting: asked again (nothing kept) and delivered
  await fill.queue(started(), ev => got.push(['c', ev.dir]));
  assert.deepEqual(got, [['c', DIR]]);
  assert.equal(n, 2);
});

// ---- surface (uc.js) wiring, cut out of the file and run with stand-ins ----
function sliceBetween(startText, endText, from = 0) {
  const start = js.indexOf(startText, from);
  assert.ok(start > 0, `found: ${startText}`);
  const end = js.indexOf(endText, start);
  assert.ok(end > start, `found end: ${endText}`);
  return js.slice(start, end + endText.length);
}
function surfaceHelpers({ fetch, hudLog }) {
  const src = [
    sliceBetween('  let screenRecordingDirFill = null;', '\n'),
    sliceBetween('  function recordingDirFill() {', '\n  }\n'),
    sliceBetween('  function withRecordingDir(event, deliver) {', '\n  }\n'),
    'return { recordingDirFill, withRecordingDir };',
  ].join('\n');
  // the record button controller, made the way recordingHud() in the surface makes it (its bridge address goes through bridgeUrl)
  const bridgeUrl = url => url.replace(':39218', ':40361');
  const hud = createRecordingHudController({ window: { CustomEvent: class {}, dispatchEvent: () => true }, document: {}, setInterval: () => ({}), clearInterval: () => {},
    requestUrl: (path) => bridgeUrl(`http://127.0.0.1:39218${path}`), fetch });
  const recordingHud = () => { hudLog.push('recordingHud'); return hud; };
  const warnings = [];
  const consoleStub = { warn: (...args) => warnings.push(args) };
  const make = new Function('recordingHud', 'TAG', 'console', src);
  return { ...make(recordingHud, '[test]', consoleStub), warnings };
}
function recordingCase() {
  const block = sliceBetween("        case 'recording':", '          return;');
  return new Function('event', 'withRecordingDir', 'handleRecordingSessionEvent', 'recordingCameraController', 'ensureRecordingTimeline', `switch (event.type) {\n${block}\n}`);
}

test('RECPATH surface: an event with dir reaches the record button, camera and step log at once, in the old order, with nothing made and no request', () => {
  const hudLog = [];
  const net = bridgeFetch();
  const { withRecordingDir } = surfaceHelpers({ fetch: net.fetch, hudLog });
  const runCase = recordingCase();
  const calls = [];
  const ev = started({ dir: DIR });
  runCase(ev, withRecordingDir,
    e => calls.push(['hud', e]),
    { onBridgeEvent: e => { calls.push(['camera', e]); return Promise.resolve(); } },
    () => ({ onRecordingEvent: (e, origin) => { calls.push(['timeline', e, origin]); return Promise.resolve(); } }));
  assert.deepEqual(calls.map(c => c[0]), ['hud', 'camera', 'timeline'], 'synchronously, same order as before');
  assert.ok(calls.every(c => c[1] === ev), 'the same event object');
  assert.equal(calls[2][2], 'bridge');
  assert.deepEqual(hudLog, [], 'nothing is made');
  assert.equal(net.calls.length, 0, 'no request');
  // camera or step log missing: the same tolerance as before
  const calls2 = [];
  runCase(stopped({ dir: DIR }), withRecordingDir, e => calls2.push(e), null, () => null);
  assert.equal(calls2.length, 1);
});

test('RECPATH surface: an event without dir is filled by id over the bridge URL first, then delivered to the same receivers in order', async () => {
  const hudLog = [];
  const net = bridgeFetch();
  const { withRecordingDir } = surfaceHelpers({ fetch: net.fetch, hudLog });
  const runCase = recordingCase();
  const calls = [];
  const receivers = [
    e => calls.push(['hud', e.state, e.dir]),
    { onBridgeEvent: e => { calls.push(['camera', e.state, e.dir]); return Promise.resolve(); } },
    () => ({ onRecordingEvent: (e, origin) => { calls.push(['timeline', e.state, e.dir, origin]); return Promise.resolve(); } }),
  ];
  runCase(started(), withRecordingDir, ...receivers);
  runCase(stopped(), withRecordingDir, ...receivers);
  assert.deepEqual(calls, [], 'waits for the folder');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, [
    ['hud', 'started', DIR], ['camera', 'started', DIR], ['timeline', 'started', DIR, 'bridge'],
    ['hud', 'stopped', DIR], ['camera', 'stopped', DIR], ['timeline', 'stopped', DIR, 'bridge'],
  ]);
  assert.deepEqual(hudLog, ['recordingHud'], 'the fill is made once, from the record button controller');
  assert.equal(net.calls.length, 1, 'one request for the recording');
  assert.equal(net.calls[0].url, 'http://127.0.0.1:40361/v1/recording', 'through bridgeUrl (test bridge port)');
});

test('RECPATH surface: the lost-bridge handler resets the folder lookup next to the record button and camera reset', () => {
  const start = js.indexOf('connectionSource.onerror = () => {');
  const body = js.slice(start, js.indexOf('scheduleReconnect();', start));
  const line = body.split('\n').find(l => l.includes('screenRecordingDirFill?.reset?.()'));
  assert.ok(line, 'reset in the lost-bridge handler');
  assert.ok(body.indexOf('screenRecordingHud?.onBridgeDisconnected?.()') < body.indexOf('screenRecordingDirFill?.reset?.()'));
  const run = new Function('screenRecordingDirFill', line.trim().replace(/\s*\/\/.*$/, ''));
  assert.doesNotThrow(() => run(null), 'flag off: nothing was made, nothing happens');
  let resets = 0;
  run({ reset: () => { resets += 1; } });
  assert.equal(resets, 1);
  assert.doesNotThrow(() => run({ reset: () => { throw new Error('x'); } }));
});

test('RECPATH surface: the window recorder start uses the command as it is with dir, and the folder by id without it', async () => {
  const line = js.split('\n').find(l => l.includes('const result = await screenRecording().start('));
  assert.ok(line, 'start statement');
  const stmt = line.trim().replace(/\s*\/\/.*$/, '');
  const run = new Function('event', 'screenRecording', 'recordingDirFill', `return (async () => { ${stmt} return result; })();`);
  const seen = [];
  const recorder = { start: async cmd => { seen.push(cmd); return { ok: true }; } };
  let fillCalls = 0;
  const fill = () => ({ fill: async ev => { fillCalls += 1; return { ...ev, dir: DIR }; } });
  const withDir = { command: 'start', id: ID, dir: DIR, label: 'x' };
  await run(withDir, () => recorder, fill);
  assert.equal(seen[0], withDir, 'flag off: the same command object');
  assert.equal(fillCalls, 0, 'no lookup');
  await run({ command: 'start', id: ID, label: 'x' }, () => recorder, fill);
  assert.deepEqual(seen[1], { command: 'start', id: ID, label: 'x', dir: DIR });
  assert.equal(fillCalls, 1);
});

test('RECPATH receivers: the record button and the window recorder refuse a dir-less event, and accept it once filled by id', async () => {
  // record button (HUD): its exact schema needs dir; filled by id, the saved-location notice names the folder
  assert.equal(HudMod.normalizeRecordingSessionEvent(started()), null, 'dir-less event: refused as before');
  const events = [], notices = [];
  class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }
  const hud = createRecordingHudController({
    window: { CustomEvent: FakeCustomEvent, dispatchEvent: ev => { events.push(ev); return true; } },
    document: { createElementNS: () => ({ setAttribute() {}, append() {}, appendChild() {}, addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} }, style: {} }) },
    now: () => T0, setInterval: () => ({}), clearInterval: () => {}, fetch: async () => { throw new Error('not used'); }, notify: msg => notices.push(msg),
  });
  const fill = createRecordingDirFill({ fetch: bridgeFetch().fetch });
  await fill.queue(started(), ev => hud.onSessionEvent(ev));
  await fill.queue(stopped(), ev => hud.onSessionEvent(ev));
  assert.deepEqual(events.map(e => [e.detail.state, e.detail.dir]), [['started', DIR], ['stopped', DIR]]);
  assert.deepEqual(notices, [RECORDING_HUD_COPY.savedAt(DIR)]);
  // window recorder: no folder -> bad-dir; the folder by id passes its folder check (the next refusal here is the missing encoder)
  const rec = createScreenRecorder({ window: { setTimeout, clearTimeout }, document: {}, IOUtils: {}, MediaRecorder: undefined, crypto: {} });
  assert.deepEqual(await rec.start({ command: 'start', id: ID }), { ok: false, reason: 'bad-dir' });
  const filled = await fill.fill({ command: 'start', id: ID });
  assert.deepEqual(await rec.start(filled), { ok: false, reason: 'encoder-unsupported' });
});

test('RECPATH receivers: the window step log starts only with a folder (filled by id), never from a dir-less event', async () => {
  const fakeWindow = { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout };
  const layer = { nodeType: 1, addEventListener() {}, removeEventListener() {} };
  const posted = [];
  const ctrl = createRecordingTimelineController({
    window: fakeWindow, document: { getElementById: () => layer, querySelectorAll: () => [] },
    IOUtils: { makeDirectory: async () => {}, write: async () => {} },
    fetch: async (_u, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 }; },
    now: () => T0, isEnabled: () => true, ensureActor: () => true, releaseActor: () => {},
    createNetworkObserver: () => ({ destroy() {} }),
  });
  assert.deepEqual(await ctrl.onRecordingEvent(started(), 'bridge'), { ok: false, reason: 'invalid-session' }, 'dir-less: refused as before');
  const fill = createRecordingDirFill({ fetch: bridgeFetch().fetch });
  const result = await fill.queue(started(), ev => ctrl.onRecordingEvent(ev, 'bridge'));
  assert.deepEqual(result, { ok: true, id: ID });
  const stop = await fill.queue(stopped(), ev => ctrl.onRecordingEvent(ev, 'bridge'));
  assert.equal(stop.ok, true);
  assert.equal(posted.flatMap(p => p.events).some(e => e.kind === 'recording.start'), true);
});
