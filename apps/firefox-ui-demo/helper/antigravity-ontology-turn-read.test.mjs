// O-19 acceptance & off-path byte-identity tests:
// Antigravity ACP MCP turn-scoped ontology evidence reread behind default-off
// flag EGDESK_ONTOLOGY_TURN_READ using the same O-7 provider
// (egdesk-ontology-turn-read.mjs) and tool (egdesk_read_turn_ontology).
//
// Zero child_process.spawn in runtime tests (PassThrough stub ACP + loopback HTTP
// MCP server; guard.mjs-compatible). The fixed-commit git show off-path check
// skips cleanly on EGUARD.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  createAntigravityCardMcpServer,
} from './antigravity-card-mcp-server.mjs'
import { createAntigravityPermissionBroker } from './antigravity-acp-translate.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createEgdeskClaudeMcp } from './egdesk-claude-mcp.mjs'
import {
  DECISION_CONTEXT_KEY,
  candidatesFromOntologyGraph,
  contextDeliveryKey,
  prepareTurnContext,
} from './egdesk-context-setup.mjs'
import {
  TURN_READ_FLAG,
  TURN_READ_TOOL,
  createOntologyTurnRead,
} from './egdesk-ontology-turn-read.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
const BASE_COMMIT = '1c71cc5d8ef23b52d690443e2466c120d4b6ceaf'
const CANDIDATE_COMMIT = process.env.EGDESK_O19_COMMIT || '0000000000000000000000000000000000000000'
const REF_ONE = 'ontology:one'

function isGuardError(error) {
  return error?.code === 'EGUARD' || String(error?.message || '').includes('EGUARD')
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
    checkedAt: 1700000000000,
  }
}

function makeFakeCodex() {
  return createCodexEngineAdapter({
    request: async () => ({}),
    respond: () => {},
    isReady: () => false,
    describe: () => ({ id: 'codex', label: 'Codex', status: 'unavailable', capabilities: [], profiles: [] }),
  })
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = predicate()
    if (val) return val
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for condition')
}

async function postMcp(mcpServerSpec, payload) {
  let url = null
  let nonce = null
  if (mcpServerSpec?.type === 'http') {
    url = mcpServerSpec.url
    nonce = (mcpServerSpec.headers || []).find(h => h.name === ANTIGRAVITY_CARD_MCP_HEADER)?.value || null
  } else if (Array.isArray(mcpServerSpec?.env)) {
    url = mcpServerSpec.env.find(e => e.name === 'EGDESK_CARD_MCP_URL')?.value || null
    nonce = mcpServerSpec.env.find(e => e.name === 'EGDESK_CARD_MCP_NONCE')?.value || null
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

/**
 * In-process stub ACP server (PassThrough streams, zero child_process.spawn).
 * Supports interactive turn control (`onPrompt`) so tests can run live MCP
 * permission & tools/call round-trips while the turn is active.
 */
function createInteractiveStubAcp({ mcpHttpSupported = true, onPrompt = null, trace = [] } = {}) {
  let seq = 0
  return function stubSpawn() {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    let closed = false

    const sessions = new Map()
    const pendingClientReqs = new Map()
    let agentReqSeq = 0

    const finish = (code, signal = null) => {
      if (closed) return
      closed = true
      for (const { reject } of pendingClientReqs.values()) reject(new Error('stub closed'))
      pendingClientReqs.clear()
      rl.close()
      child.stdout.end()
      child.stderr.end()
      process.nextTick(() => child.emit('close', code, signal))
    }
    child.kill = (signal = 'SIGTERM') => { child.killed = true; finish(null, signal); return true }
    const send = obj => { if (!closed) child.stdout.write(JSON.stringify(obj) + '\n') }
    const requestClient = (method, params) => new Promise((resolve, reject) => {
      const id = `agent-req-${++agentReqSeq}`
      pendingClientReqs.set(id, { resolve, reject })
      send({ jsonrpc: '2.0', id, method, params })
    })

    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity })
    child.stdin.on('finish', () => finish(0, null))
    rl.on('line', async line => {
      if (closed || !line.trim()) return
      const msg = JSON.parse(line)
      if (!msg.method && msg.id !== undefined && pendingClientReqs.has(msg.id)) {
        const entry = pendingClientReqs.get(msg.id)
        pendingClientReqs.delete(msg.id)
        if (msg.error) entry.reject(Object.assign(new Error(msg.error.message || 'rpc error'), msg.error))
        else entry.resolve(msg.result)
        return
      }
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, mcpCapabilities: { http: mcpHttpSupported, sse: false } },
            agentInfo: { name: 'Stub Antigravity ACP', version: '1.5.24' },
            authMethods: [],
          },
        })
        return
      }
      if (msg.method === 'session/new') {
        const sessionId = `agy-o19-${++seq}`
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
      if (msg.method === 'session/prompt') {
        const { sessionId, prompt } = msg.params || {}
        const rec = sessions.get(sessionId) || { mcpServers: [] }
        trace.push({ method: 'session/prompt', sessionId, prompt })
        let replyText = 'ok'
        if (typeof onPrompt === 'function') {
          replyText = await onPrompt({
            sessionId,
            prompt,
            mcpServers: rec.mcpServers,
            postMcp: (payload) => postMcp(rec.mcpServers[0], payload),
            requestPermission: (toolCall) => requestClient('session/request_permission', {
              sessionId,
              toolCall,
              options: [
                { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
              ],
            }),
          })
        }
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: String(replyText) } } },
        })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })
    return child
  }
}

