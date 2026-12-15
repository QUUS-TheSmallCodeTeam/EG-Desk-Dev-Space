// Round 2026-12-16 Lane `sec-helpers-wave6-1216` Pure-Node regression suite
// 파일명 임시 이름(승인 대기): apps/firefox-ui-demo/helper/egdesk-sec-helpers-wave6-1216.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

import {
  FILE_CHANGE_LIMITS, boundFileChanges, fileChangesFromGitPatch, hunksToUnified, mergeTurnChanges,
} from './egdesk-file-change.mjs'
import { createDecisionGeminiTier, createDecisionHttpHandler } from './egdesk-decision-http.mjs'
import { createContextHttpHandler } from './egdesk-context-http.mjs'
import { jointHttp, startJointServer } from './egdesk-joint-board-server.mjs'
import { JointError } from './egdesk-joint-board-store.mjs'
import {
  accessFailureScope, accountAccessState, normalizeNativeAuth, publicAccessFailure, publicAuthIdentityKey, usageRefreshDue,
} from './codex-auth-state.mjs'
import {
  MODEL_CATALOG_LIMIT, MODEL_CATALOG_MAX_PAGES, assertModelSelection, createModelCatalogSync,
  publicModelRow, publicModelRows, readCodexModelCatalog,
} from './codex-model-catalog.mjs'
import { createEGDeskGitCheckpoint } from './egdesk-git-checkpoint.mjs'
import {
  bridgeSourceFiles, bridgeSourceFilesAsync, createDeferredBridgeBuild, localModuleReferences, startBridgeBuild, waitForBridgeBuild,
} from './egdesk-bridge-build.mjs'
import { createHostActivity } from './egdesk-host-activity.mjs'
import { attachBoardVisual, validateBoardVisual } from './egdesk-board-visual-packet.mjs'
import {
  createBrowserOpenItems, openItemOf, openItemOptions, openItemQuestions, openItemSummary,
  optionQuestionName, readFromResolver, readOpenItem, settledNote,
} from './egdesk-browser-open-items.mjs'
import {
  conflictInput, conflictReceiptText, conflictTargetOptions, planConflict, priorFacts,
} from './egdesk-membrain-conflict.mjs'
import {
  BOARD_BIND_TALK_TEXT, askBoardBind, bindCandidates, bindInput, createBoardBindTalk, listBoardBindReceipts, undoable,
} from './egdesk-board-bind-talk.mjs'
import {
  PRESENCE_MIRROR, RUN_REQUESTER, RUN_REQUESTER_READ_PATH, createPresenceMirror, createPresenceMirrorHttpHandler,
  createRunRequesterHttpHandler, createRunRequesterReadHttpHandler, createRunRequesters, normalizePresenceRows,
} from './egdesk-presence-mirror.mjs'

const trap = Object.freeze({ toString: 1 })
const VALID_KEY = 'sk-proj-SYNTHETIC-TESTKEY-0123456789abcd'
const VALID_UUID = '00000000-0000-4000-8000-000000000001'
const FAKE_UUID = '-'.repeat(36)

