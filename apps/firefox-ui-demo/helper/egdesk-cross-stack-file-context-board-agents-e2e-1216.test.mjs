// Cross-stack live adversarial E2E regression suite (Cycle AA: File + Context/WM + Board-Agent/Talk/Room-Account).
// 파일명 임시 이름(승인 대기): egdesk-cross-stack-file-context-board-agents-e2e-1216.test.mjs
// Pure Node — zero Headless Firefox, zero live bridge or profile touches.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { createEGDeskFileHttpAdapter } from './egdesk-file-http.mjs'
import { createEGDeskFileMount } from './egdesk-file-mount.mjs'
import { createConnectedRootWatcher } from './egdesk-file-watch.mjs'
import { fileChangesFromGitPatch, mergeTurnChanges } from './egdesk-file-change.mjs'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'

import { createContextHttpHandler } from './egdesk-context-http.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { validateResolverRequest, normalizeContextSuggest } from './egdesk-context-resolver.mjs'
import { pruneContextCandidates } from './egdesk-context-pruning.mjs'
import { splitEngineContext, emulateSpill } from './egdesk-engine-context.mjs'
import { planScreenContext, resolveSourceRoot, excerptOf, screenContextPacket } from './egdesk-screen-context.mjs'
import { gateToolOutput, toolResponseText, createSpillStore, classifyContextBlocks } from './egdesk-working-memory-gate.mjs'

import { createBoardAgentAskHttpHandler } from './egdesk-board-agent-ask-http.mjs'
import { createBoardAgentAskService, boardAskPublicError } from './egdesk-board-agent-ask.mjs'
import { selectBoardAgentContext } from './egdesk-board-agent-context.mjs'
import { createBoardAgentDraftTransport } from './egdesk-board-agent-draft.mjs'
import { askBoardBind, createBoardBindTalk, bindCandidates } from './egdesk-board-bind-talk.mjs'
import {
  askBoardMembership,
  createBoardMembershipTalk,
  membershipCards,
  objectParticle,
  boardWord,
} from './egdesk-board-membership-talk.mjs'
import { askMemoByTalk } from './egdesk-memo-by-talk.mjs'
import { askRunProjectPick } from './egdesk-run-project-talk.mjs'
import { ROOM_ACCOUNT_PATH, createRoomAccountHttpHandler } from './egdesk-room-account-http.mjs'

const SECRETS = Object.freeze({
  aiza: 'AIzaSyD9876543210abcdefghijklmnoPQRST',
  ya29: 'ya29.a0AfH6SMBx9876543210abcdefghijk',
  skProj: 'sk-proj-AAAABBBBCCCCDDDDEEEEFFFF11112222',
  bearer: 'Bearer superSecretBearerToken99887766',
  cookie: 'Cookie: session_id=topSecretCookieValue777',
  setCookie: 'Set-Cookie: sid=topSecretSetCookie888; HttpOnly',
  koNfc: '비밀번호: myKoreanSecret9911',
  koNfd: `${'비밀번호'.normalize('NFD')}: myNfdKoreanSecret8822`,
})
const SECRET_MARKERS = Object.freeze([
  'AIzaSyD9876543210',
  'ya29.a0AfH6SMBx9876543210',
  'sk-proj-AAAABBBBCCCCDDDD',
  'superSecretBearerToken99887766',
  'topSecretCookieValue777',
  'topSecretSetCookie888',
  'myKoreanSecret9911',
  'myNfdKoreanSecret8822',
])

function assertNoSecrets(text, label) {
  const s = String(text ?? '')
  for (const marker of SECRET_MARKERS) {
    assert.equal(s.includes(marker), false, `${label} leaked secret marker: ${marker}`)
  }
}

function makeTempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function startServer(t, handler) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${server.address().port}`)
      const handled = await handler(req, res, url, server.address().port)
      if (!handled && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end('{"error":"unhandled"}')
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: String(err?.message || err) }))
      }
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { server, port: server.address().port }
}

function rawHttpRequest(port, rawPayload, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port })
    const chunks = []
    let settled = false
    const done = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { sock.destroy() } catch {}
      if (err) reject(err); else resolve(val)
    }
    const timer = setTimeout(() => done(null, Buffer.concat(chunks).toString('utf8')), timeoutMs)
    sock.on('connect', () => sock.write(rawPayload))
    sock.on('data', chunk => chunks.push(chunk))
    sock.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')))
    sock.on('close', () => done(null, Buffer.concat(chunks).toString('utf8')))
    sock.on('error', err => {
      if (chunks.length) done(null, Buffer.concat(chunks).toString('utf8'))
      else done(err)
    })
  })
}

function httpJson(port, method, pathname, { body, headers = {} } = {}) {
  const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathname,
      headers: {
        host: `127.0.0.1:${port}`,
        ...(payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, res => {
      const chunks = []
      res.on('data', d => chunks.push(d))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

// ============================================================================
// STACK 1 — FILE HTTP + SERVICE + MOUNT + WATCH + CHANGE
// ============================================================================

test('Stack 1: File HTTP live server blocks Host/Origin/CSRF, immediate declared 413 keep-alive desync, symlinks, hardlinks, secret error echoes, and resolves Korean NFD/NFC', async t => {
  const root = makeTempDir(t, 'egd-cs-s1-')
  const outside = path.join(root, 'outside')
  const outsideNested = path.join(outside, 'nested')
  const wsDir = path.join(root, '작업공간'.normalize('NFC'))
  const draftDir = path.join(root, 'drafts')
  fs.mkdirSync(outsideNested, { recursive: true })
  fs.mkdirSync(path.join(wsDir, 'sub'), { recursive: true })
  fs.mkdirSync(draftDir, { recursive: true })

  fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE_SECRET\n')
  fs.writeFileSync(path.join(outsideNested, 'target.txt'), 'OUTSIDE_NESTED\n')
  fs.writeFileSync(path.join(outside, 'hard-target.txt'), 'HARDLINK_ORIGINAL\n')
  fs.writeFileSync(path.join(wsDir, '한글문서.txt'.normalize('NFC')), '한글 NFC 본문\n')
  fs.writeFileSync(path.join(wsDir, '보고서.txt'.normalize('NFD')), '보고서 NFD 본문\n')
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(wsDir, 'symFile.txt'))
  fs.symlinkSync(outside, path.join(wsDir, 'symDir'))
  fs.linkSync(path.join(outside, 'hard-target.txt'), path.join(wsDir, 'hardlink.txt'))

  const bus = createWorkflowEventBus()
  const watcher = createConnectedRootWatcher({ bus, owner: 'egdesk-local', debounceMs: 15 })
  t.after(() => watcher.close())

  let adapter = null
  const { port } = await startServer(t, (req, res, url) => adapter.handle(req, res, { url }))
  adapter = createEGDeskFileHttpAdapter({ draftDirectory: draftDir, port, onRootRegistered: info => watcher.watchRoot(info) })
  t.after(() => adapter.close())

  const reg = await adapter.registerAuthorizedRoot({ ownerScope: 'egdesk-local', absolutePath: wsDir })

  // Non-loopback Host / Origin / Sec-Fetch-Site fail closed 403
  assert.equal((await httpJson(port, 'POST', '/v1/files/list', { body: { directoryId: reg.directoryId }, headers: { host: 'evil.example:39218' } })).status, 403)
  assert.equal((await httpJson(port, 'POST', '/v1/files/list', { body: { directoryId: reg.directoryId }, headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await httpJson(port, 'POST', '/v1/files/list', { body: { directoryId: reg.directoryId }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await httpJson(port, 'POST', '/v1/files/picker/channel', { body: {}, headers: { origin: `http://127.0.0.1:${port}` } })).status, 403)

  // Immediate 413 + Connection: close on declared oversized Content-Length (no buffering stall or keep-alive desync)
  const raw413 = await rawHttpRequest(
    port,
    `POST /v1/files/list HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 9999999\r\nConnection: keep-alive\r\n\r\n{`,
    500,
  )
  assert.match(raw413, /^HTTP\/1\.1 413 /)
  assert.match(raw413, /connection:\s*close/i)

  // Streaming oversize + pipelined second request must produce exactly 1 HTTP response (413)
  const big = JSON.stringify({ directoryId: reg.directoryId, pad: 'x'.repeat(70_000) })
  const small = JSON.stringify({ directoryId: reg.directoryId })
  const rawDesync = await rawHttpRequest(
    port,
    `POST /v1/files/list HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(big)}\r\nConnection: keep-alive\r\n\r\n${big}` +
      `POST /v1/files/list HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(small)}\r\n\r\n${small}`,
    800,
  )
  assert.equal((rawDesync.match(/HTTP\/1\.1 /g) || []).length, 1)
  assert.match(rawDesync, /^HTTP\/1\.1 413 /)

  // Error response redacts secrets embedded in unexpected field names
  const errResp = await httpJson(port, 'POST', '/v1/files/list', {
    body: { directoryId: reg.directoryId, [SECRETS.skProj]: 1, [SECRETS.aiza]: 2, [SECRETS.koNfd]: 3 },
  })
  assert.equal(errResp.status, 400)
  assertNoSecrets(errResp.text, 'File HTTP 400 error')

  // Traversal, symlink ancestors, trailing slash symlinks, NUL refused
  for (const bad of ['../outside/secret.txt', 'symFile.txt', 'symDir', 'symDir/', 'symDir/.', 'symDir/nested/target.txt', 'a\0b']) {
    const r = await httpJson(port, 'POST', '/v1/files/resolve', { body: { rootId: reg.rootId, path: bad } })
    assert.ok(r.status >= 400 && r.json?.ok === false, `expected failure for ${bad}`)
  }

  // Hardlink original mutation refused & lone surrogate in draft update refused
  const hl = await httpJson(port, 'POST', '/v1/files/resolve', { body: { rootId: reg.rootId, path: 'hardlink.txt' } })
  assert.equal(hl.status, 200)
  const draft = (await httpJson(port, 'POST', '/v1/files/drafts/create', { body: { fileId: hl.json.result.id } })).json.result
  assert.equal((await httpJson(port, 'POST', '/v1/files/drafts/update', { body: { draftId: draft.id, expectedHead: draft.head, text: 'bad\uD800sur', operationId: 'op-s' } })).status, 400)
  const upd = (await httpJson(port, 'POST', '/v1/files/drafts/update', { body: { draftId: draft.id, expectedHead: draft.head, text: 'updated', operationId: 'op-1' } })).json.result
  const saveOrig = await httpJson(port, 'POST', '/v1/files/drafts/save-original', { body: { draftId: draft.id, expectedHead: upd.head, bufferRevision: upd.bufferRevision, operationId: 'op-2' } })
  assert.equal(saveOrig.status, 503)
  assert.equal(fs.readFileSync(path.join(outside, 'hard-target.txt'), 'utf8'), 'HARDLINK_ORIGINAL\n')

  // Korean NFD <-> NFC absolute & relative resolvePath parity
  const nfdAbs = path.join(root, '작업공간'.normalize('NFD'), '한글문서.txt'.normalize('NFD'))
  assert.equal((await httpJson(port, 'POST', '/v1/files/resolve', { body: { rootId: reg.rootId, path: nfdAbs } })).status, 200)
  assert.equal((await httpJson(port, 'POST', '/v1/files/resolve', { body: { rootId: reg.rootId, path: '한글문서.txt'.normalize('NFD') } })).status, 200)
  assert.equal((await httpJson(port, 'POST', '/v1/files/resolve', { body: { rootId: reg.rootId, path: '보고서.txt'.normalize('NFC') } })).status, 200)
})

