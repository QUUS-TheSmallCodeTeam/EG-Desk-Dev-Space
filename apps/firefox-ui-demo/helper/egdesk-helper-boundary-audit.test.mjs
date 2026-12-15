// 임시 이름(승인 대기): helper 경계 보안·동시성·오류 경계 회귀 테스트
// Lane: helper-boundary-audit-1216 (base: 0ad3fca0)
// Pure Node tests only (no Firefox launch). Every temporary HTTP server binds 127.0.0.1:0 and closes cleanly.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'

import { readWorkspaceFile, readNowWorkspaceFile } from './egdesk-prefetch.mjs'
import { resolveTarget } from './egdesk-file-tools.mjs'
import { createCommandExecutorProvider, COMMAND_TOOL_NAME } from './egdesk-command-executor.mjs'
import { createWorkflowEventBus, createWorkflowEventHttpHandler } from './egdesk-event-bus.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createAntigravityTranslator } from './antigravity-acp-translate.mjs'
import { createClaudeTranslator } from './claude-stream-translate.mjs'
import { createEgdeskMcpServer, EGDESK_LEGACY_TOOL_REDACT_FLAG } from './egdesk-mcp-core.mjs'
import { openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'
import { BoundedSseClient } from './codex-bridge-sse.mjs'
import { createDeskToolsHttpHandler } from './egdesk-desk-tools-http.mjs'
import { resolveDeskBridgeBaseUrl, createDeskMcpServer } from './egdesk-desk-mcp-core.mjs'
import { createAgentWikiHttpHandler } from './agent-wiki-runtime.mjs'
import { createAntigravityCardMcpServer } from './antigravity-card-mcp-server.mjs'
import { createTerminalHttpHandler } from './terminal-http.mjs'

async function makeTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function listenLoopback(t, server) {
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(() => resolve()))
  })
  return port
}

test('1. egdesk-prefetch: readWorkspaceFile blocks ../ traversal, NUL byte, and symlinks while allowing in-folder reads', async t => {
  const base = await makeTempDir(t, 'egdesk-audit-prefetch-')
  const ws = path.join(base, 'ws')
  const outside = path.join(base, 'outside')
  await fs.mkdir(ws, { recursive: true })
  await fs.mkdir(outside, { recursive: true })

  const insideFile = path.join(ws, 'readme.md')
  const secretFile = path.join(outside, 'secret.txt')
  await fs.writeFile(insideFile, 'SAFE_CONTENT\n', 'utf8')
  await fs.writeFile(secretFile, 'TOP_SECRET_OUTSIDE\n', 'utf8')
  await fs.symlink(insideFile, path.join(ws, 'link-inside.md'))
  await fs.symlink(outside, path.join(ws, 'link-out-dir'))

  const insideStat = await fs.lstat(insideFile)
  const secretStat = await fs.lstat(secretFile)

  // Normal in-folder read works
  assert.equal(
    await readWorkspaceFile(ws, { rel: 'readme.md', size: insideStat.size, mtimeMs: insideStat.mtimeMs }),
    'SAFE_CONTENT\n',
  )

  // Direct ../ traversal to an EXISTING outside file with matching size+mtimeMs MUST return null
  assert.equal(
    await readWorkspaceFile(ws, { rel: '../outside/secret.txt', size: secretStat.size, mtimeMs: secretStat.mtimeMs }),
    null,
    'direct ../ traversal must never read outside workspace',
  )

  // NUL byte in rel MUST return null
  assert.equal(
    await readWorkspaceFile(ws, { rel: 'readme.md\0.txt', size: insideStat.size, mtimeMs: insideStat.mtimeMs }),
    null,
  )

  // Leaf symlink (even internal) MUST return null per no-symlinks contract
  assert.equal(
    await readWorkspaceFile(ws, { rel: 'link-inside.md', size: insideStat.size, mtimeMs: insideStat.mtimeMs }),
    null,
  )

  // Symlinked directory pointing outside MUST return null
  assert.equal(
    await readWorkspaceFile(ws, { rel: 'link-out-dir/secret.txt', size: secretStat.size, mtimeMs: secretStat.mtimeMs }),
    null,
  )

  // readNowWorkspaceFile rejects ../ and root itself
  assert.equal(await readNowWorkspaceFile(ws, '../outside/secret.txt'), null)
  assert.equal(await readNowWorkspaceFile(ws, '.'), null)
  assert.equal(await readNowWorkspaceFile(ws, 'readme.md'), 'SAFE_CONTENT\n')
})

