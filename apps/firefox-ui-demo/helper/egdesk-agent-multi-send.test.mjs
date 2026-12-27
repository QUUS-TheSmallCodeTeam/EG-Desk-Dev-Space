// Step 4 of the talk with an Agent (flag EGDESK_AGENT_MULTI_SEARCH, provisional name; design 3.6 and 4.4): the same words to several projects at once,
// words to another project while one works, and stopping only one of them.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { agentMultiSearchOn } from './egdesk-file-http.mjs'
import { multiRig, quoted } from './egdesk-agent-multi.support.mjs'

const refused = (promise, code, httpStatus) => assert.rejects(promise, error => { assert.equal(error.code, code); if (httpStatus) assert.equal(error.httpStatus, httpStatus); return true })
const BOTH = '하늘테크랑 바다산업 둘 다 납기 정리해 줘'

test('the switch is off by default and counts only together with the list by Agent and the projects of an Agent', () => {
  const all = { EGDESK_AGENT_CHAT_LIST: 'on', EGDESK_AGENT_PROJECTS: 'on', EGDESK_AGENT_MULTI_SEARCH: 'on' }
  assert.equal(agentMultiSearchOn(all), true)
  for (const env of [{}, { EGDESK_AGENT_MULTI_SEARCH: 'on' }, ...Object.keys(all).flatMap(key => [{ ...all, [key]: undefined }, { ...all, [key]: 'off' }, { ...all, [key]: '1' }])]) assert.equal(agentMultiSearchOn(env), false, JSON.stringify(env))
})

test('the bridge hands the switch to the runtime only while it is on, and the check of the real engine knows the flag', async () => {
  const read = file => fs.readFile(new URL(file, import.meta.url), 'utf8')
  assert.match(await read('./codex-bridge-server.mjs'), /new CodexChatRuntime\(\{[^]*?\.\.\.\(agentMultiSearchOn\(\) \? \{ agentMultiSearch: true \} : \{\}\),[^]*?\n\}\)/)
  assert.match(await read('./egdesk-real-engine-check.mjs'), /'EGDESK_AGENT_MULTI_SEARCH',/)
})

test('without the projects of an Agent the runtime ignores the switch of step 4', async t => {
  assert.equal((await multiRig(t, { projects: false, multi: true })).chat.agentMultiSearch, false)
  assert.equal((await multiRig(t, { projects: true, multi: false })).chat.agentMultiSearch, false)
  assert.equal((await multiRig(t)).chat.agentMultiSearch, true)
})

test('the same words to two projects at once: neither project is told the question it was asked itself', async t => {
  for (const reversed of [false, true]) {
    const r = await multiRig(t)
    const rooms = [(await r.projectRoom('panel', '하늘테크 제어반')).room, (await r.projectRoom('wiring', '바다산업 배선')).room]
    if (reversed) rooms.reverse()
    const sent = await Promise.all(rooms.map((room, i) => r.send(room, BOTH, { multiBatchId: 'batch-1', requestId: `both-${i}` })))
    assert.equal(sent.every(one => one.accepted), true)
    assert.equal(r.turnOf(BOTH).length, 2, 'both went to the engine')
    assert.notEqual(sent[0].conversationId, sent[1].conversationId)
    for (const at of [0, 1]) assert.equal(r.contextOf(BOTH, undefined, at), null)
    assert.deepEqual(rooms.map(room => r.said(room)), [[BOTH], [BOTH]], 'each project keeps its own copy of the question')
  }
})

test('words that do not say they belong together go along as before: the guard is what keeps the question out', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  await r.send(a, BOTH, { multiBatchId: 'batch-1' })
  await r.send(b, BOTH, { multiBatchId: 'batch-2' })
  assert.deepEqual(quoted(r.contextOf(BOTH)), [`[프로젝트: 하늘테크 제어반] [사람] ${BOTH}`])
})

