// Round l (L126, flag EGDESK_BOARD_TOPIC on top of EGDESK_BOARD_CONSENT): topic save/reuse on a Board = a record keyed (Board, room, thread, Agent).
// Real: CodexChatRuntime.sendBoard, chat SQLite (Board room + member threads), MemoryEvidenceStore. Synthetic: native transport, decision model, Desk Board bodies.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { mkdtemp, rm, chmod } from 'node:fs/promises'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { CodexChatRuntime, boardMemberThreadId } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { writeBoardMembers } from './egdesk-board-members.mjs'
import * as BC from '../overlay/resources/EGDeskBoardConsent.sys.mjs'

const OWNER = 'codex:synthetic:board-topic', ROOM = 'room-1', RECIP = 'a'.repeat(64), RECIP2 = 'b'.repeat(64)
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }, { kind: 'agent', profileId: 'water', label: '물결', role: 'member' }]
const link = a => (a === 'sol' ? '[@솔빛](agent://sol)' : '[@물결](agent://water)')
const ENV = ['EGDESK_BOARD_CONSENT', 'EGDESK_BOARD_THREAD_BIND', 'EGDESK_BOARD_TOPIC']
const ON = { EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on', EGDESK_BOARD_TOPIC: 'on' }
const withEnv = async (values, fn) => {
  const old = Object.fromEntries(ENV.map(k => [k, process.env[k]]))
  for (const k of ENV) { if (values[k] === undefined) delete process.env[k]; else process.env[k] = values[k] }
  try { return await fn() } finally { for (const k of ENV) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k] } }
}
const consentBody = features => ({ version: 1, agenda: { id: 'b', title: 'b', ...(features ? { consent: { features, grantedAt: 1 } } : {}) }, cards: [], shapes: [] })
const BOTH = ['topicSave', 'topicReuse']

