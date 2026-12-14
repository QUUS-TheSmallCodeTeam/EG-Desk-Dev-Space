// Lane P6S-b: step log (recording timeline) safety and cleanup tests.
// File name is a temporary name (임시 이름).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import {
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  REDACTED_VALUE,
  SCREEN_RECORDING_FLAG,
  buildTimelineEntry,
  createLineRedactionBuffer,
  isRecordingActiveState,
  isRecordingStopState,
  normalizeRecordingSessionEvent,
  sanitizeText,
  sanitizeUrl,
} from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs'
import {
  PENDING_MAX_AGE_MS,
  createRecordingTimelineController,
  isChromeRecordingTimelineEnabled,
} from '../overlay/resources/EGDeskRecordingTimeline.sys.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'

const ON_ENV = { [SCREEN_RECORDING_FLAG]: 'on', [RECORDING_TIMELINE_FLAG]: 'on' }
const REC_ID = 'rec-20261215040000-a1b2c3'

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function httpCall(service, method, urlPath, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  Object.assign(req, {
    method,
    url: urlPath,
    headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
  })
  const res = {
    headers: {},
    status: 200,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h) },
    end(t) { this.body = t ? JSON.parse(t) : null; this.writableEnded = true },
  }
  return service.handleHttp(req, res, new URL(urlPath, 'http://127.0.0.1:39218')).then(handled => ({ handled, status: res.status, body: res.body }))
}

/** Fake chrome world that counts every attachment so leaks are visible. */
function makeChromeWorld({ fetchImpl, layerSwap = false } = {}) {
  const counts = { actorAcquire: 0, actorRelease: 0, observerCreated: 0, observerDestroyed: 0, ioWrites: 0 }
  const winListeners = new Map()
  const fakeWindow = {
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, new Set()); winListeners.get(type).add(fn) },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    dispatch(type) { for (const fn of [...(winListeners.get(type) || [])]) fn({ type }) },
    listenerCount() { let n = 0; for (const set of winListeners.values()) n += set.size; return n },
    setTimeout,
    clearTimeout,
  }
  const makeLayer = () => {
    const listeners = new Map()
    return {
      nodeType: 1,
      listeners,
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
      count() { let n = 0; for (const set of listeners.values()) n += set.size; return n },
    }
  }
  const layer = makeLayer()
  const otherLayer = makeLayer()
  let lookups = 0
  const fakeDoc = {
    // Same object every time (unless layerSwap: later lookups return a different object,
    // which proves detach uses the object it attached to rather than a fresh lookup).
    getElementById: () => { lookups += 1; return layerSwap && lookups > 1 ? otherLayer : layer },
    querySelectorAll: () => [],
  }
  const posted = []
  const ctrl = createRecordingTimelineController({
    window: fakeWindow,
    document: fakeDoc,
    IOUtils: { makeDirectory: async () => { counts.ioWrites += 1 }, write: async () => { counts.ioWrites += 1 } },
    fetch: fetchImpl === undefined ? (async (_u, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 } }) : fetchImpl,
    now: () => world.clock,
    isEnabled: () => world.enabled,
    ensureActor: () => { counts.actorAcquire += 1; return true },
    releaseActor: () => { counts.actorRelease += 1 },
    createNetworkObserver: () => {
      counts.observerCreated += 1
      return { destroy() { counts.observerDestroyed += 1 } }
    },
  })
  const world = { ctrl, counts, fakeWindow, layer, otherLayer, posted, clock: 1_765_740_000_000, enabled: true }
  return world
}

function startEvent(dir, extra = {}) {
  return { state: 'started', id: REC_ID, startedAtMs: 1_765_740_000_000, dir, ...extra }
}

// ── 9. Shared state contract ───────────────────────────────────────────────

