// Round 20261215 R9FIX M2 (임시 이름: this file name and its local helpers). EGDESK_RECORDING_REPORT_CHECK (H0CWIN F3, default off).
// R9 review M2: one lsof/ps failure (error or timeout) was kept per pid and per connection with no end, so every later report from that
// Firefox was refused until the bridge restarted. Now a failed check is dropped once it settles and the next report is checked again; a
// finished check stays cached as before. The recorder tool is never run (spawn is a fake): no screen, camera or microphone is used.
// Negative controls: check off asks lsof/ps nothing and accepts the report; a check that keeps failing keeps refusing (still fail closed).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { createReportPeerIdentifier, createScreenRecordingService } from './egdesk-screen-recording.mjs'

const OWN = 100, FIREFOX = 4242
const FF_EXE = '/Applications/Firefox.app/Contents/MacOS/firefox'
const PROFILE = '/p/egd'

// Fake OS for createReportPeerIdentifier's run(bin, args): 'peer' = lsof of the TCP connection, 'txt' = lsof of the executable, 'ps' = ps.
// fail[kind] = how many next calls of that kind throw (Infinity: all of them), like an lsof/ps error or timeout.
function fakeOs({ localPort, fail = {} } = {}) {
  const left = { peer: 0, txt: 0, ps: 0, ...fail }
  const calls = { peer: 0, txt: 0, ps: 0 }
  const run = async (bin, args) => {
    const kind = path.basename(bin) === 'ps' ? 'ps' : args.includes('txt') ? 'txt' : 'peer'
    calls[kind]++
    if (left[kind] > 0) { left[kind]--; throw new Error(`${kind} timeout`) }
    if (kind === 'txt') return `p${FIREFOX}\nftxt\nn${FF_EXE}\n`
    if (kind === 'ps') return `${FF_EXE} -profile ${PROFILE} -no-remote\n`
    const remotePort = Number(args.find(a => a.startsWith('-iTCP:')).slice('-iTCP:'.length))
    return `p${OWN}\nf5\nn127.0.0.1:${localPort}->127.0.0.1:${remotePort}\np${FIREFOX}\nf7\nn127.0.0.1:${remotePort}->127.0.0.1:${localPort}\n`
  }
  return { run, calls }
}
const identifierFor = fake => createReportPeerIdentifier({ ownPid: OWN, profile: () => PROFILE, run: fake.run })
const ACCEPTED = Object.freeze({ ok: true, pid: FIREFOX, exe: FF_EXE })

test('R9FIX M2: one failed lsof/ps check is not kept; the next report on the same connection and pid is checked again, a finished check stays cached', async () => {
  const req = { socket: { remotePort: 51000, localPort: 39218 } }
  for (const kind of ['peer', 'txt', 'ps']) {
    const fake = fakeOs({ localPort: 39218, fail: { [kind]: 1 } })
    const identify = identifierFor(fake)
    const first = await identify(req)
    assert.equal(first.ok, false, `${kind}: the report met by the failure is refused (fail closed)`)
    assert.equal(first.reason, 'reporter-check-failed')
    assert.deepEqual(await identify(req), ACCEPTED, `${kind}: the next report is checked again and accepted (before the fix: refused again, no new lsof/ps)`)
    assert.equal(fake.calls[kind], 2, `${kind}: asked twice, once failed and once fine`)
    const after = { ...fake.calls }
    assert.deepEqual(await identify(req), ACCEPTED)
    assert.deepEqual(fake.calls, after, `${kind}: a finished check stays cached (no new lsof/ps), as before`)
  }

  // Reports that arrive while one check runs share it (one lsof), and the failure is still not kept afterwards.
  const shared = fakeOs({ localPort: 39218, fail: { txt: 1 } })
  const identifyShared = identifierFor(shared)
  const both = await Promise.all([identifyShared(req), identifyShared(req)])
  assert.deepEqual(both.map(r => r.reason), ['reporter-check-failed', 'reporter-check-failed'])
  assert.equal(shared.calls.txt, 1, 'concurrent reports share the running check')
  assert.deepEqual(await identifyShared(req), ACCEPTED)
  assert.equal(shared.calls.txt, 2)

  // Control: a check that keeps failing keeps refusing, and each report asks again; the connection lookup that worked stays cached.
  const down = fakeOs({ localPort: 39218, fail: { txt: Infinity } })
  const identifyDown = identifierFor(down)
  for (let i = 0; i < 3; i++) assert.equal((await identifyDown(req)).reason, 'reporter-check-failed')
  assert.equal(down.calls.txt, 3)
  assert.equal(down.calls.peer, 1)
})