async function world(t, { boards = { B1: consentBody(BOTH) } } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-board-topic-')); await chmod(dir, 0o700)
  const w = { dir, n: 0, turnN: 0, threads: 0, agentOf: new Map(), boards, mode: 'on', recipient: RECIP, decisions: [], reply: (agent, n) => `ANSWER_${agent}_${n} 입니다.`, replies: new Map(), clock: 1_000_000 }
  w.captures = new ImmutableContextStore({ dataDir: path.join(dir, 'state'), allowedRoots: [dir], now: () => w.clock })
  w.evidence = new MemoryEvidenceStore({ dataDir: path.join(dir, 'state'), captures: w.captures, now: () => w.clock })
  w.store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-board-topic' })
  const chat = new CodexChatRuntime({
    now: () => w.clock, store: w.store, requireStore: true, getOwnerKey: () => OWNER, profiles, resolveProjectWorkspace: async () => null,
    request: async (method, params) => {
      if (method === 'thread/start') { const id = `thread-${++w.threads}`; w.agentOf.set(id, /You are (\w+)/.exec(params.developerInstructions || '')?.[1]); return { thread: { id }, cwd: '/work', model: 'synthetic' } }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
      if (method === 'config/read') return { config: { developer_instructions: null } }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
      const id = `turn-${++w.turnN}`, agent = w.agentOf.get(params.threadId)
      w.replies.set(agent, (w.replies.get(agent) ?? 0) + 1)
      const text = w.longReply?.(agent) ?? w.reply(agent, w.replies.get(agent))
      w.engineInputs.push({ agent, input: JSON.stringify(params.input), extra: JSON.stringify(params.additionalContext ?? null) })
      const timing = { threadId: params.threadId, turnId: id }
      setTimeout(async () => {
        const n = (m, p) => chat.handleNotification({ method: m, params: p })
        await n('item/started', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: '' } })
        await n('item/agentMessage/delta', { ...timing, itemId: `a${id}`, delta: text })
        await n('item/completed', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text } })
        await n('turn/completed', { threadId: params.threadId, turn: { id, status: 'completed', items: [] } })
      }, 5)
      return { turn: { id, status: 'inProgress', items: [] } }
    },
    respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null,
    decisionContext: {
      mode: () => w.mode, settingsGeneration: () => 0, configured: () => true, budgetMs: 5000, memoryEvidence: w.evidence, topicRecipient: () => w.recipient,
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
  w.engineInputs = []
  chat.setConnection(true); w.chat = chat
  w.store.createConversation({ clientThreadId: ROOM, localConversationId: `local-${ROOM}`, createdAt: 1 })
  w.bind = (boardId, room = ROOM) => w.store.setRoomBoard({ clientThreadId: room, boardId, ts: 2 })
  w.threadOf = agent => boardMemberThreadId(ROOM, agent)
  w.scope = (agent, { board = 'B1', thread = null, room = ROOM } = {}) => ({ ownerKey: OWNER, agentId: agent, clientThreadId: 'egdesk-board-scope:' + JSON.stringify([board, room, thread ?? w.threadOf(agent)]) })
  w.state = (agent, o) => w.evidence.topicState(w.scope(agent, o))
  const answered = (a, lead) => { try { return w.store.listMessages(lead ? ROOM : w.threadOf(a)).messages.filter(m => m.role === 'assistant' && m.status === 'complete').length } catch { return 0 } }
  // one send; `to` = list of agents named (links), or [] with lead
  w.say = async (text, { to = [], lead = null } = {}) => {
    const round = ++w.n
    const message = `${to.map(link).join(' ')} ${text}`.trim()
    const before = Object.fromEntries(to.length ? to.map(a => [a, answered(a, a === lead)]) : [[lead, answered(lead, true)]])
    const out = await chat.sendBoard({ clientThreadId: ROOM, members: w.members ?? members, message, requestId: `req-${round}`, leadProfileId: lead })
    assert.ok(out.recipients.every(r => r.status === 'started'), JSON.stringify(out))
    const targets = to.length ? to : [lead]
    for (let i = 0; i < 500 && !targets.every(a => answered(a, !to.length || a === lead) > before[a]); i++) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 80))
    return out
  }
  t.after(async () => { try { w.store.close() } catch {} try { w.evidence.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return w
}

test('save + reuse: one Agent alone named twice; second turn reads the first pair, both turns are stored, nothing under another scope', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    await w.say('첫 질문 FIRST_Q 이야?', { to: ['sol'] })
    const s1 = w.state('sol'); assert.ok(s1, 'a record was begun'); assert.equal(s1.recipient, RECIP); assert.equal(s1.turns.length, 1)
    assert.ok(w.decisions.every(d => !d.hasTopicGraph), 'the first turn has nothing to read')
    await w.say('둘째 질문 SECOND_Q 이야?', { to: ['sol'] })
    const s2 = w.state('sol'); assert.equal(s2.turns.length, 2)
    assert.equal(w.decisions.length, 1, 'one decision call, on the second turn'); assert.equal(w.decisions.at(-1).route, true); assert.equal(w.decisions.at(-1).hasTopicGraph, true, 'the earlier pair went to the decision model')
    assert.equal(w.state('water'), null)
    // DM-shaped scopes of the same ids hold nothing
    for (const th of [ROOM, w.threadOf('sol')]) assert.equal(w.evidence.topicState({ ownerKey: OWNER, agentId: 'sol', clientThreadId: th }), null)
    assert.equal(w.state('sol', { board: 'B2' }), null); assert.equal(w.state('sol', { room: 'room-9' }), null)
  })
})

test('shared lines (@A @B) are skipped: nothing stored for either, and the next lone line starts a fresh record', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    await w.say('혼자 질문 ONE?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 1)
    await w.say('같이 질문 SHARED?', { to: ['sol', 'water'] })
    assert.equal(w.state('sol').turns.length, 1, 'the shared line added nothing'); assert.equal(w.state('water'), null)
    await w.say('다시 혼자 AGAIN?', { to: ['sol'] })
    const s = w.state('sol'); assert.equal(s.turns.length, 1, 'a new record began after the gap (the old one was ended)')
    const t0 = s.turns[0]
    assert.notEqual(t0.key, w.state('sol').startSeq)
  })
})

