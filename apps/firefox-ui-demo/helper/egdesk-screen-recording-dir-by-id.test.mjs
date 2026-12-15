// Round 20261215 RECPATH (임시 이름: this file, the flag EGDESK_RECORDING_DIR_BY_ID, the options dirById / recordingDirOf, the method dirOf).
// Decision 5 alternative, behind a flag that is off by default: with the flag on, a recording's broadcasts (the window 'start' command and
// the 'recording' session events) carry no absolute folder `dir`, and a receiver that needs it gets it by recording id (the window: the
// existing loopback GET /v1/recording; the bridge's step log: dirOf(id) in this process). Flag off: every broadcast is the same, byte for
// byte, as before (the golden lines below were taken from the module of base commit ccff66a0 with this file's own scenarios).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// runner-begin (RECPATH): the same scenario code is run on the base module to take the golden lines
const T0 = 1_765_760_000_000
const USER_NONCE = 'N0nceValue_0123456789abcdef'
const sha = b => createHash('sha256').update(b).digest('hex')

function call(service, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:39461', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: '127.0.0.1' } })
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h) },
    end(t) { this.body = t ? JSON.parse(t) : null; this.writableEnded = true },
  }
  return service.handle(req, res, new URL(url, 'http://127.0.0.1:39461')).then(() => ({ status: res.status, body: res.body }))
}

function spawnStub() {
  return () => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    child.stdin = {
      write(x) { if (/^q/.test(x)) queueMicrotask(() => { child.stdout.emit('data', '{"event":"stopped","frames":5,"maskedFrames":5}\n'); child.exitCode = 0; child.emit('exit', 0, null) }) },
      on() {},
    }
    child.kill = sig => { child.signalCode = sig; queueMicrotask(() => child.emit('exit', null, sig)) }
    setTimeout(() => child.stdout.emit('data', '{"event":"started","windows":1,"windowIds":[77],"display":{"width":1512,"height":982},"video":{"width":1512,"height":982},"fps":5,"scale":1}\n'), 5)
    return child
  }
}

/** One recording from start to stop (or bridge closing). lines: every broadcast ('B ') and session event ('S ') as JSON, in order, with the
 *  temporary data folder written <DATA> and the random recording id <ID>. attach(service) may return a function that sees every broadcast. */
async function record(createService, { source, label, fps, user = false, closing = false, noStopReport = false, options = {}, attach = null } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-recpath-'))
  const rdir = path.join(dataDir, 'recordings')
  const raw = []
  let service = null, seen = null
  const keep = (tag, ev) => { raw.push(tag + JSON.stringify(ev)); try { seen?.(ev) } catch {} }
  const broadcast = ev => {
    keep('B ', ev)
    if (ev.command === 'locate') queueMicrotask(() => service.report({ id: ev.id, state: 'located', geometry: {}, pid: 4242, ...(user ? { userNonce: USER_NONCE } : {}) }))
    if (source !== 'window') return
    queueMicrotask(() => {
      if (ev.command === 'start') {   // the Desk window: its folder comes in the command (flag off) or by id from GET /v1/recording (flag on)
        const folder = typeof ev.dir === 'string' ? ev.dir : rdir
        fs.mkdirSync(folder, { recursive: true })
        const b = Buffer.from('webm')
        fs.writeFileSync(path.join(folder, `${ev.id}.webm`), b)
        fs.writeFileSync(path.join(folder, `${ev.id}.json`), JSON.stringify({ id: ev.id, totalBytes: b.length, segments: [{ index: 0, offset: 0, bytes: b.length, sha256: sha(b) }] }))
        service.report({ id: ev.id, state: 'started', info: { state: 'recording' }, ...(user ? { userNonce: USER_NONCE } : {}) })
      } else if (ev.command === 'stop' && !noStopReport) {
        service.report({ id: ev.id, state: 'stopped', info: { state: 'finished', error: null } })
      }
    })
  }
  service = createService({
    enabled: () => true, broadcast, emitSessionEvent: ev => keep('S ', ev), dataDir, port: 39461, pid: 4242, now: () => T0,
    spawn: spawnStub(), exists: async () => true, recorderPath: '/x/egdesk-screen-recorder', startAckMs: 200, stopAckMs: 200,
    startupMs: 80, quitMs: 60, intMs: 60, closingCapMs: 300, verify: async () => ({ by: 'bridge', ok: true }), ...options,
  })
  seen = typeof attach === 'function' ? attach(service) : null
  const body = { ...(source ? { source } : {}), ...(label ? { label } : {}), ...(fps ? { fps } : {}), ...(user ? { initiator: 'user', nonce: USER_NONCE } : {}) }
  const start = await call(service, 'POST', '/v1/recording/start', body)
  const id = start.body?.recording?.id
  const during = await call(service, 'GET', '/v1/recording')
  const dirOfDuring = typeof service.dirOf === 'function' ? service.dirOf(id) : undefined
  let stop = null
  if (closing) await service.closing()
  else stop = await call(service, 'POST', '/v1/recording/stop')
  await new Promise(resolve => setTimeout(resolve, 30))
  const after = await call(service, 'GET', '/v1/recording')
  const norm = s => s.split(dataDir).join('<DATA>').split(id || '\u0000').join('<ID>')
  return { service, dataDir, rdir, id, start, stop, during, after, dirOfDuring, raw, lines: raw.map(norm), cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) }
}

