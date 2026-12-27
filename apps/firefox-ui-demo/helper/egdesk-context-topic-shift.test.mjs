// Memory step 3, part 1 (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, provisional name, default off): the material fits the topic of the message.
//   - the model could not tell the topic: the ordinary items it judged in the same request stay (a withdrawn grant still drops the whole batch);
//   - the topic changes: one line tells the engine that the items of the topic before no longer apply; coming back, that the earlier ones apply again;
//   - an item the engine still holds for this topic is not sent again.
// Every company and record below is made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import { planSessionTopic } from './egdesk-session-topic.mjs'
import { DECISION_CONTEXT_KEY, contextDeliveryKey, prepareTurnContext } from './egdesk-context-setup.mjs'
import { TOPIC_RETURN_RULE, TOPIC_SHIFT_RULE, topicTransitionOf } from './egdesk-context-topic-shift.mjs'
import { answerFrom, choice, itemsIn, predicate, topicWorld } from './egdesk-context-topic.support.mjs'

const QUOTE = { id: 'ontology:hanul/quote', title: '하늘테크 견적', loadText: () => '하늘테크 견적 v1: 설치비 48만 원' }
const DUE = { id: 'ontology:bada/due', title: '바다산업 납기', loadText: () => '바다산업 납기: 3월 7일' }
const RULE = { id: 'ontology:rule/vat', title: '금액 표기 규칙', loadText: () => '금액은 부가세를 빼고 적는다' }
const client = decide => { const calls = []; return { calls, client: { async decide(request) { calls.push(request); return { answers: decide(request), model: 'm', usage: null, latencyMs: 1 } } } } }

// ---- the plan: what kind of route it was ----
const turnRow = (key, over = {}) => ({ key, topic: key, parent: null, needs: [], userText: `u ${key}`, assistantText: `a ${key}`, ...over })
const answers = (plan, route) => Object.fromEntries(plan.questions.map(q => [q.name, q.name === 'topic_route' ? choice(route) : predicate(0.02)]))

test('planSessionTopic: the route kind and the topic before are given only on request; the default result keeps its exact shape', () => {
  const turns = [turnRow('a'), turnRow('b'), turnRow('a2', { topic: 'a' })]
  const cold = { turns: [], currentKey: 'now' }
  assert.deepEqual(planSessionTopic(cold).resolve({}), { topic: 'now', parent: null, needs: [], packet: null })
  assert.deepEqual(planSessionTopic(cold, { includeRouteMeta: true }).resolve({}), { topic: 'now', parent: null, needs: [], packet: null, routeKind: 'cold', previousTopic: null })
  const plain = planSessionTopic({ turns, currentKey: 'now' }), told = planSessionTopic({ turns, currentKey: 'now' }, { includeRouteMeta: true })
  assert.deepEqual([told.input, told.questions], [plain.input, plain.questions], 'the request is the same')
  assert.deepEqual(Object.keys(plain.resolve(answers(plain, 'separate'))), ['topic', 'parent', 'needs', 'packet'])
  for (const [route, kind, topic] of [['continue_p0', 'continue', 'a'], ['continue_p1', 'continue', 'b'], ['split_p0', 'split', 'now'], ['separate', 'separate', 'now']]) {
    const { routeKind, previousTopic, ...rest } = told.resolve(answers(told, route))
    assert.deepEqual([routeKind, previousTopic, rest.topic], [kind, 'a', topic], route)
    assert.deepEqual(rest, plain.resolve(answers(plain, route)))
  }
  assert.equal(told.resolve(answers(told, 'abstain')), null)
})

test('topicTransitionOf: stay, shift and return follow from the route alone; anything unknown says nothing', () => {
  const of = (routeKind, topic, previousTopic) => topicTransitionOf({ topic, previousTopic, routeKind })
  assert.equal(of('continue', 'a', 'a'), 'stay')
  assert.equal(of('continue', 'a', 'b'), 'return')
  assert.equal(of('separate', 'now', 'a'), 'shift')
  assert.equal(of('split', 'now', 'a'), 'shift')
  assert.equal(of('cold', 'now', null), 'none')
  for (const route of [null, undefined, {}, { topic: 'a' }, { topic: 'a', previousTopic: 'b' }, { topic: 'a', previousTopic: 'b', routeKind: 'other' }]) assert.equal(topicTransitionOf(route), 'none')
})

