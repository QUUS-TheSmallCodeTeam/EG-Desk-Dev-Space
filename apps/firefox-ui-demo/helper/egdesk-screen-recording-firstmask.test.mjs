// Round 20261215 lane FIRSTMASK (임시 이름: egdesk-screen-recording-firstmask.test.mjs):
// Unit and service tests for the opt-in EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST flag (임시 이름, default off).
// Fake spawn only (never launches the real screen recorder or requests macOS permissions).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  MASK_HOLD_MAX_MS,
  MASK_HOLD_MS,
  MASK_HOLD_UNTIL_FIRST_FLAG,
  createScreenRecordingService,
  isMaskHoldUntilFirstEnabled,
  recorderArgs,
} from './egdesk-screen-recording.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function call(service, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, {
    method,
    url,
    headers: { host: '127.0.0.1:39619', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    socket: { remoteAddress: '127.0.0.1' },
  })
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h) },
    end(t) { this.raw = t || ''; this.body = t ? JSON.parse(t) : null; this.writableEnded = true },
  }
  return service.handle(req, res, new URL(url, 'http://127.0.0.1:39619')).then(handled => ({ handled, status: res.status, body: res.body }))
}

function holdArg(args) {
  const i = args.indexOf('--hold-until-mask')
  return i >= 0 ? args[i + 1] : null
}

function saveFlagEnv(t) {
  const prev = process.env[MASK_HOLD_UNTIL_FIRST_FLAG]
  t.after(() => {
    if (prev === undefined) delete process.env[MASK_HOLD_UNTIL_FIRST_FLAG]
    else process.env[MASK_HOLD_UNTIL_FIRST_FLAG] = prev
  })
}

/**
 * Fake recorder implementing the exact hold rule from helper-native/screen-recorder/main.swift:326-328:
 *   let held = holdUntilMaskMs > 0 && !maskSeen && elapsedMs < holdUntilMaskMs
 *   if held { list = [wholeFrame] }
 *   if !list.isEmpty { masked += 1 }
 */
function fixture(t, { initialMask = null, dropFirstMask = false, frameTimesMs = [500, 1500, 2500, 3500, 5000, 7000, 9500] } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-firstmask-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const spawned = []
  let clock = 1_765_750_000_000
  let service
  const broadcast = event => {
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
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    const parsedHoldMs = Number(holdArg(args) ?? 0)
    const state = {
      holdUntilMaskMs: Number.isFinite(parsedHoldMs) ? parsedHoldMs : 0,
      maskSeen: false,
      boxes: [],
      frames: 0,
      maskedFrames: 0,
      heldFrames: 0,
      unmaskedFrames: 0,
    }
    const simulateFrames = () => {
      for (const elapsedMs of frameTimesMs) {
        const held = state.holdUntilMaskMs > 0 && !state.maskSeen && elapsedMs < state.holdUntilMaskMs
        const list = held ? [{ x: 0, y: 0, w: 1_000_000, h: 1_000_000 }] : state.boxes
        state.frames += 1
        if (held) state.heldFrames += 1
        if (list.length > 0) state.maskedFrames += 1
        else state.unmaskedFrames += 1
      }
    }
    const finish = () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      simulateFrames()
      child.stdout.emit('data', JSON.stringify({ event: 'stopped', frames: state.frames, maskedFrames: state.maskedFrames }) + '\n')
      child.exitCode = 0
      queueMicrotask(() => child.emit('exit', 0, null))
    }
    child.stdin = {
      written: '',
      write(x) {
        if (/^q/.test(x)) {
          this.written += x
          queueMicrotask(finish)
          return
        }
        if (dropFirstMask && !state.maskSeen) {
          // Simulate broken pipe / dead bridge before the first mask line reaches the recorder.
          throw new Error('EPIPE')
        }
        this.written += x
        for (const line of String(x).split('\n').filter(Boolean)) {
          try {
            const msg = JSON.parse(line)
            if (Array.isArray(msg.mask)) {
              state.boxes = msg.mask
              state.maskSeen = true
            }
          } catch {}
        }
      },
      on() {},
    }
    child.kill = sig => {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.signalCode = sig
      queueMicrotask(() => child.emit('exit', null, sig))
    }
    child.simulateBridgeDisconnectFinish = () => finish()
    setTimeout(() => {
      child.stdout.emit('data', JSON.stringify({
        event: 'started',
        windows: 1,
        windowIds: [7],
        display: { width: 1280, height: 720 },
        video: { width: 1280, height: 720 },
        fps: 5,
        scale: 1,
        mic: { enabled: false, active: false, reason: 'disabled' },
      }) + '\n')
    }, 5)
    spawned.push({ bin, args, child, state })
    return child
  }
  service = createScreenRecordingService({
    enabled: () => true,
    broadcast,
    dataDir,
    port: 39619,
    now: () => (clock += 100),
    spawn,
    exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder',
    startAckMs: 200,
    stopAckMs: 200,
    startupMs: 80,
    quitMs: 60,
    intMs: 60,
    verify: async () => ({ by: 'bridge', ok: true }),
  })
  return { service, spawned, dataDir }
}