test('state contract: only started starts; recording/failed/error/cancelled/idle/finished/stopped/unknown/missing stop', () => {
  assert.equal(isRecordingActiveState('started'), true)
  assert.equal(isRecordingActiveState(' Started '), true)
  for (const v of ['recording', 'failed', 'error', 'cancelled', 'idle', 'finished', 'stopped', 'paused', 'weird', '', undefined, null, 1]) {
    assert.equal(isRecordingActiveState(v), false, String(v))
    assert.equal(isRecordingStopState(v), true, String(v))
  }
  // P6a field `state` and contract field `status` are both read; `status` takes precedence when present.
  assert.equal(normalizeRecordingSessionEvent({ status: 'started', id: REC_ID, userInitiated: true }).state, 'started')
  assert.equal(normalizeRecordingSessionEvent({ status: 'started', id: REC_ID, userInitiated: true }).userInitiated, true)
  assert.equal(normalizeRecordingSessionEvent({ state: 'started', id: REC_ID, userInitiated: false }).userInitiated, false)
  assert.equal(normalizeRecordingSessionEvent({ status: 'started', state: 'recording', id: REC_ID }).state, 'started')
  assert.equal(normalizeRecordingSessionEvent({ status: 'stopped', state: 'started', id: REC_ID }).state, 'stopped')
  assert.equal(isRecordingActiveState(normalizeRecordingSessionEvent({ status: null, state: 'started', id: REC_ID }).state), false)
  assert.equal(isRecordingActiveState(normalizeRecordingSessionEvent({ id: REC_ID }).state), false)
})

test('state contract (bridge): "recording" does not open a file; "failed" and unknown values close an open session', async t => {
  const dir = tmpDir(t, 'egd-tl-state-')
  const svc = createRecordingTimelineService({ env: ON_ENV })
  const notStart = await svc.onRecordingEvent({ type: 'recording', state: 'recording', id: REC_ID, startedAtMs: 1, dir })
  assert.equal(notStart.ok, false)
  assert.equal(svc.active(), false)
  assert.equal(fs.existsSync(path.join(dir, `${REC_ID}.timeline.jsonl`)), false)

  for (const stopValue of ['failed', 'error', 'cancelled', 'idle', 'finished', 'something-new', undefined]) {
    const open = await svc.onRecordingEvent({ type: 'recording', status: 'started', id: REC_ID, startedAtMs: 1, dir, userInitiated: false })
    assert.equal(open.ok, true)
    assert.equal(svc.active(), true)
    const closed = await svc.onRecordingEvent({ type: 'recording', state: stopValue, id: REC_ID, dir })
    assert.equal(closed.ok, true, `stop value ${stopValue}`)
    assert.equal(svc.active(), false)
  }
})

test('state contract (chrome): "recording" does not start; any non-started value stops and detaches', async t => {
  const dir = tmpDir(t, 'egd-tl-cstate-')
  const w = makeChromeWorld()
  const r1 = await w.ctrl.onRecordingEvent({ state: 'recording', id: REC_ID, startedAtMs: 1, dir }, 'bridge')
  assert.equal(w.ctrl.active(), false)
  assert.notEqual(r1.ok, true)
  assert.equal(w.counts.actorAcquire, 0)
  for (const stopValue of ['error', 'cancelled', 'unknown-value']) {
    await w.ctrl.onRecordingEvent(startEvent(dir), 'bridge')
    assert.equal(w.ctrl.active(), true)
    await w.ctrl.onRecordingEvent({ state: stopValue, id: REC_ID }, 'bridge')
    assert.equal(w.ctrl.active(), false)
    assert.deepEqual(w.ctrl.attachments(), { networkObserver: 0, deskListeners: 0, canvasObserver: 0, parentController: 0, sessionUnload: 0 })
  }
  assert.equal(w.counts.actorAcquire, w.counts.actorRelease)
})

// ── 4. Flag gate: master flag required; off attaches nothing ───────────────

test('flag gate: egdesk.screenRecording pref alone is not the master flag; env or bridge capability is', () => {
  const prefs = (map) => ({
    PREF_STRING: 32,
    getPrefType: k => (k in map ? 32 : 0),
    getStringPref: k => map[k] ?? '',
  })
  const bothPrefs = prefs({ 'egdesk.screenRecording': 'on', 'egdesk.recordingTimeline': 'on' })
  assert.equal(isChromeRecordingTimelineEnabled({ prefs: bothPrefs, env: {} }), false)
  assert.equal(isChromeRecordingTimelineEnabled({ prefs: bothPrefs, env: {}, bridgeCapabilities: { screenRecording: false } }), false)
  assert.equal(isChromeRecordingTimelineEnabled({ prefs: prefs({ 'egdesk.recordingTimeline': 'on' }), env: {}, bridgeCapabilities: { screenRecording: true } }), true)
  assert.equal(isChromeRecordingTimelineEnabled({ prefs: prefs({ 'egdesk.recordingTimeline': 'on' }), env: { [SCREEN_RECORDING_FLAG]: 'on' } }), true)
  // Master on but timeline flag off -> off
  assert.equal(isChromeRecordingTimelineEnabled({ prefs: prefs({}), env: { [SCREEN_RECORDING_FLAG]: 'on' } }), false)
})