test('Stack 1: file-change decodes C-octal Korean git paths & rejects lone surrogates; file-mount rejects ENOTDIR/symlink; file-watch validates rootId/surrogates and cleans up 0 watchers/timers', async t => {
  const root = makeTempDir(t, 'egd-cs-s1b-')
  const wsDir = path.join(root, 'ws')
  const extDir = path.join(root, 'ext')
  const regFile = path.join(root, 'regular.txt')
  fs.mkdirSync(wsDir); fs.mkdirSync(extDir); fs.writeFileSync(regFile, 'x')
  fs.symlinkSync(extDir, path.join(root, 'symDir'))

  // Octal-escaped Korean path in git checkpoint patch
  const patch = [
    'diff --git "a/\\355\\225\\234\\352\\270\\200.txt" "b/\\355\\225\\234\\352\\270\\200.txt"',
    'new file mode 100644',
    '--- /dev/null',
    '+++ "b/\\355\\225\\234\\352\\270\\200.txt"',
    '@@ -0,0 +1 @@',
    '+안녕',
    '',
  ].join('\n')
  const parsed = fileChangesFromGitPatch(patch)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].path, '한글.txt')

  // Lone UTF-16 surrogate path rejected in mergeTurnChanges
  assert.deepEqual(mergeTurnChanges({ root: '/workspace', checkpoint: [{ path: 'bad\uD800.txt', kind: 'add', diff: 'x', source: 'git' }] }), [])

  // Mount refuses ENOTDIR (regular file ancestor) and symlink ancestor
  assert.throws(() => createEGDeskFileMount({ dataDir: path.join(regFile, 'child') }), TypeError)
  assert.throws(() => createEGDeskFileMount({ dataDir: path.join(root, 'symDir', 'child') }), TypeError)

  // Watcher refuses invalid bus rootId, rejects lone surrogate filename, normalizes NFD -> NFC, cleans up all watchers/timers
  const bus = createWorkflowEventBus()
  const events = []
  const unsub = bus.subscribe({ owner: 'egdesk-local', topics: ['file.changed'] }, ev => events.push(ev))
  let openWatchers = 0
  let activeTimers = 0
  const timers = new Map()
  let tid = 1
  const callbacks = []
  const w = createConnectedRootWatcher({
    bus,
    owner: 'egdesk-local',
    debounceMs: 10,
    watch: (folder, opts, cb) => {
      openWatchers += 1
      callbacks.push(cb)
      let closed = false
      return { on() {}, close() { if (!closed) { closed = true; openWatchers -= 1 } } }
    },
    setTimer: (fn, ms) => {
      const id = tid++
      activeTimers += 1
      timers.set(id, setTimeout(() => { timers.delete(id); activeTimers -= 1; fn() }, ms))
      return id
    },
    clearTimer: id => {
      const h = timers.get(id)
      if (h) { clearTimeout(h); timers.delete(id); activeTimers -= 1 }
    },
  })
  assert.equal(w.watchRoot({ rootId: 'bad root $!', absolutePath: wsDir }), false)
  assert.equal(openWatchers, 0)
  assert.equal(w.watchRoot({ rootId: 'root-ok-1', absolutePath: wsDir }), true)
  callbacks[0]('change', 'bad\uD800name.txt')
  callbacks[0]('change', '보고서.txt'.normalize('NFD'))
  await new Promise(r => setTimeout(r, 35))
  assert.ok(events.every(e => e.payload.relativePath.isWellFormed()))
  assert.ok(events.some(e => e.payload.relativePath === '보고서.txt'.normalize('NFC')))
  callbacks[0]('change', 'pending-on-close.txt')
  w.close()
  unsub()
  assert.equal(openWatchers, 0)
  assert.equal(activeTimers, 0)

  const realW = createConnectedRootWatcher({ bus, owner: 'egdesk-local' })
  assert.equal(realW.watchRoot({ rootId: 'sym-slash', absolutePath: `${path.join(root, 'symDir')}/` }), false)
  assert.equal(realW.watchRoot({ rootId: 'sym-dot', absolutePath: path.join(root, 'symDir', '.') }), false)
  realW.close()
})

// ============================================================================
// STACK 2 — CONTEXT HTTP + RUNTIME + RESOLVER + PRUNING + ENGINE/SCREEN + WM GATE
// ============================================================================

