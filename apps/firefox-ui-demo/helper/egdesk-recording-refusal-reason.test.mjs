import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { REPORT_CHECK, createScreenRecordingService } from './egdesk-screen-recording.mjs'
import * as RecordingHud from '../overlay/resources/EGDeskRecordingHud.sys.mjs'

// 임시 이름(승인 대기): this file name and the names below (RECHUD (가): EGDESK_RECORDING_REFUSAL_REASON, refusalReason, reporterRefusal).
// With the report check on and the flag on, the first refused /report that names the starting recording's id leaves its reason on that
// recording as a fixed allow-list token. The recording is not failed by it; the field shows only when that recording ends as 'no-window-ack'
// (start reply's recording, GET's last). Never broadcast. Flag off: replies are the same as before, byte for byte.

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIREFOX = 4242, ATTACKER = 6666
const PROCS = { [FIREFOX]: { ok: true }, [ATTACKER]: { ok: false, reason: 'reporter-not-firefox' } }
const identify = async req => {
  const pid = req.socket.fakePid
  if (pid === 'broken') throw new Error('lsof timed out')
  if (pid === 'odd') return { ok: false, reason: 'Odd Reason /Users/someone/path' }
  const p = PROCS[pid]
  return p ? { ...p, pid } : { ok: false, reason: 'reporter-not-found' }
}

function call(service, method, url, body, fakePid = null, port = 39613) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host: `127.0.0.1:${port}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    socket: { remoteAddress: '127.0.0.1', remotePort: 50000 + Math.floor(Math.random() * 9000), localPort: port, fakePid } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(t) { this.raw = t || ''; this.body = t ? JSON.parse(t) : null; this.writableEnded = true } }
  return service.handle(req, res, new URL(url, `http://127.0.0.1:${port}`)).then(() => ({ status: res.status, body: res.body, raw: res.raw }))
}

// onCommand(event, service, log, f): what the senders do when the bridge broadcasts a recording command (all via HTTP, like the real window)
function fixture(t, { check = true, platform = 'darwin', refusalReason, onCommand, startAckMs = 300 } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-rechud-'))
  const timers = new Set(), pendingCommands = [], broadcasts = [], sessionEvents = [], log = [], spawned = []
  let service
  const trackTimer = (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn() }, ms); timers.add(timer); return timer }
  const untrackTimer = timer => { timers.delete(timer); clearTimeout(timer) }
  t.after(async () => { try { await service?.closing({ capMs: 200 }) } catch {} for (const timer of timers) untrackTimer(timer); rmSync(dataDir, { recursive: true, force: true }) })
  let clock = 1_765_740_000_000
  const f = { log, broadcasts, sessionEvents, spawned }
  const broadcast = event => {
    broadcasts.push(event)
    if (event.type !== 'recording.command' || !onCommand) return
    pendingCommands.push(Promise.resolve().then(() => onCommand(event, service, log, f)))
  }
  const spawn = (bin, args) => {
    const child = new EventEmitter()
    Object.assign(child, { exitCode: null, signalCode: null, stderr: new EventEmitter(), stdout: new EventEmitter() })
    const exit = (code, signal) => { if (child.exitCode !== null || child.signalCode !== null) return; child.exitCode = code; child.signalCode = signal; queueMicrotask(() => child.emit('exit', code, signal)) }
    child.stdin = { written: '', write(x) { this.written += x; if (/^q/.test(x)) queueMicrotask(() => { child.stdout.emit('data', '{"event":"stopped","frames":3}\n'); exit(0, null) }) }, on() {} }
    child.kill = sig => exit(null, sig)
    trackTimer(() => child.stdout.emit('data', JSON.stringify({ event: 'started', windows: 1, windowIds: [7], display: { width: 1280, height: 720 }, fps: 5, scale: 1, mic: { enabled: false, active: false, reason: 'disabled' } }) + '\n'), 5)
    spawned.push({ bin, args, child })
    return child
  }
  const options = { enabled: () => true, broadcast, emitSessionEvent: ev => sessionEvents.push(ev), dataDir, port: 39613, now: () => (clock += 100), spawn, exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder', startAckMs, stopAckMs: 2000, startupMs: 2000, quitMs: 500, intMs: 500, verify: async () => ({ by: 'bridge', ok: true }),
    setTimer: trackTimer, clearTimer: untrackTimer, reportCheck: () => check, identifyReporter: identify, platform,
    toolExists: p => p === REPORT_CHECK.lsof || p === REPORT_CHECK.ps, reportCheckLog: () => {}, reportRefusalLog: () => {} }
  if (refusalReason !== undefined) options.refusalReason = refusalReason
  service = createScreenRecordingService(options)
  f.service = service
  f.drainCommands = () => Promise.allSettled([...pendingCommands])
  return f
}
const located = (id, pid) => ({ id, state: 'located', geometry: {}, pid, initialMask: null })
// senders on 'locate': each [pid, id or null (= the recording's own id)] posts a located report naming that pid
const onLocate = senders => async (event, service, log) => {
  if (event.command !== 'locate') return
  for (const [pid, id] of senders) log.push(await call(service, 'POST', '/v1/recording/report', located(id ?? event.id, typeof pid === 'number' ? pid : ATTACKER), pid))
}
// the start reply for a no-window-ack failure as the code before this change made it, key order included
const oldNoWindowAck = (rec, initiator = 'http') => ({ status: 'no-window-ack', reason: 'no-window-ack',
  recording: { id: rec.id, label: rec.label, state: 'failed', requestedAt: rec.requestedAt, file: rec.file, source: 'egdesk-windows', sidecar: rec.sidecar, error: 'no-window-ack', initiator, userInitiated: false } })

