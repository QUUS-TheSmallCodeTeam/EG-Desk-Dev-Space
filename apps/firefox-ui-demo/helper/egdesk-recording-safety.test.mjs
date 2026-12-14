import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { MASK_HOLD_MS, buildRecordingSessionEvent, createScreenRecordingService, recorderArgs } from './egdesk-screen-recording.mjs'

// Round 20261215 lane P6S-a (temporary name): microphone / user-start safety on the bridge side and in the recorder tool source.
// The recorder tool is never run here (no real screen, camera or microphone; no macOS permission request): spawn is a fake.
const HERE = path.dirname(fileURLToPath(import.meta.url))
const NONCE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718'
const OTHER = 'ffffffffffffffffffffffffffffffffffffffffffffffff'

function call(service, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:39611', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: '127.0.0.1' } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(t) { this.raw = t || ''; this.body = t ? JSON.parse(t) : null; this.writableEnded = true } }
  return service.handle(req, res, new URL(url, 'http://127.0.0.1:39611')).then(handled => ({ handled, status: res.status, body: res.body, raw: res.raw }))
}

// windowNonce: the value the Desk window reports for its own pending record-button press (null: the button was not pressed)
function fixture(t, { windowNonce = null, audio = null, crashAfterMs = null, stuck = false, closingCapMs, initialMask = null } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-p6sa-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const commands = [], sessionEvents = [], spawned = []
  let clock = 1_765_740_000_000
  let service
  const broadcast = event => {
    commands.push(event)
    if (event.command === 'locate') queueMicrotask(() => service.report({ id: event.id, state: 'located', geometry: {}, pid: 4242, ...(windowNonce ? { userNonce: windowNonce } : {}), ...(initialMask ? { initialMask } : {}) }))
  }
  const spawn = (bin, args) => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    const exit = (code, signal) => { if (child.exitCode !== null || child.signalCode !== null) return; child.exitCode = code; child.signalCode = signal; queueMicrotask(() => child.emit('exit', code, signal)) }
    child.stdin = { written: '', write(x) { this.written += x; if (!stuck && /^q/.test(x)) queueMicrotask(() => { child.stdout.emit('data', '{"event":"stopped","frames":3}\n'); exit(0, null) }) }, on() {} }
    child.kill = sig => { if (stuck && sig !== 'SIGKILL') return; exit(null, sig) }
    const micOn = args[args.indexOf('--mic') + 1] === 'on'
    setTimeout(() => {
      child.stdinAtStarted = child.stdin.written
      if (audio) child.stdout.emit('data', JSON.stringify({ event: 'audio', ...audio }) + '\n')
      child.stdout.emit('data', JSON.stringify({ event: 'started', windows: 1, windowIds: [7], display: { width: 1280, height: 720 }, video: { width: 1280, height: 720 }, fps: 5, scale: 1,
        mic: { enabled: micOn, active: micOn && !audio, reason: micOn ? (audio ? audio.reason : 'active') : 'disabled' } }) + '\n')
      if (Number.isFinite(crashAfterMs)) setTimeout(() => { child.stdout.emit('data', '{"event":"error","reason":"simulated-crash"}\n'); exit(1, null) }, crashAfterMs)
    }, 5)
    spawned.push({ bin, args, child })
    return child
  }
  service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: ev => sessionEvents.push(ev), dataDir, port: 39611, now: () => (clock += 100), spawn, exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder', startAckMs: 200, stopAckMs: 200, startupMs: 80, quitMs: 60, intMs: 60, verify: async () => ({ by: 'bridge', ok: true }), ...(closingCapMs ? { closingCapMs } : {}) })
  return { service, commands, sessionEvents, spawned, dataDir }
}

const micArg = args => args[args.indexOf('--mic') + 1]
const sidecar = (f, id) => JSON.parse(readFileSync(path.join(f.dataDir, 'recordings', `${id}.json`), 'utf8'))
const waitFor = async (pred, ms = 1500) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 5)) } }

test('P6S-a recorderArgs: --mic on only for userInitiated === true, otherwise an explicit --mic off', () => {
  const base = { pid: 4242, file: '/tmp/x.mp4', fps: 5, maxMs: 60_000, scale: 1 }
  assert.equal(micArg(recorderArgs({ ...base, userInitiated: true })), 'on')
  for (const v of [false, undefined, null, 'true', 1]) assert.equal(micArg(recorderArgs({ ...base, userInitiated: v })), 'off', `userInitiated ${JSON.stringify(v)}`)
  assert.deepEqual(recorderArgs({ ...base, userInitiated: false }).slice(0, 10), ['--pid', '4242', '--out', '/tmp/x.mp4', '--fps', '5', '--max-sec', '60', '--scale', '1'])
})

