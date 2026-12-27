import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import {
  RECORDING_TIMELINE_FLAG,
  RECORDING_TIMELINE_INGEST_PATH,
  REDACTED_VALUE,
  SCREEN_RECORDING_FLAG,
  TIMELINE_LIMITS,
  TIMELINE_SOURCES,
  attributeBrowserEvent,
  buildTimelineEntry,
  describeTouchedElement,
  isRecordingTimelineEnabled,
  sanitizeConsoleArgs,
  sanitizeHeaders,
  sanitizeText,
  sanitizeUrl,
} from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs'
import {
  createRecordingTimelineController,
  isChromeRecordingTimelineEnabled,
} from '../overlay/resources/EGDeskRecordingTimeline.sys.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'

function httpCall(service, method, urlPath, body, { headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(chunks)
  Object.assign(req, {
    method,
    url: urlPath,
    headers: {
      host: '127.0.0.1:39218',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    socket: { remoteAddress },
  })
  const res = {
    headers: {},
    status: 200,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h) },
    end(t) { this.body = t ? JSON.parse(t) : null; this.writableEnded = true },
  }
  return service.handleHttp(req, res, new URL(urlPath, 'http://127.0.0.1:39218')).then(handled => ({
    handled,
    status: res.status,
    body: res.body,
  }))
}

function readJsonl(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  const lines = raw.split('\n').filter(Boolean)
  return lines.map(line => JSON.parse(line))
}

// ── 1. Redaction Rules ─────────────────────────────────────────────────────

