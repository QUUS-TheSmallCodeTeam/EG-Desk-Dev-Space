import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { REPORT_CHECK, createReportPeerIdentifier, createScreenRecordingService, parseLsofPeer, reportCheckUnsupportedReason } from './egdesk-screen-recording.mjs'

// Round 20261215 H0CWIN F3 (임시 이름: EGDESK_RECORDING_REPORT_CHECK / reportCheck / identifyReporter / createReportPeerIdentifier).
// Who may send /v1/recording/report. The recorder tool is never run (spawn is a fake): no screen, camera or microphone is used.
// Each attack is run twice: check off (negative control: the forged report still wins, as observed in H0CWIN W7/W7C) and check on.
const NONCE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718'
const FIREFOX = 4242, ATTACKER = 6666, OTHER_FIREFOX = 5151
// fake OS view of the sender of each request: socket.fakePid -> process; only FIREFOX and OTHER_FIREFOX are allowed Firefox processes
const PROCS = { [FIREFOX]: { ok: true }, [OTHER_FIREFOX]: { ok: true }, [ATTACKER]: { ok: false, reason: 'reporter-not-firefox' } }
const fakeIdentify = async req => {
  const pid = req.socket.fakePid
  if (pid === 'broken') throw new Error('lsof missing')
  const p = PROCS[pid]
  return p ? { ...p, pid } : { ok: false, reason: 'reporter-not-found' }
}

function call(service, method, url, body, fakePid = null, port = 39611) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host: `127.0.0.1:${port}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: '127.0.0.1', remotePort: 50000 + Math.floor(Math.random() * 9000), localPort: port, fakePid } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(t) { this.raw = t || ''; this.body = t ? JSON.parse(t) : null; this.writableEnded = true } }
  return service.handle(req, res, new URL(url, `http://127.0.0.1:${port}`)).then(handled => ({ handled, status: res.status, body: res.body }))
}

// onCommand(event, service, log): what the senders do when the bridge broadcasts a recording command (all via HTTP, like the real window)
function fixture(t, { check, onCommand, identify = fakeIdentify, startAckMs = 2000, stopAckMs = 2000, port = 39611, setTimer: customSetTimer, clearTimer: customClearTimer, platform, toolExists, reportCheckLog } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-h0cwinf3-'))
  const timers = new Set()
  const pendingCommands = []
  let service
  const trackTimer = (fn, ms) => {
    const timer = (customSetTimer || setTimeout)(() => { timers.delete(timer); fn() }, ms)
    timers.add(timer)
    return timer
  }
  const untrackTimer = timer => { timers.delete(timer); (customClearTimer || clearTimeout)(timer) }
  t.after(async () => {
    try { await service?.closing({ capMs: 200 }) } catch {}
    for (const timer of timers) untrackTimer(timer)
    rmSync(dataDir, { recursive: true, force: true })
  })
  const spawned = [], sessionEvents = [], log = []
  let clock = 1_765_740_000_000
  const broadcast = event => {
    if (event.type !== 'recording.command' || !onCommand) return
    const done = Promise.resolve().then(() => onCommand(event, service, log))
    pendingCommands.push(done)
  }
  const spawn = (bin, args) => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    const exit = (code, signal) => { if (child.exitCode !== null || child.signalCode !== null) return; child.exitCode = code; child.signalCode = signal; queueMicrotask(() => child.emit('exit', code, signal)) }
    child.stdin = { written: '', write(x) { this.written += x; if (/^q/.test(x)) queueMicrotask(() => { child.stdout.emit('data', '{"event":"stopped","frames":3}\n'); exit(0, null) }) }, on() {} }
    child.kill = sig => exit(null, sig)
    const micOn = args[args.indexOf('--mic') + 1] === 'on'
    trackTimer(() => child.stdout.emit('data', JSON.stringify({ event: 'started', windows: 1, windowIds: [7], display: { width: 1280, height: 720 }, fps: 5, scale: 1, mic: { enabled: micOn, active: micOn, reason: micOn ? 'active' : 'disabled' } }) + '\n'), 5)
    spawned.push({ bin, args, child })
    return child
  }
  service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: ev => sessionEvents.push(ev), dataDir, port, now: () => (clock += 100), spawn, exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder', startAckMs, stopAckMs, startupMs: 2000, quitMs: 500, intMs: 500, verify: async () => ({ by: 'bridge', ok: true }),
    setTimer: trackTimer, clearTimer: untrackTimer, reportCheck: () => check, identifyReporter: identify, platform, toolExists, reportCheckLog })
  const drainCommands = () => Promise.allSettled([...pendingCommands])
  return { service, spawned, sessionEvents, log, drainCommands }
}
const arg = (args, k) => args[args.indexOf(k) + 1]
const located = (id, pid, userNonce = null) => ({ id, state: 'located', geometry: {}, pid, initialMask: null, ...(userNonce ? { userNonce } : {}) })

