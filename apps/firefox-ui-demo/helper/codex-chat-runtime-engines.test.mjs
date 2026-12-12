import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter, describeCodexEngine } from './codex-engine-adapter.mjs'
import { readCodexModelCatalog } from './codex-model-catalog.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { EngineRegistry, describeClaudeEngine } from './engine-registry.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const OWNER_KEY = 'email:owner@example.com'
const sha256 = text => createHash('sha256').update(text).digest('hex')

// Native-shaped answers for any engine: the internal reference is the Codex
// app-server vocabulary, which a non-Codex adapter must also return.
function nativeAnswers(prefix) {
  let threads = 0, turns = 0
  return (method, params) => {
    if (method === 'thread/start') return { thread: { id: `${prefix}-thread-${++threads}` }, cwd: '/work', model: `${prefix}-model` }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method === 'turn/start') return { turn: { id: `${prefix}-turn-${++turns}`, status: 'inProgress', items: [] } }
    if (method === 'turn/interrupt') return {}
    throw new Error(`Unexpected method: ${method}`)
  }
}

function codexEngine(calls, options = {}) {
  const answer = nativeAnswers('codex')
  return createCodexEngineAdapter({ request: async (method, params) => { calls.push(['codex', method, params]); return answer(method, params) }, respond: () => {}, ...options })
}

// A stand-in second engine (not the future Claude adapter): native-shaped
// results, no Codex escape hatch and no bounded-QA proof.
function claudeLikeEngine(calls, { ready = () => true } = {}) {
  const answer = nativeAnswers('claude')
  const call = (method, params) => { calls.push(['claude', method, params]); return Promise.resolve(answer(method, params)) }
  return {
    id: 'claude', describe: () => ({ id: 'claude', status: 'ready', version: '2.1.300', profiles: [{ id: 'claude-default', active: true }] }),
    refresh: async () => ({}), capabilities: () => new Set(['stream', 'resume', 'interrupt']), ownerKey: () => 'claude-account', isReady: () => ready(),
    startThread: params => call('thread/start', params), resumeThread: params => call('thread/resume', params),
    releaseThread: threadId => call('thread/unsubscribe', { threadId }), startTurn: params => call('turn/start', params),
    interruptTurn: (threadId, turnId) => call('turn/interrupt', { threadId, turnId }),
    respond: () => true, subscribe: () => () => {}, dispose: async () => {},
  }
}

test('runtime routes native conversation calls through injected engine adapters and keeps the Codex escape hatch', async () => {
  const calls = []
  const codex = codexEngine(calls)
  const chat = new CodexChatRuntime({ engines: [codex] })
  assert.equal(chat.request, codex.request)
  assert.equal(chat.engineOf('unknown-thread'), codex)
  chat.setConnection(true)
  const run = await chat.send({ message: 'Hello' })
  await chat.interrupt(run)
  assert.deepEqual(calls.map(call => call[1]), ['thread/start', 'turn/start', 'turn/interrupt'])
  assert.deepEqual(calls[2][2], { threadId: run.conversationId, turnId: run.runId })
})

test('runtime refuses missing, duplicate or invalid engine adapters before any work', () => {
  const claudeOnly = { ...codexEngine([]), id: 'claude' }
  delete claudeOnly.request
  assert.throws(() => new CodexChatRuntime({ engines: [claudeOnly] }), { code: 'INVALID_ENGINE_ADAPTER' })
  assert.throws(() => new CodexChatRuntime({ engines: [codexEngine([]), codexEngine([])] }), { code: 'INVALID_ENGINE_ADAPTER' })
  assert.throws(() => new CodexChatRuntime({ engines: [{ ...codexEngine([]), startTurn: undefined }] }), { code: 'INVALID_ENGINE_ADAPTER' })
})

test('Codex undefined response remains successful for approvals, answers and skipped questions', async () => {
  const calls = [], replies = []
  const chat = new CodexChatRuntime({ engines: [codexEngine(calls, { respond: (...args) => { replies.push(args) } })] })
  chat.setConnection(true)
  const run = await chat.send({ message: 'Ask me' })
  await chat.handleServerRequest({ id: 1, method: 'item/commandExecution/requestApproval', params: {
    threadId: run.conversationId, turnId: run.runId, itemId: 'bash', command: 'ls', availableDecisions: ['accept', 'decline'],
  } })
  const approval = chat.snapshot(run.conversationId).runs[0].pendingApprovals[0]
  assert.equal((await chat.replyApproval({ ...run, approvalId: approval.approvalId, decision: 'accept' })).accepted, true)
  for (const [index, action] of ['submit', 'skip'].entries()) {
    await chat.handleServerRequest({ id: 2 + index, method: 'item/tool/requestUserInput', params: {
      threadId: run.conversationId, turnId: run.runId, itemId: `question-${index}`, questions: [{ id: 'q0', header: 'Pick', question: 'Which?', options: [{ label: 'First', description: 'One' }] }],
    } })
    const input = chat.snapshot(run.conversationId).runs[0].pendingUserInputs.at(-1)
    const accepted = await chat.replyUserInput({ ...run, userInputId: input.userInputId, action, answers: [{ questionId: 'q0', optionIndex: 0 }] })
    assert.deepEqual([accepted.accepted, accepted.status], [true, 'replySent'])
  }
  assert.deepEqual(replies.map(reply => reply[0]), [1, 2, 3])
})

async function withStore(prefix, action) {
  const dataDir = createPrivateQaTempDirectory(prefix)
  let store = null
  try {
    store = openChatStore({ dataDir, ownerScope: 'local-desktop-test' })
    await action(store)
  } finally {
    try { store?.close() } catch {}
    await rm(dataDir, { recursive: true, force: true })
  }
}

