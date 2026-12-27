// How long a person waits before the answer starts when automatic memory is on (EGDESK_MEMBRAIN_AUTO): the reading of the message for the memory (membrainPreTurn) and the choice of
// material (prepareTurnContext) share one cap (codex-chat-runtime.mjs PRE_TURN_CAP_MS / PRE_TURN_COLD_CAP_MS). Forgetting, undoing and the answer to "거기서도 지울까요?" are never cut by it.
// Fake clock, fake decision model, fake engine: nothing here waits for real and nothing is sent.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as runtime from './codex-chat-runtime.mjs'
import { askMemoryForbid } from './egdesk-membrain-auto.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainController } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const { CodexChatRuntime, LATE_CONTEXT_MS, TURN_CONTEXT_BUDGET_MS, TURN_CONTEXT_COLD_BUDGET_MS } = runtime
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.96) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const STEP = 10 // the fake clock moves in steps of 10 ms, so a time read from it is right to about two steps
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= 3 * STEP, `${message ?? 'time'}: ${actual} ms, expected about ${expected} ms`)

// setTimeout and performance.now move only when run() moves them.
function fakeClock(t) {
  let now = 50_000
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(performance, 'now', () => now)
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)) }
  const step = async () => { now += STEP; t.mock.timers.tick(STEP); await settle() }
  return {
    now: () => now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    pass: async ms => { await settle(); for (let gone = 0; gone < ms; gone += STEP) await step() },
    async run(promise) {
      let over = false
      promise.then(() => { over = true }, () => { over = true })
      await settle()
      for (let n = 0; !over && n < 2000; n++) await step()
      assert.ok(over, 'still waiting after 20 s')
      return promise
    },
  }
}
// A decision model that answers after delayOf(first question's name) ms, and like the real client gives up at its time limit (1.5 s unless told otherwise) or when it is cancelled.
function slowJudge(clock, { delayOf, answerOf = () => null, asks = [] }) {
  return { decide: request => new Promise((resolve, reject) => {
    const name = request.questions[0].name, from = clock.now(), limit = request.timeoutMs ?? 1500, delay = delayOf(name, request)
    asks.push({ name, at: from, timeoutMs: request.timeoutMs, input: request.input })
    request.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    if (delay > limit) setTimeout(() => reject(new Error('timeout')), limit)
    else setTimeout(() => resolve({ model: 'fake', usage: USAGE, latencyMs: delay, answers: Object.fromEntries(request.questions.map(q => [q.name, answerOf(q.name, request, q) ?? (q.type === 'predicate' ? { type: 'predicate', probability: 0.97 } : choice(q.choices[0].value))])) }), delay)
  }) }
}

// ── The two together: what the memory reading used is taken off the time to choose material ──
const QUOTE = { id: 'note:quote', kind: 'note', title: '하늘테크 견적', summary: '제어반 견적 메모', loadText: async () => '제어반 견적은 v2까지 보냈다.' }
// readMs: how long the memory reading takes (null: automatic memory is off). chooseMs: how long the decision model takes to choose material. first: a conversation's first message.
function deskOf(t, { readMs = null, chooseMs = 5000, first = false, warm = true, outcome = null, keepLate = false, setup = {}, options = {} } = {}) {
  const clock = fakeClock(t), asks = [], starts = [], calls = [], late = [], collected = []
  const chat = new CodexChatRuntime({
    decisionContext: { mode: () => 'on', configured: () => true, budgetMs: TURN_CONTEXT_BUDGET_MS, coldBudgetMs: TURN_CONTEXT_COLD_BUDGET_MS, warm: () => warm, client: slowJudge(clock, { delayOf: () => chooseMs, asks }),
      collect: async () => { collected.push(clock.now()); return [QUOTE] }, calibrationLog: { record: row => late.push(row) }, ...(keepLate ? { turnMemory: { mode: () => 'off', keepLate: true } } : {}), ...setup },
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 'native-1' }, cwd: params.cwd }
      if (method === 'turn/start') { starts.push({ at: clock.now(), params }); return { turn: { id: 'turn-1', status: 'inProgress', items: [] } } }
      return {}
    }, respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:cap',
    ...(readMs === null ? {} : { membrainPreTurn: async () => { await clock.sleep(readMs); return outcome } }), ...options,
  })
  chat.setConnection(true)
  if (!first) chat.turnPosition = () => ({ kind: 'mid', reason: 'live_thread' })
  const prepare = chat.prepareDecisionContext
  chat.prepareDecisionContext = function (...args) { calls.push(args); return prepare.apply(this, args) }
  return { chat, clock, asks, starts, calls, late, collected,
    async send(message = '하늘테크 견적 어디까지 했지?') {
      const from = clock.now(), sent = await clock.run(chat.send({ message, clientThreadId: 'room', requestId: 'req-1' })), start = starts.at(-1)
      const row = [...chat.runs.values()].flatMap(run => run.activities ?? []).find(item => item.kind === 'decisionContext') ?? null
      return { sent, waited: start.at - from, material: start.params.additionalContext?.egdesk_decision_context?.value ?? null, context: start.params.additionalContext ?? {}, row }
    } }
}

