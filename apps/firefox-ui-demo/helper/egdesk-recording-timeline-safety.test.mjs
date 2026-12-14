// Lane P6S-b: step log (recording timeline) safety and cleanup tests.
// File name is a temporary name (임시 이름).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import {
  LOCAL_FILE_ORIGIN,
  RECORDING_TIMELINE_CONSOLE_TEXT_FLAG,
  RECORDING_TIMELINE_CONSOLE_TEXT_PREF,
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  REDACTED_VALUE,
  SCREEN_RECORDING_FLAG,
  TYPING_BURST_GAP_MS,
  attributeBrowserEvent,
  buildConsoleEventData,
  buildJsErrorEventData,
  buildTimelineEntry,
  createKeyInputCoalescer,
  createLineRedactionBuffer,
  describeTouchedElement,
  isRecordingActiveState,
  isRecordingStopState,
  isRecordingTimelineConsoleTextEnabled,
  isRecordingTimelineEnabled,
  isSensitiveElementInfo,
  isTypingBoundaryKey,
  normalizeRecordingSessionEvent,
  parseFiniteInt,
  resolveConsoleMessageWallMs,
  sanitizeText,
  sanitizeUrl,
  tokenizeFieldIdentifier,
} from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs'
import {
  PENDING_MAX_AGE_MS,
  createRecordingTimelineController,
  isChromeRecordingTimelineConsoleTextEnabled,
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
  w.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { level: 'log', lineNumber: 1, text: 'first' } })
  await w.ctrl.flush()
  assert.equal(w.ctrl.status().writerMode, 'auto')
  assert.ok(w.ctrl.status().pending >= 2)
  assert.equal(w.counts.ioWrites, 0)
  assert.equal(fs.readdirSync(dir).length, 0)

  bridgeOpen = true
  w.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { level: 'warn', lineNumber: 2, text: 'second' } })
  await w.ctrl.flush()
  assert.equal(w.ctrl.status().writerMode, 'bridge')
  assert.equal(w.ctrl.status().pending, 0)
  const sentEvents = posted.flatMap(b => b.events)
  const kinds = sentEvents.map(e => `${e.kind}:${e.data?.level ?? ''}:${e.data?.lineNumber ?? ''}:${e.data?.textLength ?? ''}`)
  assert.deepEqual(kinds, ['recording.start:::', 'console:log:1:5', 'console:warn:2:6'])
  assert.ok(sentEvents.every(e => !Object.hasOwn(e.data || {}, 'text')), 'console body text must be omitted by default')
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

test('URL: origin + masked path only; query, fragment, userinfo, reset/webhook tokens, emails, and all file:// paths/names/scheme are hidden', () => {
  const cases = [
    ['https://user:pw@shop.example.com/cart?coupon=SAVE10&session=abc#step=2', 'https://shop.example.com/cart'],
    ['https://example.com/reset-password/abc123def456ghi789', `https://example.com/reset-password/${REDACTED_VALUE}`],
    ['https://example.com/auth/reset/Zx9Kq2LmN8pR4sT6vW1y', `https://example.com/auth/reset/${REDACTED_VALUE}`],
    [['https://hooks.slack.com/services', 'T024BE7LD', 'B01ABCDEF', 'abcDEF123ghiJKL456mnoPQR'].join('/'), `https://hooks.slack.com/services/${REDACTED_VALUE}/${REDACTED_VALUE}/${REDACTED_VALUE}`],
    ['https://discord.com/api/webhooks/123456789012345678/AbC9dEf_ghIJ-KLmn0pQrStUvWxYz12345', `https://discord.com/api/webhooks/${REDACTED_VALUE}/${REDACTED_VALUE}`],
    ['https://example.com/u/550e8400-e29b-41d4-a716-446655440000/settings', `https://example.com/u/${REDACTED_VALUE}/settings`],
    ['https://example.com/users/alice@example.com/profile', `https://example.com/users/${REDACTED_VALUE}/profile`],
    ['https://docs.example.com/guide/getting-started/installation', 'https://docs.example.com/guide/getting-started/installation'],
    ['file:///Users/alice/Documents/tax-2026.pdf', '[local-file:.pdf]'],
    ['file:///home/bob/notes.txt', '[local-file:.txt]'],
    ['file:///C:/Users/carol/Desktop/a.html', '[local-file:.html]'],
    ['file:///private/tmp/egd-round-20261215/h0cstep/fixtures/h0cstep-fixture.html?token=abc#frag', '[local-file:.html]'],
    ['file:///var/folders/ab/cd/T/report.pdf', '[local-file:.pdf]'],
    ['file:///Volumes/SecretDrive/ClientA/plan.docx', '[local-file:.docx]'],
    ['file:///C:/Windows/System32/drivers/etc/hosts', '[local-file]'],
    ['file://fileserver/private/share/budget.xlsx', '[local-file:.xlsx]'],
    ['file:///Users/alice', '[local-file]'],
    ['file:///Users/alice.smith', '[local-file]'],
    ['file:///private/tmp/dir/', '[local-file]'],
    ['file:///private/tmp/.env', '[local-file]'],
    ['file:///private/tmp/Zx9Kq2LmN8pR4sT6vW1y.txt', '[local-file:.txt]'],
  ]
  for (const [input, expected] of cases) {
    const out = sanitizeUrl(input)
    assert.equal(out.url, expected, input)
    assert.doesNotMatch(out.url, /[?#]/)
    if (input.startsWith('file://')) {
      assert.equal(out.origin, LOCAL_FILE_ORIGIN, input)
      assert.equal(out.path, null, input)
      assert.equal(out.pathRedacted, true, input)
      assert.doesNotMatch(out.url, /file:\/\/|Users|alice|smith|Documents|tax-2026|home|bob|notes|Desktop|carol|private\/tmp|h0cstep|var\/folders|report|Volumes|SecretDrive|plan|System32|hosts|fileserver|budget|Zx9Kq2|\.env/i, input)
    }
  }
  const localRes = sanitizeUrl('file:///private/tmp/h0cstep/h0cstep-fixture.html')
  assert.equal(localRes.pathRedacted, true)
  assert.equal(localRes.origin, LOCAL_FILE_ORIGIN)
  assert.equal(localRes.path, null)
  assert.equal(localRes.url, '[local-file:.html]')
  assert.equal(sanitizeUrl('file:///h0cstep-fixture.html').url, '[local-file:.html]')
  assert.equal(sanitizeUrl(`file:///${REDACTED_VALUE}`).url, '[local-file]')
  assert.equal(sanitizeUrl('file:///private%2Ftmp%2Fsecret%2Fdoc.txt').url, '[local-file:.txt]')
  assert.equal(sanitizeUrl('file://').url, '[local-file]')
  assert.equal(sanitizeUrl('file:///').url, '[local-file]')
  assert.equal(sanitizeUrl('[local-file:.html]').url, '[local-file:.html]')
  assert.equal(sanitizeUrl('https://shop.example.com/cart?coupon=1').queryRedacted, true)
  assert.equal(sanitizeUrl('https://example.com/reset-password/abc123def456ghi789').pathRedacted, true)
  // Idempotent: sanitizing an already-sanitized URL keeps [REDACTED] and [local-file:.ext] literal
  const once = sanitizeUrl('https://example.com/reset-password/abc123def456ghi789').url
  assert.equal(sanitizeUrl(once).url, once)
  const localOnce = sanitizeUrl('file:///Users/alice/report.pdf').url
  assert.equal(sanitizeUrl(localOnce).url, localOnce)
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
  assert.equal(e.data.nested.file, '[local-file:.pdf]')
  assert.doesNotMatch(e.data.nested.file, /file:\/\/|Users|alice|docs|a\.pdf/i)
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
  assert.equal(fileInText.text, 'opened [local-file:.pdf]')
  assert.doesNotMatch(fileInText.text, /file:\/\/|Users|alice|Documents|tax/i)

  const tmpFileInText = sanitizeText('loaded file:///private/tmp/egd-round-20261215/h0cstep/fixtures/h0cstep-fixture.html?token=x#h')
  assert.equal(tmpFileInText.text, 'loaded [local-file:.html]')
  assert.doesNotMatch(tmpFileInText.text, /file:\/\/|private\/tmp|fixtures|h0cstep/i)

  const bareFileInText = sanitizeText('origin file:// and frame (file:///private/tmp/app.js:10:11), blob:file:///Users/bob/secret.html.')
  assert.equal(bareFileInText.text, 'origin [local-file] and frame ([local-file:.js]), blob:[local-file:.html].')
  assert.doesNotMatch(bareFileInText.text, /file:\/\/|private\/tmp|app\.js|Users|bob|secret/i)

  const blob = sanitizeUrl('blob:https://example.com/550e8400-e29b-41d4-a716-446655440000')
  assert.equal(blob.url, `blob:https://example.com/${REDACTED_VALUE}`)
  const blobFile = sanitizeUrl('blob:file:///Users/alice/secret-page.html')
  assert.equal(blobFile.url, 'blob:[local-file:.html]')
  assert.doesNotMatch(blobFile.url, /file:\/\/|Users|alice|secret-page/i)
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
    wChunk.ctrl.onBrowserActorEvent({ cardId: 'card-b1' }, { sessionId: REC_ID, source: 'browser', kind: 'console', data: { level: 'log', lineNumber: i, text: `msg-${i}` } })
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
  assert.equal(batches[0][1].data.lineNumber, 0)
  assert.equal(batches[1][30].data.lineNumber, 229)
  assert.equal(Object.hasOwn(batches[0][1].data, 'text'), false)
  assert.equal(Object.hasOwn(batches[1][30].data, 'text'), false)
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

// ── Lane TLFIX: H0CSTEP Defect Fixes & Negative Controls ───────────────────

test('TLFIX-1: bridge capabilities.recordingTimeline enables chrome timeline without prefs, and requires screenRecording master', () => {
  const emptyPrefs = { getPrefType: () => 0 }
  // Positive: both bridge capabilities true -> enabled even when chrome prefs & env are unset
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: emptyPrefs,
    env: {},
    bridgeCapabilities: { screenRecording: true, recordingTimeline: true },
  }), true)
  // Negative controls: master only, timeline only, false values, or empty capabilities -> disabled
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: emptyPrefs,
    env: {},
    bridgeCapabilities: { screenRecording: true },
  }), false)
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: emptyPrefs,
    env: {},
    bridgeCapabilities: { recordingTimeline: true },
  }), false)
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: emptyPrefs,
    env: {},
    bridgeCapabilities: { screenRecording: false, recordingTimeline: true },
  }), false)
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: emptyPrefs,
    env: {},
    bridgeCapabilities: {},
  }), false)
})

