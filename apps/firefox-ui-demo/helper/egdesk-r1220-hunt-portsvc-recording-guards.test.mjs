import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createReportPeerIdentifier, isPidAlive, verifyRecordingFiles } from './egdesk-screen-recording.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) })
  return dir
}

test('hunt-portsvc B7: verifyRecordingFiles rejects traversal and non-plain recording ids before reading outside dir', async t => {
  const parentDir = await makeTempDir(t, 'egd-rec-b7-')
  const childDir = path.join(parentDir, 'recordings')
  await fsp.mkdir(childDir, { recursive: true })

  // Place a valid-looking sidecar + media file outside childDir.
  const payload = Buffer.from('outside-recording-bytes')
  await fsp.writeFile(path.join(parentDir, 'outside.webm'), payload)
  await fsp.writeFile(path.join(parentDir, 'outside.json'), JSON.stringify({
    schema: 'egdesk-screen-recording/1',
    id: 'outside',
    file: 'outside.webm',
    totalBytes: payload.length,
    segments: [{ offset: 0, bytes: payload.length, sha256: sha256(payload) }],
  }))

  let readAttempts = 0
  const spyRead = (...args) => { readAttempts++; return fsp.readFile(...args) }

  for (const badId of ['../outside', 'sub/outside', '..\\outside', '', '.', '..', 'rec\0bad', null, 123]) {
    const res = await verifyRecordingFiles({ dir: childDir, id: badId, ffprobe: '/nonexistent/ffprobe', readFile: spyRead })
    assert.equal(res.ok, false, `badId ${JSON.stringify(badId)} must fail`)
    assert.equal(res.error, 'sidecar-unreadable')
  }
  assert.equal(readAttempts, 0, 'verifyRecordingFiles must not attempt to read disk for invalid ids')
})

test('hunt-portsvc B8: isPidAlive returns false for non-positive, non-integer, NaN, and non-numeric pids', () => {
  assert.equal(isPidAlive(process.pid), true, 'current process pid is alive')
  for (const badPid of [0, -1, -process.pid, NaN, Infinity, -Infinity, 1.5, null, undefined, '', 'abc', '0']) {
    assert.equal(isPidAlive(badPid), false, `isPidAlive(${String(badPid)}) must be false`)
  }
})

test('hunt-portsvc B9: createReportPeerIdentifier fails closed when profile() throws or normalizes to empty', async () => {
  const makeRun = argsText => async (bin, args) => {
    if (bin.endsWith('lsof') && args.includes('-Fpn')) return 'p4321\nn127.0.0.1:54321->127.0.0.1:39218\n'
    if (bin.endsWith('lsof') && args.includes('-Fn')) return 'p4321\nn/Applications/Firefox.app/Contents/MacOS/firefox\n'
    if (bin.endsWith('ps')) return argsText
    throw new Error(`unexpected command: ${bin}`)
  }
  const req = { socket: { remotePort: 54321, localPort: 39218 } }

  const throwingId = createReportPeerIdentifier({
    run: makeRun('/Applications/Firefox.app/Contents/MacOS/firefox --profile /tmp/other'),
    ownPid: 9999,
    profile: () => { throw new Error('profile lookup failed') },
    readPidStart: null,
  })
  const throwingRes = await throwingId(req)
  assert.equal(throwingRes.ok, false, 'throwing profile() must fail closed')
  assert.equal(throwingRes.reason, 'reporter-not-firefox')

  for (const degenerateProfile of ['/', '///', '""', "''"]) {
    const degenerateId = createReportPeerIdentifier({
      run: makeRun('/Applications/Firefox.app/Contents/MacOS/firefox  --profile /tmp/other'),
      ownPid: 9999,
      profile: () => degenerateProfile,
      readPidStart: null,
    })
    const res = await degenerateId({ socket: { remotePort: 54321, localPort: 39218 } })
    assert.equal(res.ok, false, `degenerate profile ${JSON.stringify(degenerateProfile)} must fail closed`)
    assert.equal(res.reason, 'reporter-not-firefox')
  }
})