test('talk that was already there goes along with words to several projects; only the shared question does not', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  await r.say(a, '제어반은 금요일까지야', '금요일로 적었습니다.')
  await Promise.all([a, b].map(room => r.send(room, BOTH, { multiBatchId: 'batch-1' })))
  const contexts = [0, 1].map(at => quoted(r.contextOf(BOTH, undefined, at)))
  assert.deepEqual(contexts.sort((x, y) => x.length - y.length), [[], ['[프로젝트: 하늘테크 제어반] [사람] 제어반은 금요일까지야', '[프로젝트: 하늘테크 제어반] [Agent] 금요일로 적었습니다.']])
})

test('"둘 중 어디가 싸?" after both answered: asked in either project it reads the answer of the other one, also of the one that finished first, and not the shared question again', async t => {
  for (const [askIn, first] of [['a', 'a'], ['a', 'b'], ['b', 'a'], ['b', 'b']]) {
    const r = await multiRig(t)
    const rooms = { a: (await r.projectRoom('panel', '하늘테크 제어반')).room, b: (await r.projectRoom('wiring', '바다산업 배선')).room }
    const answers = { a: '제어반은 310만 원입니다.', b: '배선은 280만 원입니다.' }, titles = { a: '하늘테크 제어반', b: '바다산업 배선' }
    const [sa, sb] = await Promise.all(['a', 'b'].map(key => r.send(rooms[key], BOTH, { multiBatchId: 'batch-1' })))
    const sent = { a: sa, b: sb }, last = first === 'a' ? 'b' : 'a', other = askIn === 'a' ? 'b' : 'a'
    await r.finish(sent[first], answers[first])
    await r.finish(sent[last], answers[last])
    await r.send(rooms[askIn], '둘 중 어디가 싸?')
    assert.deepEqual(quoted(r.contextOf('둘 중 어디가 싸?')), [`[프로젝트: ${titles[other]}] [Agent] ${answers[other]}`], `asked in ${askIn}, ${first} finished first`)
  }
})

test('one project works and another is spoken to: both run, and what was said there meanwhile is told to the first one with its next words, once', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  const working = await r.send(a, '제어반 견적서를 만들어 줘')
  await refused(r.send(a, '제어반에 한마디 더'), 'RUN_IN_PROGRESS', 409)
  await r.say(b, '배선 납기는 30일이야', '30일로 적었습니다.')
  assert.equal(r.runOf(working).status, 'inProgress', 'the first project works on')
  await r.finish(working, '견적서를 만들었습니다.')
  await r.say(a, '그럼 납기를 맞춰 보자')
  assert.deepEqual(quoted(r.contextOf('그럼 납기를 맞춰 보자')), ['[프로젝트: 바다산업 배선] [사람] 배선 납기는 30일이야', '[프로젝트: 바다산업 배선] [Agent] 30일로 적었습니다.'])
  await r.say(a, '표로도 보여 줘')
  assert.equal(r.contextOf('표로도 보여 줘'), null, 'told once')
})

test('the last turn of a conversation: the newest request that started one and was taken, never one that only went into it or the one being asked now', async t => {
  const r = await multiRig(t), room = r.plainRoom('plain')
  const request = (requestId, { dispatched, accepted }) => {
    const ts = r.now()
    r.store.acceptRequest({ clientThreadId: room, requestId, fingerprint: requestId, ts, localMessageId: `m-${requestId}`, message: { role: 'user', text: requestId, status: 'accepted' } })
    if (dispatched) r.store.appendEvent({ eventKey: `dispatch:${requestId}`, clientThreadId: room, requestId, event: 'run.dispatching', details: {}, ts: r.now() })
    r.store.recordRequestOutcome({ clientThreadId: room, requestId, ts: r.now(), outcome: { accepted, dispatchStatus: accepted ? 'confirmed' : 'rejected' } })
    return ts
  }
  assert.deepEqual([r.store.lastTurnAcceptedAt('nobody'), r.store.lastTurnAcceptedAt(room)], [null, null])
  const first = request('first', { dispatched: true, accepted: true })
  request('into-the-working-turn', { dispatched: false, accepted: true })
  request('refused', { dispatched: true, accepted: false })
  assert.equal(r.store.lastTurnAcceptedAt(room), first)
  const second = request('second', { dispatched: true, accepted: true })
  assert.equal(r.store.lastTurnAcceptedAt(room), second)
  assert.equal(r.store.lastTurnAcceptedAt(room, { excludeRequestId: 'second' }), first)
})

