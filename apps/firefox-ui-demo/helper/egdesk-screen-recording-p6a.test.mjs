import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { buildRecordingSessionEvent, createScreenRecordingService } from './egdesk-screen-recording.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const sha = b => createHash('sha256').update(b).digest('hex')

function call(service, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, {
    method,
    url,
    headers: { host: '127.0.0.1:39461', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    socket: { remoteAddress: '127.0.0.1' },
  })
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h) },
    end(t) { this.body = t ? JSON.parse(t) : null; this.writableEnded = true },
  }
  return service.handle(req, res, new URL(url, 'http://127.0.0.1:39461')).then(handled => ({ handled, status: res.status, body: res.body }))
}

function winFixture(t, { initialMask = null, behavior = 'ok' } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-p6a-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const commands = [], sessionEvents = [], spawned = []
  let clock = 1_765_730_100_000
  let service
  const broadcast = event => {
    commands.push(event)
    if (event.command === 'locate') {
      queueMicrotask(() => service.report({
        id: event.id,
        state: 'located',
        geometry: {},
        pid: 4242,
        ...(initialMask ? { initialMask } : {}),
      }))
    }
  }
  const spawn = (bin, args) => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter(), killed: [] })
    child.stdin = {
      written: '',
      write(x) {
        this.written += x
        if (/^q/.test(x)) {
          queueMicrotask(() => {
            child.stdout.emit('data', '{"event":"stopped","frames":5,"maskedFrames":5}\n')
            child.exitCode = 0
            child.emit('exit', 0, null)
          })
        }
      },
      on() {},
    }
    child.kill = sig => { child.killed.push(sig); child.signalCode = sig; queueMicrotask(() => child.emit('exit', null, sig)) }
    setTimeout(() => {
      if (behavior === 'denied') {
        child.stdout.emit('data', '{"event":"error","reason":"screen-recording-permission","detail":"denied"}\n')
        child.exitCode = 1
        child.emit('exit', 1, null)
      } else {
        child.stdout.emit('data', '{"event":"started","windows":1,"windowIds":[77],"display":{"width":1512,"height":982},"video":{"width":1512,"height":982},"fps":5,"scale":1}\n')
      }
    }, 5)
    spawned.push({ bin, args, child })
    return child
  }
  service = createScreenRecordingService({
    enabled: () => true,
    broadcast,
    emitSessionEvent: ev => sessionEvents.push(ev),
    dataDir,
    port: 39461,
    now: () => (clock += 100),
    spawn,
    exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder',
    startAckMs: 200,
    stopAckMs: 200,
    startupMs: 80,
    quitMs: 100,
    intMs: 100,
    verify: async () => ({ by: 'bridge', ok: true }),
  })
  return { service, commands, sessionEvents, spawned, dataDir }
}

test('P6a: initialMask in locate is sent to recorder stdin immediately, sets sidecar mask to recorder-stdin, and emits started/stopped session events', async t => {
  const f = winFixture(t, { initialMask: { boxes: [{ x: 120, y: 240, width: 180, height: 30 }], fallback: false } })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  assert.equal(start.status, 200)
  const id = start.body.recording.id
  const expectedDir = path.join(f.dataDir, 'recordings')

  // Initial mask reached stdin right at start
  assert.equal(f.spawned[0].child.stdin.written, '{"mask":[{"x":120,"y":240,"w":180,"h":30}],"rev":1}\n')
  // indicator command carries display & fps for window mask producer
  const ind = f.commands.find(c => c.command === 'indicator' && c.on === true)
  assert.deepEqual(ind.display, { width: 1512, height: 982 })
  assert.equal(ind.fps, 5)

  // Session started event matches exact shared schema
  assert.equal(f.sessionEvents.length, 1)
  assert.deepEqual(f.sessionEvents[0], {
    type: 'recording',
    state: 'started',
    id,
    startedAtMs: start.body.recording.startedAtMs,
    dir: expectedDir,
    userInitiated: false, // round 20261215 P6S-a: a start without the record button's claim is not user-started
  })
  assert.equal(Number.isInteger(f.sessionEvents[0].startedAtMs), true)

  // Sidecar already reports mask: 'recorder-stdin'
  const sideDuring = JSON.parse(readFileSync(path.join(expectedDir, `${id}.json`), 'utf8'))
  assert.equal(sideDuring.mask, 'recorder-stdin')
  assert.equal(sideDuring.maskRevision, 1)

  // Stop emits exact stopped session event with matching startedAtMs and dir
  const stop = await call(f.service, 'POST', '/v1/recording/stop')
  assert.equal(stop.status, 200)
  assert.equal(f.sessionEvents.length, 2)
  assert.deepEqual(f.sessionEvents[1], {
    type: 'recording',
    state: 'stopped',
    id,
    startedAtMs: f.sessionEvents[0].startedAtMs,
    dir: expectedDir,
  })
})