test('one cap for everything read before the answer: 2 s, and 2.2 s for a first message or a cold connection. The limits of each part stay as they were', () => {
  assert.deepEqual([runtime.PRE_TURN_CAP_MS, runtime.PRE_TURN_COLD_CAP_MS], [2000, 2200])
  assert.deepEqual([TURN_CONTEXT_BUDGET_MS, TURN_CONTEXT_COLD_BUDGET_MS, LATE_CONTEXT_MS], [1200, 1800, 1500])
})

test('automatic memory off: the time to choose material, how it is called and what is sent are what they were', async t => {
  for (const [name, options, budget] of [['warm', {}, 1200], ['first message', { first: true }, 1800], ['cold connection', { warm: false }, 1800]]) await t.test(name, async t => {
    const desk = deskOf(t, options), out = await desk.send()
    near(out.waited, budget, name); near(desk.asks[0].timeoutMs, budget, name)
    assert.equal(out.material, null); assert.equal(desk.asks.length, 1)
    assert.deepEqual(desk.calls.map(args => args.slice(2).filter(value => value !== undefined)), [[]], 'nothing new is told to it')
  })
  await t.test('answered in time', async t => { const out = await deskOf(t, { chooseMs: 1000 }).send(); near(out.waited, 1000); assert.match(out.material, /note:quote/) })
})

test('the memory reading took a while: only what is left of the cap goes to choosing material, never more than before', async t => {
  for (const [name, options, left, waited] of [
    ['warm, 0.3 s', { readMs: 300 }, 1200, 1500], ['warm, 0.8 s', { readMs: 800 }, 1200, 2000], ['warm, 1.5 s', { readMs: 1500 }, 500, 2000],
    ['first message, 0.3 s', { readMs: 300, first: true }, 1800, 2100], ['first message, 0.8 s', { readMs: 800, first: true }, 1400, 2200], ['cold connection, 1.5 s', { readMs: 1500, warm: false }, 700, 2200],
  ]) await t.test(name, async t => {
    const desk = deskOf(t, options), out = await desk.send()
    near(desk.asks[0].timeoutMs, left, 'left'); near(out.waited, waited, 'waited'); assert.equal(out.material, null)
  })
  await t.test('0.8 s and an answer after 1 s: the material goes along as before', async t => { const out = await deskOf(t, { readMs: 800, chooseMs: 1000 }).send(); near(out.waited, 1800); assert.match(out.material, /note:quote/) })
})

test('nothing is left of the cap: the answer starts at once, nothing is asked or gathered in vain, and everything else goes along', async t => {
  const outcome = { status: 'forbidden', contextBlock: 'EG-Desk verified host result: removed' }
  for (const [name, options] of [['warm, 2.1 s', { readMs: 2100 }], ['first message, 3 s', { readMs: 3000, first: true }], ['the late answer may be used', { readMs: 2100, keepLate: true }]]) await t.test(name, async t => {
    const screen = [], desk = deskOf(t, { ...options, outcome, setup: { screenContext: { enabled: () => { screen.push(1); return false } } } }), out = await desk.send('그 금고 번호는 잊어 줘')
    near(out.waited, options.readMs, name)
    assert.deepEqual([desk.asks.length, desk.collected.length, screen.length], [0, 0, 0])
    assert.equal(out.material, null); assert.equal(out.context.egdesk_memory_action_result.value, outcome.contextBlock, 'what was forgotten is told to the engine whatever time it took')
    assert.equal(out.sent.runId, 'turn-1')
    await desk.clock.pass(LATE_CONTEXT_MS + 200); assert.deepEqual([desk.asks.length, desk.late.filter(row => row.late).length], [0, 0], 'nor afterwards')
  })
})

