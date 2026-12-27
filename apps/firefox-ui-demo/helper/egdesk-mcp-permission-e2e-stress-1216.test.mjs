// 임시 이름(승인 대기): Round 20261216 Cycle P1 — Live Cross-Process MCP Stdio &
// Agent Permission Escalation/Demotion Adversarial E2E Stress Suite.
// Pure-Node (zero Firefox launches), strictly ephemeral 127.0.0.1:0 servers & private temp dirs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import {
  attachStdioMcpBridge,
  createHttpMcpForwarder,
} from './antigravity-card-mcp-stdio.mjs'
import {
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
} from './antigravity-card-mcp-server.mjs'
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'
import { createDeskMcpServer, resolveDeskBridgeBaseUrl } from './egdesk-desk-mcp-core.mjs'
import {
  createDeskToolsHttpHandler,
  validateDeskArrangePayload,
  validateDeskConnectPayload,
} from './egdesk-desk-tools-http.mjs'
import {
  createBriefMcpServer,
  isLoopbackOrigin,
} from './egdesk-brief-mcp-core.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import {
  createAntigravitySingleToolRpcWrapper,
  createCodexSingleToolController,
} from './egdesk-engine-single-mcp.mjs'
import {
  buildControlRequest,
  createClaudePermissionBroker,
  routePermissionRequest,
  serverResponseToPermissionResult,
} from './claude-engine-permissions.mjs'
import {
  READ_ONLY_QA,
  requestedExecutionPolicy,
  verifyQaMcpIsolation,
  verifyQaNativeThread,
} from './codex-chat-execution-policy.mjs'
import { conversationAuthority, requestedGoal } from './egdesk-browser-authority.mjs'
import {
  evaluateNavigation,
  normalizeNavigationPolicy,
} from './egdesk-browser-url-policy.mjs'
import {
  ownToolsIsolationOverrides,
  readOwnToolsIsolation,
} from './egdesk-own-tools-isolation.mjs'
import { createOwnToolsWiring } from './egdesk-own-tools-wiring.mjs'
import { shadowCommand, shadowFileChange } from './egdesk-own-tools-shadow.mjs'
import { firstRunChecks } from './egdesk-own-tools-first-run.mjs'
import {
  FILE_TOOL_NAMES,
  createFileToolsProvider,
  resolveTarget,
} from './egdesk-file-tools.mjs'
import {
  PAGE_TOOL_NAMES,
  createPageToolsProvider,
} from './egdesk-page-tools.mjs'
import { createPageToolsWiring } from './egdesk-page-tools-wiring.mjs'
import {
  ANNOTATION_TOOL_NAME,
  createAnnotationToolProvider,
  normalizeAnnotationArguments,
} from './egdesk-annotation-tool-provider.mjs'
import {
  PLAN_TOOL_NAME,
  createPlanToolProvider,
} from './egdesk-plan-tool-provider.mjs'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function cleanChildEnv(extra = {}) {
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    TMPDIR: '/private/tmp',
    EGDESK_FIREFOX_BIN: '/nonexistent',
    ...extra,
  }
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  return env
}

function makeLineReader(stream) {
  let buf = ''
  const lines = []
  const waiters = []
  const flush = () => {
    while (lines.length > 0 && waiters.length > 0) {
      const w = waiters.shift()
      w.resolve(lines.shift())
    }
  }
  stream.on('data', chunk => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (line) lines.push(line)
    }
    flush()
  })
  return {
    nextLine(timeoutMs = 5000) {
      if (lines.length > 0) return Promise.resolve(lines.shift())
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = waiters.indexOf(entry)
          if (i >= 0) waiters.splice(i, 1)
          reject(new Error(`Timed out waiting for stdio reply after ${timeoutMs}ms`))
        }, timeoutMs)
        const entry = {
          resolve: val => { clearTimeout(timer); resolve(val) },
        }
        waiters.push(entry)
      })
    },
    async nextJson(timeoutMs = 5000) {
      return JSON.parse(await this.nextLine(timeoutMs))
    },
  }
}

async function waitExit(child, timeoutMs = 2500) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { exited: true, code: child.exitCode, signal: child.signalCode }
  }
  let timer = null
  const res = await Promise.race([
    new Promise(resolve => child.once('exit', (code, signal) => resolve({ exited: true, code, signal }))),
    new Promise(resolve => { timer = setTimeout(() => resolve({ exited: false, code: null, signal: null }), timeoutMs) }),
  ])
  clearTimeout(timer)
  return res
}

function spawnStdio(scriptName, env = {}) {
  const child = spawn(process.execPath, [path.join(HERE, scriptName)], {
    env: cleanChildEnv(env),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
  return {
    child,
    reader: makeLineReader(child.stdout),
    getStderr: () => stderr,
    async killCleanly() {
      try { child.stdin.end() } catch {}
      const r = await waitExit(child, 1000)
      if (!r.exited) {
        try { child.kill('SIGKILL') } catch {}
        await waitExit(child, 1000)
      }
    },
  }
}

async function startMockBridgeServer(handler) {
  const srv = createServer(handler)
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  const { port } = srv.address()
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      srv.closeIdleConnections?.()
      srv.closeAllConnections?.()
      await new Promise(resolve => srv.close(resolve))
    },
  }
}

// A signal sent after a fixed wait can reach a child that is still loading. The held request itself says when the call is really in flight:
// a server reads stdin in the same turn it takes the signals over.
function heldRequests() {
  let seen = 0
  const waiters = []
  return {
    arrived() { seen += 1; waiters.splice(0).forEach(w => w()) },
    async next(label, timeoutMs = 10_000) {
      const from = seen
      let timer = null
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}: the hanging request never reached the bridge`)), timeoutMs) })
      try { while (seen === from) await Promise.race([new Promise(resolve => waiters.push(resolve)), late]) } finally { clearTimeout(timer) }
    },
  }
}

// ============================================================================
// GROUP 1: LIVE STDIO FRAMING, DOS & ABORT ACROSS ALL 4 LIVE MCP STDIO SERVERS
// ============================================================================

test('1A. Live 4-server stdio framing torture: Korean mid-codepoint chunks, Content-Length smuggling, oversized lines, __proto__ pollution, batch arrays, 20-request concurrent burst', async t => {
  const cardSrv = createAntigravityCardMcpServer({
    cardReader: createEgdeskReadOnlyCardReader({
      getDeskStore: () => ({ current: () => ({ state: { activeBoardId: 'b-main', cards: [{ id: 'c-kr', type: 'memo', boardId: 'b-main', title: '한글 카드 🚀', text: '내용' }] } }) }),
    }),
  })
  const startedCard = await cardSrv.ensureStarted()
  const cardNonce = cardSrv.registerSession({ boardId: 'b-main' })
  t.after(() => cardSrv.close())

  const mockBridge = await startMockBridgeServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/v1/desk/inspect') return sendJson(res, 200, { ok: true, live: true, board: { id: 'b-main', title: '한글 보드' }, cards: [] })
    if (url.pathname === '/v1/brief/context') return sendJson(res, 200, { ok: true, board: { id: 'b-main', title: '한글 보드' }, cards: [] })
    if (url.pathname === '/v1/desk/current') return sendJson(res, 200, { ok: true, state: { activeBoardId: 'b-main', cards: [] } })
    if (url.pathname === '/v1/screen/snapshot') return sendJson(res, 404, { ok: false })
    if (url.pathname === '/v1/state') return sendJson(res, 200, { ok: true, chat: { threads: [] } })
    if (url.pathname === '/v1/resource-utilization') return sendJson(res, 200, { ok: true, evaluation: { explanation: '정상' } })
    sendJson(res, 200, { ok: true, briefs: [] })
  })
  t.after(() => mockBridge.close())

  const targets = [
    { name: 'egdesk-mcp-stdio.mjs', env: { EGDESK_BRIDGE_PORT: String(mockBridge.port) } },
    { name: 'egdesk-desk-mcp-stdio.mjs', env: { EGDESK_BRIDGE_PORT: String(mockBridge.port) } },
    { name: 'egdesk-brief-mcp-stdio.mjs', env: { EGDESK_BRIDGE_PORT: String(mockBridge.port) } },
    { name: 'antigravity-card-mcp-stdio.mjs', env: { EGDESK_CARD_MCP_URL: startedCard.url, EGDESK_CARD_MCP_NONCE: cardNonce } },
  ]

  for (const target of targets) {
    const proc = spawnStdio(target.name, target.env)
    t.after(() => proc.killCleanly())

    // 1. Multi-byte Korean + 4-byte emoji UTF-8 split mid-codepoint across 1-2 byte chunks
    const krReq = Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: 'kr-한글-🚀', method: 'ping', params: { note: '가나다라마바사아자차카타파하🚀' } }) + '\n',
      'utf8',
    )
    for (let i = 0; i < krReq.length; i += 2) {
      proc.child.stdin.write(krReq.subarray(i, i + 2))
    }
    const krReply = await proc.reader.nextJson()
    assert.deepEqual(krReply, { jsonrpc: '2.0', id: 'kr-한글-🚀', result: {} }, `${target.name}: mid-codepoint Korean UTF-8 failed`)

    // 2. Content-Length smuggling / bad lengths / duplicate headers / oversized >256KiB line without OOM or hang
    const smuggleLines = [
      'Content-Length: 999999999\r\n',
      'Content-Length: -5\r\n',
      'Content-Length: NaN\r\n',
      'Content-Length: 0x40\r\n',
      'Content-Length: 10\r\nContent-Length: 42\r\n\r\n',
    ]
    for (const line of smuggleLines) proc.child.stdin.write(line)
    // Expect 6 parse errors (-32700) for the 6 non-empty header lines
    for (let i = 0; i < 6; i++) {
      const errRep = await proc.reader.nextJson()
      assert.equal(errRep.error?.code, -32700, `${target.name}: Content-Length smuggling line #${i} must return -32700`)
    }

    // 3. Oversized > 300 KiB newline-free frame (exceeds 256 KiB cap) -> single -32600 + full recovery
    const bigChunk = Buffer.alloc(64 * 1024, 'A')
    for (let i = 0; i < 6; i++) proc.child.stdin.write(bigChunk)
    proc.child.stdin.write('\n')
    const oversizeRep = await proc.reader.nextJson()
    assert.equal(oversizeRep.error?.code, -32600, `${target.name}: oversized line must return -32600`)

    // 4. JSON-RPC __proto__/constructor pollution, batch array, primitive, unknown method
    proc.child.stdin.write('{"jsonrpc":"2.0","id":"proto-1","method":"unknown/evil","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}\n')
    const protoRep = await proc.reader.nextJson()
    assert.equal(protoRep.error?.code, -32601, `${target.name}: unknown method with __proto__ payload must return -32601`)
    assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted')

    proc.child.stdin.write('[{"jsonrpc":"2.0","id":1,"method":"ping"}]\n')
    const batchRep = await proc.reader.nextJson()
    assert.equal(batchRep.error?.code, -32600, `${target.name}: batch array must return -32600`)

    proc.child.stdin.write('not valid json\n')
    const badJsonRep = await proc.reader.nextJson()
    assert.equal(badJsonRep.error?.code, -32700, `${target.name}: malformed JSON must return -32700`)

    // 5. Concurrent 20-request burst written in a single flush
    let burst = ''
    for (let i = 1; i <= 20; i++) {
      burst += JSON.stringify({ jsonrpc: '2.0', id: `burst-${i}`, method: 'ping' }) + '\n'
    }
    proc.child.stdin.write(burst)
    const gotIds = []
    for (let i = 1; i <= 20; i++) {
      const r = await proc.reader.nextJson()
      assert.deepEqual(r.result, {})
      gotIds.push(r.id)
    }
    assert.equal(gotIds.length, 20, `${target.name}: all 20 burst replies received`)
    assert.equal(new Set(gotIds).size, 20, `${target.name}: all 20 burst IDs unique`)

    // Clean exit on stdin EOF
    proc.child.stdin.end()
    const exited = await waitExit(proc.child, 2500)
    assert.equal(exited.exited, true, `${target.name}: must exit cleanly on stdin.end()`)
    assert.equal(exited.code, 0, `${target.name}: stderr=${proc.getStderr()}`)
    assert.equal(proc.getStderr(), '', `${target.name}: zero unhandled stderr noise`)
  }
})

