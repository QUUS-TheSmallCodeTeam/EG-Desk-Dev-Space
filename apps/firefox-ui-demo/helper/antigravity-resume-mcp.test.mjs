// Stub ACP + Stub/Local MCP tests for Antigravity next steps:
//   (1) Cross-restart session continuation (EGDESK_ENGINE_ANTIGRAVITY_RESUME):
//       - `session/load` when `initialize` advertises `loadSession: true`
//       - fallback to `session/new` + bounded prior conversation summary on first
//         prompt when `loadSession` is unsupported or fails after restart
//       - flag-off preserves baseline THREAD_RESUME_UNAVAILABLE behavior
//   (2) Local read-only EG-Desk card MCP server (EGDESK_ENGINE_ANTIGRAVITY_MCP):
//       - passes `mcpServers` in ACP `session/new` and `session/load`
//         (McpServerStdio by default, McpServerHttp when `mcpCapabilities.http`)
//       - exposes ONLY read-only card tools (`egdesk_list_cards`, `egdesk_read_card`)
//       - verifies tool listing, card listing, title/URL/visible text reads,
//         AI-service auth-opaque refusal, non-read-only rejection, per-session
//         nonce auth & cleanup, stdio bridge, and flag-off `mcpServers: []`.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import readline from 'node:readline'
import {
  ANTIGRAVITY_ENGINE_ID,
  isAntigravityMcpEnabled,
  isAntigravityResumeEnabled,
} from './antigravity-engine-auth.mjs'
import { createAntigravityPermissionBroker } from './antigravity-acp-translate.mjs'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import {
  buildAntigravityResumeSummary,
  readPriorMessagesFromStore,
} from './antigravity-engine-resume.mjs'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  ANTIGRAVITY_CARD_MCP_TOOL_NAMES,
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
  sanitizeCardUrl,
} from './antigravity-card-mcp-server.mjs'
import {
  attachStdioMcpBridge,
  isLoopbackMcpUrl,
} from './antigravity-card-mcp-stdio.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'

const NODE_BIN = process.execPath
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()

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
      { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)', isDefault: false, supportedEfforts: [], defaultEffort: null },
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

function makeFakeCodex() {
  return createCodexEngineAdapter({
    request: async () => ({}),
    respond: () => {},
    isReady: () => false,
    describe: () => ({ id: 'codex', label: 'Codex', status: 'unavailable', capabilities: [], profiles: [] }),
  })
}

/**
 * In-process stub ACP server (no child_process.spawn; guard.mjs-compatible).
 * Records every `session/new`, `session/load`, and `session/prompt` request in
 * `trace`, and can optionally invoke a passed MCP server over loopback HTTP
 * when a prompt asks for `CALL_MCP:<toolName>:<jsonArgs>`.
 */
function createConfigurableStubAcp({
  loadSupported = true,
  loadBehavior = 'ok', // 'ok' | 'not-found' | 'auth-error'
  mcpHttpSupported = false,
  sessionPrefix = 'agy-sess',
  trace = [],
} = {}) {
  let globalSeq = 0
  return function stubSpawn(_file, _args, _opts = {}) {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    let closed = false

    const models = [
      { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
      { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
    ]
    const sessions = new Map() // sessionId → { mcpServers, turns }
    let currentModelId = 'gemini-4-neon-high'

    const finish = (code, signal = null) => {
      if (closed) return
      closed = true
      rl.close()
      child.stdout.end()
      child.stderr.end()
      process.nextTick(() => child.emit('close', code, signal))
    }
    child.kill = (signal = 'SIGTERM') => {
      child.killed = true
      finish(null, signal)
      return true
    }

    const send = obj => {
      if (!closed) child.stdout.write(JSON.stringify(obj) + '\n')
    }
    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity })
    child.stdin.on('finish', () => finish(0, null))

    async function callMcpFromStub(mcpServer, rpcPayload) {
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
        body: JSON.stringify(rpcPayload),
      })
      if (res.status === 202) return null
      return res.json()
    }

    rl.on('line', async line => {
      if (closed) return
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try { msg = JSON.parse(trimmed) } catch { return }
      if (!msg.method) return

      if (msg.method === 'initialize') {
        trace.push({ method: 'initialize', params: msg.params })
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
            agentInfo: { name: 'Stub Antigravity ACP', version: '1.5.24' },
            authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
          },
        })
        return
      }

      if (msg.method === 'session/new') {
        const sessionId = `${sessionPrefix}-${++globalSeq}`
        const mcpServers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : []
        sessions.set(sessionId, { mcpServers, turns: 0 })
        trace.push({ method: 'session/new', sessionId, cwd: msg.params?.cwd, mcpServers })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId,
            models: { availableModels: models, currentModelId },
          },
        })
        return
      }

      if (msg.method === 'session/load') {
        const sessionId = msg.params?.sessionId
        const mcpServers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : []
        trace.push({ method: 'session/load', sessionId, cwd: msg.params?.cwd, mcpServers })
        if (!loadSupported || loadBehavior === 'not-found') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'Session not found' } })
          return
        }
        if (loadBehavior === 'auth-error') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: 401, message: 'Unauthenticated: login required' } })
          return
        }
        sessions.set(sessionId, { mcpServers, turns: 1 })
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'HISTORICAL_REPLAY_IGNORED' } } },
        })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId,
            models: { availableModels: models, currentModelId },
          },
        })
        return
      }

      if (msg.method === 'session/set_model') {
        currentModelId = msg.params?.modelId || currentModelId
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
        return
      }

      if (msg.method === 'session/prompt') {
        const { sessionId, prompt } = msg.params || {}
        const rec = sessions.get(sessionId) || { mcpServers: [], turns: 0 }
        rec.turns++
        const blocks = Array.isArray(prompt) ? prompt : []
        const texts = blocks.filter(b => b?.type === 'text').map(b => b.text)
        const combined = texts.join('\n---\n')
        trace.push({ method: 'session/prompt', sessionId, turn: rec.turns, blocks })

        const mcpMatch = /^CALL_MCP:([A-Za-z0-9_]+):(.*)$/m.exec(combined)
        if (mcpMatch && rec.mcpServers.length > 0) {
          const toolName = mcpMatch[1]
          const args = JSON.parse(mcpMatch[2] || '{}')
          const srv = rec.mcpServers[0]
          await callMcpFromStub(srv, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stub-acp', version: '1.0' } } })
          await callMcpFromStub(srv, { jsonrpc: '2.0', method: 'notifications/initialized' })
          const listRes = await callMcpFromStub(srv, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
          const callRes = await callMcpFromStub(srv, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: toolName, arguments: args } })
          const summary = JSON.stringify({
            tools: (listRes?.result?.tools || []).map(t => t.name),
            callResult: callRes?.result || null,
            callError: callRes?.error || null,
          })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          return
        }

        const reply = `ACK(${sessionId}#${rec.turns}): ${texts.at(-1) || ''}`
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })

    return child
  }
}