test('redaction: URL query params, hash tokens, userinfo, and data URIs are redacted while safe params stay', () => {
  const u1 = sanitizeUrl('https://alice:s3cret@api.example.com/v1/items?page=2&token=tok_abc123&api_key=k999&code=884211&session=sess_xyz&auth=yes123&q=hello#access_token=fragSecret&tab=1')
  assert.equal(u1.queryRedacted, true)
  assert.doesNotMatch(u1.url, /alice|s3cret|tok_abc123|k999|884211|sess_xyz|yes123|fragSecret/)
  // Lane P6S-b contract: only origin + masked path are kept; query and fragment are dropped entirely.
  assert.equal(u1.url, 'https://api.example.com/v1/items')
  assert.equal(u1.path, '/v1/items')
  assert.doesNotMatch(u1.url, /[?#]|page=|q=|token|api_key|code=|session|auth=|access_token|tab=/)

  // JWT value on an otherwise benign query key is still redacted
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
  const u2 = sanitizeUrl(`https://example.com/cb?x=${jwt}&ok=1`)
  assert.equal(u2.queryRedacted, true)
  assert.doesNotMatch(u2.url, /eyJhbGciOiJIUzI1NiJ9/)
  assert.equal(u2.url, 'https://example.com/cb')
  assert.doesNotMatch(u2.url, /x=|ok=1/)

  const u3 = sanitizeUrl('data:text/plain;base64,c2VjcmV0X3BheWxvYWQ=')
  assert.equal(u3.queryRedacted, true)
  assert.doesNotMatch(u3.url, /c2VjcmV0X3BheWxvYWQ/)
  assert.match(u3.url, /^data:text\/plain;base64,\[REDACTED\]$/)
})

test('redaction: cookies, Authorization, and auth headers are never stored; bodies and secret keys are stripped', () => {
  const safe = sanitizeHeaders({
    Authorization: 'Bearer super_secret_token_123456',
    Cookie: 'sid=abc123; session=xyz',
    'Set-Cookie': 'sid=abc123; HttpOnly',
    'Proxy-Authorization': 'Basic dXNlcjpwYXNz',
    'X-Api-Key': 'sk-1234567890abcdef',
    'X-CSRF-Token': 'csrf-token-value',
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': '128',
  })
  assert.deepEqual(safe, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': '128',
  })

  const entry = buildTimelineEntry({
    startedAtMs: 1000,
    wallMs: 1250,
    source: 'browser',
    cardId: 'card-1',
    kind: 'network.request',
    data: {
      method: 'POST',
      url: 'https://example.com/login',
      body: '{"password":"hunter2"}',
      requestBody: 'raw-secret',
      responseBody: '{"token":"abc"}',
      postData: 'secret=1',
      cookies: 'sid=xyz',
      authorization: 'Bearer 12345',
      password: 'my-password',
      otp: '123456',
      headers: {
        Authorization: 'Bearer secret',
        Cookie: 'sid=1',
        'Content-Type': 'application/json',
      },
    },
  })
  assert.equal(entry.tMs, 250)
  assert.equal(Object.hasOwn(entry.data, 'body'), false)
  assert.equal(Object.hasOwn(entry.data, 'requestBody'), false)
  assert.equal(Object.hasOwn(entry.data, 'responseBody'), false)
  assert.equal(Object.hasOwn(entry.data, 'postData'), false)
  assert.equal(Object.hasOwn(entry.data, 'cookies'), false)
  assert.equal(Object.hasOwn(entry.data, 'authorization'), false)
  assert.equal(Object.hasOwn(entry.data, 'password'), false)
  assert.equal(Object.hasOwn(entry.data, 'otp'), false)
  assert.deepEqual(entry.data.headers, { 'content-type': 'application/json' })
})

test('redaction: password and auth-code fields never leak values or typed keys', () => {
  const pw = describeTouchedElement({
    tag: 'input',
    id: 'user-pass',
    name: 'password',
    inputType: 'password',
    label: 'Password',
    key: 'a',
  }, 'keydown')
  assert.equal(pw.sensitiveField, true)
  assert.equal(pw.key, REDACTED_VALUE)
  assert.equal(pw.label, undefined)

  const otp = describeTouchedElement({
    tag: 'input',
    id: 'otp-field',
    name: 'verification_code',
    autocomplete: 'one-time-code',
    placeholder: '인증번호 6자리',
    key: '7',
  }, 'keydown')
  assert.equal(otp.sensitiveField, true)
  assert.equal(otp.key, REDACTED_VALUE)

  const btn = describeTouchedElement({
    tag: 'button',
    id: 'btn-load',
    label: 'Load Data',
  }, 'click')
  assert.equal(btn.sensitiveField, false)
  assert.equal(btn.selectorHint, 'button#btn-load')
  assert.equal(btn.label, 'Load Data')
})

test('redaction: console text enforces length limit and redacts Bearer, JWT, API keys, hex, and URL tokens', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
  const msg = `Auth failed Bearer mySecretToken9999 jwt=${jwt} key=sk-live1234567890abcdef gh=ghp_1234567890abcdefghij hex=0123456789abcdef0123456789abcdef url=https://a.test/x?token=secret99&ok=1`
  const cleaned = sanitizeConsoleArgs([msg], { maxChars: TIMELINE_LIMITS.consoleMaxChars })
  assert.equal(cleaned.redacted, true)
  assert.doesNotMatch(cleaned.text, /mySecretToken9999|eyJhbGciOiJIUzI1NiJ9|sk-live1234567890abcdef|ghp_1234567890abcdefghij|0123456789abcdef0123456789abcdef|secret99/)
  // Lane P6S-b: an embedded URL keeps origin + path only (query dropped).
  assert.match(cleaned.text, /url=https:\/\/a\.test\/x(?:\s|$)/)
  assert.doesNotMatch(cleaned.text, /ok=1|token=/)

  const longText = 'x'.repeat(1200)
  const capped = sanitizeText(longText, { maxChars: 128 })
  assert.equal(capped.truncated, true)
  assert.equal(capped.text.length, 128)
  assert.ok(capped.text.endsWith('…'))
})

// ── 2. Step Attribution & Browser Causality ────────────────────────────────

test('causality: synchronous handler request gets exact attribution', () => {
  const step = { stepId: 'step-b1-1', trigger: 'click', startedAtMs: 10_000 }
  const res = attributeBrowserEvent({
    activeSyncStep: step,
    lastStep: step,
    nowMs: 10_002,
    hasValidUserGestureActivation: true,
    stackFrames: [
      { filename: 'http://127.0.0.1:41234/app.js', functionName: 'onClickFetch', lineNumber: 14 },
    ],
  })
  assert.equal(res.stepId, 'step-b1-1')
  assert.equal(res.attribution.confidence, 'exact')
  assert.equal(res.attribution.method, 'sync-handler')
})

