// Lane W8CLOSE (임시 이름: egdesk-recording-w8close.test.mjs and local helpers):
// Regression coverage for H0CWIN F4 (3ec41da5) leftover timeline closing on bridge restart:
//   - negative control with timeline flag off (sidecar failed, timeline untouched) and recording flag off
//   - SIGKILL during default-path recording (fake recorder) leaves 1 recording.start line; 1st restart appends 1 recording.stop line
//   - 2nd restart keeps file byte-identical (still 1 recording.stop line)
//   - live recording held by another bridge process is untouched
//   - already-closed timeline is untouched (byte-identical)
//   - timeline-off restart followed by timeline-on restart still closes once
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENV_BOTH_ON = { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }
const ENV_REC_ONLY = { EGDESK_SCREEN_RECORDING: 'on' }
const REC_ID_CLOSED = 'rec-20261215010001-aa11bb'
const REC_ID_LIVE = 'rec-20261215010002-cc22dd'
const T0 = 1797299494930

const getDeadPid = () => spawnSync(process.execPath, ['-e', '']).pid

function makeTempDataDir(t, prefix = 'egd-w8close-') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const dir = path.join(dataDir, 'recordings')
  fs.mkdirSync(dir, { recursive: true })
  return { dataDir, dir }
}

function fileStamp(filePath) {
  const st = fs.statSync(filePath)
  return { bytes: fs.readFileSync(filePath), mtimeMs: st.mtimeMs, size: st.size }
}

function assertFileUntouched(filePath, before, label) {
  const after = fileStamp(filePath)
  assert.ok(after.bytes.equals(before.bytes), `${label}: bytes unchanged`)
  assert.equal(after.mtimeMs, before.mtimeMs, `${label}: mtime unchanged`)
}