test('RECHUD (가) flag on: a refused located report naming the recording leaves its token; the start still waits and fails as no-window-ack (504) with it; GET last has it; 403 unchanged', { timeout: 15_000 }, async t => {
  const f = fixture(t, { refusalReason: () => true, onCommand: onLocate([[ATTACKER, null]]) })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  await f.drainCommands()
  assert.equal(start.status, 504)
  assert.equal(start.body.status, 'no-window-ack')
  assert.equal(start.body.reason, 'no-window-ack')
  assert.equal(start.body.recording.error, 'no-window-ack')
  assert.equal(start.body.recording.reporterRefusal, 'reporter-not-firefox')
  assert.deepEqual([f.log[0].status, f.log[0].body], [403, { status: 'refused', reason: 'reporter-not-firefox' }], 'the 403 reply is unchanged')
  const get = await call(f.service, 'GET', '/v1/recording')
  assert.equal(get.status, 200)
  assert.equal(get.body.last.id, start.body.recording.id)
  assert.equal(get.body.last.reporterRefusal, 'reporter-not-firefox')
  // the only difference from the old reply is the one field at the end
  const { reporterRefusal, ...rest } = start.body.recording
  assert.equal(JSON.stringify({ ...start.body, recording: rest }), JSON.stringify(oldNoWindowAck(rest)))
  assert.equal(f.spawned.length, 0)
})

test('RECHUD (가) flag off (negative control): the same refusal leaves no field; start reply and GET last are byte for byte the old shape (option false and option left out)', { timeout: 15_000 }, async t => {
  const saved = process.env.EGDESK_RECORDING_REFUSAL_REASON
  delete process.env.EGDESK_RECORDING_REFUSAL_REASON
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_RECORDING_REFUSAL_REASON; else process.env.EGDESK_RECORDING_REFUSAL_REASON = saved })
  for (const refusalReason of [() => false, undefined]) {
    const f = fixture(t, { refusalReason, onCommand: onLocate([[ATTACKER, null]]) })
    const start = await call(f.service, 'POST', '/v1/recording/start', {})
    await f.drainCommands()
    assert.equal(f.log[0].status, 403)
    assert.equal(start.status, 504)
    assert.equal(start.raw, JSON.stringify(oldNoWindowAck(start.body.recording)), 'start reply bytes')
    const get = await call(f.service, 'GET', '/v1/recording')
    assert.equal(JSON.stringify(get.body.last), JSON.stringify(oldNoWindowAck(start.body.recording).recording), 'GET last bytes')
    assert.equal(get.raw.includes('reporterRefusal'), false)
  }
})