test('causality: async follow-up requests use hasValidUserGestureActivation + stack with confidence tiers', () => {
  const step = { stepId: 'step-b1-2', trigger: 'click', startedAtMs: 20_000 }

  // Gesture + async promise stack -> high
  const high = attributeBrowserEvent({
    activeSyncStep: null,
    lastStep: step,
    nowMs: 20_120,
    hasValidUserGestureActivation: true,
    stackFrames: [
      { filename: 'http://127.0.0.1:41234/app.js', functionName: 'fetchLater', lineNumber: 25, asyncCause: 'promise callback' },
      { filename: 'http://127.0.0.1:41234/app.js', functionName: 'handleClick', lineNumber: 18 },
    ],
  })
  assert.equal(high.stepId, 'step-b1-2')
  assert.equal(high.attribution.confidence, 'high')
  assert.equal(high.attribution.method, 'async-gesture+stack')

  // Gesture alone (no stack frames) -> medium
  const medium = attributeBrowserEvent({
    activeSyncStep: null,
    lastStep: step,
    nowMs: 20_300,
    hasValidUserGestureActivation: true,
    stackFrames: [],
  })
  assert.equal(medium.stepId, 'step-b1-2')
  assert.equal(medium.attribution.confidence, 'medium')
  assert.equal(medium.attribution.method, 'async-gesture')

  // Causal async stack alone (gesture expired/consumed) -> low
  const low = attributeBrowserEvent({
    activeSyncStep: null,
    lastStep: step,
    nowMs: 20_400,
    hasValidUserGestureActivation: false,
    stackFrames: [
      { filename: 'http://127.0.0.1:41234/app.js', functionName: 'afterAwait', lineNumber: 33, asyncCause: 'async' },
    ],
  })
  assert.equal(low.stepId, 'step-b1-2')
  assert.equal(low.attribution.confidence, 'low')
  assert.equal(low.attribution.method, 'async-stack')
})

test('causality: setInterval polling and out-of-window requests are background (no stepId)', () => {
  const step = { stepId: 'step-b1-3', trigger: 'click', startedAtMs: 30_000 }

  // Even when a click just happened and transient gesture is true, setInterval polling has NO stepId
  const polling = attributeBrowserEvent({
    activeSyncStep: null,
    lastStep: step,
    nowMs: 30_150,
    hasValidUserGestureActivation: true,
    stackFrames: [
      { filename: 'http://127.0.0.1:41234/app.js', functionName: 'pollStatus', lineNumber: 55, asyncCause: 'setInterval handler' },
    ],
  })
  assert.equal(polling.stepId, undefined)
  assert.equal(polling.attribution.confidence, 'none')
  assert.equal(polling.attribution.method, 'background-interval')

  // Entry built for background omits the `stepId` key completely
  const entry = buildTimelineEntry({
    startedAtMs: 29_000,
    wallMs: 30_150,
    source: 'browser',
    cardId: 'card-b1',
    stepId: polling.stepId,
    kind: 'network.request',
    data: { url: 'http://127.0.0.1:41234/poll', attribution: polling.attribution },
  })
  assert.equal(Object.hasOwn(entry, 'stepId'), false)

  // Request outside async window without sync step is background
  const late = attributeBrowserEvent({
    activeSyncStep: null,
    lastStep: step,
    nowMs: 40_000,
    hasValidUserGestureActivation: false,
    stackFrames: [{ filename: 'http://127.0.0.1:41234/app.js', functionName: 'bgSync', lineNumber: 80 }],
  })
  assert.equal(late.stepId, undefined)
  assert.equal(late.attribution.confidence, 'none')
})

// ── 3. Flag Gates, JSONL Format, All 5 Sources, and File Close on Stop ─────