function readTimelineEntries(filePath) {
  return fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

function startBridgeServices(dataDir, { recording = true, timeline = true } = {}) {
  const env = recording ? (timeline ? ENV_BOTH_ON : ENV_REC_ONLY) : {}
  const screen = createScreenRecordingService({ enabled: () => recording, broadcast() {}, dataDir })
  const tl = createRecordingTimelineService({ env, recordingsDir: screen.snapshot().dir, reorderWindowMs: 0 })
  return { screen, tl }
}

const childBridgeScript = dataDir => `
import { EventEmitter } from 'node:events'
import { createScreenRecordingService } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'egdesk-screen-recording.mjs')).href)}
import { createRecordingTimelineService } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'egdesk-recording-timeline.mjs')).href)}
const dataDir = ${JSON.stringify(dataDir)}
let screen = null
let tl = null
const broadcast = event => {
  if (event?.type === 'recording') { void tl?.onRecordingEvent(event); return }
  if (event?.command === 'locate') queueMicrotask(() => screen.report({ id: event.id, state: 'located', geometry: {}, pid: 4242 }))
}
const fakeSpawn = () => {
  const proc = new EventEmitter()
  Object.assign(proc, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
  proc.stdin = { write() {}, on() {} }
  proc.kill = () => {}
  setTimeout(() => proc.stdout.emit('data', '{"event":"started","windowIds":[11],"video":{"width":10,"height":10},"fps":5,"scale":1}\\n'), 5)
  return proc
}
screen = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: broadcast, dataDir, spawn: fakeSpawn, exists: async () => true, recorderPath: '/nonexistent/fake-recorder', startupMs: 3000 })
tl = createRecordingTimelineService({ env: { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }, recordingsDir: screen.snapshot().dir, reorderWindowMs: 0 })
const res = await screen.start({})
if (res.code !== 200) { console.log('FAIL ' + JSON.stringify(res.body)); process.exit(1) }
await new Promise(resolve => setTimeout(resolve, 150))
console.log('READY ' + res.body.recording.id)
setInterval(() => {}, 1000)
`

async function runKilledDefaultRecording(t) {
  const { dataDir, dir } = makeTempDataDir(t)
  const child = spawn(process.execPath, ['--input-type=module', '-e', childBridgeScript(dataDir)], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const id = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child bridge not ready: ${stdout} ${stderr}`)), 15000)
    child.stdout.on('data', chunk => {
      stdout += chunk
      const match = /READY (\S+)/.exec(stdout)
      if (match) { clearTimeout(timer); resolve(match[1]) }
      else if (/FAIL/.test(stdout)) { clearTimeout(timer); reject(new Error(stdout)) }
    })
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`child exited ${code}: ${stdout} ${stderr}`)) })
  })
  child.removeAllListeners('exit')
  child.kill('SIGKILL')
  await once(child, 'exit')
  return { dataDir, dir, id, killedPid: child.pid }
}

test('W8CLOSE: SIGKILL leaves recording.start only; 1st restart closes once, 2nd restart keeps file byte-identical', async t => {
  const { dataDir, dir, id, killedPid } = await runKilledDefaultRecording(t)
  const tlPath = path.join(dir, `${id}.timeline.jsonl`)
  const sidecarPath = path.join(dir, `${id}.json`)

  // Pre-restart: exact W8 condition (1 line recording.start, sidecar still recording)
  const preEntries = readTimelineEntries(tlPath)
  assert.equal(preEntries.length, 1)
  assert.equal(preEntries[0].kind, 'recording.start')
  const preSidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
  assert.equal(preSidecar.state, 'recording')
  assert.equal(preSidecar.runtime.bridgePid, killedPid)

  // 1st restart with flags on: sidecar becomes failed, timeline gets 1 recording.stop line
  startBridgeServices(dataDir, { recording: true, timeline: true })
  const after1Entries = readTimelineEntries(tlPath)
  assert.equal(after1Entries.length, 2)
  assert.equal(after1Entries[1].kind, 'recording.stop')
  assert.equal(after1Entries[1].source, 'desk')
  assert.equal(after1Entries[1].cardId, null)
  assert.deepEqual(after1Entries[1].data, { recordingId: id, reason: 'bridge-closing', lines: 2 })
  assert.equal(after1Entries[1].wallMs, preEntries[0].wallMs)
  assert.equal(after1Entries[1].tMs, 0)
  const sidecarAfter1 = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
  assert.equal(sidecarAfter1.state, 'failed')
  assert.equal(sidecarAfter1.stopReason, 'bridge-closing')
  assert.equal(sidecarAfter1.error, 'bridge-closing')
  const stampAfter1 = fileStamp(tlPath)
  const sidecarStampAfter1 = fileStamp(sidecarPath)

  // 2nd restart: timeline and sidecar stay byte-identical (still 1 recording.stop line)
  startBridgeServices(dataDir, { recording: true, timeline: true })
  assertFileUntouched(tlPath, stampAfter1, 'timeline on 2nd restart')
  assertFileUntouched(sidecarPath, sidecarStampAfter1, 'sidecar on 2nd restart')
  const after2Entries = readTimelineEntries(tlPath)
  assert.equal(after2Entries.filter(e => e.kind === 'recording.stop').length, 1)
})

test('W8CLOSE: negative control (flags off) leaves timeline untouched; subsequent timeline-on restart closes it once', async t => {
  const { dataDir, dir, id } = await runKilledDefaultRecording(t)
  const tlPath = path.join(dir, `${id}.timeline.jsonl`)
  const sidecarPath = path.join(dir, `${id}.json`)
  const tlBefore = fileStamp(tlPath)
  const sidecarBefore = fileStamp(sidecarPath)

  // Both flags off: nothing changes
  startBridgeServices(dataDir, { recording: false, timeline: false })
  assertFileUntouched(tlPath, tlBefore, 'recording off: timeline')
  assertFileUntouched(sidecarPath, sidecarBefore, 'recording off: sidecar')

  // Recording on, timeline off: sidecar becomes failed, timeline stays 1 line untouched
  startBridgeServices(dataDir, { recording: true, timeline: false })
  assertFileUntouched(tlPath, tlBefore, 'timeline off: timeline')
  assert.equal(JSON.parse(fs.readFileSync(sidecarPath, 'utf8')).state, 'failed')

  // Subsequent restart with timeline on: closes leftover timeline once
  startBridgeServices(dataDir, { recording: true, timeline: true })
  const entries = readTimelineEntries(tlPath)
  assert.equal(entries.length, 2)
  assert.equal(entries[1].kind, 'recording.stop')
  assert.deepEqual(entries[1].data, { recordingId: id, reason: 'bridge-closing', lines: 2 })
  const stampClosed = fileStamp(tlPath)

  // Another restart stays byte-identical
  startBridgeServices(dataDir, { recording: true, timeline: true })
  assertFileUntouched(tlPath, stampClosed, 'timeline on follow-up restart')
})

test('W8CLOSE: live recording and already-closed timeline stay byte-identical on restart', async t => {
  const { dataDir, dir } = makeTempDataDir(t)
  const liveBridge = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => { if (liveBridge.exitCode === null && liveBridge.signalCode === null) liveBridge.kill('SIGKILL') })

  const liveTl = path.join(dir, `${REC_ID_LIVE}.timeline.jsonl`)
  const liveSidecar = path.join(dir, `${REC_ID_LIVE}.json`)
  fs.writeFileSync(liveTl, `${JSON.stringify({ tMs: 0, wallMs: T0, source: 'desk', cardId: null, kind: 'recording.start', data: { recordingId: REC_ID_LIVE, startedAtMs: T0 } })}\n`)
  fs.writeFileSync(liveSidecar, JSON.stringify({ schema: 'egdesk-screen-recording/1', id: REC_ID_LIVE, state: 'recording', runtime: { app: 'EG-Desk', bridgePid: liveBridge.pid, firefoxPid: 4242 } }, null, 1))

  const closedTl = path.join(dir, `${REC_ID_CLOSED}.timeline.jsonl`)
  const closedSidecar = path.join(dir, `${REC_ID_CLOSED}.json`)
  fs.writeFileSync(closedTl, [
    JSON.stringify({ tMs: 0, wallMs: T0, source: 'desk', cardId: null, kind: 'recording.start', data: { recordingId: REC_ID_CLOSED, startedAtMs: T0 } }),
    JSON.stringify({ tMs: 500, wallMs: T0 + 500, source: 'desk', cardId: null, kind: 'recording.stop', data: { recordingId: REC_ID_CLOSED, reason: 'stopped', lines: 2 } }),
  ].join('\n') + '\n')
  fs.writeFileSync(closedSidecar, JSON.stringify({ schema: 'egdesk-screen-recording/1', id: REC_ID_CLOSED, state: 'finished', stopReason: 'requested', runtime: { app: 'EG-Desk', bridgePid: getDeadPid(), firefoxPid: 4242 } }, null, 1))

  const before = [liveTl, liveSidecar, closedTl, closedSidecar].map(f => [f, fileStamp(f)])

  startBridgeServices(dataDir, { recording: true, timeline: true })
  startBridgeServices(dataDir, { recording: true, timeline: true })

  for (const [f, b] of before) assertFileUntouched(f, b, path.basename(f))
})