test('TLFIX-3: sensitiveField suppresses per-keystroke events (no length/timing leak) and normal typing coalesces by clear boundary rules', () => {
  let seq = 0
  const alloc = () => `step-${++seq}`
  const coalescer = createKeyInputCoalescer({ burstGapMs: TYPING_BURST_GAP_MS })
  const pwEl = { id: 'pw-field' }
  const otpEl = { id: 'otp-field' }
  const chatEl = { id: 'chat-input' }
  const urlEl = { id: 'url-input' }

  // 1) Sensitive field entered via pointerdown: 21 keydowns emit 0 lines
  coalescer.notePointerOrFormEvent({ eventType: 'pointerdown', targetRef: pwEl, targetKey: 'input#pw-field', sensitiveField: true, stepId: 'step-click-pw' })
  const pwDecisions = []
  for (let i = 0; i < 21; i++) {
    pwDecisions.push(coalescer.handleKeydown({
      targetRef: pwEl,
      targetKey: 'input#pw-field',
      sensitiveField: true,
      key: i === 20 ? 'Enter' : 'a',
      nowMs: 1000 + i * 35,
      allocStepId: alloc,
    }))
  }
  assert.equal(pwDecisions.filter(d => d.emit).length, 0, 'clicked sensitive field must emit 0 keydown lines regardless of password length')
  assert.ok(pwDecisions.every(d => d.suppressed && d.stepId === 'step-click-pw'))

  // After change event, entering again via keyboard emits at most 1 entry line, then suppresses rest
  coalescer.notePointerOrFormEvent({ eventType: 'change', targetRef: pwEl, targetKey: 'input#pw-field', sensitiveField: true, stepId: 'step-change-pw' })
  const kbFirst = coalescer.handleKeydown({ targetRef: pwEl, targetKey: 'input#pw-field', sensitiveField: true, key: 'x', nowMs: 2000, allocStepId: alloc })
  const kbSecond = coalescer.handleKeydown({ targetRef: pwEl, targetKey: 'input#pw-field', sensitiveField: true, key: 'y', nowMs: 2050, allocStepId: alloc })
  const kbThird = coalescer.handleKeydown({ targetRef: pwEl, targetKey: 'input#pw-field', sensitiveField: true, key: 'Backspace', nowMs: 2100, allocStepId: alloc })
  assert.equal(kbFirst.emit, true)
  assert.equal(kbFirst.reason, 'sensitive-entry')
  assert.equal(kbFirst.trigger, 'sensitive-input')
  assert.equal(kbSecond.emit, false)
  assert.equal(kbThird.emit, false)

  // Switching to a different sensitive element records 1 entry for the new element, then suppresses
  const otp1 = coalescer.handleKeydown({ targetRef: otpEl, targetKey: 'input#otp-field', sensitiveField: true, key: '1', nowMs: 2500, allocStepId: alloc })
  const otp2 = coalescer.handleKeydown({ targetRef: otpEl, targetKey: 'input#otp-field', sensitiveField: true, key: '2', nowMs: 2540, allocStepId: alloc })
  assert.equal(otp1.emit, true)
  assert.equal(otp1.reason, 'sensitive-entry')
  assert.equal(otp2.emit, false)

  // 2) Normal typing: 20 consecutive chars within TYPING_BURST_GAP_MS collapse into 1 burst
  const burstResults = []
  for (let i = 0; i < 20; i++) {
    burstResults.push(coalescer.handleKeydown({
      targetRef: chatEl,
      targetKey: 'textarea#chat-input',
      sensitiveField: false,
      key: i === 5 ? ' ' : i === 8 ? 'Shift' : 'a',
      nowMs: 3000 + i * 50,
      allocStepId: alloc,
    }))
  }
  assert.equal(burstResults.filter(d => d.emit).length, 1)
  assert.equal(burstResults[0].reason, 'typing-burst-start')
  assert.equal(burstResults[0].trigger, 'typing')
  assert.ok(burstResults.slice(1).every(d => !d.emit && d.stepId === burstResults[0].stepId))

  // Boundary rule (a): Enter / Escape / Tab / Ctrl+shortcut ends burst and emits its own key step
  assert.equal(isTypingBoundaryKey('Enter'), true)
  assert.equal(isTypingBoundaryKey('Escape'), true)
  assert.equal(isTypingBoundaryKey('Tab'), true)
  assert.equal(isTypingBoundaryKey('s', { metaKey: true }), true)
  assert.equal(isTypingBoundaryKey('Shift', { shiftKey: true }), false)
  assert.equal(isTypingBoundaryKey('Meta', { metaKey: true }), false)
  assert.equal(isTypingBoundaryKey(' '), false)

  const enterDec = coalescer.handleKeydown({ targetRef: chatEl, targetKey: 'textarea#chat-input', sensitiveField: false, key: 'Enter', nowMs: 4050, allocStepId: alloc })
  assert.equal(enterDec.emit, true)
  assert.equal(enterDec.reason, 'boundary-key')
  assert.equal(enterDec.trigger, 'key')

  // Typing after Enter starts a fresh burst
  const afterEnter = coalescer.handleKeydown({ targetRef: chatEl, targetKey: 'textarea#chat-input', sensitiveField: false, key: 'h', nowMs: 4100, allocStepId: alloc })
  assert.equal(afterEnter.emit, true)
  assert.equal(afterEnter.reason, 'typing-burst-start')

  // Boundary rule (b): idle gap <= burstGapMs continues burst; gap > burstGapMs starts a new burst
  const withinGap = coalescer.handleKeydown({ targetRef: chatEl, targetKey: 'textarea#chat-input', sensitiveField: false, key: 'i', nowMs: 4100 + TYPING_BURST_GAP_MS, allocStepId: alloc })
  assert.equal(withinGap.emit, false)
  const overGap = coalescer.handleKeydown({ targetRef: chatEl, targetKey: 'textarea#chat-input', sensitiveField: false, key: '!', nowMs: 4100 + TYPING_BURST_GAP_MS * 2 + 1, allocStepId: alloc })
  assert.equal(overGap.emit, true)
  assert.equal(overGap.reason, 'typing-burst-start')

  // Boundary rule (c): switching target element starts a new burst
  const otherTarget = coalescer.handleKeydown({ targetRef: urlEl, targetKey: 'input#url-input', sensitiveField: false, key: 'h', nowMs: 4100 + TYPING_BURST_GAP_MS * 2 + 20, allocStepId: alloc })
  assert.equal(otherTarget.emit, true)
  assert.equal(otherTarget.reason, 'typing-burst-start')

  // Boundary rule (d): pointer event resets burst
  coalescer.notePointerOrFormEvent({ eventType: 'pointerdown', targetRef: urlEl, targetKey: 'input#url-input', sensitiveField: false })
  const afterPointer = coalescer.handleKeydown({ targetRef: urlEl, targetKey: 'input#url-input', sensitiveField: false, key: 't', nowMs: 4100 + TYPING_BURST_GAP_MS * 2 + 40, allocStepId: alloc })
  assert.equal(afterPointer.emit, true)
  assert.equal(afterPointer.reason, 'typing-burst-start')
})

test('TLFIX-3 (chrome desk): deskKeyListener coalesces typing bursts and suppresses repeated sensitive-field keydowns', async t => {
  const dir = tmpDir(t, 'egd-tl-desk-key-')
  const w = makeChromeWorld()
  await w.ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  const keyFn = [...(w.layer.listeners.get('keydown') || [])][0]
  const ptrFn = [...(w.layer.listeners.get('pointerdown') || [])][0]
  assert.ok(keyFn && ptrFn)

  const fakeCard = { id: 'card-chat-1', classList: { contains: c => c === 'egd-chat-card' } }
  const makeEl = (tag, attrs) => ({
    nodeType: 1,
    localName: tag,
    tagName: tag.toUpperCase(),
    closest: sel => (sel === '.egd-canvas-card' ? fakeCard : null),
    getAttribute: k => attrs[k] || '',
    hasAttribute: k => Boolean(attrs[k]),
  })
  const textarea = makeEl('textarea', { id: 'composer' })
  const pwInput = makeEl('input', { id: 'secret-token', type: 'password' })

  // Click textarea, type 10 chars, press Enter -> 1 pointer + 1 typing burst + 1 Enter (not 12!)
  w.clock += 100
  ptrFn({ isTrusted: true, type: 'pointerdown', target: textarea })
  for (let i = 0; i < 10; i++) {
    w.clock += 30
    keyFn({ isTrusted: true, type: 'keydown', target: textarea, key: 'a' })
  }
  w.clock += 30
  keyFn({ isTrusted: true, type: 'keydown', target: textarea, key: 'Enter' })

  // Click sensitive input, type 15 chars -> 1 pointer + 0 keydown lines!
  w.clock += 100
  ptrFn({ isTrusted: true, type: 'pointerdown', target: pwInput })
  for (let i = 0; i < 15; i++) {
    w.clock += 30
    keyFn({ isTrusted: true, type: 'keydown', target: pwInput, key: 's' })
  }

  await w.ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'bridge')
  const rows = w.posted.flatMap(b => b.events).filter(e => e.cardId === 'card-chat-1')
  const triggers = rows.map(r => `${r.kind}:${r.data.trigger}:${r.data.element?.selectorHint}:${r.data.element?.key ?? ''}`)
  assert.deepEqual(triggers, [
    'card.select:card-select:textarea#composer:',
    'step.start:typing:textarea#composer:',
    'step.start:key:textarea#composer:Enter',
    'step.start:pointer:input#secret-token:',
  ])
})