test('flags: defaults off, and does nothing whenever EGDESK_SCREEN_RECORDING is off', async t => {
  assert.equal(isRecordingTimelineEnabled({}), false)
  assert.equal(isRecordingTimelineEnabled({ [RECORDING_TIMELINE_FLAG]: 'on' }), false)
  assert.equal(isRecordingTimelineEnabled({ [SCREEN_RECORDING_FLAG]: 'on' }), false)
  assert.equal(isRecordingTimelineEnabled({ [SCREEN_RECORDING_FLAG]: 'on', [RECORDING_TIMELINE_FLAG]: 'on' }), true)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-tl-off-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Even if temporary timeline flag is 'on', EGDESK_SCREEN_RECORDING off disables everything
  const svc = createRecordingTimelineService({
    env: { [RECORDING_TIMELINE_FLAG]: 'on' },
  })
  assert.equal(svc.enabled(), false)
  const startRes = await svc.onRecordingEvent({
    type: 'recording',
    state: 'started',
    id: 'rec-20261215010101-abcdef',
    startedAtMs: 1_700_000_000_000,
    dir,
  })
  assert.equal(startRes.ok, false)
  assert.equal(startRes.reason, 'disabled')
  assert.equal(fs.existsSync(path.join(dir, 'rec-20261215010101-abcdef.timeline.jsonl')), false)

  const ingest = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: 'rec-20261215010101-abcdef',
    events: [{ source: 'browser', cardId: 'c1', kind: 'console', data: { text: 'hi' } }],
  })
  assert.equal(ingest.handled, true)
  assert.equal(ingest.status, 404)
})

