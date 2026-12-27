// An Agent's own memory was forgotten by talk while the memory everyone reads holds the same value: the person is asked, and only a clear yes removes it there too.
// Flags EGDESK_MEMBRAIN_ONTOLOGY + EGDESK_MEMBRAIN_AUTO + EGDESK_ONTOLOGY_AGENT_SCOPE. Fake decision client, fake engine, throwaway stores only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import * as auto from './egdesk-membrain-auto.mjs'
import * as scopes from './egdesk-ontology-agent-scope.mjs'
import { registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

const { memoryActionResultBlock, MEMBRAIN_AUTO_TEXT } = auto
const QUESTION = '모두가 읽는 기억에도 있습니다. 거기서도 지울까요?'
const ASKED = `제 기억에서 지웠습니다. ${QUESTION}`
const VALUE = '금고 번호는 4821이야', FORGET = '지안아, 금고 번호 잊어 줘', YES = '네', NO = '아니, 거기는 그대로 둬', ELSE = '오늘 일정 알려 줘'
const A = { profileId: 'agent-a', label: '지안' }, B = { profileId: 'agent-b', label: '도윤' }
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.96) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const turn = (n, conversationId = 'conv-a') => ({ conversationId, runId: `run-${n}`, answerId: `ans-${n}` })
const waitJob = async (m, jobId) => { for (let i = 0; i < 400; i++) { const job = m.job(jobId); if (job && job.status !== 'running') return job; await new Promise(resolve => setTimeout(resolve, 5)) } throw new Error('job did not finish') }

