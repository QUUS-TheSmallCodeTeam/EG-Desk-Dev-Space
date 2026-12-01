// Round m (L168, flag EGDESK_BOARD_TOPIC_CLAUDE on top of EGDESK_BOARD_TOPIC and EGDESK_BOARD_CONSENT): a Claude Board member keeps and reuses a topic record like a Codex member.
// Real: CodexChatRuntime.sendBoard, chat SQLite, MemoryEvidenceStore. Synthetic: Claude adapter (phase-less final answer like the real translator), decision model, Desk Board bodies.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { mkdtemp, rm, chmod } from 'node:fs/promises'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { CodexChatRuntime, boardMemberThreadId } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { writeBoardMembers } from './egdesk-board-members.mjs'
import * as BC from '../overlay/resources/EGDeskBoardConsent.sys.mjs'

const OWNER = 'codex:synthetic:board-topic', ROOM = 'room-1', RECIP = 'a'.repeat(64), RECIP2 = 'b'.repeat(64)
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }, { kind: 'agent', profileId: 'water', label: '물결', role: 'member' }]
const link = a => (a === 'sol' ? '[@솔빛](agent://sol)' : '[@물결](agent://water)')
const ENV = ['EGDESK_BOARD_CONSENT', 'EGDESK_BOARD_THREAD_BIND', 'EGDESK_BOARD_TOPIC', 'EGDESK_BOARD_TOPIC_CLAUDE', 'EGDESK_CLAUDE_BOARD']
const ON = { EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on', EGDESK_BOARD_TOPIC: 'on', EGDESK_BOARD_TOPIC_CLAUDE: 'on', EGDESK_CLAUDE_BOARD: 'on' }
const withEnv = async (values, fn) => {
  const old = Object.fromEntries(ENV.map(k => [k, process.env[k]]))
  for (const k of ENV) { if (values[k] === undefined) delete process.env[k]; else process.env[k] = values[k] }
  try { return await fn() } finally { for (const k of ENV) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k] } }
}
const consentBody = features => ({ version: 1, agenda: { id: 'b', title: 'b', ...(features ? { consent: { features, grantedAt: 1 } } : {}) }, cards: [], shapes: [] })
const BOTH = ['topicSave', 'topicReuse']