const readSidecar = (f, id) => JSON.parse(readFileSync(path.join(f.dataDir, 'recordings', `${id}.json`), 'utf8'))

test('FIRSTMASK flag: defaults off and activates only on exact "on"', t => {
  saveFlagEnv(t)
  delete process.env[MASK_HOLD_UNTIL_FIRST_FLAG]
  assert.equal(MASK_HOLD_MS, 3000)
  assert.equal(MASK_HOLD_MAX_MS, 60000)
  assert.equal(MASK_HOLD_UNTIL_FIRST_FLAG, 'EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST')
  assert.equal(isMaskHoldUntilFirstEnabled(), false)
  for (const offVal of ['', 'off', '0', 'false', 'true', '1', 'ON', 'yes']) {
    assert.equal(isMaskHoldUntilFirstEnabled({ [MASK_HOLD_UNTIL_FIRST_FLAG]: offVal }), false, `value ${JSON.stringify(offVal)} stays off`)
  }
  assert.equal(isMaskHoldUntilFirstEnabled({ [MASK_HOLD_UNTIL_FIRST_FLAG]: 'on' }), true)
})

test('FIRSTMASK recorderArgs: off keeps MASK_HOLD_MS (3000); on passes min(ceil(maxMs), 60000); no initial mask still omits --hold-until-mask', t => {
  saveFlagEnv(t)
  delete process.env[MASK_HOLD_UNTIL_FIRST_FLAG]
  const base = { pid: 4242, file: '/tmp/x.mp4', fps: 5, maxMs: 60_000, scale: 1, userInitiated: false }

  // Default off: keeps 3000ms
  assert.equal(holdArg(recorderArgs({ ...base, holdUntilMaskMs: MASK_HOLD_MS })), '3000')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1_800_000, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: false })), '3000')
  assert.equal(holdArg(recorderArgs({ ...base, holdUntilMaskMs: 0 })), null)
  assert.equal(holdArg(recorderArgs({ ...base })), null)

  // Explicit holdUntilFirstMask: true passes min(ceil(maxMs), MASK_HOLD_MAX_MS)
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 20_000, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: true })), '20000')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 60_000, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: true })), '60000')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1_800_000, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: true })), '60000')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1500.4, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: true })), '1501')

  // Without an initial mask (holdUntilMaskMs === 0 / omitted), holdUntilFirstMask never adds --hold-until-mask
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1_800_000, holdUntilMaskMs: 0, holdUntilFirstMask: true })), null)
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1_800_000, holdUntilFirstMask: true })), null)

  // Non-boolean holdUntilFirstMask stays off
  for (const v of ['on', 'true', 1, null]) {
    assert.equal(holdArg(recorderArgs({ ...base, maxMs: 20_000, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: v })), '3000', `non-boolean ${JSON.stringify(v)}`)
  }

  // Env flag path: EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST=on switches default to min(ceil(maxMs), 60000)
  process.env[MASK_HOLD_UNTIL_FIRST_FLAG] = 'on'
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1_800_000, holdUntilMaskMs: MASK_HOLD_MS })), '60000')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 20_000, holdUntilMaskMs: MASK_HOLD_MS })), '20000')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 20_000, holdUntilMaskMs: MASK_HOLD_MS, holdUntilFirstMask: false })), '3000', 'explicit false overrides env')
  assert.equal(holdArg(recorderArgs({ ...base, maxMs: 1_800_000, holdUntilMaskMs: 0 })), null, 'no initial mask still omits --hold-until-mask when env is on')
})