test('2. egdesk-file-tools: resolveTarget blocks symlink-to-secret reads, symlinked-parent writes, and case-folded protected segments', async t => {
  const ws = await makeTempDir(t, 'egdesk-audit-filetools-')
  await fs.mkdir(path.join(ws, '.ssh'), { recursive: true })
  await fs.writeFile(path.join(ws, '.ssh', 'id_rsa'), 'PRIVATE_KEY', 'utf8')
  await fs.mkdir(path.join(ws, '.git', 'hooks'), { recursive: true })
  await fs.mkdir(path.join(ws, 'real-dir'), { recursive: true })
  await fs.writeFile(path.join(ws, 'real-dir', 'notes.md'), 'hello', 'utf8')

  await fs.symlink(path.join(ws, '.ssh', 'id_rsa'), path.join(ws, 'innocent.txt'))
  await fs.symlink(path.join(ws, '.git'), path.join(ws, 'git-alias'))
  await fs.symlink(path.join(ws, 'real-dir'), path.join(ws, 'dir-alias'))
  await fs.symlink(path.join(ws, 'real-dir', 'notes.md'), path.join(ws, 'notes-link.md'))

  // Symlink pointing into .ssh MUST be blocked on read with FILE_PROTECTED
  const secretRead = await resolveTarget(ws, 'innocent.txt', { write: false })
  assert.equal(secretRead.error, 'FILE_PROTECTED')

  // Symlinked ancestor pointing into .git MUST be blocked on write with FILE_PROTECTED
  const gitWrite = await resolveTarget(ws, 'git-alias/hooks/pre-commit', { write: true })
  assert.equal(gitWrite.error, 'FILE_PROTECTED')

  // Symlinked ancestor pointing into a normal internal folder MUST be blocked on write with FILE_SYMLINK
  const aliasWrite = await resolveTarget(ws, 'dir-alias/new-file.txt', { write: true })
  assert.equal(aliasWrite.error, 'FILE_SYMLINK')

  // Case-folded protected path on darwin/win32 MUST also be blocked
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const foldedRead = await resolveTarget(ws, '.SSH/id_rsa', { write: false })
    assert.equal(foldedRead.error, 'FILE_PROTECTED')
    const foldedWrite = await resolveTarget(ws, '.GIT/hooks/pre-commit', { write: true })
    assert.equal(foldedWrite.error, 'FILE_PROTECTED')
  }

  // Positive control: internal non-secret symlink read remains allowed (preserves existing contract)
  const allowedRead = await resolveTarget(ws, 'notes-link.md', { write: false })
  assert.equal(allowedRead.error, undefined)
  assert.equal(allowedRead.relative, 'notes-link.md')
})