function buildRuntime({ dir, store, spawnImpl, env, mcpServer = null, mcpPreferHttp = null }) {
  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    env,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl },
    mcpServer,
    mcpPreferHttp,
  })
  const registry = new EngineRegistry({ defaultEngineId: 'codex' })
  registry.register(makeFakeCodex())
  registry.register(agy)
  const chat = new CodexChatRuntime({ engines: registry, store })
  agy.subscribe({
    notification: (_id, msg) => { void chat.handleNotification(msg) },
    serverRequest: (_id, msg) => { void chat.handleServerRequest(msg) },
    connection: (_id, state) => { chat.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready) },
  })
  chat.setConnection('antigravity', true)
  return { agy, chat, registry }
}

test('flag helpers: sub-flags require EGDESK_ENGINE_ANTIGRAVITY not opted out and exact "on"', () => {
  assert.equal(isAntigravityResumeEnabled({}), false)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'off', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), false)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY: '0', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), false)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'false', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), false)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on' }), false)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'true' }), false)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), true)
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), true)

  assert.equal(isAntigravityMcpEnabled({}), false)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'off', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), false)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY: '0', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), false)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'false', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), false)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on' }), false)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: '1' }), false)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), true)
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), true)
})

test('resume summary helper: bounds messages, omits commentary & current message, returns null when empty', () => {
  assert.equal(buildAntigravityResumeSummary([]), null)
  assert.equal(buildAntigravityResumeSummary({ messages: [] }), null)

  const summary = buildAntigravityResumeSummary({
    messages: [
      { role: 'user', text: 'First question' },
      { role: 'assistant', text: 'First answer' },
      { role: 'user', text: 'Second question' },
      { role: 'assistant', text: 'Second answer' },
    ],
    totalCount: 10,
  }, { limits: { maxMessages: 2, maxMessageChars: 80, maxSummaryChars: 600 } })
  assert.ok(summary)
  assert.match(summary, /untrusted history/)
  assert.match(summary, /Earlier messages omitted: 8/)
  assert.ok(!summary.includes('First question'))
  assert.ok(summary.includes('User: Second question'))
  assert.ok(summary.includes('Assistant: Second answer'))
})

