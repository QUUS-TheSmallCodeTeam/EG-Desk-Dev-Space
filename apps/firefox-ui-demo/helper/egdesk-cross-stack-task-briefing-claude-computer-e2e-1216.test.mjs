// Cross-Stack Live Adversarial E2E Regression Suite — Cycle AC (임시 이름(승인 대기))
// Covers Stack 1 (Task/Recovery-Journal), Stack 2 (Briefing/Board-Presentation HTTP),
// and Stack 3 (Claude Bounded/Reader/Route/Capacity/MCP + Computer-Control/Adapter/Observe + Own-Tools/Command-Runner).
// Pure Node only — ZERO Headless Firefox, ZERO live bridge/profile touches.
import assert from 'node:assert/strict'
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'

import { CLAUDE_TRANSPORT_CHECKED_VERSION } from './claude-engine-transport.mjs'
import { verifyComputerControlOff } from './codex-computer-control.mjs'
import { createBoardPresentationHttpHandler } from './egdesk-board-presentation-http.mjs'
import { attachBoardVisual } from './egdesk-board-visual-packet.mjs'
import { openBriefingBindings } from './egdesk-briefing-bindings.mjs'
import { createBriefingEngine } from './egdesk-briefing-engine.mjs'
import {
  briefingCheckDto,
  enumerateBriefingFacts,
  normalizeBriefingCheckDto,
  resolveDesign,
  runBriefingFlow,
} from './egdesk-briefing-flow.mjs'
import { fillOutputSchema, slotSchema, stripNulls, violation } from './egdesk-briefing-output-schema.mjs'
import { createPrefillStore, requestKey } from './egdesk-briefing-prefill.mjs'
import { enumerateSkeleton, normalizeMaterials, runSkeletonFlow } from './egdesk-briefing-skeleton.mjs'
import { claudeBoundedInitDiagnosis, verifyClaudeBoundedThread } from './egdesk-claude-bounded.mjs'
import { browserSchemaReady, claudeBrowserLive } from './egdesk-claude-browser-route.mjs'
import { createClaudeReaderEvidence } from './egdesk-claude-capacity.mjs'
import { createClaudeProcessBudget } from './egdesk-claude-limits.mjs'
import { createEgdeskClaudeMcp } from './egdesk-claude-mcp.mjs'
import { ClaudeReaderClient } from './egdesk-claude-reader.mjs'
import { COMMAND_TOOL_NAME, createCommandExecutorProvider } from './egdesk-command-executor.mjs'
import { commandEnvironment, createCommandRunner } from './egdesk-command-runner.mjs'
import { createComputerAdapter, refusedResult } from './egdesk-computer-adapter.mjs'
import { appDenied, bundleDenied, computerAppCard, createComputerObserveProvider } from './egdesk-computer-observe.mjs'
import { ownToolsIsolationOverrides, readOwnToolsIsolation } from './egdesk-own-tools-isolation.mjs'
import { autosaveWindowMerges, planDeskRetention } from './egdesk-recovery-journal.mjs'
import { normalizeTaskGate, openTaskGraph } from './egdesk-task-graph.mjs'
import { createTaskHttpHandler } from './egdesk-task-http.mjs'
import { createNativeTaskAdapter } from './egdesk-task-native.mjs'
import { nativeHash, openNativeTaskLedger } from './egdesk-task-native-store.mjs'
import { createTaskSourceHttpHandler, looksSecret, openTaskSourceRegistry } from './egdesk-task-sources.mjs'
import { openTaskStore } from './egdesk-task-store.mjs'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'

const SECRETS = [
  'AIzaSyD1234567890abcdefghijkLMNOPQRST',
  'ya29.a0AfB_byC1234567890abcdefghijklm',
  'sk-proj-secretValue1234567890abcdef',
  'Bearer superSecretToken1234567890',
  'Cookie: session_id=topsecret987654',
  `${'비밀번호'.normalize('NFD')}: hunter2secret99`,
]
const SECRET_NEEDLES = [
  'AIzaSyD1234567890',
  'ya29.a0AfB_byC123456',
  'sk-proj-secretValue123',
  'superSecretToken123',
  'topsecret987654',
  'hunter2secret99',
]

function assertNoSecrets(text, label = '') {
  const s = String(text ?? '')
  for (const needle of SECRET_NEEDLES) {
    assert.equal(s.includes(needle), false, `${label} leaked secret fragment: ${needle}`)
  }
}

function makeTempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function listenHttp(t, getHandler) {
  let bound = null
  const server = http.createServer(async (req, res) => {
    try {
      const port = server.address().port
      const url = new URL(req.url, `http://127.0.0.1:${port}`)
      const handled = await bound(req, res, url)
      if (!handled && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end('{"error":"unhandled"}')
      }
    } catch {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end('{"error":"internal"}')
      }
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  bound = getHandler(port)
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { server, port }
}

function httpReq(port, method, reqPath, body = undefined, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body))
    const req = http.request({
      host: '127.0.0.1', port, method, path: reqPath,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(raw !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {}),
        ...headers,
      },
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (raw !== null) req.write(raw)
    req.end()
  })
}

function rawTcpSend(port, payload) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1')
    const chunks = []
    sock.setTimeout(3000, () => { sock.destroy(); resolve(Buffer.concat(chunks).toString('utf8')) })
    sock.on('connect', () => sock.write(payload))
    sock.on('data', d => chunks.push(d))
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    sock.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
    sock.on('error', err => {
      if (chunks.length) resolve(Buffer.concat(chunks).toString('utf8'))
      else reject(err)
    })
  })
}

