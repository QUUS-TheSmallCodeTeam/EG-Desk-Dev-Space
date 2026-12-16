// 임시 이름(승인 대기) — Cycle AG cross-stack adversarial E2E security, crash/fuzz & isolation regression suite
// Pure Node only (zero Firefox launches). Covers all 23 core backend modules across Stacks 1–3.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { AppServerRpc } from './codex-app-server-rpc.mjs'
import { BoundedSseClient, formatSseFrame } from './codex-bridge-sse.mjs'
import { applyRateLimitsUpdate, usageDisplay } from './codex-account-usage.mjs'
import { readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { validateMessage } from './egdesk-app-server-protocol.mjs'
import {
  createAwaitGateRouter,
  gateMatchesEvent,
  globMatch,
  pathWithin,
  popupLoginFollowUp,
} from './egdesk-await-router.mjs'
import { composeAwaitResume } from './egdesk-await-resume.mjs'
import { openBridgeSettings } from './egdesk-bridge-settings.mjs'
import { readPersonalFlags } from './egdesk-personal-flags.mjs'
import { handleProfileHttp } from './egdesk-profile-http.mjs'
import { createProfileAccessFailures } from './egdesk-profile-access.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'
import { SmartReadEngine, partitionText } from './egdesk-smart-read.mjs'
import { parseShell } from './egdesk-shell-parse.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { openPrivateJsonStore } from './egdesk-private-json-store.mjs'
import {
  GUIDANCE_FILE,
  USER_GUIDANCE_PATH,
  createUserGuidanceHttpHandler,
  createUserGuidanceStore,
} from './egdesk-user-guidance.mjs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'

function makePrivateTmp(t, prefix = 'egd-ag-reg-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('AG-01 codex-bridge-sse: blocks CRLF event injection, escapes U+2028/surrogates, handles NaN limits & non-string sends', () => {
  assert.throws(
    () => formatSseFrame('ping\r\nevent: admin\r\ndata: {"evil":1}', { ok: true }),
    /Invalid SSE event name/,
  )
  const frame = formatSseFrame('chat.event', { text: 'a\u2028b\u2029c\uD800d\nline2' })
  assert.equal(frame.isWellFormed(), true)
  assert.equal(frame.includes('\u2028'), false)
  assert.equal(frame.includes('\u2029'), false)
  assert.equal(frame.split('\n').filter(l => l.startsWith('event:')).length, 1)

  const fakeRes = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writableNeedDrain: false,
    writes: [],
    write(chunk) { this.writes.push(String(chunk)); return true },
    end() { this.writableEnded = true },
  })
  const client = new BoundedSseClient(fakeRes, { maxBufferedBytes: Number.NaN, drainTimeoutMs: Number.NaN })
  assert.equal(client.send({ notAString: true }), false)
  assert.equal(client.send(frame), true)
  assert.equal(fakeRes.writes.length, 1)
  client.close()
})

test('AG-02 codex-app-server-rpc: rejects malformed RPC IDs/methods, validates respond() & repairs lone surrogates in errors', async () => {
  const sent = []
  const serverReqs = []
  const rpc = new AppServerRpc({
    send(text) { sent.push(text) },
    onRequest(msg) { serverReqs.push(msg) },
    onNotification() {},
  })
  rpc.ready = true
  for (const raw of [
    JSON.stringify({ jsonrpc: '2.0', id: { evil: 1 }, method: 'approval/request', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: [1], method: 'approval/request', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: true, method: 'approval/request', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: '', method: 'approval/request', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 'x'.repeat(600), method: 'approval/request', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 7, method: '', params: {} }),
  ]) {
    rpc.receive(raw)
  }
  assert.equal(serverReqs.length, 0)
  assert.throws(() => rpc.respond({ bad: 1 }, { ok: true }), TypeError)
  assert.throws(() => rpc.respond(Number.NaN, { ok: true }), TypeError)
  rpc.receive(12345)
  rpc.receive(null)

  const pending = rpc.request('turn/start', {})
  const reqId = JSON.parse(sent.at(-1)).id
  rpc.receive(JSON.stringify({ id: reqId, error: { code: -32000, message: 'Boom \uD800 AIzaSyD12345678901234567890123456789' } }))
  await assert.rejects(pending, err => {
    assert.equal(err.message.isWellFormed(), true)
    assert.equal(err.message.includes('AIzaSy'), false)
    return true
  })
  rpc.close()
})