// ---- one request, with a topic plan ----
const topicOf = (route, { allowed = () => true } = {}) => ({ plan: { questions: [{ type: 'predicate', name: 'topic_need_0', instructions: 'x' }], input: [], resolve: () => route }, allowed, authorizeDispatch: () => true })
const routeTo = (routeKind, topic, previousTopic) => ({ topic, parent: null, needs: [], packet: null, routeKind, previousTopic })
const prepare = (over = {}, rel = { '하늘테크 견적': 0.9 }) => prepareTurnContext({ message: '이어서 정리해 줘', candidates: [QUOTE, DUE, RULE], client: client(answerFrom({ rel })).client, ...over })

test('the topic could not be told: with the switch on the ordinary items stay, still bound to the grant; off, the batch is dropped as before', async () => {
  const on = await prepare({ topic: topicOf(null), topicTwoPass: {} })
  assert.equal(on.status, 'ready')
  assert.deepEqual(on.selected.map(s => s.id), [QUOTE.id])
  assert.equal(on.topicRoute, undefined, 'no topic is recorded')
  assert.equal(on.receipt.topicUnresolved, true)
  assert.equal(on.privateTopicBatch, true)
  assert.equal(on.mayDispatch(), true)
  assert.equal(on.withoutTopic().status, 'skipped', 'a judged item does not outlive the grant')
  assert.ok(!on.extraContext[DECISION_CONTEXT_KEY].includes('Topic '), 'nothing is said about a topic')
  const off = await prepare({ topic: topicOf(null) })
  assert.deepEqual([off.status, off.selected], ['skipped', []])
})

test('a grant withdrawn during the request drops every judged item, switch on or off; without a grant before it no history is asked about', async () => {
  for (const topicTwoPass of [null, {}]) {
    let live = true
    const during = await prepare({ topic: topicOf(null, { allowed: () => live }), topicTwoPass,
      client: { async decide(request) { live = false; return { answers: answerFrom({ rel: { '하늘테크 견적': 0.9 } })(request), model: 'm', usage: null, latencyMs: 1 } } } })
    assert.deepEqual([during.status, during.selected], ['skipped', []])
    const before = await prepare({ topic: topicOf(routeTo('continue', 'a', 'a'), { allowed: () => false }), topicTwoPass })
    assert.deepEqual([before.status, before.selected.length, 'topicRoute' in before, 'privateTopicBatch' in before], ['ready', 1, false, false])
    const failed = await prepare({ topic: topicOf(null), topicTwoPass, client: { async decide() { throw new Error('down') } } })
    assert.deepEqual([failed.status, failed.selected], ['skipped', []])
  }
  let live = true
  const later = await prepare({ topic: topicOf(null, { allowed: () => live }), topicTwoPass: {} })
  live = false
  assert.equal(later.mayDispatch(), false, 'withdrawn after the answer, before the turn is sent')
})

