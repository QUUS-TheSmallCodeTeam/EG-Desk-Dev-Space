import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime, boardMemberThreadId } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'

// Round k (L80): Agent members in a Claude Board Thread (flag EGDESK_CLAUDE_BOARD). A fake Claude adapter, never the real CLI.
const profiles = ({ ceiling = null, engine = null } = {}) => ({
  runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` },
    developerInstructions: `You are ${profileId}`, toolCeiling: ceiling, model: engine ? { engine, engineProfileId: null, modelId: null, effort: null } : null }),
})

function claudeBoard({ turnStatus = 'inProgress', failTurnFor = null, ...options } = {}) {
  const calls = [], events = []
  let threadCount = 0, turnCount = 0
  const codex = createCodexEngineAdapter({ request: async () => { throw new Error('Claude must never use Codex') }, respond: () => {} })
  const claude = {
    id: 'claude', describe: () => ({ id: 'claude', profiles: [{ id: 'claude-slot', active: true }] }), refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume', 'dynamicTools']), ownerKey: () => 'claude-owner', isReady: () => true,
    async startThread(params) { calls.push({ method: 'thread/start', params }); return { thread: { id: `claude-${++threadCount}` }, cwd: params.cwd || '/legacy/claude' } },
    async resumeThread(params) { calls.push({ method: 'thread/resume', params }); return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd } },
    async releaseThread(id) { calls.push({ method: 'thread/release', id }); return { status: 'unsubscribed' } },
    async startTurn(params) {
      calls.push({ method: 'turn/start', params })
      if (failTurnFor && params.threadId === failTurnFor()) throw Object.assign(new Error('claude refused'), { code: 'ENGINE_UNAVAILABLE', definite: true })
      return { turn: { id: `claude-turn-${++turnCount}`, status: turnStatus, items: [] } }
    },
    interruptTurn: async (threadId, turnId) => { calls.push({ method: 'turn/interrupt', params: { threadId, turnId } }) }, respond: () => {}, subscribe: () => () => {}, dispose: async () => {},
  }
  const chat = new CodexChatRuntime({ engines: [codex, claude], profiles: options.profiles ?? profiles(), emit: event => events.push(event) })
  chat.setConnection('claude', true)
  return { chat, calls, events }
}

const members = [
  { kind: 'user', role: 'owner' },
  { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' },
  { kind: 'agent', profileId: 'water', label: '물결', role: 'member' },
  { kind: 'agent', label: 'Claude', role: 'member' },
]
const send = (h, extra = {}) => h.chat.sendBoard({ clientThreadId: 'room-c', engineId: 'claude', members, requestId: 'r1', ...extra })
const withFlag = async (value, fn) => {
  const prior = process.env.EGDESK_CLAUDE_BOARD
  if (value === null) delete process.env.EGDESK_CLAUDE_BOARD; else process.env.EGDESK_CLAUDE_BOARD = value
  try { return await fn() } finally { if (prior === undefined) delete process.env.EGDESK_CLAUDE_BOARD; else process.env.EGDESK_CLAUDE_BOARD = prior }
}
const planArgs = async () => {
  const { classifyBoardDelivery, boardDeliveryIntent, boardSendPlan } = await import('../overlay/resources/EGDeskBoardThread.sys.mjs')
  return { classifyBoardDelivery, boardDeliveryIntent, boardSendPlan }
}

test('flag off: the Claude Board refusal is unchanged (shared planner and bridge)', async () => {
  const { classifyBoardDelivery, boardDeliveryIntent } = await planArgs()
  const roster = [{ kind: 'agent', profileId: 'sol', label: '솔빛' }]
  assert.equal(classifyBoardDelivery({ message: '@솔빛', members: roster, engine: 'claude' }).code, 'BOARD_ENGINE_UNSUPPORTED')
  assert.equal(classifyBoardDelivery({ message: '확인', members: roster, engine: 'claude', leadProfileId: 'sol', claudeBoard: false }).code, 'BOARD_ENGINE_UNSUPPORTED')
  const thread = { id: 'room-c', type: 'group', engineId: 'claude', participants: ['나', '솔빛', 'Claude'], participantAgents: { 솔빛: { profileId: 'sol' } }, messages: [] }
  const intent = boardDeliveryIntent(thread, '@솔빛 확인', { supportsBoardDelivery: true })
  assert.equal(intent.ok, false)
  assert.match(intent.error, /현재 Claude Board에서는 @로 Agent를 부르거나/)
  await withFlag(null, async () => {
    const h = claudeBoard()
    const strict = { expectedBoardDelivery: { version: 1, clientThreadId: 'room-c', engine: 'claude', route: 'board', reason: 'mentions', leadProfileId: null, recipientIds: ['sol'], roster: [] } }
    await assert.rejects(send(h, { message: '@솔빛', ...strict }), error => error.code != null)
    assert.equal(h.calls.length, 0)
  })
})

test('flag on: the planner routes @Agent x2 and the Lead on a Claude room', async () => {
  const { classifyBoardDelivery, boardDeliveryIntent } = await planArgs()
  const roster = [{ kind: 'agent', profileId: 'sol', label: '솔빛' }, { kind: 'agent', profileId: 'water', label: '물결' }]
  const two = classifyBoardDelivery({ message: '@솔빛 @물결 확인', members: roster, engine: 'claude', claudeBoard: true })
  assert.deepEqual([two.route, two.reason, two.recipientIds], ['board', 'mentions', ['sol', 'water']])
  const lead = classifyBoardDelivery({ message: '확인', members: roster, engine: 'claude', leadProfileId: 'sol', claudeBoard: true })
  assert.deepEqual([lead.route, lead.reason, lead.recipientIds], ['board', 'lead', ['sol']])
  // a plain Claude room (no mention, no Lead) stays the room route either way
  assert.equal(classifyBoardDelivery({ message: '확인', members: roster, engine: 'claude', claudeBoard: true }).route, 'room')
  // the flag never opens other engines
  assert.equal(classifyBoardDelivery({ message: '@솔빛', members: roster, engine: 'other', claudeBoard: true }).code, 'BOARD_ENGINE_UNSUPPORTED')
  const thread = { id: 'room-c', type: 'group', engineId: 'claude', participants: ['나', '솔빛', '물결', 'Claude'], participantAgents: { 솔빛: { profileId: 'sol' }, 물결: { profileId: 'water' } }, messages: [] }
  const intent = boardDeliveryIntent(thread, '@솔빛 @물결', { supportsBoardDelivery: true, claudeBoard: true })
  assert.equal(intent.ok, true)
  assert.deepEqual(intent.recipients.map(row => [row.profileId, row.engine, row.label]), [['sol', 'claude', '솔빛'], ['water', 'claude', '물결']])
  assert.equal(intent.expectedBoardDelivery.engine, 'claude')
})

const thread = { id: 'room-c', type: 'group', engineId: 'claude', participants: ['나', '솔빛', '물결', 'Claude'], participantAgents: { 솔빛: { profileId: 'sol' }, 물결: { profileId: 'water' } }, messages: [] }
// the same wire the screen builds (checked delivery), with the flag as the bridge capability gives it
const wire = async (message, extra = {}) => {
  const { boardSendPlan } = await planArgs()
  const plan = boardSendPlan(thread, { clientThreadId: thread.id, engineId: 'claude', message, requestId: 'r1', ...extra }, { claudeBoard: true })
  assert.ok(plan?.body, JSON.stringify(plan))
  return plan.body
}

test('flag on: two @Agents each get their own Claude session, instructions and Board block (checked wire)', async () => {
  await withFlag('on', async () => {
    const h = claudeBoard()
    const out = await h.chat.sendBoard(await wire('[@물결](agent://water) [@솔빛](agent://sol) 의견 줘'))
    assert.deepEqual(out.recipients.map(row => [row.profileId, row.status]), [['water', 'started'], ['sol', 'started']])
    assert.notEqual(out.recipients[0].clientThreadId, out.recipients[1].clientThreadId)
    const starts = h.calls.filter(call => call.method === 'thread/start')
    assert.deepEqual(starts.map(call => call.params.developerInstructions), ['You are water', 'You are sol'])
    assert.equal(new Set(out.recipients.map(row => row.conversationId)).size, 2, 'one Claude session per member')
    const turns = h.calls.filter(call => call.method === 'turn/start')
    assert.equal(turns.length, 2)
    for (const { params } of turns) assert.match(params.additionalContext.egdesk_board.value, /솔빛/)
    const started = h.events.filter(event => event.event === 'run.started')
    assert.deepEqual(started.map(event => [event.engineId, event.details.board.profileId, event.details.profileBinding.profileId]), [['claude', 'water', 'water'], ['claude', 'sol', 'sol']])
    // no peer speech on Claude: it has no Board peer contract
    assert.equal(h.calls.filter(call => call.method === 'turn/steer').length, 0)
  })
})

test('flag on: the room Lead gets the message in the room session (checked wire)', async () => {
  await withFlag('on', async () => {
    const h = claudeBoard()
    const out = await h.chat.sendBoard(await wire('확인', { profileEnabled: true, profileId: 'sol' }))
    assert.deepEqual(out.recipients.map(row => [row.profileId, row.clientThreadId, row.reason, row.status]), [['sol', 'room-c', 'lead', 'started']])
    assert.equal(h.calls.find(call => call.method === 'thread/start').params.developerInstructions, 'You are sol')
  })
})

test('flag on: a second message resumes each member\'s own session', async () => {
  await withFlag('on', async () => {
    const h = claudeBoard({ turnStatus: 'completed' })
    const first = await h.chat.sendBoard(await wire('@솔빛 @물결 하나', { requestId: 'a' }))
    for (const row of first.recipients) assert.equal(row.status, 'started')
    h.calls.length = 0
    const second = await h.chat.sendBoard(await wire('@솔빛 둘', { requestId: 'b' })).catch(error => error)
    const row = second.recipients?.[0]
    assert.equal(row?.status, 'started', JSON.stringify(second.recipients ?? second.code))
    assert.equal(row.conversationId, first.recipients.find(r => r.profileId === 'sol').conversationId)
    assert.equal(h.calls.filter(call => call.method === 'thread/start').length, 0)
  })
})

test('flag on: a failing member does not block the other; the failure row is explicit', async () => {
  await withFlag('on', async () => {
    let n = 0
    const h = claudeBoard({ failTurnFor: () => 'claude-2' })
    const out = await h.chat.sendBoard(await wire('@솔빛 @물결 확인'))
    assert.deepEqual(out.recipients.map(row => row.status), ['started', 'failed'])
    assert.equal(out.recipients[1].code, 'ENGINE_UNAVAILABLE')
    assert.equal(out.accepted, true)
    void n
  })
})

test('flag on: an interrupted member stops only its own session', async () => {
  await withFlag('on', async () => {
    const h = claudeBoard()
    const out = await h.chat.sendBoard(await wire('@솔빛 @물결 확인'))
    const [sol, water] = out.recipients
    await h.chat.interrupt({ conversationId: sol.conversationId, runId: sol.runId })
    const stops = h.calls.filter(call => call.method === 'turn/interrupt')
    assert.equal(stops.length, 1)
    assert.equal(stops[0].params.threadId, sol.conversationId)
    assert.notEqual(stops[0].params.threadId, water.conversationId)
  })
})

test('flag on: a ceiling an Agent carries becomes Claude built-in tool switches; mcp none and another engine stay refused', async () => {
  await withFlag('on', async () => {
    const narrow = claudeBoard({ profiles: profiles({ ceiling: { browser: 'observe', files: 'read', terminal: 'none', network: 'off', mcp: 'inherited' } }) })
    const out = await narrow.chat.sendBoard(await wire('@솔빛'))
    assert.equal(out.recipients[0].status, 'started', JSON.stringify(out.recipients))
    const disallowed = narrow.calls.find(call => call.method === 'thread/start').params.egdeskDisallowedTools
    for (const name of ['Bash', 'Edit', 'Write', 'WebFetch', 'WebSearch']) assert.ok(disallowed.includes(name), name)
    const noMcp = claudeBoard({ profiles: profiles({ ceiling: { browser: 'interact', files: 'write', terminal: 'ask', network: 'on', mcp: 'none' } }) })
    const refused = await noMcp.chat.sendBoard(await wire('@솔빛'))
    assert.deepEqual([refused.recipients[0].status, refused.recipients[0].code], ['failed', 'PROFILE_CEILING_UNSUPPORTED'])
    const mixed = claudeBoard({ profiles: profiles({ engine: 'codex' }) })
    await assert.rejects(mixed.chat.sendBoard(await wire('@솔빛')), { code: 'BOARD_AGENT_ENGINE_MISMATCH' })
    const { boardSendErrorText } = await import('../overlay/resources/EGDeskBoardThread.sys.mjs')
    assert.match(boardSendErrorText('BOARD_AGENT_ENGINE_MISMATCH'), /Codex 엔진으로 저장되어 있어 Claude Board에서 부를 수 없습니다/)
    assert.doesNotMatch(boardSendErrorText('BOARD_AGENT_ENGINE_MISMATCH'), /@로 Agent를 부르거나/)
    assert.equal(mixed.calls.length, 0)
  })
})

test('flag off: the same checked wire is refused before anything starts; a ceiling stays refused', async () => {
  await withFlag(null, async () => {
    const h = claudeBoard()
    const body = await wire('@솔빛')
    await assert.rejects(h.chat.sendBoard(body), { code: 'BOARD_ENGINE_UNSUPPORTED' })
    assert.equal(h.calls.length, 0)
  })
})

test('composer @ list: a Claude room offers its Agents only with the flag', async () => {
  const { mentionNames } = await import('../overlay/resources/EGDeskChatComposer.sys.mjs')
  assert.deepEqual(mentionNames(thread, '나'), [])
  assert.deepEqual(mentionNames(thread, '나', { claudeBoard: true }), ['솔빛', '물결'])
  assert.deepEqual(mentionNames({ ...thread, engineId: 'codex' }, '나'), ['솔빛', '물결'])
})