test('Stack 2: Context runtime & HTTP isolate rooms/engines, fix undefined-cid usage bleed, restore Claude bindCardSource, and harden HTTP/resolver/pruning', async t => {
  const dir = makeTempDir(t, 'egd-cs-s2-')
  const store = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir] })
  const runtimeStub = { epoch: 1, runs: new Map(), threads: new Map(), emit() {}, respond() { return true } }
  const authBase = {
    codex: { engineId: 'codex', engineProfileId: 'codex-p1', ownerKey: 'acct-codex-1', epoch: 1 },
    claude: { engineId: 'claude', engineProfileId: 'claude-p1', ownerKey: 'acct-claude-1', epoch: 1 },
  }
  let authCalls = 0
  let forcedErr = null
  const ctxRuntime = new ContextRuntime({
    store,
    getAuthority: route => ({
      ...authBase[route.engineId || 'codex'],
      ...(route.clientThreadId ? { clientThreadId: route.clientThreadId } : {}),
      ...(route.conversationId ? { conversationId: route.conversationId } : {}),
    }),
    claudePublish: () => true,
  })
  ctxRuntime.runtime = runtimeStub
  const origCaps = ctxRuntime.capabilities.bind(ctxRuntime)
  ctxRuntime.capabilities = authority => {
    if (forcedErr) throw forcedErr
    return origCaps(authority)
  }

  const { port } = await startServer(t, (req, res, url, p) => createContextHttpHandler(ctxRuntime, async () => { authCalls += 1 }, { port: p })(req, res, url))

  // 1. readEnvironment with undefined conversationId must not leak another run's usage
  runtimeStub.runs.set('other', { engineId: 'codex', conversationId: undefined, contextUsage: { deliveryDebt: 4242, reservedTokens: 1234 } })
  const env = ctxRuntime.readEnvironment({ engineId: 'codex', ownerKey: 'acct-codex-1', epoch: 1 })
  runtimeStub.runs.clear()
  assert.equal(env.usage.deliveryDebt, 0)

  // 2. Context HTTP: GET /context/captures -> 405 Allow: POST before ensureAuth
  const r405 = await httpJson(port, 'GET', '/context/captures')
  assert.equal(r405.status, 405)
  assert.equal(r405.headers.allow, 'POST')
  assert.equal(authCalls, 0)

  // 3. Context HTTP: query __proto__/constructor refused 400; malformed error.code sanitized
  assert.equal((await httpJson(port, 'GET', '/context/capabilities?__proto__=evil&constructor=bad')).status, 400)
  forcedErr = Object.assign(new Error(`boom ${SECRETS.skProj}`), { code: `bad-${SECRETS.skProj}\nleak`, httpStatus: 400 })
  const rErr = await httpJson(port, 'GET', '/context/capabilities')
  forcedErr = null
  assert.equal(rErr.status, 400)
  assert.equal(rErr.json.code, 'CONTEXT_ERROR')
  assertNoSecrets(rErr.text, 'context HTTP error')

  // 4. Multi-room & multi-engine isolation + Claude bindCardSource restore
  const claudeA = ctxRuntime.authority({ engineId: 'claude', engineProfileId: 'claude-p1', clientThreadId: 'room-C', conversationId: 'conv-C' })
  const capRes = await ctxRuntime.capture({
    engineId: 'claude', engineProfileId: 'claude-p1', clientThreadId: 'room-C',
    expectedContextScope: ctxRuntime.expectedContextScope(claudeA),
    attachments: [{ id: 'doc-1', kind: 'board', label: 'Board Note', content: { text: 'Room C private', mime: 'text/plain', truncated: false } }],
  }, claudeA)
  const srcId = capRes.captures[0].sourceId
  await ctxRuntime.registerThread('conv-C', claudeA)
  const prepared = await ctxRuntime.prepare({
    engineId: 'claude', engineProfileId: 'claude-p1', clientThreadId: 'room-C', conversationId: 'conv-C',
    expectedContextScope: ctxRuntime.expectedContextScope(claudeA),
    contextSnapshotIds: [srcId],
    contextCapabilities: { read: true, reader: false, publishBriefing: true },
  }, claudeA)
  const runC = { engineId: 'claude', engineProfileId: 'claude-p1', clientThreadId: 'room-C', conversationId: 'conv-C', runId: 'run-C1', answerId: 'ans-C1', status: 'inProgress', artifacts: [], activities: [] }
  await ctxRuntime.bindRun(runC, prepared, undefined, claudeA)

  // Cross-room Claude & cross-engine Codex reads fail closed
  assert.equal((await httpJson(port, 'GET', `/context/captures/${srcId}?engineId=claude&engineProfileId=claude-p1&clientThreadId=room-D&conversationId=conv-D`)).status, 403)
  const crossEng = await httpJson(port, 'GET', `/context/captures/${srcId}?engineId=codex&engineProfileId=codex-p1&clientThreadId=room-C&conversationId=conv-C`)
  assert.ok(crossEng.status === 403 || crossEng.status === 404)

  // Claude publishOutput + proposeBriefing (bindCardSource) + restoreRun on restarted instance
  const pubOut = await ctxRuntime.publishOutput(runC, { title: 'Report', markdown: '# Report\nBody.' })
  await ctxRuntime.proposeBriefing(runC, { title: 'Walkthrough', steps: [{ id: 's1', text: 'See report', fallback: 'Open', targets: [{ outputId: pubOut.output.id }] }] })
  const restarted = new ContextRuntime({ store, getAuthority: () => claudeA, claudePublish: () => true })
  restarted.runtime = runtimeStub
  const restoredRun = { engineId: 'claude', engineProfileId: 'claude-p1', clientThreadId: 'room-C', conversationId: 'conv-C', runId: 'run-C1', answerId: 'ans-C1', status: 'completed', artifacts: [], activities: [] }
  await restarted.restoreRun(restoredRun, claudeA)
  assert.equal(restoredRun.context?.briefings?.length, 1)

  // 5. Resolver lone surrogates & prototype objects rejected; pruning never false-prunes null === null
  assert.throws(() => validateResolverRequest({ visible: [], query: 'bad\uD800query' }))
  assert.throws(() => normalizeContextSuggest({ mode: 'always', neverSuggest: [{ kind: 'folder', path: '/tmp/bad\uD800dir' }] }))
  assert.throws(() => validateResolverRequest(Object.create({ boardId: 'inherited' })))
  const pruned = await pruneContextCandidates([{ id: '   ', title: 'Blank' }], { sent: new Map([['   ', null]]) })
  assert.equal(pruned.pruned.length, 0)
})