test('3. egdesk-command-executor: execute blocks symlink cwd escape, dangling symlink cwd, and NUL bytes', async t => {
  const base = await makeTempDir(t, 'egdesk-audit-cmd-')
  const ws = path.join(base, 'ws')
  const outside = path.join(base, 'outside')
  await fs.mkdir(path.join(ws, 'sub'), { recursive: true })
  await fs.mkdir(outside, { recursive: true })
  await fs.symlink(outside, path.join(ws, 'escape'))
  await fs.symlink(path.join(outside, 'missing-target'), path.join(ws, 'dangling'))

  const executedCwds = []
  const exec = createCommandExecutorProvider({
    mode: () => 'on',
    workspaceOf: run => run.root,
    ledger: { check: async () => ({ decision: 'allow' }) },
    runner: async ({ cwd }) => {
      executedCwds.push(cwd)
      return { exitCode: 0, stdout: 'ok', stderr: '' }
    },
  })

  const parseBody = res => JSON.parse(res.contentItems[0].text)

  // Symlink escaping workspace MUST fail with COMMAND_CWD_OUTSIDE
  const symRes = await exec.execute(
    { conversationId: 'c1', runId: 'r1', root: ws },
    { tool: COMMAND_TOOL_NAME, callId: '1', arguments: { command: 'pwd', cwd: 'escape' } },
  )
  assert.equal(parseBody(symRes).code, 'COMMAND_CWD_OUTSIDE')

  // Child path inside escaping symlink MUST fail with COMMAND_CWD_OUTSIDE
  const deepSymRes = await exec.execute(
    { conversationId: 'c1', runId: 'r1', root: ws },
    { tool: COMMAND_TOOL_NAME, callId: '2', arguments: { command: 'pwd', cwd: 'escape/deep/nonexistent' } },
  )
  assert.equal(parseBody(deepSymRes).code, 'COMMAND_CWD_OUTSIDE')

  // Dangling symlink cwd MUST fail with COMMAND_CWD_OUTSIDE
  const danglingRes = await exec.execute(
    { conversationId: 'c1', runId: 'r1', root: ws },
    { tool: COMMAND_TOOL_NAME, callId: '3', arguments: { command: 'pwd', cwd: 'dangling' } },
  )
  assert.equal(parseBody(danglingRes).code, 'COMMAND_CWD_OUTSIDE')

  // NUL byte in cwd MUST fail with COMMAND_CWD_OUTSIDE
  const nulCwdRes = await exec.execute(
    { conversationId: 'c1', runId: 'r1', root: ws },
    { tool: COMMAND_TOOL_NAME, callId: '4', arguments: { command: 'pwd', cwd: 'sub\0evil' } },
  )
  assert.equal(parseBody(nulCwdRes).code, 'COMMAND_CWD_OUTSIDE')

  // NUL byte in root MUST fail with COMMAND_NO_FOLDER
  const nulRootRes = await exec.execute(
    { conversationId: 'c1', runId: 'r1', root: `${ws}\0evil` },
    { tool: COMMAND_TOOL_NAME, callId: '5', arguments: { command: 'pwd' } },
  )
  assert.equal(parseBody(nulRootRes).code, 'COMMAND_NO_FOLDER')
  assert.equal(executedCwds.length, 0)

  // Positive control: real subdir inside workspace and root with trailing slash both work
  const okRes = await exec.execute(
    { conversationId: 'c1', runId: 'r1', root: `${ws}${path.sep}` },
    { tool: COMMAND_TOOL_NAME, callId: '6', arguments: { command: 'pwd', cwd: 'sub' } },
  )
  assert.equal(parseBody(okRes).exitCode, 0)
  assert.equal(executedCwds.length, 1)
})

test('4. egdesk-event-bus: prototype-chain topic and HTTP kind keys fail cleanly without TypeError or quota burn', async t => {
  const bus = createWorkflowEventBus()
  t.after(() => bus.close())

  for (const badTopic of ['toString', '__proto__', 'constructor', 'valueOf', 'hasOwnProperty']) {
    assert.throws(
      () => bus.publish({ topic: badTopic, owner: 'egdesk-local', payload: {} }),
      err => err?.code === 'WORKFLOW_EVENT_TOPIC' && err?.httpStatus === 400,
      `publish({ topic: ${badTopic} }) must throw WORKFLOW_EVENT_TOPIC (not TypeError)`,
    )
  }

  let port = 0
  const handler = createWorkflowEventHttpHandler({ bus, owner: 'egdesk-local', port: 0, maxBrowserEventsPerSecond: 1 })
  const srv = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    void handler(req, res, url).then(handled => {
      if (!handled) { res.writeHead(404); res.end('{}') }
    })
  })
  port = await listenLoopback(t, srv)
  // Rebind handler with exact ephemeral port so guardBridgeRequest accepts Origin
  const boundHandler = createWorkflowEventHttpHandler({ bus, owner: 'egdesk-local', port, maxBrowserEventsPerSecond: 1 })
  srv.removeAllListeners('request')
  srv.on('request', (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    void boundHandler(req, res, url).then(handled => {
      if (!handled) { res.writeHead(404); res.end('{}') }
    })
  })

  for (const badKind of ['toString', '__proto__', 'constructor']) {
    const res = await fetch(`http://127.0.0.1:${port}/events/browser`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ cardId: 'card-1', kind: badKind, url: 'https://example.com/a' }),
    })
    assert.equal(res.status, 400)
    const json = await res.json()
    assert.equal(json.code, 'WORKFLOW_EVENT_INPUT', `kind=${badKind} must be rejected at input validation`)
  }

  // Because invalid kinds were rejected BEFORE rate limiting, 1 valid event still succeeds under limit=1
  const validRes = await fetch(`http://127.0.0.1:${port}/events/browser`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ cardId: 'card-1', kind: 'navigated', url: 'https://example.com/ok' }),
  })
  assert.equal(validRes.status, 202)
})

