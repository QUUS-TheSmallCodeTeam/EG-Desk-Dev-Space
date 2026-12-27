import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) })
  return dir
}

function makeFakeProc() {
  const proc = new EventEmitter()
  proc.stdin = new PassThrough()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.exitCode = null
  proc.signalCode = null
  proc.stdinChunks = []
  proc.stdin.on('data', chunk => {
    const text = chunk.toString('utf8')
    proc.stdinChunks.push(text)
    if (text.includes('q\n')) {
      proc.exitCode = 0
      queueMicrotask(() => proc.emit('exit', 0, null))
    }
  })
  proc.kill = () => true
  return proc
}

test('hunt-portsvc B4a: window started report is refused during egdesk-windows start so service cannot wedge without a process', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b4a-')
  const sessionEvents = []
  let locateId = null
  let locatedReady = null
  const gotLocate = new Promise(resolve => { locatedReady = resolve })

  const service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'locate') { locateId = msg.id; locatedReady() }
    },
    emitSessionEvent: ev => sessionEvents.push(ev),
    exists: async () => true,
    spawn: () => makeFakeProc(),
    verify: async () => ({ by: 'bridge', ok: true }),
    startAckMs: 60,
  })

  const startPromise = service.start({ label: 'wedge-check' })
  await gotLocate

  const accepted = await service.report({ id: locateId, state: 'started', info: {} })
  assert.equal(accepted, false, 'started report must be rejected for egdesk-windows source')
  assert.equal(sessionEvents.length, 0, 'no started session event may be emitted without a recorder process')

  const startRes = await startPromise
  assert.equal(startRes.code, 504)
  assert.equal(service.snapshot().status, 'idle', 'service must return to idle instead of wedging in recording')
})

test('hunt-portsvc B4b: window stopped report is refused during active egdesk-windows recording so recorder process is never orphaned', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b4b-')
  const sessionEvents = []
  let proc = null
  let service = null
  service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'locate') {
        queueMicrotask(() => service.report({ id: msg.id, state: 'located', pid: 4242 }))
      }
    },
    emitSessionEvent: ev => sessionEvents.push(ev),
    exists: async () => true,
    spawn: () => {
      proc = makeFakeProc()
      queueMicrotask(() => proc.stdout.write(JSON.stringify({ event: 'started', fps: 5, scale: 1, windowIds: [1] }) + '\n'))
      return proc
    },
    verify: async () => ({ by: 'bridge', ok: true }),
  })

  const started = await service.start({ label: 'orphan-stop' })
  assert.equal(started.code, 200)
  const id = started.body.recording.id

  const accepted = await service.report({ id, state: 'stopped', info: { state: 'finished' } })
  assert.equal(accepted, false, 'stopped report must be rejected for egdesk-windows source')
  assert.equal(service.snapshot().status, 'recording', 'egdesk-windows recording must stay recording')
  assert.equal(sessionEvents.filter(e => e.state === 'stopped').length, 0)

  const stopped = await service.stop()
  assert.equal(stopped.code, 200)
  assert.ok(proc.stdinChunks.some(chunk => chunk.includes('q\n')), 'real stop() must cleanly send q to recorder')
})

test('hunt-portsvc B4c: located report is refused for window source', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b4c-')
  let recId = null
  let gotStart = null
  const startSeen = new Promise(resolve => { gotStart = resolve })

  const service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'start') { recId = msg.id; gotStart() }
    },
    verify: async () => ({ by: 'bridge', ok: true }),
    startAckMs: 60,
  })

  const startPromise = service.start({ source: 'window', label: 'win-only' })
  await startSeen
  const accepted = await service.report({ id: recId, state: 'located', pid: 4242 })
  assert.equal(accepted, false, 'located report must be rejected for window source')
  await startPromise
})

test('hunt-portsvc B5: window stop() timeout (no-stop-ack) still emits stopped session event with saved:false', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b5-')
  const sessionEvents = []
  let service = null
  service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'start') {
        queueMicrotask(() => service.report({ id: msg.id, state: 'started', info: {} }))
      }
    },
    emitSessionEvent: ev => sessionEvents.push(ev),
    verify: async () => ({ by: 'bridge', ok: true }),
    stopAckMs: 30,
  })

  const started = await service.start({ source: 'window', label: 'stop-timeout' })
  assert.equal(started.code, 200)
  assert.equal(sessionEvents.length, 1)
  assert.equal(sessionEvents[0].state, 'started')

  const stopped = await service.stop()
  assert.equal(stopped.code, 504)
  assert.equal(stopped.body.status, 'no-stop-ack')
  assert.equal(sessionEvents.length, 2, 'must emit stopped session event when stop() times out after started')
  assert.equal(sessionEvents[1].state, 'stopped')
  assert.equal(sessionEvents[1].saved, false)
  assert.equal(sessionEvents[1].reason, 'no-stop-ack')
})

test('hunt-portsvc B6: window source clamps maxMs so huge finite values do not overflow 32-bit setTimeout and stop immediately', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b6-')
  const commands = []
  let service = null
  service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      commands.push(msg)
      if (msg.command === 'start') {
        queueMicrotask(() => service.report({ id: msg.id, state: 'started', info: {} }))
      }
    },
    verify: async () => ({ by: 'bridge', ok: true }),
  })

  const started = await service.start({ source: 'window', label: 'huge-maxms', maxMs: 3_000_000_000 })
  assert.equal(started.code, 200)

  await new Promise(resolve => setTimeout(resolve, 40))
  const autoStops = commands.filter(c => c.command === 'stop' && c.reason === 'bridge-max-length')
  assert.equal(autoStops.length, 0, 'huge maxMs must not overflow setTimeout and immediately send bridge-max-length stop')

  await service.closing({ capMs: 20 })
})