test('RECHUD (가) only a refusal naming the starting recording counts: other ids, an idle bridge and an earlier recording\'s id leave nothing', { timeout: 15_000 }, async t => {
  const f = fixture(t, { refusalReason: () => true, onCommand: onLocate([[ATTACKER, 'rec-someone-else']]) })
  const idle = await call(f.service, 'POST', '/v1/recording/report', located('rec-idle', ATTACKER), ATTACKER)
  assert.equal(idle.status, 403)
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  await f.drainCommands()
  assert.equal(f.log[0].status, 403)
  assert.equal(start.status, 504)
  assert.equal('reporterRefusal' in start.body.recording, false)
  // recording A gets a token; recording B, refused only with A's id, does not, and GET last (now B) has none
  const g = fixture(t, { refusalReason: () => true, onCommand: async (event, service, log, f2) => {
    if (event.command !== 'locate') return
    f2.ids = [...(f2.ids || []), event.id]
    log.push(await call(service, 'POST', '/v1/recording/report', located(f2.ids[0], ATTACKER), ATTACKER))
  } })
  const a = await call(g.service, 'POST', '/v1/recording/start', {})
  await g.drainCommands()
  assert.equal(a.body.recording.reporterRefusal, 'reporter-not-firefox')
  const b = await call(g.service, 'POST', '/v1/recording/start', {})
  await g.drainCommands()
  assert.equal(b.status, 504)
  assert.notEqual(b.body.recording.id, a.body.recording.id)
  assert.equal('reporterRefusal' in b.body.recording, false)
  const get = await call(g.service, 'GET', '/v1/recording')
  assert.equal(get.body.last.id, b.body.recording.id)
  assert.equal('reporterRefusal' in get.body.last, false)
})

test('RECHUD (가) token rules: first refusal wins; a reason outside the allow list is reporter-other (no path leaks); a throwing check is reporter-check-failed', { timeout: 15_000 }, async t => {
  const first = fixture(t, { refusalReason: () => true, onCommand: onLocate([[ATTACKER, null], [9999, null]]) })
  const a = await call(first.service, 'POST', '/v1/recording/start', {})
  await first.drainCommands()
  assert.deepEqual(first.log.map(r => r.body.reason), ['reporter-not-firefox', 'reporter-not-found'])
  assert.equal(a.body.recording.reporterRefusal, 'reporter-not-firefox')
  const odd = fixture(t, { refusalReason: () => true, onCommand: onLocate([['odd', null]]) })
  const b = await call(odd.service, 'POST', '/v1/recording/start', {})
  await odd.drainCommands()
  assert.equal(odd.log[0].status, 403)
  assert.equal(b.body.recording.reporterRefusal, 'reporter-other')
  assert.equal(b.raw.includes('/Users/'), false)
  assert.equal((await call(odd.service, 'GET', '/v1/recording')).raw.includes('/Users/'), false)
  const broken = fixture(t, { refusalReason: () => true, onCommand: onLocate([['broken', null]]) })
  const c = await call(broken.service, 'POST', '/v1/recording/start', {})
  await broken.drainCommands()
  assert.equal(c.body.recording.reporterRefusal, 'reporter-check-failed')
})

