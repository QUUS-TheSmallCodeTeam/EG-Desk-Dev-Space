// Reproduction and regression tests for the 5 Antigravity engine bugs found
// during S2 rerun (4e41b9e8):
//   #1 [Blocker] Read-only card MCP permission broker regex mismatch with
//      `agy acp 1.5.24` ("Run " prefix + single-underscore server/tool title)
//   #2 [UI] Approval waiting attention banner stays after declining file write
//      permission (`serverRequest/resolved` -> `approval.resolved` + attention clear)
//   #3 [UX] Empty assistant response after permission decline or auto-denial
//      leaves no guidance in chat (`ANTIGRAVITY_USER_MESSAGES`)
//   #4 [Minor] Antigravity turn interrupt legacy SSE `assistant-error` hardcoded
//      `"Codex response was interrupted."`
//   #5 [Observability] `resumeMode`/`fallbackReason` and MCP call/allow/deny
//      stats missing from bridge standard log and `/v1/state` `engines.antigravity.runtime`
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import readline from 'node:readline'
import {
  ANTIGRAVITY_USER_MESSAGES,
  createAntigravityPermissionBroker,
} from './antigravity-acp-translate.mjs'
import {
  ANTIGRAVITY_ENGINE_ID,
  createAntigravityEngineAdapter,
} from './antigravity-engine-adapter.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  createEgdeskReadOnlyCardReader,
} from './antigravity-card-mcp-server.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { EngineRegistry, publicEngineRow } from './engine-registry.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import * as SurfaceAttention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs'

const NODE_BIN = process.execPath
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
const mcpTitle = (server, tool, { prefix = '', sep = '_' } = {}) => `${prefix}${['mcp', server, tool].join(sep)}`
const RUN_LIST_CARDS_TITLE = mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards', { prefix: 'Run ' })
const RUN_READ_CARD_TITLE = mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card', { prefix: 'Run ' })
const RUN_EVIL_TOOL_TITLE = mcpTitle('evil_server', 'delete_all', { prefix: 'Run ' })

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix))
}

function readySnapshot() {
  return {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [
      { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null },
    ],
    checkedAt: Date.now(),
  }
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = predicate()
    if (val) return val
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error('Timed out waiting for condition')
}