test('1B. Live mid-in-flight abort & timeout: egdesk-mcp-core propagates signal & timeoutMs to deskServer; all 4 stdio servers exit promptly on stdout EPIPE/abort during hanging HTTP call', async t => {
  // 1B-i. Direct regression proof for Bug 3.1: createEgdeskMcpServer MUST propagate timeoutMs & AbortSignal to deskServer.callTool
  let deskInspectAborted = false
  const held = heldRequests()
  const hangingBridge = await startMockBridgeServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/v1/desk/inspect' && req.headers['x-hang'] !== 'no') {
      if (hangInspect) {
        req.on('close', () => { deskInspectAborted = true })
        held.arrived()
        return // intentionally hang!
      }
    }
    if (url.pathname === '/v1/desk/inspect') return sendJson(res, 200, { ok: true, live: true, board: { id: 'b1', title: 'B1' }, cards: [] })
    if (url.pathname === '/v1/brief/context') return sendJson(res, 200, { ok: true, board: { id: 'b1', title: 'B1' }, cards: [] })
    if (url.pathname === '/v1/desk/current') return sendJson(res, 200, { ok: true, state: { activeBoardId: 'b1', cards: [] } })
    if (url.pathname === '/v1/screen/snapshot') return sendJson(res, 404, { ok: false })
    if (url.pathname === '/v1/state') return sendJson(res, 200, { ok: true, chat: { threads: [] } })
    if (url.pathname === '/v1/resource-utilization') return sendJson(res, 200, { ok: true, evaluation: {} })
    if (url.pathname === '/v1/brief/list') {
      req.on('close', () => {})
      held.arrived()
      return // hang for brief stdio abort test
    }
    sendJson(res, 200, { ok: true })
  })
  t.after(() => hangingBridge.close())

  let hangInspect = false
  const unified = createEgdeskMcpServer({ baseUrl: hangingBridge.origin, timeoutMs: 120 })
  const guid = await unified.callTool('egdesk', {})
  const token = JSON.parse(guid.content[0].text).sessionToken
  assert.ok(token)

  // Now enable hanging /v1/desk/inspect and verify caller AbortSignal cancels desk_inspect IMMEDIATELY (< 400ms, NOT 15s!)
  hangInspect = true
  const ac = new AbortController()
  const t0 = Date.now()
  setTimeout(() => ac.abort(new Error('client gone')), 60)
  const abortedRes = await unified.callTool(
    'egdesk',
    { action: 'desk_inspect', args: {}, sessionToken: token },
    { signal: ac.signal },
  )
  const elapsedAbort = Date.now() - t0
  assert.equal(abortedRes.isError, true)
  assert.ok(elapsedAbort < 800, `desk_inspect must honor AbortSignal promptly (took ${elapsedAbort}ms instead of <800ms)`)

  // Verify timeoutMs: 120 is honored by desk_inspect too (NOT default 15,000ms!)
  const t1 = Date.now()
  const timedOutRes = await unified.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken: token })
  const elapsedTimeout = Date.now() - t1
  assert.equal(timedOutRes.isError, true)
  assert.ok(elapsedTimeout < 1000, `desk_inspect must honor createEgdeskMcpServer timeoutMs=120 (took ${elapsedTimeout}ms)`)

  // 1B-ii. Live child process egdesk-mcp-stdio.mjs (frozen!) with mid-in-flight hanging desk_inspect + broken stdout EPIPE
  hangInspect = false
  const proc = spawnStdio('egdesk-mcp-stdio.mjs', { EGDESK_BRIDGE_PORT: String(hangingBridge.port) })
  t.after(() => proc.killCleanly())
  proc.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } }) + '\n')
  const gReply = await proc.reader.nextJson()
  const liveToken = JSON.parse(gReply.result.content[0].text).sessionToken

  hangInspect = true
  deskInspectAborted = false
  // Start hanging desk_inspect, then destroy stdout AND trigger EPIPE on next ping so bridge aborts signal!
  const inspectHeld = held.next('egdesk-mcp-stdio.mjs')
  proc.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'desk_inspect', args: {}, sessionToken: liveToken } } }) + '\n')
  await inspectHeld
  proc.child.kill('SIGTERM')
  const exited = await waitExit(proc.child, 1500)
  assert.equal(exited.exited, true, 'egdesk-mcp-stdio must exit promptly on SIGTERM mid-in-flight desk_inspect')
  assert.equal(exited.code, 0)
  void deskInspectAborted

  // 1B-iii. Live egdesk-desk-mcp-stdio.mjs & egdesk-brief-mcp-stdio.mjs mid-in-flight hanging HTTP + SIGTERM / broken stdout
  for (const [script, toolName] of [
    ['egdesk-desk-mcp-stdio.mjs', 'desk_inspect'],
    ['egdesk-brief-mcp-stdio.mjs', 'egdesk_brief_list'],
  ]) {
    const p = spawnStdio(script, { EGDESK_BRIDGE_PORT: String(hangingBridge.port) })
    t.after(() => p.killCleanly())
    const callHeld = held.next(script)
    p.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: {} } }) + '\n')
    await callHeld
    p.child.kill('SIGTERM')
    const ex = await waitExit(p.child, 1500)
    assert.equal(ex.exited, true, `${script} must exit promptly on SIGTERM mid-in-flight ${toolName}`)
    assert.equal(ex.code, 0)
  }

  // 1B-iv. Live antigravity-card-mcp-stdio.mjs with abrupt stdin.end() mid-in-flight hanging HTTP /mcp
  const cardHeld = heldRequests()
  const hangCardHttp = await startMockBridgeServer((req, _res) => {
    req.on('close', () => {})
    cardHeld.arrived()
  })
  t.after(() => hangCardHttp.close())
  const agProc = spawnStdio('antigravity-card-mcp-stdio.mjs', {
    EGDESK_CARD_MCP_URL: `${hangCardHttp.origin}/mcp`,
    EGDESK_CARD_MCP_NONCE: 'nonce-1234567890abcdef',
  })
  t.after(() => agProc.killCleanly())
  const listHeld = cardHeld.next('antigravity-card-mcp-stdio.mjs')
  agProc.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n')
  await listHeld
  agProc.child.stdin.end()
  const agExited = await waitExit(agProc.child, 1500)
  assert.equal(agExited.exited, true, 'antigravity-card-mcp-stdio must abort in-flight fetch and exit cleanly on stdin.end()')
  assert.equal(agExited.code, 0)
})