test('Stack 2: Surrogate-safe slicing, byte caps, secret scrubbing (incl. Cookie/NFD), pre-aborted signals, and symlink root/spill protection', async t => {
  const dir = makeTempDir(t, 'egd-cs-s2b-')
  const emojiKorean = '한글🚀🎉🧪'.repeat(600)
  const allSecrets = Object.values(SECRETS).join('\n  // ')

  // Engine context emulateSpill & splitEngineContext (including oversize header)
  const spilled = emulateSpill({ big: { kind: 'application', value: emojiKorean } }, { limit: { bytes: 1000 }, head: 0.3 })
  assert.equal(spilled.visible.big.isWellFormed(), true)
  const split = splitEngineContext({
    k1: { kind: 'application', value: `[item id=a]\n${emojiKorean}` },
    k2: { kind: 'application', value: `[item id=${'x'.repeat(1200)}]\n${emojiKorean}` },
  }, { limit: { bytes: 1000 } })
  assert.deepEqual(split.oversize, [])
  for (const entry of Object.values(split.context)) {
    assert.equal(entry.value.isWellFormed(), true)
    assert.ok(Buffer.byteLength(entry.value, 'utf8') <= 1000)
  }

  // Screen context secret masking (incl. Cookie/Set-Cookie/NFD) & surrogate-safe slicing
  const ex = excerptOf({ file: 'a.js', symbol: 'handler', line: 1, kind: 'draws' }, {
    map: { sources: {} },
    source: { root: '/virtual', read: () => `function handler() {\n  // ${allSecrets}\n  const e = "${'🚀'.repeat(150)}"\n}\n` },
    limits: { excerptLines: 20, excerptLineChars: 21 },
  })
  assert.ok(Array.isArray(ex.lines))
  assertNoSecrets(ex.lines.join('\n'), 'screen-context excerptOf')
  assert.ok(ex.lines.every(line => line.isWellFormed()))

  const sentScreen = []
  const scRes = await planScreenContext({
    message: `확인 ${SECRETS.bearer}`,
    snapshot: { windows: [{ id: 'w1', kind: 'browser', title: `Win ${SECRETS.skProj}` }], panels: [`panel-${SECRETS.cookie}`] },
    map: { elements: [{ id: 'el1', file: 'ui.js', line: 1, fn: 'draw', ariaLabel: `버튼 ${SECRETS.cookie} ${SECRETS.koNfd}`, text: SECRETS.aiza }], endpoints: [], modules: [], edges: [] },
    client: {
      async decide(req) {
        sentScreen.push(JSON.stringify(req))
        return { usage: {}, answers: { screen_area: { type: 'choice', probabilities: [{ value: req.questions[0].choices[1].value, probability: 0.99 }] }, element_0: { type: 'choice', probabilities: [{ value: 'none of these elements', probability: 0.99 }] } } }
      },
    },
  })
  assertNoSecrets(sentScreen.join('\n'), 'planScreenContext request')
  assertNoSecrets(JSON.stringify(scRes.extraContext), 'planScreenContext packet')
  const spkt = screenContextPacket({ chosen: { area: [{ type: 'area', label: 'a' + '🚀'.repeat(50) }], elements: [], code: [], data: [] }, snapshot: null, db: null, index: null, limits: { packetChars: 391 } })
  assert.equal(spkt.isWellFormed(), true)

  // Working-memory gate goal & block secret scrubbing + __proto__ jsonTextArray rejection
  const wmReqs = []
  const filler = Array.from({ length: 120 }, (_, i) => `step ${i}: building module alpha beta gamma delta epsilon zeta`).join('\n')
  await gateToolOutput({
    text: `header\n${filler}\n${Object.values(SECRETS).join('\n')}\n${filler}\nfooter`,
    kind: 'terminal',
    goal: `fix ${SECRETS.skProj} ${SECRETS.cookie} ${SECRETS.koNfd}`,
    mode: 'advisory',
    egress: { allows: () => true },
    limits: { minTokens: 100, blockLines: 40, maxBlocks: 12, smallBlockLines: 4, anchorContext: 1, headKeep: 1, tailKeep: 3, anchorRatioForced: 0.5, repetitiveShare: 0.6, frequentShape: 8, rareShape: 2, outlierShare: 0.15, previewHead: 2, previewTail: 1, previewParagraphs: 3, previewLineChars: 160, minGain: 0.1, goalChars: 300, blockQuoteChars: 2000, pointerTokens: 1100, pointerLines: 200 },
    client: { async decide(req) { wmReqs.push(JSON.stringify(req)); return { answers: {} } } },
  })
  assert.equal(wmReqs.length, 1)
  assertNoSecrets(wmReqs[0], 'working-memory gate request')
  assert.equal(toolResponseText({ success: true, contentItems: [{ type: 'inputText', text: '{"__proto__":["a","b"]}' }] }, ['__proto__']).reason, 'structured')

  // Pre-aborted AbortSignal makes 0 model calls (egdesk-context-setup.mjs is byte-pinned by conflict-read)
  const ac = new AbortController()
  ac.abort()
  let calls = 0
  const spy = { async decide() { calls += 1; return { answers: {} } } }
  await planScreenContext({ message: 'btn', map: { elements: [{ id: 'e1', file: 'a.js', line: 1, fn: 'f', ariaLabel: 'Btn' }] }, client: spy, signal: ac.signal })
  await gateToolOutput({ text: 'line of text '.repeat(600) + '\n\n' + filler, kind: 'terminal', mode: 'advisory', egress: { allows: () => true }, client: spy, signal: ac.signal })
  await classifyContextBlocks({ blocks: [{ id: 'u1', role: 'user', turn: 1, text: 'g' }, { id: 't1', role: 'tool', turn: 1, text: 'l' }, { id: 'u2', role: 'user', turn: 2, text: 'n' }], mode: 'advisory', egress: { allows: () => true }, client: spy, signal: ac.signal })
  assert.equal(calls, 0)

  // Symlinked workspace roots & planted symlink spill files fail closed
  const repoDir = path.join(dir, 'repo')
  const extDir = path.join(dir, 'ext')
  fs.mkdirSync(repoDir); fs.mkdirSync(extDir)
  fs.writeFileSync(path.join(extDir, 'leak.js'), 'function secretFn() {\n  return "LEAK"\n}\n')
  fs.symlinkSync(extDir, path.join(repoDir, 'sym-sub'))
  assert.equal(resolveSourceRoot({ root: { rel: 'sym-sub' } }, path.join(repoDir, 'map.json'), {}), null)
  assert.equal(excerptOf({ file: 'leak.js', symbol: 'secretFn', line: 1, kind: 'draws' }, { map: { sources: {} }, source: { root: path.join(repoDir, 'sym-sub') } }).reason, 'location')

  const spill = createSpillStore({ dir: path.join(dir, 'spill') })
  const fakeId = randomUUID()
  const extSpill = path.join(extDir, 'secret-spill.txt')
  fs.writeFileSync(extSpill, 'SECRET\n')
  fs.symlinkSync(extSpill, path.join(spill.dir, `${fakeId}.spill`))
  fs.writeFileSync(path.join(spill.dir, `${fakeId}.json`), JSON.stringify({ id: fakeId, lines: 1, bytes: 7, sha256: createHash('sha256').update('SECRET\n').digest('hex'), createdAt: Date.now(), seq: 1 }), { mode: 0o600 })
  assert.throws(() => spill.read(fakeId), { code: 'SPILL_CORRUPT' })
  assert.throws(() => createSpillStore({ dir: path.join(repoDir, 'sym-sub', 'nested-spill') }))
})

