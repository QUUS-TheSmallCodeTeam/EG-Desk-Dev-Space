// H0CWIN F4 (임시 이름: this test file and its helpers): a bridge killed with SIGKILL while recording leaves its step log
// (<dataDir>/recordings/<id>.timeline.jsonl) at recording.start and its sidecar at 'recording'. The next bridge closes such leftovers
// when its services are made. Only the existing constructors are used for the main flows, so the same file run against the code
// before the fix fails (negative check).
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
const ON = { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }
const ID = 'rec-20261214205746-2217a7'
const ID2 = 'rec-20261214205530-c063ab'
const ID3 = 'rec-20261214210001-0a0b0c'
const T0 = 1797281866543

// A pid no process has now: the child has exited and was reaped.
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid

function dataDirFor(t, prefix = 'egd-f4-') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const dir = path.join(dataDir, 'recordings')
  fs.mkdirSync(dir, { recursive: true })
  return { dataDir, dir }
}

const startLine = (id, t0 = T0) => `${JSON.stringify({ tMs: 0, wallMs: t0, source: 'desk', cardId: null, kind: 'recording.start', data: { recordingId: id, startedAtMs: t0, userInitiated: true } })}\n`
const eventLine = (wallMs, t0 = T0) => `${JSON.stringify({ tMs: wallMs - t0, wallMs, source: 'terminal', cardId: 'card-1', kind: 'terminal.output', data: { sessionId: 's1', bytes: 3, lines: 1 } })}\n`
const stopLine = (id, wallMs, lines, t0 = T0) => `${JSON.stringify({ tMs: wallMs - t0, wallMs, source: 'desk', cardId: null, kind: 'recording.stop', data: { recordingId: id, reason: 'stopped', lines } })}\n`
const sidecarText = (id, state, bridgePid, extra = {}) => JSON.stringify({ schema: 'egdesk-screen-recording/1', id, label: '', source: 'egdesk-windows-screencapturekit',
  runtime: { app: 'EG-Desk', bridgePid, firefoxPid: 4242 }, startedAt: '2026-12-14T20:57:46.543Z', endedAt: null, stopReason: null, file: `${id}.mp4`,
  state, error: null, verification: null, ...extra }, null, 1)

const read = file => fs.readFileSync(file)
const stamp = file => { const st = fs.statSync(file); return { bytes: read(file), mtimeMs: st.mtimeMs, size: st.size } }
const assertSame = (file, before, msg) => {
  const after = stamp(file)
  assert.ok(after.bytes.equals(before.bytes), `${msg}: bytes unchanged`)
  assert.equal(after.mtimeMs, before.mtimeMs, `${msg}: not written`)
}
const lastLine = file => { const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); return lines.at(-1) }

// The next bridge start: both services made the way codex-bridge-server.mjs makes them.
function nextBridge(dataDir, { recording = true, timeline = true } = {}) {
  const screen = createScreenRecordingService({ enabled: () => recording, broadcast() {}, dataDir })
  const tl = createRecordingTimelineService({ env: recording && timeline ? ON : {}, recordingsDir: screen.snapshot().dir, reorderWindowMs: 0 })
  return { screen, tl }
}