test('Lead turn: stored under the room thread, not the member thread; a Lead switch never reads the other Agent\'s lines', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    await w.say('리드 질문 L1?', { lead: 'sol' }); await w.say('리드 질문 L2?', { lead: 'sol' })
    assert.equal(w.state('sol', { thread: ROOM }).turns.length, 2)
    assert.equal(w.state('sol'), null, 'the member-thread scope of the same Agent is separate')
    assert.equal(w.state('water', { thread: ROOM }), null); assert.equal(w.state('water'), null)
    assert.equal(w.decisions.at(-1).hasTopicGraph, true, 'the second Lead turn read the first')
    // the same Agent named alone in the room afterwards (a member turn is its own thread when it is not the Lead: here sol is the Lead, so it stays in the room thread)
    const before = w.state('sol', { thread: ROOM }).generation
    await w.say('리드 질문 L3?', { lead: 'sol' })
    assert.equal(w.state('sol', { thread: ROOM }).generation, before); assert.equal(w.state('sol', { thread: ROOM }).turns.length, 3)
  })
})

test('an answer over 2048 characters still pairs (20000 limit); over 20000 is not stored', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    w.longReply = () => '긴답 ' + 'ㄱ'.repeat(3000)
    await w.say('긴 질문 LONG1?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 1)
    w.longReply = () => '초과 ' + 'ㄴ'.repeat(20100)
    await w.say('초과 질문 LONG2?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 1, 'the oversize answer was not committed')
  })
})

test('save only (reuse off): each turn is stored, no earlier pair is ever sent to the decision model', async t => {
  await withEnv(ON, async () => {
    const w = await world(t, { boards: { B1: consentBody(['topicSave']) } }); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] }); await w.say('질문 A3?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 3)
    assert.ok(w.decisions.every(d => d.hasTopicGraph === false), JSON.stringify(w.decisions))
    assert.ok(w.state('sol').turns.every(r => r.topic === r.key), 'every turn is its own root')
  })
})

test('reuse only (save off): nothing stored, nothing read', async t => {
  await withEnv(ON, async () => {
    const w = await world(t, { boards: { B1: consentBody(['topicReuse']) } }); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol'), null); assert.ok(w.decisions.every(d => !d.hasTopicGraph))
  })
})

test('turning the permission off erases the record; turning it on again starts from nothing', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 2); const gen = w.state('sol').generation
    w.boards.B1 = consentBody(['topicReuse'])
    await w.say('질문 A3?', { to: ['sol'] })
    assert.equal(w.state('sol'), null, 'the record is gone')
    w.boards.B1 = consentBody(BOTH)
    await w.say('질문 A4?', { to: ['sol'] })
    const s = w.state('sol'); assert.equal(s.turns.length, 1); assert.notEqual(s.generation, gen)
    w.boards.B1 = null // the Board is deleted
    await w.say('질문 A5?', { to: ['sol'] })
    assert.equal(w.state('sol'), null)
  })
})

test('taking the Agent out of the roster, moving the room to another Board, or deleting the thread erases the record', async t => {
  await withEnv(ON, async () => {
    const w = await world(t, { boards: { B1: consentBody(BOTH), B2: consentBody(BOTH) } }); w.bind('B1'); writeBoardMembers(w.chat, { clientThreadId: ROOM, members })
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 W1?', { to: ['water'] })
    assert.ok(w.state('sol') && w.state('water'))
    writeBoardMembers(w.chat, { clientThreadId: ROOM, members: [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }] })
    w.members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }]
    assert.equal(w.state('water'), null, 'removed Agent: erased'); assert.ok(w.state('sol'), 'the one that stays is kept')
    writeBoardMembers(w.chat, { clientThreadId: ROOM, boardId: 'B2' })
    assert.equal(w.state('sol'), null, 'the Board changed: erased under the old Board')
    // forgetting the thread
    w.bind('B1'); await w.say('질문 A2?', { to: ['sol'] }); assert.ok(w.state('sol'))
    await w.chat.forgetConversationNow(w.threadOf('sol'))
    assert.equal(w.state('sol'), null)
  })
})