const SCENARIOS = {
  windowLabelFps: { source: 'window', label: 'demo run', fps: 4 },
  defaultUser: { user: true },
  windowClosingNoReport: { source: 'window', closing: true, noStopReport: true },
}
// runner-end

// Taken from base ccff66a0 (helper/egdesk-screen-recording.mjs before this lane) with the scenarios above.
const GOLDEN_OFF = {
  windowLabelFps: [
    'B {"type":"recording.command","v":1,"provider":"codex","command":"start","id":"<ID>","ts":1765760000000,"label":"demo run","dir":"<DATA>/recordings","owner":{"kind":"bridge-http","label":"demo run"},"bridgePid":4242,"fps":4}',
    'S {"type":"recording","state":"started","id":"<ID>","startedAtMs":1765760000000,"dir":"<DATA>/recordings","userInitiated":false}',
    'B {"type":"recording.command","v":1,"provider":"codex","command":"stop","id":"<ID>","ts":1765760000000,"reason":"requested"}',
    'S {"type":"recording","state":"stopped","id":"<ID>","startedAtMs":1765760000000,"dir":"<DATA>/recordings"}',
  ],
  defaultUser: [
    'B {"type":"recording.command","v":1,"provider":"codex","command":"locate","id":"<ID>","ts":1765760000000}',
    'B {"type":"recording.command","v":1,"provider":"codex","command":"indicator","id":"<ID>","ts":1765760000000,"on":true,"display":{"width":1512,"height":982},"fps":5,"scale":1}',
    'S {"type":"recording","state":"started","id":"<ID>","startedAtMs":1765760000000,"dir":"<DATA>/recordings","userInitiated":true}',
    'B {"type":"recording.command","v":1,"provider":"codex","command":"indicator","id":"<ID>","ts":1765760000000,"on":false}',
    'S {"type":"recording","state":"stopped","id":"<ID>","startedAtMs":1765760000000,"dir":"<DATA>/recordings"}',
  ],
  windowClosingNoReport: [
    'B {"type":"recording.command","v":1,"provider":"codex","command":"start","id":"<ID>","ts":1765760000000,"label":"","dir":"<DATA>/recordings","owner":{"kind":"bridge-http","label":""},"bridgePid":4242}',
    'S {"type":"recording","state":"started","id":"<ID>","startedAtMs":1765760000000,"dir":"<DATA>/recordings","userInitiated":false}',
    'B {"type":"recording.command","v":1,"provider":"codex","command":"stop","id":"<ID>","ts":1765760000000,"reason":"bridge-closing"}',
    'S {"type":"recording","state":"stopped","id":"<ID>","startedAtMs":1765760000000,"dir":"<DATA>/recordings","saved":false,"reason":"bridge-closing"}',
  ],
}

const ON = { dirById: () => true }
const OFF = { dirById: () => false }
const withEnv = async (value, fn) => {
  const saved = process.env.EGDESK_RECORDING_DIR_BY_ID
  if (value === undefined) delete process.env.EGDESK_RECORDING_DIR_BY_ID
  else process.env.EGDESK_RECORDING_DIR_BY_ID = value
  try { return await fn() } finally { if (saved === undefined) delete process.env.EGDESK_RECORDING_DIR_BY_ID; else process.env.EGDESK_RECORDING_DIR_BY_ID = saved }
}