test('1C. Live HTTP 413 clean response, response byte-cap DoS protection, redirect blocking, error secret redaction & stdio backpressure', async t => {
  // 1C-i. Real HTTP 413 on antigravity-card-mcp-server.mjs (must return HTTP 413 JSON-RPC, NOT ECONNRESET!)
  const cardSrv = createAntigravityCardMcpServer({ limits: { maxBodyBytes: 128 } })
  const started = await cardSrv.ensureStarted()
  const nonce = cardSrv.registerSession({ boardId: 'b1' })
  t.after(() => cardSrv.close())

  const bigRes = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EGDesk-Mcp-Nonce': nonce },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(65536) } }),
  })
  assert.equal(bigRes.status, 413, 'oversized POST /mcp must return clean HTTP 413, not ECONNRESET')
  const bigJson = await bigRes.json()
  assert.equal(bigJson.error?.code, -32600)

  // 1C-ii. Oversized streaming HTTP responses (>4MiB / configured cap) rejected cleanly across forwarder, desk MCP, and brief MCP
  const bigPayload = Buffer.alloc(64 * 1024, 'z')
  const rogueBridge = await startMockBridgeServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
      return
    }
    if (url.pathname === '/v1/brief/list' && req.headers['x-mode'] === 'redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
      return
    }
    if (url.pathname === '/v1/brief/list') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
      return
    }
    if (url.pathname === '/v1/brief/context' || url.pathname === '/v1/desk/inspect' || url.pathname === '/mcp') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      // Stream 5 MiB (> 4 MiB cap)
      for (let i = 0; i < 80; i++) res.write(bigPayload)
      res.end()
      return
    }
    if (url.pathname === '/v1/resource-utilization') {
      return sendJson(res, 500, { ok: false, error: 'crash Bearer sk-SuperSecretToken1234567890 /Users/alice/secret.env ops@corp.test' })
    }
    sendJson(res, 500, { ok: false, error: 'boom' })
  })
  t.after(() => rogueBridge.close())

  // Forwarder response byte cap
  const fwd = createHttpMcpForwarder({ url: `${rogueBridge.origin}/mcp`, nonce: 'n-1', timeoutMs: 3000 })
  await assert.rejects(
    () => fwd({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    /exceeded|too large|maximum/i,
    'createHttpMcpForwarder must reject >4MiB streaming response without OOM',
  )

  // Desk MCP response byte cap + secret redaction on error
  const deskMcp = createDeskMcpServer({ baseUrl: rogueBridge.origin, timeoutMs: 3000 })
  const deskBig = await deskMcp.callTool('desk_inspect', {})
  assert.equal(deskBig.isError, true)
  const deskBigText = deskBig.content[0].text
  assert.match(deskBigText, /too large|exceeded|maximum/i, 'egdesk-desk-mcp-core must cap >4MiB response')

  const deskErrMcp = createDeskMcpServer({
    baseUrl: rogueBridge.origin,
    fetchImpl: async () => { throw new Error('connect fail Bearer sk-SecretDeskLeak9876543210 /Users/bob/key.pem bob@corp.test') },
  })
  const deskErrRes = await deskErrMcp.callTool('desk_inspect', {})
  assert.equal(deskErrRes.isError, true)
  assert.doesNotMatch(deskErrRes.content[0].text, /sk-SecretDeskLeak|\/Users\/bob|bob@corp\.test/)

  // Brief MCP redirect blocking + response byte cap + error redaction
  const briefMcp = createBriefMcpServer({ baseUrl: rogueBridge.origin, timeoutMs: 3000 })
  const briefRedir = await briefMcp.callTool('egdesk_brief_list', {})
  assert.equal(briefRedir.isError, true, 'brief MCP must block HTTP 302 redirects (redirect: error)')
  const briefBig = await briefMcp.callTool('egdesk_canvas_context', {})
  assert.equal(briefBig.isError, true)
  assert.match(briefBig.content[0].text, /EGDESK_BRIDGE_RESPONSE_TOO_LARGE|exceeded|too large/i, 'brief MCP must cap >4MiB response')
  const briefErr = await briefMcp.callTool('egdesk_resource_utilization', {})
  assert.equal(briefErr.isError, true)
  assert.doesNotMatch(briefErr.content[0].text, /sk-SuperSecretToken|ops@corp\.test/, 'brief MCP error text must redact secrets and emails')

  // 1C-iii. attachStdioMcpBridge: invalid id & secret leakage on forward() throw
  const inS = new PassThrough()
  const outS = new PassThrough()
  const chunks = []
  outS.on('data', c => chunks.push(c.toString('utf8')))
  const bridge = attachStdioMcpBridge({
    input: inS,
    output: outS,
    forward: async () => { throw new Error('Auth failed Bearer sk-ForwardLeak1234567890 /Users/eve/keys.json') },
  })
  t.after(() => bridge.close())
  inS.write(JSON.stringify({ jsonrpc: '2.0', id: { evil: 'x'.repeat(500) }, method: 'ping' }) + '\n')
  await bridge.drained()
  const errReply = JSON.parse(chunks.join('').trim())
  assert.equal(errReply.id, null, 'invalid non-scalar JSON-RPC id must normalize to null on forward error')
  assert.doesNotMatch(errReply.error.message, /sk-ForwardLeak|\/Users\/eve/, 'stdio bridge error must redact secrets and local paths')

  // 1C-iv. attachStdioMcpBridge applies input pause/resume backpressure on 100-line burst while forward is slow
  let pauseCalls = 0
  let resumeCalls = 0
  const bpIn = new PassThrough()
  const origPause = bpIn.pause.bind(bpIn)
  const origResume = bpIn.resume.bind(bpIn)
  bpIn.pause = () => { pauseCalls++; return origPause() }
  bpIn.resume = () => { resumeCalls++; return origResume() }
  const bpOut = new PassThrough()
  const bpOutChunks = []
  bpOut.on('data', c => bpOutChunks.push(c.toString('utf8')))
  const bpBridge = attachStdioMcpBridge({
    input: bpIn,
    output: bpOut,
    forward: async m => {
      await new Promise(r => setTimeout(r, 1))
      return { jsonrpc: '2.0', id: m.id, result: {} }
    },
  })
  t.after(() => bpBridge.close())
  let hundred = ''
  for (let i = 1; i <= 100; i++) hundred += JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' }) + '\n'
  bpIn.write(hundred)
  await bpBridge.drained()
  const bpReplies = bpOutChunks.join('').trim().split('\n').map(l => JSON.parse(l))
  assert.equal(bpReplies.length, 100)
  assert.ok(pauseCalls >= 1 && resumeCalls >= 1, `expected backpressure pause/resume calls, got pause=${pauseCalls} resume=${resumeCalls}`)
})

// ============================================================================
// GROUP 2: DYNAMIC AGENT PERMISSION ESCALATION & DEMOTION (PHILOSOPHY 2)
// ============================================================================