test('bridge service: writes JSONL for all 5 sources on shared clock and closes file on stop', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-tl-full-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  let clock = 1_765_731_000_000
  const startedAtMs = clock
  const svc = createRecordingTimelineService({
    env: { [SCREEN_RECORDING_FLAG]: 'on', [RECORDING_TIMELINE_FLAG]: 'on' },
    now: () => clock,
  })

  // Before recording starts, ingest returns 409 (no independent enable option)
  const pre = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: 'rec-20261215020000-112233',
    events: [],
  })
  assert.equal(pre.status, 409)

  // P6a bridge broadcast starts recording
  const started = await svc.onRecordingEvent({
    type: 'recording',
    state: 'started',
    id: 'rec-20261215020000-112233',
    startedAtMs,
    dir,
  })
  assert.equal(started.ok, true)
  assert.equal(svc.active(), true)
  const timelinePath = path.join(dir, 'rec-20261215020000-112233.timeline.jsonl')

  // 1) Browser + Desk events via bridge ingest
  clock += 120
  const ing = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: 'rec-20261215020000-112233',
    events: [
      { wallMs: clock, source: 'desk', cardId: 'card-b1', stepId: 'step-b1-1', kind: 'step.start', data: { actor: 'human', trigger: 'click' } },
      { wallMs: clock + 5, source: 'browser', cardId: 'card-b1', stepId: 'step-b1-1', kind: 'network.request', data: { method: 'GET', url: 'http://127.0.0.1:41234/api?token=[REDACTED]', attribution: { confidence: 'exact', method: 'sync-handler' } } },
      { wallMs: clock + 20, source: 'browser', cardId: 'card-b1', kind: 'network.request', data: { method: 'GET', url: 'http://127.0.0.1:41234/poll', attribution: { confidence: 'none', method: 'background-interval' } } },
    ],
  })
  assert.equal(ing.status, 200)
  assert.equal(ing.body.accepted, 3)

  // 2) Terminal output (with secret token redacted) & exit via wrapped runWatch
  clock += 200
  const innerObserved = []
  const wrappedWatch = svc.wrapTerminalRunWatch({
    observeOutput(id, chunk) { innerObserved.push([id, chunk.toString('utf8')]) },
  })
  wrappedWatch.observeOutput('term-1', Buffer.from('running tests with Bearer superSecret987654321\n'))
  assert.equal(innerObserved.length, 1)
  clock += 50
  svc.onTerminalExit({ sessionId: 'term-1', exitCode: 0, signal: null, exitSource: 'pty.onExit' })

  // 3) Agent tool call -> result + approval + decision call numbers
  clock += 100
  svc.onChatEvent({
    type: 'chat.event',
    event: 'activity.started',
    runId: 'run-1',
    ts: clock,
    details: { activity: { id: 'act-1', tool: 'browser.click', cardId: 'card-b1', status: 'running' } },
  })
  clock += 80
  svc.onChatEvent({
    type: 'chat.event',
    event: 'activity.completed',
    runId: 'run-1',
    ts: clock,
    details: { activity: { id: 'act-1', tool: 'browser.click', cardId: 'card-b1', status: 'completed', ok: true, ms: 80 } },
  })
  clock += 40
  svc.onChatEvent({
    type: 'chat.event',
    event: 'approval.required',
    runId: 'run-1',
    ts: clock,
    details: { approvalId: 'appr-1', kind: 'command', tool: 'terminal.run' },
  })
  clock += 30
  svc.onChatEvent({
    type: 'chat.event',
    event: 'approval.resolved',
    runId: 'run-1',
    ts: clock,
    details: { approvalId: 'appr-1', outcome: 'accepted' },
  })
  svc.onDecisionCall('req-1', {
    kind: 'browser',
    startMs: 10,
    endMs: 65,
    inputTokens: 420,
    cachedTokens: 300,
    outcome: 'ok',
    provider: 'gemini',
  })

  // 4) File open & save via HTTP observer (no file body!)
  clock += 60
  const resOpen = new EventEmitter()
  resOpen.statusCode = 200
  svc.observeFileHttp({ headers: { 'x-egdesk-card-id': 'card-file-1' } }, resOpen, new URL('http://127.0.0.1:39218/v1/files/read'))
  resOpen.emit('finish')

  clock += 70
  const resSave = new EventEmitter()
  resSave.statusCode = 200
  svc.observeFileHttp({ headers: { 'x-egdesk-card-id': 'card-file-1' } }, resSave, new URL('http://127.0.0.1:39218/v1/files/drafts/save'))
  resSave.emit('finish')

  // P6a bridge broadcast stops recording -> closes file cleanly
  clock += 50
  const stopped = await svc.onRecordingEvent({
    type: 'recording',
    state: 'stopped',
    id: 'rec-20261215020000-112233',
    startedAtMs,
    dir,
  })
  assert.equal(stopped.ok, true)
  assert.equal(svc.active(), false)

  // Events after stop are dropped and never written to the closed file
  clock += 500
  assert.equal(svc.onTerminalOutput('term-1', 'after stop output'), false)
  assert.equal(svc.onFileOperation({ operation: 'saveDraft', cardId: 'card-file-1' }), false)
  const postIng = await httpCall(svc, 'POST', RECORDING_TIMELINE_INGEST_PATH, {
    id: 'rec-20261215020000-112233',
    events: [{ source: 'browser', cardId: 'card-b1', kind: 'console', data: { text: 'late' } }],
  })
  assert.equal(postIng.status, 409)

  // Verify JSONL schema, clock alignment, all 5 sources, step attribution, and redaction
  const entries = readJsonl(timelinePath)
  assert.ok(entries.length >= 12)
  for (const row of entries) {
    assert.equal(typeof row.tMs, 'number')
    assert.equal(typeof row.wallMs, 'number')
    assert.equal(row.tMs, Math.round(row.wallMs - startedAtMs))
    assert.ok(TIMELINE_SOURCES.includes(row.source))
    assert.ok(row.cardId === null || typeof row.cardId === 'string')
    if (Object.hasOwn(row, 'stepId')) assert.equal(typeof row.stepId, 'string')
    assert.equal(typeof row.kind, 'string')
    assert.equal(typeof row.data, 'object')
  }

  const sources = new Set(entries.map(e => e.source))
  for (const required of ['browser', 'terminal', 'agent', 'file', 'desk']) {
    assert.ok(sources.has(required), `missing source: ${required}`)
  }

  // Background polling browser entry has NO stepId key
  const pollEntry = entries.find(e => e.source === 'browser' && e.data?.url?.endsWith('/poll'))
  assert.ok(pollEntry)
  assert.equal(Object.hasOwn(pollEntry, 'stepId'), false)

  // Terminal secret redacted & post-stop text absent
  const termOut = entries.find(e => e.kind === 'terminal.output')
  assert.ok(termOut)
  // Lane P6S-b: terminal output is byte/line counts only; no text (raw or redacted) is stored.
  assert.equal(Object.hasOwn(termOut.data, 'text'), false)
  assert.equal(termOut.data.bytes, Buffer.byteLength('running tests with Bearer superSecret987654321\n'))
  assert.equal(termOut.data.lines, 1)
  assert.doesNotMatch(fs.readFileSync(timelinePath, 'utf8'), /superSecret987654321|running tests|after stop output/)
  assert.equal(entries.filter(e => e.kind === 'terminal.output').length, 1)

  // Lane P6S-b: the unsent x-egdesk-card-id header is not read; file events carry cardId null.
  const fileRows = entries.filter(e => e.source === 'file')
  assert.equal(fileRows.length, 2)
  assert.ok(fileRows.every(e => e.cardId === null))

  // Agent tool call & result share the same agent stepId
  const toolCall = entries.find(e => e.kind === 'agent.tool.call')
  const toolResult = entries.find(e => e.kind === 'agent.tool.result')
  assert.ok(toolCall?.stepId)
  assert.equal(toolResult?.stepId, toolCall.stepId)

  // Bookends match start & stop
  assert.equal(entries[0].kind, 'recording.start')
  assert.equal(entries.at(-1).kind, 'recording.stop')
})

