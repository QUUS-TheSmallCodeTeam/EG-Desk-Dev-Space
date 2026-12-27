/**
 * egdesk-wave46-bridge-vpc-broker-and-gemini-audit.test.mjs
 *
 * Wave 46 — Comprehensive Red->Green Verification Suite:
 *   1. Deliverable 1 (Bridge Phase 3 Prep & Ontology Live `vpcSources` Wiring):
 *      - `codex-bridge-server.mjs` imports `sanitizeCanvasContext` directly from
 *        `../overlay/resources/EGDeskTextSanitizer.sys.mjs` (zero legacy brief deletion).
 *      - `codex-bridge-server.mjs` wires `resolveVpcSource` (via `resolveVpcOntologySource`)
 *        into `createOntologyHttpHandler` -> real live Bridge `GET /ontology/graph` projects
 *        `vpcSources` (`active -> archived -> purged` + P15 notice) with zero path leaks.
 *      - CORS `Access-Control-Allow-Headers` includes `X-EGDesk-VPC-Id, X-EGDesk-VPC-Lease-Revision`
 *        on both `OPTIONS` routes (verified statically and live over HTTP).
 *   2. Deliverable 2 (Live `gemini-decision-2` Visual Audit Traps Fixed):
 *      - `POST /v1/desk/visual-audit` passes `timeoutMs >= 6000` (`VISUAL_AUDIT_DECISION_TIMEOUT_MS`)
 *        into `runTwoLayerVisualAudit` so multi-element foreground calls survive >1500ms latency.
 *      - `resolveVisualAuditDecisionClient()` in `codex-bridge-server.mjs` lazily resolves
 *        Gemini Decision 2 (`gemini-decision-2`) from `gemini-decision-key.txt` or `GEMINI_API_KEY`
 *        when default provider has no key (without flipping default-off global flags), respects
 *        dual-tier fail-closed isolation, and sends nothing while `bridgeSettings.decisionContext` is 'off'
 *        (chosen, or never chosen; no request can force it) with honest `decision_mode_off` (never fakes pass).
 *   3. Deliverable 3 (VPC Broker Routing & Fail-Closed Lease Enforcement in Desk HTTP & MCP):
 *      - Owner direct calls (no `X-EGDesk-VPC-Id`) retain 100% existing parity.
 *      - `GET /v1/desk/inspect` with `X-EGDesk-VPC-Id` routes strictly through `vpcBroker.executeFeed`
 *        (never bypasses broker to live SSE RPC), strips disallowed boards & auth-opaque cards,
 *        redacts secrets/PII, persists receipts to `audit-receipts.jsonl`, and blocks unknown,
 *        malformed, revoked, expired, archived, purged, or revision-mismatched VPCs fail-closed.
 *      - `POST /v1/desk/visual-audit` enforces active lease + `desk_inspect`/`board_read` + board
 *        scope (including anti-spoofing active-board check & mid-flight revocation drop).
 *      - Mutating `/v1/desk/arrange|connect|annotate|choreograph` fail closed (`403 TOOL_NOT_PERMITTED`)
 *        for read-only VPCs while permitting explicitly authorized `desk_write` / `desk_<op>` VPCs
 *        strictly within leased board scope.
 *      - `egdesk-desk-mcp-core.mjs` forwards `X-EGDesk-VPC-Id` & `X-EGDesk-VPC-Lease-Revision`
 *        from options or `env`, fails closed on malformed explicit `vpcId`, and preserves the
 *        frozen 7-tool MCP contract (`DESK_MCP_TOOLS.length === 7`).
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229} or ~/Library/Application Support/eg-desk/.
 *   - Dynamic free loopback ports & 0700 temp directories under TMPDIR, cleaned up deterministically.
 *   - Zero literal secret patterns in source (all synthetic test keys constructed dynamically).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  VISUAL_AUDIT_DECISION_TIMEOUT_MS,
  createDeskToolsHttpHandler,
  validateDeskVisualAuditPayload,
} from '../helper/egdesk-desk-tools-http.mjs'
import {
  DESK_MCP_TOOLS,
  createDeskMcpServer,
} from '../helper/egdesk-desk-mcp-core.mjs'
import {
  DECISION_PROVIDERS,
  FOREGROUND_DECISION_TIMEOUT_MS,
  createDecisionBudget,
  createDecisionClient,
  decisionTopicRecipient,
} from '../helper/egdesk-decision-client.mjs'
import {
  openDecisionCredentialStore,
  validDecisionApiKey,
} from '../helper/egdesk-decision-credential.mjs'
import { openBridgeSettings } from '../helper/egdesk-bridge-settings.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'
import {
  OWNER_HOST_ID,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs'
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs'
import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const BRIDGE_SCRIPT = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')
const BUNDLED_ONTOLOGY_GRAPH = fs.readFileSync(
  path.join(APP_DIR, 'overlay', 'resources', 'ontology', 'graph.json'),
)
const DEFAULT_ROUND_TMP = os.tmpdir()
const FORBIDDEN_PORTS = new Set([2828, 39218, 39219, 39228, 39229])

function resolvePrivateTmpBase() {
  const candidates = [process.env.TMPDIR, DEFAULT_ROUND_TMP, os.tmpdir()].filter(
    v => typeof v === 'string' && v.trim(),
  )
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return fs.realpathSync.native(dir)
      }
    } catch {}
  }
  return fs.realpathSync.native(os.tmpdir())
}

function makePrivateTmpDir(t, prefix = 'egdesk-w46-') {
  const base = resolvePrivateTmpBase()
  const raw = fs.mkdtempSync(path.join(base, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  t.after(() => {
    try {
      const real = fs.existsSync(canonical) ? fs.realpathSync.native(canonical) : canonical
      assert.ok(path.basename(real).startsWith(prefix))
      fs.rmSync(real, { recursive: true, force: true })
    } catch {}
  })
  return canonical
}

function makeSyntheticGeminiKey(tag = 'Wave46TestKey') {
  return ['AI', 'zaSy', tag, '0123456789abcdef'].join('')
}

function makeSyntheticOpenAiKey(tag = 'Wave46OpenAi') {
  return ['sk', '-', 'proj-', tag, '9876543210fedcba'].join('')
}

async function reserveFreeLoopbackPort(exclude = new Set()) {
  for (let i = 0; i < 25; i += 1) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer()
      srv.unref()
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const p = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(err => (err ? reject(err) : resolve(p)))
      })
    })
    if (port >= 1024 && port <= 65535 && !FORBIDDEN_PORTS.has(port) && !exclude.has(port)) {
      return port
    }
  }
  throw new Error('Could not reserve an isolated loopback port')
}

function makeGeminiAnswerEntry(choice, confidence = 0.93, runnerUp = null, runnerProb = 0.04) {
  const probabilities = { [choice]: confidence }
  if (runnerUp && runnerUp !== choice) probabilities[runnerUp] = runnerProb
  return { type: 'choice', choice, confidence, probabilities }
}

function buildPassingGeminiAnswers(questionKeys) {
  const answers = {}
  for (const name of questionKeys) {
    if (name.endsWith('_grounded')) answers[name] = makeGeminiAnswerEntry('grounded', 0.94, 'unclear', 0.04)
    else if (name.endsWith('_value')) answers[name] = makeGeminiAnswerEntry('essential', 0.92, 'redundant_or_filler', 0.05)
    else if (name.endsWith('_form')) answers[name] = makeGeminiAnswerEntry('visual_fit', 0.95, 'fragmented', 0.03)
    else if (name === 'board_placement') answers[name] = makeGeminiAnswerEntry('natural_contextual', 0.91, 'misplaced_or_cramped', 0.05)
    else if (name === 'comprehension_3s') answers[name] = makeGeminiAnswerEntry('clear_3s', 0.93, 'cluttered_or_scattered', 0.04)
  }
  return answers
}

async function startDeskHandlerServer(t, handlerOpts) {
  let port = 0
  let handler = null
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    Promise.resolve(handler(req, res, url)).then((handled) => {
      if (!handled && !res.headersSent) {
        sendJson(res, 404, { ok: false, error: 'Not found' })
      }
    }).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) })
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`
  handler = createDeskToolsHttpHandler({
    enabled: () => true,
    port,
    guard: (req) => guardBridgeRequest(req, port),
    send: sendJson,
    readBody: readJsonBody,
    ...handlerOpts(baseUrl, port),
  })
  t.after(async () => {
    handler.dispose()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  async function request(method, pathname, body = undefined, extraHeaders = {}) {
    const headers = {
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { status: res.status, ok: res.ok, headers: res.headers, text, json }
  }
  return { server, port, baseUrl, handler, request }
}

async function spawnIsolatedBridge(t, { dataDir, firefoxProfile = null, extraEnv = {}, bootTimeoutMs = 15000 } = {}) {
  const bridgePort = await reserveFreeLoopbackPort()
  const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort))
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort))

  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)
      || /^EGDESK_(?:GEMINI|OPENAI)_DECISION_KEY/i.test(key)
      || key === 'EGDESK_DECISION_PROVIDER'
      || key === 'EGDESK_DECISION_FALLBACK'
      || key === 'EGDESK_DECISION_PROVIDER_AUTO'
      || key === 'EGDESK_FIREFOX_PROFILE'
      || key === 'EGDESK_VISUAL_AUDIT_FORCE_DECISION'
    ) {
      delete env[key]
    }
  }
  env.TMPDIR = resolvePrivateTmpBase()
  env.EGDESK_DATA_DIR = dataDir
  env.EGDESK_BRIDGE_PORT = String(bridgePort)
  env.EGDESK_APP_SERVER_PORT = String(appServerPort)
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-w46-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-w46-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = 'on'
  env.EGDESK_ONTOLOGY_WINDOW_LOG = 'on'
  if (firefoxProfile) env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  Object.assign(env, extraEnv)

  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: APP_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderrTail = ''
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + String(chunk)).slice(-5000)
  })

  const baseUrl = `http://127.0.0.1:${bridgePort}`
  let stopped = false
  async function stop() {
    if (stopped) return
    stopped = true
    if (child.exitCode !== null || child.signalCode !== null) return
    try { child.kill('SIGTERM') } catch {}
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve()
      }, 5000)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
  t.after(stop)

  let health = null
  const deadline = Date.now() + bootTimeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated bridge exited early (code=${child.exitCode}): ${stderrTail}`)
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      })
      if (res.ok) {
        health = await res.json()
        break
      }
    } catch {}
    await new Promise(r => setTimeout(r, 80))
  }
  if (!health) {
    await stop()
    throw new Error(`Isolated bridge /health timed out (${bootTimeoutMs}ms): ${stderrTail}`)
  }

  async function request(method, pathname, body = undefined, extraHeaders = {}) {
    const headers = {
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { status: res.status, ok: res.ok, headers: res.headers, text, json }
  }

  return { child, port: bridgePort, baseUrl, health, request, stop }
}

// ============================================================================
// 1. Static & Wiring Contract Checks (Deliverables 1, 2, 3)
// ============================================================================

test('W46-1: codex-bridge-server.mjs Phase 3 prep wiring, CORS VPC headers, ontology resolveVpcSource, and frozen 7-tool MCP contract', () => {
  const bridgeSrc = fs.readFileSync(BRIDGE_SCRIPT, 'utf8')

  // Deliverable 1.1: sanitizeCanvasContext imported from EGDeskTextSanitizer.sys.mjs, NOT egdesk-brief-schema.mjs
  assert.match(
    bridgeSrc,
    /import\s*\{\s*sanitizeCanvasContext\s*\}\s*from\s*'\.\.\/overlay\/resources\/EGDeskTextSanitizer\.sys\.mjs'/,
    'codex-bridge-server.mjs must import sanitizeCanvasContext from EGDeskTextSanitizer.sys.mjs',
  )
  assert.doesNotMatch(
    bridgeSrc,
    /import\s*\{\s*sanitizeCanvasContext\s*\}\s*from\s*'\.\/egdesk-brief-schema\.mjs'/,
    'codex-bridge-server.mjs must no longer import sanitizeCanvasContext from egdesk-brief-schema.mjs',
  )
  // Legacy brief routes remain intact (Phase 3 deletion is owner-gated)
  assert.match(bridgeSrc, /createVisualBriefStore/)
  assert.match(bridgeSrc, /createVisualBriefHttpHandler/)

  // Deliverable 1.2: resolveVpcOntologySource imported & wired into createOntologyHttpHandler
  assert.match(bridgeSrc, /import\s*\{\s*resolveVpcOntologySource\s*\}\s*from\s*'\.\/egdesk-vpc-ontology-bridge\.mjs'/)
  assert.match(bridgeSrc, /resolveVpcSource:\s*resolveLiveOntologyVpcSource/)

  // Deliverable 1.3: CORS Access-Control-Allow-Headers exposes VPC headers on route-scoped /v1/desk & /v1/vpc OPTIONS block
  const corsLines = bridgeSrc.split('\n').filter(line => line.includes("'Access-Control-Allow-Headers'"))
  assert.ok(corsLines.length >= 2, 'Bridge must define CORS Access-Control-Allow-Headers blocks')
  const vpcCorsLines = corsLines.filter(line => line.includes('X-EGDesk-VPC-Id') && line.includes('X-EGDesk-VPC-Lease-Revision'))
  assert.ok(vpcCorsLines.length >= 1, 'Route-scoped /v1/desk & /v1/vpc CORS block must include X-EGDesk-VPC-Id & X-EGDesk-VPC-Lease-Revision')

  // Deliverable 2 & 3 wiring into createDeskToolsHttpHandler
  assert.match(bridgeSrc, /function resolveVisualAuditDecisionClient\(/)
  assert.match(bridgeSrc, /getDecisionClient:\s*\(\)\s*=>\s*resolveVisualAuditDecisionClient\(\)/)
  assert.match(bridgeSrc, /isDecisionConfigured:\s*\(\)\s*=>\s*Boolean\(resolveVisualAuditDecisionClient\(\)\)/)
  assert.match(bridgeSrc, /isDecisionModeOff:\s*\(\)\s*=>\s*isVisualAuditDecisionOff\(\)/)
  assert.match(bridgeSrc, /vpcBroker,\s*\n\s*vpcRegistry,/)

  // Timeout constant & frozen 7-tool MCP contract
  assert.ok(VISUAL_AUDIT_DECISION_TIMEOUT_MS >= 6000)
  assert.equal(VISUAL_AUDIT_DECISION_TIMEOUT_MS, Math.max(FOREGROUND_DECISION_TIMEOUT_MS, 6000))
  assert.equal(DESK_MCP_TOOLS.length, 7)
})

// ============================================================================
// 2. Deliverable 2: Foreground 6000ms Timeout + Gemini Decision 2 Key Auto-Resolution
//    + `decisionContext === 'off'` sends nothing, whoever asks
// ============================================================================

test('W46-2a: POST /v1/desk/visual-audit passes timeoutMs >= 6000 into runTwoLayerVisualAudit and sends nothing while the mode is off, forceDecisionAudit or not', async (t) => {
  // Validate forceDecisionAudit validator rule
  assert.equal(validateDeskVisualAuditPayload({ forceDecisionAudit: 'yes' }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ forceDecisionAudit: true }).payload.forceDecisionAudit, true)
  assert.equal('forceDecisionAudit' in validateDeskVisualAuditPayload({}).payload, false)

  const capturedTimeouts = []
  const capturedCalls = []
  let decisionModeOff = false
  let configured = true
  let nextGeometryOk = true
  let artificialDelayMs = 0

  const fakeGeminiKey = makeSyntheticGeminiKey('Timeout6000')
  const geminiClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => fakeGeminiKey,
    fetchImpl: async (url, init = {}) => {
      if (artificialDelayMs > 0) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, artificialDelayMs)
          timer.unref?.()
          init.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(init.signal.reason || new Error('Aborted'))
          }, { once: true })
        })
      }
      const parsed = init.body ? JSON.parse(String(init.body)) : {}
      capturedCalls.push({ url: String(url), body: parsed })
      const qKeys = Object.keys(parsed.questions || {})
      return new Response(JSON.stringify({
        model: 'gemini-decision-2',
        answers: buildPassingGeminiAnswers(qKeys),
        usage: { total_input_tokens: 140, total_output_tokens: 30, total_tokens: 170 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })

  // Wrap decide() to observe exact timeoutMs forwarded by egdesk-desk-tools-http.mjs -> runTwoLayerVisualAudit
  const spyClient = {
    model: geminiClient.model,
    provider: geminiClient.provider,
    decide(req) {
      capturedTimeouts.push(req.timeoutMs)
      return geminiClient.decide(req)
    },
  }

  const srv = await startDeskHandlerServer(t, (baseUrl) => ({
    clientCount: () => 1,
    getDecisionClient: () => spyClient,
    isDecisionConfigured: () => configured,
    isDecisionModeOff: () => decisionModeOff,
    rpcTimeoutMs: 1000,
    broadcast(event) {
      setImmediate(() => {
        void fetch(`${baseUrl}/v1/desk/respond`, {
          method: 'POST',
          headers: {
            Origin: baseUrl,
            'Sec-Fetch-Site': 'same-origin',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requestId: event.requestId,
            ok: true,
            result: {
              auditedCardIds: ['card-visual-1'],
              geometryAudit: nextGeometryOk
                ? {
                    ok: true,
                    defectCount: 0,
                    defects: [],
                    elements: [
                      { id: 'E1', role: 'heading', text: 'Q4 정산 비교', cardId: 'card-visual-1' },
                      { id: 'E2', role: 'table-cell', text: '매출 120억', cardId: 'card-visual-1' },
                    ],
                  }
                : {
                    ok: false,
                    defectCount: 1,
                    defects: [{ code: 'inner_element_overlap', severity: 'high', elementId: 'E2', detail: 'Overlap' }],
                    elements: [{ id: 'E2', role: 'table-cell', text: '매출 120억', cardId: 'card-visual-1' }],
                  },
            },
          }),
        })
      })
    },
  }))

  // (1) Foreground timeout is >= 6000ms: a 1700ms slow response (which used to die at 1500ms default) succeeds!
  artificialDelayMs = 1700
  const slowOk = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-visual-1',
    goal: 'Q4 정산 비교',
    evidenceItems: ['Q4 매출 120억 확정'],
  })
  assert.equal(slowOk.status, 200)
  assert.equal(slowOk.json.ok, true)
  assert.equal(slowOk.json.audit.pass, true)
  assert.equal(slowOk.json.audit.status, 'pass')
  assert.equal(capturedTimeouts.length, 1)
  assert.ok(capturedTimeouts[0] >= 6000, `Expected timeoutMs >= 6000, got ${capturedTimeouts[0]}`)
  artificialDelayMs = 0

  // (2) Explicit bridgeSettings.decisionContext === 'off' returns honest decision_mode_off with 0 API calls
  decisionModeOff = true
  const callsBeforeOff = capturedCalls.length
  const offRes = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-visual-1',
    goal: 'Q4 정산 비교',
  })
  assert.equal(offRes.status, 200)
  assert.equal(offRes.json.audit.ok, false)
  assert.equal(offRes.json.audit.pass, false)
  assert.equal(offRes.json.audit.status, 'decision_unavailable')
  assert.equal(offRes.json.audit.decisionError.code, 'decision_mode_off')
  assert.equal(offRes.json.audit.decisionCalls, 0)
  assert.equal(capturedCalls.length, callsBeforeOff, 'decision_mode_off must spend 0 API calls')

  // (3) Layer A geometry failure still fails fast even when decision_mode_off is true
  nextGeometryOk = false
  const geomFailRes = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-visual-1',
    goal: 'Q4 정산 비교',
  })
  assert.equal(geomFailRes.status, 200)
  assert.equal(geomFailRes.json.audit.status, 'geometry_failed')
  assert.equal(geomFailRes.json.audit.decisionCalls, 0)
  nextGeometryOk = true

  // (4) forceDecisionAudit: true from an Agent, or the old developer variable, does not pass '끔': 0 API calls, and never a pass
  const forceEnv = process.env.EGDESK_VISUAL_AUDIT_FORCE_DECISION
  t.after(() => { if (forceEnv === undefined) delete process.env.EGDESK_VISUAL_AUDIT_FORCE_DECISION; else process.env.EGDESK_VISUAL_AUDIT_FORCE_DECISION = forceEnv })
  for (const env of ['', 'on']) {
    process.env.EGDESK_VISUAL_AUDIT_FORCE_DECISION = env
    for (const geometryOk of [true, false]) {
      nextGeometryOk = geometryOk
      const forcedRes = await srv.request('POST', '/v1/desk/visual-audit', {
        cardId: 'card-visual-1',
        goal: 'Q4 정산 비교',
        evidenceItems: ['Q4 매출 120억 확정'],
        forceDecisionAudit: true,
      })
      assert.equal(forcedRes.status, 200)
      assert.equal(forcedRes.json.audit.pass, false)
      assert.equal(forcedRes.json.audit.status, geometryOk ? 'decision_unavailable' : 'geometry_failed', 'overlap and clipping are still seen on this computer')
      if (geometryOk) assert.equal(forcedRes.json.audit.decisionError.code, 'decision_mode_off')
      assert.equal(forcedRes.json.audit.decisionCalls, 0)
    }
  }
  nextGeometryOk = true
  assert.equal(capturedCalls.length, callsBeforeOff)

  // (5) The mode is on again: the same request is asked, with or without the word
  decisionModeOff = false
  const onRes = await srv.request('POST', '/v1/desk/visual-audit', { cardId: 'card-visual-1', goal: 'Q4 정산 비교', evidenceItems: ['Q4 매출 120억 확정'], forceDecisionAudit: true })
  assert.equal(onRes.json.audit.status, 'pass')
  assert.equal(capturedCalls.length, callsBeforeOff + 1)
})

test('W46-2b: resolveVisualAuditDecisionClient() in codex-bridge-server.mjs auto-resolves Gemini Decision 2 key & honors bridgeSettings and dual-tier isolation', (t) => {
  const bridgeSrc = fs.readFileSync(BRIDGE_SCRIPT, 'utf8')
  const startMarker = 'let visualAuditGeminiStore = null'
  const endMarker = '// Developer-only flag EGDESK_TALK_JUDGMENT_LOG=on'
  const startIdx = bridgeSrc.indexOf(startMarker)
  const endIdx = bridgeSrc.indexOf(endMarker, startIdx)
  assert.ok(startIdx > 0 && endIdx > startIdx, 'must locate resolveVisualAuditDecisionClient block in codex-bridge-server.mjs')
  const resolverBlock = bridgeSrc.slice(startIdx, endIdx)

  function buildResolverHarness({
    dataDir,
    decisionProvider = 'openai',
    hasMainKey = false,
    decisionGeminiTierOn = false,
    geminiTierKey = null,
    env = {},
    saveDecisionContextOff = false,
    saveDecisionContextOn = false,
    saveDecisionContextAdvisory = false,
  }) {
    const settingsDir = path.join(dataDir, 'settings')
    fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
    const bridgeSettings = openBridgeSettings({ dataDir: settingsDir })
    if (saveDecisionContextOff) bridgeSettings.decisionContext.save('off')
    if (saveDecisionContextAdvisory) bridgeSettings.decisionContext.save('advisory')
    if (saveDecisionContextOn) bridgeSettings.decisionContext.save('on')

    const mainKey = hasMainKey ? makeSyntheticOpenAiKey('MainConfigured') : null
    const decisionMainClient = createDecisionClient({
      provider: decisionProvider,
      getApiKey: () => mainKey,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    })
    const sandbox = vm.createContext({
      path,
      dataDir,
      process: { env },
      bridgeSettings,
      decisionProvider,
      decisionOtherProvider: decisionProvider === 'gemini' ? 'openai' : 'gemini',
      decisionOtherStore: null,
      decisionGeminiTierOn,
      geminiTierStore: decisionGeminiTierOn ? { getApiKey: () => geminiTierKey, savedAt: () => 123 } : null,
      geminiKeyFile: null,
      decisionProviderUiOn: false,
      decisionConfigured: () => hasMainKey,
      decisionClient: decisionMainClient,
      decisionBudget: createDecisionBudget(),
      decisionTopicRecipient,
      DECISION_PROVIDERS,
      decisionActivity: null,
      decisionTransport: { fetch: async () => new Response('{}', { status: 200 }) },
      decisionCallLog: null,
      recordDecisionCalls: (client) => client,
      createDecisionClient,
      openDecisionCredentialStore,
      validDecisionApiKey,
    })
    vm.runInContext(
      `${resolverBlock}\nthis.resolve = resolveVisualAuditDecisionClient; this.isOff = isVisualAuditDecisionOff; this.readGeminiKey = readVisualAuditGeminiKey;`,
      sandbox,
    )
    return {
      resolve: sandbox.resolve,
      isOff: sandbox.isOff,
      readGeminiKey: sandbox.readGeminiKey,
      decisionMainClient,
    }
  }

  // Case 0: installed and nothing chosen yet (shown as '끔'): nothing is resolved, whatever key is on this computer and whoever asks
  const dir0 = makePrivateTmpDir(t, 'egdesk-w46-res0-')
  fs.mkdirSync(path.join(dir0, 'settings'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir0, 'settings', 'gemini-decision-key.txt'), `GEMINI_API_KEY=${makeSyntheticGeminiKey('NothingChosen')}\n`, { mode: 0o600 })
  for (const h0 of [buildResolverHarness({ dataDir: dir0 }), buildResolverHarness({ dataDir: dir0, hasMainKey: true, env: { GEMINI_API_KEY: makeSyntheticGeminiKey('NothingChosenEnv') } })]) {
    assert.equal(h0.isOff(), true, "'끔' that was never touched is still '끔'")
    assert.equal(h0.resolve(), null)
    assert.equal(h0.resolve({ force: true }), null)
  }

  // Case 1: Default openai provider, NO OpenAI key, gemini-decision-key.txt present, mode '사용' -> resolves gemini-decision-2!
  const dir1 = makePrivateTmpDir(t, 'egdesk-w46-res1-')
  fs.mkdirSync(path.join(dir1, 'settings'), { recursive: true, mode: 0o700 })
  const fileGeminiKey = makeSyntheticGeminiKey('FromKeyFile')
  fs.writeFileSync(path.join(dir1, 'settings', 'gemini-decision-key.txt'), `GEMINI_API_KEY=${fileGeminiKey}\n`, { mode: 0o600 })
  const h1 = buildResolverHarness({ dataDir: dir1, saveDecisionContextOn: true })
  assert.equal(h1.isOff(), false)
  const client1 = h1.resolve()
  assert.ok(client1, 'must auto-resolve Gemini Decision 2 client from gemini-decision-key.txt')
  assert.equal(client1.provider, 'gemini')
  assert.equal(client1.model, 'gemini-decision-2')
  assert.equal(h1.readGeminiKey(), fileGeminiKey)

  // Case 2: No key file, valid GEMINI_API_KEY in env -> resolves gemini-decision-2!
  const dir2 = makePrivateTmpDir(t, 'egdesk-w46-res2-')
  const envGeminiKey = makeSyntheticGeminiKey('FromEnvVar')
  const h2 = buildResolverHarness({ dataDir: dir2, saveDecisionContextOn: true, env: { GEMINI_API_KEY: envGeminiKey } })
  const client2 = h2.resolve()
  assert.ok(client2)
  assert.equal(client2.provider, 'gemini')
  assert.equal(client2.model, 'gemini-decision-2')
  assert.equal(h2.readGeminiKey(), envGeminiKey)

  // Case 3: Current configured provider has a key -> returns main decisionClient!
  const dir3 = makePrivateTmpDir(t, 'egdesk-w46-res3-')
  const h3 = buildResolverHarness({ dataDir: dir3, saveDecisionContextOn: true, hasMainKey: true, env: { GEMINI_API_KEY: envGeminiKey } })
  assert.equal(h3.resolve(), h3.decisionMainClient)

  // Case 4: User EXPLICITLY saved decisionContext: 'off' -> returns null, also with force: true
  const dir4 = makePrivateTmpDir(t, 'egdesk-w46-res4-')
  fs.mkdirSync(path.join(dir4, 'settings'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir4, 'settings', 'gemini-decision-key.txt'), `GEMINI_API_KEY=${fileGeminiKey}\n`, { mode: 0o600 })
  const h4 = buildResolverHarness({ dataDir: dir4, saveDecisionContextOff: true })
  assert.equal(h4.isOff(), true)
  assert.equal(h4.resolve(), null)
  assert.equal(h4.resolve({ force: true }), null)

  // Case 4b: decisionContext: 'advisory' ('기록만') -> visual audit must NOT ask outside or return a decision answer to the Agent; only 'on' ('사용') asks
  const dir4b = makePrivateTmpDir(t, 'egdesk-w46-res4b-')
  fs.mkdirSync(path.join(dir4b, 'settings'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir4b, 'settings', 'gemini-decision-key.txt'), `GEMINI_API_KEY=${fileGeminiKey}\n`, { mode: 0o600 })
  for (const h4b of [
    buildResolverHarness({ dataDir: dir4b, saveDecisionContextAdvisory: true }),
    buildResolverHarness({ dataDir: dir4b, saveDecisionContextAdvisory: true, hasMainKey: true, env: { GEMINI_API_KEY: envGeminiKey } }),
  ]) {
    assert.equal(h4b.isOff(), true, "'기록만' mode must keep visual audit off")
    assert.equal(h4b.resolve(), null)
    assert.equal(h4b.resolve({ force: true }), null)
  }

  // Case 5: Dual-tier Gemini enabled with empty active paid slot -> fail-closed null even if free key/env exists
  const dir5 = makePrivateTmpDir(t, 'egdesk-w46-res5-')
  fs.mkdirSync(path.join(dir5, 'settings'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir5, 'settings', 'gemini-decision-key.txt'), `GEMINI_API_KEY=${fileGeminiKey}\n`, { mode: 0o600 })
  const h5 = buildResolverHarness({ dataDir: dir5, saveDecisionContextOn: true, decisionGeminiTierOn: true, geminiTierKey: null, env: { GEMINI_API_KEY: envGeminiKey } })
  assert.equal(h5.resolve(), null, 'dual-tier fail-closed isolation must never leak free key when active tier slot is empty')

  // Case 6: No OpenAI key and no Gemini key -> returns null
  const dir6 = makePrivateTmpDir(t, 'egdesk-w46-res6-')
  const h6 = buildResolverHarness({ dataDir: dir6, saveDecisionContextOn: true })
  assert.equal(h6.resolve(), null)
})

// ============================================================================
// 3. Deliverable 3: VPC Broker Routing & Fail-Closed Lease Enforcement (HTTP)
// ============================================================================

test('W46-3: createDeskToolsHttpHandler routes VPC inspect strictly through vpcBroker, enforces fail-closed leases on visual-audit & mutations, and keeps owner direct parity', async (t) => {
  const dataDir = makePrivateTmpDir(t, 'egdesk-w46-vpc-http-')
  let nowMs = 1_760_000_000_000
  const registry = openVpcSessionRegistry({ dataDir, clock: () => nowMs })
  let activeBoardId = 'board-alpha'
  const straySecret = makeSyntheticOpenAiKey('SecretLeak')
  const strayEmail = ['alice', 'corp.example'].join('@')

  const broker = createOwnerResourceBroker({
    registry,
    clock: () => nowMs,
    deskInspector: ({ boardId }) => {
      const targetBoard = boardId || activeBoardId
      return {
        boardId: targetBoard,
        board: { id: targetBoard, title: `Board ${targetBoard}` },
        cards: [
          {
            id: 'card-public-1',
            boardId: 'board-alpha',
            kind: 'memo',
            title: `Q4 요약 (${straySecret} ${strayEmail})`,
          },
          {
            id: 'card-auth-opaque',
            boardId: 'board-alpha',
            kind: 'browser',
            title: 'OpenAI Auth Login',
            authOpaque: true,
            url: 'https://auth.openai.com/authorize',
          },
          {
            id: 'card-foreign-secret',
            boardId: 'board-secret',
            kind: 'memo',
            title: 'SECRET BOARD PAYROLL',
          },
        ],
      }
    },
  })

  const roVpc = registry.createSession({
    vpcId: 'vpc:w46-readonly',
    label: 'Readonly Analyst VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:analyst',
    lease: {
      allowTools: ['desk_inspect'],
      allowBoardIds: ['board-alpha'],
      expiresAt: nowMs + 60_000,
    },
  })

  const rwVpc = registry.createSession({
    vpcId: 'vpc:w46-writer',
    label: 'Board Writer VPC',
    agentProfileId: 'writer',
    computeAccount: 'acct:writer',
    lease: {
      allowTools: ['desk_inspect', 'desk_write'],
      allowBoardIds: ['board-alpha'],
    },
  })

  const annotateOnlyVpc = registry.createSession({
    vpcId: 'vpc:w46-annot-only',
    label: 'Annotate Only VPC',
    agentProfileId: 'annot',
    computeAccount: 'acct:annot',
    lease: {
      allowTools: ['desk_annotate'],
      allowBoardIds: ['board-alpha'],
    },
  })

  const noBoardVpc = registry.createSession({
    vpcId: 'vpc:w46-no-boards',
    label: 'No Boards VPC',
    agentProfileId: 'empty',
    computeAccount: 'acct:empty',
    lease: {
      allowTools: ['desk_inspect', 'desk_write'],
      allowBoardIds: [],
    },
  })

  const fileOnlyVpc = registry.createSession({
    vpcId: 'vpc:w46-file-only',
    label: 'File Only VPC',
    agentProfileId: 'files',
    computeAccount: 'acct:files',
    lease: {
      allowTools: ['file_read'],
      allowBoardIds: ['board-alpha'],
    },
  })

  const broadcastEvents = []
  let nextOverlayReply = null

  const srv = await startDeskHandlerServer(t, (baseUrl) => ({
    clientCount: () => 1,
    getOfflineContext: () => ({
      board: { id: activeBoardId, title: `Board ${activeBoardId}` },
      cards: [{ cardId: 'card-public-1', kind: 'memo', title: 'Offline card' }],
    }),
    vpcBroker: broker,
    vpcRegistry: registry,
    rpcTimeoutMs: 1000,
    broadcast(event) {
      broadcastEvents.push(event)
      setImmediate(() => {
        const reply = nextOverlayReply
          ? nextOverlayReply(event)
          : {
              ok: true,
              result: event.op === 'inspect'
                ? { board: { id: activeBoardId }, cards: [{ id: 'live-owner-card', title: 'Owner Live' }] }
                : event.op === 'audit_visual'
                  ? {
                      boardId: activeBoardId,
                      auditedCardIds: ['card-public-1'],
                      geometryAudit: { ok: true, defectCount: 0, defects: [], elements: [{ id: 'E1', role: 'heading', text: '요약' }] },
                    }
                  : { op: event.op, boardId: activeBoardId, undoGroupId: event.payload?.undoGroupId || 'ugrp-1', createdId: 'wgt-1' },
            }
        void fetch(`${baseUrl}/v1/desk/respond`, {
          method: 'POST',
          headers: {
            Origin: baseUrl,
            'Sec-Fetch-Site': 'same-origin',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requestId: event.requestId, ...reply }),
        })
      })
    },
  }))

  // (1) Owner direct calls (no X-EGDesk-VPC-Id) keep 100% parity (live SSE RPC!)
  const ownerInspect = await srv.request('GET', '/v1/desk/inspect')
  assert.equal(ownerInspect.status, 200)
  assert.equal(ownerInspect.json.live, true)
  assert.equal(ownerInspect.json.cards[0].id, 'live-owner-card')
  assert.equal('vpcBrokerReceipt' in ownerInspect.json, false)

  const ownerAnnot = await srv.request('POST', '/v1/desk/annotate', { kind: 'memo', text: '오너 직접 메모' })
  assert.equal(ownerAnnot.status, 200)
  assert.equal(ownerAnnot.json.ok, true)

  // (2) Malformed VPC headers -> fail closed 400; VPC posting to /v1/desk/respond -> 403
  for (const badId of ['../evil', 'pc:owner', '   ', 'vpc:UPPERCASE', 'vpc:bad/slash']) {
    const badRes = await srv.request('GET', '/v1/desk/inspect', undefined, { 'X-EGDesk-VPC-Id': badId })
    assert.equal(badRes.status, 400, `malformed vpcId "${badId}" must return 400`)
    assert.equal(badRes.json.code, 'INVALID_VPC_ID')
  }
  for (const badRev of ['abc', '-1', '1.5', '1e3']) {
    const badRevRes = await srv.request('GET', '/v1/desk/inspect', undefined, {
      'X-EGDesk-VPC-Id': roVpc.vpcId,
      'X-EGDesk-VPC-Lease-Revision': badRev,
    })
    assert.equal(badRevRes.status, 400, `malformed revision "${badRev}" must return 400`)
    assert.equal(badRevRes.json.code, 'INVALID_LEASE_REVISION')
  }
  const spoofRespond = await srv.request('POST', '/v1/desk/respond', { requestId: 'dcmd-1', ok: true }, {
    'X-EGDesk-VPC-Id': rwVpc.vpcId,
  })
  assert.equal(spoofRespond.status, 403)
  assert.equal(spoofRespond.json.code, 'TOOL_NOT_PERMITTED')

  // (3) Missing vpcBroker / vpcRegistry -> fail closed 503 VPC_BROKER_UNAVAILABLE
  const noBrokerSrv = await startDeskHandlerServer(t, () => ({ clientCount: () => 1 }))
  const unavailRes = await noBrokerSrv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
  })
  assert.equal(unavailRes.status, 503)
  assert.equal(unavailRes.json.code, 'VPC_BROKER_UNAVAILABLE')

  // (4) Unknown VPC -> 404 VPC_NOT_FOUND with receipt
  const unknownRes = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': 'vpc:does-not-exist',
  })
  assert.equal(unknownRes.status, 404)
  assert.equal(unknownRes.json.code, 'VPC_NOT_FOUND')
  assert.ok(unknownRes.json.receipt?.receiptId)

  // (5) GET /v1/desk/inspect from active read-only VPC routes STRICTLY through vpcBroker (0 live surface RPCs!)
  const broadcastsBefore = broadcastEvents.length
  const vpcInspect = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
    'X-EGDesk-VPC-Lease-Revision': String(roVpc.leaseRevision),
  })
  assert.equal(vpcInspect.status, 200)
  assert.equal(broadcastEvents.length, broadcastsBefore, 'VPC desk_inspect MUST NOT bypass vpcBroker to live SSE RPC')
  assert.equal(vpcInspect.json.ok, true)
  assert.equal(vpcInspect.json.vpcBrokered, true)
  assert.equal(vpcInspect.json.vpcId, roVpc.vpcId)
  assert.equal(vpcInspect.json.vpcBrokerReceipt?.ok, true)
  assert.equal(vpcInspect.json.vpcBrokerReceipt?.tool, 'desk_inspect')
  assert.equal(vpcInspect.json.cards.length, 1, 'auth-opaque and foreign-board cards must be stripped')
  assert.equal(vpcInspect.json.cards[0].id, 'card-public-1')
  assert.equal(vpcInspect.text.includes('auth.openai.com'), false)
  assert.equal(vpcInspect.text.includes('SECRET BOARD PAYROLL'), false)
  assert.equal(vpcInspect.text.includes(straySecret), false, 'API secret must be redacted')
  assert.equal(vpcInspect.text.includes(strayEmail), false, 'email PII must be redacted')

  // Verify receipt was persisted to audit-receipts.jsonl on disk!
  const receiptsFile = broker.receiptsPath || path.join(dataDir, 'vpc-audit', 'audit-receipts.jsonl')
  assert.equal(fs.existsSync(receiptsFile), true)
  const persistedLines = fs.readFileSync(receiptsFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.ok(persistedLines.some(r => r.receiptId === vpcInspect.json.vpcBrokerReceipt.receiptId && r.tool === 'desk_inspect' && r.ok === true))

  // (6) Omitting revision header STILL runs active lease + board + tool checks!
  const omittedRevOk = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
  })
  assert.equal(omittedRevOk.status, 200)
  assert.equal(omittedRevOk.json.vpcBrokerReceipt?.ok, true)

  // Wrong revision header -> 403 LEASE_REVISION_MISMATCH
  const wrongRev = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
    'X-EGDesk-VPC-Lease-Revision': String(roVpc.leaseRevision + 99),
  })
  assert.equal(wrongRev.status, 403)
  assert.equal(wrongRev.json.code, 'LEASE_REVISION_MISMATCH')
  assert.equal(wrongRev.json.receipt?.code, 'LEASE_REVISION_MISMATCH')

  // Disallowed query boardId -> 403 BOARD_NOT_PERMITTED
  const badBoardQuery = await srv.request('GET', '/v1/desk/inspect?boardId=board-secret', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
  })
  assert.equal(badBoardQuery.status, 403)
  assert.equal(badBoardQuery.json.code, 'BOARD_NOT_PERMITTED')

  // Tool not permitted (file-only VPC calling desk_inspect) -> 403 TOOL_NOT_PERMITTED
  const fileOnlyInspect = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': fileOnlyVpc.vpcId,
  })
  assert.equal(fileOnlyInspect.status, 403)
  assert.equal(fileOnlyInspect.json.code, 'TOOL_NOT_PERMITTED')

  // (7) Mutating routes from read-only VPC -> ALL 4 fail-closed 403 TOOL_NOT_PERMITTED with 0 surface RPCs!
  const broadcastsBeforeMut = broadcastEvents.length
  const mutCalls = [
    ['/v1/desk/arrange', { placements: [{ cardId: 'card-public-1', x: 100, y: 100 }] }],
    ['/v1/desk/connect', { from: 'card-1', to: 'card-2', label: '근거' }],
    ['/v1/desk/annotate', { kind: 'memo', text: '읽기전용 침투 시도' }],
    ['/v1/desk/choreograph', { title: '흐름', steps: [{ targetId: 'card-public-1', zoom: 'micro' }] }],
  ]
  for (const [route, payload] of mutCalls) {
    const denied = await srv.request('POST', route, payload, {
      'X-EGDesk-VPC-Id': roVpc.vpcId,
      'X-EGDesk-VPC-Lease-Revision': String(roVpc.leaseRevision),
    })
    assert.equal(denied.status, 403, `read-only VPC MUST be denied on ${route}`)
    assert.equal(denied.json.code, 'TOOL_NOT_PERMITTED')
  }
  assert.equal(broadcastEvents.length, broadcastsBeforeMut, 'denied VPC mutations must dispatch 0 surface RPCs')

  // Write-permitted VPC (desk_write) succeeds on permitted board-alpha
  const rwAnnot = await srv.request('POST', '/v1/desk/annotate', { kind: 'memo', text: '허용 보드 메모' }, {
    'X-EGDesk-VPC-Id': rwVpc.vpcId,
    'X-EGDesk-VPC-Lease-Revision': String(rwVpc.leaseRevision),
  })
  assert.equal(rwAnnot.status, 200)
  assert.equal(rwAnnot.json.ok, true)

  // Specific-tool VPC (desk_annotate only): annotate allowed, arrange denied!
  const specificOk = await srv.request('POST', '/v1/desk/annotate', { kind: 'memo', text: '특정 도구 허용' }, {
    'X-EGDesk-VPC-Id': annotateOnlyVpc.vpcId,
  })
  assert.equal(specificOk.status, 200)
  const specificDenied = await srv.request('POST', '/v1/desk/arrange', { placements: [{ cardId: 'c1', x: 10, y: 10 }] }, {
    'X-EGDesk-VPC-Id': annotateOnlyVpc.vpcId,
  })
  assert.equal(specificDenied.status, 403)
  assert.equal(specificDenied.json.code, 'TOOL_NOT_PERMITTED')

  // Empty allowBoardIds VPC -> denied 403 BOARD_NOT_PERMITTED
  const emptyBoardMut = await srv.request('POST', '/v1/desk/annotate', { kind: 'memo', text: '보드 권한 없음' }, {
    'X-EGDesk-VPC-Id': noBoardVpc.vpcId,
  })
  assert.equal(emptyBoardMut.status, 403)
  assert.equal(emptyBoardMut.json.code, 'BOARD_NOT_PERMITTED')

  // (8) POST /v1/desk/visual-audit VPC enforcement (allowed, tool-denied, board-denied, anti-spoofing, mid-flight revoke)
  const auditAllowed = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-public-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(auditAllowed.status, 200)
  assert.equal(auditAllowed.json.audit.pass, true)

  const auditToolDenied = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-public-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': fileOnlyVpc.vpcId })
  assert.equal(auditToolDenied.status, 403)
  assert.equal(auditToolDenied.json.code, 'TOOL_NOT_PERMITTED')

  const auditBoardDenied = await srv.request('POST', '/v1/desk/visual-audit?boardId=board-secret', {
    cardId: 'card-public-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(auditBoardDenied.status, 403)
  assert.equal(auditBoardDenied.json.code, 'BOARD_NOT_PERMITTED')

  // Active canvas switches to board-secret -> even if VPC spoofs ?boardId=board-alpha, MUST fail closed 403!
  activeBoardId = 'board-secret'
  const spoofAudit = await srv.request('POST', '/v1/desk/visual-audit?boardId=board-alpha', {
    boardId: 'board-alpha',
    cardId: 'card-public-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(spoofAudit.status, 403)
  assert.equal(spoofAudit.json.code, 'BOARD_NOT_PERMITTED')

  const spoofMutate = await srv.request('POST', '/v1/desk/annotate?boardId=board-alpha', {
    boardId: 'board-alpha',
    kind: 'memo',
    text: '스푸핑 차단',
  }, { 'X-EGDesk-VPC-Id': rwVpc.vpcId })
  assert.equal(spoofMutate.status, 403)
  assert.equal(spoofMutate.json.code, 'BOARD_NOT_PERMITTED')

  const foreignInspect = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
  })
  assert.equal(foreignInspect.status, 403)
  assert.equal(foreignInspect.json.code, 'FORBIDDEN_BOARD_SCOPE')
  activeBoardId = 'board-alpha'

  // Mid-flight lease revocation during visual-audit RPC drops payload cleanly!
  nextOverlayReply = (event) => {
    if (event.op === 'audit_visual') {
      registry.revokeLease(rwVpc.vpcId, { reason: 'mid_flight_test' })
    }
    return {
      ok: true,
      result: {
        boardId: 'board-alpha',
        auditedCardIds: ['card-public-1'],
        geometryAudit: { ok: true, defectCount: 0, defects: [], elements: [{ id: 'E1', role: 'heading', text: 'DROP ME' }] },
      },
    }
  }
  const midFlightAudit = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-public-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': rwVpc.vpcId, 'X-EGDesk-VPC-Lease-Revision': String(rwVpc.leaseRevision) })
  assert.equal(midFlightAudit.status, 403)
  assert.equal(midFlightAudit.json.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(midFlightAudit.text.includes('DROP ME'), false)
  nextOverlayReply = null

  // Post-revocation inspect and mutate both fail closed 403 LEASE_REVOKED
  const revokedInspect = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': rwVpc.vpcId,
  })
  assert.equal(revokedInspect.status, 403)
  assert.equal(revokedInspect.json.code, 'LEASE_REVOKED')

  // Expiry check on roVpc (advance clock past expiresAt)
  nowMs += 120_000
  const expiredInspect = await srv.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': roVpc.vpcId,
  })
  assert.equal(expiredInspect.status, 403)
  assert.equal(expiredInspect.json.code, 'LEASE_EXPIRED')
})

// ============================================================================
// 4. Deliverable 3: `egdesk-desk-mcp-core.mjs` VPC Header Forwarding & 7-Tool Contract
// ============================================================================

test('W46-4: egdesk-desk-mcp-core.mjs forwards X-EGDesk-VPC-Id & X-EGDesk-VPC-Lease-Revision (options & env) while preserving 7-tool MCP contract', async (t) => {
  assert.equal(DESK_MCP_TOOLS.length, 7)

  const seenHeaders = []
  const fakeFetch = async (url, init = {}) => {
    seenHeaders.push({ url: String(url), method: init.method || 'GET', headers: { ...(init.headers || {}) } })
    return new Response(JSON.stringify({ ok: true, live: false, cards: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // (1) Default owner client (no vpcId, clean env) -> ZERO X-EGDesk-VPC-* headers
  const ownerMcp = createDeskMcpServer({ baseUrl: 'http://127.0.0.1:49111', env: {}, fetchImpl: fakeFetch })
  assert.equal(ownerMcp.tools.length, 7)
  await ownerMcp.callTool('desk_inspect', {})
  assert.equal('X-EGDesk-VPC-Id' in seenHeaders[0].headers, false)
  assert.equal('X-EGDesk-VPC-Lease-Revision' in seenHeaders[0].headers, false)

  // (2) Explicit options vpcId + vpcLeaseRevision (overrides env)
  const explicitMcp = createDeskMcpServer({
    baseUrl: 'http://127.0.0.1:49111',
    env: { EGDESK_VPC_ID: 'vpc:env-other', EGDESK_VPC_LEASE_REVISION: '99' },
    vpcId: 'vpc:opt-primary',
    vpcLeaseRevision: 4,
    fetchImpl: fakeFetch,
  })
  await explicitMcp.callTool('desk_inspect', {})
  assert.equal(seenHeaders[1].headers['X-EGDesk-VPC-Id'], 'vpc:opt-primary')
  assert.equal(seenHeaders[1].headers['X-EGDesk-VPC-Lease-Revision'], '4')

  // (3) Env fallback (EGDESK_VPC_ID & EGDESK_VPC_LEASE_REVISION)
  const envMcp = createDeskMcpServer({
    baseUrl: 'http://127.0.0.1:49111',
    env: { EGDESK_VPC_ID: 'vpc:from-env', EGDESK_VPC_LEASE_REVISION: '7' },
    fetchImpl: fakeFetch,
  })
  await envMcp.callTool('desk_annotate', { kind: 'memo', text: '테스트' })
  assert.equal(seenHeaders[2].headers['X-EGDesk-VPC-Id'], 'vpc:from-env')
  assert.equal(seenHeaders[2].headers['X-EGDesk-VPC-Lease-Revision'], '7')

  // (4) Fail-closed when caller explicitly passes blank/whitespace vpcId (never silently escalates to owner!)
  const blankVpcMcp = createDeskMcpServer({
    baseUrl: 'http://127.0.0.1:49111',
    env: {},
    vpcId: '   ',
    fetchImpl: fakeFetch,
  })
  await blankVpcMcp.callTool('desk_inspect', {})
  assert.equal(seenHeaders[3].headers['X-EGDesk-VPC-Id'], '<invalid>')

  // (5) End-to-end MCP -> real createDeskToolsHttpHandler + real vpcBroker
  const dataDir = makePrivateTmpDir(t, 'egdesk-w46-mcp-e2e-')
  const registry = openVpcSessionRegistry({ dataDir })
  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: () => ({
      boardId: 'board-mcp',
      board: { id: 'board-mcp', title: 'MCP Board' },
      cards: [
        { id: 'c-safe', boardId: 'board-mcp', kind: 'memo', title: 'Safe Memo' },
        { id: 'c-opaque', boardId: 'board-mcp', kind: 'browser', title: 'Auth Login', url: 'https://auth.openai.com/authorize' },
      ],
    }),
  })
  const roVpc = registry.createSession({
    vpcId: 'vpc:w46-mcp-ro',
    label: 'MCP RO VPC',
    agentProfileId: 'qa',
    computeAccount: 'acct:qa',
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-mcp'] },
  })

  const srv = await startDeskHandlerServer(t, () => ({
    clientCount: () => 0,
    vpcBroker: broker,
    vpcRegistry: registry,
  }))

  const mcpClient = createDeskMcpServer({
    baseUrl: srv.baseUrl,
    env: { EGDESK_VPC_ID: roVpc.vpcId, EGDESK_VPC_LEASE_REVISION: String(roVpc.leaseRevision) },
  })
  const listRes = await mcpClient.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  assert.equal(listRes.result.tools.length, 7)

  const inspectMcp = await mcpClient.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'desk_inspect', arguments: {} },
  })
  assert.equal(inspectMcp.result.isError, undefined)
  const inspectPayload = JSON.parse(inspectMcp.result.content[0].text)
  assert.equal(inspectPayload.ok, true)
  assert.equal(inspectPayload.vpcBrokered, true)
  assert.equal(inspectPayload.vpcBrokerReceipt?.tool, 'desk_inspect')
  assert.deepEqual(inspectPayload.cards.map(c => c.id), ['c-safe'])

  const deniedMutMcp = await mcpClient.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'desk_annotate', arguments: { kind: 'memo', text: '차단 대상' } },
  })
  assert.equal(deniedMutMcp.result.isError, true)
  const deniedPayload = JSON.parse(deniedMutMcp.result.content[0].text)
  assert.equal(deniedPayload.code, 'TOOL_NOT_PERMITTED')
})

// ============================================================================
// 5. Real Live Isolated `codex-bridge-server.mjs` End-to-End Integration
//    (CORS + Live Ontology `vpcSources` active->archived->purged + Live VPC Broker
//     Routing on `/v1/desk/inspect` & `/v1/desk/annotate` + Live `decision_mode_off`)
// ============================================================================

test('W46-5: real live isolated codex-bridge-server.mjs enforces CORS VPC headers, live /ontology/graph vpcSources (active->archived->purged), live /v1/desk/* VPC broker routing, and explicit decision_mode_off', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w46-live-')
  const dataDir = path.join(root, 'data')
  const profilePath = path.join(root, 'profile')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(profilePath, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(profilePath, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  fs.mkdirSync(path.join(profilePath, 'chrome', 'resources', 'ontology'), { recursive: true, mode: 0o755 })
  fs.writeFileSync(path.join(profilePath, 'chrome', 'resources', 'ontology', 'graph.json'), BUNDLED_ONTOLOGY_GRAPH, { mode: 0o600 })

  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })

  // Seed deskStore with active board 'board-alpha', normal card, auth-opaque card, and foreign board card
  const deskStore = openDeskStore({ dataDir: path.join(dataDir, 'desk'), ownerScope: 'local-desktop-v1' })
  deskStore.saveCurrent({
    parentGeneration: null,
    state: {
      agenda: { id: 'board-alpha', title: 'Alpha Board' },
      desk: { activeAgendaId: 'board-alpha' },
      cards: [
        { id: 'card-alpha-1', type: 'memo', boardId: 'board-alpha', title: 'Alpha 공개 카드' },
        {
          id: 'card-alpha-auth',
          type: 'browser',
          boardId: 'board-alpha',
          title: 'OpenAI Auth Login',
          runtimeState: { uri: 'https://auth.openai.com/authorize' },
        },
        { id: 'card-secret-1', type: 'memo', boardId: 'board-secret', title: 'Secret Foreign Board Card' },
      ],
    },
  })
  deskStore.close()

  // Seed settings: explicit decisionContext: 'off' + gemini-decision-key.txt present (must still respect explicit 'off'!)
  const settingsDir = path.join(dataDir, 'settings')
  fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
  const bridgeSettings = openBridgeSettings({ dataDir: settingsDir })
  bridgeSettings.decisionContext.save('off')
  fs.writeFileSync(
    path.join(settingsDir, 'gemini-decision-key.txt'),
    `GEMINI_API_KEY=${makeSyntheticGeminiKey('LiveOffCheck')}\n`,
    { mode: 0o600 },
  )

  const bridge = await spawnIsolatedBridge(t, { dataDir, firefoxProfile: profilePath })
  assert.equal(bridge.health.ok, true)
  assert.equal(bridge.health.vpc.ready, true)
  assert.equal(bridge.health.deskTools, true)

  // (5a) Real HTTP CORS OPTIONS preflight includes X-EGDesk-VPC-Id & X-EGDesk-VPC-Lease-Revision on /v1/desk & /v1/vpc routes
  for (const preflightPath of ['/v1/desk/inspect', '/v1/vpc/sessions']) {
    const optRes = await bridge.request('OPTIONS', preflightPath)
    assert.equal(optRes.status, 204)
    const allowHeaders = optRes.headers.get('access-control-allow-headers') || ''
    assert.ok(allowHeaders.includes('X-EGDesk-VPC-Id'), `${preflightPath} CORS missing X-EGDesk-VPC-Id`)
    assert.ok(allowHeaders.includes('X-EGDesk-VPC-Lease-Revision'), `${preflightPath} CORS missing X-EGDesk-VPC-Lease-Revision`)
  }

  // (5b) Live Ontology GET /ontology/graph vpcSources: active -> archived -> purged (P15 notice)
  const ontoHeaders = {
    'X-EGDesk-Ontology-Profile': binding.profileId,
    'X-EGDesk-Ontology-Token': binding.token,
  }
  const createOntoVpc = await bridge.request('POST', '/v1/vpc/sessions', {
    vpcId: 'vpc:w46-live-onto',
    label: 'Live Ontology Source VPC',
    agentProfileId: 'researcher',
    computeAccount: 'acct:live-onto',
    lease: { allowTools: ['ontology_propose'] },
  })
  assert.equal(createOntoVpc.status, 201)
  const ontoVpc = createOntoVpc.json.session

  // Materialize isolated VPC chat SQLite so source is live & active
  const chatAppend = await bridge.request('POST', `/v1/vpc/sessions/${encodeURIComponent(ontoVpc.vpcId)}/chat/messages`, {
    threadId: 'thr-w46-1',
    role: 'user',
    text: '라이브 출처 검증 대화',
  })
  assert.equal(chatAppend.status, 201)

  const proposeRes = await bridge.request('POST', `/v1/vpc/sessions/${encodeURIComponent(ontoVpc.vpcId)}/ontology/propose`, {
    leaseRevision: ontoVpc.leaseRevision,
    fact: {
      newConcept: { label: 'Wave46 라이브 출처', body: '실제 브리지에서 제안된 VPC 개념' },
      label: '라이브 VPC 사실',
      text: '실제 브리지 /ontology/graph vpcSources 검증',
    },
    transcriptRef: { clientThreadId: 'thr-w46-1', seq: 1 },
  })
  assert.equal(proposeRes.status, 200)
  assert.equal(proposeRes.json.ok, true)

  // Phase A: active
  const graphActive = await bridge.request('GET', '/ontology/graph', undefined, ontoHeaders)
  assert.equal(graphActive.status, 200)
  assert.ok(graphActive.json.vpcSources?.[ontoVpc.vpcId], 'live /ontology/graph must attach vpcSources')
  assert.equal(graphActive.json.vpcSources[ontoVpc.vpcId].status, 'active')
  assert.equal(graphActive.json.vpcSources[ontoVpc.vpcId].resourceHost, OWNER_HOST_ID)
  assert.equal(graphActive.json.vpcSources[ontoVpc.vpcId].label, 'Live Ontology Source VPC')
  assert.equal('transcriptStorePath' in graphActive.json.vpcSources[ontoVpc.vpcId], false)
  assert.equal(graphActive.text.includes(dataDir), false, 'raw dataDir path must never leak in /ontology/graph')

  // Phase B: archived
  const archiveRes = await bridge.request('POST', `/v1/vpc/sessions/${encodeURIComponent(ontoVpc.vpcId)}/archive`, {
    reason: 'w46_done',
  })
  assert.equal(archiveRes.status, 200)
  const graphArchived = await bridge.request('GET', '/ontology/graph', undefined, ontoHeaders)
  assert.equal(graphArchived.status, 200)
  assert.equal(graphArchived.json.vpcSources[ontoVpc.vpcId].status, 'archived')
  assert.equal(typeof graphArchived.json.vpcSources[ontoVpc.vpcId].archivedAt, 'number')

  // Phase C: purged -> immediate P15 notice!
  const purgeRes = await bridge.request('POST', `/v1/vpc/sessions/${encodeURIComponent(ontoVpc.vpcId)}/purge`, {
    reason: 'w46_cleanup',
  })
  assert.equal(purgeRes.status, 200)
  const graphPurged = await bridge.request('GET', '/ontology/graph', undefined, ontoHeaders)
  assert.equal(graphPurged.status, 200)
  assert.equal(graphPurged.json.vpcSources[ontoVpc.vpcId].status, 'purged')
  assert.equal(graphPurged.json.vpcSources[ontoVpc.vpcId].notice, VPC_PURGED_SOURCE_NOTICE)
  assert.equal(typeof graphPurged.json.vpcSources[ontoVpc.vpcId].purgedAt, 'number')

  // (5c) Live Bridge VPC Broker Routing on /v1/desk/inspect & /v1/desk/annotate via real MCP client
  const createDeskVpc = await bridge.request('POST', '/v1/vpc/sessions', {
    vpcId: 'vpc:w46-live-desk',
    label: 'Live Desk RO VPC',
    agentProfileId: 'desk-ro',
    computeAccount: 'acct:desk-ro',
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-alpha'] },
  })
  assert.equal(createDeskVpc.status, 201)
  const deskVpc = createDeskVpc.json.session

  const mcpOverLiveBridge = createDeskMcpServer({
    baseUrl: bridge.baseUrl,
    env: {},
    vpcId: deskVpc.vpcId,
    vpcLeaseRevision: deskVpc.leaseRevision,
  })
  const liveVpcInspect = await mcpOverLiveBridge.callTool('desk_inspect', {})
  assert.equal(liveVpcInspect.isError, undefined)
  const liveInspectPayload = JSON.parse(liveVpcInspect.content[0].text)
  assert.equal(liveInspectPayload.ok, true)
  assert.equal(liveInspectPayload.vpcBrokered, true)
  assert.equal(liveInspectPayload.board?.id, 'board-alpha')
  assert.deepEqual(liveInspectPayload.cards.map(c => c.cardId), ['card-alpha-1'])
  assert.equal(liveVpcInspect.content[0].text.includes('auth.openai.com'), false)
  assert.equal(liveVpcInspect.content[0].text.includes('Secret Foreign Board Card'), false)
  assert.ok(liveInspectPayload.vpcBrokerReceipt?.receiptId)

  // Verify persisted receipt is queryable via live GET /v1/vpc/sessions/:id/receipts
  const receiptsRes = await bridge.request('GET', `/v1/vpc/sessions/${encodeURIComponent(deskVpc.vpcId)}/receipts`)
  assert.equal(receiptsRes.status, 200)
  assert.ok(
    receiptsRes.json.receipts.some(r => r.receiptId === liveInspectPayload.vpcBrokerReceipt.receiptId && r.tool === 'desk_inspect' && r.ok === true),
    'live /v1/desk/inspect broker receipt must be persisted and visible in /v1/vpc/sessions/:id/receipts',
  )

  // Read-only VPC calling /v1/desk/annotate on live Bridge -> fail-closed 403 TOOL_NOT_PERMITTED
  const liveMutDenied = await mcpOverLiveBridge.callTool('desk_annotate', { kind: 'memo', text: '차단 확인' })
  assert.equal(liveMutDenied.isError, true)
  assert.equal(JSON.parse(liveMutDenied.content[0].text).code, 'TOOL_NOT_PERMITTED')

  // Revoke VPC -> live GET /v1/desk/inspect fails closed 403 LEASE_REVOKED
  const revokeDeskVpc = await bridge.request('POST', `/v1/vpc/sessions/${encodeURIComponent(deskVpc.vpcId)}/revoke`, {
    reason: 'w46_revoke_live',
  })
  assert.equal(revokeDeskVpc.status, 200)
  const liveRevokedInspect = await bridge.request('GET', '/v1/desk/inspect', undefined, {
    'X-EGDesk-VPC-Id': deskVpc.vpcId,
  })
  assert.equal(liveRevokedInspect.status, 403)
  assert.equal(liveRevokedInspect.json.code, 'LEASE_REVOKED')

  // Owner direct GET /v1/desk/inspect (no header) still returns 200
  const ownerDirectInspect = await bridge.request('GET', '/v1/desk/inspect')
  assert.equal(ownerDirectInspect.status, 200)
  assert.equal(ownerDirectInspect.json.ok, true)

  // (5d) Live Bridge SSE surface + POST /v1/desk/visual-audit respects explicit bridgeSettings.decisionContext === 'off'
  const sseController = new AbortController()
  t.after(() => sseController.abort())
  const sseRes = await fetch(`${bridge.baseUrl}/events?chatProtocol=2`, {
    headers: { Origin: bridge.baseUrl, 'Sec-Fetch-Site': 'same-origin' },
    signal: sseController.signal,
  })
  assert.equal(sseRes.status, 200)
  const sseReader = sseRes.body.getReader()
  const decoder = new TextDecoder()
  let sseBuf = ''
  let transportId = null

  const pumpSse = (async () => {
    try {
      while (true) {
        const { done, value } = await sseReader.read()
        if (done) break
        sseBuf += decoder.decode(value, { stream: true })
        let idx
        while ((idx = sseBuf.indexOf('\n\n')) >= 0) {
          const frame = sseBuf.slice(0, idx)
          sseBuf = sseBuf.slice(idx + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const payload = JSON.parse(line.slice(5).trim())
            if (payload.browserTransportId && !transportId) {
              transportId = payload.browserTransportId
            }
            if (payload.type === 'desk.command' && payload.op === 'audit_visual') {
              void bridge.request('POST', '/v1/desk/respond', {
                requestId: payload.requestId,
                transportId: payload.transportId || transportId,
                ok: true,
                result: {
                  boardId: 'board-alpha',
                  auditedCardIds: ['card-alpha-1'],
                  geometryAudit: {
                    ok: true,
                    defectCount: 0,
                    defects: [],
                    elements: [{ id: 'E1', role: 'heading', text: 'Alpha 공개 카드' }],
                  },
                },
              })
            }
          }
        }
      }
    } catch {}
  })()

  // Wait for SSE ready frame to register transportId
  const sseDeadline = Date.now() + 5000
  while (!transportId && Date.now() < sseDeadline) {
    await new Promise(r => setTimeout(r, 30))
  }
  assert.ok(transportId, 'SSE chatProtocol=2 client must register browserTransportId')

  const liveAuditOff = await bridge.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-alpha-1',
    goal: 'Explicit decision_mode_off verification',
  })
  assert.equal(liveAuditOff.status, 200)
  assert.equal(liveAuditOff.json.ok, true)
  assert.equal(liveAuditOff.json.audit.ok, false)
  assert.equal(liveAuditOff.json.audit.pass, false)
  assert.equal(liveAuditOff.json.audit.status, 'decision_unavailable')
  assert.equal(liveAuditOff.json.audit.decisionError.code, 'decision_mode_off')
  assert.equal(liveAuditOff.json.audit.decisionCalls, 0)

  // Mode 'advisory' ('기록만'): visual audit must also ask nothing outside and return no decision answer to the Agent
  const setAdvisory = await bridge.request('POST', '/decision/mode', { mode: 'advisory' })
  assert.equal(setAdvisory.status, 200)
  assert.equal(setAdvisory.json.mode, 'advisory')
  const liveAuditAdvisory = await bridge.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-alpha-1',
    goal: 'Advisory mode must not send visual audit outside',
    forceDecisionAudit: true,
  })
  assert.equal(liveAuditAdvisory.status, 200)
  assert.equal(liveAuditAdvisory.json.ok, true)
  assert.equal(liveAuditAdvisory.json.audit.ok, false)
  assert.equal(liveAuditAdvisory.json.audit.pass, false)
  assert.equal(liveAuditAdvisory.json.audit.status, 'decision_unavailable')
  assert.equal(liveAuditAdvisory.json.audit.decisionError.code, 'decision_mode_off')
  assert.equal(liveAuditAdvisory.json.audit.decisionAudit, null)
  assert.equal(liveAuditAdvisory.json.audit.decisionCalls, 0)

  sseController.abort()
  await pumpSse
})