// ============================================================================
// STACK 3 — BOARD-AGENT ASK/CONTEXT/DRAFT + TALK FLOWS + ROOM-ACCOUNT HTTP
// ============================================================================

test('Stack 3: Board-Agent ask multi-board isolation, mid-flight demotion fail-closed, 405 Allow, secret redaction, and draft askCode refusal', async t => {
  const boardA = randomUUID()
  const boardB = randomUUID()
  const policies = new Map()
  const identities = new Map([
    [boardA, { boardId: boardA, title: 'Board A', lifecycle: 'active' }],
    [boardB, { boardId: boardB, title: 'Board B', lifecycle: 'active' }],
  ])
  let activeA = true
  const profiles = {
    get(id) {
      if (id === 'agent-a') return { lifecycle: activeA ? 'active' : 'archived', activeRevision: 1, active: activeA ? { revision: 1, hash: 'ha1', body: { name: 'Agent A', model: null, personality: { tone: 'plain' } } } : null }
      if (id === 'agent-b') return { lifecycle: 'active', activeRevision: 1, active: { revision: 1, hash: 'hb1', body: { name: 'Agent B', model: null, personality: { tone: 'plain' } } } }
      return null
    },
  }
  const desk = {
    boardAgentAskIdentity(boardId) {
      const id = identities.get(boardId)
      if (!id) throw Object.assign(new Error('missing'), { code: 'BOARD_NOT_FOUND', httpStatus: 404 })
      if (id.lifecycle !== 'active') throw Object.assign(new Error('inactive'), { code: 'BOARD_NOT_ACTIVE', httpStatus: 409 })
      return { ...id }
    },
    boardAgentAskPolicy(boardId) { const p = policies.get(boardId); return p ? { ...p } : null },
    writeBoardAgentAskPolicy(boardId, expectedVersion, next) {
      const cur = policies.get(boardId)
      if ((cur?.version ?? null) !== expectedVersion) throw Object.assign(new Error('conflict'), { code: 'BOARD_AGENT_ASK_POLICY_CONFLICT', httpStatus: 409 })
      if (!next) { policies.delete(boardId); return }
      policies.set(boardId, { ...next, version: randomUUID(), codeDigest: null, codeUsed: false, codeExpiresAt: null })
    },
    issueBoardAgentAskCode(boardId, expectedVersion, version, codeDigest, expiresAt) {
      const cur = policies.get(boardId)
      if (!cur || cur.version !== expectedVersion) throw Object.assign(new Error('conflict'), { code: 'BOARD_AGENT_ASK_POLICY_CONFLICT', httpStatus: 409 })
      policies.set(boardId, { ...cur, version, codeDigest, codeUsed: false, codeExpiresAt: expiresAt })
    },
    consumeBoardAgentAskCode(boardId, version, codeDigest, nowMs) {
      const cur = policies.get(boardId)
      if (!cur || cur.version !== version || cur.codeDigest !== codeDigest || cur.codeUsed || cur.codeExpiresAt <= nowMs) return false
      cur.codeUsed = true
      return true
    },
    boardAgentAskLifecycle(boardId, action) {
      const id = identities.get(boardId)
      if (!id) throw Object.assign(new Error('missing'), { code: 'BOARD_NOT_FOUND', httpStatus: 404 })
      if (action === 'trash') id.lifecycle = 'trashed'
      return { boardId, lifecycle: id.lifecycle, version: randomUUID() }
    },
  }

  let draftDelay = null
  const draftTransport = createBoardAgentDraftTransport({
    readConfig: () => ({ apiKey: 'test-draft-key-12345', model: 'gpt-draft-test' }),
    fetchImpl: async (url, opts) => {
      if (draftDelay) await draftDelay(opts.signal)
      return new Response(JSON.stringify({
        id: 'resp_1', object: 'response', status: 'completed', model: 'gpt-draft-test', store: false, tools: [], tool_choice: 'none',
        output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Board A answer' }] }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const svc = createBoardAgentAskService({ desk, profiles, selectContext: selectBoardAgentContext, draft: draftTransport })
  t.after(() => svc.close())
  const { port } = await startServer(t, (req, res, url, p) => createBoardAgentAskHttpHandler({ service: svc, port: p })(req, res, url))

  const pA = await httpJson(port, 'POST', '/v1/board-agent-ask/policy', {
    body: { boardId: boardA, action: 'save', expectedVersion: null, profileId: 'agent-a', excerpts: ['Board A public schedule is Tuesday'], publicInstructions: '' },
  })
  assert.equal(pA.status, 200)
  const codeA = (await httpJson(port, 'POST', '/v1/board-agent-ask/policy', { body: { boardId: boardA, action: 'issue', expectedVersion: pA.json.policy.version } })).json.askCode
  assert.equal((await httpJson(port, 'POST', '/v1/board-agent-ask/policy', { body: { boardId: boardB, action: 'save', expectedVersion: null, profileId: 'agent-b', excerpts: ['Board B CONFIDENTIAL'], publicInstructions: '' } })).status, 200)

  const reqPayload = { kind: 'request', requestId: randomUUID(), requestDigest: 'a'.repeat(64), recipient: 'Host', question: 'When is schedule?', excerpt: '', expectedReply: 'Short', askCode: codeA }
  assert.equal((await httpJson(port, 'POST', '/v1/board-agent-ask/prepare', { body: { boardId: boardB, request: reqPayload, mode: 'extract' } })).status, 409)

  // Mid-flight demotion fails closed 409 STALE
  const prep = await httpJson(port, 'POST', '/v1/board-agent-ask/prepare', { body: { boardId: boardA, request: reqPayload, mode: 'draft' } })
  assert.equal(prep.status, 200)
  assert.equal(prep.text.includes('CONFIDENTIAL'), false)
  draftDelay = async sig => {
    activeA = false
    await new Promise(r => setTimeout(r, 150))
    if (sig.aborted) throw new Error('aborted')
  }
  const demoted = await httpJson(port, 'POST', '/v1/board-agent-ask/run', { body: { ticket: prep.json.ticket, confirm: true } })
  draftDelay = null
  activeA = true
  assert.equal(demoted.status, 409)

  // 405 sets Allow: POST
  const m405 = await httpJson(port, 'GET', '/v1/board-agent-ask/run')
  assert.equal(m405.status, 405)
  assert.equal(m405.headers.allow, 'POST')

  // boardAskPublicError redacts secrets
  const pubErr = boardAskPublicError(Object.assign(new Error(`Missing ${SECRETS.skProj} ${SECRETS.koNfd}`), { code: 'BOARD_NOT_FOUND', httpStatus: 404 }))
  assertNoSecrets(pubErr.error, 'boardAskPublicError')

  // Direct draft transport refuses model output echoing an askCode
  const leakTr = createBoardAgentDraftTransport({
    readConfig: () => ({ apiKey: 'test-draft-key-12345', model: 'gpt-draft-test' }),
    fetchImpl: async () => new Response(JSON.stringify({
      id: 'resp_2', object: 'response', status: 'completed', model: 'gpt-draft-test', store: false, tools: [], tool_choice: 'none',
      output: [{ id: 'msg_2', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: `Leaked ${codeA}` }] }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  const st = leakTr.status()
  await assert.rejects(() => leakTr.draft({ question: 'hi', excerpts: ['ok'], replyStyle: 'plain', model: st.model, bindingId: st.bindingId, isCurrent: () => true }), { code: 'BOARD_AGENT_DRAFT_UNAVAILABLE' })
})

test('Stack 3: Talk flows omit card titles, redact secrets, support Korean NFD particles/boardWord, surrogate-safe titles, and safe throwing thresholds; room-account HTTP hardens inputs & awaits async switches', async t => {
  const inputs = []
  const spy = { async decide(req) { inputs.push(req.input); return { answers: {} } } }
  const secretMsg = `요청 ${SECRETS.aiza} ${SECRETS.ya29} ${SECRETS.skProj} ${SECRETS.bearer} ${SECRETS.cookie} ${SECRETS.koNfd}`

  await askBoardBind({ message: secretMsg, boards: [{ id: 'b1', title: `Board ${SECRETS.skProj}` }], currentBoardId: null, client: spy })
  await askBoardMembership({ message: secretMsg, cards: [{ id: 'c1', kind: 'memo', focused: true, self: false, boardId: null, title: 'PRIVATE_CARD_TITLE_DO_NOT_SEND' }], boards: [{ id: 'b1', title: `Board ${SECRETS.aiza}` }], client: spy })
  await askMemoByTalk({ message: secretMsg, hasAnswer: true, memoId: 'm1', client: spy })
  await askRunProjectPick({ message: secretMsg, current: `Cur ${SECRETS.bearer}`, candidates: [{ board: `Proj ${SECRETS.koNfd}`, project: null }], client: spy })

  assert.equal(inputs[1].includes('PRIVATE_CARD_TITLE_DO_NOT_SEND'), false)
  assertNoSecrets(inputs.join('\n'), 'talk flows decision inputs')

  assert.equal(objectParticle('책'.normalize('NFD')), '을')
  assert.equal(objectParticle('메모'.normalize('NFD')), '를')
  assert.equal(boardWord('물류 보드'.normalize('NFD')), '물류 보드'.normalize('NFD'))

  const emojiTitle = 'a' + '🚀'.repeat(50)
  assert.equal(bindCandidates([{ id: 'b1', title: emojiTitle }])[0].title.isWellFormed(), true)
  assert.equal(membershipCards([{ id: 'c1', title: emojiTitle, focused: true }])[0].title.isWellFormed(), true)
  assert.equal((await askRunProjectPick({ message: 'run', candidates: [{ board: 'bad\uD800board' }], client: spy })).reason, 'invalid_input')

  const bt = createBoardBindTalk({ enabled: () => true, client: spy, thresholds: () => { throw new Error('boom') } })
  assert.equal((await bt.intent({ clientThreadId: 'r1', turn: { runId: 'run1' }, message: '연결', boards: [{ id: 'b1', title: 'B1' }] })).status, 'none')
  const mt = createBoardMembershipTalk({ enabled: () => true, client: spy, thresholds: () => { throw new Error('boom') } })
  assert.equal((await mt.intent({ clientThreadId: 'r1', turn: { runId: 'run1' }, message: '넣어', cards: [{ id: 'c1', focused: true, title: 'T' }], boards: [{ id: 'b1', title: 'B1' }] })).status, 'none')

  // Room-account HTTP live chaos
  const unhandled = []
  const onUnhandled = err => unhandled.push(err)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))

  const asyncChat = {
    async switchRoomAccount({ clientThreadId, engineProfileId }) {
      await new Promise(r => setTimeout(r, 10))
      if (engineProfileId === 'reject-me') throw Object.assign(new Error('nope'), { code: 'ENGINE_PROFILE_UNAVAILABLE', httpStatus: 409 })
      return { status: 'switched', clientThreadId, engineProfileId }
    },
  }
  const { port } = await startServer(t, (req, res, url, p) => createRoomAccountHttpHandler({ chat: asyncChat, enabled: () => true, port: p })(req, res, url))

  assert.equal((await httpJson(port, 'POST', ROOM_ACCOUNT_PATH, { body: { clientThreadId: 'r1', engineProfileId: 'p1' }, headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await httpJson(port, 'POST', `${ROOM_ACCOUNT_PATH}?clientThreadId=evil`, { body: { clientThreadId: 'r1', engineProfileId: 'p1' } })).status, 400)
  assert.equal((await httpJson(port, 'POST', ROOM_ACCOUNT_PATH, { body: '{"__proto__":{"x":1},"clientThreadId":"r1","engineProfileId":"p1","extra":1}' })).status, 400)
  assert.equal((await httpJson(port, 'POST', ROOM_ACCOUNT_PATH, { body: { clientThreadId: 'r1\0bad', engineProfileId: 'p1' } })).status, 400)

  const [r1, r2, rErr] = await Promise.all([
    httpJson(port, 'POST', ROOM_ACCOUNT_PATH, { body: { clientThreadId: 'r1', engineProfileId: 'p1' } }),
    httpJson(port, 'POST', ROOM_ACCOUNT_PATH, { body: { clientThreadId: 'r2', engineProfileId: 'p2' } }),
    httpJson(port, 'POST', ROOM_ACCOUNT_PATH, { body: { clientThreadId: 'r3', engineProfileId: 'reject-me' } }),
  ])
  assert.deepEqual(r1.json, { status: 'switched', clientThreadId: 'r1', engineProfileId: 'p1' })
  assert.deepEqual(r2.json, { status: 'switched', clientThreadId: 'r2', engineProfileId: 'p2' })
  assert.equal(rErr.status, 409)
  assert.deepEqual(rErr.json, { status: 'refused', code: 'ENGINE_PROFILE_UNAVAILABLE' })

  const big = JSON.stringify({ clientThreadId: 'r1', engineProfileId: 'x'.repeat(3000) })
  const raw413 = await rawHttpRequest(port, `POST ${ROOM_ACCOUNT_PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(big)}\r\nConnection: keep-alive\r\n\r\n${big}`, 500)
  assert.match(raw413, /^HTTP\/1\.1 413 /)
  assert.match(raw413, /connection:\s*close/i)
  assert.equal(unhandled.length, 0)
})