test('a durable Codex turn records engine, version and account slot without changing event order or the owner hash', async () => {
  await withStore('egdesk-runtime-engine-', async store => {
    const calls = [], events = []
    const codex = codexEngine(calls, { describe: () => describeCodexEngine({ ready: true, version: '0.162.1', auth: { isLoggedIn: true } }) })
    const chat = new CodexChatRuntime({ engines: [codex], store, requireStore: true, getOwnerKey: () => OWNER_KEY, emit: event => events.push(event) })
    chat.setConnection(true)
    const accepted = await chat.send({ message: 'Record the engine', clientThreadId: 'ui-1', requestId: 'req-1' })
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: accepted.conversationId, turn: { id: accepted.runId, status: 'completed', items: [] } } })
    const history = chat.getLocalHistory({ clientThreadId: 'ui-1', limit: 500 })
    const bound = history.events.find(event => event.event === 'native.thread.bound')
    assert.deepEqual(bound.details.engine, { id: 'codex', version: '0.162.1', engineProfileId: 'codex-default' })
    assert.equal(bound.details.ownerHash, sha256(OWNER_KEY), 'Codex keeps its unprefixed owner key')
    assert.deepEqual(history.runs[0].engine, { id: 'codex', version: '0.162.1', engineProfileId: 'codex-default' })
    // Schema v2: the local chat itself is locked to the engine of its first send.
    assert.deepEqual([history.thread.engineId, history.thread.engineProfileId], ['codex', 'codex-default'])
    assert.deepEqual(history.runs[0].accountIdentity, { ownerHash: sha256(OWNER_KEY), status: 'verified' })
    assert.ok(events.length > 0 && events.every(event => event.provider === 'codex' && event.engineId === 'codex'))
    assert.deepEqual(history.events.map(event => event.event).filter(name => ['run.dispatching', 'native.thread.bound', 'run.started', 'run.configuration'].includes(name)),
      ['run.dispatching', 'native.thread.bound', 'run.started', 'run.configuration'])
    // An older binding without an engine record continues as Codex.
    const continued = await chat.send({ message: 'Continue', clientThreadId: 'ui-1', requestId: 'req-2', conversationId: accepted.conversationId, engineId: 'codex' })
    assert.equal(continued.accepted, true)
    assert.deepEqual(calls.map(call => call[1]), ['thread/start', 'turn/start', 'turn/start'])
  })
})

test('request fingerprints change only when an engine is named, so pre-engine requests replay as duplicates', async () => {
  await withStore('egdesk-runtime-fingerprint-', async store => {
    const chat = new CodexChatRuntime({ engines: [codexEngine([])], store, requireStore: true, getOwnerKey: () => OWNER_KEY })
    chat.setConnection(true)
    const body = { message: 'Hi', clientThreadId: 'ui-1', requestId: 'req-1' }
    await chat.send(body)
    // The exact fingerprint an EG-Desk build without engine selection recorded.
    assert.equal(store.getRequest({ clientThreadId: 'ui-1', requestId: 'req-1' }).fingerprint, sha256(JSON.stringify({ message: 'Hi', clientThreadId: 'ui-1', profileEnabled: false })))
    const restarted = new CodexChatRuntime({ engines: [codexEngine([])], store, requireStore: true, getOwnerKey: () => OWNER_KEY })
    restarted.setConnection(true)
    assert.equal((await restarted.send(body)).duplicate, true)
    await assert.rejects(restarted.send({ ...body, engineId: 'codex' }), error => error.code === 'REQUEST_CONFLICT')
  })
})

test('unknown engines are unavailable and a conversation bound to another engine is never continued here', async () => {
  const calls = []
  const chat = new CodexChatRuntime({ engines: [codexEngine(calls)] })
  chat.setConnection(true)
  for (const engineId of ['claude', 'gemini', 7, '']) {
    await assert.rejects(chat.send({ message: 'Hi', engineId }), error => error.code === 'ENGINE_UNAVAILABLE' && error.httpStatus === 503)
  }
  assert.deepEqual(calls, [])
  const bound = new CodexChatRuntime({
    engines: [codexEngine(calls)], getOwnerKey: () => OWNER_KEY,
    store: {
      getConversation: () => ({ clientThreadId: 'client-1', localConversationId: 'local-1', conversationId: 'native-1' }),
      getRequest: () => null,
      listEvents: () => ({ events: [{ event: 'native.thread.bound', details: { conversationId: 'native-1', ownerHash: sha256(OWNER_KEY), engine: { id: 'claude', version: '2.1.300', engineProfileId: 'claude-default' } } }], nextCursor: null, hasMore: false }),
    },
  })
  bound.setConnection(true)
  await assert.rejects(bound.send({ clientThreadId: 'client-1', conversationId: 'native-1', message: 'Continue', engineId: 'codex' }), error => error.code === 'ENGINE_MISMATCH' && error.httpStatus === 409)
  await assert.rejects(bound.send({ clientThreadId: 'client-1', conversationId: 'native-1', message: 'Continue' }), error => error.code === 'ENGINE_UNAVAILABLE')
  await assert.rejects(bound.resume({ clientThreadId: 'client-1', conversationId: 'native-1' }), error => error.code === 'ENGINE_UNAVAILABLE')
  assert.equal(bound.storeHealthy, true, 'an engine refusal is not a storage failure')
  assert.deepEqual(calls, [])
})

test('a listed but undecided engine is refused with its reason, and bounded QA needs an engine that can prove it', async () => {
  const registry = new EngineRegistry()
  const calls = []
  registry.register(codexEngine(calls))
  registry.describe(describeClaudeEngine())
  const chat = new CodexChatRuntime({ engines: registry })
  chat.setConnection(true)
  await assert.rejects(chat.send({ message: 'Hi', engineId: 'claude' }), error => error.code === 'ENGINE_UNAVAILABLE' && /being decided/.test(error.message))
  const both = new EngineRegistry()
  both.register(codexEngine(calls))
  both.register(claudeLikeEngine(calls))
  const mixed = new CodexChatRuntime({ engines: both })
  mixed.setConnection(true)
  mixed.setConnection('claude', true)
  await assert.rejects(mixed.send({ message: 'Read only', engineId: 'claude', executionPolicy: { mode: 'readOnlyQa' } }), error => error.code === 'QA_POLICY_UNAVAILABLE')
  assert.deepEqual(calls, [])
})

function twoEngines(override = {}) {
  const calls = [], events = [], legacy = [], lifecycle = []
  const registry = new EngineRegistry()
  registry.register(codexEngine(calls))
  registry.register(claudeLikeEngine(calls))
  const provider = { providerId: 'test-provider', disconnect: () => lifecycle.push('disconnect'), reset: () => lifecycle.push('reset'), cancelRun: run => lifecycle.push(['cancel', run.runId]) }
  const chat = new CodexChatRuntime({ engines: registry, toolProviders: [provider], emit: event => events.push(event), emitLegacy: event => legacy.push(event), ...override })
  chat.setConnection(true)
  chat.setConnection('claude', true)
  const runOf = reply => chat.snapshot().runs.find(run => run.runId === reply.runId)
  return { chat, calls, events, legacy, lifecycle, runOf }
}