function fakeReq(method, url, body, headers = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:39218', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

function fakeRes(extra = {}) {
  const res = {
    status: null,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader(name, value) {
      if (this.headersSent || this.writableEnded || this.destroyed) {
        throw Object.assign(new Error('Cannot set headers after they are sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
      }
      this.headers[name.toLowerCase()] = value
    },
    writeHead(status, headers = {}) {
      if (this.headersSent || this.writableEnded || this.destroyed) {
        throw Object.assign(new Error('Cannot write headers after they are sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
      }
      if (!Number.isInteger(status) || status < 100 || status > 999) {
        throw new RangeError(`Invalid status code: ${status}`)
      }
      this.status = status
      this.headersSent = true
      for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v
    },
    end(chunk) {
      this.body = chunk ?? ''
      this.writableEnded = true
    },
    ...extra,
  }
  return res
}

function makeTinyPng() {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = Uint32Array.from({ length: 256 }, (_, b) => {
    for (let i = 0; i < 8; i++) b = (b >>> 1) ^ ((b & 1) ? 0xedb88320 : 0)
    return b
  })
  const crc32 = buf => {
    let crc = 0xffffffff
    for (const byte of buf) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
    return (crc ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12)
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
  ihdr[9] = 6
  const rows = Buffer.from([0, 10, 20, 30, 255])
  const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
  return `data:image/png;base64,${png.toString('base64')}`
}

// ── 1. egdesk-file-change.mjs ───────────────────────────────────────────────

test('FC-01: hunksToUnified, fileChangesFromGitPatch, boundFileChanges and mergeTurnChanges enforce bounds, NUL/traversal safety and trap resilience', () => {
  // hunksToUnified rejects missing/invalid counts and traps without crashing or emitting 'undefined'.
  assert.equal(hunksToUnified([
    { oldStart: 1, newStart: 1, lines: ['+a'] },
    { oldStart: -1, oldLines: 1, newStart: 1, newLines: 1, lines: ['+a'] },
    { oldStart: 1, oldLines: trap, newStart: 1, newLines: 1, lines: ['+a'] },
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [trap] },
  ]), '')

  // fileChangesFromGitPatch blocks NUL in renameTo and traversal/absolute paths.
  const evilPatch = [
    'diff --git a/old.txt b/new.txt',
    'similarity index 100%',
    'rename from old.txt',
    'rename to "evil\\u0000name.txt"',
    'diff --git a/../escape.txt b/../escape.txt',
    '--- a/../escape.txt',
    '+++ b/../escape.txt',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    'diff --git a/good.txt b/good.txt',
    'rename from good.txt',
    'rename to ../outside.txt',
  ].join('\n')
  const parsed = fileChangesFromGitPatch(evilPatch)
  assert.deepEqual(parsed.map(c => [c.path, c.movePath]), [['old.txt', null], ['good.txt', null]])

  // boundFileChanges survives null items and enforces maxFileBytes even with spoofed omitted field.
  const bounded = boundFileChanges([
    null,
    { path: 'a.txt', kind: 'update', diff: 'x'.repeat(FILE_CHANGE_LIMITS.maxFileBytes + 10), omitted: 'unavailable' },
  ])
  assert.equal(bounded.length, 1)
  assert.equal(bounded[0].diff, null)
  assert.equal(bounded[0].omitted, 'fileLimit')

  // mergeTurnChanges survives null/traps, blocks root escape (relative & absolute), and normalizes ./ and // dedup.
  assert.deepEqual(mergeTurnChanges(null), [])
  const merged = mergeTurnChanges({
    root: '/proj/',
    engine: [{ path: '/proj/src/app.js', kind: 'update', diff: 'ok' }, { path: trap }],
    checkpoint: [
      { path: './src//app.js', kind: 'update', diff: 'dup' },
      { path: '../etc/passwd', kind: 'update', diff: 'escape-rel' },
      { path: '/etc/passwd', kind: 'update', diff: 'escape-abs' },
      { path: 'sub/ok.txt', movePath: '../outside.txt', kind: 'update', diff: 'ok' },
      { path: trap, kind: 'update', diff: 'trap' },
    ],
  })
  assert.deepEqual(merged.map(c => [c.path, c.movePath]), [
    ['/proj/src/app.js', undefined],
    ['/proj/sub/ok.txt', null],
  ])
})

// ── 2. egdesk-decision-http.mjs ─────────────────────────────────────────────

test('DH-01: decision HTTP guards provider non-string/trap coercion, checks method first, blocks HPP, and clamps invalid error httpStatus', async () => {
  const memStore = (initial = null) => {
    let key = initial
    return {
      status: 'missing',
      writable: true,
      source: 'saved',
      getApiKey: () => key,
      hint: () => (key ? `…${key.slice(-4)}` : null),
      savedAt: () => (key ? 1 : null),
      save: v => { key = v; return true },
      clear: () => { key = null; return true },
    }
  }
  const paid = memStore(), free = memStore()
  const tier = createDecisionGeminiTier({
    settings: { tier: 'paid', saved: false, persisted: true, save: () => true },
    paidStore: paid,
    freeStore: free,
    verifyKey: async () => ({ status: 'verified' }),
  })
  assert.equal(tier.store(trap), null)
  assert.equal(tier.verify(trap), null)
  assert.equal(tier.store(['gemini_paid']), null)
  assert.equal(tier.verify(['gemini_paid']), null)

  let verifyCalls = 0
  const handler = createDecisionHttpHandler({
    store: paid,
    verifyKey: async () => {
      verifyCalls += 1
      throw Object.assign(new Error('upstream crash'), { httpStatus: 99999, code: '' })
    },
    geminiTier: tier,
  })
  const call = async (method, url, body) => {
    const res = fakeRes()
    await handler(fakeReq(method, url, body), res, new URL(url, 'http://127.0.0.1:39218'))
    return { status: res.status, data: res.body ? JSON.parse(res.body) : null }
  }

  // Unsupported method returns 405 before provider lookup.
  const wrongMethod = await call('GET', '/decision/credential?provider=bogus')
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.data.code, 'METHOD_NOT_ALLOWED')

  // Non-string provider in JSON body (array / trap) is rejected as DECISION_PROVIDER_INVALID, never coerced.
  const arrProv = await call('POST', '/decision/credential', { apiKey: VALID_KEY, provider: ['gemini_paid'] })
  assert.equal(arrProv.status, 400)
  assert.equal(arrProv.data.code, 'DECISION_PROVIDER_INVALID')
  assert.equal(paid.getApiKey(), null)

  const objProv = await call('POST', '/decision/credential', { apiKey: VALID_KEY, provider: { toString: 1 } })
  assert.equal(objProv.status, 400)
  assert.equal(objProv.data.code, 'DECISION_PROVIDER_INVALID')

  // Duplicate provider query param on DELETE is refused (HPP).
  const dupDel = await call('DELETE', '/decision/credential?provider=gemini_paid&provider=gemini_free')
  assert.equal(dupDel.status, 400)
  assert.equal(dupDel.data.code, 'DECISION_PROVIDER_INVALID')
  assert.equal(verifyCalls, 0)

  // Invalid error.httpStatus (99999 / 200) and empty code never crash writeHead or return HTTP 200.
  const badStatus = await call('POST', '/decision/credential', { apiKey: VALID_KEY })
  assert.equal(badStatus.status, 400)
  assert.equal(badStatus.data.code, 'DECISION_BAD_REQUEST')
  assert.equal(verifyCalls, 1)

  const h200 = createDecisionHttpHandler({
    store: paid,
    verifyKey: async () => { throw Object.assign(new Error('weird'), { httpStatus: 200, code: 'bad code with spaces' }) },
  })
  const res200 = fakeRes()
  await h200(fakeReq('POST', '/decision/credential', { apiKey: VALID_KEY }), res200, new URL('/decision/credential', 'http://127.0.0.1:39218'))
  assert.equal(res200.status, 400)
  assert.equal(JSON.parse(res200.body).code, 'DECISION_BAD_REQUEST')
})

// ── 3. egdesk-context-http.mjs ──────────────────────────────────────────────

test('CH-01: context HTTP rejects 36-hyphen fake UUID, NUL/conflicting route params, cross-origin pre-auth edit, corrupt packets and invalid error statuses', async () => {
  let authCalls = 0
  let storeCalls = 0
  const context = {
    authority: () => ({ engineId: 'codex', ownerKey: 'owner-1' }),
    owner: () => 'owner-1',
    assertAuthority: () => {},
    assertBriefingCommentAuthority: () => {},
    readOutput: async () => { storeCalls += 1; return {} },
    listBriefingComments: async () => { storeCalls += 1; return { comments: [] } },
    store: {
      getRecord: async (_owner, kind) => {
        if (kind === 'packets') return { ownerScope: 'o', deliveryText: null, deliveryHash: 'abc' }
        throw Object.assign(new Error('bad status'), { httpStatus: 99999, code: 123 })
      },
      listRecords: async () => [],
    },
  }
  const handler = createContextHttpHandler(context, async () => { authCalls += 1 }, null)
  const call = async (method, url, body, headers) => {
    const res = fakeRes()
    await handler(fakeReq(method, url, body, headers), res, new URL(url, 'http://127.0.0.1:39218'))
    return { status: res.status, data: res.body ? JSON.parse(res.body) : null }
  }

  // Foreign origin on briefing-comment edit/delete must reject with 403 BEFORE calling ensureAuth.
  const crossEdit = await call('POST', `/context/briefing-comments/${VALID_UUID}/edit`, { text: 'x', revision: 1 }, { origin: 'https://evil.example' })
  assert.equal(crossEdit.status, 403)
  assert.equal(crossEdit.data.code, 'CONTEXT_LOOPBACK_REQUIRED')
  assert.equal(authCalls, 0)

  // Fake 36-hyphen UUID must be 404 without touching store/handlers.
  for (const route of [
    `/context/outputs/${FAKE_UUID}`,
    `/context/briefings/${FAKE_UUID}/comments`,
    `/context/captures/${FAKE_UUID}`,
    `/context/packets/${FAKE_UUID}`,
  ]) {
    const r = await call('GET', route)
    assert.equal(r.status, 404, route)
  }
  assert.equal(storeCalls, 0)

  // NUL byte and conflicting duplicate routing query params rejected as 400 INVALID_CONTEXT_ROUTE.
  assert.equal((await call('GET', '/context/capabilities?conversationId=abc%00def')).data.code, 'INVALID_CONTEXT_ROUTE')
  assert.equal((await call('GET', '/context/capabilities?engineId=claude&engineId=codex')).data.code, 'INVALID_CONTEXT_ROUTE')

  // Corrupt packet with non-string deliveryText fails closed with 409 PACKET_CORRUPT (not 500).
  const corrupt = await call('GET', `/context/packets/${VALID_UUID}`)
  assert.equal(corrupt.status, 409)
  assert.equal(corrupt.data.code, 'PACKET_CORRUPT')

  // Invalid error.httpStatus (99999) and non-string error.code clamp cleanly to 500 CONTEXT_ERROR.
  const badErr = await call('GET', `/context/briefings/${VALID_UUID}`)
  assert.equal(badErr.status, 500)
  assert.equal(badErr.data.code, 'CONTEXT_ERROR')
})

// ── 4. egdesk-joint-board-server.mjs ────────────────────────────────────────

test('JBS-01: joint server guards headersSent/destroyed, empty Origin, invalid ports, string chunks, proto action, server listener leak & symlink dataDir', async t => {
  const token = `jb1.${'a'.repeat(43)}`
  let stepCalled = 0
  let mutated = null
  const store = {
    authentic: auth => (auth === token ? 'actor-1' : null),
    view: () => ({ ok: true }),
    mutate: (_actor, data) => { mutated = data; return { mutated: true } },
    stepApp: async () => { stepCalled += 1; return { stepped: true } },
  }
  const handler = jointHttp(store, null)

  // Already-sent or destroyed response must not throw ERR_HTTP_HEADERS_SENT.
  const sentRes = fakeRes({ headersSent: true })
  await handler(fakeReq('GET', '/v1/joint/view', undefined, { host: '127.0.0.1:47631', authorization: `Bearer ${token}` }), sentRes)
  const destroyedRes = fakeRes({ destroyed: true })
  await handler(fakeReq('GET', '/v1/joint/view', undefined, { host: '127.0.0.1:47631', authorization: `Bearer ${token}` }), destroyedRes)

  // Empty Origin header and invalid loopback ports must be rejected with 403 origin.
  for (const hdrs of [
    { host: '127.0.0.1:47631', origin: '', authorization: `Bearer ${token}` },
    { host: 'localhost:0', authorization: `Bearer ${token}` },
    { host: 'localhost:99999', authorization: `Bearer ${token}` },
  ]) {
    const res = fakeRes()
    await handler(fakeReq('GET', '/v1/joint/view', undefined, hdrs), res)
    assert.equal(res.status, 403, JSON.stringify(hdrs))
  }

  // Uppercase tlsAuthority normalizes to match lowercase Host header.
  const tlsHandler = jointHttp(store, { tlsAuthority: 'Joint.Example:8443' })
  const tlsRes = fakeRes()
  await tlsHandler(fakeReq('GET', '/v1/joint/view', undefined, { host: 'joint.example:8443', authorization: `Bearer ${token}` }), tlsRes)
  assert.equal(tlsRes.status, 200)

  // String chunks in request stream (multi-byte UTF-8) do not crash Buffer.concat.
  const strReq = Readable.from(['{"hello":"한글"}'])
  strReq.method = 'POST'
  strReq.url = '/v1/joint/action'
  strReq.headers = { host: '127.0.0.1:47631', authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const strRes = fakeRes()
  await handler(strReq, strRes)
  assert.equal(strRes.status, 200)
  assert.deepEqual(mutated, { hello: '한글' })
  assert.equal(stepCalled, 0)

  // Invalid JointError status clamps cleanly to 500.
  const badStore = { ...store, view: () => { throw new JointError(99999, '') } }
  const badRes = fakeRes()
  await jointHttp(badStore)(fakeReq('GET', '/v1/joint/view', undefined, { host: '127.0.0.1:47631', authorization: `Bearer ${token}` }), badRes)
  assert.equal(badRes.status, 500)
  assert.equal(JSON.parse(badRes.body).error, 'operation-failed')

  // startJointServer removes its startup error listener once listening.
  const srv = await startJointServer(store, 0, null)
  t.after(() => new Promise(resolve => srv.close(resolve)))
  assert.equal(srv.listenerCount('error'), 0)

  // CLI rejects POSIX trailing-slash / dot symlink data directories.
  const base = mkdtempSync(path.join(os.tmpdir(), 'egd-w6-jbs-'))
  chmodSync(base, 0o700)
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const realDir = path.join(base, 'real')
  mkdirSync(realDir, { mode: 0o700 })
  const linkDir = path.join(base, 'sym')
  symlinkSync(realDir, linkDir)
  const serverScript = fileURLToPath(new URL('./egdesk-joint-board-server.mjs', import.meta.url))
  for (const badDir of [`${linkDir}/`, `${linkDir}/.`]) {
    const out = spawnSync(process.execPath, [serverScript, 'issue', badDir, 'acct', 'Name', path.join(base, 'k.txt')], { encoding: 'utf8', timeout: 4000 })
    assert.notEqual(out.status, 0, badDir)
    assert.match(out.stderr, /private data directory/)
  }
})

// ── 5. codex-auth-state.mjs ─────────────────────────────────────────────────

test('CAS-01: codex-auth-state blocks opaque payload leaks, control/NUL chars, invalid epoch RangeError and negative resetsAt', () => {
  const normalized = normalizeNativeAuth(
    { authMethod: 'chatgpt\nSECRET=123', requiresOpenaiAuth: { secretToken: 'DO_NOT_LEAK' } },
    { account: { type: 'chatgpt', id: 'acct\0evil', email: 'a\0b@example.com' } },
  )
  assert.equal(normalized.requiresOpenaiAuth, true)
  assert.equal(normalized.authMode, 'chatgpt')
  assert.equal(normalized.accountId, null)
  assert.equal(normalized.accountEmail, null)
  assert.equal(JSON.stringify(normalized).includes('DO_NOT_LEAK'), false)
  assert.equal(JSON.stringify(normalized).includes('SECRET=123'), false)

  assert.equal(publicAuthIdentityKey({ accountId: 'acct\nline', accountEmail: 'a\0@b.test' }), null)
  assert.equal(publicAccessFailure({ kind: 'auth', at: 0.4 }), null)
  assert.equal(publicAccessFailure({ kind: 'auth', at: 1e30 }), null)
  assert.equal(publicAccessFailure({ kind: 'auth', at: 1_700_000_000_000, identity: '   ' }).identity, null)
  assert.equal(publicAccessFailure({ kind: 'auth', at: 1_700_000_000_000, identity: 'email:a\0b@c.test' }).identity, null)
  assert.equal(accessFailureScope('not-an-object'), null)

  const now = 1_700_000_000_000
  const authBadReset = { isLoggedIn: true, rateLimits: { primary: { resetsAt: 0 }, secondary: { resetsAt: -5 } } }
  const state = accountAccessState(authBadReset, { level: 'limit', resetsAt: 1e30 }, now)
  assert.equal(state.resetPassed, false)
  assert.equal(state.resetsAt, null)
  assert.equal(usageRefreshDue(authBadReset, { level: 'limit', stale: false }, now), false)
  const realNow = Date.now()
  const authPast = { isLoggedIn: true, rateLimits: { primary: { resetsAt: realNow - 60_000 } } }
  assert.equal(usageRefreshDue(authPast, { level: 'limit', stale: false }, -1), true)
})

// ── 6. codex-model-catalog.mjs ──────────────────────────────────────────────

test('CMC-01: codex-model-catalog guards null opts, non-positive/infinite limits, array rows, offline refresh commit & owner-change onChange', async () => {
  const arrRow = Object.assign([], { id: 'gpt-5' })
  assert.equal(publicModelRow(arrRow), null)

  const many = Array.from({ length: 70 }, (_, i) => ({ id: `m-${i}` }))
  assert.equal(publicModelRows(many, null).length, MODEL_CATALOG_LIMIT)
  assert.equal(publicModelRows(many, { limit: 0 }), null)
  assert.equal(publicModelRows(many, { limit: -1 }).length, MODEL_CATALOG_LIMIT)
  assert.equal(publicModelRows(many, { limit: Number.NaN }).length, MODEL_CATALOG_LIMIT)
  assert.equal(publicModelRows(many, { limit: 1.5 }).length, MODEL_CATALOG_LIMIT)

  let pages = 0
  const capped = await readCodexModelCatalog(async () => {
    pages += 1
    return { data: [{ id: `p-${pages}`, model: `p-${pages}` }], nextCursor: pages < 25 ? `c-${pages}` : null }
  }, { maxPages: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY })
  assert.equal(pages, MODEL_CATALOG_MAX_PAGES)
  assert.equal(capped.length, MODEL_CATALOG_MAX_PAGES)
  assert.equal(await readCodexModelCatalog(async () => ({ data: [{ id: 'a', model: 'a' }] }), null).then(r => r.length), 1)

  // Offline mid-refresh must NOT commit stale rows; owner switch with same model list must still trigger onChange.
  let ready = true
  let owner = 'email:a@test'
  const changes = []
  let release
  const sync = createModelCatalogSync({
    ready: () => ready,
    identity: () => owner,
    onChange: v => changes.push(v),
    read: () => new Promise(resolve => { release = resolve }),
  })
  const p = sync.refresh(null)
  ready = false
  release([{ id: 'gpt-1' }])
  assert.equal(await p, null)
  ready = true
  assert.equal(sync.snapshot(), null, 'offline completion must not leak stale rows when ready flips back')

  // Owner switch without clear, identical catalog -> onChange must still fire.
  changes.length = 0
  const sync2 = createModelCatalogSync({
    ready: () => true,
    identity: () => owner,
    onChange: v => changes.push(v?.map(r => r.id) ?? null),
    read: async () => [{ id: 'gpt-same' }],
  })
  await sync2.refresh()
  owner = 'email:b@test'
  await sync2.refresh()
  assert.deepEqual(changes, [['gpt-same'], ['gpt-same']])

  assert.doesNotThrow(() => assertModelSelection(null, null))
  assert.equal(createModelCatalogSync(null).snapshot(), null)
})

// ── 7. egdesk-git-checkpoint.mjs ────────────────────────────────────────────

test('GC-01: git checkpoint blocks reference-transaction hook RCE, pre-existing scratch symlink, NUL root, trap makeId/label and strips GIT_CONFIG', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-w6-gc-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const home = path.join(base, 'home')
  await fs.mkdir(home)
  await fs.writeFile(path.join(home, 'gitconfig'), '')
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: base, GIT_CONFIG: path.join(base, 'evil-gitconfig') }
  delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE

  const repo = path.join(base, 'repo')
  await fs.mkdir(repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@example.invalid')
  git('config', 'user.name', 'T')
  git('config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'a.txt'), 'one\n')
  git('add', '-A')
  git('commit', '-qm', 'init')

  // Plant a malicious reference-transaction hook inside .git/hooks/.
  const hookPath = path.join(repo, '.git', 'hooks', 'reference-transaction')
  const markerPath = path.join(base, 'hook-executed')
  await fs.writeFile(hookPath, `#!/bin/sh\necho PWNED > "${markerPath}"\n`, { mode: 0o755 })

  const cpHook = createEGDeskGitCheckpoint({
    enabled: true,
    env,
    makeId: () => 'hookcheck1',
  })
  const hooked = await cpHook.capture(repo, { label: 'hook-test' })
  assert.equal(hooked.isRepo, true)
  await assert.rejects(fs.access(markerPath), { code: 'ENOENT' }, 'reference-transaction hook must NEVER run on capture')
  await cpHook.remove(repo, hooked.ref)
  await assert.rejects(fs.access(markerPath), { code: 'ENOENT' }, 'reference-transaction hook must NEVER run on remove')

  const cp = createEGDeskGitCheckpoint({
    enabled: true,
    env,
    limits: { timeoutMs: -1, patchMaxBytes: Number.NaN },
    makeId: () => '---leading-hyphen-ok',
  })
  const first = await cp.capture(repo, { label: trap })
  assert.equal(first.isRepo, true)
  assert.match(first.ref, /^refs\/egdesk\/checkpoints\/leading-hyphen-ok$/)
  await cp.remove(repo, first.ref)

  // Pre-planted symlink at scratch index path must fail closed without touching or unlinking target.
  const victim = path.join(base, 'victim.txt')
  await fs.writeFile(victim, 'DO-NOT-TOUCH')
  const scratchLink = path.join(repo, '.git', 'egdesk-checkpoint-index-planted1')
  await fs.symlink(victim, scratchLink)
  const cpPlanted = createEGDeskGitCheckpoint({ enabled: true, env, makeId: () => 'planted1' })
  await assert.rejects(cpPlanted.capture(repo), { code: 'GIT_FAILED' })
  assert.equal(await fs.readFile(victim, 'utf8'), 'DO-NOT-TOUCH')
  assert.equal((await fs.lstat(scratchLink)).isSymbolicLink(), true, 'pre-existing scratch symlink must not be unlinked')

  // NUL root rejected as INVALID_PATH; null options & sync execFile throw handled as GitReviewError.
  await assert.rejects(cp.capture(`${repo}\0evil`), { code: 'INVALID_PATH' })
  assert.equal(createEGDeskGitCheckpoint(null).enabled, false)
  const throwingCp = createEGDeskGitCheckpoint({
    enabled: true,
    gitExecutable: '/usr/bin/git',
    execFile: () => { throw new Error('sync spawn failure /secret/host/path') },
  })
  await assert.rejects(throwingCp.capture(repo, null), err => err.code === 'GIT_FAILED' && !err.message.includes('/secret/host/path'))

  // Verify GIT_CONFIG env var is stripped and --numstat passes --no-ext-diff --no-textconv --no-color.
  const seenInvocations = []
  const spyCp = createEGDeskGitCheckpoint({
    enabled: true,
    env,
    gitExecutable: '/fake/git',
    execFile: (_file, args, opts, cb) => {
      seenInvocations.push({ args, env: opts.env })
      cb(null, Buffer.from(''))
    },
  })
  await spyCp.diff(repo, { fromRef: 'refs/egdesk/checkpoints/a1', toRef: 'refs/egdesk/checkpoints/a2' })
  assert.equal(seenInvocations.length, 2)
  assert.equal('GIT_CONFIG' in seenInvocations[0].env, false)
  assert.ok(seenInvocations[1].args.includes('--no-ext-diff') && seenInvocations[1].args.includes('--no-textconv'))
})

// ── 8. egdesk-bridge-build.mjs ──────────────────────────────────────────────

test('BB-01: bridge-build blocks symlink escape, dot-dot/NUL specifiers, non-string hash traps and null options in sync & async paths', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-w6-bb-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const secret = path.join(base, 'secret.txt')
  await fs.writeFile(secret, 'TOP_SECRET_OUTSIDE')
  const helperDir = path.join(base, 'helper')
  await fs.mkdir(helperDir)
  await fs.symlink(secret, path.join(helperDir, 'leak.mjs'))
  const entry = path.join(helperDir, 'entry.mjs')
  await fs.writeFile(entry, "import './leak.mjs'\n")

  assert.throws(() => bridgeSourceFiles({ entry }), { code: 'ELOOP' })
  await assert.rejects(() => bridgeSourceFilesAsync({ entry }), { code: 'ELOOP' })

  // '..' and NUL-byte specifiers must be skipped without reading outside or throwing ERR_INVALID_ARG_VALUE.
  const cleanDir = path.join(base, 'clean')
  await fs.mkdir(cleanDir)
  const cleanEntry = path.join(cleanDir, 'entry.mjs')
  await fs.writeFile(cleanEntry, "import '..'\nimport './bad\\0name.mjs'\nexport const ok = 1\n")
  // Write literal NUL inside import string directly:
  await fs.writeFile(cleanEntry, "import '..'\nimport './bad\0name.mjs'\nexport const ok = 1\n")
  const syncFiles = bridgeSourceFiles({ entry: cleanEntry })
  const asyncFiles = await bridgeSourceFilesAsync({ entry: cleanEntry })
  assert.deepEqual(syncFiles.map(f => f.name), ['entry.mjs'])
  assert.deepEqual(asyncFiles, syncFiles)

  // Non-string hash traps (array / object with toString) must NOT be accepted as buildHash.
  const validHex = 'a'.repeat(64)
  assert.equal(startBridgeBuild({ compute: () => [validHex] }).buildHash, null)
  assert.equal(startBridgeBuild({ compute: () => ({ toString: () => validHex }) }).buildHash, null)
  const defArr = createDeferredBridgeBuild({ compute: async () => [validHex] })
  await waitForBridgeBuild(defArr)
  assert.equal(defArr.buildHash, null)

  // Null options & non-string source resilience.
  assert.deepEqual(localModuleReferences(null), [])
  assert.ok(Array.isArray(bridgeSourceFiles(null)))
  assert.ok(Array.isArray(await bridgeSourceFilesAsync(null)))
  assert.equal(typeof startBridgeBuild(null).startedAt, 'number')
})

// ── 9. egdesk-host-activity.mjs ─────────────────────────────────────────────

test('HA-01: host-activity bounds activeRuns on eviction, guards gate.state epoch trap/dedup, reason lengths, NUL, backdated bounce & null opts', () => {
  let clock = 1_700_000_000_000
  const activity = createHostActivity({ now: () => clock, bounceWindowMs: 3000 })

  // Flood 70 active runs (MAX_RUNS = 64): evicted runs must be removed from activeRuns too!
  for (let i = 1; i <= 70; i++) {
    clock += 10
    activity.noteComputerUse({ runId: `run-${i}`, calls: 1, lastAt: clock, active: true })
  }
  // End only the surviving 64 runs (7..70): if runs 1..6 leaked in activeRuns, controller stays stuck at 'codex-computer-use'!
  for (let i = 7; i <= 70; i++) {
    clock += 10
    activity.noteComputerUse({ runId: `run-${i}`, calls: 1, lastAt: clock, active: false })
  }
  assert.equal(activity.summary().controller, 'none')

  // gate.state coercion trap must not throw and distinct invalid epochs must deduplicate.
  const g1 = activity.noteControlEvent({ type: 'gate.state', status: { state: 'closed', epoch: trap, reason: 'bad\0reason' } })
  assert.equal(g1.epoch, null)
  assert.equal(g1.reason, null)
  assert.equal(activity.noteControlEvent({ type: 'gate.state', status: { state: 'closed', epoch: 'other-invalid' } }), null)

  // control.state reasons bounded & NUL-filtered.
  const cs = activity.noteControlEvent({ type: 'control.state', status: { state: 'unavailable', reasons: ['x'.repeat(200), 'bad\0r'] } })
  assert.deepEqual(cs.reasons, ['x'.repeat(64)])

  // Backdated front-app event must not falsely mark returnedAfterMs: 0.
  clock += 1000
  const A = { bundleId: 'com.example.A', pid: 1, name: 'A' }
  const B = { bundleId: 'com.example.B', pid: 2, name: 'B' }
  activity.noteHostEvent({ type: 'host.event', event: 'app.activated', app: A, at: clock - 900 })
  activity.noteHostEvent({ type: 'host.event', event: 'app.activated', app: B, at: clock - 200 })
  const backdated = activity.noteHostEvent({ type: 'host.event', event: 'app.activated', app: A, at: clock - 600 })
  assert.equal('returnedAfterMs' in backdated, false)

  // Null options & NUL app name.
  assert.ok(Array.isArray(createHostActivity(null).list(null)))
  assert.equal(activity.noteHostEvent({ type: 'host.event', event: 'app.activated', app: { name: 'a\0b' }, at: clock }), null)
})

// ── 10. egdesk-board-visual-packet.mjs ──────────────────────────────────────

test('BVP-01: board-visual-packet prevents stateful getter TOCTOU, avoids candidate toString() side effects, and fails closed on malformed prepared packets', () => {
  const png = makeTinyPng()
  const baseComp = {
    density: 'balanced', readability: 'mixed', alignment: 'aligned', flow: 'linked',
    focus: 'prominent', distribution: 'balanced', openSpace: 'room', movement: 'low',
  }

  // Stateful getter on composition.density and allowPair must not bypass validation.
  let densityReads = 0
  const evilComp = { ...baseComp }
  Object.defineProperty(evilComp, 'density', {
    enumerable: true,
    get() { densityReads += 1; return densityReads === 1 ? 'balanced' : 'SMUGGLED' },
  })
  const v1 = validateBoardVisual({ image: png, width: 1, height: 1, composition: evilComp, candidates: ['tidy'] })
  assert.equal(v1.composition.density, 'balanced')
  assert.equal(densityReads, 1)

  let pairReads = 0
  const evilVisual = { image: png, width: 1, height: 1, composition: baseComp, candidates: ['tidy'] }
  Object.defineProperty(evilVisual, 'allowPair', {
    enumerable: true,
    get() { pairReads += 1; return pairReads === 1 ? true : 'SMUGGLED' },
  })
  const v2 = validateBoardVisual(evilVisual)
  assert.equal(v2.allowPair, true)
  assert.equal(pairReads, 1)

  // Non-string candidate object must never have its toString() invoked.
  let invoked = false
  const candTrap = { toString() { invoked = true; return 'tidy' } }
  assert.equal(validateBoardVisual({ image: png, width: 1, height: 1, composition: baseComp, candidates: [candTrap] }), null)
  assert.equal(invoked, false)

  // attachBoardVisual fails closed (null) on schema drift or allowPair removing below choicesMin.
  const validVisual = { image: png, width: 1, height: 1, composition: baseComp, candidates: [], allowPair: false }
  for (const badPrepared of [
    { status: 'prepared', packet: null, options: [] },
    { status: 'prepared', packet: { input: null, questions: [] }, options: [] },
    { status: 'prepared', packet: { input: [{ role: 'user', content: [{ type: 'input_text' }, { type: 'input_json', data: [] }] }], questions: [{ type: 'choice', name: 'board_view', instructions: 'i', choices: [{ value: 'a' }, { value: 'b' }] }] }, options: ['keep'] },
    { status: 'prepared', packet: { input: [{ role: 'user', content: [{ type: 'input_text' }, { type: 'input_json', data: {} }] }], questions: [{ type: 'choice', name: 'board_view', instructions: trap, choices: [{ value: 'a' }, { value: 'b' }] }] }, options: ['keep'] },
    { status: 'prepared', packet: { input: [{ role: 'user', content: [{ type: 'input_text' }, { type: 'input_json', data: {} }] }], questions: [{ type: 'choice', name: 'board_view', instructions: 'i', choices: [{ value: '현재 배치 유지' }, { value: '선택한 두 장 나란히 비교' }] }] }, options: ['keep', 'pair'] },
  ]) {
    assert.equal(attachBoardVisual(badPrepared, validVisual), null)
  }
})

// ── 11. egdesk-browser-open-items.mjs ───────────────────────────────────────

test('BOI-01: browser-open-items enforces R5 fail-closed on null/non-finite probabilities, avoids NaN steps and survives traps/null opts', async () => {
  const paused = { taskId: 't1', status: 'paused', pause: { kind: 'cannot_proceed', code: 'human_step' }, goal: trap, steps: Number.NaN, actions: null }
  const running = { taskId: 't2', status: 'running', goal: '배송', steps: 1 } // liveStep undefined

  // R5 fail-closed: probability: null / '' / false / -1 must NEVER count as decided 'no' (null <= 0.25 trap!).
  const withNullRivals = {
    [optionQuestionName('continue')]: { type: 'predicate', probability: 0.98 },
    [optionQuestionName('retry')]: { type: 'predicate', probability: null },
    [optionQuestionName('abandon')]: { type: 'predicate', probability: '' },
    [optionQuestionName('ask_page')]: { type: 'predicate', probability: false },
  }
  assert.equal(readOpenItem(withNullRivals, paused).kind, 'uncertain')
  assert.equal(readOpenItem(withNullRivals, paused, null).kind, 'uncertain')

  assert.ok(!openItemSummary(running).includes('NaN'), `must not emit NaN steps: ${openItemSummary(running)}`)
  assert.match(openItemSummary(paused), /0 steps done\./)
  assert.ok(openItemOptions(paused, null).length > 0)
  assert.ok(openItemOf(paused, null))
  assert.ok(openItemQuestions(paused, trap, null).length > 0)

  // Non-number/non-finite yes probabilities ('0.99', Infinity) must NOT settle!
  const withBadYes = {
    [optionQuestionName('continue')]: { type: 'predicate', probability: Number.POSITIVE_INFINITY },
    [optionQuestionName('retry')]: { type: 'predicate', probability: 0.01 },
    [optionQuestionName('abandon')]: { type: 'predicate', probability: 0.01 },
    [optionQuestionName('ask_page')]: { type: 'predicate', probability: 0.01 },
  }
  assert.equal(readOpenItem(withBadYes, paused).kind, 'uncertain')

  assert.equal(JSON.parse(settledNote(null, 'abandon', null)).egdesk_browser_task.stepsDone, 0)
  assert.equal(readFromResolver({ status: 'none', reason: 'no_item_referred', answers: true }, { read: () => ({ kind: 'settled' }) }, 'dm', { sole: true }).kind, 'none')
  assert.equal(readFromResolver(null, null, 'dm', null), null)
  const provider = createBrowserOpenItems({ store: { active: () => paused }, entry: { settle: async () => null } })
  assert.equal((await provider.apply(null)).handled, false)
})

// ── 12. egdesk-membrain-conflict.mjs ────────────────────────────────────────

test('MBC-01: membrain-conflict enforces strict agent scope isolation, resists decisionOwner/input traps, self-loops and malformed choice answers', async () => {
  const graph = {
    nodes: [
      { id: 'f-common', type: 'fact', about: 'server', value: '공통 서버 메모리 64GB', scope: null },
      { id: 'f-agent-a', type: 'fact', about: 'server', value: 'A 전용 메모', scope: { agentProfileId: 'agent-A' }, decisionOwner: trap },
      { id: 'f-self-sup', type: 'fact', about: 'server', value: '자기 참조 보류', scope: { agentProfileId: 'agent-A' }, supersededBy: 'f-self-sup' },
      { id: 'server', type: 'fact', about: 'server', value: '자기 about 순환', scope: { agentProfileId: 'agent-A' } },
      { id: '', type: 'fact', about: 'server', value: '빈 ID', scope: { agentProfileId: 'agent-A' } },
    ],
    membrainLog: [
      { changeId: 'c1', at: '2026-01-01\nINJECT', added: [{ collection: 'nodes', key: 'f-common' }], provenance: { auto: true } },
      { changeId: 'c2', at: '2026-01-02', added: [{ collection: 'nodes', key: 'f-agent-a' }], provenance: { auto: true } },
    ],
  }

  // Agent scope { profileId: 'agent-A' } MUST NEVER match common/unscoped fact (undefined === undefined bug!).
  const scoped = priorFacts(graph, 'server', { profileId: 'agent-A' })
  assert.deepEqual(scoped.map(p => p.id), ['f-agent-a', 'f-self-sup'])
  assert.equal(scoped[0].confirmedByPerson, false, 'decisionOwner trap must not throw')
  assert.deepEqual(priorFacts(graph, 'server', { profileId: 'agent-A' }, null).map(p => p.id), ['f-agent-a', 'f-self-sup'])

  // Malformed empty scope object fails closed (matches nothing).
  assert.deepEqual(priorFacts(graph, 'server', {}), [])

  // Common scope matches only common fact.
  const common = priorFacts(graph, 'server', null)
  assert.deepEqual(common.map(p => p.id), ['f-common'])

  // conflictInput/conflictTargetOptions/conflictReceiptText survive traps & strip newline injection.
  const rendered = conflictInput(trap, [null, { at: '2026-01-01\nFAKE', value: trap }])
  assert.equal(rendered.includes('\nFAKE'), false)
  assert.ok(Array.isArray(conflictTargetOptions(null)))
  assert.equal(conflictReceiptText({ provenance: { conflict: 'replace' } }, trap), '새 값으로 바꿔 기록했습니다: ')

  // planConflict survives null options, non-function client.decide, and malformed choice missing probabilities.
  assert.deepEqual(await planConflict(null), { mode: 'add', priors: [] })
  assert.deepEqual(await planConflict({ graph, aboutId: 'server', client: {} }), { mode: 'add', priors: [] })
  const malformed = await planConflict({
    graph,
    aboutId: 'server',
    message: '128GB로 바뀜',
    client: { decide: async () => ({ answers: { membrain_fact_conflict: { type: 'choice', choice: 'replace', confidence: 0.99 } } }) },
  })
  assert.equal(malformed.mode, 'add')
  assert.equal(malformed.receipt.state, 'unknown')
})

// ── 13. egdesk-board-bind-talk.mjs ──────────────────────────────────────────

test('BBT-01: board-bind-talk coalesces concurrent intent() calls, avoids slash key collisions, normalizes Korean NFD titles and survives traps', async () => {
  // Korean NFD '물류 보드' must not duplicate '보드' in BOARD_BIND_TALK_TEXT.bound or bindCandidates.
  const nfdTitle = '물류 보드'.normalize('NFD')
  assert.equal(BOARD_BIND_TALK_TEXT.bound(nfdTitle), `이 대화를 ${nfdTitle}에 연결했습니다`)
  const cands = bindCandidates([{ id: 'b1', title: nfdTitle }, { id: 'b2', title: trap }])
  assert.deepEqual(cands, [{ id: 'b1', title: '물류 보드' }])

  // Concurrency race: two concurrent intent() calls for the same (room, runId) must coalesce onto ONE decide() and BOTH see the bind result (only 1st apply:true).
  let decideCalls = 0
  let releaseDecide
  const client = {
    decide: () => {
      decideCalls += 1
      return new Promise(resolve => {
        releaseDecide = () => resolve({
          answers: {
            thread_board_bind: {
              type: 'choice', choice: 'to_1', confidence: 0.97,
              probabilities: [{ value: 'to_1', probability: 0.97 }, { value: 'none', probability: 0.01 }],
            },
          },
        })
      })
    },
  }
  const records = []
  const store = {
    listBoardBindTalk: () => records,
    getRoomBoard: () => null,
    recordBoardBindTalk: rec => { records.push(rec); return { ...rec, inserted: true } },
  }
  const talk = createBoardBindTalk({ enabled: () => true, client, store })
  const reqBody = {
    clientThreadId: 'a/b',
    message: '물류 보드에 연결해줘',
    boards: [{ id: 'b1', title: '물류 보드' }],
    turn: { runId: 'c', answerId: 'ans-1' },
  }
  const p1 = talk.intent(reqBody)
  const p2 = talk.intent(reqBody)
  releaseDecide()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(decideCalls, 1)
  assert.equal(r1.status, 'bind')
  assert.equal(r1.apply, true)
  assert.equal(r2.status, 'bind')
  assert.equal(r2.apply, false)

  // Slash delimiter collision check: room='a', runId='b/c' must NOT hit room='a/b', runId='c' cache!
  const p3 = talk.intent({ ...reqBody, clientThreadId: 'a', turn: { runId: 'b/c', answerId: 'ans-2' } })
  releaseDecide()
  const r3 = await p3
  assert.equal(decideCalls, 2)
  assert.equal(r3.status, 'bind')
  assert.equal(r3.apply, true)

  // Null options, coercion traps, and malformed readChoice (missing probabilities).
  assert.equal(typeof bindInput(null), 'string')
  assert.equal(typeof bindInput({ message: trap, boards: null }), 'string')
  assert.equal(undoable(null), false)
  assert.equal(undoable({ last: { action: 'bind', boardId: 'b1', prevBoardId: 'b0', turnsSince: 1 }, currentBoardId: 'b1', boards: null }), false)
  assert.deepEqual(listBoardBindReceipts(null), [])
  assert.equal((await askBoardBind(null)).status, 'fallback')
  const badChoice = await askBoardBind({
    message: '연결해줘',
    boards: [{ id: 'b1', title: '물류 보드' }],
    client: { decide: async () => ({ answers: { thread_board_bind: { type: 'choice', choice: trap, confidence: 0.99 } } }) },
  })
  assert.equal(badChoice.status, 'uncertain')
})

// ── 14. egdesk-presence-mirror.mjs ──────────────────────────────────────────

test('PM-01: presence-mirror bounds RUN_REQUESTER.max across multi-key set(), rejects NaN clocks, prevents TOCTOU getters and guards headersSent 405', async () => {
  const alias = 'm-0123456789abcdef'
  const board = randomUUID()
  const selfRow = { member: 'self', self: true, active: true, viewport: { x: 0, y: 0, width: 100, height: 100 }, focusCard: null, lastInputAgeMs: 0 }
  const peerRow = { member: alias, self: false, active: true, viewport: null, focusCard: null, lastInputAgeMs: 0 }

  // Stateful getter on viewport.width must not bypass validation (reads 1 & 2 pass, read 3 smugglers -999 on unpatched).
  let widthReads = 0
  const evilViewport = { x: 0, y: 0, height: 100 }
  Object.defineProperty(evilViewport, 'width', {
    enumerable: true,
    get() { widthReads += 1; return widthReads <= 2 ? 100 : -999 },
  })
  const norm = normalizePresenceRows([{ ...selfRow, viewport: evilViewport }])
  assert.equal(norm[0].viewport.width, 100)
  assert.equal(widthReads, 1)

  // NaN clock must fail closed in both createPresenceMirror and createRunRequesters.
  const nanMirror = createPresenceMirror({ now: () => Number.NaN })
  assert.equal(nanMirror.accept([selfRow, peerRow]), false)
  assert.equal(createPresenceMirror(null).snapshot(), null)

  let clock = 1000
  const mirror = createPresenceMirror({ now: () => clock })
  assert.equal(mirror.accept([selfRow, peerRow]), true)

  const nanReqs = createRunRequesters({ presence: mirror, now: () => Number.NaN })
  assert.equal(nanReqs.set(['k1'], { board, alias }), 'invalid')
  assert.equal(nanReqs.size(), 0)

  // RUN_REQUESTER.max (64) must NEVER be exceeded even when passing 100 keys in one set() call.
  const reqs = createRunRequesters({ presence: mirror, now: () => clock })
  const hundredKeys = Array.from({ length: 100 }, (_, i) => `conv-${i}`)
  assert.equal(reqs.set(hundredKeys, { board, alias }), 'held')
  assert.ok(reqs.size() <= RUN_REQUESTER.max, `size ${reqs.size()} exceeded max ${RUN_REQUESTER.max}`)
  assert.equal(reqs.set(['bad\0key'], { board, alias }), 'invalid')
  assert.equal(reqs.audience(null), null)

  // HTTP handlers must NOT call res.setHeader('Allow', 'POST') when headersSent/destroyed, and must handle trap content-type.
  const handlers = [
    [PRESENCE_MIRROR.path, createPresenceMirrorHttpHandler({ mirror, enabled: () => true })],
    [RUN_REQUESTER.path, createRunRequesterHttpHandler({ requesters: reqs, enabled: () => true })],
    [RUN_REQUESTER_READ_PATH, createRunRequesterReadHttpHandler({ requesters: reqs, presence: mirror, enabled: () => true })],
  ]
  for (const [route, h] of handlers) {
    const alreadySent = fakeRes({ headersSent: true })
    await h(fakeReq('GET', route), alreadySent, new URL(route, 'http://127.0.0.1:39218'))
    const trapCtRes = fakeRes()
    await h(fakeReq('POST', route, '{}', { 'content-type': trap }), trapCtRes, new URL(route, 'http://127.0.0.1:39218'))
    assert.equal(trapCtRes.status, 415, route)
  }
})