test('F4: the next bridge closes a step log a killed bridge left open, with the same stop line a closing bridge writes; the sidecar becomes failed; media files untouched', async t => {
  const { dataDir, dir } = dataDirFor(t)
  const tlFile = path.join(dir, `${ID}.timeline.jsonl`)
  const original = startLine(ID) + eventLine(T0 + 1200) + eventLine(T0 + 2500)
  fs.writeFileSync(tlFile, original)
  fs.writeFileSync(path.join(dir, `${ID}.json`), sidecarText(ID, 'recording', deadPid()))
  fs.writeFileSync(path.join(dir, `${ID}.mp4`), Buffer.from('mp4-part-one'))
  fs.writeFileSync(path.join(dir, `${ID}.s2.mp4`), Buffer.from('mp4-part-two'))
  const media = [`${ID}.mp4`, `${ID}.s2.mp4`].map(name => [name, stamp(path.join(dir, name))])

  nextBridge(dataDir)

  const text = fs.readFileSync(tlFile, 'utf8')
  assert.ok(text.startsWith(original), 'existing lines are kept byte for byte (append only)')
  const lines = text.split('\n').filter(Boolean)
  assert.equal(lines.length, 4)
  const stop = JSON.parse(lines[3])
  assert.deepEqual(stop, { tMs: 2500, wallMs: T0 + 2500, source: 'desk', cardId: null, kind: 'recording.stop', data: { recordingId: ID, reason: 'bridge-closing', lines: 4 } })

  // Same fields and order as the stop line a closing bridge writes (closeSession via closing()).
  const live = dataDirFor(t, 'egd-f4-live-')
  const svc = createRecordingTimelineService({ env: ON, reorderWindowMs: 0 })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: ID2, startedAtMs: T0, dir: live.dir })
  await svc.closing()
  const liveStop = JSON.parse(lastLine(path.join(live.dir, `${ID2}.timeline.jsonl`)))
  assert.deepEqual(Object.keys(stop), Object.keys(liveStop))
  assert.deepEqual(Object.keys(stop.data), Object.keys(liveStop.data))
  assert.equal(stop.data.reason, liveStop.data.reason, 'reason is the existing bridge-closing value')

  const side = JSON.parse(fs.readFileSync(path.join(dir, `${ID}.json`), 'utf8'))
  const was = JSON.parse(sidecarText(ID, 'recording', side.runtime.bridgePid))
  assert.deepEqual(side, { ...was, state: 'failed', stopReason: 'bridge-closing', error: 'bridge-closing' })
  for (const [name, before] of media) assertSame(path.join(dir, name), before, name)
})

test('F4: window path leftover (only recording.start, the window\'s sidecar at recording) is closed; the .webm is untouched', t => {
  const { dataDir, dir } = dataDirFor(t)
  const tlFile = path.join(dir, `${ID2}.timeline.jsonl`)
  fs.writeFileSync(tlFile, startLine(ID2))
  fs.writeFileSync(path.join(dir, `${ID2}.json`), JSON.stringify({ schema: 'egdesk-screen-recording/1', id: ID2, label: '', state: 'recording', owner: { kind: 'bridge-http' },
    runtime: { bridgePid: deadPid() }, node: { kind: 'egdesk-window', surface: 'desk' }, startedAt: '2026-12-14T20:55:31.067Z', endedAt: null, stopReason: null, file: `${ID2}.webm`, error: null, verification: null }))
  fs.writeFileSync(path.join(dir, `${ID2}.webm`), Buffer.from('webm-bytes'))
  const webm = stamp(path.join(dir, `${ID2}.webm`))

  nextBridge(dataDir)

  const lines = fs.readFileSync(tlFile, 'utf8').split('\n').filter(Boolean)
  assert.equal(lines.length, 2)
  assert.deepEqual(JSON.parse(lines[1]), { tMs: 0, wallMs: T0, source: 'desk', cardId: null, kind: 'recording.stop', data: { recordingId: ID2, reason: 'bridge-closing', lines: 2 } })
  const side = JSON.parse(fs.readFileSync(path.join(dir, `${ID2}.json`), 'utf8'))
  assert.equal(side.state, 'failed'); assert.equal(side.stopReason, 'bridge-closing'); assert.equal(side.error, 'bridge-closing'); assert.equal(side.endedAt, null)
  assert.equal(side.node.kind, 'egdesk-window')
  assertSame(path.join(dir, `${ID2}.webm`), webm, 'webm')
})

test('F4: an already closed step log and a finished sidecar stay byte-identical (not even rewritten)', t => {
  const { dataDir, dir } = dataDirFor(t)
  const tlFile = path.join(dir, `${ID}.timeline.jsonl`)
  fs.writeFileSync(tlFile, startLine(ID) + eventLine(T0 + 10) + stopLine(ID, T0 + 20, 3))
  fs.writeFileSync(path.join(dir, `${ID}.json`), sidecarText(ID, 'finished', deadPid(), { stopReason: 'requested', endedAt: '2026-12-14T20:58:00.000Z' }))
  // a failed sidecar stays as it is too
  fs.writeFileSync(path.join(dir, `${ID2}.json`), sidecarText(ID2, 'failed', deadPid(), { error: 'recorder-killed' }))
  const before = [tlFile, path.join(dir, `${ID}.json`), path.join(dir, `${ID2}.json`)].map(f => [f, stamp(f)])

  nextBridge(dataDir)

  for (const [f, b] of before) assertSame(f, b, path.basename(f))
})