test('nothing was asked: neither the record of the answer nor the numbers kept for the thresholds say that the decision model did not answer', async t => {
  for (const [name, readMs] of [['nothing left', 2100], ['5 ms short of the cap: no answer could come in what is left', 1990]]) await t.test(name, async t => {
    const desk = deskOf(t, { readMs }), { row } = await desk.send()
    assert.deepEqual([desk.asks.length, desk.collected.length], [0, 0]); assert.deepEqual(desk.late, [], 'not a timeout of the provider')
    assert.equal(row.title, '컨텍스트 세팅 · 시간이 모자라 자료를 고르지 않음')
    assert.deepEqual([row.detail.outcome, row.detail.reason, row.detail.attached], ['fallback', 'timeout_unsent', false])
  })
  await t.test('asked, and no answer in time: said and counted as before', async t => {
    const desk = deskOf(t, { readMs: 800 }), { row } = await desk.send()
    assert.equal(desk.asks.length, 1); assert.deepEqual(desk.late.map(entry => [entry.feature, entry.fallback]), [['turn_context', 'timeout']])
    assert.equal(row.title, '컨텍스트 세팅 · 결정 모델 응답 없음'); assert.equal(row.detail.reason, 'timeout')
  })
})

test('too little is left for any answer: nothing is sent only to be cut, and the answer starts at once', async t => {
  assert.equal(runtime.PRE_TURN_MIN_MS, 200)
  for (const [name, options, asked] of [['0.05 s', { readMs: 1950 }, 0], ['0.19 s', { readMs: 1810 }, 0], ['0.2 s', { readMs: 1800 }, 1], ['first message, 0.1 s', { readMs: 2100, first: true }, 0]]) await t.test(name, async t => {
    const desk = deskOf(t, options), out = await desk.send()
    assert.equal(desk.asks.length, asked); near(out.waited, asked ? 2000 : options.readMs)
  })
  await t.test('an answer after the budget is still used by the later steps (LATE_CONTEXT_MS): then it is asked, but the screen is not walked for it', async t => {
    const screen = [], desk = deskOf(t, { readMs: 1900, chooseMs: 900, keepLate: true, setup: { screenContext: { enabled: () => { screen.push(1); return false } } } }), out = await desk.send()
    near(desk.asks[0].timeoutMs, 100 + LATE_CONTEXT_MS); near(out.waited, 2000); assert.equal(screen.length, 0)
    await desk.clock.pass(1000); assert.equal(desk.late.filter(row => row.late).length, 1)
  })
  await t.test('automatic memory off: a time limit set shorter than that is used as it is', async t => {
    const desk = deskOf(t, { setup: { budgetMs: 100 } }); near((await desk.send()).waited, 100); assert.equal(desk.asks.length, 1)
  })
})

test('nothing is left of the cap: the connection is not warmed up for a question that is not asked', async t => {
  for (const [readMs, calls] of [[2100, 0], [1900, 0], [300, 1], [null, 1]]) await t.test(String(readMs), async t => {
    let warmed = 0; await deskOf(t, { readMs, setup: { warmup: { beforeTurn: () => { warmed++; return null } } } }).send(); assert.equal(warmed, calls)
  })
})

test('the memory reading failed: the time it took is taken off all the same, and the talk held back meanwhile is let go', async t => {
  const held = [], desk = deskOf(t, { options: { agentProjects: { inspect: async () => null, bindRoom: async () => null },
    membrainPreTurn: async () => { await desk.clock.sleep(1500); held.push(desk.chat.talkHolds.size); throw new Error('reading failed') } } })
  const out = await desk.send('그 금고 번호는 잊어 줘')
  near(desk.asks[0].timeoutMs, 500); near(out.waited, 2000); assert.equal(out.sent.runId, 'turn-1'); assert.equal(out.context.egdesk_memory_action_result, undefined)
  assert.deepEqual(held, [1]); assert.equal(desk.chat.talkHolds.size, 0)
})

test('the rest of the message is the same with no time left as when choosing material ran out of time', async t => {
  const contexts = []
  for (const readMs of [100, 2100]) await t.test(`${readMs} ms`, async t => { contexts.push((await deskOf(t, { readMs }).send()).context) })
  assert.deepEqual(contexts[1], contexts[0])
})

test('an answer that comes after the shortened time still counts for the later steps of the turn (LATE_CONTEXT_MS)', async t => {
  const desk = deskOf(t, { readMs: 1500, chooseMs: 900, keepLate: true }), out = await desk.send()
  near(desk.asks[0].timeoutMs, 500 + LATE_CONTEXT_MS); near(out.waited, 2000); assert.equal(out.material, null)
  await desk.clock.pass(600)
  const rows = desk.late.filter(row => row.late); assert.equal(rows.length, 1); assert.equal(rows[0].attached, false); near(rows[0].lateMs, 400)
})

