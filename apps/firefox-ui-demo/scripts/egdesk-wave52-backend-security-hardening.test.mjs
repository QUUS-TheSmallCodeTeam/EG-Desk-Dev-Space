/**
 * egdesk-wave52-backend-security-hardening.test.mjs
 *
 * Wave 52 Backend — Red->Green Security & Reliability Hardening Verification Suite:
 *   - #W52-6 (`egdesk-resource-broker.mjs`):
 *       * Byte-bounded atomic compaction (`<= Math.floor(2MiB * 0.75)`) preventing infinite compaction
 *         storms on 5,000 multi-byte Korean-labeled receipts + full-write loop.
 *       * Control-char stripping & <=64-char clamping on `tool` and `code` in `recordReceipt` so
 *         hostile rejected calls survive cold-restart `normalizePersistedReceipt` cleanly.
 *       * `recordExternalAuditReceipt` exposed on broker & loopback transport.
 *   - #W52-1 & #W52-3 (`egdesk-desk-tools-http.mjs`):
 *       * Revision-only header (`X-EGDesk-VPC-Lease-Revision` without `X-EGDesk-VPC-Id`) fails closed
 *         400 `INVALID_VPC_ID` (never silently escalates to owner).
 *       * Positive boardId verification (`verifyVpcBoardScopeForObjects` fails closed when no boardId
 *         can be verified against scoped `allowBoardIds`).
 *       * `POST /v1/desk/visual-audit` under VPC: forwards `vpcMode: true` & `vpcAllowedBoardIds`,
 *         requires positive live `boardId`, disallows `forceDecisionAudit: true`, re-verifies lease
 *         AFTER Layer B `runTwoLayerVisualAudit` (403 `LEASE_REVOKED_MID_FLIGHT` on revoke/expiry),
 *         and records allow/deny broker audit receipts.
 *       * Mutating `/v1/desk/arrange|connect|annotate|choreograph` under VPC: forwards
 *         `vpcAllowedBoardIds`, propagates overlay `code: 'BOARD_NOT_PERMITTED'` as 403, requires
 *         positive board verification, re-verifies lease AFTER RPC (403 `LEASE_REVOKED_MID_FLIGHT`),
 *         and records allow/deny broker audit receipts.
 *   - #W52-4 & #W52-7 (`egdesk-vpc-http.mjs`):
 *       * `POST /v1/vpc/sessions/:id/chat/messages` re-verifies session/purge/status/lease AFTER
 *         `await readBody(...)`, closing TOCTOU write-after-purge/revoke/archive/expiry.
 *       * `GET /v1/vpc/sessions/:id/threads/:threadId/history` computes `readOnly` via
 *         `!registry.isLeaseActive(vpcId).active` so expired sessions report `readOnly: true`.
 *       * `readVpcThreadHistoryReadOnly` returns the LATEST `limit` rows in ascending order for both
 *         `messages` table and `events`-only fallback (messages #101+ remain visible on reload).
 *   - #W52-5 (`EGDeskTextSanitizer.sys.mjs`):
 *       * C1 controls, BiDi overrides, zero-width format chars, and lone surrogates stripped in
 *         `stripSmuggledControlChars` BEFORE redaction regexes run.
 *       * Quoted/JSON `Cookie: "..."` and `"Set-Cookie": "..."` redacted completely.
 *       * Quoted/JSON KV secrets (`"api_key": "secret123"`) redacted cleanly while preserving Gate 120
 *         and benign `strictBareKeyValues` prose.
 *       * `maskExtendedSecrets` invoked inside `sanitizeChatDropText`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  OWNER_HOST_ID,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs'
import {
  createLocalLoopbackBrokerTransport,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs'
import {
  createDeskToolsHttpHandler,
} from '../helper/egdesk-desk-tools-http.mjs'
import {
  createVpcHttpHandler,
} from '../helper/egdesk-vpc-http.mjs'
import {
  guardBridgeRequest,
  readJsonBody,
  sendJson,
} from '../helper/codex-bridge-http.mjs'
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

const DEFAULT_ROUND_TMP = os.tmpdir()

function resolvePrivateTmpBase() {
  for (const dir of [process.env.TMPDIR, DEFAULT_ROUND_TMP, os.tmpdir()]) {
    if (typeof dir !== 'string' || !dir.trim()) continue
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return fs.realpathSync.native(dir)
      }
    } catch {}
  }
  return fs.realpathSync.native(os.tmpdir())
}

function makePrivateTmpDir(t, prefix = 'egdesk-w52-') {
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

function makeSyntheticSk(tag = 'Wave52Secret') {
  return ['sk', '-proj-', tag, '0123456789abcdef'].join('')
}

function makeSyntheticAiza(tag = 'Wave52Aiza') {
  return ['AI', 'zaSy', tag, '0123456789abcdef'].join('')
}

function makeSyntheticYa29(tag = 'Wave52Oauth') {
  return ['ya', '29.', 'a0AfH6SM', tag, '1234567890'].join('')
}

function makeSyntheticRefresh(tag = 'Wave52Ref') {
  return ['1/', '/0g', tag, '0123456789abcdefghij'].join('')
}

function makeSyntheticRk(tag = 'Wave52RkKey') {
  return ['rk', '-', tag, '0123456789abcdef'].join('')
}

async function startDeskServer(t, buildOpts) {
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
    ...buildOpts(baseUrl, port),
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
    return { status: res.status, ok: res.ok, text, json }
  }
  return { server, port, baseUrl, handler, request }
}

async function startVpcServer(t, handlerOpts) {
  let port = 0
  const handler = createVpcHttpHandler({
    enabled: () => true,
    port: () => port,
    guard: (req) => guardBridgeRequest(req, port),
    send: sendJson,
    readBody: readJsonBody,
    ...handlerOpts,
  })
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    Promise.resolve(handler(req, res, url)).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, code: 'UNHANDLED', error: String(err?.message || err) })
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`
  t.after(async () => {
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
    return { status: res.status, ok: res.ok, text, json }
  }
  return { server, port, baseUrl, request }
}

// ============================================================================
// 1. #W52-6: Resource Broker Byte-Bounded Compaction, Control-Char Durability,
//            and `recordExternalAuditReceipt`
// ============================================================================

test('#W52-6: broker compaction bounds UTF-8 byte size to <= 1.5MiB (no compaction storm), preserves control-char rejected receipts on reload, and exposes recordExternalAuditReceipt', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w52-broker-')
  const dataDir = path.join(root, 'data')
  const leasedDir = path.join(root, 'leased')
  fs.mkdirSync(leasedDir, { mode: 0o700 })
  const koreanLabelFile = path.join(leasedDir, `${'한글보고서'.repeat(14)}.txt`)
  fs.writeFileSync(koreanLabelFile, '정상 보고서 본문', { mode: 0o600 })

  const registry = openVpcSessionRegistry({ dataDir })
  const vpc = registry.createSession({
    vpcId: 'vpc:w52-broker-audit',
    label: 'W52 Broker Audit VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:w52',
    lease: {
      allowTools: ['file_read'],
      allowPaths: [leasedDir],
      allowBoardIds: ['board-alpha'],
    },
  })

  // 1a. Seed 5,000 Korean-labeled receipts exceeding 2 MiB on disk
  const auditDir = path.join(dataDir, 'vpc-audit')
  fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 })
  const receiptsPath = path.join(auditDir, 'audit-receipts.jsonl')
  const koreanTarget = `${'가나다라마바사아자차'.repeat(7)}보고서.txt` // 75 chars -> ~220 UTF-8 bytes
  const longBoardId = `board-${'alpha-segment-'.repeat(6)}01`
  const seedLines = []
  for (let i = 0; i < 5000; i += 1) {
    seedLines.push(JSON.stringify({
      receiptId: `rcpt-ko-${String(i).padStart(5, '0')}`,
      vpcId: vpc.vpcId,
      resourceHost: OWNER_HOST_ID,
      tool: 'file_read',
      ok: true,
      code: 'OK',
      bytesFed: 2048 + i,
      redacted: false,
      ts: 1760000000000 + i,
      targetLabel: koreanTarget,
      boardId: longBoardId,
    }))
  }
  const seededContent = `${seedLines.join('\n')}\n`
  const seededBytes = Buffer.byteLength(seededContent, 'utf8')
  assert.ok(seededBytes > 2 * 1024 * 1024, `seeded Korean receipts must exceed 2MiB (got ${seededBytes})`)
  fs.writeFileSync(receiptsPath, seededContent, { mode: 0o600 })

  const broker = createOwnerResourceBroker({ registry, receiptsPath })
  assert.equal(typeof broker.recordExternalAuditReceipt, 'function', 'broker must expose recordExternalAuditReceipt')
  const transport = createLocalLoopbackBrokerTransport(broker)
  assert.equal(typeof transport.recordExternalAuditReceipt, 'function', 'loopback transport must expose recordExternalAuditReceipt')

  // First write triggers compaction and MUST shrink file to <= floor(2MiB * 0.75) = 1,572,864 bytes!
  const firstFeed = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: koreanLabelFile },
  })
  assert.equal(firstFeed.ok, true)

  const compactTargetBytes = Math.floor(2 * 1024 * 1024 * 0.75)
  const statAfterCompact = fs.lstatSync(receiptsPath)
  assert.ok(
    statAfterCompact.size <= compactTargetBytes,
    `compacted receipts must be <= ${compactTargetBytes} bytes (got ${statAfterCompact.size})`,
  )
  if (process.platform !== 'win32') {
    assert.equal(statAfterCompact.mode & 0o777, 0o600)
  }
  assert.equal(fs.readdirSync(auditDir).some(f => f.endsWith('.tmp')), false, 'zero leftover .tmp files')

  const compactedRows = fs.readFileSync(receiptsPath, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.ok(compactedRows.length > 0 && compactedRows.length < 5000, 'oldest entries trimmed to meet byte cap')
  assert.equal(compactedRows.at(-1).receiptId, firstFeed.receipt.receiptId, 'newest receipt preserved at tail')
  for (let i = 1; i < compactedRows.length; i += 1) {
    assert.ok(compactedRows[i].ts >= compactedRows[i - 1].ts, 'chronological order preserved after byte compaction')
  }

  // Subsequent 20 writes MUST append in-place (same inode -> ZERO infinite compaction storm!)
  const inodeAfterCompact = statAfterCompact.ino
  for (let i = 0; i < 20; i += 1) {
    const res = await broker.executeFeed({
      vpcId: vpc.vpcId,
      leaseRevision: vpc.leaseRevision,
      tool: 'file_read',
      params: { path: koreanLabelFile },
    })
    assert.equal(res.ok, true)
  }
  assert.equal(
    fs.lstatSync(receiptsPath).ino,
    inodeAfterCompact,
    'subsequent writes must O_APPEND without triggering a compaction storm on every write',
  )

  // 1b. Control-char & >64-char tool/code values in rejected/external calls MUST survive cold reload!
  const ctrlDir = path.join(root, 'ctrl-audit')
  fs.mkdirSync(ctrlDir, { mode: 0o700 })
  const ctrlReceiptsPath = path.join(ctrlDir, 'ctrl-receipts.jsonl')
  const ctrlBroker = createOwnerResourceBroker({ registry, receiptsPath: ctrlReceiptsPath })

  const hostileFeed = await ctrlBroker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: `evil\x00\n\r\ttool_${'a'.repeat(90)}`,
    params: {},
  })
  assert.equal(hostileFeed.ok, false)
  assert.equal(hostileFeed.code, 'TOOL_NOT_PERMITTED')
  assert.equal(/[\u0000-\u001f\u007f]/.test(hostileFeed.receipt.tool), false)
  assert.ok(hostileFeed.receipt.tool.length <= 64)

  const extCtrl = ctrlBroker.recordExternalAuditReceipt({
    vpcId: vpc.vpcId,
    tool: `desk\x00\n_annotate_${'b'.repeat(90)}`,
    ok: false,
    code: `DENIED\x00\r\n_${'C'.repeat(90)}`,
    boardId: 'board-alpha',
  })
  assert.equal(/[\u0000-\u001f\u007f]/.test(extCtrl.tool), false)
  assert.equal(/[\u0000-\u001f\u007f]/.test(extCtrl.code), false)
  assert.ok(extCtrl.tool.length <= 64)
  assert.ok(extCtrl.code.length <= 64)

  const extOnlyCtrl = ctrlBroker.recordExternalAuditReceipt({
    vpcId: vpc.vpcId,
    tool: '\x00\r\n\t\x1f',
    ok: false,
    code: '\x00\x01\n',
  })
  assert.equal(extOnlyCtrl.tool, '<invalid>')
  assert.equal(extOnlyCtrl.code, 'UNKNOWN_ERROR')

  const extAllow = createLocalLoopbackBrokerTransport(ctrlBroker).recordExternalAuditReceipt({
    vpcId: vpc.vpcId,
    tool: 'desk_audit_visual',
    ok: true,
    code: 'OK',
    bytesFed: 512,
    redacted: true,
    boardId: 'board-alpha',
  })
  assert.equal(extAllow.ok, true)
  assert.equal(extAllow.bytesFed, 512)
  assert.equal(extAllow.boardId, 'board-alpha')

  // Cold restart reload must preserve ALL 4 receipts without dropping control-char entries
  const reloadedBroker = createOwnerResourceBroker({ registry, receiptsPath: ctrlReceiptsPath })
  const reloaded = reloadedBroker.getAuditReceipts({ limit: 50 })
  assert.equal(reloaded.length, 4, 'all 4 receipts including control-char rejected calls must survive cold reload')
  assert.deepEqual(
    reloaded.map(r => r.receiptId),
    [hostileFeed.receipt.receiptId, extCtrl.receiptId, extOnlyCtrl.receiptId, extAllow.receiptId],
  )
})

// ============================================================================
// 2. #W52-1 & #W52-3: `egdesk-desk-tools-http.mjs` Fail-Closed VPC Security
// ============================================================================

test('#W52-1 & #W52-3: desk tools HTTP blocks revision-only escalation, enforces positive boardId, disallows VPC forceDecisionAudit, re-checks lease after Layer B & mutations, and records audit receipts', async (t) => {
  const dataDir = makePrivateTmpDir(t, 'egdesk-w52-desk-http-')
  let nowMs = 1_760_000_000_000
  const registry = openVpcSessionRegistry({ dataDir, clock: () => nowMs })
  const broker = createOwnerResourceBroker({
    registry,
    clock: () => nowMs,
    deskInspector: () => ({
      boardId: 'board-alpha',
      board: { id: 'board-alpha', title: 'Alpha' },
      cards: [{ id: 'card-1', boardId: 'board-alpha', title: 'Public Card' }],
    }),
  })

  const roVpc = registry.createSession({
    vpcId: 'vpc:w52-ro',
    label: 'W52 RO',
    agentProfileId: 'analyst',
    computeAccount: 'acct:ro',
    lease: {
      allowTools: ['desk_inspect'],
      allowBoardIds: ['board-alpha'],
      expiresAt: nowMs + 60_000,
    },
  })

  const rwVpc = registry.createSession({
    vpcId: 'vpc:w52-rw',
    label: 'W52 RW',
    agentProfileId: 'writer',
    computeAccount: 'acct:rw',
    lease: {
      allowTools: ['desk_inspect', 'desk_write'],
      allowBoardIds: ['board-alpha'],
      expiresAt: nowMs + 60_000,
    },
  })

  const expLayerBVpc = registry.createSession({
    vpcId: 'vpc:w52-exp-layerb',
    label: 'W52 Exp LayerB',
    agentProfileId: 'analyst',
    computeAccount: 'acct:exp',
    lease: {
      allowTools: ['desk_inspect'],
      allowBoardIds: ['board-alpha'],
      expiresAt: nowMs + 10_000,
    },
  })

  const mutRevokeVpc = registry.createSession({
    vpcId: 'vpc:w52-mut-revoke',
    label: 'W52 Mut Revoke',
    agentProfileId: 'writer',
    computeAccount: 'acct:mutrev',
    lease: {
      allowTools: ['desk_write'],
      allowBoardIds: ['board-alpha'],
    },
  })

  let decisionModeOff = false
  let decisionCalls = 0
  let onDecisionDecide = null
  const fakeDecisionClient = {
    provider: 'gemini',
    model: 'gemini-decision-2',
    async decide(req) {
      decisionCalls += 1
      if (typeof onDecisionDecide === 'function') {
        await onDecisionDecide(req)
      }
      const qNames = Array.isArray(req.questions)
        ? req.questions.map(q => q?.name).filter(Boolean)
        : Object.keys(req.questions || {})
      const answers = {}
      for (const q of qNames) {
        const choice = q.endsWith('_grounded')
          ? 'grounded'
          : q.endsWith('_value')
            ? 'essential'
            : q.endsWith('_form')
              ? 'visual_fit'
              : q === 'board_placement'
                ? 'natural_contextual'
                : 'clear_3s'
        answers[q] = {
          type: 'choice',
          choice,
          confidence: 0.95,
          probabilities: [{ value: choice, probability: 0.95 }],
        }
      }
      return {
        ok: true,
        model: 'gemini-decision-2',
        answers,
        usage: { total_tokens: 100 },
        latencyMs: 5,
      }
    },
  }

  let offlineSnapshot = {} // Intentionally empty offline snapshot to test positive live boardId verification!
  const dispatchedEvents = []
  let nextOverlayReply = null

  const srv = await startDeskServer(t, (baseUrl) => ({
    clientCount: () => 1,
    getOfflineContext: () => offlineSnapshot,
    getDecisionClient: () => fakeDecisionClient,
    isDecisionConfigured: () => true,
    isDecisionModeOff: () => decisionModeOff,
    vpcBroker: broker,
    vpcRegistry: registry,
    rpcTimeoutMs: 1000,
    broadcast(event) {
      dispatchedEvents.push(event)
      setImmediate(() => {
        const reply = nextOverlayReply
          ? nextOverlayReply(event)
          : {
              ok: true,
              result: event.op === 'audit_visual'
                ? {
                    boardId: 'board-alpha',
                    auditedCardIds: ['card-1'],
                    geometryAudit: {
                      ok: true,
                      defectCount: 0,
                      defects: [],
                      elements: [{ id: 'E1', role: 'heading', text: 'LIVE_VISUAL_CONTENT' }],
                    },
                  }
                : { op: event.op, boardId: 'board-alpha', createdId: 'item-1', undoGroupId: 'ugrp-1' },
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

  // (2a) Revision-only header (no X-EGDesk-VPC-Id) MUST fail closed 400 INVALID_VPC_ID on all desk routes (0 owner RPCs!)
  const eventsBeforeRevOnly = dispatchedEvents.length
  for (const [method, pathname, body, hdrs] of [
    ['GET', '/v1/desk/inspect', undefined, { 'X-EGDesk-VPC-Lease-Revision': '1' }],
    ['GET', '/v1/desk/inspect', undefined, { 'X-EGDesk-VPC-Lease-Revision': '' }],
    ['GET', '/v1/desk/inspect', undefined, { 'X-EGDesk-VPC-Id': '   ', 'X-EGDesk-VPC-Lease-Revision': '1' }],
    ['POST', '/v1/desk/visual-audit', { cardId: 'card-1', runDecisionAudit: false }, { 'X-EGDesk-VPC-Lease-Revision': '1' }],
    ['POST', '/v1/desk/annotate', { kind: 'memo', text: 'escalate attempt' }, { 'X-EGDesk-VPC-Lease-Revision': '1' }],
  ]) {
    const res = await srv.request(method, pathname, body, hdrs)
    assert.equal(res.status, 400, `${method} ${pathname} with revision-only header must return 400 (got ${res.status})`)
    assert.equal(res.json?.code, 'INVALID_VPC_ID')
  }
  assert.equal(dispatchedEvents.length, eventsBeforeRevOnly, 'revision-only requests must dispatch 0 owner RPCs')

  // Owner call with neither VPC header retains 100% parity (and does NOT send vpcMode/vpcAllowedBoardIds)
  const ownerMut = await srv.request('POST', '/v1/desk/annotate', { kind: 'memo', text: '오너 메모' })
  assert.equal(ownerMut.status, 200)
  assert.equal('vpcAllowedBoardIds' in dispatchedEvents.at(-1).payload, false)
  assert.equal('vpcMode' in dispatchedEvents.at(-1).payload, false)

  // (2b) POST /v1/desk/visual-audit under VPC: forwards vpcMode & vpcAllowedBoardIds and requires positive live boardId
  // Missing boardId in overlay reply (even with spoofed body.boardId='board-alpha' and empty offline) -> 403 BOARD_NOT_PERMITTED!
  nextOverlayReply = () => ({
    ok: true,
    result: {
      auditedCardIds: ['card-1'],
      geometryAudit: { ok: true, defectCount: 0, defects: [], elements: [{ id: 'E1', role: 'heading', text: 'SHOULD_NOT_LEAK' }] },
    },
  })
  const missingBoardAudit = await srv.request('POST', '/v1/desk/visual-audit', {
    boardId: 'board-alpha',
    cardId: 'card-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(missingBoardAudit.status, 403, 'visual-audit with missing live boardId must fail closed 403')
  assert.equal(missingBoardAudit.json?.code, 'BOARD_NOT_PERMITTED')
  assert.equal(missingBoardAudit.text.includes('SHOULD_NOT_LEAK'), false)
  assert.equal(dispatchedEvents.at(-1).payload.vpcMode, true, 'audit_visual RPC must forward vpcMode: true')
  assert.deepEqual(dispatchedEvents.at(-1).payload.vpcAllowedBoardIds, ['board-alpha'], 'audit_visual RPC must forward vpcAllowedBoardIds')

  // Overlay refuses visual-audit with { ok: false, code: 'BOARD_NOT_PERMITTED' } -> 403 BOARD_NOT_PERMITTED
  nextOverlayReply = () => ({
    ok: false,
    code: 'BOARD_NOT_PERMITTED',
    error: 'Active canvas board is outside VPC lease',
  })
  const overlayDeniedAudit = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(overlayDeniedAudit.status, 403)
  assert.equal(overlayDeniedAudit.json?.code, 'BOARD_NOT_PERMITTED')
  nextOverlayReply = null

  // Valid live boardId='board-alpha' succeeds and records an ALLOW receipt!
  const okVisualAudit = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    runDecisionAudit: false,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(okVisualAudit.status, 200)
  assert.equal(okVisualAudit.json.ok, true)
  assert.equal(okVisualAudit.json.audit.pass, true)

  // (2c) forceDecisionAudit: true is DISALLOWED for VPCs (never overrides owner decisionContext: 'off')
  decisionModeOff = true
  const callsBeforeVpcForce = decisionCalls
  const eventsBeforeVpcForce = dispatchedEvents.length
  const vpcForceAttempt = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    goal: 'Bypass owner off setting',
    forceDecisionAudit: true,
  }, { 'X-EGDesk-VPC-Id': roVpc.vpcId })
  assert.equal(vpcForceAttempt.status, 403, 'VPC must NOT be permitted to set forceDecisionAudit: true')
  assert.equal(vpcForceAttempt.json?.code, 'TOOL_NOT_PERMITTED')
  assert.equal(decisionCalls, callsBeforeVpcForce, 'VPC forceDecisionAudit must spend 0 decision calls')
  assert.equal(dispatchedEvents.length, eventsBeforeVpcForce, 'VPC forceDecisionAudit rejected before surface RPC')

  // The owner's own Agent cannot pass '끔' either: the same word spends 0 decision calls and is never a pass
  const ownerForce = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    goal: 'Owner explicit force audit',
    forceDecisionAudit: true,
  })
  assert.equal(ownerForce.status, 200)
  assert.equal(ownerForce.json.audit.pass, false)
  assert.equal(ownerForce.json.audit.decisionError.code, 'decision_mode_off')
  assert.equal(decisionCalls, callsBeforeVpcForce)
  decisionModeOff = false

  // (2d) Mid-flight lease revocation & expiry DURING Layer B `runTwoLayerVisualAudit` drops result with 403 LEASE_REVOKED_MID_FLIGHT!
  onDecisionDecide = async () => {
    registry.revokeLease(rwVpc.vpcId, { reason: 'revoked_during_layer_b' })
  }
  const midLayerBRevoke = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    goal: 'Mid-flight revoke during Layer B',
    evidenceItems: ['LIVE_VISUAL_CONTENT'],
  }, { 'X-EGDesk-VPC-Id': rwVpc.vpcId, 'X-EGDesk-VPC-Lease-Revision': String(rwVpc.leaseRevision) })
  assert.equal(midLayerBRevoke.status, 403)
  assert.equal(midLayerBRevoke.json?.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(midLayerBRevoke.text.includes('LIVE_VISUAL_CONTENT'), false, 'revoked Layer B result must be dropped')

  // Mid-flight lease EXPIRY during Layer B
  onDecisionDecide = async () => {
    nowMs += 20_000 // passes expLayerBVpc expiresAt (+10_000) while still < roVpc (+60_000)
  }
  const midLayerBExpire = await srv.request('POST', '/v1/desk/visual-audit', {
    cardId: 'card-1',
    goal: 'Mid-flight expiry during Layer B',
    evidenceItems: ['LIVE_VISUAL_CONTENT'],
  }, { 'X-EGDesk-VPC-Id': expLayerBVpc.vpcId, 'X-EGDesk-VPC-Lease-Revision': String(expLayerBVpc.leaseRevision) })
  assert.equal(midLayerBExpire.status, 403)
  assert.equal(midLayerBExpire.json?.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(midLayerBExpire.text.includes('LIVE_VISUAL_CONTENT'), false, 'expired Layer B result must be dropped')
  onDecisionDecide = null

  // (2e) Mutating routes under vpcAuth: forward vpcAllowedBoardIds, handle overlay BOARD_NOT_PERMITTED,
  //      fail closed when boardId cannot be positively verified, and re-verify lease AFTER RPC!
  // Overlay returns BOARD_NOT_PERMITTED (without explicit status) -> backend returns 403!
  nextOverlayReply = () => ({
    ok: false,
    code: 'BOARD_NOT_PERMITTED',
    error: 'Overlay blocked mutation on non-leased board',
  })
  const mutOverlayBlocked = await srv.request('POST', '/v1/desk/arrange', {
    placements: [{ cardId: 'card-1', x: 50, y: 60 }],
  }, { 'X-EGDesk-VPC-Id': mutRevokeVpc.vpcId })
  assert.equal(mutOverlayBlocked.status, 403)
  assert.equal(mutOverlayBlocked.json?.code, 'BOARD_NOT_PERMITTED')
  assert.deepEqual(dispatchedEvents.at(-1).payload.vpcAllowedBoardIds, ['board-alpha'])

  // Empty offline snapshot + overlay omits boardId (even if attacker spoofs body.boardId='board-alpha') -> 403 BOARD_NOT_PERMITTED!
  offlineSnapshot = {}
  nextOverlayReply = () => ({
    ok: true,
    result: { op: 'annotate', createdId: 'unverified-1' },
  })
  const mutUnverifiedBoard = await srv.request('POST', '/v1/desk/annotate', {
    boardId: 'board-alpha',
    kind: 'memo',
    text: 'unverified board memo',
  }, { 'X-EGDesk-VPC-Id': mutRevokeVpc.vpcId })
  assert.equal(mutUnverifiedBoard.status, 403, 'mutation with neither live nor offline boardId must fail closed 403')
  assert.equal(mutUnverifiedBoard.json?.code, 'BOARD_NOT_PERMITTED')
  assert.equal(mutUnverifiedBoard.text.includes('unverified-1'), false)

  // Live overlay positively returns boardId: 'board-alpha' -> 200 OK!
  nextOverlayReply = null
  const mutPositiveOk = await srv.request('POST', '/v1/desk/annotate', {
    kind: 'memo',
    text: '양성 보드 확인 메모',
  }, { 'X-EGDesk-VPC-Id': mutRevokeVpc.vpcId })
  assert.equal(mutPositiveOk.status, 200)
  assert.equal(mutPositiveOk.json.ok, true)

  // Mid-flight lease revocation DURING mutating RPC -> 403 LEASE_REVOKED_MID_FLIGHT and drops result!
  nextOverlayReply = () => {
    registry.revokeLease(mutRevokeVpc.vpcId, { reason: 'revoked_during_mutation' })
    return {
      ok: true,
      result: { op: 'annotate', boardId: 'board-alpha', createdId: 'SHOULD_DROP_MUT' },
    }
  }
  const mutMidFlightRevoke = await srv.request('POST', '/v1/desk/annotate', {
    kind: 'memo',
    text: '회수 경합 메모',
  }, { 'X-EGDesk-VPC-Id': mutRevokeVpc.vpcId, 'X-EGDesk-VPC-Lease-Revision': String(mutRevokeVpc.leaseRevision) })
  assert.equal(mutMidFlightRevoke.status, 403)
  assert.equal(mutMidFlightRevoke.json?.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(mutMidFlightRevoke.text.includes('SHOULD_DROP_MUT'), false)
  nextOverlayReply = null

  // (2f) Verify broker audit receipts recorded BOTH allow & deny outcomes into audit-receipts.jsonl!
  const roReceipts = broker.getAuditReceipts({ vpcId: roVpc.vpcId, limit: 100 })
  assert.ok(roReceipts.some(r => r.tool === 'desk_audit_visual' && r.ok === true && r.code === 'OK' && r.boardId === 'board-alpha'))
  assert.ok(roReceipts.some(r => r.tool === 'desk_audit_visual' && r.ok === false && r.code === 'BOARD_NOT_PERMITTED'))
  assert.ok(roReceipts.some(r => r.tool === 'desk_audit_visual' && r.ok === false && r.code === 'TOOL_NOT_PERMITTED'))

  const rwReceipts = broker.getAuditReceipts({ vpcId: rwVpc.vpcId, limit: 100 })
  assert.ok(rwReceipts.some(r => r.tool === 'desk_audit_visual' && r.ok === false && r.code === 'LEASE_REVOKED_MID_FLIGHT'))

  const mutReceipts = broker.getAuditReceipts({ vpcId: mutRevokeVpc.vpcId, limit: 100 })
  assert.ok(mutReceipts.some(r => r.tool === 'desk_arrange' && r.ok === false && r.code === 'BOARD_NOT_PERMITTED'))
  assert.ok(mutReceipts.some(r => r.tool === 'desk_annotate' && r.ok === true && r.code === 'OK' && r.boardId === 'board-alpha'))
  assert.ok(mutReceipts.some(r => r.tool === 'desk_annotate' && r.ok === false && r.code === 'LEASE_REVOKED_MID_FLIGHT'))

  // Verify persisted JSONL on disk matches
  const persisted = fs.readFileSync(broker.receiptsPath, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.ok(persisted.some(r => r.vpcId === roVpc.vpcId && r.tool === 'desk_audit_visual' && r.ok === true))
  assert.ok(persisted.some(r => r.vpcId === mutRevokeVpc.vpcId && r.tool === 'desk_annotate' && r.code === 'LEASE_REVOKED_MID_FLIGHT'))
})

// ============================================================================
// 3. #W52-4 & #W52-7: `egdesk-vpc-http.mjs` Chat TOCTOU, Expired readOnly,
//                     and Latest-N History Pagination
// ============================================================================

test('#W52-4 & #W52-7: VPC HTTP closes chat append TOCTOU after readBody, sets readOnly: true for expired leases, and returns latest N messages in ascending order', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w52-vpc-http-')
  const dataDir = path.join(root, 'data')
  let nowMs = 1_760_000_000_000
  const registry = openVpcSessionRegistry({ dataDir, clock: () => nowMs })
  const broker = createOwnerResourceBroker({ registry, clock: () => nowMs })

  const purgeRaceVpc = registry.createSession({
    vpcId: 'vpc:w52-purge-race',
    label: 'Purge Race VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:pr',
  })
  const revokeRaceVpc = registry.createSession({
    vpcId: 'vpc:w52-revoke-race',
    label: 'Revoke Race VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:rr',
  })
  const archiveRaceVpc = registry.createSession({
    vpcId: 'vpc:w52-archive-race',
    label: 'Archive Race VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:ar',
  })
  const expiryVpc = registry.createSession({
    vpcId: 'vpc:w52-expiry-ro',
    label: 'Expiry RO VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:exp',
    lease: { expiresAt: nowMs + 30_000 },
  })
  const pagingVpc = registry.createSession({
    vpcId: 'vpc:w52-paging',
    label: 'History Paging VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:pg',
  })
  const eventsOnlyVpc = registry.createSession({
    vpcId: 'vpc:w52-events-paging',
    label: 'Events Paging VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:evpg',
  })

  let onReadBody = null
  const srv = await startVpcServer(t, {
    registry,
    broker,
    dataDir,
    readBody: async (req, opts) => {
      const parsed = await readJsonBody(req, opts)
      if (typeof onReadBody === 'function') {
        await onReadBody(req, parsed)
      }
      return parsed
    },
  })

  // 3a. TOCTOU write-after-purge: purge occurs WHILE readBody is awaiting -> MUST fail 403 and NOT recreate sqlite!
  const seedBeforePurge = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(purgeRaceVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-race-1', role: 'user', text: '초기 메시지' },
  )
  assert.equal(seedBeforePurge.status, 201)
  const purgedDbPath = registry.resolveTranscriptPath(purgeRaceVpc.vpcId)
  assert.equal(fs.existsSync(purgedDbPath), true)

  onReadBody = async () => {
    registry.purgeTranscripts(purgeRaceVpc.vpcId, { reason: 'concurrent_purge_during_readBody' })
  }
  const raceAfterPurge = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(purgeRaceVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-race-1', role: 'user', text: '퍼지 후 경합 쓰기' },
  )
  onReadBody = null
  assert.equal(raceAfterPurge.status, 403, 'write racing with purge during readBody must fail closed 403')
  assert.equal(raceAfterPurge.json?.code, 'VPC_SESSION_NOT_ACTIVE')
  assert.equal(fs.existsSync(purgedDbPath), false, 'purged VPC sqlite file MUST NOT be resurrected after TOCTOU purge')

  // TOCTOU write-after-revoke
  onReadBody = async () => {
    registry.revokeLease(revokeRaceVpc.vpcId, { reason: 'concurrent_revoke_during_readBody' })
  }
  const raceAfterRevoke = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(revokeRaceVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-race-2', role: 'user', text: '회수 후 경합 쓰기' },
  )
  onReadBody = null
  assert.equal(raceAfterRevoke.status, 403)
  assert.equal(raceAfterRevoke.json?.code, 'VPC_SESSION_NOT_ACTIVE')
  assert.equal(fs.existsSync(registry.resolveTranscriptPath(revokeRaceVpc.vpcId)), false)

  // TOCTOU write-after-archive
  onReadBody = async () => {
    registry.archiveSession(archiveRaceVpc.vpcId, { reason: 'concurrent_archive_during_readBody' })
  }
  const raceAfterArchive = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(archiveRaceVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-race-3', role: 'user', text: '보관 후 경합 쓰기' },
  )
  onReadBody = null
  assert.equal(raceAfterArchive.status, 403)
  assert.equal(raceAfterArchive.json?.code, 'VPC_SESSION_READ_ONLY')
  assert.equal(fs.existsSync(registry.resolveTranscriptPath(archiveRaceVpc.vpcId)), false)

  // 3b. Expired lease returns `readOnly: true` on GET /threads/:threadId/history
  const expMsg = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(expiryVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-exp-1', role: 'user', text: '만료 전 메시지' },
  )
  assert.equal(expMsg.status, 201)
  const histBeforeExp = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(expiryVpc.vpcId)}/threads/thr-exp-1/history`,
  )
  assert.equal(histBeforeExp.status, 200)
  assert.equal(histBeforeExp.json.readOnly, false)

  nowMs += 60_000 // lease expired!
  const histAfterExp = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(expiryVpc.vpcId)}/threads/thr-exp-1/history`,
  )
  assert.equal(histAfterExp.status, 200)
  assert.equal(histAfterExp.json.readOnly, true, 'expired-lease VPC history MUST return readOnly: true')

  // 3c. #W52-7 Latest-N pagination for `messages` table (125 messages -> default limit 100 returns #26..#125 in ASC order!)
  for (let i = 1; i <= 125; i += 1) {
    const res = await srv.request(
      'POST',
      `/v1/vpc/sessions/${encodeURIComponent(pagingVpc.vpcId)}/chat/messages`,
      { threadId: 'thr-long', role: i % 2 === 1 ? 'user' : 'assistant', text: `turn-${i}` },
    )
    assert.equal(res.status, 201)
  }
  const histDefault = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(pagingVpc.vpcId)}/threads/thr-long/history`,
  )
  assert.equal(histDefault.status, 200)
  assert.equal(histDefault.json.messages.length, 100)
  assert.equal(histDefault.json.messages[0].text, 'turn-26', 'oldest visible message must be #26 (not #1)')
  assert.equal(histDefault.json.messages[99].text, 'turn-125', 'latest message #125 must be visible at tail')
  for (let i = 1; i < histDefault.json.messages.length; i += 1) {
    assert.ok(histDefault.json.messages[i].seq > histDefault.json.messages[i - 1].seq, 'returned messages must be strictly ascending')
  }

  const histTop15 = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(pagingVpc.vpcId)}/threads/thr-long/history?limit=15`,
  )
  assert.equal(histTop15.status, 200)
  assert.equal(histTop15.json.messages.length, 15)
  assert.equal(histTop15.json.messages[0].text, 'turn-111')
  assert.equal(histTop15.json.messages[14].text, 'turn-125')

  // Events-only fallback table with 125 events -> default limit 100 returns #26..#125 in ASC order!
  const evDbPath = registry.resolveTranscriptPath(eventsOnlyVpc.vpcId)
  const evDb = new DatabaseSync(evDbPath)
  try {
    evDb.exec(`
      CREATE TABLE threads (
        local_conversation_id TEXT PRIMARY KEY,
        client_thread_id TEXT NOT NULL UNIQUE,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_seq INTEGER NOT NULL
      );
      CREATE TABLE events (
        local_conversation_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        event TEXT NOT NULL,
        local_message_id TEXT,
        message_json TEXT,
        details_json TEXT
      );
    `)
    evDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)')
      .run('lconv-ev-1', 'thr-ev-long', 'Events Long Thread', 1000, 2000, 125)
    const insertEv = evDb.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)')
    for (let i = 1; i <= 125; i += 1) {
      insertEv.run(
        'lconv-ev-1',
        i,
        1000 + i * 10,
        i % 2 === 1 ? 'message.accepted' : 'message.completed',
        `ev-msg-${i}`,
        JSON.stringify({ role: i % 2 === 1 ? 'user' : 'assistant', text: `ev-turn-${i}` }),
        null,
      )
    }
  } finally {
    evDb.close()
  }
  fs.chmodSync(evDbPath, 0o600)

  const evHistDefault = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(eventsOnlyVpc.vpcId)}/threads/thr-ev-long/history`,
  )
  assert.equal(evHistDefault.status, 200)
  assert.equal(evHistDefault.json.messages.length, 100)
  assert.equal(evHistDefault.json.messages[0].text, 'ev-turn-26')
  assert.equal(evHistDefault.json.messages[99].text, 'ev-turn-125')

  const evHistLimit10 = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(eventsOnlyVpc.vpcId)}/threads/thr-ev-long/history?limit=10`,
  )
  assert.equal(evHistLimit10.status, 200)
  assert.equal(evHistLimit10.json.messages.length, 10)
  assert.equal(evHistLimit10.json.messages[0].text, 'ev-turn-116')
  assert.equal(evHistLimit10.json.messages[9].text, 'ev-turn-125')
})

// ============================================================================
// 4. #W52-5: `EGDeskTextSanitizer.sys.mjs` Smuggling, Quoted Cookies, JSON KVs,
//            and `maskExtendedSecrets` in `sanitizeChatDropText`
// ============================================================================

test('#W52-5: EGDeskTextSanitizer defeats C1/BiDi/zero-width/lone-surrogate smuggling before redaction, redacts quoted/JSON cookies & JSON KV secrets, and invokes maskExtendedSecrets in sanitizeChatDropText', () => {
  const fakeSk = makeSyntheticSk('W52Smug')
  const fakeAiza = makeSyntheticAiza('W52Smug')
  const fakeYa29 = makeSyntheticYa29('W52Smug')
  const fakeRef = makeSyntheticRefresh('W52Smug')
  const fakeRk = makeSyntheticRk('W52Smug')

  // 4a. Smuggling via C1 (\u0085, \u009B), BiDi (\u202E, \u2066, \u200E, \u061C), zero-width (\u200B, \u200C, \u200D, \uFEFF), and lone surrogates (\uD800, \uDC00)
  const smuggleChars = ['\u0085', '\u009B', '\u061C', '\u200B', '\u200C', '\u200D', '\u200E', '\u200F', '\u202E', '\u2066', '\uFEFF', '\uD800', '\uDC00']
  for (const ch of smuggleChars) {
    const skSmug = `${fakeSk.slice(0, 4)}${ch}${fakeSk.slice(4)}`
    const aizaSmug = `${fakeAiza.slice(0, 3)}${ch}${fakeAiza.slice(3)}`
    const bearerSmug = `Bearer${ch}mySuperSecretToken12345`
    const ya29Smug = `${fakeYa29.slice(0, 5)}${ch}${fakeYa29.slice(5)}`
    const koSmug = `비밀${ch}번호: KoSmuggledSecret99`
    const pathSmug = `/Users/${ch}alice/private/tax.pdf`

    const r1 = TextSanitizer.redactSensitiveText(`${skSmug} ${aizaSmug} ${bearerSmug}`)
    assert.equal(r1.includes('W52Smug'), false, `redactSensitiveText leaked smuggled secret for U+${ch.codePointAt(0).toString(16)}`)
    assert.equal(r1.includes('mySuperSecretToken12345'), false, `redactSensitiveText leaked smuggled Bearer for U+${ch.codePointAt(0).toString(16)}`)
    assert.equal(r1.isWellFormed(), true)

    const dropOut = TextSanitizer.sanitizeChatDropText(`${skSmug} ${ya29Smug} ${koSmug}`, 300)
    assert.equal(dropOut.includes('W52Smug'), false, `sanitizeChatDropText leaked smuggled secret for U+${ch.codePointAt(0).toString(16)}`)
    assert.equal(dropOut.includes('KoSmuggledSecret99'), false, `sanitizeChatDropText leaked smuggled Korean secret for U+${ch.codePointAt(0).toString(16)}`)
    assert.equal(dropOut.isWellFormed(), true)

    const pathOut = TextSanitizer.redactLocalPathsInSnippet(pathSmug)
    assert.equal(pathOut.includes('alice'), false, `redactLocalPathsInSnippet leaked smuggled path for U+${ch.codePointAt(0).toString(16)}`)
  }

  // Valid emoji surrogate pair preserved!
  assert.equal(TextSanitizer.sanitizeChatDropText('배포 완료 🚀'), '배포 완료 🚀')
  assert.equal(TextSanitizer.redactSensitiveText('상태 🚀 정상'), '상태 🚀 정상')

  // 4b. Quoted & JSON-serialized Cookie / Set-Cookie redaction
  const cookieCases = [
    ['Cookie: "sid=quoted_cookie_secret_1; theme=dark"', 'quoted_cookie_secret_1'],
    ["Set-Cookie: 'sid=single_cookie_secret_2; HttpOnly'", 'single_cookie_secret_2'],
    [JSON.stringify({ Cookie: 'sid=json_cookie_secret_3', safeField: 'keepMe' }), 'json_cookie_secret_3'],
    [JSON.stringify({ 'Set-Cookie': 'sid=json_setcookie_secret_4; Path=/', safeField: 'keepMe' }), 'json_setcookie_secret_4'],
    ['curl -H "Cookie: sid=curl_cookie_secret_5" https://example.com/ok', 'curl_cookie_secret_5'],
  ]
  for (const [sample, secret] of cookieCases) {
    const ext = TextSanitizer.maskExtendedSecrets(sample, '[REDACTED]')
    assert.equal(ext.includes(secret), false, `maskExtendedSecrets leaked cookie in: ${sample}`)
    const drop = TextSanitizer.sanitizeChatDropText(sample, 300)
    assert.equal(drop.includes(secret), false, `sanitizeChatDropText leaked cookie in: ${sample}`)
    const ctx = TextSanitizer.sanitizeCanvasContext({
      board: { id: 'b-ck', title: sample },
      cards: [{ cardId: 'c-ck', kind: 'browser', title: sample }],
    })
    assert.equal(JSON.stringify(ctx).includes(secret), false, `sanitizeCanvasContext leaked cookie in: ${sample}`)
  }
  assert.ok(
    TextSanitizer.maskExtendedSecrets(JSON.stringify({ 'Set-Cookie': 'sid=secret', safeField: 'keepMe' })).includes('keepMe'),
    'JSON cookie redaction must not clobber sibling safe JSON fields',
  )
  assert.ok(
    TextSanitizer.maskExtendedSecrets('curl -H "Cookie: sid=secret" https://example.com/ok').includes('https://example.com/ok'),
    'curl -H cookie redaction must preserve trailing URL',
  )

  // 4c. JSON-serialized quoted KV secrets (both default & strictBareKeyValues)
  const jsonSecrets = JSON.stringify({
    api_key: 'json_api_secret_111',
    access_token: 'json_access_secret_222',
    password: 'json_pw_secret_333',
    token: 'json_bare_secret_444',
    safe: 'visible_value',
  })
  const defaultKv = TextSanitizer.redactSensitiveText(jsonSecrets)
  for (const sec of ['json_api_secret_111', 'json_access_secret_222', 'json_pw_secret_333', 'json_bare_secret_444']) {
    assert.equal(defaultKv.includes(sec), false, `default redactSensitiveText leaked JSON KV secret ${sec}`)
  }
  assert.ok(defaultKv.includes('visible_value'))

  const strictKv = TextSanitizer.redactSensitiveText(
    JSON.stringify({ api_key: 'short_pw', token: 'supersecret_99', key: 'latency', count: 4096 }),
    { strictBareKeyValues: true },
  )
  assert.equal(strictKv.includes('short_pw'), false, 'strictBareKeyValues must redact explicit JSON "api_key"')
  assert.equal(strictKv.includes('supersecret_99'), false, 'strictBareKeyValues must redact high-entropy JSON "token"')
  assert.ok(strictKv.includes('"key": "latency"') || strictKv.includes('"key":"latency"'), 'benign prose JSON "key":"latency" preserved')

  // 4d. `sanitizeChatDropText` invokes `maskExtendedSecrets` (ya29, 1//0, rk-, Korean NFC/NFD, while preserving Gate 120!)
  const nfdPw = '비밀번호'.normalize('NFD')
  const dropExtended = TextSanitizer.sanitizeChatDropText(
    `OAuth ${fakeYa29} Ref ${fakeRef} RK ${fakeRk} 비밀번호: KoDropPass1 ${nfdPw}: KoDropNfd2 API 키=KoApiDrop3 13,579토큰: PG 10만토큰: 완료`,
    400,
  )
  for (const leaked of [fakeYa29, fakeRef, fakeRk, 'KoDropPass1', 'KoDropNfd2', 'KoApiDrop3']) {
    assert.equal(dropExtended.includes(leaked), false, `sanitizeChatDropText leaked extended secret: ${leaked}`)
  }
  assert.ok(dropExtended.includes('13,579토큰: PG'), 'Gate 120 numeric token label preserved in sanitizeChatDropText')
  assert.ok(dropExtended.includes('10만토큰: 완료'), 'Gate 120 만토큰 label preserved in sanitizeChatDropText')

  // 4e. O(N) ReDoS safety check on updated quoted cookie & KV regexes
  for (const [label, fn] of [
    ['unclosed JSON cookie 40KB', () => TextSanitizer.maskExtendedSecrets(`"Set-Cookie": "${'a'.repeat(40000)}`)],
    ['unclosed JSON api_key 40KB', () => TextSanitizer.redactSensitiveText(`"api_key": "${'a'.repeat(40000)}`)],
    ['quoted key spaces 40KB', () => TextSanitizer.redactSensitiveText(`"password"${' '.repeat(40000)}!`)],
  ]) {
    const t0 = performance.now()
    fn()
    const elapsed = performance.now() - t0
    assert.ok(elapsed < 100, `${label} took ${elapsed.toFixed(1)}ms (expected < 100ms)`)
  }
})