test('F4: a recording whose bridge is still alive is not touched; once that bridge is gone the next start closes it', async t => {
  const { dataDir, dir } = dataDirFor(t)
  // another live bridge process (own child, killed below through its handle)
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => { if (other.exitCode === null && other.signalCode === null) other.kill('SIGKILL') })
  const tlFile = path.join(dir, `${ID}.timeline.jsonl`)
  const sideFile = path.join(dir, `${ID}.json`)
  fs.writeFileSync(tlFile, startLine(ID) + eventLine(T0 + 300))
  fs.writeFileSync(sideFile, sidecarText(ID, 'recording', other.pid))
  // the parent of this test process is alive too
  fs.writeFileSync(path.join(dir, `${ID3}.timeline.jsonl`), startLine(ID3))
  fs.writeFileSync(path.join(dir, `${ID3}.json`), sidecarText(ID3, 'starting', process.ppid))
  const before = [tlFile, sideFile, path.join(dir, `${ID3}.timeline.jsonl`), path.join(dir, `${ID3}.json`)].map(f => [f, stamp(f)])

  const first = nextBridge(dataDir)
  for (const [f, b] of before) assertSame(f, b, `live ${path.basename(f)}`)

  // a recording the new bridge itself starts after it was made is not closed by anything
  await first.tl.onRecordingEvent({ type: 'recording', state: 'started', id: ID2, startedAtMs: T0, dir })
  assert.equal(first.tl.status().active, true)

  other.kill('SIGKILL')
  await once(other, 'exit')
  nextBridge(dataDir)
  assert.equal(JSON.parse(lastLine(tlFile)).kind, 'recording.stop')
  assert.equal(JSON.parse(fs.readFileSync(sideFile, 'utf8')).state, 'failed')
  for (const [f, b] of before.slice(2)) assertSame(f, b, `still live ${path.basename(f)}`)
  assert.equal(first.tl.status().active, true, 'the first service\'s own session is still open')
  await first.tl.closing()
})

test('F4: broken lines and empty files are safe', t => {
  const { dataDir, dir } = dataDirFor(t)
  const ids = { partialLast: 'rec-20261214000001-000001', empty: 'rec-20261214000002-000002', partialFirst: 'rec-20261214000003-000003',
    badSidecar: 'rec-20261214000004-000004', notStart: 'rec-20261214000005-000005', otherId: 'rec-20261214000006-000006', brokenMiddle: 'rec-20261214000007-000007' }
  const dead = deadPid()
  const tl = id => path.join(dir, `${id}.timeline.jsonl`)
  const partial = startLine(ids.partialLast) + eventLine(T0 + 700) + '{"tMs":900,"wallMs":17972818'
  fs.writeFileSync(tl(ids.partialLast), partial)
  fs.writeFileSync(tl(ids.empty), '')
  fs.writeFileSync(tl(ids.partialFirst), '{"tMs":0,"wallMs":1797281866543,"source":"desk","cardId":null,"kind":"recording.st')
  fs.writeFileSync(tl(ids.badSidecar), startLine(ids.badSidecar))
  fs.writeFileSync(tl(ids.notStart), eventLine(T0 + 5) + startLine(ids.notStart))
  fs.writeFileSync(tl(ids.otherId), startLine(ID))
  fs.writeFileSync(tl(ids.brokenMiddle), startLine(ids.brokenMiddle) + 'not json at all\n' + eventLine(T0 + 40))
  for (const [key, id] of Object.entries(ids)) fs.writeFileSync(path.join(dir, `${id}.json`), key === 'badSidecar' ? '{"schema":"egdesk-screen-recording/1","id":' : sidecarText(id, 'recording', dead))
  const untouched = [tl(ids.empty), tl(ids.partialFirst), tl(ids.badSidecar), path.join(dir, `${ids.badSidecar}.json`), tl(ids.notStart), tl(ids.otherId)].map(f => [f, stamp(f)])

  assert.doesNotThrow(() => nextBridge(dataDir))

  const text = fs.readFileSync(tl(ids.partialLast), 'utf8')
  assert.ok(text.startsWith(partial + '\n'), 'the cut line is kept and ended; the stop line goes on its own line')
  const lines = text.split('\n').filter(Boolean)
  assert.equal(lines.length, 4)
  assert.deepEqual(JSON.parse(lines[3]).data, { recordingId: ids.partialLast, reason: 'bridge-closing', lines: 4 })
  assert.equal(JSON.parse(lines[3]).wallMs, T0 + 700, 'the last readable time, not a guess')
  const middle = fs.readFileSync(tl(ids.brokenMiddle), 'utf8').split('\n').filter(Boolean)
  assert.equal(middle.length, 4); assert.equal(JSON.parse(middle[3]).kind, 'recording.stop'); assert.equal(JSON.parse(middle[3]).tMs, 40)
  for (const [f, b] of untouched) assertSame(f, b, path.basename(f))
  assert.equal(fs.statSync(tl(ids.empty)).size, 0)
})