test('P6a: fail-safe mask report with fallback=true and empty/null boxes synthesizes full-display cover box on recorder stdin', async t => {
  const f = winFixture(t)
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  const id = start.body.recording.id
  const ok = await f.service.report({ id, state: 'mask', boxes: null, fallback: true, reason: 'mask-collection-failed' })
  assert.equal(ok, true)
  assert.equal(
    f.spawned[0].child.stdin.written,
    '{"mask":[{"x":0,"y":0,"w":1512,"h":982}],"rev":1}\n',
    'synthesizes full-display cover box when window reports fallback with no boxes',
  )
  await call(f.service, 'POST', '/v1/recording/stop')
  const side = JSON.parse(readFileSync(path.join(f.dataDir, 'recordings', `${id}.json`), 'utf8'))
  assert.equal(side.mask, 'recorder-stdin')
  assert.equal(side.maskRevisions[0].fallback, true)
  assert.equal(side.maskRevisions[0].reason, 'mask-collection-failed')
})

test('P6a: failed start (permission denied) emits no recording session event; window source emits started & stopped', async t => {
  const denied = winFixture(t, { behavior: 'denied' })
  const r = await call(denied.service, 'POST', '/v1/recording/start', {})
  assert.equal(r.status, 422)
  assert.equal(denied.sessionEvents.length, 0)

  // Window source also emits exact started/stopped events
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-p6a-win-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const sessionEvents = []
  let service
  let clock = 1_765_730_200_000
  service = createScreenRecordingService({
    enabled: () => true,
    broadcast: ev => {
      queueMicrotask(() => {
        const rdir = path.join(dataDir, 'recordings')
        if (ev.command === 'start') {
          mkdirSync(rdir, { recursive: true })
          const b = Buffer.from('webm')
          writeFileSync(path.join(rdir, `${ev.id}.webm`), b)
          writeFileSync(path.join(rdir, `${ev.id}.json`), JSON.stringify({ id: ev.id, totalBytes: b.length, segments: [{ index: 0, offset: 0, bytes: b.length, sha256: sha(b) }] }))
          service.report({ id: ev.id, state: 'started', info: { state: 'recording' } })
        } else if (ev.command === 'stop') {
          service.report({ id: ev.id, state: 'stopped', info: { state: 'finished', error: null } })
        }
      })
    },
    emitSessionEvent: ev => sessionEvents.push(ev),
    dataDir,
    port: 39461,
    now: () => (clock += 100),
    startAckMs: 200,
    stopAckMs: 200,
    verify: async () => ({ by: 'bridge', ok: true }),
  })
  const start = await call(service, 'POST', '/v1/recording/start', { source: 'window' })
  assert.equal(start.status, 200)
  await call(service, 'POST', '/v1/recording/stop')
  assert.equal(sessionEvents.length, 2)
  assert.deepEqual(sessionEvents[0], buildRecordingSessionEvent('started', { id: start.body.recording.id, startedMs: sessionEvents[0].startedAtMs }, path.join(dataDir, 'recordings')))
  assert.equal(sessionEvents[1].state, 'stopped')
  assert.equal(sessionEvents[1].startedAtMs, sessionEvents[0].startedAtMs)
})

test('P6a: codex-bridge-server wires emitSessionEvent to broadcast and gates capabilities.screenRecording on EGDESK_SCREEN_RECORDING=on', () => {
  const src = readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  assert.match(src, /createScreenRecordingService\(\{[\s\S]*?emitSessionEvent:\s*event\s*=>\s*broadcast\(event\)/)
  assert.match(src, /process\.env\.EGDESK_SCREEN_RECORDING === 'on' \? \{ screenRecording: true \} : \{\}/)
})