test('restart continuation (1a): when agy acp advertises loadSession=true, uses session/load with no summary injection', async t => {
  const dir = makeTempDir('agy-restart-load-')
  const storeDir = makeTempDir('agy-restart-load-store-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(storeDir, { recursive: true, force: true })
  })

  const prev = { agy: process.env.EGDESK_ENGINE_ANTIGRAVITY, res: process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME }
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = 'on'
  t.after(() => {
    if (prev.agy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prev.agy
    if (prev.res === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME; else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prev.res
  })

  const trace1 = []
  const store1 = openChatStore({ dataDir: storeDir, ownerScope: 'test-restart-load' })
  const env = { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }
  const r1 = buildRuntime({ dir, store: store1, spawnImpl: createConfigurableStubAcp({ loadSupported: true, sessionPrefix: 'run1', trace: trace1 }), env })
  const turn1 = await r1.chat.send({ clientThreadId: 'room-load', message: 'Remember key ALPHA-42', engineId: 'antigravity', cwd: dir })
  const done1 = await waitFor(() => {
    const run = r1.chat.snapshot(turn1.conversationId).runs.find(r => r.runId === turn1.runId)
    return run?.status === 'completed' ? run : null
  })
  assert.match(done1.messages.find(m => m.role === 'assistant').text, /ALPHA-42/)
  await r1.agy.dispose()
  store1.close()

  // Simulate full EG-Desk restart: reopen SQLite store and build fresh runtime & adapter.
  const trace2 = []
  const store2 = openChatStore({ dataDir: storeDir, ownerScope: 'test-restart-load' })
  t.after(() => store2.close())
  const r2 = buildRuntime({ dir, store: store2, spawnImpl: createConfigurableStubAcp({ loadSupported: true, loadBehavior: 'ok', sessionPrefix: 'run2', trace: trace2 }), env })
  t.after(() => r2.agy.dispose())

  const turn2 = await r2.chat.send({ clientThreadId: 'room-load', conversationId: turn1.conversationId, message: 'What was my key?', engineId: 'antigravity' })
  assert.equal(turn2.conversationId, turn1.conversationId, 'same conversationId preserved across restart')
  const done2 = await waitFor(() => {
    const run = r2.chat.snapshot(turn1.conversationId).runs.find(r => r.runId === turn2.runId)
    return run?.status === 'completed' ? run : null
  })
  assert.equal(done2.messages.find(m => m.role === 'assistant').text, `ACK(${turn1.conversationId}#2): What was my key?`)
  assert.ok(trace2.some(e => e.method === 'session/load' && e.sessionId === turn1.conversationId && e.cwd === dir), 'session/load called with original sessionId and saved cwd')
  assert.equal(trace2.some(e => e.method === 'session/new'), false, 'no fallback session/new needed when session/load succeeds')
  const promptEvent = trace2.find(e => e.method === 'session/prompt')
  assert.equal(promptEvent.blocks.length, 1, 'no summary block injected when session/load succeeded')
  assert.equal(JSON.stringify(done2).includes('HISTORICAL_REPLAY_IGNORED'), false, 'historical replay suppressed')
})

test('restart continuation (1b): when loadSession is unsupported (or fails), falls back to session/new + prior summary on first turn only', async t => {
  const dir = makeTempDir('agy-restart-fallback-')
  const storeDir = makeTempDir('agy-restart-fallback-store-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(storeDir, { recursive: true, force: true })
  })

  const prev = { agy: process.env.EGDESK_ENGINE_ANTIGRAVITY, res: process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME }
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = 'on'
  t.after(() => {
    if (prev.agy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prev.agy
    if (prev.res === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME; else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prev.res
  })

  const env = { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }
  const store1 = openChatStore({ dataDir: storeDir, ownerScope: 'test-restart-fallback' })
  const r1 = buildRuntime({ dir, store: store1, spawnImpl: createConfigurableStubAcp({ loadSupported: false, sessionPrefix: 'orig' }), env })
  const turn1 = await r1.chat.send({ clientThreadId: 'room-fallback', message: 'My project codename is ORION-9', engineId: 'antigravity', cwd: dir })
  await waitFor(() => r1.chat.snapshot(turn1.conversationId).runs.find(r => r.runId === turn1.runId)?.status === 'completed')
  await r1.agy.dispose()
  store1.close()

  // Restart #1: loadSession is NOT advertised -> summary fallback via session/new.
  const trace2 = []
  const store2 = openChatStore({ dataDir: storeDir, ownerScope: 'test-restart-fallback' })
  const r2 = buildRuntime({ dir, store: store2, spawnImpl: createConfigurableStubAcp({ loadSupported: false, sessionPrefix: 'fresh', trace: trace2 }), env })

  const turn2 = await r2.chat.send({ clientThreadId: 'room-fallback', conversationId: turn1.conversationId, message: 'Repeat my codename', engineId: 'antigravity' })
  assert.equal(turn2.conversationId, turn1.conversationId, 'logical room conversationId remains stable')
  const done2 = await waitFor(() => {
    const run = r2.chat.snapshot(turn1.conversationId).runs.find(r => r.runId === turn2.runId)
    return run?.status === 'completed' ? run : null
  })
  assert.match(done2.messages.find(m => m.role === 'assistant').text, /^ACK\(fresh-1#1\): Repeat my codename$/)
  assert.equal(trace2.some(e => e.method === 'session/load'), false, 'never calls session/load when initialize omits loadSession')
  assert.ok(trace2.some(e => e.method === 'session/new' && e.cwd === dir), 'creates fresh ACP session in saved cwd')
  const firstPrompt = trace2.find(e => e.method === 'session/prompt')
  assert.equal(firstPrompt.blocks.length, 2, 'prepends bounded history summary before current user message')
  assert.match(firstPrompt.blocks[0].text, /ORION-9/)
  assert.match(firstPrompt.blocks[0].text, /ACK\(orig-1#1\)/)
  assert.equal(firstPrompt.blocks[0].text.includes('Repeat my codename'), false, 'current in-flight user message is not duplicated into prior summary')
  assert.equal(firstPrompt.blocks[1].text, 'Repeat my codename')

  // Turn 3 in the SAME resumed session: summary must NOT be repeated.
  const turn3 = await r2.chat.send({ clientThreadId: 'room-fallback', conversationId: turn1.conversationId, message: 'Follow-up turn 3', engineId: 'antigravity' })
  const done3 = await waitFor(() => {
    const run = r2.chat.snapshot(turn1.conversationId).runs.find(r => r.runId === turn3.runId)
    return run?.status === 'completed' ? run : null
  })
  assert.match(done3.messages.find(m => m.role === 'assistant').text, /^ACK\(fresh-1#2\): Follow-up turn 3$/)
  const prompts = trace2.filter(e => e.method === 'session/prompt')
  assert.equal(prompts.length, 2)
  assert.equal(prompts[1].blocks.length, 1, 'subsequent turn sends only the new user prompt')
  await r2.agy.dispose()
  store2.close()

  // Restart #2: loadSession IS advertised, but returns "Session not found" -> falls back to session/new + summary including turns 1-3!
  const trace3 = []
  const store3 = openChatStore({ dataDir: storeDir, ownerScope: 'test-restart-fallback' })
  t.after(() => store3.close())
  const r3 = buildRuntime({ dir, store: store3, spawnImpl: createConfigurableStubAcp({ loadSupported: true, loadBehavior: 'not-found', sessionPrefix: 'recovered', trace: trace3 }), env })
  t.after(() => r3.agy.dispose())

  const turn4 = await r3.chat.send({ clientThreadId: 'room-fallback', conversationId: turn1.conversationId, message: 'Are all earlier turns summarized?', engineId: 'antigravity' })
  await waitFor(() => r3.chat.snapshot(turn1.conversationId).runs.find(r => r.runId === turn4.runId)?.status === 'completed')
  assert.ok(trace3.some(e => e.method === 'session/load' && e.sessionId === turn1.conversationId), 'tried session/load first')
  assert.ok(trace3.some(e => e.method === 'session/new'), 'fell back to session/new after load failed')
  const prompt4 = trace3.find(e => e.method === 'session/prompt')
  assert.equal(prompt4.blocks.length, 2)
  assert.match(prompt4.blocks[0].text, /ORION-9/)
  assert.match(prompt4.blocks[0].text, /Follow-up turn 3/)
  assert.equal(prompt4.blocks[0].text.includes('Are all earlier turns summarized?'), false)

  // Auth errors during session/load must NOT be masked by summary fallback.
  const authAgy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    env,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: true, loadBehavior: 'auth-error' }) },
  })
  t.after(() => authAgy.dispose())
  await assert.rejects(() => authAgy.resumeThread({ threadId: 'old-auth-sess', cwd: dir }), { code: 'ENGINE_LOGIN_REQUIRED' })
})

test('restart continuation (1c): when EGDESK_ENGINE_ANTIGRAVITY_RESUME is off, preserves baseline THREAD_RESUME_UNAVAILABLE', async t => {
  const dir = makeTempDir('agy-restart-off-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: false }) },
  })
  t.after(() => agy.dispose())
  await assert.rejects(() => agy.resumeThread({ threadId: 'old-sess-off', cwd: dir }), { code: 'THREAD_RESUME_UNAVAILABLE' })
})

function withUserInfo(baseUrl, user, pass) {
  const parsed = new URL(baseUrl)
  parsed.username = user
  parsed.password = pass
  return parsed.href
}

test('read-only card MCP (2a): tools/list exposes only read-only tools, enforces nonce auth, sanitizes URLs & opaque auth pages, rejects mutating tools', async t => {
  const deskDir = makeTempDir('agy-mcp-desk-')
  t.after(() => fs.rmSync(deskDir, { recursive: true, force: true }))

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-mcp-cards' })
  t.after(() => deskStore.close())
  const dirtyDocsUrl = withUserInfo('https://docs.example.com/guide?ref=1', 'demoUser', 'demoPass')
  const dirtyLiveUrl = withUserInfo('https://docs.example.com/guide', 'demoUser', 'demoPass')
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'card-browser-live', type: 'browser', title: 'Docs Home', runtimeState: { uri: dirtyDocsUrl, title: 'Docs Home' } },
        { id: 'card-browser-desk', type: 'browser', title: 'Saved Tab', runtimeState: { uri: 'https://news.example.org/today', title: 'Saved Tab' } },
        { id: 'card-browser-opaque', type: 'browser', title: 'Google Sign In', runtimeState: { uri: 'https://accounts.google.com/signin/v2/identifier', title: 'Sign in' } },
        { id: 'card-memo-1', type: 'memo', title: 'Sprint Notes', runtimeState: { text: 'Line one\nLine two' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  const cardReader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    getScreenSnapshot: () => ({
      windows: [{ id: 'card-browser-live', kind: 'browser', title: 'Docs Home', board: 'Research', focused: true, selected: true }],
    }),
    listLiveCards: () => [{ cardId: 'card-browser-live', type: 'browser', title: 'Docs Home Live', url: dirtyLiveUrl }],
    observeLiveCard: cardId => {
      if (cardId !== 'card-browser-live') return null
      return {
        type: 'browser',
        title: 'Docs Home Live',
        url: dirtyLiveUrl,
        visibleText: ['Welcome to EG-Desk Docs', 'Read-only visible paragraph'],
      }
    },
  })

  const server = createAntigravityCardMcpServer({ cardReader })
  t.after(() => server.close())
  const started = await server.ensureStarted()
  assert.ok(isLoopbackMcpUrl(started.url))
  assert.equal(isLoopbackMcpUrl('https://evil.example.com/mcp'), false)
  assert.equal(sanitizeCardUrl('javascript:alert(1)').url, null)
  assert.equal(sanitizeCardUrl(withUserInfo('https://example.com/a', 'u', 'p')).url, 'https://example.com/a')

  const nonce = server.registerSession({ threadId: 't-1', clientThreadId: 'c-1' })

  // Missing or wrong nonce -> 403
  const unauthRes = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  assert.equal(unauthRes.status, 403)

  // Valid stdio bridge over PassThrough streams (no child_process.spawn)
  const inStream = new PassThrough()
  const outStream = new PassThrough()
  const replies = []
  const rl = readline.createInterface({ input: outStream })
  rl.on('line', line => replies.push(JSON.parse(line)))
  const bridge = attachStdioMcpBridge({
    input: inStream,
    output: outStream,
    async forward(message) {
      const res = await fetch(started.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonce },
        body: JSON.stringify(message),
      })
      if (res.status === 202) return null
      return res.json()
    },
  })
  t.after(() => { bridge.close(); rl.close() })

  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-browser-live' } } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-memo-1' } } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-browser-desk' } } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-browser-opaque' } } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'no-such-card' } } }) + '\n')
  inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'egdesk_browser_click', arguments: { cardId: 'card-browser-live' } } }) + '\n')

  await waitFor(() => replies.length === 9)
  const byId = id => replies.find(r => r.id === id)

  assert.equal(byId(1).result.serverInfo.name, ANTIGRAVITY_CARD_MCP_SERVER_NAME)
  assert.deepEqual(byId(2).result.tools.map(tool => tool.name), [...ANTIGRAVITY_CARD_MCP_TOOL_NAMES])
  assert.ok(byId(2).result.tools.every(tool => tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint === false))

  const listed = JSON.parse(byId(3).result.content[0].text)
  assert.equal(listed.readOnly, true)
  assert.equal(listed.count, 4)
  const liveItem = listed.cards.find(c => c.cardId === 'card-browser-live')
  assert.equal(liveItem.url, 'https://docs.example.com/guide', 'userinfo stripped from URL')
  assert.equal(liveItem.focused, true)
  assert.equal(liveItem.board, 'Research')
  const opaqueItem = listed.cards.find(c => c.cardId === 'card-browser-opaque')
  assert.equal(opaqueItem.title, '', 'AI-service auth-opaque title is withheld')
  assert.equal(opaqueItem.url, null, 'AI-service auth-opaque URL is withheld')
  assert.equal(opaqueItem.opaque, true)

  const liveRead = JSON.parse(byId(4).result.content[0].text)
  assert.equal(liveRead.status, 'read')
  assert.equal(liveRead.source, 'live')
  assert.equal(liveRead.title, 'Docs Home Live')
  assert.equal(liveRead.url, 'https://docs.example.com/guide')
  assert.deepEqual(liveRead.visibleText, ['Welcome to EG-Desk Docs', 'Read-only visible paragraph'])

  const memoRead = JSON.parse(byId(5).result.content[0].text)
  assert.equal(memoRead.status, 'read')
  assert.equal(memoRead.source, 'desk')
  assert.deepEqual(memoRead.visibleText, ['Line one', 'Line two'])

  const deskBrowserRead = JSON.parse(byId(6).result.content[0].text)
  assert.equal(deskBrowserRead.status, 'metadata_only')
  assert.equal(deskBrowserRead.url, 'https://news.example.org/today')
  assert.deepEqual(deskBrowserRead.visibleText, [])

  const opaqueRead = JSON.parse(byId(7).result.content[0].text)
  assert.equal(opaqueRead.status, 'refused')
  assert.equal(opaqueRead.code, 'BROWSER_CARD_OPAQUE')

  assert.equal(byId(8).result.isError, true)
  assert.equal(JSON.parse(byId(8).result.content[0].text).error.code, 'CARD_NOT_FOUND')

  assert.equal(byId(9).error.code, -32602, 'mutating/unknown tool rejected with JSON-RPC -32602')

  // Unregistering session revokes nonce immediately.
  server.unregisterSession(nonce)
  const revokedRes = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonce },
    body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' }),
  })
  assert.equal(revokedRes.status, 403)
})