test('F4: long step logs: a closed one (tail only) stays byte-identical, an open one gets the right line count', t => {
  const { dataDir, dir } = dataDirFor(t)
  const dead = deadPid()
  const many = n => Array.from({ length: n }, (_, i) => eventLine(T0 + 10 + i)).join('')
  const closedFile = path.join(dir, `${ID}.timeline.jsonl`), openFile = path.join(dir, `${ID2}.timeline.jsonl`)
  fs.writeFileSync(closedFile, startLine(ID) + many(1500) + stopLine(ID, T0 + 2000, 1502))
  fs.writeFileSync(path.join(dir, `${ID}.json`), sidecarText(ID, 'finished', dead))
  const openText = startLine(ID2) + many(1500)
  fs.writeFileSync(openFile, openText)
  fs.writeFileSync(path.join(dir, `${ID2}.json`), sidecarText(ID2, 'recording', dead))
  assert.ok(fs.statSync(openFile).size > 128 * 1024, 'larger than the tail window')
  const closedBefore = stamp(closedFile)

  nextBridge(dataDir)

  assertSame(closedFile, closedBefore, 'closed long log')
  const text = fs.readFileSync(openFile, 'utf8')
  assert.ok(text.startsWith(openText))
  const stop = JSON.parse(lastLine(openFile))
  assert.deepEqual(stop, { tMs: 10 + 1499, wallMs: T0 + 10 + 1499, source: 'desk', cardId: null, kind: 'recording.stop', data: { recordingId: ID2, reason: 'bridge-closing', lines: 1502 } })
})