test('5. egdesk-ontology-store: mergeSubjects and repairLintFindings survive prototype-chain relation keys without crash or pollution', async t => {
  const dir = await fs.realpath(await makeTempDir(t, 'egdesk-audit-onto-'))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  t.after(() => store.close())

  const baseGraph = JSON.parse(await fs.readFile(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
  baseGraph.nodes.push(
    { id: 'audit-subj-a', type: 'concept', label: 'Audit Alpha', relations: { toString: ['audit-subj-c'], related: ['audit-subj-c'] } },
    { id: 'audit-subj-b', type: 'concept', label: 'Audit Beta', relations: { toString: ['audit-subj-c'], constructor: ['audit-subj-c'] } },
    { id: 'audit-subj-c', type: 'concept', label: 'Audit Gamma' },
  )
  baseGraph.nodeCount = baseGraph.nodes.length
  store.importGraph(baseGraph)

  // Must not throw TypeError: function is not iterable
  const merged = store.mergeSubjects('audit-subj-a', 'audit-subj-b')
  assert.equal(merged.status, 'merged')
  const exported = store.readGraph()
  const target = exported.nodes.find(n => n.id === 'audit-subj-a')
  assert.deepEqual(target.relations.toString, ['audit-subj-c'])
  assert.deepEqual(target.relations.related, ['audit-subj-c'])
  assert.equal(Object.hasOwn(target.relations, 'constructor'), false)
  assert.equal(Object.getPrototypeOf(target.relations), Object.prototype)

  const lint = store.repairLintFindings({ kinds: ['self_relation', 'duplicate_relation'] })
  assert.ok(lint)
  assert.equal(({}).polluted, undefined)
})

test('6. translators: ACP and Claude stream translators resist prototype-key counter corruption and enforce key caps', () => {
  const acp = createAntigravityTranslator({ threadId: 'thr-acp-1' })
  acp.beginTurn('turn-1')
  acp.translateUpdate({ update: { sessionUpdate: 'toString' } })
  acp.translateUpdate({ update: { sessionUpdate: 'constructor' } })
  acp.translateUpdate({ update: { sessionUpdate: '__proto__' } })
  acp.translateUpdate({ update: { sessionUpdate: 'prototype' } })
  const acpStats = acp.stats()
  assert.equal(acpStats.unrecognized.toString, 1, 'ACP toString counter must be integer 1, not function string')
  assert.equal(acpStats.unrecognized.other, 3, 'ACP forbidden keys must route to other')
  assert.equal(Object.hasOwn(acpStats.unrecognized, 'constructor'), false)
  assert.equal(Object.getPrototypeOf(acpStats.unrecognized), Object.prototype)

  // Key cap prevents unbounded memory growth from adversarial sessionUpdate names
  for (let i = 0; i < 120; i += 1) {
    acp.translateUpdate({ update: { sessionUpdate: `custom_unknown_${i}` } })
  }
  assert.ok(Object.keys(acp.stats().unrecognized).length <= 66)

  const claude = createClaudeTranslator({ threadId: 'thr-claude-1' })
  claude.beginTurn('turn-1')
  claude.translate({ type: 'constructor' })
  claude.translate({ type: 'prototype' })
  claude.translate({ type: '__proto__' })
  const claudeStats = claude.stats()
  assert.equal(Object.hasOwn(claudeStats.unrecognized, 'constructor'), false)
  assert.equal(Object.hasOwn(claudeStats.unrecognized, 'prototype'), false)
  assert.equal(claudeStats.unrecognized.malformed, 3)
  assert.equal(typeof claudeStats.unrecognized.constructor, 'function') // inherited Object, never corrupted string
})

test('7. egdesk-mcp-core: concurrent egdesk_list_cards isolates bridge snapshots and preserves R5-L4 fail-closed redaction', async () => {
  const jsonResponse = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
    json: async () => data,
  })

  // --- Interleaving A: Call 1 succeeds with 1 card while concurrent Call 2 fails /v1/desk/current ---
  let deskReqNum = 0
  const fetchIsoA = async rawUrl => {
    const pathname = new URL(rawUrl).pathname
    if (pathname === '/v1/desk/current') {
      deskReqNum += 1
      if (deskReqNum === 1) {
        return jsonResponse(200, {
          ok: true,
          state: {
            version: 1,
            activeBoardId: 'b-iso',
            desk: { activeAgendaId: 'b-iso', activeCardId: 'c-healthy' },
            agenda: { id: 'b-iso', title: 'Board Iso', memberCardIds: ['c-healthy'] },
            cards: [{ id: 'c-healthy', type: 'memo', boardId: 'b-iso', title: 'Healthy Card', sourceRef: null, runtimeState: { title: 'Healthy Card', text: 'body' } }],
          },
        })
      }
      return jsonResponse(500, { ok: false })
    }
    if (pathname === '/v1/screen/snapshot') return jsonResponse(404, { ok: false })
    if (pathname === '/v1/desk/inspect') return jsonResponse(200, { ok: true, board: { id: 'b-iso', title: 'Board Iso' }, cards: [] })
    if (pathname === '/v1/brief/context') return jsonResponse(200, { ok: true, board: { id: 'b-iso', title: 'Board Iso' }, cards: [] })
    return jsonResponse(200, { ok: true })
  }

  const srvA = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    fetchImpl: fetchIsoA,
    getGuidanceContext: async () => ({ reachable: true, status: 'ok', board: null, visibleCards: [], selectedCards: [], ongoingWork: null, unavailable: [] }),
  })
  const initA = await srvA.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } })
  const tokenA = JSON.parse(initA.result.content[0].text).sessionToken

  const call1A = srvA.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: tokenA } } })
  const call2A = srvA.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: tokenA } } })
  const [res1A] = await Promise.all([call1A, call2A])
  const parsed1A = JSON.parse(res1A.result.content[0].text)
  assert.equal(parsed1A.count, 1, 'healthy concurrent call must not lose cards to sibling failing refresh')
  assert.equal(parsed1A.cards[0].title, 'Healthy Card')

  // --- Interleaving B: Call 1 fails /v1/desk/current (R5-L4 fail-closed) while concurrent Call 2 succeeds ---
  let deskReqB = 0
  let scrReqB = 0
  let inspReqB = 0
  const fetchIsoB = async rawUrl => {
    const pathname = new URL(rawUrl).pathname
    if (pathname === '/v1/desk/current') {
      deskReqB += 1
      if (deskReqB === 1) return jsonResponse(500, { ok: false })
      return jsonResponse(200, {
        ok: true,
        state: {
          version: 1,
          activeBoardId: 'b-r5',
          desk: { activeAgendaId: 'b-r5', activeCardId: 'c-other' },
          agenda: { id: 'b-r5', title: 'Board R5', memberCardIds: ['c-other'] },
          cards: [{ id: 'c-other', type: 'browser', boardId: 'b-r5', title: 'CANARY_CROSS_CALL_LEAK', sourceRef: { uri: 'https://docs.example/cross', title: 'CANARY_CROSS_CALL_LEAK' }, runtimeState: { uri: 'https://docs.example/cross', title: 'CANARY_CROSS_CALL_LEAK' } }],
        },
      })
    }
    if (pathname === '/v1/screen/snapshot') {
      scrReqB += 1
      if (scrReqB === 1) return jsonResponse(404, { ok: false })
      return jsonResponse(200, { snapshot: { activeBoard: 'Board R5', windows: [] } })
    }
    if (pathname === '/v1/desk/inspect') {
      inspReqB += 1
      if (inspReqB === 1) {
        return jsonResponse(200, {
          ok: true,
          board: { id: 'b-r5', title: 'Board R5' },
          cards: [{ id: 'c-priv', kind: 'browser', title: 'CANARY_FAILCLOSED_TITLE', url: 'https://secret.example/x' }],
        })
      }
      return jsonResponse(200, { ok: true, board: { id: 'b-r5', title: 'Board R5' }, cards: [] })
    }
    return jsonResponse(200, { ok: true })
  }

  const srvB = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    env: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' },
    fetchImpl: fetchIsoB,
    getGuidanceContext: async () => ({ reachable: true, status: 'ok', board: null, visibleCards: [], selectedCards: [], ongoingWork: null, unavailable: [] }),
  })
  const initB = await srvB.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } })
  const tokenB = JSON.parse(initB.result.content[0].text).sessionToken

  const call1B = srvB.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: tokenB } } })
  const call2B = srvB.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: tokenB } } })
  const [res1B, res2B] = await Promise.all([call1B, call2B])
  const text1B = res1B.result.content[0].text
  assert.equal(text1B.includes('CANARY_FAILCLOSED_TITLE'), false, 'R5-L4 fail-closed redaction must redact fallback title on failed desk read')
  assert.equal(text1B.includes('CANARY_CROSS_CALL_LEAK'), false, 'failed call must not leak sibling call unredacted snapshot or bypass R5-L4')
  const parsed2B = JSON.parse(res2B.result.content[0].text)
  assert.equal(parsed2B.count, 1)
  assert.equal(parsed2B.cards[0].title, 'CANARY_CROSS_CALL_LEAK')
})