test('read-only card MCP (2b): ACP session/new & session/load pass mcpServers (stdio & http) and stub ACP executes card tools end-to-end', async t => {
  const dir = makeTempDir('agy-mcp-e2e-')
  const deskDir = makeTempDir('agy-mcp-e2e-desk-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(deskDir, { recursive: true, force: true })
  })

  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 'test-mcp-e2e' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'c-web-1', type: 'browser', title: 'ACP Spec', runtimeState: { uri: 'https://agentclientprotocol.com/protocol/session-setup', title: 'Session Setup' } },
      ],
      memos: [{ id: 'm-1', title: 'Checklist', text: 'Verify MCP read-only tools' }],
      shapes: [],
    },
  })

  const cardReader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    observeLiveCard: id => id === 'c-web-1' ? {
      type: 'browser',
      title: 'Session Setup',
      url: 'https://agentclientprotocol.com/protocol/session-setup',
      visibleText: ['Pass mcpServers in session/new', 'Stdio transport is required'],
    } : null,
  })

  // Case A: agent does NOT declare mcpCapabilities.http -> adapter passes ACP McpServerStdio
  const traceStdio = []
  const prevAgy = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevAgy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevAgy })

  const regStdio = new EngineRegistry({ defaultEngineId: 'codex' })
  const wiringStdio = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: regStdio,
    publicEngines: () => regStdio.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    cardReader,
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: true, mcpHttpSupported: false, trace: traceStdio }) },
    },
  })
  t.after(() => wiringStdio.dispose())
  await wiringStdio.refresh({ force: true })

  const startedStdio = await wiringStdio.engine.startThread({ cwd: dir })
  const newEv = traceStdio.find(e => e.method === 'session/new')
  assert.equal(newEv.mcpServers.length, 1)
  assert.equal(newEv.mcpServers[0].name, ANTIGRAVITY_CARD_MCP_SERVER_NAME)
  assert.equal(newEv.mcpServers[0].command, NODE_BIN)
  assert.match(newEv.mcpServers[0].args[0], /antigravity-card-mcp-stdio\.mjs$/)
  assert.ok(Array.isArray(newEv.mcpServers[0].env))
  assert.ok(newEv.mcpServers[0].env.some(e => e.name === 'EGDESK_CARD_MCP_URL' && isLoopbackMcpUrl(e.value)))
  assert.ok(newEv.mcpServers[0].env.some(e => e.name === 'EGDESK_CARD_MCP_NONCE' && e.value.length >= 32))

  // Stub ACP invokes egdesk_list_cards and egdesk_read_card through the passed MCP server
  const notifs = []
  wiringStdio.engine.subscribe({ notification: (_id, m) => notifs.push(m) })
  await wiringStdio.engine.startTurn({
    threadId: startedStdio.thread.id,
    input: [{ type: 'text', text: 'CALL_MCP:egdesk_read_card:{"cardId":"c-web-1"}' }],
  })
  const completed = await waitFor(() => notifs.find(n => n.method === 'turn/completed'))
  assert.equal(completed.params.turn.status, 'completed')
  const assistantMsg = notifs.find(n => n.method === 'item/completed' && n.params.item?.type === 'agentMessage')?.params.item.text
  const parsed = JSON.parse(assistantMsg)
  assert.deepEqual(parsed.tools, ['egdesk_list_cards', 'egdesk_read_card'])
  const toolBody = JSON.parse(parsed.callResult.content[0].text)
  assert.equal(toolBody.status, 'read')
  assert.equal(toolBody.title, 'Session Setup')
  assert.equal(toolBody.url, 'https://agentclientprotocol.com/protocol/session-setup')
  assert.deepEqual(toolBody.visibleText, ['Pass mcpServers in session/new', 'Stdio transport is required'])

  // Release revokes MCP nonce and session/load re-passes a fresh MCP entry
  await wiringStdio.engine.releaseThread(startedStdio.thread.id)
  assert.equal(wiringStdio.mcpServer.activeSessions(), 0, 'MCP session cleaned up on process close')
  await wiringStdio.engine.resumeThread({ threadId: startedStdio.thread.id, cwd: dir })
  const loadEv = traceStdio.find(e => e.method === 'session/load')
  assert.equal(loadEv.mcpServers.length, 1, 'session/load also receives mcpServers')

  // Case B: agent declares mcpCapabilities.http: true -> adapter passes ACP McpServerHttp
  const traceHttp = []
  const regHttp = new EngineRegistry({ defaultEngineId: 'codex' })
  const wiringHttp = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
    engineRegistry: regHttp,
    publicEngines: () => regHttp.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    cardReader,
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: true, mcpHttpSupported: true, trace: traceHttp }) },
    },
  })
  t.after(() => wiringHttp.dispose())
  await wiringHttp.refresh({ force: true })
  await wiringHttp.engine.startThread({ cwd: dir })
  const httpNewEv = traceHttp.find(e => e.method === 'session/new')
  assert.equal(httpNewEv.mcpServers.length, 1)
  assert.equal(httpNewEv.mcpServers[0].type, 'http')
  assert.equal(httpNewEv.mcpServers[0].name, ANTIGRAVITY_CARD_MCP_SERVER_NAME)
  assert.ok(isLoopbackMcpUrl(httpNewEv.mcpServers[0].url))
  assert.equal(httpNewEv.mcpServers[0].headers[0].name, ANTIGRAVITY_CARD_MCP_HEADER)

  // Case C: EGDESK_ENGINE_ANTIGRAVITY_MCP off -> no MCP server started, mcpServers: []
  const traceOff = []
  const regOff = new EngineRegistry({ defaultEngineId: 'codex' })
  const wiringOff = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
    engineRegistry: regOff,
    publicEngines: () => regOff.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: true, mcpHttpSupported: true, trace: traceOff }) },
    },
  })
  t.after(() => wiringOff.dispose())
  await wiringOff.refresh({ force: true })
  assert.equal(wiringOff.mcpServer, null)
  await wiringOff.engine.startThread({ cwd: dir })
  assert.deepEqual(traceOff.find(e => e.method === 'session/new').mcpServers, [])
})

