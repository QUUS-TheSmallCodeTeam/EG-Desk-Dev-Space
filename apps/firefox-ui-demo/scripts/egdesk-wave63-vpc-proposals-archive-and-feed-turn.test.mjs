/**
 * egdesk-wave63-vpc-proposals-archive-and-feed-turn.test.mjs
 *
 * Wave 63 Lane 63A — Comprehensive Verification Suite:
 *   1. Active/archived/revoked unpurged VPC without SQLite DB is NOT falsely marked 'purged'
 *      in `resolveVpcOntologySource` (`hasTranscriptDb: false, notice: null`).
 *   2. Ontology bridge correctness: consistent `aboutConceptId` trimming, `err.httpStatus`
 *      preservation (`409` MEMORY_PROHIBITED / ONTOLOGY_CHANGE_REFUSED, `404` missing concept),
 *      and MemBrain-aligned `isHumanAuthoredFactNode` (`fact_note` with `provenance.auto === false`).
 *   3. Broker denial receipts populate sanitized `targetLabel` & `boardId` without leaking
 *      outside/secret filenames or host paths.
 *   4. Broker audit receipts on ALL ontology proposal/review attempts + persistent symlink-safe
 *      (`O_NOFOLLOW`, `0600`/`0700`, atomic rename, FIFO pruning) Proposal Review Queue
 *      (`GET /v1/vpc/proposals`, `POST /v1/vpc/sessions/:id/ontology/propose` with `reviewMode: 'queue'`,
 *      `POST /v1/vpc/sessions/:id/ontology/proposals`, `POST /v1/vpc/proposals/:id/approve`,
 *      `POST /v1/vpc/proposals/:id/reject`, cold reload, 409 double-decide, purged-session block).
 *   5. 130-thread archive pagination (`?q=`, `?offset=`, `?limit=`, `total`, `matchedTotal`, `hasMore`,
 *      accurate deduplicated `messageCount` + `lastSeq`), history (`?beforeSeq=`, `?q=`, `total`,
 *      `hasMore`, `leaseExpired`), and enhanced receipts (`?order=desc`, `?ok=`, `?tool=`, `summary`).
 *   6. Live broker-fed VPC Q&A turn (`POST /v1/vpc/sessions/:id/chat/feed-turn`) with real PII
 *      redaction, grounded Korean receipt citation, 403 denials without fake success, active-only
 *      enforcement, and 0-byte touch on Owner chat SQLite DB.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs'
import {
  createLocalLoopbackBrokerTransport,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs'
import {
  openVpcOntologyProposalStore,
  proposeOntologyFactFromVpc,
  resolveVpcOntologySource,
} from '../helper/egdesk-vpc-ontology-bridge.mjs'
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { openChatStore } from '../helper/egdesk-chat-store.mjs'
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const BUNDLED_ONTOLOGY_GRAPH = JSON.parse(
  fs.readFileSync(path.join(APP_DIR, 'overlay', 'resources', 'ontology', 'graph.json'), 'utf8'),
)

function makePrivateTmpDir(t, prefix = 'egdesk-w63a-') {
  const baseRoot = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir()
  const raw = fs.mkdtempSync(path.join(baseRoot, prefix))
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

function makeSeededOntologyStore(t, root) {
  const dbPath = path.join(root, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(BUNDLED_ONTOLOGY_GRAPH, { replace: true })
  t.after(() => {
    try { store.close() } catch {}
  })
  return store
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
    Promise.resolve(handler(req, res, url)).then((handled) => {
      if (!handled && !res.headersSent) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Not found' })
      }
    }).catch((err) => {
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
    await new Promise((resolve) => server.close(resolve))
  })
  async function request(method, pathname, body = undefined, extraHeaders = {}) {
    const headers = {
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    }
    const rawBody = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      ...(rawBody !== undefined ? { body: rawBody } : {}),
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { status: res.status, ok: res.ok, text, json }
  }
  return { server, port, baseUrl, request }
}

// ============================================================================
// 1. Active/Archived/Revoked Unpurged VPC Without SQLite DB Not Marked Purged
// ============================================================================

test('W63A-1: resolveVpcOntologySource preserves true status & hasTranscriptDb:false for unpurged VPC without SQLite DB and emits purged notice only when purged/missing', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w63a-src-')
  const dataDir = path.join(root, 'data')
  const registry = openVpcSessionRegistry({ dataDir })

  // Headless/MCP active VPC with NO vpc-<slug>.sqlite file created yet
  const headlessVpc = registry.createSession({
    vpcId: 'vpc:w63-headless-01',
    label: 'Headless MCP VPC',
    agentProfileId: 'mcp-agent',
    computeAccount: 'acct:mcp',
    lease: { allowTools: ['ontology_propose'] },
  })
  assert.equal(fs.existsSync(headlessVpc.transcriptStorePath), false)

  const liveNoDb = resolveVpcOntologySource({
    registry,
    originHost: headlessVpc.vpcId,
    transcriptRef: { source: 'mcp' },
  })
  assert.equal(liveNoDb.available, true)
  assert.equal(liveNoDb.hostKind, 'vpc')
  assert.equal(liveNoDb.vpcId, headlessVpc.vpcId)
  assert.equal(liveNoDb.status, 'active', 'unpurged active VPC without sqlite DB must NOT be marked purged')
  assert.equal(liveNoDb.hasTranscriptDb, false)
  assert.equal(liveNoDb.notice, null)
  assert.equal(liveNoDb.archived, false)
  assert.equal(liveNoDb.transcriptStorePath, null)

  // Verify via HTTP source-resolve & GET /source too
  const srv = await startVpcServer(t, { registry, dataDir })
  const httpPost = await srv.request('POST', '/v1/vpc/source-resolve', {
    provenance: { originHost: headlessVpc.vpcId, transcriptRef: { source: 'mcp' } },
  })
  assert.equal(httpPost.status, 200)
  assert.equal(httpPost.json.source.status, 'active')
  assert.equal(httpPost.json.source.hasTranscriptDb, false)
  assert.equal(httpPost.json.source.notice, null)
  assert.equal(httpPost.text.includes(root), false)

  const httpGet = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(headlessVpc.vpcId)}/source`)
  assert.equal(httpGet.status, 200)
  assert.equal(httpGet.json.source.status, 'active')
  assert.equal(httpGet.json.source.hasTranscriptDb, false)
  assert.equal(httpGet.json.source.notice, null)

  // Archived VPC without sqlite DB -> status: 'archived', hasTranscriptDb: false, notice: null
  registry.archiveSession(headlessVpc.vpcId, { reason: 'done_mcp' })
  const archivedNoDb = resolveVpcOntologySource({ registry, originHost: headlessVpc.vpcId })
  assert.equal(archivedNoDb.available, true)
  assert.equal(archivedNoDb.status, 'archived')
  assert.equal(archivedNoDb.archived, true)
  assert.equal(archivedNoDb.hasTranscriptDb, false)
  assert.equal(archivedNoDb.notice, null)

  // Stub registry with explicit status: 'revoked' and no DB -> status: 'revoked', notice: null
  const revokedStubSrc = resolveVpcOntologySource({
    registry: {
      getSession: () => ({
        vpcId: 'vpc:w63-revoked-stub',
        status: 'revoked',
        transcriptsPurgedAt: null,
        transcriptStorePath: path.join(root, 'nonexistent-revoked.sqlite'),
      }),
    },
    originHost: 'vpc:w63-revoked-stub',
  })
  assert.equal(revokedStubSrc.available, true)
  assert.equal(revokedStubSrc.status, 'revoked')
  assert.equal(revokedStubSrc.hasTranscriptDb, false)
  assert.equal(revokedStubSrc.notice, null)

  // Materializing the sqlite file flips hasTranscriptDb -> true
  fs.writeFileSync(headlessVpc.transcriptStorePath, 'sqlite-bytes', { mode: 0o600 })
  const archivedWithDb = resolveVpcOntologySource({ registry, originHost: headlessVpc.vpcId })
  assert.equal(archivedWithDb.available, true)
  assert.equal(archivedWithDb.status, 'archived')
  assert.equal(archivedWithDb.hasTranscriptDb, true)
  assert.equal(archivedWithDb.notice, null)
  assert.equal(archivedWithDb.transcriptStorePath, headlessVpc.transcriptStorePath)

  // Explicit purge -> NOW reports status: 'purged' and VPC_PURGED_SOURCE_NOTICE
  registry.purgeTranscripts(headlessVpc.vpcId, { reason: 'owner_cleanup' })
  const purgedSrc = resolveVpcOntologySource({ registry, originHost: headlessVpc.vpcId })
  assert.equal(purgedSrc.available, false)
  assert.equal(purgedSrc.status, 'purged')
  assert.equal(purgedSrc.hasTranscriptDb, false)
  assert.equal(purgedSrc.notice, VPC_PURGED_SOURCE_NOTICE)
  assert.equal(typeof purgedSrc.purgedAt, 'number')

  // Missing session in registry -> status: 'purged' + VPC_PURGED_SOURCE_NOTICE
  const missingSrc = resolveVpcOntologySource({ registry, originHost: 'vpc:w63-missing-99' })
  assert.equal(missingSrc.available, false)
  assert.equal(missingSrc.status, 'purged')
  assert.equal(missingSrc.notice, VPC_PURGED_SOURCE_NOTICE)
})

// ============================================================================
// 2. Ontology Bridge: aboutConceptId Trim, err.httpStatus, MemBrain auto:false
// ============================================================================

test('W63A-2: ontology bridge trims aboutConceptId, preserves 404/409 err.httpStatus over HTTP, and protects MemBrain auto:false person-confirmed fact_notes', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w63a-onto-')
  const dataDir = path.join(root, 'data')
  const registry = openVpcSessionRegistry({ dataDir })
  const ontologyStore = makeSeededOntologyStore(t, root)
  const broker = createOwnerResourceBroker({ registry })

  const vpc = registry.createSession({
    vpcId: 'vpc:w63-onto-01',
    label: 'Ontology Correctness VPC',
    agentProfileId: 'analyst-w63',
    computeAccount: 'acct:w63',
    lease: { allowTools: ['ontology_propose'] },
  })

  // Seed Concept A (open) and Concept B (with a MemBrain person-confirmed fact_note: provenance.auto === false)
  const createdOpen = ontologyStore.applyFactNote({
    newConcept: { label: 'W63 개방 개념', body: '가상 PC 검증용 개방 개념' },
    label: '초기 메모',
    text: '자동 생성된 초안 메모',
    provenance: { confirmationId: 'auto-seed-1', auto: true },
  })
  const openConceptId = createdOpen.aboutConceptId

  const createdHuman = ontologyStore.applyFactNote({
    newConcept: { label: 'W63 사람확정 개념', body: '사람이 MemBrain으로 직접 확정한 개념' },
    label: '사람 확정 규칙',
    text: '매주 금요일 18시 배포 동결',
    provenance: { confirmationId: 'membrain-human-confirm-1', auto: false },
  })
  const humanConceptId = createdHuman.aboutConceptId
  const humanFactId = createdHuman.nodeId

  // 2a. Leading/trailing whitespace around aboutConceptId trims cleanly for applyFactNote
  const trimmedRes = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: `  ${openConceptId}  `,
      label: '공백 트리밍 검증',
      text: '공백 포함 aboutConceptId가 정상 반영됨',
    },
  })
  assert.equal(trimmedRes.ok, true, `expected trimmed aboutConceptId to succeed: ${trimmedRes.error}`)
  assert.equal(trimmedRes.aboutConceptId, openConceptId)
  assert.equal(trimmedRes.candidateOnly, false, 'auto:true fact must not falsely trigger human candidateOnly')

  // 2b. MemBrain auto:false fact_note is treated as human-authored (even with padded aboutConceptId!)
  const overwriteHumanAutoFalse = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: `  ${humanConceptId} `,
      label: '규칙 덮어쓰기 시도',
      text: '배포 동결 해제',
      overwrite: true,
    },
  })
  assert.equal(overwriteHumanAutoFalse.ok, false)
  assert.equal(overwriteHumanAutoFalse.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')
  assert.equal(overwriteHumanAutoFalse.httpStatus, 409)
  assert.deepEqual(overwriteHumanAutoFalse.protectedFactIds, [humanFactId])

  // Non-overwriting observation on Concept B is linked as candidateOnly without touching the human fact
  const linkedCandidate = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: ` ${humanConceptId} `,
      label: '후보 관측',
      text: '긴급 패치 예외 조항 초안 존재',
    },
  })
  assert.equal(linkedCandidate.ok, true)
  assert.equal(linkedCandidate.candidateOnly, true)
  assert.equal(linkedCandidate.recordKind, 'vpc_candidate_observation')
  assert.deepEqual(linkedCandidate.linkedHumanFactIds, [humanFactId])

  // 2c. Missing concept returns err.httpStatus: 404 (not flattened to 400!)
  const srv = await startVpcServer(t, {
    registry,
    broker,
    dataDir,
    getOntologyStore: () => ontologyStore,
  })
  const missingConceptDirect = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: 'concept-nonexistent-w63',
      label: '없는 개념',
      text: '존재하지 않는 개념 테스트',
    },
  })
  assert.equal(missingConceptDirect.ok, false)
  assert.equal(missingConceptDirect.code, 'ONTOLOGY_CHANGE_REFUSED')
  assert.equal(missingConceptDirect.httpStatus, 404)

  const missingConceptHttp = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/ontology/propose`,
    {
      leaseRevision: vpc.leaseRevision,
      fact: {
        aboutConceptId: '  concept-nonexistent-w63  ',
        label: '없는 개념 HTTP',
        text: 'HTTP 404 보존 검증',
      },
    },
  )
  assert.equal(missingConceptHttp.status, 404, 'missing concept MUST return HTTP 404, not 400')
  assert.equal(missingConceptHttp.json.code, 'ONTOLOGY_CHANGE_REFUSED')

  // 2d. Prohibited fact triggers MEMORY_PROHIBITED with HTTP 409 (not flattened to 400!)
  const forbiddenText = '절대 기억 금지 민감 문구 W63'
  const toForbid = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: openConceptId,
      label: '금지 대상',
      text: forbiddenText,
    },
  })
  assert.equal(toForbid.ok, true)
  ontologyStore.applyMemoryForbid({
    factId: toForbid.nodeId,
    scope: { agentProfileId: vpc.agentProfileId },
  })

  const prohibitedHttp = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/ontology/propose`,
    {
      leaseRevision: vpc.leaseRevision,
      fact: {
        aboutConceptId: openConceptId,
        label: '재기록 시도',
        text: forbiddenText,
      },
    },
  )
  assert.equal(prohibitedHttp.status, 409, 'MEMORY_PROHIBITED MUST return HTTP 409, not 400')
  assert.equal(prohibitedHttp.json.code, 'MEMORY_PROHIBITED')
})

// ============================================================================
// 3. Broker Denial Receipts Populate Sanitized targetLabel & boardId
// ============================================================================

test('W63A-3: broker denial receipts populate sanitized targetLabel & boardId without leaking outside/secret paths', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w63a-broker-')
  const dataDir = path.join(root, 'data')
  const leasedDir = path.join(root, 'leased')
  const subFolder = path.join(leasedDir, 'sub-folder')
  fs.mkdirSync(subFolder, { recursive: true, mode: 0o700 })

  const insideFile = path.join(leasedDir, 'q4-spec.md')
  fs.writeFileSync(insideFile, 'Leased spec document', { mode: 0o600 })
  const sensitiveEnv = path.join(leasedDir, '.env')
  fs.writeFileSync(sensitiveEnv, 'API_KEY=secret', { mode: 0o600 })
  const outsideSecretFile = path.join(root, 'secret-outside-w63.txt')
  fs.writeFileSync(outsideSecretFile, 'OUTSIDE TOP SECRET', { mode: 0o600 })
  const escapeLink = path.join(leasedDir, 'link-escape.txt')
  fs.symlinkSync(outsideSecretFile, escapeLink)

  const registry = openVpcSessionRegistry({ dataDir })
  const vpc = registry.createSession({
    vpcId: 'vpc:w63-deny-rcpt',
    label: 'Deny Receipt VPC',
    agentProfileId: 'qa-worker',
    computeAccount: 'acct:qa',
    lease: {
      allowTools: ['file_read', 'file_list', 'board_read', 'desk_inspect'],
      allowPaths: [leasedDir],
      allowBoardIds: ['board-alpha'],
    },
  })

  let revokeMidFlight = false
  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: async ({ vpcId }) => {
      if (revokeMidFlight) registry.revokeLease(vpcId, { reason: 'mid_flight_w63' })
      return { boardId: 'board-alpha', cards: [{ id: 'c1', boardId: 'board-alpha', title: 'Alpha' }] }
    },
  })

  // 1. Disallowed board_read -> boardId populated
  const dBoard = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'board_read',
    params: { boardId: 'board-secret' },
  })
  assert.equal(dBoard.ok, false)
  assert.equal(dBoard.code, 'BOARD_NOT_PERMITTED')
  assert.equal(dBoard.receipt.boardId, 'board-secret')

  // 2. Missing file inside leased dir -> targetLabel is safe basename
  const dMissing = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: path.join(leasedDir, 'missing-inside.md') },
  })
  assert.equal(dMissing.ok, false)
  assert.equal(dMissing.code, 'PATH_NOT_FOUND')
  assert.equal(dMissing.receipt.targetLabel, 'missing-inside.md')

  // 3. Directory passed to file_read -> targetLabel is folder name
  const dDir = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: subFolder },
  })
  assert.equal(dDir.ok, false)
  assert.equal(dDir.code, 'NOT_A_REGULAR_FILE')
  assert.equal(dDir.receipt.targetLabel, 'sub-folder')

  // 4. Outside path -> '[outside-lease]', NEVER leaks 'secret-outside-w63.txt'
  const dOutside = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: outsideSecretFile },
  })
  assert.equal(dOutside.ok, false)
  assert.equal(dOutside.code, 'PATH_NOT_PERMITTED')
  assert.equal(dOutside.receipt.targetLabel, '[outside-lease]')

  // 5. Sensitive .env -> '[sensitive-path]', NEVER leaks '.env'
  const dEnv = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: sensitiveEnv },
  })
  assert.equal(dEnv.ok, false)
  assert.equal(dEnv.code, 'SENSITIVE_PATH_BLOCKED')
  assert.equal(dEnv.receipt.targetLabel, '[sensitive-path]')

  // 6. Traversal -> '[path-traversal]'
  const dTrav = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: `${leasedDir}/../secret-outside-w63.txt` },
  })
  assert.equal(dTrav.ok, false)
  assert.equal(dTrav.code, 'PATH_TRAVERSAL_BLOCKED')
  assert.equal(dTrav.receipt.targetLabel, '[path-traversal]')

  // 7. Symlink escape -> '[symlink-escape]'
  const dSym = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: escapeLink },
  })
  assert.equal(dSym.ok, false)
  assert.equal(dSym.code, 'SYMLINK_ESCAPE_BLOCKED')
  assert.equal(dSym.receipt.targetLabel, '[symlink-escape]')

  // 8. Forbidden scope boardId -> '[forbidden-scope]', boardId omitted
  const dForbid = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'board_read',
    params: { boardId: 'owner_private_dm' },
  })
  assert.equal(dForbid.ok, false)
  assert.equal(dForbid.receipt.targetLabel, '[forbidden-scope]')
  assert.equal(dForbid.receipt.boardId, undefined)

  // 9. Mid-flight revoke on desk_inspect -> boardId populated
  revokeMidFlight = true
  const dMid = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-alpha' },
  })
  revokeMidFlight = false
  assert.equal(dMid.ok, false)
  assert.equal(dMid.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(dMid.receipt.boardId, 'board-alpha')

  // 10. Post-revoke file_read on leased file -> targetLabel is 'q4-spec.md'
  const dPostRevoke = await broker.executeFeed({
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    tool: 'file_read',
    params: { path: insideFile },
  })
  assert.equal(dPostRevoke.ok, false)
  assert.equal(dPostRevoke.code, 'LEASE_REVOKED')
  assert.equal(dPostRevoke.receipt.targetLabel, 'q4-spec.md')

  // Verify persisted JSONL on disk has ZERO secret/outside filename leaks and survives cold reload
  const diskRaw = fs.readFileSync(broker.receiptsPath, 'utf8')
  assert.equal(diskRaw.includes('secret-outside-w63.txt'), false, 'must never leak outside filename')
  assert.equal(diskRaw.includes('.env'), false, 'must never leak .env')
  assert.equal(diskRaw.includes(root), false, 'must never leak host tmp path')

  const reloadedBroker = createOwnerResourceBroker({ registry })
  const reloaded = reloadedBroker.getAuditReceipts({ vpcId: vpc.vpcId, limit: 50 })
  assert.equal(reloaded.length, 10)
  assert.equal(reloaded[0].boardId, 'board-secret')
  assert.equal(reloaded[1].targetLabel, 'missing-inside.md')
  assert.equal(reloaded[3].targetLabel, '[outside-lease]')
  assert.equal(reloaded[9].targetLabel, 'q4-spec.md')
})

// ============================================================================
// 4. Ontology Proposal Review Queue + Cold Reload + Audit Receipts + Security
// ============================================================================

test('W63A-4: ontology proposal review queue persists across cold reload, enforces approve/reject/409/purged/symlink/FIFO guards, and records broker audit receipts', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w63a-queue-')
  const dataDir = path.join(root, 'data')
  const registry = openVpcSessionRegistry({ dataDir })
  const ontologyStore = makeSeededOntologyStore(t, root)
  const broker = createOwnerResourceBroker({ registry })

  const vpcA = registry.createSession({
    vpcId: 'vpc:w63-prop-a',
    label: 'Proposal Alpha',
    agentProfileId: 'research-a',
    computeAccount: 'acct:a',
    lease: { allowTools: ['ontology_propose'] },
  })
  const vpcB = registry.createSession({
    vpcId: 'vpc:w63-prop-b',
    label: 'Proposal Beta',
    agentProfileId: 'research-b',
    computeAccount: 'acct:b',
    lease: { allowTools: ['ontology_propose'] },
  })
  const vpcReadOnly = registry.createSession({
    vpcId: 'vpc:w63-prop-ro',
    label: 'Read Only VPC',
    agentProfileId: 'ro-agent',
    computeAccount: 'acct:ro',
    lease: { allowTools: ['file_read'] },
  })

  const humanRec = ontologyStore.recordPersonFact({
    subjectTitle: 'W63 정산 기준',
    factText: '매월 25일 정산 확정',
    category: '정산',
  })

  const srv1 = await startVpcServer(t, {
    registry,
    broker,
    dataDir,
    getOntologyStore: () => ontologyStore,
  })

  const fakeKey = ['sk', '-proj-', 'Wave63QueueSecret1234567890'].join('')

  // 4a. Direct mode (default) still works AND records broker audit receipt
  const directOk = await srv1.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpcA.vpcId)}/ontology/propose`,
    {
      leaseRevision: vpcA.leaseRevision,
      fact: {
        newConcept: { label: 'W63 직접반영 개념', body: '즉시 커밋 하위호환 검증' },
        label: '직접 커밋 사실',
        text: '기본 모드 하위호환 정상 동작',
      },
    },
  )
  assert.equal(directOk.status, 200)
  assert.equal(directOk.json.ok, true)

  // Snapshot ontology node count before queueing proposals
  const nodeCountBeforeQueue = ontologyStore.readGraph().nodes.length

  // 4b. Queue via reviewMode: 'queue' on /ontology/propose -> 202, NO ontology mutation yet!
  const q1 = await srv1.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpcA.vpcId)}/ontology/propose`,
    {
      reviewMode: 'queue',
      leaseRevision: vpcA.leaseRevision,
      transcriptRef: { threadId: 'thr-q1', seq: 2 },
      fact: {
        aboutConceptId: ` ${humanRec.subjectId} `,
        label: '정산 후보 메모',
        text: `분산팀 초안에는 20일 표기 (민감키=${fakeKey})`,
      },
    },
  )
  assert.equal(q1.status, 202)
  assert.equal(q1.json.ok, true)
  assert.equal(q1.json.queued, true)
  assert.equal(q1.json.proposal.status, 'pending')
  assert.equal(q1.json.proposal.vpcId, vpcA.vpcId)
  assert.equal(q1.json.proposal.vpcLabel, 'Proposal Alpha')
  assert.equal(q1.json.proposal.candidateOnly, true)
  assert.deepEqual(q1.json.proposal.linkedHumanFactIds, [humanRec.factId])
  assert.equal(q1.json.proposal.fact.aboutConceptId, humanRec.subjectId)
  assert.equal(q1.json.proposal.fact.text.includes(fakeKey), false, 'queued fact must redact secrets')
  assert.equal(q1.json.proposal.fact.text.includes('[REDACTED]'), true)
  assert.equal(q1.json.proposal.decidedAt, null)
  assert.equal(q1.json.proposal.decisionReason, '')
  assert.equal(ontologyStore.readGraph().nodes.length, nodeCountBeforeQueue, 'queued proposal must NOT mutate owner ontology yet')

  // 4c. Queue via alias POST /v1/vpc/sessions/:id/ontology/proposals -> 202
  const q2 = await srv1.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpcA.vpcId)}/ontology/proposals`,
    {
      leaseRevision: vpcA.leaseRevision,
      fact: {
        newConcept: { label: 'W63 거절될 개념', body: '거절 경로 테스트 개념' },
        label: '거절 대상 제안',
        text: '소유자가 거절할 후보 사실',
      },
    },
  )
  assert.equal(q2.status, 202)
  assert.equal(q2.json.queued, true)

  // Queue proposal #3 from vpcB (will later be purged before approval!)
  const q3 = await srv1.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpcB.vpcId)}/ontology/proposals`,
    {
      leaseRevision: vpcB.leaseRevision,
      fact: {
        newConcept: { label: 'W63 정리세션 개념', body: '정리된 세션의 제안 승인 차단 검증' },
        label: '정리세션 제안',
        text: '정리 후 승인 차단 대상',
      },
    },
  )
  assert.equal(q3.status, 202)

  // 4d. Negative queue checks: human overwrite -> 409, missing tool perm -> 403
  const qOverwrite = await srv1.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpcA.vpcId)}/ontology/proposals`,
    {
      leaseRevision: vpcA.leaseRevision,
      fact: {
        aboutConceptId: humanRec.subjectId,
        label: '덮어쓰기 차단',
        text: '강제 변경 시도',
        overwrite: true,
        replaceFactId: humanRec.factId,
      },
    },
  )
  assert.equal(qOverwrite.status, 409)
  assert.equal(qOverwrite.json.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')

  const qNoPerm = await srv1.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(vpcReadOnly.vpcId)}/ontology/proposals`,
    {
      leaseRevision: vpcReadOnly.leaseRevision,
      fact: {
        aboutConceptId: humanRec.subjectId,
        label: '권한 없음',
        text: '거부되어야 함',
      },
    },
  )
  assert.equal(qNoPerm.status, 403)
  assert.equal(qNoPerm.json.code, 'TOOL_NOT_PERMITTED')

  // Verify 0600 file / 0700 dir / vpcDir hygiene / zero raw secrets on disk
  const proposalsPath = path.join(dataDir, 'vpc-audit', 'ontology-proposals.json')
  assert.equal(fs.existsSync(proposalsPath), true)
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(proposalsPath).mode & 0o777, 0o600)
    assert.equal(fs.lstatSync(path.dirname(proposalsPath)).mode & 0o777, 0o700)
  }
  assert.equal(fs.readFileSync(proposalsPath, 'utf8').includes(fakeKey), false)
  assert.deepEqual(fs.readdirSync(registry.vpcDir), ['registry.json'])
  assert.equal(fs.readdirSync(path.dirname(proposalsPath)).some(f => f.endsWith('.tmp') || f.endsWith('.lock')), false)

  // 4e. Cold-restart a brand-new handler against the same dataDir & verify GET /v1/vpc/proposals
  const brokerReloaded = createOwnerResourceBroker({ registry })
  const srv2 = await startVpcServer(t, {
    registry,
    broker: brokerReloaded,
    dataDir,
    getOntologyStore: () => ontologyStore,
  })

  const listedPending = await srv2.request('GET', '/v1/vpc/proposals?status=pending')
  assert.equal(listedPending.status, 200)
  assert.equal(listedPending.json.ok, true)
  assert.equal(listedPending.json.pendingCount, 3)
  assert.deepEqual(listedPending.json.counts, { pending: 3, approved: 0, rejected: 0 })
  assert.equal(listedPending.json.total, 3)
  assert.equal(listedPending.json.proposals[0].proposalId, q3.json.proposal.proposalId, 'newest-first order')

  // 4f. Archive vpcA BEFORE owner approves q1 -> approval STILL succeeds (bypassActiveLeaseCheck honors archived provenance!)
  registry.archiveSession(vpcA.vpcId, { reason: 'done_research' })

  const approve1 = await srv2.request(
    'POST',
    `/v1/vpc/proposals/${encodeURIComponent(q1.json.proposal.proposalId)}/approve`,
    { reason: '검토 완료 승인' },
  )
  assert.equal(approve1.status, 200, `approve failed: ${approve1.text}`)
  assert.equal(approve1.json.ok, true)
  assert.equal(approve1.json.proposal.status, 'approved')
  assert.equal(typeof approve1.json.proposal.decidedAt, 'number')
  assert.equal(approve1.json.proposal.appliedFactId, approve1.json.applied.nodeId)
  assert.equal(approve1.json.applied.provenance.originHost, vpcA.vpcId)
  assert.equal(approve1.json.applied.candidateOnly, true)

  // Verify fact committed to Owner Ontology and human fact untouched
  const graphAfterApprove = ontologyStore.readGraph()
  assert.ok(graphAfterApprove.nodes.some(n => n.id === approve1.json.applied.nodeId))
  const humanFactIntact = graphAfterApprove.nodes.find(n => n.id === humanRec.factId)
  assert.equal(humanFactIntact.value, '매월 25일 정산 확정')
  assert.equal(humanFactIntact.supersededBy, undefined)

  // Double-approve -> 409 PROPOSAL_ALREADY_DECIDED
  const doubleApprove = await srv2.request(
    'POST',
    `/v1/vpc/proposals/${encodeURIComponent(q1.json.proposal.proposalId)}/approve`,
    {},
  )
  assert.equal(doubleApprove.status, 409)
  assert.equal(doubleApprove.json.code, 'PROPOSAL_ALREADY_DECIDED')

  // Missing proposal -> 404 PROPOSAL_NOT_FOUND
  const missingApprove = await srv2.request('POST', '/v1/vpc/proposals/prop-doesnotexist999/approve', {})
  assert.equal(missingApprove.status, 404)
  assert.equal(missingApprove.json.code, 'PROPOSAL_NOT_FOUND')

  // 4g. Reject q2 with reason containing synthetic secret + >240 chars -> sanitized & clamped, ZERO ontology mutation
  const nodeCountBeforeReject = ontologyStore.readGraph().nodes.length
  const reject2 = await srv2.request(
    'POST',
    `/v1/vpc/proposals/${encodeURIComponent(q2.json.proposal.proposalId)}/reject`,
    { reason: `근거 부족 (${fakeKey}) ${'가'.repeat(300)}` },
  )
  assert.equal(reject2.status, 200)
  assert.equal(reject2.json.ok, true)
  assert.equal(reject2.json.proposal.status, 'rejected')
  assert.equal(typeof reject2.json.proposal.decidedAt, 'number')
  assert.equal(reject2.json.proposal.decisionReason.includes(fakeKey), false)
  assert.ok(reject2.json.proposal.decisionReason.length <= 240)
  assert.equal(ontologyStore.readGraph().nodes.length, nodeCountBeforeReject, 'reject must NOT mutate owner ontology')

  // Double-reject -> 409 PROPOSAL_ALREADY_DECIDED
  const doubleReject = await srv2.request(
    'POST',
    `/v1/vpc/proposals/${encodeURIComponent(q2.json.proposal.proposalId)}/reject`,
    { reason: 'again' },
  )
  assert.equal(doubleReject.status, 409)
  assert.equal(doubleReject.json.code, 'PROPOSAL_ALREADY_DECIDED')

  // 4h. Purge vpcB -> approving q3 from purged VPC fails closed 409 VPC_PURGED!
  registry.purgeTranscripts(vpcB.vpcId, { reason: 'cleanup_b' })
  const approvePurged = await srv2.request(
    'POST',
    `/v1/vpc/proposals/${encodeURIComponent(q3.json.proposal.proposalId)}/approve`,
    {},
  )
  assert.equal(approvePurged.status, 409)
  assert.equal(approvePurged.json.code, 'VPC_PURGED')

  // Verify counts & filtering
  const allProposals = await srv2.request('GET', '/v1/vpc/proposals?status=all')
  assert.equal(allProposals.status, 200)
  assert.equal(allProposals.json.pendingCount, 1)
  assert.deepEqual(allProposals.json.counts, { pending: 1, approved: 1, rejected: 1 })
  assert.equal(allProposals.json.total, 3)

  const vpcAOnly = await srv2.request('GET', `/v1/vpc/proposals?vpcId=${encodeURIComponent(vpcA.vpcId)}&status=approved`)
  assert.equal(vpcAOnly.status, 200)
  assert.equal(vpcAOnly.json.proposals.length, 1)
  assert.equal(vpcAOnly.json.proposals[0].proposalId, q1.json.proposal.proposalId)

  // Verify broker audit receipts recorded for propose, queue, denials, approve, and reject!
  const rcptRes = await srv2.request('GET', '/v1/vpc/receipts?order=desc&limit=50')
  assert.equal(rcptRes.status, 200)
  const tools = rcptRes.json.receipts.map(r => `${r.tool}:${r.ok}:${r.code}`)
  assert.ok(tools.includes('ontology_propose:true:OK'), `missing direct propose receipt: ${tools}`)
  assert.ok(tools.includes('ontology_propose:true:QUEUED'), `missing queued propose receipt: ${tools}`)
  assert.ok(tools.includes('ontology_propose:false:HUMAN_FACT_OVERWRITE_BLOCKED'), `missing overwrite denial receipt: ${tools}`)
  assert.ok(tools.includes('ontology_propose:false:TOOL_NOT_PERMITTED'), `missing tool denial receipt: ${tools}`)
  assert.ok(tools.includes('ontology_propose_approve:true:APPROVED'), `missing approve receipt: ${tools}`)
  assert.ok(tools.includes('ontology_propose_reject:true:REJECTED'), `missing reject receipt: ${tools}`)
  assert.ok(tools.includes('ontology_propose_approve:false:VPC_PURGED'), `missing purged approve denial receipt: ${tools}`)

  // 4i. FIFO pruning of resolved items before pending items + symlink refusal
  const capDir = path.join(root, 'cap-data')
  fs.mkdirSync(capDir, { mode: 0o700 })
  let tick = 1_760_000_000_000
  const capStore = openVpcOntologyProposalStore({ dataDir: capDir, clock: () => (tick += 1000), maxProposals: 4 })
  const p1 = capStore.enqueueProposal({ vpcId: 'vpc:w63-cap', fact: { label: 'P1', text: 't1', aboutConceptId: 'c1' } })
  const p2 = capStore.enqueueProposal({ vpcId: 'vpc:w63-cap', fact: { label: 'P2', text: 't2', aboutConceptId: 'c1' } })
  const p3 = capStore.enqueueProposal({ vpcId: 'vpc:w63-cap', fact: { label: 'P3', text: 't3', aboutConceptId: 'c1' } })
  const p4 = capStore.enqueueProposal({ vpcId: 'vpc:w63-cap', fact: { label: 'P4', text: 't4', aboutConceptId: 'c1' } })
  capStore.rejectProposal(p2.proposalId, { reason: 'old_resolved' })
  // Adding p5 triggers pruning -> resolved p2 must be pruned BEFORE pending p1!
  const p5 = capStore.enqueueProposal({ vpcId: 'vpc:w63-cap', fact: { label: 'P5', text: 't5', aboutConceptId: 'c1' } })
  const capList = capStore.listProposals({ status: 'all', limit: 20 })
  assert.equal(capList.total, 4)
  assert.equal(capList.pendingCount, 4, 'resolved item must be pruned FIFO before any pending item')
  assert.equal(capList.proposals.some(p => p.proposalId === p2.proposalId), false)
  assert.equal(capList.proposals.some(p => p.proposalId === p1.proposalId), true)
  assert.equal(capList.proposals.some(p => p.proposalId === p5.proposalId), true)

  // Symlink trap on ontology-proposals.json
  const symDir = path.join(root, 'sym-data')
  fs.mkdirSync(path.join(symDir, 'vpc-audit'), { recursive: true, mode: 0o700 })
  const decoy = path.join(root, 'proposal-decoy.json')
  fs.writeFileSync(decoy, 'DECOY_INTACT', { mode: 0o600 })
  fs.symlinkSync(decoy, path.join(symDir, 'vpc-audit', 'ontology-proposals.json'))
  const symStore = openVpcOntologyProposalStore({ dataDir: symDir })
  assert.throws(
    () => symStore.listProposals(),
    (err) => err?.code === 'INVALID_STORE_SCOPE',
    'symlinked proposal store must fail closed',
  )
  assert.equal(fs.readFileSync(decoy, 'utf8'), 'DECOY_INTACT')
})

// ============================================================================
// 5. 130-Thread Archive Pagination/Search/messageCount + History + Receipts
// ============================================================================

test('W63A-5: 130-thread archive supports ?q=, ?offset=, ?limit=, hasMore, accurate deduplicated messageCount, history ?beforeSeq=/?q=/leaseExpired, and enhanced receipts filters/summary', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w63a-130-')
  const dataDir = path.join(root, 'data')
  const registry = openVpcSessionRegistry({ dataDir })

  // Create archived 130-thread VPC + expired VPC
  const archiveVpc = registry.createSession({
    vpcId: 'vpc:w63-archive-130',
    label: '130-Thread Archive',
    agentProfileId: 'legacy-qa',
    computeAccount: 'acct:legacy',
  })
  const expiredVpc = registry.createSession({
    vpcId: 'vpc:w63-expired-01',
    label: 'Expired Lease VPC',
    agentProfileId: 'qa-exp',
    computeAccount: 'acct:exp',
    lease: { expiresAt: 1000 },
  })

  // Seed realistic 130-thread SQLite DB inside isolated vpc-w63-archive-130.sqlite using openChatStore
  const vpcDbPath = registry.resolveTranscriptPath(archiveVpc.vpcId)
  const tempChatDir = path.join(root, 'seed-chat')
  fs.mkdirSync(tempChatDir, { mode: 0o700 })
  const seedScope = 'seed-130'
  const seedStore = openChatStore({ dataDir: tempChatDir, ownerScope: seedScope })
  const seedDbPath = path.join(tempChatDir, `chat-${createHash('sha256').update(seedScope).digest('hex')}.sqlite`)
  const baseTs = 1_760_000_000_000
  const fakeHistorySecret = ['sk', '-proj-', 'Wave63HiddenHistorySecret999'].join('')

  for (let i = 1; i <= 130; i += 1) {
    const tid = i <= 15 ? `thr-alpha-${String(i).padStart(3, '0')}` : `thr-qa-${String(i).padStart(3, '0')}`
    const title = i === 1
      ? '핵심 결제 QA 스레드 #1'
      : (i <= 15 ? `Alpha 프로젝트 점검 #${i}` : `일반 QA 대화 #${i}`)
    seedStore.createConversation({ clientThreadId: tid, title, createdAt: baseTs + i * 1000 })

    // Give thread #1 12 messages (including native_messages binding to prove zero double-count!),
    // threads 2..5 get 3 messages each, remaining get 1 message each.
    const msgCount = i === 1 ? 12 : (i <= 5 ? 3 : 1)
    for (let m = 1; m <= msgCount; m += 1) {
      const lmId = `lm-${i}-${m}`
      if (m === 1) {
        seedStore.acceptRequest({
          clientThreadId: tid,
          requestId: `req-${i}-${m}`,
          fingerprint: `fp-${i}-${m}`,
          ts: baseTs + i * 1000 + m * 10,
          localMessageId: lmId,
          message: { role: 'user', text: i === 1 ? `결제 검증 질문 ${m}` : `질문 ${i}-${m}` },
        })
      } else {
        const text = (i === 1 && m === 6)
          ? `민감 키 포함 응답 ${fakeHistorySecret}`
          : (i === 1 && (m === 4 || m === 10) ? `결제 정산 확인 답변 ${m}` : `응답 ${i}-${m}`)
        seedStore.appendMessage({
          clientThreadId: tid,
          eventKey: `evt-${i}-${m}`,
          ts: baseTs + i * 1000 + m * 10,
          localMessageId: lmId,
          localRunId: `lr-${i}`,
          requestId: `req-${i}-1`,
          message: { role: m % 2 === 0 ? 'assistant' : 'user', text, status: 'complete' },
        })
      }
      if (i === 1 && m <= 4) {
        seedStore.bindNative({
          clientThreadId: tid,
          conversationId: 'native-conv-1',
          engineId: 'codex',
          localMessageId: lmId,
          messageId: `native-msg-${m}`,
        })
      }
    }
  }
  seedStore.close()
  fs.copyFileSync(seedDbPath, vpcDbPath)
  fs.chmodSync(vpcDbPath, 0o600)
  registry.archiveSession(archiveVpc.vpcId, { reason: 'migrated_130' })

  // Also seed a minimal thread for expiredVpc to check leaseExpired: true
  const expDbPath = registry.resolveTranscriptPath(expiredVpc.vpcId)
  const expSeedDir = path.join(root, 'exp-chat')
  fs.mkdirSync(expSeedDir, { mode: 0o700 })
  const expStore = openChatStore({ dataDir: expSeedDir, ownerScope: 'exp' })
  const expSeedDb = path.join(expSeedDir, `chat-${createHash('sha256').update('exp').digest('hex')}.sqlite`)
  expStore.createConversation({ clientThreadId: 'thr-exp-1', title: 'Expired Thread', createdAt: baseTs })
  expStore.acceptRequest({
    clientThreadId: 'thr-exp-1',
    requestId: 'req-exp-1',
    fingerprint: 'fp-exp-1',
    ts: baseTs + 10,
    localMessageId: 'lm-exp-1',
    message: { role: 'user', text: '만료된 세션 대화' },
  })
  expStore.close()
  fs.copyFileSync(expSeedDb, expDbPath)
  fs.chmodSync(expDbPath, 0o600)

  // Seed diverse broker receipts for enhanced /receipts testing
  const leasedDir = path.join(root, 'leased')
  fs.mkdirSync(leasedDir, { mode: 0o700 })
  const f1 = path.join(leasedDir, 'doc.txt')
  const fakeSk = ['sk', '-proj-', 'Wave63RcptSecret000111222'].join('')
  fs.writeFileSync(f1, `Clean line + ${fakeSk}`, { mode: 0o600 })
  const activeVpc = registry.createSession({
    vpcId: 'vpc:w63-rcpt-live',
    label: 'Live Receipt VPC',
    agentProfileId: 'qa-live',
    computeAccount: 'acct:live',
    lease: { allowTools: ['file_read', 'board_read'], allowPaths: [leasedDir], allowBoardIds: ['board-pub'] },
  })
  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: () => ({ boardId: 'board-pub', cards: [{ id: 'c1', boardId: 'board-pub', title: 'Pub' }] }),
  })
  const rf1 = await broker.executeFeed({ vpcId: activeVpc.vpcId, leaseRevision: 1, tool: 'file_read', params: { path: f1 } })
  const rf2 = await broker.executeFeed({ vpcId: activeVpc.vpcId, leaseRevision: 1, tool: 'board_read', params: { boardId: 'board-pub' } })
  const rf3 = await broker.executeFeed({ vpcId: activeVpc.vpcId, leaseRevision: 1, tool: 'board_read', params: { boardId: 'board-secret' } })
  assert.equal(rf1.ok, true)
  assert.equal(rf2.ok, true)
  assert.equal(rf3.ok, false)

  const srv = await startVpcServer(t, { registry, broker, dataDir })

  // 5a. 130-thread pagination (page 1 default=100, page 2 offset=100, limit=200)
  const mtimeBefore = fs.statSync(vpcDbPath).mtimeMs
  const page1 = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads`)
  assert.equal(page1.status, 200)
  assert.equal(page1.json.ok, true)
  assert.equal(page1.json.status, 'archived')
  assert.equal(page1.json.readOnly, true)
  assert.equal(page1.json.leaseExpired, false)
  assert.equal(page1.json.total, 130)
  assert.equal(page1.json.matchedTotal, 130)
  assert.equal(page1.json.offset, 0)
  assert.equal(page1.json.limit, 100)
  assert.equal(page1.json.hasMore, true)
  assert.equal(page1.json.threads.length, 100)

  const page2 = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads?offset=100&limit=100`)
  assert.equal(page2.status, 200)
  assert.equal(page2.json.total, 130)
  assert.equal(page2.json.matchedTotal, 130)
  assert.equal(page2.json.offset, 100)
  assert.equal(page2.json.hasMore, false)
  assert.equal(page2.json.threads.length, 30)

  const all200 = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads?limit=200`)
  assert.equal(all200.status, 200)
  assert.equal(all200.json.threads.length, 130)
  assert.equal(all200.json.hasMore, false)

  // Verify accurate deduplicated messageCount (thread #1 has 12 messages + 4 native_messages bindings -> 12, NOT 16!)
  const thr1 = all200.json.threads.find(item => item.clientThreadId === 'thr-alpha-001')
  assert.ok(thr1)
  assert.equal(thr1.messageCount, 12, 'messageCount must deduplicate messages & native_messages')
  assert.equal(typeof thr1.lastSeq, 'number', 'lastSeq preserved for backward compatibility')
  const thr2 = all200.json.threads.find(item => item.clientThreadId === 'thr-alpha-002')
  assert.equal(thr2.messageCount, 3)
  const thr50 = all200.json.threads.find(item => item.clientThreadId === 'thr-qa-050')
  assert.equal(thr50.messageCount, 1)

  // 5b. Case-insensitive substring search `?q=ALPHA` + pagination
  const searchAlpha = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads?q=ALPHA&offset=5&limit=6`)
  assert.equal(searchAlpha.status, 200)
  assert.equal(searchAlpha.json.total, 130)
  assert.equal(searchAlpha.json.matchedTotal, 15)
  assert.equal(searchAlpha.json.threads.length, 6)
  assert.equal(searchAlpha.json.hasMore, true)

  const searchKo = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads?q=${encodeURIComponent('핵심 결제')}`)
  assert.equal(searchKo.status, 200)
  assert.equal(searchKo.json.matchedTotal, 1)
  assert.equal(searchKo.json.threads[0].clientThreadId, 'thr-alpha-001')
  assert.equal(fs.statSync(vpcDbPath).mtimeMs, mtimeBefore, 'GET /threads must remain strictly read-only')

  // 5c. Expired lease reports leaseExpired: true on both /threads and /history
  const expThreads = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(expiredVpc.vpcId)}/threads`)
  assert.equal(expThreads.status, 200)
  assert.equal(expThreads.json.leaseExpired, true)
  assert.equal(expThreads.json.readOnly, true)

  const expHist = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(expiredVpc.vpcId)}/threads/thr-exp-1/history`)
  assert.equal(expHist.status, 200)
  assert.equal(expHist.json.leaseExpired, true)
  assert.equal(expHist.json.readOnly, true)
  assert.equal(expHist.json.total, 1)
  assert.equal(expHist.json.hasMore, false)

  // 5d. History pagination (`?beforeSeq=`) and search (`?q=`) with secret non-oracle guarantee
  const hPage1 = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads/thr-alpha-001/history?limit=5`,
  )
  assert.equal(hPage1.status, 200)
  assert.equal(hPage1.json.total, 12)
  assert.equal(hPage1.json.hasMore, true)
  assert.equal(hPage1.json.messages.length, 5)
  const oldestSeqPage1 = hPage1.json.messages[0].seq
  assert.ok(hPage1.json.messages[4].seq > oldestSeqPage1, 'messages returned ascending')

  const hPage2 = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads/thr-alpha-001/history?beforeSeq=${oldestSeqPage1}&limit=5`,
  )
  assert.equal(hPage2.status, 200)
  assert.equal(hPage2.json.messages.length, 5)
  assert.equal(hPage2.json.hasMore, true)
  assert.ok(hPage2.json.messages.every(m => m.seq < oldestSeqPage1))

  const oldestSeqPage2 = hPage2.json.messages[0].seq
  const hPage3 = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads/thr-alpha-001/history?beforeSeq=${oldestSeqPage2}&limit=5`,
  )
  assert.equal(hPage3.status, 200)
  assert.equal(hPage3.json.messages.length, 2)
  assert.equal(hPage3.json.hasMore, false)

  const hSearchKo = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads/thr-alpha-001/history?q=${encodeURIComponent('결제')}`,
  )
  assert.equal(hSearchKo.status, 200)
  assert.equal(hSearchKo.json.total, 3)
  assert.equal(hSearchKo.json.hasMore, false)

  // Probing raw redacted secret via ?q= MUST return 0 matches!
  const hSearchSecret = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(archiveVpc.vpcId)}/threads/thr-alpha-001/history?q=${encodeURIComponent(fakeHistorySecret)}`,
  )
  assert.equal(hSearchSecret.status, 200)
  assert.equal(hSearchSecret.json.messages.length, 0, 'cannot oracle-probe redacted secret via ?q=')
  assert.equal(hSearchSecret.json.total, 0)

  // 5e. Enhanced /v1/vpc/receipts & /v1/vpc/sessions/:id/receipts
  const rDefault = await srv.request('GET', '/v1/vpc/receipts')
  assert.equal(rDefault.status, 200)
  assert.equal(rDefault.json.total, 3)
  assert.equal(rDefault.json.receipts[0].receiptId, rf1.receipt.receiptId, 'default asc order preserved')
  assert.equal(rDefault.json.receipts[2].receiptId, rf3.receipt.receiptId)
  assert.deepEqual(rDefault.json.summary, {
    allowed: 2,
    denied: 1,
    redacted: 1,
    totalBytesFed: rf1.bytesFed + rf2.bytesFed,
  })

  const rDesc = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/receipts?order=desc`)
  assert.equal(rDesc.status, 200)
  assert.equal(rDesc.json.receipts[0].receiptId, rf3.receipt.receiptId, 'order=desc returns newest first')
  assert.equal(rDesc.json.receipts[2].receiptId, rf1.receipt.receiptId)

  const rDenied = await srv.request('GET', '/v1/vpc/receipts?ok=false')
  assert.equal(rDenied.status, 200)
  assert.equal(rDenied.json.total, 1)
  assert.equal(rDenied.json.receipts[0].receiptId, rf3.receipt.receiptId)
  assert.equal(rDenied.json.summary.denied, 1)
  assert.equal(rDenied.json.summary.allowed, 0)

  const rTool = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/receipts?tool=board_read&order=desc`)
  assert.equal(rTool.status, 200)
  assert.equal(rTool.json.total, 2)
  assert.equal(rTool.json.summary.allowed, 1)
  assert.equal(rTool.json.summary.denied, 1)
  assert.equal(rTool.json.receipts[0].receiptId, rf3.receipt.receiptId)
})

// ============================================================================
// 6. Live Broker-Fed VPC Q&A Turn (POST /v1/vpc/sessions/:id/chat/feed-turn)
// ============================================================================

test('W63A-6: POST /v1/vpc/sessions/:id/chat/feed-turn enforces real broker lease/redaction/receipts, writes isolated VPC SQLite with 0B touch on Owner DB, and blocks denials/inactive sessions', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w63a-feedturn-')
  const dataDir = path.join(root, 'data')
  const leasedDir = path.join(root, 'leased')
  const ownerChatDir = path.join(root, 'owner-chat')
  fs.mkdirSync(leasedDir, { mode: 0o700 })
  fs.mkdirSync(ownerChatDir, { mode: 0o700 })

  // Seed Owner Chat DB & snapshot SHA-256 hash
  const ownerScope = 'local-desktop-v1'
  const ownerStore = openChatStore({ dataDir: ownerChatDir, ownerScope })
  const ownerDbPath = path.join(ownerChatDir, `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`)
  ownerStore.createConversation({ clientThreadId: 'owner-private-1', title: 'Owner Private', createdAt: 1_760_000_000_000 })
  ownerStore.acceptRequest({
    clientThreadId: 'owner-private-1',
    requestId: 'req-own-1',
    fingerprint: 'fp-own-1',
    ts: 1_760_000_000_100,
    localMessageId: 'lm-own-1',
    message: { role: 'user', text: 'Owner private personal message' },
  })
  ownerStore.close()
  const ownerHashBefore = createHash('sha256').update(fs.readFileSync(ownerDbPath)).digest('hex')

  // Seed leased file with PII & synthetic secret + outside secret file
  const fakeApiKey = ['sk', '-proj-', 'Wave63FeedTurnSecret987654321'].join('')
  const fakeEmail = 'owner.private.w63@example.invalid'
  const metricsFile = path.join(leasedDir, 'metrics.md')
  fs.writeFileSync(
    metricsFile,
    `# Q4 지표 보고서\n지연 시간 p95: 38ms\n담당 연락처: ${fakeEmail}\nAPI_KEY=${fakeApiKey}\n`,
    { mode: 0o600 },
  )
  const outsideFile = path.join(root, 'forbidden-outside.txt')
  fs.writeFileSync(outsideFile, 'NEVER_FEED_OUTSIDE', { mode: 0o600 })

  const registry = openVpcSessionRegistry({ dataDir })
  const activeVpc = registry.createSession({
    vpcId: 'vpc:w63-feed-active',
    label: 'Active Feed Turn VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:analyst',
    lease: {
      allowTools: ['file_read', 'board_read'],
      allowPaths: [leasedDir],
      allowBoardIds: ['board-shared'],
    },
  })
  const archivedVpc = registry.createSession({
    vpcId: 'vpc:w63-feed-archived',
    label: 'Archived Feed VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:arch',
    lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
  })
  registry.archiveSession(archivedVpc.vpcId)

  const revokedVpc = registry.createSession({
    vpcId: 'vpc:w63-feed-revoked',
    label: 'Revoked Feed VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:rev',
    lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
  })
  registry.revokeLease(revokedVpc.vpcId)

  const expiredVpc = registry.createSession({
    vpcId: 'vpc:w63-feed-expired',
    label: 'Expired Feed VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:exp',
    lease: { allowTools: ['file_read'], allowPaths: [leasedDir], expiresAt: 1000 },
  })

  const purgedVpc = registry.createSession({
    vpcId: 'vpc:w63-feed-purged',
    label: 'Purged Feed VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:purged',
    lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
  })
  registry.purgeTranscripts(purgedVpc.vpcId)

  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: ({ boardId }) => ({
      boardId,
      title: 'Shared Sprint Board',
      cards: [{ cardId: 'c-1', boardId, title: '릴리스 게이트 통과' }],
    }),
  })
  const srv = await startVpcServer(t, {
    registry,
    broker,
    dataDir,
    getOwnerChatDbPath: () => ownerDbPath,
  })

  // 6a. Successful live broker-fed file_read turn with PII/secret redaction
  const turn1 = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/feed-turn`,
    {
      threadId: 'thr-feed-1',
      prompt: 'Q4 지표 보고서 핵심 수치를 요약해줘',
      tool: 'file_read',
      params: { path: metricsFile },
      leaseRevision: activeVpc.leaseRevision,
    },
  )
  assert.equal(turn1.status, 201, `feed-turn failed: ${turn1.text}`)
  assert.equal(turn1.json.ok, true)
  assert.equal(turn1.json.vpcId, activeVpc.vpcId)
  assert.equal(turn1.json.threadId, 'thr-feed-1')
  assert.equal(turn1.json.userMessage.role, 'user')
  assert.equal(turn1.json.userMessage.seq, 1)
  assert.equal(turn1.json.assistantMessage.role, 'assistant')
  assert.equal(turn1.json.assistantMessage.seq, 2)
  assert.equal(turn1.json.receipt.ok, true)
  assert.equal(turn1.json.receipt.redacted, true)
  assert.equal(turn1.json.receipt.targetLabel, 'metrics.md')
  assert.ok(turn1.json.assistantMessage.text.includes(`[브로커 피드 영수증 ${turn1.json.receipt.receiptId}]`))
  assert.ok(turn1.json.assistantMessage.text.includes('file_read'))
  assert.ok(turn1.json.assistantMessage.text.includes('metrics.md'))
  assert.ok(turn1.json.assistantMessage.text.includes('지연 시간 p95: 38ms'))
  assert.equal(turn1.json.feedSummary.redacted, true)
  assert.equal(turn1.json.feedSummary.targetLabel, 'metrics.md')
  assert.equal(turn1.text.includes(fakeApiKey), false, 'API key must never leak in feed-turn response')
  assert.equal(turn1.text.includes(fakeEmail), false, 'email PII must never leak in feed-turn response')
  assert.equal(turn1.text.includes(root), false, 'host path must never leak in feed-turn response')

  // Verify isolated VPC sqlite created (0600) and readable via GET /history
  const activeVpcDbPath = registry.resolveTranscriptPath(activeVpc.vpcId)
  assert.equal(fs.existsSync(activeVpcDbPath), true)
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(activeVpcDbPath).mode & 0o777, 0o600)
  }

  // 6b. Second turn on same thread with board_read appends seq 3 & 4
  const turn2 = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/feed-turn`,
    {
      threadId: 'thr-feed-1',
      prompt: '공유 보드 카드 목록 확인해줘',
      tool: 'board_read',
      params: { boardId: 'board-shared' },
    },
  )
  assert.equal(turn2.status, 201)
  assert.equal(turn2.json.userMessage.seq, 3)
  assert.equal(turn2.json.assistantMessage.seq, 4)
  assert.equal(turn2.json.receipt.boardId, 'board-shared')
  assert.ok(turn2.json.assistantMessage.text.includes('릴리스 게이트 통과'))

  // 6c. Broker denial (outside file) -> returns 403 + denial receipt WITHOUT appending fake success turn!
  const deniedTurn = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/feed-turn`,
    {
      threadId: 'thr-feed-1',
      prompt: '외부 파일 읽어줘',
      tool: 'file_read',
      params: { path: outsideFile },
    },
  )
  assert.equal(deniedTurn.status, 403)
  assert.equal(deniedTurn.json.ok, false)
  assert.equal(deniedTurn.json.code, 'PATH_NOT_PERMITTED')
  assert.equal(deniedTurn.json.receipt.ok, false)
  assert.equal(deniedTurn.json.receipt.targetLabel, '[outside-lease]')
  assert.equal(deniedTurn.text.includes('NEVER_FEED_OUTSIDE'), false)

  // History still has exactly 4 messages (denied turn was NOT recorded as fake success)
  const histAfter = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads/thr-feed-1/history`,
  )
  assert.equal(histAfter.status, 200)
  assert.equal(histAfter.json.messages.length, 4)
  assert.equal(histAfter.json.total, 4)

  // 6d. Archived / revoked / expired / purged VPCs -> strict 403
  for (const [label, vpcId] of [
    ['archived', archivedVpc.vpcId],
    ['revoked', revokedVpc.vpcId],
    ['expired', expiredVpc.vpcId],
    ['purged', purgedVpc.vpcId],
  ]) {
    const res = await srv.request(
      'POST',
      `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/chat/feed-turn`,
      { prompt: `should fail on ${label}`, tool: 'file_read', params: { path: metricsFile } },
    )
    assert.equal(res.status, 403, `${label} VPC must return 403 on feed-turn`)
  }

  // 6e. Input validation: >4000 char prompt, prototype pollution
  const tooLongPrompt = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/feed-turn`,
    { prompt: '가'.repeat(4001), tool: 'file_read', params: { path: metricsFile } },
  )
  assert.equal(tooLongPrompt.status, 400)

  const protoAttack = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/feed-turn`,
    '{"__proto__":{"w63Polluted":true},"prompt":"hello","tool":"file_read"}',
  )
  assert.equal(protoAttack.status, 400)
  assert.equal(({}).w63Polluted, undefined)

  // 6f. Verify Owner chat DB is 100% byte-for-byte untouched!
  const ownerHashAfter = createHash('sha256').update(fs.readFileSync(ownerDbPath)).digest('hex')
  assert.equal(ownerHashAfter, ownerHashBefore, 'Owner chat SQLite DB MUST remain 0B untouched!')
})