test('P6S-a: the record button start (initiator user + one-time value the Desk window confirms) gets the microphone and userInitiated: true', async t => {
  const f = fixture(t, { windowNonce: NONCE })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  assert.equal(micArg(f.spawned[0].args), 'on')
  assert.equal(f.sessionEvents.length, 1)
  assert.equal(f.sessionEvents[0].state, 'started')
  assert.equal(f.sessionEvents[0].userInitiated, true)
  assert.equal(start.body.recording.userInitiated, true)
  assert.equal(start.body.recording.initiator, 'user')
  assert.deepEqual(start.body.recording.mic, { enabled: true, active: true, reason: 'active' })
  await call(f.service, 'POST', '/v1/recording/stop')
  assert.equal(f.sessionEvents.length, 2)
  assert.equal(f.sessionEvents[1].state, 'stopped')
  assert.equal('userInitiated' in f.sessionEvents[1], false, 'only the start event carries userInitiated')
  assert.equal('saved' in f.sessionEvents[1], false, 'a saved stop keeps the old shape')
  for (const ev of f.sessionEvents) assert.ok(['started', 'stopped'].includes(ev.state), `session state ${ev.state}`)
  // the one-time value never leaves the bridge: not in replies, events, commands or the sidecar
  const snap = await call(f.service, 'GET', '/v1/recording')
  const side = readFileSync(path.join(f.dataDir, 'recordings', `${start.body.recording.id}.json`), 'utf8')
  for (const text of [start.raw, snap.raw, JSON.stringify(f.sessionEvents), JSON.stringify(f.commands), side]) assert.equal(text.includes(NONCE), false)
  assert.equal(JSON.parse(side).userInitiated, true)
  assert.equal(JSON.parse(side).initiator, 'user')
})

test('P6S-a / R2-H3: a start without the matching one-time value still records but gets no microphone and userInitiated: false', async t => {
  for (const [body, windowNonce, label] of [
    [{}, null, 'no claim, no press'],
    [{ initiator: 'user', nonce: NONCE }, null, 'claim + value but the window has no pending press'],
    [{ initiator: 'user', nonce: NONCE }, OTHER, 'wrong value (an agent start racing a real press)'],
    [{ initiator: 'user' }, NONCE, 'claim without a value'],
    [{}, NONCE, 'window press without a claim'],
    [{ initiator: 'agent', nonce: NONCE }, NONCE, 'agent initiator with the right value'],
    [{ initiator: 'http' }, null, 'http initiator'],
  ]) {
    const f = fixture(t, { windowNonce })
    const start = await call(f.service, 'POST', '/v1/recording/start', body)
    assert.equal(start.status, 200, label)
    assert.equal(micArg(f.spawned[0].args), 'off', label)
    assert.equal(f.sessionEvents[0].userInitiated, false, label)
    assert.equal(start.body.recording.userInitiated, false, label)
    await call(f.service, 'POST', '/v1/recording/stop')
    assert.equal(sidecar(f, start.body.recording.id).userInitiated, false, label)
  }
})

test('P6S-a: permission not determined -> recorded without the microphone and the fact is in the status', async t => {
  const f = fixture(t, { windowNonce: NONCE, audio: { state: 'unavailable', reason: 'microphone-permission-not-determined' } })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  assert.equal(micArg(f.spawned[0].args), 'on')
  assert.equal(start.body.recording.mic.active, false)
  assert.equal(start.body.recording.mic.reason, 'microphone-permission-not-determined')
  const snap = await call(f.service, 'GET', '/v1/recording')
  assert.equal(snap.body.recording.mic.active, false)
  await call(f.service, 'POST', '/v1/recording/stop')
  assert.equal(sidecar(f, start.body.recording.id).recorder.mic.active, false)
})

test('P6S-a: initiator and the one-time value are checked; unknown fields (userInitiated, mic) stay refused', async t => {
  const f = fixture(t)
  assert.equal((await call(f.service, 'POST', '/v1/recording/start', { initiator: 'someone' })).body.reason, 'initiator')
  assert.equal((await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: 'short' })).body.reason, 'nonce')
  assert.equal((await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: 12345678901234567890 })).body.reason, 'nonce')
  assert.equal((await call(f.service, 'POST', '/v1/recording/start', { userInitiated: true })).body.reason, 'unknown-field')
  assert.equal((await call(f.service, 'POST', '/v1/recording/start', { mic: 'on' })).body.reason, 'unknown-field')
  assert.equal(f.spawned.length, 0)
})