test('losing the Codex process fails only Codex runs; the other engine keeps running and accepting turns', async () => {
  const { chat, calls, events, lifecycle, runOf } = twoEngines()
  const codexRun = await chat.send({ message: 'Codex work' })
  const claudeRun = await chat.send({ message: 'Other engine work', engineId: 'claude' })
  assert.deepEqual(calls.map(call => `${call[0]}:${call[1]}`), ['codex:thread/start', 'codex:turn/start', 'claude:thread/start', 'claude:turn/start'])
  assert.deepEqual(runOf(claudeRun).engine, { id: 'claude', version: '2.1.300', engineProfileId: 'claude-default' })
  assert.ok(events.filter(event => event.runId === claudeRun.runId).every(event => event.engineId === 'claude' && event.provider === 'codex'))
  const epoch = chat.epochOf('claude')
  chat.setConnection(false, { processLost: true })
  assert.equal(chat.connection, 'offline')
  assert.equal(chat.connectionOf('claude'), 'ready')
  assert.equal(chat.epochOf('claude'), epoch)
  assert.equal(runOf(codexRun).status, 'failed')
  assert.equal(runOf(codexRun).error.code, 'RUNTIME_LOST')
  assert.equal(runOf(claudeRun).status, 'inProgress')
  assert.equal(runOf(claudeRun).error, null)
  assert.equal(events.some(event => event.event === 'run.unavailable' && event.runId === claudeRun.runId), false)
  assert.deepEqual(lifecycle, ['disconnect'])
  // The other engine's notifications still apply and its conversations continue.
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: claudeRun.conversationId, turn: { id: claudeRun.runId, status: 'completed', items: [] } } })
  assert.equal(runOf(claudeRun).status, 'completed')
  const continued = await chat.send({ message: 'Continue there', conversationId: claudeRun.conversationId })
  assert.equal(runOf(continued).engine.id, 'claude')
  await chat.interrupt(continued)
  assert.deepEqual(calls.slice(4).map(call => `${call[0]}:${call[1]}`), ['claude:turn/start', 'claude:turn/interrupt'])
  await assert.rejects(chat.send({ message: 'Codex is down' }), error => error.code === 'BRIDGE_OFFLINE')
  await assert.rejects(chat.send({ message: 'Wrong engine', conversationId: claudeRun.conversationId, engineId: 'codex' }), error => error.code === 'ENGINE_MISMATCH')
})

// AGENT-08: a stand-in profile store whose Agents saved an engine (or none).
function agentProfiles(engines) {
  return {
    runProfile(id) {
      if (!Object.hasOwn(engines, id)) throw Object.assign(new Error('missing'), { code: 'PROFILE_NOT_FOUND', httpStatus: 404 })
      const engine = engines[id]
      return { binding: { profileId: id, revision: 1, hash: `hash-${id}` }, developerInstructions: `${id} instructions`, toolCeiling: null,
        model: typeof engine === 'object' ? engine : engine ? { engine, modelId: `${engine}-agent-model`, effort: null } : null }
    },
  }
}

test('a new room runs on the engine its Agent saved; a bound room, an explicit engine and an Agent without one keep their engine', async () => {
  const { chat, calls, runOf } = twoEngines({ profiles: agentProfiles({ 'agent-claude': 'claude', 'agent-codex': 'codex', 'agent-plain': null,
    'agent-claude-default': { engine: 'claude', modelId: null, effort: null } }) })
  const claudeRoom = await chat.send({ message: 'New room', profileId: 'agent-claude' })
  assert.equal(runOf(claudeRoom).engine.id, 'claude')
  assert.equal(calls.find(call => call[1] === 'turn/start')[0], 'claude')
  assert.equal(calls.find(call => call[1] === 'turn/start')[2].model, 'claude-agent-model', 'the Agent model applies on its own engine')
  const engineOnly = await chat.send({ message: 'Engine only', profileId: 'agent-claude-default' })
  assert.equal(runOf(engineOnly).engine.id, 'claude')
  assert.equal(calls.filter(call => call[1] === 'turn/start').at(-1)[2].model, undefined, 'an engine-only Agent keeps that engine default model')
  assert.equal(runOf(await chat.send({ message: 'Plain', profileId: 'agent-plain' })).engine.id, 'codex', 'no saved engine keeps the default')
  assert.equal(runOf(await chat.send({ message: 'Named', profileId: 'agent-claude', engineId: 'codex' })).engine.id, 'codex', 'an engine named in the send wins')
  assert.equal(chat.requestEngine({ profileId: 'agent-claude', profileEnabled: false }), 'codex', 'profiles turned off name no engine')
  assert.equal(chat.requestEngine({ profileId: 'missing' }), 'codex', 'an unreadable profile names no engine here')
  await assert.rejects(chat.send({ message: 'Missing', profileId: 'missing' }), error => error.code === 'PROFILE_NOT_FOUND')
  // A room already on Codex is never moved by switching to a Claude Agent.
  const codexRoom = await chat.send({ message: 'Codex room', profileId: 'agent-codex' })
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: codexRoom.conversationId, turn: { id: codexRoom.runId, status: 'completed', items: [] } } })
  const kept = await chat.send({ message: 'Switch Agent', conversationId: codexRoom.conversationId, profileId: 'agent-claude' })
  assert.equal(runOf(kept).engine.id, 'codex')
  assert.equal(calls.filter(call => call[1] === 'turn/start').at(-1)[2].model, undefined, 'the Claude Agent model is not sent to Codex')
  // An Agent saved for an engine that is not connected is refused, never run on Codex instead.
  const codexOnly = new CodexChatRuntime({ engines: [codexEngine([])], profiles: agentProfiles({ 'agent-claude': 'claude' }) })
  codexOnly.setConnection(true)
  await assert.rejects(codexOnly.send({ message: 'Hi', profileId: 'agent-claude' }), error => error.code === 'ENGINE_UNAVAILABLE' && error.httpStatus === 503)
})

test('a lost non-Codex engine and a Codex account reset each leave the other engine untouched', async () => {
  const { chat, legacy, lifecycle, runOf } = twoEngines()
  const codexRun = await chat.send({ message: 'Codex work' })
  const claudeRun = await chat.send({ message: 'Other engine work', engineId: 'claude' })
  const codexEpoch = chat.epoch
  chat.setConnection('claude', false)
  assert.equal(chat.connectionOf('claude'), 'offline')
  assert.equal(chat.connection, 'ready')
  assert.equal(chat.epoch, codexEpoch, 'the Codex epoch alias is untouched')
  assert.equal(runOf(claudeRun).status, 'unknown')
  assert.equal(runOf(claudeRun).error.code, 'CONNECTION_LOST')
  assert.equal(runOf(codexRun).status, 'inProgress')
  assert.deepEqual(legacy.filter(event => event.type === 'assistant-error').map(event => event.conversationId), [claudeRun.conversationId])
  assert.deepEqual(lifecycle, [['cancel', claudeRun.runId]], 'shared tool providers are not disconnected for another engine')
  await assert.rejects(chat.send({ message: 'Offline engine', engineId: 'claude' }), error => error.code === 'ENGINE_UNAVAILABLE' && error.httpStatus === 503)
  const streamId = chat.streamId
  chat.reset()
  assert.notEqual(chat.streamId, streamId)
  assert.deepEqual(chat.snapshot().runs.map(run => run.runId), [claudeRun.runId], 'a Codex account change keeps the other engine history')
  assert.ok(lifecycle.includes('reset'))
  chat.reset('claude')
  assert.deepEqual(chat.snapshot().runs, [])
  // A reset engine's request IDs are forgotten; the other engine's are kept until its own reset.
  assert.equal(chat.requests.size, 0)
})

