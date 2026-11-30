// Round k (L87, flag EGDESK_BOARD_CONSENT): 'pastSpeech' on a Board = speech keyed (Board, room, Agent).
// Real: CodexChatRuntime.sendBoard (two members), chat SQLite (Board room + member threads), MemoryEvidenceStore, collectDecisionCandidates.
// Synthetic: native transport (codex wire), decision model, Desk Board bodies. No network/CLI/accounts.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, chmod } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { CodexChatRuntime, boardMemberThreadId } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'

const OWNER = 'codex:synthetic:board-speech', ROOM = 'room-1'
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }, { kind: 'agent', profileId: 'water', label: '물결', role: 'member' }]
const ASK = '[@솔빛](agent://sol) [@물결](agent://water)'
const SAYS = { sol: 'SOL_ONLY_ALPHA 솔빛의 답이에요.', water: 'WATER_ONLY_BETA 물결의 답이에요.' }
const ENV = ['EGDESK_BOARD_CONSENT', 'EGDESK_BOARD_THREAD_BIND']
const withEnv = async (values, fn) => {
  const old = Object.fromEntries(ENV.map(k => [k, process.env[k]]))
  for (const k of ENV) { if (values[k] === undefined) delete process.env[k]; else process.env[k] = values[k] }
  try { return await fn() } finally { for (const k of ENV) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k] } }
}
const consentBody = features => ({ version: 1, agenda: { id: 'b', title: 'b', ...(features ? { consent: { features, grantedAt: 1 } } : {}) }, cards: [], shapes: [] })

async function world(t, { boards = { B1: consentBody(['pastSpeech']) } } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-board-speech-')); await chmod(dir, 0o700)
  const w = { dir, n: 0, turnN: 0, threads: 0, agentOf: new Map(), collected: [], boards, mode: 'on', clock: 1_000_000 }
  w.captures = new ImmutableContextStore({ dataDir: path.join(dir, 'state'), allowedRoots: [dir], now: () => w.clock })
  w.evidence = new MemoryEvidenceStore({ dataDir: path.join(dir, 'state'), captures: w.captures, now: () => w.clock })
  w.store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic-board-speech' })
  const chat = new CodexChatRuntime({
    now: () => w.clock, store: w.store, requireStore: true, getOwnerKey: () => OWNER, profiles, resolveProjectWorkspace: async () => null,
    request: async (method, params) => {
      if (method === 'thread/start') { const id = `thread-${++w.threads}`; w.agentOf.set(id, /You are (\w+)/.exec(params.developerInstructions || '')?.[1]); return { thread: { id }, cwd: '/work', model: 'synthetic' } }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
      if (method === 'config/read') return { config: { developer_instructions: null } }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
      const id = `turn-${++w.turnN}`, text = SAYS[w.agentOf.get(params.threadId)] ?? 'unknown'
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
      mode: () => w.mode, settingsGeneration: () => 0, configured: () => true, budgetMs: 5000, memoryEvidence: w.evidence, topicRecipient: () => null,
      placeSource: () => ({ board: id => (w.boards[id] ? { head: { body: w.boards[id] } } : null) }),
      client: { model: 'synthetic-decision', async decide(request) {
        const answers = {}
        for (const q of request.questions) {
          if (q.type === 'predicate') answers[q.name] = { type: 'predicate', probability: /^rel_/.test(q.name) ? 0.97 : 0.02 }
          else {
            const pick = /^speech_source_/.test(q.name) ? 'unknown' : /^speech_form_/.test(q.name) ? 'question' : /^speech_time_/.test(q.name) ? 'unknown' : q.name === 'time_intent' ? 'present' : 'answer'
            answers[q.name] = { type: 'choice', choice: pick, confidence: 0.97, probabilities: [{ value: pick, probability: 0.97 }, { value: pick === 'unused' ? 'x' : 'unused', probability: 0.02 }] }
          }
        }
        return { answers, model: 'synthetic-decision', usage: { inputTokens: 1 }, latencyMs: 1 }
      } },
      collect: async ({ body, context, memoryEvidenceFor, speech }) => {
        const list = (await collectDecisionCandidates({ body, clientThreadId: context.clientThreadId, excludeMessageId: context.localMessageId, chatStore: w.store, memoryEvidenceFor, speech })).candidates
        let loaded = null
        try { const c = speech?.candidate(); loaded = c ? { title: c.title, text: c.loadText() } : null } catch { loaded = null }
        w.collected.push({ agent: context.profileRun?.binding?.profileId, round: w.n, hasSpeech: !!speech, loaded, ids: list.map(c => c.id) })
        return list
      } },
  })
  chat.setConnection(true); w.chat = chat
  w.store.createConversation({ clientThreadId: ROOM, localConversationId: `local-${ROOM}`, createdAt: 1 })
  w.bind = boardId => w.store.setRoomBoard({ clientThreadId: ROOM, boardId, ts: 2 })
  w.threadOf = agent => boardMemberThreadId(ROOM, agent) // both are members here: each has its own thread
  w.scope = (agent, boardId = 'B1') => ({ ownerKey: OWNER, agentId: agent, clientThreadId: 'egdesk-board-scope:' + JSON.stringify([boardId, ROOM]) })
  // one Board message to both members; wait until both have answered
  w.ask = async (text, { lead = null } = {}) => {
    const round = ++w.n
    const out = await chat.sendBoard({ clientThreadId: ROOM, members, message: `${ASK} ${text}`, requestId: `req-${round}`, leadProfileId: lead })
    assert.deepEqual(out.recipients.map(r => r.status), ['started', 'started'], JSON.stringify(out))
    const answered = a => w.store.listMessages(w.threadOf(a)).messages.filter(m => m.role === 'assistant' && m.status === 'complete').length
    for (let i = 0; i < 500 && !(answered('sol') >= round && answered('water') >= round); i++) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 60))
    return out
  }
  t.after(async () => { try { w.store.close() } catch {} try { w.evidence.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return w
}
const lastOf = (w, agent) => w.collected.filter(c => c.agent === agent).at(-1)

test('consent + bound Board: each member reuses only its own earlier lines and the person\'s lines to it; two members answering one message never mix', async t => {
  await withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await world(t); w.bind('B1')
    await w.ask('첫 질문 FIRST_Q 이야?')
    await w.ask('둘째 질문 SECOND_Q 이야?')
    for (const [me, other] of [['sol', 'water'], ['water', 'sol']]) {
      const c = lastOf(w, me)
      assert.ok(c.hasSpeech, `${me} has a speech source in a consenting Board`)
      assert.equal(c.loaded?.title, '이 Board에서 허용한 이 Agent의 최근 발언')
      assert.ok(c.loaded.text.includes(SAYS[me]), `${me} reuses its own earlier answer`)
      assert.ok(c.loaded.text.includes('FIRST_Q'), 'and what the person said to it')
      assert.ok(!c.loaded.text.includes(SAYS[other]), `${me} never reuses ${other}'s answer as its own`)
      const parsed = JSON.parse(c.loaded.text)
      assert.deepEqual([...new Set(parsed.utterances.map(u => u.speaker))].sort(), ['this-Agent', 'user-in-this-Board-Thread'])
    }
    // records are kept per (Board, room, Agent): two separate scopes, nothing under a DM-shaped scope of the same Agent
    const gens = ['sol', 'water'].map(a => w.evidence.speechGrant(w.scope(a)))
    assert.ok(gens[0] && gens[1] && gens[0] !== gens[1])
    for (const a of ['sol', 'water']) {
      const refs = w.evidence.recentSpeech(w.scope(a), w.evidence.speechGrant(w.scope(a)))
      assert.deepEqual([...new Set(refs.map(r => r.role))].sort(), ['assistant', 'user'])
      assert.equal(w.evidence.speechConsentState({ ownerKey: OWNER, agentId: a, clientThreadId: ROOM }), false, 'the DM-shaped scope of the same room id is untouched')
      assert.equal(w.evidence.speechConsentState({ ownerKey: OWNER, agentId: a, clientThreadId: w.threadOf(a) }), false)
    }
  })
})