test('flag off: a started event attaches zero actors, zero NetworkObservers, zero listeners', async t => {
  const dir = tmpDir(t, 'egd-tl-off-')
  const w = makeChromeWorld()
  w.enabled = false
  w.ctrl.attachWindowListeners()
  assert.equal(w.fakeWindow.listenerCount(), 0)
  const res = await w.ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'disabled')
  assert.equal(w.counts.actorAcquire, 0)
  assert.equal(w.counts.observerCreated, 0)
  assert.equal(w.layer.count(), 0)
  assert.equal(w.fakeWindow.listenerCount(), 0)
  assert.equal(w.posted.length, 0)
  assert.deepEqual(w.ctrl.attachments(), { networkObserver: 0, deskListeners: 0, canvasObserver: 0, parentController: 0, sessionUnload: 0 })
})

test('flag off (default controller deps): ChromeUtils is never asked to register the actor', async t => {
  const dir = tmpDir(t, 'egd-tl-off2-')
  const calls = []
  const prevChromeUtils = globalThis.ChromeUtils
  globalThis.ChromeUtils = {
    importESModule: (uri) => { calls.push(['import', uri]); return { ActorManagerParent: { addJSWindowActors: () => calls.push(['register']) }, NetworkObserver: class { destroy() {} } } },
    unregisterWindowActor: () => calls.push(['unregister']),
  }
  t.after(() => { globalThis.ChromeUtils = prevChromeUtils })
  const ctrl = createRecordingTimelineController({
    window: { addEventListener() { calls.push(['win-listener']) }, removeEventListener() {}, setTimeout, clearTimeout },
    document: { getElementById: () => null, querySelectorAll: () => [] },
    fetch: async () => ({ ok: true, status: 200 }),
    prefs: { PREF_STRING: 32, getPrefType: () => 32, getStringPref: () => 'on' }, // both prefs 'on'
    env: {}, // master env off, no capability
  })
  const res = await ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.equal(res.reason, 'disabled')
  assert.deepEqual(calls, [])
})

test('flag on (default controller deps): actor registered on start and unregistered on stop', async t => {
  const dir = tmpDir(t, 'egd-tl-actor-')
  const calls = []
  const prevChromeUtils = globalThis.ChromeUtils
  globalThis.ChromeUtils = {
    importESModule: () => ({ ActorManagerParent: { addJSWindowActors: (spec) => calls.push(['register', Object.keys(spec)[0]]) } }),
    unregisterWindowActor: (name) => calls.push(['unregister', name]),
  }
  t.after(() => { globalThis.ChromeUtils = prevChromeUtils })
  const ctrl = createRecordingTimelineController({
    window: { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    document: { getElementById: () => null, querySelectorAll: () => [] },
    fetch: async () => ({ ok: true, status: 200 }),
    isEnabled: () => true,
    createNetworkObserver: () => ({ destroy() {} }),
  })
  await ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.deepEqual(calls, [['register', 'EGDeskRecordingTimeline']])
  await ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'bridge')
  assert.deepEqual(calls, [['register', 'EGDeskRecordingTimeline'], ['unregister', 'EGDeskRecordingTimeline']])
})