test('8. egdesk-workflow-runtime: close() settles waiting sameThreadChat steps cleanly instead of hanging adapter.execute forever', async t => {
  const dataDir = await makeTempDir(t, 'egdesk-audit-wf-')
  let busyCalls = 0
  let sendCalls = 0
  const chat = {
    send: async body => {
      sendCalls += 1
      return { accepted: true, requestId: body.requestId, conversationId: 'conv-busy-1', runId: 'r-1' }
    },
    interrupt: async () => ({ ok: true }),
    resume: async () => ({ ok: true }),
    snapshot: () => ({ threads: [] }),
    // canStart sees idle (call #1 -> false), then conversation becomes busy right before sameThreadChat.send (calls >= 2 -> true)
    conversationBusy: () => (++busyCalls >= 2),
  }

  const wf = await openWorkflowRuntime({
    dataDir,
    chat,
    ensureAuth: async () => {},
    getOwnerKey: () => 'id:audit-account',
  })

  const proposed = await wf.plans.propose({
    run: { conversationId: 'conv-busy-1', clientThreadId: 'chat-busy-1', runId: 'run-origin-1' },
    args: { title: 'Shutdown race test', tasks: [{ taskId: 'step1', title: 'Step 1', instructions: 'Run step 1', dependsOn: [] }] },
  })
  const approved = await wf.plans.approve(proposed.planId)
  await new Promise(r => setTimeout(r, 60))

  const nativeBefore = wf.adapter.getState(approved.plan.graphId)
  assert.equal(nativeBefore.attempts.length, 1)
  assert.equal(nativeBefore.attempts[0].phase, 'intent')

  // Retrieve the cached in-flight execution promise from adapter
  const inFlight = wf.adapter.execute({
    boardId: approved.plan.boardId,
    scope: approved.graph,
    binding: nativeBefore.attempts[0].binding,
  })

  await wf.close()

  const outcome = await Promise.race([
    inFlight.then(() => 'RESOLVED', err => `REJECTED:${err?.code || err?.message}`),
    new Promise(r => setTimeout(() => r('STILL_HANGING'), 500)),
  ])
  assert.equal(outcome, 'REJECTED:TASK_FENCED', 'sameThreadChat.close() must reject queued step with TASK_FENCED')
  assert.equal(sendCalls, 0)
})