test('F4: other formats, other names and files outside the data folder are never touched', t => {
  const { dataDir, dir } = dataDirFor(t)
  const outside = dataDirFor(t, 'egd-f4-outside-')
  const dead = deadPid()
  const outTl = path.join(outside.dir, 'outside.timeline.jsonl')
  const outSide = path.join(outside.dir, 'outside.json')
  fs.writeFileSync(outTl, startLine(ID))
  fs.writeFileSync(outSide, sidecarText(ID2, 'recording', dead))
  fs.symlinkSync(outTl, path.join(dir, `${ID}.timeline.jsonl`))   // a symlinked step log
  fs.writeFileSync(path.join(dir, `${ID}.json`), sidecarText(ID, 'recording', dead))
  fs.symlinkSync(outSide, path.join(dir, `${ID2}.json`))          // a symlinked sidecar
  fs.writeFileSync(path.join(dir, `${ID2}.timeline.jsonl`), startLine(ID2))
  fs.writeFileSync(path.join(dir, 'notes.timeline.jsonl'), startLine('notes'))
  fs.writeFileSync(path.join(dir, 'notes.json'), sidecarText('notes', 'recording', dead))
  fs.writeFileSync(path.join(dir, `${ID3}.camera.json`), sidecarText(`${ID3}.camera`, 'recording', dead))
  fs.writeFileSync(path.join(dir, `${ID3}.json`), sidecarText(ID3, 'recording', dead, { schema: 'something-else/1' }))
  fs.writeFileSync(path.join(dir, `${ID3}.timeline.jsonl`), startLine(ID3))
  const noSidecar = 'rec-20261214000009-000009'
  fs.writeFileSync(path.join(dir, `${noSidecar}.timeline.jsonl`), startLine(noSidecar))
  const hardId = 'rec-20261214000010-000010'   // a leftover whose step log is hard-linked from outside the data folder
  fs.writeFileSync(path.join(dir, `${hardId}.timeline.jsonl`), startLine(hardId))
  fs.linkSync(path.join(dir, `${hardId}.timeline.jsonl`), path.join(outside.dir, 'hardlink.timeline.jsonl'))
  fs.writeFileSync(path.join(dir, `${hardId}.json`), sidecarText(hardId, 'finished', dead))
  const files = [outTl, outSide, path.join(dir, `${ID2}.timeline.jsonl`), path.join(dir, 'notes.timeline.jsonl'), path.join(dir, 'notes.json'),
    path.join(dir, `${ID3}.camera.json`), path.join(dir, `${ID3}.json`), path.join(dir, `${ID3}.timeline.jsonl`), path.join(dir, `${noSidecar}.timeline.jsonl`),
    path.join(dir, `${hardId}.timeline.jsonl`), path.join(outside.dir, 'hardlink.timeline.jsonl'), path.join(dir, `${hardId}.json`)]
  const before = files.map(f => [f, stamp(f)])

  nextBridge(dataDir)

  for (const [f, b] of before) assertSame(f, b, path.basename(f))
  assert.equal(fs.lstatSync(path.join(dir, `${ID}.timeline.jsonl`)).isSymbolicLink(), true)
  // the real sidecar in the folder is a leftover and is closed; its symlinked step log (outside) is not
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${ID}.json`), 'utf8')).state, 'failed')
})

test('F4: flags off (or no recordingsDir): nothing is changed', t => {
  const { dataDir, dir } = dataDirFor(t)
  const dead = deadPid()
  fs.writeFileSync(path.join(dir, `${ID}.timeline.jsonl`), startLine(ID))
  fs.writeFileSync(path.join(dir, `${ID}.json`), sidecarText(ID, 'recording', dead))
  const before = [path.join(dir, `${ID}.timeline.jsonl`), path.join(dir, `${ID}.json`)].map(f => [f, stamp(f)])
  nextBridge(dataDir, { recording: false })
  for (const [file, b] of before) assertSame(file, b, `recording off: ${path.basename(file)}`)
  nextBridge(dataDir, { recording: true, timeline: false })
  assertSame(before[0][0], before[0][1], 'timeline off: step log')
  // the screen recording flag alone closes the sidecar but leaves the step log to the timeline writer
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${ID}.json`), 'utf8')).state, 'failed')
  createRecordingTimelineService({ env: ON })   // no recordingsDir (the existing callers)
  assertSame(before[0][0], before[0][1], 'no recordingsDir: step log')
})