test('flag off (bridge): runWatch is returned as-is (no Proxy); flag on: methods are bound once', () => {
  const inner = { observeOutput() {}, noteExit() { return this } }
  const off = createRecordingTimelineService({ env: { [RECORDING_TIMELINE_FLAG]: 'on' } })
  assert.equal(off.wrapTerminalRunWatch(inner), inner)
  const on = createRecordingTimelineService({ env: ON_ENV })
  const wrapped = on.wrapTerminalRunWatch(inner)
  assert.notEqual(wrapped, inner)
  assert.equal(wrapped.noteExit, wrapped.noteExit)
  assert.equal(wrapped.observeOutput, wrapped.observeOutput)
  assert.equal(wrapped.noteExit(), inner)
})

// ── 5/6. Bridge responses: 404 stops; 409 never falls back to local writes ─

test('bridge 404: the session stops (observer destroyed, listeners removed, actor released) and is not restarted for that id', async t => {
  const dir = tmpDir(t, 'egd-tl-404-')
  let posts = 0
  const w = makeChromeWorld({ fetchImpl: async () => { posts += 1; return { ok: false, status: 404 } } })
  await w.ctrl.onRecordingEvent(startEvent(dir), 'dom')
  assert.equal(w.ctrl.active(), true)
  assert.equal(w.layer.count(), 2)
  await w.ctrl.flush()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(w.ctrl.active(), false)
  assert.equal(w.counts.observerDestroyed, w.counts.observerCreated)
  assert.equal(w.layer.count(), 0)
  assert.equal(w.counts.actorRelease, w.counts.actorAcquire)
  assert.deepEqual(w.ctrl.attachments(), { networkObserver: 0, deskListeners: 0, canvasObserver: 0, parentController: 0, sessionUnload: 0 })
  const again = await w.ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.equal(again.ok, false)
  assert.equal(again.reason, 'bridge-off')
  assert.equal(w.counts.actorAcquire, 1)
  assert.equal(w.counts.ioWrites, 0)
  assert.ok(posts >= 1)
})

test('bridge 409 first (DOM event before bridge session): no local write; entries wait in memory and reach the bridge once it opens', async t => {
  const dir = tmpDir(t, 'egd-tl-409-')
  let bridgeOpen = false
  const posted = []
  const w = makeChromeWorld({
    fetchImpl: async (_u, init) => {
      const body = JSON.parse(init.body)
      if (!bridgeOpen) return { ok: false, status: 409 }
      posted.push(body)
      return { ok: true, status: 200 }
    },
  })
  await w.ctrl.onRecordingEvent(startEvent(dir), 'dom')
  w.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { text: 'first' } })
  await w.ctrl.flush()
  assert.equal(w.ctrl.status().writerMode, 'auto')
  assert.ok(w.ctrl.status().pending >= 2)
  assert.equal(w.counts.ioWrites, 0)
  assert.equal(fs.readdirSync(dir).length, 0)

  bridgeOpen = true
  w.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { text: 'second' } })
  await w.ctrl.flush()
  assert.equal(w.ctrl.status().writerMode, 'bridge')
  assert.equal(w.ctrl.status().pending, 0)
  const kinds = posted.flatMap(b => b.events).map(e => `${e.kind}:${e.data?.text ?? ''}`)
  assert.deepEqual(kinds, ['recording.start:', 'console:first', 'console:second'])
  await w.ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'dom')
  assert.equal(w.counts.ioWrites, 0)
  assert.equal(fs.readdirSync(dir).length, 0)
})

test('bridge 409 that never clears: entries are dropped after the wait, and on stop; nothing is written locally', async t => {
  const dir = tmpDir(t, 'egd-tl-409b-')
  const w = makeChromeWorld({ fetchImpl: async () => ({ ok: false, status: 409 }) })
  await w.ctrl.onRecordingEvent(startEvent(dir), 'dom')
  await w.ctrl.flush()
  assert.ok(w.ctrl.status().pending >= 1)
  w.clock += PENDING_MAX_AGE_MS + 1
  w.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { text: 'late' } })
  await w.ctrl.flush()
  assert.equal(w.ctrl.status().pending, 0)
  w.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { text: 'later' } })
  const stop = await w.ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'dom')
  assert.equal(stop.ok, true)
  assert.ok(stop.dropped >= 3)
  assert.equal(w.counts.ioWrites, 0)
  assert.equal(fs.readdirSync(dir).length, 0)
})

