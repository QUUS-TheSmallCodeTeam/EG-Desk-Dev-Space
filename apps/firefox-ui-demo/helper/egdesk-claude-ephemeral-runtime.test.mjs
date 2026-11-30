import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { rm, writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createChatEngineAuth } from './codex-bridge-engine-auth.mjs'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { createContextHttpHandler } from './egdesk-context-http.mjs'
import { createPlanToolProvider } from './egdesk-plan-tool-provider.mjs'
import { ClaudeReaderClient } from './egdesk-claude-reader.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Real adapters, permission broker, MCP bridge, translator and durable store;
// only Claude's transport is fake. No CLI, login, OS input or model call.
const CWD = '/work/claude-original'
const OWNER = 'claude:claudeai:owner@example.com'
const sha256 = value => createHash('sha256').update(value).digest('hex')
const clone = value => JSON.parse(JSON.stringify(value))
const spec = name => ({ type: 'function', name, description: name,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false } })
const SPEC = spec('egdesk_list_context')
const tick = () => new Promise(resolve => setImmediate(resolve))

function withStore(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-runtime-claude-')
  const store = openChatStore({ dataDir, ownerScope: 'local-desktop-test' })
  t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }) })
  return store
}

function reopenableStore(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-runtime-reopen-')
  const stores = []
  const open = () => { const store = openChatStore({ dataDir, ownerScope: 'local-desktop-test' }); stores.push(store); return store }
  t.after(async () => { for (const store of stores) store.close(); await rm(dataDir, { recursive: true, force: true }) })
  return { store: open(), reopen: () => { for (const store of stores) store.close(); return open() } }
}

function trackClaudeStarts(h) {
  const calls = []
  for (const method of ['startThread', 'startTurn']) {
    const original = h.claude[method]
    h.claude[method] = async (...args) => { calls.push(method); return original(...args) }
  }
  return calls
}