function makeStubAcp({
  loadSupported = true,
  loadBehavior = 'ok',
  mcpHttpSupported = false,
  trace = [],
} = {}) {
  let sessionSeq = 0
  return function stubSpawn() {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let closed = false
    const sessions = new Map()
    const pendingClientReqs = new Map()
    const activePrompts = new Map()
    let clientReqSeq = 0

    const finish = (code, signal = null) => {
      if (closed) return
      closed = true
      rl.close()
      child.stdout.end()
      child.stderr.end()
      process.nextTick(() => child.emit('close', code, signal))
    }
    child.kill = (signal = 'SIGTERM') => { finish(null, signal); return true }
    const send = obj => { if (!closed) child.stdout.write(JSON.stringify(obj) + '\n') }
    const askClient = (method, params) => new Promise((resolve, reject) => {
      const id = ++clientReqSeq
      pendingClientReqs.set(id, { resolve, reject })
      send({ jsonrpc: '2.0', id, method, params })
    })

    async function callMcp(mcpServer, payload) {
      let url = null
      let nonce = null
      if (mcpServer?.type === 'http') {
        url = mcpServer.url
        nonce = (mcpServer.headers || []).find(h => h.name === ANTIGRAVITY_CARD_MCP_HEADER)?.value || null
      } else if (Array.isArray(mcpServer?.env)) {
        url = mcpServer.env.find(e => e.name === 'EGDESK_CARD_MCP_URL')?.value || null
        nonce = mcpServer.env.find(e => e.name === 'EGDESK_CARD_MCP_NONCE')?.value || null
      }
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(nonce ? { [ANTIGRAVITY_CARD_MCP_HEADER]: nonce } : {}),
        },
        body: JSON.stringify(payload),
      })
      if (res.status === 202) return null
      return res.json()
    }

    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity })
    child.stdin.on('finish', () => finish(0, null))
    rl.on('line', async line => {
      if (closed || !line.trim()) return
      let msg
      try { msg = JSON.parse(line) } catch { return }

      if (msg.id !== undefined && !msg.method && pendingClientReqs.has(msg.id)) {
        const waiter = pendingClientReqs.get(msg.id)
        pendingClientReqs.delete(msg.id)
        if (msg.error) waiter.reject(msg.error)
        else waiter.resolve(msg.result)
        return
      }

      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: loadSupported,
              sessionCapabilities: loadSupported ? { load: {} } : {},
              mcpCapabilities: { http: mcpHttpSupported, sse: false },
            },
            agentInfo: { name: 'Stub agy acp 1.5.24', version: '1.5.24' },
            authMethods: [],
          },
        })
        return
      }

      if (msg.method === 'session/new') {
        const sessionId = `s2-sess-${++sessionSeq}`
        const mcpServers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : []
        sessions.set(sessionId, { mcpServers })
        trace.push({ method: 'session/new', sessionId, mcpServers })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId,
            models: { availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }], currentModelId: 'gemini-4-neon-high' },
          },
        })
        return
      }

      if (msg.method === 'session/load') {
        const sessionId = msg.params?.sessionId
        const mcpServers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : []
        trace.push({ method: 'session/load', sessionId, mcpServers })
        if (!loadSupported || loadBehavior === 'not-found') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'Session not found' } })
          return
        }
        sessions.set(sessionId, { mcpServers })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId,
            models: { availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }], currentModelId: 'gemini-4-neon-high' },
          },
        })
        return
      }

      if (msg.method === 'session/cancel') {
        const active = activePrompts.get(msg.params?.sessionId)
        if (active) {
          activePrompts.delete(msg.params.sessionId)
          clearTimeout(active.timer)
          send({ jsonrpc: '2.0', id: active.rpcId, result: { stopReason: 'cancelled' } })
        }
        return
      }

      if (msg.method === 'session/prompt') {
        const sessionId = msg.params?.sessionId
        const rec = sessions.get(sessionId) || { mcpServers: [] }
        const text = (msg.params?.prompt || []).filter(b => b?.type === 'text').map(b => b.text).join('\n')
        const options = [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ]

        if (text.includes('SCENARIO_7_MCP_RUN_PREFIX')) {
          // Exact agy acp 1.5.24 permission request tool names with egdesk-cards prefix
          const p1 = await askClient('session/request_permission', {
            sessionId,
            toolCall: { toolCallId: 'call_list_1', kind: 'other', toolName: RUN_LIST_CARDS_TITLE, title: RUN_LIST_CARDS_TITLE },
            options,
          })
          trace.push({ method: 'perm_result', tool: 'list', result: p1 })
          if (p1?.outcome?.optionId !== 'allow-once') {
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_list_1', status: 'failed', kind: 'other', title: RUN_LIST_CARDS_TITLE } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
            return
          }
          const srv = rec.mcpServers[0]
          await callMcp(srv, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'agy', version: '1.5.24' } } })
          const listRes = await callMcp(srv, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } })

          const p2 = await askClient('session/request_permission', {
            sessionId,
            toolCall: { toolCallId: 'call_read_1', kind: 'other', toolName: RUN_READ_CARD_TITLE, title: RUN_READ_CARD_TITLE, rawInput: { cardId: 'card-1' } },
            options,
          })
          trace.push({ method: 'perm_result', tool: 'read', result: p2 })
          if (p2?.outcome?.optionId !== 'allow-once') {
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
            return
          }
          const readRes = await callMcp(srv, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-1' } } })
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: JSON.stringify({ list: JSON.parse(listRes.result.content[0].text), read: JSON.parse(readRes.result.content[0].text) }) },
              },
            },
          })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          return
        }

        if (text.includes('SCENARIO_4_DECLINE_EMPTY')) {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-edit-1', kind: 'edit', status: 'in_progress', title: 'File hello.txt', locations: [{ path: '/tmp/hello.txt' }] } } })
          const perm = await askClient('session/request_permission', {
            sessionId,
            toolCall: { toolCallId: 'tc-edit-1', kind: 'edit', title: 'File hello.txt', locations: [{ path: '/tmp/hello.txt' }] },
            options,
          })
          trace.push({ method: 'perm_result', tool: 'edit', result: perm })
          const failed = perm?.outcome?.optionId !== 'allow-once'
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-edit-1', kind: 'edit', status: failed ? 'failed' : 'completed', title: 'File hello.txt' } } })
          // End turn with ZERO agent_message_chunk (reproduces S2 Scenario 4)
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          return
        }

        if (text.includes('SCENARIO_4_DECLINE_WITH_TEXT')) {
          await askClient('session/request_permission', {
            sessionId,
            toolCall: { toolCallId: 'tc-edit-2', kind: 'edit', title: 'File hello.txt' },
            options,
          })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '파일을 만들지 않았습니다.' } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          return
        }

        if (text.includes('SCENARIO_AUTO_DENY_EMPTY')) {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-bad-1', kind: 'other', status: 'in_progress', title: RUN_EVIL_TOOL_TITLE } } })
          await askClient('session/request_permission', {
            sessionId,
            toolCall: { toolCallId: 'tc-bad-1', kind: 'other', title: RUN_EVIL_TOOL_TITLE },
            options,
          })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-bad-1', kind: 'other', status: 'failed', title: RUN_EVIL_TOOL_TITLE } } })
          // End turn with ZERO agent_message_chunk (reproduces S2 Scenario 7 auto-deny UX)
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          return
        }

        if (text.includes('SCENARIO_3_CANCEL')) {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '1\n2\n3\n' } } } })
          const timer = setTimeout(() => {
            if (!activePrompts.has(sessionId)) return
            activePrompts.delete(sessionId)
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          }, 5000)
          timer.unref?.()
          activePrompts.set(sessionId, { rpcId: msg.id, timer })
          return
        }

        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `OK:${text}` } } } })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })
    return child
  }
}