// H0CWIN W7C: a local process that started the recording itself (initiator user + its own one-time value) races the window with a forged 'located'
const raceLocated = async (event, service, log) => {
  if (event.command !== 'locate') return
  log.push(['forged', await call(service, 'POST', '/v1/recording/report', located(event.id, ATTACKER, NONCE), ATTACKER)])
  log.push(['window', await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX), FIREFOX)])  // the window: no pending press
}

test('H0CWIN F3 negative control (check off = current behaviour): the forged first located report names the recorder --pid and turns the microphone on', { timeout: 15_000 }, async t => {
  const f = fixture(t, { check: false, onCommand: raceLocated })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  assert.equal(arg(f.spawned[0].args, '--pid'), String(ATTACKER))
  assert.equal(arg(f.spawned[0].args, '--mic'), 'on')
  assert.equal(start.body.recording.userInitiated, true)
  await call(f.service, 'POST', '/v1/recording/stop')
})

test('H0CWIN F3 check on: the forged located report is refused, the window report wins: --pid is the Firefox pid, microphone off, userInitiated false', { timeout: 15_000 }, async t => {
  const f = fixture(t, { check: true, onCommand: raceLocated })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  await f.drainCommands()
  const forged = f.log.find(([who]) => who === 'forged')[1]
  assert.deepEqual([forged.status, forged.body], [403, { status: 'refused', reason: 'reporter-not-firefox' }])
  assert.equal(f.log.find(([who]) => who === 'window')[1].status, 200)
  assert.equal(f.spawned.length, 1)
  assert.equal(arg(f.spawned[0].args, '--pid'), String(FIREFOX))
  assert.equal(arg(f.spawned[0].args, '--mic'), 'off')
  assert.equal(start.body.recording.userInitiated, false)
  assert.equal(f.sessionEvents[0].userInitiated, false)
  await call(f.service, 'POST', '/v1/recording/stop')
})

test('H0CWIN F3 check on: the real record-button path still passes (window located with its own pending value -> microphone on, userInitiated true)', { timeout: 15_000 }, async t => {
  const f = fixture(t, { check: true, onCommand: async (event, service, log) => { if (event.command === 'locate') log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX, NONCE), FIREFOX)) } })
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  assert.equal(arg(f.spawned[0].args, '--pid'), String(FIREFOX))
  assert.equal(arg(f.spawned[0].args, '--mic'), 'on')
  assert.equal(start.body.recording.userInitiated, true)
  // default (non-button) start through the window: no value -> microphone off, as before
  await call(f.service, 'POST', '/v1/recording/stop')
  const g = fixture(t, { check: true, onCommand: async (event, service) => { if (event.command === 'locate') await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX), FIREFOX) } })
  const plain = await call(g.service, 'POST', '/v1/recording/start', {})
  assert.equal(plain.status, 200)
  assert.equal(arg(g.spawned[0].args, '--mic'), 'off')
  await call(g.service, 'POST', '/v1/recording/stop')
})

test('H0CWIN F3 check on: an allowed Firefox sender may not name another pid in located (reporter-pid-mismatch)', { timeout: 15_000 }, async t => {
  const f = fixture(t, { check: true, onCommand: async (event, service, log) => {
    if (event.command !== 'locate') return
    log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, ATTACKER), FIREFOX))
    log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX), FIREFOX))
  } })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  assert.equal(start.status, 200)
  await f.drainCommands()
  assert.deepEqual(f.log[0].body, { status: 'refused', reason: 'reporter-pid-mismatch' })
  assert.equal(f.log[1].status, 200)
  assert.equal(arg(f.spawned[0].args, '--pid'), String(FIREFOX))
  await call(f.service, 'POST', '/v1/recording/stop')
})

