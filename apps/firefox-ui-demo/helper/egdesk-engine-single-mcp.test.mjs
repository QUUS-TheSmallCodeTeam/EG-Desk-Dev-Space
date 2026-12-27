import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { PassThrough } from 'node:stream'

import {
  EGDESK_SINGLE_TOOL_MCP_FLAG,
  EGDESK_UNIFIED_MCP_TOOL_NAME,
  isSingleToolMcpEnabled,
} from './egdesk-mcp-core.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { createAntigravityPermissionBroker } from './antigravity-acp-translate.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { buildClaudeArgs } from './claude-engine-transport.mjs'
import { createClaudeSingleToolMcp, createCodexSingleToolController } from './egdesk-engine-single-mcp.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'

// 임시 이름: 고정 포트(39601) 대신 동적 포트. 듣는 서버가 없는 "닫힌 포트"를 잠깐 열었다 닫아 얻는다(라이브 39218 접근 금지).
const FAKE_BRIDGE_PORT = await new Promise((resolve, reject) => {
  const probe = createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

async function startFakeBridge(port = 0) {
  const server = createServer((req, res) => {
    const boundPort = server.address()?.port || port || FAKE_BRIDGE_PORT
    const url = new URL(req.url, `http://127.0.0.1:${boundPort}`)
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET' && url.pathname === '/v1/desk/inspect') {
      send(200, {
        ok: true,
        live: true,
        board: { id: 'board-a', title: '방 A 보드' },
        selectedCardIds: ['card-a'],
        cards: [{ id: 'card-a', kind: 'memo', title: '방 A 메모', selected: true }],
        frames: [],
        connectors: [],
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/brief/context') {
      send(200, {
        board: { id: 'board-a', title: '방 A 보드' },
        cards: [{ cardId: 'card-a', kind: 'memo', title: '방 A 메모' }],
        capturedAt: 1700000000000,
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/desk/current') {
      send(200, {
        generation: 1,
        state: {
          activeBoardId: 'board-a',
          agenda: { id: 'board-a', title: '방 A 보드' },
          desk: { activeCardId: 'card-a', selectedCardIds: ['card-a'] },
          cards: [
            { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모', text: '방 A 내용' },
            // R2-B1: 데스크 상태는 모든 보드의 카드를 담는다. 다른 방(board-b)의 카드가 지침에 새면 안 된다.
            { id: 'card-b', type: 'memo', boardId: 'board-b', title: '방 B 비밀 메모', text: '다른 방 B 전용 내용' },
          ],
        },
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/state') {
      send(200, {
        chat: {
          threads: [{ id: 't-run-1', title: '단일 도구 검증', status: 'running' }],
        },
      })
      return
    }
    send(404, { ok: false, error: 'Not found' })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  const actualPort = server.address().port
  return {
    port: actualPort,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

function makeScopedDeskStore() {
  return {
    current: () => ({
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        cards: [
          { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모', text: '방 A에서만 읽는 메모' },
          { id: 'card-b', type: 'memo', boardId: 'board-b', title: '방 B 비밀 메모', text: '다른 방 B 전용 내용' },
        ],
      },
    }),
  }
}

function makeStubAcpSpawn(recordedSessions) {
  return function stubSpawn() {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let closed = false
    const finish = code => {
      if (closed) return
      closed = true
      rl.close()
      child.stdout.end()
      child.stderr.end()
      process.nextTick(() => child.emit('close', code, null))
    }
    child.kill = () => { finish(null); return true }
    const send = obj => { if (!closed) child.stdout.write(`${JSON.stringify(obj)}\n`) }
    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity })
    child.stdin.on('finish', () => finish(0))
    rl.on('line', line => {
      if (closed || !line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
            agentInfo: { name: 'StubACP', version: '1.5.24' },
            authMethods: [],
          },
        })
      } else if (msg.method === 'session/new') {
        recordedSessions.push({ method: 'session/new', mcpServers: msg.params?.mcpServers || [] })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: `stub-sess-${recordedSessions.length}`, models: { availableModels: [], currentModelId: 'gemini-4-neon-high' } },
        })
      }
    })
    return child
  }
}

async function postMcpHttp(spec, rpcBody) {
  const headers = { 'Content-Type': 'application/json' }
  for (const h of spec.headers || []) headers[h.name] = h.value
  const res = await fetch(spec.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(rpcBody),
  })
  return res.json()
}

test('P5b flag follows isDefaultOnFlag pattern (default ON, off/0/false/no/disabled turns OFF) and is wired in codex-bridge-server.mjs', () => {
  assert.equal(isSingleToolMcpEnabled({}), true)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: '' }), true)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'on' }), true)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off' }), false)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'OFF' }), false)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: '0' }), false)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'false' }), false)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'no' }), false)
  assert.equal(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'disabled' }), false)

  const bridgeSrc = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridgeSrc, /const singleToolMcpEnabled = isSingleToolMcpEnabled\(process\.env\)/)
  assert.match(bridgeSrc, /createCodexEngineAdapter\(\{[\s\S]*?singleToolMcp: singleToolMcpEnabled/)
  assert.match(bridgeSrc, /createClaudeEngineAdapter\(\{[\s\S]*?singleToolMcp: singleToolMcpEnabled/)
  assert.match(bridgeSrc, /createAntigravityBridgeWiring\(\{[\s\S]*?singleToolMcp: singleToolMcpEnabled/)
})

test('P5b Antigravity: flag OFF matches legacy byte-for-byte; flag ON injects 1 tool "egdesk", enforces order, blocks out-of-board card & extra actions', async t => {
  const deskStore = makeScopedDeskStore()
  const cwd = os.tmpdir()
  const readySnap = () => ({
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', isDefault: true, supportedEfforts: [], defaultEffort: null }],
  })

  // 1) Legacy baseline vs flag OFF byte-identical injection check
  const recLegacy = []
  const recOff = []
  const makeAgyWiring = (extraEnv, singleToolMcp, recorded) => {
    const reg = new EngineRegistry({ defaultEngineId: 'antigravity' })
    return createAntigravityBridgeWiring({
      env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', ...extraEnv },
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      defaultCwd: cwd,
      probe: async () => readySnap(),
      getDeskStore: () => deskStore,
      ...(singleToolMcp !== undefined ? { singleToolMcp } : {}),
      bridgePort: FAKE_BRIDGE_PORT,
      adapterOptions: {
        resolveExecutable: () => process.execPath,
        clientOptions: { spawnImpl: makeStubAcpSpawn(recorded) },
      },
    })
  }

  const wLegacy = makeAgyWiring({}, undefined, recLegacy)
  const wOff = makeAgyWiring({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off' }, isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off' }), recOff)
  t.after(async () => {
    await wLegacy.dispose()
    await wOff.dispose()
  })

  await wLegacy.refresh({ force: true })
  await wOff.refresh({ force: true })
  await wLegacy.engine.startThread({ cwd, boardId: 'board-a', clientThreadId: 'room-a' })
  await wOff.engine.startThread({ cwd, boardId: 'board-a', clientThreadId: 'room-a' })

  const normalizeSpec = spec => ({
    ...spec,
    url: spec.url.replace(/:\d+\/mcp$/, ':<port>/mcp'),
    headers: spec.headers.map(h => ({ name: h.name, value: '<nonce>' })),
  })
  assert.equal(JSON.stringify(recOff[0].mcpServers.map(normalizeSpec)), JSON.stringify(recLegacy[0].mcpServers.map(normalizeSpec)))
  const offTools = await postMcpHttp(recOff[0].mcpServers[0], { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  const legacyTools = await postMcpHttp(recLegacy[0].mcpServers[0], { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  assert.equal(JSON.stringify(offTools), JSON.stringify(legacyTools))
  assert.deepEqual(offTools.result.tools.map(x => x.name), ['egdesk_list_cards', 'egdesk_read_card'])

  // 2) Flag ON (default via isSingleToolMcpEnabled({})): 1 tool "egdesk", order enforced, room/board scope preserved
  const recOn = []
  const wOn = makeAgyWiring({}, isSingleToolMcpEnabled({}), recOn)
  t.after(() => wOn.dispose())
  await wOn.refresh({ force: true })

  await wOn.engine.startThread({ cwd, boardId: 'board-a', clientThreadId: 'room-a' })
  assert.equal(recOn[0].mcpServers.length, 1)
  const specOn = recOn[0].mcpServers[0]
  assert.equal(specOn.name, 'egdesk')

  const initOn = await postMcpHttp(specOn, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  assert.match(initOn.result.instructions, /action\s*없이/)

  const listOn = await postMcpHttp(specOn, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  assert.equal(listOn.result.tools.length, 1)
  assert.equal(listOn.result.tools[0].name, EGDESK_UNIFIED_MCP_TOOL_NAME)

  // Pre-guidance action rejected
  const preAction = await postMcpHttp(specOn, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: { cardId: 'card-a' } } },
  })
  assert.equal(preAction.result.isError, true)
  assert.equal(JSON.parse(preAction.result.content[0].text).error.code, 'GUIDANCE_REQUIRED')

  // Guidance call returns ONLY board-a cards (never leaks board-b card!) and ONLY read-only card actions
  const guide = await postMcpHttp(specOn, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: {} },
  })
  assert.equal(guide.result.isError, undefined)
  const guideBody = JSON.parse(guide.result.content[0].text)
  assert.equal(guideBody.mode, 'guidance')
  assert.equal(guideBody.context.board.id, 'board-a')
  assert.deepEqual(guideBody.context.visibleCards.map(c => c.cardId), ['card-a'])
  assert.deepEqual(guideBody.actions.map(a => a.action), ['egdesk_list_cards', 'egdesk_read_card'])

  // In-scope card read succeeds
  const readA = await postMcpHttp(specOn, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: { cardId: 'card-a' }, sessionToken: guideBody.sessionToken } },
  })
  assert.equal(readA.result.isError, undefined)
  const readABody = JSON.parse(readA.result.content[0].text)
  assert.equal(readABody.status, 'read')
  assert.deepEqual(readABody.visibleText, ['방 A에서만 읽는 메모'])

  // Out-of-board card read (board-b) MUST be refused!
  const readB = await postMcpHttp(specOn, {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_read_card', args: { cardId: 'card-b' }, sessionToken: guideBody.sessionToken } },
  })
  const readBBody = JSON.parse(readB.result.content[0].text)
  assert.equal(readBBody.status, 'refused')
  assert.equal(readBBody.code, 'CARD_OUT_OF_SCOPE')

  // Unauthorized mutating action MUST be refused (no permission widening)
  const widen = await postMcpHttp(specOn, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'desk_arrange', args: {}, sessionToken: guideBody.sessionToken } },
  })
  assert.equal(widen.result.isError, true)
  assert.equal(JSON.parse(widen.result.content[0].text).error.code, 'UNKNOWN_ACTION')

  // Permission broker auto-approves read-only egdesk single tool and denies mutating action
  const broker = createAntigravityPermissionBroker({
    threadId: 't-1',
    allowReadOnlyMcpTools: true,
    allowSingleToolReadOnlyMcp: true,
  })
  const opts = [{ optionId: 'allow-1', kind: 'allow_once' }, { optionId: 'deny-1', kind: 'reject_once' }]
  const okGuidePerm = broker.request(1, {
    toolCall: { toolCallId: 'tc-1', kind: 'read', name: 'mcp__egdesk__egdesk', rawInput: {} },
    options: opts,
  })
  assert.equal(okGuidePerm.autoApproved, true)
  const okReadPerm = broker.request(2, {
    toolCall: { toolCallId: 'tc-2', kind: 'read', name: 'mcp__egdesk__egdesk', rawInput: { action: 'egdesk_read_card', args: { cardId: 'card-a' } } },
    options: opts,
  })
  assert.equal(okReadPerm.autoApproved, true)
  const denyMutPerm = broker.request(3, {
    toolCall: { toolCallId: 'tc-3', kind: 'read', name: 'mcp__egdesk__egdesk', rawInput: { action: 'desk_arrange', args: {} } },
    options: opts,
  })
  assert.equal(denyMutPerm.denied, true)
})