test('Codex-only process configuration and ordinary instructions never apply to another engine conversation', async () => {
  const { chat, calls, runOf } = twoEngines({ expectedProcessConfiguration: { model: 'codex-configured-model', effort: null } })
  const first = await chat.send({ message: 'Other engine work', engineId: 'claude' })
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: first.conversationId, turn: { id: first.runId, status: 'completed', items: [] } } })
  const next = await chat.send({ message: 'Without a profile', conversationId: first.conversationId, profileEnabled: false })
  assert.equal(runOf(next).engine.id, 'claude')
  assert.equal(calls.some(call => call[0] === 'codex'), false, 'no Codex config/read or process check for another engine')
  assert.deepEqual(calls.map(call => call[1]), ['thread/start', 'turn/start', 'thread/unsubscribe', 'thread/resume', 'turn/start'])
  assert.equal(calls[3][2].developerInstructions, '')
  // The same Codex process check still guards Codex threads.
  await assert.rejects(chat.send({ message: 'Codex work' }), error => error.code === 'NATIVE_CONFIGURATION_MISMATCH')
})

test('Context authority uses the selected engine account and epoch, never caller identity or Codex fallback', () => {
  const { chat } = twoEngines({ getOwnerKey: () => OWNER_KEY })
  const scope = chat.contextAuthority({ engineId: 'claude', engineProfileId: 'claude-default', clientThreadId: 'local-claude', ownerKey: OWNER_KEY, epoch: 999 })
  assert.deepEqual(scope, { engineId: 'claude', engineProfileId: 'claude-default', clientThreadId: 'local-claude', ownerKey: 'claude-account', epoch: 0 })
  assert.equal(Object.isFrozen(scope), true)
  assert.throws(() => chat.contextAuthority({ engineId: 'claude', engineProfileId: 'codex-default' }), { code: 'ENGINE_PROFILE_MISMATCH' })
  chat.setConnection(false)
  assert.equal(chat.contextAuthority({ engineId: 'claude' }).epoch, scope.epoch)
  chat.reset()
  assert.equal(chat.contextAuthority({ engineId: 'claude' }).ownerKey, scope.ownerKey)
  chat.setConnection('claude', false)
  assert.equal(chat.contextAuthority({ engineId: 'claude' }).epoch, scope.epoch + 1)
})

test('engine-aware Context lifecycle is scoped while other provider lifecycle keeps the Codex contract', () => {
  const lifecycle = []
  const contexts = { getAuthority: () => {}, reset: scope => lifecycle.push(['reset', scope]), disconnect: scope => lifecycle.push(['disconnect', scope]) }
  const { chat, lifecycle: ordinary } = twoEngines({ contexts })
  chat.setConnection(false, { processLost: true })
  chat.reset()
  chat.setConnection('claude', false)
  chat.reset('claude')
  assert.deepEqual(lifecycle, [
    ['disconnect', { engineId: 'codex', processLost: true }], ['reset', { engineId: 'codex' }],
    ['disconnect', { engineId: 'claude', processLost: false }], ['reset', { engineId: 'claude' }],
  ])
  assert.deepEqual(ordinary, ['disconnect', 'reset'])
})

// model/list rows as codex-model-catalog.mjs publishes them (engines[].models).
const LISTED_MODELS = [
  { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', isDefault: true, supportedEfforts: ['low', 'medium', 'high', 'ultra'], defaultEffort: 'low' },
  { id: 'gpt-6-luna', displayName: 'GPT-6-Luna', isDefault: false, supportedEfforts: ['low', 'medium', 'max'], defaultEffort: 'medium' },
  { id: 'codex-model', displayName: 'Thread model', isDefault: false, supportedEfforts: ['low'], defaultEffort: 'low' },
]

test('a turn may name only a listed model and an effort that model lists; without a list it passes as before', async () => {
  const calls = []
  let listed = LISTED_MODELS
  const chat = new CodexChatRuntime({ engines: [codexEngine(calls, { getModels: () => listed })] })
  chat.setConnection(true)
  const refused = code => error => error.code === code && error.httpStatus === 400
  await assert.rejects(chat.send({ message: 'Hi', model: 'gpt-reserve' }), refused('MODEL_UNAVAILABLE'))
  await assert.rejects(chat.send({ message: 'Hi', model: 'gpt-6-luna', effort: 'ultra' }), refused('EFFORT_UNSUPPORTED'))
  await assert.rejects(chat.send({ message: 'Hi', effort: 'xhigh' }), refused('EFFORT_UNSUPPORTED'), 'no listed model supports it')
  assert.deepEqual(calls, [], 'refused before any native call')
  // Unchosen settings are not checked against the list (the process default runs).
  const plain = await chat.send({ message: 'Hi', requestId: 'plain-1' })
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: plain.conversationId, turn: { id: plain.runId, status: 'completed', items: [] } } })
  const chosen = await chat.send({ message: 'Again', conversationId: plain.conversationId, model: 'gpt-6-luna', effort: 'max', requestId: 'chosen-1' })
  assert.equal(chosen.accepted, true)
  const turn = calls.filter(call => call[1] === 'turn/start').at(-1)[2]
  assert.deepEqual([turn.model, turn.effort], ['gpt-6-luna', 'max'])
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: plain.conversationId, turn: { id: chosen.runId, status: 'completed', items: [] } } })
  // Effort alone on a conversation: checked against that conversation's model (codex-model lists only low).
  await assert.rejects(chat.send({ message: 'More', conversationId: plain.conversationId, effort: 'max' }), refused('EFFORT_UNSUPPORTED'))
  const low = await chat.send({ message: 'More', conversationId: plain.conversationId, effort: 'low', requestId: 'low-1' })
  assert.equal(low.accepted, true)
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: plain.conversationId, turn: { id: low.runId, status: 'completed', items: [] } } })
  // A replayed request keeps its first answer even after the list changed.
  listed = [LISTED_MODELS[0]]
  const replay = await chat.send({ message: 'Again', conversationId: plain.conversationId, model: 'gpt-6-luna', effort: 'max', requestId: 'chosen-1' })
  assert.equal(replay.runId, chosen.runId)
  await assert.rejects(chat.send({ message: 'New', conversationId: plain.conversationId, model: 'gpt-6-luna', requestId: 'chosen-2' }), refused('MODEL_UNAVAILABLE'))
  // Unknown list (offline catalog, failed read): every per-turn choice passes as before.
  listed = null
  const free = await chat.send({ message: 'Free', conversationId: plain.conversationId, model: 'gpt-reserve', effort: 'whatever', requestId: 'free-1' })
  assert.equal(free.accepted, true)
  // Invalid values are still refused first by the existing checks.
  listed = LISTED_MODELS
  await assert.rejects(chat.send({ message: 'Bad', model: '' }), error => error.code === 'INVALID_MODEL')
  await assert.rejects(chat.send({ message: 'Bad', effort: ' ' }), error => error.code === 'INVALID_EFFORT')
})