test('H0CWIN F3 check on: one recording is locked to its first accepted sender (mask / stopped / failed from another process are refused)', { timeout: 15_000 }, async t => {
  const f = fixture(t, { check: true, onCommand: async (event, service) => { if (event.command === 'locate') await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX), FIREFOX) } })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  assert.equal(start.status, 200)
  const id = start.body.recording.id
  const writes = () => f.spawned[0].child.stdin.written.split('\n').filter(Boolean).length
  const before = writes()
  for (const [body, pid, reason] of [
    [{ id, state: 'mask', boxes: [] }, OTHER_FIREFOX, 'reporter-locked'],          // a second allowed Firefox (e.g. another profile)
    [{ id, state: 'mask', boxes: [] }, ATTACKER, 'reporter-not-firefox'],
    [{ id, state: 'stopped', info: {} }, OTHER_FIREFOX, 'reporter-locked'],
    [{ id, state: 'failed', reason: 'x' }, ATTACKER, 'reporter-not-firefox'],
  ]) assert.deepEqual((await call(f.service, 'POST', '/v1/recording/report', body, pid)).body, { status: 'refused', reason }, `${body.state} from ${pid}`)
  assert.equal(writes(), before, 'no refused mask reached the recorder')
  assert.equal((await call(f.service, 'GET', '/v1/recording')).body.status, 'recording')
  assert.equal((await call(f.service, 'POST', '/v1/recording/report', { id, state: 'mask', boxes: [{ x: 1, y: 2, width: 3, height: 4 }] }, FIREFOX)).status, 200)
  assert.equal(writes(), before + 1)
  await call(f.service, 'POST', '/v1/recording/stop')
})

test('H0CWIN F3 window source: a forged started report with the value is refused when the check is on (control: it wins when off)', { timeout: 15_000 }, async t => {
  for (const check of [false, true]) {
    const f = fixture(t, { check, onCommand: async (event, service, log) => {
      if (event.command !== 'start') return
      log.push(await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'started', userNonce: NONCE }, ATTACKER))
      log.push(await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, FIREFOX))
    } })
    const start = await call(f.service, 'POST', '/v1/recording/start', { source: 'window', initiator: 'user', nonce: NONCE })
    assert.equal(start.status, 200, `check ${check}`)
    await f.drainCommands()
    assert.equal(start.body.recording.userInitiated, !check, `check ${check}`)
    assert.equal(f.log[0].status, check ? 403 : 200)
    // the window's own stop report is still accepted from the locked sender
    const stopped = call(f.service, 'POST', '/v1/recording/stop')
    await new Promise(r => setTimeout(r, 10))
    assert.equal((await call(f.service, 'POST', '/v1/recording/report', { id: start.body.recording.id, state: 'stopped', info: { state: 'finished' } }, FIREFOX)).status, 200)
    assert.equal((await stopped).status, 200)
  }
})

// Round 20261215 H0CWINFIX (in aa4f71a5): closing() of a window-source recording waits for the window's own 'stopped' report and finishes
// through it. With the check on, only the sender locked to that recording can be that report; check off is the negative control.
test('H0CWIN F3 with H0CWINFIX closing(): while the bridge closes, only the locked window finishes a window recording (control: a forged stopped report wins when off)', { timeout: 15_000 }, async t => {
  for (const check of [false, true]) {
    const f = fixture(t, { check, onCommand: async (event, service, log) => {
      if (event.command === 'start') await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, FIREFOX)
      if (event.command !== 'stop') return
      log.push(await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'attacker' } }, ATTACKER))
      log.push(await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'other-firefox' } }, OTHER_FIREFOX))
      log.push(await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'window' } }, FIREFOX))
    } })
    const start = await call(f.service, 'POST', '/v1/recording/start', { source: 'window' })
    assert.equal(start.status, 200, `check ${check}`)
    await f.service.closing()
    // H0CWINFIX in both modes: the stopped event is out as saved before closing() settles
    assert.equal(f.sessionEvents.map(e => e.state).join(','), 'started,stopped', `check ${check}`)
    assert.notEqual(f.sessionEvents[1].saved, false, `check ${check}`)
    await f.drainCommands()  // the fake senders' later reports (after the first accepted one) arrive
    assert.deepEqual(f.log.map(r => r.status), check ? [403, 403, 200] : [200, 200, 200], `check ${check}`)
    if (check) assert.deepEqual(f.log.slice(0, 2).map(r => r.body.reason), ['reporter-not-firefox', 'reporter-locked'])
    const last = f.service.snapshot().last
    assert.equal(last.state, 'finished', `check ${check}`)
    assert.equal(last.window.by, check ? 'window' : 'attacker', `check ${check}`)
  }
})

test('H0CWIN F3 check on fails closed: when the sender cannot be identified no recording starts (no-window-ack), nothing is spawned', { timeout: 15_000 }, async t => {
  for (const pid of ['broken', 9999]) {
    const f = fixture(t, { check: true, startAckMs: 300, onCommand: async (event, service, log) => { if (event.command === 'locate') log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, 4242), pid)) } })
    const start = await call(f.service, 'POST', '/v1/recording/start', {})
    await f.drainCommands()
    assert.equal(start.status, 504)
    assert.equal(start.body.status, 'no-window-ack')
    assert.deepEqual(f.log[0].body, { status: 'refused', reason: pid === 'broken' ? 'reporter-check-failed' : 'reporter-not-found' })
    assert.equal(f.spawned.length, 0)
  }
})