test('Bug #1: permission broker allows agy acp 1.5.24 Run prefix single-underscore read-only tools and rejects mutating/other/spoofed tools', async t => {
  const options = [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ]
  const brokerOn = createAntigravityPermissionBroker({ threadId: 't-b1', allowReadOnlyMcpTools: true })

  // Allowed read-only egdesk-cards formats (explicit name/toolName with mandatory egdesk-cards prefix)
  const allowedNames = [
    RUN_LIST_CARDS_TITLE,
    RUN_READ_CARD_TITLE,
    mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards'),
    mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card'),
    mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards', { prefix: 'Run ', sep: '__' }),
    mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card', { sep: '__' }),
    'egdesk-cards: egdesk_list_cards',
    'Run egdesk-cards: egdesk_read_card',
    'egdesk-cards/egdesk_list_cards',
    'egdesk-cards.egdesk_read_card',
    'egdesk-cards. egdesk_list_cards',
    `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}_egdesk_list_cards`,
    `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}__egdesk_read_card`,
  ]
  for (let i = 0; i < allowedNames.length; i++) {
    const res = brokerOn.request(i + 1, {
      toolCall: { toolCallId: `allow-${i}`, kind: i % 2 === 0 ? 'other' : 'read', toolName: allowedNames[i], title: allowedNames[i] },
      options,
    })
    assert.equal(res.autoApproved, true, `expected auto-approve for "${allowedNames[i]}"`)
    assert.deepEqual(res.response, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  }

  // Strictly rejected: title-only (no explicit name/toolName), missing egdesk-cards prefix,
  // mutating, unregistered, other servers, command injection, spoofed title, locations, execute/edit kinds
  const rejectedCases = [
    { kind: 'other', title: RUN_LIST_CARDS_TITLE },
    { kind: 'read', title: 'egdesk-cards: egdesk_read_card' },
    { kind: 'other', name: 'egdesk_list_cards', title: 'egdesk_list_cards' },
    { kind: 'read', toolName: 'egdesk_read_card()', title: 'egdesk_read_card()' },
    { kind: 'other', name: 'Run egdesk_list_cards', title: 'Run egdesk_list_cards' },
    { kind: 'other', toolName: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_write_card', { prefix: 'Run ' }) },
    { kind: 'other', toolName: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_browser_click', { prefix: 'Run ' }) },
    { kind: 'other', toolName: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_delete_card', { prefix: 'Run ' }) },
    { kind: 'other', toolName: mcpTitle('other-server', 'egdesk_list_cards', { prefix: 'Run ' }) },
    { kind: 'other', toolName: mcpTitle('other-server', 'egdesk_read_card', { prefix: 'Run ', sep: '__' }) },
    { kind: 'other', toolName: 'other-server: egdesk_list_cards' },
    { kind: 'other', toolName: `Run ${['mcp', 'egdesk_list_cards'].join('_')}` },
    { kind: 'other', toolName: ['mcp', 'egdesk_read_card'].join('_') },
    { kind: 'other', toolName: `${RUN_LIST_CARDS_TITLE} && rm -rf /` },
    { kind: 'other', toolName: `${RUN_LIST_CARDS_TITLE} extra` },
    { kind: 'other', name: 'write_file', title: RUN_LIST_CARDS_TITLE },
    { kind: 'other', toolName: mcpTitle('other', 'egdesk_read_card'), title: RUN_READ_CARD_TITLE },
    { kind: 'read', toolName: RUN_READ_CARD_TITLE, title: RUN_READ_CARD_TITLE, locations: [{ path: '/etc/hosts' }] },
    { kind: 'other', toolName: RUN_LIST_CARDS_TITLE, title: RUN_LIST_CARDS_TITLE, rawInput: { command: 'cat /etc/hosts' } },
  ]
  for (let i = 0; i < rejectedCases.length; i++) {
    const res = brokerOn.request(100 + i, {
      toolCall: { toolCallId: `deny-${i}`, ...rejectedCases[i] },
      options,
    })
    assert.equal(res.autoApproved, undefined, `must NOT auto-approve case ${i}: ${JSON.stringify(rejectedCases[i])}`)
    assert.equal(res.denied, true, `must auto-deny case ${i}`)
    assert.equal(res.reason, 'unsupported_tool_kind')
  }

  // Mutating ACP kinds (execute/edit/delete/move) never auto-approve even with matching title
  for (const kind of ['execute', 'edit', 'delete', 'move']) {
    const res = brokerOn.request(200, {
      toolCall: {
        toolCallId: `kind-${kind}`,
        kind,
        title: RUN_LIST_CARDS_TITLE,
        ...(kind === 'execute' ? { rawInput: { command: 'echo hi' } } : {}),
      },
      options,
    })
    assert.equal(res.autoApproved, undefined, `kind=${kind} must never auto-approve`)
    assert.ok(res.serverRequest, `kind=${kind} must route to approval card`)
  }

  // Flag off (`allowReadOnlyMcpTools: false`) never auto-approves
  const brokerOff = createAntigravityPermissionBroker({ threadId: 't-b1-off', allowReadOnlyMcpTools: false })
  const offRes = brokerOff.request(300, {
    toolCall: { toolCallId: 'off-1', kind: 'other', title: RUN_LIST_CARDS_TITLE },
    options,
  })
  assert.equal(offRes.denied, true)
  assert.equal(offRes.reason, 'unsupported_tool_kind')

  // End-to-end Scenario 7 reproduction with stub agy acp 1.5.24 + real local loopback MCP server
  const dir = makeTempDir('agy-b1-e2e-')
  const deskDir = makeTempDir('agy-b1-desk-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(deskDir, { recursive: true, force: true })
  })
  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-b1' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [{ id: 'card-1', type: 'browser', title: 'S2 Demo Card', runtimeState: { uri: 'https://example.com/s2', visibleText: ['Hello from card 1'] } }],
      memos: [],
      shapes: [],
    },
  })
  const trace = []
  const logs = []
  const prevAgy = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevAgy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevAgy })

  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => false }))
  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    cardReader: createEgdeskReadOnlyCardReader({ getDeskStore: () => deskStore }),
    log: line => logs.push(line),
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: makeStubAcp({ trace }) },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  const chat = new CodexChatRuntime({ engines: reg })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)

  const run = await chat.send({ message: 'SCENARIO_7_MCP_RUN_PREFIX', engineId: 'antigravity', cwd: dir })
  const done = await waitFor(() => {
    const r = chat.snapshot(run.conversationId).runs.find(x => x.runId === run.runId)
    return r?.status === 'completed' ? r : null
  })
  const reply = JSON.parse(done.messages.find(m => m.role === 'assistant').text)
  assert.equal(reply.list.count, 1)
  assert.equal(reply.list.cards[0].title, 'S2 Demo Card')
  assert.equal(reply.read.status, 'read')
  assert.deepEqual(reply.read.visibleText, ['Hello from card 1'])
  assert.equal(trace.filter(e => e.method === 'perm_result' && e.result?.outcome?.optionId === 'allow-once').length, 2)
})