test('effort alone on a new conversation is checked against the launch-configured model, and a refused request saves nothing', async () => {
  await withStore('egdesk-runtime-models-', async store => {
    const calls = []
    const chat = new CodexChatRuntime({
      engines: [codexEngine(calls, { getModels: () => LISTED_MODELS })], store, requireStore: true, getOwnerKey: () => OWNER_KEY,
      expectedProcessConfiguration: { model: 'gpt-6-luna', effort: null },
    })
    chat.setConnection(true)
    await assert.rejects(chat.send({ message: 'Hi', clientThreadId: 'ui-1', requestId: 'req-1', effort: 'ultra' }), error => error.code === 'EFFORT_UNSUPPORTED' && error.httpStatus === 400)
    assert.equal(store.getConversation('ui-1'), null, 'nothing was saved for a refused choice')
    assert.deepEqual(calls, [])
    const accepted = await chat.send({ message: 'Hi', clientThreadId: 'ui-1', requestId: 'req-2', effort: 'max' })
    assert.equal(accepted.accepted, true)
    assert.equal(calls.find(call => call[1] === 'turn/start')[2].effort, 'max')
  })
})

test('a turn error names its own engine as origin, and a non-Codex child is never read through the Codex escape hatch', async () => {
  const { chat, calls, runOf } = twoEngines()
  const codexRun = await chat.send({ message: 'Codex work' })
  const claudeRun = await chat.send({ message: 'Other engine work', engineId: 'claude' })
  await chat.handleNotification({ method: 'error', params: { threadId: claudeRun.conversationId, turnId: claudeRun.runId, error: { message: 'engine hiccup' }, willRetry: true } })
  assert.equal(runOf(claudeRun).error.origin, 'claude')
  await chat.handleNotification({ method: 'turn/completed', params: { threadId: codexRun.conversationId, turn: { id: codexRun.runId, status: 'failed', items: [], error: { message: 'codex failed' } } } })
  assert.equal(runOf(codexRun).error.origin, 'codex')
  await chat.handleNotification({ method: 'item/completed', params: { threadId: claudeRun.conversationId, turnId: claudeRun.runId, item: {
    id: 'spawn-1', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['claude-child'], agentsStates: {} } } })
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(runOf(claudeRun).subAgents.map(row => row.threadId), ['claude-child'])
  assert.equal(calls.some(call => call[1] === 'thread/read'), false)
})

// SUB-11: a chat records the Engine Profile of its first send and never
// silently continues on another (registry rule; HUM-ENGINE-001 inferred
// default: a running Run never moves, the person switches explicitly).
test('a chat bound to one Claude Engine Profile is never continued on another active profile', async () => {
  await withStore('egdesk-runtime-engine-profile-', async store => {
    const calls = []
    let active = 'claude-abcdef01'
    const claude = {
      ...claudeLikeEngine(calls),
      describe: () => ({ id: 'claude', status: 'ready', version: '2.1.300', profiles: [
        { id: 'claude-default', active: active === 'claude-default' }, { id: 'claude-abcdef01', active: active === 'claude-abcdef01' }] }),
      ownerKey: () => (active === 'claude-default' ? 'claude:claudeai:owner@example.com' : 'claude:claudeai:owner@example.com@claude-abcdef01'),
    }
    const chat = new CodexChatRuntime({ engines: [codexEngine(calls), claude], store, requireStore: true, getOwnerKey: () => OWNER_KEY })
    chat.setConnection(true); chat.setConnection('claude', true)
    const first = await chat.send({ message: 'Company account', clientThreadId: 'room-1', requestId: 'r1', engineId: 'claude' })
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: first.conversationId, turn: { id: first.runId, status: 'completed', items: [] } } })
    const history = chat.getLocalHistory({ clientThreadId: 'room-1', limit: 500 })
    assert.deepEqual([history.thread.engineId, history.thread.engineProfileId], ['claude', 'claude-abcdef01'])
    assert.equal(history.runs[0].engine.engineProfileId, 'claude-abcdef01')
    active = 'claude-default'
    const sent = calls.length
    await assert.rejects(chat.send({ message: 'Continue', clientThreadId: 'room-1', requestId: 'r2', conversationId: first.conversationId, engineId: 'claude' }),
      error => ['NATIVE_ACCOUNT_MISMATCH', 'ENGINE_PROFILE_MISMATCH', 'ACCOUNT_CHANGED'].includes(error.code))
    assert.equal(calls.slice(sent).some(call => call[1] === 'turn/start'), false, 'nothing ran on the other profile')
    assert.throws(() => chat.contextAuthority({ engineId: 'claude', clientThreadId: 'room-1' }), error => ['NATIVE_ACCOUNT_MISMATCH', 'ENGINE_PROFILE_MISMATCH'].includes(error.code))
    active = 'claude-abcdef01'
    const back = await chat.send({ message: 'Continue', clientThreadId: 'room-1', requestId: 'r3', conversationId: first.conversationId, engineId: 'claude' })
    assert.equal(back.accepted, true)
  })
})

const ASTRA = 'gpt-6.3-astra'
const PERSISTENT = { model: ASTRA, effort: 'persistent' }