test('waiting for the connection to warm up comes out of the same cap', async t => {
  const beforeTurn = sleep => ({ warmup: { beforeTurn: () => sleep(1800) } })
  await t.test('automatic memory on', async t => {
    let clock = null; const desk = deskOf(t, { readMs: 1500, setup: beforeTurn(ms => clock.sleep(ms)) }); clock = desk.clock
    const out = await desk.send(); near(out.waited, 2000); assert.equal(desk.asks.length, 0)
  })
  await t.test('off: as before', async t => {
    let clock = null; const desk = deskOf(t, { setup: beforeTurn(ms => clock.sleep(ms)) }); clock = desk.clock
    near((await desk.send()).waited, 1800 + 1200)
  })
})

test('a message that asks to forget is read to its end however long it takes, and what it came to is kept before the answer starts', async t => {
  const order = [], desk = deskOf(t, { options: { agentProjects: { inspect: async () => null, bindRoom: async () => null }, membrainPreTurn: async input => { await desk.clock.sleep(4000); order.push('read'); input.onForgetRead('forbid_failed'); return null } } })
  const leave = desk.chat.leaveTalkBehind
  desk.chat.leaveTalkBehind = function (body, context, read) { order.push(['left behind', read, desk.starts.length]); return leave.call(this, body, context, read) }
  near((await desk.send('그 금고 번호는 잊어 줘')).waited, 4000)
  assert.deepEqual(order, ['read', ['left behind', 'forbid_failed', 0]])
})

// ── The memory reading itself: an ordinary message waits for one decision request, not for one after another ──
const RECORD = '예비 열쇠 번호는 4821이야', OWN = '운송 차량은 두 대야', TALK = '오늘 일정 알려 줘', UNDO = '방금 거 취소', FORGET = '지안아, 운송 차량 얘기 잊어 줘', YES = '네'
const A = { profileId: 'agent-a', label: '지안' }
// said: what the decision model reads in a message, one or several of 'cancel', 'correct', 'forbid', 'do_not_record' and 'delete_common'. delays: how long each question takes. write: how long the record of RECORD takes to be written (its new thing is given a name first).
// own: false leaves the memory empty.
function memoryOf(t, { said = {}, delays = {}, write = 0, options = {}, common = false, own = true } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-preturn-cap-'))), store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  store.importGraph({ schemaVersion: 1, nodes: [{ id: 'van', label: '운송 차량', type: 'concept_handle' }], edges: [], snapshots: [], occurrences: [], referenceEdges: [] })
  const say = (text, about, agent = null) => store.applyFactNote({ aboutConceptId: about, label: `${about} · 사실`, text, scope: agent ? { agentProfileId: agent.profileId, agentLabel: agent.label } : null, provenance: { confirmationId: `c-${text}-${agent?.profileId}`, auto: true } })
  if (own) say(OWN, 'van', common ? A : null); if (own && common) say(OWN, 'van')
  const clock = fakeClock(t), asks = [], runs = []
  const readAs = (words, otherwise, ...kinds) => choice([said[words]].flat().find(kind => kinds.includes(kind)) ?? otherwise)
  const messageOf = request => String(request.input).split('Message:\n').at(-1).split('\n')[0]
  const answers = {
    membrain_correction: words => readAs(words, 'keep', 'cancel', 'correct'), membrain_forbid_intent: words => readAs(words, 'none', 'forbid', 'do_not_record'), membrain_shared_forbid: words => readAs(words, 'other', 'delete_common'),
    membrain_fact_kind: words => choice(words === RECORD ? 'fact' : 'other'), statement: () => choice('neither'),
    membrain_fact_target: () => choice('목록에 없음'), membrain_fact_new_thing: () => choice('real'), membrain_forbid_target: (words, q) => choice(q.choices.map(c => c.value).find(value => value.startsWith(words.includes('열쇠') ? '예비 열쇠' : '운송 차량')) ?? '목록에 없음'),
  }
  const m = createMembrainOntology({ enabled: () => true, auto: () => true, factsEnabled: () => true, newThing: () => true, agentScope: () => common, agentOf: () => (common ? A : null), store: () => store, runsOf: id => runs.filter(run => run.conversationId === id),
    client: slowJudge(clock, { asks, delayOf: name => delays[name] ?? 1, answerOf: (name, request, q) => answers[name]?.(messageOf(request), q) ?? null }), writeText: async () => { await clock.sleep(write); return '예비 열쇠' }, ...options })
  let n = 0
  const turn = () => ({ conversationId: 'conv', runId: `run-${n}`, answerId: `ans-${n}` })
  const has = value => store.readGraph().nodes.some(node => node.type === 'fact' && node.value === value && !node.prohibited)
  return { m, clock, asks, runs, has, names: () => asks.map(ask => ask.name),
    // the record of RECORD, just made by itself. done: written already
    async recorded({ done = true } = {}) {
      n += 1; const out = await clock.run(m.propose({ message: RECORD, turn: turn() })); assert.equal(out.auto, true)
      if (done) { for (let i = 0; i < 500 && m.job(out.jobId).status === 'running'; i++) await clock.pass(STEP); assert.equal(m.job(out.jobId).status, 'done') }
      asks.length = 0; return out
    },
    async before(message, extra = {}) { n += 1; const from = clock.now(), out = await clock.run(m.handlePreTurn({ message, turn: turn(), requestId: `req-${n}`, agent: common ? A : null, ...extra })); return { out, took: clock.now() - from } },
    after: message => clock.run(m.propose({ message, turn: turn() })) }
}
const SLOW = { membrain_correction: 1500, membrain_forbid_intent: 1500 }