test('TLFIX-4: bridge reorder window sorts out-of-order chrome/bridge events into monotonic tMs/wallMs order and drains on stop', async t => {
  const dir = tmpDir(t, 'egd-tl-reorder-')
  let clock = 1_765_750_000_000
  const startedAtMs = clock
  const timers = []
  const svc = createRecordingTimelineService({
    env: ON_ENV,
    now: () => clock,
    reorderWindowMs: 400,
    setTimeout: (fn, delay) => {
      const handle = { fn, delay, cleared: false, unref() {} }
      timers.push(handle)
      return handle
    },
    clearTimeout: h => { if (h) h.cleared = true },
  })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs, dir })

  // Bridge file.open happens immediately at t=+4841ms
  clock = startedAtMs + 4841
  svc.onFileOperation({ operation: 'readFile', ok: true, status: 200, wallMs: startedAtMs + 4841 })
  // Chrome batch arrives 213ms later (at t=+5054ms) carrying the causal click from t=+4804ms
  clock = startedAtMs + 5054
  const ing = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { wallMs: startedAtMs + 4804, source: 'desk', cardId: 'card-files', stepId: 'step-d-72', kind: 'step.start', data: { actor: 'human', trigger: 'pointer' } },
    ],
  })
  assert.equal(ing.status, 200)

  // Advance clock past the 400ms reorder window and trigger the scheduled timer
  clock = startedAtMs + 5300
  for (const h of timers.splice(0)) { if (!h.cleared) h.fn() }

  // Also queue another out-of-order pair right before stop (never flushed by timer -> drained by closeSession)
  clock = startedAtMs + 6050
  svc.onFileOperation({ operation: 'createDraft', ok: true, status: 200, wallMs: startedAtMs + 6050 })
  clock = startedAtMs + 6100
  await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { wallMs: startedAtMs + 6010, source: 'desk', cardId: 'card-files', stepId: 'step-d-73', kind: 'step.start', data: { actor: 'human', trigger: 'pointer' } },
    ],
  })

  clock = startedAtMs + 6150
  const stopped = await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  assert.equal(stopped.ok, true)

  const rows = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.equal(rows.length, 6)
  assert.equal(rows[0].kind, 'recording.start')
  assert.equal(rows.at(-1).kind, 'recording.stop')
  assert.equal(rows.at(-1).data.lines, rows.length)
  // Causal order restored: 4804 (step.start) before 4841 (file.open), and 6010 before 6050
  assert.deepEqual(rows.slice(1, 5).map(r => `${r.tMs}:${r.kind}`), [
    '4804:step.start',
    '4841:file.open',
    '6010:step.start',
    '6050:file.open',
  ])
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i].tMs >= rows[i - 1].tMs, `non-monotonic tMs at line ${i + 1}: ${rows[i - 1].tMs} -> ${rows[i].tMs}`)
    assert.ok(rows[i].wallMs >= rows[i - 1].wallMs, `non-monotonic wallMs at line ${i + 1}`)
    assert.equal(rows[i].tMs, Math.round(rows[i].wallMs - startedAtMs))
  }
  // Negative control: every pending timer was cleared on stop
  assert.ok(timers.every(h => h.cleared))
})

test('TLFIX-5: null/empty numeric values are omitted instead of coerced to 0; real 0 is preserved', async t => {
  assert.equal(parseFiniteInt(null), null)
  assert.equal(parseFiniteInt(undefined), null)
  assert.equal(parseFiniteInt(''), null)
  assert.equal(parseFiniteInt('   '), null)
  assert.equal(parseFiniteInt(false), null)
  assert.equal(parseFiniteInt(true), null)
  assert.equal(parseFiniteInt(0), 0)
  assert.equal(parseFiniteInt('0'), 0)
  assert.equal(parseFiniteInt(42.6), 43)

  const dir = tmpDir(t, 'egd-tl-num-')
  const startedAtMs = 1_765_760_000_000
  const svc = createRecordingTimelineService({ env: ON_ENV, now: () => startedAtMs + 100, reorderWindowMs: 0 })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs, dir })

  // file.open with bytes: null (default from observeFileHttp) omits bytes; real bytes: 0 keeps bytes: 0
  svc.onFileOperation({ operation: 'readFile', ok: true, status: 200, bytes: null })
  svc.onFileOperation({ operation: 'createDraft', ok: true, status: 200, bytes: '' })
  svc.onFileOperation({ operation: 'saveDraft', ok: true, status: 200, bytes: 0 })
  svc.onFileOperation({ operation: 'saveAs', ok: true, status: 200, bytes: 5120 })

  // chat events with ms: null / '' / ts: null omit ms and fall back to now() for wallMs (not 0!)
  svc.onChatEvent({ type: 'browser.task.step', op: 'click', ms: null, ts: null })
  svc.onChatEvent({ type: 'chat.event', event: 'activity.completed', ts: null, details: { activity: { id: 'a1', tool: 'read', ms: null } } })
  svc.onChatEvent({ type: 'chat.event', event: 'browserTask.step', details: { op: 'wait', ms: '' } })
  svc.onChatEvent({ type: 'chat.event', event: 'browserTask.step', details: { op: 'instant', ms: 0 } })

  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  const rows = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))

  const readFile = rows.find(r => r.data?.operation === 'readFile')
  const createDraft = rows.find(r => r.data?.operation === 'createDraft')
  const saveDraft = rows.find(r => r.data?.operation === 'saveDraft')
  const saveAs = rows.find(r => r.data?.operation === 'saveAs')
  assert.equal(Object.hasOwn(readFile.data, 'bytes'), false, 'bytes: null must not become bytes: 0')
  assert.equal(Object.hasOwn(createDraft.data, 'bytes'), false, 'bytes: "" must not become bytes: 0')
  assert.equal(saveDraft.data.bytes, 0, 'negative control: genuine 0-byte file keeps bytes: 0')
  assert.equal(saveAs.data.bytes, 5120)

  const browserStep = rows.find(r => r.source === 'agent' && r.data?.op === 'click')
  const actResult = rows.find(r => r.kind === 'agent.tool.result')
  const waitStep = rows.find(r => r.source === 'agent' && r.data?.op === 'wait')
  const instantStep = rows.find(r => r.source === 'agent' && r.data?.op === 'instant')
  assert.equal(Object.hasOwn(browserStep.data, 'ms'), false)
  assert.equal(browserStep.wallMs, startedAtMs + 100, 'ts: null must use now(), not 0')
  assert.equal(Object.hasOwn(actResult.data, 'ms'), false)
  assert.equal(actResult.wallMs, startedAtMs + 100)
  assert.equal(Object.hasOwn(waitStep.data, 'ms'), false)
  assert.equal(instantStep.data.ms, 0, 'negative control: genuine ms: 0 is preserved')
})

test('TLFIX-6a: canvasObserver records desk card.open when a new card is added without duplicating existing cards', async t => {
  const dir = tmpDir(t, 'egd-tl-cardopen-')
  let observerCb = null
  const existingCard = { id: 'card-existing', classList: { contains: c => c === 'egd-canvas-card' || c === 'egd-chat-card' } }
  const newBrowserCard = { nodeType: 1, id: 'card-browser-new', isConnected: true, classList: { contains: c => c === 'egd-canvas-card' || c === 'egd-browser-card' } }
  const posted = []
  const fakeLayer = { nodeType: 1, addEventListener() {}, removeEventListener() {} }
  const ctrl = createRecordingTimelineController({
    window: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      MutationObserver: class {
        constructor(cb) { observerCb = cb }
        observe() {}
        disconnect() { observerCb = null }
      },
    },
    document: {
      getElementById: () => fakeLayer,
      querySelectorAll: sel => (sel === '.egd-canvas-card' ? [existingCard] : []),
    },
    fetch: async (_u, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 } },
    isEnabled: () => true,
    ensureActor: () => true,
    releaseActor: () => {},
    createNetworkObserver: () => ({ destroy() {} }),
  })

  await ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  assert.equal(typeof observerCb, 'function')
  // Re-appending existingCard must NOT emit card.open; adding newBrowserCard emits card.open once
  observerCb([{ addedNodes: [existingCard, newBrowserCard] }])
  observerCb([{ addedNodes: [newBrowserCard] }])
  await ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'bridge')

  const opens = posted.flatMap(b => b.events).filter(e => e.kind === 'card.open')
  assert.equal(opens.length, 1)
  assert.equal(opens[0].source, 'desk')
  assert.equal(opens[0].cardId, 'card-browser-new')
  assert.equal(opens[0].data.cardKind, 'browser')
})