const said = (id, text, extra = {}) => ({ id, role: 'assistant', text, phase: 'final_answer', status: 'complete', ...extra })
// send(): one message of the person and the answer to it. answer: the words of that answer (by itself the engine asks what it was told to ask), what else its run says, or null when there was none.
// followup: what the model answers to the new question, by the words of the message (a string, { value, confidence } or an Error). intents: a message that states a fact ('record'), takes the last record back ('cancel') or asks to forget ('forbid').
function rig(t, { common = VALUE, own = VALUE, agentScope = true, followup = { [YES]: 'delete_common', [NO]: 'keep' }, intents = {}, options = {}, agentOf = null, storeOptions = {} } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-shared-forbid-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite'), ...storeOptions })
  store.importGraph({ schemaVersion: 1, nodes: [{ id: 'safe', label: '금고', type: 'concept_handle' }, { id: 'van', label: '운송 차량', type: 'concept_handle' }], edges: [], snapshots: [], occurrences: [], referenceEdges: [] })
  t.after(() => { try { store.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  let n = 0
  const say = (text, agent = null, extra = {}) => store.applyFactNote({ aboutConceptId: 'safe', label: '금고 · 사실', text, scope: agent ? { agentProfileId: agent.profileId, agentLabel: agent.label } : null, provenance: { confirmationId: `c${++n}`, auto: true }, ...extra })
  const commonFact = common === null ? null : say(common), ownFact = own === null ? null : say(own, A)
  const calls = [], writes = [], runs = [], state = { fail: null, now: 1_000_000, resting: false }
  const answersOf = { membrain_forbid_intent: message => (message === FORGET || intents[message] === 'forbid' ? 'forbid' : 'none'), membrain_shared_forbid: message => followup[message] ?? 'other', membrain_correction: message => (intents[message] === 'cancel' ? 'cancel' : 'keep'),
    membrain_fact_kind: message => (intents[message] === 'record' ? 'fact' : 'other') }
  const client = { decide: async request => {
    calls.push(structuredClone({ input: request.input, questions: request.questions }))
    const message = String(request.input).split('Message:\n').at(-1).split('\n')[0], answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(item => item.value)
      let said = answersOf[q.name]?.(message) ?? (q.name === 'membrain_forbid_target' ? values.find(value => value !== '목록에 없음') ?? '목록에 없음' : q.name === 'statement' ? 'neither' : values[0])
      if (said instanceof Error) throw said
      if (typeof said === 'string') said = { value: said }
      answers[q.name] = choice(said.value, said.confidence)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
  } }
  const watched = new Proxy(store, { get(target, prop) {
    if (prop === 'applyMemoryForbid') return args => { writes.push(structuredClone(args)); if (state.fail?.(args)) throw Object.assign(new Error('refused'), { code: 'ONTOLOGY_STORE_CORRUPT' }); return target.applyMemoryForbid(args) }
    return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop]
  } })
  const m = createMembrainOntology({ enabled: () => true, auto: () => true, factsEnabled: () => true, agentScope: () => agentScope, agentOf: agentOf ?? (() => A), store: () => watched, client, now: () => state.now, fallbackActive: () => state.resting, runsOf: id => runs.filter(run => run.conversationId === id), ...options })
  let sent = 0
  const answered = (requestId, runId, answer = ASKED, conversationId = 'conv-a') => runs.push({ conversationId, runId, requestId, status: 'completed', stopRequested: false,
    ...(typeof answer === 'string' ? { messages: [said('a1', answer)] } : { messages: [said('a1', ASKED)], ...answer }) })
  const send = async (message, { conversationId = 'conv-a', agent = A, answer, ...extra } = {}) => {
    const id = ++sent, out = await m.handlePreTurn({ message, turn: turn(id, conversationId), requestId: `req-${id}`, agent, ...extra })
    if (answer !== null) answered(`req-${id}`, `run-${id}`, answer ?? (out?.contextBlock?.includes(QUESTION) ? ASKED : '네.'), conversationId)
    return out
  }
  const asked = () => calls.filter(call => call.questions.some(q => q.name === 'membrain_shared_forbid'))
  const has = fact => store.readGraph().nodes.some(node => node.id === fact.nodeId)
  return { store, m, say, send, answered, runs, calls, asked, writes, state, commonFact, ownFact, has }
}

test('which common facts say the same: the same thing and the same value, however it was written; never another thing, an old value or a record of an Agent', t => {
  const r = rig(t, { common: null, own: '금고 번호는  AB-4821이야' })
  const same = extra => scopes.sameCommonFactIds(r.store.readGraph(), [r.ownFact.nodeId, ...(extra ?? [])])
  assert.deepEqual(same(), [])
  const plain = r.say(' 금고 번호는 ＡＢ-4821이야. ')
  assert.deepEqual(same(), [plain.nodeId], 'full-width letters, spaces, capitals and the closing dot do not make another value')
  const shown = r.say('번호 바뀌었어, AB-4821로', null, { displayFact: '금고 번호는 ab-4821이야' })
  assert.deepEqual(same(), [plain.nodeId, shown.nodeId])
  r.say('금고 번호는 AB-4822이야'); r.say('금고 번호는 AB-4821이야', B)
  r.say('금고 번호는 AB-4821이야', null, { aboutConceptId: 'van', label: '운송 차량 · 사실' })
  assert.deepEqual(same(), [plain.nodeId, shown.nodeId], 'another value, another Agent and another thing are not the same memory')
  // An Agent's new thing is a concept of its own; the common one of that name is made separately. The person means one thing.
  const label = '창고 열쇠', body = `# ${label}\n\n열쇠`, text = '열쇠는 경비실에 있어'
  const mine = r.say(text, A, { aboutConceptId: undefined, newConcept: { label, body } }), everyones = r.say(text, null, { aboutConceptId: undefined, newConcept: { label: '창고열쇠', body } })
  assert.notEqual(mine.aboutConceptId, everyones.aboutConceptId)
  assert.deepEqual(scopes.sameCommonFactIds(r.store.readGraph(), [mine.nodeId]), [everyones.nodeId])
  // a common fact asks for nothing, a corrected or forgotten one is not standing
  assert.deepEqual(scopes.sameCommonFactIds(r.store.readGraph(), [plain.nodeId]), [])
  const now = r.say('금고 번호는 1111이야', null, { conflict: { mode: 'replace', priors: [{ id: plain.nodeId, source: null }] } })
  r.store.applyMemoryForbid({ factId: shown.nodeId })
  assert.deepEqual(same(), []); assert.ok(r.has(now))
  assert.deepEqual([null, {}, { nodes: null }].map(graph => scopes.sameCommonFactIds(graph, ['x'])), [[], [], []])
  for (const none of [undefined, null, []]) assert.deepEqual(scopes.sameCommonFactIds(r.store.readGraph(), none), [])
})

test('forgetting in an Agent\'s talk removes that Agent\'s own memory only and has the person asked about the memory everyone reads', async t => {
  const r = rig(t), told = []
  const out = await r.send(FORGET, { onForgetRead: value => told.push(value) })
  assert.equal(out.status, 'forbidden'); assert.equal(out.targetId, r.ownFact.nodeId); assert.deepEqual(told, [null])
  assert.equal(r.has(r.ownFact), false); assert.equal(r.has(r.commonFact), true)
  assert.deepEqual(r.writes, [{ factId: r.ownFact.nodeId, scope: { agentProfileId: A.profileId }, provenance: { turn: turn(1) } }])
  assert.equal(MEMBRAIN_AUTO_TEXT.sharedForbid, QUESTION)
  assert.equal(out.contextBlock.split(`"${QUESTION}"`).length, 2, 'the question itself, once, word for word')
  assert.match(out.contextBlock, /everyone reads.*NOT removed/s); assert.match(out.contextBlock, /do not say or imply/i)
  assert.equal(out.contextBlock.includes('4821'), false); assert.equal(r.asked().length, 0)
  // the same send again (it failed on its way): the same words to the engine, and it is no answer to its own question
  const count = r.calls.length, again = await r.m.handlePreTurn({ message: FORGET, turn: turn(1), requestId: 'req-1', agent: A })
  assert.equal(again.contextBlock.includes(QUESTION), true); assert.equal(r.calls.length, count); assert.equal(r.has(r.commonFact), true)
  // after the answer the receipt is the one it always was
  const post = await r.m.propose({ message: FORGET, turn: turn(1) })
  assert.equal(post.status, 'reverted'); assert.equal(post.forbidden, true); assert.equal(post.receiptText, MEMBRAIN_AUTO_TEXT.reverted); assert.equal(r.calls.length, count)
  assert.equal((await r.send(YES)).status, 'forbidden', 'neither of them used the question up'); assert.equal(r.has(r.commonFact), false)
})

test('yes: the common memory goes too, once, and is told as carried out', async t => {
  const r = rig(t), told = []
  await r.send(FORGET)
  const out = await r.send(YES, { onForgetRead: value => told.push(value) })
  assert.deepEqual([out.status, out.action, out.targetId], ['forbidden', 'forbid', r.commonFact.nodeId])
  assert.equal(out.contextBlock, memoryActionResultBlock({ status: 'forbidden', action: 'forbid', summary: '금고' })); assert.deepEqual(told, [null])
  assert.deepEqual(r.writes[1], { factId: r.commonFact.nodeId, scope: null, provenance: { turn: turn(2), confirmedByPerson: true, sharedForbidConfirmed: true } })
  assert.equal(r.has(r.commonFact), false); assert.equal(r.store.integrity().ok, true)
  assert.equal(JSON.stringify(r.store.readGraph()).includes('4821'), false)
  // the question: the safe answer first, the words the person was asked, the message, nothing of the value
  const [question] = r.asked()
  assert.equal(r.asked().length, 1); assert.deepEqual(question.questions[0].choices.map(item => item.value), ['other', 'keep', 'delete_common'])
  assert.ok(question.input.includes(QUESTION)); assert.ok(question.input.endsWith(`Message:\n${YES}`)); assert.equal(question.input.includes('4821'), false)
  // the reading after the answer takes what was decided: no further question, no further write
  const count = r.calls.length, post = await r.m.propose({ message: YES, turn: turn(2) })
  assert.deepEqual([post.status, post.forbidden, post.receiptText], ['reverted', true, MEMBRAIN_AUTO_TEXT.reverted])
  assert.deepEqual(await r.m.propose({ message: YES, turn: turn(2) }), post, 'the same answer drawn again'); assert.equal(r.calls.length, count); assert.equal(r.writes.length, 2)
  // the same send again
  assert.equal((await r.m.handlePreTurn({ message: YES, turn: turn(2), requestId: 'req-2', agent: A })).status, 'forbidden'); assert.equal(r.writes.length, 2)
})

test('no: the common memory stays, and that is told', async t => {
  const r = rig(t), told = []
  await r.send(FORGET)
  const out = await r.send(NO, { onForgetRead: value => told.push(value) })
  assert.equal(out.status, 'shared_kept'); assert.equal(out.contextBlock, memoryActionResultBlock({ status: 'shared_kept', summary: '금고' }))
  assert.match(out.contextBlock, /everyone reads.*left as it is/s); assert.doesNotMatch(out.contextBlock, /FAILED|succeeded/)
  assert.deepEqual(told, [null], 'not a request to forget'); assert.equal(r.has(r.commonFact), true); assert.equal(r.writes.length, 1)
  const count = r.calls.length, post = await r.m.propose({ message: NO, turn: turn(2) })
  assert.deepEqual([post.status, post.reason, post.receiptText], ['none', 'shared_forbid_kept', undefined]); assert.equal(r.calls.length, count)
  assert.equal((await r.m.handlePreTurn({ message: NO, turn: turn(2), requestId: 'req-2', agent: A })).status, 'shared_kept')
  await r.send(YES); assert.equal(r.asked().length, 1, 'answered: a later yes is about something else'); assert.equal(r.has(r.commonFact), true)
})

test('anything but a clear yes removes nothing and ends the question; the message then goes the way it always did', async t => {
  const down = new Error('down')
  for (const [name, said, told] of [['about something else', 'other', false], ['not sure enough', { value: 'delete_common', confidence: 0.6 }, true], ['no such answer', 'yes', false], ['no answer', down, true]]) {
    const r = rig(t, { followup: { [ELSE]: said, [YES]: 'delete_common' } })
    await r.send(FORGET)
    const before = JSON.stringify(r.store.readGraph()), out = await r.send(ELSE)
    assert.equal(JSON.stringify(r.store.readGraph()), before, name); assert.equal(r.writes.length, 1, name)
    assert.deepEqual(r.calls.slice(-1)[0].questions.map(q => q.name), ['membrain_forbid_intent'], `${name}: read as any other message`)
    // it may have been a yes nobody could read: the engine is told that nothing was removed
    if (told) { assert.equal(out.status, 'shared_unclear', name); assert.match(out.contextBlock, /NOT removed/); assert.match(out.contextBlock, /do not say or imply/i) } else assert.equal(out, null, name)
    await r.send(YES); assert.equal(r.asked().length, 1, `${name}: asked once`); assert.equal(r.has(r.commonFact), true, name)
  }
  // the stand-in decision model is not trusted with forgetting
  const r = rig(t); await r.send(FORGET); r.state.resting = true
  assert.equal((await r.send(YES)).status, 'shared_unclear'); assert.equal(r.asked().length, 0); r.state.resting = false
  await r.send(YES); assert.equal(r.asked().length, 0); assert.equal(r.has(r.commonFact), true)
  // what the usual reading finds in the message counts first
  const more = '그거 말고 납품 일정도 잊어 줘', other = rig(t, { followup: { [more]: down }, intents: { [more]: 'forbid' } }); await other.send(FORGET)
  assert.equal((await other.send(more)).status, 'forbid_failed'); assert.equal(other.has(other.commonFact), true)
})

test('the same request typed again (the first answer never came) is not a yes: the person is asked again', async t => {
  const r = rig(t, { followup: { [FORGET]: 'delete_common', [YES]: 'delete_common' } }); await r.send(FORGET); r.state.now += 9 * 60_000
  const again = await r.send(FORGET)
  assert.equal(again.status, 'forbidden'); assert.ok(again.contextBlock.includes(QUESTION)); assert.equal(r.asked().length, 0); assert.equal(r.writes.length, 1); assert.equal(r.has(r.commonFact), true)
  assert.match(auto.SHARED_FORBID_QUESTION, /only repeats the request/, 'said in other words: the model is told so')
  r.state.now += 9 * 60_000; assert.equal((await r.send(YES)).status, 'forbidden', 'ten minutes from when it was asked last')
  // the answer that counts is the one to the request typed last
  const late = rig(t); await late.send(FORGET, { answer: { status: 'failed' } }); await late.send(FORGET); assert.equal((await late.send(YES)).status, 'forbidden'); assert.equal(late.has(late.commonFact), false)
  const lost = rig(t); await lost.send(FORGET); await lost.send(FORGET, { answer: { status: 'interrupted' } }); assert.equal((await lost.send(YES)).status, 'shared_unclear'); assert.equal(lost.has(lost.commonFact), true)
})

test('only the very next message of that conversation, to that Agent, within ten minutes', async t => {
  const untouched = async (name, between, { conversationId = 'conv-a', agent = A } = {}) => {
    const r = rig(t); await r.send(FORGET); await between(r)
    const out = await r.send(YES, { conversationId, agent })
    assert.equal(r.asked().length, 0, name); assert.equal(out, null, name); assert.equal(r.writes.length, 1, name); assert.equal(r.has(r.commonFact), true, name)
    return r
  }
  const nothing = async () => {}
  await untouched('ten minutes', async r => { r.state.now += 10 * 60_000 })
  const live = rig(t); await live.send(FORGET); live.state.now += 10 * 60_000 - 1; assert.equal((await live.send(YES)).status, 'forbidden')
  await untouched('a message too long to be read', async r => { await r.send('가'.repeat(4001)) })
  await untouched('an answer that came without a reading before it (a web Card message)', async r => { await r.m.propose({ message: ELSE, turn: turn(7) }) })
  await untouched('the conversation was deleted', async r => { registerConversationForgetters({ onForgetConversation: (name, forget) => forget({ conversationIds: ['conv-a'] }) }, { corrections: r.m }) })
  await untouched('another Agent in the same conversation', nothing, { agent: B })
  await untouched('no Agent in the same conversation', nothing, { agent: null })
  await untouched('the same request to another Agent in between', async r => { await r.send(FORGET, { agent: B }) })
  // another Agent's conversation can neither answer nor end it
  const r = await untouched('another Agent\'s conversation', nothing, { conversationId: 'conv-b', agent: B })
  assert.equal((await r.send(YES)).status, 'forbidden'); assert.equal(r.has(r.commonFact), false)
  // each conversation has its own; of very many the oldest go
  const many = rig(t), room = i => ({ conversationId: `many-${i}`, agent: { profileId: `agent-${i}`, label: `Agent ${i}` } })
  for (let i = 0; i < 21; i++) { many.say(VALUE, room(i).agent); assert.ok((await many.send(FORGET, room(i))).contextBlock.includes(QUESTION)) }
  await many.send(YES, room(0)); assert.equal(many.asked().length, 0)
  assert.equal((await many.send(YES, room(20))).status, 'forbidden'); assert.equal(many.has(many.commonFact), false)
})

test('the first message of a conversation: the question waits under the id it gets, and no other conversation can answer it', async t => {
  const r = rig(t), bind = []
  const first = await r.m.handlePreTurn({ message: FORGET, turn: { conversationId: '', runId: 'r0', answerId: '' }, requestId: 'req-first', agent: A, onBound: fn => bind.push(fn) })
  assert.ok(first.contextBlock.includes(QUESTION))
  await r.m.handlePreTurn({ message: YES, turn: {}, requestId: 'req-x', agent: A, onBound: () => {} }); await r.send(YES, { conversationId: 'conv-z' }); assert.equal(r.asked().length, 0)
  bind.forEach(fn => fn('conv-new')); r.answered('req-first', 'run-first', ASKED, 'conv-new'); assert.equal((await r.send(YES, { conversationId: 'conv-new' })).status, 'forbidden'); assert.equal(r.has(r.commonFact), false)
  // no way to learn the id: nobody could carry the answer out, so nothing is asked
  const lost = rig(t), out = await lost.m.handlePreTurn({ message: FORGET, turn: {}, requestId: 'q', agent: A })
  assert.equal(out.contextBlock, memoryActionResultBlock({ status: 'forbidden', action: 'forbid', summary: '금고' }))
})

test('a short yes said again later is a new message: no old result, no old receipt', async t => {
  const r = rig(t); await r.send(FORGET); await r.send(YES); await r.m.propose({ message: YES, turn: turn(2) })
  assert.equal(await r.send(YES), null)
  const post = await r.m.propose({ message: YES, turn: turn(3) }); assert.equal(post.forbidden, undefined); assert.equal(post.receiptText, undefined)
  // one that had no reading before it
  for (const drawn of [true, false]) { // false: the turn of the yes itself failed, so its receipt was never drawn; the next yes is another message all the same
    const card = rig(t); await card.send(FORGET); await card.send(YES); if (drawn) await card.m.propose({ message: YES, turn: turn(2) })
    card.answered('card-9', 'run-9', '네.')
    assert.equal((await card.m.propose({ message: YES, turn: turn(9) })).receiptText, undefined, `drawn: ${drawn}`); assert.equal(card.writes.length, 2)
  }
})

test('it could not be carried out, or was gone already: told as it is', async t => {
  const r = rig(t), told = []; await r.send(FORGET); r.state.fail = args => args.scope === null
  const out = await r.send(YES, { onForgetRead: value => told.push(value) })
  assert.deepEqual([out.status, out.reason], ['forbid_failed', 'ontology_store_corrupt']); assert.match(out.contextBlock, /FAILED/); assert.deepEqual(told, ['forbid_failed']); assert.equal(r.has(r.commonFact), true)
  const post = await r.m.propose({ message: YES, turn: turn(2) }); assert.deepEqual([post.status, post.receiptText], ['forbid_failed', undefined])
  // removed in the ontology window in between, or corrected there: the value of today is not the one that was asked about
  for (const change of [x => x.store.applyMemoryForbid({ factId: x.commonFact.nodeId }), x => x.say('금고 번호는 1111이야', null, { conflict: { mode: 'replace', priors: [{ id: x.commonFact.nodeId, source: null }] } })]) {
    const x = rig(t); await x.send(FORGET); change(x)
    const before = JSON.stringify(x.store.readGraph()), gone = await x.send(YES)
    assert.equal(gone.status, 'shared_gone'); assert.doesNotMatch(gone.contextBlock, /FAILED|succeeded/); assert.equal(JSON.stringify(x.store.readGraph()), before); assert.equal(x.writes.length, 1)
    assert.equal((await x.m.propose({ message: YES, turn: turn(2) })).reason, 'shared_forbid_gone')
  }
  // written twice: both go
  const twice = rig(t), second = twice.say(`${VALUE}.`); await twice.send(FORGET)
  assert.equal((await twice.send(YES)).status, 'forbidden'); assert.equal(twice.has(twice.commonFact), false); assert.equal(twice.has(second), false)
  // the very same words twice, while the store watches for corrected values: the first one forgotten hides the second from every reader, but it must go as well
  const same = rig(t, { storeOptions: { correctedValues: () => true } }), other = same.say(VALUE); await same.send(FORGET); assert.ok(same.has(same.commonFact) && same.has(other))
  assert.equal((await same.send(YES)).status, 'forbidden'); assert.deepEqual(same.writes.slice(1).map(write => write.factId), [same.commonFact.nodeId, other.nodeId])
  assert.equal(same.has(same.commonFact), false); assert.equal(same.has(other), false); assert.equal(JSON.stringify(same.store.readGraph()).includes('4821'), false); assert.equal(same.store.integrity().ok, true)
})

test('a yes counts only when the answer that was to ask it did, as the last thing it asked', async t => {
  const NOT_SAID = '제 기억에서 지웠습니다.', down = new Error('down'), UNSURE = '음 글쎄'
  const notAsked = {
    'the turn never started': null, 'it failed': { status: 'failed' }, 'it was stopped': { status: 'interrupted' }, 'it was being stopped when it ended': { stopRequested: true }, 'it is not over': { status: 'inProgress' },
    'the question was left out': NOT_SAID, 'it ends with another question': `${ASKED} 새 번호도 적어 둘까요?`, 'it asks the opposite': '모두가 읽는 기억에도 있습니다. 거기에는 그대로 둘까요?',
    'its words are not finished': { messages: [said('a1', ASKED, { status: 'streaming' })] }, 'only EG-Desk\'s own line says it': { messages: [said('a1', NOT_SAID), said('egdesk-flow:1', ASKED)] },
    'only the person said it': { messages: [said('a1', NOT_SAID), said('u1', ASKED, { role: 'user' })] }, 'it was said on the way, the answer says something else': { messages: [said('a1', ASKED, { phase: 'commentary' }), said('a2', NOT_SAID)] }, 'nothing was said': { messages: [] },
  }
  for (const [name, answer] of Object.entries(notAsked)) {
    const r = rig(t); await r.send(FORGET, { answer })
    const out = await r.send(YES); assert.equal(out?.status, 'shared_unclear', name); assert.match(out.contextBlock, /NOT removed/)
    assert.equal(r.has(r.commonFact), true, name); assert.equal(r.writes.length, 1, name); await r.send(YES); assert.equal(r.asked().length, 1, `${name}: the question is over`); assert.equal(r.writes.length, 1, name)
    // any other message after such a turn is only what it says: the engine hears nothing about a question nobody saw
    for (const [words, reading] of [[ELSE, 'other'], [NO, 'keep'], [UNSURE, { value: 'delete_common', confidence: 0.6 }], [UNSURE, down]]) {
      const x = rig(t, { followup: { [words]: reading } }); await x.send(FORGET, { answer })
      assert.equal(await x.send(words), null, `${name}: ${words}`); assert.equal(x.writes.length, 1); assert.deepEqual(x.calls.at(-1).questions.map(q => q.name), ['membrain_forbid_intent'])
    }
    const rest = rig(t); await rest.send(FORGET, { answer }); rest.state.resting = true; assert.equal(await rest.send(YES), null, `${name}: the stand-in model`); assert.equal(rest.writes.length, 1)
  }
  // the engine's own spelling, marks and what follows without another question; EG-Desk's own line after it
  for (const answer of [QUESTION, '모두가 읽는 기억에도 있습니다. **거기에서도 지울까요?**', '지웠습니다. 모두가 읽는 기억에서도 지울까요？', '“모두가 읽는 기억에도 있습니다. 거기서도 지워 드릴까요?”\n\n"네"라고 하시면 지우겠습니다.', ASKED.normalize('NFD'),
    { messages: [said('a0', '찾아보겠습니다.', { phase: 'commentary' }), said('a1', ASKED), said('a2', '  '), said('egdesk-flow:1', '아직 하고 있습니다.')] }, { messages: [said('a1', ASKED, { phase: null })] }]) {
    const r = rig(t); await r.send(FORGET, { answer }); assert.equal((await r.send(YES)).status, 'forbidden', JSON.stringify(answer)); assert.equal(r.has(r.commonFact), false)
  }
  // the runs cannot be read: never a yes
  for (const runsOf of [null, () => { throw new Error('gone') }, () => null]) { const r = rig(t, { options: { runsOf } }); await r.send(FORGET); assert.equal((await r.send(YES)).status, 'shared_unclear'); assert.equal(r.writes.length, 1) }
})

test('taking back what the Agent just recorded asks the same when everyone\'s memory holds it', async t => {
  const undo = '방금 그거 잊어 줘'
  for (const common of [VALUE, null]) {
    const r = rig(t, { common, own: null, intents: { [VALUE]: 'record', [undo]: 'cancel' } })
    const recorded = await r.m.propose({ message: VALUE, turn: turn('w') }); assert.equal(recorded.auto, true)
    assert.equal((await waitJob(r.m, recorded.jobId)).status, 'done')
    const mine = r.store.readGraph().nodes.find(node => node.type === 'fact' && node.scope?.agentProfileId === A.profileId); assert.ok(mine)
    const out = await r.send(undo)
    assert.equal(out.status, 'reverted'); assert.equal(r.has({ nodeId: mine.id }), false)
    if (!common) { assert.equal(out.contextBlock, memoryActionResultBlock({ status: 'reverted', action: 'revert', summary: out.summary })); continue }
    assert.ok(out.contextBlock.includes(QUESTION)); assert.equal(r.has(r.commonFact), true)
    assert.equal((await r.m.propose({ message: undo, turn: turn(1) })).status, 'reverted')
    assert.equal((await r.send(YES)).status, 'forbidden'); assert.equal(r.has(r.commonFact), false)
  }
})

test('in a Board room nothing is asked: a yes there may be meant for another Agent. What is told is what it always was', async t => {
  const r = rig(t), out = await r.send(FORGET, { boardTurn: true })
  assert.equal(out.contextBlock, memoryActionResultBlock({ status: 'forbidden', action: 'forbid', summary: '금고' })); assert.equal(r.has(r.ownFact), false)
  assert.equal(await r.send(YES, { boardTurn: true }), null); assert.equal(await r.send(YES), null); assert.equal(r.asked().length, 0); assert.equal(r.writes.length, 1); assert.equal(r.has(r.commonFact), true)
  const undo = '방금 그거 잊어 줘', x = rig(t, { own: null, intents: { [VALUE]: 'record', [undo]: 'cancel' } })
  await waitJob(x.m, (await x.m.propose({ message: VALUE, turn: turn('w') })).jobId)
  const back = await x.send(undo, { boardTurn: true }); assert.equal(back.status, 'reverted'); assert.equal(back.contextBlock, memoryActionResultBlock({ status: 'reverted', action: 'revert', summary: back.summary }))
  await x.send(YES, { boardTurn: true }); assert.equal(x.asked().length, 0); assert.equal(x.has(x.commonFact), true)
})

test('the runtime says which messages are a Board room\'s; a direct talk tells the reading before the turn nothing new', async () => {
  const inputs = [], { chat } = chatOf({ membrainPreTurn: input => { inputs.push(input); return null }, resolveProjectWorkspace: async () => null, profiles: { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: 'x', toolCeiling: null, model: null }) } })
  const keys = ['onBound', 'message', 'turn', 'clientThreadId', 'requestId', 'agent'], members = [{ kind: 'agent', profileId: 'agent-a', label: '지안', role: 'admin' }, { kind: 'agent', profileId: 'agent-b', label: '도윤' }]
  await chat.send({ message: FORGET, clientThreadId: 'dm', profileId: 'agent-a', placeBoardId: 'board-1' }); assert.deepEqual(Object.keys(inputs[0]), keys, 'also while the card sits on a Board')
  const sent = await chat.sendBoard({ clientThreadId: 'room', message: FORGET, members, leadProfileId: 'agent-a' }); assert.equal(sent.recipients[0].status, 'started')
  const member = await chat.sendBoard({ clientThreadId: 'room', message: `@도윤 ${FORGET}`, members, leadProfileId: 'agent-a' }); assert.equal(member.recipients[0].status, 'started')
  await chat.send({ message: FORGET, clientThreadId: 'named', boardId: 'board-1' })
  assert.equal(inputs.length, 4); for (const input of inputs.slice(1)) { assert.deepEqual(Object.keys(input), [...keys, 'boardTurn']); assert.equal(input.boardTurn, true) }
  assert.deepEqual(inputs.map(input => input.agent?.profileId ?? null), ['agent-a', 'agent-a', 'agent-b', null])
})