// Stdio-shaped RPC only: no CLI, account, network, inference or fallback provider.
async function persistentFixture({ store, engineStall, contexts, profiles } = {}) {
  const state = { owner: OWNER_KEY, version: '0.177.3', authMode: 'chatgpt', nativeEffort: 'low' }
  const calls = [], of = method => calls.filter(([op]) => op === method).map(([, p]) => p)
  let chat, thread = 0, turn = 0
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)])
    switch (method) {
      case 'model/list':
        assert.deepEqual(params, { cursor: null, includeHidden: false, limit: 50 })
        return { data: [ASTRA, 'other'].map(model => ({ model, id: model, defaultReasoningEffort: 'low', hidden: false,
          supportedReasoningEfforts: (model === ASTRA ? ['low', 'high', 'persistent'] : ['low']).map(reasoningEffort => ({ reasoningEffort })) })), nextCursor: null }
      case 'thread/start':
        assert.deepEqual(params, { config: { features: { default_mode_request_user_input: true } }, ...(params.model ? { model: params.model } : {}), ...(state.ephemeral ? { ephemeral: true } : {}) })
        assert.equal(JSON.stringify(params).includes('persistent'), false)
        state.afterStart?.()
        return { thread: { id: `thread-${++thread}` }, model: params.model || ASTRA, reasoningEffort: state.nativeEffort }
      case 'thread/resume':
        assert.equal(Object.hasOwn(params, 'effort'), false)
        await state.beforeResumeReply?.(params.threadId)
        return { thread: { id: params.threadId, turns: [] }, ...state.resumed }
      case 'thread/fork':
        if (params.ephemeral !== true) {
          assert.equal(JSON.stringify(params).includes('persistent'), false)
          return { thread: { id: 'branch', forkedFromId: params.threadId } }
        }
        assert.deepEqual(params, { threadId: 'thread-1', excludeTurns: true, ephemeral: true })
        return { thread: { id: 'private' } }
      case 'thread/unsubscribe': return { status: 'unsubscribed' }
      case 'turn/interrupt': return {}
      case 'turn/start': {
        const id = state.turnId || `turn-${++turn}`
        state.beforeReply?.(params)
        for (const key of Object.keys(params)) assert.ok(['threadId', 'input', 'clientUserMessageId', 'model', 'effort'].includes(key), key)
        if (params.threadId === 'private') setImmediate(() => {
          chat.internalTurns.feed({ method: 'item/completed', params: { threadId: 'private', item: { type: 'agentMessage', phase: 'final_answer', text: 'private summary' } } })
          chat.internalTurns.feed({ method: 'turn/completed', params: { threadId: 'private', turn: { id, status: 'completed' } } })
        })
        return { turn: { id, status: 'inProgress', items: [] }, ...state.reported }
      }
      default: assert.fail(`Unexpected RPC: ${method}`)
    }
  }
  state.listed = await readCodexModelCatalog(request)
  const getOwnerKey = () => state.owner
  const engine = createCodexEngineAdapter({ request, respond() {}, getOwnerKey, getModels: () => state.listed,
    describe: () => describeCodexEngine({ ready: true, version: state.version, auth: { isLoggedIn: true, authMode: state.authMode }, models: state.listed }) })
  chat = new CodexChatRuntime({ engines: [engine, claudeLikeEngine([])], getOwnerKey, store, engineStall, contexts, profiles })
  chat.setConnection(true); chat.setConnection('claude', true)
  const finish = run => chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } })
  return { chat, state, calls, of, finish }
}

test('persistent: exact model and effort on one turn only, no stall replay, normal interrupt and ordinary reset per thread', async () => {
  await withStore('egdesk-runtime-ordinary-', async store => {
    const { chat, state, of, finish } = await persistentFixture({ store, engineStall: { firstEventMs: 2 } })
    const body = { message: 'go', requestId: 'once', clientThreadId: 'room', ...PERSISTENT }
    const first = await chat.send(body)
    assert.deepEqual(of('turn/start'), [{ threadId: first.conversationId, input: [{ type: 'text', text: 'go', text_elements: [] }], clientUserMessageId: 'once', ...PERSISTENT }])
    assert.equal((await chat.send(body)).runId, first.runId)
    await assert.rejects(chat.send({ ...body, effort: 'low' }), { code: 'REQUEST_CONFLICT' })
    assert.deepEqual(of('turn/interrupt'), [])
    await chat.interrupt(first)
    assert.deepEqual(of('turn/interrupt'), [{ threadId: first.conversationId, turnId: first.runId }])
    await finish(first)
    chat.engineStall = null
    const other = await chat.send({ message: 'other room', requestId: 'elsewhere', clientThreadId: 'other' })
    assert.equal(of('turn/start').at(-1).effort, undefined)
    await finish(other)
    const route = { conversationId: first.conversationId, clientThreadId: 'room' }
    const listed = state.listed; state.listed = null
    await assert.rejects(chat.send({ ...route, requestId: 'unknown', message: 'unknown' }), { code: 'EFFORT_UNSUPPORTED' })
    assert.equal(of('turn/start').length, 2)
    state.listed = listed
    const next = await chat.send({ ...route, requestId: 'ordinary', message: 'ordinary' })
    assert.deepEqual(of('turn/start').slice(2).map(p => [p.threadId, p.model, p.effort]), [[first.conversationId, ASTRA, 'low']])
    await finish(next)
    await finish(await chat.send({ ...route, ...PERSISTENT, requestId: 'again', message: 'again' }))
    await chat.send({ ...route, requestId: 'manual', message: 'manual', model: ASTRA, effort: 'high' })
    assert.equal(of('turn/start').at(-1).effort, 'high')
  })
})

test('persistent: a reader, a private summary and a heartbeat override never inherit the parent effort', async () => {
  await withStore('egdesk-reset-', async store => {
    const readers = []
    const contexts = { prepare: async (body, authority, configuration) => { readers.push(body.effort, configuration.effort); return null },
      specs: () => [], requireThread: async () => {}, cancelRun() {}, bindRun: async (run, prepared, configuration) => readers.push(configuration.effort) }
    const { chat, of } = await persistentFixture({ store, contexts })
    const sent = await chat.send({ message: 'go', requestId: 'once', clientThreadId: 'ui', ...PERSISTENT })
    const run = chat.runFor(sent)
    assert.equal(run.parentTurnConfiguration.effort, 'persistent')
    assert.deepEqual(readers, ['low', 'low', 'low'])
    assert.equal(await chat.internalText(run, 'summarize', { timeoutMs: 500 }), 'private summary')
    assert.equal(await chat.internalText(run, 'heartbeat', { effort: 'persistent', timeoutMs: 500 }), 'private summary')
    assert.deepEqual(of('turn/start').map(p => [p.threadId, p.model, p.effort]), [['thread-1', ASTRA, 'persistent'], ['private', ASTRA, 'low'], ['private', ASTRA, 'low']])
  })
})