test('TLFIX-6b: cached console replay keeps post-start inline messages and drops pre-recording messages', () => {
  const startedAtMs = 1_765_770_000_000
  const nowMs = startedAtMs + 9660
  // Positive: inline script console.log emitted 6ms earlier during Start IPC round-trip is preserved
  assert.equal(resolveConsoleMessageWallMs({
    timeStamp: startedAtMs + 9654,
    startedAtMs,
    nowMs,
    listenersReady: false,
  }), startedAtMs + 9654)
  // Negative controls: pre-recording cached messages, missing/null, or bogus microsecond timestamps are dropped
  assert.equal(resolveConsoleMessageWallMs({
    timeStamp: startedAtMs - 1,
    startedAtMs,
    nowMs,
    listenersReady: false,
  }), null)
  assert.equal(resolveConsoleMessageWallMs({
    timeStamp: null,
    startedAtMs,
    nowMs,
    listenersReady: false,
  }), null)
  assert.equal(resolveConsoleMessageWallMs({
    timeStamp: nowMs * 1000, // microseconds -> outside window
    startedAtMs,
    nowMs,
    listenersReady: false,
  }), null)
  // Live message after listenersReady falls back to nowMs if timeStamp missing
  assert.equal(resolveConsoleMessageWallMs({
    timeStamp: null,
    startedAtMs,
    nowMs,
    listenersReady: true,
  }), nowMs)
})

test('TLFIX-7: buildTimelineEntry preserves data.origin without trailing slash while still redacting credentials/secrets', () => {
  const e1 = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 10,
    source: 'browser',
    cardId: 'card-1',
    kind: 'network.request',
    data: { origin: 'https://duckduckgo.com', url: 'https://duckduckgo.com/search?q=secret' },
  })
  assert.equal(e1.data.origin, 'https://duckduckgo.com')
  assert.equal(e1.data.url, 'https://duckduckgo.com/search')

  const e2 = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 11,
    source: 'browser',
    cardId: 'card-1',
    kind: 'network.response',
    data: { origin: 'file://', url: 'file:///private/tmp/a.html', path: '/a.html' },
  })
  assert.equal(e2.data.origin, LOCAL_FILE_ORIGIN)
  assert.equal(e2.data.url, '[local-file:.html]')
  assert.equal(e2.data.path, null)
  assert.doesNotMatch(JSON.stringify(e2), /file:\/\/|private\/tmp|\/a\.html/i)

  // Negative controls: origin with credentials/path/query or raw secret text is still stripped/redacted
  const e3 = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 12,
    source: 'browser',
    cardId: 'card-1',
    kind: 'network.request',
    data: { origin: 'https://alice:hunter2@api.example.com:8443/secret?token=xyz' },
  })
  assert.equal(e3.data.origin, 'https://api.example.com:8443')
  assert.doesNotMatch(e3.data.origin, /alice|hunter2|secret|token/)

  const e4 = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 13,
    source: 'browser',
    cardId: 'card-1',
    kind: 'network.request',
    data: { origin: 'Bearer superSecretToken123456' },
  })
  assert.equal(e4.data.origin, `Bearer ${REDACTED_VALUE}`)
})

// ── Lane TLREDACT2: Console/Error Body Omission & Local file:// Redaction ──

test('TLREDACT2-1: default mode omits console and js.error body text while keeping level, card, time, length, truncation, and location', async t => {
  const attr = attributeBrowserEvent({
    activeSyncStep: null,
    lastStep: null,
    nowMs: 1000,
    hasValidUserGestureActivation: false,
    stackFrames: [
      { filename: 'file:///private/tmp/egd-round-20261215/h0c/fixtures/h0c-fixture.html', lineNumber: 11, columnNumber: 11 },
    ],
  })
  assert.equal(attr.attribution.topFrame.filename, '[local-file:.html]')
  assert.doesNotMatch(JSON.stringify(attr), /file:\/\/|h0c-fixture|private\/tmp/i)

  const consoleData = buildConsoleEventData({
    level: 'log',
    args: ['H0C-CONSOLE-SECRET-3308 token=abc123 Bearer H0C-BEARER-1234567890'],
    filename: 'file:///private/tmp/egd-round-20261215/h0c/fixtures/h0c-fixture.html',
    lineNumber: 10,
    columnNumber: 11,
    attribution: attr.attribution,
  })
  assert.equal(consoleData.level, 'log')
  assert.equal(Object.hasOwn(consoleData, 'text'), false)
  assert.equal(typeof consoleData.textLength, 'number')
  assert.ok(consoleData.textLength > 0)
  assert.equal(consoleData.truncated, false)
  assert.equal(consoleData.filename, '[local-file:.html]')
  assert.equal(consoleData.lineNumber, 10)
  assert.equal(consoleData.columnNumber, 11)
  assert.doesNotMatch(JSON.stringify(consoleData), /H0C-CONSOLE-SECRET-3308|H0C-BEARER-1234567890|token=|Bearer|file:\/\/|h0c-fixture|private\/tmp/i)

  const errData = buildJsErrorEventData({
    level: 'error',
    message: 'Error: H0C-PAGE-ERROR-5521 password=hunter2 at file:///Users/alice/secret.js:9:3',
    filename: 'file:///Users/alice/secret.js',
    lineNumber: 9,
    columnNumber: 3,
    stack: [{ filename: 'file:///Users/alice/secret.js', lineNumber: 9, columnNumber: 3 }],
    attribution: attr.attribution,
  })
  assert.equal(errData.level, 'error')
  assert.equal(Object.hasOwn(errData, 'message'), false)
  assert.equal(typeof errData.textLength, 'number')
  assert.ok(errData.textLength > 0)
  assert.equal(errData.truncated, false)
  assert.equal(errData.filename, '[local-file:.js]')
  assert.equal(errData.lineNumber, 9)
  assert.equal(errData.columnNumber, 3)
  assert.equal(errData.stack[0].filename, '[local-file:.js]')
  assert.doesNotMatch(JSON.stringify(errData), /H0C-PAGE-ERROR-5521|password|hunter2|file:\/\/|Users|alice|secret\.js/i)

  // Long body still reports truncated: true without keeping text
  const longConsole = buildConsoleEventData({
    level: 'warn',
    args: ['x'.repeat(1200)],
    filename: 'https://app.example.com/main.js?token=xyz',
    lineNumber: 42,
    columnNumber: 7,
  })
  assert.equal(Object.hasOwn(longConsole, 'text'), false)
  assert.equal(longConsole.truncated, true)
  assert.equal(longConsole.textLength, 512)
  assert.equal(longConsole.filename, 'https://app.example.com/main.js')

  // Defense-in-depth: bridge ingest strips console text & js.error message by default even if caller sends them
  const dir = tmpDir(t, 'egd-tl-notext-')
  const svc = createRecordingTimelineService({ env: ON_ENV, reorderWindowMs: 0 })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs: 1000, dir })
  const res = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { wallMs: 1010, source: 'browser', cardId: 'card-b1', kind: 'console', data: { level: 'log', text: 'H0C-CONSOLE-SECRET-3308 token=abc123', filename: 'file:///private/tmp/h0c-fixture.html', lineNumber: 10, columnNumber: 11 } },
      { wallMs: 1020, source: 'browser', cardId: 'card-b1', kind: 'js.error', data: { level: 'error', message: 'H0C-PAGE-ERROR-5521 password=hunter2', filename: 'file:///private/tmp/h0c-fixture.html', lineNumber: 11, columnNumber: 11 } },
    ],
  })
  assert.equal(res.status, 200)
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  const raw = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8')
  assert.doesNotMatch(raw, /H0C-CONSOLE-SECRET-3308|H0C-PAGE-ERROR-5521|abc123|hunter2|password|token=|file:\/\/|h0c-fixture|private\/tmp/i)
  const rows = raw.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const cRow = rows.find(r => r.kind === 'console')
  const eRow = rows.find(r => r.kind === 'js.error')
  assert.equal(Object.hasOwn(cRow.data, 'text'), false)
  assert.equal(cRow.cardId, 'card-b1')
  assert.equal(cRow.tMs, 10)
  assert.equal(cRow.data.level, 'log')
  assert.equal(cRow.data.filename, '[local-file:.html]')
  assert.equal(cRow.data.lineNumber, 10)
  assert.equal(cRow.data.columnNumber, 11)
  assert.ok(cRow.data.textLength > 0)
  assert.equal(Object.hasOwn(eRow.data, 'message'), false)
  assert.equal(eRow.data.level, 'error')
  assert.equal(eRow.data.filename, '[local-file:.html]')
  assert.ok(eRow.data.textLength > 0)
})