test('no bridge (fetch unavailable / unreachable): nothing records and nothing is written locally', async t => {
  const dir = tmpDir(t, 'egd-tl-nobridge-')
  const w = makeChromeWorld({ fetchImpl: async () => { throw new Error('ECONNREFUSED') } })
  await w.ctrl.onRecordingEvent(startEvent(dir), 'dom')
  await w.ctrl.flush()
  const stop = await w.ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'dom')
  assert.equal(stop.ok, true)
  assert.equal(w.counts.ioWrites, 0)
  assert.equal(fs.readdirSync(dir).length, 0)
})

// ── 7. Cleanup after stop ──────────────────────────────────────────────────

test('stop: listeners are removed from the exact object they were attached to, even if the layer lookup changes', async t => {
  const dir = tmpDir(t, 'egd-tl-swap-')
  const w = makeChromeWorld({ layerSwap: true })
  await w.ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.equal(w.layer.count(), 2)
  await w.ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'bridge')
  assert.equal(w.layer.count(), 0)
  assert.equal(w.otherLayer.count(), 0)
})

test('window unload during a session stops it: NetworkObserver destroyed, actor released, unload listener gone', async t => {
  const dir = tmpDir(t, 'egd-tl-unload-')
  const w = makeChromeWorld()
  await w.ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.equal(w.ctrl.attachments().sessionUnload, 1)
  assert.equal(w.fakeWindow.listenerCount(), 1)
  w.fakeWindow.dispatch('unload')
  await new Promise(r => setTimeout(r, 5))
  assert.equal(w.ctrl.active(), false)
  assert.equal(w.counts.observerDestroyed, 1)
  assert.equal(w.counts.actorRelease, 1)
  assert.equal(w.layer.count(), 0)
  assert.equal(w.fakeWindow.listenerCount(), 0)
})

test('repeated start/stop cycles leave nothing attached (no listener or actor leak)', async t => {
  const dir = tmpDir(t, 'egd-tl-cycle-')
  const w = makeChromeWorld()
  for (let i = 0; i < 5; i++) {
    const id = `rec-20261215040000-c0ffe${i}`
    await w.ctrl.onRecordingEvent({ state: 'started', id, startedAtMs: 1, dir }, 'bridge')
    await w.ctrl.onRecordingEvent({ state: 'stopped', id }, 'bridge')
  }
  assert.equal(w.layer.count(), 0)
  assert.equal(w.fakeWindow.listenerCount(), 0)
  assert.equal(w.counts.actorAcquire, 5)
  assert.equal(w.counts.actorRelease, 5)
  assert.equal(w.counts.observerCreated, w.counts.observerDestroyed)
})

// ── 1. Terminal output: counts only ────────────────────────────────────────

test('terminal output: only bytes and line counts are stored, never text (string or Buffer chunks)', async t => {
  const dir = tmpDir(t, 'egd-tl-term-')
  const svc = createRecordingTimelineService({ env: ON_ENV })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs: Date.now(), dir })
  const watch = svc.wrapTerminalRunWatch({ observeOutput() {} })
  watch.observeOutput('t1', 'export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\nls -la\n')
  watch.observeOutput('t1', Buffer.from('mysql -u root -phunter2 production_db\n'))
  watch.observeOutput('t1', Buffer.from('partial line no newline'))
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  const raw = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8')
  assert.doesNotMatch(raw, /AWS_SECRET|wJalrXUtnFEMI|EXAMPLEKEY|ls -la|mysql|hunter2|production_db|partial line/)
  const rows = raw.split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.kind === 'terminal.output')
  assert.equal(rows.length, 3)
  for (const r of rows) {
    assert.deepEqual(Object.keys(r.data).sort(), ['bytes', 'lines', 'sessionId'])
  }
  assert.deepEqual(rows.map(r => r.data.lines), [2, 1, 0])
  assert.equal(rows[2].data.bytes, Buffer.byteLength('partial line no newline'))
})

// ── 3. URL masking cases ───────────────────────────────────────────────────