test('a message the engine never took does not count as told', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  await r.say(a, '제어반 단가를 봐 줘')
  await r.say(b, '배선 납기는 30일이야', '30일로 적었습니다.')
  r.hooks.beforeTurn = () => { throw Object.assign(new Error('refused'), { code: -32602 }) }
  await assert.rejects(r.send(a, '첫 번째 시도'))
  r.hooks.beforeTurn = null
  await r.send(a, '두 번째 시도')
  assert.equal(quoted(r.contextOf('두 번째 시도')).length, 2)
})

test('words typed into a project that is working start no turn: what was said elsewhere is still told with its next words, and words sent there and to another project at once are not told to that one', async t => {
  const r = await multiRig(t, { decisionContext: { inRunMessages: { mode: () => 'on' } } })
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  const working = await r.send(a, '제어반 견적서를 만들어 줘')
  const asked = r.store.lastTurnAcceptedAt(a)
  await r.say(b, '배선 납기는 30일이야', '30일로 적었습니다.')
  assert.equal((await r.send(a, BOTH, { multiBatchId: 'batch-1', requestId: 'into-a', inRunMessageTo: working.runId })).inRun, true)
  assert.equal(r.store.lastTurnAcceptedAt(a), asked, 'the turn that works is still the last one that started')
  await r.send(b, BOTH, { multiBatchId: 'batch-1' })
  assert.deepEqual(quoted(r.contextOf(BOTH)), [], 'nothing of the shared question')
  await r.finish(working, '견적서를 만들었습니다.')
  await r.send(a, '그럼 납기를 맞춰 보자')
  assert.deepEqual(quoted(r.contextOf('그럼 납기를 맞춰 보자')), ['[프로젝트: 바다산업 배선] [사람] 배선 납기는 30일이야', '[프로젝트: 바다산업 배선] [Agent] 30일로 적었습니다.'])
})

test('stopping one project stops that one only, its room takes the next words at once, and the other is stopped on its own', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  const [sa, sb] = await Promise.all([a, b].map(room => r.send(room, BOTH, { multiBatchId: 'batch-1' })))
  const stops = () => r.calls.filter(call => call.method === 'turn/interrupt').map(call => call.params.threadId)
  assert.equal((await r.chat.interrupt({ conversationId: sa.conversationId, runId: sa.runId })).stopRequested, true)
  assert.deepEqual(stops(), [sa.conversationId])
  assert.equal(r.runOf(sa).stopRequested, true)
  assert.equal(r.runOf(sb).stopRequested === true, false)
  await refused(r.send(a, '아직 멈추는 중'), 'RUN_IN_PROGRESS', 409)
  await r.finish(sa, '', 'interrupted')
  assert.deepEqual([r.runOf(sa).status, r.runOf(sb).status], ['interrupted', 'inProgress'])
  const again = await r.send(a, '제어반만 다시')
  assert.equal(again.accepted, true)
  await r.chat.interrupt({ conversationId: sb.conversationId, runId: sb.runId })
  assert.deepEqual(stops(), [sa.conversationId, sb.conversationId])
  await r.finish(sb, '', 'interrupted')
  assert.equal(r.runOf(again).status, 'inProgress')
  assert.equal(r.chat.locks.size, 0)
})

