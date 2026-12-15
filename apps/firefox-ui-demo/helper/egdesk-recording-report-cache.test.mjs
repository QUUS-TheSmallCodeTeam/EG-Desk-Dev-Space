// Round 20261216 RECCACHE (R10 L6 & H0CW9 #5): deterministic unit tests for EGDESK_RECORDING_REPORT_CHECK cache hardening
// and fail-closed bridge-shutdown ('closing') stopped-report handling.
// Default-off path is verified byte-identical. No real recorder, screen, camera, or microphone is used.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { REPORT_CHECK, createReportPeerIdentifier, createScreenRecordingService } from './egdesk-screen-recording.mjs'

const OWN = 100
const FIREFOX = 4242
const OTHER_FIREFOX = 5151
const ATTACKER = 6666
const FF_EXE = '/Applications/Firefox.app/Contents/MacOS/firefox'
const EVIL_EXE = '/tmp/evil/node'
const PROFILE = '/p/egd'

function makeFakeOs({ localPort = 39618, initialProcs = null, initialOwners = null } = {}) {
  const procs = new Map(Object.entries(initialProcs || {
    [FIREFOX]: { exe: FF_EXE, args: `${FF_EXE} -profile ${PROFILE} -no-remote`, start: 'Tue Dec 15 10:00:00 2026' },
    [OTHER_FIREFOX]: { exe: FF_EXE, args: `${FF_EXE} -profile ${PROFILE} -no-remote`, start: 'Tue Dec 15 10:00:05 2026' },
    [ATTACKER]: { exe: EVIL_EXE, args: 'node evil.mjs', start: 'Tue Dec 15 10:00:09 2026' },
  }).map(([k, v]) => [Number(k), { ...v }]))
  const owners = new Map(Object.entries(initialOwners || {}).map(([k, v]) => [Number(k), v]))
  const calls = { peer: 0, txt: 0, ps: 0, start: 0 }
  const fail = { peer: false, txt: false, ps: false, start: false }
  const setOwner = (remotePort, value) => owners.set(remotePort, value)
  const setProc = (pid, spec) => procs.set(pid, { ...spec })
  const run = async (bin, args) => {
    const kind = path.basename(bin) === 'ps' ? 'ps' : args.includes('txt') ? 'txt' : 'peer'
    calls[kind]++
    if (fail[kind]) throw new Error(`${kind} failed`)
    if (kind === 'txt') {
      const pid = Number(args[args.indexOf('-p') + 1])
      const p = procs.get(pid)
      if (!p) throw new Error(`no pid ${pid}`)
      return `p${pid}\nftxt\nn${p.exe}\n`
    }
    if (kind === 'ps') {
      const pid = Number(args.at(-1))
      const p = procs.get(pid)
      if (!p) throw new Error(`no pid ${pid}`)
      return `${p.args}\n`
    }
    const remotePort = Number(args.find(a => a.startsWith('-iTCP:')).slice('-iTCP:'.length))
    const owner = owners.has(remotePort) ? owners.get(remotePort) : [FIREFOX]
    if (owner === 'fail') throw new Error('peer failed')
    const list = Array.isArray(owner) ? owner : (owner == null ? [] : [owner])
    let out = `p${OWN}\nf5\nn127.0.0.1:${localPort}->127.0.0.1:${remotePort}\n`
    for (const pid of list) out += `p${pid}\nf7\nn127.0.0.1:${remotePort}->127.0.0.1:${localPort}\n`
    return out
  }
  const readPidStart = async pid => {
    calls.start++
    if (fail.start) throw new Error('start failed')
    const p = procs.get(Number(pid))
    if (!p) throw new Error(`no pid ${pid}`)
    return p.start
  }
  return { procs, owners, calls, fail, setOwner, setProc, run, readPidStart }
}

function makeSocket(remotePort, localPort = 39618) {
  return { remoteAddress: '127.0.0.1', remotePort, localPort }
}