test('P5b Claude: flag OFF matches legacy byte-for-byte; flag ON injects 1 tool "egdesk", enforces order, preserves room/board scope via runtime', async t => {
  const bridge = await startFakeBridge(0)
  t.after(() => bridge.close())

  const THREAD_TOOLS = [
    {
      type: 'function',
      name: 'egdesk_list_context',
      description: 'List room-scoped context sources',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      type: 'function',
      name: 'egdesk_read_source',
      description: 'Read one room-scoped source',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['sourceId'],
        properties: { sourceId: { type: 'string' } },
      },
    },
  ]

  const createFakeClaudeHarness = (singleToolMcp) => {
    const captured = { transportOpts: null, argv: null, controlHandlers: null, writes: [], serverRequests: [] }
    const adapter = createClaudeEngineAdapter({
      snapshot: () => ({
        installed: true,
        version: '2.1.300',
        versionStatus: 'supported',
        auth: { status: 'signedIn', method: 'subscription', label: 'Claude', account: 'user@example.com', planType: 'pro' },
      }),
      defaultCwd: os.tmpdir(),
      env: {},
      platform: process.platform,
      resolveExecutable: () => '/usr/local/bin/claude',
      singleToolMcp,
      bridgePort: bridge.port,
      collectContextUsage: false,
      createTransport: opts => {
        captured.transportOpts = opts
        captured.argv = buildClaudeArgs({ ...opts, managedMcpConfig: false, platform: process.platform })
        captured.controlHandlers = opts.controlHandlers
        return {
          start: async () => ({ pid: 1234, version: '2.1.300', managedMcpConfig: false, initialize: {} }),
          sendUserMessage: () => true,
          respondControl: (_reqId, value) => { captured.writes.push(value); return true },
          request: async () => ({}),
          close: async () => ({ code: 0, signal: null, forced: null }),
          state: () => 'running',
          info: () => ({ init: null }),
        }
      },
    })
    adapter.subscribe({
      serverRequest: (_eid, req) => { captured.serverRequests.push(req) },
    })
    return { adapter, captured }
  }

  // 1) Flag OFF vs legacy baseline: byte-identical argv, mcpConfig, allowedTools, tools/list
  const hLegacy = createFakeClaudeHarness(undefined)
  const hOff = createFakeClaudeHarness(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off' }))
  t.after(async () => {
    await hLegacy.adapter.dispose()
    await hOff.adapter.dispose()
  })

  const startParams = { cwd: os.tmpdir(), dynamicTools: THREAD_TOOLS }
  const startedLegacy = await hLegacy.adapter.startThread(startParams)
  await hLegacy.adapter.startTurn({ threadId: startedLegacy.thread.id, input: [{ type: 'text', text: 'hello' }] })
  const startedOff = await hOff.adapter.startThread(startParams)
  await hOff.adapter.startTurn({ threadId: startedOff.thread.id, input: [{ type: 'text', text: 'hello' }] })
  const normArgv = argv => argv.map(a => a.replace(/--session-id=[0-9a-f-]+/i, '--session-id=<uuid>'))
  assert.equal(JSON.stringify(normArgv(hOff.captured.argv)), JSON.stringify(normArgv(hLegacy.captured.argv)))
  assert.equal(JSON.stringify(hOff.captured.transportOpts.mcpConfig), JSON.stringify(hLegacy.captured.transportOpts.mcpConfig))

  const offListRes = await hOff.captured.controlHandlers.mcp_message(
    { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
    { requestId: 'req-off-list' },
  )
  const legacyListRes = await hLegacy.captured.controlHandlers.mcp_message(
    { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
    { requestId: 'req-off-list' },
  )
  assert.equal(JSON.stringify(offListRes), JSON.stringify(legacyListRes))
  assert.deepEqual(offListRes.write.response.response.mcp_response.result.tools.map(x => x.name), ['egdesk_list_context', 'egdesk_read_source'])

  // 2) Flag ON (default): single tool "egdesk", order enforced, room-scope enforced via runtime delegation
  const hOn = createFakeClaudeHarness(isSingleToolMcpEnabled({}))
  t.after(() => hOn.adapter.dispose())
  const startedOn = await hOn.adapter.startThread(startParams)
  await hOn.adapter.startTurn({ threadId: startedOn.thread.id, input: [{ type: 'text', text: 'hello' }] })

  assert.ok(hOn.captured.argv.includes('--strict-mcp-config'))
  assert.deepEqual(hOn.captured.transportOpts.mcpConfig, { mcpServers: { egdesk: { type: 'sdk', name: 'egdesk', alwaysLoad: true } } })

  const onList = await hOn.captured.controlHandlers.mcp_message(
    { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
    { requestId: 'req-on-list' },
  )
  const onTools = onList.write.response.response.mcp_response.result.tools
  assert.equal(onTools.length, 1)
  assert.equal(onTools[0].name, EGDESK_UNIFIED_MCP_TOOL_NAME)

  // Pre-guidance action rejected immediately (zero runtime serverRequest)
  const preCall = await hOn.captured.controlHandlers.mcp_message(
    {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'egdesk', arguments: { action: 'egdesk_read_source', args: { sourceId: 'card-a' } } },
      },
    },
    { requestId: 'req-pre' },
  )
  const prePayload = JSON.parse(preCall.write.response.response.mcp_response.result.content[0].text)
  assert.equal(prePayload.error.code, 'GUIDANCE_REQUIRED')
  assert.equal(hOn.captured.serverRequests.length, 0)

  // Guidance call hits fake bridge (dynamic port) and returns ONLY this thread's 2 allowed actions + sessionToken
  const guideCall = await hOn.captured.controlHandlers.mcp_message(
    {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    },
    { requestId: 'req-guide' },
  )
  const guideText = guideCall.write.response.response.mcp_response.result.content[0].text
  const guideBody = JSON.parse(guideText)
  assert.equal(guideBody.mode, 'guidance')
  assert.equal(guideBody.context.board.id, 'board-a')
  assert.deepEqual(guideBody.actions.map(a => a.action), ['egdesk_list_context', 'egdesk_read_source'])

  // R2-B1: 방 범위. 브리지 데스크 상태에는 다른 방(board-b)의 카드도 있지만(아래 확인) 지침에는 이 방(board-a) 카드만 실린다.
  const bridgeDesk = await (await fetch(`http://127.0.0.1:${bridge.port}/v1/desk/current`)).json()
  assert.ok(bridgeDesk.state.cards.some(c => c.id === 'card-b' && c.title === '방 B 비밀 메모'), '픽스처에 다른 방 카드가 있어야 아래 부정 단언이 의미가 있다')
  assert.deepEqual(guideBody.context.visibleCards.map(c => c.cardId), ['card-a'])
  assert.equal(guideText.includes('방 B 비밀 메모'), false)
  assert.equal(guideText.includes('다른 방 B 전용 내용'), false)
  assert.equal(guideText.includes('card-b'), false)

  // Unauthorized action rejected with ZERO runtime serverRequest
  const unauthCall = await hOn.captured.controlHandlers.mcp_message(
    {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'egdesk', arguments: { action: 'desk_arrange', args: {}, sessionToken: guideBody.sessionToken } },
      },
    },
    { requestId: 'req-unauth' },
  )
  assert.equal(JSON.parse(unauthCall.write.response.response.mcp_response.result.content[0].text).error.code, 'UNKNOWN_ACTION')
  assert.equal(hOn.captured.serverRequests.length, 0)

  // Valid action dispatches unwrapped item/tool/call to runtime; runtime enforces room scope (rejects card-b)
  const scopedCall = await hOn.captured.controlHandlers.mcp_message(
    {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'egdesk', arguments: { action: 'egdesk_read_source', args: { sourceId: 'card-b' }, sessionToken: guideBody.sessionToken } },
      },
    },
    { requestId: 'req-scoped' },
  )
  assert.equal(scopedCall, undefined)
  assert.equal(hOn.captured.serverRequests.length, 1)
  const sr = hOn.captured.serverRequests[0]
  assert.equal(sr.method, 'item/tool/call')
  assert.equal(sr.params.tool, 'egdesk_read_source')
  assert.deepEqual(sr.params.arguments, { sourceId: 'card-b' })

  // Runtime refuses out-of-room card-b and responds back to Claude
  hOn.adapter.respond(sr.id, { success: false, contentItems: [{ type: 'inputText', text: '{"code":"CARD_OUT_OF_SCOPE"}' }] })
  assert.equal(hOn.captured.writes.length, 1)
  const refusedResult = hOn.captured.writes[0].write.response.response.mcp_response.result
  assert.equal(refusedResult.isError, true)
  assert.match(refusedResult.content[0].text, /CARD_OUT_OF_SCOPE/)
})