test('Bug #2 & Bug #3: declining or auto-denying clears approval banner immediately via approval.resolved and shows Korean fallback when messages are empty', async t => {
  const dir = makeTempDir('agy-b23-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const prevAgy = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevAgy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevAgy })

  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: makeStubAcp() },
  })
  t.after(() => agy.dispose())

  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  reg.register(agy)

  const sseEvents = []
  let attention = SurfaceAttention.emptyAttention()
  const chat = new CodexChatRuntime({
    engines: reg,
    emit: ev => {
      sseEvents.push(ev)
      attention = SurfaceAttention.noteChatEvent(attention, ev, { chatVisible: true, agentName: 'Antigravity' })
    },
  })
  agy.subscribe({
    notification: (_id, msg) => { void chat.handleNotification(msg) },
    serverRequest: (_id, msg) => { void chat.handleServerRequest(msg) },
    connection: (_id, state) => { chat.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready) },
  })
  chat.setConnection('antigravity', true)

  // Bug #2 + #3a: File write permission declined -> approval.resolved emitted, pendingApprovals empty, banner cleared, Korean notice added
  const run1 = await chat.send({ message: 'SCENARIO_4_DECLINE_EMPTY', engineId: 'antigravity', cwd: dir })
  const approval = await waitFor(() => chat.snapshot(run1.conversationId).runs.find(r => r.runId === run1.runId)?.pendingApprovals?.[0])
  assert.equal(approval.kind, 'fileChange')
  assert.equal(SurfaceAttention.attentionNotice(attention)?.reason, 'approval')
  assert.equal(SurfaceAttention.attentionNotice(attention)?.agentName, 'Antigravity')

  await chat.replyApproval({ ...run1, approvalId: approval.approvalId, decision: 'decline' })
  const done1 = await waitFor(() => {
    const r = chat.snapshot(run1.conversationId).runs.find(x => x.runId === run1.runId)
    return r?.status === 'completed' ? r : null
  })
  assert.deepEqual(done1.pendingApprovals, [])
  assert.ok(sseEvents.some(e => e.runId === run1.runId && e.event === 'approval.resolved' && e.details?.approvalId === approval.approvalId),
    'approval.resolved must be emitted when user declines Antigravity approval')
  assert.equal(SurfaceAttention.attentionNotice(attention), null, 'top approval banner must disappear immediately after decline')

  // Bug #3a: single-constant Korean fallback message present because agy acp returned messages: []
  const assistant1 = done1.messages.find(m => m.role === 'assistant')
  assert.ok(assistant1, 'fallback assistant message must be shown when messages would be empty after decline')
  assert.equal(assistant1.text, ANTIGRAVITY_USER_MESSAGES.permissionDeclined)

  // Bug #3b: When agy acp DOES return assistant text after decline, keep its text without injecting fallback
  const run2 = await chat.send({ message: 'SCENARIO_4_DECLINE_WITH_TEXT', conversationId: run1.conversationId, engineId: 'antigravity' })
  const approval2 = await waitFor(() => chat.snapshot(run1.conversationId).runs.find(r => r.runId === run2.runId)?.pendingApprovals?.[0])
  await chat.replyApproval({ ...run2, approvalId: approval2.approvalId, decision: 'decline' })
  const done2 = await waitFor(() => {
    const r = chat.snapshot(run1.conversationId).runs.find(x => x.runId === run2.runId)
    return r?.status === 'completed' ? r : null
  })
  assert.equal(done2.messages.filter(m => m.role === 'assistant').length, 1)
  assert.equal(done2.messages.find(m => m.role === 'assistant').text, '파일을 만들지 않았습니다.')
  assert.equal(SurfaceAttention.attentionNotice(attention), null)

  // Bug #3c: Auto-denied permission + empty messages -> Korean auto-denied fallback message
  const run3 = await chat.send({ message: 'SCENARIO_AUTO_DENY_EMPTY', conversationId: run1.conversationId, engineId: 'antigravity' })
  const done3 = await waitFor(() => {
    const r = chat.snapshot(run1.conversationId).runs.find(x => x.runId === run3.runId)
    return r?.status === 'completed' ? r : null
  })
  const assistant3 = done3.messages.find(m => m.role === 'assistant')
  assert.ok(assistant3)
  assert.equal(assistant3.text, ANTIGRAVITY_USER_MESSAGES.permissionAutoDenied)

  // Bug #2 safety net in EGDeskSurfaceAttention: Antigravity run.completed clears stale approval notice even if approval.resolved was skipped
  let modelAgy = SurfaceAttention.emptyAttention()
  modelAgy = SurfaceAttention.noteChatEvent(modelAgy, { v: 2, engineId: 'antigravity', event: 'approval.required', runId: 'r-agy', details: {} }, { chatVisible: true, agentName: 'Antigravity' })
  assert.equal(SurfaceAttention.attentionNotice(modelAgy)?.reason, 'approval')
  modelAgy = SurfaceAttention.noteChatEvent(modelAgy, { v: 2, engineId: 'antigravity', event: 'run.completed', runId: 'r-agy', details: { status: 'completed' } }, { chatVisible: true, agentName: 'Antigravity' })
  assert.equal(SurfaceAttention.attentionNotice(modelAgy), null)
})

