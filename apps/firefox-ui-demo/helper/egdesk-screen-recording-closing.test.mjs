// Round 20261215 H0CWINFIX: closing() of a window-source recording (the Desk window records itself) waits for the window's
// own 'stopped' report so the 'stopped' session event is out before the bridge closes its event stream (SIGTERM path).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'

// replyMs: the fake window answers a stop command with its 'stopped' report after this delay; null = it never answers.
function windowFixture(t, { replyMs = 30, closingCapMs = 400, stopAckMs = 1000 } = {}) {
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
    if (ev.command === 'start') queueMicrotask(() => { void service.report({ id: ev.id, state: 'started', info: { fps: 10 } }) })
    if (ev.command === 'stop' && replyMs != null) {
      const timer = setTimeout(() => { timers.delete(timer); log.push('window-stopped-report'); void service.report({ id: ev.id, state: 'stopped', info: { state: 'finished', frames: 3 } }) }, replyMs)
      timers.add(timer)
    }
  }
  service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: ev => { sessionEvents.push(ev); log.push(`session-${ev.state}`) }, dataDir, port: 39612,
    startAckMs: 300, stopAckMs, closingCapMs, verify: async () => ({ by: 'bridge', ok: true }),
    setTimer: (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn() }, ms); timers.add(timer); return timer }, clearTimer: timer => { timers.delete(timer); clearTimeout(timer) } })
  return { service, commands, log, sessionEvents }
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