const CLAUDE_OWNER = 'claude:synthetic:board-topic'
async function world(t, { boards = { B1: consentBody(BOTH) }, engine = 'claude' } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-board-topic-claude-')); await chmod(dir, 0o700)
  const w = { dir, n: 0, turnN: 0, threads: 0, agentOf: new Map(), boards, mode: 'on', recipient: RECIP, decisions: [], auths: [], engine, replies: new Map(), clock: 1_000_000, engineInputs: [] }
  w.captures = new ImmutableContextStore({ dataDir: path.join(dir, 'state'), allowedRoots: [dir], now: () => w.clock })
  w.evidence = new MemoryEvidenceStore({ dataDir: path.join(dir, 'state'), captures: w.captures, now: () => w.clock })
  w.store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-board-topic-claude' })
  const holder = {}
  const reply = (agent, n) => `ANSWER_${agent}_${n} 입니다.`
  const turn = (engineId, params, threadAgent) => {
    const id = `turn-${++w.turnN}`, agent = threadAgent.get(params.threadId)
    w.replies.set(agent, (w.replies.get(agent) ?? 0) + 1)
    const text = w.extraText ? `${w.extraText} ` + reply(agent, w.replies.get(agent)) : reply(agent, w.replies.get(agent))
    w.engineInputs.push({ engineId, agent, input: JSON.stringify(params.input ?? params) })
    const timing = { threadId: params.threadId, turnId: id }, phase = engineId === 'claude' ? null : 'final_answer'
    setTimeout(async () => {
      const n = (m, p) => holder.chat.handleNotification({ method: m, params: p }, engineId)
      await n('item/started', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase, text: '' } })
      if (w.extraText) { await n('item/completed', { ...timing, item: { id: `x${id}`, type: 'agentMessage', phase, text: w.extraText, completionConfirmed: true } }) }
      await n('item/agentMessage/delta', { ...timing, itemId: `a${id}`, delta: text })
      await n('item/completed', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase, text: w.extraText ? reply(agent, w.replies.get(agent)) : text, completionConfirmed: true } })
      await n('turn/completed', { threadId: params.threadId, turn: { id, status: 'completed', items: [] } })
    }, 5)
    return { turn: { id, status: 'inProgress', items: [] } }
  }
  const claudeAgents = new Map()
  const codexAgents = w.agentOf
  const codex = createCodexEngineAdapter({ request: async (method, params) => {
    if (method === 'thread/start') { const id = `thread-${++w.threads}`; codexAgents.set(id, /You are (\w+)/.exec(params.developerInstructions || '')?.[1]); return { thread: { id }, cwd: '/work', model: 'synthetic' } }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'config/read') return { config: { developer_instructions: null } }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
    return turn('codex', params, codexAgents)
  }, respond: () => {} })
  const claude = {
    id: 'claude', describe: () => ({ id: 'claude', profiles: [{ id: 'claude-slot', active: true }] }), refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume', 'dynamicTools']), ownerKey: () => w.claudeOwner ?? CLAUDE_OWNER, isReady: () => true,
    async startThread(params) { const id = `claude-${++w.threads}`; claudeAgents.set(id, /You are (\w+)/.exec(params.developerInstructions || '')?.[1]); return { thread: { id }, cwd: params.cwd || '/work' } },
    async resumeThread(params) { return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd } },
    async releaseThread() { return { status: 'unsubscribed' } },
    async startTurn(params) { return turn('claude', params, claudeAgents) },
    interruptTurn: async () => {}, respond: () => {}, subscribe: () => () => {}, dispose: async () => {},
  }
  const chat = new CodexChatRuntime({
    now: () => w.clock, store: w.store, requireStore: true, getOwnerKey: () => OWNER, profiles, resolveProjectWorkspace: async () => null,
    engines: [codex, claude], emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null,
    decisionContext: {
      mode: () => w.mode, settingsGeneration: () => 0, configured: () => true, budgetMs: 5000, memoryEvidence: w.evidence,
      topicRecipient: auth => { w.auths.push(auth?.engineId); return w.recipientFor ? w.recipientFor(auth) : w.recipient },
      placeSource: () => ({ board: id => (w.boards[id] ? { head: { body: w.boards[id] } } : null) }),
      client: { model: 'synthetic-decision', async decide(request) {
        const route = request.questions.find(q => q.name === 'topic_route')
        w.decisions.push({ route: !!route, hasTopicGraph: JSON.stringify(request.input).includes('session_topic_graph') })
        if (typeof request.authorizeDispatch === 'function' && request.authorizeDispatch(w.wire ?? w.recipient) !== true) throw Object.assign(new Error('not authorized'), { code: 'DECISION_DISPATCH_REFUSED' })
        const answers = {}
        for (const q of request.questions) {
          if (q.type === 'predicate') answers[q.name] = { type: 'predicate', name: q.name, probability: 0.02 }
          else {
            const pick = q.name === 'topic_route' ? 'continue_p0' : q.name === 'time_intent' ? 'present' : 'answer'
            answers[q.name] = { type: 'choice', name: q.name, choice: pick, confidence: 0.96, probabilities: [{ value: pick, probability: 0.96 }] }
          }
        }
        return { answers, model: 'synthetic-decision', usage: { inputTokens: 1 }, latencyMs: 1 }
      } },
      collect: async () => [],
    },
  })
  holder.chat = chat
  chat.setConnection('codex', true); chat.setConnection('claude', true); w.chat = chat
  w.store.createConversation({ clientThreadId: ROOM, localConversationId: `local-${ROOM}`, createdAt: 1 })
  w.bind = (boardId, room = ROOM) => w.store.setRoomBoard({ clientThreadId: room, boardId, ts: 2 })
  w.threadOf = agent => boardMemberThreadId(ROOM, agent)
  w.scope = (agent, { board = 'B1', thread = null, room = ROOM, owner = null } = {}) => ({ ownerKey: owner ?? (w.engine === 'claude' ? CLAUDE_OWNER : OWNER), agentId: agent, clientThreadId: 'egdesk-board-scope:' + JSON.stringify([board, room, thread ?? w.threadOf(agent)]) })
  w.state = (agent, o) => w.evidence.topicState(w.scope(agent, o))
  const answered = (a, lead) => { try { return w.store.listMessages(lead ? ROOM : w.threadOf(a)).messages.filter(m => m.role === 'assistant' && m.status === 'complete').length } catch { return 0 } }
  w.say = async (text, { to = [], lead = null } = {}) => {
    const round = ++w.n
    const message = `${to.map(link).join(' ')} ${text}`.trim()
    const before = Object.fromEntries(to.length ? to.map(a => [a, answered(a, a === lead)]) : [[lead, answered(lead, true)]])
    const out = await chat.sendBoard({ clientThreadId: ROOM, engineId: w.engine, members, message, requestId: `req-${round}`, leadProfileId: lead })
    assert.ok(out.recipients.every(r => r.status === 'started'), JSON.stringify(out))
    const targets = to.length ? to : [lead]
    for (let i = 0; i < 500 && !targets.every(a => answered(a, !to.length || a === lead) > before[a]); i++) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 80))
    return out
  }
  t.after(async () => { try { w.store.close() } catch {} try { w.evidence.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return w
}

test('Claude member, sub flag on: both, A only, B only, A only: A stores exactly its own two lone pairs and the second turn reads the first', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    const texts = agent => w.store.listMessages(w.threadOf(agent)).messages.filter(m => m.role === 'user').map(m => JSON.stringify(m).match(/(BOTH|ONLY_A|ONLY_B)\d/)?.[0] ?? '?')
    await w.say('둘에게 BOTH1?', { to: ['sol', 'water'] })
    assert.equal(w.state('sol'), null, 'a shared line is not stored'); assert.equal(w.state('water'), null)
    await w.say('솔에게만 ONLY_A1?', { to: ['sol'] })
    const s1 = w.state('sol'); assert.ok(s1, 'a record was begun'); assert.equal(s1.turns.length, 1); assert.equal(s1.recipient, RECIP)
    await w.say('물에게만 ONLY_B1?', { to: ['water'] })
    assert.deepEqual(texts('sol'), ['BOTH1', 'ONLY_A1']); assert.deepEqual(texts('water'), ['BOTH1', 'ONLY_B1'])
    assert.equal(w.state('sol').turns.length, 1); assert.equal(w.state('water').turns.length, 1)
    await w.say('솔에게만 ONLY_A2?', { to: ['sol'] })
    const s = w.state('sol'); assert.equal(s.turns.length, 2, 'adjacent: the record continues')
    assert.equal(w.decisions.at(-1).hasTopicGraph, true, 'the earlier pair was read')
    assert.ok(w.auths.includes('claude') && !w.auths.includes('codex'), 'recipient asked for the Claude member')
    assert.ok(w.engineInputs.every(x => x.engineId === 'claude'))
    const oh = w.chat.engineOwnerHash('claude', null), cid = w.store.getConversation(w.threadOf('sol')).conversationId
    for (const [i, want] of [['ONLY_A1', 'ANSWER_sol_2'], ['ONLY_A2', 'ANSWER_sol_3']].entries()) {
      const r = s.turns[i], base = { clientThreadId: w.threadOf('sol'), conversationId: cid, agentId: 'sol', ownerHash: oh, user: r.user, assistant: r.assistant }
      const p = w.store.topicPairSource({ ...base, board: { roomClientThreadId: ROOM, boardId: 'B1', claude: true } })
      assert.ok(p.user.quote.includes(want[0]) && p.assistant.quote.includes(want[1]), p.assistant.quote)
      assert.equal(w.store.topicPairSource({ ...base, board: { roomClientThreadId: ROOM, boardId: 'B1' } }), null, 'without the Claude mark a Claude run is refused')
    }
  })
})