test('H0CWIN F3 parseLsofPeer / createReportPeerIdentifier: client end only, own pid left out, ambiguous and missing owners refused, exe and profile checked, cached', { timeout: 15_000 }, async () => {
  const out = 'p100\nf5\nn127.0.0.1:39218->127.0.0.1:51000\np200\nf7\nn127.0.0.1:51000->127.0.0.1:39218\np300\nf9\nn127.0.0.1:51000->127.0.0.1:40000\n'
  assert.deepEqual(parseLsofPeer(out, { remotePort: 51000, localPort: 39218, ownPid: 100 }), [200])
  assert.deepEqual(parseLsofPeer(out + 'p201\nf3\nn127.0.0.1:51000->127.0.0.1:39218\n', { remotePort: 51000, localPort: 39218, ownPid: 100 }), [200, 201])
  assert.deepEqual(parseLsofPeer('p200\nf7\nn[::1]:51000->[::1]:39218\n', { remotePort: 51000, localPort: 39218, ownPid: 100 }), [200])
  assert.deepEqual(parseLsofPeer('garbage', { remotePort: 51000, localPort: 39218 }), [])
  const procs = {
    200: { txt: 'p200\nftxt\nn/Applications/Firefox.app/Contents/MacOS/firefox\nftxt\nn/usr/lib/dyld\n', args: '/Applications/Firefox.app/Contents/MacOS/firefox -profile /p/egd -no-remote' },
    201: { txt: 'p201\nftxt\nn/tmp/evil/node\n', args: 'node evil.mjs' },
    202: { txt: 'p202\nftxt\nn/Applications/Firefox.app/Contents/MacOS/firefox\n', args: '/Applications/Firefox.app/Contents/MacOS/firefox -profile /tmp/other' },
  }
  const calls = []
  const make = (owner, profile = '/p/egd/') => createReportPeerIdentifier({ ownPid: 100, profile: () => profile, run: async (bin, args) => {
    calls.push([path.basename(bin), ...args])
    if (bin.endsWith('lsof') && args.includes('txt')) return procs[args[args.indexOf('-p') + 1]].txt
    if (bin.endsWith('ps')) return procs[args.at(-1)].args + '\n'
    if (owner === 'fail') throw new Error('timeout')
    return owner === null ? '' : `p100\nf5\nn127.0.0.1:39218->127.0.0.1:51000\np${owner}\nf7\nn127.0.0.1:51000->127.0.0.1:39218\n`
  } })
  const req = { socket: { remotePort: 51000, localPort: 39218 } }
  const id200 = make(200)
  assert.deepEqual(await id200(req), { ok: true, pid: 200, exe: '/Applications/Firefox.app/Contents/MacOS/firefox' })
  assert.deepEqual(await id200(req), { ok: true, pid: 200, exe: '/Applications/Firefox.app/Contents/MacOS/firefox' })
  assert.equal(calls.filter(c => c.includes('-iTCP:51000')).length, 1, 'one lsof per socket')
  assert.equal(calls.filter(c => c[0] === 'ps').length, 1, 'one ps per pid')
  assert.equal((await make(201)(req)).reason, 'reporter-not-firefox')
  assert.equal((await make(202)(req)).reason, 'reporter-not-firefox', 'a real Firefox binary with another profile is not the EG-Desk Firefox')
  assert.equal((await make(202, '')(req)).ok, true, 'without EGDESK_FIREFOX_PROFILE only the executable name is checked (weaker)')
  assert.equal((await make(null)(req)).reason, 'reporter-not-found')
  assert.equal((await make('fail')(req)).reason, 'reporter-check-failed')
  assert.equal((await id200({ socket: {} })).reason, 'reporter-unknown')
})