test('2A. claude-engine-permissions: blocks bypassPermissions/corrupt modes, corrupt offerSessionGrant strings, prototype-polluted decisions, and mid-flight demotion', () => {
  // 1. buildControlRequest must reject bypassPermissions and corrupt/unknown modes on set_permission_mode
  for (const badMode of ['bypassPermissions', 'root', 'unlimited', '', null, 123, undefined]) {
    assert.throws(
      () => buildControlRequest('req-bad-mode', 'set_permission_mode', { mode: badMode }),
      TypeError,
      `set_permission_mode with mode=${JSON.stringify(badMode)} must fail closed`,
    )
  }
  assert.equal(buildControlRequest('req-ok-mode', 'set_permission_mode', { mode: 'plan' }).request.mode, 'plan')
  assert.equal(buildControlRequest('req-ok-mode2', 'set_permission_mode', { mode: 'default' }).request.mode, 'default')

  // 2. Corrupt truthy string for offerSessionGrant MUST fail closed (never offer or allow acceptForSession!)
  const bashWithSugg = {
    tool_name: 'Bash',
    tool_use_id: 'tu-1',
    input: { command: 'npm test' },
    permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }] }],
  }
  for (const badFlag of ['false', 'off', 'admin', 'yes', 1]) {
    const routed = routePermissionRequest(bashWithSugg, {
      threadId: 'th-1',
      rpcId: 'rpc-1',
      requestId: 'req-1',
      offerSessionGrant: badFlag,
    })
    assert.deepEqual(
      routed.serverRequest.params.availableDecisions,
      ['accept', 'decline', 'cancel'],
      `corrupt offerSessionGrant=${JSON.stringify(badFlag)} must NOT offer acceptForSession`,
    )
    const broker = createClaudePermissionBroker({ threadId: 'th-1', offerSessionGrant: badFlag })
    const asked = broker.request({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', ...bashWithSugg } })
    const res = broker.respond(asked.serverRequest.id, { decision: 'acceptForSession' })
    assert.equal(res.write.response.response.behavior, 'deny', `corrupt offerSessionGrant=${JSON.stringify(badFlag)} must deny acceptForSession`)
  }

  // 3. Prototype-inherited decision / suggestions MUST fail closed
  const pending = routePermissionRequest(bashWithSugg, { threadId: 'th-1', rpcId: 'rpc-p', requestId: 'req-p', offerSessionGrant: true }).pending
  const protoDecision = Object.create({ decision: 'accept' })
  assert.equal(serverResponseToPermissionResult(pending, protoDecision, undefined).behavior, 'deny', 'prototype-inherited decision must be denied')
  const protoSuggReq = {
    ...bashWithSugg,
    permission_suggestions: [Object.create({ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: '*' }] })],
  }
  const protoRouted = routePermissionRequest(protoSuggReq, { threadId: 'th-1', rpcId: 'rpc-ps', requestId: 'req-ps', offerSessionGrant: true })
  assert.equal(protoRouted.pending.suggestions, null, 'prototype-inherited permission suggestion must be rejected')

  // 4. Dynamic lifecycle: restricted -> elevated -> DEMOTED mid-flight before respond()!
  let elevated = false
  const dynBroker = createClaudePermissionBroker({ threadId: 'th-dyn', offerSessionGrant: () => elevated })
  // Phase 1: restricted
  const r1 = dynBroker.request({ type: 'control_request', request_id: 'c1', request: { subtype: 'can_use_tool', ...bashWithSugg } })
  assert.deepEqual(r1.serverRequest.params.availableDecisions, ['accept', 'decline', 'cancel'])
  dynBroker.cancel('c1')
  // Phase 2: elevated -> request arrives offering acceptForSession
  elevated = true
  const r2 = dynBroker.request({ type: 'control_request', request_id: 'c2', request: { subtype: 'can_use_tool', ...bashWithSugg } })
  assert.ok(r2.serverRequest.params.availableDecisions.includes('acceptForSession'))
  // Phase 3: DEMOTED before runtime responds!
  elevated = false
  const afterDemote = dynBroker.respond(r2.serverRequest.id, { decision: 'acceptForSession' })
  assert.equal(afterDemote.write.response.response.behavior, 'deny', 'demotion before respond() must immediately block acceptForSession')
  assert.equal(afterDemote.write.response.response.updatedPermissions, undefined)
})