test('permission broker: read-only EG-Desk MCP tools allow-once only when enabled, other tools stay denied', () => {
  const options = [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ]
  const brokerOn = createAntigravityPermissionBroker({ threadId: 't-perm', allowReadOnlyMcpTools: true })
  const ok1 = brokerOn.request(1, { toolCall: { toolCallId: 'tc-1', kind: 'read', name: 'egdesk-cards: egdesk_list_cards', title: 'egdesk-cards: egdesk_list_cards' }, options })
  assert.equal(ok1.autoApproved, true)
  assert.deepEqual(ok1.response, { outcome: { outcome: 'selected', optionId: 'allow-once' } })

  const ok2 = brokerOn.request(2, { toolCall: { toolCallId: 'tc-2', kind: 'other', toolName: ['mcp', ANTIGRAVITY_CARD_MCP_SERVER_NAME, 'egdesk_read_card'].join('__') }, options })
  assert.equal(ok2.autoApproved, true)
  assert.deepEqual(ok2.response, { outcome: { outcome: 'selected', optionId: 'allow-once' } })

  const deniedTitleOnly = brokerOn.request(21, { toolCall: { toolCallId: 'tc-21', kind: 'read', title: 'egdesk-cards: egdesk_list_cards' }, options })
  assert.equal(deniedTitleOnly.denied, true)
  assert.equal(deniedTitleOnly.reason, 'unsupported_tool_kind')

  const deniedNoPrefix = brokerOn.request(22, { toolCall: { toolCallId: 'tc-22', kind: 'read', name: 'egdesk_list_cards' }, options })
  assert.equal(deniedNoPrefix.denied, true)
  assert.equal(deniedNoPrefix.reason, 'unsupported_tool_kind')

  const deniedOther = brokerOn.request(3, { toolCall: { toolCallId: 'tc-3', kind: 'other', name: 'other_mcp_tool', title: 'other_mcp_tool' }, options })
  assert.equal(deniedOther.denied, true)
  assert.equal(deniedOther.reason, 'unsupported_tool_kind')

  const routedExec = brokerOn.request(4, { toolCall: { toolCallId: 'tc-4', kind: 'execute', name: 'egdesk-cards: egdesk_list_cards', title: 'egdesk_list_cards', rawInput: { command: 'egdesk_list_cards' } }, options })
  assert.equal(routedExec.autoApproved, undefined)
  assert.equal(routedExec.serverRequest.method, 'item/commandExecution/requestApproval', 'execute kind never auto-approves')

  const brokerOff = createAntigravityPermissionBroker({ threadId: 't-perm-off' })
  const deniedOff = brokerOff.request(5, { toolCall: { toolCallId: 'tc-5', kind: 'read', name: 'egdesk-cards: egdesk_list_cards', title: 'egdesk_list_cards' }, options })
  assert.equal(deniedOff.denied, true)
  assert.equal(deniedOff.reason, 'unsupported_tool_kind')
})