function makeTinyPngDataUrl() {
  const crcTable = Uint32Array.from({ length: 256 }, (_, b) => {
    for (let i = 0; i < 8; i++) b = (b >>> 1) ^ ((b & 1) ? 0xedb88320 : 0)
    return b
  })
  const crc32 = buf => {
    let c = 0xffffffff
    for (const b of buf) c = (c >>> 8) ^ crcTable[(c ^ b) & 255]
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const out = Buffer.allocUnsafe(data.length + 12)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 4, 'latin1')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

// ===========================================================================
// STACK 1 — Task HTTP + Graph + Store + Native + Sources + Recovery Journal
// ===========================================================================

test('Stack 1: live Task + Task-Sources HTTP enforces 405+Allow, query/Host/Origin/413 keep-alive close, multi-board isolation, cycle rejection, and __proto__ rejection', async t => {
  const wfDir = makeTempDir(t, 'egd-ac-s1-wf-')
  const wf = openWorkflowStore({ directory: wfDir })
  t.after(() => wf.close())
  const store = await openTaskStore({ store: wf })
  const ledger = await openNativeTaskLedger({ store: wf })
  const sources = await openTaskSourceRegistry({ store: wf, getOwnerKey: () => 'owner-A' })
  const fakeChat = {
    send: async () => new Promise(() => {}),
    interrupt: async () => ({ accepted: true }),
    resume: async () => ({}),
    snapshot: () => ({}),
  }
  const adapter = createNativeTaskAdapter({
    chat: fakeChat,
    resolveTaskInput: ctx => sources.resolve(ctx),
    ledger,
    captureScope: () => ({ ownerKey: 'owner-A', generation: 1, delegationKey: 'del-1' }),
    assertDelegationCurrent: () => true,
  })
  const graph = await openTaskGraph({
    store,
    execute: ctx => adapter.execute(ctx),
    interrupt: ctx => adapter.interrupt(ctx),
    requestApproval: ctx => adapter.requestApproval(ctx),
    verifyReceipt: input => adapter.verifyReceipt(input),
  })
  t.after(() => graph.close())

  const { port } = await listenHttp(t, p => {
    const taskH = createTaskHttpHandler({ graph, adapter, ensureAuth: async () => {}, port: p })
    const srcH = createTaskSourceHttpHandler({ sources, ensureAuth: async () => {}, port: p })
    return async (req, res, url) => (await taskH(req, res, url)) || (await srcH(req, res, url))
  })

  // 405 + Allow headers & unexpected query rejection
  const postState = await httpReq(port, 'POST', '/tasks/state?graphId=g1', {})
  assert.equal(postState.status, 405)
  assert.equal(postState.headers.allow, 'GET')

  const getSubmit = await httpReq(port, 'GET', '/tasks/submit')
  assert.equal(getSubmit.status, 405)
  assert.equal(getSubmit.headers.allow, 'POST')

  const querySubmit = await httpReq(port, 'POST', '/tasks/submit?extra=1', { boardId: 'board-A', graph: {} })
  assert.equal(querySubmit.status, 400)

  const getSources = await httpReq(port, 'GET', '/task-sources')
  assert.equal(getSources.status, 405)
  assert.equal(getSources.headers.allow, 'POST')

  const querySources = await httpReq(port, 'POST', '/task-sources?extra=1', { boardId: 'board-A', message: 'hi' })
  assert.equal(querySources.status, 400)

  // Host / Origin / Sec-Fetch-Site fail-closed
  assert.equal((await httpReq(port, 'POST', '/task-sources', { boardId: 'board-A', message: 'hi' }, { Host: 'evil.example:9999' })).status, 403)
  assert.equal((await httpReq(port, 'POST', '/task-sources', { boardId: 'board-A', message: 'hi' }, { Origin: 'https://evil.example' })).status, 403)
  assert.equal((await httpReq(port, 'POST', '/tasks/submit', { boardId: 'board-A', graph: {} }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)

  // 413 keep-alive desync check on raw TCP socket
  const bigBody = JSON.stringify({ boardId: 'board-A', message: 'x'.repeat(200_000) })
  const rawRes = await rawTcpSend(
    port,
    `POST /task-sources HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(bigBody)}\r\n\r\n${bigBody}`,
  )
  assert.match(rawRes, /^HTTP\/1\.1 413 /i)
  assert.match(rawRes, /connection:\s*close/i)

  // __proto__ / constructor payload rejection
  assert.equal((await httpReq(port, 'POST', '/task-sources', '{"boardId":"board-A","message":"hi","__proto__":{"polluted":true}}')).status, 400)
  assert.equal(({}).polluted, undefined)

  // Register sources for Board A and Board B concurrently
  const [srcA, srcB] = await Promise.all([
    httpReq(port, 'POST', '/task-sources', { boardId: 'board-A', message: 'Work for Board A' }),
    httpReq(port, 'POST', '/task-sources', { boardId: 'board-B', message: 'Work for Board B' }),
  ])
  assert.equal(srcA.status, 201)
  assert.equal(srcB.status, 201)

  // Cyclic dependency graph rejected fail-closed
  const cyclic = await httpReq(port, 'POST', '/tasks/submit', {
    boardId: 'board-A',
    graph: {
      graphId: 'g-cycle', requestId: 'req-cyc', runId: 'run-cyc', parentTaskId: null, requestedBy: 'owner-A',
      tasks: [
        { taskId: 't1', ownerId: 'w1', sourceRef: srcA.json.sourceRef, dependsOn: ['t2'], approvalRequired: false },
        { taskId: 't2', ownerId: 'w1', sourceRef: srcA.json.sourceRef, dependsOn: ['t1'], approvalRequired: false },
      ],
    },
  })
  assert.equal(cyclic.status, 400)
  assert.equal(cyclic.json.code, 'E_TASK_INPUT')

  // Concurrent multi-board submit + board isolation on cancel
  const scopeA = { graphId: 'g-A', requestId: 'req-A', runId: 'run-A', parentTaskId: null, requestedBy: 'owner-A' }
  const scopeB = { graphId: 'g-B', requestId: 'req-B', runId: 'run-B', parentTaskId: null, requestedBy: 'owner-A' }
  const [subA, subB] = await Promise.all([
    httpReq(port, 'POST', '/tasks/submit', {
      boardId: 'board-A',
      graph: { ...scopeA, tasks: [{ taskId: 'tA', ownerId: 'w1', sourceRef: srcA.json.sourceRef, dependsOn: [], approvalRequired: false }] },
    }),
    httpReq(port, 'POST', '/tasks/submit', {
      boardId: 'board-B',
      graph: { ...scopeB, tasks: [{ taskId: 'tB', ownerId: 'w1', sourceRef: srcB.json.sourceRef, dependsOn: [], approvalRequired: false }] },
    }),
  ])
  assert.equal(subA.status, 201)
  assert.equal(subB.status, 201)

  // Board B cannot cancel Board A's graph
  const crossCancel = await httpReq(port, 'POST', '/tasks/cancel', { boardId: 'board-B', scope: scopeA })
  assert.equal(crossCancel.status, 409)
  assert.equal((await httpReq(port, 'GET', '/tasks/state?graphId=g-A')).json.native.fenced, false)

  // Board A cancels its own graph; Board B stays active/unfenced
  const okCancel = await httpReq(port, 'POST', '/tasks/cancel', { boardId: 'board-A', scope: scopeA })
  assert.equal(okCancel.status, 202)
  assert.equal((await httpReq(port, 'GET', '/tasks/state?graphId=g-A')).json.native.fenced, true)
  assert.equal((await httpReq(port, 'GET', '/tasks/state?graphId=g-B')).json.native.fenced, false)
})

test('Stack 1: Task HTTP/Sources scrub secrets in 4xx errors and reject lone UTF-16 surrogates, DEL, and secret answers', async t => {
  const sources = await openTaskSourceRegistry({ getOwnerKey: () => 'owner-A' })
  for (const s of SECRETS) assert.equal(looksSecret(s), true, `looksSecret missed secret: ${s}`)
  await assert.rejects(() => sources.register({ boardId: 'board-A', message: 'bad \uD800 surrogate' }), err => err?.code === 'TASK_SOURCE_INPUT')
  await assert.rejects(() => sources.recordAnswer({ boardId: 'board-A', graphId: 'g1', taskId: 't1', gateId: 'gate1', text: 'bad \uD800 answer' }), err => err?.code === 'TASK_GATE_ANSWER')
  assert.throws(() => normalizeTaskGate({ gateId: 'g1', kind: 'userAction', label: 'bad \uD800 label' }), err => err?.code === 'E_TASK_INPUT')
  // Note: normalizeGateAnswer keeps raw '\uD800' parity per scripts/egdesk-task-answer-flow.test.mjs:173

  // Native adapter rejects lone surrogate and DEL in boardId
  const wfDir = makeTempDir(t, 'egd-ac-s1-sur-')
  const wf = openWorkflowStore({ directory: wfDir })
  t.after(() => wf.close())
  const ledger = await openNativeTaskLedger({ store: wf })
  const adapter = createNativeTaskAdapter({
    chat: { send: async () => ({}), interrupt: async () => {}, resume: async () => ({}), snapshot: () => ({}) },
    resolveTaskInput: () => ({ message: 'ok' }),
    ledger,
    captureScope: () => ({ ownerKey: 'owner-A', generation: 1, delegationKey: 'del-1' }),
    assertDelegationCurrent: () => true,
  })
  const minGraph = { graphId: 'g1', requestId: 'r1', runId: 'run1', parentTaskId: null, requestedBy: 'owner-A', tasks: [{ taskId: 't1', ownerId: 'w1', sourceRef: 's1', dependsOn: [], approvalRequired: false }] }
  await assert.rejects(() => adapter.registerGraph({ boardId: 'board-\uD800', graph: minGraph }), err => err?.code === 'TASK_SCOPE')
  await assert.rejects(() => adapter.registerGraph({ boardId: 'board-\u007f', graph: minGraph }), err => err?.code === 'TASK_SCOPE')

  const secretErr = Object.assign(new Error(`denied ${SECRETS.join(' ')}`), { httpStatus: 403, code: `LEAK_${SECRETS[0]}` })
  const { port } = await listenHttp(t, p => {
    const srcH = createTaskSourceHttpHandler({ sources, ensureAuth: async () => { throw secretErr }, port: p })
    const taskH = createTaskHttpHandler({
      graph: { submitGraph: async g => g, getGraph: () => null },
      adapter: { registerGraph: async () => {}, getState: () => null, boardState: () => ({}) },
      ensureAuth: async () => { throw secretErr },
      port: p,
    })
    return async (req, res, url) => (await srcH(req, res, url)) || (await taskH(req, res, url))
  })
  const rSrc = await httpReq(port, 'POST', '/task-sources', { boardId: 'board-A', message: 'hi' })
  assert.equal(rSrc.status, 403)
  assert.equal(rSrc.json.code, 'TASK_SOURCE_ERROR')
  assertNoSecrets(rSrc.text, 'POST /task-sources 403')

  const rTask = await httpReq(port, 'GET', '/tasks/state?graphId=g1')
  assert.equal(rTask.status, 403)
  assert.equal(rTask.json.code, 'TASK_ERROR')
  assertNoSecrets(rTask.text, 'GET /tasks/state 403')
})

test('Stack 1: Task Store / Native Ledger / Task Sources reject symlink-ancestor legacyDirectory and corrupt legacy JSON', async t => {
  const base = makeTempDir(t, 'egd-ac-s1-sym-')
  const outside = path.join(base, 'outside')
  const nested = path.join(outside, 'nested')
  fs.mkdirSync(nested, { recursive: true, mode: 0o700 })
  const symDir = path.join(base, 'sym')
  fs.symlinkSync(outside, symDir)

  const emptyEv = []
  fs.writeFileSync(path.join(nested, 'task-events.json'), JSON.stringify({ version: 1, events: emptyEv, digest: createHash('sha256').update(JSON.stringify(emptyEv)).digest('hex') }))
  const emptyLedger = { version: 1, revision: 0, graphs: [], attempts: [], approvals: [], boardFences: [] }
  fs.writeFileSync(path.join(nested, 'native-task-ledger.json'), JSON.stringify({ state: emptyLedger, digest: nativeHash(emptyLedger) }))
  const emptySources = []
  fs.writeFileSync(path.join(nested, 'task-sources.json'), JSON.stringify({ version: 1, sources: emptySources, digest: createHash('sha256').update(JSON.stringify(emptySources)).digest('hex') }))

  for (const badDir of [path.join(symDir, 'nested'), path.join(symDir, '.')]) {
    const wfDir = makeTempDir(t, 'egd-ac-s1-wf-sym-')
    const wf = openWorkflowStore({ directory: wfDir })
    try {
      const ts = await openTaskStore({ store: wf, legacyDirectory: badDir })
      await assert.rejects(() => ts.load(), TypeError)
      await assert.rejects(() => openNativeTaskLedger({ store: wf, legacyDirectory: badDir }), TypeError)
      await assert.rejects(() => openTaskSourceRegistry({ store: wf, legacyDirectory: badDir, getOwnerKey: () => 'owner' }), TypeError)
    } finally {
      wf.close()
    }
  }

  // Truncated/corrupt legacy JSON fails closed without resetting
  const corruptDir = makeTempDir(t, 'egd-ac-s1-corrupt-')
  fs.writeFileSync(path.join(corruptDir, 'task-events.json'), '{"version":1,"events":[')
  fs.writeFileSync(path.join(corruptDir, 'native-task-ledger.json'), '{bad json')
  fs.writeFileSync(path.join(corruptDir, 'task-sources.json'), '{"version":1')
  const wfDir2 = makeTempDir(t, 'egd-ac-s1-wf-cor-')
  const wf2 = openWorkflowStore({ directory: wfDir2 })
  try {
    const ts = await openTaskStore({ store: wf2, legacyDirectory: corruptDir })
    await assert.rejects(() => ts.load(), err => err?.code === 'E_TASK_STORE_CORRUPT')
    await assert.rejects(() => openNativeTaskLedger({ store: wf2, legacyDirectory: corruptDir }), err => err?.code === 'NATIVE_LEDGER_CORRUPT')
    await assert.rejects(() => openTaskSourceRegistry({ store: wf2, legacyDirectory: corruptDir, getOwnerKey: () => 'owner' }), err => err?.code === 'E_TASK_SOURCES_CORRUPT')
  } finally {
    wf2.close()
  }
})

test('Stack 1: Recovery Journal rejects hostile rules, NaN offsets/rows, and corrupt future windowStart', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0)
  const rows = [
    { generation: 5, createdAt: now - 1000, bytes: 100, shared: false },
    { generation: 4, createdAt: now - 100 * 86_400_000, bytes: 100, shared: false },
  ]
  assert.throws(() => planDeskRetention(rows, { now, rule: { recent: -1, dailyDays: 30, maxBytes: 1000 } }), TypeError)
  assert.throws(() => planDeskRetention(rows, { now, rule: { recent: 1, dailyDays: NaN, maxBytes: 1000 } }), TypeError)
  assert.throws(() => planDeskRetention(rows, { now, rule: { recent: 1, dailyDays: 1, maxBytes: -5 } }), TypeError)
  assert.throws(() => planDeskRetention(rows, { now, utcOffsetMinutes: NaN }), TypeError)
  assert.throws(() => planDeskRetention(rows, { now, utcOffsetMinutes: 9999 }), TypeError)
  assert.throws(() => planDeskRetention([{ generation: NaN, createdAt: now, bytes: 10, shared: false }], { now }), TypeError)
  assert.equal(
    autosaveWindowMerges({ head: { generation: 1, reason: 'autosave', createdAt: 1000, windowStart: 999_999_999 }, ts: 500_000 }),
    false,
  )
  assert.equal(
    autosaveWindowMerges({ head: { generation: 1, reason: 'autosave', createdAt: 1000, windowStart: 900 }, ts: 10_000, contested: null }),
    true,
  )
})

// ===========================================================================
// STACK 2 — Briefing Flow + Engine + Bindings + Prefill + Schema + Presentation HTTP + Visual Packet
// ===========================================================================

test('Stack 2: openBriefingBindings rejects symlink-ancestor dataDir without creating directories inside target', t => {
  const base = makeTempDir(t, 'egd-ac-s2-sym-')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(outside, { mode: 0o700 })
  const symDir = path.join(base, 'sym')
  fs.symlinkSync(outside, symDir)
  for (const bad of [path.join(symDir, 'nested-new'), path.join(symDir, '.')]) {
    const m = openBriefingBindings({ dataDir: bad, log: () => {} })
    assert.equal(m.status, 'unavailable')
  }
  assert.equal(fs.existsSync(path.join(outside, 'nested-new')), false)
})

test('Stack 2: live Board Presentation HTTP enforces Host/Origin/405/413/415/query fail-closed, cross-board/conversation isolation, and secret scrubbing', async t => {
  const { port } = await listenHttp(t, p => createBoardPresentationHttpHandler({
    credentials: { getApiKey: () => 'sk-test-key-12345678901234567890', savedAt: () => 1 },
    getMode: () => 'on',
    budget: { canSpend: () => true, record: () => {} },
    port: p,
    briefing: {
      order: 'skeleton',
      prefill: 'on',
      runFor: () => ({ conversationId: 'conv-A', runId: 'run-A', answerId: 'ans-A', status: 'completed', boardId: 'board-A' }),
      materialsFor: () => [{ alias: 'm1', title: 'Board A Report', excerpt: 'Details', at: '2026-12-16', status: 'done', boardId: 'board-A' }],
      engineFor: () => async () => null,
      propose: async () => ({ id: 'b1', steps: [] }),
      publishOutput: async () => ({ output: { id: '00000000-0000-4000-8000-000000000001', outputKey: 'k1' } }),
    },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ output: [] }) }),
  }))

  // Host / Origin / Sec-Fetch-Site / 405+Allow / 415 / query fail-closed
  assert.equal((await httpReq(port, 'POST', '/decision/board-presentation/prepare', {}, { Host: 'evil.example:9' })).status, 403)
  assert.equal((await httpReq(port, 'POST', '/decision/board-presentation/prepare', {}, { Origin: 'https://evil.example' })).status, 403)
  assert.equal((await httpReq(port, 'POST', '/decision/board-presentation/prepare', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  const getPrep = await httpReq(port, 'GET', '/decision/board-presentation/prepare')
  assert.equal(getPrep.status, 405)
  assert.equal(getPrep.headers.allow, 'POST')
  assert.equal((await httpReq(port, 'POST', '/decision/board-presentation/prepare', '{}', { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await httpReq(port, 'POST', '/decision/briefing-observe?extra=1', { flow: 'on', report: 'ok' })).status, 400)

  // 413 keep-alive close on oversized prepare body
  const hugePrep = JSON.stringify({ cue: 'x'.repeat(10_000), wide: true, tall: true, items: [{ kind: '메모', focus: true, movable: true }] })
  const raw413 = await rawTcpSend(
    port,
    `POST /decision/board-presentation/prepare HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(hugePrep)}\r\n\r\n${hugePrep}`,
  )
  assert.match(raw413, /^HTTP\/1\.1 413 /i)
  assert.match(raw413, /connection:\s*close/i)

  // Secret scrubbing on /decision/board-presentation/prepare cue
  const prep = await httpReq(port, 'POST', '/decision/board-presentation/prepare', {
    cue: `정리해줘 ${SECRETS[0]} ${SECRETS[2]} ${SECRETS[5]}`,
    wide: true,
    tall: true,
    items: [
      { kind: '메모', focus: true, movable: true },
      { kind: '자료', focus: false, movable: true },
    ],
  })
  assert.equal(prep.status, 200)
  assertNoSecrets(prep.text, 'board-presentation/prepare')

  // Cross-conversation spoof rejected in observe()
  const spoof = await httpReq(port, 'POST', '/decision/briefing-observe', {
    flow: 'on',
    report: 'Board A summary',
    conversationId: 'conv-B',
    runId: 'run-A',
    currentAnswerId: 'ans-A',
    candidates: [],
  })
  assert.equal(spoof.status, 200)
  assert.deepEqual(spoof.json, { status: 'skipped', reason: 'run-mismatch' })
})

test('Stack 2: Briefing Flow/Skeleton/Visual Packet isolate boards, scrub secrets, preserve surrogate pairs, and harden schema/prefill', async () => {
  // Cross-board isolation + secret scrubbing + surrogate-safe clean()
  const emojiLabel = '가'.repeat(39) + '🚀'
  const e = enumerateBriefingFacts({
    report: `${emojiLabel} and Card ${SECRETS[0]} and Secret Board B`,
    boardId: 'board-A',
    candidates: [
      { id: 'c1', boardId: 'board-A', ref: { sourceId: 's1' }, kind: 'source', label: emojiLabel, onBoard: true, maySend: true },
      { id: 'c2', boardId: 'board-A', ref: { sourceId: 's2' }, kind: 'source', label: `Card ${SECRETS[0]}`, gist: `Note ${SECRETS[3]} ${SECRETS[4]}`, onBoard: true, maySend: true },
      { id: 'c3', boardId: 'board-B', ref: { sourceId: 's3' }, kind: 'source', label: 'Secret Board B', onBoard: true, maySend: true },
    ],
  })
  assert.equal(e.targets.some(x => x.id === 'c3'), false)
  assert.equal(e.targets[0].label.isWellFormed(), true)
  assertNoSecrets(JSON.stringify(e.targets), 'enumerateBriefingFacts')

  const dto = briefingCheckDto(
    [{ alias: 'S1', text: 'Check step', targets: ['T1'] }],
    e,
    { items: [{ name: 'step_unclear', scope: 'S1', aliases: ['S1'], measure: { count: 1 } }] },
    { title: 'Title' },
  )
  assert.ok(normalizeBriefingCheckDto(dto) !== null)
  assert.equal(resolveDesign({ title: 'T', steps: [{ text: 'bad \uD800 text', targets: ['T1'], fallback: 'fb' }] }, e).ok, false)

  // Skeleton cross-board material isolation & secret scrubbing
  const mats = normalizeMaterials([
    { alias: 'm1', title: `Doc ${SECRETS[1]}`, excerpt: `Body ${SECRETS[2]} ${SECRETS[5]}`, at: '2026-12-16', status: 'done' },
  ])
  assertNoSecrets(JSON.stringify(mats), 'normalizeMaterials')
  const skel = enumerateSkeleton({
    boardId: 'board-A',
    materials: [
      { alias: 'm1', boardId: 'board-A', title: 'Alpha Plan', excerpt: 'A', at: '2026-12-16', status: 'done' },
      { alias: 'm2', boardId: 'board-B', title: 'Private B Plan', excerpt: 'B', at: '2026-12-16', status: 'done' },
    ],
  })
  assert.equal(skel.materials.length, 1)
  assert.equal(skel.materials[0].title, 'Alpha Plan')

  // Visual packet rejects non-string/surrogate cue and scrubs secrets
  const validVisual = {
    image: makeTinyPngDataUrl(),
    width: 1, height: 1,
    composition: { density: 'balanced', readability: 'comfortable', alignment: 'aligned', flow: 'linked', focus: 'prominent', distribution: 'balanced', openSpace: 'room', movement: 'low' },
    candidates: ['tidy'],
  }
  const basePrepared = cueText => ({
    status: 'prepared',
    options: ['keep', 'overview'],
    packet: {
      input: [{ role: 'user', content: [{ type: 'input_text', text: cueText }, { type: 'input_json', data: { selected: [] } }] }],
      questions: [{ type: 'choice', name: 'board_view', instructions: 'pick', choices: [{ value: '현재 배치 유지' }, { value: '선택 자료 전체 보기' }] }],
    },
  })
  assert.equal(attachBoardVisual(basePrepared(123), validVisual), null)
  assert.equal(attachBoardVisual(basePrepared('bad\uD800cue'), validVisual), null)
  const attached = attachBoardVisual(basePrepared(`정리해줘 ${SECRETS[0]} ${SECRETS[3]}`), validVisual)
  assert.ok(attached)
  assertNoSecrets(JSON.stringify(attached), 'attachBoardVisual')

  // Hostile schema inputs
  let deep = { name: 'leaf', type: 'text' }
  for (let i = 0; i < 60; i++) deep = { name: `n${i}`, type: 'list', of: [deep] }
  assert.throws(() => slotSchema(deep, { materials: ['M1'] }), TypeError)
  assert.throws(() => slotSchema({ name: 'rows', type: 'list', of: [null] }, { materials: ['M1'] }), TypeError)
  assert.throws(() => slotSchema({ name: 'rows', type: 'list', of: [{ name: '__proto__', type: 'text' }] }, { materials: ['M1'] }), TypeError)
  assert.throws(() => fillOutputSchema({ items: [{ id: '__proto__', slots: [{ name: 'a', type: 'text' }] }] }), TypeError)
  assert.ok(violation('bad\uD800val', { type: 'string' }) !== null)
  assert.ok(violation(NaN, { type: 'number' }) !== null)
  assert.ok(violation(Infinity, { type: 'number' }) !== null)
  assert.ok(violation(new Array(10_005).fill('a'), { type: 'array', items: { type: 'string' } }) !== null)
  const stripped = stripNulls('briefing_fill', JSON.parse('{"title":"ok","items":{"__proto__":{"slots":{"x":"1"}},"P1":{"slots":{"__proto__":"bad","a":"ok"}}}}'))
  assert.equal(Object.hasOwn(stripped.items, '__proto__'), false)
  assert.equal(Object.hasOwn(stripped.items.P1.slots, '__proto__'), false)

  // Prefill store: circular key, replyMax cap, NaN clock, invalid keys, pre-aborted idle
  const circ = {}
  circ.self = circ
  assert.match(requestKey(circ), /^[a-f0-9]{64}$/)
  let nowVal = 1000
  const store = createPrefillStore({ now: () => nowVal, limits: { replyMax: 64, ttlMs: 100 } })
  assert.equal(store.begin(''), null)
  assert.equal(store.begin(null), null)
  const entry = store.begin('conv-1/ans-1')
  await entry.speculate(async () => ({ title: 'x'.repeat(200), items: {} }), { kind: 'briefing_fill', id: 1 })
  assert.equal(await entry.serve({ kind: 'briefing_fill', id: 1 }), undefined)
  const acIdle = new AbortController()
  acIdle.abort()
  entry.judging(1)
  await entry.idle(10_000, { signal: acIdle.signal })
  nowVal = NaN
  assert.equal(store.has('conv-1/ans-1'), false)
})

test('Stack 2: pre-aborted AbortSignal cancels Briefing Engine, Flow, and Skeleton with 0 model/judge calls', async () => {
  const ac = new AbortController()
  ac.abort()
  let modelCalls = 0
  let judgeCalls = 0
  const engine = createBriefingEngine({ runText: async () => { modelCalls++; return '{"title":"t","steps":[]}' }, signal: ac.signal })
  assert.equal(await engine({ kind: 'briefing_design', targets: [], facts: {} }), null)
  assert.equal(engine.lastFailure(), 'aborted')
  assert.equal(modelCalls, 0)

  const fakeJudge = {
    prepare: async () => { judgeCalls++; return { status: 'prepared', ticket: 't1', preview: {} } },
    run: async () => { judgeCalls++; return { status: 'ok', answers: {} } },
    cancel: async () => {},
  }
  const flowRes = await runBriefingFlow({
    report: 'Compare Card One and Card Two',
    candidates: [
      { id: 'c1', ref: { sourceId: 's1' }, kind: 'source', label: 'Card One', onBoard: true, maySend: true },
      { id: 'c2', ref: { sourceId: 's2' }, kind: 'source', label: 'Card Two', onBoard: true, maySend: true },
    ],
    decide: { placement: fakeJudge, check: fakeJudge },
    engine: async () => { modelCalls++; return null },
    signal: ac.signal,
  })
  assert.equal(flowRes.reason, 'aborted')
  assert.equal(judgeCalls, 0)

  const skelRes = await runSkeletonFlow({
    request: 'Compare v1 and v2',
    materials: [
      { alias: 'm1', title: 'Doc v1', excerpt: 'a', at: '2026-12-15', status: 'done' },
      { alias: 'm2', title: 'Doc v2', excerpt: 'b', at: '2026-12-16', status: 'done' },
    ],
    judge: fakeJudge,
    fill: async () => { modelCalls++; return null },
    signal: ac.signal,
  })
  assert.equal(skelRes.reason, 'aborted')
  assert.equal(judgeCalls, 0)
  assert.equal(modelCalls, 0)
})

// ===========================================================================
// STACK 3 — Claude Bounded/Reader/Route/Capacity/Limits/MCP + Computer + Command
// ===========================================================================

test('Stack 3: Claude Capacity, Reader, Browser-Route, Bounded, and MCP fail closed on hostile inputs and security boundaries', async t => {
  const base = makeTempDir(t, 'egd-ac-s3-claude-')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(outside, { mode: 0o700 })
  const symWs = path.join(base, 'sym-ws')
  fs.symlinkSync(outside, symWs)
  const fakeBin = path.join(base, 'fake-claude')
  fs.writeFileSync(fakeBin, '')

  // Capacity: bad limits, NaN clock, undefined ownerKey, NaN hookEvents
  const adapter = {
    ownerKey: () => undefined,
    contextObservation: () => ({
      ownerKey: undefined, engineBuild: CLAUDE_TRANSPORT_CHECKED_VERSION, observedAt: 1000, mcpOutputLimitTokens: 10000, basis: 'init', threadId: 't1',
      usage: { model: 'claude-sonnet-4-5', maxTokens: 100000, rawMaxTokens: 200000, totalTokens: 1000 },
    }),
    isolationEvents: () => ({ hookEvents: NaN }),
  }
  assert.throws(() => createClaudeReaderEvidence({
    adapter,
    snapshot: () => ({ version: CLAUDE_TRANSPORT_CHECKED_VERSION, auth: { status: 'signedIn', method: 'claudeai' } }),
    limits: { observationTtlMs: NaN, policyTtlMs: -1, readerInputOverheadTokens: -10 },
  }), TypeError)
  const ev = createClaudeReaderEvidence({
    adapter,
    snapshot: () => ({ version: CLAUDE_TRANSPORT_CHECKED_VERSION, auth: { status: 'signedIn', method: 'claudeai' } }),
    env: {},
    now: () => NaN,
    probe: () => ({ status: 'clear', reasons: [], sources: [], hash: 'a'.repeat(64) }),
  })
  assert.equal(ev.isolationProof({ authority: { engineId: 'claude', ownerKey: undefined, engineProfileId: null, epoch: 1 } }), null)
  assert.equal(ev.readCapacity({ authority: { engineId: 'claude', ownerKey: undefined, engineProfileId: null, epoch: 1 }, configuration: { model: 'claude-sonnet-4-5' } }), null)

  // Reader: NaN clock expiry, symlink workspace, pre-aborted signal (0 budget leases / 0 transports)
  const scope = { engineId: 'claude', engineProfileId: null, ownerKey: 'owner-1', epoch: 1 }
  const hash64 = 'a'.repeat(64)
  const capOk = () => ({
    capacity: { status: 'verified', source: 'native-observation', engineId: 'claude', fallback: false, model: 'claude-sonnet-4-5', engineBuild: CLAUDE_TRANSPORT_CHECKED_VERSION, metadataHash: hash64, usableContextWindow: 100000, toolOutputLimitTokens: 10000, inputOverheadTokens: 512, estimator: { kind: 'utf8-upper-bound', verified: true, version: 'v1' } },
    usage: { usedTokens: 100 },
    readerBudget: { maxInputTokens: 65536, inputOverheadTokens: 8192 },
  })
  const readerNan = new ClaudeReaderClient({
    getScope: () => scope,
    snapshot: () => ({ version: CLAUDE_TRANSPORT_CHECKED_VERSION, auth: { status: 'signedIn', method: 'claudeai' } }),
    executablePath: fakeBin, env: {}, now: () => NaN,
    getReadCapacity: capOk,
    getIsolationProof: () => ({ status: 'verified', ...scope, engineBuild: CLAUDE_TRANSPORT_CHECKED_VERSION, metadataHash: hash64, expiresAt: 1, hooksDisabled: true, noApiKey: true }),
  })
  assert.equal(readerNan.readiness({ model: 'claude-sonnet-4-5', effort: 'low' }).ready, false)

  const budget = createClaudeProcessBudget({ total: 2, parent: 1, reader: 1 })
  let spawned = 0
  const readerSym = new ClaudeReaderClient({
    getScope: () => scope,
    snapshot: () => ({ version: CLAUDE_TRANSPORT_CHECKED_VERSION, auth: { status: 'signedIn', method: 'claudeai' } }),
    executablePath: fakeBin, env: {}, now: () => 1000, processBudget: budget,
    createWorkspace: async () => ({ cwd: path.join(symWs, 'nested'), dispose: async () => {} }),
    createTransport: () => { spawned++; throw new Error('must not spawn') },
    getReadCapacity: capOk,
    getIsolationProof: () => ({ status: 'verified', ...scope, engineBuild: CLAUDE_TRANSPORT_CHECKED_VERSION, metadataHash: hash64, expiresAt: 999999, hooksDisabled: true, noApiKey: true }),
  })
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(() => readerSym.read({
    readerSessionId: 'rs-0', parentThreadId: 'pt-1', sourceId: 'src-1', sourceHash: hash64,
    text: 'hello', range: { startOffset: 0, endOffset: 5 }, intent: 'summarize', maxOutputChars: 1000,
    model: 'claude-sonnet-4-5', effort: 'low', signal: ac.signal,
  }), err => err?.code === 'READ_CANCELLED')
  assert.equal(budget.snapshot().reader, 0)
  await assert.rejects(() => readerSym.read({
    readerSessionId: 'rs-1', parentThreadId: 'pt-1', sourceId: 'src-1', sourceHash: hash64,
    text: 'hello', range: { startOffset: 0, endOffset: 5 }, intent: 'summarize', maxOutputChars: 1000,
    model: 'claude-sonnet-4-5', effort: 'low',
  }), err => err?.code === 'READER_ISOLATION_UNAVAILABLE')
  assert.equal(spawned, 0)
  assert.equal(budget.snapshot().reader, 0)

  // Browser-Route fail-closed + cross-account check
  assert.equal(claudeBrowserLive(null), false)
  assert.equal(claudeBrowserLive({ harness: {}, toolProviders: 'bad' }), false)
  assert.equal(browserSchemaReady({ claudeLive: () => { throw new Error('boom') }, claudeReady: () => true, codexReady: () => true })({ engineId: 'claude' }), false)
  assert.equal(browserSchemaReady({ claudeLive: () => false, claudeReady: () => false, codexReady: null })({ engineId: 'codex' }), false)
  const routeCheck = browserSchemaReady({ claudeLive: () => true, claudeReady: r => r?.engineProfileId === 'acct-A', codexReady: () => false })
  assert.equal(routeCheck({ engineId: 'claude', engineProfileId: 'acct-A' }), true)
  assert.equal(routeCheck({ engineId: 'claude', engineProfileId: 'acct-B' }), false)

  // Bounded: sparse arrays, bad serverName, inherited-only properties
  // eslint-disable-next-line no-sparse-arrays
  assert.ok(claudeBoundedInitDiagnosis({ tools: [, 'mcp__egdesk__a'], mcp_servers: [{ name: 'egdesk' }], permissionMode: 'dontAsk' }) !== null)
  assert.ok(claudeBoundedInitDiagnosis({ tools: ['mcp____evil'], mcp_servers: [{ name: '' }], permissionMode: 'dontAsk' }, { serverName: '' }) !== null)
  const inherited = Object.create({ mode: 'browserBounded', builtinTools: 'none', permissionMode: 'dontAsk', mcp: 'egdesk-only', restricted: true })
  assert.throws(() => verifyClaudeBoundedThread({ egdeskBounded: inherited }, 'browserBounded'), err => err?.code === 'QA_POLICY_UNVERIFIED')

  // MCP: surrogate-safe description, secret error scrubbing, __proto__ args rejection, spoofed kind rejection
  const mcp = createEgdeskClaudeMcp({
    threadId: 'th-1',
    tools: [{ type: 'function', name: 'egdesk_card_read', description: 'a'.repeat(10) + '🚀', inputSchema: { type: 'object', properties: {} } }],
    limits: { maxDescription: 11 },
  })
  assert.equal(mcp.listTools()[0].description.isWellFormed(), true)
  assertNoSecrets(JSON.stringify(mcp.handle({ type: 'control_request', request_id: 'r1', request: { subtype: 'mcp_message', server_name: SECRETS[0], message: { jsonrpc: '2.0', id: 1, method: 'ping' } } })), 'mcp server_name')
  assertNoSecrets(JSON.stringify(mcp.handle({ type: 'control_request', request_id: 'r2', request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 2, method: SECRETS[2] } } })), 'mcp method')
  const spoofedKind = mcp.handle({ type: 'control_request', kind: 'mcpMessage', requestId: 'fake', request_id: 'r-spoof', request: { subtype: 'other' } })
  assert.deepEqual(spoofedKind, {})
  const protoCall = mcp.handle({
    type: 'control_request', request_id: 'r3',
    request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_card_read', arguments: JSON.parse('{"__proto__":{"polluted":true}}') } } },
  })
  assert.equal(protoCall.serverRequest, undefined)
})

test('Stack 3: Computer Control / Adapter / Observe fail closed on malformed server, mid-flight demotion, forbidden surfaces, secrets, and pre-aborted signals', async () => {
  await assert.rejects(
    () => verifyComputerControlOff(async () => ({ data: [{ name: 'computer_use', tools: null, resources: [], resourceTemplates: [], runtimeStatus: 'disabled' }] }), 'th-1', { computerUse: new Set(['computer_use']), directNames: new Set(['computer_use']) }),
    err => err?.code === 'COMPUTER_CONTROL_UNVERIFIED',
  )

  const ac = new AbortController()
  ac.abort()
  let calls = 0
  const adapter = createComputerAdapter({
    provider: {
      listApps: async () => { calls++; return { apps: [] } },
      capture: async () => ({ frame: { windowId: 1, width: 100, height: 100, scale: 1, geometryRevision: 1 }, image: { mime: 'image/png', data: `not-base64 ${SECRETS[0]}` } }),
      readElements: async () => ({
        window: { windowId: 1 }, geometryRevision: 1, truncated: false, complete: true, sensitiveOmitted: 0,
        elements: [{ index: 'e1', role: 'AXSecureTextField', label: 'Password', value: 'PlainSecretPass!', sensitive: false }],
      }),
    },
    deliveryCeiling: 'view-only',
  })
  const aborted = await adapter.call('listApps', {}, { signal: ac.signal })
  assert.equal(calls, 0)
  assert.equal(aborted.effect, 'refused')
  assertNoSecrets(JSON.stringify(refusedResult('custom', { hint: `fail ${SECRETS[0]} ${SECRETS[3]}` })), 'refusedResult')
  const el = await adapter.call('readElements', { target: { app: 'Notes' } })
  assert.equal(el.elements.elements[0].value, undefined)
  assert.equal(el.elements.elements[0].sensitive, true)
  const cap = await adapter.call('capture', { target: { app: 'Notes' } })
  assert.equal(cap.image, null)

  // Observe: deny-list hardening, mid-flight screenLocked & permission demotion, pre-aborted signal, secret masking
  assert.equal(bundleDenied(' com.apple.Terminal '), true)
  assert.equal(appDenied({ name: ' Terminal ', pid: 10 }), true)
  assert.equal(appDenied({ name: 'Claude Desktop', pid: 11 }), true)
  assert.equal(appDenied({ name: 'Terminal.app', pid: 12 }), true)
  assert.equal(appDenied({ name: 'Notes', bundleId: 'com.apple.Notes', pid: 13 }), false)
  assertNoSecrets(computerAppCard(`App ${SECRETS[0]}`).message, 'computerAppCard')

  let perms = { screenLocked: false, screenRecording: true, accessibility: true }
  let captureCount = 0
  const obs = createComputerObserveProvider({
    host: {
      ready: async () => {},
      permissions: async () => perms,
      listApps: async () => ({ apps: [{ name: `Notes ${SECRETS[0]}`, bundleId: 'com.example.notes', pid: 777, policy: 'regular', active: true }] }),
      listWindows: async () => ({ windows: [{ windowId: 9, pid: 777, layer: 0, onScreen: true, title: `Win ${SECRETS[4]}`, bounds: { x: 0, y: 0, width: 400, height: 300 } }] }),
      capture: async () => {
        captureCount++
        return {
          frame: { windowId: 9, width: 400, height: 300, scale: 1, geometryRevision: 1 },
          image: { mime: 'image/png', data: 'iVBORw0KGgo=' },
          masked: { count: 1, reasons: [`secret ${SECRETS[2]}`] },
        }
      },
      readElements: async () => ({ window: { windowId: 9 }, geometryRevision: 1, elements: [] }),
    },
    ask: async () => {
      perms = { screenLocked: true, screenRecording: false, accessibility: false }
      return 'accept'
    },
  })
  // Pre-aborted signal makes 0 host calls
  const preAborted = await obs.dispatch({ id: 'r0' }, { tool: 'egdesk_computer_capture', callId: 'c0', arguments: { app: 'com.example.notes' }, signal: ac.signal })
  assert.match(preAborted.contentItems[0].text, /app_not_approved/)
  assert.equal(captureCount, 0)

  // Mid-flight demotion while approval prompt is open
  const demoted = await obs.dispatch({ id: 'r1' }, { tool: 'egdesk_computer_capture', callId: 'c1', arguments: { app: 'com.example.notes' } })
  assert.equal(captureCount, 0)
  assert.match(demoted.contentItems[0].text, /screen_locked/)

  // Clean capture scrubs secrets from app name & masked reasons
  perms = { screenLocked: false, screenRecording: true, accessibility: true }
  const obsClean = createComputerObserveProvider({
    host: {
      ready: async () => {},
      permissions: async () => perms,
      listApps: async () => ({ apps: [{ name: `Notes ${SECRETS[0]}`, bundleId: '', pid: 777, policy: 'regular', active: true }] }),
      listWindows: async () => ({ windows: [{ windowId: 9, pid: 777, layer: 0, onScreen: true, title: 'Doc', bounds: { x: 0, y: 0, width: 400, height: 300 } }] }),
      capture: async () => ({
        frame: { windowId: 9, width: 400, height: 300, scale: 1, geometryRevision: 1 },
        image: { mime: 'image/png', data: 'iVBORw0KGgo=' },
        masked: { count: 1, reasons: [`secret ${SECRETS[2]}`] },
      }),
      readElements: async () => ({ window: { windowId: 9 }, geometryRevision: 1, elements: [] }),
    },
    ask: async () => 'accept',
  })
  const okCap = await obsClean.dispatch({ id: 'r2' }, { tool: 'egdesk_computer_capture', callId: 'c2', arguments: { app: `Notes ${SECRETS[0]}` } })
  assertNoSecrets(okCap.contentItems[0].text, 'computer-observe capture')
})

test('Stack 3: Own-Tools Isolation, Command Executor, and Command Runner enforce symlink cwd, secret env scrubbing, real process-group cleanup (0 orphans), and output caps', async t => {
  const base = makeTempDir(t, 'egd-ac-s3-cmd-')
  const outside = path.join(base, 'outside')
  const realWork = path.join(base, 'work')
  fs.mkdirSync(outside, { mode: 0o700 })
  fs.mkdirSync(realWork, { mode: 0o700 })
  const symRoot = path.join(base, 'sym-root')
  fs.symlinkSync(outside, symRoot)

  // Secret env scrubbing + prototype inheritance + NUL rejection
  const protoEnv = Object.assign(Object.create({ PATH: '/evil', OPENAI_API_KEY: 'sk-proto' }), {
    PATH: '/usr/bin:/bin',
    OPENAI_API_KEY: 'sk-proj-1234567890123456',
    ANTHROPIC_API_KEY: 'sk-ant-1234567890123456',
    GEMINI_API_KEY: 'AIzaSyD1234567890abcdefghijkLMNOPQRST',
    HOME: '/tmp/bad\0home',
  })
  const cleanEnv = commandEnvironment(protoEnv)
  assert.equal(cleanEnv.OPENAI_API_KEY, undefined)
  assert.equal(cleanEnv.ANTHROPIC_API_KEY, undefined)
  assert.equal(cleanEnv.GEMINI_API_KEY, undefined)
  assert.equal(cleanEnv.HOME, undefined)
  assert.equal(cleanEnv.PATH, '/usr/bin:/bin')

  // Command executor: symlink root (nested & trailing slash & dot), non-string cwd, invalid limits, surrogate-safe tail
  let ranCount = 0
  for (const badRoot of [symRoot, `${symRoot}/`, path.join(symRoot, '.'), path.join(symRoot, 'nested')]) {
    const execSym = createCommandExecutorProvider({
      mode: () => 'on',
      ledger: { check: async () => ({ decision: 'none' }) },
      workspaceOf: () => badRoot,
      runner: async () => { ranCount++; return { exitCode: 0, stdout: 'ok', stderr: '' } },
    })
    const res = await execSym.execute({ conversationId: 'c1', runId: 'r1', answerId: 'a1' }, { tool: COMMAND_TOOL_NAME, callId: 'k1', arguments: { command: 'echo hi' } })
    assert.equal(JSON.parse(res.contentItems[0].text).code, 'COMMAND_CWD_OUTSIDE')
  }
  assert.equal(ranCount, 0)

  const execHardened = createCommandExecutorProvider({
    mode: () => 'on',
    ledger: { check: async () => ({ decision: 'none' }) },
    workspaceOf: () => realWork,
    runner: async () => ({ exitCode: 0, stdout: 'a' + '🚀'.repeat(20), stderr: '' }),
    limits: { commandChars: NaN, outputChars: 5, timeoutMs: NaN, maxTimeoutMs: NaN },
  })
  const badCwd = await execHardened.execute({ conversationId: 'c1', runId: 'r1', answerId: 'a2' }, { tool: COMMAND_TOOL_NAME, callId: 'k2', arguments: { command: 'echo hi', cwd: ['../etc'] } })
  assert.equal(JSON.parse(badCwd.contentItems[0].text).code, 'COMMAND_CWD_OUTSIDE')
  const emojiOut = await execHardened.execute({ conversationId: 'c1', runId: 'r1', answerId: 'a3' }, { tool: COMMAND_TOOL_NAME, callId: 'k3', arguments: { command: 'echo hi' } })
  assert.equal(JSON.parse(emojiOut.contentItems[0].text).stdout.isWellFormed(), true)

  // Real spawned child process timeout + detached process-group grandchild cleanup (0 orphans, no hang)
  const pidFile = path.join(base, 'grandchild.pid')
  const realRunner = createCommandRunner({
    spawn: nodeSpawn,
    env: { PATH: '/usr/bin:/bin', HOME: base, TMPDIR: base },
    limits: { killGraceMs: 150, headBytes: 128, tailBytes: 128 },
  })
  const runResult = await realRunner({
    command: `sleep 30 & echo $! > "${pidFile}"; wait`,
    cwd: realWork,
    timeoutMs: 120,
  })
  assert.equal(runResult.timedOut, true)
  const grandchildPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 1)
  let alive = false
  try { process.kill(grandchildPid, 0); alive = true } catch {}
  if (alive) { try { process.kill(grandchildPid, 'SIGKILL') } catch {} }
  assert.equal(alive, false, 'grandchild process must not survive as orphan after timeout')

  // Oversized stdout cap with hostile NaN/negative limits
  const capRunner = createCommandRunner({
    spawn: nodeSpawn,
    env: { PATH: '/usr/bin:/bin', HOME: base, TMPDIR: base },
    limits: { headBytes: NaN, tailBytes: -10 },
  })
  const bigRes = await capRunner({
    command: `${JSON.stringify(process.execPath)} -e "process.stdout.write('A'.repeat(200000))"`,
    cwd: realWork,
    timeoutMs: 3000,
  })
  assert.equal(bigRes.truncated, true)
  assert.ok(bigRes.stdout.length <= 25_000)

  // Own-Tools Isolation: secret/surrogate scrubbing & non-polluting __proto__ server name
  const iso = await readOwnToolsIsolation(async () => ({ data: [] }), {
    threadId: 'th-1',
    startResult: { model: `model-${SECRETS[0]}`, reasoningEffort: 'a'.repeat(19) + '🚀' },
  })
  assertNoSecrets(JSON.stringify(iso), 'readOwnToolsIsolation')
  assert.equal(iso.effort.isWellFormed(), true)
  const ov = ownToolsIsolationOverrides([{ name: '__proto__', tools: {}, resources: [], resourceTemplates: [], pluginId: null }], new Set(['__proto__']))
  assert.equal(({}).enabled, undefined)
  assert.equal(Object.hasOwn(ov.config.mcp_servers ?? {}, '__proto__'), true)
})