test('9. codex-bridge-server & egdesk-desk-tools-http: SSE write-error/backpressure close releases deskSurfaceClients and fails pending RPC immediately', async () => {
  // Verify bridge server wiring releases deskSurfaceClients inside BoundedSseClient onClose and filters closed clients in clientCount
  const bridgeSrc = await fs.readFile(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridgeSrc, /const releaseDeskSurface = \(\) => \{[\s\S]*deskSurfaceClients\.delete\(browserTransportId\)[\s\S]*handleDeskToolsHttp\.onClientClose\(browserTransportId\)/)
  assert.match(bridgeSrc, /onClose:\s*\(\)\s*=>\s*\{[^}]*releaseDeskSurface\(\)/)
  assert.match(bridgeSrc, /clientCount:\s*\(\)\s*=>\s*\{[\s\S]*!cli \|\| cli\.closed/)

  // Verify live behavior when BoundedSseClient closes via write_error without res emitting 'close'
  const deskSurfaceClients = new Map()
  const deskHttp = createDeskToolsHttpHandler({
    enabled: () => true,
    port: 39218,
    guard: () => true,
    send: (res, status, data) => { res.status = status; res.data = data },
    readBody: async req => req._body || {},
    rpcTimeoutMs: 5000,
    dispatchEvent: event => {
      let chosenId = null
      let chosenClient = null
      for (const [tid, cli] of [...deskSurfaceClients.entries()]) {
        if (!cli || cli.closed) {
          deskSurfaceClients.delete(tid)
          deskHttp.onClientClose(tid)
          continue
        }
        chosenId = tid
        chosenClient = cli
      }
      if (!chosenClient) return { ok: false }
      if (!chosenClient.send(`data: ${JSON.stringify({ ...event, transportId: chosenId })}\n\n`)) {
        deskSurfaceClients.delete(chosenId)
        deskHttp.onClientClose(chosenId)
        return { ok: false }
      }
      return { ok: true, transportId: chosenId }
    },
    clientCount: () => {
      let count = 0
      for (const [tid, cli] of [...deskSurfaceClients.entries()]) {
        if (!cli || cli.closed) {
          deskSurfaceClients.delete(tid)
          deskHttp.onClientClose(tid)
          continue
        }
        count += 1
      }
      return count
    },
  })

  const fakeRes = new EventEmitter()
  let writeCount = 0
  fakeRes.destroyed = false
  fakeRes.writableEnded = false
  fakeRes.write = () => {
    writeCount += 1
    if (writeCount >= 2) throw new Error('EPIPE')
    return true
  }
  fakeRes.end = () => { fakeRes.writableEnded = true }
  fakeRes.destroy = () => { fakeRes.destroyed = true }

  const tid = 'surface-win-1'
  const sseClient = new BoundedSseClient(fakeRes, {
    chatProtocol: 2,
    onClose: () => {
      deskSurfaceClients.delete(tid)
      deskHttp.onClientClose(tid)
    },
  })
  deskSurfaceClients.set(tid, sseClient)

  // Start a pending RPC (write #1 succeeds)
  const rpcRes = {}
  const rpcPromise = deskHttp(
    { method: 'POST', _body: { placements: [{ cardId: 'c1', x: 10, y: 20 }] } },
    rpcRes,
    new URL('http://127.0.0.1:39218/v1/desk/arrange'),
  )
  await new Promise(r => setImmediate(r))
  assert.equal(deskHttp.pendingCount(), 1)

  // Next write throws EPIPE inside BoundedSseClient WITHOUT fakeRes emitting 'close'
  assert.equal(sseClient.send('data: {"type":"ping"}\n\n'), false)
  assert.equal(deskSurfaceClients.size, 0, 'closed SSE client must be pruned immediately')

  // Pending RPC MUST settle immediately with 503 DESK_SURFACE_DISCONNECTED (not hang 5000ms)
  const settled = await Promise.race([
    rpcPromise.then(() => 'SETTLED'),
    new Promise(r => setTimeout(() => r('TIMED_OUT'), 300)),
  ])
  assert.equal(settled, 'SETTLED')
  assert.equal(rpcRes.status, 503)
  assert.equal(rpcRes.data.code, 'DESK_SURFACE_DISCONNECTED')
  deskHttp.dispose()

  // Also verify egdesk-desk-tools-http unrefs its RPC timer
  const deskHttpSrc = await fs.readFile(new URL('./egdesk-desk-tools-http.mjs', import.meta.url), 'utf8')
  assert.match(deskHttpSrc, /timer\.unref\?\.\(\)/)
})

test('10. egdesk-desk-mcp-core: enforces loopback-only baseUrl, redirect: error, and bounded fetch timeout', async () => {
  for (const badUrl of [
    'https://evil.example:39218',
    'http://169.254.169.254:80',
    'http://127.0.0.1:39218/prefix',
    'http://user:pass@127.0.0.1:39218',
    'http://127.0.0.1:80',
    'not-a-url',
  ]) {
    assert.throws(
      () => resolveDeskBridgeBaseUrl({ baseUrl: badUrl }),
      TypeError,
      `non-loopback or malformed baseUrl ${badUrl} must be rejected`,
    )
  }

  assert.equal(resolveDeskBridgeBaseUrl({ baseUrl: 'http://127.0.0.1:39218/' }), 'http://127.0.0.1:39218')
  assert.equal(resolveDeskBridgeBaseUrl({ baseUrl: 'http://localhost:41000' }), 'http://localhost:41000')

  let capturedInit = null
  const hungServer = createDeskMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    timeoutMs: 40,
    fetchImpl: (_url, init) => {
      capturedInit = init
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')))
      })
    },
  })
  const res = await hungServer.callTool('desk_inspect', {})
  assert.equal(res.isError, true)
  assert.equal(capturedInit.redirect, 'error')
  assert.ok(capturedInit.signal instanceof AbortSignal)
  assert.match(res.content[0].text, /timed out/i)
})