test('bridge service: a tool call is written with the plain name the chat runtime gives it, and with nothing new beside it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-tl-tool-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const id = 'rec-20261215030000-445566'
  const told = []
  const svc = createRecordingTimelineService({ enabled: () => true, now: () => 1_765_731_000_000, reorderWindowMs: 0, onAgentStepStart: step => told.push(step.tool) })
  await svc.onRecordingEvent({ type: 'recording', state: 'started', id, startedAtMs: 1_765_731_000_000, dir })
  const key = ['sk', 'abcdefghijklmnop1234'].join('-')
  const cases = [
    ['dynamicToolCall', { tool: 'egdesk_read_file' }, 'egdesk_read_file'],
    ['dynamicToolCall', { tool: ' Read ' }, 'Read'],
    ['dynamicToolCall', { tool: 'egdesk_publish_briefing_regions' }, 'egdesk_publish_briefing_regions'],
    // what is no plain name stays the kind: a sentence, a path, a file, a secret, a name that goes on and on, nothing at all
    ...['Read the salary table', '/srv/private/salary.xlsx', 'salary.xlsx', '급여표', key, `token=${key}`, 'a1B2'.repeat(9), 'x'.repeat(121), '', 7, null, undefined].map(tool => ['dynamicToolCall', { tool }, 'dynamicToolCall']),
    ['dynamicToolCall', undefined, 'dynamicToolCall'],
    // a connected server names its own tools, so the name alone does not say what it does
    ['mcpToolCall', { server: 'some-server', tool: 'click' }, 'mcpToolCall'],
    ['commandExecution', { command: 'ls /srv/private' }, 'commandExecution'],
  ]
  cases.forEach(([kind, detail], i) => {
    const activity = status => ({ id: `item-${i}`, kind, status, title: '/srv/private/title', detail: detail && { ...detail, executedBy: 'egdesk', arguments: 'kept-out' }, sourceRefs: [] })
    svc.onChatEvent({ type: 'chat.event', event: 'activity.started', runId: 'run-1', details: activity('inProgress') })
    svc.onChatEvent({ type: 'chat.event', event: 'activity.completed', runId: 'run-1', details: activity('completed') })
  })
  svc.onChatEvent({ type: 'chat.event', event: 'activity.started', runId: 'run-1', details: { activity: { id: 'own', kind: 'dynamicToolCall', tool: 'browser.click', detail: { tool: 'egdesk_read_file' } } } })
  await svc.onRecordingEvent({ type: 'recording', state: 'stopped', id })

  const file = path.join(dir, `${id}.timeline.jsonl`), rows = readJsonl(file), names = cases.map(([, , name]) => name)
  const of = kind => rows.filter(row => row.kind === kind)
  assert.deepEqual(of('agent.tool.call').map(row => row.data.tool), [...names, 'browser.click'], 'the name the event itself gives comes first')
  assert.deepEqual(of('step.start').map(row => row.data.tool), [...names, 'browser.click'])
  assert.deepEqual(of('agent.tool.result').map(row => row.data.tool), names)
  assert.deepEqual(told, [...names, 'browser.click'])
  for (const row of of('agent.tool.call').slice(0, -1)) assert.deepEqual(Object.keys(row.data), ['runId', 'callId', 'tool', 'activityKind', 'status'])
  for (const row of of('agent.tool.result')) assert.deepEqual(Object.keys(row.data), ['runId', 'callId', 'tool', 'status', 'ok'])
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /salary|급여|private|kept-out|executedBy|some-server|abcdefgh|a1B2/)
})