test('persistent: no implicit source, alternate engine, Board distribution, unknown catalog, unsupported model, old binary or API key', async () => {
  const profiles = { runProfile: profileId => ({ binding: { profileId, revision: 1, hash: 'agent' }, developerInstructions: 'test', model: { engine: 'codex', modelId: ASTRA, effort: 'persistent' } }) }
  const { chat, state, of } = await persistentFixture({ profiles })
  const body = { message: 'go', ...PERSISTENT }
  const refused = { code: 'EFFORT_UNSUPPORTED' }
  await assert.rejects(chat.send({ message: 'go', profileId: 'agent' }), refused)
  await assert.rejects(chat.send({ message: 'go', effort: 'persistent' }), refused)
  await assert.rejects(chat.send({ ...body, engineId: 'claude' }), refused)
  await assert.rejects(chat.send({ ...body, model: 'unknown' }), { code: 'MODEL_UNAVAILABLE' })
  await assert.rejects(chat.send({ ...body, model: 'other' }), refused)
  await assert.rejects(chat.sendBoard(body), refused)
  await assert.rejects(chat.send(body, { newRoomProfile: 'codex-default' }), refused)
  for (const version of [null, '0.169.0', '0.176.0', '0.177.3-beta']) {
    state.version = version; await assert.rejects(chat.send(body), refused)
  }
  state.version = '0.177.3'; state.authMode = 'apiKey'
  await assert.rejects(chat.send(body), refused)
  state.authMode = 'chatgpt'
  state.listed = [{ id: 'other', supportedEfforts: ['low', 'persistent'], defaultEffort: 'low' }]
  await assert.rejects(chat.send({ ...body, model: 'other' }), refused)
  state.listed = [{ id: ASTRA, supportedEfforts: ['mystery', 'persistent'], defaultEffort: 'mystery' }]
  await assert.rejects(chat.send(body), refused)
  state.listed = null
  await assert.rejects(chat.send(body), refused)
  assert.deepEqual(of('thread/start'), [])
  assert.deepEqual(of('turn/start'), [])
})

test('persistent: recheck at dispatch, no silent fallback if capability or login changed, interrupt a contradictory native acknowledgement', async () => {
  const body = { message: 'go', clientThreadId: 'ui', requestId: 'once', ...PERSISTENT }
  for (const change of [{ listed: null }, { version: '0.169.0' }, { authMode: 'apiKey' }, { owner: 'changed' }]) {
    await withStore('egdesk-runtime-change-', async store => {
      const { chat, state, of } = await persistentFixture({ store })
      state.afterStart = () => Object.assign(state, change)
      await assert.rejects(chat.send(body), { code: change.owner ? 'ACCOUNT_CHANGED' : 'EFFORT_UNSUPPORTED' })
      assert.equal(of('thread/start').length, 1)
      assert.deepEqual(of('turn/start'), [])
    })
  }
  await withStore('egdesk-resume-', async store => {
    const { chat, state, of } = await persistentFixture({ store })
    state.reported = { reasoningEffort: 'low' }
    await assert.rejects(chat.send(body), { code: 'EFFORT_UNSUPPORTED' })
    assert.equal(of('turn/start').length, 1)
    assert.equal(of('turn/interrupt').length, 1)
  })
})

test('persistent: a native default is explicitly reset, an unknown exit or contradictory ordinary reply never enables it', async () => {
  const { chat, state, of, finish } = await persistentFixture()
  state.nativeEffort = 'persistent'
  const first = await chat.send({ message: 'ordinary' })
  assert.deepEqual(of('turn/start').map(p => [p.model, p.effort]), [[ASTRA, 'low']])
  await finish(first)
  const listed = state.listed
  state.listed = [{ id: ASTRA, supportedEfforts: ['persistent'], defaultEffort: 'persistent' }]
  await assert.rejects(chat.send({ message: 'no exit', ...PERSISTENT }), { code: 'EFFORT_UNSUPPORTED' })
  await assert.rejects(chat.send({ message: 'no default' }), { code: 'EFFORT_UNSUPPORTED' })
  assert.equal(of('turn/start').length, 1)
  state.listed = listed; state.nativeEffort = 'low'; state.reported = { reasoningEffort: 'persistent' }
  await assert.rejects(chat.send({ message: 'normal requested' }), { code: 'EFFORT_UNSUPPORTED' })
  assert.equal(of('turn/interrupt').length, 1)
})

test('persistent: a branch and a restarted source with empty native history both explicitly reset on their first ordinary turn', async () => {
  await withStore('egdesk-runtime-reset-', async store => {
    const original = await persistentFixture({ store })
    const first = await original.chat.send({ message: 'go', requestId: 'initial', clientThreadId: 'source', ...PERSISTENT })
    await original.finish(first)
    const branch = await original.chat.fork({ conversationId: first.conversationId, clientThreadId: 'branch-room', fromTurnId: first.runId })
    const { chat, of } = await persistentFixture({ store })
    for (const { conversationId, clientThreadId } of [branch, first]) {
      await chat.send({ conversationId, clientThreadId, message: 'ordinary', requestId: 'reset-' + clientThreadId })
    }
    assert.deepEqual(of('turn/start').map(p => [p.threadId, p.model, p.effort]), [['branch', ASTRA, 'low'], [first.conversationId, ASTRA, 'low']])
    assert.equal(chat.threadSessions.has(first.conversationId), false, 'no empty metadata after ordinary reset')
    assert.equal(chat.threadSessions.get(branch.conversationId).forkedFrom.conversationId, first.conversationId)
    assert.equal(chat.threadSessions.get(branch.conversationId).resetRequired, undefined)
  })
})

test('persistent: no durable store or failed reset write means no native turn; ephemeral native threads still have a local binding', async () => {
  const body = { message: 'go', clientThreadId: 'ui', requestId: 'start', ...PERSISTENT }
  const absent = await persistentFixture()
  await assert.rejects(absent.chat.send(body), { code: 'CHAT_STORE_UNAVAILABLE' })
  assert.deepEqual(absent.of('turn/start'), [])
  await withStore('egdesk-runtime-no-write-', async store => {
    const failing = { ...store, appendEvent(input) {
      if (input.event === 'native.effort.reset') throw Error('synthetic write unavailable')
      return store.appendEvent(input)
    } }
    const f = await persistentFixture({ store: failing })
    await assert.rejects(f.chat.send(body), { code: 'CHAT_STORE_UNAVAILABLE', resumeRequired: false })
    assert.deepEqual(f.of('turn/start'), [])
    assert.equal(store.getRequest(body).outcome.dispatchStatus, 'rejected')
  })
  await withStore('egdesk-runtime-ephemeral-', async store => {
    const f = await persistentFixture({ store })
    f.state.ephemeral = true
    const first = await f.chat.send({ ...body, stateless: true })
    assert.equal(f.of('thread/start')[0].ephemeral, true)
    assert.equal(f.of('turn/start')[0].effort, 'persistent')
    assert.equal(store.listEvents('ui').events.some(e => e.event === 'native.effort.reset'), true)
    await f.finish(first)
    await f.chat.send({ clientThreadId: 'ui', conversationId: first.conversationId, requestId: 'next', message: 'ordinary' })
    assert.equal(f.chat.threadSessions.get(first.conversationId).stateless, true)
    assert.equal(f.chat.threadSessions.get(first.conversationId).resetRequired, undefined)
  })
})

