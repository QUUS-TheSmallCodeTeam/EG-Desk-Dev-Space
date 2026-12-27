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
  proc.killed = []
  proc.kill = sig => { proc.killed.push(sig || 'SIGTERM'); return true }
  return proc
}

test('hunt-portsvc B1: closing() during async exists()/sidecar gap before spawn never leaves an orphaned recorder process', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b1-')
  let releaseExists = null
  let existsCalled = null
  const existsStarted = new Promise(resolve => { existsCalled = resolve })
  let spawnCount = 0
  let spawnedProc = null

  let service = null
  service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'locate') {
        queueMicrotask(() => service.report({ id: msg.id, state: 'located', pid: 4242 }))
      }
    },
    exists: () => {
      existsCalled()
      return new Promise(resolve => { releaseExists = resolve })
    },
    spawn: () => {
      spawnCount++
      spawnedProc = makeFakeProc()
      return spawnedProc
    },
    verify: async () => ({ by: 'bridge', ok: true }),
    startupMs: 500,
    quitMs: 100,
    intMs: 100,
  })

  const startPromise = service.start({ label: 'race-close' })
  await existsStarted

  // Bridge closes while startWindows is awaiting exists() (before spawn).
  await service.closing({ capMs: 200 })
  releaseExists(true)

  const started = await startPromise
  assert.equal(spawnCount, 0, 'recorder must not be spawned after closing() already failed the recording')
  assert.equal(spawnedProc, null, 'no orphaned recorder process may be created')
  assert.equal(started.body.recording.state, 'failed')
})

test('hunt-portsvc B2: synchronous spawn() failure marks the already-written sidecar as failed instead of leaving state starting', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b2-')
  let service = null
  service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'locate') {
        queueMicrotask(() => service.report({ id: msg.id, state: 'located', pid: 4242 }))
      }
    },
    exists: async () => true,
    spawn: () => { throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }) },
    verify: async () => ({ by: 'bridge', ok: true }),
  })

  const res = await service.start({ label: 'sync-spawn-fail' })
  assert.equal(res.code, 422)
  assert.equal(res.body.reason, 'capture-spawn-failed')

  const sidecarPath = path.join(dataDir, 'recordings', `${res.body.recording.id}.json`)
  const sidecar = JSON.parse(await fsp.readFile(sidecarPath, 'utf8'))
  assert.equal(sidecar.state, 'failed', 'sidecar must not remain in starting state after spawn throws')
  assert.equal(sidecar.error, 'capture-spawn-failed')
  assert.ok(typeof sidecar.endedAt === 'string' && sidecar.endedAt.length > 0, 'sidecar must record endedAt')
})

test('hunt-portsvc B3: async proc error without exit event resolves rec.exited so stop() does not hang for quitMs+intMs', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-b3-')
  let proc = null
  let procSpawned = null
  const spawnedReady = new Promise(resolve => { procSpawned = resolve })

  let service = null
  service = createScreenRecordingService({
    enabled: () => true,
    dataDir,
    broadcast(msg) {
      if (msg.command === 'locate') {
        queueMicrotask(() => service.report({ id: msg.id, state: 'located', pid: 4242 }))
      }
    },
    exists: async () => true,
    spawn: () => {
      proc = makeFakeProc()
      procSpawned()
      return proc
    },
    verify: async () => ({ by: 'bridge', ok: false, error: 'file-unreadable' }),
    startupMs: 5000,
    quitMs: 1500,
    intMs: 1500,
  })

  const startPromise = service.start({ label: 'async-spawn-error' })
  await spawnedReady

  // Stop while still starting, then emit async spawn 'error' without 'exit' (Node.js behavior on spawn failure).
  const t0 = Date.now()
  const stopPromise = service.stop()
  queueMicrotask(() => proc.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })))

  const [stopRes, startRes] = await Promise.all([stopPromise, startPromise])
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 800, `stop() must resolve promptly on proc error without waiting quitMs+intMs (took ${elapsed}ms)`)
  assert.equal(stopRes.code, 200)
  assert.equal(startRes.code, 200)
  assert.equal(stopRes.body.recording.state, 'failed')
})