function serviceFixture(t, { check = true, useEnvReportCheck = false, identifyReporter, port = 39618, startAckMs = 300, stopAckMs = 500, closingCapMs = 600, now: customNow = null, onCommand = null } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-reccache-'))
  const timers = new Set()
  const pendingCommands = []
  const sessionEvents = []
  const refusalLogs = []
  const spawned = []
  const setTimer = (fn, ms) => { const h = setTimeout(() => { timers.delete(h); fn() }, ms); timers.add(h); return h }
  const clearTimer = h => { timers.delete(h); clearTimeout(h) }
  let clock = 1_765_740_000_000
  const getNow = customNow || (() => clock)
  let service = null
  const broadcast = event => {
    if (event?.type !== 'recording.command' || !onCommand) return
    pendingCommands.push(Promise.resolve().then(() => onCommand(event, service)))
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
  const opts = {
    enabled: () => true,
    broadcast,
    emitSessionEvent: ev => sessionEvents.push(ev),
    dataDir,
    port,
    now: getNow,
    spawn,
    exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder',
    startAckMs,
    stopAckMs,
    startupMs: 2000,
    quitMs: 500,
    intMs: 500,
    closingCapMs,
    verify: async () => ({ by: 'bridge', ok: true }),
    setTimer,
    clearTimer,
    platform: 'darwin',
    toolExists: p => p === REPORT_CHECK.lsof || p === REPORT_CHECK.ps,
    reportCheckLog: () => {},
    reportRefusalLog: line => refusalLogs.push(line),
  }
  if (!useEnvReportCheck) opts.reportCheck = () => check
  if (identifyReporter !== undefined) opts.identifyReporter = identifyReporter
  service = createScreenRecordingService(opts)
  const call = (method, url, body, socket = makeSocket(51100, port)) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, {
      method,
      url,
      headers: { host: `127.0.0.1:${port}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      socket,
    })
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v },
      writeHead(s, h) { this.status = s; Object.assign(this.headers, h) },
      end(x) { this.raw = x || ''; this.body = x ? JSON.parse(x) : null; this.writableEnded = true },
    }
    return service.handle(req, res, new URL(url, `http://127.0.0.1:${port}`)).then(() => ({ status: res.status, body: res.body, raw: res.raw }))
  }
  t.after(async () => {
    try { await service.closing({ capMs: 150 }) } catch {}
    for (const h of timers) clearTimer(h)
    rmSync(dataDir, { recursive: true, force: true })
  })
  return {
    service,
    call,
    sessionEvents,
    refusalLogs,
    spawned,
    drainCommands: () => Promise.allSettled([...pendingCommands]),
    advance: ms => { clock += ms },
    now: getNow,
  }
}

test('R10 L6: socket negative cache (reporter-not-found & reporter-ambiguous) cools down for negativeTtlMs (anti-DoS), recovers after TTL, while persistent forgery stays 403', async t => {
  for (const [label, badOwner, expectedReason] of [
    ['not-found', [], 'reporter-not-found'],
    ['ambiguous', [FIREFOX, OTHER_FIREFOX], 'reporter-ambiguous'],
  ]) {
    let clock = 10_000
    const osFake = makeFakeOs({ localPort: 39618, initialOwners: { 51001: badOwner } })
    const identify = createReportPeerIdentifier({
      ownPid: OWN,
      profile: () => PROFILE,
      run: osFake.run,
      readPidStart: osFake.readPidStart,
      now: () => clock,
      negativeTtlMs: 2000,
    })
    const req = { socket: makeSocket(51001, 39618) }

    // Transient empty/ambiguous lookup fails closed
    assert.deepEqual(await identify(req), { ok: false, reason: expectedReason }, `${label}: initial transient refusal`)
    assert.equal(osFake.calls.peer, 1)

    // Repeated requests within negativeTtlMs stay fail-closed WITHOUT spawning lsof (anti-DoS)
    clock += 500
    assert.deepEqual(await identify(req), { ok: false, reason: expectedReason }, `${label}: cached within TTL`)
    clock += 1499
    assert.deepEqual(await identify(req), { ok: false, reason: expectedReason }, `${label}: still cached at TTL - 1ms`)
    assert.equal(osFake.calls.peer, 1, `${label}: no extra lsof during negative TTL window`)

    // Once negativeTtlMs expires and lsof recovers, the same keep-alive socket succeeds
    osFake.setOwner(51001, [FIREFOX])
    clock += 1
    assert.deepEqual(await identify(req), { ok: true, pid: FIREFOX, exe: FF_EXE }, `${label}: recovered after negative TTL expiry`)
    assert.equal(osFake.calls.peer, 2, `${label}: re-checked once after TTL`)

    // Subsequent call on the recovered keep-alive socket stays positively cached
    clock += 500
    assert.deepEqual(await identify(req), { ok: true, pid: FIREFOX, exe: FF_EXE })
    assert.equal(osFake.calls.peer, 2, `${label}: positive lookup stays cached`)
  }

  // Service-level HTTP check: persistent forgery stays 403 across TTL windows; transient miss recovers on the same keep-alive socket
  let svcClock = 50_000
  const osFake = makeFakeOs({ localPort: 39618, initialOwners: { 51002: [], 51003: [] } })
  const identify = createReportPeerIdentifier({
    ownPid: OWN,
    profile: () => PROFILE,
    run: osFake.run,
    readPidStart: osFake.readPidStart,
    now: () => svcClock,
    negativeTtlMs: 1500,
  })
  const keepAlive = makeSocket(51002, 39618)
  const forgedSock = makeSocket(51003, 39618)
  const reports = []
  let attempt = 0
  const f = serviceFixture(t, {
    check: true,
    identifyReporter: identify,
    now: () => svcClock,
    startAckMs: 250,
    onCommand: async (event, service) => {
      if (event.command !== 'locate') return
      attempt++
      // Forged socket always sees empty lsof across TTL windows -> stays 403 every time
      reports.push(['forged', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'located', geometry: {}, pid: FIREFOX, initialMask: null }, forgedSock)])
      reports.push(['window', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'located', geometry: {}, pid: FIREFOX, initialMask: null }, keepAlive)])
    },
  })

  // First recording: transient empty lookup -> 403 & 504 no-window-ack (fail closed)
  const r1 = await f.call('POST', '/v1/recording/start', {})
  await f.drainCommands()
  assert.equal(r1.status, 504)
  assert.equal(reports[0][1].status, 403)
  assert.equal(reports[1][1].status, 403)
  assert.equal(reports[1][1].body.reason, 'reporter-not-found')
  assert.equal(f.spawned.length, 0)

  // Advance past negativeTtlMs; legitimate socket recovers while forged socket still has empty owner
  svcClock += 1500
  osFake.setOwner(51002, [FIREFOX])
  const r2 = await f.call('POST', '/v1/recording/start', {})
  await f.drainCommands()
  assert.equal(r2.status, 200, 'recovered keep-alive socket starts the recording after negative TTL')
  assert.equal(reports[2][1].status, 403, 'persistent forgery stays 403 even after TTL re-check')
  assert.equal(reports[2][1].body.reason, 'reporter-not-found')
  assert.equal(reports[3][1].status, 200)
  assert.equal(f.spawned.length, 1)
  await f.call('POST', '/v1/recording/stop')
})