test('RECHUD (가) the flag is read once per recording at start (turning it on or off during the start changes nothing for that recording)', { timeout: 15_000 }, async t => {
  for (const [atStart, atLocate, expected] of [[false, true, undefined], [true, false, 'reporter-not-firefox']]) {
    let flag = atStart
    const f = fixture(t, { refusalReason: () => flag, onCommand: async (event, service, log) => {
      if (event.command !== 'locate') return
      flag = atLocate
      log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, ATTACKER), ATTACKER))
    } })
    const start = await call(f.service, 'POST', '/v1/recording/start', {})
    await f.drainCommands()
    assert.equal(start.status, 504)
    assert.equal(start.body.recording.reporterRefusal, expected, `flag ${atStart} at start, ${atLocate} at locate`)
  }
})

test('RECHUD (가) a refusal does not fail the start: the real window\'s report after it still starts the recording; the field is not shown when the recording does not end as no-window-ack', { timeout: 15_000 }, async t => {
  const f = fixture(t, { refusalReason: () => true, startAckMs: 2000, onCommand: async (event, service, log) => {
    if (event.command === 'locate') {
      log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, ATTACKER), ATTACKER))
      log.push(await call(service, 'POST', '/v1/recording/report', located(event.id, FIREFOX), FIREFOX))
    }
  } })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  await f.drainCommands()
  assert.deepEqual(f.log.map(r => r.status), [403, 200])
  assert.equal(start.status, 200)
  assert.equal(start.body.status, 'recording')
  assert.equal(f.spawned.length, 1)
  assert.equal(f.spawned[0].args[f.spawned[0].args.indexOf('--pid') + 1], String(FIREFOX))
  assert.equal('reporterRefusal' in start.body.recording, false)
  const stop = await call(f.service, 'POST', '/v1/recording/stop')
  assert.equal(stop.status, 200)
  assert.equal('reporterRefusal' in stop.body.recording, false)
  const get = await call(f.service, 'GET', '/v1/recording')
  assert.equal(get.raw.includes('reporterRefusal'), false)
})

test('RECHUD (가) the field is never broadcast: no recording command or session event carries it', { timeout: 15_000 }, async t => {
  const f = fixture(t, { refusalReason: () => true, onCommand: onLocate([[ATTACKER, null]]) })
  const start = await call(f.service, 'POST', '/v1/recording/start', {})
  await f.drainCommands()
  assert.equal(start.body.recording.reporterRefusal, 'reporter-not-firefox')
  assert.ok(f.broadcasts.length > 0)
  assert.equal(JSON.stringify(f.broadcasts).includes('reporterRefusal'), false)
  assert.equal(JSON.stringify(f.sessionEvents).includes('reporterRefusal'), false)
})

test('RECHUD (가) no refusal, no field: check off and the F3WINGUARD skip (win32) never refuse, so a no-window-ack failure carries no field even with the flag on', { timeout: 15_000 }, async t => {
  for (const opts of [{ check: false }, { check: true, platform: 'win32' }]) {
    const f = fixture(t, { ...opts, refusalReason: () => true, onCommand: onLocate([[ATTACKER, 'rec-someone-else']]) })
    const start = await call(f.service, 'POST', '/v1/recording/start', {})
    await f.drainCommands()
    assert.notEqual(f.log[0].status, 403, JSON.stringify(opts))
    assert.equal(start.status, 504)
    assert.equal(start.raw, JSON.stringify(oldNoWindowAck(start.body.recording)), JSON.stringify(opts))
  }
})