test('one project is stopped while the words to another are still on their way to the engine', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  const sa = await r.send(a, '제어반 견적서를 만들어 줘')
  const gate = Promise.withResolvers(), reached = Promise.withResolvers()
  r.hooks.beforeTurn = () => { reached.resolve(); return gate.promise }
  const starting = r.send(b, '배선 납기 알려 줘')
  await reached.promise
  assert.equal(r.chat.locks.size, 1)
  assert.equal((await r.chat.interrupt({ conversationId: sa.conversationId, runId: sa.runId })).accepted, true)
  await r.finish(sa, '', 'interrupted')
  await refused(r.send(b, '배선에 한마디 더'), 'RUN_IN_PROGRESS', 409)
  gate.resolve()
  const sb = await starting
  assert.equal(r.runOf(sb).status, 'inProgress')
  assert.deepEqual(r.calls.filter(call => call.method === 'turn/interrupt').map(call => call.params.threadId), [sa.conversationId])
})

test('one project refuses the words: the other goes on, and the one that refused can be tried again under the same batch', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, wiring = await r.projectRoom('wiring', '바다산업 배선')
  await r.withdraw(r.jian, wiring.projectId)
  const [sa, sb] = await Promise.allSettled([a, wiring.room].map(room => r.send(room, BOTH, { multiBatchId: 'batch-1' })))
  assert.equal(sa.value.accepted, true)
  assert.equal(sb.reason.code, 'PROJECT_WITHDRAWN')
  assert.deepEqual(r.said(wiring.room), [], 'nothing was kept in the project that was taken back')
  await r.entrust(r.jian, 'wiring', '바다산업 배선')
  await r.send(wiring.room, BOTH, { multiBatchId: 'batch-1' })
  assert.equal(r.contextOf(BOTH), null)
})

test('a room the shared words never reached is not one that was asked them: refused by its working turn, by its open question or by the engine, it is told them with its next words', async t => {
  const asB = [`[프로젝트: 바다산업 배선] [사람] ${BOTH}`, '[프로젝트: 바다산업 배선] [Agent] 배선은 280만 원입니다.']
  const attempts = {
    async 'no such working turn'(r, a) { await refused(r.send(a, BOTH, { multiBatchId: 'batch-1', requestId: 'refused', inRunMessageTo: 'another-turn' }), 'INRUN_MESSAGE_UNAVAILABLE', 409) },
    async 'the open question took no answer'(r, a) {
      const { openEarlyQuestion, answerEarlyQuestion } = r.chat
      for (const more of [{}, { inRunMessageTo: 'asking' }]) {
        Object.assign(r.chat, { openEarlyQuestion: () => ({ runId: 'asking' }), answerEarlyQuestion: async () => { throw Object.assign(new Error('no'), { code: 'INRUN_REPLY_UNAVAILABLE', httpStatus: 409 }) } })
        await refused(r.send(a, BOTH, { multiBatchId: 'batch-1', requestId: 'refused', ...more }), 'INRUN_REPLY_UNAVAILABLE', 409)
      }
      Object.assign(r.chat, { openEarlyQuestion, answerEarlyQuestion })
    },
    async 'the engine refused'(r, a) {
      r.hooks.beforeTurn = () => { throw Object.assign(new Error('refused'), { code: -32602 }) }
      await assert.rejects(r.send(a, BOTH, { multiBatchId: 'batch-1' }))
      r.hooks.beforeTurn = null
    },
  }
  for (const [name, attempt] of Object.entries(attempts)) await t.test(name, async t => {
    const r = await multiRig(t, { decisionContext: { inRunMessages: { mode: () => 'on' } } })
    const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
    await r.say(a, '제어반 단가를 봐 줘')
    await attempt(r, a)
    await r.say(b, BOTH, '배선은 280만 원입니다.', { multiBatchId: 'batch-1' })
    await r.send(a, '둘 중 어디가 싸?')
    assert.deepEqual(quoted(r.contextOf('둘 중 어디가 싸?')), asB)
  })
})