test('what the engine is told after the answer goes before the note on requests that wait until after it', () => {
  for (const status of ['shared_kept', 'shared_gone']) assert.match(memoryActionResultBlock({ status, summary: '금고' }), /This verified host result supersedes egdesk_talk_requests for this memory action\./)
  assert.match(memoryActionResultBlock({ status: 'shared_unclear' }), /This verified host result supersedes egdesk_talk_requests for that removal only\./)
})

test('nothing is asked when only the common memory holds it (it stays refused), when the common one says something else, or with the scope flag off', async t => {
  const plain = { status: 'forbidden', action: 'forbid', summary: '금고' }
  const only = rig(t, { own: null }), before = JSON.stringify(only.store.readGraph()), refused = await only.send(FORGET)
  assert.deepEqual([refused.status, refused.reason], ['forbid_failed', 'no_matching_memory']); assert.equal(refused.contextBlock.includes(QUESTION), false)
  await only.send(YES); assert.equal(only.asked().length, 0); assert.equal(only.writes.length, 0); assert.equal(JSON.stringify(only.store.readGraph()), before)
  for (const options of [{ common: '금고 번호는 7777이야' }, { common: null }, { agentScope: false }]) {
    const r = rig(t, options), out = await r.send(FORGET), again = await r.m.propose({ message: FORGET, turn: turn(1) })
    assert.deepEqual(Object.keys(out), ['status', 'action', 'changeId', 'targetId', 'summary', 'contextBlock'])
    assert.equal(out.contextBlock, [
      'EG-Desk verified host result for this turn: before your reply, EG-Desk already executed the person\'s memory cancellation or forbid request for this message.',
      '- Action: forbid (removed and blocked from memory)', '- Target: 금고', '- Result: succeeded (removed from the ontology).',
      'This verified host result supersedes egdesk_talk_requests for this memory action. Briefly confirm to the person that this memory was undone or removed.'].join('\n'))
    assert.equal(out.contextBlock, memoryActionResultBlock(plain))
    assert.deepEqual(Object.keys(again), ['status', 'forbidden', 'changeId', 'targetId', 'receiptText', 'receipt'])
    assert.deepEqual(r.calls.map(call => call.questions.map(q => q.name)), [['membrain_forbid_intent'], ['membrain_forbid_target']])
    await r.send(YES); assert.equal(r.asked().length, 0); assert.equal(r.writes.length, 1)
  }
  // switched off between the question and the answer
  let on = true; const r = rig(t, { options: { agentScope: () => on } }); await r.send(FORGET); on = false
  await r.send(YES); assert.equal(r.asked().length, 0); assert.equal(r.has(r.commonFact), true)
})