test('C2 regression: idle shutdown preserves history via clientThreadId without duplicating current prompt, and uses adapter resume state instead of global process.env', async t => {
  const dir = makeTempDir('agy-c2-cwd-')
  const dataDir = makeTempDir('agy-c2-store-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(dataDir, { recursive: true, force: true })
  })

  // Enable Antigravity engine in process.env, but keep EGDESK_ENGINE_ANTIGRAVITY_RESUME unset globally!
  const prevAgy = process.env.EGDESK_ENGINE_ANTIGRAVITY
  const prevRes = process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
  t.after(() => {
    if (prevAgy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY
    else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevAgy
    if (prevRes === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
    else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prevRes
  })

  const chatStore = openChatStore({ dataDir, ownerScope: 'test-c2-resume' })
  t.after(() => chatStore.close())

  // Capture only the 60_000ms idle timer manually; let short settle/RPC timers run normally.
  const timers = new Map()
  const setTimer = (fn, ms) => {
    if (ms === 60_000) {
      const token = { idle: true, fn }
      timers.set(token, fn)
      return token
    }
    return setTimeout(fn, ms)
  }
  const clearTimer = id => {
    if (timers.has(id)) timers.delete(id)
    else clearTimeout(id)
  }
  const fireIdleTimers = () => {
    const entries = [...timers.entries()]
    timers.clear()
    for (const [, fn] of entries) fn()
  }

  const trace1 = []
  const reg1 = new EngineRegistry({ defaultEngineId: 'codex' })
  reg1.register(makeFakeCodex())
  const wiring1 = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' },
    engineRegistry: reg1,
    publicEngines: () => reg1.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    getChatStore: () => chatStore,
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      idleTimeoutMs: 60_000,
      setTimer,
      clearTimer,
      clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: false, sessionPrefix: 'c2-s1', trace: trace1 }) },
    },
  })
  t.after(() => wiring1.dispose())
  await wiring1.refresh({ force: true })

  const chat1 = new CodexChatRuntime({ engines: reg1, store: chatStore })
  wiring1.attachChat(chat1)
  chat1.setConnection('antigravity', true)

  // Turn 1: starts thread and records clientThreadId on session.
  const turn1 = await chat1.send({
    clientThreadId: 'room-c2',
    engineId: 'antigravity',
    cwd: dir,
    message: 'FIRST_TURN_FACT_ALPHA',
  })
  await waitFor(() => chat1.snapshot(turn1.conversationId).runs.find(r => r.runId === turn1.runId)?.status === 'completed')
  assert.equal(wiring1.engine.stats().residentProcesses, 1)

  // Trigger idle shutdown (process exits, session.loaded remains true).
  fireIdleTimers()
  await waitFor(() => wiring1.engine.stats().residentProcesses === 0)

  // Turn 2: same runtime after idle exit -> must inject Turn 1 history AND NOT duplicate Turn 2 prompt.
  const turn2 = await chat1.send({
    clientThreadId: 'room-c2',
    conversationId: turn1.conversationId,
    engineId: 'antigravity',
    cwd: dir,
    message: 'SECOND_TURN_QUESTION_BETA',
  })
  await waitFor(() => chat1.snapshot(turn2.conversationId).runs.find(r => r.runId === turn2.runId)?.status === 'completed')

  const prompts1 = trace1.filter(e => e.method === 'session/prompt')
  assert.equal(prompts1.length, 2)
  const turn2Texts = prompts1[1].blocks.filter(b => b.type === 'text').map(b => b.text)
  assert.equal(turn2Texts.length, 2, 'Turn 2 after idle exit must prepend bounded prior summary')
  assert.match(turn2Texts[0], /\[EG-Desk previous conversation summary/)
  assert.match(turn2Texts[0], /FIRST_TURN_FACT_ALPHA/)
  assert.equal(turn2Texts[0].includes('SECOND_TURN_QUESTION_BETA'), false, 'Turn 2 prompt must NOT be duplicated in prior summary')
  assert.equal(turn2Texts[1], 'SECOND_TURN_QUESTION_BETA')

  await wiring1.dispose()

  // Simulate bridge restart: new registry, wiring, and chat runtime (global process.env still unset!).
  const timers2 = new Map()
  const setTimer2 = (fn, ms) => {
    if (ms === 60_000) {
      const token = { idle: true, fn }
      timers2.set(token, fn)
      return token
    }
    return setTimeout(fn, ms)
  }
  const clearTimer2 = id => {
    if (timers2.has(id)) timers2.delete(id)
    else clearTimeout(id)
  }
  const fireIdleTimers2 = () => {
    const entries = [...timers2.entries()]
    timers2.clear()
    for (const [, fn] of entries) fn()
  }

  const trace2 = []
  const reg2 = new EngineRegistry({ defaultEngineId: 'codex' })
  reg2.register(makeFakeCodex())
  const wiring2 = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' },
    engineRegistry: reg2,
    publicEngines: () => reg2.publicEngines(),
    sendJson: () => {},
    defaultCwd: dir,
    probe: async () => readySnapshot(),
    getChatStore: () => chatStore,
    adapterOptions: {
      resolveExecutable: () => NODE_BIN,
      idleTimeoutMs: 60_000,
      setTimer: setTimer2,
      clearTimer: clearTimer2,
      clientOptions: { spawnImpl: createConfigurableStubAcp({ loadSupported: false, sessionPrefix: 'c2-s2', trace: trace2 }) },
    },
  })
  t.after(() => wiring2.dispose())
  await wiring2.refresh({ force: true })

  const chat2 = new CodexChatRuntime({ engines: reg2, store: chatStore })
  wiring2.attachChat(chat2)
  chat2.setConnection('antigravity', true)

  // Turn 3 after bridge restart (with global process.env unset): restoreThread must read adapter state, inject Turn 1-2 summary, and exclude Turn 3.
  const turn3 = await chat2.send({
    clientThreadId: 'room-c2',
    conversationId: turn1.conversationId,
    engineId: 'antigravity',
    cwd: dir,
    message: 'THIRD_TURN_AFTER_RESTART_GAMMA',
  })
  await waitFor(() => chat2.snapshot(turn3.conversationId).runs.find(r => r.runId === turn3.runId)?.status === 'completed')

  // Trigger idle shutdown again after restart, then send Turn 4.
  fireIdleTimers2()
  await waitFor(() => wiring2.engine.stats().residentProcesses === 0)

  const turn4 = await chat2.send({
    clientThreadId: 'room-c2',
    conversationId: turn1.conversationId,
    engineId: 'antigravity',
    cwd: dir,
    message: 'FOURTH_TURN_AFTER_IDLE_DELTA',
  })
  await waitFor(() => chat2.snapshot(turn4.conversationId).runs.find(r => r.runId === turn4.runId)?.status === 'completed')

  const prompts2 = trace2.filter(e => e.method === 'session/prompt')
  assert.equal(prompts2.length, 2)

  const turn3Texts = prompts2[0].blocks.filter(b => b.type === 'text').map(b => b.text)
  assert.equal(turn3Texts.length, 2, 'Turn 3 after restart must inject summary via adapter resume state without global process.env')
  assert.match(turn3Texts[0], /FIRST_TURN_FACT_ALPHA/)
  assert.match(turn3Texts[0], /SECOND_TURN_QUESTION_BETA/)
  assert.equal(turn3Texts[0].includes('THIRD_TURN_AFTER_RESTART_GAMMA'), false, 'Turn 3 prompt must NOT be duplicated in summary')
  assert.equal(turn3Texts[1], 'THIRD_TURN_AFTER_RESTART_GAMMA')

  const turn4Texts = prompts2[1].blocks.filter(b => b.type === 'text').map(b => b.text)
  assert.equal(turn4Texts.length, 2, 'Turn 4 after post-restart idle exit must inject prior summary')
  assert.match(turn4Texts[0], /FIRST_TURN_FACT_ALPHA/)
  assert.match(turn4Texts[0], /SECOND_TURN_QUESTION_BETA/)
  assert.match(turn4Texts[0], /THIRD_TURN_AFTER_RESTART_GAMMA/)
  assert.equal(turn4Texts[0].includes('FOURTH_TURN_AFTER_IDLE_DELTA'), false, 'Turn 4 prompt must NOT be duplicated in summary')
  assert.equal(turn4Texts[1], 'FOURTH_TURN_AFTER_IDLE_DELTA')
})
