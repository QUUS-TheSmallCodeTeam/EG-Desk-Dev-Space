// Unit and stub-integration tests for EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE:
//   1. Default-off flag gating (requires ANTIGRAVITY=on + MCP=on + MCP_LIVE=on)
//   2. Live read-only Browser Card DOM observation end-to-end via
//      CodexChatRuntime + BrowserToolTransport + createBrowserToolService +
//      createAntigravityBridgeWiring + antigravity-card-mcp-server
//   3. Pre-bind, pre-observe, and post-observe blocking of auth-opaque
//      (isAuthOpaqueUrl, accounts.google.com) and non-http(s) URLs with
//      BROWSER_CARD_OPAQUE (zero Firefox observe calls)
//   4. Strictly read-only boundary (rejects interact permission and mutating tools)
//   5. Honest metadata_only / error codes on timeout, disconnect, and failure
//      (never fabricates visible text)
//   6. Observability: optional unsupported JSON-RPC methods (resources/list) do
//      not inflate runtime.mcp.rejected; runtime.mcp.live exposes safe counters only
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import readline from 'node:readline'
import {
  ANTIGRAVITY_ENGINE_PROFILE_ID,
  ANTIGRAVITY_MCP_LIVE_FLAG,
  isAntigravityMcpLiveEnabled,
} from './antigravity-engine-auth.mjs'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
  isBlockedLiveCardUrl,
  sanitizeCardUrl,
} from './antigravity-card-mcp-server.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { createAntigravityLiveBrowserObserver } from './antigravity-live-browser-observer.mjs'
import { BrowserToolTransport } from './codex-browser-tool-transport.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { EngineRegistry, publicEngineRow } from './engine-registry.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'

const { createBrowserToolService } = await import(['./egdesk', 'browser', 'tool', 'runtime.mjs'].join('-'))

const NODE_BIN = process.execPath
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
const OWNER_KEY = 'local-owner-key-1'
const mcpTitle = (server, tool) => `Run mcp_${server}_${tool}`

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix))
}

