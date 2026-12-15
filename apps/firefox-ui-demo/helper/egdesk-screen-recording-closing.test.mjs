// Round 20261215 H0CWINFIX: closing() of a window-source recording (the Desk window records itself) waits for the window's
// own 'stopped' report so the 'stopped' session event is out before the bridge closes its event stream (SIGTERM path).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'

// replyMs: the fake window answers a stop command with its 'stopped' report after this delay; null = it never answers.
function windowFixture(t, { replyMs = 30, closingCapMs = 400, stopAckMs = 1000, verify = async () => ({ by: 'bridge', ok: true }), writeInitialSidecar = false } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-rec-closing-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const commands = []
  const log = []
  const sessionEvents = []
  const timers = new Set()
  t.after(() => { for (const timer of timers) clearTimeout(timer) })
  let service = null
  const broadcast = ev => {
    if (ev?.type !== 'recording.command') return
    commands.push(ev)
    if (ev.command === 'start') queueMicrotask(() => {
      if (writeInitialSidecar) {
        const recDir = path.join(dataDir, 'recordings')
        mkdirSync(recDir, { recursive: true })
        writeFileSync(path.join(recDir, `${ev.id}.json`), JSON.stringify({ schema: 'egdesk-screen-recording/1', id: ev.id, state: 'recording', mask: 'window', verification: { ok: true } }, null, 1))
      }
      void service.report({ id: ev.id, state: 'started', info: { fps: 10 } })
    })
    if (ev.command === 'stop' && replyMs != null) {
      const timer = setTimeout(() => { timers.delete(timer); log.push('window-stopped-report'); void service.report({ id: ev.id, state: 'stopped', info: { state: 'finished', frames: 3 } }) }, replyMs)
      timers.add(timer)
    }
  }
  service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: ev => { sessionEvents.push(ev); log.push(`session-${ev.state}`) }, dataDir, port: 39612,
    startAckMs: 300, stopAckMs, closingCapMs, verify,
    setTimer: (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn() }, ms); timers.add(timer); return timer }, clearTimer: timer => { timers.delete(timer); clearTimeout(timer) } })
  return { service, commands, log, sessionEvents, dataDir }
}

async function startWindowRecording(f) {
  const r = await f.service.start({ source: 'window', label: 'h0cwinfix' })
  assert.equal(r.code, 200, JSON.stringify(r.body))
  assert.equal(f.service.snapshot().status, 'recording')
  assert.deepEqual(f.sessionEvents.map(e => e.state), ['started'])
}