test('URL: origin + masked path only; query, fragment, userinfo, reset/webhook tokens, emails, file:// home are hidden', () => {
  const cases = [
    ['https://user:pw@shop.example.com/cart?coupon=SAVE10&session=abc#step=2', 'https://shop.example.com/cart'],
    ['https://example.com/reset-password/abc123def456ghi789', `https://example.com/reset-password/${REDACTED_VALUE}`],
    ['https://example.com/auth/reset/Zx9Kq2LmN8pR4sT6vW1y', `https://example.com/auth/reset/${REDACTED_VALUE}`],
    [['https://hooks.slack.com/services', 'T024BE7LD', 'B01ABCDEF', 'abcDEF123ghiJKL456mnoPQR'].join('/'), `https://hooks.slack.com/services/${REDACTED_VALUE}/${REDACTED_VALUE}/${REDACTED_VALUE}`],
    ['https://discord.com/api/webhooks/123456789012345678/AbC9dEf_ghIJ-KLmn0pQrStUvWxYz12345', `https://discord.com/api/webhooks/${REDACTED_VALUE}/${REDACTED_VALUE}`],
    ['https://example.com/u/550e8400-e29b-41d4-a716-446655440000/settings', `https://example.com/u/${REDACTED_VALUE}/settings`],
    ['https://example.com/users/alice@example.com/profile', `https://example.com/users/${REDACTED_VALUE}/profile`],
    ['https://docs.example.com/guide/getting-started/installation', 'https://docs.example.com/guide/getting-started/installation'],
    ['file:///Users/alice/Documents/tax-2026.pdf', 'file:///~/Documents/tax-2026.pdf'],
    ['file:///home/bob/notes.txt', 'file:///~/notes.txt'],
    ['file:///C:/Users/carol/Desktop/a.html', 'file:///~/Desktop/a.html'],
  ]
  for (const [input, expected] of cases) {
    const out = sanitizeUrl(input)
    assert.equal(out.url, expected, input)
    assert.doesNotMatch(out.url, /[?#]/)
  }
  assert.equal(sanitizeUrl('https://shop.example.com/cart?coupon=1').queryRedacted, true)
  assert.equal(sanitizeUrl('https://example.com/reset-password/abc123def456ghi789').pathRedacted, true)
  // Idempotent: sanitizing an already-sanitized URL keeps [REDACTED] literal (not percent-encoded)
  const once = sanitizeUrl('https://example.com/reset-password/abc123def456ghi789').url
  assert.equal(sanitizeUrl(once).url, once)
})

// ── 2. Text redaction: high-entropy rules and chunk boundaries ─────────────

test('text: AWS secret key, private key block, DB password forms, and connection strings are redacted; plain titles stay', () => {
  const aws = sanitizeText('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')
  assert.doesNotMatch(aws.text, /wJalrXUtnFEMI|EXAMPLEKEY/)
  const bare = sanitizeText('copied wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY into notes')
  assert.doesNotMatch(bare.text, /wJalrXUtnFEMI|EXAMPLEKEY/)
  assert.equal(bare.redacted, true)

  const pem = sanitizeText('key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAx\nabcdef\n-----END RSA PRIVATE KEY-----\ndone')
  assert.doesNotMatch(pem.text, /MIIEpAIBAAKCAQEAx|abcdef|BEGIN RSA/)
  assert.match(pem.text, /done$/)
  const cut = sanitizeText('-----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNzaC1rZXktdjEAAAAA')
  assert.doesNotMatch(cut.text, /b3BlbnNzaC1rZXktdjEAAAAA/)

  const db = sanitizeText('DB_PASSWORD=hunter2 PGPASSWORD=s3cr3t MYSQL_PWD="pa55" --password hunter3')
  assert.doesNotMatch(db.text, /hunter2|s3cr3t|pa55|hunter3/)
  const conn = sanitizeText('connect postgres://admin:Sup3rS3cret@db.internal:5432/prod?sslmode=require now')
  assert.doesNotMatch(conn.text, /admin|Sup3rS3cret|sslmode/)
  assert.match(conn.text, /postgres:\/\/db\.internal:5432\/prod/)
  const mongo = sanitizeText('mongodb+srv://u:p4ssw0rdXYZ@cluster0.example.net/db')
  assert.doesNotMatch(mongo.text, /p4ssw0rdXYZ/)

  for (const title of ['Google Login - Sign in', 'Q3-Revenue-Report-2026-Final', 'EG-Desk 데스크 보드', 'rec-20261215020000-abcdef']) {
    assert.equal(sanitizeText(title).text, title)
  }
})

test('text chunks: a secret split across chunk boundaries is still redacted (line buffering), including PEM blocks', () => {
  const lines = []
  const buf = createLineRedactionBuffer({ onLine: l => lines.push(l.text) })
  buf.push('export GITHUB_TOKEN=ghp_1234567')
  buf.push('890abcdefghijXYZ\nnext AKIA')
  buf.push('IOSFODNN7EXAMPLE line\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXkt')
  buf.push('djEAAAAA\n-----END OPENSSH PRIVATE KEY-----\nAuthorization: Bearer abc')
  buf.push('def0123456789\n')
  buf.flush()
  const joined = lines.join('\n')
  assert.doesNotMatch(joined, /ghp_|1234567|890abcdefghij|AKIA|IOSFODNN7EXAMPLE|b3BlbnNzaC1rZXkt|djEAAAAA|abcdef0123456789/)
  assert.match(joined, /next \[REDACTED\] line/)
  assert.ok(lines.length >= 6)
  // A very long unbroken stream is cut at whitespace, bounded by maxPendingChars
  const out = []
  const small = createLineRedactionBuffer({ onLine: l => out.push(l.text), maxPendingChars: 64, maxChars: 512 })
  small.push(`${'word '.repeat(30)}`)
  assert.ok(small.pendingChars() <= 64)
})

test('bridge ingest re-sanitizes every string from chrome (secrets inside data are redacted on disk)', async t => {
  const dir = tmpDir(t, 'egd-tl-ingest-')
  const svc = createRecordingTimelineService({ env: ON_ENV })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs: Date.now(), dir })
  const res = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { source: 'browser', cardId: 'card-1', kind: 'console', data: { text: 'token=abc123secret Bearer qwertyuiop123456', url: 'https://x.test/reset/Zx9Kq2LmN8pR4sT6vW1y?code=999999' } },
      { source: 'desk', cardId: 'card-1', kind: 'step.start', data: { element: { label: 'AKIAIOSFODNN7EXAMPLE' }, list: ['wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'] } },
    ],
  })
  assert.equal(res.status, 200)
  assert.equal(res.body.accepted, 2)
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  const raw = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8')
  assert.doesNotMatch(raw, /abc123secret|qwertyuiop123456|Zx9Kq2LmN8pR4sT6vW1y|999999|AKIAIOSFODNN7EXAMPLE|wJalrXUtnFEMI/)
  assert.match(raw, /https:\/\/x\.test\/reset\/\[REDACTED\]/)
})

