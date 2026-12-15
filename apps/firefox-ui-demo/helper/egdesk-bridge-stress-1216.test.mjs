// 임시 이름(승인 대기): bridge-http-stress-1216 regression test
// Covers genuine HTTP 500 TypeError / pending-RPC / late-header crashes discovered by
// end-to-end isolated Bridge HTTP stress & chaos testing against base commit 306326dc.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createDeskToolsHttpHandler,
  validateDeskAnnotatePayload,
  validateDeskArrangePayload,
} from './egdesk-desk-tools-http.mjs'
import {
  sanitizeCanvasContext,
  shouldAutoPresentVisualBrief,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { boardToJsonCanvas } from './egdesk-json-canvas.mjs'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'
import { createOntologyHttpHandler } from './egdesk-ontology-http.mjs'
import { handleProfileHttp } from './egdesk-profile-http.mjs'
import { readJsonBody, sendJson } from './codex-bridge-http.mjs'

const COERCION_TRAP = Object.freeze({ toString: 1, valueOf: 2 })
const PORT = 49999

function trustedReq(method, pathname, body = null, extraHeaders = {}) {
  const raw = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
  return {
    method,
    url: pathname,
    headers: {
      host: `127.0.0.1:${PORT}`,
      origin: 'chrome://browser',
      ...(raw !== null ? { 'content-type': 'application/json', 'content-length': String(raw.length) } : {}),
      ...extraHeaders,
    },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (raw !== null) yield raw
    },
  }
}

function mockRes(overrides = {}) {
  return {
    status: null,
    headers: {},
    body: null,
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    setHeaderCalls: 0,
    setHeader(k, v) {
      this.setHeaderCalls += 1
      if (this.headersSent) throw Object.assign(new Error('Cannot set headers after they are sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
      this.headers[k] = v
    },
    writeHead(status, headers = {}) {
      this.status = status
      this.headersSent = true
      Object.assign(this.headers, headers)
    },
    end(chunk = '') {
      this.writableEnded = true
      this.body = chunk ? JSON.parse(String(chunk)) : null
    },
    ...overrides,
  }
}

test('egdesk-desk-tools-http rejects non-primitive coercion traps cleanly (400) and settles /v1/desk/respond without hanging', async () => {
  const arrangeRes = validateDeskArrangePayload({
    placements: [{ cardId: 'card-1', x: COERCION_TRAP, y: COERCION_TRAP }],
  })
  assert.equal(arrangeRes.ok, false)

  const kindTrap = validateDeskAnnotatePayload({ kind: COERCION_TRAP, text: 'hello' })
  assert.equal(kindTrap.ok, false)

  const widgetTrap = validateDeskAnnotatePayload({ kind: 'widget', spec: { widgetType: COERCION_TRAP } })
  assert.equal(widgetTrap.ok, false)

  const highlightTrap = validateDeskAnnotatePayload({ kind: 'highlight', x: COERCION_TRAP, y: 10 })
  assert.equal(highlightTrap.ok, false)

  // Live handler: invalid payloads return 400 (never throw 500), and /v1/desk/respond with coercion-trap status settles the RPC cleanly.
  const dispatched = []
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    port: PORT,
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => 1,
    dispatchEvent: ev => {
      dispatched.push(ev)
      return { ok: true, transportId: 'tid-1' }
    },
    rpcTimeoutMs: 2000,
  })

  for (const [pathname, body] of [
    ['/v1/desk/arrange', { placements: [{ cardId: 'c1', x: COERCION_TRAP, y: COERCION_TRAP }] }],
    ['/v1/desk/annotate', { kind: COERCION_TRAP, text: 'hi' }],
    ['/v1/desk/annotate', { kind: 'widget', spec: { widgetType: COERCION_TRAP } }],
    ['/v1/desk/annotate', { kind: 'highlight', x: COERCION_TRAP, y: 10 }],
  ]) {
    const res = mockRes()
    await assert.doesNotReject(() => handler(trustedReq('POST', pathname, body), res, new URL(`http://127.0.0.1:${PORT}${pathname}`)))
    assert.equal(res.status, 400, `${pathname} must return 400, not throw/500`)
  }

  // Trigger a pending RPC and reply via /v1/desk/respond with status = COERCION_TRAP.
  const rpcRes = mockRes()
  const rpcPromise = handler(
    trustedReq('POST', '/v1/desk/arrange', { placements: [{ cardId: 'c1', x: 10, y: 20, width: 300, height: 200 }] }),
    rpcRes,
    new URL(`http://127.0.0.1:${PORT}/v1/desk/arrange`),
  )
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(dispatched.length, 1)
  assert.equal(handler.pendingCount(), 1)

  const replyRes = mockRes()
  await handler(
    trustedReq('POST', '/v1/desk/respond', { requestId: dispatched[0].requestId, transportId: 'tid-1', ok: false, status: COERCION_TRAP, error: 'bad status' }),
    replyRes,
    new URL(`http://127.0.0.1:${PORT}/v1/desk/respond`),
  )
  assert.equal(replyRes.status, 200)
  assert.equal(replyRes.body.accepted, true)
  assert.equal(handler.pendingCount(), 0, 'pending RPC must be settled immediately, not left dangling')

  await rpcPromise
  assert.equal(rpcRes.status, 400)
  assert.equal(rpcRes.body.ok, false)
})