// (가) adds no HUD path: the HUD picks its notice from body.reason (still 'no-window-ack'), so every token reads the existing reasonNoWindow.
// The reporter-check-failed copy and (나)'s new copy are owner decisions; whoever makes them updates this pin.
test('RECHUD (가) the HUD keeps its existing copy: with the field the start failure still reads reasonNoWindow, and the HUD does not read the field', { timeout: 15_000 }, async t => {
  const hud = readFileSync(path.join(HERE, '..', 'overlay', 'resources', 'EGDeskRecordingHud.sys.mjs'), 'utf8')
  assert.equal(hud.includes('reporterRefusal'), false)
  assert.match(hud, /const reason = body\?\.reason \|\| body\?\.recording\?\.error \|\| body\?\.status \|\| `http-\$\{res\?\.status \?\? 'error'\}`;/)
  for (const [pid, token] of [[ATTACKER, 'reporter-not-firefox'], ['broken', 'reporter-check-failed'], ['odd', 'reporter-other']]) {
    const f = fixture(t, { refusalReason: () => true, onCommand: onLocate([[pid, null]]) })
    const start = await call(f.service, 'POST', '/v1/recording/start', {})
    await f.drainCommands()
    assert.equal(start.body.recording.reporterRefusal, token)
    const reason = start.body?.reason || start.body?.recording?.error || start.body?.status  // the HUD's pick, pinned above
    assert.equal(RecordingHud.describeRecordingError(reason), RecordingHud.RECORDING_HUD_COPY.reasonNoWindow, token)
  }
})

test('RECHUD (가) env wiring: only EGDESK_RECORDING_REFUSAL_REASON=on enables it; other env values and throwing option stay off byte-for-byte', { timeout: 15_000 }, async t => {
  const saved = process.env.EGDESK_RECORDING_REFUSAL_REASON
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_RECORDING_REFUSAL_REASON; else process.env.EGDESK_RECORDING_REFUSAL_REASON = saved })
  process.env.EGDESK_RECORDING_REFUSAL_REASON = 'on'
  const onFix = fixture(t, { onCommand: onLocate([[ATTACKER, null]]) })
  const onStart = await call(onFix.service, 'POST', '/v1/recording/start', {})
  await onFix.drainCommands()
  assert.equal(onStart.status, 504)
  assert.equal(onStart.body.recording.reporterRefusal, 'reporter-not-firefox')
  assert.equal((await call(onFix.service, 'GET', '/v1/recording')).body.last.reporterRefusal, 'reporter-not-firefox')

  for (const val of ['1', 'true', 'ON', 'off', '']) {
    process.env.EGDESK_RECORDING_REFUSAL_REASON = val
    const f = fixture(t, { onCommand: onLocate([[ATTACKER, null]]) })
    const start = await call(f.service, 'POST', '/v1/recording/start', {})
    await f.drainCommands()
    assert.equal(start.status, 504, `env=${val}`)
    assert.equal(start.raw, JSON.stringify(oldNoWindowAck(start.body.recording)), `env=${val} start bytes`)
    const get = await call(f.service, 'GET', '/v1/recording')
    assert.equal(JSON.stringify(get.body.last), JSON.stringify(oldNoWindowAck(start.body.recording).recording), `env=${val} GET last bytes`)
  }

  delete process.env.EGDESK_RECORDING_REFUSAL_REASON
  const throwing = fixture(t, { refusalReason: () => { throw new Error('flag-read-failed') }, onCommand: onLocate([[ATTACKER, null]]) })
  const tStart = await call(throwing.service, 'POST', '/v1/recording/start', {})
  await throwing.drainCommands()
  assert.equal(tStart.status, 504)
  assert.equal(tStart.raw, JSON.stringify(oldNoWindowAck(tStart.body.recording)), 'throwing flag reader defaults off byte-for-byte')
})