test('H0CWINFIX F2: closing() of a window-source recording waits for the window\'s stopped report; the stopped event is out before it settles', async t => {
  const f = windowFixture(t, { replyMs: 40 })
  await startWindowRecording(f)
  const closing = f.service.closing()
  assert.ok(closing && typeof closing.then === 'function')
  await closing
  f.log.push('closing-settled')
  const stops = f.commands.filter(c => c.command === 'stop')
  assert.equal(stops.length, 1, 'one stop command')
  assert.equal(stops[0].reason, 'bridge-closing')
  assert.deepEqual(f.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.notEqual(f.sessionEvents[1].saved, false, 'a recording the window finished is not reported as unsaved')
  assert.deepEqual(f.log, ['session-started', 'window-stopped-report', 'session-stopped', 'closing-settled'])
  assert.equal(f.service.snapshot().status, 'idle')
  assert.equal(f.service.snapshot().last.state, 'finished')
})

test('H0CWINFIX F2: a window that never reports within the cap still gets a stopped event with saved:false (bridge-closing)', async t => {
  const f = windowFixture(t, { replyMs: null, closingCapMs: 60 })
  await startWindowRecording(f)
  const t0 = Date.now()
  await f.service.closing()
  assert.ok(Date.now() - t0 >= 50, 'closing() waited for the cap')
  assert.equal(f.commands.filter(c => c.command === 'stop' && c.reason === 'bridge-closing').length, 1)
  assert.deepEqual(f.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.equal(f.sessionEvents[1].saved, false)
  assert.equal(f.sessionEvents[1].reason, 'bridge-closing')
  assert.equal(f.service.snapshot().status, 'idle', 'the recording no longer reads as in progress')
  // a late report after the cap does not send a second stopped event
  await f.service.report({ id: f.sessionEvents[0].id, state: 'stopped', info: { state: 'finished' } })
  assert.equal(f.sessionEvents.filter(e => e.state === 'stopped').length, 1)
})

test('H0CWINFIX F2: closing() during an HTTP stop sends no second stop and waits for that stop to finish', async t => {
  const f = windowFixture(t, { replyMs: 40 })
  await startWindowRecording(f)
  const httpStop = f.service.stop()
  assert.equal(f.service.snapshot().status, 'stopping')
  await f.service.closing()
  f.log.push('closing-settled')
  assert.equal(f.commands.filter(c => c.command === 'stop').length, 1, 'only the HTTP stop command')
  assert.deepEqual(f.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.notEqual(f.sessionEvents[1].saved, false)
  assert.ok(f.log.indexOf('session-stopped') < f.log.indexOf('closing-settled'), f.log.join(','))
  const r = await httpStop
  assert.equal(r.code, 200)
})

test('H0CWINFIX F2: a window start not yet confirmed only gets the stop command and closing() settles at once', async t => {
  const f = windowFixture(t, { replyMs: null })
  const starting = f.service.start({ source: 'window' }) // the fake window confirms in a microtask; closing() runs before it
  await f.service.closing()
  assert.equal(f.commands.filter(c => c.command === 'stop' && c.reason === 'bridge-closing').length, 1)
  assert.equal(f.sessionEvents.filter(e => e.state === 'stopped').length, 0)
  await starting
})

// 임시 이름 (round 20261215 R8BFIX): deferred gate for deterministic in-flight finish() tests
function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('R8BFIX L1: closing() waits for an already-started finish() (HTTP stop awaiting verify) before settling and emitting stopped', async t => {
  const entered = deferred()
  const release = deferred()
  const f = windowFixture(t, {
    replyMs: 10,
    closingCapMs: 500,
    writeInitialSidecar: true,
    verify: async () => { entered.resolve(); return release.promise },
  })
  await startWindowRecording(f)
  const id = f.sessionEvents[0].id
  const httpStop = f.service.stop()
  await entered.promise
  // finish() has already set rec.state to 'finished' while verify is still in flight
  let closingSettled = false
  const closingP = f.service.closing().then(() => { closingSettled = true; f.log.push('closing-settled') })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(closingSettled, false, 'closing() must wait for in-flight finish() instead of returning early')
  assert.deepEqual(f.sessionEvents.map(e => e.state), ['started'])
  release.resolve({ by: 'bridge', ok: true })
  await closingP
  const stopRes = await httpStop
  assert.equal(stopRes.code, 200)
  assert.equal(closingSettled, true)
  assert.deepEqual(f.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.notEqual(f.sessionEvents[1].saved, false)
  assert.ok(f.log.indexOf('session-stopped') < f.log.indexOf('closing-settled'), f.log.join(','))
  const recDir = path.join(f.dataDir, 'recordings')
  const sidecar = JSON.parse(readFileSync(path.join(recDir, `${id}.json`), 'utf8'))
  assert.equal(sidecar.verification.bridge.ok, true)
  assert.equal(readdirSync(recDir).some(n => n.endsWith('.tmp')), false, 'no temp sidecar files remain')
})

test('R8BFIX L1: closing() waits for in-flight finish() from a window self-stop report and respects closingCapMs on hang', async t => {
  // Part A: completes within capMs
  const enteredA = deferred()
  const releaseA = deferred()
  const fA = windowFixture(t, {
    replyMs: null,
    closingCapMs: 500,
    writeInitialSidecar: true,
    verify: async () => { enteredA.resolve(); return releaseA.promise },
  })
  await startWindowRecording(fA)
  const idA = fA.sessionEvents[0].id
  const reportP = fA.service.report({ id: idA, state: 'stopped', info: { state: 'finished', frames: 2 } })
  await enteredA.promise
  let settledA = false
  const closingA = fA.service.closing().then(() => { settledA = true; fA.log.push('closing-settled') })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(settledA, false, 'closing() must wait for self-stop finish()')
  releaseA.resolve({ by: 'bridge', ok: true })
  await closingA
  await reportP
  assert.deepEqual(fA.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.notEqual(fA.sessionEvents[1].saved, false)
  assert.ok(fA.log.indexOf('session-stopped') < fA.log.indexOf('closing-settled'), fA.log.join(','))

  // Part B: hangs past capMs -> closing() does not exceed capMs and emits saved:false once
  const enteredB = deferred()
  const releaseB = deferred()
  const fB = windowFixture(t, {
    replyMs: null,
    closingCapMs: 60,
    writeInitialSidecar: true,
    verify: async () => { enteredB.resolve(); return releaseB.promise },
  })
  await startWindowRecording(fB)
  const idB = fB.sessionEvents[0].id
  const reportPB = fB.service.report({ id: idB, state: 'stopped', info: { state: 'finished', frames: 2 } })
  await enteredB.promise
  const t0 = Date.now()
  await fB.service.closing()
  assert.ok(Date.now() - t0 >= 50, 'closing() waited up to capMs for in-flight finish()')
  assert.deepEqual(fB.sessionEvents.map(e => e.state), ['started', 'stopped'])
  assert.equal(fB.sessionEvents[1].saved, false)
  assert.equal(fB.sessionEvents[1].reason, 'bridge-closing')
  releaseB.resolve({ by: 'bridge', ok: true })
  await reportPB
  assert.equal(fB.sessionEvents.filter(e => e.state === 'stopped').length, 1, 'no duplicate stopped event after cap')
  const sidecarB = JSON.parse(readFileSync(path.join(fB.dataDir, 'recordings', `${idB}.json`), 'utf8'))
  assert.equal(sidecarB.id, idB)
})

test('R8BFIX L1: sidecar rewrite in finish() uses temp file + rename and preserves existing sidecar if write fails', async t => {
  const f = windowFixture(t, { replyMs: 10, writeInitialSidecar: true })
  await startWindowRecording(f)
  const id = f.sessionEvents[0].id
  const sidecarPath = path.join(f.dataDir, 'recordings', `${id}.json`)

  const writeSpy = t.mock.method(fsPromises, 'writeFile')
  const renameSpy = t.mock.method(fsPromises, 'rename')
  const r = await f.service.stop()
  assert.equal(r.code, 200)
  const directWrites = writeSpy.mock.calls.filter(c => c.arguments[0] === sidecarPath)
  assert.equal(directWrites.length, 0, 'must never truncate/overwrite sidecarPath directly via writeFile')
  const tmpWrites = writeSpy.mock.calls.filter(c => typeof c.arguments[0] === 'string' && c.arguments[0].startsWith(`${sidecarPath}.`) && c.arguments[0].endsWith('.tmp'))
  assert.equal(tmpWrites.length, 1, 'sidecar must be written to a sibling .tmp file first')
  const renames = renameSpy.mock.calls.filter(c => c.arguments[0] === tmpWrites[0].arguments[0] && c.arguments[1] === sidecarPath)
  assert.equal(renames.length, 1, 'temp sidecar must be atomically renamed onto sidecarPath')
  assert.equal(JSON.parse(readFileSync(sidecarPath, 'utf8')).verification.bridge.ok, true)

  // Interrupted/failing temp write leaves existing sidecar untouched and valid
  writeSpy.mock.restore()
  renameSpy.mock.restore()
  const f2 = windowFixture(t, { replyMs: 10, writeInitialSidecar: true })
  await startWindowRecording(f2)
  const id2 = f2.sessionEvents[0].id
  const sidecarPath2 = path.join(f2.dataDir, 'recordings', `${id2}.json`)
  const before = readFileSync(sidecarPath2, 'utf8')
  const origWrite = fsPromises.writeFile.bind(fsPromises)
  t.mock.method(fsPromises, 'writeFile', async (target, ...rest) => {
    if (typeof target === 'string' && target.startsWith(`${sidecarPath2}.`) && target.endsWith('.tmp')) {
      await origWrite(target, '{"partial":') // simulate partial write before error/exit
      throw Object.assign(new Error('simulated-interrupted-write'), { code: 'EIO' })
    }
    return origWrite(target, ...rest)
  })
  const r2 = await f2.service.stop()
  assert.equal(r2.code, 200)
  assert.equal(readFileSync(sidecarPath2, 'utf8'), before, 'original sidecar stays intact when temp write fails')
  assert.equal(readdirSync(path.join(f2.dataDir, 'recordings')).some(n => n.endsWith('.tmp')), false, 'failed temp file is cleaned up')
})
