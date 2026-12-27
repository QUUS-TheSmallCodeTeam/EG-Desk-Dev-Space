import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createReportPeerIdentifier, createScreenRecordingService, verifyRecordingFiles } from './egdesk-screen-recording.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) })
  return dir
}

test('hunt-portsvc R5: createReportPeerIdentifier fails closed on whitespace-only and quoted-space/slash profile() values', async () => {
  const makeRun = argsText => async (bin, args) => {
    if (bin.endsWith('lsof') && args.includes('-Fpn')) return 'p4321\nn127.0.0.1:54321->127.0.0.1:39218\n'
    if (bin.endsWith('lsof') && args.includes('-Fn')) return 'p4321\nn/Applications/Firefox.app/Contents/MacOS/firefox\n'
    if (bin.endsWith('ps')) return argsText
    throw new Error(`unexpected command: ${bin}`)
  }

  for (const badProfile of ['   ', '\t ', '"   "', '"/ "', '\'"/"\'', '///   ///']) {
    const identify = createReportPeerIdentifier({
      run: makeRun('/Applications/Firefox.app/Contents/MacOS/firefox     /  --profile /tmp/evil'),
      ownPid: 9999,
      profile: () => badProfile,
      readPidStart: null,
    })
    const res = await identify({ socket: { remotePort: 54321, localPort: 39218 } })
    assert.equal(res.ok, false, `degenerate profile ${JSON.stringify(badProfile)} must fail closed`)
    assert.equal(res.reason, 'reporter-not-firefox')
  }

  // Positive control: unset ('') still allows any Firefox; valid padded profile matches.
  const unsetId = createReportPeerIdentifier({
    run: makeRun('/Applications/Firefox.app/Contents/MacOS/firefox --profile /tmp/any'),
    ownPid: 9999,
    profile: () => '',
    readPidStart: null,
  })
  assert.equal((await unsetId({ socket: { remotePort: 54321, localPort: 39218 } })).ok, true)

  const validId = createReportPeerIdentifier({
    run: makeRun('/Applications/Firefox.app/Contents/MacOS/firefox --profile /tmp/good-profile'),
    ownPid: 9999,
    profile: () => ' /tmp/good-profile/ ',
    readPidStart: null,
  })
  assert.equal((await validId({ socket: { remotePort: 54321, localPort: 39218 } })).ok, true)
})

test('hunt-portsvc R6: live recorder proc emitting error without exit is still killed with SIGKILL instead of left alive', async t => {
  const dataDir = await makeTempDir(t, 'egd-rec-r6-')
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
    exists: async () => true,
    spawn: () => {
      proc = new EventEmitter()
      proc.stdin = new PassThrough()
      proc.stdout = new PassThrough()
      proc.stderr = new PassThrough()
      proc.exitCode = null
      proc.signalCode = null
      proc.killedSignals = []
      proc.kill = sig => { proc.killedSignals.push(sig || 'SIGTERM'); return true }
      queueMicrotask(() => proc.stdout.write(JSON.stringify({ event: 'started', fps: 5, scale: 1, windowIds: [1] }) + '\n'))
      return proc
    },
    verify: async () => ({ by: 'bridge', ok: false, error: 'file-unreadable' }),
    quitMs: 500,
    intMs: 500,
  })

  const started = await service.start({ label: 'live-proc-error' })
  assert.equal(started.code, 200)

  // Emit error on a still-alive proc (exitCode === null, signalCode === null).
  proc.emit('error', new Error('unexpected process error'))
  await service.drain({ capMs: 500 })

  assert.ok(proc.killedSignals.includes('SIGKILL'), `alive proc emitting error must be SIGKILLed (got ${JSON.stringify(proc.killedSignals)})`)
  assert.equal(service.snapshot().status, 'idle')
  assert.equal(service.snapshot().last?.state, 'failed')
})

test('hunt-portsvc R7: verifyRecordingFiles refuses symlinked sidecar, media file, and segment files inside dir', async t => {
  const parentDir = await makeTempDir(t, 'egd-rec-r7-')
  const childDir = path.join(parentDir, 'recordings')
  await fsp.mkdir(childDir, { recursive: true })

  const secretPayload = Buffer.from('secret-outside-media')
  const outsideMedia = path.join(parentDir, 'secret.webm')
  const outsideSidecar = path.join(parentDir, 'secret.json')
  await fsp.writeFile(outsideMedia, secretPayload)
  await fsp.writeFile(outsideSidecar, JSON.stringify({
    schema: 'egdesk-screen-recording/1',
    id: 'rec-20261220120000-abcdef',
    file: 'rec-20261220120000-abcdef.webm',
    totalBytes: secretPayload.length,
    segments: [{ offset: 0, bytes: secretPayload.length, sha256: sha256(secretPayload) }],
  }))

  // 1) Symlinked sidecar pointing outside dir
  await fsp.symlink(outsideSidecar, path.join(childDir, 'rec-20261220120000-abcdef.json'))
  const symSidecarRes = await verifyRecordingFiles({ dir: childDir, id: 'rec-20261220120000-abcdef', ffprobe: '/nonexistent/ffprobe' })
  assert.equal(symSidecarRes.ok, false)
  assert.equal(symSidecarRes.error, 'sidecar-unreadable', 'symlinked sidecar must fail as sidecar-unreadable without following link')

  // 2) Regular sidecar pointing to symlinked media file
  await fsp.symlink(outsideMedia, path.join(childDir, 'rec-20261220120001-abcdef.webm'))
  await fsp.writeFile(path.join(childDir, 'rec-20261220120001-abcdef.json'), JSON.stringify({
    schema: 'egdesk-screen-recording/1',
    id: 'rec-20261220120001-abcdef',
    file: 'rec-20261220120001-abcdef.webm',
    totalBytes: secretPayload.length,
    segments: [{ offset: 0, bytes: secretPayload.length, sha256: sha256(secretPayload) }],
  }))
  const symMediaRes = await verifyRecordingFiles({ dir: childDir, id: 'rec-20261220120001-abcdef', ffprobe: '/nonexistent/ffprobe' })
  assert.equal(symMediaRes.ok, false)
  assert.equal(symMediaRes.error, 'file-unreadable', 'symlinked media file must fail as file-unreadable')

  // 3) Regular segment sidecar pointing to symlinked MP4 segment
  await fsp.symlink(outsideMedia, path.join(childDir, 'rec-20261220120002-abcdef.mp4'))
  await fsp.writeFile(path.join(childDir, 'rec-20261220120002-abcdef.json'), JSON.stringify({
    schema: 'egdesk-screen-recording/1',
    id: 'rec-20261220120002-abcdef',
    segments: [{ index: 1, file: 'rec-20261220120002-abcdef.mp4', ok: true, sha256: sha256(secretPayload) }],
  }))
  const symSegRes = await verifyRecordingFiles({ dir: childDir, id: 'rec-20261220120002-abcdef', ffprobe: '/nonexistent/ffprobe' })
  assert.equal(symSegRes.ok, false)
  assert.equal(symSegRes.segmentFiles[0].missing, true, 'symlinked segment file must be treated as missing')
})