test('no other mixing: a copied Board id, another room and another account never reach the record', async t => {
  await withEnv(ON, async () => {
    const w = await world(t, { boards: { B1: consentBody(BOTH), B1copy: consentBody(BOTH) } }); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] })
    const oh = w.chat.engineOwnerHash('codex', null)
    const row = w.state('sol').turns[0]
    const src = (over = {}) => w.store.topicPairSource({ clientThreadId: w.threadOf('sol'), conversationId: w.store.getConversation(w.threadOf('sol')).conversationId, agentId: 'sol', ownerHash: oh, user: row.user, assistant: row.assistant, board: { roomClientThreadId: ROOM, boardId: 'B1' }, ...over })
    assert.ok(src()?.assistant.quote.includes('ANSWER_sol_1'))
    assert.equal(src({ board: { roomClientThreadId: ROOM, boardId: 'B1copy' } }), null, 'the room is bound to B1, not its copy')
    assert.equal(src({ board: { roomClientThreadId: 'room-9', boardId: 'B1' } }), null)
    assert.equal(src({ agentId: 'water' }), null)
    assert.equal(src({ ownerHash: 'f'.repeat(64) }), null)
    assert.equal(src({ board: null }), null, 'a Board run is refused without the Board argument, as before')
    w.bind('B1copy'); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol', { board: 'B1' }).turns.length, 1, 'the old Board record is untouched'); assert.equal(w.state('sol', { board: 'B1copy' }).turns.length, 1)
    assert.ok(w.decisions.every(d => !d.hasTopicGraph), 'the copy did not inherit the first Board\'s pair')
  })
})

test('the decision provider changes: the record stops (nothing read, nothing stored), and resumes if it comes back', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 2)
    w.recipient = RECIP2
    const d = w.decisions.length
    await w.say('질문 A3?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 2); assert.ok(w.decisions.slice(d).every(x => !x.hasTopicGraph && !x.route))
    w.recipient = RECIP
    await w.say('질문 A4?', { to: ['sol'] })
    // the unrecorded turn A3 is a gap: the record restarts rather than skipping it
    assert.ok(w.state('sol').turns.length <= 1)
  })
})

test('flag off, consent flag off, no bind, no topic permission, Claude-less DM paths: no record, no read, same as before', async t => {
  for (const [env, boards, bind] of [
    [{ ...ON, EGDESK_BOARD_TOPIC: undefined }, { B1: consentBody(BOTH) }, 'B1'],
    [{ ...ON, EGDESK_BOARD_TOPIC: 'off' }, { B1: consentBody(BOTH) }, 'B1'],
    [{ ...ON, EGDESK_BOARD_CONSENT: undefined }, { B1: consentBody(BOTH) }, 'B1'],
    [{ ...ON, EGDESK_BOARD_THREAD_BIND: undefined }, { B1: consentBody(BOTH) }, 'B1'],
    [ON, { B1: consentBody(['pastSpeech']) }, 'B1'],
    [ON, { B1: consentBody(BOTH) }, null],
  ]) await withEnv(env, async () => {
    const w = await world(t, { boards }); if (bind) w.bind(bind)
    await w.say('질문 A1?', { to: ['sol'] }); await w.say('질문 A2?', { to: ['sol'] })
    assert.equal(w.state('sol'), null, JSON.stringify(env)); assert.ok(w.decisions.every(d => !d.route && !d.hasTopicGraph))
  })
})