test('an ordinary message right after something was recorded: both questions are asked at once, each with its whole time', async t => {
  const r = memoryOf(t, { delays: SLOW }); await r.recorded()
  const { out, took } = await r.before(TALK)
  near(took, 1500); assert.equal(out, null); assert.deepEqual(r.names().sort(), ['membrain_correction', 'membrain_forbid_intent'])
  assert.deepEqual(r.asks.map(ask => ask.timeoutMs), [undefined, undefined], 'no reading of the message is cut short')
  assert.equal(r.has(RECORD), true)
})

test('the same words said again later are a new message: read side by side too', async t => {
  const r = memoryOf(t, { delays: SLOW }); await r.before(TALK); await r.recorded()
  near((await r.before(TALK)).took, 1500); assert.equal(r.asks.length, 2)
})

test('the record is still being written: an ordinary message does not wait for it', async t => {
  const r = memoryOf(t, { write: 9000, delays: { membrain_correction: 400, membrain_forbid_intent: 300 } }), { jobId } = await r.recorded({ done: false })
  const { out, took } = await r.before(TALK)
  near(took, 400); assert.equal(out, null); assert.equal(r.m.job(jobId).status, 'running')
  await r.clock.pass(9000); r.asks.length = 0
  await r.after(TALK); assert.equal(r.names().includes('membrain_correction'), false, 'it was read once already'); assert.equal(r.names().includes('membrain_forbid_intent'), false)
  assert.equal(r.has(RECORD), true)
  for (const words of ['질문 둘', '질문 셋', '질문 넷']) { r.asks.length = 0; await r.before(words); assert.equal(r.names().includes('membrain_correction'), words !== '질문 넷', `${words}: three messages after the record may take it back, this one counts`) }
})

test('"방금 거 취소" while the record is still being written waits for it and takes it back; nothing else is removed', async t => {
  const r = memoryOf(t, { said: { [UNDO]: 'cancel' }, write: 1200, delays: { membrain_correction: 400, membrain_forbid_intent: 900 } }); await r.recorded({ done: false })
  const { out, took } = await r.before(UNDO)
  assert.equal(out.status, 'reverted'); near(took, 1200); assert.equal(r.has(RECORD), false); assert.equal(r.has(OWN), true)
  await r.clock.pass(1000); assert.equal(r.has(OWN), true, 'the other question answers later: nothing comes of it')
  assert.equal((await r.after(UNDO)).status, 'reverted'); assert.equal(r.names().filter(name => name === 'membrain_correction').length, 1)
})

test('the record takes longer than the wait: it is not written any more, and the person is told so before the answer', async t => {
  const told = [], r = memoryOf(t, { said: { [UNDO]: 'cancel' }, write: 4000, delays: { membrain_correction: 400 } }), { jobId } = await r.recorded({ done: false })
  const { out, took } = await r.before(UNDO, { onForgetRead: value => told.push(value) })
  assert.equal(out.status, 'reverted'); assert.match(out.contextBlock, /Result: succeeded/); near(took, 1500); assert.deepEqual(told, [null])
  assert.deepEqual([r.m.job(jobId).status, r.m.job(jobId).reason], ['failed', 'taken_back'])
  await r.clock.pass(5000); assert.equal(r.has(RECORD), false, 'the engine gave its name later: nothing is written'); assert.equal(r.m.job(jobId).reason, 'taken_back'); assert.equal(r.has(OWN), true)
  r.asks.length = 0; assert.equal((await r.after(UNDO)).status, 'reverted'); assert.deepEqual(r.names(), [], 'the answer to it is known')
})