// ps prints the arguments joined by spaces without quotes; the macOS profile path of EG-Desk (scripts/run-firefox-mcp-target.sh) has a space.
test('H0CWIN F3 profile check: a profile path with a space (macOS .../Application Support/...) is matched as a whole; other profiles are still refused', { timeout: 15_000 }, async () => {
  const PROFILE = '/Users/u/Library/Application Support/Firefox/Profiles/egtc3irr.egdesk.default-release'
  const FF = '/Users/u/Applications/Firefox.app/Contents/MacOS/firefox'
  const idFor = (psArgs, profile = PROFILE) => createReportPeerIdentifier({ ownPid: 100, profile: () => profile, run: async (bin, args) => {
    if (bin.endsWith('lsof') && args.includes('txt')) return `p200\nftxt\nn${FF}\n`
    if (bin.endsWith('ps')) return `${psArgs}\n`
    return 'p100\nf5\nn127.0.0.1:39218->127.0.0.1:51000\np200\nf7\nn127.0.0.1:51000->127.0.0.1:39218\n'
  } })({ socket: { remotePort: 51000, localPort: 39218 } })
  assert.equal((await idFor(`${FF} -profile ${PROFILE} --no-remote --purgecaches`)).ok, true, 'the launcher form (-profile <path> --no-remote --purgecaches)')
  assert.equal((await idFor(`${FF} -profile ${PROFILE}/`)).ok, true, 'trailing slash, last argument')
  assert.equal((await idFor(`${FF} -profile ${PROFILE}`, `${PROFILE}/`)).ok, true, 'trailing slash in the bridge setting')
  assert.equal((await idFor(`${FF} -profile /Users/u/Library/Application Support/Firefox/Profiles/other.default`)).reason, 'reporter-not-firefox', 'another profile in the same folder')
  assert.equal((await idFor(`${FF} -profile ${PROFILE}-copy --no-remote`)).reason, 'reporter-not-firefox', 'a longer path that starts with the profile path')
  assert.equal((await idFor(`${FF} --no-remote`)).reason, 'reporter-not-firefox', 'no profile argument')
})

// Real lsof on this Mac: the sender is a separate node process (not Firefox). No recorder, screen, camera or microphone is used.
test('H0CWIN F3 real lsof: a separate local process is identified by its TCP connection; refused by the default policy, accepted only by an explicit test policy for its own pid', { timeout: 45_000, skip: !existsSync('/usr/sbin/lsof') && 'no lsof' }, async t => {
  const children = new Set()
  t.after(() => { for (const child of children) { try { child.kill('SIGKILL') } catch {} } })
  const send = (port, body) => new Promise(resolve => {
    const child = execFile(process.execPath, ['-e', `
    const body = JSON.parse(process.argv[1]); if (body.pid === 'self') body.pid = process.pid
    fetch('http://127.0.0.1:${port}/v1/recording/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(async r => console.log(JSON.stringify({ status: r.status, body: await r.json(), pid: process.pid })), e => console.log(JSON.stringify({ error: String(e) })))`, JSON.stringify(body)], { timeout: 15_000 }, (e, out) => {
      children.delete(child)
      if (e) return resolve({ error: String(e) })
      try { resolve(JSON.parse(String(out).trim())) } catch { resolve({ error: 'invalid-output', out: String(out) }) }
    })
    children.add(child)
  })
  for (const [policy, claim, want] of [['default', 'self', 'reporter-not-firefox'], ['own-exe', 'self', 'accepted'], ['own-exe', 1234567, 'reporter-pid-mismatch']]) {
    const server = http.createServer()
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    server.unref()
    t.after(() => { server.closeAllConnections(); if (server.listening) server.close() })
    const port = server.address().port
    const results = []
    const f = fixture(t, { check: true, startAckMs: want === 'accepted' ? 15_000 : 3_000, port,
      identify: createReportPeerIdentifier({ timeoutMs: 8_000, ...(policy === 'own-exe' ? { exeAllowed: ({ exe }) => exe === process.execPath } : {}) }),
      onCommand: async event => { if (event.command === 'locate') results.push(await send(port, located(event.id, claim))) } })
    server.on('request', (req, res) => f.service.handle(req, res, new URL(req.url, `http://127.0.0.1:${port}`)))
    try {
      // the start itself is an in-process call (the start route is not what is checked here)
      const start = await call(f.service, 'POST', '/v1/recording/start', {}, null, port)
      await f.drainCommands()
      assert.equal(results.length, 1, policy)
      if (want === 'accepted') {
        assert.equal(results[0].status, 200, JSON.stringify(results[0]))
        assert.equal(start.status, 200)
        assert.equal(arg(f.spawned[0].args, '--pid'), String(results[0].pid), 'lsof found the sending process')
        await call(f.service, 'POST', '/v1/recording/stop', undefined, null, port)
      } else {
        assert.deepEqual(results[0].body, { status: 'refused', reason: want }, JSON.stringify(results[0]))
        assert.equal(start.status, 504)
        assert.equal(f.spawned.length, 0)
      }
    } finally {
      await f.service.closing({ capMs: 500 }).catch(() => {})
      server.closeAllConnections()
      if (server.listening) server.close()
    }
  }
})