// ── 4. Chrome Controller Fixture (P6a CustomEvent + NetworkObserver) ───────

test('chrome controller: respects flags, handles P6a CustomEvent, strips network bodies/auth, and closes on stop', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-tl-chrome-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Gate check: EGDESK_SCREEN_RECORDING off -> disabled even if timeline pref is on
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: {
      PREF_STRING: 32,
      getPrefType: k => (k === 'egdesk.recordingTimeline' ? 32 : 0),
      getStringPref: k => (k === 'egdesk.recordingTimeline' ? 'on' : ''),
    },
    env: {},
  }), false)
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: {},
    env: { [SCREEN_RECORDING_FLAG]: 'on', [RECORDING_TIMELINE_FLAG]: 'on' },
  }), true)
  // Lane P6S-b: the egdesk.screenRecording pref alone is not the master flag
  assert.equal(isChromeRecordingTimelineEnabled({
    prefs: {
      PREF_STRING: 32,
      getPrefType: k => (k === 'egdesk.recordingTimeline' || k === 'egdesk.screenRecording' ? 32 : 0),
      getStringPref: k => (k === 'egdesk.recordingTimeline' || k === 'egdesk.screenRecording' ? 'on' : ''),
    },
    env: {},
  }), false)

  // Fake window, document, IOUtils, and NetworkObserver
  const listeners = new Map()
  const fakeWindow = {
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) },
    setTimeout,
    clearTimeout,
  }
  const actorMessages = []
  const fakeBrowserCard = {
    id: 'card-browser-1',
    isConnected: true,
    classList: { contains: c => c === 'egd-browser-card' },
    _xulBrowser: {
      browsingContext: {
        id: 77,
        currentWindowGlobal: {
          getActor: () => ({ sendAsyncMessage: (name, data) => actorMessages.push({ name, data }) }),
        },
      },
    },
  }
  // Lane P6S-b: getElementById returns the SAME layer object every time so a leaked listener is visible.
  const layerListeners = new Set()
  const fakeLayer = {
    addEventListener(type, fn) { layerListeners.add(`${type}`); this[`_${type}`] = fn },
    removeEventListener(type, fn) { if (this[`_${type}`] === fn) layerListeners.delete(`${type}`) },
  }
  const fakeDoc = {
    getElementById: () => fakeLayer,
    querySelectorAll: sel => (sel === '.egd-browser-card' ? [fakeBrowserCard] : []),
  }
  let ioWrites = 0
  const fakeIOUtils = {
    makeDirectory: async () => { ioWrites += 1 },
    write: async () => { ioWrites += 1 },
  }
  // Single writer is the bridge: a fake bridge ingest that accepts every batch.
  const posted = []

  let capturedNetOpts = null
  let netDestroyed = false
  let clock = 1_765_732_000_000
  const startedAtMs = clock

  const ctrl = createRecordingTimelineController({
    window: fakeWindow,
    document: fakeDoc,
    IOUtils: fakeIOUtils,
    fetch: async (_url, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 } },
    now: () => clock,
    isEnabled: () => true,
    ensureActor: () => true,
    releaseActor: () => {},
    createNetworkObserver: opts => {
      capturedNetOpts = opts
      return {
        setSaveRequestAndResponseBodies() {},
        destroy() { netDestroyed = true },
      }
    },
  })
  ctrl.attachWindowListeners()

  // Simulate P6a window CustomEvent('egdesk-recording-state') start
  await ctrl.onRecordingEvent({
    state: 'started',
    id: 'rec-20261215030000-aabbcc',
    startedAtMs,
    dir,
  }, 'dom')
  assert.equal(ctrl.active(), true)
  assert.equal(capturedNetOpts.decodeResponseBodies, false)
  assert.equal(capturedNetOpts.bodyLimit, 0)
  assert.equal(actorMessages.some(m => m.name === 'EGDeskRecordingTimeline:Start'), true)
  assert.equal(layerListeners.size, 2)

  // Child actor reports synchronous request with channelId 'ch-9'
  clock += 100
  ctrl.onBrowserActorEvent({ cardId: 'card-browser-1', bcId: 77 }, {
    sessionId: 'rec-20261215030000-aabbcc',
    wallMs: clock,
    source: 'browser',
    stepId: 'step-b1-1',
    kind: 'network.request',
    data: {
      channelId: 'ch-9',
      method: 'GET',
      url: 'http://127.0.0.1:41234/data?token=[REDACTED]',
      attribution: { confidence: 'exact', method: 'sync-handler', hasUserGesture: true },
    },
  })

  // Parent NetworkObserver receives response for channelId 'ch-9' (including cookies/auth which must be dropped)
  clock += 35
  const fakeChannel = {
    channelId: 'ch-9',
    requestMethod: 'GET',
    URI: { spec: 'http://127.0.0.1:41234/data?token=secretValue&page=1' },
    loadInfo: { browsingContextID: 77 },
  }
  assert.equal(capturedNetOpts.ignoreChannelFunction(fakeChannel), false)
  assert.equal(capturedNetOpts.ignoreChannelFunction({ loadInfo: { browsingContextID: 999 } }), true)
  const owner = capturedNetOpts.onNetworkEvent({}, fakeChannel)
  owner.addRequestCookies([{ name: 'sid', value: 'secretCookie' }])
  owner.addRequestPostData({ text: 'secretPostBody' })
  owner.addResponseHeaders({
    headers: [
      { name: 'Set-Cookie', value: 'sid=secretCookie2' },
      { name: 'Authorization', value: 'Bearer secretAuth' },
      { name: 'Content-Type', value: 'application/json' },
    ],
  })
  owner.addResponseStart({ status: 200, statusText: 'OK' })
  owner.addResponseContent({ text: '{"secret":"never"}' })
  owner.addEventTimings(35)

  // Simulate P6a stop event
  clock += 40
  const stopRes = await ctrl.onRecordingEvent({
    state: 'stopped',
    id: 'rec-20261215030000-aabbcc',
    startedAtMs,
    dir,
  }, 'dom')
  assert.equal(stopRes.ok, true)
  assert.equal(ctrl.active(), false)
  assert.equal(netDestroyed, true)
  assert.equal(actorMessages.some(m => m.name === 'EGDeskRecordingTimeline:Stop'), true)

  assert.equal(layerListeners.size, 0)
  // Nothing is written locally (no IOUtils writes, no file); every entry went to the bridge.
  assert.equal(ioWrites, 0)
  assert.equal(fs.existsSync(path.join(dir, 'rec-20261215030000-aabbcc.timeline.jsonl')), false)
  assert.ok(posted.length >= 1)
  assert.ok(posted.every(b => b.id === 'rec-20261215030000-aabbcc'))
  const raw = JSON.stringify(posted)
  assert.doesNotMatch(raw, /secretValue|secretCookie|secretPostBody|secretAuth|never/)
  const rows = posted.flatMap(b => b.events)
  const netResp = rows.find(r => r.kind === 'network.response')
  assert.ok(netResp)
  assert.equal(netResp.stepId, 'step-b1-1')
  assert.equal(netResp.data.status, 200)
  assert.equal(netResp.data.contentType, 'application/json')
  assert.equal(netResp.data.queryRedacted, true)
  assert.equal(rows.at(-1).kind, 'recording.stop')
})