test('P5b Codex: flag OFF matches legacy byte-for-byte; flag ON injects 1 dynamicTool "egdesk", enforces order, delegates scoped actions to runtime', async t => {
  const bridge = await startFakeBridge(0)
  t.after(() => bridge.close())

  const CODEX_TOOLS = [
    {
      type: 'function',
      name: 'egdesk_list_context',
      description: 'List room-scoped context',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      type: 'function',
      name: 'egdesk_read_source',
      description: 'Read one room-scoped source',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['sourceId'],
        properties: { sourceId: { type: 'string' } },
      },
    },
  ]

  const makeCodexHarness = (singleToolMcp) => {
    const sentRequests = []
    const responses = []
    const deliveredServerRequests = []
    const adapter = createCodexEngineAdapter({
      request: async (method, params) => {
        sentRequests.push({ method, params })
        if (method === 'thread/start') return { thread: { id: 'codex-thread-1' } }
        return {}
      },
      respond: (rpcId, result, error) => {
        responses.push({ rpcId, result, error })
      },
      singleToolMcp,
      bridgePort: bridge.port,
    })
    adapter.subscribe({
      serverRequest: (_eid, msg) => deliveredServerRequests.push(msg),
    })
    return { adapter, sentRequests, responses, deliveredServerRequests }
  }

  // 1) Flag OFF vs legacy baseline: byte-identical thread/start params
  const cLegacy = makeCodexHarness(undefined)
  const cOff = makeCodexHarness(isSingleToolMcpEnabled({ [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off' }))
  await cLegacy.adapter.startThread({ cwd: os.tmpdir(), dynamicTools: CODEX_TOOLS })
  await cOff.adapter.startThread({ cwd: os.tmpdir(), dynamicTools: CODEX_TOOLS })
  assert.equal(JSON.stringify(cOff.sentRequests[0]), JSON.stringify(cLegacy.sentRequests[0]))
  assert.deepEqual(cOff.sentRequests[0].params.dynamicTools.map(x => x.name), ['egdesk_list_context', 'egdesk_read_source'])

  // 2) Flag ON (default): thread/start receives exact 1 dynamicTool "egdesk"
  const cOn = makeCodexHarness(isSingleToolMcpEnabled({}))
  t.after(() => cOn.adapter.dispose())
  await cOn.adapter.startThread({ cwd: os.tmpdir(), dynamicTools: CODEX_TOOLS })
  assert.equal(cOn.sentRequests[0].params.dynamicTools.length, 1)
  assert.equal(cOn.sentRequests[0].params.dynamicTools[0].name, EGDESK_UNIFIED_MCP_TOOL_NAME)

  const waitForCount = async (arr, target) => {
    for (let i = 0; i < 100; i++) {
      if (arr.length >= target) return
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error(`Timed out waiting for array length >= ${target}`)
  }

  // Pre-guidance action rejected directly without reaching runtime
  cOn.adapter.serverRequest({
    id: 'rpc-1',
    method: 'item/tool/call',
    params: { threadId: 'codex-thread-1', turnId: 'turn-1', callId: 'call-1', tool: 'egdesk', arguments: { action: 'egdesk_read_source', args: { sourceId: 'card-a' } } },
  })
  await waitForCount(cOn.responses, 1)
  assert.equal(cOn.responses[0].result.success, false)
  assert.equal(JSON.parse(cOn.responses[0].result.contentItems[0].text).error.code, 'GUIDANCE_REQUIRED')
  assert.equal(cOn.deliveredServerRequests.length, 0)

  // Guidance call returns live context from fake bridge (dynamic port) + rules + ONLY thread's 2 actions + sessionToken
  cOn.adapter.serverRequest({
    id: 'rpc-2',
    method: 'item/tool/call',
    params: { threadId: 'codex-thread-1', turnId: 'turn-1', callId: 'call-2', tool: 'egdesk', arguments: {} },
  })
  await waitForCount(cOn.responses, 2)
  assert.equal(cOn.responses[1].result.success, true)
  const guideText = cOn.responses[1].result.contentItems[0].text
  const guideBody = JSON.parse(guideText)
  assert.equal(guideBody.mode, 'guidance')
  assert.equal(guideBody.context.board.id, 'board-a')
  assert.deepEqual(guideBody.actions.map(a => a.action), ['egdesk_list_context', 'egdesk_read_source'])

  // R2-B1: 방 범위. 브리지 데스크 상태에는 다른 방(board-b)의 카드도 있지만(아래 확인) 지침에는 이 방(board-a) 카드만 실린다.
  const bridgeDesk = await (await fetch(`http://127.0.0.1:${bridge.port}/v1/desk/current`)).json()
  assert.ok(bridgeDesk.state.cards.some(c => c.id === 'card-b' && c.title === '방 B 비밀 메모'), '픽스처에 다른 방 카드가 있어야 아래 부정 단언이 의미가 있다')
  assert.deepEqual(guideBody.context.visibleCards.map(c => c.cardId), ['card-a'])
  assert.equal(guideText.includes('방 B 비밀 메모'), false)
  assert.equal(guideText.includes('다른 방 B 전용 내용'), false)
  assert.equal(guideText.includes('card-b'), false)

  // Unauthorized action rejected directly without reaching runtime
  cOn.adapter.serverRequest({
    id: 'rpc-3',
    method: 'item/tool/call',
    params: { threadId: 'codex-thread-1', turnId: 'turn-1', callId: 'call-3', tool: 'egdesk', arguments: { action: 'desk_arrange', args: {}, sessionToken: guideBody.sessionToken } },
  })
  await waitForCount(cOn.responses, 3)
  assert.equal(cOn.responses[2].result.success, false)
  assert.equal(JSON.parse(cOn.responses[2].result.contentItems[0].text).error.code, 'UNKNOWN_ACTION')
  assert.equal(cOn.deliveredServerRequests.length, 0)

  // Valid action unwraps and delivers to runtime where room/board scope check refuses out-of-room card-b
  cOn.adapter.serverRequest({
    id: 'rpc-4',
    method: 'item/tool/call',
    params: { threadId: 'codex-thread-1', turnId: 'turn-1', callId: 'call-4', tool: 'egdesk', arguments: { action: 'egdesk_read_source', args: { sourceId: 'card-b' }, sessionToken: guideBody.sessionToken } },
  })
  await waitForCount(cOn.deliveredServerRequests, 1)
  assert.equal(cOn.deliveredServerRequests[0].params.tool, 'egdesk_read_source')
  assert.deepEqual(cOn.deliveredServerRequests[0].params.arguments, { sourceId: 'card-b' })
})

test('P5S Antigravity single-tool: requires sessionToken, isolates guided per session, masks auth card & sanitizes titles', async t => {
  const deskStore = {
    current: () => ({
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        cards: [
          { id: 'card-secret', type: 'memo', boardId: 'board-a', title: '메모 password=LeakMe99 010-2222-3333', text: 'ok' },
          {
            id: 'card-auth-1',
            type: 'browser',
            boardId: 'board-a',
            title: 'Google Login',
            runtimeState: { uri: 'https://accounts.google.com/signin', visibleText: ['NEVER_EXPOSE'] },
          },
        ],
      },
    }),
  }
  const cwd = os.tmpdir()
  const rec = []
  const reg = new EngineRegistry({ defaultEngineId: 'antigravity' })
  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: cwd,
    probe: async () => ({
      installed: true,
      version: '1.5.24',
      versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
      models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    }),
    getDeskStore: () => deskStore,
    singleToolMcp: true,
    bridgePort: FAKE_BRIDGE_PORT,
    adapterOptions: {
      resolveExecutable: () => process.execPath,
      clientOptions: { spawnImpl: makeStubAcpSpawn(rec) },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  // Start two separate ACP sessions
  await wiring.engine.startThread({ cwd, boardId: 'board-a', clientThreadId: 'room-a-1' })
  await wiring.engine.startThread({ cwd, boardId: 'board-a', clientThreadId: 'room-a-2' })
  const spec1 = rec[0].mcpServers[0]
  const spec2 = rec[1].mcpServers[0]

  // Guide session 1
  const guide1 = await postMcpHttp(spec1, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: {} },
  })
  const guide1Text = guide1.result.content[0].text
  assert.doesNotMatch(guide1Text, /Google Login/)
  assert.doesNotMatch(guide1Text, /LeakMe99/)
  assert.doesNotMatch(guide1Text, /010-2222-3333/)
  const guide1Body = JSON.parse(guide1Text)
  const authCard = guide1Body.context.visibleCards.find(c => c.cardId === 'card-auth-1')
  assert.equal(authCard?.opaque, true)
  assert.equal(authCard?.title, '')

  // Session 1 action WITHOUT sessionToken must be rejected
  const noTok = await postMcpHttp(spec1, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {} } },
  })
  assert.equal(noTok.result.isError, true)
  assert.equal(JSON.parse(noTok.result.content[0].text).error.code, 'SESSION_TOKEN_REQUIRED')

  // Session 2 MUST NOT be guided by session 1 (per-session guided isolation)
  const s2Pre = await postMcpHttp(spec2, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', args: {}, sessionToken: guide1Body.sessionToken } },
  })
  assert.equal(s2Pre.result.isError, true)
  assert.equal(JSON.parse(s2Pre.result.content[0].text).error.code, 'GUIDANCE_REQUIRED')
})