test('FIRSTMASK service start: passes MASK_HOLD_MS when off, min(maxMs, 60000) when on, and omits hold when no initialMask', async t => {
  saveFlagEnv(t)
  const initialMask = { boxes: [{ x: 10, y: 20, width: 100, height: 30 }], fallback: false }

  // Flag OFF -> 3000ms
  delete process.env[MASK_HOLD_UNTIL_FIRST_FLAG]
  const off = fixture(t, { initialMask })
  assert.equal((await call(off.service, 'POST', '/v1/recording/start', { maxMs: 20_000 })).status, 200)
  assert.equal(holdArg(off.spawned[0].args), String(MASK_HOLD_MS))
  await call(off.service, 'POST', '/v1/recording/stop')

  // Flag ON + maxMs 20000 -> 20000
  process.env[MASK_HOLD_UNTIL_FIRST_FLAG] = 'on'
  const onShort = fixture(t, { initialMask })
  assert.equal((await call(onShort.service, 'POST', '/v1/recording/start', { maxMs: 20_000 })).status, 200)
  assert.equal(holdArg(onShort.spawned[0].args), '20000')
  await call(onShort.service, 'POST', '/v1/recording/stop')

  // Flag ON + default maxMs (30 min = 1,800,000 ms) -> capped at 60000
  const onDefault = fixture(t, { initialMask })
  assert.equal((await call(onDefault.service, 'POST', '/v1/recording/start', {})).status, 200)
  assert.equal(holdArg(onDefault.spawned[0].args), '60000')
  await call(onDefault.service, 'POST', '/v1/recording/stop')

  // Flag ON + no initialMask -> no --hold-until-mask
  const noMask = fixture(t, { initialMask: null })
  assert.equal((await call(noMask.service, 'POST', '/v1/recording/start', { maxMs: 1_800_000 })).status, 200)
  assert.equal(holdArg(noMask.spawned[0].args), null)
  await call(noMask.service, 'POST', '/v1/recording/stop')
})