test('R10 L6: positive byPid cache expires after bounded TTL (both with readPidStart and safe fallback TTL) and stays size-bounded', async () => {
  // Part A: Safe fallback short bounded TTL when readPidStart is not provided alongside injected run
  let clockA = 20_000
  const osA = makeFakeOs({ localPort: 39618, initialOwners: { 51101: [FIREFOX] } })
  const idA = createReportPeerIdentifier({ ownPid: OWN, profile: () => PROFILE, run: osA.run, now: () => clockA })
  const reqA = { socket: makeSocket(51101, 39618) }
  assert.deepEqual(await idA(reqA), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.equal(osA.calls.txt, 1)
  assert.equal(osA.calls.ps, 1)
  assert.equal(osA.calls.start, 0, 'fallback mode without readPidStart uses short bounded TTL')

  clockA += REPORT_CHECK.pidTtlFallbackMs - 1
  assert.deepEqual(await idA(reqA), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.equal(osA.calls.txt, 1, 'still cached right before fallback TTL expires')

  // Simulate process replaced at same PID once fallback TTL expires -> must re-verify and fail closed!
  osA.setProc(FIREFOX, { exe: EVIL_EXE, args: 'node evil.mjs', start: 'Tue Dec 15 10:05:00 2026' })
  clockA += 1
  assert.deepEqual(await idA(reqA), { ok: false, pid: FIREFOX, exe: EVIL_EXE, reason: 'reporter-not-firefox' })
  assert.equal(osA.calls.txt, 2, 're-verified lsof txt after fallback TTL expiry')
  assert.equal(osA.calls.ps, 2, 're-verified ps args after fallback TTL expiry')

  // Part B: Bounded TTL with readPidStart enabled
  let clockB = 30_000
  const osB = makeFakeOs({ localPort: 39618, initialOwners: { 51102: [FIREFOX] } })
  const idB = createReportPeerIdentifier({ ownPid: OWN, profile: () => PROFILE, run: osB.run, readPidStart: osB.readPidStart, now: () => clockB, pidTtlMs: 5000 })
  const reqB = { socket: makeSocket(51102, 39618) }
  assert.deepEqual(await idB(reqB), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.deepEqual(osB.calls, { peer: 1, txt: 1, ps: 1, start: 1 })
  clockB += 4999
  assert.deepEqual(await idB(reqB), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.deepEqual(osB.calls, { peer: 1, txt: 1, ps: 1, start: 1 }, 'cached before pidTtlMs')
  clockB += 1
  assert.deepEqual(await idB(reqB), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.deepEqual(osB.calls, { peer: 1, txt: 2, ps: 2, start: 2 }, 're-verified after pidTtlMs expiry')

  // Part C: Hard cache size bound (maxPidEntries)
  let clockC = 40_000
  const initProcs = {}
  const initOwners = {}
  for (let i = 0; i < 5; i++) {
    const pid = 7001 + i
    initProcs[pid] = { exe: FF_EXE, args: `${FF_EXE} -profile ${PROFILE}`, start: `Tue Dec 15 10:00:0${i} 2026` }
    initOwners[51200 + i] = [pid]
  }
  const osC = makeFakeOs({ localPort: 39618, initialProcs: initProcs, initialOwners: initOwners })
  const idC = createReportPeerIdentifier({ ownPid: OWN, profile: () => PROFILE, run: osC.run, readPidStart: osC.readPidStart, now: () => clockC, pidTtlMs: 60_000, maxPidEntries: 3 })
  const socks = Array.from({ length: 5 }, (_, i) => ({ socket: makeSocket(51200 + i, 39618) }))
  for (const s of socks) assert.equal((await idC(s)).ok, true)
  assert.equal(osC.calls.txt, 5)
  // Last 3 PIDs (7003, 7004, 7005) stay cached; oldest PID 7001 was evicted by maxPidEntries=3
  const txtBefore = osC.calls.txt
  for (const s of socks.slice(2)) assert.equal((await idC(s)).ok, true)
  assert.equal(osC.calls.txt, txtBefore, 'most recent 3 PIDs stay in bounded cache')
  assert.equal((await idC(socks[0])).ok, true)
  assert.equal(osC.calls.txt, txtBefore + 1, 'evicted oldest PID required fresh describe')
})

test('R10 L6: PID start-time mismatch immediately rejects simulated PID reuse (even well within pidTtlMs) and evicts stale negative cache on reuse', async () => {
  let clock = 100_000
  const osFake = makeFakeOs({
    localPort: 39618,
    initialOwners: { 51301: [FIREFOX], 51302: [FIREFOX], 51303: [FIREFOX], 51304: [ATTACKER], 51305: [ATTACKER] },
  })
  const identify = createReportPeerIdentifier({
    ownPid: OWN,
    profile: () => PROFILE,
    run: osFake.run,
    readPidStart: osFake.readPidStart,
    now: () => clock,
    pidTtlMs: 60_000,
  })

  // 1. Original Firefox (PID 4242, start T1) verified on S1
  const s1 = { socket: makeSocket(51301, 39618) }
  assert.deepEqual(await identify(s1), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.deepEqual(osFake.calls, { peer: 1, txt: 1, ps: 1, start: 1 })

  // 2. Same Firefox opens a new socket S2 (same PID 4242, SAME start T1): reuses byPid without re-running txt/ps
  clock += 100
  const s2 = { socket: makeSocket(51302, 39618) }
  assert.deepEqual(await identify(s2), { ok: true, pid: FIREFOX, exe: FF_EXE })
  assert.deepEqual(osFake.calls, { peer: 2, txt: 1, ps: 1, start: 2 }, 'same PID + same start time hits byPid cache')

  // 3. Simulated PID reuse well BEFORE pidTtlMs (only 200ms later!): Firefox exited, attacker got recycled PID 4242 (start T2) on S3
  clock += 100
  osFake.setProc(FIREFOX, { exe: EVIL_EXE, args: 'node evil.mjs', start: 'Tue Dec 15 10:00:01 2026' })
  const s3 = { socket: makeSocket(51303, 39618) }
  const reused = await identify(s3)
  assert.deepEqual(reused, { ok: false, pid: FIREFOX, exe: EVIL_EXE, reason: 'reporter-not-firefox' }, 'recycled PID must NEVER inherit prior Firefox approval')
  assert.equal(osFake.calls.txt, 2, 'start-time mismatch forced fresh lsof txt')
  assert.equal(osFake.calls.ps, 2, 'start-time mismatch forced fresh ps args')

  // 4. Reverse PID reuse: attacker PID 6666 refused, then PID 6666 recycled to real Firefox with new start time -> accepted
  const s4 = { socket: makeSocket(51304, 39618) }
  assert.equal((await identify(s4)).reason, 'reporter-not-firefox')
  osFake.setProc(ATTACKER, { exe: FF_EXE, args: `${FF_EXE} -profile ${PROFILE}`, start: 'Tue Dec 15 10:00:15 2026' })
  const s5 = { socket: makeSocket(51305, 39618) }
  assert.deepEqual(await identify(s5), { ok: true, pid: ATTACKER, exe: FF_EXE }, 'recycled PID with new start time is re-verified cleanly')

  // 5. readPidStart failure fails closed (never falls back to stale cache) and is not cached
  osFake.fail.start = true
  const s6 = { socket: makeSocket(51306, 39618) }
  osFake.setOwner(51306, [ATTACKER])
  assert.deepEqual(await identify(s6), { ok: false, pid: ATTACKER, reason: 'reporter-check-failed' })
  osFake.fail.start = false
  assert.deepEqual(await identify(s6), { ok: true, pid: ATTACKER, exe: FF_EXE }, 'failed start-time probe was not cached')

  // 6. Cached socket S1 seeing a start-time mismatch after TTL expiry when retry lsof fails -> reporter-unverified (never eligible for shutdown grace)
  osFake.setOwner(51301, 'fail')
  clock += 60_000
  const staleS1 = await identify(s1)
  assert.equal(staleS1.ok, false)
  assert.equal(staleS1.reason, 'reporter-unverified', 'start-time mismatch followed by lookup failure returns reporter-unverified')
})

test('H0CW9 #5: during bridge closing(), already-verified socket succeeds on window stopped report even if lsof/ps fails; unverified/forged sockets stay strictly 403', async t => {
  // Part A: Same already-verified keep-alive socket S1 succeeds during closing() even after byPid TTL expires & lsof/ps fails
  {
    let clock = 200_000
    const osFake = makeFakeOs({ localPort: 39618, initialOwners: { 51401: [FIREFOX], 51402: [ATTACKER], 51403: [OTHER_FIREFOX], 51404: [FIREFOX] } })
    const identify = createReportPeerIdentifier({
      ownPid: OWN,
      profile: () => PROFILE,
      run: osFake.run,
      readPidStart: osFake.readPidStart,
      now: () => clock,
      pidTtlMs: 5000,
    })
    const verifiedSock = makeSocket(51401, 39618)
    const attackerSock = makeSocket(51402, 39618)
    const otherFfSock = makeSocket(51403, 39618)
    const newUnverifiedSock = makeSocket(51404, 39618)
    const stopReplies = []
    const f = serviceFixture(t, {
      check: true,
      identifyReporter: identify,
      now: () => clock,
      closingCapMs: 800,
      onCommand: async event => {
        if (event.command === 'start') {
          const r = await f.call('POST', '/v1/recording/report', { id: event.id, state: 'started', info: { fps: 5 } }, verifiedSock)
          assert.equal(r.status, 200)
          return
        }
        if (event.command === 'stop') {
          // Unverified / forged / never-verified sockets MUST all be refused 403 while lsof fails!
          stopReplies.push(['attacker', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'attacker' } }, attackerSock)])
          stopReplies.push(['other-ff', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'other-ff' } }, otherFfSock)])
          stopReplies.push(['new-unverified', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'new-sock' } }, newUnverifiedSock)])
          // Non-stopped report (e.g. mask) on verifiedSock while lsof fails MUST still be refused 403!
          stopReplies.push(['mask-on-verified', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'mask', boxes: [] }, verifiedSock)])
          // Legitimate stopped report on the ALREADY-VERIFIED socket S1 MUST succeed!
          stopReplies.push(['verified-stopped', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'window' } }, verifiedSock)])
        }
      },
    })

    const start = await f.call('POST', '/v1/recording/start', { source: 'window' })
    assert.equal(start.status, 200)
    await f.drainCommands()

    // Expire byPid TTL AND break lsof/ps (simulating OS/bridge shutdown lsof failure!)
    clock += 10_000
    osFake.fail.peer = true
    osFake.fail.txt = true
    osFake.fail.ps = true
    osFake.fail.start = true

    // Control BEFORE closing(): even on verifiedSock, lsof failure during normal running is STILL 403 fail-closed!
    const beforeClosing = await f.call('POST', '/v1/recording/report', { id: start.body.recording.id, state: 'stopped', info: { state: 'finished', by: 'early' } }, verifiedSock)
    assert.deepEqual([beforeClosing.status, beforeClosing.body], [403, { status: 'refused', reason: 'reporter-check-failed' }], 'before closing(): fail closed even on verified socket')

    const t0 = Date.now()
    await f.service.closing({ capMs: 800 })
    const elapsed = Date.now() - t0
    await f.drainCommands()

    assert.ok(elapsed < 400, `closing() settled promptly (${elapsed}ms) instead of waiting for closingCapMs`)
    assert.deepEqual(
      stopReplies.map(([who, r]) => [who, r.status, r.body.reason || r.body.status]),
      [
        ['attacker', 403, 'reporter-check-failed'],
        ['other-ff', 403, 'reporter-check-failed'],
        ['new-unverified', 403, 'reporter-check-failed'],
        ['mask-on-verified', 403, 'reporter-check-failed'],
        ['verified-stopped', 200, 'ok'],
      ],
    )
    assert.deepEqual(f.sessionEvents.map(e => e.state), ['started', 'stopped'])
    assert.notEqual(f.sessionEvents[1].saved, false, 'legitimate verified socket must NOT hit saved:false during shutdown')
    assert.equal(f.service.snapshot().last.state, 'finished')
    assert.equal(f.service.snapshot().last.window.by, 'window')
  }

  // Part B: New socket S2 during closing() where lsof -iTCP + ps -o lstart= prove SAME locked PID & startTime,
  // and ONLY describe() (lsof txt) fails after TTL expiry -> accepted; PID reuse (different startTime) -> 403!
  {
    let clock = 300_000
    const osFake = makeFakeOs({ localPort: 39619, initialOwners: { 51501: [FIREFOX], 51502: [FIREFOX], 51503: [FIREFOX] } })
    const identify = createReportPeerIdentifier({
      ownPid: OWN,
      profile: () => PROFILE,
      run: osFake.run,
      readPidStart: osFake.readPidStart,
      now: () => clock,
      pidTtlMs: 5000,
    })
    const s1 = makeSocket(51501, 39619)
    const s2Reused = makeSocket(51502, 39619)
    const s3SameProc = makeSocket(51503, 39619)
    const replies = []
    const f = serviceFixture(t, {
      check: true,
      identifyReporter: identify,
      port: 39619,
      now: () => clock,
      closingCapMs: 800,
      onCommand: async event => {
        if (event.command === 'start') {
          assert.equal((await f.call('POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, s1)).status, 200)
          return
        }
        if (event.command === 'stop') {
          // Reused PID (start time changed!) while lsof txt fails -> MUST be refused 403
          osFake.setProc(FIREFOX, { exe: EVIL_EXE, args: 'node evil.mjs', start: 'Tue Dec 15 10:99:99 2026' })
          replies.push(['reused-pid', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'reused' } }, s2Reused)])
          // Same original startTime with lsof -iTCP + ps -o lstart= succeeding while lsof txt fails -> accepted
          osFake.setProc(FIREFOX, { exe: FF_EXE, args: `${FF_EXE} -profile ${PROFILE}`, start: 'Tue Dec 15 10:00:00 2026' })
          replies.push(['same-proc-new-sock', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'same-proc' } }, s3SameProc)])
        }
      },
    })
    assert.equal((await f.call('POST', '/v1/recording/start', { source: 'window' })).status, 200)
    await f.drainCommands()
    clock += 10_000
    osFake.fail.txt = true // only lsof txt fails; lsof -iTCP and ps -o lstart= still work
    await f.service.closing({ capMs: 800 })
    await f.drainCommands()
    assert.deepEqual(replies.map(([who, r]) => [who, r.status]), [['reused-pid', 403], ['same-proc-new-sock', 200]])
    assert.notEqual(f.sessionEvents[1].saved, false)
    assert.equal(f.service.snapshot().last.window.by, 'same-proc')
  }

  // Part C: Explicit identity rejection (reporter-not-firefox / reporter-ambiguous) on verifiedSock during closing() is NEVER overridden!
  // Also, socket verified in Recording #1 is NOT trusted in Recording #2!
  {
    let mode = 'ok'
    const verifiedSock = makeSocket(51601, 39620)
    const customIdentify = async () => {
      if (mode === 'ok') return { ok: true, pid: FIREFOX, exe: FF_EXE }
      if (mode === 'not-firefox') return { ok: false, pid: FIREFOX, reason: 'reporter-not-firefox' }
      if (mode === 'ambiguous') return { ok: false, reason: 'reporter-ambiguous' }
      if (mode === 'not-found') return { ok: false, reason: 'reporter-not-found' }
      return { ok: false, reason: 'reporter-check-failed' }
    }
    const replies = []
    const f = serviceFixture(t, {
      check: true,
      identifyReporter: customIdentify,
      port: 39620,
      closingCapMs: 800,
      onCommand: async event => {
        if (event.command === 'start') {
          assert.equal((await f.call('POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, verifiedSock)).status, 200)
          return
        }
        if (event.command === 'stop') {
          mode = 'not-firefox'
          replies.push(['not-firefox', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished' } }, verifiedSock)])
          mode = 'ambiguous'
          replies.push(['ambiguous', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished' } }, verifiedSock)])
          mode = 'not-found'
          replies.push(['not-found-verified', await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'half-closed' } }, verifiedSock)])
        }
      },
    })
    assert.equal((await f.call('POST', '/v1/recording/start', { source: 'window' })).status, 200)
    await f.drainCommands()
    await f.service.closing({ capMs: 800 })
    await f.drainCommands()
    assert.deepEqual(replies.map(([who, r]) => [who, r.status, r.body.reason || r.body.status]), [
      ['not-firefox', 403, 'reporter-not-firefox'],
      ['ambiguous', 403, 'reporter-ambiguous'],
      ['not-found-verified', 200, 'ok'],
    ])
    assert.notEqual(f.sessionEvents[1].saved, false)
    assert.equal(f.service.snapshot().last.window.by, 'half-closed')

    // Recording #2: verifiedSock from Recording #1 must NOT carry over to Recording #2 before verification!
    mode = 'ok'
    const otherVerifiedSock = makeSocket(51602, 39620)
    const rec2Replies = []
    const f2 = serviceFixture(t, {
      check: true,
      identifyReporter: async req => {
        if (req.socket === otherVerifiedSock && mode === 'ok') return { ok: true, pid: FIREFOX, exe: FF_EXE }
        return { ok: false, reason: 'reporter-check-failed' }
      },
      port: 39621,
      closingCapMs: 80,
      onCommand: async event => {
        if (event.command === 'start') {
          assert.equal((await f2.call('POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, otherVerifiedSock)).status, 200)
          return
        }
        if (event.command === 'stop') {
          mode = 'fail'
          // verifiedSock was NEVER verified on f2's recording -> 403!
          rec2Replies.push(await f2.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished' } }, verifiedSock))
        }
      },
    })
    assert.equal((await f2.call('POST', '/v1/recording/start', { source: 'window' })).status, 200)
    await f2.drainCommands()
    await f2.service.closing({ capMs: 80 })
    await f2.drainCommands()
    assert.equal(rec2Replies[0].status, 403)
    assert.equal(f2.sessionEvents[1].saved, false, 'without verified socket report, closing() still fails closed with saved:false')
  }

  // Part D: In-flight HTTP POST /v1/recording/stop interrupted by closing() while lsof fails -> verified socket finishes cleanly
  {
    let failCheck = false
    const verifiedSock = makeSocket(51701, 39622)
    let stopRecId = null
    const f = serviceFixture(t, {
      check: true,
      identifyReporter: async () => failCheck ? { ok: false, reason: 'reporter-check-failed' } : { ok: true, pid: FIREFOX, exe: FF_EXE },
      port: 39622,
      stopAckMs: 1000,
      closingCapMs: 800,
      onCommand: async event => {
        if (event.command === 'start') {
          assert.equal((await f.call('POST', '/v1/recording/report', { id: event.id, state: 'started', info: {} }, verifiedSock)).status, 200)
        } else if (event.command === 'stop') {
          stopRecId = event.id
        }
      },
    })
    const start = await f.call('POST', '/v1/recording/start', { source: 'window' })
    assert.equal(start.status, 200)
    await f.drainCommands()
    const httpStopP = f.call('POST', '/v1/recording/stop')
    await new Promise(r => setTimeout(r, 15))
    assert.equal(stopRecId, start.body.recording.id)
    failCheck = true
    const closingP = f.service.closing({ capMs: 800 })
    await new Promise(r => setTimeout(r, 15))
    const stoppedReply = await f.call('POST', '/v1/recording/report', { id: stopRecId, state: 'stopped', info: { state: 'finished', by: 'http-stop-closing' } }, verifiedSock)
    assert.equal(stoppedReply.status, 200)
    await closingP
    const httpStopRes = await httpStopP
    assert.equal(httpStopRes.status, 200)
    assert.notEqual(f.sessionEvents[1].saved, false)
    assert.equal(f.service.snapshot().last.window.by, 'http-stop-closing')
  }
})

test('OFF-path negative control: with EGDESK_RECORDING_REPORT_CHECK unset or off, behavior is byte-identical and zero lsof/ps/identify calls run', async t => {
  const saved = process.env.EGDESK_RECORDING_REPORT_CHECK
  t.after(() => {
    if (saved === undefined) delete process.env.EGDESK_RECORDING_REPORT_CHECK
    else process.env.EGDESK_RECORDING_REPORT_CHECK = saved
  })
  const runScenario = async (envVal, port) => {
    if (envVal === undefined) delete process.env.EGDESK_RECORDING_REPORT_CHECK
    else process.env.EGDESK_RECORDING_REPORT_CHECK = envVal
    let identifyCalls = 0
    const sock1 = makeSocket(51801, port)
    const sock2 = makeSocket(51802, port)
    const reportReplies = []
    const f = serviceFixture(t, {
      useEnvReportCheck: true, // reads default process.env.EGDESK_RECORDING_REPORT_CHECK === 'on'
      identifyReporter: async () => { identifyCalls++; throw new Error('must never be called when flag off') },
      port,
      onCommand: async event => {
        if (event.command === 'start') {
          reportReplies.push(await f.call('POST', '/v1/recording/report', { id: event.id, state: 'started', info: { fps: 5 } }, sock1))
        } else if (event.command === 'stop') {
          // Different socket during closing: on OFF path, accepted with zero peer check
          reportReplies.push(await f.call('POST', '/v1/recording/report', { id: event.id, state: 'stopped', info: { state: 'finished', by: 'off-path' } }, sock2))
        }
      },
    })
    const start = await f.call('POST', '/v1/recording/start', { source: 'window' })
    await f.drainCommands()
    await f.service.closing({ capMs: 500 })
    await f.drainCommands()
    const get = await f.call('GET', '/v1/recording')
    const norm = s => s.replace(/rec-\d{14}-[0-9a-f]{6}/g, '<id>').replace(/\/[^"]*\/recordings/g, '<dir>')
    return {
      identifyCalls,
      refusalLogs: f.refusalLogs,
      startStatus: start.status,
      startRaw: norm(start.raw),
      reportReplies: reportReplies.map(r => [r.status, r.raw]),
      getRaw: norm(get.raw),
      sessionEvents: f.sessionEvents.map(e => ({ ...e, id: '<id>', dir: '<dir>' })),
    }
  }
  const unsetRes = await runScenario(undefined, 39623)
  const offRes = await runScenario('off', 39624)
  assert.equal(unsetRes.identifyCalls, 0)
  assert.deepEqual(unsetRes.refusalLogs, [])
  assert.equal(unsetRes.startStatus, 200)
  assert.deepEqual(unsetRes.reportReplies, [[200, '{"status":"ok"}'], [200, '{"status":"ok"}']])
  assert.deepEqual(unsetRes.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.notEqual(unsetRes.sessionEvents[1].saved, false)
  assert.equal(JSON.stringify(offRes), JSON.stringify(unsetRes), 'unset and off produce byte-identical output')
})

test('Real macOS ps -o lstart= integration: default createReportPeerIdentifier preserves exact public shape and verifies live child process', { timeout: 20_000, skip: (!existsSync(REPORT_CHECK.lsof) || !existsSync(REPORT_CHECK.ps)) && 'no macOS lsof/ps' }, async t => {
  const server = http.createServer()
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  server.unref()
  t.after(() => { server.closeAllConnections(); if (server.listening) server.close() })
  const port = server.address().port
  const identify = createReportPeerIdentifier({ timeoutMs: 8000, exeAllowed: ({ exe }) => exe === process.execPath })
  let observed = null
  server.on('request', async (req, res) => {
    observed = await identify(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(observed))
  })
  const childResult = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ['-e', `
      fetch('http://127.0.0.1:${port}/probe').then(async r => console.log(JSON.stringify({ pid: process.pid, body: await r.json() })))
    `], { timeout: 10_000 }, (err, out) => err ? reject(err) : resolve(JSON.parse(String(out).trim())))
    t.after(() => { try { child.kill('SIGKILL') } catch {} })
  })
  assert.deepEqual(observed, { ok: true, pid: childResult.pid, exe: process.execPath })
  assert.deepEqual(Object.keys(observed), ['ok', 'pid', 'exe'], 'public shape stays unchanged (no leaked internal keys)')
})