test('P5T R2-L7: Codex and Claude single tool refuse every action without the issued sessionToken (nothing reaches the runtime) and turn results over the output limit into a tool error', async t => {
  const bridge = await startFakeBridge(0)
  t.after(() => bridge.close())
  const TOOLS = [{
    type: 'function',
    name: 'egdesk_list_context',
    description: 'List room-scoped context sources',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  }]
  const action = { action: 'egdesk_list_context', args: {} }
  const wait = async (isDone) => {
    for (let i = 0; i < 300 && !isDone(); i++) await new Promise(r => setTimeout(r, 10))
  }

  // ---- Codex (dynamicTools controller) ----
  const responses = []
  const delivered = []
  const makeController = outputLimitTokens => createCodexSingleToolController({
    respond: (id, result) => responses.push({ id, result }),
    bridgePort: bridge.port,
    env: {},
    ...(outputLimitTokens ? { outputLimitTokens } : {}),
  })
  const send = async (controller, threadId, rpcId, args) => {
    const r0 = responses.length
    const d0 = delivered.length
    controller.interceptServerRequest(
      { id: rpcId, method: 'item/tool/call', params: { threadId, turnId: 'turn-1', callId: rpcId, tool: 'egdesk', arguments: args } },
      undefined,
      msg => delivered.push(msg),
    )
    await wait(() => responses.length > r0 || delivered.length > d0)
    return { response: responses.length > r0 ? responses.at(-1).result : null, deliveredNow: delivered.length - d0 }
  }
  const controller = makeController()
  t.after(() => controller.dispose())
  assert.equal(controller.bindThread('thr-l7', controller.wrapThreadParams({ dynamicTools: TOOLS }).originalTools), true)

  const guide = await send(controller, 'thr-l7', 'l7-1', {})
  assert.equal(guide.response.success, true)
  const guideBody = JSON.parse(guide.response.contentItems[0].text)
  assert.equal(typeof guideBody.sessionToken, 'string')

  const missing = await send(controller, 'thr-l7', 'l7-2', action)
  assert.equal(missing.response.success, false)
  assert.equal(JSON.parse(missing.response.contentItems[0].text).error.code, 'SESSION_TOKEN_REQUIRED')
  assert.equal(missing.deliveredNow, 0)
  const blank = await send(controller, 'thr-l7', 'l7-3', { ...action, sessionToken: '   ' })
  assert.equal(JSON.parse(blank.response.contentItems[0].text).error.code, 'SESSION_TOKEN_REQUIRED')
  assert.equal(blank.deliveredNow, 0)
  const foreign = await send(controller, 'thr-l7', 'l7-4', { ...action, sessionToken: `egd-sess-${'f'.repeat(32)}` })
  assert.equal(JSON.parse(foreign.response.contentItems[0].text).error.code, 'INVALID_SESSION_TOKEN')
  assert.equal(foreign.deliveredNow, 0)
  const accepted = await send(controller, 'thr-l7', 'l7-5', { ...action, sessionToken: guideBody.sessionToken })
  assert.equal(accepted.response, null)
  assert.equal(accepted.deliveredNow, 1)
  assert.equal(delivered.at(-1).params.tool, 'egdesk_list_context')

  // 결과 크기 상한: 한도를 아주 작게 주면 지침 결과는 잘리지 않고 도구 오류가 된다(Claude 경로와 같은 검사).
  const small = makeController(800)
  t.after(() => small.dispose())
  assert.equal(small.bindThread('thr-l7-small', small.wrapThreadParams({ dynamicTools: TOOLS }).originalTools), true)
  const limited = await send(small, 'thr-l7-small', 'l7-6', {})
  assert.equal(limited.response.success, false)
  assert.equal(JSON.parse(limited.response.contentItems[0].text).error.code, 'EGDESK_TOOL_OUTPUT_LIMIT')

  // ---- Claude (sdk MCP server) ----
  const mcp = createClaudeSingleToolMcp({ threadId: 'thr-l7-claude', tools: TOOLS, bridgePort: bridge.port, env: {} })
  let rpcId = 0
  const claudeCall = async args => {
    const reply = await mcp.handle({
      type: 'control_request',
      request_id: `req-l7-${++rpcId}`,
      request: {
        subtype: 'mcp_message',
        server_name: 'egdesk',
        message: { jsonrpc: '2.0', id: rpcId, method: 'tools/call', params: { name: 'egdesk', arguments: args } },
      },
    })
    return reply
  }
  const claudeGuide = await claudeCall({})
  const claudeBody = JSON.parse(claudeGuide.write.response.response.mcp_response.result.content[0].text)
  assert.equal(typeof claudeBody.sessionToken, 'string')
  for (const [label, args, code] of [
    ['missing', action, 'SESSION_TOKEN_REQUIRED'],
    ['blank', { ...action, sessionToken: ' ' }, 'SESSION_TOKEN_REQUIRED'],
    ['foreign', { ...action, sessionToken: `egd-sess-${'0'.repeat(32)}` }, 'INVALID_SESSION_TOKEN'],
  ]) {
    const reply = await claudeCall(args)
    assert.equal(reply.serverRequest, undefined, `${label}: nothing may reach the runtime`)
    const result = reply.write.response.response.mcp_response.result
    assert.equal(result.isError, true, label)
    assert.equal(JSON.parse(result.content[0].text).error.code, code, label)
  }
  const claudeAccepted = await claudeCall({ ...action, sessionToken: claudeBody.sessionToken })
  assert.equal(claudeAccepted.serverRequest.params.tool, 'egdesk_list_context')
})