test('askSharedForbidFollowup: only a sure answer counts, and nothing breaks it', async () => {
  const ask = (answer, extra = {}) => auto.askSharedForbidFollowup({ message: YES, aboutLabel: '금고', client: { decide: async () => ({ answers: answer === undefined ? null : { membrain_shared_forbid: answer }, usage: USAGE }) }, ...extra })
  assert.equal((await ask(choice('delete_common'))).status, 'delete_common'); assert.equal((await ask(choice('keep'))).status, 'keep'); assert.equal((await ask(choice('other'))).status, 'other'); assert.equal((await ask(choice('maybe'))).status, 'other')
  assert.equal((await ask(choice('delete_common', 0.7))).status, 'uncertain'); assert.equal((await ask(undefined)).status, 'uncertain')
  assert.equal((await ask({ ...choice('delete_common', 0.9), probabilities: [{ value: 'delete_common', probability: 0.5 }, { value: 'keep', probability: 0.45 }] })).status, 'uncertain')
  assert.equal((await ask(choice('delete_common'), { client: null })).status, 'fallback'); assert.equal((await ask(choice('delete_common'), { client: { decide: async () => { throw new Error('down') } } })).status, 'fallback')
  assert.equal((await ask(choice('delete_common'), { message: ' ' })).status, 'other'); assert.equal((await auto.askSharedForbidFollowup()).status, 'fallback')
})