function withUserInfo(baseUrl, user, pass) {
  const parsed = new URL(baseUrl)
  parsed.username = user
  parsed.password = pass
  return parsed.href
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

function makeBrowserSource({
  cardId,
  url,
  title = 'Browser Card',
  threadId = 'room-live-1',
  permission = 'observe',
  token = `sel-tok-${cardId}`,
  cardEpoch = `epoch-${cardId}`,
} = {}) {
  return {
    id: `src-${cardId}`,
    kind: 'browser',
    title,
    selectedByUser: true,
    browserToolPermission: permission,
    sourceRef: {
      viewId: cardId,
      profileId: 'prof-1',
      accountId: '',
      uri: url,
    },
    browserToolIdentity: {
      cardEpoch,
      engineAccountKey: OWNER_KEY,
      authorityEpoch: 1,
      userContextId: 0,
      privateBrowsingId: 0,
      browserIdentity: { userContextId: 0, privateBrowsingId: 0 },
    },
    browserToolSelection: {
      token,
      threadId,
    },
  }
}

/**
 * Simulates Firefox chrome's SSE `browser-tool-request` listener responding to
 * `bind`, `observe`, and `cancel` over BrowserToolTransport.
 */
function attachStubFirefoxBrowserUi(transport, { pages = new Map(), onObserve = null } = {}) {
  const receivedRequests = []
  let transportId = null
  const client = {
    chatProtocol: 2,
    closed: false,
    send(chunk) {
      if (client.closed) return false
      const match = /event: browser-tool-request\ndata: (.+)\n\n/.exec(chunk)
      if (!match) return true
      const req = JSON.parse(match[1])
      receivedRequests.push(req)
      setImmediate(async () => {
        if (client.closed) return
        const page = pages.get(req.cardId)
        try {
          if (req.kind === 'cancel') {
            transport.receive(transportId, { requestId: req.requestId, status: 'cancelled' })
            return
          }
          if (req.kind === 'bind') {
            if (!page) {
              transport.receive(transportId, { requestId: req.requestId, status: 'rejected', error: 'Card closed' })
              return
            }
            transport.receive(transportId, {
              requestId: req.requestId,
              status: 'bound',
              binding: {
                cardId: req.cardId,
                cardEpoch: req.selection.cardEpoch,
                profileId: req.selection.profileId,
                accountId: req.selection.accountId,
                url: page.url,
                userContextId: req.selection.userContextId,
                privateBrowsingId: 0,
                browserIdentity: { userContextId: req.selection.userContextId, privateBrowsingId: 0 },
                engineAccountKey: req.selection.engineAccountKey,
                authorityEpoch: req.selection.authorityEpoch,
                accountStatus: 'unverified',
              },
            })
            return
          }
          if (req.kind === 'observe') {
            if (typeof onObserve === 'function') {
              const custom = await onObserve(req, page)
              if (custom === 'HANG') return
              if (custom) {
                transport.receive(transportId, { requestId: req.requestId, ...custom })
                return
              }
            }
            if (!page) {
              transport.receive(transportId, { requestId: req.requestId, status: 'rejected', error: 'Card closed' })
              return
            }
            transport.receive(transportId, {
              requestId: req.requestId,
              status: 'observed',
              snapshot: {
                cardId: req.cardId,
                documentId: page.documentId || `doc-${req.cardId}`,
                revision: page.revision || 1,
                readyState: 'complete',
                title: page.title || 'Live Page',
                url: page.url,
                viewport: { width: 1280, height: 800, devicePixelRatio: 2 },
                interactiveElements: [],
                text: page.text || [],
              },
            })
          }
        } catch {
          // Ignore stale/closed responses in tests.
        }
      })
      return true
    },
  }
  transportId = transport.registerClient(client)
  return {
    transportId,
    client,
    receivedRequests,
    disconnect() {
      client.closed = true
      transport.closeClient(transportId)
    },
  }
}

function makeStubAcpForMcp({ trace = [] } = {}) {
  let sessionSeq = 0
  return function stubSpawn() {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let closed = false
    const sessions = new Map()
    const pendingReqs = new Map()
    let reqSeq = 0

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
      const id = ++reqSeq
      pendingReqs.set(id, { resolve, reject })
      send({ jsonrpc: '2.0', id, method, params })
    })

    async function callMcp(mcpServer, payload) {
      const url = mcpServer?.type === 'http'
        ? mcpServer.url
        : mcpServer?.env?.find(e => e.name === 'EGDESK_CARD_MCP_URL')?.value
      const nonce = mcpServer?.type === 'http'
        ? mcpServer.headers?.find(h => h.name === ANTIGRAVITY_CARD_MCP_HEADER)?.value
        : mcpServer?.env?.find(e => e.name === 'EGDESK_CARD_MCP_NONCE')?.value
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
      if (msg.id !== undefined && !msg.method && pendingReqs.has(msg.id)) {
        const waiter = pendingReqs.get(msg.id)
        pendingReqs.delete(msg.id)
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
            agentCapabilities: { loadSession: true, mcpCapabilities: { http: false, sse: false } },
            agentInfo: { name: 'Stub agy acp 1.5.24', version: '1.5.24' },
            authMethods: [],
          },
        })
        return
      }
      if (msg.method === 'session/new') {
        const sessionId = `live-sess-${++sessionSeq}`
        sessions.set(sessionId, { mcpServers: Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [] })
        trace.push({ method: 'session/new', sessionId })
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
      if (msg.method === 'session/prompt') {
        const sessionId = msg.params?.sessionId
        const rec = sessions.get(sessionId) || { mcpServers: [] }
        const text = (msg.params?.prompt || []).filter(b => b?.type === 'text').map(b => b.text).join('\n')
        const srv = rec.mcpServers[0]
        const options = [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ]
        if (text.startsWith('MCP_LIVE_FLOW:')) {
          const cardIds = JSON.parse(text.slice('MCP_LIVE_FLOW:'.length))
          await callMcp(srv, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
          // Probe optional unsupported methods just like real agy acp 1.5.24 does
          const resList = await callMcp(srv, { jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} })
          const promptList = await callMcp(srv, { jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} })

          const pList = await askClient('session/request_permission', {
            sessionId,
            toolCall: {
              toolCallId: 'tc-list',
              kind: 'other',
              toolName: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards'),
              title: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_list_cards'),
            },
            options,
          })
          assert.equal(pList?.outcome?.optionId, 'allow-once')
          const listed = await callMcp(srv, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } })
          const reads = {}
          let rpcId = 10
          for (const cardId of cardIds) {
            const pRead = await askClient('session/request_permission', {
              sessionId,
              toolCall: {
                toolCallId: `tc-read-${cardId}`,
                kind: 'other',
                toolName: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card'),
                title: mcpTitle(ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card'),
                rawInput: { cardId },
              },
              options,
            })
            assert.equal(pRead?.outcome?.optionId, 'allow-once')
            const readRes = await callMcp(srv, { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId } } })
            reads[cardId] = {
              isError: readRes.result?.isError === true,
              body: JSON.parse(readRes.result.content[0].text),
            }
          }
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: {
                  type: 'text',
                  text: JSON.stringify({
                    resListCode: resList.error?.code,
                    promptListCode: promptList.error?.code,
                    listed: JSON.parse(listed.result.content[0].text),
                    reads,
                  }),
                },
              },
            },
          })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          return
        }
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ECHO:${text}` } } },
        })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })
    return child
  }
}

test('flag gating: EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE is off by default and requires ANTIGRAVITY=on + MCP=on + MCP_LIVE=on', () => {
  assert.equal(ANTIGRAVITY_MCP_LIVE_FLAG, 'EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE')
  assert.equal(isAntigravityMcpLiveEnabled({}), false)
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), false)
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), false)
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), false)
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'true' }), false)
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), true)
})

test('URL security classification: blocks AI-service auth, accounts.google.com, non-http(s), and strips userinfo', () => {
  assert.equal(isBlockedLiveCardUrl('https://docs.example.com/guide'), false)
  assert.equal(isBlockedLiveCardUrl(withUserInfo('https://docs.example.com/guide', 'alice', 'pw123')), false)
  assert.equal(sanitizeCardUrl(withUserInfo('https://docs.example.com/guide', 'alice', 'pw123')).url, 'https://docs.example.com/guide')

  for (const blocked of [
    'http://127.0.0.1:8080/page',
    'http://127.0.0.1:39218/v1/state',
    'http://localhost:3000/dashboard',
    'http://192.168.1.1/admin',
    'http://[::1]:8080/page',
    'https://accounts.google.com/signin/v2/identifier',
    'https://sub.accounts.google.com/o/oauth2/auth',
    'https://claude.ai/login',
    'https://claude.com/oauth/authorize',
    'https://console.anthropic.com/settings',
    'https://auth.openai.com/log-in',
    'https://chatgpt.com/auth/login',
    'about:preferences',
    'chrome://browser/content/browser.xhtml',
    'file:///etc/hosts',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'not a valid url',
  ]) {
    assert.equal(isBlockedLiveCardUrl(blocked), true, `expected blocked: ${blocked}`)
  }
})

test('end-to-end live Browser Card observation + pre-call opaque blocking + observability + cleanup on turn end', async t => {
  const dir = makeTempDir('agy-live-cwd-')
  const deskDir = makeTempDir('agy-live-desk-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(deskDir, { recursive: true, force: true })
  })

  const prev = {
    agy: process.env.EGDESK_ENGINE_ANTIGRAVITY,
    mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP,
    live: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE,
  }
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE = 'on'
  t.after(() => {
    for (const [k, v] of [['EGDESK_ENGINE_ANTIGRAVITY', prev.agy], ['EGDESK_ENGINE_ANTIGRAVITY_MCP', prev.mcp], ['EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE', prev.live]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-live-e2e' })
  t.after(() => deskStore.close())
  const dirtyDocUrl = withUserInfo('https://docs.example.test/manual?v=2', 'userA', 'passB')
  const LIVE_SECRET_BODY = 'RENDERED_LIVE_DOM_TEXT_LINE_ALPHA'
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'card-live-ok', type: 'browser', title: 'Manual Tab', runtimeState: { uri: dirtyDocUrl, title: 'Manual Tab' } },
        { id: 'card-desk-unselected', type: 'browser', title: 'Unselected Tab', runtimeState: { uri: 'https://news.example.test/headline', title: 'Unselected Tab' } },
        { id: 'card-google-auth', type: 'browser', title: 'Google Login', runtimeState: { uri: 'https://accounts.google.com/signin/v2', title: 'Google Login' } },
        { id: 'card-ai-auth', type: 'browser', title: 'Claude Login', runtimeState: { uri: 'https://claude.ai/login', title: 'Claude Login' } },
        { id: 'card-non-http', type: 'browser', title: 'Prefs', runtimeState: { uri: 'about:preferences', title: 'Prefs' } },
        { id: 'card-desk-opaque-unselected', type: 'browser', title: 'Unselected Auth', runtimeState: { uri: 'https://accounts.google.com/v3/signin', title: 'Unselected Auth' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  const browserTransport = new BrowserToolTransport({ getOwnerKey: () => OWNER_KEY })
  const browserToolService = createBrowserToolService({
    sendToUi: req => browserTransport.sendToUi(req),
    getOwnerKey: () => OWNER_KEY,
  })
  const ui = attachStubFirefoxBrowserUi(browserTransport, {
    pages: new Map([
      ['card-live-ok', {
        url: dirtyDocUrl,
        title: 'Live Manual Rendered',
        text: [LIVE_SECRET_BODY, 'Second visible paragraph from DOM'],
      }],
      ['card-google-auth', {
        url: 'https://accounts.google.com/signin/v2',
        title: 'Sign in - Google Accounts',
        text: ['SHOULD_NEVER_BE_OBSERVED'],
      }],
      ['card-ai-auth', {
        url: 'https://claude.ai/login',
        title: 'Claude Sign In',
        text: ['SHOULD_NEVER_BE_OBSERVED'],
      }],
      ['card-non-http', {
        url: 'about:preferences',
        title: 'Preferences',
        text: ['SHOULD_NEVER_BE_OBSERVED'],
      }],
    ]),
  })

  const logs = []
  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  const wiring = createAntigravityBridgeWiring({
    env: {
      EGDESK_ENGINE_ANTIGRAVITY: 'on',
      EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on',
      EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on',
    },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    getDeskStore: () => deskStore,
    browserTransport,
    browserToolService,
    getBrowserOwnerKey: () => OWNER_KEY,
    log: line => logs.push(line),
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: makeStubAcpForMcp() },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  const chat = new CodexChatRuntime({ engines: reg })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)

  // Send with selected observe-only Browser Cards (including opaque/non-http ones + browserBounded policy as Firefox UI sends)
  const sent = await chat.send({
    clientThreadId: 'room-live-1',
    engineId: 'antigravity',
    cwd: dir,
    browserTransportId: ui.transportId,
    executionPolicy: { mode: 'browserBounded' },
    selectedSources: [
      makeBrowserSource({ cardId: 'card-live-ok', url: dirtyDocUrl, title: 'Manual Tab', threadId: 'room-live-1' }),
      makeBrowserSource({ cardId: 'card-google-auth', url: 'https://accounts.google.com/signin/v2', title: 'Google Login', threadId: 'room-live-1' }),
      makeBrowserSource({ cardId: 'card-ai-auth', url: 'https://claude.ai/login', title: 'Claude Login', threadId: 'room-live-1' }),
      makeBrowserSource({ cardId: 'card-non-http', url: 'about:preferences', title: 'Prefs', threadId: 'room-live-1' }),
    ],
    message: `MCP_LIVE_FLOW:${JSON.stringify(['card-live-ok', 'card-desk-unselected', 'card-google-auth', 'card-ai-auth', 'card-non-http', 'card-desk-opaque-unselected'])}`,
  })

  const done = await waitFor(() => {
    const r = chat.snapshot(sent.conversationId).runs.find(x => x.runId === sent.runId)
    return r?.status === 'completed' ? r : null
  })
  const reply = JSON.parse(done.messages.find(m => m.role === 'assistant').text)

  // 1. Optional unsupported methods returned -32601 without inflating runtime.mcp.rejected
  assert.equal(reply.resListCode, -32601)
  assert.equal(reply.promptListCode, -32601)

  // 2. Listed cards reflect liveReadable, stripped URL userinfo, and opaque flags
  assert.equal(reply.listed.readOnly, true)
  const listedOk = reply.listed.cards.find(c => c.cardId === 'card-live-ok')
  assert.equal(listedOk.url, 'https://docs.example.test/manual?v=2')
  assert.equal(listedOk.liveReadable, true)
  const listedUnselected = reply.listed.cards.find(c => c.cardId === 'card-desk-unselected')
  assert.equal(listedUnselected.url, 'https://news.example.test/headline')
  assert.equal(listedUnselected.liveReadable, false, 'unselected Desk browser card must not report liveReadable: true')
  const listedOpaqueUnselected = reply.listed.cards.find(c => c.cardId === 'card-desk-opaque-unselected')
  assert.equal(listedOpaqueUnselected.opaque, true)
  assert.equal(listedOpaqueUnselected.liveReadable, false)
  for (const opaqueId of ['card-google-auth', 'card-ai-auth', 'card-non-http']) {
    const row = reply.listed.cards.find(c => c.cardId === opaqueId)
    assert.equal(row.title, '', `${opaqueId} title must be blanked`)
    assert.equal(row.url, null, `${opaqueId} URL must be withheld`)
    assert.equal(row.opaque, true, `${opaqueId} must be marked opaque`)
    assert.equal(row.liveReadable, false, `${opaqueId} must not be liveReadable`)
  }

  // 3. Live readable card returned rendered DOM visible text with userinfo stripped
  assert.equal(reply.reads['card-live-ok'].isError, false)
  assert.equal(reply.reads['card-live-ok'].body.status, 'read')
  assert.equal(reply.reads['card-live-ok'].body.source, 'live')
  assert.equal(reply.reads['card-live-ok'].body.readOnly, true)
  assert.equal(reply.reads['card-live-ok'].body.title, 'Live Manual Rendered')
  assert.equal(reply.reads['card-live-ok'].body.url, 'https://docs.example.test/manual?v=2')
  assert.deepEqual(reply.reads['card-live-ok'].body.visibleText, [LIVE_SECRET_BODY, 'Second visible paragraph from DOM'])

  // 4. Unselected Desk browser card honestly returns metadata_only (no fake text)
  assert.equal(reply.reads['card-desk-unselected'].body.status, 'metadata_only')
  assert.equal(reply.reads['card-desk-unselected'].body.url, 'https://news.example.test/headline')
  assert.deepEqual(reply.reads['card-desk-unselected'].body.visibleText, [])

  // 5. Opaque & non-http(s) cards refused BEFORE any Firefox bind/observe call
  for (const blockedId of ['card-google-auth', 'card-ai-auth', 'card-non-http', 'card-desk-opaque-unselected']) {
    assert.equal(reply.reads[blockedId].body.status, 'refused')
    assert.equal(reply.reads[blockedId].body.code, 'BROWSER_CARD_OPAQUE')
    assert.equal(reply.reads[blockedId].body.visibleText, undefined)
    assert.equal(ui.receivedRequests.some(r => r.cardId === blockedId), false, `Firefox must NEVER receive bind/observe for ${blockedId}`)
  }

  // 6. Strictly read-only: Firefox ONLY received bind, observe, and cancel (for card-live-ok)
  await waitFor(() => ui.receivedRequests.some(r => r.kind === 'cancel'))
  assert.deepEqual(ui.receivedRequests.map(r => r.kind), ['bind', 'observe', 'cancel'])
  assert.ok(ui.receivedRequests.every(r => r.cardId === 'card-live-ok'))
  assert.equal(wiring.liveBrowserObserver.activeBindings(), 0, 'live binding released when turn finished')

  // 7. Observability in /v1/state engines.antigravity.runtime.mcp:
  //    rejected === 0 (resources/list + prompts/list counted under unsupportedMethods === 2)
  //    live counters present (3 explicitly selected opaque/non-http cards counted;
  //    unselected opaque Desk card stays refused without inflating opaqueBlocked),
  //    ZERO leakage of card text/URL/title/credentials
  const agyRow = reg.publicEngines().find(e => e.id === 'antigravity')
  assert.equal(agyRow.runtime.mcp.enabled, true)
  assert.equal(agyRow.runtime.mcp.rejected, 0)
  assert.equal(agyRow.runtime.mcp.unsupportedMethods, 2)
  assert.deepEqual(agyRow.runtime.mcp.live, { enabled: true, observed: 1, opaqueBlocked: 3, failed: 0 })

  const serializedLogs = logs.join('\n')
  const serializedRuntime = JSON.stringify(agyRow.runtime)
  for (const forbidden of [LIVE_SECRET_BODY, 'userA', 'passB', 'docs.example.test', 'Manual Tab']) {
    assert.equal(serializedLogs.includes(forbidden), false, `logs must not leak ${forbidden}`)
    assert.equal(serializedRuntime.includes(forbidden), false, `runtime must not leak ${forbidden}`)
  }

  // 8. Interact permission is strictly rejected
  await assert.rejects(
    chat.send({
      clientThreadId: 'room-live-1',
      conversationId: sent.conversationId,
      engineId: 'antigravity',
      browserTransportId: ui.transportId,
      executionPolicy: { mode: 'browserBounded' },
      selectedSources: [
        makeBrowserSource({ cardId: 'card-live-ok', url: 'https://docs.example.test/manual', permission: 'interact', threadId: 'room-live-1', token: 'tok-interact' }),
      ],
      message: 'Click the button',
    }),
    { code: 'BROWSER_INTERACTION_NOT_GRANTED' },
  )

  // 9. Mutating MCP tool call still increments runtime.mcp.rejected (not unsupportedMethods)
  const startedMcp = await wiring.mcpServer.ensureStarted()
  const nonce = wiring.mcpServer.registerSession({ threadId: 't-sec' })
  const badTool = await fetch(startedMcp.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonce },
    body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'egdesk_browser_click', arguments: { cardId: 'card-live-ok' } } }),
  }).then(r => r.json())
  wiring.mcpServer.unregisterSession(nonce)
  assert.equal(badTool.error.code, -32602)
  const agyRowAfter = reg.publicEngines().find(e => e.id === 'antigravity')
  assert.equal(agyRowAfter.runtime.mcp.rejected, 1)
  assert.equal(agyRowAfter.runtime.mcp.unsupportedMethods, 2)
})

test('live observer security & honest degradation: post-redirect opaque block, timeout, disconnect, failure, and session isolation', async t => {
  const deskDir = makeTempDir('agy-live-edge-desk-')
  t.after(() => fs.rmSync(deskDir, { recursive: true, force: true }))

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-live-edge' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'c-timeout', type: 'browser', title: 'Slow Page', runtimeState: { uri: 'https://slow.example.test/page', title: 'Slow Page' } },
        { id: 'c-redirect', type: 'browser', title: 'Portal', runtimeState: { uri: 'https://portal.example.test/home', title: 'Portal' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  const transport = new BrowserToolTransport({ getOwnerKey: () => OWNER_KEY })
  const service = createBrowserToolService({ sendToUi: req => transport.sendToUi(req), getOwnerKey: () => OWNER_KEY })
  const pages = new Map([
    ['c-timeout', { url: 'https://slow.example.test/page', title: 'Slow Page', text: ['Never arrives'] }],
    ['c-redirect', { url: 'https://portal.example.test/home', title: 'Portal', text: ['Public'] }],
    ['c-live-only', { url: 'https://ephemeral.example.test/doc', title: 'Ephemeral', text: ['Line A', 'Line B'] }],
  ])

  let observeMode = 'normal'
  const ui = attachStubFirefoxBrowserUi(transport, {
    pages,
    onObserve(req) {
      if (req.cardId === 'c-timeout' && observeMode === 'hang') return 'HANG'
      if (req.cardId === 'c-redirect' && observeMode === 'redirect-opaque') {
        return {
          status: 'observed',
          snapshot: {
            cardId: req.cardId,
            documentId: 'doc-auth',
            revision: 2,
            readyState: 'complete',
            title: 'Sign in - Google Accounts',
            url: 'https://accounts.google.com/v3/signin',
            viewport: { width: 1280, height: 800, devicePixelRatio: 2 },
            interactiveElements: [],
            text: ['SENSITIVE_OTP_CODE_123456'],
          },
        }
      }
      if (req.cardId === 'c-live-only' && observeMode === 'reject') {
        return { status: 'rejected', error: 'Actor unavailable' }
      }
      return null
    },
  })

  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: transport,
    browserToolService: service,
    getOwnerKey: () => OWNER_KEY,
    getDeskStore: () => deskStore,
    observeTimeoutMs: 120,
  })
  t.after(() => observer.dispose())

  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    listLiveCards: ctx => observer.listLiveCards(ctx),
    observeLiveCard: (cardId, ctx) => observer.observeLiveCard(cardId, ctx),
  })

  const prepared = observer.prepareTurn({
    clientThreadId: 'room-A',
    browserTransportId: ui.transportId,
    selectedSources: [
      makeBrowserSource({ cardId: 'c-timeout', url: 'https://slow.example.test/page', title: 'Slow Page', threadId: 'room-A' }),
      makeBrowserSource({ cardId: 'c-redirect', url: 'https://portal.example.test/home', title: 'Portal', threadId: 'room-A' }),
      makeBrowserSource({ cardId: 'c-live-only', url: 'https://ephemeral.example.test/doc', title: 'Ephemeral', threadId: 'room-A' }),
    ],
  })
  const binding = await observer.bindTurn(prepared, { threadId: 'thread-A' })

  // 1. Cross-conversation isolation: room-B / thread-B cannot observe room-A's live cards
  const otherList = await reader.listCards({ threadId: 'thread-B', clientThreadId: 'room-B' })
  assert.equal(otherList.cards.some(c => c.cardId === 'c-live-only'), false)
  assert.equal(otherList.cards.find(c => c.cardId === 'c-timeout').liveReadable, false)
  assert.equal(otherList.cards.find(c => c.cardId === 'c-redirect').liveReadable, false)
  const otherRead = await reader.readCard('c-live-only', { threadId: 'thread-B', clientThreadId: 'room-B' })
  assert.equal(otherRead.isError, true)
  assert.equal(otherRead.body.error.code, 'CARD_NOT_FOUND')

  // 2. Post-observe redirect to accounts.google.com discards text and refuses with BROWSER_CARD_OPAQUE
  observeMode = 'redirect-opaque'
  const redirRead = await reader.readCard('c-redirect', { threadId: 'thread-A', clientThreadId: 'room-A' })
  assert.equal(redirRead.isError, false)
  assert.equal(redirRead.body.status, 'refused')
  assert.equal(redirRead.body.code, 'BROWSER_CARD_OPAQUE')
  assert.equal(JSON.stringify(redirRead).includes('SENSITIVE_OTP_CODE'), false)
  // Second attempt on same card is blocked BEFORE calling Firefox again
  const reqCountBefore = ui.receivedRequests.length
  const redirRead2 = await reader.readCard('c-redirect', { threadId: 'thread-A', clientThreadId: 'room-A' })
  assert.equal(redirRead2.body.code, 'BROWSER_CARD_OPAQUE')
  assert.equal(ui.receivedRequests.length, reqCountBefore)

  // 3. Timeout on Desk-backed card -> honest metadata_only with empty visibleText and BROWSER_UI_TIMEOUT
  observeMode = 'hang'
  const timeoutRead = await reader.readCard('c-timeout', { threadId: 'thread-A', clientThreadId: 'room-A' })
  assert.equal(timeoutRead.isError, false)
  assert.equal(timeoutRead.body.status, 'metadata_only')
  assert.deepEqual(timeoutRead.body.visibleText, [])
  assert.equal(timeoutRead.body.liveErrorCode, 'BROWSER_UI_TIMEOUT')

  // 4. Live-only card observe rejection -> honest error code (no fake body)
  observeMode = 'reject'
  const rejectRead = await reader.readCard('c-live-only', { threadId: 'thread-A', clientThreadId: 'room-A' })
  assert.equal(rejectRead.isError, true)
  assert.equal(rejectRead.body.error.code, 'BROWSER_OBSERVATION_UNAVAILABLE')

  // 5. Transport disconnect mid-turn -> honest BROWSER_UI_DISCONNECTED without touching Firefox
  ui.disconnect()
  const discRead = await reader.readCard('c-live-only', { threadId: 'thread-A', clientThreadId: 'room-A' })
  assert.equal(discRead.isError, true)
  assert.equal(discRead.body.error.code, 'BROWSER_UI_DISCONNECTED')

  assert.equal(observer.stats().opaqueBlocked, 2)
  assert.equal(observer.stats().failed, 3)

  await binding.release()
  assert.equal(observer.activeBindings(), 0)
})

test('flag OFF: EGDESK_ENGINE_ANTIGRAVITY_MCP=on without MCP_LIVE=on returns metadata_only and rejects selectedSources', async t => {
  const dir = makeTempDir('agy-live-off-cwd-')
  const deskDir = makeTempDir('agy-live-off-desk-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(deskDir, { recursive: true, force: true })
  })

  const prev = {
    agy: process.env.EGDESK_ENGINE_ANTIGRAVITY,
    mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP,
    live: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE,
  }
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = 'on'
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE
  t.after(() => {
    for (const [k, v] of [['EGDESK_ENGINE_ANTIGRAVITY', prev.agy], ['EGDESK_ENGINE_ANTIGRAVITY_MCP', prev.mcp], ['EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE', prev.live]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-live-off' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [{ id: 'card-1', type: 'browser', title: 'Docs', runtimeState: { uri: 'https://docs.example.test/off', title: 'Docs' } }],
      memos: [],
      shapes: [],
    },
  })

  const transport = new BrowserToolTransport({ getOwnerKey: () => OWNER_KEY })
  const service = createBrowserToolService({ sendToUi: req => transport.sendToUi(req), getOwnerKey: () => OWNER_KEY })
  const ui = attachStubFirefoxBrowserUi(transport, {
    pages: new Map([['card-1', { url: 'https://docs.example.test/off', title: 'Docs Live', text: ['Should not be read when flag off'] }]]),
  })

  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    getDeskStore: () => deskStore,
    browserTransport: transport,
    browserToolService: service,
    getBrowserOwnerKey: () => OWNER_KEY,
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: makeStubAcpForMcp() },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  assert.equal(wiring.liveBrowserObserver, null)
  const agyRow = reg.publicEngines().find(e => e.id === 'antigravity')
  assert.equal(agyRow.runtime.mcp.live, undefined, 'runtime.mcp.live must be absent when MCP_LIVE is off')

  // Direct MCP read returns metadata_only
  const readRpc = await wiring.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-1' } } },
    { threadId: 't-1', clientThreadId: 'room-1' },
  )
  const body = JSON.parse(readRpc.result.content[0].text)
  assert.equal(body.status, 'metadata_only')
  assert.deepEqual(body.visibleText, [])
  assert.equal(ui.receivedRequests.length, 0)

  // CodexChatRuntime still rejects selectedSources when flag is off
  const chat = new CodexChatRuntime({ engines: reg })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)
  await assert.rejects(
    chat.send({
      clientThreadId: 'room-1',
      engineId: 'antigravity',
      cwd: dir,
      browserTransportId: ui.transportId,
      executionPolicy: { mode: 'browserBounded' },
      selectedSources: [makeBrowserSource({ cardId: 'card-1', url: 'https://docs.example.test/off', threadId: 'room-1' })],
      message: 'Read card',
    }),
    { code: 'ANTIGRAVITY_CONTEXT_UNSUPPORTED' },
  )

  // publicEngineRow strips unknown keys inside runtime.mcp.live
  const sanitized = publicEngineRow({
    id: 'antigravity',
    status: 'ready',
    runtime: {
      residentProcesses: 0,
      residentLimit: 2,
      idleTimeoutMs: 300000,
      mcp: {
        enabled: true,
        calls: 1,
        allowed: 1,
        rejected: 0,
        unsupportedMethods: 2,
        authFailed: 0,
        toolCallsByName: { egdesk_list_cards: 1, egdesk_read_card: 0 },
        permissionAutoApproved: 1,
        permissionAutoDenied: 0,
        lastDeniedReason: null,
        live: { enabled: true, observed: 3, opaqueBlocked: 1, failed: 0, leakedUrl: 'https://secret.example' },
      },
    },
  })
  assert.deepEqual(sanitized.runtime.mcp.live, { enabled: true, observed: 3, opaqueBlocked: 1, failed: 0 })
  assert.equal(sanitized.runtime.mcp.unsupportedMethods, 2)
})

test('C1 regression: Antigravity live observe succeeds when Codex is logged out and survives mid-turn Codex logout/disconnect', async t => {
  const dir = makeTempDir('agy-live-c1-cwd-')
  const deskDir = makeTempDir('agy-live-c1-desk-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(deskDir, { recursive: true, force: true })
  })

  const prev = {
    agy: process.env.EGDESK_ENGINE_ANTIGRAVITY,
    mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP,
    live: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE,
  }
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE = 'on'
  t.after(() => {
    for (const [k, v] of [['EGDESK_ENGINE_ANTIGRAVITY', prev.agy], ['EGDESK_ENGINE_ANTIGRAVITY_MCP', prev.mcp], ['EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE', prev.live]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-live-c1' })
  t.after(() => deskStore.close())
  const docUrl = 'https://docs.example.test/c1-live'
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'card-c1', type: 'browser', title: 'C1 Doc', runtimeState: { uri: docUrl, title: 'C1 Doc' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  // Codex starts logged out (codexOwnerKey = null); Antigravity has its own ownerKey.
  let codexOwnerKey = null
  let wiring = null
  const browserOwnerKeyFor = id => (id === ANTIGRAVITY_ENGINE_PROFILE_ID && wiring?.engine
    ? wiring.engine.ownerKey()
    : codexOwnerKey)

  const browserTransport = new BrowserToolTransport({
    getOwnerKey: () => codexOwnerKey,
    ownerKeyFor: browserOwnerKeyFor,
  })
  const browserToolService = createBrowserToolService({
    sendToUi: req => browserTransport.sendToUi(req),
    getOwnerKey: () => codexOwnerKey,
    ownerKeyFor: browserOwnerKeyFor,
  })
  const browserProvider = createCodexBrowserToolProvider({
    transport: browserTransport,
    getOwnerKey: () => codexOwnerKey,
    ownerKeyFor: browserOwnerKeyFor,
    service: browserToolService,
  })

  let pauseObserve = null
  let releaseObserve = null
  const ui = attachStubFirefoxBrowserUi(browserTransport, {
    pages: new Map([
      ['card-c1', {
        url: docUrl,
        title: 'C1 Rendered Title',
        text: ['C1_LIVE_DOM_CONTENT_VERIFIED'],
      }],
    ]),
    async onObserve(req) {
      if (req.cardId === 'card-c1' && pauseObserve) {
        const wait = pauseObserve
        pauseObserve = null
        await wait
      }
      return null
    },
  })

  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  // Basic codex adapter without profiles (so globalProviders === true in CodexChatRuntime).
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => Boolean(codexOwnerKey) }))
  wiring = createAntigravityBridgeWiring({
    env: {
      EGDESK_ENGINE_ANTIGRAVITY: 'on',
      EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on',
      EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on',
    },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    getDeskStore: () => deskStore,
    browserTransport,
    browserToolService,
    getBrowserOwnerKey: () => browserOwnerKeyFor(ANTIGRAVITY_ENGINE_PROFILE_ID),
    browserOwnerKeyFor,
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: makeStubAcpForMcp() },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  const chat = new CodexChatRuntime({
    engines: reg,
    toolProviders: [browserProvider],
    getOwnerKey: () => codexOwnerKey,
  })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)

  // Case 1: Codex is completely logged out (codexOwnerKey === null) -> Antigravity observe still succeeds.
  const sent1 = await chat.send({
    clientThreadId: 'room-c1-1',
    engineId: 'antigravity',
    cwd: dir,
    browserTransportId: ui.transportId,
    executionPolicy: { mode: 'browserBounded' },
    selectedSources: [
      makeBrowserSource({ cardId: 'card-c1', url: docUrl, title: 'C1 Doc', threadId: 'room-c1-1', token: 'tok-c1-1' }),
    ],
    message: `MCP_LIVE_FLOW:${JSON.stringify(['card-c1'])}`,
  })
  const done1 = await waitFor(() => {
    const r = chat.snapshot(sent1.conversationId).runs.find(x => x.runId === sent1.runId)
    return r?.status === 'completed' ? r : null
  })
  const reply1 = JSON.parse(done1.messages.find(m => m.role === 'assistant').text)
  assert.equal(reply1.reads['card-c1'].isError, false)
  assert.equal(reply1.reads['card-c1'].body.status, 'read')
  assert.equal(reply1.reads['card-c1'].body.source, 'live')
  assert.deepEqual(reply1.reads['card-c1'].body.visibleText, ['C1_LIVE_DOM_CONTENT_VERIFIED'])
  await waitFor(() => wiring.liveBrowserObserver.activeBindings() === 0)

  // Case 2: Both signed in; mid-turn Codex logout (chat.reset('codex') + setConnection('codex', false))
  // tears down Codex's own browser run but keeps active agy-live-* binding alive.
  codexOwnerKey = 'codex-owner-key-active'
  chat.setConnection('codex', true)

  // Bind an independent Codex browser run on the shared transport & service.
  const codexPrepared = browserToolService.prepare({
    selectedSources: [
      makeBrowserSource({ cardId: 'card-c1', url: docUrl, title: 'C1 Doc', threadId: 'room-codex-1', token: 'tok-codex-1' }),
    ],
    ownerKey: codexOwnerKey,
  })
  const codexRun = { runId: 'codex-run-1', answerId: 'codex-run-1', clientThreadId: 'room-codex-1', status: 'inProgress' }
  browserTransport.bindRun(codexRun.runId, codexRun.clientThreadId, ui.transportId)
  await browserToolService.bind(codexRun, codexPrepared)
  assert.equal(browserTransport.runs.has('codex-run-1'), true)

  // Pause Antigravity's observe mid-turn, then trigger Codex logout & disconnect.
  let observeEntered = false
  pauseObserve = new Promise(resolve => {
    releaseObserve = resolve
  })
  const origSend = ui.client.send
  ui.client.send = chunk => {
    if (chunk.includes('"kind":"observe"') && chunk.includes('"runId":"agy-live-')) observeEntered = true
    return origSend.call(ui.client, chunk)
  }

  const sent2 = await chat.send({
    clientThreadId: 'room-c1-2',
    engineId: 'antigravity',
    cwd: dir,
    browserTransportId: ui.transportId,
    executionPolicy: { mode: 'browserBounded' },
    selectedSources: [
      makeBrowserSource({ cardId: 'card-c1', url: docUrl, title: 'C1 Doc', threadId: 'room-c1-2', token: 'tok-c1-2' }),
    ],
    message: `MCP_LIVE_FLOW:${JSON.stringify(['card-c1'])}`,
  })

  await waitFor(() => observeEntered)
  assert.equal(wiring.liveBrowserObserver.activeBindings(), 1)
  const agyLiveRunId = [...browserTransport.runs.keys()].find(id => id.startsWith('agy-live-'))
  assert.ok(agyLiveRunId, 'expected active agy-live-* binding in BrowserToolTransport')

  // Codex logs out and disconnects while Antigravity live observe is in flight.
  codexOwnerKey = null
  chat.reset('codex')
  chat.setConnection('codex', false)

  // Wait for async reset/disconnect cleanup to settle.
  await waitFor(() => !browserTransport.runs.has('codex-run-1'))
  assert.equal(browserTransport.runs.has(agyLiveRunId), true, 'Codex logout/disconnect must not drop active agy-live-* run')
  assert.equal(wiring.liveBrowserObserver.activeBindings(), 1)

  // Unblock Antigravity observe and confirm it completes cleanly with live DOM text.
  releaseObserve()
  const done2 = await waitFor(() => {
    const r = chat.snapshot(sent2.conversationId).runs.find(x => x.runId === sent2.runId)
    return r?.status === 'completed' ? r : null
  })
  const reply2 = JSON.parse(done2.messages.find(m => m.role === 'assistant').text)
  assert.equal(reply2.reads['card-c1'].isError, false)
  assert.equal(reply2.reads['card-c1'].body.status, 'read')
  assert.equal(reply2.reads['card-c1'].body.source, 'live')
  assert.deepEqual(reply2.reads['card-c1'].body.visibleText, ['C1_LIVE_DOM_CONTENT_VERIFIED'])
  await waitFor(() => wiring.liveBrowserObserver.activeBindings() === 0)
  assert.equal(browserTransport.runs.has(agyLiveRunId), false, 'agy-live-* binding released after turn end')
})

test('S10-polish regression: egdesk_list_cards sets liveReadable: true only for observe-bound non-opaque live cards, false for unselected Desk browser cards', async t => {
  const deskDir = makeTempDir('agy-s10-polish-desk-')
  t.after(() => fs.rmSync(deskDir, { recursive: true, force: true }))

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-s10-polish' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'c-selected', type: 'browser', title: 'Selected Doc', runtimeState: { uri: 'https://docs.example.test/selected', title: 'Selected Doc' } },
        { id: 'c-unselected-a', type: 'browser', title: 'Background Tab A', runtimeState: { uri: 'https://news.example.test/a', title: 'Background Tab A' } },
        { id: 'c-unselected-b', type: 'browser', title: 'Background Tab B', runtimeState: { uri: 'https://wiki.example.test/b', title: 'Background Tab B' } },
        { id: 'c-selected-opaque', type: 'browser', title: 'Google Login', runtimeState: { uri: 'https://accounts.google.com/signin/v2', title: 'Google Login' } },
        { id: 'c-memo', type: 'memo', title: 'Desk Note', runtimeState: { text: 'Saved note body' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  const transport = new BrowserToolTransport({ getOwnerKey: () => OWNER_KEY })
  const service = createBrowserToolService({ sendToUi: req => transport.sendToUi(req), getOwnerKey: () => OWNER_KEY })
  const ui = attachStubFirefoxBrowserUi(transport, {
    pages: new Map([
      ['c-selected', { url: 'https://docs.example.test/selected', title: 'Selected Doc Live', text: ['Live body'] }],
      ['c-unselected-a', { url: 'https://news.example.test/a', title: 'Background Tab A', text: ['Unselected A'] }],
      ['c-unselected-b', { url: 'https://wiki.example.test/b', title: 'Background Tab B', text: ['Unselected B'] }],
    ]),
  })

  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: transport,
    browserToolService: service,
    getOwnerKey: () => OWNER_KEY,
    getDeskStore: () => deskStore,
  })
  t.after(() => observer.dispose())

  const liveReader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    listLiveCards: ctx => observer.listLiveCards(ctx),
    observeLiveCard: (cardId, ctx) => observer.observeLiveCard(cardId, ctx),
  })

  // Before any card is observe-bound in the turn, all Desk browser cards are liveReadable: false; memo stays true.
  const beforeBind = await liveReader.listCards({ threadId: 't-pol', clientThreadId: 'room-pol' })
  assert.equal(beforeBind.cards.find(c => c.cardId === 'c-selected').liveReadable, false)
  assert.equal(beforeBind.cards.find(c => c.cardId === 'c-unselected-a').liveReadable, false)
  assert.equal(beforeBind.cards.find(c => c.cardId === 'c-unselected-b').liveReadable, false)
  assert.equal(beforeBind.cards.find(c => c.cardId === 'c-selected-opaque').liveReadable, false)
  assert.equal(beforeBind.cards.find(c => c.cardId === 'c-memo').liveReadable, true)

  // Bind only c-selected and c-selected-opaque for observe in this turn.
  const prepared = observer.prepareTurn({
    clientThreadId: 'room-pol',
    browserTransportId: ui.transportId,
    selectedSources: [
      makeBrowserSource({ cardId: 'c-selected', url: 'https://docs.example.test/selected', title: 'Selected Doc', threadId: 'room-pol' }),
      makeBrowserSource({ cardId: 'c-selected-opaque', url: 'https://accounts.google.com/signin/v2', title: 'Google Login', threadId: 'room-pol' }),
    ],
  })
  const binding = await observer.bindTurn(prepared, { threadId: 't-pol' })

  const duringTurn = await liveReader.listCards({ threadId: 't-pol', clientThreadId: 'room-pol' })
  assert.equal(duringTurn.cards.find(c => c.cardId === 'c-selected').liveReadable, true, 'observe-bound non-opaque live card must be liveReadable: true')
  assert.equal(duringTurn.cards.find(c => c.cardId === 'c-selected-opaque').liveReadable, false, 'observe-bound opaque card must be liveReadable: false')
  assert.equal(duringTurn.cards.find(c => c.cardId === 'c-unselected-a').liveReadable, false, 'unselected Desk browser card A must be liveReadable: false')
  assert.equal(duringTurn.cards.find(c => c.cardId === 'c-unselected-b').liveReadable, false, 'unselected Desk browser card B must be liveReadable: false')
  assert.equal(duringTurn.cards.find(c => c.cardId === 'c-memo').liveReadable, true, 'Desk memo with stored text remains liveReadable: true')

  // After turn ends (binding released), c-selected returns to liveReadable: false.
  await binding.release()
  const afterTurn = await liveReader.listCards({ threadId: 't-pol', clientThreadId: 'room-pol' })
  assert.equal(afterTurn.cards.find(c => c.cardId === 'c-selected').liveReadable, false)
  assert.equal(afterTurn.cards.find(c => c.cardId === 'c-unselected-a').liveReadable, false)

  // MCP_LIVE off (no listLiveCards / observeLiveCard): browser cards liveReadable: false, memo true.
  const offReader = createEgdeskReadOnlyCardReader({ getDeskStore: () => deskStore })
  const offListed = await offReader.listCards({ threadId: 't-pol', clientThreadId: 'room-pol' })
  assert.equal(offListed.cards.find(c => c.cardId === 'c-selected').liveReadable, false)
  assert.equal(offListed.cards.find(c => c.cardId === 'c-unselected-a').liveReadable, false)
  assert.equal(offListed.cards.find(c => c.cardId === 'c-memo').liveReadable, true)
})
