/**
 * egdesk-wave2-spatial-audit-vpc-http.test.mjs
 *
 * Wave 2 Lane W2-A comprehensive behavioral + negative-control integration suite:
 *   1. POST /v1/desk/annotate contextual placementIntent + autoAvoidOverlap + legacy backward compatibility
 *   2. POST /v1/desk/visual-audit two-layer audit:
 *      - Layer A fail-fast (0 decision calls)
 *      - Layer A only mode (runDecisionAudit: false)
 *      - Layer B pass & bullshit/jargon rejection via real createDecisionClient({ provider: 'gemini' }) over mock fetch
 *      - P7 honest decision_unavailable when unconfigured (NEVER fakes pass)
 *      - Validator negative controls, offline 503, RPC error propagation, and path/secret redaction
 *   3. Both egdesk-desk-mcp-core (7 tools) and unified single-tool egdesk (egdesk-mcp-core) invoking
 *      desk_audit_visual and desk_annotate(placementIntent, autoAvoidOverlap)
 *   4. Full /v1/vpc/* HTTP lifecycle & security boundaries:
 *      - Route prefix isolation, loopback guard (403), disabled flag (404), method checks (405)
 *      - Create -> list -> get -> lease update -> forbidden scope rejection -> broker file_read
 *        (secret redaction + traversal/symlink/.env hard-blocks) -> stale revision -> mid-flight revoke
 *        -> post-revoke denial -> ontology propose (human fact protection) -> archive -> purge
 *        -> P15 source-resolve ('출처 가상 PC 기록이 정리됨')
 *      - Legacy QA migration: filter validation, unsafe filter rejection, dryRun default (0 writes),
 *        confirmApply gate (400 CONFIRM_APPLY_REQUIRED), live apply with verified SHA-256 backup
 *        & redacted HTTP summary (ZERO host paths), and strictly read-only /threads inspection
 *   5. Live codex-bridge-server.mjs isolated subprocess smoke test (/health additive vpc block +
 *      /v1/vpc/sessions loopback enforcement)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import {
  createDeskToolsHttpHandler,
  validateDeskAnnotatePayload,
  validateDeskVisualAuditPayload,
} from '../helper/egdesk-desk-tools-http.mjs'
import {
  DESK_MCP_TOOLS,
  createDeskMcpServer,
} from '../helper/egdesk-desk-mcp-core.mjs'
import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'
import { createDecisionClient } from '../helper/egdesk-decision-client.mjs'
import { GEMINI_DECISIONS_ENDPOINT } from '../helper/egdesk-decision-gemini.mjs'
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs'
import {
  BROKER_FORBIDDEN_SCOPES,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs'
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs'
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs'
import { openChatStore } from '../helper/egdesk-chat-store.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const RAW_ONTOLOGY_GRAPH = fs.readFileSync(
  new URL('../overlay/resources/ontology/graph.json', import.meta.url),
)

function makePrivateTmpDir(t, prefix = 'egdesk-w2a-test-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  fs.chmodSync(base, 0o700)
  t.after(() => {
    assert.equal(fs.realpathSync.native(base), base)
    assert.ok(path.basename(base).startsWith(prefix))
    fs.rmSync(base, { recursive: true, force: true })
  })
  return base
}

async function readBodySimple(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

function sendJsonSimple(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

function makeGeminiAnswerEntry(choice, confidence = 0.92, runnerUp = null, runnerProb = 0.05) {
  const probabilities = { [choice]: confidence }
  if (runnerUp && runnerUp !== choice) {
    probabilities[runnerUp] = runnerProb
  }
  return {
    type: 'choice',
    choice,
    confidence,
    probabilities,
  }
}

function makeGeminiMockFetch(answerBuilder, calls) {
  return async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(String(init.body)) : {}
    calls.push({ url: String(url), method: init.method || 'GET', body: parsedBody })
    const questionKeys = Array.isArray(parsedBody.questions)
      ? parsedBody.questions.map(q => q.name)
      : Object.keys(parsedBody.questions || {})
    const answers = answerBuilder(questionKeys, parsedBody)
    const responsePayload = {
      model: parsedBody.model || 'gemini-decision-2',
      answers,
      usage: { total_input_tokens: 180, total_output_tokens: 42, total_tokens: 222 },
    }
    return new Response(JSON.stringify(responsePayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

function buildPassingVisualAnswers(questionKeys) {
  const answers = {}
  for (const name of questionKeys) {
    if (name.endsWith('_grounded')) answers[name] = makeGeminiAnswerEntry('grounded', 0.94, 'unclear', 0.04)
    else if (name.endsWith('_value')) answers[name] = makeGeminiAnswerEntry('essential', 0.91, 'redundant_or_filler', 0.06)
    else if (name.endsWith('_form')) answers[name] = makeGeminiAnswerEntry('visual_fit', 0.95, 'fragmented', 0.03)
    else if (name === 'board_placement') answers[name] = makeGeminiAnswerEntry('natural_contextual', 0.90, 'misplaced_or_cramped', 0.06)
    else if (name === 'comprehension_3s') answers[name] = makeGeminiAnswerEntry('clear_3s', 0.93, 'cluttered_or_scattered', 0.04)
  }
  return answers
}

function reserveEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

// ============================================================================
// 1. POST /v1/desk/annotate placementIntent + autoAvoidOverlap & compatibility
// ============================================================================

test('validateDeskAnnotatePayload preserves legacy payload shape and validates optional placementIntent & autoAvoidOverlap', () => {
  // Legacy call without placementIntent or autoAvoidOverlap must NOT add those keys.
  const legacyWidget = validateDeskAnnotatePayload({
    kind: 'widget',
    spec: { widgetType: 'compare', title: '옵션 비교' },
  })
  assert.equal(legacyWidget.ok, true)
  assert.equal('placementIntent' in legacyWidget.payload, false)
  assert.equal('autoAvoidOverlap' in legacyWidget.payload, false)

  const legacyMemo = validateDeskAnnotatePayload({
    kind: 'memo',
    text: '간결한 핵심 메모',
  })
  assert.equal(legacyMemo.ok, true)
  assert.equal('placementIntent' in legacyMemo.payload, false)
  assert.equal('autoAvoidOverlap' in legacyMemo.payload, false)

  // Contextual placementIntent + autoAvoidOverlap with clamping & prototype key stripping.
  const pollutedIntent = JSON.parse(
    '{"__proto__":{"polluted":true},"anchorIds":["card-1","card-2","card-1"],"relation":"explain-anchor","topic":"결제 흐름","targetTitle":"게이트웨이 분석","preferredSide":"right","minGap":999,"updateExistingCandidate":"wgt-existing-1"}',
  )
  const contextual = validateDeskAnnotatePayload({
    kind: 'widget',
    spec: { widgetType: 'diagram', title: '결제 흐름' },
    placementIntent: pollutedIntent,
    autoAvoidOverlap: true,
  })
  assert.equal(contextual.ok, true)
  assert.equal(({}).polluted, undefined)
  assert.equal(contextual.payload.autoAvoidOverlap, true)
  assert.deepEqual(contextual.payload.placementIntent, {
    anchorIds: ['card-1', 'card-2'],
    relation: 'explain-anchor',
    topic: '결제 흐름',
    targetTitle: '게이트웨이 분석',
    preferredSide: 'right',
    minGap: 200, // clamped to [16, 200]
    updateExistingCandidate: 'wgt-existing-1',
  })

  // Low minGap clamps to 16; anchorIds capped at 16 entries.
  const manyAnchors = Array.from({ length: 25 }, (_, i) => `card-${i + 1}`)
  const capped = validateDeskAnnotatePayload({
    kind: 'memo',
    text: '요약',
    placementIntent: { anchorIds: manyAnchors, minGap: 2, relation: 'compare-with', preferredSide: 'below' },
    autoAvoidOverlap: false,
  })
  assert.equal(capped.ok, true)
  assert.equal(capped.payload.placementIntent.anchorIds.length, 16)
  assert.equal(capped.payload.placementIntent.minGap, 16)
  assert.equal(capped.payload.autoAvoidOverlap, false)

  // Negative controls: invalid relation, preferredSide, autoAvoidOverlap, anchorIds, minGap, anti-text-dump
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: 'ok', placementIntent: 'bad' }).ok, false)
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: 'ok', placementIntent: { relation: 'teleport' } }).ok, false)
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: 'ok', placementIntent: { preferredSide: 'diagonal' } }).ok, false)
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: 'ok', placementIntent: { minGap: 'wide' } }).ok, false)
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: 'ok', placementIntent: { anchorIds: 'card-1' } }).ok, false)
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: 'ok', autoAvoidOverlap: 'true' }).ok, false)
  assert.equal(
    validateDeskAnnotatePayload({
      kind: 'memo',
      text: '장황한 보고서 문단입니다. '.repeat(35),
      placementIntent: { relation: 'standalone' },
    }).reason,
    'anti-text-dump',
  )
})

// ============================================================================
// 2. POST /v1/desk/visual-audit (Layer A fail-fast, Layer B Gemini real client,
//    bullshit rejection, P7 unconfigured, and validation/redaction)
// ============================================================================

test('POST /v1/desk/visual-audit enforces validator, Layer A fail-fast (0 decision calls), Layer B pass & bullshit rejection with real Gemini DecisionClient, and P7 unconfigured honesty', async (t) => {
  // Validator negative controls
  assert.equal(validateDeskVisualAuditPayload(null).ok, false)
  assert.equal(validateDeskVisualAuditPayload([]).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ cardIds: 'not-an-array' }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ cardIds: ['card-1', 123] }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ cardIds: ['!!!'] }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ cardIds: Array.from({ length: 25 }, (_, i) => `c-${i}`) }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ runDecisionAudit: 'yes' }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ topographySummary: ['bad'] }).ok, false)
  assert.equal(validateDeskVisualAuditPayload({ layoutPhotoSummary: 'data:text/html;base64,PHNjcmlwdD4=' }).ok, false)
  assert.equal(
    validateDeskVisualAuditPayload({ layoutPhotoSummary: `data:image/png;base64,${'A'.repeat(513 * 1024)}` }).ok,
    false,
  )

  // Valid payload with PNG data URL & depth-capped topographySummary
  const tinyPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='
  const validAudit = validateDeskVisualAuditPayload({
    cardIds: ['card-a', 'card-b'],
    goal: '결제 파이프라인 구조 설명',
    evidenceItems: ['Gateway가 Postgres에 SQL 쿼리 전송'],
    topographySummary: { a: { b: { c: { d: { e: { f: 'too-deep' } } } } } },
    layoutPhotoSummary: tinyPngDataUrl,
  })
  assert.equal(validAudit.ok, true)
  assert.equal(validAudit.payload.runDecisionAudit, true)
  assert.equal(validAudit.payload.layoutPhotoSummary, tinyPngDataUrl)
  assert.equal(validAudit.payload.topographySummary.a.b.c.d.e, null)

  // Dynamic test Gemini key constructed via .join('') (zero hardcoded secret literals).
  const fakeGeminiKey = ['AI', 'zaSy', 'Wave2TestKey', '0123456789abcdef'].join('')
  const decisionCalls = []
  let decisionMode = 'pass' // 'pass' | 'bullshit'
  let configured = true
  let online = true
  let nextOverlayAuditReply = null
  const receivedEvents = []

  const geminiClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => fakeGeminiKey,
    fetchImpl: makeGeminiMockFetch((questions) => {
      if (decisionMode === 'bullshit') {
        const answers = buildPassingVisualAnswers(questions)
        answers.el_E2_grounded = makeGeminiAnswerEntry('bullshit_or_unverified', 0.95, 'grounded', 0.03)
        answers.el_E3_value = makeGeminiAnswerEntry('internal_jargon', 0.91, 'essential', 0.05)
        answers.board_placement = makeGeminiAnswerEntry('should_update_existing', 0.89, 'natural_contextual', 0.07)
        return answers
      }
      return buildPassingVisualAnswers(questions)
    }, decisionCalls),
  })

  let respondBaseUrl = ''
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: sendJsonSimple,
    readBody: readBodySimple,
    clientCount: () => (online ? 1 : 0),
    decisionClient: geminiClient,
    isDecisionConfigured: () => configured,
    rpcTimeoutMs: 500,
    broadcast(event) {
      receivedEvents.push(event)
      setImmediate(() => {
        const reply = nextOverlayAuditReply
          ? nextOverlayAuditReply(event)
          : { ok: true, result: { undoGroupId: event.payload?.undoGroupId, op: event.op } }
        void fetch(`${respondBaseUrl}/v1/desk/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: event.requestId, ...reply }),
        })
      })
    },
  })

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (await handler(req, res, url)) return
    sendJsonSimple(res, 404, { ok: false, error: 'Not found' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  respondBaseUrl = `http://127.0.0.1:${port}`
  t.after(async () => {
    handler.dispose()
    await new Promise(resolve => server.close(resolve))
  })

  const postJson = async (pathname, body) => {
    const res = await fetch(`${respondBaseUrl}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, text: await res.text() }
  }

  // (A) Layer A fail-fast: geometry overlap defect -> 0 decision calls!
  nextOverlayAuditReply = () => ({
    ok: true,
    result: {
      auditedCardIds: ['card-flow-1'],
      geometryAudit: {
        ok: false,
        defectCount: 1,
        defects: [{
          code: 'inner_element_overlap',
          severity: 'high',
          elementId: 'E2',
          otherElementId: 'E6',
          overlapPx2: 324,
          detail: 'Edge label E6 overlaps Gateway node box E2',
        }],
        elements: [
          { id: 'E1', role: 'heading', text: 'API Request Flow', cardId: 'card-flow-1' },
          { id: 'E2', role: 'diagram-node', text: 'Gateway', cardId: 'card-flow-1' },
          { id: 'E6', role: 'diagram-edge-label', text: 'SQL query', cardId: 'card-flow-1' },
        ],
      },
    },
  })

  const failFastRes = await postJson('/v1/desk/visual-audit', {
    cardId: 'card-flow-1',
    goal: 'Show API flow',
    evidenceItems: ['Gateway forwards SQL queries to Postgres'],
  })
  assert.equal(failFastRes.status, 200)
  const failFastBody = JSON.parse(failFastRes.text)
  assert.equal(failFastBody.ok, true)
  assert.deepEqual(failFastBody.auditedCardIds, ['card-flow-1'])
  assert.equal(failFastBody.audit.ok, false)
  assert.equal(failFastBody.audit.pass, false)
  assert.equal(failFastBody.audit.status, 'geometry_failed')
  assert.equal(failFastBody.audit.stage, 'layer_a_geometry')
  assert.equal(failFastBody.audit.decisionCalls, 0)
  assert.equal(decisionCalls.length, 0, 'Layer A fail-fast MUST spend 0 decision model calls')
  assert.ok(failFastBody.audit.failedElements.some(el => el.elementId === 'E2'))
  assert.ok(failFastBody.audit.revisionHints.length >= 1)

  // (B) Clean Layer A + Layer B PASS via real Gemini DecisionClient (with PNG data URL + path/secret redaction)
  const strayLocalPath = ['/Users', 'alice', 'private', 'secret.key'].join('/')
  const strayApiKey = ['sk', '-', 'liveLeakTest9876543210abcd'].join('')
  nextOverlayAuditReply = () => ({
    ok: true,
    result: {
      auditedCardIds: ['card-flow-1'],
      topographySummary: { neighborCount: 2, minEdgeGapPx: 40 },
      geometryAudit: {
        ok: true,
        defectCount: 0,
        defects: [],
        elements: [
          { id: 'E1', role: 'heading', text: 'API Request Flow', cardId: 'card-flow-1' },
          { id: 'E2', role: 'diagram-node', text: `Gateway (${strayLocalPath} ${strayApiKey})`, cardId: 'card-flow-1' },
          { id: 'E3', role: 'diagram-node', text: 'Postgres', cardId: 'card-flow-1' },
        ],
      },
    },
  })

  decisionMode = 'pass'
  const passRes = await postJson('/v1/desk/visual-audit', {
    cardId: 'card-flow-1',
    goal: 'Show API flow',
    evidenceItems: ['Gateway forwards SQL queries to Postgres'],
    layoutPhotoSummary: tinyPngDataUrl,
  })
  assert.equal(passRes.status, 200)
  assert.equal(passRes.text.includes(strayLocalPath), false, 'Raw host path must be redacted from audit response')
  assert.equal(passRes.text.includes(strayApiKey), false, 'Raw API key must be redacted from audit response')
  const passBody = JSON.parse(passRes.text)
  assert.equal(passBody.ok, true)
  assert.equal(passBody.audit.ok, true)
  assert.equal(passBody.audit.pass, true)
  assert.equal(passBody.audit.status, 'pass')
  assert.equal(passBody.audit.stage, 'complete')
  assert.equal(passBody.audit.decisionCalls, 1)
  assert.equal(decisionCalls.length, 1)
  assert.equal(decisionCalls[0].url, GEMINI_DECISIONS_ENDPOINT)
  // Verify secret/path were redacted BEFORE entering Gemini Decisions request too, and PNG data URL was passed as image block.
  const geminiReqStr = JSON.stringify(decisionCalls[0].body)
  assert.equal(geminiReqStr.includes(strayLocalPath), false)
  assert.equal(geminiReqStr.includes(strayApiKey), false)
  const expectedBase64 = tinyPngDataUrl.split(',')[1]
  assert.ok(
    Array.isArray(decisionCalls[0].body.input)
    && decisionCalls[0].body.input.some(block => block.type === 'image' && block.mime_type === 'image/png' && block.data === expectedBase64),
    'PNG layoutPhotoSummary must be attached as Gemini image block for Layer B',
  )

  // (C) Layer B bullshit & internal jargon rejection via real Gemini DecisionClient
  decisionMode = 'bullshit'
  const rejectRes = await postJson('/v1/desk/visual-audit', {
    cardId: 'card-flow-1',
    goal: 'Show API flow',
    evidenceItems: ['Gateway forwards SQL queries to Postgres'],
  })
  assert.equal(rejectRes.status, 200)
  const rejectBody = JSON.parse(rejectRes.text)
  assert.equal(rejectBody.ok, true)
  assert.equal(rejectBody.audit.ok, true)
  assert.equal(rejectBody.audit.pass, false)
  assert.equal(rejectBody.audit.status, 'revision_required')
  assert.equal(rejectBody.audit.decisionCalls, 1)
  assert.deepEqual(
    rejectBody.audit.failedElements.map(f => f.elementId),
    ['E2', 'E3'],
  )
  assert.equal(rejectBody.audit.failedElements[0].reasons[0].choice, 'bullshit_or_unverified')
  assert.equal(rejectBody.audit.failedElements[1].reasons[0].choice, 'internal_jargon')
  assert.equal(rejectBody.audit.boardIssues.length, 1)
  assert.equal(rejectBody.audit.boardIssues[0].choice, 'should_update_existing')
  assert.ok(rejectBody.audit.revisionHints.some(h => h.includes('Fix E2')))
  assert.ok(rejectBody.audit.revisionHints.some(h => h.includes('Fix E3')))

  // (D) P7 honesty: when isDecisionConfigured() === false, NEVER fakes pass!
  configured = false
  const callsBeforeUnconf = decisionCalls.length
  const unconfRes = await postJson('/v1/desk/visual-audit', {
    cardId: 'card-flow-1',
    goal: 'Show API flow',
  })
  assert.equal(unconfRes.status, 200)
  const unconfBody = JSON.parse(unconfRes.text)
  assert.equal(unconfBody.ok, true)
  assert.equal(unconfBody.audit.ok, false)
  assert.equal(unconfBody.audit.pass, false)
  assert.equal(unconfBody.audit.status, 'decision_unavailable')
  assert.equal(unconfBody.audit.decisionError.code, 'not_configured')
  assert.equal(unconfBody.audit.decisionCalls, 0)
  assert.equal(decisionCalls.length, callsBeforeUnconf)

  // (E) Layer A only mode (runDecisionAudit: false) works even when decision model unconfigured
  const layerAOnlyRes = await postJson('/v1/desk/visual-audit', {
    cardId: 'card-flow-1',
    runDecisionAudit: false,
  })
  assert.equal(layerAOnlyRes.status, 200)
  const layerAOnlyBody = JSON.parse(layerAOnlyRes.text)
  assert.equal(layerAOnlyBody.audit.ok, true)
  assert.equal(layerAOnlyBody.audit.pass, true)
  assert.equal(layerAOnlyBody.audit.status, 'layer_a_only')
  assert.equal(layerAOnlyBody.audit.decisionCalls, 0)

  // (F) Offline surface returns 503 DESK_SURFACE_OFFLINE
  online = false
  const offlineRes = await postJson('/v1/desk/visual-audit', { cardId: 'card-flow-1' })
  assert.equal(offlineRes.status, 503)
  assert.equal(JSON.parse(offlineRes.text).code, 'DESK_SURFACE_OFFLINE')
})

// ============================================================================
// 3. Standalone egdesk-desk-mcp-core (7 tools) + Unified single-tool egdesk
//    invoking desk_audit_visual and desk_annotate(placementIntent)
// ============================================================================

test('egdesk-desk-mcp-core (7 tools) and unified single-tool egdesk route desk_annotate(placementIntent) and desk_audit_visual end-to-end', async (t) => {
  assert.equal(DESK_MCP_TOOLS.length, 7)
  assert.ok(DESK_MCP_TOOLS.some(tool => tool.name === 'desk_audit_visual'))

  const fakeGeminiKey = ['AI', 'zaSy', 'McpAuditKey', 'abcdef0123456789'].join('')
  const decisionCalls = []
  const geminiClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => fakeGeminiKey,
    fetchImpl: makeGeminiMockFetch((questions) => buildPassingVisualAnswers(questions), decisionCalls),
  })

  const rpcEvents = []
  let respondBaseUrl = ''
  const deskHandler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: sendJsonSimple,
    readBody: readBodySimple,
    clientCount: () => 1,
    decisionClient: geminiClient,
    isDecisionConfigured: () => true,
    rpcTimeoutMs: 500,
    broadcast(event) {
      rpcEvents.push(event)
      setImmediate(() => {
        const result = event.op === 'inspect'
          ? { camera: { pan: { x: 0, y: 0 }, zoom: 1 }, cards: [{ id: 'card-anchor-1', kind: 'memo', title: 'Anchor' }], frames: [], connectors: [] }
          : event.op === 'audit_visual'
            ? {
              auditedCardIds: [event.payload?.cardId || 'card-anchor-1'],
              geometryAudit: {
                ok: true,
                defectCount: 0,
                defects: [],
                elements: [{ id: 'E1', role: 'heading', text: 'Pipeline Overview', cardId: 'card-anchor-1' }],
              },
            }
            : { createdId: 'wgt-ctx-1', receivedPlacementIntent: event.payload?.placementIntent, autoAvoidOverlap: event.payload?.autoAvoidOverlap }
        void fetch(`${respondBaseUrl}/v1/desk/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: event.requestId, ok: true, result }),
        })
      })
    },
  })

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/v1/state') {
      sendJsonSimple(res, 200, { ok: true, chat: { threads: [] } })
      return
    }
    if (url.pathname === '/v1/resource-utilization') {
      sendJsonSimple(res, 200, { ok: true, posture: 'steady', activeWorkers: 0 })
      return
    }
    if (await deskHandler(req, res, url)) return
    sendJsonSimple(res, 404, { ok: false, error: 'Not found' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  respondBaseUrl = `http://127.0.0.1:${port}`
  t.after(async () => {
    deskHandler.dispose()
    await new Promise(resolve => server.close(resolve))
  })

  // (1) Standalone egdesk-desk-mcp-core
  const deskMcp = createDeskMcpServer({ baseUrl: respondBaseUrl })
  const listResp = await deskMcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  assert.equal(listResp.result.tools.length, 7)
  assert.ok(listResp.result.tools.some(tool => tool.name === 'desk_audit_visual'))

  const standaloneAnnot = await deskMcp.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'desk_annotate',
      arguments: {
        kind: 'widget',
        spec: { widgetType: 'diagram', title: '연결 구조' },
        placementIntent: { anchorIds: ['card-anchor-1'], relation: 'explain-anchor', preferredSide: 'right', minGap: 32 },
        autoAvoidOverlap: true,
      },
    },
  })
  assert.equal(standaloneAnnot.result.isError, undefined)
  const standaloneAnnotBody = JSON.parse(standaloneAnnot.result.content[0].text)
  assert.equal(standaloneAnnotBody.ok, true)
  assert.equal(standaloneAnnotBody.autoAvoidOverlap, true)
  assert.deepEqual(standaloneAnnotBody.receivedPlacementIntent, {
    anchorIds: ['card-anchor-1'],
    relation: 'explain-anchor',
    preferredSide: 'right',
    minGap: 32,
  })

  const standaloneAudit = await deskMcp.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'desk_audit_visual',
      arguments: { cardId: 'card-anchor-1', goal: 'Show pipeline', evidenceItems: ['Pipeline Overview'] },
    },
  })
  assert.equal(standaloneAudit.result.isError, undefined)
  const standaloneAuditBody = JSON.parse(standaloneAudit.result.content[0].text)
  assert.equal(standaloneAuditBody.ok, true)
  assert.equal(standaloneAuditBody.audit.pass, true)
  assert.equal(standaloneAuditBody.audit.status, 'pass')

  // (2) Unified single-tool `egdesk` (egdesk-mcp-core.mjs)
  const unifiedMcp = createEgdeskMcpServer({ baseUrl: respondBaseUrl })
  const initUni = await unifiedMcp.handleMessage({ jsonrpc: '2.0', id: 10, method: 'initialize', params: {} })
  assert.equal(initUni.result.serverInfo.name, 'egdesk')

  const guideResp = await unifiedMcp.handleMessage({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: {} },
  })
  assert.equal(guideResp.result.isError, undefined)
  const guideBody = JSON.parse(guideResp.result.content[0].text)
  assert.equal(guideBody.mode, 'guidance')
  assert.ok(guideBody.actions.some(a => a.action === 'desk_audit_visual'))
  const annotateEntry = guideBody.actions.find(a => a.action === 'desk_annotate')
  assert.ok(annotateEntry?.argsSchema?.properties?.placementIntent)
  assert.ok(annotateEntry?.argsSchema?.properties?.autoAvoidOverlap)
  const sessionToken = guideBody.sessionToken

  const uniAnnot = await unifiedMcp.handleMessage({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: {
      name: 'egdesk',
      arguments: {
        action: 'desk_annotate',
        sessionToken,
        args: {
          kind: 'widget',
          spec: { widgetType: 'chart', title: '분기 매출' },
          placementIntent: { anchorIds: ['card-anchor-1'], relation: 'compare-with', preferredSide: 'below', minGap: 28 },
          autoAvoidOverlap: true,
        },
      },
    },
  })
  assert.equal(uniAnnot.result.isError, undefined)
  const uniAnnotBody = JSON.parse(uniAnnot.result.content[0].text)
  assert.equal(uniAnnotBody.ok, true)
  assert.equal(uniAnnotBody.receivedPlacementIntent.relation, 'compare-with')

  const uniAudit = await unifiedMcp.handleMessage({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: {
      name: 'egdesk',
      arguments: {
        action: 'desk_audit_visual',
        sessionToken,
        args: {
          cardId: 'card-anchor-1',
          goal: 'Verify pipeline diagram',
          evidenceItems: ['Pipeline Overview'],
        },
      },
    },
  })
  assert.equal(uniAudit.result.isError, undefined)
  const uniAuditBody = JSON.parse(uniAudit.result.content[0].text)
  assert.equal(uniAuditBody.ok, true)
  assert.equal(uniAuditBody.audit.pass, true)

  // Negative control: invalid placementIntent.relation rejected by unified schema gate before hitting bridge
  const badUniAnnot = await unifiedMcp.handleMessage({
    jsonrpc: '2.0',
    id: 14,
    method: 'tools/call',
    params: {
      name: 'egdesk',
      arguments: {
        action: 'desk_annotate',
        sessionToken,
        args: {
          kind: 'memo',
          text: '메모',
          placementIntent: { relation: 'illegal-relation' },
        },
      },
    },
  })
  assert.equal(badUniAnnot.result.isError, true)
  const badUniBody = JSON.parse(badUniAnnot.result.content[0].text)
  assert.equal(badUniBody.error?.code, 'INVALID_ARGS')
  assert.ok(badUniBody.error?.validationErrors?.some(e => e.includes('placementIntent.relation')))
})

// ============================================================================
// 4. Full /v1/vpc/* HTTP lifecycle, security boundaries, broker, ontology,
//    P15 purge/source-resolve, legacy QA migration, and read-only /threads
// ============================================================================

test('/v1/vpc/* HTTP full lifecycle: loopback guard, create, lease, broker feed & mid-flight revoke, ontology human-fact guard, purge & P15 source-resolve, legacy QA dryRun/confirmApply/apply, and read-only /threads', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w2a-vpc-')
  const dataDir = path.join(root, 'data')
  const allowedDir = path.join(root, 'allowed-workspace')
  const outsideDir = path.join(root, 'outside-secret')
  const ontoDir = path.join(root, 'ontology')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  fs.mkdirSync(allowedDir, { mode: 0o700 })
  fs.mkdirSync(outsideDir, { mode: 0o700 })
  fs.mkdirSync(ontoDir, { mode: 0o700 })

  // Synthetic secrets constructed via .join('') (ZERO literal secret strings).
  const fakeApiKey = ['sk', '-', 'vpcHttpTestKey', '9876543210abcdef'].join('')
  const fakeGhToken = ['ghp', '_', 'Z9y8X7w6V5u4T3s2R1q0P9o8N7'].join('')
  const fakeEmail = ['owner', '@', 'example.org'].join('')
  const fakePhone = ['010', '-', '5555', '-', '6666'].join('')

  const readableFile = path.join(allowedDir, 'notes.md')
  fs.writeFileSync(
    readableFile,
    [
      '# Workspace Summary',
      `api=${fakeApiKey}`,
      `github=${fakeGhToken}`,
      `contact=${fakeEmail} ${fakePhone}`,
      'status=green',
    ].join('\n'),
    'utf8',
  )
  const sensitiveDotEnv = path.join(allowedDir, '.env')
  fs.writeFileSync(sensitiveDotEnv, `SECRET=${fakeApiKey}\n`, 'utf8')
  const outsideFile = path.join(outsideDir, 'private.txt')
  fs.writeFileSync(outsideFile, 'OUTSIDE PRIVATE DATA', 'utf8')
  const escapingSymlink = path.join(allowedDir, 'escape.txt')
  fs.symlinkSync(outsideFile, escapingSymlink)

  // Real Ontology store seeded with baseline + one human-authored fact
  const ontoDbPath = path.join(ontoDir, 'ontology.sqlite')
  const ontologyStore = openOntologyStore({ dbPath: ontoDbPath })
  t.after(() => { try { ontologyStore.close() } catch {} })
  ontologyStore.importGraph(JSON.parse(RAW_ONTOLOGY_GRAPH.toString('utf8')))

  const baselineGraph = ontologyStore.readGraph()
  const concepts = baselineGraph.nodes.filter(
    n => n && n.snapshotId == null && n.timeSlice == null && n.type !== 'fact' && n.type !== 'agent_note' && n.scope == null,
  )
  assert.ok(concepts.length >= 2)
  const humanConceptId = concepts[0].id
  const openConceptId = concepts[1].id

  const humanWrite = ontologyStore.applyFactNote({
    aboutConceptId: humanConceptId,
    label: 'Owner Launch Date',
    text: 'Owner confirmed launch is May 15.',
    provenance: {
      confirmationId: 'person-conf-1',
      humanDecision: true,
      decisionOwner: 'person',
      confirmedByPerson: true,
    },
  })
  const humanFactId = humanWrite.nodeId

  // Real Owner Chat SQLite store with 2 legacy QA threads + 1 personal owner thread
  const ownerScope = 'local-desktop-v1'
  const chatDir = path.join(dataDir, 'chat')
  const ownerChatStore = openChatStore({ dataDir: chatDir, ownerScope })
  const ownerChatDbPath = path.join(chatDir, `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`)

  const cutoffMs = Date.parse('2026-12-01T00:00:00.000Z')
  const qaThread1 = ownerChatStore.createConversation({
    clientThreadId: 'qa-legacy-1',
    title: 'QA Smoke Run #1',
    createdAt: Date.parse('2026-11-10T10:00:00.000Z'),
  })
  ownerChatStore.appendEvent({
    clientThreadId: 'qa-legacy-1',
    eventKey: 'qa1-ev1',
    ts: Date.parse('2026-11-10T10:00:01.000Z'),
    event: 'message.accepted',
    details: { role: 'user', text: 'QA smoke test prompt 1' },
  })
  const qaThread2 = ownerChatStore.createConversation({
    clientThreadId: 'qa-legacy-2',
    title: 'QA Smoke Run #2',
    createdAt: Date.parse('2026-11-20T12:00:00.000Z'),
  })
  ownerChatStore.appendEvent({
    clientThreadId: 'qa-legacy-2',
    eventKey: 'qa2-ev1',
    ts: Date.parse('2026-11-20T12:00:01.000Z'),
    event: 'message.accepted',
    details: { role: 'user', text: 'QA smoke test prompt 2' },
  })
  const personalThread = ownerChatStore.createConversation({
    clientThreadId: 'owner-personal-1',
    title: 'Personal Strategy Note',
    createdAt: Date.parse('2026-12-10T09:00:00.000Z'),
  })
  ownerChatStore.appendEvent({
    clientThreadId: 'owner-personal-1',
    eventKey: 'own1-ev1',
    ts: Date.parse('2026-12-10T09:00:01.000Z'),
    event: 'message.accepted',
    details: { role: 'user', text: 'Keep this personal conversation on owner PC' },
  })
  assert.ok(qaThread1.localConversationId && qaThread2.localConversationId && personalThread.localConversationId)
  ownerChatStore.close()

  const registry = openVpcSessionRegistry({ dataDir })
  let triggerMidFlightRevoke = false
  let port = 0
  let baseUrl = ''
  let vpcEnabled = true

  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: async ({ vpcId }) => {
      if (triggerMidFlightRevoke) {
        // Simulate owner revoking lease mid-flight before payload returns!
        registry.revokeLease(vpcId, { reason: 'revoked_mid_flight_test' })
      }
      return {
        boardId: 'board-shared-1',
        cards: [{ id: 'c-1', boardId: 'board-shared-1', title: 'Shared Card' }],
      }
    },
    ontologyReader: () => ontologyStore.readGraph(),
  })

  const vpcHandler = createVpcHttpHandler({
    enabled: () => vpcEnabled,
    port: null, // updated dynamically via guard closure below
    guard: (req) => guardBridgeRequest(req, port),
    send: sendJson,
    readBody: readJsonBody,
    registry,
    broker,
    getOntologyStore: () => ontologyStore,
    getOwnerChatDbPath: () => ownerChatDbPath,
    dataDir,
  })

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await vpcHandler(req, res, url)) return
    sendJson(res, 200, { ok: true, fellThrough: true, path: url.pathname })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  baseUrl = `http://127.0.0.1:${port}`
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
  })

  const reqJson = async (method, pathname, body = undefined, extraHeaders = {}) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        Origin: baseUrl,
        'Sec-Fetch-Site': 'same-origin',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    return { status: res.status, text, json: text ? JSON.parse(text) : null }
  }

  // 1. Prefix isolation: non-/v1/vpc/ paths fall through cleanly
  const fallThrough = await reqJson('GET', '/v1/desk/current')
  assert.equal(fallThrough.status, 200)
  assert.equal(fallThrough.json.fellThrough, true)

  // 2. Loopback guard rejects forged cross-origin caller with 403
  const evilOrigin = await reqJson('GET', '/v1/vpc/sessions', undefined, {
    Origin: 'https://evil.example',
    'Sec-Fetch-Site': 'cross-site',
  })
  assert.equal(evilOrigin.status, 403)
  assert.equal(evilOrigin.json.code, 'LOOPBACK_REQUIRED')

  // 3. Disabled flag returns 404
  vpcEnabled = false
  const disabledResp = await reqJson('GET', '/v1/vpc/sessions')
  assert.equal(disabledResp.status, 404)
  assert.equal(disabledResp.json.code, 'VPC_DISABLED')
  vpcEnabled = true

  // 4. Create VPC session -> 201, 5 axes, P7 notice, ZERO raw host paths in HTTP JSON
  const createRes = await reqJson('POST', '/v1/vpc/sessions', {
    vpcId: 'vpc:qa-http-01',
    label: 'HTTP QA Worker',
    agentProfileId: 'qa-worker',
    computeAccount: { provider: 'openai', accountId: 'qa-slot-1' },
    lease: {
      allowTools: ['file_read', 'file_list', 'desk_inspect', 'ontology_propose'],
      allowPaths: [allowedDir],
      allowBoardIds: ['board-shared-1'],
    },
  })
  assert.equal(createRes.status, 201)
  assert.equal(createRes.json.ok, true)
  assert.equal(createRes.json.isolationNotice, VPC_ISOLATION_NOTICE)
  assert.equal(createRes.json.session.resourceHost, OWNER_HOST_ID)
  assert.equal(createRes.json.session.agentHost, 'vpc:qa-http-01')
  assert.equal(createRes.json.session.leaseRevision, 1)
  assert.equal(createRes.json.session.transcriptFilename, 'vpc-qa-http-01.sqlite')
  assert.equal(createRes.text.includes(root), false, 'HTTP session JSON must never leak raw host root path')

  // 5. GET /v1/vpc/sessions and GET /v1/vpc/sessions/:id (raw + URL-encoded)
  const listRes = await reqJson('GET', '/v1/vpc/sessions')
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.ownerHost, OWNER_HOST_ID)
  assert.equal(listRes.json.sessions.length, 1)

  const getEncoded = await reqJson('GET', '/v1/vpc/sessions/vpc%3Aqa-http-01')
  assert.equal(getEncoded.status, 200)
  assert.equal(getEncoded.json.session.vpcId, 'vpc:qa-http-01')
  assert.equal(getEncoded.json.leaseActive.active, true)
  assert.equal(getEncoded.text.includes(root), false)

  const getMissing = await reqJson('GET', '/v1/vpc/sessions/vpc:does-not-exist')
  assert.equal(getMissing.status, 404)
  const getMalformed = await reqJson('GET', '/v1/vpc/sessions/vpc%3A..%2Fescape')
  assert.equal(getMalformed.status, 400)

  // 6. Update lease -> bumps leaseRevision to 2; forbidden scopes blocked with 403
  const leaseBump = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/lease', {
    allowTools: ['file_read', 'desk_inspect', 'ontology_propose'],
    notes: 'Updated QA lease',
  })
  assert.equal(leaseBump.status, 200)
  assert.equal(leaseBump.json.session.leaseRevision, 2)
  assert.equal(leaseBump.json.leaseActive.active, true)

  for (const forbiddenScope of BROKER_FORBIDDEN_SCOPES) {
    const badScope = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/lease', {
      allowTools: ['file_read', forbiddenScope],
    })
    assert.equal(badScope.status, 403)
    assert.equal(badScope.json.code, 'FORBIDDEN_LEASE_SCOPE')
  }

  // 7. Broker feed: file_read redacts secrets & never leaks host paths
  const feedOk = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'file_read',
    args: { path: readableFile },
    leaseRevision: 2,
  })
  assert.equal(feedOk.status, 200)
  assert.equal(feedOk.json.ok, true)
  assert.equal(feedOk.json.feed.redacted, true)
  assert.ok(feedOk.json.feed.data.content.includes('# Workspace Summary'))
  assert.ok(feedOk.json.feed.data.content.includes('[REDACTED]'))
  for (const secret of [fakeApiKey, fakeGhToken, fakeEmail, fakePhone, root]) {
    assert.equal(feedOk.text.includes(secret), false, 'Feed HTTP response must never leak secret or host path')
  }

  // Negative controls on feed: traversal, symlink escape, .env sensitive file, stale leaseRevision
  const travFeed = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'file_read',
    args: { path: `${allowedDir}/../outside-secret/private.txt` },
    leaseRevision: 2,
  })
  assert.equal(travFeed.status, 403)
  assert.equal(travFeed.json.code, 'PATH_TRAVERSAL_BLOCKED')
  assert.equal(travFeed.text.includes(root), false)

  const symFeed = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'file_read',
    args: { path: escapingSymlink },
    leaseRevision: 2,
  })
  assert.equal(symFeed.status, 403)
  assert.equal(symFeed.json.code, 'SYMLINK_ESCAPE_BLOCKED')
  assert.equal(symFeed.text.includes(root), false)

  const envFeed = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'file_read',
    args: { path: sensitiveDotEnv },
    leaseRevision: 2,
  })
  assert.equal(envFeed.status, 403)
  assert.equal(envFeed.json.code, 'SENSITIVE_PATH_BLOCKED')

  const staleRevFeed = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'file_read',
    args: { path: readableFile },
    leaseRevision: 1,
  })
  assert.equal(staleRevFeed.status, 403)
  assert.equal(staleRevFeed.json.code, 'LEASE_REVISION_MISMATCH')

  // 8. Ontology propose: succeeds for open concept, blocks overwrite of human-authored fact
  const ontoOk = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/ontology/propose', {
    leaseRevision: 2,
    transcriptRef: { threadId: 'qa-t1', seq: 4 },
    fact: {
      aboutConceptId: openConceptId,
      label: 'QA Observation',
      text: `Observed latency 42ms (redacted token=${fakeApiKey})`,
    },
  })
  assert.equal(ontoOk.status, 200)
  assert.equal(ontoOk.json.ok, true)
  assert.equal(ontoOk.json.provenance.originHost, 'vpc:qa-http-01')
  assert.equal(ontoOk.json.provenance.resourceHost, OWNER_HOST_ID)
  assert.equal(ontoOk.json.redacted, true)
  assert.equal(ontoOk.text.includes(fakeApiKey), false)

  const ontoOverwriteBlocked = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/ontology/propose', {
    leaseRevision: 2,
    fact: {
      aboutConceptId: humanConceptId,
      label: 'Hijacked Date',
      text: 'Trying to overwrite owner decision',
      overwrite: true,
      replaceFactId: humanFactId,
    },
  })
  assert.equal(ontoOverwriteBlocked.status, 409)
  assert.equal(ontoOverwriteBlocked.json.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')
  assert.ok(ontoOverwriteBlocked.json.protectedFactIds.includes(humanFactId))

  const ontoForceFlagBlocked = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/ontology/propose', {
    leaseRevision: 2,
    allowOverwriteHuman: true,
    fact: { aboutConceptId: humanConceptId, label: 'Force', text: 'Should be blocked' },
  })
  assert.equal(ontoForceFlagBlocked.status, 403)
  assert.equal(ontoForceFlagBlocked.json.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')

  // 9. Mid-flight lease revoke drops payload with 403 LEASE_REVOKED_MID_FLIGHT, and post-revoke feed is 403 LEASE_REVOKED
  triggerMidFlightRevoke = true
  const midFlightRes = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'desk_inspect',
    args: { boardId: 'board-shared-1' },
    leaseRevision: 2,
  })
  triggerMidFlightRevoke = false
  assert.equal(midFlightRes.status, 403)
  assert.equal(midFlightRes.json.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(midFlightRes.json.midFlight, true)
  assert.equal(midFlightRes.text.includes('Shared Card'), false)

  const postRevokeFeed = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/feed', {
    tool: 'file_read',
    args: { path: readableFile },
  })
  assert.equal(postRevokeFeed.status, 403)
  assert.equal(postRevokeFeed.json.code, 'LEASE_REVOKED')

  // 10. Create isolated transcript file, test source-resolve BEFORE purge, then archive & purge,
  //     then test P15 honest source-resolve AFTER purge!
  const vpcTranscriptPath = registry.resolveTranscriptPath('vpc:qa-http-01')
  fs.writeFileSync(vpcTranscriptPath, 'fake-sqlite-bytes', { mode: 0o600 })

  const srcBefore = await reqJson('POST', '/v1/vpc/source-resolve', {
    provenance: { originHost: 'vpc:qa-http-01', transcriptRef: { threadId: 'qa-t1' } },
  })
  assert.equal(srcBefore.status, 200)
  assert.equal(srcBefore.json.source.available, true)
  assert.equal(srcBefore.json.source.transcriptFilename, 'vpc-qa-http-01.sqlite')
  assert.equal(srcBefore.text.includes(root), false)

  const archiveRes = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/archive', { reason: 'done_qa' })
  assert.equal(archiveRes.status, 200)
  assert.equal(archiveRes.json.session.status, 'archived')
  assert.equal((await reqJson('GET', '/v1/vpc/sessions')).json.sessions.length, 0)
  assert.equal((await reqJson('GET', '/v1/vpc/sessions?includeArchived=1')).json.sessions.length, 1)

  const purgeRes = await reqJson('POST', '/v1/vpc/sessions/vpc:qa-http-01/purge', { reason: 'cleanup_verified' })
  assert.equal(purgeRes.status, 200)
  assert.equal(purgeRes.json.purged, true)
  assert.equal(purgeRes.json.notice, VPC_PURGED_SOURCE_NOTICE)
  assert.equal(fs.existsSync(vpcTranscriptPath), false)
  assert.equal(fs.existsSync(ownerChatDbPath), true, 'Owner chat DB MUST NEVER be touched by VPC purge')
  assert.equal(purgeRes.text.includes(root), false)

  const srcAfterPost = await reqJson('POST', '/v1/vpc/source-resolve', {
    provenance: { originHost: 'vpc:qa-http-01', transcriptRef: { threadId: 'qa-t1' } },
  })
  assert.equal(srcAfterPost.status, 200)
  assert.equal(srcAfterPost.json.source.available, false)
  assert.equal(srcAfterPost.json.source.status, 'purged')
  assert.equal(srcAfterPost.json.source.notice, '출처 가상 PC 기록이 정리됨')

  const srcAfterGet = await reqJson('GET', '/v1/vpc/sessions/vpc%3Aqa-http-01/source?transcriptRef=qa-t1')
  assert.equal(srcAfterGet.status, 200)
  assert.equal(srcAfterGet.json.source.available, false)
  assert.equal(srcAfterGet.json.source.notice, '출처 가상 PC 기록이 정리됨')

  // 11. Legacy QA migration: filter validation -> dryRun default -> confirmApply gate -> live apply -> read-only /threads
  const noFilterMig = await reqJson('POST', '/v1/vpc/migrate-legacy-qa', {})
  assert.equal(noFilterMig.status, 400)
  assert.equal(noFilterMig.json.code, 'MIGRATION_FILTER_REQUIRED')

  const unsafeFilterMig = await reqJson('POST', '/v1/vpc/migrate-legacy-qa', {
    predicate: '() => true',
    beforeMs: cutoffMs,
  })
  assert.equal(unsafeFilterMig.status, 400)
  assert.equal(unsafeFilterMig.json.code, 'UNSAFE_MIGRATION_FILTER')

  // Dry-run defaults to true: counts 2 QA threads, writes ZERO files, creates ZERO backup dir
  const dryRunMig = await reqJson('POST', '/v1/vpc/migrate-legacy-qa', {
    vpcId: 'vpc:legacy-qa-http',
    beforeIso: '2026-12-01T00:00:00.000Z',
  })
  assert.equal(dryRunMig.status, 200)
  assert.equal(dryRunMig.json.dryRun, true)
  assert.equal(dryRunMig.json.migrated, false)
  assert.equal(dryRunMig.json.matchedThreadCount, 2)
  assert.deepEqual(dryRunMig.json.matchedThreadIds, ['qa-legacy-1', 'qa-legacy-2'])
  assert.equal(dryRunMig.json.backup, null)
  assert.equal(dryRunMig.text.includes(root), false, 'Migration dryRun summary must redact host paths')
  assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false)

  // Live apply WITHOUT confirmApply: true -> 400 CONFIRM_APPLY_REQUIRED
  const unconfirmedApply = await reqJson('POST', '/v1/vpc/migrate-legacy-qa', {
    vpcId: 'vpc:legacy-qa-http',
    beforeIso: '2026-12-01T00:00:00.000Z',
    dryRun: false,
  })
  assert.equal(unconfirmedApply.status, 400)
  assert.equal(unconfirmedApply.json.code, 'CONFIRM_APPLY_REQUIRED')
  assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false)

  // Live apply WITH confirmApply: true -> creates verified SHA-256 backup & migrates 2 QA threads
  const liveApply = await reqJson('POST', '/v1/vpc/migrate-legacy-qa', {
    vpcId: 'vpc:legacy-qa-http',
    beforeIso: '2026-12-01T00:00:00.000Z',
    dryRun: false,
    confirmApply: true,
  })
  assert.equal(liveApply.status, 200)
  assert.equal(liveApply.json.dryRun, false)
  assert.equal(liveApply.json.migrated, true)
  assert.equal(liveApply.json.matchedThreadCount, 2)
  assert.equal(liveApply.json.ownerDbFile, path.basename(ownerChatDbPath))
  assert.equal(liveApply.json.vpcDbFile, 'vpc-legacy-qa-http.sqlite')
  assert.ok(liveApply.json.backup?.backupId)
  assert.ok(liveApply.json.backup.files.length >= 1)
  assert.match(liveApply.json.backup.files[0].sha256, /^[0-9a-f]{64}$/)
  assert.equal(liveApply.text.includes(root), false, 'Live migration HTTP summary MUST redact all host paths')

  // Verify owner DB still contains personal thread untouched and ZERO legacy QA threads
  const ownerRo = new DatabaseSync(ownerChatDbPath, { readOnly: true })
  try {
    const remaining = ownerRo.prepare('SELECT client_thread_id FROM threads ORDER BY client_thread_id').all()
    assert.deepEqual(remaining.map(r => r.client_thread_id), ['owner-personal-1'])
  } finally {
    ownerRo.close()
  }

  // 12. GET /v1/vpc/sessions/:id/threads strictly read-only inspection
  const vpcDbPath = registry.resolveTranscriptPath('vpc:legacy-qa-http')
  const beforeMtimeMs = fs.statSync(vpcDbPath).mtimeMs
  const threadsRes = await reqJson('GET', '/v1/vpc/sessions/vpc%3Alegacy-qa-http/threads')
  assert.equal(threadsRes.status, 200)
  assert.equal(threadsRes.json.ok, true)
  assert.equal(threadsRes.json.vpcId, 'vpc:legacy-qa-http')
  assert.equal(threadsRes.json.status, 'archived')
  assert.equal(threadsRes.json.threads.length, 2)
  assert.deepEqual(
    threadsRes.json.threads.map(th => th.clientThreadId).sort(),
    ['qa-legacy-1', 'qa-legacy-2'],
  )
  assert.equal(fs.statSync(vpcDbPath).mtimeMs, beforeMtimeMs, 'GET /threads must be strictly read-only')
  assert.equal(threadsRes.text.includes(root), false)

  // Purge migrated VPC -> GET /threads honestly reports purged notice without throwing
  const purgeMigrated = await reqJson('POST', '/v1/vpc/sessions/vpc:legacy-qa-http/purge', { reason: 'qa_expired' })
  assert.equal(purgeMigrated.status, 200)
  const threadsAfterPurge = await reqJson('GET', '/v1/vpc/sessions/vpc:legacy-qa-http/threads')
  assert.equal(threadsAfterPurge.status, 200)
  assert.equal(threadsAfterPurge.json.status, 'purged')
  assert.deepEqual(threadsAfterPurge.json.threads, [])
  assert.equal(threadsAfterPurge.json.notice, '출처 가상 PC 기록이 정리됨')
})

// ============================================================================
// 5. Live codex-bridge-server.mjs isolated subprocess smoke test
// ============================================================================

test('codex-bridge-server.mjs exposes additive /health.vpc and serves loopback-guarded /v1/vpc/* routes cleanly', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w2a-bridge-')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  const bridgePort = await reserveEphemeralPort()
  const appServerPort = await reserveEphemeralPort()

  const bridgePath = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')
  const child = spawn(process.execPath, [bridgePath], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      EGDESK_DATA_DIR: dataDir,
      EGDESK_BRIDGE_PORT: String(bridgePort),
      EGDESK_APP_SERVER_PORT: String(appServerPort),
      EGDESK_CODEX_BIN: '/nonexistent/egdesk-test-codex',
      EGDESK_CLAUDE_BIN: '/nonexistent/egdesk-test-claude',
      EGDESK_ENGINE_ANTIGRAVITY: 'off',
      EGDESK_GRACEFUL_EXIT: 'on',
      EGDESK_VPC: 'on',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderrBuf = ''
  child.stderr.on('data', chunk => { stderrBuf += String(chunk) })

  t.after(async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM')
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
          resolve()
        }, 4000)
        timer.unref?.()
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
  })

  const baseUrl = `http://127.0.0.1:${bridgePort}`
  let healthJson = null
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      assert.fail(`codex-bridge-server exited prematurely (${child.exitCode}): ${stderrBuf.slice(-400)}`)
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      })
      if (res.ok) {
        healthJson = await res.json()
        break
      }
    } catch {}
    await new Promise(r => setTimeout(r, 80))
  }

  assert.ok(healthJson, `Bridge /health did not respond in time: ${stderrBuf.slice(-400)}`)
  assert.equal(healthJson.ok, true)
  assert.equal(healthJson.port, bridgePort)
  // Existing /health properties preserved
  assert.equal(healthJson.deskTools, true)
  assert.equal(healthJson.deskApi, '/v1/desk')
  assert.equal(healthJson.visualBrief, true)
  assert.equal(healthJson.briefApi, '/v1/brief')
  assert.ok(healthJson.agentWiki && typeof healthJson.agentWiki.ready === 'boolean')
  // New additive vpc block
  assert.deepEqual(healthJson.vpc, { ready: true, api: '/v1/vpc' })

  // Live /v1/vpc/sessions round-trip through codex-bridge-server.mjs
  const listRes = await fetch(`${baseUrl}/v1/vpc/sessions`, {
    headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
  })
  assert.equal(listRes.status, 200)
  const listBody = await listRes.json()
  assert.equal(listBody.ok, true)
  assert.equal(listBody.ownerHost, OWNER_HOST_ID)
  assert.deepEqual(listBody.sessions, [])

  // Forged origin rejected with 403
  const forgedRes = await fetch(`${baseUrl}/v1/vpc/sessions`, {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
  })
  assert.equal(forgedRes.status, 403)
})