test('EGDeskBriefSchema and visual brief HTTP reject coercion traps with 400 INVALID_BRIEF while preserving valid values', async () => {
  const badBriefs = [
    { id: 'm1', title: 'Metrics', blocks: [{ id: 'b1', type: 'metrics', items: [{ label: 'CPU', value: COERCION_TRAP }] }] },
    { id: 'mx1', title: 'Matrix', blocks: [{ id: 'b1', type: 'checklist', variant: 'matrix', columns: ['A', 'B'], rows: [{ label: 'R', cells: [{ text: COERCION_TRAP }, 'ok'] }] }] },
    { id: 'bc1', title: 'BarVal', blocks: [{ id: 'b1', type: 'bar-chart', items: [{ label: 'A', value: COERCION_TRAP }] }] },
    { id: 'bc2', title: 'BarMax', blocks: [{ id: 'b1', type: 'bar-chart', max: COERCION_TRAP, items: [{ label: 'A', value: 10 }] }] },
    { id: 'q1', title: 'Quad', blocks: [{ id: 'b1', type: 'quadrant', points: [{ label: 'P', x: COERCION_TRAP, y: 50 }] }] },
  ]
  for (const raw of badBriefs) {
    assert.doesNotThrow(() => validateVisualBrief(raw), `validateVisualBrief must not throw for ${raw.id}`)
  }

  // Valid numeric / string / boolean values continue to work unchanged.
  const validMetrics = validateVisualBrief({
    id: 'ok-1',
    title: 'Valid Metrics',
    blocks: [
      { id: 'b1', type: 'metrics', items: [{ label: 'Latency', value: 42 }, { label: 'Flag', value: true }] },
      { id: 'b2', type: 'bar-chart', max: '100', items: [{ label: 'A', value: '55.5' }] },
      { id: 'b3', type: 'quadrant', points: [{ label: 'P1', x: '25', y: 75 }] },
    ],
  })
  assert.equal(validMetrics.ok, true)
  assert.equal(validMetrics.brief.blocks[0].items[0].value, '42')
  assert.equal(validMetrics.brief.blocks[1].max, 100)
  assert.equal(validMetrics.brief.blocks[1].items[0].value, 55.5)

  // sanitizeCanvasContext & shouldAutoPresentVisualBrief survive coercion traps.
  const ctx = sanitizeCanvasContext({ cards: [{ id: 'c1', kind: COERCION_TRAP, title: 'Card' }] })
  assert.equal(ctx.cards.length, 1)
  assert.equal(ctx.cards[0].kind, 'card')
  const routeDecision = shouldAutoPresentVisualBrief({ cardCount: COERCION_TRAP, fileCount: COERCION_TRAP, text: 'hello' })
  assert.equal(routeDecision.route, 'chat-only')

  // HTTP /v1/brief/present and /v1/brief/:id/update return 400 (or 201 for matrix fallback) and never throw.
  const store = createVisualBriefStore({ dataDir: null })
  const handler = createVisualBriefHttpHandler({ store, port: PORT, send: sendJson, readBody: readJsonBody })

  // Seed a valid brief first for /update test.
  const seedRes = mockRes()
  await handler(
    trustedReq('POST', '/v1/brief/present', { id: 'seed-1', title: 'Seed', blocks: [{ id: 'h1', type: 'hero', headline: 'Hi' }] }),
    seedRes,
    new URL(`http://127.0.0.1:${PORT}/v1/brief/present`),
  )
  assert.equal(seedRes.status, 201)

  const presentRes = mockRes()
  await assert.doesNotReject(() => handler(
    trustedReq('POST', '/v1/brief/present', badBriefs[0]),
    presentRes,
    new URL(`http://127.0.0.1:${PORT}/v1/brief/present`),
  ))
  assert.equal(presentRes.status, 400)
  assert.equal(presentRes.body.code, 'INVALID_BRIEF')

  const updateRes = mockRes()
  await assert.doesNotReject(() => handler(
    trustedReq('POST', '/v1/brief/seed-1/update', { blocks: badBriefs[0].blocks }),
    updateRes,
    new URL(`http://127.0.0.1:${PORT}/v1/brief/seed-1/update`),
  ))
  assert.equal(updateRes.status, 400)
  assert.equal(updateRes.body.code, 'INVALID_BRIEF')
})