test('buildTimelineEntry sanitizes strings in data for every caller', () => {
  const e = buildTimelineEntry({ startedAtMs: 0, wallMs: 1, source: 'agent', kind: 'x', data: { note: 'DB_PASSWORD=hunter2', nested: { url: 'https://a.test/p?t=1', file: 'file:///Users/alice/docs/a.pdf?k=1' } } })
  assert.equal(e.data.note, `DB_PASSWORD=${REDACTED_VALUE}`)
  assert.equal(e.data.nested.url, 'https://a.test/p')
  assert.equal(e.data.nested.file, 'file:///~/docs/a.pdf')
})

test('text & URL edge cases: slash-leading AWS secret, ASIA key, mysql -p<pass>, file:// in text, blob: URL', () => {
  const slashAws = sanitizeText('secret /JalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY here')
  assert.doesNotMatch(slashAws.text, /JalrXUtnFEMI|EXAMPLEKEY/)
  assert.equal(slashAws.redacted, true)
  assert.equal(sanitizeText('path /Users/alice/Documents/Q3-Revenue-Report-2026-Final').text, 'path /Users/alice/Documents/Q3-Revenue-Report-2026-Final')

  const sts = sanitizeText('key ASIAIOSFODNN7EXAMPLE used')
  assert.doesNotMatch(sts.text, /ASIAIOSFODNN7EXAMPLE/)

  const mysql = sanitizeText('mysql -u root -phunter2 production_db')
  assert.doesNotMatch(mysql.text, /hunter2/)
  assert.equal(sanitizeText('mkdir -p build/output').text, 'mkdir -p build/output')

  const fileInText = sanitizeText('opened file:///Users/alice/Documents/tax.pdf?token=abc#p=1')
  assert.equal(fileInText.text, 'opened file:///~/Documents/tax.pdf')

  const blob = sanitizeUrl('blob:https://example.com/550e8400-e29b-41d4-a716-446655440000')
  assert.equal(blob.url, `blob:https://example.com/${REDACTED_VALUE}`)
})