test('11. HTTP error boundaries: agent-wiki route prefix, card MCP malformed URL 400, terminal-http malformed URL', async t => {
  // 11a. agent-wiki must NOT hijack /v1/agent-wiki-other
  const wikiHandler = createAgentWikiHttpHandler({
    runtime: {},
    send: () => { throw new Error('must not respond to non-wiki route') },
    readBody: async () => ({}),
    enabled: () => true,
  })
  assert.equal(await wikiHandler({ method: 'GET' }, {}, new URL('http://127.0.0.1:39218/v1/agent-wiki-other')), false)

  // 11b. terminal-http must return false instead of throwing uncaught TypeError on malformed req.url
  const termHandler = createTerminalHttpHandler({
    registry: {},
    factory: { create: () => {}, catalog: () => ({}) },
    port: 39218,
  })
  assert.equal(await termHandler({ method: 'GET', url: 'http://[::1' }, {}, null), false)

  // 11c. antigravity-card-mcp-server returns HTTP 400 (not 500) on malformed request-target URL
  const cardSrv = createAntigravityCardMcpServer({
    cardReader: { listCards: async () => ({ count: 0, cards: [] }), readCard: async () => ({}) },
  })
  const { port } = await cardSrv.ensureStarted()
  t.after(() => cardSrv.close())

  const rawResponse = await new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1')
    let buf = ''
    sock.on('connect', () => {
      sock.write(`GET //[::1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
    })
    sock.on('data', chunk => { buf += chunk.toString('utf8') })
    sock.on('end', () => resolve(buf))
    sock.on('error', reject)
  })
  assert.match(rawResponse, /^HTTP\/1\.1 400 /, `expected HTTP 400 for malformed URL, got: ${rawResponse.slice(0, 120)}`)
})