test('the engine that was naming the record fails after it was taken back: it stays taken back, not a failure to remember', async t => {
  const r = memoryOf(t, { said: { [UNDO]: 'cancel' }, options: { writeText: async () => { await r.clock.sleep(4000); throw new Error('engine gone') } } }), { jobId } = await r.recorded({ done: false })
  assert.equal((await r.before(UNDO)).out.status, 'reverted'); await r.clock.pass(5000); assert.equal(r.m.job(jobId).reason, 'taken_back')
})

test('both questions say yes to one message while the record is still being written: nothing older is forgotten in its place, before the answer or after it', async t => {
  const both = '방금 적은 거 지워 줘'
  for (const own of [true, false]) for (const delays of [{ membrain_correction: 400, membrain_forbid_intent: 100 }, SLOW]) await t.test(`${own ? 'something older is there' : 'nothing else is there'}, ${delays.membrain_correction} ms`, async t => {
    const r = memoryOf(t, { own, said: { [both]: ['cancel', 'forbid'] }, write: 6000, delays }); await r.recorded({ done: false })
    const { out, took } = await r.before(both)
    assert.deepEqual([out.status, out.action], ['reverted', 'revert']); near(took, 1500)
    assert.equal((await r.after(both)).status, 'reverted'); await r.clock.pass(6000)
    assert.equal(r.has(RECORD), false); assert.equal(r.has(OWN), own); assert.equal(r.names().includes('membrain_forbid_target'), false)
  })
})

test('the record is still being written even after the answer: it is asked about then, and not written', async t => {
  const delays = { membrain_correction: 1600 }, r = memoryOf(t, { said: { [UNDO]: 'cancel' }, write: 20_000, delays }); await r.recorded({ done: false })
  assert.equal((await r.before(UNDO)).out, null); delays.membrain_correction = 100
  assert.equal((await r.after(UNDO)).status, 'reverted'); await r.clock.pass(20_000); assert.equal(r.has(RECORD), false); assert.equal(r.has(OWN), true)
})

test('a correction of what is still being written: the old words are not written and do not go on standing in for a record', async t => {
  const words = '아니, 예비 열쇠 번호는 7390이야', r = memoryOf(t, { said: { [words]: 'correct' }, write: 4000, options: { correctionFirst: () => true } }); await r.recorded({ done: false })
  assert.deepEqual((await r.m.corrections({ conversationId: 'conv', message: '' })).map(item => item.text), [RECORD])
  assert.equal((await r.before(words)).out.status, 'reverted')
  assert.deepEqual((await r.m.corrections({ conversationId: 'conv', message: '' })).map(item => item.text), [words]); await r.clock.pass(5000)
  assert.deepEqual((await r.m.corrections({ conversationId: 'conv', message: '' })).map(item => item.text), [words]); assert.equal(r.has(RECORD), false)
})