test('no bridge (fetch explicitly null) and large 409 backlog (>200) chunking without local writes', async t => {
  const dir = tmpDir(t, 'egd-tl-chunk-')
  const wNull = makeChromeWorld({ fetchImpl: null })
  t.after(() => wNull.ctrl.destroy())
  await wNull.ctrl.onRecordingEvent(startEvent(dir), 'dom')
  await wNull.ctrl.flush()
  const stopNull = await wNull.ctrl.onRecordingEvent({ status: 'stopped', id: REC_ID }, 'dom')
  assert.equal(stopNull.ok, true)
  assert.ok(stopNull.dropped >= 1)
  assert.equal(wNull.counts.ioWrites, 0)
  assert.equal(fs.readdirSync(dir).length, 0)

  let open = false
  const batches = []
  const wChunk = makeChromeWorld({
    fetchImpl: async (_u, init) => {
      if (!open) return { ok: false, status: 409 }
      batches.push(JSON.parse(init.body).events)
      return { ok: true, status: 200 }
    },
  })
  t.after(() => wChunk.ctrl.destroy())
  await wChunk.ctrl.onRecordingEvent(startEvent(dir, { userInitiated: true }), 'dom')
  for (let i = 0; i < 230; i++) {
    wChunk.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { text: `msg-${i}` } })
  }
  await wChunk.ctrl.flush()
  assert.equal(wChunk.ctrl.status().pending, 231)
  open = true
  await wChunk.ctrl.flush()
  assert.equal(wChunk.ctrl.status().pending, 0)
  assert.equal(batches.length, 2)
  assert.equal(batches[0].length, 200)
  assert.equal(batches[1].length, 31)
  assert.equal(batches[0][0].data.userInitiated, true)
  assert.equal(batches[0][1].data.text, 'msg-0')
  assert.equal(batches[1][30].data.text, 'msg-229')
  await wChunk.ctrl.onRecordingEvent({ status: 'stopped', id: REC_ID }, 'dom')
  assert.equal(wChunk.counts.ioWrites, 0)
})

test('surface & bridge wiring: master-flag gate before module import, unload cleanup, and no Proxy when bridge flag off', () => {
  const surfaceSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const fnIdx = surfaceSrc.indexOf('function ensureRecordingTimeline()')
  assert.ok(fnIdx > 0)
  const block = surfaceSrc.slice(Math.max(0, fnIdx - 700), fnIdx + 1200)
  const gateIdx = block.indexOf('isRecordingTimelineMasterOn()')
  const importIdx = block.indexOf("importESModule('chrome://userchrome/content/EGDeskRecordingTimeline.sys.mjs')")
  assert.ok(gateIdx > 0 && importIdx > gateIdx, 'master flag check must happen before importing EGDeskRecordingTimeline.sys.mjs')
  assert.match(block, /addEventListener\('unload',\s*\(\)\s*=>\s*\{[^}]*recordingTimelineController\?\.destroy\?\.\(\)/, 'surface wiring must destroy controller on window unload')
  assert.match(block, /if\s*\(recordingTimelineDomBound\s*\|\|\s*!isRecordingTimelineMasterOn\(\)\)\s*return;/, 'DOM recording listener must not attach when master flag is off')

  const bridgeSrc = fs.readFileSync(path.resolve(import.meta.dirname, './codex-bridge-server.mjs'), 'utf8')
  assert.match(bridgeSrc, /runWatch:\s*recordingTimeline\?\.enabled\?\.\(\)\s*\?\s*recordingTimeline\.wrapTerminalRunWatch\(terminalStateWatch\)\s*:\s*terminalStateWatch/, 'bridge must not wrap terminalStateWatch in a Proxy when timeline flag is off')
})