// Round 20261215 F3HANG (임시 이름): maxTimer must be unref'd so an unstopped recording never pins a process open for 30.5 min,
// stop() timeout on window source must clear maxTimer, and stopWindows() must clear waitExit timers once the recorder exits.
test('F3HANG regression: maxTimer is unrefd on both sources, window stop timeout clears maxTimer, and stopWindows clears waitExit timers', { timeout: 15_000 }, async t => {
  const makeTimerSpy = () => {
    const active = new Map()
    const created = []
    let nextId = 1
    return {
      active,
      created,
      setTimer: (fn, ms) => {
        const entry = { id: nextId++, ms, unrefd: false, cleared: false, unref() { this.unrefd = true; return this } }
        entry.real = setTimeout(() => { active.delete(entry); fn() }, ms)
        entry.real.unref?.()
        active.set(entry, true)
        created.push(entry)
        return entry
      },
      clearTimer: entry => {
        if (!entry) return
        entry.cleared = true
        active.delete(entry)
        clearTimeout(entry.real)
      },
    }
  }

  // 1) egdesk-windows source: maxTimer is unref'd, and stopWindows clears both maxTimer and waitExit timers immediately on exit
  const winTimers = makeTimerSpy()
  const fWin = fixture(t, { check: true, setTimer: winTimers.setTimer, clearTimer: winTimers.clearTimer,
    onCommand: async (event, service) => { if (event.command === 'locate') await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX), FIREFOX) } })
  const winStart = await call(fWin.service, 'POST', '/v1/recording/start', {})
  assert.equal(winStart.status, 200)
  const winMaxTimer = winTimers.created.find(x => x.ms >= 30 * 60_000)
  assert.ok(winMaxTimer, 'egdesk-windows start created maxTimer')
  assert.equal(winMaxTimer.unrefd, true, 'egdesk-windows maxTimer must be unrefd')
  const winStop = await call(fWin.service, 'POST', '/v1/recording/stop')
  assert.equal(winStop.status, 200)
  assert.equal(winMaxTimer.cleared, true, 'stopWindows clears maxTimer')
  assert.equal(winTimers.active.size, 0, 'no dangling waitExit or maxTimer left after stopWindows')

  // 2) window source: maxTimer is unref'd, and a 504 no-stop-ack timeout clears maxTimer
  const pageTimers = makeTimerSpy()
  const fPage = fixture(t, { check: true, stopAckMs: 40, setTimer: pageTimers.setTimer, clearTimer: pageTimers.clearTimer,
    onCommand: async (event, service) => { if (event.command === 'start') await call(service, 'POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, FIREFOX) } })
  const pageStart = await call(fPage.service, 'POST', '/v1/recording/start', { source: 'window' })
  assert.equal(pageStart.status, 200)
  const pageMaxTimer = pageTimers.created.find(x => x.ms >= 30 * 60_000)
  assert.ok(pageMaxTimer, 'window start created maxTimer')
  assert.equal(pageMaxTimer.unrefd, true, 'window maxTimer must be unrefd')
  const pageStop = await call(fPage.service, 'POST', '/v1/recording/stop')
  assert.equal(pageStop.status, 504)
  assert.equal(pageStop.body.status, 'no-stop-ack')
  assert.equal(pageMaxTimer.cleared, true, 'window stop timeout clears maxTimer')
  assert.equal(pageTimers.active.size, 0, 'no dangling timers left after window stop timeout')
})

// Round 20261215 F3WINGUARD (임시 이름: platform, toolExists, reportCheckLog, reportCheckUnsupportedReason):
// the lsof/ps peer check only runs on macOS with both /usr/sbin/lsof and /bin/ps present; elsewhere, even with the flag on,
// skip the check (= flag-off path) and log why once at bridge startup. Flag-off stays byte-for-byte unchanged.
test('F3WINGUARD: reportCheckUnsupportedReason classifies darwin+tools, non-darwin, and missing lsof/ps', () => {
  assert.equal(reportCheckUnsupportedReason({ platform: 'darwin', toolExists: p => p === REPORT_CHECK.lsof || p === REPORT_CHECK.ps }), null)
  assert.equal(reportCheckUnsupportedReason({ platform: 'win32', toolExists: () => true }), 'unsupported platform: win32')
  assert.equal(reportCheckUnsupportedReason({ platform: 'linux', toolExists: () => true }), 'unsupported platform: linux')
  assert.equal(reportCheckUnsupportedReason({ platform: 'darwin', toolExists: p => p !== REPORT_CHECK.lsof }), `missing ${REPORT_CHECK.lsof}`)
  assert.equal(reportCheckUnsupportedReason({ platform: 'darwin', toolExists: p => p !== REPORT_CHECK.ps }), `missing ${REPORT_CHECK.ps}`)
  assert.equal(reportCheckUnsupportedReason({ platform: 'darwin', toolExists: () => false }), `missing ${REPORT_CHECK.lsof}, ${REPORT_CHECK.ps}`)
  assert.equal(reportCheckUnsupportedReason({ platform: 'darwin', toolExists: () => { throw new Error('EACCES') } }), `missing ${REPORT_CHECK.lsof}, ${REPORT_CHECK.ps}`)
})

test('F3WINGUARD: darwin + tools present keeps check-on behaviour with no skip log', { timeout: 15_000 }, async t => {
  const logs = []
  const f = fixture(t, {
    check: true,
    platform: 'darwin',
    toolExists: p => p === REPORT_CHECK.lsof || p === REPORT_CHECK.ps,
    reportCheckLog: line => logs.push(line),
    onCommand: raceLocated,
  })
  assert.deepEqual(logs, [])
  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  await f.drainCommands()
  const forged = f.log.find(([who]) => who === 'forged')[1]
  assert.deepEqual([forged.status, forged.body], [403, { status: 'refused', reason: 'reporter-not-firefox' }])
  assert.equal(f.log.find(([who]) => who === 'window')[1].status, 200)
  assert.equal(arg(f.spawned[0].args, '--pid'), String(FIREFOX))
  assert.equal(arg(f.spawned[0].args, '--mic'), 'off')
  assert.equal(start.body.recording.userInitiated, false)
  assert.deepEqual(logs, [])
  await call(f.service, 'POST', '/v1/recording/stop')
})

test('F3WINGUARD: win32 skips check even with flag on (negative control: forged report handled like flag-off) and logs once at startup', { timeout: 15_000 }, async t => {
  const logs = [], toolChecks = []
  let identifyCalls = 0
  const spyIdentify = async req => { identifyCalls++; return fakeIdentify(req) }
  const f = fixture(t, {
    check: true,
    platform: 'win32',
    toolExists: p => { toolChecks.push(p); return true },
    reportCheckLog: line => logs.push(line),
    identify: spyIdentify,
    onCommand: raceLocated,
  })
  assert.equal(logs.length, 1, 'logged once at service startup before any request')
  assert.match(logs[0], /^\[egdesk-codex-bridge\] recording report check skipped \(unsupported platform: win32\)$/)
  assert.deepEqual(toolChecks, [], 'non-darwin does not probe POSIX tool paths')

  const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(start.status, 200)
  await f.drainCommands()
  const forged = f.log.find(([who]) => who === 'forged')[1]
  assert.deepEqual([forged.status, forged.body], [200, { status: 'ok' }])
  assert.equal(arg(f.spawned[0].args, '--pid'), String(ATTACKER))
  assert.equal(arg(f.spawned[0].args, '--mic'), 'on')
  assert.equal(start.body.recording.userInitiated, true)
  // a second report also skips the check and does not repeat the startup log
  const mask = await call(f.service, 'POST', '/v1/recording/report', { id: start.body.recording.id, state: 'mask', boxes: [] }, ATTACKER)
  assert.deepEqual([mask.status, mask.body], [200, { status: 'ok' }])
  assert.equal(identifyCalls, 0)
  assert.equal(logs.length, 1)
  await call(f.service, 'POST', '/v1/recording/stop')

  // default real identifier (identify: null) is also never invoked on win32 -> no reporter-check-failed
  const realLogs = []
  const g = fixture(t, { check: true, platform: 'win32', identify: null, reportCheckLog: line => realLogs.push(line), onCommand: raceLocated })
  assert.equal(realLogs.length, 1)
  const gStart = await call(g.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
  assert.equal(gStart.status, 200)
  assert.equal(arg(g.spawned[0].args, '--pid'), String(ATTACKER))
  assert.equal(realLogs.length, 1)
  await call(g.service, 'POST', '/v1/recording/stop')
})

test('F3WINGUARD: darwin without lsof or ps skips check and logs once at startup', { timeout: 15_000 }, async t => {
  for (const [label, toolExists, expectedPattern] of [
    ['missing lsof', p => p !== REPORT_CHECK.lsof, /^\[egdesk-codex-bridge\] recording report check skipped \(missing \/usr\/sbin\/lsof\)$/],
    ['missing ps', p => p !== REPORT_CHECK.ps, /^\[egdesk-codex-bridge\] recording report check skipped \(missing \/bin\/ps\)$/],
    ['missing both', () => false, /^\[egdesk-codex-bridge\] recording report check skipped \(missing \/usr\/sbin\/lsof, \/bin\/ps\)$/],
  ]) {
    const logs = []
    let identifyCalls = 0
    const f = fixture(t, {
      check: true,
      platform: 'darwin',
      toolExists,
      reportCheckLog: line => logs.push(line),
      identify: async req => { identifyCalls++; return fakeIdentify(req) },
      onCommand: raceLocated,
    })
    assert.equal(logs.length, 1, `${label}: logged once at startup`)
    assert.match(logs[0], expectedPattern, label)
    const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
    assert.equal(start.status, 200, label)
    await f.drainCommands()
    const forged = f.log.find(([who]) => who === 'forged')[1]
    assert.deepEqual([forged.status, forged.body], [200, { status: 'ok' }], label)
    assert.equal(arg(f.spawned[0].args, '--pid'), String(ATTACKER), label)
    assert.equal(arg(f.spawned[0].args, '--mic'), 'on', label)
    const mask = await call(f.service, 'POST', '/v1/recording/report', { id: start.body.recording.id, state: 'mask', boxes: [] }, ATTACKER)
    assert.deepEqual([mask.status, mask.body], [200, { status: 'ok' }], label)
    assert.equal(identifyCalls, 0, label)
    assert.equal(logs.length, 1, `${label}: still logged only once after multiple reports`)
    await call(f.service, 'POST', '/v1/recording/stop')
  }
})

test('F3WINGUARD: flag off stays byte-for-byte unchanged (no tool probe, no log on win32 or missing lsof)', { timeout: 15_000 }, async t => {
  const runOff = async ({ platform, toolExists }) => {
    const logs = [], toolChecks = []
    let identifyCalls = 0
    const f = fixture(t, {
      check: false,
      platform,
      toolExists: p => { toolChecks.push(p); return toolExists(p) },
      reportCheckLog: line => logs.push(line),
      identify: async req => { identifyCalls++; return fakeIdentify(req) },
      onCommand: raceLocated,
    })
    const start = await call(f.service, 'POST', '/v1/recording/start', { initiator: 'user', nonce: NONCE })
    await f.drainCommands()
    const stop = await call(f.service, 'POST', '/v1/recording/stop')
    return {
      logs,
      toolChecks,
      identifyCalls,
      forged: f.log.find(([who]) => who === 'forged')[1],
      window: f.log.find(([who]) => who === 'window')[1],
      startStatus: start.status,
      stopStatus: stop.status,
      spawnedArgs: f.spawned[0].args.map(a => a.includes('rec-') ? '<file>' : a),
      userInitiated: start.body.recording.userInitiated,
    }
  }
  const base = await runOff({ platform: 'darwin', toolExists: () => true })
  for (const env of [
    { platform: 'win32', toolExists: () => false },
    { platform: 'darwin', toolExists: () => false },
  ]) {
    const cur = await runOff(env)
    assert.deepEqual(cur.logs, [])
    assert.deepEqual(cur.toolChecks, [])
    assert.equal(cur.identifyCalls, 0)
    assert.equal(JSON.stringify(cur), JSON.stringify(base))
  }
  // default env-backed reportCheck: unset -> no log/probe; 'on' on win32 -> 1 startup log
  const prev = process.env.EGDESK_RECORDING_REPORT_CHECK
  const envDir = mkdtempSync(path.join(os.tmpdir(), 'egd-f3winguard-env-'))
  t.after(() => {
    if (prev === undefined) delete process.env.EGDESK_RECORDING_REPORT_CHECK
    else process.env.EGDESK_RECORDING_REPORT_CHECK = prev
    rmSync(envDir, { recursive: true, force: true })
  })
  delete process.env.EGDESK_RECORDING_REPORT_CHECK
  const offLogs = [], offProbes = []
  createScreenRecordingService({ enabled: () => true, broadcast() {}, dataDir: envDir, platform: 'win32', toolExists: p => { offProbes.push(p); return false }, reportCheckLog: line => offLogs.push(line) })
  assert.deepEqual(offLogs, [])
  assert.deepEqual(offProbes, [])
  process.env.EGDESK_RECORDING_REPORT_CHECK = 'on'
  const onLogs = []
  createScreenRecordingService({ enabled: () => true, broadcast() {}, dataDir: envDir, platform: 'win32', reportCheckLog: line => onLogs.push(line) })
  assert.equal(onLogs.length, 1)
  assert.match(onLogs[0], /^\[egdesk-codex-bridge\] recording report check skipped \(unsupported platform: win32\)$/)
})