test('P6S-a buildRecordingSessionEvent: started carries userInitiated; a failed stop carries saved: false and a reason; a saved stop does not', () => {
  assert.equal(buildRecordingSessionEvent('started', { id: 'r', startedMs: 1, userInitiated: true }, '/d').userInitiated, true)
  assert.equal(buildRecordingSessionEvent('started', { id: 'r', startedMs: 1, userInitiated: 'true' }, '/d').userInitiated, false)
  assert.equal(buildRecordingSessionEvent('started', { id: 'r', startedMs: 1 }, '/d').userInitiated, false)
  assert.equal('userInitiated' in buildRecordingSessionEvent('stopped', { id: 'r', startedMs: 1, userInitiated: true }, '/d'), false)
  const failed = buildRecordingSessionEvent('stopped', { id: 'r', startedMs: 1, state: 'failed', error: 'recorder-exit-1: detail text' }, '/d')
  assert.equal(failed.state, 'stopped')
  assert.equal(failed.saved, false)
  assert.equal(failed.reason, 'recorder-exit-1')
  const saved = buildRecordingSessionEvent('stopped', { id: 'r', startedMs: 1, state: 'finished' }, '/d')
  assert.deepEqual(saved, { type: 'recording', state: 'stopped', id: 'r', startedAtMs: 1, dir: '/d' })
})

test('P6S-a (H0c C2): a recorder that dies during the recording ends it with a stop that says it was not saved', async t => {
  const f = fixture(t, { windowNonce: NONCE, crashAfterMs: 20 })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  await waitFor(() => f.sessionEvents.length === 2)
  assert.equal(f.sessionEvents[1].state, 'stopped')
  assert.equal(f.sessionEvents[1].saved, false)
  assert.equal(f.sessionEvents[1].reason, 'simulated-crash')
  const side = sidecar(f, start.body.recording.id)
  assert.equal(side.state, 'failed')
  assert.equal(side.stopReason, 'recorder-exited')
})

test('P6S-a (H0c D): closing() can be awaited: the recorder stops, the sidecar is closed and the stop event is out before it settles', async t => {
  const f = fixture(t, { windowNonce: NONCE })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  const closing = f.service.closing()
  assert.ok(closing && typeof closing.then === 'function', 'closing() returns a promise')
  assert.equal(f.spawned[0].child.stdin.written.endsWith('q\n'), true)
  await closing
  assert.equal(f.sessionEvents.at(-1).state, 'stopped')
  assert.equal('saved' in f.sessionEvents.at(-1), false)
  const side = sidecar(f, start.body.recording.id)
  assert.equal(side.state, 'finished')
  assert.equal(side.stopReason, 'bridge-closing')
  assert.notEqual(side.endedAt, null)
  // nothing running: closing() settles at once and sends nothing
  const before = f.sessionEvents.length
  await f.service.closing()
  assert.equal(f.sessionEvents.length, before)
})

test('P6S-a (H0c D): a recorder that does not stop in time still gets a stop event (not saved) and a closed sidecar within the cap', async t => {
  const f = fixture(t, { windowNonce: NONCE, stuck: true, closingCapMs: 40 })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  const t0 = Date.now()
  await f.service.closing()
  assert.ok(Date.now() - t0 < 1000, 'capped')
  const stop = f.sessionEvents.filter(e => e.state === 'stopped')
  assert.equal(stop.length, 1)
  assert.equal(stop[0].saved, false)
  assert.equal(stop[0].reason, 'bridge-closing')
  const side = sidecar(f, start.body.recording.id)
  assert.equal(side.state, 'failed')
  assert.notEqual(side.endedAt, null)
  await new Promise(r => setTimeout(r, 250)) // the background stop finishes (SIGKILL path) without a second stop event
  assert.equal(f.sessionEvents.filter(e => e.state === 'stopped').length, 1)
})

test('P6S-a bridge shutdown source (static): the recording is awaited before the event stream connections close', () => {
  const src = readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  const body = src.slice(src.indexOf('async function shutdown()'))
  const awaitAt = body.indexOf('await screenRecording.closing()')
  const closeAt = body.indexOf("client.close('shutdown', true)")
  assert.ok(awaitAt > 0, 'shutdown awaits screenRecording.closing()')
  assert.ok(closeAt > awaitAt, 'before the clients are closed')
})