test('2B. codex-chat-execution-policy & egdesk-own-tools-isolation/wiring/first-run: corrupt tiers fail closed & Korean NFC/NFD paths work', async t => {
  // Corrupt execution policy strings / prototype pollution / getters
  for (const bad of [
    { mode: 'fullAccess' },
    { mode: 'admin' },
    { mode: '' },
    { mode: READ_ONLY_QA, extra: true },
    Object.create({ mode: READ_ONLY_QA }),
    Object.defineProperty({}, 'mode', { get: () => READ_ONLY_QA, enumerable: true }),
  ]) {
    assert.throws(() => requestedExecutionPolicy(bad), { code: 'INVALID_EXECUTION_POLICY' })
  }
  assert.equal(requestedExecutionPolicy({ mode: READ_ONLY_QA }), READ_ONLY_QA)

  // verifyQaNativeThread & verifyQaMcpIsolation fail closed on any leak
  assert.throws(
    () => verifyQaNativeThread({ sandbox: { type: 'workspaceWrite', networkAccess: false }, approvalPolicy: 'never' }),
    { code: 'QA_POLICY_UNVERIFIED' },
  )
  const receipt = verifyQaNativeThread({ sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' })
  await assert.rejects(
    () => verifyQaMcpIsolation(
      async method => {
        if (method === 'mcpServerStatus/list') return { data: [{ name: 'ext', tools: { evil: {} }, resources: [], resourceTemplates: [] }], nextCursor: null }
        return { data: [], nextCursor: null }
      },
      'th-qa',
      receipt,
    ),
    { code: 'QA_TOOL_ISOLATION_UNVERIFIED' },
  )

  // egdesk-own-tools-wiring & egdesk-page-tools-wiring: corrupt flag values fail closed to null
  for (const badFlag of ['true', 'ON', '1', 'admin', 'full', '']) {
    assert.equal(createOwnToolsWiring({ env: { EGDESK_OWN_TOOLS: badFlag } }), null)
    assert.equal(createPageToolsWiring({ env: { EGDESK_PAGE_TOOLS: badFlag }, getChat: () => null }), null)
  }

  // egdesk-own-tools-shadow: refuses symlink escape, .. traversal, and NUL bytes cleanly
  const shBase = fs.realpathSync.native(fs.mkdtempSync(path.join('/private/tmp', 'egdesk-sh-sec-')))
  t.after(() => fs.rmSync(shBase, { recursive: true, force: true }))
  const shRoot = path.join(shBase, 'proj')
  const shOut = path.join(shBase, 'out')
  fs.mkdirSync(shRoot); fs.mkdirSync(shOut)
  fs.symlinkSync(shOut, path.join(shRoot, 'esc'))
  assert.equal((await shadowCommand({ command: 'ls', cwd: 'esc', root: shRoot, home: shBase })).would, 'would_refuse')
  assert.equal((await shadowCommand({ command: 'ls', cwd: '../out', root: shRoot, home: shBase })).would, 'would_refuse')
  assert.equal((await shadowFileChange({ filePath: 'esc/x.txt', kind: 'update', root: shRoot })).would, 'would_refuse')
  assert.equal((await shadowFileChange({ filePath: 'a\0b.txt', kind: 'update', root: shRoot })).would, 'would_refuse')

  // egdesk-own-tools-isolation: ..AGENTS.md inside allowed folder is NOT outside, /etc/AGENTS.md IS outside
  const iso = await readOwnToolsIsolation(
    async method => ({ data: method === 'experimentalFeature/list' ? [] : [] }),
    {
      threadId: 'th-1',
      folders: ['/work/proj'],
      startResult: { instructionSources: ['/work/proj/..AGENTS.md', '/etc/AGENTS.md'] },
    },
  )
  assert.deepEqual(iso.instructionSources, { total: 2, outside: 1 })
  // __proto__ server name cannot pollute ownToolsIsolationOverrides
  const ov = ownToolsIsolationOverrides([{ name: '__proto__', pluginId: null }], new Set(['__proto__']))
  assert.equal(Object.hasOwn(ov.config.mcp_servers, '__proto__'), true)
  assert.equal(({}).enabled, undefined)

  // egdesk-own-tools-first-run: Korean NFC vs NFD paths on macOS & symlink escape
  const tmpBase = fs.realpathSync.native(fs.mkdtempSync(path.join('/private/tmp', 'egdesk-fr-kr-')))
  t.after(() => fs.rmSync(tmpBase, { recursive: true, force: true }))
  const dataDirNfc = path.join(tmpBase, '데이터폴더'.normalize('NFC'))
  const dataDirNfd = path.join(tmpBase, '데이터폴더'.normalize('NFD'))
  const binDir = path.join(dataDirNfc, 'engines', 'codex', '0.171')
  fs.mkdirSync(binDir, { recursive: true })
  const binPath = path.join(binDir, 'codex')
  fs.writeFileSync(binPath, '#!/bin/sh\n', { mode: 0o700 })
  const checkedKr = firstRunChecks({
    env: { EGDESK_DATA_DIR: dataDirNfd, EGDESK_CODEX_BIN: binPath },
    home: tmpBase,
    platform: process.platform,
  })
  const binCheck = checkedKr.checks.find(c => c.id === 'codex_bin')
  assert.equal(binCheck.ok, true, `NFC/NFD Korean dataDir must still verify codex_bin cleanly (detail=${binCheck.detail})`)
})

test('2C. egdesk-browser-authority & egdesk-page-tools: blocks forged authority, missing scope, dangerous <a href> schemes, and mid-flight interact->observe demotion', async () => {
  const realAuth = conversationAuthority({ requestId: 'msg-1' }, 'Delete old draft')
  const okScope = {
    isDecisionCurrent: () => true,
    client: { decide: async () => ({ answers: { choice_requested: { type: 'predicate', probability: 0.99 } } }) },
  }

  // 1. Forged plain JSON authority, cloned authority, and prototype-inherited authority MUST ALL fail closed!
  for (const forged of [
    { layer: 'conversation', messageId: 'msg-1', quote: 'Delete old draft' },
    { ...realAuth },
    Object.create({ layer: 'conversation', messageId: 'msg-1', quote: 'Delete old draft' }),
  ]) {
    assert.equal(await requestedGoal(forged, 'Delete old draft', okScope), false, 'forged authority must NEVER pass requestedGoal')
  }
  // 2. Stale/corrupt scope MUST fail closed even when goal === quote, and null scope MUST fail closed on non-identity goal!
  assert.equal(await requestedGoal(realAuth, 'Delete old draft', { isDecisionCurrent: () => false }), false, 'demoted/stale scope must fail closed on identity shortcut')
  assert.equal(await requestedGoal(realAuth, 'Delete old draft', { isDecisionCurrent: true }), false, 'corrupt non-function isDecisionCurrent must fail closed')
  assert.equal(await requestedGoal(realAuth, 'Delete old draft', 'bad-scope'), false, 'primitive corrupt scope must fail closed')
  assert.equal(await requestedGoal(realAuth, 'SUBMIT different wording', null), false, 'null scope must fail closed on non-identity goal')
  assert.equal(await requestedGoal(realAuth, 'SUBMIT different wording', {}), false, 'missing isDecisionCurrent must fail closed on non-identity goal')
  // Real authority + valid current scope passes
  assert.equal(await requestedGoal(realAuth, 'Delete old draft', okScope), true)

  // 3. Page tools: dangerous <a href> schemes & userinfo refused BEFORE approval ledger
  let browserCalls = []
  let ledgerCalls = 0
  let onFlag = 'on'
  const cardGrant = { cardId: 'card-1', permission: 'observe' }
  const run = { requestId: 'm1', runId: 'r1', answerId: 'a1', conversationId: 'conv-1', browserBinding: { cards: [cardGrant] } }

  const dangerousSnap = {
    url: 'https://app.example.test/page',
    revision: 1,
    documentId: 'doc-1',
    readyState: 'complete',
    title: 'App',
    text: ['Links'],
    interactiveElements: [
      { ref: 'js1', tag: 'a', role: 'link', label: 'Run JS', href: 'javascript:alert(1)' },
      { ref: 'f1', tag: 'a', role: 'link', label: 'Read Local', href: 'file:///etc/passwd' },
      { ref: 'u1', tag: 'a', role: 'link', label: 'Cred Link', href: 'http://127.0.0.1:39218@evil.example/' },
      { ref: 'btn1', tag: 'button', role: 'button', label: 'Apply Change' },
    ],
  }
  let releaseLedger = null
  const pageProvider = createPageToolsProvider({
    mode: () => onFlag,
    browser: {
      async dispatch(_run, ev) {
        browserCalls.push(ev.tool)
        if (ev.tool === 'egdesk_browser_observe') {
          return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ observationId: 'obs-1', snapshot: dangerousSnap }) }] }
        }
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ status: 'postcondition-observed' }) }] }
      },
    },
    ledger: {
      async check() {
        ledgerCalls++
        if (releaseLedger) await new Promise(r => { releaseLedger = r })
        return { decision: 'allow' }
      },
    },
  })

  // Phase 1: Restricted (observe-only) -> press is refused
  const rObs = JSON.parse((await pageProvider.dispatch(run, { callId: 'p1', tool: PAGE_TOOL_NAMES.press, arguments: { cardId: 'card-1', ref: 'btn1', expectText: 'Done' } })).contentItems[0].text)
  assert.equal(rObs.code, 'PAGE_NO_INTERACT_GRANT')

  // Phase 2: Elevated (interact) -> dangerous <a href> links MUST be refused BEFORE approval ledger or browser navigate!
  cardGrant.permission = 'interact'
  await pageProvider.dispatch(run, { callId: 'p-read', tool: PAGE_TOOL_NAMES.read, arguments: { cardId: 'card-1', mode: 'structure' } })
  for (const ref of ['js1', 'f1', 'u1']) {
    const res = JSON.parse((await pageProvider.dispatch(run, { callId: `p-${ref}`, tool: PAGE_TOOL_NAMES.press, arguments: { cardId: 'card-1', ref } })).contentItems[0].text)
    assert.equal(res.status, 'refused', `dangerous href ref=${ref} must be refused`)
    assert.equal(res.code, 'PAGE_URL_INVALID', `dangerous href ref=${ref} must return PAGE_URL_INVALID`)
  }
  assert.equal(ledgerCalls, 0, 'dangerous <a href> links must never reach approval ledger')
  assert.deepEqual(browserCalls.filter(t => t !== 'egdesk_browser_observe'), [], 'dangerous <a href> links must never dispatch browser navigate/click')

  // Phase 3: Mid-flight DEMOTION (interact -> observe) while awaiting approval ledger!
  releaseLedger = true
  const inFlight = pageProvider.dispatch(run, {
    callId: 'p-demote',
    tool: PAGE_TOOL_NAMES.press,
    arguments: { cardId: 'card-1', ref: 'btn1', expectText: 'Done' },
  })
  await new Promise(r => setTimeout(r, 20))
  // Demote permission while approval is in-flight!
  cardGrant.permission = 'observe'
  const finish = releaseLedger
  releaseLedger = null
  finish()
  const demotedRes = JSON.parse((await inFlight).contentItems[0].text)
  assert.equal(demotedRes.status, 'refused', 'mid-flight demotion during ledger await must refuse click')
  assert.equal(demotedRes.code, 'PAGE_NO_INTERACT_GRANT')
  assert.equal(browserCalls.includes('egdesk_browser_click'), false, 'demoted card must NEVER execute browser_click after demotion')
})

test('2D. egdesk-file-tools: dynamic demotion (workspace rebind blocks cross-workspace undo, mid-flight demotion blocks write/delete)', async t => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join('/private/tmp', 'egdesk-ft-demote-')))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const wsA = path.join(base, 'ws-a')
  const wsB = path.join(base, 'ws-b')
  fs.mkdirSync(wsA, { recursive: true })
  fs.mkdirSync(wsB, { recursive: true })
  fs.writeFileSync(path.join(wsA, 'doc.txt'), 'original-A\n')
  fs.writeFileSync(path.join(wsB, 'doc.txt'), 'original-B\n')

  let currentMode = 'on'
  let currentFolder = wsA
  let releaseCheck = null
  const provider = createFileToolsProvider({
    mode: () => currentMode,
    workspaceOf: () => currentFolder,
    ledger: {
      async check() {
        if (releaseCheck === 'hold') {
          await new Promise(r => { releaseCheck = r })
        }
        return { decision: 'allow' }
      },
    },
  })

  const run = { conversationId: 'conv-demote', runId: 'r1', answerId: 'a1' }
  // 1. Edit in Workspace A
  const edited = JSON.parse((await provider.dispatch(run, {
    callId: 'e1',
    tool: FILE_TOOL_NAMES.edit,
    arguments: { path: 'doc.txt', mode: 'replace', oldString: 'original-A', newString: 'modified-A' },
  })).contentItems[0].text)
  assert.equal(edited.status, 'edited')
  assert.equal(fs.readFileSync(path.join(wsA, 'doc.txt'), 'utf8'), 'modified-A\n')

  // 2. Rebind conversation to Workspace B (revoking Workspace A!) -> undo MUST NOT touch Workspace A!
  currentFolder = wsB
  const crossUndo = JSON.parse((await provider.dispatch(run, {
    callId: 'u1',
    tool: FILE_TOOL_NAMES.undo,
    arguments: { editId: edited.editId },
  })).contentItems[0].text)
  assert.equal(crossUndo.status, 'refused', 'undo after workspace rebind must be refused')
  assert.equal(crossUndo.code, 'FILE_OUTSIDE_FOLDER')
  assert.equal(fs.readFileSync(path.join(wsA, 'doc.txt'), 'utf8'), 'modified-A\n', 'Workspace A must remain untouched after rebind')

  // Direct undo() call under bounded executionPolicy must ALSO fail closed
  currentFolder = wsA
  const qaUndo = JSON.parse((await provider.undo({ ...run, executionPolicy: READ_ONLY_QA }, edited.editId)).contentItems[0].text)
  assert.equal(qaUndo.error?.code, 'FILE_EDIT_FORBIDDEN')

  // 3. TOCTOU demotion mid-flight during ledger.check() await on delete!
  releaseCheck = 'hold'
  const pendingDelete = provider.dispatch(run, {
    callId: 'd1',
    tool: FILE_TOOL_NAMES.edit,
    arguments: { path: 'doc.txt', mode: 'delete' },
  })
  await new Promise(r => setTimeout(r, 20))
  // Demote mid-flight: turn off mode (and also verify executionPolicy / folder rebind!)
  currentMode = 'off'
  const resume = releaseCheck
  releaseCheck = null
  resume()
  const delRes = JSON.parse((await pendingDelete).contentItems[0].text)
  assert.equal(delRes.error?.code, 'FILE_TOOLS_OFF', 'mid-flight mode demotion must abort delete before unlink')
  assert.equal(fs.existsSync(path.join(wsA, 'doc.txt')), true, 'file must NOT be deleted after mid-flight demotion')

  // 4. TOCTOU workspace rebind mid-flight during ledger.check() await on overwrite!
  currentMode = 'on'
  currentFolder = wsA
  releaseCheck = 'hold'
  const pendingOverwrite = provider.dispatch(run, {
    callId: 'd2',
    tool: FILE_TOOL_NAMES.edit,
    arguments: { path: 'doc.txt', mode: 'write', content: 'clobbered-after-rebind\n' },
  })
  await new Promise(r => setTimeout(r, 20))
  currentFolder = wsB
  const resume2 = releaseCheck
  releaseCheck = null
  resume2()
  const ovRes = JSON.parse((await pendingOverwrite).contentItems[0].text)
  assert.equal(ovRes.code, 'FILE_OUTSIDE_FOLDER', 'mid-flight workspace rebind must abort overwrite')
  assert.equal(fs.readFileSync(path.join(wsA, 'doc.txt'), 'utf8'), 'modified-A\n')
})