// The bridge's own reader of a conversation's runs, taken from its source.
const bridgeRunsOf = chat => new Function('chat', `return (${readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8').match(/\n    runsOf: (conversationId => [^\n]+),\n/)[1]})`)(chat)
function chatOf({ start = () => {}, ...options } = {}) {
  const starts = []; let threads = 0
  const chat = new CodexChatRuntime({ decisionContext: { mode: () => 'on', configured: () => true },
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `native-${++threads}` }, cwd: params.cwd }
      if (method === 'turn/start') { starts.push(params); start(starts.length); return { turn: { id: `turn-${starts.length}`, status: 'inProgress', items: [] } } }
      return {}
    }, respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:shared', ...options })
  chat.setConnection(true)
  const end = async (sent, text, status = 'completed') => {
    if (text) await chat.handleNotification({ method: 'item/completed', params: { threadId: sent.conversationId, turnId: sent.runId, item: { id: `item-${sent.runId}`, type: 'agentMessage', phase: 'final_answer', text } } })
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: sent.conversationId, turn: { id: sent.runId, status, items: [] } } })
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  }
  return { chat, starts, end }
}
function talk(t, { start, runsOf = null } = {}) {
  let read = null
  const r = rig(t, { options: { runsOf: id => (runsOf ?? read)(id) } }), world = chatOf({ start, membrainPreTurn: input => r.m.handlePreTurn({ ...input, agent: A }) })
  read = bridgeRunsOf(world.chat)
  const told = i => world.starts[i].additionalContext?.egdesk_memory_action_result?.value ?? null
  return { r, ...world, told, read: id => read(id) }
}