test('TLREDACT2-2: opt-in console text flag defaults off, requires master+timeline flags, and preserves redaction when on', async t => {
  // Flag gate checks (default off)
  assert.equal(isRecordingTimelineConsoleTextEnabled({}), false)
  assert.equal(isRecordingTimelineConsoleTextEnabled(ON_ENV), false)
  assert.equal(isRecordingTimelineConsoleTextEnabled({ [RECORDING_TIMELINE_CONSOLE_TEXT_FLAG]: 'on' }), false)
  assert.equal(isRecordingTimelineConsoleTextEnabled({ [SCREEN_RECORDING_FLAG]: 'on', [RECORDING_TIMELINE_CONSOLE_TEXT_FLAG]: 'on' }), false)
  assert.equal(isRecordingTimelineConsoleTextEnabled({ ...ON_ENV, [RECORDING_TIMELINE_CONSOLE_TEXT_FLAG]: 'on' }), true)

  const makePrefs = map => ({
    PREF_STRING: 32,
    getPrefType: k => (k in map ? 32 : 0),
    getStringPref: k => map[k] ?? '',
  })
  assert.equal(isChromeRecordingTimelineConsoleTextEnabled({ prefs: makePrefs({}), env: ON_ENV }), false)
  assert.equal(isChromeRecordingTimelineConsoleTextEnabled({
    prefs: makePrefs({ [RECORDING_TIMELINE_CONSOLE_TEXT_PREF]: 'on' }),
    env: {},
  }), false)
  assert.equal(isChromeRecordingTimelineConsoleTextEnabled({
    prefs: makePrefs({ [RECORDING_TIMELINE_CONSOLE_TEXT_PREF]: 'on' }),
    env: ON_ENV,
  }), true)
  assert.equal(isChromeRecordingTimelineConsoleTextEnabled({
    prefs: makePrefs({}),
    env: { ...ON_ENV, [RECORDING_TIMELINE_CONSOLE_TEXT_FLAG]: 'on' },
  }), true)

  // Opt-in flag ON keeps body text WITH full secret/file:// redaction
  const cOn = buildConsoleEventData({
    level: 'log',
    args: ['notice token=abc123 Bearer H0C-BEARER-1234567890 file:///Users/alice/doc.pdf'],
    filename: 'file:///Users/alice/app.js',
    lineNumber: 5,
    columnNumber: 2,
    includeConsoleText: true,
  })
  assert.equal(cOn.redacted, true)
  assert.equal(cOn.text, `notice token=${REDACTED_VALUE} Bearer ${REDACTED_VALUE} [local-file:.pdf]`)
  assert.equal(cOn.textLength, cOn.text.length)
  assert.doesNotMatch(cOn.text, /abc123|H0C-BEARER-1234567890|file:\/\/|Users|alice|doc\.pdf/i)

  const eOn = buildJsErrorEventData({
    level: 'error',
    message: 'Failed password=hunter2 at file:///private/tmp/a.html',
    includeConsoleText: true,
  })
  assert.equal(eOn.redacted, true)
  assert.equal(eOn.message, `Failed password=${REDACTED_VALUE} at [local-file:.html]`)
  assert.doesNotMatch(eOn.message, /hunter2|file:\/\/|private\/tmp|a\.html/i)

  // Bridge service with opt-in flag ON writes redacted text; without it, omits text
  const dir = tmpDir(t, 'egd-tl-optin-')
  const svc = createRecordingTimelineService({
    env: { ...ON_ENV, [RECORDING_TIMELINE_CONSOLE_TEXT_FLAG]: 'on' },
    reorderWindowMs: 0,
  })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs: 1000, dir })
  await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { wallMs: 1010, source: 'browser', cardId: 'card-b1', kind: 'console', data: { level: 'log', text: 'hello token=secret999 Bearer superSecret123456' } },
      { wallMs: 1020, source: 'browser', cardId: 'card-b1', kind: 'js.error', data: { level: 'error', message: 'boom password=hunter2' } },
    ],
  })
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  const rows = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  const cRow = rows.find(r => r.kind === 'console')
  const eRow = rows.find(r => r.kind === 'js.error')
  assert.equal(cRow.data.text, `hello token=${REDACTED_VALUE} Bearer ${REDACTED_VALUE}`)
  assert.equal(eRow.data.message, `boom password=${REDACTED_VALUE}`)
  assert.doesNotMatch(JSON.stringify(rows), /secret999|superSecret123456|hunter2/)
})

test('TLREDACT2-3: chrome controller sends includeConsoleText=false by default and strips file:// in NetworkObserver responses while keeping http(s)', async t => {
  const dir = tmpDir(t, 'egd-tl-file-net-')
  const actorMessages = []
  let netOpts = null
  const fakeBrowserCard = {
    id: 'card-browser-file',
    isConnected: true,
    classList: { contains: c => c === 'egd-browser-card' },
    _xulBrowser: {
      browsingContext: {
        id: 88,
        currentWindowGlobal: {
          getActor: () => ({ sendAsyncMessage: (name, data) => actorMessages.push({ name, data }) }),
        },
      },
    },
  }
  const posted = []
  const ctrl = createRecordingTimelineController({
    window: { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    document: {
      getElementById: () => ({ addEventListener() {}, removeEventListener() {} }),
      querySelectorAll: sel => (sel === '.egd-browser-card' ? [fakeBrowserCard] : []),
    },
    fetch: async (_u, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 } },
    isEnabled: () => true,
    ensureActor: () => true,
    releaseActor: () => {},
    createNetworkObserver: opts => { netOpts = opts; return { destroy() {} } },
  })
  await ctrl.onRecordingEvent(startEvent(dir), 'bridge')
  const startMsg = actorMessages.find(m => m.name === 'EGDeskRecordingTimeline:Start')
  assert.ok(startMsg)
  assert.equal(startMsg.data.includeConsoleText, false)

  // Local file:// channel response
  const fileCh = {
    channelId: 'ch-file',
    requestMethod: 'GET',
    URI: { spec: 'file:///private/tmp/egd-round-20261215/h0c/fixtures/h0c-fixture.html?access_token=H0C-URLTOKEN-4412#H0C-FRAGMENT-5520' },
    loadInfo: { browsingContextID: 88 },
  }
  const fileOwner = netOpts.onNetworkEvent({}, fileCh)
  fileOwner.addResponseStart({ status: null, statusText: '' })
  fileOwner.addEventTimings(0)

  // Normal https:// channel response stays intact (query still redacted)
  const httpsCh = {
    channelId: 'ch-https',
    requestMethod: 'GET',
    URI: { spec: 'https://api.example.com/v1/items?token=secret123#frag' },
    loadInfo: { browsingContextID: 88 },
  }
  const httpsOwner = netOpts.onNetworkEvent({}, httpsCh)
  httpsOwner.addResponseStart({ status: 200, statusText: 'OK' })
  httpsOwner.addEventTimings(12)

  await ctrl.onRecordingEvent({ state: 'stopped', id: REC_ID }, 'bridge')
  const rows = posted.flatMap(b => b.events)
  const fileResp = rows.find(r => r.kind === 'network.response' && r.data.channelId === 'ch-file')
  const httpsResp = rows.find(r => r.kind === 'network.response' && r.data.channelId === 'ch-https')
  assert.ok(fileResp && httpsResp)
  assert.equal(fileResp.data.url, '[local-file:.html]')
  assert.equal(fileResp.data.origin, LOCAL_FILE_ORIGIN)
  assert.equal(fileResp.data.path, null)
  assert.equal(fileResp.data.queryRedacted, true)
  assert.doesNotMatch(JSON.stringify(fileResp), /file:\/\/|private\/tmp|h0c-fixture|H0C-URLTOKEN|H0C-FRAGMENT/i)

  assert.equal(httpsResp.data.url, 'https://api.example.com/v1/items')
  assert.equal(httpsResp.data.origin, 'https://api.example.com')
  assert.equal(httpsResp.data.path, '/v1/items')
  assert.equal(httpsResp.data.queryRedacted, true)
})

// ── Lane TLOBJ3: Free-text file:// Space Boundary & Nested Console Body Defense ──