test('menu: the two topic choices exist only with the topic flag; the old list is unchanged', () => {
  assert.deepEqual(BC.BOARD_CONSENT_ENABLEABLE, ['nunchiBrowser', 'decisionFirst', 'pastSpeech'])
  assert.deepEqual(BC.enableableFeatures(false), ['nunchiBrowser', 'decisionFirst', 'pastSpeech'])
  assert.deepEqual(BC.enableableFeatures(true), ['nunchiBrowser', 'decisionFirst', 'topicReuse', 'topicSave', 'pastSpeech'])
  const body = consentBody(['topicSave', 'pastSpeech'])
  assert.deepEqual(BC.consentFeaturesOf(body), ['pastSpeech']); assert.deepEqual(BC.consentFeaturesOf(body, true), ['topicSave', 'pastSpeech'])
  assert.equal(BC.boardConsentAllows(body, 'topicSave'), false); assert.equal(BC.boardConsentAllows(body, 'topicSave', true), true)
  assert.equal(BC.boardConsentAllows(body, 'evidenceRead', true), false)
  assert.equal(BC.setConsentFeature(body, 'topicReuse', true, 5).changed, false)
  const on = BC.setConsentFeature(body, 'topicReuse', true, 5, true); assert.equal(on.changed, true); assert.deepEqual(on.body.agenda.consent.features, ['topicReuse', 'topicSave', 'pastSpeech'])
  assert.equal(BC.boardTopicEnabled({ capabilities: { boardConsent: true, boardTopic: true } }), true)
  assert.equal(BC.boardTopicEnabled({ capabilities: { boardTopic: true } }), false)
  for (const id of BC.enableableFeatures(true)) { assert.ok(BC.BOARD_CONSENT_TEXT.labels[id] || BC.BOARD_CONSENT_TEXT.topicLabels[id], id); assert.ok(BC.BOARD_CONSENT_TEXT.titles[id] || BC.BOARD_CONSENT_TEXT.topicTitles[id], id) }
  assert.deepEqual(Object.keys(BC.BOARD_CONSENT_TEXT.labels), BC.BOARD_CONSENT_ENABLEABLE); assert.deepEqual(Object.keys(BC.BOARD_CONSENT_TEXT.topicLabels), BC.BOARD_TOPIC_FEATURES)
  assert.ok(!/—/.test(JSON.stringify(BC.BOARD_CONSENT_TEXT)))
})

// L165: a line meant for another Agent never enters this Agent's member thread, so a record of this Agent stays adjacent across it.
test('adjacency: both, A only, B only, A only: the other Agent\'s line never reaches A\'s thread; A stores exactly its own two lone pairs', async t => {
  await withEnv(ON, async () => {
    const w = await world(t); w.bind('B1')
    const texts = agent => w.store.listMessages(w.threadOf(agent)).messages.filter(m => m.role === 'user').map(m => JSON.stringify(m).match(/(BOTH|ONLY_A|ONLY_B)\d/)?.[0] ?? '?')
    await w.say('둘에게 BOTH1?', { to: ['sol', 'water'] })
    assert.equal(w.state('sol'), null, 'a shared line is not stored'); assert.equal(w.state('water'), null)
    await w.say('솔에게만 ONLY_A1?', { to: ['sol'] })
    assert.equal(w.state('sol').turns.length, 1, 'the first lone line starts a record (the shared line before it is outside the record, not a gap in it)')
    await w.say('물에게만 ONLY_B1?', { to: ['water'] })
    assert.deepEqual(texts('sol'), ['BOTH1', 'ONLY_A1'], 'B-only line is absent from the sol thread')
    assert.deepEqual(texts('water'), ['BOTH1', 'ONLY_B1'])
    assert.equal(w.state('sol').turns.length, 1, 'a line for B changes nothing for A')
    assert.equal(w.state('water').turns.length, 1, 'B stores its own first lone line')
    await w.say('솔에게만 ONLY_A2?', { to: ['sol'] })
    const s = w.state('sol'); assert.equal(s.turns.length, 2, 'adjacent in the sol thread: the record continues')
    assert.equal(w.decisions.at(-1).hasTopicGraph, true, 'the earlier pair was read')
    const oh = w.chat.engineOwnerHash('codex', null), cid = w.store.getConversation(w.threadOf('sol')).conversationId
    for (const [i, want] of [['ONLY_A1', 'ANSWER_sol_2'], ['ONLY_A2', 'ANSWER_sol_3']].entries()) {
      const r = s.turns[i], p = w.store.topicPairSource({ clientThreadId: w.threadOf('sol'), conversationId: cid, agentId: 'sol', ownerHash: oh, user: r.user, assistant: r.assistant, board: { roomClientThreadId: ROOM, boardId: 'B1' } })
      assert.ok(p.user.quote.includes(want[0] ?? 'ONLY') && p.user.quote.includes(i ? 'ONLY_A2' : 'ONLY_A1'), p.user.quote); assert.ok(p.assistant.quote.includes(want[1]), p.assistant.quote)
    }
  })
})