test('RECPATH flag off (default, env unset, and explicit off): every broadcast is byte-identical to base ccff66a0', async t => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    for (const [mode, options] of [['env unset', {}], ['explicit off', OFF]]) {
      const r = await withEnv(undefined, () => record(createScreenRecordingService, { ...scenario, options }))
      t.after(r.cleanup)
      assert.deepEqual(r.lines, GOLDEN_OFF[name], `${name} (${mode}): same broadcasts, same bytes`)
      assert.equal(Buffer.from(r.lines.join('\n')).equals(Buffer.from(GOLDEN_OFF[name].join('\n'))), true, `${name} (${mode}): byte comparison`)
      assert.equal(r.dirOfDuring, null, `${name} (${mode}): no lookup by id for a recording started with the flag off`)
      assert.equal(r.service.dirOf(r.id), null)
    }
  }
  // An env value other than exactly 'on' leaves it off.
  for (const value of ['1', 'true', 'ON', '']) {
    const r = await withEnv(value, () => record(createScreenRecordingService, SCENARIOS.windowLabelFps))
    t.after(r.cleanup)
    assert.deepEqual(r.lines, GOLDEN_OFF.windowLabelFps, `env ${JSON.stringify(value)} is off`)
  }
})

test('RECPATH flag on: no broadcast carries dir or the folder path; the only change is the dir key', async t => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    for (const [mode, run] of [['option', () => record(createScreenRecordingService, { ...scenario, options: ON })], ['env on', () => withEnv('on', () => record(createScreenRecordingService, scenario))]]) {
      const r = await run()
      t.after(r.cleanup)
      assert.equal(r.raw.length, GOLDEN_OFF[name].length, `${name} (${mode}): same number of broadcasts`)
      for (const line of r.raw) {
        assert.equal(line.includes(r.dataDir), false, `${name} (${mode}): no folder path in ${line}`)
        assert.equal(line.includes(os.homedir()), false, `${name} (${mode}): no home path in ${line}`)
        assert.equal(Object.hasOwn(JSON.parse(line.slice(2)), 'dir'), false, `${name} (${mode}): no dir key in ${line}`)
      }
      assert.deepEqual(r.lines, GOLDEN_OFF[name].map(l => l.replace(',"dir":"<DATA>/recordings"', '')), `${name} (${mode}): every other byte as with the flag off`)
    }
  }
})

test('RECPATH flag on: the window gets the folder by id from the existing GET /v1/recording (current while recording, last after the stop)', async t => {
  for (const scenario of [SCENARIOS.windowLabelFps, SCENARIOS.defaultUser]) {
    const r = await record(createScreenRecordingService, { ...scenario, options: ON })
    t.after(r.cleanup)
    assert.equal(r.start.status, 200)
    assert.equal(r.during.status, 200)
    assert.equal(r.during.body.recording.id, r.id, 'while recording the reply names this id')
    assert.equal(r.during.body.dir, r.rdir, 'and gives its folder')
    assert.equal(r.after.body.recording, null)
    assert.equal(r.after.body.last.id, r.id, 'after the stop the last recording has this id')
    assert.equal(r.after.body.dir, r.rdir)
    if (scenario.source === 'window') {
      // the window wrote its files in the folder it got by id (no folder in the command)
      assert.equal(fs.existsSync(path.join(r.rdir, `${r.id}.webm`)), true)
      assert.equal(r.stop.body.status, 'finished')
    }
  }
})

test('RECPATH dirOf: only the current or last recording, only when it was started with the flag on', async t => {
  const r = await record(createScreenRecordingService, { ...SCENARIOS.defaultUser, options: ON })
  t.after(r.cleanup)
  assert.equal(r.dirOfDuring, r.rdir, 'current recording')
  assert.equal(r.service.dirOf(r.id), r.rdir, 'last recording')
  assert.equal(r.service.dirOf('rec-20251215000000-abcdef'), null, 'unknown id')
  for (const bad of [undefined, null, '', 42, {}]) assert.equal(r.service.dirOf(bad), null)
  // a flag that throws is off
  const thrown = await record(createScreenRecordingService, { ...SCENARIOS.windowLabelFps, options: { dirById: () => { throw new Error('x') } } })
  t.after(thrown.cleanup)
  assert.deepEqual(thrown.lines, GOLDEN_OFF.windowLabelFps)
})

