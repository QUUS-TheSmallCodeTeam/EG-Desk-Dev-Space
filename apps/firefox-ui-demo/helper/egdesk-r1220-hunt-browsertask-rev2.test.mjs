import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserTaskStore, createDirectBrowserEntry } from './egdesk-browser-task.mjs'

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const P = p => ({ type: 'predicate', probability: p })
const C = v => ({ type: 'choice', choice: v, confidence: 0.95, probabilities: [{ value: v, probability: 0.95 }] })
const ONE = { clientThreadId: 'dm', runId: 'r1', browserBinding: { cards: [{ cardId: 'card1', permission: 'interact' }] } }
const HOSTS = { card1: 'a.example.test' }

test('Probe A1: finalize completion does not delete a later caller resumingTasks lock or lend pendingWrite', async () => {
  const sink1 = deferred(), choiceGate3 = deferred(), inFlight4 = deferred()
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  let runs = 0
  const entry = createDirectBrowserEntry({
    store,
    outcomeSink: () => sink1.promise,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: req => req.questions[0].name === 'task_resume'
            ? Promise.resolve({ answers: { task_resume: C('resume_task') } })
            : choiceGate3.promise,
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async () => {
        runs++
        if (runs === 1) return { outcome: 'escalated', reason: 'human_step', steps: [{ url: 'https://a.example.test/1', actions: [] }], state: {} }
        if (runs === 2) return { outcome: 'needs_user_context', candidates: ['A', 'B'], steps: [{ url: 'https://a.example.test/2', actions: [] }], state: {} }
        if (runs === 3) return inFlight4.promise
        return { outcome: 'done', steps: [{ url: 'https://a.example.test/4', actions: [] }], state: {} }
      },
    },
  })
  const p1 = entry.handle({ run: ONE, conversationKey: 'dm', message: '답1', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  const p2 = entry.handle({ run: ONE, conversationKey: 'dm', message: '했어', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  const p3 = entry.handle({ run: ONE, conversationKey: 'dm', message: '두번째', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  sink1.resolve({ status: 'written_1' })
  const [o1, o2] = await Promise.all([p1, p2])
  const p4 = entry.settle({ run: ONE, conversationKey: 'dm', optionId: 'retry', message: '다시', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  inFlight4.resolve({ outcome: 'needs_user_context', candidates: ['X', 'Y'], steps: [{ url: 'https://a.example.test/3', actions: [] }], state: {} })
  const o4 = await p4
  choiceGate3.resolve({ answers: { browser_choice_reply: C('option_2') } })
  const o3 = await p3
  assert.deepEqual(o1.memoryWrite, { status: 'written_1' })
  assert.equal(o2.memoryWrite, undefined, 'follow-up pause without remember() must not steal o1.memoryWrite')
  assert.deepEqual(o4, { handled: false, reason: 'not_paused' })
  assert.equal(o3.handled, true)
  assert.equal(runs, 3)
})

test('Probe A2: overlapping finalize does not wipe the newer pendingWrite before await', async () => {
  const sink1 = deferred(), sink2 = deferred()
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  let runs = 0, sinks = 0
  const entry = createDirectBrowserEntry({
    store,
    outcomeSink: () => {
      sinks++
      if (sinks === 1) return sink1.promise
      queueMicrotask(() => sink1.resolve({ status: 'written_1' }))
      return sink2.promise
    },
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { task_resume: C('resume_task') } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async () => {
        runs++
        return runs === 1
          ? { outcome: 'escalated', reason: 'human_step', steps: [{ url: 'https://a.example.test/1', actions: [] }], state: {} }
          : { outcome: 'done', steps: [{ url: 'https://a.example.test/2', actions: [] }], state: {} }
      },
    },
  })
  const p1 = entry.handle({ run: ONE, conversationKey: 'dm', message: '답1', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  const p2 = entry.handle({ run: ONE, conversationKey: 'dm', message: '했어', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  sink2.resolve({ status: 'written_2' })
  const [o1, o2] = await Promise.all([p1, p2])
  assert.deepEqual(o1.memoryWrite, { status: 'written_1' })
  assert.deepEqual(o2.memoryWrite, { status: 'written_2' })
})

test('Probe B1: late onStep after pause/TTL expiry or segment replacement is ignored', async () => {
  let clock = 1000, onStep1 = null, calls = 0, liveStepDuringSeg2 = null
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100 })
  const entry = createDirectBrowserEntry({
    store,
    now: () => clock,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async (_r, req) => {
        calls++
        if (calls === 1) {
          onStep1 = req.onStep
          return { outcome: 'max_steps', steps: [{ url: 'https://a.example.test/1', actions: [] }], state: {} }
        }
        onStep1({ step: 9, action: 'egdesk_browser_navigate' })
        liveStepDuringSeg2 = store.active('dm')?.liveStep
        return { outcome: 'needs_free_text', field: '[F1] q', steps: [], state: {} }
      },
    },
  })
  const out = await entry.handle({ run: ONE, conversationKey: 'dm', message: 'g', hosts: HOSTS })
  assert.equal(out.status, 'paused')
  assert.equal(liveStepDuringSeg2, 0, 'stale onStep from replaced segment must be ignored')
  clock = 1500
  assert.equal(store.active('dm'), null)
  onStep1({ step: 4, action: 'egdesk_browser_navigate' })
  assert.equal(store.active('dm'), null, 'late onStep must not revive expired paused task')
})

test('Probe B2: late firstFieldText after task paused returns null without polluting fieldTried', async () => {
  let firstFieldTextRef = null
  const store = createBrowserTaskStore()
  const entry = createDirectBrowserEntry({
    store,
    fieldText: () => true,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: async req => req.questions[0].name === 'browser_entry'
            ? { answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }
            : { answers: { field_text: C(req.questions[0].choices[0].value) } },
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async (_r, req) => { firstFieldTextRef = req.firstFieldText; return { outcome: 'escalated', reason: 'human_step', steps: [], state: {} } },
    },
  })
  await entry.handle({ run: ONE, conversationKey: 'dm', message: '옛날검색어 검색해줘', hosts: HOSTS })
  const task = store.active('dm')
  assert.equal(task.status, 'paused')
  assert.equal(await firstFieldTextRef('[F1] 검색어'), null)
  assert.equal(task.fieldTried, undefined)
})

test('Probe C2: store.progress ignores expired paused, expired running, evicted, and foreign tasks', () => {
  let clock = 1000
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100, maxTasks: 2 })
  const paused = store.create({ conversationKey: 'dm1', cardId: 'card1', goal: 'g1' })
  paused.status = 'paused'; paused.pause = { kind: 'need_context', code: 'detail_needed' }
  const running = store.create({ conversationKey: 'dm2', cardId: 'card1', goal: 'g2' })
  clock = 1500
  store.progress(paused, { step: 2, action: 'egdesk_browser_navigate' })
  assert.equal(store.active('dm1'), null)
  assert.equal(paused.updatedAt, 1000)
  assert.equal(paused.liveStep, 0)

  store.progress(running, { step: 3, action: 'egdesk_browser_navigate' })
  assert.equal(store.active('dm2'), null)
  assert.equal(running.updatedAt, 1000)
  assert.equal(running.liveStep, 0)

  const other = createBrowserTaskStore({ now: () => clock, ttlMs: 100 })
  const foreign = other.create({ conversationKey: 'dm3', cardId: 'card1', goal: 'g3' })
  clock = 1550
  store.progress(foreign, { step: 4, action: 'egdesk_browser_navigate' })
  assert.equal(foreign.updatedAt, 1500)
  assert.equal(foreign.liveStep, 0)
})