test('a new topic tells the engine to set the earlier items aside, also when nothing new is attached; staying says nothing', async () => {
  const shifted = await prepare({ topic: topicOf(routeTo('separate', 'now', 'a')), topicTwoPass: {} }, {})
  assert.equal(shifted.status, 'ready')
  assert.deepEqual(shifted.selected, [])
  assert.ok(shifted.extraContext[DECISION_CONTEXT_KEY].includes(TOPIC_SHIFT_RULE))
  const split = await prepare({ topic: topicOf(routeTo('split', 'now', 'a')), topicTwoPass: {} })
  assert.ok(split.extraContext[DECISION_CONTEXT_KEY].includes(TOPIC_SHIFT_RULE))
  assert.deepEqual(itemsIn(split.extraContext[DECISION_CONTEXT_KEY]), [QUOTE.id])
  const back = await prepare({ topic: topicOf(routeTo('continue', 'a', 'b')), topicTwoPass: {} })
  assert.ok(back.extraContext[DECISION_CONTEXT_KEY].includes(TOPIC_RETURN_RULE))
  const stayed = await prepare({ topic: topicOf(routeTo('continue', 'a', 'a')), topicTwoPass: {} })
  assert.ok(!/Topic (?:shift|return)/.test(stayed.extraContext[DECISION_CONTEXT_KEY]))
  const empty = await prepare({ topic: topicOf(routeTo('continue', 'a', 'a')), topicTwoPass: {} }, {})
  assert.equal(empty.status, 'empty')
  // off: a route never adds a word, whatever it carries
  const off = await prepare({ topic: topicOf(routeTo('separate', 'now', 'a')) }, {})
  assert.equal(off.status, 'empty')
  assert.deepEqual(off.extraContext, {})
  // the line itself opens no item block (the engine entry splitter and the answer check read those)
  for (const rule of [TOPIC_SHIFT_RULE, TOPIC_RETURN_RULE]) assert.ok(!/\[(?:item|page) id=/.test(rule) && !/[\u2013\u2014]/.test(rule) && !rule.includes('\n'))
})

test('an item the engine still holds for this topic is left out; a changed one, a guarded one and a pinned one are not', async () => {
  const held = new Map([[QUOTE.id, await contextDeliveryKey(QUOTE)], [DUE.id, 'the key of an older version'], [RULE.id, await contextDeliveryKey(RULE)]])
  const asked = []
  const topicTwoPass = { heldFor: arg => { asked.push(arg); return held } }
  const rel = { '하늘테크 견적': 0.9, '바다산업 납기': 0.8, '금액 표기 규칙': 0.9 }
  const out = await prepare({ topic: topicOf(routeTo('continue', 'a', 'a')), topicTwoPass, candidates: [QUOTE, DUE, { ...RULE, mandatory: true }] }, rel)
  assert.deepEqual(asked, [{ transition: 'stay', topic: 'a' }])
  assert.deepEqual(out.selected.map(s => s.id), [RULE.id, DUE.id])
  assert.deepEqual(out.receipt.pruned, { held: 1 }, 'a count, never an id')
  assert.equal(out.receipt.dropped, undefined, 'the person is not told that it could not be attached')
  const guarded = await prepare({ topic: topicOf(routeTo('continue', 'a', 'a')), topicTwoPass, candidates: [{ ...QUOTE, mayRead: () => true }] }, rel)
  assert.deepEqual(guarded.selected.map(s => s.id), [QUOTE.id])
  // held items take no place from new ones
  const one = await prepare({ topic: topicOf(routeTo('continue', 'a', 'a')), topicTwoPass, maxItems: 1, candidates: [QUOTE, DUE] }, rel)
  assert.deepEqual(one.selected.map(s => s.id), [DUE.id])
})

test('a held item the person named is in the fallback that goes out without the topic', async () => {
  const held = new Map([[QUOTE.id, await contextDeliveryKey(QUOTE)]])
  let live = true
  const out = await prepare({ message: '하늘테크 견적 다시 보자', topic: topicOf(routeTo('continue', 'a', 'b'), { allowed: () => live }), topicTwoPass: { heldFor: () => held }, candidates: [QUOTE] }, {})
  assert.deepEqual(out.selected, [])
  assert.ok(out.extraContext[DECISION_CONTEXT_KEY].includes(TOPIC_RETURN_RULE))
  live = false
  const safe = out.withoutTopic()
  assert.deepEqual(safe.selected.map(s => s.id), [QUOTE.id], 'without the return line the engine would not know that the earlier copy applies again')
  assert.ok(!safe.extraContext[DECISION_CONTEXT_KEY].includes('Topic return'))
})

// ---- whole turns through the runtime ----
const world = async (t, options) => {
  const w = await topicWorld(t, options)
  w.items = [{ ...QUOTE }, { ...DUE }, { ...RULE }]
  await w.say('안녕하세요')
  w.enableTopic()
  return w
}
const HANUL = { rel: { '하늘테크 견적': 0.9, '금액 표기 규칙': 0.9 } }, BADA = { rel: { '바다산업 납기': 0.9, '금액 표기 규칙': 0.9 } }

test('turns: stay, move to another topic and come back', async t => {
  const w = await world(t)
  const first = await w.say('첫 이야기를 시작하자', HANUL)
  assert.deepEqual(itemsIn(first.packet), [QUOTE.id, RULE.id])
  const stay = await w.say('이어서 하자', { ...HANUL, route: 'continue_p0' })
  assert.deepEqual(itemsIn(stay.packet), [], 'both are still held')
  assert.ok(!/Topic (?:shift|return)/.test(stay.packet ?? ''))
  const moved = await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
  assert.ok(moved.packet.includes(TOPIC_SHIFT_RULE))
  assert.deepEqual(itemsIn(moved.packet), [DUE.id, RULE.id], 'the shared rule is attached again: the line above set the first copy aside')
  w.items[0] = { ...QUOTE, loadText: () => '하늘테크 견적 v2: 설치비 45만 원' }
  const back = await w.say('아까 그 이야기로 돌아가자', { ...HANUL, route: 'continue_p0' })
  assert.ok(back.packet.includes(TOPIC_RETURN_RULE))
  assert.deepEqual(itemsIn(back.packet), [QUOTE.id], 'only the version that changed')
  assert.match(back.packet, /45만 원/)
  assert.deepEqual(w.topics().map(r => r.topic === w.topics()[0].key), [true, true, false, true])
  assert.deepEqual(Object.keys(w.topics()[0]).sort(), ['assistant', 'key', 'needs', 'parent', 'topic', 'user'], 'the stored record keeps its shape')
})

test('turns: switch off, the same messages repeat every item and say nothing about a topic', async t => {
  const w = await world(t, { switchOn: false })
  const packets = []
  for (const [message, says] of [['첫 이야기를 시작하자', HANUL], ['이어서 하자', { ...HANUL, route: 'continue_p0' }], ['다른 회사 이야기인데', { ...BADA, route: 'separate' }], ['아까 그 이야기로 돌아가자', { ...HANUL, route: 'continue_p0' }]]) packets.push((await w.say(message, says)).packet)
  assert.deepEqual(packets.map(itemsIn), [[QUOTE.id, RULE.id], [QUOTE.id, RULE.id], [DUE.id, RULE.id], [QUOTE.id, RULE.id]])
  assert.ok(packets.every(p => !/Topic (?:shift|return)/.test(p)))
  assert.equal(w.chat.contextDelivered.size, 0)
  assert.equal(w.chat.contextTopicDelivered.size, 0)
})

test('turns: a topic that could not be told attaches the ordinary items and records no topic; off, nothing is attached', async t => {
  for (const [switchOn, expected] of [[true, [DUE.id]], [false, []]]) {
    const w = await world(t, { switchOn })
    await w.say('첫 이야기를 시작하자', HANUL)
    const rows = w.topics().length
    const turn = await w.say('음, 그거 말이야', { rel: { '바다산업 납기': 0.9 }, route: 'abstain' })
    assert.deepEqual(itemsIn(turn.packet), expected)
    assert.equal(w.topics().length, rows)
  }
})

test('turns: consent withdrawn while the thread is loaded again drops the items judged in the same request', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  w.restart()
  let cleared = 0
  w.hooks.onNative = method => { if (method === 'thread/resume' && !cleared) { cleared++; w.evidence.clearTopic(w.scope()) } }
  const turn = await w.say('음, 그거 말이야', { rel: { '바다산업 납기': 0.9 }, route: 'abstain' })
  assert.equal(cleared, 1)
  assert.equal(turn.packet, null)
})