const TIMELINE_ENV = { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }
// The bridge's step log, made and fed the way codex-bridge-server.mjs does (broadcast() hands every 'recording' event to it).
function attachTimeline(holder, { wireDirOf = true, spy = null } = {}) {
  return service => {
    holder.timeline = createRecordingTimelineService({ env: TIMELINE_ENV, recordingsDir: service.snapshot().dir, reorderWindowMs: 0,
      ...(wireDirOf ? { recordingDirOf: id => { spy?.push(id); return service.dirOf(id) } } : {}) })
    holder.results = []
    return ev => { if (ev?.type === 'recording') holder.results.push(holder.timeline.onRecordingEvent(ev)) }
  }
}

test('RECPATH flag on: the bridge step log gets the folder by id (dirOf) and writes <dir>/<id>.timeline.jsonl from start to stop', async t => {
  for (const scenario of [SCENARIOS.defaultUser, SCENARIOS.windowLabelFps]) {
    const holder = {}, asked = []
    const r = await record(createScreenRecordingService, { ...scenario, options: ON, attach: attachTimeline(holder, { spy: asked }) })
    t.after(r.cleanup)
    const results = await Promise.all(holder.results)
    assert.equal(results[0].ok, true, 'the step log opened')
    assert.equal(results[0].filePath, path.join(r.rdir, `${r.id}.timeline.jsonl`))
    assert.deepEqual(asked, [r.id], 'asked once, by the recording id')
    const lines = fs.readFileSync(path.join(r.rdir, `${r.id}.timeline.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    assert.equal(lines[0].kind, 'recording.start')
    assert.equal(lines[0].data.recordingId, r.id)
    assert.equal(lines.at(-1).kind, 'recording.stop')
    assert.equal(results.at(-1).ok, true, 'closed at the stop')
  }
})

test('RECPATH negative controls for the step log: flag off never asks; flag on without a lookup opens nothing', async t => {
  // flag off: the event carries dir, recordingDirOf is never called, the file is where base writes it
  const holder = {}, asked = []
  const off = await record(createScreenRecordingService, { ...SCENARIOS.defaultUser, options: OFF, attach: attachTimeline(holder, { spy: asked }) })
  t.after(off.cleanup)
  const offResults = await Promise.all(holder.results)
  assert.deepEqual(asked, [], 'no lookup with the flag off')
  assert.equal(offResults[0].ok, true)
  assert.equal(offResults[0].filePath, path.join(off.rdir, `${off.id}.timeline.jsonl`))
  // flag on but no lookup wired: no folder, so nothing is opened (fail closed)
  const bare = {}
  const on = await record(createScreenRecordingService, { ...SCENARIOS.defaultUser, options: ON, attach: attachTimeline(bare, { wireDirOf: false }) })
  t.after(on.cleanup)
  const onResults = await Promise.all(bare.results)
  assert.deepEqual(onResults[0], { ok: false, reason: 'invalid-session' })
  assert.equal(fs.existsSync(path.join(on.rdir, `${on.id}.timeline.jsonl`)), false)
  // a lookup that answers null or throws also opens nothing
  for (const recordingDirOf of [() => null, () => { throw new Error('x') }, () => 'relative/dir']) {
    const tl = createRecordingTimelineService({ env: TIMELINE_ENV, reorderWindowMs: 0, recordingDirOf })
    assert.deepEqual(await tl.onRecordingEvent({ type: 'recording', state: 'started', id: 'rec-20251215000000-abcdef', startedAtMs: T0 }), { ok: false, reason: 'invalid-session' })
  }
})

test('RECPATH bridge wiring (static): the step log is given the lookup by id; the flag is read only as exactly "on"', () => {
  const server = fs.readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  assert.match(server, /createRecordingTimelineService\(\{[^\n]*recordingsDir: screenRecording\.snapshot\(\)\.dir, recordingDirOf: id => screenRecording\.dirOf\(id\) \}\)/)
  const src = fs.readFileSync(path.join(HERE, 'egdesk-screen-recording.mjs'), 'utf8')
  assert.match(src, /dirById = \(\) => process\.env\.EGDESK_RECORDING_DIR_BY_ID === 'on' \/\* 임시 이름/)
  assert.equal((src.match(/EGDESK_RECORDING_DIR_BY_ID/g) || []).length >= 1, true)
})