function harness(t, { store = null, env = {}, defaultCwd = CWD, toolProviders = [], contexts = null, residentLimit = 2,
  transportFailure = null, respondResult = true, getOwnerKey = () => null, forkEphemeral = null } = {}) {
  const transports = [], codexCalls = [], codexReplies = [], events = [], timers = [], requests = []
  let account = 'Owner@Example.com'
  let count = 0
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested',
      auth: { status: 'signedIn', method: 'claudeai', account, label: 'Claude Max' } }),
    env, defaultCwd, residentLimit, ...(forkEphemeral ? { forkEphemeral } : {}), resolveExecutable: () => '/fake/claude',
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimer: timer => { timer.cleared = true },
    createTransport: options => {
      const transport = {
        options, sent: [], replies: [], closed: false,
        async start() { if (transportFailure) throw Object.assign(new Error('fake start failure'), { code: transportFailure }) },
        sendUserMessage(content) { this.sent.push(clone(content)) },
        respondControl(id, answer) { this.replies.push({ id, ...clone(answer) }); return respondResult },
        info: () => ({ init: { billsApiKey: false } }),
        async interrupt() {},
        async close() { if (!this.closed) { this.closed = true; options.onExit() } },
        message(message) { options.onMessage(message) },
        control(requestId, request) { return options.controlHandlers[request.subtype](request, { requestId }) },
      }
      transports.push(transport)
      return transport
    },
  })
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      codexCalls.push({ method, params })
      if (method === 'thread/start') return { thread: { id: `codex-${++count}` }, cwd: '/work/codex' }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++count}`, status: 'inProgress', items: [] } }
      throw new Error(`Unexpected Codex call: ${method}`)
    }, respond: (...args) => { codexReplies.push(args); return true },
  })
  const chat = new CodexChatRuntime({ engines: [codex, claude], store, requireStore: Boolean(store), getOwnerKey,
    contexts, toolProviders, emit: event => events.push(event), verifyFile: async () => null })
  const unsubscribe = claude.subscribe({
    notification: (_, message) => chat.handleNotification(message),
    serverRequest: (_, message) => { requests.push(message); chat.handleServerRequest(message) },
    connection: (id, state) => chat.setConnection(id, state.ready, state),
  })
  claude.syncStatus()
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  const complete = async (transport, extra = {}) => {
    transport.message({ type: 'result', subtype: 'success', is_error: false,
      session_id: transport.options.sessionId || transport.options.resume, ...extra })
    await drain()
  }
  t.after(async () => { unsubscribe(); await claude.dispose(); await drain() })
  const send = (extra = {}) => chat.send({ message: 'Test message', engineId: 'claude', clientThreadId: 'ui-claude', requestId: 'req-1', ...extra })
  const runOf = run => chat.runs.get(`${run.conversationId}/${run.runId}`)
  return { chat, claude, transports, codexCalls, codexReplies, events, timers, requests, send, runOf, drain, complete,
    setAccount: value => { account = value } }
}


// L93: Claude one-time (stateless) conversation through the runtime: two turns on the same process, binding/cwd/stateless record, then the ended-process text.
test('L93 runtime: a one-time Claude conversation sends two turns on one process, records binding, cwd and stateless', async t => {
  const store = withStore(t)
  const h = harness(t, { store, forkEphemeral: () => true })
  const first = await h.send({ stateless: true })
  assert.equal(h.transports.length, 1)
  const cid = first.conversationId
  assert.equal(h.transports[0].options.noSessionPersistence, true)
  assert.equal(h.chat.threadSessions.get(cid)?.stateless, true)
  assert.ok(h.chat.threadResumeCwds.get(cid), 'cwd recorded for the one-time thread')
  const bound = store.listEvents ? JSON.stringify(store.listEvents('ui-claude')) : ''
  assert.match(bound, /"stateless":true/)
  await h.complete(h.transports[0])
  const second = await h.send({ conversationId: cid, requestId: 'req-2', message: 'second' })
  assert.equal(second.conversationId, cid)
  assert.equal(h.transports.length, 1, 'the second turn continues the same process')
  assert.equal(h.transports[0].sent.length, 2)
  await h.complete(h.transports[0])
})

test('L93 runtime: after its process ended a one-time Claude conversation refuses with THREAD_NOT_FOUND (no new process)', async t => {
  const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
  const first = await h.send({ stateless: true })
  await h.complete(h.transports[0])
  await h.transports[0].close()
  await h.drain()
  await assert.rejects(h.send({ conversationId: first.conversationId, requestId: 'req-2' }), error => error.code === 'THREAD_NOT_FOUND' && error.definite === true)
  assert.equal(h.transports.length, 1)
})

// L108 (Main's real-window finding): the per-turn profile reload (profileEnabled true/false) detached the one-time thread (releaseThread closed its process), so the second turn
// found it ended. A loaded one-time Claude thread is never detached by that reload.
for (const profileEnabled of [true, false]) {
  test(`L108 runtime: a one-time Claude conversation keeps its process on a second turn that carries profileEnabled=${profileEnabled}`, async t => {
    const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
    const first = await h.send({ stateless: true, profileEnabled, systemPrompt: "Be brief" })
    await h.complete(h.transports[0])
    const second = await h.send({ conversationId: first.conversationId, requestId: 'req-2', message: 'second', profileEnabled, systemPrompt: "Be brief" })
    assert.equal(second.conversationId, first.conversationId)
    assert.equal(h.transports.length, 1, 'no new process')
    assert.equal(h.transports[0].closed, false)
    assert.equal(h.transports[0].sent.length, 2)
    await h.complete(h.transports[0])
    const third = await h.send({ conversationId: first.conversationId, requestId: 'req-3', message: 'third', profileEnabled, systemPrompt: "Be brief" })
    assert.equal(h.transports.length, 1)
    assert.equal(h.transports[0].sent.length, 3)
    await h.complete(h.transports[0])
  })
}