test('Bug #4: Antigravity turn interrupt emits Antigravity message in SSE assistant-error while Codex keeps exact baseline wording', async t => {
  const dir = makeTempDir('agy-b4-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const prevAgy = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevAgy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevAgy })

  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: makeStubAcp() },
  })
  t.after(() => agy.dispose())

  const codexAdapter = createCodexEngineAdapter({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'codex-t-b4' }, cwd: dir, model: 'gpt-5' }
      if (method === 'turn/start') return { turn: { id: 'codex-turn-1', status: 'inProgress', items: [] } }
      return {}
    },
    respond: () => {},
    isReady: () => true,
  })

  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(codexAdapter)
  reg.register(agy)

  const legacyEvents = []
  const chat = new CodexChatRuntime({ engines: reg, emitLegacy: ev => legacyEvents.push(ev) })
  agy.subscribe({
    notification: (_id, msg) => { void chat.handleNotification(msg) },
    serverRequest: (_id, msg) => { void chat.handleServerRequest(msg) },
    connection: (_id, state) => { chat.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready) },
  })
  chat.setConnection('codex', true)
  chat.setConnection('antigravity', true)

  // Antigravity interrupt
  const agyRun = await chat.send({ message: 'SCENARIO_3_CANCEL', engineId: 'antigravity', cwd: dir })
  await waitFor(() => chat.snapshot(agyRun.conversationId).runs.find(r => r.runId === agyRun.runId)?.messages.some(m => m.text.includes('1\n')))
  await chat.interrupt(agyRun)
  await waitFor(() => chat.snapshot(agyRun.conversationId).runs.find(r => r.runId === agyRun.runId)?.status === 'interrupted')

  const agyErr = legacyEvents.find(e => e.type === 'assistant-error' && e.conversationId === agyRun.conversationId)
  assert.ok(agyErr)
  assert.equal(agyErr.error, ANTIGRAVITY_USER_MESSAGES.interrupted)
  assert.equal(agyErr.error.includes('Codex'), false, 'Antigravity interrupt must not say Codex')

  // Codex interrupt keeps exact baseline wording
  const codexRun = await chat.send({ message: 'Cancel codex turn', engineId: 'codex', cwd: dir })
  await chat.handleNotification({ method: 'turn/started', params: { threadId: codexRun.conversationId, turn: { id: codexRun.runId, status: 'inProgress', items: [] } } })
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: codexRun.conversationId, turn: { id: codexRun.runId, status: 'interrupted', items: [] } } })
  const codexErr = legacyEvents.find(e => e.type === 'assistant-error' && e.conversationId === codexRun.conversationId)
  assert.ok(codexErr)
  assert.equal(codexErr.error, 'Codex response was interrupted.')
})