test('through the chat: the first message of a new conversation, the question to the engine, the answer in the next one', async t => {
  const { r, chat, end, told } = talk(t)
  const first = await chat.send({ message: FORGET, clientThreadId: 'ui-a', requestId: 'req-1' })
  assert.ok(told(0).includes(QUESTION)); await end(first, ASKED); assert.equal(r.has(r.commonFact), true)
  const second = await chat.send({ message: YES, clientThreadId: 'ui-a', conversationId: first.conversationId, requestId: 'req-2' })
  assert.match(told(1), /Result: succeeded/); assert.equal(r.has(r.commonFact), false)
  const post = await r.m.propose({ message: YES, turn: { conversationId: first.conversationId, runId: second.runId, answerId: second.answerId } }); assert.equal(post.forbidden, true)
})

test('through the chat: the turn that was to ask did not start, failed, was stopped or said something else', async t => {
  for (const [name, text, status] of [['failed', ASKED, 'failed'], ['stopped', ASKED, 'interrupted'], ['no answer', null, 'completed'], ['the question left out', '지웠습니다.', 'completed']]) {
    for (const words of [YES, ELSE]) {
      const { r, chat, end, told } = talk(t), first = await chat.send({ message: FORGET, clientThreadId: 'ui-a', requestId: 'req-1' }); await end(first, text, status)
      await chat.send({ message: words, clientThreadId: 'ui-a', conversationId: first.conversationId, requestId: 'req-2' })
      assert.equal(r.has(r.commonFact), true, name); assert.equal(r.writes.length, 1, name); if (words === YES) assert.match(told(1), /NOT removed/, name); else assert.equal(told(1), null, name)
    }
  }
  // the engine refused the turn: the message can be sent again, and only the answer to that one asks
  const { r, chat, end, starts } = talk(t, { start: n => { if (n === 1) throw Object.assign(new Error('refused'), { code: -32000 }) } })
  await assert.rejects(chat.send({ message: FORGET, clientThreadId: 'ui-a', requestId: 'req-1' })); assert.equal(starts.length, 1)
  await chat.send({ message: YES, clientThreadId: 'ui-a', conversationId: 'native-1', requestId: 'req-2' }).then(sent => end(sent, '네.')); assert.equal(r.has(r.commonFact), true); assert.equal(r.writes.length, 1)
})