test('P6S-a recorder source (static, never run): microphone off by default and no macOS permission request', () => {
  const src = readFileSync(path.join(HERE, '..', 'helper-native', 'screen-recorder', 'main.swift'), 'utf8')
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.doesNotMatch(code, /requestAccess/, 'the tool must not ask macOS for microphone permission')
  assert.match(code, /environment\["EGDESK_RECORDING_MIC"\]\?\.lowercased\(\) == "on"/, 'the environment turns the microphone on only with "on"')
  assert.doesNotMatch(code, /EGDESK_RECORDING_MIC"\]\?\.lowercased\(\) != "off"/)
  assert.match(code, /authorizationStatus\(for: \.audio\)/)
  assert.match(code, /case \.notDetermined:[\s\S]*?microphone-permission-not-determined[\s\S]*?return/)
  assert.match(code, /case \.denied, \.restricted:[\s\S]*?microphone-permission-denied[\s\S]*?return/)
  assert.match(code, /"mic": \["enabled": micEnabled, "active": micActive, "reason": micReason\]/, 'the started event reports the microphone state')
})

test('P6S-a / R2-M1: with an initial mask the tool is told to cover whole frames until the first mask, and the mask is on stdin before the tool says started', async t => {
  const base = { pid: 4242, file: '/tmp/x.mp4', fps: 5, maxMs: 60_000, scale: 1 }
  assert.deepEqual(recorderArgs({ ...base, holdUntilMaskMs: 3000 }).slice(-2), ['--hold-until-mask', '3000'])
  assert.equal(recorderArgs({ ...base }).includes('--hold-until-mask'), false)
  assert.equal(recorderArgs({ ...base, holdUntilMaskMs: 0 }).includes('--hold-until-mask'), false)
  assert.equal(MASK_HOLD_MS, 3000)
  const f = fixture(t, { initialMask: { boxes: [{ x: 120, y: 240, width: 180, height: 30 }], fallback: false } })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  assert.equal(start.status, 200)
  const args = f.spawned[0].args
  assert.equal(args[args.indexOf('--hold-until-mask') + 1], String(MASK_HOLD_MS))
  const line = '{"mask":[{"x":120,"y":240,"w":180,"h":30}],"rev":1}\n'
  assert.equal(f.spawned[0].child.stdinAtStarted, line, 'the initial mask was written before the tool reported started')
  assert.equal(f.spawned[0].child.stdin.written, line, 'and only once')
  await call(f.service, 'POST', '/v1/recording/stop')
  const side = sidecar(f, start.body.recording.id)
  assert.equal(side.mask, 'recorder-stdin')
  assert.equal(side.maskRevision, 1)
  // a failed initial mask (fallback, no boxes) covers everything from the first frame too
  const g = fixture(t, { initialMask: { boxes: [], fallback: true, reason: 'initial-mask-failed' } })
  await call(g.service, 'POST', '/v1/recording/start', {})
  assert.match(g.spawned[0].child.stdinAtStarted, /^\{"mask":\[\{"x":0,"y":0,"w":\d+,"h":\d+\}\],"rev":1\}\n$/)
  await call(g.service, 'POST', '/v1/recording/stop')
  // no initial mask from the window: no hold (the old behaviour; frames are not blacked out for nothing)
  const h = fixture(t)
  await call(h.service, 'POST', '/v1/recording/start', {})
  assert.equal(h.spawned[0].args.includes('--hold-until-mask'), false)
  await call(h.service, 'POST', '/v1/recording/stop')
})

test('P6S-a / R2-M1 recorder source (static, never run): the hold option covers whole frames until the first mask line or the time limit', () => {
  const src = readFileSync(path.join(HERE, '..', 'helper-native', 'screen-recorder', 'main.swift'), 'utf8')
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.match(code, /var holdUntilMaskMs = 0/, 'off unless asked')
  assert.match(code, /case "--hold-until-mask": holdUntilMaskMs = Int\(v \?\? ""\) \?\? -1/)
  assert.match(code, /holdUntilMaskMs < 0 \|\| holdUntilMaskMs > 60000/, 'bounded')
  assert.match(code, /func setMask\([^)]*\) \{ lock\.lock\(\); boxes = list; rev = r; maskSeen = true; lock\.unlock\(\)/)
  assert.match(code, /let held = holdUntilMaskMs > 0 && !maskSeen && Date\(\)\.timeIntervalSince\(startedAt\) \* 1000 < Double\(holdUntilMaskMs\)/)
  assert.match(code, /if held \{ list = \[Box\(x: 0, y: 0, w: 1_000_000, h: 1_000_000\)\] \}\n\s*if !list\.isEmpty \{/, 'the held frame goes through the same painting path and counts as masked')
  // the stdin reader starts before the capture, so an early mask line is applied before the first frame
  assert.ok(code.indexOf('Thread.detachNewThread') < code.indexOf('Task { await rec.start() }'))
})