test('store: a line is accepted only for the Agent whose run wrote it, in its own room and Board', async t => {
  await withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await world(t); w.bind('B1')
    await w.ask('질문 Q1 이야?')
    const ownerHash = createHash('sha256') // the runtime's own digest of the account key
    void ownerHash
    const oh = w.chat.engineOwnerHash('codex', null)
    const refs = a => w.evidence.recentSpeech(w.scope(a), w.evidence.speechGrant(w.scope(a)))
    const solAnswer = refs('sol').find(r => r.role === 'assistant'), waterAnswer = refs('water').find(r => r.role === 'assistant')
    assert.ok(solAnswer && waterAnswer)
    const src = (agent, ref, over = {}) => w.store.boardSpeechSource({ clientThreadId: w.threadOf(agent), roomClientThreadId: ROOM, boardId: 'B1', agentId: agent, ownerHash: oh, localMessageId: ref.localMessageId, role: ref.role, seq: ref.seq, ...over })
    assert.equal(src('sol', solAnswer)?.quote, SAYS.sol)
    assert.equal(src('water', waterAnswer)?.quote, SAYS.water)
    assert.equal(src('sol', solAnswer, { agentId: 'water' }), null, 'another Agent cannot claim the line')
    assert.equal(src('water', waterAnswer, { agentId: 'sol' }), null)
    assert.equal(src('sol', solAnswer, { boardId: 'B2' }), null, 'a room bound elsewhere')
    assert.equal(src('sol', solAnswer, { roomClientThreadId: 'room-9' }), null, 'another room')
    assert.equal(src('sol', solAnswer, { ownerHash: 'f'.repeat(64) }), null, 'another account')
    assert.equal(src('sol', waterAnswer, { clientThreadId: w.threadOf('water'), agentId: 'sol' }), null, 'water\'s line under sol\'s name')
    w.bind('B2')
    assert.equal(src('sol', solAnswer), null, 'after the room moves to another Board, the old Board key reads nothing')
  })
})