test('boardToJsonCanvas survives non-string coercion traps inside saved Board memos and label shapes', () => {
  const result = boardToJsonCanvas({
    agenda: { title: 'Export Stress Board' },
    cards: [],
    shapes: [
      { id: 's1', type: 'label', geometry: { x: 0, y: 0, width: 100, height: 40 }, runtimeState: { text: COERCION_TRAP } },
      { id: 's2', type: 'label', geometry: { x: 120, y: 0, width: 100, height: 40 }, runtimeState: { text: 'Valid Label' } },
    ],
    memos: [
      { id: 'm1', anchor: { kind: 'canvas', x: 10, y: 10 }, text: COERCION_TRAP },
    ],
  })
  assert.equal(result.canvas.nodes.some(n => n.text === 'Valid Label'), true)
  assert.equal(result.canvas.nodes.some(n => n.text === '메모'), true)
  assert.equal(result.report.omitted.some(o => o.id === 's1' && o.reason === 'empty-label'), true)
})

test('egdesk-screen-recording pushMask handles coercion-trap fallback reason without throwing', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-rec-mask-1216-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const fakeProc = new EventEmitter()
  fakeProc.exitCode = null
  fakeProc.signalCode = null
  fakeProc.killed = false
  fakeProc.stdout = new EventEmitter()
  fakeProc.stderr = new EventEmitter()
  const writes = []
  fakeProc.stdin = { write: line => { writes.push(line); return true }, on() {} }
  fakeProc.kill = () => { fakeProc.killed = true; fakeProc.exitCode = 0; fakeProc.emit('exit', 0, null) }

  let locateId = null
  const svc = createScreenRecordingService({
    dataDir: dir,
    port: PORT,
    enabled: () => true,
    exists: async () => true,
    recorderPath: '/x/egdesk-screen-recorder',
    verify: async () => ({ by: 'bridge', ok: true }),
    spawn: () => {
      queueMicrotask(() => fakeProc.stdout.emit('data', Buffer.from('{"event":"started","fps":5,"scale":1,"display":{"width":1280,"height":800},"windowIds":[1]}\n')))
      return fakeProc
    },
    broadcast: ev => {
      if (ev?.type === 'recording.command' && ev?.command === 'locate') {
        locateId = ev.id
        queueMicrotask(() => svc.report({ id: ev.id, state: 'located', pid: process.pid, geometry: { x: 0, y: 0, width: 1280, height: 800 } }))
      }
    },
  })

  const started = await svc.start({ source: 'egdesk-windows', label: 'mask-trap-test', fps: 5, maxMs: 10000 })
  assert.ok(locateId, 'locate command emitted')
  assert.equal(started.code, 200)

  const maskRes = mockRes()
  await assert.doesNotReject(() => svc.handle(
    trustedReq('POST', '/v1/recording/report', { id: locateId, state: 'mask', fallback: true, boxes: [], reason: COERCION_TRAP }),
    maskRes,
    new URL(`http://127.0.0.1:${PORT}/v1/recording/report`),
  ))
  assert.equal(maskRes.status, 200)
  assert.ok(writes.length >= 1)

  fakeProc.exitCode = 0
  fakeProc.emit('exit', 0, null)
  await svc.closing({ capMs: 500 })
})

test('createOntologyHttpHandler send guard never calls res.setHeader on already-sent or destroyed responses', async () => {
  const profileId = 'a'.repeat(64)
  const token = 'b'.repeat(64)
  const handler = createOntologyHttpHandler({
    port: PORT,
    binding: { profileId, token },
    store: { readGraph: async () => ({ nodes: [], edges: [] }) },
    windowLog: () => false,
    lint: () => false,
  })

  for (const state of [{ headersSent: true }, { destroyed: true }, { writableEnded: true }]) {
    const res = mockRes(state)
    const req = trustedReq('GET', '/ontology/graph', null, {
      'x-egdesk-ontology-profile': profileId,
      'x-egdesk-ontology-token': token,
    })
    await assert.doesNotReject(() => handler(req, res, new URL(`http://127.0.0.1:${PORT}/ontology/graph`)))
    assert.equal(res.setHeaderCalls, 0, 'must not touch headers on ended/destroyed/already-sent response')
  }
})

test('handleProfileHttp survives non-object throws from store without secondary TypeError', async () => {
  for (const thrown of [null, undefined]) {
    let reply = null
    const handled = await handleProfileHttp(
      trustedReq('GET', '/profiles'),
      new URL(`http://127.0.0.1:${PORT}/profiles`),
      {
        port: PORT,
        store: { list() { throw thrown } },
        send: (status, data) => { reply = { status, data } },
      },
    )
    assert.equal(handled, true)
    assert.equal(reply.status, 500)
    assert.equal(reply.data.code, 'PROFILE_ERROR')
  }
})