test('AG-03 egdesk-app-server-protocol: rejects sparse array holes in turn/start input', () => {
  // eslint-disable-next-line no-sparse-arrays
  const sparseInput = [, { type: 'text', text: 'hi' }]
  const errs = validateMessage('clientRequest', 'turn/start', { threadId: 't-1', input: sparseInput })
  assert.ok(Array.isArray(errs) && errs.length > 0)
})

test('AG-04 codex-account-usage: never echoes non-object prev & marks out-of-range observedAt stale', () => {
  const next = applyRateLimitsUpdate('evil-string', {
    rateLimits: { limitId: 'other-bucket', primary: { usedPercent: 10 } },
  }, Date.now())
  assert.equal(next, null)
  const display = usageDisplay({
    limitId: 'codex',
    observedAt: 1e30,
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: null },
    secondary: null,
  }, Date.now())
  assert.equal(display.stale, true)
})

test('AG-05 codex-bridge-server & codex-profile-app-servers & codex-chat-runtime: hardened framing, auth, isolation & Gate 120', () => {
  const serverSrc = fs.readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(serverSrc, /formatSseFrame/)
  assert.match(serverSrc, /BUILTIN_ROUTE_METHODS/)
  assert.match(serverSrc, /res\.setHeader\('Allow',/)
  assert.match(serverSrc, /SAFE_AUTH_MODE_RE/)
  assert.match(serverSrc, /MAX_WS_RPC_BYTES/)
  assert.match(serverSrc, /safeHttpLoginUrl/)

  const profSrc = fs.readFileSync(new URL('./codex-profile-app-servers.mjs', import.meta.url), 'utf8')
  assert.match(profSrc, /if\s*\(\s*client\.auth\?\.isLoggedIn\s*\|\|\s*client\.check\s*\)\s*close\(client\)/)
  assert.match(profSrc, /line\.includes\(['"]\\\\u['"]\)/)
  assert.match(profSrc, /buffer\.length\s*\+\s*piece\.length\s*>\s*RPC_LINE_LIMIT/)

  const rtSrc = fs.readFileSync(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')
  assert.match(rtSrc, /blockLine\(member\.label,\s*80\)/)
  assert.match(rtSrc, /safeNow\(\)/)
  assert.match(rtSrc, /isValidRpcId\(message\.id\)/)

  // Gate 120 non-FP contract
  assert.equal(publicText('13,579토큰: PG'), '13,579토큰: PG')
  assert.equal(publicText('AIzaSyD12345678901234567890123456789').includes('AIzaSy'), false)
})

test('AG-06 egdesk-profile-http: rejects unexpected mutating queries, runs ensureAuth before readJson, blocks bad Origin/Host & closes keep-alive 413', async () => {
  let bodyReads = 0
  let authCalls = 0
  const runReq = async (method, urlStr, extraHeaders = {}) => {
    const u = new URL(urlStr)
    const req = {
      method,
      url: u.pathname + u.search,
      headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', ...extraHeaders },
      socket: { remoteAddress: '127.0.0.1' },
    }
    let status = 0
    let body = null
    await handleProfileHttp(req, u, {
      store: () => ({ list: () => [], create: () => { throw new Error('unexpected') } }),
      ensureAuth: async () => { authCalls++; throw Object.assign(new Error('Unauthorized'), { code: 'UNAUTHORIZED', httpStatus: 401 }) },
      port: 39218,
      readJson: async () => { bodyReads++; return { name: 'x' } },
      send: (code, data) => { status = code; body = data },
    })
    return { status, body }
  }

  assert.equal((await runReq('GET', 'http://127.0.0.1:39218/profiles', { origin: 'https://evil.example' })).status, 403)
  assert.equal((await runReq('GET', 'http://127.0.0.1:39218/profiles', { host: 'evil.example:39218' })).status, 403)

  const badQuery = await runReq('POST', 'http://127.0.0.1:39218/profiles?unexpected=1')
  assert.equal(badQuery.status, 400)
  assert.equal(badQuery.body?.code, 'PROFILE_HTTP_INPUT')
  assert.equal(bodyReads, 0)

  const unauth = await runReq('POST', 'http://127.0.0.1:39218/profiles')
  assert.equal(authCalls, 1)
  assert.equal(unauth.status, 401)
  assert.equal(bodyReads, 0)

  const srv = http.createServer(async (req, res) => {
    try {
      await readJsonBody(req, { maxBytes: 128 })
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendJson(res, error.httpStatus || 400, { code: error.code || 'ERR' })
    }
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = srv.address()
    const res413 = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/profiles',
        headers: { connection: 'keep-alive', 'content-type': 'application/json' },
      }, r => {
        r.resume()
        r.on('end', () => resolve({ status: r.statusCode, conn: r.headers.connection }))
      })
      req.on('error', reject)
      req.end(JSON.stringify({ pad: 'a'.repeat(4096) }))
    })
    assert.equal(res413.status, 413)
    assert.equal(res413.conn, 'close')
  } finally {
    await new Promise(resolve => srv.close(resolve))
  }
})

test('AG-07 egdesk-profile-access: isolates null-identity profiles & handles NaN clock safely', () => {
  const auths = {
    'codex-p1': { isLoggedIn: true, accountEmail: null, accountId: null },
    'codex-p2': { isLoggedIn: true, accountEmail: 'user2@example.test', accountId: null },
  }
  const tracker = createProfileAccessFailures({ authOf: id => auths[id] ?? null, now: () => Number.NaN })
  const quota = { method: 'turn/completed', params: { turn: { id: 't1', status: 'failed', error: { message: 'usage limit', codexErrorInfo: 'usageLimitExceeded' } } } }
  assert.equal(tracker.notify('codex-p1', quota), false)
  assert.equal(tracker.failureOf('codex-p1'), null)
  assert.equal(tracker.notify('codex-p2', quota), true)
  const f2 = tracker.failureOf('codex-p2')
  assert.ok(f2 && f2.kind === 'quota' && Number.isSafeInteger(f2.at) && f2.at > 0)
})

test('AG-08 egdesk-await-router & egdesk-await-resume: path traversal, undefined-ID bypass, close fence, NFD Korean & surrogates', async () => {
  assert.equal(pathWithin('/oauth/callback/../evil', '/oauth/callback'), false)
  assert.equal(
    gateMatchesEvent(
      { gateId: 'g-oauth', kind: 'oauth', origin: 'https://accounts.example.test', pathPrefix: '/oauth/callback' },
      { topic: 'browser.oauthCompleted', payload: { origin: 'https://accounts.example.test', path: '/oauth/callback/../evil' } },
    ),
    false,
  )
  assert.equal(gateMatchesEvent({ gateId: 'g-term', kind: 'terminalExit' }, { topic: 'terminal.exit', payload: {} }), false)
  assert.equal(gateMatchesEvent({ gateId: undefined, kind: 'userAction' }, { topic: 'user.action', payload: {} }, {}), false)
  assert.equal(globMatch('*보고서*.pdf', '보고서.pdf'.normalize('NFD')), true)

  const satisfied = []
  const router = createAwaitGateRouter({
    graph: {
      openGates: () => [{ graphId: 'gr1', taskId: 't1', gate: { gateId: 'g1', kind: 'terminalExit', sessionId: 's1' } }],
      async satisfyGate(arg) { satisfied.push(arg) },
    },
    bus: { subscribe: () => () => {} },
    owner: 'owner-ag',
  })
  router.close()
  await router.route({ id: 'ev1', topic: 'terminal.exit', at: '2026-12-16T00:00:00.000Z', payload: { sessionId: 's1', exitCode: 0 } })
  assert.equal(satisfied.length, 0)

  assert.equal(
    popupLoginFollowUp(
      { kind: 'oauth', origin: 'https://accounts.example.test', cardId: 'card-1' },
      { topic: 'browser.popupClosed', at: '2026-12-16T00:00:00.000Z', payload: { closedBy: 'page', openerCardId: 'card-1' } },
      { topic: 'browser.loaded', at: '2026-12-16T00:00:02.000Z', payload: { cardId: 'card-1', origin: 'https://accounts.example.test' } },
      { windowMs: Number.NaN },
    ),
    true,
  )

  const xml = composeAwaitResume({
    graphId: 'gr-1',
    planId: 'pl-1',
    planTitle: '계획 \uD800 제목',
    task: { taskId: 't-1', title: '작업 \uDC00' },
    instructions: '진행 \uD800 지시',
    gates: [{ gateId: 'g-1', kind: 'userAction', summary: '확인 \uD800' }],
    answers: [{ gateId: '   ', text: 'skip-whitespace-gate' }, { gateId: 'g-1', text: 'ok \uDC00 answer' }],
  })
  assert.equal(xml.isWellFormed(), true)
  assert.equal(xml.includes('skip-whitespace-gate'), false)
})

test('AG-09 egdesk-bridge-settings, egdesk-personal-flags & egdesk-user-guidance: grandparent symlink-ancestor refusal', t => {
  const root = makePrivateTmp(t, 'egd-ag-sym-')
  const victim = path.join(root, 'victim')
  const base = path.join(root, 'base')
  fs.mkdirSync(victim, { mode: 0o700 })
  fs.mkdirSync(base, { mode: 0o700 })
  const sym = path.join(base, 'sym')
  fs.symlinkSync(victim, sym)

  // bridge-settings must not mkdir through symlink
  const bs = openBridgeSettings({ dataDir: path.join(sym, 'bs-nested'), log: () => {} })
  assert.equal(bs.status, 'unavailable')
  assert.equal(fs.existsSync(path.join(victim, 'bs-nested')), false)

  // personal-flags must not load attacker flags through symlink ancestor
  const pfDir = path.join(victim, 'pf-nested')
  fs.mkdirSync(pfDir, { mode: 0o700 })
  fs.writeFileSync(path.join(pfDir, 'flags.json'), JSON.stringify({ flags: { EGDESK_ROOM_ACCOUNT: 'on' } }), { mode: 0o600 })
  assert.deepEqual(readPersonalFlags(path.join(sym, 'pf-nested', 'flags.json')), {})

  // user-guidance must not mkdir through symlink
  const ug = createUserGuidanceStore({ dataDir: path.join(sym, 'ug-nested'), log: () => {} })
  assert.equal(
    ug.propose({ guidance: 'language', value: 'korean', kind: 'correction', strength: 'clear', sourceRef: 'chat-message:m1', thread: 't1' }),
    null,
  )
  assert.equal(fs.existsSync(path.join(victim, 'ug-nested')), false)
})

test('AG-10 egdesk-sqlite-runtime: enableSqliteWalMode sanitizes NaN baseDelayMs & invalid maxAttempts without hanging', () => {
  let calls = 0
  const fakeDb = {
    prepare(sql) {
      return {
        get() {
          calls++
          if (sql === 'PRAGMA journal_mode' && calls <= 2) return { journal_mode: 'delete' }
          if (sql === 'PRAGMA journal_mode=WAL' && calls <= 2) throw Object.assign(new Error('database is locked'), { errcode: 5 })
          return { journal_mode: 'wal' }
        },
      }
    },
  }
  const t0 = Date.now()
  assert.equal(enableSqliteWalMode(fakeDb, { maxAttempts: 3, baseDelayMs: Number.NaN }), 'wal')
  assert.ok(Date.now() - t0 < 2000)
})

test('AG-11 egdesk-desk-store: blocks mutating-getter & non-enumerable toJSON() PRIVATE_KEYS bypass, __proto__, NUL search & NaN topic clock', t => {
  const dir = makePrivateTmp(t, 'egd-ag-desk-')
  const store = openDeskStore({ dataDir: dir, ownerScope: 'desk-reg' })
  t.after(() => store.close())

  let reads = 0
  const getterBypass = {}
  Object.defineProperty(getterBypass, 'data', {
    enumerable: true,
    get() { return ++reads === 1 ? 'benign' : { password: 'getter-leaked-secret' } },
  })
  assert.throws(
    () => store.saveCurrent({ state: getterBypass, parentGeneration: null, reason: 'explicit' }),
    { code: 'PRIVATE_DESK_PAYLOAD' },
  )

  const toJsonBypass = { safe: 1 }
  Object.defineProperty(toJsonBypass, 'toJSON', {
    enumerable: false,
    value() { return { password: 'tojson-leaked-secret' } },
  })
  assert.throws(
    () => store.saveCurrent({ state: toJsonBypass, parentGeneration: null, reason: 'explicit' }),
    { code: 'PRIVATE_DESK_PAYLOAD' },
  )

  assert.throws(
    () => store.saveCurrent({ state: JSON.parse('{"__proto__":{"p":1}}'), parentGeneration: null, reason: 'explicit' }),
    { code: 'INVALID_DESK_STATE' },
  )
  assert.throws(() => store.searchBoards({ query: 'abc\0def' }), { code: 'INVALID_BOARD_QUERY' })

  store.saveBoard('b-reg', { body: { agenda: { title: '보드' } }, expectedRevision: null })
  const topics = store.recordPlaceTopics('b-reg', [{ id: 't1', label: '주제' }], { turnId: 'turn-1', at: Number.NaN })
  assert.ok(Array.isArray(topics))
})

test('AG-12 egdesk-chat-store: blocks cross-room bindNative hijack, backup WAL symlink & __proto__ keys', t => {
  const dir = makePrivateTmp(t, 'egd-ag-chat-')
  const store = openChatStore({ dataDir: dir, ownerScope: 'chat-reg' })
  t.after(() => store.close())

  store.createConversation({ clientThreadId: 'room-a', createdAt: 1000 })
  store.createConversation({ clientThreadId: 'room-b', createdAt: 1001 })
  store.bindNative({ clientThreadId: 'room-a', conversationId: 'native-shared-1', engineId: 'codex', engineProfileId: 'codex-default' })
  assert.throws(
    () => store.bindNative({ clientThreadId: 'room-b', conversationId: 'native-shared-1', engineId: 'codex', engineProfileId: 'codex-default' }),
    { code: 'NATIVE_MAPPING_CONFLICT', httpStatus: 409 },
  )
  assert.equal(store.getConversationByNative('native-shared-1').clientThreadId, 'room-a')

  assert.throws(
    () => store.appendEvent({ clientThreadId: 'room-a', eventKey: 'ev-proto', ts: 1002, event: 'note', details: JSON.parse('{"__proto__":{"p":1}}') }),
    { code: 'INVALID_CHAT_RECORD' },
  )

  const dbFile = fs.readdirSync(dir).find(f => f.endsWith('.sqlite'))
  const bakFile = path.join(dir, `${dbFile}.v1.bak`)
  const decoy = path.join(dir, 'decoy.wal')
  fs.writeFileSync(decoy, 'decoy', { mode: 0o600 })
  const bakDb = new DatabaseSync(bakFile)
  bakDb.exec('CREATE TABLE threads (local_conversation_id TEXT PRIMARY KEY, client_thread_id TEXT)')
  bakDb.close()
  fs.chmodSync(bakFile, 0o600)
  fs.symlinkSync(decoy, `${bakFile}-wal`)
  const del = store.deleteConversation('room-b')
  assert.equal(del.backups.find(b => b.version === 1)?.scrubbed, false)
})

test('AG-13 egdesk-project-store & egdesk-managed-drafts: refuse world-readable 0644 DBs, handle NaN clock, null options, __proto__ & surrogates', async t => {
  const root = makePrivateTmp(t, 'egd-ag-pm-')

  const pDir = path.join(root, 'proj')
  fs.mkdirSync(pDir, { mode: 0o700 })
  const pDb = path.join(pDir, `projects-${createHash('sha256').update('owner-p').digest('hex')}.sqlite`)
  fs.writeFileSync(pDb, '', { mode: 0o644 })
  fs.chmodSync(pDb, 0o644)
  await assert.rejects(() => openEGDeskProjectStore({ directory: pDir, ownerScope: 'owner-p' }), { code: 'INVALID_STORE_SCOPE' })

  const pOkDir = path.join(root, 'proj-ok')
  fs.mkdirSync(pOkDir, { mode: 0o700 })
  const pStore = await openEGDeskProjectStore({ directory: pOkDir, ownerScope: 'owner-p2', now: () => Number.NaN })
  t.after(() => pStore.close())
  const rec = pStore.attachToBoard({ boardId: 'b-1', workspaceRoot: pOkDir, identity: { dev: '1', ino: '2' }, title: '제목 \uD800' })
  assert.ok(Number.isSafeInteger(rec.createdAt) && rec.createdAt > 0)
  assert.equal(rec.title.isWellFormed(), true)

  const dDir = path.join(root, 'draft')
  fs.mkdirSync(dDir, { mode: 0o700 })
  const dDb = path.join(dDir, `${createHash('sha256').update('owner-d').digest('hex')}.sqlite`)
  fs.writeFileSync(dDb, '', { mode: 0o644 })
  fs.chmodSync(dDb, 0o644)
  await assert.rejects(() => openEGDeskManagedDraftStore({ directory: dDir, ownerScope: 'owner-d' }), { code: 'INVALID_STORE_SCOPE' })
  await assert.rejects(() => openEGDeskManagedDraftStore(null), { code: 'INVALID_STORE_SCOPE' })

  const dOkDir = path.join(root, 'draft-ok')
  fs.mkdirSync(dOkDir, { mode: 0o700 })
  const dStore = await openEGDeskManagedDraftStore({ directory: dOkDir, ownerScope: 'owner-d2' })
  t.after(() => dStore.close())
  await assert.rejects(() => dStore.create(JSON.parse('{"id":"d1","head":"h1","__proto__":{"p":1}}')), { code: 'INVALID_DRAFT' })
  const sur = await dStore.create({ id: 'd2', head: 'h1', body: 'hi \uD800 there' })
  assert.equal(sur.body.isWellFormed(), true)
})

test('AG-14 egdesk-private-json-store: blocks ../ path traversal, quarantines nested __proto__ & falls back on NaN clock', t => {
  const parent = makePrivateTmp(t, 'egd-ag-pjs-')
  const dataDir = path.join(parent, 'inner')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  const escaped = openPrivateJsonStore({
    dataDir,
    file: '../escaped.json',
    version: 1,
    maxBytes: 4096,
    empty: () => ({ v: 0 }),
    normalize: d => ({ v: Number(d?.v) || 0 }),
    log: () => {},
  })
  assert.equal(escaped.status, 'unavailable')
  assert.equal(escaped.save({ v: 1 }), false)
  assert.equal(fs.existsSync(path.join(parent, 'escaped.json')), false)

  const pDir = path.join(parent, 'proto')
  fs.mkdirSync(pDir, { mode: 0o700 })
  fs.writeFileSync(path.join(pDir, 'state.json'), '{"version":1,"nested":{"__proto__":{"polluted":true}}}', { mode: 0o600 })
  const st = openPrivateJsonStore({
    dataDir: pDir,
    file: 'state.json',
    version: 1,
    maxBytes: 4096,
    empty: () => ({ ok: true }),
    normalize: d => d,
    log: () => {},
    now: () => Number.NaN,
  })
  assert.equal(st.status, 'recovered')
  assert.equal(fs.readdirSync(pDir).some(n => /^state\.json\.corrupt-\d+-/.test(n)), true)
})

test('AG-15 egdesk-user-guidance: blocks secrets/NFD/0644/NaN clock, honors Gate 120 token label & clamps ?recent', async t => {
  const dir = makePrivateTmp(t, 'egd-ag-ug-')
  const store = createUserGuidanceStore({ dataDir: dir, now: () => Number.NaN, log: () => {} })

  assert.equal(store.propose({ guidance: 'language', value: 'korean', kind: 'AIzaSyD12345678901234567890123456789', strength: 'clear', sourceRef: 'chat-message:m1', thread: 't1' }), null)
  for (const secretThread of [
    '비밀번호: s3cr3t'.normalize('NFD'),
    'AIzaSyD12345678901234567890123456789',
    'sk-proj-1234567890abcdef12345678',
    'ya29.a0ARrdaM1234567890abcdef',
    'Bearer tok_1234567890',
    'Cookie: sid=abc123',
    'lone-\uD800-surrogate',
  ]) {
    assert.equal(store.propose({ guidance: 'language', value: 'korean', kind: 'correction', strength: 'clear', sourceRef: 'chat-message:m2', thread: secretThread }), null)
  }

  // Gate 120: numeric Korean token count must NOT false-positive
  const ok = store.propose({ guidance: 'language', value: 'korean', kind: 'correction', strength: 'clear', sourceRef: 'chat-message:m3', thread: '13,579토큰: PG' })
  assert.ok(ok && ok.id)

  // World-readable 0644 file rejected on load
  const wrDir = makePrivateTmp(t, 'egd-ag-ug-wr-')
  const wrFile = path.join(wrDir, GUIDANCE_FILE)
  fs.writeFileSync(wrFile, JSON.stringify({
    version: 1,
    entries: [{ id: 'ug-0123456789ab', guidance: 'language', value: 'korean', kind: 'correction', strength: 'clear', status: 'applied', seen: 1, sources: [{ ref: 'chat-message:m1', thread: 't1', at: '2026-12-16T00:00:00.000Z' }], createdAt: '2026-12-16T00:00:00.000Z', history: [{ status: 'applied', at: '2026-12-16T00:00:00.000Z', by: 'user' }] }],
  }), { mode: 0o644 })
  fs.chmodSync(wrFile, 0o644)
  assert.equal(createUserGuidanceStore({ dataDir: wrDir, log: () => {} }).size(), 0)

  // ?recent clamped to 1..20
  let seenRecent = null
  const handler = createUserGuidanceHttpHandler({
    store,
    enabled: () => true,
    guard: () => true,
    send: (res, code, body) => { res.code = code; res.body = body },
    receipts: n => { seenRecent = n; return [] },
  })
  const res = { destroyed: false, writableEnded: false, headersSent: false, setHeader() {} }
  await handler({ method: 'GET' }, res, new URL(`http://127.0.0.1:39218${USER_GUIDANCE_PATH}/receipts?recent=999999`))
  assert.equal(res.code, 200)
  assert.equal(seenRecent, 5)
})

test('AG-16 egdesk-memory-fragment-ledger: rejects lone surrogates, guards null options/throwing clock & preserves safe __proto__', t => {
  assert.throws(() => openMemoryFragmentLedger(null), { code: 'MEMORY_FRAGMENT_INVALID_PATH' })
  const dir = makePrivateTmp(t, 'egd-ag-ledger-')
  const ledger = openMemoryFragmentLedger({ dbPath: path.join(dir, 'ledger.sqlite'), now: () => { throw new Error('broken clock') } })
  t.after(() => ledger.close())

  const baseWrite = {
    scopeId: 'scope-ag',
    idempotencyKey: 'idem-1',
    kind: 'fact',
    content: 'valid content',
    sourceRef: 'chat:1',
    consent: { granted: true, grantedAt: '2026-12-16T00:00:00.000Z', scope: 'desk' },
  }
  assert.throws(() => ledger.writeFragment({ ...baseWrite, idempotencyKey: 'idem-sur', content: 'hello \uD800 world' }), { code: 'MEMORY_FRAGMENT_INVALID_INPUT' })
  assert.throws(() => ledger.writeFragment({ ...baseWrite, idempotencyKey: 'idem-meta', metadata: { note: 'bad \uDC00' } }), { code: 'MEMORY_FRAGMENT_INVALID_INPUT' })

  const ok = ledger.writeFragment({ ...baseWrite, idempotencyKey: 'idem-proto', metadata: JSON.parse('{"__proto__":{"p":1}}') })
  assert.equal(ok.replayed, false)
  assert.equal(({}).p, undefined)
  assert.equal(Object.hasOwn(ok.fragment.metadata, '__proto__'), true)
})

test('AG-17 egdesk-smart-read: validates partitionText bounds, rejects corrupt cursor.levels & sanitizes NaN clock', async () => {
  assert.throws(() => partitionText('abcdef', [{ startOffset: -5, endOffset: 3 }], 10), { code: 'ENGINE_CONTEXT_CONFIGURATION_ERROR' })
  assert.throws(() => partitionText('abcdef', [{ startOffset: 0, endOffset: 999 }], 10), { code: 'ENGINE_CONTEXT_CONFIGURATION_ERROR' })

  const engine = new SmartReadEngine({
    store: {
      async listRecords() {
        return [{
          id: 'cur-1',
          stage: 'reader-cursor',
          instanceId: 'other-proc',
          seq: 1,
          readerSessionId: 'rs-1',
          engineId: 'codex',
          engineProfileId: null,
          conversationId: 'c-1',
          clientThreadId: null,
          sourceId: 's-1',
          sourceHash: 'h-1',
          parts: [{ startOffset: 0, endOffset: 6 }],
          next: 0,
          completed: [],
          levels: [['not-a-node']],
        }]
      },
    },
    now: () => Number.NaN,
  })
  assert.ok(Number.isSafeInteger(engine.safeNow()) && engine.safeNow() > 0)
  await assert.rejects(
    () => engine.restoreSession({
      ownerKey: 'o',
      readerSessionId: 'rs-1',
      engineId: 'codex',
      authority: null,
      scopeKey: 'k',
      run: { conversationId: 'c-1' },
      sourceId: 's-1',
      manifest: { hash: 'h-1' },
      text: 'abcdef',
    }),
    { code: 'READER_CURSOR_INVALID' },
  )
})

test('AG-18 egdesk-shell-parse: iterative readBalanced avoids stack overflow, defeats NUL padding, handles ;& fallthrough & ANSI-C surrogates', () => {
  assert.ok(Array.isArray(parseShell('$('.repeat(4000))))
  assert.equal(parseShell('\0'.repeat(8000) + 'rm -rf /')[0]?.words?.[0]?.v, 'rm')

  const fallthrough = parseShell('case x in a) echo ok ;& b) rm -rf / ;; esac')
  const cmds = fallthrough.map(c => c.words?.map(w => w.v)).filter(Boolean)
  assert.equal(cmds.some(w => w[0] === 'rm' && w[1] === '-rf' && w[2] === '/'), true)

  const ansi = parseShell("echo $'hi\\uD800\\x00ok'")
  const arg = ansi[0]?.words?.[1]?.v ?? ''
  assert.equal(arg.isWellFormed(), true)
  assert.equal(arg.includes('\0'), false)
})