test('Bug #5: resumeMode/fallbackReason and MCP call/allow/deny stats are logged to bridge log and exposed safely in /v1/state engines.antigravity.runtime', async t => {
  const dir = makeTempDir('agy-b5-cwd-')
  const storeDir = makeTempDir('agy-b5-store-')
  const deskDir = makeTempDir('agy-b5-desk-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(storeDir, { recursive: true, force: true })
    fs.rmSync(deskDir, { recursive: true, force: true })
  })

  const prev = { agy: process.env.EGDESK_ENGINE_ANTIGRAVITY, res: process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME, mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP }
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = 'on'
  t.after(() => {
    if (prev.agy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prev.agy
    if (prev.res === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME; else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prev.res
    if (prev.mcp === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP; else process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = prev.mcp
  })

  const chatStore = openChatStore({ dataDir: storeDir, ownerScope: 'test-b5' })
  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-b5' })
  t.after(() => { chatStore.close(); deskStore.close() })
  const SECRET_PHRASE = 'PRIVATE_USER_BODY_DO_NOT_LOG_98765'
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [{ id: 'card-1', type: 'browser', title: 'Private Card Title', runtimeState: { uri: 'https://private.example.test/doc', visibleText: [SECRET_PHRASE] } }],
      memos: [],
      shapes: [],
    },
  })

  const logs = []
  let loadSupported = true
  let loadBehavior = 'ok'
  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    getChatStore: () => chatStore,
    getDeskStore: () => deskStore,
    log: line => logs.push(line),
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: (...args) => makeStubAcp({ loadSupported, loadBehavior })(...args) },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  const chat = new CodexChatRuntime({ engines: reg, store: chatStore })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)

  // 1. Run MCP turn + auto-deny turn
  const t1 = await chat.send({ clientThreadId: 'room-b5', message: `SCENARIO_7_MCP_RUN_PREFIX ${SECRET_PHRASE}`, engineId: 'antigravity', cwd: dir })
  await waitFor(() => chat.snapshot(t1.conversationId).runs.find(r => r.runId === t1.runId)?.status === 'completed')
  const t2 = await chat.send({ clientThreadId: 'room-b5', conversationId: t1.conversationId, message: 'SCENARIO_AUTO_DENY_EMPTY', engineId: 'antigravity' })
  await waitFor(() => chat.snapshot(t1.conversationId).runs.find(r => r.runId === t2.runId)?.status === 'completed')

  // Also test MCP rejection (unknown tool) and auth failure directly on the MCP server
  const startedMcp = await wiring.mcpServer.ensureStarted()
  const badAuthRes = await fetch(startedMcp.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  assert.equal(badAuthRes.status, 403)
  const testNonce = wiring.mcpServer.registerSession({ threadId: 't-obs' })
  await fetch(startedMcp.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: testNonce },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_mutate_card', arguments: {} } }),
  })
  wiring.mcpServer.unregisterSession(testNonce)

  // 2. Release & resume via session/load
  await wiring.engine.releaseThread(t1.conversationId)
  await wiring.engine.resumeThread({ threadId: t1.conversationId, cwd: dir, clientThreadId: 'room-b5' })

  let agyRow = reg.publicEngines().find(e => e.id === 'antigravity')
  assert.equal(agyRow.runtime.resume.enabled, true)
  assert.equal(agyRow.runtime.resume.lastMode, 'session_load')
  assert.equal(agyRow.runtime.resume.lastFallbackReason, null)
  assert.deepEqual(agyRow.runtime.resume.counts, { session_load: 1, summary_fallback: 0 })

  // 3. Release & resume via summary_fallback (load_session_failed)
  await wiring.engine.releaseThread(t1.conversationId)
  loadSupported = true
  loadBehavior = 'not-found'
  await wiring.engine.resumeThread({ threadId: t1.conversationId, cwd: dir, clientThreadId: 'room-b5' })

  agyRow = reg.publicEngines().find(e => e.id === 'antigravity')
  assert.equal(agyRow.runtime.resume.lastMode, 'summary_fallback')
  assert.equal(agyRow.runtime.resume.lastFallbackReason, 'load_session_failed')
  assert.deepEqual(agyRow.runtime.resume.counts, { session_load: 1, summary_fallback: 1 })

  // 4. Verify MCP runtime stats in /v1/state engines[]
  assert.equal(agyRow.runtime.mcp.enabled, true)
  assert.equal(agyRow.runtime.mcp.calls, 2)
  assert.equal(agyRow.runtime.mcp.allowed, 2)
  assert.equal(agyRow.runtime.mcp.rejected, 1)
  assert.equal(agyRow.runtime.mcp.authFailed, 1)
  assert.deepEqual(agyRow.runtime.mcp.toolCallsByName, { egdesk_list_cards: 1, egdesk_read_card: 1 })
  assert.equal(agyRow.runtime.mcp.permissionAutoApproved, 2)
  assert.equal(agyRow.runtime.mcp.permissionAutoDenied, 1)
  assert.equal(agyRow.runtime.mcp.lastDeniedReason, 'unsupported_tool_kind')

  // 5. Verify bridge log lines contain resumeMode/fallbackReason and MCP allow/reject/deny metadata
  assert.ok(logs.some(l => l.includes('antigravity resume mode=session_load fallbackReason=none')))
  assert.ok(logs.some(l => l.includes('antigravity resume mode=summary_fallback fallbackReason=load_session_failed')))
  assert.ok(logs.some(l => l.includes('antigravity mcp event=tool_call outcome=allowed tool=egdesk_list_cards')))
  assert.ok(logs.some(l => l.includes('antigravity mcp event=tool_call outcome=allowed tool=egdesk_read_card')))
  assert.ok(logs.some(l => l.includes('antigravity mcp event=tool_call outcome=rejected reason=unknown_tool')))
  assert.ok(logs.some(l => l.includes('antigravity mcp event=auth outcome=rejected reason=invalid_session')))
  assert.ok(logs.some(l => l.includes('antigravity mcp permission outcome=auto_approved')))
  assert.ok(logs.some(l => l.includes('antigravity permission outcome=auto_denied reason=unsupported_tool_kind')))

  // 6. Safety: NO conversation bodies, card text, card URLs, or nonces in logs or /v1/state runtime
  const serializedLogs = logs.join('\n')
  const serializedRuntime = JSON.stringify(agyRow.runtime)
  for (const forbidden of [SECRET_PHRASE, 'Private Card Title', 'private.example.test', testNonce]) {
    assert.equal(serializedLogs.includes(forbidden), false, `bridge log must not leak ${forbidden}`)
    assert.equal(serializedRuntime.includes(forbidden), false, `/v1/state runtime must not leak ${forbidden}`)
  }

  // 7. publicEngineRow strips unknown keys and keeps Codex runtime byte-clean
  const codexRow = reg.publicEngines().find(e => e.id === 'codex')
  assert.deepEqual(Object.keys(codexRow.runtime).sort(), ['idleTimeoutMs', 'residentLimit', 'residentProcesses'])
  const sanitized = publicEngineRow({
    id: 'antigravity',
    status: 'ready',
    runtime: {
      residentProcesses: 1,
      residentLimit: 2,
      idleTimeoutMs: 300000,
      resume: { enabled: true, lastMode: 'session_load', lastFallbackReason: 'not_allowed', counts: { session_load: 2, summary_fallback: 0 }, secretLeak: 'nope' },
      mcp: { enabled: true, calls: 3, allowed: 2, rejected: 1, authFailed: 0, toolCallsByName: { egdesk_list_cards: 2, egdesk_read_card: 1, evil: 9 }, permissionAutoApproved: 2, permissionAutoDenied: 1, lastDeniedReason: 'bad reason with spaces', nonce: 'nope' },
      extra: 'nope',
    },
  })
  assert.equal(sanitized.runtime.extra, undefined)
  assert.equal(sanitized.runtime.resume.secretLeak, undefined)
  assert.equal(sanitized.runtime.resume.lastFallbackReason, null)
  assert.equal(sanitized.runtime.mcp.nonce, undefined)
  assert.equal(sanitized.runtime.mcp.lastDeniedReason, null)
  assert.equal(sanitized.runtime.mcp.toolCallsByName.evil, undefined)
})