test('FIRSTMASK fail-closed risk: when the first mask never arrives, flag OFF unmasks after 3000ms while flag ON ends with every frame masked', async t => {
  saveFlagEnv(t)
  const initialMask = { boxes: [{ x: 10, y: 20, width: 100, height: 30 }], fallback: false }
  const frameTimesMs = [500, 1500, 2500, 3500, 5000, 7000, 9500]

  // 1) Flag OFF: after 3000ms the hold expires and frames 3500..9500ms record unmasked (fail-open).
  delete process.env[MASK_HOLD_UNTIL_FIRST_FLAG]
  const fOff = fixture(t, { initialMask, dropFirstMask: true, frameTimesMs })
  const rOff = await call(fOff.service, 'POST', '/v1/recording/start', { maxMs: 10_000 })
  assert.equal(rOff.status, 200)
  assert.equal(holdArg(fOff.spawned[0].args), '3000')
  await call(fOff.service, 'POST', '/v1/recording/stop')
  assert.equal(fOff.spawned[0].state.maskSeen, false)
  assert.equal(fOff.spawned[0].state.heldFrames, 3)
  assert.equal(fOff.spawned[0].state.unmaskedFrames, 4, 'off path exposes frames after 3000ms')
  assert.deepEqual(readSidecar(fOff, rOff.body.recording.id).frames, { count: 7, masked: 3 })

  // 2) Flag ON: hold lasts for maxMs (10000ms), so every frame is held whole-frame masked until the recording ends.
  process.env[MASK_HOLD_UNTIL_FIRST_FLAG] = 'on'
  const fOn = fixture(t, { initialMask, dropFirstMask: true, frameTimesMs })
  const rOn = await call(fOn.service, 'POST', '/v1/recording/start', { maxMs: 10_000 })
  assert.equal(rOn.status, 200)
  assert.equal(holdArg(fOn.spawned[0].args), '10000')
  await call(fOn.service, 'POST', '/v1/recording/stop')
  assert.equal(fOn.spawned[0].state.maskSeen, false)
  assert.equal(fOn.spawned[0].state.heldFrames, 7)
  assert.equal(fOn.spawned[0].state.unmaskedFrames, 0, 'on path never leaks an unmasked frame')
  assert.deepEqual(readSidecar(fOn, rOn.body.recording.id).frames, { count: 7, masked: 7 })

  // 3) Flag ON + bridge dies / stdin closes before any mask arrives: recorder finalizes with all frames masked (completely black recording).
  const fDied = fixture(t, { initialMask, dropFirstMask: true, frameTimesMs: [1000, 4000, 8000] })
  const rDied = await call(fDied.service, 'POST', '/v1/recording/start', { maxMs: 10_000 })
  assert.equal(rDied.status, 200)
  fDied.spawned[0].child.simulateBridgeDisconnectFinish()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(fDied.spawned[0].state.maskSeen, false)
  assert.equal(fDied.spawned[0].state.heldFrames, 3)
  assert.equal(fDied.spawned[0].state.unmaskedFrames, 0)
  assert.deepEqual(readSidecar(fDied, rDied.body.recording.id).frames, { count: 3, masked: 3 })

  // 4) Flag ON + normal first mask delivery: maskSeen becomes true immediately, so heldFrames is 0 (selective box mask applies, not blackout).
  const fNormal = fixture(t, { initialMask, dropFirstMask: false, frameTimesMs })
  const rNormal = await call(fNormal.service, 'POST', '/v1/recording/start', { maxMs: 10_000 })
  assert.equal(rNormal.status, 200)
  await call(fNormal.service, 'POST', '/v1/recording/stop')
  assert.equal(fNormal.spawned[0].state.maskSeen, true)
  assert.equal(fNormal.spawned[0].state.heldFrames, 0, 'normal mask delivery releases full-frame hold before frame 1')
  assert.equal(fNormal.spawned[0].state.maskedFrames, 7, 'selective box mask still covers the sensitive box on every frame')
})

test('FIRSTMASK recorder source check (static, main.swift untouched): MASK_HOLD_MAX_MS matches main.swift upper bound (60000) exactly', () => {
  const src = readFileSync(path.join(HERE, '..', 'helper-native', 'screen-recorder', 'main.swift'), 'utf8')
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.match(code, /let held = holdUntilMaskMs > 0 && !maskSeen && Date\(\)\.timeIntervalSince\(startedAt\) \* 1000 < Double\(holdUntilMaskMs\)/)
  const capMatch = code.match(/holdUntilMaskMs\s*<\s*0\s*\|\|\s*holdUntilMaskMs\s*>\s*(\d+)/)
  assert.ok(capMatch, 'main.swift must declare a numeric upper bound for holdUntilMaskMs')
  assert.equal(Number(capMatch[1]), 60000, 'main.swift holdUntilMaskMs upper bound must be 60000')
  assert.equal(MASK_HOLD_MAX_MS, Number(capMatch[1]), 'helper MASK_HOLD_MAX_MS must stay synced with main.swift upper bound')
})