test('RECHUD (가) end-to-end HUD controller + fake identifyReporter: flag off is byte-identical (start, GET, HUD notice); flag on exposes token on start/GET while HUD notice stays reasonNoWindow', { timeout: 15_000 }, async t => {
  const saved = process.env.EGDESK_RECORDING_REFUSAL_REASON
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_RECORDING_REFUSAL_REASON; else process.env.EGDESK_RECORDING_REFUSAL_REASON = saved })
  const makeHudFor = service => {
    const notices = []
    const lastReplies = {}
    const makeNode = tag => {
      const attrs = new Map(), listeners = new Map()
      return { tagName: tag.toUpperCase(), attrs, children: [], parentNode: null, hidden: false, disabled: false, textContent: '',
        setAttribute(k, v) { attrs.set(k, String(v)) }, getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null }, removeAttribute(k) { attrs.delete(k) },
        appendChild(c) { c.parentNode = this; this.children.push(c); return c }, querySelector() { return null },
        addEventListener(type, fn) { listeners.set(type, fn) }, remove() {} }
    }
    const doc = { createElementNS: (_ns, tag) => makeNode(tag), createElement: tag => makeNode(tag) }
    const hud = RecordingHud.createRecordingHudController({
      window: { CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } }, dispatchEvent: () => true },
      document: doc,
      now: () => 1_765_740_000_000,
      setInterval: () => ({}),
      clearInterval: () => {},
      requestUrl: sub => `http://127.0.0.1:39613${sub}`,
      fetch: async (url, init = {}) => {
        const method = init.method || 'GET'
        const body = init.body ? JSON.parse(init.body) : undefined
        const r = await call(service, method, new URL(url).pathname, body)
        lastReplies[`${method} ${new URL(url).pathname}`] = r
        return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body }
      },
      notify: msg => notices.push(msg),
    })
    hud.mount(makeNode('div'))
    hud.setEnabled(true)
    return { hud, notices, lastReplies }
  }
  const expectedNotice = RecordingHud.RECORDING_HUD_COPY.startFailed(RecordingHud.RECORDING_HUD_COPY.reasonNoWindow)

  // Flag off (env unset): start reply, GET last, and HUD notice string are byte-identical to baseline
  delete process.env.EGDESK_RECORDING_REFUSAL_REASON
  const offFix = fixture(t, { onCommand: onLocate([[ATTACKER, null]]) })
  const offHud = makeHudFor(offFix.service)
  await new Promise(r => setTimeout(r, 0))
  const offClick = await offHud.hud.click()
  await offFix.drainCommands()
  const offStart = offHud.lastReplies['POST /v1/recording/start']
  const offGet = await call(offFix.service, 'GET', '/v1/recording')
  assert.deepEqual(offClick, { ok: false, reason: 'no-window-ack' })
  assert.equal(offStart.status, 504)
  assert.equal(offStart.raw, JSON.stringify(oldNoWindowAck(offStart.body.recording, 'user')), 'flag off start bytes')
  assert.equal(JSON.stringify(offGet.body.last), JSON.stringify(oldNoWindowAck(offStart.body.recording, 'user').recording), 'flag off GET last bytes')
  assert.equal(offHud.notices.at(-1), expectedNotice, 'flag off HUD notice bytes')
  offHud.hud.destroy()

  // Flag on (env = 'on'): fake identifyReporter refusal appears on start & GET last, HUD keeps existing reasonNoWindow
  process.env.EGDESK_RECORDING_REFUSAL_REASON = 'on'
  for (const [pid, token] of [[ATTACKER, 'reporter-not-firefox'], ['broken', 'reporter-check-failed'], ['odd', 'reporter-other']]) {
    const onFix = fixture(t, { onCommand: onLocate([[pid, null]]) })
    const onHud = makeHudFor(onFix.service)
    await new Promise(r => setTimeout(r, 0))
    const onClick = await onHud.hud.click()
    await onFix.drainCommands()
    const onStart = onHud.lastReplies['POST /v1/recording/start']
    const onGet = await call(onFix.service, 'GET', '/v1/recording')
    assert.deepEqual(onClick, { ok: false, reason: 'no-window-ack' }, token)
    assert.equal(onStart.status, 504, token)
    assert.equal(onStart.body.recording.reporterRefusal, token, token)
    assert.equal(onGet.body.last.reporterRefusal, token, token)
    assert.equal(onHud.notices.at(-1), expectedNotice, `flag on HUD notice stays reasonNoWindow (${token})`)
    onHud.hud.destroy()
  }
})