// ---- the real path: the bridge services in a child process, recording, killed with SIGKILL (no shutdown()) ----
const childSource = (dataDir, source) => `
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createScreenRecordingService } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'egdesk-screen-recording.mjs')).href)}
import { createRecordingTimelineService } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'egdesk-recording-timeline.mjs')).href)}
const dataDir = ${JSON.stringify(dataDir)}
let service = null, timeline = null
const broadcast = event => {
  if (event?.type === 'recording') { void timeline?.onRecordingEvent(event); return }   // as broadcast() in codex-bridge-server.mjs
  if (event?.command === 'locate') queueMicrotask(() => service.report({ id: event.id, state: 'located', geometry: {}, pid: 4242 }))
  if (event?.command === 'start') queueMicrotask(() => {   // the Desk window: writes its own sidecar and file, then reports 'started'
    fs.mkdirSync(event.dir, { recursive: true })
    fs.writeFileSync(path.join(event.dir, event.id + '.json'), JSON.stringify({ schema: 'egdesk-screen-recording/1', id: event.id, state: 'recording', runtime: { bridgePid: event.bridgePid ?? null }, node: { kind: 'egdesk-window', surface: 'desk' }, file: event.id + '.webm', endedAt: null, stopReason: null, error: null, verification: null }))
    fs.writeFileSync(path.join(event.dir, event.id + '.webm'), Buffer.from('webm-bytes'))
    service.report({ id: event.id, state: 'started', info: { state: 'recording' } })
  })
}
const spawn = () => {   // the recorder tool: reports started and keeps running
  const child = new EventEmitter()
  Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
  child.stdin = { write() {}, on() {} }
  child.kill = () => {}
  setTimeout(() => child.stdout.emit('data', '{"event":"started","windowIds":[11],"video":{"width":10,"height":10},"fps":5,"scale":1}\\n'), 5)
  return child
}
service = createScreenRecordingService({ enabled: () => true, broadcast, emitSessionEvent: broadcast, dataDir, spawn, exists: async () => true, recorderPath: '/x/egdesk-screen-recorder', startupMs: 3000 })
timeline = createRecordingTimelineService({ env: { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }, recordingsDir: service.snapshot().dir, reorderWindowMs: 0 })
const r = await service.start(${source === 'window' ? "{ source: 'window' }" : '{}'})
if (r.code !== 200) { console.log('FAIL ' + JSON.stringify(r.body)); process.exit(1) }
await new Promise(resolve => setTimeout(resolve, 150))
console.log('READY ' + r.body.recording.id)
setInterval(() => {}, 1000)
`