async function assembleDecisionResult(graph, agentProfileId = null) {
  const candidates = candidatesFromOntologyGraph(graph, agentProfileId ? { agentScope: { agentProfileId } } : {})
  const result = await prepareTurnContext({
    message: 'read fact one',
    candidates,
    client: {
      decide: async req => ({
        answers: Object.fromEntries(req.questions.map(q => [
          q.name,
          q.type === 'predicate'
            ? { type: 'predicate', probability: 0.99 }
            : { type: 'choice', value: q.name === 'answer_type' ? 'answer' : 'present', confidence: 0.99, probabilities: [] },
        ])),
        latencyMs: 1,
        model: 'fixture',
        usage: {},
      }),
    },
  })
  assert.equal(result.status, 'ready')
  return result
}

async function codexAndClaudePayload(graph) {
  const result = await assembleDecisionResult(graph)
  const calls = [], replies = []
  const provider = createOntologyTurnRead({ enabled: () => true, readGraph: () => graph, options: () => ({}) })
  const chat = new CodexChatRuntime({
    request: async (method, params) => {
      calls.push([method, structuredClone(params)])
      if (method === 'thread/start') return { thread: { id: 'c-o19' }, cwd: '/work' }
      if (method === 'turn/start') return { turn: { id: 't-o19', status: 'inProgress', items: [] } }
      assert.fail(method)
    },
    respond: (...args) => { replies.push(args); return true },
    decisionContext: { mode: () => 'on', configured: () => true },
  })
  chat.registerToolProvider(provider)
  chat.prepareDecisionContext = async () => ({ mode: 'on', generation: null, result })
  chat.setConnection(true)
  const accepted = await chat.send({ clientThreadId: 'ui-codex', message: 'read', requestId: 'req-codex' })
  assert.equal(accepted.accepted, true)
  const specs = calls.find(([m]) => m === 'thread/start')[1].dynamicTools
  await chat.handleServerRequest({ id: 1, method: 'item/tool/call', params: { threadId: 'c-o19', turnId: 't-o19', callId: 'c1', tool: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
  await new Promise(resolve => setImmediate(resolve))
  const codexText = replies.at(-1)[1].contentItems[0].text

  const mcp = createEgdeskClaudeMcp({ threadId: 'c-o19', tools: specs })
  const req = mcp.handle({
    type: 'control_request',
    request_id: 'r1',
    request: {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } },
    },
  }, { turnId: 't-o19' }).serverRequest
  await chat.handleServerRequest(req)
  await new Promise(resolve => setImmediate(resolve))
  const claudeText = mcp.respond(req.id, replies.at(-1)[1]).write.response.response.mcp_response.result.content[0].text
  chat.setConnection(false)
  assert.equal(claudeText, codexText)
  return { codexText, claudeText, result }
}

test('O-19 (1): EGDESK_ONTOLOGY_TURN_READ=on returns identical revision & evidence over Antigravity ACP MCP as Codex/Claude (both MCP=on and MCP=off)', async t => {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-o19-on-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const graph = { nodes: [{ id: 'one', body: 'one fact' }], edges: [] }
  const { codexText, claudeText, result } = await codexAndClaudePayload(graph)
  const expectedParsed = JSON.parse(codexText)
  assert.equal(expectedParsed.ref, REF_ONE)
  assert.equal(expectedParsed.revision, createHash('sha256').update(expectedParsed.evidence).digest('hex'))

  for (const cardMcpOn of [true, false]) {
    const env = {
      EGDESK_ENGINE_ANTIGRAVITY: 'on',
      [TURN_READ_FLAG]: 'on',
      ...(cardMcpOn ? { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' } : {}),
    }
    const observed = {}
    const reg = new EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(makeFakeCodex())
    const wiring = createAntigravityBridgeWiring({
      env,
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      defaultCwd: dir,
      probe: async () => readySnapshot(),
      adapterOptions: {
        resolveExecutable: () => process.execPath,
        clientOptions: {
          spawnImpl: createInteractiveStubAcp({
            mcpHttpSupported: true,
            onPrompt: async ({ postMcp: call, requestPermission }) => {
              // Wait a microtask tick so CodexChatRuntime binds delivery receipt synchronously after startTurn resolves.
              await new Promise(resolve => setImmediate(resolve))
              observed.permTurnRead = await requestPermission({
                toolCallId: 'tc-onto-1',
                kind: 'read',
                name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}`,
              })
              observed.permCardRead = await requestPermission({
                toolCallId: 'tc-card-1',
                kind: 'read',
                name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: egdesk_list_cards`,
              })
              observed.list = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
              observed.turnRead = await call({
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } },
              })
              observed.cardCall = await call({
                jsonrpc: '2.0',
                id: 3,
                method: 'tools/call',
                params: { name: 'egdesk_list_cards', arguments: {} },
              })
              return 'done'
            },
          }),
        },
      },
    })
    t.after(() => wiring.dispose())
    await wiring.refresh({ force: true })

    assert.equal(wiring.engine.describe().runtime.mcp.enabled, cardMcpOn)

    const chat = new CodexChatRuntime({
      engines: reg,
      decisionContext: { mode: () => 'on', configured: () => true },
    })
    chat.registerToolProvider(createOntologyTurnRead({
      enabled: () => env[TURN_READ_FLAG] === 'on',
      readGraph: () => graph,
      options: () => ({}),
    }))
    chat.prepareDecisionContext = async () => ({ mode: 'on', generation: null, result })
    wiring.attachChat(chat)
    chat.setConnection('antigravity', true)

    const sent = await chat.send({ clientThreadId: `room-o19-${cardMcpOn}`, engineId: 'antigravity', cwd: dir, message: 'read' })
    assert.equal(sent.accepted, true)
    await waitFor(() => chat.snapshot(sent.conversationId).runs.find(r => r.runId === sent.runId)?.status === 'completed')

    // Permission broker allows egdesk_read_turn_ontology; allows card tools iff MCP=on.
    assert.deepEqual(observed.permTurnRead, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
    assert.deepEqual(
      observed.permCardRead,
      { outcome: { outcome: 'selected', optionId: cardMcpOn ? 'allow-once' : 'reject-once' } },
    )

    // Tool list exposes egdesk_read_turn_ontology; card tools appear iff MCP=on.
    const toolNames = observed.list.result.tools.map(entry => entry.name)
    assert.deepEqual(
      toolNames,
      cardMcpOn ? ['egdesk_list_cards', 'egdesk_read_card', TURN_READ_TOOL] : [TURN_READ_TOOL],
    )
    if (!cardMcpOn) {
      assert.equal(observed.cardCall.error?.code, -32602, 'card tools stay rejected when EGDESK_ENGINE_ANTIGRAVITY_MCP is off')
    }

    // Returned payload matches Codex and Claude byte-for-byte.
    assert.equal(observed.turnRead.result.isError, undefined)
    const agyText = observed.turnRead.result.content[0].text
    assert.equal(agyText, codexText)
    assert.equal(agyText, claudeText)
    assert.deepEqual(JSON.parse(agyText), expectedParsed)
  }
})

test('O-19 (2): undelivered ref, foreign Agent private ref, revocation, revision change, post-turn expiry, and broker spoofing all fail closed with zero data', async t => {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-o19-deny-'))
  const storeDir = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-o19-store-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(storeDir, { recursive: true, force: true })
  })
  const chatStore = openChatStore({ dataDir: storeDir, ownerScope: 'test-o19-deny' })
  t.after(() => chatStore.close())

  let reads = 0
  let decisionMode = 'on'
  let mayDispatch = true
  let profileRev = 1
  const env = {
    EGDESK_ENGINE_ANTIGRAVITY: 'on',
    EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on',
    [TURN_READ_FLAG]: 'on',
  }
  const graph = {
    nodes: [
      { id: 'one', body: 'agent A fact', scope: { agentProfileId: 'agent-a' } },
      { id: 'undelivered', body: 'agent A secret not delivered', scope: { agentProfileId: 'agent-a' } },
      { id: 'foreign', body: 'agent B private secret', scope: { agentProfileId: 'agent-b' } },
    ],
    edges: [],
  }
  const deliveredRow = candidatesFromOntologyGraph(graph, { agentScope: { agentProfileId: 'agent-a' } }).find(r => r.id === REF_ONE)
  assert.ok(deliveredRow)
  const key = await contextDeliveryKey(deliveredRow)
  const block = '[item id=ontology:one kind=document time=unknown]\nagent A fact'
  const packet = `prefix\n\n${block}`
  const result = {
    status: 'ready',
    deliveredKeys: new Map([[REF_ONE, key]]),
    extraContext: { [DECISION_CONTEXT_KEY]: packet },
    mayDispatch: () => mayDispatch,
  }

  let capturedMcpSpec = null
  const checks = {}
  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(makeFakeCodex())
  const wiring = createAntigravityBridgeWiring({
    env,
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    adapterOptions: {
      resolveExecutable: () => process.execPath,
      clientOptions: {
        spawnImpl: createInteractiveStubAcp({
          mcpHttpSupported: true,
          onPrompt: async ({ mcpServers, postMcp: call }) => {
            capturedMcpSpec = mcpServers[0]
            await new Promise(resolve => setImmediate(resolve))

            // (a) Undelivered ref -> denied with ZERO graph reads
            reads = 0
            checks.undelivered = await call({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: 'ontology:undelivered' } } })
            checks.undeliveredReads = reads

            // (b) Foreign Agent private ref -> denied with ZERO graph reads & ZERO data
            reads = 0
            checks.foreignUndelivered = await call({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: 'ontology:foreign' } } })
            checks.foreignUndeliveredReads = reads

            // (c) Extra / invalid arguments -> denied, zero data
            checks.extraArgs = await call({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE, extra: true } } })

            // (d) Delivered ref for Agent A succeeds while valid
            checks.validBefore = await call({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })

            // (e) Live scope change to another Agent B -> immediate denial, zero data
            graph.nodes[0].scope.agentProfileId = 'agent-b'
            checks.movedToForeignAgent = await call({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
            graph.nodes[0].scope.agentProfileId = 'agent-a'

            // (f) Revision change (body mutated -> sha256 mismatch) -> immediate denial, zero data
            graph.nodes[0].body = 'agent A fact MUTATED'
            checks.revisionChanged = await call({ jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
            graph.nodes[0].body = 'agent A fact'

            // (g) Revocation via mayDispatch=false -> immediate denial, zero data
            mayDispatch = false
            checks.revokedDispatch = await call({ jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
            mayDispatch = true

            // (h) Revocation via decisionContext.mode='off' -> immediate denial, zero data
            decisionMode = 'off'
            checks.revokedMode = await call({ jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
            decisionMode = 'on'

            // (i) Revocation via Agent profile binding revision change -> immediate denial, zero data
            profileRev = 2
            checks.revokedProfile = await call({ jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
            profileRev = 1

            return 'done'
          },
        }),
      },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  const profiles = {
    runProfile: id => (id === 'agent-a' ? {
      developerInstructions: 'Be concise.',
      binding: { profileId: 'agent-a', revision: profileRev, hash: 'hash-a' },
      model: { engine: 'antigravity', engineProfileId: null, modelId: null, effort: null },
    } : null),
  }
  const chat = new CodexChatRuntime({
    engines: reg,
    store: chatStore,
    profiles,
    decisionContext: { mode: () => decisionMode, configured: () => true },
  })
  chat.registerToolProvider(createOntologyTurnRead({
    enabled: () => env[TURN_READ_FLAG] === 'on',
    readGraph: () => { reads++; return graph },
    options: actor => ({ agentScope: { agentProfileId: actor } }),
  }))
  chat.prepareDecisionContext = async () => ({ mode: 'on', generation: null, result })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)

  const sent = await chat.send({
    clientThreadId: 'room-o19-deny',
    replyDestination: 'direct',
    engineId: 'antigravity',
    profileId: 'agent-a',
    cwd: dir,
    message: 'read',
  })
  assert.equal(sent.accepted, true)
  await waitFor(() => chat.snapshot(sent.conversationId).runs.find(r => r.runId === sent.runId)?.status === 'completed')

  // Assert valid read worked before mutations
  assert.equal(checks.validBefore.result.isError, undefined)
  assert.deepEqual(JSON.parse(checks.validBefore.result.content[0].text), {
    ref: REF_ONE,
    revision: createHash('sha256').update(block).digest('hex'),
    evidence: block,
  })

  // Assert zero data on every denial path
  const deniedPayload = { content: [], isError: true }
  assert.deepEqual(checks.undelivered.result, deniedPayload)
  assert.equal(checks.undeliveredReads, 0)
  assert.deepEqual(checks.foreignUndelivered.result, deniedPayload)
  assert.equal(checks.foreignUndeliveredReads, 0)
  assert.deepEqual(checks.extraArgs.result, deniedPayload)
  assert.deepEqual(checks.movedToForeignAgent.result, deniedPayload)
  assert.deepEqual(checks.revisionChanged.result, deniedPayload)
  assert.deepEqual(checks.revokedDispatch.result, deniedPayload)
  assert.deepEqual(checks.revokedMode.result, deniedPayload)
  assert.deepEqual(checks.revokedProfile.result, deniedPayload)

  // (j) Post-turn expiry: calling after turn completion fails closed with zero data
  const afterTurn = await postMcp(capturedMcpSpec, {
    jsonrpc: '2.0',
    id: 19,
    method: 'tools/call',
    params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } },
  })
  assert.deepEqual(afterTurn.result, deniedPayload)

  // (k) Turning flag off mid-session immediately hides tool from tools/list & rejects tools/call
  env[TURN_READ_FLAG] = 'off'
  const listAfterOff = await postMcp(capturedMcpSpec, { jsonrpc: '2.0', id: 20, method: 'tools/list', params: {} })
  assert.deepEqual(listAfterOff.result.tools.map(entry => entry.name), ['egdesk_list_cards', 'egdesk_read_card'])
  const callAfterOff = await postMcp(capturedMcpSpec, {
    jsonrpc: '2.0',
    id: 21,
    method: 'tools/call',
    params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } },
  })
  assert.equal(callAfterOff.error?.code, -32602)

  // (l) Permission broker spoofing / flag-off / non-read-only boundaries
  const options = [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ]
  const brokerFlagOff = createAntigravityPermissionBroker({ threadId: 't-b-off', allowReadOnlyMcpTools: true, allowTurnOntologyRead: false })
  const deniedWhenFlagOff = brokerFlagOff.request(1, {
    toolCall: { toolCallId: 'tc-1', kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}` },
    options,
  })
  assert.equal(deniedWhenFlagOff.denied, true)
  assert.equal(deniedWhenFlagOff.reason, 'unsupported_tool_kind')

  let liveFlag = true
  const brokerFlagOn = createAntigravityPermissionBroker({
    threadId: 't-b-on',
    allowReadOnlyMcpTools: false,
    allowTurnOntologyRead: () => liveFlag,
  })
  for (const tc of [
    { kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}` },
    { kind: 'other', toolName: `mcp__${ANTIGRAVITY_CARD_MCP_SERVER_NAME}__${TURN_READ_TOOL}` },
    { kind: 'read', name: `Run ${ANTIGRAVITY_CARD_MCP_SERVER_NAME}_${TURN_READ_TOOL}()` },
  ]) {
    const res = brokerFlagOn.request(2, { toolCall: { toolCallId: 'tc-ok', ...tc }, options })
    assert.equal(res.autoApproved, true, `expected allow_once for ${JSON.stringify(tc)}`)
  }
  // Prefixless, title-only, foreign server, locations, execute/edit, card tools (when allowReadOnlyMcpTools=false) must NOT auto-approve
  for (const tc of [
    { kind: 'read', name: TURN_READ_TOOL },
    { kind: 'read', title: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}` },
    { kind: 'other', name: `foreign-mcp: ${TURN_READ_TOOL}` },
    { kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}`, locations: ['/etc/passwd'] },
    { kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: egdesk_read_card` },
  ]) {
    const res = brokerFlagOn.request(3, { toolCall: { toolCallId: 'tc-no', ...tc }, options })
    assert.equal(res.denied, true, `expected denial for ${JSON.stringify(tc)}`)
    assert.equal(res.reason, 'unsupported_tool_kind')
  }
  const execReq = brokerFlagOn.request(4, {
    toolCall: { toolCallId: 'tc-exec', kind: 'execute', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}`, rawInput: { command: TURN_READ_TOOL } },
    options,
  })
  assert.equal(execReq.autoApproved, undefined)
  assert.equal(execReq.serverRequest.method, 'item/commandExecution/requestApproval')

  // Live toggle to off denies immediately
  liveFlag = false
  const deniedAfterToggle = brokerFlagOn.request(5, {
    toolCall: { toolCallId: 'tc-toggle', kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}` },
    options,
  })
  assert.equal(deniedAfterToggle.denied, true)
  assert.equal(deniedAfterToggle.reason, 'unsupported_tool_kind')

  // Direct MCP server fail-closed when readTurnOntology throws or cardToolsEnabled=false
  const throwingServer = createAntigravityCardMcpServer({
    cardToolsEnabled: false,
    readTurnOntology: () => { throw new Error('boom') },
  })
  const throwList = await throwingServer.handleRpc({ jsonrpc: '2.0', id: 30, method: 'tools/list', params: {} })
  assert.deepEqual(throwList.result.tools.map(entry => entry.name), [TURN_READ_TOOL])
  const throwCall = await throwingServer.handleRpc({ jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
  assert.deepEqual(throwCall.result, deniedPayload)
  const cardDenied = await throwingServer.handleRpc({ jsonrpc: '2.0', id: 32, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'c1' } } })
  assert.equal(cardDenied.error?.code, -32602)
})

test('O-19 (3): flag off (EGDESK_ONTOLOGY_TURN_READ=off) matches fixed baseline commit B byte-for-byte via git show on MCP tool list, permission broker, engine inputs, and overlay', async t => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(TURN_READ_FLAG))

  let repoRoot = null
  let appRel = ''
  try {
    repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: APP_DIR, encoding: 'utf8' }).trim()
    appRel = path.relative(repoRoot, APP_DIR)
  } catch (error) {
    if (isGuardError(error)) return t.skip('gate guard blocks git')
    throw error
  }

  const commitExists = ref => {
    if (!/^[0-9a-f]{7,40}$/i.test(ref) || /^0+$/.test(ref)) return false
    try {
      execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: repoRoot, stdio: 'ignore' })
      return true
    } catch (error) {
      if (isGuardError(error)) throw error
      return false
    }
  }
  const gitShow = (ref, relPath) => execGitSyncCached(['show', `${ref}:${path.posix.join(appRel, relPath)}`], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })

  try {
    if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
      return t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    }
  } catch (error) {
    if (isGuardError(error)) return t.skip('gate guard blocks git')
    throw error
  }

  // Overlay JS & CSS remain byte-identical to baseline commit B (zero screen/UI changes).
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'))
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'))

  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-o19-off-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const cwdDir = path.join(rootTmp, 'cwd')
  fs.mkdirSync(cwdDir, { recursive: true })

  const materialize = (ref, dir, entries) => {
    const seen = new Set()
    const copy = rel => {
      if (seen.has(rel)) return
      seen.add(rel)
      const src = gitShow(ref, rel)
      const dest = path.join(dir, rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, src)
      if (rel.endsWith('.mjs')) {
        for (const match of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
          copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])))
        }
      }
    }
    for (const rel of entries) copy(rel)
  }

  const entryFiles = [
    'helper/antigravity-acp-translate.mjs',
    'helper/antigravity-card-mcp-server.mjs',
    'helper/antigravity-engine-adapter.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/codex-engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/egdesk-context-setup.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, entryFiles)
  materialize(CANDIDATE_COMMIT, candDir, entryFiles)

  const load = async dir => ({
    translate: await import(pathToFileURL(path.join(dir, 'helper/antigravity-acp-translate.mjs'))),
    mcp: await import(pathToFileURL(path.join(dir, 'helper/antigravity-card-mcp-server.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    ctx: await import(pathToFileURL(path.join(dir, 'helper/egdesk-context-setup.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  const graph = { nodes: [{ id: 'one', body: 'one fact' }], edges: [] }
  const result = await assembleDecisionResult(graph)

  async function exerciseOff(mod, cardMcpOn) {
    const env = {
      EGDESK_ENGINE_ANTIGRAVITY: 'on',
      ...(cardMcpOn ? { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' } : {}),
    }
    const fixedNow = () => 1700000000000
    const fixedUuid = () => '00000000-0000-4000-8000-000000000001'
    const trace = []
    const mcpChecks = {}
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({
      request: async () => ({}),
      respond: () => {},
      isReady: () => false,
      describe: () => ({ id: 'codex', label: 'Codex', status: 'unavailable', capabilities: [], profiles: [] }),
    }))
    const wiring = mod.bridge.createAntigravityBridgeWiring({
      env,
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      defaultCwd: cwdDir,
      probe: async () => readySnapshot(),
      adapterOptions: {
        now: fixedNow,
        randomUUID: fixedUuid,
        resolveExecutable: () => process.execPath,
        clientOptions: {
          spawnImpl: createInteractiveStubAcp({
            mcpHttpSupported: true,
            trace,
            onPrompt: async ({ mcpServers, postMcp: call, requestPermission }) => {
              if (mcpServers.length > 0) {
                mcpChecks.list = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
                mcpChecks.callTurnRead = await call({
                  jsonrpc: '2.0',
                  id: 2,
                  method: 'tools/call',
                  params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } },
                })
              }
              mcpChecks.permCard = await requestPermission({
                toolCallId: 'tc-c',
                kind: 'read',
                name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: egdesk_list_cards`,
              })
              mcpChecks.permTurnRead = await requestPermission({
                toolCallId: 'tc-o',
                kind: 'read',
                name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}`,
              })
              return 'done'
            },
          }),
        },
      },
    })
    await wiring.refresh({ force: true })

    // Direct permission broker comparison across tool kinds & names
    const broker = mod.translate.createAntigravityPermissionBroker({
      threadId: 't-off',
      now: fixedNow,
      allowReadOnlyMcpTools: cardMcpOn,
    })
    const permOpts = [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ]
    const brokerDecisions = [
      broker.request(1, { toolCall: { toolCallId: 'b1', kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: egdesk_list_cards` }, options: permOpts }),
      broker.request(2, { toolCall: { toolCallId: 'b2', kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: egdesk_read_card` }, options: permOpts }),
      broker.request(3, { toolCall: { toolCallId: 'b3', kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}` }, options: permOpts }),
      broker.request(4, { toolCall: { toolCallId: 'b4', kind: 'other', name: 'other_tool' }, options: permOpts }),
      broker.request(5, { toolCall: { toolCallId: 'b5', kind: 'execute', name: 'cmd', rawInput: { command: 'ls' } }, options: permOpts }),
    ]
    const brokerStats = broker.stats()

    const chat = new mod.runtime.CodexChatRuntime({
      engines: reg,
      now: fixedNow,
      decisionContext: { mode: () => 'on', configured: () => true },
    })
    chat.prepareDecisionContext = async () => ({ mode: 'on', generation: null, result })
    wiring.attachChat(chat)
    chat.setConnection('antigravity', true)

    const sent = await chat.send({ clientThreadId: 'room-off', engineId: 'antigravity', cwd: cwdDir, message: 'read' })
    await waitFor(() => chat.snapshot(sent.conversationId).runs.find(r => r.runId === sent.runId)?.status === 'completed')

    // Normalize only ephemeral loopback port & random session nonce so everything else is compared byte-for-byte.
    const normalizeServers = servers => servers.map(s => ({
      ...s,
      ...(s.url ? { url: s.url.replace(/:\d+\/mcp$/, ':<port>/mcp') } : {}),
      ...(s.headers ? { headers: s.headers.map(h => ({ name: h.name, len: h.value.length })) } : {}),
    }))
    const normalizedTrace = trace.map(ev => (ev.mcpServers ? { ...ev, mcpServers: normalizeServers(ev.mcpServers) } : ev))
    const described = wiring.engine.describe()
    const stats = wiring.engine.stats()
    const mcpStats = wiring.mcpServer ? wiring.mcpServer.stats() : null
    await wiring.dispose()
    return Buffer.from(JSON.stringify({
      described,
      stats,
      mcpStats,
      mcpChecks,
      brokerDecisions,
      brokerStats,
      trace: normalizedTrace,
    }))
  }

  for (const cardMcpOn of [false, true]) {
    const baseBytes = await exerciseOff(base, cardMcpOn)
    const candBytes = await exerciseOff(cand, cardMcpOn)
    assert.deepEqual(
      candBytes,
      baseBytes,
      `EGDESK_ONTOLOGY_TURN_READ=off (MCP=${cardMcpOn ? 'on' : 'off'}) must match BASE_COMMIT (${BASE_COMMIT}) byte-for-byte`,
    )
  }

  // Confirm baseline commit B fails the O-19 on-path (missing tool & denied permission even when EGDESK_ONTOLOGY_TURN_READ=on).
  const baseMcp = base.mcp.createAntigravityCardMcpServer()
  const baseList = await baseMcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  assert.equal(baseList.result.tools.some(entry => entry.name === TURN_READ_TOOL), false)
  const baseCall = await baseMcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: TURN_READ_TOOL, arguments: { ref: REF_ONE } } })
  assert.equal(baseCall.error?.code, -32602)
  const baseBroker = base.translate.createAntigravityPermissionBroker({ threadId: 't-base', allowReadOnlyMcpTools: true })
  const basePerm = baseBroker.request(1, {
    toolCall: { toolCallId: 'tc-base', kind: 'read', name: `${ANTIGRAVITY_CARD_MCP_SERVER_NAME}: ${TURN_READ_TOOL}` },
    options: [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  })
  assert.equal(basePerm.denied, true)
  assert.equal(basePerm.reason, 'unsupported_tool_kind')
})