test('turns: after a move that did not complete, the next message of the first topic says so and gets its items again', async t => {
  for (const ending of ['failed', 'interrupted']) {
    const w = await world(t)
    await w.say('첫 이야기를 시작하자', HANUL)
    w.hooks.failNext = ending
    const moved = await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
    assert.ok(moved.packet.includes(TOPIC_SHIFT_RULE))
    assert.equal(w.topics().length, 1, 'the failed turn is no topic')
    const again = await w.say('첫 이야기를 이어서 하자', { ...HANUL, route: 'continue_p0' })
    assert.ok(again.packet.includes(TOPIC_RETURN_RULE), `${ending}: the engine may have been told to set the first topic aside`)
    assert.deepEqual(itemsIn(again.packet), [QUOTE.id, RULE.id], 'nothing is taken for held after it')
    const stay = await w.say('계속하자', { ...HANUL, route: 'continue_p0' })
    assert.equal(stay.packet === null || !stay.packet.includes('Topic return'), true, 'said once')
    assert.deepEqual(itemsIn(stay.packet), [])
  }
})

test('turns: two moves in a row that failed are still set right by the next message of the first topic', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  for (const [message, route] of [['다른 회사 이야기인데', 'separate'], ['첫 이야기를 이어서 하자', 'continue_p0']]) { w.hooks.failNext = true; await w.say(message, { ...BADA, route }) }
  const again = await w.say('첫 이야기를 다시 하자', { ...HANUL, route: 'continue_p0' })
  assert.ok(again.packet.includes(TOPIC_RETURN_RULE))
  assert.deepEqual(itemsIn(again.packet), [QUOTE.id, RULE.id])
})