test('another Board never inherits: rebinding the room starts from nothing, and the first Board keeps its own record', async t => {
  await withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await world(t, { boards: { B1: consentBody(['pastSpeech']), B2: consentBody(['pastSpeech']), B3: consentBody(['decisionFirst']) } })
    w.bind('B1'); await w.ask('질문 Q1 이야?')
    const b1 = w.evidence.recentSpeech(w.scope('sol', 'B1'), w.evidence.speechGrant(w.scope('sol', 'B1'))).length
    assert.ok(b1 >= 2)
    w.bind('B2'); await w.ask('질문 Q2 이야?')
    assert.ok(!lastOf(w, 'sol').loaded?.text.includes(SAYS.sol) || !lastOf(w, 'sol').loaded.text.includes('Q1'), 'B2 does not see what was said under B1')
    assert.equal(w.evidence.recentSpeech(w.scope('sol', 'B1'), w.evidence.speechGrant(w.scope('sol', 'B1'))).length, b1, 'B1 record unchanged while the room is on B2')
    w.bind('B3'); await w.ask('질문 Q3 이야?') // B3 consents to something else only
    assert.equal(lastOf(w, 'sol').hasSpeech, false)
    assert.equal(w.evidence.speechGrant(w.scope('sol', 'B3')), null)
  })
})

test('no consent, a Board without the field, an unbound room, or the flag off: no speech source and nothing stored (as before)', async t => {
  for (const [env, boards, bind] of [
    [{ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, { B1: consentBody() }, 'B1'],
    [{ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, { B1: consentBody(['nunchiBrowser', 'decisionFirst']) }, 'B1'],
    [{ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, { B1: consentBody(['pastSpeech']) }, null],
    [{ EGDESK_BOARD_CONSENT: 'on' }, { B1: consentBody(['pastSpeech']) }, 'B1'],
    [{ EGDESK_BOARD_CONSENT: undefined, EGDESK_BOARD_THREAD_BIND: 'on' }, { B1: consentBody(['pastSpeech']) }, 'B1'],
    [{ EGDESK_BOARD_CONSENT: 'off', EGDESK_BOARD_THREAD_BIND: 'on' }, { B1: consentBody(['pastSpeech']) }, 'B1'],
  ]) await withEnv(env, async () => {
    const w = await world(t, { boards }); if (bind) w.bind(bind)
    await w.ask('질문 Q1 이야?'); await w.ask('질문 Q2 이야?')
    for (const c of w.collected) { assert.equal(c.hasSpeech, false, JSON.stringify(env)); assert.equal(c.loaded, null) }
    for (const a of ['sol', 'water']) for (const b of ['B1', 'B2']) assert.equal(w.evidence.speechGrant(w.scope(a, b)), null)
  })
})

test('revoking the consent erases the record; consenting again starts from nothing', async t => {
  await withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, async () => {
    const w = await world(t); w.bind('B1')
    await w.ask('질문 Q1 이야?')
    const before = w.evidence.speechGrant(w.scope('water'))
    assert.ok(before)
    w.boards.B1 = consentBody() // the person turns it off on the Board screen
    await w.ask('질문 Q2 이야?')
    assert.equal(w.evidence.speechGrant(w.scope('water')), null, 'the record is gone')
    assert.equal(lastOf(w, 'water').hasSpeech, false)
    w.boards.B1 = consentBody(['pastSpeech'])
    await w.ask('질문 Q3 이야?')
    const after = w.evidence.speechGrant(w.scope('water'))
    assert.ok(after && after !== before, 'a new generation')
    assert.ok(!lastOf(w, 'water').loaded?.text.includes('Q1'), 'nothing from before the revoke comes back')
  })
})

test('a member\'s turn finds its room through context.board.roomClientThreadId (the shape live turns have)', () => {
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, store: { getRoomBoard: id => ({ room: 'B1' })[id] ?? null } })
  const member = { board: { roomClientThreadId: 'room', profileId: 'p2', reason: 'mentioned' }, clientThreadId: boardMemberThreadId('room', 'p2') }
  return withEnv({ EGDESK_BOARD_THREAD_BIND: 'on' }, () => {
    assert.equal(chat.boundBoardOf({ board: { roomClientThreadId: 'room' } }), 'B1')
    assert.equal(chat.boundBoardOf(member), 'B1')
    assert.equal(chat.boundBoardOf({ board: { room: 'room' } }), 'B1', 'the older field name still works')
  })
})
