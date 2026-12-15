// Round 20261215 EXITFIX (임시 이름: this file name, drain). R8B L1 edge (b): closing() of a window-source recording returns at its
// cap while a window 'stopped' report that came just before the cap is still being finished (verify + sidecar rewrite). With
// EGDESK_GRACEFUL_EXIT=on the bridge then calls drain(), which waits (capped) for that finish so the natural exit happens after the
// sidecar rewrite; the rewrite itself is temp file + rename (R8BFIX), so even a cut-short write leaves the old sidecar whole.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'

function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

function windowFixture(t, { replyMs, closingCapMs, verify }) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-rec-drain-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const sessionEvents = [], log = [], timers = new Set()
  t.after(() => { for (const timer of timers) clearTimeout(timer) })
  let service = null
  const broadcast = ev => {
    if (ev?.type !== 'recording.command') return
    if (ev.command === 'start') queueMicrotask(() => {
      const recDir = path.join(dataDir, 'recordings'); mkdirSync(recDir, { recursive: true })
      writeFileSync(path.join(recDir, `${ev.id}.json`), JSON.stringify({ schema: 'egdesk-screen-recording/1', id: ev.id, state: 'recording', mask: 'window', verification: { ok: true } }, null, 1))
      void service.report({ id: ev.id, state: 'started', info: { fps: 10 } })
    })
    if (ev.command === 'stop' && replyMs != null) {
      const timer = setTimeout(() => { timers.delete(timer); log.push('window-stopped-report'); void service.report({ id: ev.id, state: 'stopped', info: { state: 'finished', frames: 3 } }) }, replyMs)
      timers.add(timer)
    }
  }
  service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: ev => { sessionEvents.push(ev); log.push(`session-${ev.state}${ev.saved === false ? '-unsaved' : ''}`) }, dataDir, port: 39613,
    startAckMs: 300, stopAckMs: 1000, closingCapMs, verify,
    setTimer: (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn() }, ms); timers.add(timer); return timer }, clearTimer: timer => { timers.delete(timer); clearTimeout(timer) } })
  return { service, sessionEvents, log, dataDir }
}
async function start(f) {
  const r = await f.service.start({ source: 'window', label: 'exitfix' })
  assert.equal(r.code, 200, JSON.stringify(r.body))
  return f.sessionEvents[0].id
}

test('EXITFIX L1 (b): closing() returns at its cap while a just-in-time window report is still finishing; drain() waits for that finish and the sidecar rewrite', async t => {
  const entered = deferred(), release = deferred()
  const f = windowFixture(t, { replyMs: 20, closingCapMs: 80, verify: async () => { entered.resolve(); return release.promise } })
  const id = await start(f)
  const closing = f.service.closing()
  await entered.promise // the window report came before the cap; finish() now waits in verify
  await closing
  f.log.push('closing-settled')
  const recDir = path.join(f.dataDir, 'recordings')
  assert.equal(JSON.parse(readFileSync(path.join(recDir, `${id}.json`), 'utf8')).verification.bridge, undefined, 'the sidecar rewrite has not happened yet when closing() returns')
  let drained = null
  const drainP = f.service.drain({ capMs: 2000 }).then(v => { drained = v; f.log.push('drain-settled') })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(drained, null, 'drain() waits for the finish still running')
  release.resolve({ by: 'bridge', ok: true })
  await drainP
  assert.equal(drained, true)
  const sidecar = JSON.parse(readFileSync(path.join(recDir, `${id}.json`), 'utf8'))
  assert.equal(sidecar.id, id)
  assert.equal(sidecar.verification.bridge.ok, true, 'the rewrite finished before drain() settled')
  assert.equal(readdirSync(recDir).some(n => n.endsWith('.tmp')), false, 'no temp sidecar file left')
  assert.equal(f.sessionEvents.filter(e => e.state === 'stopped').length, 1, 'one stopped event only')
  assert.ok(f.log.indexOf('closing-settled') < f.log.indexOf('drain-settled'), f.log.join(','))
})

test('EXITFIX L1: drain() is capped (a finish that never ends) and settles at once when nothing is running', async t => {
  const entered = deferred()
  const f = windowFixture(t, { replyMs: 10, closingCapMs: 40, verify: async () => { entered.resolve(); return new Promise(() => {}) } })
  assert.equal(await f.service.drain({ capMs: 10 }), true, 'no recording: nothing to wait for')
  const id = await start(f)
  await f.service.closing()
  await entered.promise
  const t0 = Date.now()
  assert.equal(await f.service.drain({ capMs: 60 }), false, 'the cap ended the wait')
  assert.ok(Date.now() - t0 >= 50, `waited ${Date.now() - t0} ms`)
  const sidecar = JSON.parse(readFileSync(path.join(f.dataDir, 'recordings', `${id}.json`), 'utf8'))
  assert.equal(sidecar.id, id, 'the sidecar the window wrote is still whole')
})

