import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'

// Round k 2nd lane (L83): Claude Agent DM (flag EGDESK_CLAUDE_AGENT_DM). A fake Claude adapter, never the real CLI.
const NARROW = { browser: 'observe', files: 'read', terminal: 'none', network: 'off', mcp: 'inherited' }
const NO_MCP = { browser: 'interact', files: 'write', terminal: 'ask', network: 'on', mcp: 'none' }
const profiles = ({ ceiling = null } = {}) => ({
  runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` },
    name: '솔빛', developerInstructions: `You are ${profileId}`, toolCeiling: ceiling, model: null }),
})
function rig({ ceiling = null } = {}) {
  const calls = [], events = []
  let threadCount = 0
  const codex = createCodexEngineAdapter({ request: async () => { throw new Error('Claude must never use Codex') }, respond: () => {} })
  const claude = {
    id: 'claude', describe: () => ({ id: 'claude', profiles: [{ id: 'claude-slot', active: true }] }), refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume', 'dynamicTools']), ownerKey: () => 'claude-owner', isReady: () => true,
    async startThread(params) { calls.push({ method: 'thread/start', params }); return { thread: { id: `claude-${++threadCount}` }, cwd: params.cwd || '/legacy/claude' } },
    async resumeThread(params) { calls.push({ method: 'thread/resume', params }); return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd } },
    async releaseThread() { return { status: 'unsubscribed' } },
    async startTurn(params) { calls.push({ method: 'turn/start', params }); return { turn: { id: 'claude-turn-1', status: 'inProgress', items: [] } } },
    interruptTurn: async () => {}, respond: () => {}, subscribe: () => () => {}, dispose: async () => {},
  }
  const chat = new CodexChatRuntime({ engines: [codex, claude], profiles: profiles({ ceiling }), emit: event => events.push(event) })
  chat.setConnection('claude', true)
  return { chat, calls, events }
}
const dm = (extra = {}) => ({ clientThreadId: 'dm-1', engineId: 'claude', message: '안녕', requestId: 'r1', profileId: 'sol', profileEnabled: true, ...extra })
const withFlag = async (value, fn) => {
  const prior = process.env.EGDESK_CLAUDE_AGENT_DM
  if (value === null) delete process.env.EGDESK_CLAUDE_AGENT_DM; else process.env.EGDESK_CLAUDE_AGENT_DM = value
  try { return await fn() } finally { if (prior === undefined) delete process.env.EGDESK_CLAUDE_AGENT_DM; else process.env.EGDESK_CLAUDE_AGENT_DM = prior }
}

test('flag on: a narrowed ceiling is carried as built-in tool switches instead of a refusal', async () => {
  await withFlag('on', async () => {
    const h = rig({ ceiling: NARROW })
    await h.chat.send(dm())
    const start = h.calls.find(call => call.method === 'thread/start')
    for (const name of ['Bash', 'Edit', 'Write', 'WebFetch', 'WebSearch']) assert.ok(start.params.egdeskDisallowedTools.includes(name), name)
  })
})

test('flag on: mcp none still refuses with PROFILE_CEILING_UNSUPPORTED before any engine call', async () => {
  await withFlag('on', async () => {
    const h = rig({ ceiling: NO_MCP })
    await assert.rejects(h.chat.send(dm()), { code: 'PROFILE_CEILING_UNSUPPORTED' })
    assert.equal(h.calls.length, 0)
  })
})

test('flag off: a narrowed ceiling is refused exactly as before', async () => {
  await withFlag(null, async () => {
    const h = rig({ ceiling: NARROW })
    await assert.rejects(h.chat.send(dm()), { code: 'PROFILE_CEILING_UNSUPPORTED' })
    assert.equal(h.calls.length, 0)
  })
})

test('profile binding on Claude: instructions at thread start, run bound to the profile revision and hash', async () => {
  await withFlag('on', async () => {
    const h = rig({ ceiling: null })
    await h.chat.send(dm())
    const start = h.calls.find(call => call.method === 'thread/start')
    assert.match(start.params.developerInstructions, /You are sol/)
    const started = h.events.find(event => event.event === 'run.started')
    assert.deepEqual([started.engineId, started.details.profileBinding.profileId, started.details.profileBinding.hash], ['claude', 'sol', 'hash-sol'])
    console.log(JSON.stringify({ start: start.params, turn: h.calls.find(c => c.method === 'turn/start').params }, null, 1).slice(0, 2500))
  })
})

// ---- [보기 추천] on a Claude Agent DM (EGDESK_CHAT_CHOICE + EGDESK_CLAUDE_AGENT_DM) ----
import { mkdtempSync, rmSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createDecisionClient, decisionTopicRecipient } from './egdesk-decision-client.mjs'
import { mergeCeilingOverrides } from './codex-chat-tool-ceiling.mjs'

const ids = { clientThreadId: 'dm-claude', conversationId: 'native-claude', profileId: 'agent-synthetic' }
const { clientThreadId, conversationId, profileId } = ids
const reviewRevision = 'a'.repeat(64)
const time = 1780000000000
const author = 'claude-owner'
const ownerHash = createHash('sha256').update(author).digest('hex')
const engine = { id: 'claude', engineProfileId: 'claude-default' }
const profileBinding = { profileId, revision: 1, hash: 'synthetic-profile-hash' }

function choiceRig(t, { engineId = 'claude' } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'egdesk-claude-choice-db-'))
  const store = openChatStore({ dataDir, ownerScope: 'fixture-only' })
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const eng = { id: engineId, engineProfileId: engineId + '-default' }
  store.createConversation({ clientThreadId, createdAt: 1 })
  store.setRoomAgent({ clientThreadId, profileId, revision: 1, ts: 2 })
  store.acceptRequest({ clientThreadId, requestId: 'prev', fingerprint: 'fp', ts: 3, localMessageId: 'lm', message: { role: 'user', text: 'previous' } })
  store.appendEvent({ clientThreadId, eventKey: 'native-binding', event: 'native.thread.bound', ts: 4,
    details: { conversationId, ownerHash, replyDestination: 'direct', engine: eng, executionPolicy: null, forkedFrom: null, stateless: false } })
  store.bindNative({ clientThreadId, conversationId, engineId: eng.id, engineProfileId: eng.engineProfileId, localRunId: 'lr', runId: 'run' })
  store.recordRequestOutcome({ clientThreadId, requestId: 'prev', ts: 5,
    outcome: { accepted: true, dispatchStatus: 'confirmed', conversationId, runId: 'run', localRunId: 'lr', accountIdentity: { status: 'verified', ownerHash } } })
  store.appendEvent({ clientThreadId, eventKey: 'run-terminal', event: 'run.completed', ts: 6, requestId: 'prev', localRunId: 'lr', runId: 'run',
    details: { status: 'completed' }, runCheckpoint: { conversationId, clientThreadId, requestId: 'prev', runId: 'run', localRunId: 'lr',
      engine: eng, profileBinding, status: 'completed', messages: [], pendingApprovals: [], pendingUserInputs: [] } })
  const state = { posts: 0, key: 'fixture-only-decision-credential' }
  const client = createDecisionClient({ getApiKey: async () => state.key, recipientForKey: (key, e, m) => decisionTopicRecipient(key, 42, e, m),
    fetchImpl: async (url, req) => { state.posts++; const q = JSON.parse(req.body).questions[0]
      return new Response(JSON.stringify({ answers: [{ name: q.name, probabilities: q.choices.map((item, i) => ({ value: item.value, probability: [0.96, 0.03, 0.01][i] })), type: 'choice', choice: q.choices[0].value, confidence: 0.96 }] })) } })
  // the bridge's rule: Claude gets the recipient only with the flag
  const recipientForChatChoice = auth => auth.engineId === 'codex' || (auth.engineId === 'claude' && process.env.EGDESK_CLAUDE_AGENT_DM === 'on' && auth.ownerKey)
    ? decisionTopicRecipient(state.key, 42) : null
  const decisionContext = { client, mode: () => 'on', configured: () => true, settingsGeneration: () => 1, reviewRevision: () => reviewRevision, recipientForChatChoice }
  const noNative = () => { throw Error('Unexpected native operation') }
  const codexAdapter = createCodexEngineAdapter({ request: noNative, respond: noNative, getOwnerKey: () => author, profiles: { ensureReady: noNative } })
  Object.assign(codexAdapter, { ensureReady: noNative, startTurn: noNative })
  const claudeAdapter = { id: 'claude', describe: () => ({ id: 'claude', profiles: [{ id: 'claude-default', active: true }] }), refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume']), ownerKey: () => author, isReady: () => true, startThread: noNative, resumeThread: noNative, releaseThread: noNative,
    startTurn: noNative, interruptTurn: noNative, respond: noNative, subscribe: () => () => {}, dispose: async () => {} }
  const chat = new CodexChatRuntime({ request: noNative, respond: noNative, engines: engineId === 'claude' ? [codexAdapter, claudeAdapter] : [codexAdapter],
    store, requireStore: true, getOwnerKey: () => author, now: () => time, profiles: { runProfile: () => ({ binding: profileBinding, developerInstructions: 'x' }) }, decisionContext })
  chat.setConnection?.(engineId, true)
  const handle = createChatHttpHandler(chat, noNative)
  const post = async body => {
    const req = Object.assign(new EventEmitter(), { url: '/chat/choice', method: 'POST', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218', origin: 'chrome://browser', 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } })
    const response = {}
    const res = Object.assign(new EventEmitter(), { writeHead(status) { response.status = status }, end(data) { response.body = JSON.parse(data) } })
    await handle(req, res, new URL('/chat/choice', 'http://127.0.0.1:39218'))
    return response
  }
  return { post, state, chat }
}
const choiceBody = () => ({ ...ids, requestId: `choice-${time}-${randomUUID()}`, question: 'Which color?', options: ['Red', 'Blue'], confirm: true, reviewRevision })
const withEnv = async (vars, fn) => {
  const prior = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) { if (v === null) delete process.env[k]; else process.env[k] = v }
  try { return await fn() } finally { for (const [k, v] of Object.entries(prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
}

test('choice: a Claude Agent DM gets a recommendation with the flag, and only one Decisions call', async t => {
  await withEnv({ EGDESK_CLAUDE_AGENT_DM: 'on' }, async () => {
    const h = choiceRig(t)
    assert.deepEqual(await h.post(choiceBody()), { status: 200, body: { status: 'recommended', index: 0 } })
    assert.equal(h.state.posts, 1)
  })
})

test('choice: flag off, a Claude Agent DM is refused in scope before Decisions is asked', async t => {
  await withEnv({ EGDESK_CLAUDE_AGENT_DM: null }, async () => {
    const h = choiceRig(t)
    assert.equal((await h.post(choiceBody())).status, 403)
    assert.equal(h.state.posts, 0)
  })
})

test('choice: a Codex Agent DM is unchanged whatever the flag says', async t => {
  for (const value of [null, 'on']) await withEnv({ EGDESK_CLAUDE_AGENT_DM: value }, async () => {
    const h = choiceRig(t, { engineId: 'codex' })
    assert.deepEqual(await h.post(choiceBody()), { status: 200, body: { status: 'recommended', index: 0 } })
  })
})

test('ceiling merge: the ceiling and the harness switch-off lists add up; other keys still overwrite', () => {
  assert.deepEqual(mergeCeilingOverrides({ egdeskDisallowedTools: ['Read'], cwd: '/a' }, { egdeskDisallowedTools: ['Bash', 'Read'], cwd: '/b' }),
    { egdeskDisallowedTools: ['Read', 'Bash'], cwd: '/b' })
  assert.deepEqual(mergeCeilingOverrides({}, { egdeskDisallowedTools: ['Bash'] }), { egdeskDisallowedTools: ['Bash'] })
})