test('persistent: durable reset survives lost or contradictory replies and clears only after an ordinary turn is confirmed', async () => {
  for (const lost of [false, true]) await withStore('egdesk-runtime-lost-', async store => {
    const first = await persistentFixture({ store })
    const body = { message: 'go', clientThreadId: 'ui', requestId: 'start', ...PERSISTENT }
    const reset = () => store.listEvents('ui', { limit: 500 }).events.filter(e => e.event === 'native.effort.reset').map(e => e.details)
    const required = [{ conversationId: 'thread-1', resetEffortModel: ASTRA }]
    first.state.beforeReply = () => {
      assert.deepEqual(reset(), required)
      if (lost) throw Error('synthetic lost reply')
    }
    if (!lost) first.state.reported = { model: 'other' }
    await assert.rejects(first.chat.send(body), error => error.resumeRequired && error.dispatchStatus === 'unknown' &&
      (lost ? error.message === 'synthetic lost reply' : error.code === 'EFFORT_UNSUPPORTED'))
    assert.equal(first.of('turn/start').length, 1)
    const route = { clientThreadId: 'ui', conversationId: 'thread-1' }
    const back = await persistentFixture({ store })
    await back.chat.resume(route)
    assert.equal((await back.chat.send(body)).dispatchStatus, 'unknown')
    assert.deepEqual(back.of('turn/start'), [])
    back.state.beforeReply = () => { throw Error('ordinary acknowledgement lost') }
    await assert.rejects(back.chat.send({ ...route, message: 'ordinary', requestId: 'second' }), { resumeRequired: true })
    assert.deepEqual(reset(), required)
    const confirmed = await persistentFixture({ store })
    confirmed.state.turnId = 'confirmed'
    const next = await confirmed.chat.send({ ...route, message: 'ordinary', requestId: 'third' })
    assert.deepEqual(confirmed.of('turn/start').map(p => [p.model, p.effort]), [[ASTRA, 'low']])
    assert.deepEqual(reset(), [...required, { conversationId: 'thread-1', resetEffortModel: null }])
    await confirmed.finish(next)
    const after = await persistentFixture({ store })
    after.state.turnId = 'last'
    await after.chat.send({ ...route, message: 'ordinary again', requestId: 'fourth' })
    assert.equal(after.of('turn/start')[0].effort, undefined)
  })
})

test('persistent: missing listing before reset is a durable refusal, not an ambiguous send or a retry', async () => {
  await withStore('egdesk-runtime-refusal-', async store => {
    const first = await persistentFixture({ store })
    const sent = await first.chat.send({ message: 'go', clientThreadId: 'ui', requestId: 'start', ...PERSISTENT })
    await first.finish(sent)
    const body = { conversationId: sent.conversationId, clientThreadId: 'ui', message: 'ordinary', requestId: 'second' }
    const back = await persistentFixture({ store })
    back.state.listed = null
    await assert.rejects(back.chat.send(body), { code: 'EFFORT_UNSUPPORTED', resumeRequired: false, dispatchStatus: 'rejected' })
    assert.deepEqual(back.of('turn/start'), [])
    const next = await persistentFixture({ store })
    const duplicate = await next.chat.send(body)
    assert.deepEqual([duplicate.accepted, duplicate.duplicate, duplicate.dispatchStatus, duplicate.code, duplicate.resumeRequired],
      [false, true, 'rejected', 'EFFORT_UNSUPPORTED', false])
    assert.deepEqual(next.of('turn/start'), [])
  })
})

test('persistent: unknown advertised default with no thread echo requires a verified ordinary override only for that model', async () => {
  const { state, chat, of } = await persistentFixture()
  state.nativeEffort = undefined
  state.listed[0] = { id: ASTRA, supportedEfforts: ['medium', 'high', 'persistent'], isDefault: true, defaultEffort: 'persistent' }
  await assert.rejects(chat.send({ message: 'implicit' }), { code: 'EFFORT_UNSUPPORTED' })
  await assert.rejects(chat.send({ message: 'implicit', model: ASTRA }), { code: 'EFFORT_UNSUPPORTED' })
  assert.deepEqual(of('turn/start'), [])
  await chat.send({ message: 'explicit', model: ASTRA, effort: 'medium' })
  await chat.send({ message: 'ordinary other', model: 'other' })
  assert.deepEqual(of('turn/start').map(p => [p.model, p.effort]), [[ASTRA, 'medium'], ['other', undefined]])
})

test('persistent observed while resuming without a model is not permission to guess the default on a later restart', async () => {
  for (const notice of [true, false]) await withStore('egdesk-runtime-no-model-', async store => {
    const first = await persistentFixture({ store })
    const sent = await first.chat.send({ message: 'ordinary', clientThreadId: 'ui', requestId: 'start' })
    await first.finish(sent)
    const route = { clientThreadId: 'ui', conversationId: sent.conversationId }
    const back = await persistentFixture({ store })
    if (notice) {
      back.state.beforeResumeReply = threadId => back.chat.handleNotification({ method: 'thread/settings/updated',
        params: { threadId, threadSettings: { effort: 'persistent' } } }, 'codex', 'codex-default')
    } else back.state.resumed = { reasoningEffort: 'persistent' }
    await back.chat.resume(route)
    assert.equal(store.listEvents('ui', { limit: 500 }).events.filter(e => e.event === 'native.effort.reset').at(-1).details.resetEffortRequired, true)
    const next = await persistentFixture({ store })
    next.state.listed[0].isDefault = true
    next.state.turnId = 'ordinary'
    await assert.rejects(next.chat.send({ ...route, message: 'ordinary', requestId: 'implicit' }), { code: 'EFFORT_UNSUPPORTED' })
    assert.deepEqual(next.of('turn/start'), [])
    await next.chat.send({ ...route, message: 'ordinary', requestId: 'explicit', model: ASTRA, effort: 'low' })
    assert.deepEqual(next.of('turn/start').map(p => [p.model, p.effort]), [[ASTRA, 'low']])
  })
})