test('EXITFIX L1: after a normal finish drain() has nothing left to wait for', async t => {
  const f = windowFixture(t, { replyMs: 10, closingCapMs: 400, verify: async () => ({ by: 'bridge', ok: true }) })
  await start(f)
  await f.service.closing()
  const t0 = Date.now()
  assert.equal(await f.service.drain({ capMs: 500 }), true)
  assert.ok(Date.now() - t0 < 200)
})

// Round 20261215 EXITFIX-A: the same edge on the default source (the bridge runs the recorder itself). closing() gives up at its cap and
// writes the 'bridge-closing-timeout' sidecar while the recorder is still stopping; with EGDESK_GRACEFUL_EXIT=on the bridge then calls
// drain(), which waits (capped) for that stop, its finish() and the sidecar rewrite. The recorder here is a stub object, nothing records.
// (임시 이름: defaultSourceFixture, startDefault)
function defaultSourceFixture(t, { exitDelayMs, closingCapMs }) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-rec-drain-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const sessionEvents = [], timers = new Set()
  t.after(() => { for (const timer of timers) clearTimeout(timer) })
  const later = (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn() }, ms); timers.add(timer); return timer }
  let service = null
  const spawn = () => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    child.stdin = {
      write(x) { if (/^q/.test(x)) later(() => { child.stdout.emit('data', '{"event":"stopped","frames":5,"maskedFrames":5}\n'); child.exitCode = 0; child.emit('exit', 0, null) }, exitDelayMs) },
      on() {},
    }
    child.kill = sig => { child.signalCode = sig; queueMicrotask(() => child.emit('exit', null, sig)) }
    later(() => child.stdout.emit('data', '{"event":"started","windows":1,"windowIds":[77],"display":{"width":1512,"height":982},"video":{"width":1512,"height":982},"fps":5,"scale":1}\n'), 5)
    return child
  }
  const broadcast = ev => { if (ev?.command === 'locate') queueMicrotask(() => service.report({ id: ev.id, state: 'located', geometry: {}, pid: 4242 })) }
  service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: ev => sessionEvents.push(ev), dataDir, port: 39613, pid: 4242,
    spawn, exists: async () => true, recorderPath: '/x/egdesk-screen-recorder', startAckMs: 300, stopAckMs: 300, startupMs: 300, quitMs: 3000, intMs: 3000, closingCapMs,
    verify: async () => ({ by: 'bridge', ok: true }),
    setTimer: (fn, ms) => later(fn, ms), clearTimer: timer => { timers.delete(timer); clearTimeout(timer) } })
  return { service, sessionEvents, dataDir }
}
async function startDefault(f) {
  const r = await f.service.start({})
  assert.equal(r.code, 200, JSON.stringify(r.body))
  const id = r.body?.recording?.id
  assert.match(String(id), /^rec-/)
  return { id, sidecarPath: path.join(f.dataDir, 'recordings', `${id}.json`) }
}

test('EXITFIX L1 (default source): closing() gives up at its cap while the recorder is still stopping; drain() waits for the stop, finish() and the sidecar rewrite', async t => {
  const f = defaultSourceFixture(t, { exitDelayMs: 150, closingCapMs: 40 })
  const { sidecarPath } = await startDefault(f)
  await f.service.closing()
  const atCap = JSON.parse(readFileSync(sidecarPath, 'utf8'))
  assert.deepEqual([atCap.state, atCap.error], ['failed', 'bridge-closing-timeout'], 'closing() gave up at its cap, as before')
  assert.deepEqual(f.sessionEvents.filter(e => e.state === 'stopped').map(e => e.saved), [false])
  assert.equal(await f.service.drain({ capMs: 5000 }), true, 'the stop, finish() and the rewrite ended before the drain cap (true = not capped)')
  const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8'))
  assert.deepEqual([sidecar.state, sidecar.stopReason, sidecar.error], ['finished', 'bridge-closing', null])
  assert.equal(sidecar.verification?.bridge?.ok, true, 'the finish() rewrite is done when drain() settles')
  assert.equal(readdirSync(path.dirname(sidecarPath)).some(n => n.endsWith('.tmp')), false, 'no temp sidecar file left')
  assert.equal(f.sessionEvents.filter(e => e.state === 'stopped').length, 1, 'still one stopped event')
})

test('EXITFIX L1 (default source): drain() gives up at its own cap; the sidecar closing() wrote is still whole', async t => {
  const f = defaultSourceFixture(t, { exitDelayMs: 5000, closingCapMs: 30 }) // the stub recorder exits long after both caps (its timer is cleared when the test ends)
  const { id, sidecarPath } = await startDefault(f)
  await f.service.closing()
  const t0 = Date.now()
  assert.equal(await f.service.drain({ capMs: 50 }), false, 'the cap ended the wait')
  assert.ok(Date.now() - t0 >= 40, `waited ${Date.now() - t0} ms`)
  const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8'))
  assert.deepEqual([sidecar.id, sidecar.state, sidecar.error], [id, 'failed', 'bridge-closing-timeout'])
})