test('Claude member, sub flag off (or unset, or other flags off): nothing stored, nothing read, no recipient asked', async t => {
  for (const env of [{ ...ON, EGDESK_BOARD_TOPIC_CLAUDE: undefined }, { ...ON, EGDESK_BOARD_TOPIC_CLAUDE: 'off' }, { ...ON, EGDESK_BOARD_TOPIC: undefined }, { ...ON, EGDESK_BOARD_CONSENT: undefined }])
    await withEnv(env, async () => {
      const w = await world(t); w.bind('B1')
      await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
      assert.equal(w.state('sol'), null, JSON.stringify(env)); assert.ok(w.decisions.every(d => !d.route && !d.hasTopicGraph)); assert.equal(w.auths.length, 0)
    })
})

test('Codex member is unchanged with the sub flag on or off, and a Claude run never stores under a Codex owner', async t => {
  for (const sub of ['on', undefined]) await withEnv({ ...ON, EGDESK_BOARD_TOPIC_CLAUDE: sub }, async () => {
    const w = await world(t, { engine: 'codex' }); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 2, `sub=${sub}`); assert.equal(w.decisions.at(-1).hasTopicGraph, true)
    assert.ok(w.auths.every(a => a === 'codex'))
  })
})

test('Claude member: recipient changes -> the record stops; consent withdrawn -> the record is erased; Agent removed from the roster -> erased', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 2)
    w.recipient = RECIP2
    const d = w.decisions.length
    await w.say('질문 A3?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 2); assert.ok(w.decisions.slice(d).every(x => !x.hasTopicGraph && !x.route))
    w.recipient = RECIP
    w.boards.B1 = consentBody(['pastSpeech'])
    await w.say('질문 A5?', { to: ['sol'] })
    assert.equal(w.state('sol'), null, 'consent withdrawn: erased')
    w.boards.B1 = consentBody(BOTH)
    await w.say('질문 A6?', { to: ['sol'] }); await w.say('질문 A7?', { to: ['sol'] })
    assert.ok(w.state('sol')?.turns.length >= 1)
    assert.ok(w.chat.eraseBoardTopics({ room: ROOM, boardId: 'B1', profileIds: ['sol'] }) >= 1, 'the default erase keys include the Claude account with the sub flag')
    assert.equal(w.state('sol'), null)
  })
})

test('Claude member: a reply with two text items is not a single final answer, so it is not stored; reuse off stores without reading', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1'); w.extraText = '잠깐 확인할게요.'
    await w.say('질문 A1?', { to: ['sol'] })
    assert.ok(!w.state('sol') || w.state('sol').turns.length === 0, 'two assistant texts: not a one-answer pair')
  })
  await withEnv(ON, async () => {
    const w = await world(t, { boards: { B1: consentBody(['topicSave']) } }); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.ok(w.state('sol')); assert.ok(w.decisions.every(d => !d.hasTopicGraph), 'save only: nothing read')
  })
})