test('turns: a return that failed is not a delivery: the changed version goes out with the next try', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
  w.items[0] = { ...QUOTE, loadText: () => '하늘테크 견적 v2: 설치비 45만 원' }
  w.hooks.failNext = true
  const tried = await w.say('아까 그 이야기로 돌아가자', { ...HANUL, route: 'continue_p0' })
  assert.match(tried.packet, /45만 원/)
  const again = await w.say('아까 그 이야기로 다시 돌아가자', { ...HANUL, route: 'continue_p0' })
  assert.ok(again.packet.includes(TOPIC_RETURN_RULE))
  assert.match(again.packet, /45만 원/)
})

test('turns: what a turn that did not complete carried is attached again, with a topic and without one', async t => {
  for (const topic of [true, false]) {
    const w = topic ? await world(t) : await topicWorld(t)
    w.items = [{ ...QUOTE }, { ...DUE }, { ...RULE }]
    await w.say('첫 이야기를 시작하자', HANUL)
    w.hooks.failNext = 'interrupted'
    assert.deepEqual(itemsIn((await w.say('납기도 보자', { ...BADA, route: 'continue_p0' })).packet), [DUE.id])
    const again = await w.say('납기를 다시 보자', { ...BADA, route: 'continue_p0' })
    assert.ok(itemsIn(again.packet).includes(DUE.id), `topic ${topic}`)
    assert.ok(!/Topic (?:shift|return)/.test(again.packet), 'nothing was set aside, so nothing is said')
  }
})

test('turns: a move whose end never arrived leaves nothing of the first topic counted as held', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  w.hooks.during = () => { w.chat.reset(); w.chat.setConnection(true) } // the account was signed out and in again while the turn ran
  await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
  w.hooks.during = null
  assert.deepEqual(itemsIn((await w.say('규칙만 보자', { rel: { '금액 표기 규칙': 0.9 } })).packet), [RULE.id])
  assert.deepEqual(itemsIn((await w.say('견적을 다시 보자', HANUL)).packet), [QUOTE.id])
})

test('turns: a failed move is still set right when the thread was loaded anew in between', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  w.hooks.failNext = true
  await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
  w.chat.reset(); w.chat.setConnection(true)
  const again = await w.say('첫 이야기를 이어서 하자', { ...HANUL, route: 'continue_p0' })
  assert.ok(again.packet.includes(TOPIC_RETURN_RULE))
  assert.deepEqual(itemsIn(again.packet), [QUOTE.id, RULE.id])
})

test('turns: a conversation compacted while the turn was running holds nothing of that turn', async t => {
  const w = await world(t)
  w.hooks.during = () => w.chat.markContextCompacted(w.conversationId)
  await w.say('첫 이야기를 시작하자', HANUL)
  w.hooks.during = null
  assert.deepEqual([w.chat.contextTopicDelivered.size, w.chat.contextDelivered.size], [0, 0])
  assert.deepEqual(itemsIn((await w.say('이어서 하자', { ...HANUL, route: 'continue_p0' })).packet), [QUOTE.id, RULE.id])
})