test('words a room took stay asked there when the same request comes again and finds the turn gone', async t => {
  const r = await multiRig(t, { decisionContext: { inRunMessages: { mode: () => 'on' } } })
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  const working = await r.send(a, '제어반 견적서를 만들어 줘'), into = { multiBatchId: 'batch-1', requestId: 'into-a', inRunMessageTo: working.runId }
  await r.send(a, BOTH, into)
  await r.finish(working, '만들었습니다.')
  await refused(r.send(a, BOTH, into), 'INRUN_MESSAGE_UNAVAILABLE', 409)
  const { openEarlyQuestion, answerEarlyQuestion } = r.chat
  Object.assign(r.chat, { openEarlyQuestion: () => ({ runId: working.runId }), answerEarlyQuestion: async () => { throw Object.assign(new Error('no'), { code: 'INRUN_REPLY_UNAVAILABLE', httpStatus: 409 }) } })
  await refused(r.send(a, BOTH, into), 'INRUN_REPLY_UNAVAILABLE', 409)
  Object.assign(r.chat, { openEarlyQuestion, answerEarlyQuestion })
  await r.send(b, BOTH, { multiBatchId: 'batch-1' })
  assert.equal(quoted(r.contextOf(BOTH)).some(line => line.includes(BOTH)), false)
})

test('an answer kept elsewhere in the very millisecond this room was asked is not lost', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  const sent = await r.send(a, '제어반 단가를 봐 줘'), ts = r.store.lastTurnAcceptedAt(a)
  r.store.appendMessage({ clientThreadId: b, eventKey: 'same-ms', ts, localMessageId: 'same-ms', message: { role: 'assistant', text: '납기는 30일입니다.', status: 'complete' } })
  await r.finish(sent, '봤습니다.')
  await r.send(a, '납기는?')
  assert.deepEqual(quoted(r.contextOf('납기는?')), ['[프로젝트: 바다산업 배선] [Agent] 납기는 30일입니다.'])
})

test('a batch that is no plain identifier is refused before anything is kept', async t => {
  const r = await multiRig(t)
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room
  for (const multiBatchId of ['', ' ', 'x'.repeat(129), 'a b', '한글', 7, null, {}, ['batch-1']]) await refused(r.send(a, BOTH, { multiBatchId }), 'INVALID_MULTI_BATCH', 400)
  assert.deepEqual(r.said(a), [])
  assert.equal(r.turnOf(BOTH).length, 0)
})

test('the batch is part of what makes a message the same one again; without it the identity of a message is as it was', async t => {
  const on = await multiRig(t), off = await multiRig(t, { multi: false })
  for (const r of [on, off]) {
    const a = (await r.projectRoom('panel', '하늘테크 제어반')).room
    const sent = await r.send(a, BOTH, { requestId: 'same' })
    assert.equal((await r.send(a, BOTH, { requestId: 'same' })).runId, sent.runId)
    const again = r.send(a, BOTH, { requestId: 'same', multiBatchId: 'batch-1' })
    if (r === on) await refused(again, 'REQUEST_CONFLICT', 409)
    else assert.equal((await again).runId, sent.runId, 'switch off: the field is not looked at')
  }
})

test('switch off: the field changes nothing, whatever stands in it, and other talk goes along by the time of the last words as before', async t => {
  const r = await multiRig(t, { multi: false })
  const a = (await r.projectRoom('panel', '하늘테크 제어반')).room, b = (await r.projectRoom('wiring', '바다산업 배선')).room
  r.store.lastTurnAcceptedAt = () => { throw new Error('must not be read while the switch is off') }
  const sa = await r.send(a, BOTH, { multiBatchId: { not: 'an id' } })
  const sb = await r.send(b, BOTH, { multiBatchId: 'batch-1' })
  assert.deepEqual(quoted(r.contextOf(BOTH)), [`[프로젝트: 하늘테크 제어반] [사람] ${BOTH}`])
  await r.finish(sa, '제어반은 310만 원입니다.')
  await r.finish(sb, '배선은 280만 원입니다.')
  await r.send(b, '둘 중 어디가 싸?')
  assert.equal(r.contextOf('둘 중 어디가 싸?'), null)
  assert.equal(r.chat.multiBatches, undefined)
})