test('through the chat: deleting the conversation ends the question', async t => {
  for (const wired of [true, false]) { // the question itself goes with the conversation: here every run says that it was asked, so nothing else could stop the yes
    const { r, chat, end, read } = talk(t, { runsOf: id => [{ conversationId: id, runId: 'turn-1', requestId: 'req-1', status: 'completed', messages: [said('a1', ASKED)] }] })
    if (wired) registerConversationForgetters(chat, { corrections: r.m })
    const first = await chat.send({ message: FORGET, clientThreadId: 'ui-a', requestId: 'req-1' }); await end(first, ASKED); assert.equal(read(first.conversationId).length, 1)
    const gone = await chat.forgetConversation('ui-a'); assert.equal(gone.accepted, true); assert.equal(gone.modules.membrain_corrections, wired ? 0 : undefined)
    assert.deepEqual(read(first.conversationId), [], 'and its runs are nobody\'s answer any more')
    await r.send(YES, { conversationId: first.conversationId }); assert.equal(r.asked().length, wired ? 0 : 1); assert.equal(r.has(r.commonFact), wired)
  }
})

test('with EGDESK_MEMBRAIN_CORRECTION_FIRST: a yes clears the waiting words, a no neither clears nor adds any', async t => {
  for (const [answer, left] of [[YES, []], [NO, [ELSE]]]) {
    const r = rig(t, { options: { correctionFirst: () => true } }), list = async () => (await r.m.corrections({ conversationId: 'conv-w', message: '' })).map(item => item.text)
    await r.send(FORGET); await r.send(ELSE, { conversationId: 'conv-w' }); assert.deepEqual(await list(), [ELSE])
    await r.send(answer); assert.deepEqual(await list(), left); assert.deepEqual(await r.m.corrections({ conversationId: 'conv-a', message: '' }), [])
  }
})

test('the bridge drops the waiting question with its conversation whenever the question can be asked', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /if \(chat\.membrainPreTurn && agentScopeOn\(\)\) registerConversationForgetters\(chat, \{ corrections: membrainOntology \}\)/)
})