// The record of a topic must be complete (codex-chat-runtime.mjs topicIntake: 'Never describe the old slice as complete or silently create a new root'), so one turn without a topic
// ends it until the person allows it anew. That is so with the switch off as well; it is written down here, not changed.
test('turns: one message whose topic could not be told ends the topic memory of the conversation, switch on or off', async t => {
  for (const switchOn of [true, false]) {
    const w = await world(t, { switchOn })
    await w.say('첫 이야기를 시작하자', HANUL)
    await w.say('음, 그거 말이야', { ...BADA, route: 'abstain' })
    const next = await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
    assert.ok(!w.asks.at(-1).names.includes('topic_route') || w.asks.at(-1).text.includes('음, 그거 말이야'), `switch ${switchOn}: no topic question`)
    assert.ok(!/Topic (?:shift|return)/.test(next.packet ?? ''))
    assert.equal(w.topics().length, 1)
    assert.ok(w.evidence.clearTopic(w.scope())); w.enableTopic()
    await w.say('새로 시작하자', HANUL)
    assert.equal(w.topics().length, 1, 'allowed anew, it starts from there')
  }
})

test('turns: once topic memory has ended, only what the engine was not told to set aside counts as held', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' }) // sets the quote aside; due date and rule go out
  await w.say('음, 그거 말이야', { rel: {}, route: 'abstain' })
  const all = { rel: { ...HANUL.rel, ...BADA.rel } }
  const back = await w.say('견적 이야기로 돌아가자', all)
  assert.deepEqual(itemsIn(back.packet), [QUOTE.id], 'the one that was set aside is attached again; the other two were never set aside and are not repeated')
  assert.equal(w.asks.at(-1).names.filter(n => n.startsWith('rel_')).length, 1)
  await w.say('둘 다 보자', all)
  assert.equal(w.result().status, 'skipped', 'all three are held and none was set aside: nothing to ask, nothing lost')
  w.items[1] = { ...DUE, loadText: () => '납기가 3월 9일로 바뀌었다' }
  assert.deepEqual(itemsIn((await w.say('납기는', all)).packet), [DUE.id], 'a changed one is asked about and attached')
})

test('turns: after a move that failed, an item set aside stays set aside until it is attached again', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  w.hooks.failNext = true
  await w.say('다른 회사 이야기인데', { ...BADA, route: 'separate' })
  const between = await w.say('첫 이야기를 이어서 하자', { rel: { '금액 표기 규칙': 0.9 }, route: 'continue_p0' })
  assert.deepEqual(itemsIn(between.packet), [RULE.id])
  const again = await w.say('견적을 다시 보자', { ...HANUL, route: 'continue_p0' })
  assert.deepEqual(itemsIn(again.packet), [QUOTE.id])
})

test('turns: a compacted conversation holds nothing any more', async t => {
  const w = await world(t)
  await w.say('첫 이야기를 시작하자', HANUL)
  w.chat.markContextCompacted(w.conversationId)
  assert.equal(w.chat.contextTopicDelivered.size, 0)
  const next = await w.say('이어서 하자', { ...HANUL, route: 'continue_p0' })
  assert.deepEqual(itemsIn(next.packet), [QUOTE.id, RULE.id])
})

test('turns: without topic memory an item already held is not asked about again; off it is', async t => {
  for (const switchOn of [true, false]) {
    const w = await topicWorld(t, { switchOn })
    w.items = [{ ...QUOTE }, { ...DUE }]
    await w.say('첫 이야기를 시작하자', HANUL)
    await w.say('이어서 하자', HANUL)
    assert.equal(w.asks.at(-1).names.filter(n => n.startsWith('rel_')).length, switchOn ? 1 : 2)
    assert.deepEqual(itemsIn(w.turns.at(-1).packet), switchOn ? [] : [QUOTE.id])
  }
})