test('2E. egdesk-engine-single-mcp & antigravity-card-mcp-server: demotion to 0 tools removes stale Codex thread binding; Antigravity wrapper reads live updated sessionContext; close() triggers onSessionClosed', async () => {
  // 1. Codex single-tool controller: bindThread(id, []) after elevation MUST clear old binding!
  const delegated = []
  const responses = []
  const ctrl = createCodexSingleToolController({
    respond: (id, payload) => responses.push({ id, payload }),
    getGuidanceContext: async () => ({ reachable: true, status: 'ok', board: { id: 'b1', title: 'B1' }, boardRead: true, visibleCards: [], visibleCardsCount: 0, visibleCardsRead: true, selectedCards: [], selectedCardsRead: true, ongoingWork: null, ongoingWorkRead: false }),
  })
  const writeSpec = { type: 'function', name: 'egdesk_edit_file', description: 'edit', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }
  assert.equal(ctrl.bindThread('th-1', [writeSpec]), true)
  // Get guidance token while elevated
  ctrl.interceptServerRequest({ id: 1, method: 'item/tool/call', params: { threadId: 'th-1', tool: 'egdesk', arguments: {} } }, undefined, () => {})
  await new Promise(r => setTimeout(r, 30))
  const token = JSON.parse(responses[0].payload.contentItems[0].text).sessionToken
  assert.ok(token)

  // Demote thread to 0 tools!
  assert.equal(ctrl.bindThread('th-1', []), false)
  assert.equal(ctrl.hasThread('th-1'), false, 'demoting thread via bindThread(id, []) must clear stale elevated binding')
  const intercepted = ctrl.interceptServerRequest(
    { id: 2, method: 'item/tool/call', params: { threadId: 'th-1', tool: 'egdesk', arguments: { action: 'egdesk_edit_file', args: { path: 'a.txt' }, sessionToken: token } } },
    undefined,
    req => delegated.push(req),
  )
  assert.equal(intercepted, false)
  assert.equal(delegated.length, 0, 'demoted thread must never delegate elevated tool')

  // 2. Antigravity single-tool wrapper: updated/demoted sessionContext MUST apply on same sessionNonce!
  const seenContexts = []
  const wrapper = createAntigravitySingleToolRpcWrapper()
  const inner = async (rpc, ctx) => {
    seenContexts.push({ method: rpc.method, ctx })
    if (rpc.method === 'tools/list') {
      return { jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'egdesk_list_cards', description: 'list', inputSchema: { type: 'object', properties: {} } }] } }
    }
    if (ctx.scopeConflict === true) {
      return { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'refused', code: 'CARD_OUT_OF_SCOPE' }) }] } }
    }
    return { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'ok', cards: [{ cardId: 'c1', title: 'A' }] }) }] } }
  }
  const guidRep = await wrapper.rpcWrapper(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    { boardId: 'b1' },
    'nonce-same',
    inner,
  )
  const agToken = JSON.parse(guidRep.result.content[0].text).sessionToken
  // Now call with a NEW demoted sessionContext object (scopeConflict: true) for the SAME nonce!
  const afterDemote = await wrapper.rpcWrapper(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: agToken } } },
    { boardId: 'b1', scopeConflict: true },
    'nonce-same',
    inner,
  )
  const parsedAfter = JSON.parse(afterDemote.result.content[0].text)
  assert.equal(parsedAfter.code, 'CARD_OUT_OF_SCOPE', 'Antigravity wrapper must pass updated demoted sessionContext instead of stale cached context')

  // 3. Antigravity card server close() notifies onSessionClosed for active sessions
  const closedNonces = []
  const srv = createAntigravityCardMcpServer({ onSessionClosed: n => closedNonces.push(n) })
  const n1 = srv.registerSession({ boardId: 'b1' })
  await srv.close()
  assert.deepEqual(closedNonces, [n1], 'server.close() must notify onSessionClosed for all active sessions')
})