test('TLOBJ3-1: embedded file:// with unencoded spaces and balanced parens is fully redacted across free-text sites while prose stays intact', async t => {
  // 1) Direct sanitizeText boundary rules: spaces in dirs/usernames/filenames, balanced parens, quotes, Korean, Windows
  const spaceCases = [
    ['opened file:///Users/minsoo/My Docs/plan.pdf', 'opened [local-file:.pdf]'],
    ['opened file:///Users/Kim Minsoo/My Documents/2026 Q4/tax report (final).pdf now', 'opened [local-file:.pdf] now'],
    ['opened file:///Users/minsoo/My Docs/plan.pdf?token=abc#p=1 and done', 'opened [local-file:.pdf] and done'],
    ['see (file:///Users/minsoo/a(1).txt)', 'see ([local-file:.txt])'],
    ['see (file:///Users/minsoo/My Docs/a (copy 1).txt) after', 'see ([local-file:.txt]) after'],
    ['opened "file:///Users/minsoo/My Docs/secret draft" now', 'opened "[local-file]" now'],
    ["opened 'file:///Users/minsoo/My Docs/secret draft' now", "opened '[local-file]' now"],
    ['see <file:///Users/minsoo/My Docs/secret draft> now', 'see <[local-file]> now'],
    ['열기 file:///Users/김민수/내 문서/분기 보고서.pdf 완료', '열기 [local-file:.pdf] 완료'],
    ['file:///C:/Documents and Settings/Kim Minsoo/My Docs/plan.pdf', '[local-file:.pdf]'],
    ['file:///C:\\Users\\Kim Minsoo\\My Docs\\plan.pdf', '[local-file:.pdf]'],
    ['compare file:///Users/minsoo/My Docs/a.pdf and file:///Users/minsoo/My Docs/b.txt done', 'compare [local-file:.pdf] and [local-file:.txt] done'],
    ['error at file:///Users/minsoo/My Docs/app.js:10:11: boom', 'error at [local-file:.js]: boom'],
    ['opened file:///Users/minsoo/My Docs/plan.pdf, then closed.', 'opened [local-file:.pdf], then closed.'],
    ['see blob:file:///Users/Kim Minsoo/My Folder/secret page.html.', 'see blob:[local-file:.html].'],
    ['open view-source:file:///Users/Kim Minsoo/My Docs/page.html now', 'open view-source:[local-file:.html] now'],
    ['read jar:file:///Users/Kim Minsoo/My Docs/app.jar!/dir/index.html ok', 'read jar:[local-file:.html] ok'],
  ]
  for (const [input, expected] of spaceCases) {
    const res = sanitizeText(input)
    assert.equal(res.text, expected, input)
    assert.equal(res.redacted, true, input)
    assert.doesNotMatch(res.text, /file:\/\/|Users|minsoo|Kim|Docs|Documents|plan|tax|report|secret|draft|김민수|문서|보고서|app\.js|a\(1\)|copy 1/i, input)
  }

  // Wrapped schemes in sanitizeUrl standalone
  const vsUrl = sanitizeUrl('view-source:file:///Users/Kim Minsoo/My Docs/page.html')
  assert.equal(vsUrl.url, 'view-source:[local-file:.html]')
  assert.equal(vsUrl.origin, LOCAL_FILE_ORIGIN)
  assert.equal(vsUrl.path, null)
  const jarUrl = sanitizeUrl('jar:file:///Users/Kim Minsoo/My Docs/app.jar!/dir/index.html')
  assert.equal(jarUrl.url, 'jar:[local-file:.html]')
  assert.equal(jarUrl.origin, LOCAL_FILE_ORIGIN)
  assert.equal(jarUrl.path, null)

  // 2) Negative controls: plain prose without file:// and trailing prose after a completed file:// or bare file:// stay intact
  assert.equal(sanitizeText('opened Docs/plan.pdf without scheme').text, 'opened Docs/plan.pdf without scheme')
  assert.equal(sanitizeText('opened file:///Users/minsoo/plan.pdf and read a/b').text, 'opened [local-file:.pdf] and read a/b')
  assert.equal(sanitizeText('origin file:// and next step').text, 'origin [local-file] and next step')
  assert.equal(sanitizeText('root file:/// is local').text, 'root [local-file] is local')
  assert.equal(sanitizeText('opened file:///Users/minsoo/README (see notes.txt)').text, 'opened [local-file] (see notes.txt)')
  assert.equal(sanitizeText('file:///Users/minsoo/My Docs/README https://example.com/a/b').text, '[local-file] https://example.com/a/b')

  // 3) Free-text recording sites across chrome element labels and bridge agent/file events
  const touched = describeTouchedElement({
    tag: 'button',
    id: 'open-doc',
    label: 'opened file:///Users/Kim Minsoo/My Docs/plan.pdf',
  }, 'click')
  assert.equal(touched.label, 'opened [local-file:.pdf]')

  const dir = tmpDir(t, 'egd-tl-spaces-')
  const svc = createRecordingTimelineService({ env: ON_ENV, reorderWindowMs: 0 })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs: 1000, dir })
  await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { wallMs: 1010, source: 'browser', cardId: 'card-b1', kind: 'input.element', data: { label: 'opened file:///Users/minsoo/My Docs/plan.pdf' } },
      { wallMs: 1015, source: 'browser', cardId: 'card-b1', kind: 'network.response', data: { status: 200, statusText: 'see (file:///Users/minsoo/a(1).txt)' } },
    ],
  })
  svc.onChatEvent({
    type: 'browser.task.step',
    op: 'open',
    cardId: 'card-b1',
    ts: 1020,
    target: 'open file:///Users/Kim Minsoo/My Docs/q4 plan.pdf',
    reason: 'loaded file:///Users/Kim Minsoo/My Docs/sub folder/notes.txt',
  })
  svc.onChatEvent({
    type: 'chat.event',
    event: 'tool.failed',
    runId: 'run-1',
    ts: 1030,
    details: { activity: { id: 'a-1', tool: 'file.open', error: 'missing file:///Users/Kim Minsoo/My Docs/secret plan.pdf' } },
  })
  svc.onFileOperation({
    operation: 'readFile',
    ok: true,
    status: 200,
    wallMs: 1040,
    name: 'file:///Users/Kim Minsoo/My Docs/secret draft',
    filePath: 'file:///Users/Kim Minsoo/My Docs/secret draft',
  })
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })

  const raw = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8')
  assert.doesNotMatch(raw, /file:\/\/|Users|minsoo|Kim|Docs|plan\.pdf|a\(1\)|q4 plan|sub folder|notes\.txt|secret/i)
  const rows = raw.split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.equal(rows.find(r => r.kind === 'input.element')?.data.label, 'opened [local-file:.pdf]')
  assert.equal(rows.find(r => r.kind === 'network.response')?.data.statusText, 'see ([local-file:.txt])')
  assert.equal(rows.find(r => r.kind === 'agent.tool.call')?.data.target, 'open [local-file:.pdf]')
  assert.equal(rows.find(r => r.kind === 'agent.tool.call')?.data.reason, 'loaded [local-file:.txt]')
  assert.equal(rows.find(r => r.kind === 'agent.tool.result')?.data.error, 'missing [local-file:.pdf]')
  const fileRow = rows.find(r => r.kind === 'file.open')
  assert.equal(fileRow?.data.name, '[local-file]')
  assert.equal(fileRow?.data.path, '[local-file]')
})

test('TLOBJ3-2: console and js.error body stripping applies recursively to nested text/message/args without changing record format', async t => {
  // 1) Nested text/message/args in console, js.error, and console.* kinds are stripped by default
  const nestedConsole = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 10,
    source: 'browser',
    cardId: 'card-b1',
    kind: 'console',
    data: {
      level: 'log',
      text: 'top-secret',
      args: ['nested body'],
      detail: { text: 'nested text', message: 'nested msg', ok: true, deeper: { text: 'deep secret', code: 7 } },
      items: [{ text: 'arr secret', line: 3 }, { message: 'arr msg', col: 4 }],
      filename: 'file:///Users/alice/app.js',
      lineNumber: 12,
    },
  })
  assert.equal(Object.hasOwn(nestedConsole.data, 'text'), false)
  assert.equal(Object.hasOwn(nestedConsole.data, 'args'), false)
  assert.equal(nestedConsole.data.textLength, 'top-secret'.length)
  assert.equal(nestedConsole.data.level, 'log')
  assert.equal(nestedConsole.data.filename, '[local-file:.js]')
  assert.equal(nestedConsole.data.lineNumber, 12)
  assert.deepEqual(nestedConsole.data.detail, { ok: true, deeper: { code: 7 } })
  assert.deepEqual(nestedConsole.data.items, [{ line: 3 }, { col: 4 }])
  assert.doesNotMatch(JSON.stringify(nestedConsole), /top-secret|nested body|nested text|nested msg|deep secret|arr secret|arr msg/)

  const nestedJsError = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 11,
    source: 'browser',
    cardId: 'card-b1',
    kind: 'js.error',
    data: {
      level: 'error',
      message: 'top error',
      arguments: ['secret arg'],
      error: { name: 'TypeError', message: 'nested error body' },
    },
  })
  assert.equal(Object.hasOwn(nestedJsError.data, 'message'), false)
  assert.equal(Object.hasOwn(nestedJsError.data, 'arguments'), false)
  assert.equal(nestedJsError.data.textLength, 'top error'.length)
  assert.deepEqual(nestedJsError.data.error, { name: 'TypeError' })
  assert.doesNotMatch(JSON.stringify(nestedJsError), /top error|secret arg|nested error body/)

  const dottedKind = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 12,
    source: 'browser',
    cardId: 'card-b1',
    kind: 'console.message',
    data: { level: 'warn', text: 'dotted top', detail: { message: 'dotted nested' } },
  })
  assert.equal(Object.hasOwn(dottedKind.data, 'text'), false)
  assert.equal(dottedKind.data.textLength, 'dotted top'.length)
  assert.deepEqual(dottedKind.data.detail, {})
  assert.doesNotMatch(JSON.stringify(dottedKind), /dotted top|dotted nested/)

  // 2) Negative controls:
  // (a) Opt-in includeConsoleText === true keeps nested text/message (with redaction applied)
  const optInConsole = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 13,
    source: 'browser',
    cardId: 'card-b1',
    kind: 'console',
    includeConsoleText: true,
    data: {
      level: 'log',
      text: 'visible note',
      detail: { text: 'opened file:///Users/minsoo/My Docs/plan.pdf', message: 'token=secret123' },
    },
  })
  assert.equal(optInConsole.data.text, 'visible note')
  assert.equal(optInConsole.data.detail.text, 'opened [local-file:.pdf]')
  assert.equal(optInConsole.data.detail.message, `token=${REDACTED_VALUE}`)

  // (b) Non-console kinds keep nested text/message (not stripped by console-body rule)
  const nonConsole = buildTimelineEntry({
    startedAtMs: 0,
    wallMs: 14,
    source: 'agent',
    cardId: 'card-a1',
    kind: 'agent.tool.result',
    data: { status: 'ok', detail: { text: 'kept label', message: 'kept note' } },
  })
  assert.deepEqual(nonConsole.data.detail, { text: 'kept label', message: 'kept note' })

  // (c) Standard buildConsoleEventData / buildJsErrorEventData record format is unchanged
  const standardConsole = buildTimelineEntry({
    startedAtMs: 100,
    wallMs: 125,
    source: 'browser',
    cardId: 'card-b1',
    kind: 'console',
    data: buildConsoleEventData({ level: 'warn', args: ['secret'], filename: 'https://a.test/app.js', lineNumber: 4, columnNumber: 2 }),
  })
  assert.deepEqual(Object.keys(standardConsole).sort(), ['cardId', 'data', 'kind', 'source', 'tMs', 'wallMs'])
  assert.deepEqual(Object.keys(standardConsole.data).sort(), ['columnNumber', 'filename', 'level', 'lineNumber', 'textLength', 'truncated'])

  // 3) Bridge ingest defense-in-depth on disk
  const dir = tmpDir(t, 'egd-tl-nested-')
  const svc = createRecordingTimelineService({ env: ON_ENV, reorderWindowMs: 0 })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id: REC_ID, startedAtMs: 1000, dir })
  const res = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: REC_ID,
    events: [
      { wallMs: 1010, source: 'browser', cardId: 'card-b1', kind: 'console', data: { level: 'log', args: ['LEAK-ARG-1'], detail: { text: 'LEAK-NESTED-TEXT', message: 'LEAK-NESTED-MSG' } } },
      { wallMs: 1020, source: 'browser', cardId: 'card-b1', kind: 'console.message', data: { level: 'info', text: 'LEAK-DOTTED-TEXT' } },
    ],
  })
  assert.equal(res.status, 200)
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id: REC_ID })
  const disk = fs.readFileSync(path.join(dir, `${REC_ID}.timeline.jsonl`), 'utf8')
  assert.doesNotMatch(disk, /LEAK-ARG-1|LEAK-NESTED-TEXT|LEAK-NESTED-MSG|LEAK-DOTTED-TEXT/)
})

// ── Lane TLPIN: Tokenized Sensitive Field Classification (R4-L5) ───────────