// One recording service with a fake recorder; the window reports over one keep-alive connection, like the real window.
function serviceFixture(t, { check, identifyReporter, port = 39618, startAckMs = 400 } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-r9fix-m2-'))
  const timers = new Set()
  const setTimer = (fn, ms) => { const h = setTimeout(() => { timers.delete(h); fn() }, ms); timers.add(h); return h }
  const clearTimer = h => { timers.delete(h); clearTimeout(h) }
  const socket = { remoteAddress: '127.0.0.1', remotePort: 51123, localPort: port }
  const post = (url, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method: 'POST', url, headers: { host: `127.0.0.1:${port}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(x) { this.body = x ? JSON.parse(x) : null; this.writableEnded = true } }
    return service.handle(req, res, new URL(url, `http://127.0.0.1:${port}`)).then(() => ({ status: res.status, body: res.body }))
  }
  const reports = [], spawned = []
  const broadcast = event => {
    if (event.type !== 'recording.command' || event.command !== 'locate') return
    Promise.resolve().then(async () => reports.push(await post('/v1/recording/report', { id: event.id, state: 'located', geometry: {}, pid: FIREFOX, initialMask: null })))
  }
  const spawn = (bin, args) => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    const exit = (code, signal) => { if (child.exitCode !== null || child.signalCode !== null) return; child.exitCode = code; child.signalCode = signal; queueMicrotask(() => child.emit('exit', code, signal)) }
    child.stdin = { write(x) { if (/^q/.test(x)) queueMicrotask(() => { child.stdout.emit('data', '{"event":"stopped","frames":3}\n'); exit(0, null) }) }, on() {} }
    child.kill = sig => exit(null, sig)
    setTimer(() => child.stdout.emit('data', JSON.stringify({ event: 'started', windows: 1, windowIds: [7], display: { width: 1280, height: 720 }, fps: 5, scale: 1, mic: { enabled: false, active: false, reason: 'disabled' } }) + '\n'), 5)
    spawned.push({ bin, args })
    return child
  }
  let clock = 1_765_740_000_000
  const service = createScreenRecordingService({ enabled: () => true, broadcast, dataDir, port, now: () => (clock += 100), spawn, exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder', startAckMs, stopAckMs: 400, startupMs: 2000, quitMs: 500, intMs: 500, verify: async () => ({ by: 'bridge', ok: true }),
    setTimer, clearTimer, reportCheck: () => check, identifyReporter, platform: 'darwin', toolExists: () => true, reportCheckLog: () => {} })
  t.after(async () => {
    try { await service.closing({ capMs: 200 }) } catch {}
    for (const h of timers) clearTimer(h)
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { service, post, reports, spawned }
}
const pidArg = args => args[args.indexOf('--pid') + 1]

test('R9FIX M2 service: with EGDESK_RECORDING_REPORT_CHECK on, one transient lsof failure fails that recording only; the next recording of the same Firefox is checked again and starts', { timeout: 15_000 }, async t => {
  const fake = fakeOs({ localPort: 39618, fail: { txt: 1 } })
  const f = serviceFixture(t, { check: true, identifyReporter: identifierFor(fake) })
  const first = await f.post('/v1/recording/start', { initiator: 'agent' })
  assert.equal(first.status, 504, 'the recording whose only report met the failure ends as no-window-ack (fail closed)')
  assert.equal(first.body.status, 'no-window-ack')
  assert.deepEqual([f.reports[0].status, f.reports[0].body], [403, { status: 'refused', reason: 'reporter-check-failed' }])
  assert.equal(f.spawned.length, 0)

  const second = await f.post('/v1/recording/start', { initiator: 'agent' })
  assert.equal(second.status, 200, 'before the fix this was refused again (the kept failure) and ended as no-window-ack')
  assert.equal(f.reports[1].status, 200)
  assert.equal(f.spawned.length, 1)
  assert.equal(pidArg(f.spawned[0].args), String(FIREFOX))
  assert.equal(fake.calls.txt, 2, 'the pid was checked again on the next report')
  assert.equal(fake.calls.peer, 1, 'the connection lookup that worked stayed cached')
  await f.post('/v1/recording/stop')

  // Control (check on, the check keeps failing): every report is refused, so the second recording fails too (no fail-open).
  const downFake = fakeOs({ localPort: 39619, fail: { txt: Infinity } })
  const down = serviceFixture(t, { check: true, identifyReporter: identifierFor(downFake), port: 39619 })
  for (let i = 0; i < 2; i++) assert.equal((await down.post('/v1/recording/start', { initiator: 'agent' })).status, 504)
  assert.deepEqual(down.reports.map(r => r.body.reason), ['reporter-check-failed', 'reporter-check-failed'])
  assert.equal(down.spawned.length, 0)
})

test('R9FIX M2 negative control: with EGDESK_RECORDING_REPORT_CHECK off nothing asks lsof/ps and the first report is accepted (same as before)', { timeout: 15_000 }, async t => {
  const fake = fakeOs({ localPort: 39620, fail: { peer: Infinity, txt: Infinity, ps: Infinity } })
  let identifyCalls = 0
  const identify = createReportPeerIdentifier({ ownPid: OWN, profile: () => PROFILE, run: (...a) => { identifyCalls++; return fake.run(...a) } })
  const f = serviceFixture(t, { check: false, identifyReporter: identify, port: 39620 })
  const start = await f.post('/v1/recording/start', { initiator: 'agent' })
  assert.equal(start.status, 200)
  assert.equal(f.reports[0].status, 200)
  assert.equal(pidArg(f.spawned[0].args), String(FIREFOX))
  assert.equal(identifyCalls, 0)
  assert.deepEqual(fake.calls, { peer: 0, txt: 0, ps: 0 })
  await f.post('/v1/recording/stop')
})