async function killedWhileRecording(t, source) {
  const { dataDir, dir } = dataDirFor(t, `egd-f4-kill-${source}-`)
  const child = spawn(process.execPath, ['--input-type=module', '-e', childSource(dataDir, source)], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  let out = '', err = ''
  child.stderr.on('data', d => { err += d })
  const id = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child not ready: ${out} ${err}`)), 15000)
    child.stdout.on('data', d => {
      out += d
      const m = /READY (\S+)/.exec(out)
      if (m) { clearTimeout(timer); resolve(m[1]) }
      else if (/FAIL/.test(out)) { clearTimeout(timer); reject(new Error(out)) }
    })
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`child exited ${code}: ${out} ${err}`)) })
  })
  child.removeAllListeners('exit')
  child.kill('SIGKILL')
  await once(child, 'exit')
  return { dataDir, dir, id, pid: child.pid }
}

for (const source of ['egdesk-windows', 'window']) {
  test(`F4 real path (${source}): SIGKILL while recording leaves recording.start only; the next bridge start closes it`, async t => {
    const { dataDir, dir, id, pid } = await killedWhileRecording(t, source)
    const tlFile = path.join(dir, `${id}.timeline.jsonl`)
    const sideFile = path.join(dir, `${id}.json`)
    const killed = fs.readFileSync(tlFile, 'utf8').split('\n').filter(Boolean)
    assert.equal(killed.length, 1, 'the problem as reported: only recording.start')
    assert.equal(JSON.parse(killed[0]).kind, 'recording.start')
    const sideKilled = JSON.parse(fs.readFileSync(sideFile, 'utf8'))
    assert.equal(sideKilled.state, 'recording'); assert.equal(sideKilled.runtime.bridgePid, pid)
    const media = fs.readdirSync(dir).filter(n => /\.(mp4|webm)$/.test(n)).map(n => [path.join(dir, n), stamp(path.join(dir, n))])

    nextBridge(dataDir)

    const lines = fs.readFileSync(tlFile, 'utf8').split('\n').filter(Boolean)
    assert.equal(lines.length, 2)
    const start = JSON.parse(lines[0]), stop = JSON.parse(lines[1])
    assert.equal(stop.kind, 'recording.stop'); assert.equal(stop.source, 'desk'); assert.equal(stop.cardId, null)
    assert.deepEqual(stop.data, { recordingId: id, reason: 'bridge-closing', lines: 2 })
    assert.equal(stop.wallMs, start.wallMs); assert.equal(stop.tMs, 0)
    const side = JSON.parse(fs.readFileSync(sideFile, 'utf8'))
    assert.equal(side.state, 'failed'); assert.equal(side.stopReason, 'bridge-closing'); assert.equal(side.error, 'bridge-closing')
    for (const [f, b] of media) assertSame(f, b, path.basename(f))
  })
}

// Round 20261215 R9FIX L10 (임시 이름: the case names below): writeSidecarAtomic writes <id>.json.<pid>.<8 hex>.tmp and renames it; a bridge
// killed between the two leaves the temp file. The next start removes it by the rule of the .json sweep above (flag off: nothing is read).
test('R9FIX L10: a sidecar temp file a killed bridge left between write and rename is removed at the next start by the .json sweep rule; others stay', t => {
  const { dataDir, dir } = dataDirFor(t, 'egd-r9fix-l10-')
  const dead = deadPid()
  const outside = path.join(dataDir, 'outside.txt')
  fs.writeFileSync(outside, 'outside')
  fs.writeFileSync(path.join(dir, `${ID}.json`), sidecarText(ID, 'recording', dead))
  // the crash itself: a writer process puts a half-written temp file under its own pid and dies before the rename
  const child = spawnSync(process.execPath, ['-e', `const fs = require('node:fs'); const name = ${JSON.stringify(`${ID}.json.`)} + process.pid + '.0a1b2c3d.tmp'; fs.writeFileSync(require('node:path').join(${JSON.stringify(dir)}, name), ${JSON.stringify(sidecarText(ID, 'stopping', 0).slice(0, 40))}); process.stdout.write(name)`], { encoding: 'utf8' })
  assert.equal(child.status, 0)
  const crashed = child.stdout
  assert.match(crashed, /^rec-\d{14}-[0-9a-f]{6}\.json\.\d+\.0a1b2c3d\.tmp$/)
  const ownReused = `${ID2}.json.${process.pid}.1a2b3c4d.tmp`  // this bridge has written nothing yet: its own pid there is a reused pid
  fs.writeFileSync(path.join(dir, ownReused), '{"schema":')
  const kept = {
    liveWriter: `${ID3}.json.${process.ppid}.2a3b4c5d.tmp`,  // another live process may still rename it
    symlink: `${ID3}.json.${dead}.3a4b5c6d.tmp`,
    hardLink: `${ID3}.json.${dead}.4a5b6c7d.tmp`,
    folder: `${ID3}.json.${dead}.5a6b7c8d.tmp`,
    otherName: `notes.json.${dead}.6a7b8c9d.tmp`,
    otherSuffix: `${ID}.json.${dead}.7a8b9c0d.tmp.bak`,
    shortHex: `${ID}.json.${dead}.abc.tmp`,
    media: `${ID}.mp4`,
  }
  fs.writeFileSync(path.join(dir, kept.liveWriter), '{')
  fs.symlinkSync(outside, path.join(dir, kept.symlink))
  fs.linkSync(outside, path.join(dir, kept.hardLink))
  fs.mkdirSync(path.join(dir, kept.folder))
  for (const name of [kept.otherName, kept.otherSuffix, kept.shortHex, kept.media]) fs.writeFileSync(path.join(dir, name), 'x')
  const all = () => fs.readdirSync(dir).sort()
  const before = all()
  const sidecarBefore = stamp(path.join(dir, `${ID}.json`))

  // negative control: recording flag off reads and changes nothing (the temp files and the open sidecar stay)
  nextBridge(dataDir, { recording: false })
  assert.deepEqual(all(), before)
  assertSame(path.join(dir, `${ID}.json`), sidecarBefore, 'flag off')

  nextBridge(dataDir)
  assert.deepEqual(all(), before.filter(n => n !== crashed && n !== ownReused).sort(), 'only the dead writer\'s and the reused-pid temp files are removed')
  for (const name of Object.values(kept)) assert.ok(fs.lstatSync(path.join(dir, name)), `${name} stays`)
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside', 'the symlink / hard link target is untouched')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${ID}.json`), 'utf8')).state, 'failed', 'the .json sweep still closes the open sidecar')
})