// Reference copy of the pre-TLPIN bare-substring matcher for regression & over-redaction comparisons.
const LEGACY_SENSITIVE_FIELD_RE = /password|passwd|pwd|one[-_ ]?time|otp|totp|auth[-_ ]?code|verify[-_ ]?code|verification|passcode|2fa|mfa|pin|secret|token|credit[-_ ]?card|cvv|cvc|card[-_ ]?number|인증\s*코드|인증\s*번호|비밀번호|보안\s*코드/i
const LEGACY_SENSITIVE_AC_RE = /\b(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)\b/i

function legacyIsSensitiveElementInfo(info = {}) {
  if (!info || typeof info !== 'object') return false
  const inputType = String(info.inputType || info.type || '').toLowerCase()
  if (inputType === 'password') return true
  if (info.sensitiveAttr === true || info.privateAttr === true) return true
  const autocomplete = String(info.autocomplete || '').toLowerCase()
  if (LEGACY_SENSITIVE_AC_RE.test(autocomplete)) return true
  const combined = [info.name, info.id, info.ariaLabel, info.placeholder, info.label].filter(Boolean).join(' ')
  return LEGACY_SENSITIVE_FIELD_RE.test(combined)
}

test('TLPIN-1: tokenizeFieldIdentifier splits camelCase, acronyms, underscores, hyphens, digits, and script boundaries', () => {
  assert.deepEqual(tokenizeFieldIdentifier('userPin'), ['user', 'pin'])
  assert.deepEqual(tokenizeFieldIdentifier('pinNumber'), ['pin', 'number'])
  assert.deepEqual(tokenizeFieldIdentifier('PINCode'), ['pin', 'code'])
  assert.deepEqual(tokenizeFieldIdentifier('userPINCode'), ['user', 'pin', 'code'])
  assert.deepEqual(tokenizeFieldIdentifier('pin_code'), ['pin', 'code'])
  assert.deepEqual(tokenizeFieldIdentifier('pin-1'), ['pin', '1'])
  assert.deepEqual(tokenizeFieldIdentifier('pin4digit'), ['pin', '4', 'digit'])
  assert.deepEqual(tokenizeFieldIdentifier('2faCode'), ['2', 'fa', 'code'])
  assert.deepEqual(tokenizeFieldIdentifier('user2FA'), ['user', '2', 'fa'])
  assert.deepEqual(tokenizeFieldIdentifier('api_key'), ['api', 'key'])
  assert.deepEqual(tokenizeFieldIdentifier('OPENAI_API_KEY'), ['openai', 'api', 'key'])
  assert.deepEqual(tokenizeFieldIdentifier('cc-csc'), ['cc', 'csc'])
  assert.deepEqual(tokenizeFieldIdentifier('card-number'), ['card', 'number'])
  assert.deepEqual(tokenizeFieldIdentifier('one-time-code'), ['one', 'time', 'code'])
  assert.deepEqual(tokenizeFieldIdentifier('ssnLast4'), ['ssn', 'last', '4'])
  assert.deepEqual(tokenizeFieldIdentifier('PIN번호'), ['pin', '번호'])
  assert.deepEqual(tokenizeFieldIdentifier('사용자PIN'), ['사용자', 'pin'])
  assert.deepEqual(tokenizeFieldIdentifier('shippingAddress'), ['shipping', 'address'])
  assert.deepEqual(tokenizeFieldIdentifier('loadingSpinner'), ['loading', 'spinner'])
  assert.deepEqual(tokenizeFieldIdentifier('isPinned'), ['is', 'pinned'])
  assert.deepEqual(tokenizeFieldIdentifier('pinboard'), ['pinboard'])
  assert.deepEqual(tokenizeFieldIdentifier('pinBoard'), ['pin', 'board'])
  assert.deepEqual(tokenizeFieldIdentifier('className'), ['class', 'name'])
  assert.deepEqual(tokenizeFieldIdentifier(''), [])
  assert.deepEqual(tokenizeFieldIdentifier(null), [])
  assert.equal(tokenizeFieldIdentifier('A'.repeat(10000))[0].length, 2048)
})

test('TLPIN-2: zero missed sensitive fields (누락 0) across 45+ sensitive field names and attributes', () => {
  const sensitiveCases = [
    // Password / passphrase
    { label: 'password', info: { name: 'password' } },
    { label: 'userPassword', info: { id: 'userPassword' } },
    { label: 'confirm_password', info: { name: 'confirm_password' } },
    { label: 'confirmpassword', info: { name: 'confirmpassword' } },
    { label: 'current-password (autocomplete)', info: { autocomplete: 'current-password' } },
    { label: 'new-password (autocomplete)', info: { autocomplete: 'new-password' } },
    { label: 'passwd', info: { name: 'passwd' } },
    { label: 'pwd', info: { name: 'pwd' } },
    { label: 'userPwd', info: { id: 'userPwd' } },
    { label: 'user_pwd', info: { name: 'user_pwd' } },
    { label: 'pwd1', info: { id: 'pwd1' } },
    { label: 'passcode', info: { name: 'passcode' } },
    { label: 'sshPassphrase', info: { id: 'sshPassphrase' } },
    // OTP / 2FA / MFA / verification
    { label: 'otp', info: { name: 'otp' } },
    { label: 'userOtp', info: { id: 'userOtp' } },
    { label: 'otp_code', info: { name: 'otp_code' } },
    { label: 'otp6', info: { id: 'otp6' } },
    { label: 'totpCode', info: { id: 'totpCode' } },
    { label: 'hotp', info: { name: 'hotp' } },
    { label: 'one-time-code (autocomplete)', info: { autocomplete: 'one-time-code' } },
    { label: 'one-time-code (name)', info: { name: 'one-time-code' } },
    { label: 'oneTimeCode', info: { id: 'oneTimeCode' } },
    { label: '2fa', info: { name: '2fa' } },
    { label: '2faCode', info: { id: '2faCode' } },
    { label: '2facode', info: { name: '2facode' } },
    { label: 'mfa_code', info: { name: 'mfa_code' } },
    { label: 'auth_code', info: { name: 'auth_code' } },
    { label: 'verifyCode', info: { id: 'verifyCode' } },
    { label: 'verification_code', info: { name: 'verification_code' } },
    // PIN (all identifier conventions + ambiguous boundary split -> conservative sensitive)
    { label: 'pin', info: { name: 'pin' } },
    { label: 'userPin', info: { id: 'userPin' } },
    { label: 'pinNumber', info: { id: 'pinNumber' } },
    { label: 'pin_code', info: { name: 'pin_code' } },
    { label: 'pin-1', info: { id: 'pin-1' } },
    { label: 'pin1', info: { id: 'pin1' } },
    { label: 'PINCode', info: { id: 'PINCode' } },
    { label: 'pincode', info: { name: 'pincode' } },
    { label: 'userpin', info: { name: 'userpin' } },
    { label: 'PIN번호', info: { placeholder: 'PIN번호 4자리' } },
    { label: '핀번호', info: { placeholder: '핀번호 입력' } },
    { label: 'pinBoard (standalone pin token -> sensitive)', info: { id: 'pinBoard' } },
    { label: 'pin_board (standalone pin token -> sensitive)', info: { id: 'pin_board' } },
    // Payment cards
    { label: 'card-number', info: { name: 'card-number' } },
    { label: 'cardNumber', info: { id: 'cardNumber' } },
    { label: 'credit-card', info: { name: 'credit-card' } },
    { label: 'cc-number (autocomplete)', info: { autocomplete: 'cc-number' } },
    { label: 'cc-csc (autocomplete)', info: { autocomplete: 'cc-csc' } },
    { label: 'cc-csc (name)', info: { name: 'cc-csc' } },
    { label: 'ccCsc', info: { id: 'ccCsc' } },
    { label: 'cc-exp (autocomplete)', info: { autocomplete: 'cc-exp' } },
    { label: 'cvv', info: { name: 'cvv' } },
    { label: 'cvv2', info: { id: 'cvv2' } },
    { label: 'cardCvc', info: { id: 'cardCvc' } },
    { label: 'security_code', info: { name: 'security_code' } },
    // SSN / 주민번호
    { label: 'ssn', info: { name: 'ssn' } },
    { label: 'userSsn', info: { id: 'userSsn' } },
    { label: 'ssn_last4', info: { name: 'ssn_last4' } },
    { label: 'social-security-number', info: { name: 'social-security-number' } },
    { label: '주민번호', info: { placeholder: '주민번호 입력' } },
    { label: '주민등록번호', info: { ariaLabel: '주민등록번호 앞 6자리' } },
    { label: '주민 등록 번호', info: { label: '주민 등록 번호' } },
    { label: 'juminNo', info: { id: 'juminNo' } },
    { label: 'rrn', info: { name: 'rrn' } },
    { label: '외국인등록번호', info: { placeholder: '외국인등록번호' } },
    // Korean auth / password
    { label: '비밀번호', info: { placeholder: '비밀번호' } },
    { label: '인증번호', info: { placeholder: '인증번호 6자리' } },
    { label: '인증코드', info: { ariaLabel: '인증코드' } },
    { label: '보안코드', info: { placeholder: '보안코드' } },
    { label: '암호', info: { label: '새 암호' } },
    // Secret / token / API key
    { label: 'secret', info: { name: 'secret' } },
    { label: 'clientSecret', info: { id: 'clientSecret' } },
    { label: 'token', info: { name: 'token' } },
    { label: 'access_token', info: { name: 'access_token' } },
    { label: 'csrf-token', info: { name: 'csrf-token' } },
    { label: 'api_key', info: { name: 'api_key' } },
    { label: 'apiKey', info: { id: 'apiKey' } },
    { label: 'OPENAI_API_KEY', info: { name: 'OPENAI_API_KEY' } },
    { label: 'apikey', info: { name: 'apikey' } },
    { label: 'private_key', info: { name: 'private_key' } },
    { label: 'aria-label raw key', info: { 'aria-label': 'userPin' } },
  ]

  const missed = []
  let legacyRegressions = 0
  for (const c of sensitiveCases) {
    const oldHit = legacyIsSensitiveElementInfo(c.info)
    const newHit = isSensitiveElementInfo(c.info)
    if (!newHit) missed.push(c.label)
    if (oldHit && !newHit) legacyRegressions += 1
  }
  assert.deepEqual(missed, [], `sensitive fields must never be missed: ${missed.join(', ')}`)
  assert.equal(legacyRegressions, 0, 'zero regressions vs legacy sensitive field matcher')
})

