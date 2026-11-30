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
  const ends = [], transports = [], codexCalls = [], codexReplies = [], events = [], timers = [], requests = []
  let account = 'Owner@Example.com'
  let count = 0
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested',
      auth: { status: 'signedIn', method: 'claudeai', account, label: 'Claude Max' } }),
    env, defaultCwd, residentLimit, onProcessEnd: info => ends.push(info), ...(forkEphemeral ? { forkEphemeral } : {}), resolveExecutable: () => '/fake/claude',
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
  return { ends, chat, claude, transports, codexCalls, codexReplies, events, timers, requests, send, runOf, drain, complete,
    setAccount: value => { account = value } }
}



// L131 (Main's real window 03:00): a one-time Claude conversation died after its first turn: the next turn said its process ended. Cause found: a resume of a live one-time
// session (the runtime had lost its loaded mark, e.g. after a connection blip) rebuilt the tool array, and flagsDiffer compares it by reference, so the live process was closed
// and there was no file to resume from. Internal turns (private fork, draft revise) were checked too: with a one-time parent they use a fresh one-time thread, never the parent.
const FLAGS = { EGDESK_CLAUDE_FORK_EPHEMERAL: 'on', EGDESK_CLAUDE_PRIVATE_FORK: 'on', EGDESK_CLAUDE_DRAFT_REVISE: 'on' }
function setEnv(t, flags) {
  for (const [k, v] of Object.entries(flags)) { const o = process.env[k]; process.env[k] = v; t.after(() => { if (o === undefined) delete process.env[k]; else process.env[k] = o }) }
}
const finishInternal = async h => {
  for (const x of h.transports.slice(1)) if (!x.closed) { x.message({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }); x.message({ type: 'result', subtype: 'success', is_error: false, session_id: x.options.sessionId }) }
}

for (const flags of [{}, { EGDESK_CLAUDE_PRIVATE_FORK: 'on' }, { EGDESK_CLAUDE_DRAFT_REVISE: 'on' }, FLAGS]) {
  for (const turns of [2, 3]) {
    test(`L131 runtime: one-time conversation keeps one process through ${turns} turns with an internal turn between (flags ${Object.keys(flags).join('+') || 'none'})`, async t => {
      setEnv(t, flags)
      const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
      const first = await h.send({ stateless: true })
      await h.complete(h.transports[0])
      for (let n = 2; n <= turns; n++) {
        const p = h.chat.internalText(h.runOf(first), 'internal note')
        for (let i = 0; i < 20; i++) await tick()
        await finishInternal(h)
        await p.catch(() => {}); await h.drain()
        assert.equal(h.transports[0].closed, false, 'one-time process stays after the internal turn')
        await h.send({ conversationId: first.conversationId, requestId: 'req-' + n, message: 'turn ' + n })
        await h.complete(h.transports[0])
      }
      assert.equal(h.transports[0].sent.length, turns)
      assert.equal(h.transports[0].closed, false)
      assert.ok(h.transports[0].options.noSessionPersistence === true && !h.transports[0].options.resume && !h.transports[0].options.forkSession)
      assert.ok(h.transports.slice(1).every(x => !x.options.resume && !x.options.forkSession), 'no internal turn resumed or forked the one-time parent')
    })
  }
}

for (const extra of [{}, { profileEnabled: true, systemPrompt: 'Be brief' }, { profileEnabled: false }]) {
  test(`L131 runtime: a one-time conversation whose loaded mark was lost keeps its process on the next turn ${JSON.stringify(extra)}`, async t => {
    const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
    const first = await h.send({ stateless: true, ...extra })
    await h.complete(h.transports[0])
    h.chat.loadedThreads.delete(first.conversationId)
    await h.send({ conversationId: first.conversationId, requestId: 'req-2', message: 'second', ...extra })
    assert.equal(h.transports.length, 1)
    assert.equal(h.transports[0].closed, false)
    assert.equal(h.transports[0].sent.length, 2)
    await h.complete(h.transports[0])
    assert.deepEqual(h.ends, [])
  })
}

test('L131 runtime: a model change still ends a one-time conversation (documented), and the end is recorded with kind and reason only', async t => {
  const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
  const first = await h.send({ stateless: true })
  await h.complete(h.transports[0])
  await assert.rejects(h.send({ conversationId: first.conversationId, requestId: 'req-2', message: 'second', model: 'claude-opus-4-1' }), e => e.code === 'THREAD_NOT_FOUND')
  assert.equal(h.ends.length, 1)
  assert.deepEqual(Object.keys(h.ends[0]).sort(), ['code', 'kind', 'reason', 'turnActive'])
  assert.equal(h.ends[0].kind, 'one_time'); assert.equal(h.ends[0].reason, 'turn_flags'); assert.equal(h.ends[0].turnActive, false)
})

test('L131 runtime: release of a one-time conversation and a CLI exit are recorded with their reason', async t => {
  const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
  const first = await h.send({ stateless: true })
  await h.complete(h.transports[0])
  await h.claude.releaseThread(first.conversationId)
  assert.deepEqual(h.ends.map(e => [e.kind, e.reason]), [['one_time', 'release']])
  const h2 = harness(t, { store: withStore(t), forkEphemeral: () => true })
  await h2.send({ stateless: true, clientThreadId: 'ui-x' })
  h2.transports[0].closed = true; h2.transports[0].options.onExit({ code: 1, signal: null, reason: 'exited' })
  assert.deepEqual(h2.ends.map(e => [e.kind, e.reason, e.code, e.turnActive]), [['one_time', 'cli_exit', 1, true]])
})

test('L131 runtime: an ordinary (saved) Claude conversation resumed with rebuilt instructions is restarted exactly as before', async t => {
  const h = harness(t, { store: withStore(t), forkEphemeral: () => true })
  const first = await h.send({ profileEnabled: true, systemPrompt: 'Be brief' })
  await h.complete(h.transports[0])
  await h.send({ conversationId: first.conversationId, requestId: 'req-2', message: 'second', profileEnabled: true, systemPrompt: 'Be brief' })
  assert.equal(h.transports[0].closed, true, 'the per-turn profile reload still restarts a saved conversation')
  assert.equal(h.transports.length, 2)
  assert.equal(h.transports[1].options.resume, first.conversationId)
  assert.deepEqual(h.ends.map(e => [e.kind, e.reason]), [['ordinary', 'release']])
})