test('a record the person took back is not shown as one that failed; any other failure is', async () => {
  for (const [reason, shown] of [['taken_back', 'none'], ['ontology_changed', 'autoFailed']]) {
    const c = createMembrainController({ failLineOn: () => true, sleep: async () => {}, fetch: async url => ({ ok: true, json: async () => url.startsWith('chrome:') ? { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
      : url.endsWith('/propose') ? { auto: true, jobId: 'j', receiptText: 'record' } : { status: 'failed', reason } }) })
    c.watch('c/r'); await c.ensure('c/r', { message: 'fixture', turn: { conversationId: 'c', runId: 'r', answerId: 'a' } }); assert.equal(c.entry('c/r').status, shown, reason)
  }
})

test('the question about forgetting failed: what the other one said still counts, and the open question about the memory everyone reads is over as ever', async t => {
  await t.test('the record is taken back', async t => {
    const r = memoryOf(t, { said: { [UNDO]: 'cancel' }, delays: { membrain_correction: 300, membrain_forbid_intent: 1600 } }); await r.recorded()
    const { out, took } = await r.before(UNDO); assert.equal(out.status, 'reverted'); near(took, 300); assert.equal(r.has(RECORD), false); assert.equal(r.has(OWN), true)
  })
  await t.test('another message comes instead of a yes, right after a record', async t => {
    const r = memoryOf(t, { common: true, said: { [FORGET]: 'forbid' }, delays: { ...SLOW, membrain_shared_forbid: 200 } }); await r.recorded()
    const first = await r.before(FORGET); assert.match(first.out.contextBlock, /거기서도 지울까요\?/)
    r.runs.push({ conversationId: 'conv', runId: 'run-2', requestId: 'req-2', status: 'completed', stopRequested: false, messages: [{ id: 'a2', role: 'assistant', phase: 'final_answer', status: 'complete', text: '제 기억에서 지웠습니다. 모두가 읽는 기억에도 있습니다. 거기서도 지울까요?' }] })
    r.asks.length = 0
    const { out, took } = await r.before(TALK); assert.equal(out, null); near(took, 1700)
    assert.deepEqual(r.names().sort(), ['membrain_correction', 'membrain_forbid_intent', 'membrain_shared_forbid']); assert.deepEqual([r.has(OWN), r.has(RECORD)], [true, true])
    r.asks.length = 0; assert.equal((await r.before(YES)).out, null); assert.equal(r.names().includes('membrain_shared_forbid'), false); assert.equal(r.has(OWN), true)
  })
})

test('an ordinary message starts no wait for the record; one that takes something back waits from when it arrived, not from when it was read', async t => {
  for (const [words, reads, waits] of [[TALK, {}, []], [UNDO, { [UNDO]: 'cancel' }, [1100]]]) await t.test(words, async t => {
    const r = memoryOf(t, { said: reads, write: 9000, delays: { membrain_correction: 400, membrain_forbid_intent: 300 } }); await r.recorded({ done: false })
    const real = globalThis.setTimeout, made = []; globalThis.setTimeout = (fn, ms, ...rest) => { made.push(ms); return real(fn, ms, ...rest) }
    try { await r.before(words) } finally { globalThis.setTimeout = real }
    const others = made.filter(ms => ms !== 400 && ms !== 300); assert.equal(others.length, waits.length); waits.forEach((ms, i) => near(others[i], ms))
  })
})

test('"잊어 줘" read already, without the rest of what was read: the target is still asked about', async () => {
  const facts = [{ id: 'f1', label: '', aboutLabel: '운송 차량', displayText: OWN, rawText: OWN }]
  const client = { decide: async request => ({ usage: USAGE, answers: { membrain_forbid_target: choice(request.questions[0].choices.map(c => c.value).find(value => value.startsWith('운송 차량'))) } }) }
  const read = await askMemoryForbid({ message: FORGET, facts, client, intent: { status: 'forbid' } })
  assert.equal(read.status, 'forbid'); assert.equal(read.target.id, 'f1'); assert.equal(read.receipt.useCase, 'membrain.forbid'); assert.equal(read.receipt.target.state, 'accepted')
  assert.deepEqual(await askMemoryForbid({ message: FORGET, facts: [], client, intent: { status: 'forbid' } }), { status: 'no_target', reason: 'no_matching_memory', receipt: { useCase: 'membrain.forbid' } })
})

test('whether the message takes the record back was not clear while it was being written: it is asked again after the answer', async t => {
  const delays = { membrain_correction: 1600 }, r = memoryOf(t, { said: { [UNDO]: 'cancel' }, write: 2000, delays }); await r.recorded({ done: false }) // 1.6 s: past its time limit
  const { out, took } = await r.before(UNDO); assert.equal(out, null); near(took, 1500)
  await r.clock.pass(2000); assert.equal(r.has(RECORD), true); delays.membrain_correction = 100
  assert.equal((await r.after(UNDO)).status, 'reverted'); assert.equal(r.has(RECORD), false)
})

test('both questions say yes to one message: only the record just made is taken back, whichever is read first', async t => {
  for (const [first, delays] of [['the record', { membrain_correction: 100, membrain_forbid_intent: 800 }], ['forgetting', { membrain_correction: 800, membrain_forbid_intent: 100 }]]) await t.test(first, async t => {
    const both = '방금 적은 거 지워 줘', r = memoryOf(t, { said: { [both]: ['cancel', 'forbid'] }, delays }); await r.recorded()
    const { out } = await r.before(both); assert.equal(out.action, 'revert'); await r.clock.pass(2000)
    assert.equal(r.has(RECORD), false); assert.equal(r.has(OWN), true); assert.equal(r.names().includes('membrain_forbid_target'), false)
  })
})

test('"잊어 줘" is never cut: every question has its whole time and the forgetting is carried out before the answer', async t => {
  const r = memoryOf(t, { said: { [FORGET]: 'forbid' }, delays: { ...SLOW, membrain_forbid_target: 1500 } }); await r.recorded()
  const told = [], { out, took } = await r.before(FORGET, { onForgetRead: value => told.push(value) })
  assert.equal(out.status, 'forbidden'); near(took, 3000); assert.equal(r.has(OWN), false); assert.equal(r.has(RECORD), true); assert.deepEqual(told, [null])
})

test('forgetting what is still being written: the record is waited for, so that it can be found', async t => {
  const words = '열쇠 번호는 잊어 줘', r = memoryOf(t, { said: { [words]: 'forbid' }, write: 1000, delays: { membrain_correction: 100, membrain_forbid_intent: 100 } }); await r.recorded({ done: false })
  const { out, took } = await r.before(words)
  assert.equal(out.status, 'forbidden'); near(took, 1000); assert.equal(r.has(RECORD), false); assert.equal(r.has(OWN), true)
})

test('told not to remember a message right after something was recorded: read as before', async t => {
  const words = '비밀번호는 비밀이야. 이건 기억하지 마', told = [], r = memoryOf(t, { said: { [words]: 'do_not_record' }, delays: SLOW }); await r.recorded()
  const { out, took } = await r.before(words, { onForgetRead: value => told.push(value) })
  assert.equal(out, null); near(took, 1500); assert.deepEqual(told, ['do_not_record']); r.asks.length = 0
  assert.equal((await r.after(words)).reason, 'forbid_do_not_record'); assert.deepEqual(r.names(), [])
})

test('"네" to "거기서도 지울까요?" however slowly it is read: the memory everyone reads goes too, and nothing else is asked', async t => {
  const r = memoryOf(t, { common: true, said: { [FORGET]: 'forbid', [YES]: 'delete_common' }, delays: { ...SLOW, membrain_shared_forbid: 1500 } })
  const first = await r.before(FORGET); assert.equal(first.out.status, 'forbidden'); assert.match(first.out.contextBlock, /거기서도 지울까요\?/); assert.equal(r.has(OWN), true)
  r.runs.push({ conversationId: 'conv', runId: 'run-1', requestId: 'req-1', status: 'completed', stopRequested: false, messages: [{ id: 'a1', role: 'assistant', phase: 'final_answer', status: 'complete', text: '제 기억에서 지웠습니다. 모두가 읽는 기억에도 있습니다. 거기서도 지울까요?' }] })
  r.asks.length = 0
  const { out, took } = await r.before(YES)
  assert.equal(out.status, 'forbidden'); near(took, 1500); assert.equal(r.has(OWN), false); assert.deepEqual(r.names(), ['membrain_shared_forbid'])
})

test('the whole way: a message right after a record, with every question at its limit, starts the answer within the cap; "잊어 줘" is carried out first', async t => {
  for (const [name, message, waited] of [['ordinary', TALK, 2000], ['forget', FORGET, 3000]]) await t.test(name, async t => {
    const r = memoryOf(t, { said: { [FORGET]: 'forbid' }, delays: { ...SLOW, membrain_forbid_target: 1500 } }); await r.recorded()
    const starts = [], asks = []
    const chat = new CodexChatRuntime({
      decisionContext: { mode: () => 'on', configured: () => true, budgetMs: TURN_CONTEXT_BUDGET_MS, coldBudgetMs: TURN_CONTEXT_COLD_BUDGET_MS, warm: () => true, client: slowJudge(r.clock, { delayOf: () => 5000, asks }), collect: async () => [QUOTE] },
      request: async (method, params) => { if (method === 'thread/start') return { thread: { id: 'native-1' }, cwd: params.cwd }; if (method === 'turn/start') { starts.push({ at: r.clock.now(), params, forgotten: !r.has(OWN) }); return { turn: { id: 'turn-1', status: 'inProgress', items: [] } } } return {} },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:cap', membrainPreTurn: input => r.m.handlePreTurn({ ...input, turn: { ...input.turn, conversationId: 'conv' } }),
    })
    chat.setConnection(true); chat.turnPosition = () => ({ kind: 'mid', reason: 'live_thread' })
    const from = r.clock.now(); await r.clock.run(chat.send({ message, clientThreadId: 'room', requestId: 'req-9' }))
    near(starts[0].at - from, waited); assert.equal(starts[0].forgotten, name === 'forget'); assert.equal(asks.length, name === 'forget' ? 0 : 1)
    assert.equal(Boolean(starts[0].params.additionalContext?.egdesk_memory_action_result), name === 'forget')
  })
})