test('TLPIN-3: reduces over-redaction on non-sensitive fields and honors negative controls', () => {
  const nonSensitiveCases = [
    { label: 'shipping', info: { name: 'shipping' } },
    { label: 'shippingAddress', info: { id: 'shippingAddress' } },
    { label: 'shipping_zip', info: { name: 'shipping_zip' } },
    { label: 'autocomplete=shipping street-address', info: { autocomplete: 'shipping street-address' } },
    { label: 'spinner', info: { id: 'spinner' } },
    { label: 'loadingSpinner', info: { id: 'loadingSpinner' } },
    { label: 'quantity-spinbox', info: { id: 'quantity-spinbox' } },
    { label: 'opinion', info: { name: 'opinion' } },
    { label: 'userOpinion', info: { id: 'userOpinion' } },
    { label: 'pinned', info: { id: 'pinned' } },
    { label: 'isPinned', info: { id: 'isPinned' } },
    { label: 'pinnedTabs', info: { id: 'pinnedTabs' } },
    { label: 'pinboard', info: { id: 'pinboard' } },
    { label: 'pinboard-title', info: { id: 'pinboard-title' } },
    { label: 'shoppingCart', info: { id: 'shoppingCart' } },
    { label: 'mapping_rule', info: { name: 'mapping_rule' } },
    { label: 'happinessScore', info: { id: 'happinessScore' } },
    { label: 'pinpointLocation', info: { id: 'pinpointLocation' } },
    { label: 'carbonFootprint', info: { name: 'carbonFootprint' } },
    { label: 'hotpot_menu', info: { name: 'hotpot_menu' } },
    { label: 'formfactor', info: { name: 'formfactor' } },
    { label: 'secretary', info: { name: 'secretary' } },
    { label: 'className', info: { id: 'className' } },
    { label: 'businessName', info: { name: 'businessName' } },
    { label: 'addressNumber', info: { name: 'addressNumber' } },
    { label: 'postal_code', info: { name: 'postal_code' } },
    { label: 'zipCode', info: { id: 'zipCode' } },
    { label: 'couponCode', info: { name: 'couponCode' } },
    { label: 'searchKeyword', info: { id: 'searchKeyword' } },
    { label: 'keyboardShortcut', info: { id: 'keyboardShortcut' } },
    { label: 'cc (email carbon copy)', info: { name: 'cc', placeholder: 'Cc' } },
    { label: 'step2Faq', info: { id: 'step2Faq' } },
    { label: '우편번호', info: { placeholder: '우편번호' } },
    { label: '배송 주소', info: { placeholder: '배송 주소' } },
    { label: '핀보드 제목', info: { placeholder: '핀보드 제목' } },
    { label: '암호화 방식', info: { label: '암호화 방식' } },
  ]

  let legacyOverRedacted = 0
  const newOverRedacted = []
  for (const c of nonSensitiveCases) {
    if (legacyIsSensitiveElementInfo(c.info)) legacyOverRedacted += 1
    if (isSensitiveElementInfo(c.info)) newOverRedacted.push(c.label)
  }
  assert.ok(legacyOverRedacted >= 20, `expected legacy matcher to over-redact >=20 benign cases, got ${legacyOverRedacted}`)
  assert.deepEqual(newOverRedacted, [], `new matcher must not over-redact benign cases: ${newOverRedacted.join(', ')}`)
  assert.ok(newOverRedacted.length < legacyOverRedacted)

  // Negative controls:
  // 1) Cross-attribute boundaries do not synthesize a sensitive phrase
  assert.equal(isSensitiveElementInfo({ name: 'section-one', id: 'time-zone' }), false)
  assert.equal(isSensitiveElementInfo({ name: 'credit', id: 'card-panel' }), false)
  assert.equal(isSensitiveElementInfo({ name: 'api', id: 'key-hint' }), false)
  // 2) Explicit type/data-sensitive/data-private/autocomplete always win even on benign field names
  assert.equal(isSensitiveElementInfo({ id: 'shipping', inputType: 'password' }), true)
  assert.equal(isSensitiveElementInfo({ id: 'spinner', sensitiveAttr: true }), true)
  assert.equal(isSensitiveElementInfo({ id: 'pinboard', privateAttr: true }), true)
  assert.equal(isSensitiveElementInfo({ id: 'opinion', autocomplete: 'one-time-code' }), true)
  assert.equal(isSensitiveElementInfo(null), false)
  assert.equal(isSensitiveElementInfo({ id: 123, name: null }), false)
})

test('TLPIN-4: end-to-end element description, key coalescing, default-off flag, and unchanged JSONL schema', () => {
  // Default flag remains off
  assert.equal(isRecordingTimelineEnabled({}), false)

  // Non-sensitive 'shippingAddress' keeps label and coalesces normal typing burst (no record loss)
  const shippingInfo = {
    tag: 'input',
    id: 'shippingAddress',
    name: 'shipping_address',
    label: 'Shipping Address',
    key: 'a',
  }
  const shippingDesc = describeTouchedElement(shippingInfo, 'keydown')
  assert.equal(shippingDesc.sensitiveField, false)
  assert.equal(shippingDesc.label, 'Shipping Address')
  assert.equal(shippingDesc.key, '[key]')

  // Sensitive 'userPin' hides label, redacts key, and suppresses per-keystroke events
  const pinInfo = {
    tag: 'input',
    id: 'userPin',
    name: 'pin_code',
    label: 'User PIN',
    key: '4',
  }
  const pinDesc = describeTouchedElement(pinInfo, 'keydown')
  assert.equal(pinDesc.sensitiveField, true)
  assert.equal(pinDesc.label, undefined)
  assert.equal(pinDesc.key, REDACTED_VALUE)

  let seq = 0
  const coalescer = createKeyInputCoalescer({ burstGapMs: TYPING_BURST_GAP_MS })
  const shipEl = { id: 'shippingAddress' }
  const pinEl = { id: 'userPin' }

  coalescer.notePointerOrFormEvent({
    eventType: 'pointerdown',
    targetRef: shipEl,
    targetKey: shippingDesc.selectorHint,
    sensitiveField: shippingDesc.sensitiveField,
    stepId: 'step-click-ship',
  })
  const shipKey1 = coalescer.handleKeydown({
    targetRef: shipEl,
    targetKey: shippingDesc.selectorHint,
    sensitiveField: shippingDesc.sensitiveField,
    key: '1',
    nowMs: 1000,
    allocStepId: () => `step-${++seq}`,
  })
  assert.equal(shipKey1.emit, true)
  assert.equal(shipKey1.trigger, 'typing')

  coalescer.notePointerOrFormEvent({
    eventType: 'pointerdown',
    targetRef: pinEl,
    targetKey: pinDesc.selectorHint,
    sensitiveField: pinDesc.sensitiveField,
    stepId: 'step-click-pin',
  })
  const pinKeys = [1, 2, 3, 4].map((d, i) => coalescer.handleKeydown({
    targetRef: pinEl,
    targetKey: pinDesc.selectorHint,
    sensitiveField: pinDesc.sensitiveField,
    key: String(d),
    nowMs: 2000 + i * 30,
    allocStepId: () => `step-${++seq}`,
  }))
  assert.equal(pinKeys.filter(d => d.emit).length, 0, 'clicked userPin field must emit 0 keydown steps')

  // JSONL entry schema remains unchanged
  const entry = buildTimelineEntry({
    startedAtMs: 1000,
    wallMs: 1200,
    source: 'browser',
    cardId: 'card-1',
    stepId: 'step-1',
    kind: 'input.element',
    data: shippingDesc,
  })
  assert.deepEqual(Object.keys(entry).sort(), ['cardId', 'data', 'kind', 'source', 'stepId', 'tMs', 'wallMs'])
  assert.equal(entry.data.sensitiveField, false)
})

test('R8-M1: a semicolon inside an unquoted embedded file:// path does not stop redaction (only a trailing or space-followed semicolon ends the path)', () => {
  const cases = [
    ['see file:///Users/me/a;b/secret.txt now', 'see [local-file:.txt] now'],
    ['see file:///Users/Kim Minsoo/My Docs/a;b/secret plan.pdf now', 'see [local-file:.pdf] now'],
    ['at f (file:///Users/me/a;b/app.js:1:2)', 'at f ([local-file:.js])'],
    ['opened file:///Users/me/plan.pdf; then closed', 'opened [local-file:.pdf]; then closed'],
    ['opened file:///Users/me/plan.pdf;', 'opened [local-file:.pdf];'],
  ]
  for (const [input, expected] of cases) {
    const res = sanitizeText(input)
    assert.equal(res.text, expected, input)
    assert.equal(res.redacted, true, input)
    assert.doesNotMatch(res.text, /file:\/\/|Users|secret|app\.js|;b\//, input)
  }
  // js.error stack is kept by default; the path inside it must still be fully masked
  const e = buildTimelineEntry({ startedAtMs: 0, wallMs: 1, source: 'browser', kind: 'js.error', data: { level: 'error', stack: 'Error: Boom\n    at f (file:///Users/me/a;b/app.js:1:2)' } })
  const json = JSON.stringify(e)
  assert.doesNotMatch(json, /;b\/app\.js|Users\/me|file:\/\//, json)
})