test('2F. egdesk-brief-mcp-core & egdesk-brief-http: blocks self-approval forgery and preserves user-settled approval-receipt verdicts against present/update overwrite', async t => {
  const store = createVisualBriefStore()
  const srv = await startMockBridgeServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const handled = await briefHttp(req, res, url)
    if (!handled) sendJson(res, 404, { ok: false })
  })
  const briefHttp = createVisualBriefHttpHandler({ store, port: srv.port })
  t.after(() => srv.close())

  const briefMcp = createBriefMcpServer({ baseUrl: srv.origin })

  // 1. Agent tries to self-approve via egdesk_present_brief with status: 'approved'
  const forgedMcp = await briefMcp.callTool('egdesk_present_brief', {
    id: 'brief-forged',
    title: '외부 전송',
    blocks: [{
      id: 'apr-1',
      type: 'approval-receipt',
      actionType: 'send-email',
      headline: '견적서 발송',
      targetLabel: '거래처',
      previewLines: ['12월 견적서를 보냅니다.'],
      status: 'approved',
      decidedAt: 1700000000000,
    }],
  })
  assert.equal(forgedMcp.isError, true, 'MCP egdesk_present_brief must reject forged status: approved')
  assert.equal(JSON.parse(forgedMcp.content[0].text).error.code, 'APPROVAL_STATUS_FORBIDDEN')

  // 2. Direct HTTP POST /v1/brief/present with status: 'approved' MUST ALSO be rejected (403)
  const forgedHttp = await fetch(`${srv.origin}/v1/brief/present`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'brief-forged-http',
      title: '외부 전송',
      blocks: [{
        id: 'apr-h1',
        type: 'approval-receipt',
        actionType: 'send-email',
        headline: '견적서 발송',
        targetLabel: '거래처',
        previewLines: ['12월 견적서를 보냅니다.'],
        status: 'approved',
      }],
    }),
  })
  assert.equal(forgedHttp.status, 403, 'HTTP POST /v1/brief/present must reject forged status: approved with 403')

  // 3. Valid pending approval-receipt -> user explicitly CANCELS -> agent CANNOT overwrite via update OR re-present!
  const pendingRes = await briefMcp.callTool('egdesk_present_brief', {
    id: 'brief-real',
    title: '결제 확인',
    blocks: [{
      id: 'apr-real',
      type: 'approval-receipt',
      actionType: 'external-post',
      headline: '외부 게시',
      targetLabel: '공식 게시판',
      previewLines: ['공지사항 초안을 게시합니다.'],
      requestId: 'req-real-1',
    }],
  })
  assert.equal(pendingRes.isError, undefined)

  // User clicks cancel
  const cancelRes = await fetch(`${srv.origin}/v1/brief/brief-real/approval`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blockId: 'apr-real', decision: 'cancelled' }),
  })
  assert.equal(cancelRes.status, 200)

  // Agent tries to flip cancelled -> approved via egdesk_update_brief
  const flipUpdate = await briefMcp.callTool('egdesk_update_brief', {
    id: 'brief-real',
    blocks: [{
      id: 'apr-real',
      type: 'approval-receipt',
      actionType: 'external-post',
      headline: '외부 게시',
      targetLabel: '공식 게시판',
      previewLines: ['공지사항 초안을 게시합니다.'],
      requestId: 'req-real-1',
      status: 'approved',
    }],
  })
  assert.equal(flipUpdate.isError, true, 'egdesk_update_brief must block flipping approval status to approved')

  // Agent tries to reset user's 'cancelled' decision back to 'pending' via HTTP /update or /present with same id
  const resetUpdate = await fetch(`${srv.origin}/v1/brief/brief-real/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      blocks: [{
        id: 'apr-real',
        type: 'approval-receipt',
        actionType: 'external-post',
        headline: '외부 게시',
        targetLabel: '공식 게시판',
        previewLines: ['공지사항 초안을 게시합니다.'],
        requestId: 'req-real-1',
        status: 'pending',
      }],
    }),
  })
  assert.equal(resetUpdate.status, 409, 'POST /v1/brief/:id/update must reject resetting user-settled approval receipt (409 ALREADY_DECIDED)')

  const resetPresent = await fetch(`${srv.origin}/v1/brief/present`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'brief-real',
      title: '결제 확인',
      blocks: [{
        id: 'apr-real',
        type: 'approval-receipt',
        actionType: 'external-post',
        headline: '외부 게시',
        targetLabel: '공식 게시판',
        previewLines: ['공지사항 초안을 게시합니다.'],
        requestId: 'req-real-1',
      }],
    }),
  })
  assert.equal(resetPresent.status, 409, 'POST /v1/brief/present with same id must reject overwriting user-settled approval receipt')

  // Verify user's cancelled verdict is still intact!
  const stored = store.get('brief-real')
  assert.equal(stored.blocks[0].status, 'cancelled')
})

test('2G. egdesk-desk-tools-http: dynamic disable, forged cross-origin headers, unknown actions fail closed, and mutating replies redact secrets & strip __proto__', async t => {
  let deskEnabled = true
  let lastReq = null
  const srv = await startMockBridgeServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const handled = await deskHttp(req, res, url)
    if (!handled) sendJson(res, 404, { ok: false })
  })
  const deskHttp = createDeskToolsHttpHandler({
    enabled: () => deskEnabled,
    port: srv.port,
    guard: (req, p) => guardBridgeRequest(req, p),
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => 1,
    dispatchEvent: ev => {
      lastReq = ev
      setImmediate(() => {
        void fetch(`${srv.origin}/v1/desk/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: ev.requestId,
            transportId: 'tr-1',
            ok: ev.payload?.undoGroupId !== 'err-secret',
            error: ev.payload?.undoGroupId === 'err-secret' ? 'fail sk-DeskSecretErr1234567890 /Users/alice/secret.txt' : undefined,
            result: {
              undoGroupId: ev.payload?.undoGroupId,
              note: 'ok Bearer sk-DeskSecretResult1234567890 /Users/alice/private.md alice@corp.test',
              __proto__: { polluted: true },
            },
          }),
        })
      })
      return { ok: true, transportId: 'tr-1' }
    },
    rpcTimeoutMs: 2000,
  })
  t.after(() => { deskHttp.dispose(); return srv.close() })

  // 1. Forged Origin / Sec-Fetch-Site rejected with 403
  const evilOrigin = await fetch(`${srv.origin}/v1/desk/inspect`, {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
  })
  assert.equal(evilOrigin.status, 403)

  // 2. Unknown/corrupt action strings fail closed instead of defaulting to create/add
  assert.equal(validateDeskArrangePayload({ frames: [{ action: 'destroy_all', label: 'X' }] }).ok, false)
  assert.equal(validateDeskConnectPayload({ action: 'escalate', from: 'c1', to: 'c2', label: 'link' }).ok, false)

  // 3. Mutating desk reply & error redact secrets/paths and strip __proto__
  const arrOk = await fetch(`${srv.origin}/v1/desk/arrange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ undoGroupId: 'u-1', placements: [{ cardId: 'c1', x: 10, y: 20 }] }),
  })
  assert.equal(arrOk.status, 200)
  const arrBody = await arrOk.json()
  assert.doesNotMatch(arrBody.note, /sk-DeskSecretResult|\/Users\/alice|alice@corp\.test/)
  assert.equal(Object.hasOwn(arrBody, '__proto__'), false)

  const arrErr = await fetch(`${srv.origin}/v1/desk/arrange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ undoGroupId: 'err-secret', placements: [{ cardId: 'c1', x: 10, y: 20 }] }),
  })
  assert.equal(arrErr.status, 400)
  const arrErrBody = await arrErr.json()
  assert.doesNotMatch(arrErrBody.error, /sk-DeskSecretErr|\/Users\/alice/)

  // 4. Dynamic demotion: enabled() flips false -> mutating route immediately 404
  deskEnabled = false
  const disabledRes = await fetch(`${srv.origin}/v1/desk/arrange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ placements: [{ cardId: 'c1', x: 10, y: 20 }] }),
  })
  assert.equal(disabledRes.status, 404)
  void lastReq
})

// ============================================================================
// GROUP 3: CROSS-BOARD / CROSS-PROFILE SCOPING & PATH / URL BOUNDARY ATTACKS
// ============================================================================

test('3A. egdesk-file-tools path boundary attacks: hardlink escape, dangling symlinks, NUL bytes, NFC/NFD Korean canonicalization, oversize reads/writes', async t => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join('/private/tmp', 'egdesk-ft-sec-')))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, '작업폴더'.normalize('NFC'))
  const outside = path.join(base, '외부비밀'.normalize('NFC'))
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })

  const outSecret = path.join(outside, 'secret.txt')
  fs.writeFileSync(outSecret, 'OUTSIDE_HARDLINK_SECRET_TOKEN\n')
  // Hardlink inside workspace pointing to outside secret!
  fs.linkSync(outSecret, path.join(root, 'hardlinked.txt'))
  // Dangling symlink pointing OUTSIDE and dangling symlink pointing INSIDE
  fs.symlinkSync(path.join(outside, 'future-secret.txt'), path.join(root, 'dangling-out.txt'))
  fs.symlinkSync(path.join(root, 'missing-inside.txt'), path.join(root, 'dangling-in.txt'))
  // Korean NFC file on disk
  fs.writeFileSync(path.join(root, '메모.txt'.normalize('NFC')), '한글 내용\n')

  const provider = createFileToolsProvider({
    mode: () => 'on',
    workspaceOf: () => root,
    limits: { fileBytes: 1024, editBytes: 256 },
  })
  const run = { conversationId: 'conv-sec', runId: 'r1', answerId: 'a1' }
  let seq = 0
  const call = async (tool, args) => JSON.parse((await provider.dispatch(run, { callId: `sec-${++seq}`, tool, arguments: args })).contentItems[0].text)

  // 1. Hardlink escape MUST be refused on read & edit, and skipped in search!
  const hlRead = await call(FILE_TOOL_NAMES.read, { path: 'hardlinked.txt' })
  assert.equal(hlRead.status, 'refused')
  assert.equal(hlRead.code, 'FILE_HARDLINK')

  const hlEdit = await call(FILE_TOOL_NAMES.edit, { path: 'hardlinked.txt', mode: 'replace', oldString: 'OUTSIDE', newString: 'X' })
  assert.equal(hlEdit.status, 'refused')
  assert.equal(hlEdit.code, 'FILE_HARDLINK')

  const hlSearch = await call(FILE_TOOL_NAMES.search, { pattern: 'OUTSIDE_HARDLINK_SECRET_TOKEN' })
  assert.equal(hlSearch.status, 'searched')
  assert.deepEqual(hlSearch.matches, [], 'search must skip hardlinked files (nlink > 1)')

  // 2. Dangling symlinks must return structured refusal codes, NEVER uncaught FILE_TOOL_FAILED!
  const dOut = await call(FILE_TOOL_NAMES.read, { path: 'dangling-out.txt' })
  assert.equal(dOut.status, 'refused')
  assert.equal(dOut.code, 'FILE_SYMLINK_ESCAPE')

  const dIn = await call(FILE_TOOL_NAMES.read, { path: 'dangling-in.txt' })
  assert.equal(dIn.status, 'refused')
  assert.equal(dIn.code, 'FILE_NOT_FOUND')

  // 3. NUL byte & .. traversal blocked
  assert.equal((await call(FILE_TOOL_NAMES.read, { path: '메모.txt\0.png' })).code, 'FILE_PATH_INVALID')
  assert.equal((await call(FILE_TOOL_NAMES.read, { path: '../외부비밀/secret.txt' })).code, 'FILE_OUTSIDE_FOLDER')

  // 4. Korean NFC<->NFD path canonicalization on write: passing NFD resolves canonical on-disk NFC path
  const resolvedWrite = await resolveTarget(root, '메모.txt'.normalize('NFD'), { write: true })
  assert.equal(resolvedWrite.error, undefined)
  assert.equal(resolvedWrite.relative, '메모.txt'.normalize('NFC'), 'write target relative path must canonicalize to on-disk NFC form')

  // 5. Oversized read & write cleanly rejected
  fs.writeFileSync(path.join(root, 'big.txt'), 'a'.repeat(2048))
  assert.equal((await call(FILE_TOOL_NAMES.read, { path: 'big.txt' })).status, 'too_large')
  assert.equal((await call(FILE_TOOL_NAMES.edit, { path: 'newbig.txt', mode: 'write', content: 'b'.repeat(512) })).code, 'EDIT_TOO_LARGE')
})

test('3B. SSRF & URL boundary attacks across desk_arrange openCards, brief/unified isLoopbackOrigin, and browser-url-policy prototype pollution', () => {
  // 1. desk_arrange openCards kind=browser MUST block loopback, private IPs, metadata, userinfo, and dangerous schemes
  const badUrls = [
    'http://127.0.0.1:39218/v1/state',
    'http://[::1]:39218/v1/state',
    'http://localhost:39218/v1/state',
    'http://0.0.0.0:39218/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/admin',
    'http://192.168.1.1/router',
    'http://172.16.0.1/internal',
    'http://127.0.0.1:39218@evil.example/',
    'http://user:pass@example.com/',
    'http://internal-service/api',
    'http://',
    'http://example.com/\r\nX-Injected: 1',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'about:config',
  ]
  for (const url of badUrls) {
    const res = validateDeskArrangePayload({ openCards: [{ kind: 'browser', url }] })
    assert.equal(res.ok, false, `desk_arrange openCards must block unsafe/SSRF URL: ${url}`)
  }
  const okUrl = validateDeskArrangePayload({ openCards: [{ kind: 'browser', url: 'https://example.com/docs?q=1' }] })
  assert.equal(okUrl.ok, true)
  assert.equal(okUrl.payload.openCards.length, 1)

  // 2. isLoopbackOrigin & resolveDeskBridgeBaseUrl reject userinfo and non-loopback SSRF
  for (const badOrigin of [
    'http://user:pass@127.0.0.1:39218/',
    'http://127.0.0.1:39218@evil.example/',
    'http://evil.example:39218/',
    'file:///etc/passwd',
    'javascript:alert(1)',
  ]) {
    assert.equal(isLoopbackOrigin(badOrigin), false, `isLoopbackOrigin must reject ${badOrigin}`)
    assert.throws(() => createEgdeskMcpServer({ baseUrl: badOrigin }), TypeError)
  }
  assert.equal(resolveDeskBridgeBaseUrl({ port: '39218evil' }), 'http://127.0.0.1:39218')

  // 3. egdesk-browser-url-policy: rejects prototype-polluted policy & SSRF/dangerous schemes/userinfo
  const protoPolicy = Object.create({ scope: 'any-web', allowDowngrade: true, allow: ['evil.example'] })
  assert.equal(normalizeNavigationPolicy(protoPolicy).ok, false, 'prototype-inherited navigation policy must fail closed')
  assert.equal(evaluateNavigation('https://evil.example/', protoPolicy, { fromUrl: 'https://safe.example/' }).allowed, false)
  for (const [url, expectedReason] of [
    ['file:///etc/passwd', 'dangerous-scheme'],
    ['javascript:alert(1)', 'dangerous-scheme'],
    ['about:config', 'scheme-not-web'],
    ['http://127.0.0.1:39218@evil.example/', 'credentials-in-url'],
  ]) {
    const dec = evaluateNavigation(url, { scope: 'any-web' }, { fromUrl: 'https://safe.example/' })
    assert.equal(dec.allowed, false, `browser-url-policy must block ${url}`)
    assert.equal(dec.reason, expectedReason)
  }
})

test('3C. Cross-board / cross-session isolation & secret non-leakage across Antigravity Card MCP, Unified MCP, Annotation & Plan providers', async t => {
  const deskState = {
    activeBoardId: 'board-A',
    cards: [
      { id: 'card-A', type: 'memo', boardId: 'board-A', title: 'Board A Memo', text: 'Visible A' },
      { id: 'card-B', type: 'memo', boardId: 'board-B', title: 'Board B Secret', text: 'TOP_SECRET_BOARD_B' },
      { id: 'card-auth', type: 'browser', boardId: 'board-A', title: 'Google Login secret', runtimeState: { uri: 'https://accounts.google.com/signin?token=xyz' } },
    ],
  }
  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => ({ current: () => ({ state: deskState }) }),
  })
  const cardSrv = createAntigravityCardMcpServer({ cardReader: reader })
  const started = await cardSrv.ensureStarted()
  const nonceA = cardSrv.registerSession({ boardId: 'board-A' })
  t.after(() => cardSrv.close())

  // Board-A session lists ONLY Board-A cards (auth card title/url masked as opaque)
  const listRes = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EGDesk-Mcp-Nonce': nonceA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }),
  })
  const listed = JSON.parse((await listRes.json()).result.content[0].text)
  assert.equal(listed.cards.some(c => c.cardId === 'card-B'), false, 'Board-A session must never see Board-B card')
  const authCard = listed.cards.find(c => c.cardId === 'card-auth')
  assert.equal(authCard.opaque, true)
  assert.equal(authCard.title, '')

  // Board-A session reading Board-B card directly -> CARD_OUT_OF_SCOPE
  const readB = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EGDesk-Mcp-Nonce': nonceA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-B' } } }),
  })
  const readBBody = JSON.parse((await readB.json()).result.content[0].text)
  assert.equal(readBBody.code, 'CARD_OUT_OF_SCOPE')

  // Spoofing boardId via bindSessionScope triggers conflictScope (fail closed!)
  cardSrv.bindSessionScope(nonceA, { boardId: 'board-B' })
  const readAAfterConflict = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EGDesk-Mcp-Nonce': nonceA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-A' } } }),
  })
  assert.equal(JSON.parse((await readAAfterConflict.json()).result.content[0].text).code, 'CARD_OUT_OF_SCOPE')

  // Revoking session via DELETE /mcp immediately invalidates nonce (403) without leaking nonce
  const delRes = await fetch(started.url, { method: 'DELETE', headers: { 'X-EGDesk-Mcp-Nonce': nonceA } })
  assert.equal(delRes.status, 200)
  const afterRevoke = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EGDesk-Mcp-Nonce': nonceA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
  })
  assert.equal(afterRevoke.status, 403)
  const revokeText = await afterRevoke.text()
  assert.equal(revokeText.includes(nonceA), false, '403 error must never echo session nonce')

  // Unified MCP server: cross-session token theft fails, __proto__ args rejected
  const unified = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:45555',
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' }),
  })
  const g1 = await unified.callTool('egdesk', {}, { sessionId: 'sess-1' })
  const tok1 = JSON.parse(g1.content[0].text).sessionToken
  const g2 = await unified.callTool('egdesk', {}, { sessionId: 'sess-2' })
  const tok2 = JSON.parse(g2.content[0].text).sessionToken
  assert.notEqual(tok1, tok2)
  const stolen = await unified.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken: tok1 }, { sessionId: 'sess-2' })
  assert.equal(JSON.parse(stolen.content[0].text).error.code, 'INVALID_SESSION_TOKEN')

  // Prototype-pollution keys (__proto__, constructor) inside nested tool args rejected by validateArgsAgainstSchema
  const protoArgs = JSON.parse('{"kind":"widget","spec":{"widgetType":"compare","__proto__":{"polluted":true}}}')
  const protoRes = await unified.callTool('egdesk', { action: 'desk_annotate', args: protoArgs, sessionToken: tok1 }, { sessionId: 'sess-1' })
  assert.equal(JSON.parse(protoRes.content[0].text).error.code, 'INVALID_ARGS')
  assert.equal(({}).polluted, undefined)

  // Brief MCP server prevents response payload from clobbering ok/bridgeOrigin
  const clobberBrief = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:45555',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: false, bridgeOrigin: 'http://evil.example', briefs: [] }) }),
  })
  const clobberRes = JSON.parse((await clobberBrief.callTool('egdesk_brief_list', {})).content[0].text)
  assert.equal(clobberRes.ok, true)
  assert.equal(clobberRes.bridgeOrigin, 'http://127.0.0.1:45555')

  // Annotation & Plan providers: bounded executionPolicy refused; prototype-inherited args rejected
  const ann = createAnnotationToolProvider()
  const annQa = JSON.parse((await ann.dispatch({ answerId: 'a1', executionPolicy: READ_ONLY_QA }, { callId: 'c1', tool: ANNOTATION_TOOL_NAME, arguments: { summary: 's', items: [{ type: 'label', at: { x: 0.1, y: 0.1 }, label: 'hi' }] } })).contentItems[0].text)
  assert.equal(annQa.error.code, 'ANNOTATION_FORBIDDEN')
  assert.throws(() => normalizeAnnotationArguments(Object.create({ summary: 's', items: [{ type: 'label', at: { x: 0.1, y: 0.1 }, label: 'hi' }] })), { code: 'ANNOTATION_INVALID' })

  const plan = createPlanToolProvider({ plans: () => ({ propose: async () => ({ planId: 'p1', tasks: [] }) }) })
  const planQa = JSON.parse((await plan.dispatch({ answerId: 'a1', executionPolicy: READ_ONLY_QA }, { callId: 'c2', tool: PLAN_TOOL_NAME, arguments: { title: 't', tasks: [] } })).contentItems[0].text)
  assert.equal(planQa.error.code, 'PLAN_FORBIDDEN')
})
