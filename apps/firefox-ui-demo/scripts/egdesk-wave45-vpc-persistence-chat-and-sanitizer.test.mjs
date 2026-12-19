/**
 * egdesk-wave45-vpc-persistence-chat-and-sanitizer.test.mjs
 *
 * Wave 45 — Comprehensive Red->Green Test Suite:
 *   1. Non-Destructive Phase 3 Prep: Unified hardened `sanitizeCanvasContext` in
 *      `EGDeskTextSanitizer.sys.mjs`, re-exported identically by `EGDeskBriefSchema.sys.mjs`
 *      and `helper/egdesk-brief-schema.mjs` (zero legacy deletions, `'widget'` kind,
 *      Korean NFC/NFD + Google/OAuth/Cookie/Bearer/JWT secrets, Gate 120 non-FP,
 *      lone/split surrogates, getter/coercion traps, zero Node-only imports).
 *   2. Persistent Owner Resource Broker Audit Receipts (`audit-receipts.jsonl`):
 *      cold-restart reload, corrupt-line recovery, `0600` & symlink refusal, atomic
 *      compaction past ring cap, `createLocalLoopbackBrokerTransport().getAuditReceipts()`,
 *      `GET /v1/vpc/receipts` & `GET /v1/vpc/sessions/:id/receipts`, and zero regression
 *      on `dataDir/vpc` directory hygiene.
 *   3. VPC Isolated Thread History Viewer & Isolated VPC Chat Append:
 *      `GET /v1/vpc/sessions/:id/threads/:threadId/history` (active, archived migrated
 *      130-thread `egdesk-chat-store` schema, events-only fallback, purged P15 notice,
 *      zero FD leaks) and `POST /v1/vpc/sessions/:id/chat/messages` (isolated `0600`
 *      `vpc-<slug>.sqlite`, 0 touch on owner DB, strict 403 on archived/revoked/purged/expired,
 *      32KB/empty/role/proto/symlink validation).
 *   4. Ontology HTTP Live `vpcSources` Projection (`GET /ontology/graph`):
 *      backward-compatible omission when unused, live `active -> archived -> purged` P15
 *      reflection, 200-source cap, fail-safe callback handling, zero `transcriptStorePath` leak.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'
import * as BriefSchemaSys from '../overlay/resources/EGDeskBriefSchema.sys.mjs'
import * as BriefSchemaHelper from '../helper/egdesk-brief-schema.mjs'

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
  migrateLegacyQaThreadsToVpc,
  proposeOntologyFactFromVpc,
  resolveVpcOntologySource,
} from '../helper/egdesk-vpc-ontology-bridge.mjs'
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs'
import { openChatStore } from '../helper/egdesk-chat-store.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import {
  createOntologyHttpHandler,
  openBoundOntologyStore,
  prepareOntologyProfileBinding,
} from '../helper/egdesk-ontology-http.mjs'
import { inspectSqliteRuntime } from '../helper/egdesk-sqlite-runtime.mjs'
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const BUNDLED_ONTOLOGY_GRAPH = fs.readFileSync(
  path.join(APP_DIR, 'overlay', 'resources', 'ontology', 'graph.json'),
)

function makePrivateTmpDir(t, prefix = 'egdesk-w45-') {
  const baseRoot = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir()
  const raw = fs.mkdtempSync(path.join(baseRoot, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  t.after(() => {
    assert.equal(fs.realpathSync.native(canonical), canonical)
    assert.ok(path.basename(canonical).startsWith(prefix))
    fs.rmSync(canonical, { recursive: true, force: true })
  })
  return canonical
}

function allStringsWellFormed(val, seen = new WeakSet()) {
  if (typeof val === 'string') return val.isWellFormed()
  if (!val || typeof val !== 'object' || seen.has(val)) return true
  seen.add(val)
  if (Array.isArray(val)) return val.every(item => allStringsWellFormed(item, seen))
  return Object.values(val).every(item => allStringsWellFormed(item, seen))
}

async function startVpcTestServer(t, handlerOpts) {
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
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  async function request(method, pathname, body = undefined, headers = {}) {
    const reqHeaders = {
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    }
    const rawBody = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: reqHeaders,
      ...(rawBody !== undefined ? { body: rawBody } : {}),
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { status: res.status, ok: res.ok, text, json }
  }
  return { server, port, baseUrl, request }
}

function countOpenFds() {
  try {
    return fs.readdirSync('/dev/fd').length
  } catch {
    return -1
  }
}

// ============================================================================
// DELIVERABLE 1: Unified Hardened sanitizeCanvasContext in EGDeskTextSanitizer
// ============================================================================

test('D1: EGDeskTextSanitizer owns unified hardened sanitizeCanvasContext and both BriefSchema modules re-export it with 100% parity', () => {
  // Pure ESM check: zero Node built-ins in EGDeskTextSanitizer.sys.mjs
  const sanitizerSrc = fs.readFileSync(
    path.join(APP_DIR, 'overlay', 'resources', 'EGDeskTextSanitizer.sys.mjs'),
    'utf8',
  )
  assert.doesNotMatch(sanitizerSrc, /from\s+['"]node:/, 'EGDeskTextSanitizer.sys.mjs must have zero node:* imports')
  assert.doesNotMatch(sanitizerSrc, /\brequire\s*\(/, 'EGDeskTextSanitizer.sys.mjs must have zero require() calls')

  // Identity & single-source-of-truth parity across all 3 modules
  assert.equal(typeof TextSanitizer.sanitizeCanvasContext, 'function')
  assert.equal(BriefSchemaSys.sanitizeCanvasContext, TextSanitizer.sanitizeCanvasContext)
  assert.equal(BriefSchemaHelper.sanitizeCanvasContext, TextSanitizer.sanitizeCanvasContext)
  assert.ok(Array.isArray(TextSanitizer.ALLOWED_CONTEXT_KINDS))
  assert.ok(TextSanitizer.ALLOWED_CONTEXT_KINDS.includes('widget'), 'ALLOWED_CONTEXT_KINDS must include widget')

  // All legacy exports remain intact (zero deletions)
  for (const sym of [
    'VISUAL_BRIEF_SCHEMA_VERSION',
    'VISUAL_BRIEF_LIMITS',
    'validateVisualBrief',
    'markdownToVisualBrief',
    'parseMarkdownToBrief',
    'briefToMarkdown',
    'sanitizeBriefUserNoteText',
    'normalizeBriefUserNotes',
    'detectApprovalReceiptJargon',
    'sanitizeCanvasContext',
  ]) {
    assert.ok(sym in BriefSchemaSys, `EGDeskBriefSchema.sys.mjs missing export: ${sym}`)
    assert.ok(sym in BriefSchemaHelper, `egdesk-brief-schema.mjs missing export: ${sym}`)
  }

  // Construct test secrets dynamically (zero raw secret literals in source)
  const fakeAiza = ['AI', 'zaSy', 'Wave45TestKey0123456789abc'].join('')
  const fakeAizaLower = ['ai', 'zaSy', 'LowerKey0123456789abcdefg'].join('')
  const fakeYa29 = ['ya', '29.', 'a0AfH6SMCW45Token1234567890'].join('')
  const fakeRefresh = ['1/', '/0g', 'Wave45RefreshToken1234567890'].join('')
  const fakeSk = ['sk', '-proj-', 'Wave45SecretKey1234567890'].join('')
  const fakeCookie = ['Set-', 'Cookie: ', 'eg_sid=supersecret_cookie_99'].join('')
  const nfdPw = '비밀번호'.normalize('NFD')
  const koNfc = ['비밀번호', ': ', 'TopSecretKo99'].join('')
  const koNfd = `${nfdPw}: NfdSecretKo88`
  const koApi = ['API 키', '=', 'koApiSecret777'].join('')
  const gate120A = '13,579토큰: PG'
  const gate120B = '10만토큰: 완료'

  const coercionTrap = { [Symbol.toPrimitive]() { throw new Error('coerce-trap') } }
  const input = {
    board: {
      id: 'board-w45',
      title: `Sprint ${fakeYa29} ${koNfc} ${gate120A} \uD800`,
    },
    cards: [
      {
        cardId: 'wgt-1',
        kind: 'widget',
        title: `Chart ${fakeAiza} ${fakeRefresh} \uDC00`,
        host: 'github.com:443/org/repo',
        pinned: true,
      },
      {
        cardId: 'br-1',
        kind: 'browser',
        title: `${fakeAizaLower} ${fakeCookie} ${koNfd}`,
        url: 'https://user:pass@docs.example.com/private/path?token=xyz',
      },
      {
        cardId: 'auth-1',
        kind: 'browser',
        title: `${fakeSk} ${koApi} ${gate120B}`,
        url: 'https://accounts.google.com/signin',
      },
      {
        cardId: 'trap-1',
        kind: coercionTrap,
        title: 'Emoji clip ' + 'x'.repeat(108) + '🚀tail',
        host: 'javascript:alert(1)',
      },
      {
        cardId: 'bad-host-1',
        kind: 'memo',
        title: 'Userinfo host test',
        host: 'admin:secret@evil.example/path',
      },
    ],
    capturedAt: 1700000000000,
  }

  for (const [name, fn] of [
    ['EGDeskTextSanitizer', TextSanitizer.sanitizeCanvasContext],
    ['EGDeskBriefSchema', BriefSchemaSys.sanitizeCanvasContext],
    ['egdesk-brief-schema', BriefSchemaHelper.sanitizeCanvasContext],
  ]) {
    const ctx = fn(input)
    assert.equal(ctx.ok, true, `${name}: ok`)
    assert.equal(ctx.available, true, `${name}: available`)
    assert.equal(ctx.cards.length, 5, `${name}: 5 cards`)
    assert.equal(ctx.cards[0].kind, 'widget', `${name}: preserves widget kind`)
    assert.equal(ctx.cards[0].host, 'github.com', `${name}: strips port & path`)
    assert.equal(ctx.cards[0].pinned, true, `${name}: preserves pinned`)
    assert.equal(ctx.cards[1].host, 'docs.example.com', `${name}: extracts public host from credential URL`)
    assert.equal(ctx.cards[2].host, undefined, `${name}: strips sensitive accounts.google.com host`)
    assert.equal(ctx.cards[3].kind, 'card', `${name}: coercion-trap kind falls back to card`)
    assert.equal(ctx.cards[3].host, undefined, `${name}: strips javascript: scheme`)
    assert.equal(ctx.cards[4].host, undefined, `${name}: strips userinfo host`)

    const serialized = JSON.stringify(ctx)
    for (const secret of [
      fakeAiza,
      fakeAizaLower,
      fakeYa29,
      fakeRefresh,
      fakeSk,
      'supersecret_cookie_99',
      'TopSecretKo99',
      'NfdSecretKo88',
      'koApiSecret777',
      'user:pass',
    ]) {
      assert.equal(serialized.includes(secret), false, `${name}: leaked secret ${secret}`)
    }
    assert.ok(ctx.board.title.includes(gate120A), `${name}: Gate 120 numeric token label preserved`)
    assert.ok(ctx.cards[2].title.includes(gate120B), `${name}: Gate 120 만토큰 label preserved`)
    assert.equal(allStringsWellFormed(ctx), true, `${name}: all output strings must be well-formed UTF-16`)

    // Getter-trap resilience
    const throwingObj = { get cards() { throw new Error('getter-trap-boom') } }
    const trapped = fn(throwingObj)
    assert.deepEqual(trapped, { ok: false, available: false, board: null, cards: [], capturedAt: null })
    const throwingProxy = new Proxy({}, { get() { throw new Error('proxy-trap-boom') } })
    assert.deepEqual(fn(throwingProxy), { ok: false, available: false, board: null, cards: [], capturedAt: null })

    // NUL-byte smuggling inside AIza & Korean secret label + null-prototype object safety
    const nulSmuggled = fn({
      board: { id: 'b-nul', title: `AI\x00zaSyWave45SmuggledKey12345678 비밀\x00번호: SmuggledKoPass99` },
      cards: [{ cardId: 'c-np', kind: 'widget', title: Object.create(null), host: Object.create(null) }],
    })
    assert.equal(nulSmuggled.ok, true)
    assert.equal(nulSmuggled.board.title.includes('Wave45SmuggledKey'), false, `${name}: NUL-smuggled AIza must be redacted`)
    assert.equal(nulSmuggled.board.title.includes('SmuggledKoPass99'), false, `${name}: NUL-smuggled Korean secret must be redacted`)
    assert.equal(nulSmuggled.cards[0].title, 'c-np')
  }
})

// ============================================================================
// DELIVERABLE 2: Persistent Broker Audit Receipts + HTTP Endpoints
// ============================================================================

test('D2: broker persists audit-receipts.jsonl (0600) across cold restart, recovers corrupt lines, blocks symlinks/loose perms, compacts atomically, and serves /v1/vpc/receipts', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w45-d2-')
  const dataDir = path.join(root, 'data')
  const leasedDir = path.join(root, 'leased')
  fs.mkdirSync(leasedDir, { mode: 0o700 })

  const fakeSk = ['sk', '-ant-api03-', 'Wave45BrokerSecret123456'].join('')
  const sampleFile = path.join(leasedDir, 'q4-report.txt')
  fs.writeFileSync(sampleFile, `Q4 report secret=${fakeSk} path=/Users/owner/private/tax.pdf`, { mode: 0o600 })
  const outsideFile = path.join(root, 'secret-outside.txt')
  fs.writeFileSync(outsideFile, 'TOP SECRET OUTSIDE', { mode: 0o600 })

  const registry = openVpcSessionRegistry({ dataDir })
  const sessionA = registry.createSession({
    vpcId: 'vpc:w45-alpha',
    label: 'Alpha Research',
    agentProfileId: 'researcher',
    computeAccount: 'acct:alpha',
    lease: {
      allowTools: ['file_read', 'board_read'],
      allowPaths: [leasedDir],
      allowBoardIds: ['board-pub'],
    },
  })
  const sessionB = registry.createSession({
    vpcId: 'vpc:w45-beta',
    label: 'Beta Research',
    agentProfileId: 'researcher',
    computeAccount: 'acct:beta',
    lease: {
      allowTools: ['file_read'],
      allowPaths: [leasedDir],
    },
  })

  const broker1 = createOwnerResourceBroker({
    registry,
    deskInspector: ({ boardId }) => ({
      boardId,
      title: 'Public Q4 Board',
      cards: [{ cardId: 'c1', boardId, title: 'Summary' }],
    }),
  })
  assert.equal(typeof broker1.receiptsPath, 'string', 'broker should auto-derive receiptsPath')
  assert.ok(broker1.receiptsPath.endsWith('audit-receipts.jsonl'))

  const r1 = await broker1.executeFeed({
    vpcId: sessionA.vpcId,
    leaseRevision: sessionA.leaseRevision,
    tool: 'file_read',
    params: { path: sampleFile },
  })
  assert.equal(r1.ok, true)
  assert.equal(r1.redacted, true)

  const r2 = await broker1.executeFeed({
    vpcId: sessionA.vpcId,
    leaseRevision: sessionA.leaseRevision,
    tool: 'board_read',
    params: { boardId: 'board-pub' },
  })
  assert.equal(r2.ok, true)

  const r3 = await broker1.executeFeed({
    vpcId: sessionB.vpcId,
    leaseRevision: sessionB.leaseRevision,
    tool: 'file_read',
    params: { path: outsideFile },
  })
  assert.equal(r3.ok, false)
  assert.equal(r3.code, 'PATH_NOT_PERMITTED')

  // Verify persisted file permissions (0600), zero raw content/path/secret leaks, and vpcDir hygiene
  assert.equal(fs.existsSync(broker1.receiptsPath), true)
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(broker1.receiptsPath).mode & 0o777, 0o600, 'audit-receipts.jsonl must be 0600')
    assert.equal(fs.lstatSync(path.dirname(broker1.receiptsPath)).mode & 0o777, 0o700, 'parent dir must be 0700')
  }
  assert.deepEqual(fs.readdirSync(registry.vpcDir), ['registry.json'], 'reg.vpcDir must remain cleanly registry.json only')

  const diskRaw = fs.readFileSync(broker1.receiptsPath, 'utf8')
  assert.equal(diskRaw.includes('Q4 report'), false, 'receipts must never store raw file contents')
  assert.equal(diskRaw.includes(fakeSk), false, 'receipts must never store secrets')
  assert.equal(diskRaw.includes('/Users/owner'), false, 'receipts must never store raw host paths')
  assert.equal(diskRaw.includes(root), false, 'receipts must never store host tmp path')
  assert.equal(diskRaw.includes('secret-outside.txt'), false, 'denied outside path basename must not leak')

  // Append a corrupt partial line & invalid object line, then verify cold-restart broker recovers cleanly
  fs.appendFileSync(broker1.receiptsPath, '{"truncated": true\n{"notAReceipt": 123}\n')
  const broker2 = createOwnerResourceBroker({ registry })
  const transport2 = createLocalLoopbackBrokerTransport(broker2)
  assert.equal(typeof transport2.getAuditReceipts, 'function', 'loopback transport must expose getAuditReceipts')
  const reloadedAll = transport2.getAuditReceipts({ limit: 50 })
  assert.equal(reloadedAll.length, 3, 'cold-restarted broker must recover all 3 valid receipts')
  assert.equal(reloadedAll[0].receiptId, r1.receipt.receiptId)
  assert.equal(reloadedAll[1].receiptId, r2.receipt.receiptId)
  assert.equal(reloadedAll[2].receiptId, r3.receipt.receiptId)
  assert.equal(reloadedAll[0].targetLabel, 'q4-report.txt')
  assert.equal(reloadedAll[1].boardId, 'board-pub')

  // HTTP endpoints: GET /v1/vpc/receipts & GET /v1/vpc/sessions/:id/receipts
  const srv = await startVpcTestServer(t, { registry, broker: broker2, dataDir })

  const allRes = await srv.request('GET', '/v1/vpc/receipts')
  assert.equal(allRes.status, 200)
  assert.equal(allRes.json.ok, true)
  assert.equal(allRes.json.total, 3)
  assert.equal(allRes.json.receipts.length, 3)
  assert.equal(allRes.text.includes(root), false, 'HTTP receipts must never leak host path')

  const limitedRes = await srv.request('GET', '/v1/vpc/receipts?limit=2')
  assert.equal(limitedRes.status, 200)
  assert.equal(limitedRes.json.receipts.length, 2)
  assert.equal(limitedRes.json.total, 3)
  assert.equal(limitedRes.json.receipts[1].receiptId, r3.receipt.receiptId)

  const filteredRes = await srv.request('GET', `/v1/vpc/receipts?vpcId=${encodeURIComponent(sessionA.vpcId)}&limit=9999`)
  assert.equal(filteredRes.status, 200)
  assert.equal(filteredRes.json.total, 2)
  assert.equal(filteredRes.json.receipts.length, 2)
  assert.ok(filteredRes.json.receipts.every(item => item.vpcId === sessionA.vpcId))

  const badVpcQuery = await srv.request('GET', '/v1/vpc/receipts?vpcId=not-a-vpc')
  assert.equal(badVpcQuery.status, 400)
  assert.equal(badVpcQuery.json.code, 'INVALID_VPC_ID')

  const badMethodAll = await srv.request('POST', '/v1/vpc/receipts', {})
  assert.equal(badMethodAll.status, 405)

  const sessARes = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(sessionA.vpcId)}/receipts?limit=10`)
  assert.equal(sessARes.status, 200)
  assert.equal(sessARes.json.ok, true)
  assert.equal(sessARes.json.vpcId, sessionA.vpcId)
  assert.equal(sessARes.json.receipts.length, 2)

  const unknownSessRes = await srv.request('GET', '/v1/vpc/sessions/vpc%3Adoes-not-exist/receipts')
  assert.equal(unknownSessRes.status, 404)
  assert.equal(unknownSessRes.json.code, 'VPC_NOT_FOUND')

  const badMethodSess = await srv.request('POST', `/v1/vpc/sessions/${encodeURIComponent(sessionA.vpcId)}/receipts`, {})
  assert.equal(badMethodSess.status, 405)

  // Symlink & loose-mode refusal on custom receiptsPath
  const customDir = path.join(root, 'custom-audit')
  fs.mkdirSync(customDir, { mode: 0o700 })
  const decoyTarget = path.join(root, 'decoy.txt')
  fs.writeFileSync(decoyTarget, 'DO NOT TOUCH', { mode: 0o600 })
  const symlinkPath = path.join(customDir, 'sym-receipts.jsonl')
  fs.symlinkSync(decoyTarget, symlinkPath)
  assert.throws(
    () => createOwnerResourceBroker({ registry, receiptsPath: symlinkPath }),
    (err) => err?.code === 'INVALID_STORE_SCOPE',
    'symlinked receiptsPath must be refused',
  )
  assert.equal(fs.readFileSync(decoyTarget, 'utf8'), 'DO NOT TOUCH')

  if (process.platform !== 'win32') {
    const loosePath = path.join(customDir, 'loose-receipts.jsonl')
    fs.writeFileSync(loosePath, '', { mode: 0o644 })
    assert.throws(
      () => createOwnerResourceBroker({ registry, receiptsPath: loosePath }),
      (err) => err?.code === 'INVALID_STORE_SCOPE',
      'group/world-readable receiptsPath (0644) must be refused',
    )
  }

  // Atomic compaction past 6,000 lines keeps file bounded <= 5,000 lines with 0 leftover .tmp files
  const compactPath = path.join(customDir, 'compact-receipts.jsonl')
  const seedLines = []
  for (let i = 0; i < 6005; i += 1) {
    seedLines.push(JSON.stringify({
      receiptId: `rcpt-seed-${i}`,
      vpcId: sessionA.vpcId,
      resourceHost: OWNER_HOST_ID,
      tool: 'file_read',
      ok: true,
      code: 'OK',
      bytesFed: 42,
      redacted: false,
      ts: 1700000000000 + i,
    }))
  }
  fs.writeFileSync(compactPath, seedLines.join('\n') + '\n', { mode: 0o600 })
  const compactBroker = createOwnerResourceBroker({ registry, receiptsPath: compactPath })
  assert.equal(compactBroker.getAuditReceipts({ limit: 5000 }).length, 5000)
  const triggerFeed = await compactBroker.executeFeed({
    vpcId: sessionA.vpcId,
    leaseRevision: sessionA.leaseRevision,
    tool: 'file_read',
    params: { path: sampleFile },
  })
  assert.equal(triggerFeed.ok, true)
  const compactedLines = fs.readFileSync(compactPath, 'utf8').trim().split('\n')
  assert.equal(compactedLines.length, 5000, 'compacted JSONL must stay bounded at ring cap 5000')
  assert.equal(JSON.parse(compactedLines.at(-1)).receiptId, triggerFeed.receipt.receiptId)
  assert.equal(fs.readdirSync(customDir).some(name => name.endsWith('.tmp')), false, 'zero leftover .tmp files')
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(compactPath).mode & 0o777, 0o600, 'compacted JSONL must preserve 0600 mode')
  }

  // Runtime symlink swap after init must refuse write without touching decoy target
  const swapPath = path.join(customDir, 'swap-receipts.jsonl')
  const swapBroker = createOwnerResourceBroker({ registry, receiptsPath: swapPath })
  fs.symlinkSync(decoyTarget, swapPath)
  await assert.rejects(
    () => swapBroker.executeFeed({
      vpcId: sessionA.vpcId,
      leaseRevision: sessionA.leaseRevision,
      tool: 'file_read',
      params: { path: sampleFile },
    }),
    (err) => err?.code === 'INVALID_STORE_SCOPE',
    'runtime symlink swap on receiptsPath must fail closed without following symlink',
  )
  assert.equal(fs.readFileSync(decoyTarget, 'utf8'), 'DO NOT TOUCH')

  // persistReceipts: false writes nothing
  const noPersistPath = path.join(customDir, 'disabled.jsonl')
  const memBroker = createOwnerResourceBroker({ registry, receiptsPath: noPersistPath, persistReceipts: false })
  await memBroker.executeFeed({
    vpcId: sessionA.vpcId,
    leaseRevision: sessionA.leaseRevision,
    tool: 'file_read',
    params: { path: sampleFile },
  })
  assert.equal(fs.existsSync(noPersistPath), false)
})

// ============================================================================
// DELIVERABLE 3: VPC Isolated Thread History Viewer & Isolated VPC Chat Append
// ============================================================================

test('D3: POST /v1/vpc/sessions/:id/chat/messages & GET /v1/vpc/sessions/:id/threads/:threadId/history isolate owner DB, read migrated 130-thread schema, enforce active-only writes, and honor P15 purge notice', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w45-d3-')
  const dataDir = path.join(root, 'data')
  const ownerChatDir = path.join(root, 'owner-chat')
  fs.mkdirSync(ownerChatDir, { recursive: true, mode: 0o700 })

  // 1. Seed a realistic owner chat DB (egdesk-chat-store.mjs V5 schema) with owner threads + migrated QA threads
  const ownerScope = 'local-desktop-v1'
  const ownerStore = openChatStore({ dataDir: ownerChatDir, ownerScope })
  const ownerDbPath = path.join(ownerChatDir, `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`)
  const baseTs = Date.parse('2026-11-28T00:00:00.000Z')
  ownerStore.createConversation({
    clientThreadId: 'owner-personal-1',
    title: 'Owner Personal Planning',
    createdAt: baseTs + 10_000_000,
  })
  ownerStore.acceptRequest({
    clientThreadId: 'owner-personal-1',
    requestId: 'req-owner-1',
    fingerprint: 'fp-owner-1',
    ts: baseTs + 10_000_500,
    localMessageId: 'lm-owner-1',
    message: { role: 'user', text: 'Owner private note: do not touch' },
  })

  // Seed a migrated legacy QA thread with both user + assistant messages (real migrated 130-thread schema)
  const migratedTid = 'thr-legacy-qa-001'
  ownerStore.createConversation({
    clientThreadId: migratedTid,
    title: 'Legacy QA Thread #1',
    createdAt: baseTs + 60_000,
  })
  ownerStore.acceptRequest({
    clientThreadId: migratedTid,
    requestId: 'req-qa-1',
    fingerprint: 'fp-qa-1',
    ts: baseTs + 60_500,
    localMessageId: 'lm-qa-u1',
    message: { role: 'user', text: 'Legacy QA prompt: verify migration history /Users/owner/secret.txt' },
  })
  ownerStore.appendMessage({
    clientThreadId: migratedTid,
    eventKey: 'evt-qa-a1',
    ts: baseTs + 61_500,
    localMessageId: 'lm-qa-a1',
    localRunId: 'lr-qa-1',
    requestId: 'req-qa-1',
    message: { role: 'assistant', text: 'Migration verified cleanly with token=supersecret_token_99', status: 'complete', phase: 'final_answer' },
  })
  ownerStore.bindNative({
    clientThreadId: migratedTid,
    conversationId: 'native-qa-001',
    engineId: 'codex',
    localMessageId: 'lm-qa-a1',
    messageId: 'native-msg-qa-1',
  })
  ownerStore.close()

  const registry = openVpcSessionRegistry({ dataDir })
  const backupDir = path.join(root, 'backups')
  fs.mkdirSync(backupDir, { mode: 0o700 })

  // Migrate legacy QA thread into archived VPC `vpc:legacy-qa-202611`
  const migrated = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    registry,
    vpcId: 'vpc:legacy-qa-202611',
    predicate: (thr) => thr.clientThreadId.startsWith('thr-legacy-qa-'),
    dryRun: false,
    backupDir,
  })
  assert.equal(migrated.migrated, true)
  assert.equal(migrated.matchedThreadCount, 1)

  // Snapshot owner DB hash AFTER migration and BEFORE any active VPC chat writes
  const ownerHashBefore = createHash('sha256').update(fs.readFileSync(ownerDbPath)).digest('hex')

  // Create active, revoked, expired, and soon-to-be-purged VPC sessions
  const activeVpc = registry.createSession({
    vpcId: 'vpc:w45-chat-active',
    label: 'Active Chat VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:active',
  })
  const revokedVpc = registry.createSession({
    vpcId: 'vpc:w45-chat-revoked',
    label: 'Revoked Chat VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:revoked',
  })
  registry.revokeLease(revokedVpc.vpcId, { reason: 'owner_revoked' })

  const expiredVpc = registry.createSession({
    vpcId: 'vpc:w45-chat-expired',
    label: 'Expired Chat VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:expired',
    lease: { expiresAt: 1000 },
  })

  const purgeVpc = registry.createSession({
    vpcId: 'vpc:w45-chat-purge',
    label: 'Purgeable Chat VPC',
    agentProfileId: 'coder',
    computeAccount: 'acct:purge',
  })

  const broker = createOwnerResourceBroker({ registry })
  const srv = await startVpcTestServer(t, {
    registry,
    broker,
    dataDir,
    getOwnerChatDbPath: () => ownerDbPath,
  })

  // 2. Read migrated archived thread history (strictly read-only, real 130-thread schema!)
  const archivedDbPath = registry.resolveTranscriptPath('vpc:legacy-qa-202611')
  const archivedMtimeBefore = fs.statSync(archivedDbPath).mtimeMs
  const histArchived = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent('vpc:legacy-qa-202611')}/threads/${encodeURIComponent(migratedTid)}/history`,
  )
  assert.equal(histArchived.status, 200)
  assert.equal(histArchived.json.ok, true)
  assert.equal(histArchived.json.vpcId, 'vpc:legacy-qa-202611')
  assert.equal(histArchived.json.status, 'archived')
  assert.equal(histArchived.json.readOnly, true)
  assert.equal(histArchived.json.isolationNotice, VPC_ISOLATION_NOTICE)
  assert.equal(histArchived.json.thread.clientThreadId, migratedTid)
  assert.equal(histArchived.json.messages.length, 2)
  assert.equal(histArchived.json.messages[0].role, 'user')
  assert.equal(histArchived.json.messages[0].text.includes('/Users/owner/secret.txt'), false, 'host path redacted')
  assert.equal(histArchived.json.messages[1].role, 'assistant')
  assert.equal(histArchived.json.messages[1].messageId, 'native-msg-qa-1')
  assert.equal(histArchived.json.messages[1].text.includes('supersecret_token_99'), false, 'secret redacted')
  assert.equal(fs.statSync(archivedDbPath).mtimeMs, archivedMtimeBefore, 'archived DB opened strictly read-only')

  // History limit cap works
  const histCapped = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent('vpc:legacy-qa-202611')}/threads/${encodeURIComponent(migratedTid)}/history?limit=1`,
  )
  assert.equal(histCapped.status, 200)
  assert.equal(histCapped.json.messages.length, 1)

  // 3. POST /v1/vpc/sessions/:id/chat/messages on active VPC creates isolated 0600 vpc-<slug>.sqlite
  const post1 = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    {
      threadId: 'vpc-thr-1',
      title: 'Q4 설계 토론',
      role: 'user',
      text: '안녕하세요, 격리된 가상 PC 대화입니다.',
    },
  )
  assert.equal(post1.status, 201)
  assert.equal(post1.json.ok, true)
  assert.equal(post1.json.vpcId, activeVpc.vpcId)
  assert.equal(post1.json.threadId, 'vpc-thr-1')
  assert.equal(typeof post1.json.messageId, 'string')
  assert.equal(post1.json.isolatedStoreFilename, 'vpc-w45-chat-active.sqlite')
  assert.equal(post1.json.message.role, 'user')
  assert.equal(post1.json.message.text, '안녕하세요, 격리된 가상 PC 대화입니다.')
  assert.equal(post1.text.includes(root), false, 'HTTP chat response must never leak raw host path')

  const activeDbPath = registry.resolveTranscriptPath(activeVpc.vpcId)
  assert.equal(fs.existsSync(activeDbPath), true)
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(activeDbPath).mode & 0o777, 0o600, 'isolated vpc sqlite must be 0600')
  }

  // Append assistant turn to same thread
  const post2 = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    {
      threadId: 'vpc-thr-1',
      role: 'assistant',
      text: '확인했습니다. 소유자 대화 DB에는 전혀 기록되지 않습니다.',
    },
  )
  assert.equal(post2.status, 201)
  assert.equal(post2.json.threadId, 'vpc-thr-1')
  assert.equal(post2.json.message.seq, 2)

  // Auto-generated threadId when omitted
  const postAuto = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    {
      role: 'user',
      text: '자동 생성 스레드 테스트',
    },
  )
  assert.equal(postAuto.status, 201)
  assert.match(postAuto.json.threadId, /^vpc-/)

  // Verify GET /threads and GET /threads/:threadId/history read back both turns cleanly
  const listActive = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads`)
  assert.equal(listActive.status, 200)
  assert.equal(listActive.json.threads.length, 2)

  const histActive = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads/vpc-thr-1/history`,
  )
  assert.equal(histActive.status, 200)
  assert.equal(histActive.json.readOnly, false)
  assert.equal(histActive.json.messages.length, 2)
  assert.equal(histActive.json.messages[0].role, 'user')
  assert.equal(histActive.json.messages[1].role, 'assistant')

  // Verify ZERO touch on pc:owner chat database!
  const ownerHashAfter = createHash('sha256').update(fs.readFileSync(ownerDbPath)).digest('hex')
  assert.equal(ownerHashAfter, ownerHashBefore, 'Owner chat SQLite must remain byte-for-byte untouched!')
  const ownerReopened = openChatStore({ dataDir: ownerChatDir, ownerScope: 'local-desktop-v1' })
  assert.equal(ownerReopened.listConversations().threads.length, 1)
  assert.equal(ownerReopened.listConversations().threads[0].clientThreadId, 'owner-personal-1')
  ownerReopened.close()

  // 4. Strict 403 rejection on archived, revoked, expired, and purged sessions
  for (const [label, vpcId] of [
    ['archived', 'vpc:legacy-qa-202611'],
    ['revoked', revokedVpc.vpcId],
    ['expired', expiredVpc.vpcId],
  ]) {
    const denied = await srv.request(
      'POST',
      `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/chat/messages`,
      { role: 'user', text: `should fail on ${label}` },
    )
    assert.equal(denied.status, 403, `${label} session must return 403`)
    assert.ok(
      ['VPC_SESSION_NOT_ACTIVE', 'VPC_SESSION_READ_ONLY'].includes(denied.json.code),
      `${label} code=${denied.json.code}`,
    )
  }

  // Seed and then purge purgeVpc -> POST returns 403, GET history returns 200 with purged:true + P15 notice
  const postBeforePurge = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(purgeVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-ephemeral', role: 'user', text: '곧 정리될 대화' },
  )
  assert.equal(postBeforePurge.status, 201)
  registry.purgeTranscripts(purgeVpc.vpcId, { reason: 'cleanup_test' })

  const postAfterPurge = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(purgeVpc.vpcId)}/chat/messages`,
    { threadId: 'thr-ephemeral', role: 'user', text: '정리 후 쓰기 시도' },
  )
  assert.equal(postAfterPurge.status, 403)
  assert.ok(['VPC_SESSION_NOT_ACTIVE', 'VPC_SESSION_READ_ONLY'].includes(postAfterPurge.json.code))

  const histPurged = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(purgeVpc.vpcId)}/threads/thr-ephemeral/history`,
  )
  assert.equal(histPurged.status, 200)
  assert.equal(histPurged.json.ok, true)
  assert.equal(histPurged.json.purged, true)
  assert.equal(histPurged.json.status, 'purged')
  assert.equal(histPurged.json.notice, VPC_PURGED_SOURCE_NOTICE)
  assert.deepEqual(histPurged.json.messages, [])

  // 5. Input validation negative controls (empty text, >32KB text, invalid role, prototype pollution, unsafe threadId)
  const emptyText = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    { role: 'user', text: '   \n\t  ' },
  )
  assert.equal(emptyText.status, 400)

  const hugeText = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    { role: 'user', text: 'A'.repeat(32 * 1024 + 10) },
  )
  assert.ok(hugeText.status === 400 || hugeText.status === 413, `expected 400/413, got ${hugeText.status}`)

  const badRole = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    { role: 'system', text: 'nope' },
  )
  assert.equal(badRole.status, 400)

  const protoAttack = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    '{"__proto__":{"w45Polluted":true},"role":"user","text":"hello"}',
  )
  assert.equal(protoAttack.status, 400)
  assert.equal(({}).w45Polluted, undefined)

  const badTidPost = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/chat/messages`,
    { threadId: '../escape', role: 'user', text: 'nope' },
  )
  assert.equal(badTidPost.status, 400)

  const tooLongTid = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads/${'a'.repeat(161)}/history`,
  )
  assert.equal(tooLongTid.status, 400)

  const traversalTid = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads/${encodeURIComponent('foo..bar')}/history`,
  )
  assert.equal(traversalTid.status, 400)

  const unknownTid = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads/nonexistent-thread/history`,
  )
  assert.equal(unknownTid.status, 404)

  // 6. Events-only schema fallback (when messages table has no rows, reads events table cleanly)
  const eventsOnlyVpc = registry.createSession({
    vpcId: 'vpc:w45-events-only',
    label: 'Events Only VPC',
    agentProfileId: 'qa',
    computeAccount: 'acct:ev',
  })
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
        last_seq INTEGER NOT NULL DEFAULT 0,
        coverage_json TEXT NOT NULL
      );
      CREATE TABLE events (
        local_conversation_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event TEXT NOT NULL,
        ts INTEGER NOT NULL,
        local_message_id TEXT,
        details_json TEXT NOT NULL,
        message_json TEXT
      );
    `)
    evDb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'lc-ev-1', 'thr-ev-1', 'Events Fallback Thread', 1000, 2000, 2, '{}',
    )
    evDb.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'lc-ev-1', 1, 'message.accepted', 1001, 'lm-1', '{}', JSON.stringify({ role: 'user', text: '이벤트 기반 질문' }),
    )
    evDb.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'lc-ev-1', 2, 'message.completed', 1002, 'lm-2', JSON.stringify({ role: 'assistant', text: '이벤트 기반 답변' }), null,
    )
  } finally {
    evDb.close()
  }
  fs.chmodSync(evDbPath, 0o600)

  const evHist = await srv.request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(eventsOnlyVpc.vpcId)}/threads/thr-ev-1/history`,
  )
  assert.equal(evHist.status, 200)
  assert.equal(evHist.json.messages.length, 2)
  assert.equal(evHist.json.messages[0].text, '이벤트 기반 질문')
  assert.equal(evHist.json.messages[1].text, '이벤트 기반 답변')

  // 7. Symlinked VPC SQLite refused on POST chat/messages
  const symVpc = registry.createSession({
    vpcId: 'vpc:w45-sym-chat',
    label: 'Symlink Trap VPC',
    agentProfileId: 'qa',
    computeAccount: 'acct:sym',
  })
  const symDecoy = path.join(root, 'chat-decoy.sqlite')
  fs.writeFileSync(symDecoy, 'UNTOUCHED', { mode: 0o600 })
  fs.symlinkSync(symDecoy, path.join(registry.chatDir, `vpc-${symVpc.slug}.sqlite`))
  const symPost = await srv.request(
    'POST',
    `/v1/vpc/sessions/${encodeURIComponent(symVpc.vpcId)}/chat/messages`,
    { role: 'user', text: 'must refuse symlink' },
  )
  assert.ok(symPost.status >= 400 && symPost.status < 500)
  assert.equal(fs.readFileSync(symDecoy, 'utf8'), 'UNTOUCHED')

  // 8. Zero FD leaks across 25 repeated read/write calls
  const fdsBefore = countOpenFds()
  for (let i = 0; i < 25; i += 1) {
    const r = await srv.request(
      'GET',
      `/v1/vpc/sessions/${encodeURIComponent(activeVpc.vpcId)}/threads/vpc-thr-1/history`,
    )
    assert.equal(r.status, 200)
  }
  const fdsAfter = countOpenFds()
  if (fdsBefore >= 0 && fdsAfter >= 0) {
    assert.ok(fdsAfter - fdsBefore <= 4, `FD leak detected: before=${fdsBefore}, after=${fdsAfter}`)
  }
})

// ============================================================================
// DELIVERABLE 4: Ontology HTTP Live `vpcSources` Projection
// ============================================================================

test('D4: GET /ontology/graph projects live vpcSources (active -> archived -> purged P15 notice) without leaking transcriptStorePath and stays byte-identical when unused', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w45-d4-')
  const profilePath = path.join(root, 'profile-w45')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(profilePath, { mode: 0o700 })
  fs.writeFileSync(path.join(profilePath, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  fs.mkdirSync(path.join(profilePath, 'chrome', 'resources', 'ontology'), { recursive: true, mode: 0o755 })
  fs.writeFileSync(path.join(profilePath, 'chrome', 'resources', 'ontology', 'graph.json'), BUNDLED_ONTOLOGY_GRAPH, { mode: 0o600 })

  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  t.after(() => { try { store.close() } catch {} })

  const authHeaders = {
    'x-egdesk-ontology-profile': binding.profileId,
    'x-egdesk-ontology-token': binding.token,
  }

  // Setup VPC registry + create active session + seed its sqlite file so resolveVpcOntologySource sees it as available
  const registry = openVpcSessionRegistry({ dataDir })
  const vpc = registry.createSession({
    vpcId: 'vpc:w45-onto-src',
    label: 'Ontology Source VPC',
    agentProfileId: 'analyst',
    computeAccount: 'acct:analyst',
    lease: { allowTools: ['ontology_propose'] },
  })
  fs.writeFileSync(registry.resolveTranscriptPath(vpc.vpcId), 'sqlite-stub', { mode: 0o600 })

  // Propose a real fact from VPC into owner ontology store
  const proposed = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore: store,
    fact: {
      newConcept: { label: 'Wave45 VPC 출처', body: '가상 PC에서 제안된 테스트 개념' },
      label: '출처 추적 테스트',
      text: '가상 PC 세션에서 제안된 검증 사실',
    },
    transcriptRef: { clientThreadId: 'thr-onto-1', seq: 3 },
  })
  assert.equal(proposed.ok, true)

  // 1. Without resolveVpcSource callback: backward-compatible (no vpcSources key)
  let currentHandler = null
  const server = createServer((req, res) => void currentHandler(req, res, new URL(req.url, 'http://127.0.0.1')))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  currentHandler = createOntologyHttpHandler({
    binding,
    store,
    runtime: inspectSqliteRuntime(),
    port,
  })
  const noCallbackRes = await fetch(`${baseUrl}/ontology/graph`, { headers: authHeaders })
  assert.equal(noCallbackRes.status, 200)
  const noCallbackGraph = await noCallbackRes.json()
  assert.equal('vpcSources' in noCallbackGraph, false, 'vpcSources must be omitted when resolveVpcSource is not configured')

  // 2. With resolveVpcSource callback: active -> archived -> purged transitions reflect live!
  const resolveVpcSource = ({ originHost, resourceHost, transcriptRef }) => {
    const resolved = resolveVpcOntologySource({ registry, originHost, transcriptRef })
    const sess = registry.getSession(originHost)
    return {
      ...resolved,
      resourceHost: sess?.resourceHost || resourceHost || OWNER_HOST_ID,
      label: sess?.label || null,
      archivedAt: sess?.archivedAt ?? null,
      purgedAt: sess?.transcriptsPurgedAt ?? resolved.purgedAt ?? null,
    }
  }
  currentHandler = createOntologyHttpHandler({
    binding,
    store,
    runtime: inspectSqliteRuntime(),
    port,
    resolveVpcSource,
  })

  // Phase A: active
  const activeRes = await fetch(`${baseUrl}/ontology/graph`, { headers: authHeaders })
  assert.equal(activeRes.status, 200)
  const activeText = await activeRes.text()
  const activeGraph = JSON.parse(activeText)
  assert.ok(activeGraph.vpcSources && activeGraph.vpcSources[vpc.vpcId])
  assert.equal(activeGraph.vpcSources[vpc.vpcId].originHost, vpc.vpcId)
  assert.equal(activeGraph.vpcSources[vpc.vpcId].resourceHost, OWNER_HOST_ID)
  assert.equal(activeGraph.vpcSources[vpc.vpcId].status, 'active')
  assert.equal(activeGraph.vpcSources[vpc.vpcId].label, 'Ontology Source VPC')
  assert.equal(activeGraph.vpcSources[vpc.vpcId].purgedAt, null)
  assert.equal(activeGraph.vpcSources[vpc.vpcId].archivedAt, null)
  assert.equal('transcriptStorePath' in activeGraph.vpcSources[vpc.vpcId], false)
  assert.equal(activeText.includes(registry.resolveTranscriptPath(vpc.vpcId)), false, 'raw transcriptStorePath must NEVER leak')

  // Phase B: archived
  registry.archiveSession(vpc.vpcId, { reason: 'done_research' })
  const archivedRes = await fetch(`${baseUrl}/ontology/graph`, { headers: authHeaders })
  assert.equal(archivedRes.status, 200)
  const archivedGraph = await archivedRes.json()
  assert.equal(archivedGraph.vpcSources[vpc.vpcId].status, 'archived')
  assert.equal(typeof archivedGraph.vpcSources[vpc.vpcId].archivedAt, 'number')

  // Phase C: purged -> immediate P15 notice!
  registry.purgeTranscripts(vpc.vpcId, { reason: 'owner_cleanup' })
  const purgedRes = await fetch(`${baseUrl}/ontology/graph`, { headers: authHeaders })
  assert.equal(purgedRes.status, 200)
  const purgedGraph = await purgedRes.json()
  assert.equal(purgedGraph.vpcSources[vpc.vpcId].status, 'purged')
  assert.equal(purgedGraph.vpcSources[vpc.vpcId].notice, VPC_PURGED_SOURCE_NOTICE)
  assert.equal(typeof purgedGraph.vpcSources[vpc.vpcId].purgedAt, 'number')
  assert.equal('transcriptStorePath' in purgedGraph.vpcSources[vpc.vpcId], false)

  // 3. Bounding to 200 unique VPC originHosts + fail-safe when callback throws + unsafe key guard
  const manyLogEntries = [
    { provenance: { originHost: 'vpc:__proto__' } },
    { provenance: { originHost: 'vpc:bad/path' } },
  ]
  for (let i = 0; i < 230; i += 1) {
    manyLogEntries.push({
      provenance: {
        originHost: `vpc:cap-${String(i).padStart(3, '0')}`,
        resourceHost: OWNER_HOST_ID,
        transcriptRef: { seq: i },
      },
    })
  }
  const mockGraph = { schemaVersion: 3, nodes: [], edges: [], membrainLog: manyLogEntries }
  const mockStore = { readGraph: () => mockGraph, status: () => ({ initialized: true }), integrity: () => ({ ok: true }) }
  let callbackCalls = 0
  currentHandler = createOntologyHttpHandler({
    binding,
    store: mockStore,
    runtime: inspectSqliteRuntime(),
    port,
    resolveVpcSource: ({ originHost }) => {
      callbackCalls += 1
      if (originHost === 'vpc:cap-005') throw new Error('transient lookup error')
      return {
        originHost,
        resourceHost: OWNER_HOST_ID,
        status: 'active',
        label: `Session ${originHost}`,
        transcriptStorePath: '/Users/secret/should-never-leak.sqlite',
      }
    },
  })

  const boundedRes = await fetch(`${baseUrl}/ontology/graph`, { headers: authHeaders })
  assert.equal(boundedRes.status, 200)
  const boundedText = await boundedRes.text()
  const boundedGraph = JSON.parse(boundedText)
  assert.equal(callbackCalls, 200, 'must bound unique vpc: originHost lookups to 200')
  assert.equal(Object.keys(boundedGraph.vpcSources).length, 199, 'throwing single entry skipped gracefully without breaking graph')
  assert.equal(boundedText.includes('/Users/secret/should-never-leak.sqlite'), false, 'must strip raw transcriptStorePath')
  assert.equal(({}).status, undefined)
})
