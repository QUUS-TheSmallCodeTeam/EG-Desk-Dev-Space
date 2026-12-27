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
const ONE_CARD_RUN = { clientThreadId: 'dm', runId: 'r1', browserBinding: { cards: [{ cardId: 'card1', permission: 'interact' }] } }
const TWO_CARD_RUN = { clientThreadId: 'dm', runId: 'r1', browserBinding: { cards: [{ cardId: 'card1', permission: 'interact' }, { cardId: 'card2', permission: 'interact' }] } }
const HOSTS = { card1: 'a.example.test', card2: 'b.example.test' }

test('forget() during decideResume does not resurrect task or run loop/outcomeSink', async () => {
  const gate = deferred()
  let runs = 0, sinks = 0
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  const entry = createDirectBrowserEntry({
    store,
    outcomeSink: async () => { sinks++; return { status: 'written' } },
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: () => gate.promise }, isDecisionCurrent: () => true }),
      runDirectTask: async () => { runs++; return { outcome: 'done', steps: [{ url: 'https://a.example.test/x', actions: [] }], state: {} } },
    },
  })
  const pending = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '답변', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  store.forget('dm')
  gate.resolve({ answers: { task_resume: C('resume_task') } })
  const out = await pending
  assert.equal(out.handled, false)
  assert.equal(task.status, 'cancelled')
  assert.equal(store.get(task.taskId), null)
  assert.equal(runs, 0)
  assert.equal(sinks, 0)
})

test('concurrent handle() calls on the same paused task do not run overlapping loops', async () => {
  const g1 = deferred(), g2 = deferred()
  const gates = [g1, g2]
  let runs = 0, active = 0, maxOverlap = 0
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: () => gates.shift().promise }, isDecisionCurrent: () => true }),
      runDirectTask: async () => {
        runs++; active++; maxOverlap = Math.max(maxOverlap, active)
        await new Promise(r => setTimeout(r, 15))
        active--
        return { outcome: 'done', steps: [{ url: 'https://a.example.test/x', actions: [] }], state: {} }
      },
    },
  })
  const p1 = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '답1', hosts: HOSTS })
  const p2 = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '답2', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  g1.resolve({ answers: { task_resume: C('resume_task') } })
  g2.resolve({ answers: { task_resume: C('resume_task') } })
  const [o1, o2] = await Promise.all([p1, p2])
  assert.equal(runs, 1)
  assert.equal(maxOverlap, 1)
  assert.equal([o1, o2].filter(o => o.handled === true).length, 1)
  assert.equal([o1, o2].filter(o => o.handled === false).length, 1)
})

test('forget() during resolveChoiceContextLine does not resurrect task', async () => {
  const choiceGate = deferred()
  let runs = 0
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'choice_needed' }
  task.askedCandidates = ['A', 'B']
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: req => req.questions[0].name === 'task_resume'
            ? Promise.resolve({ answers: { task_resume: C('resume_task') } })
            : choiceGate.promise,
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async () => { runs++; return { outcome: 'done', steps: [], state: {} } },
    },
  })
  const pending = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '두 번째', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  store.forget('dm')
  choiceGate.resolve({ answers: { browser_choice_reply: C('option_2') } })
  const out = await pending
  assert.equal(out.handled, false)
  assert.equal(task.status, 'cancelled')
  assert.equal(runs, 0)
})

test('forget() during card_choice decideBrowserEntry does not resurrect task (browser or ask_user)', async () => {
  for (const kind of ['browser', 'ask_user']) {
    const entryGate = deferred()
    let runs = 0
    const store = createBrowserTaskStore()
    const task = store.create({ conversationKey: 'dm', cardId: null, goal: 'g' })
    task.status = 'paused'; task.pause = { kind: 'need_context', code: 'card_choice_needed' }
    const entry = createDirectBrowserEntry({
      store,
      provider: {
        directEntryEnabled: () => true,
        reflexScope: () => ({
          client: {
            decide: req => req.questions[0].name === 'task_resume'
              ? Promise.resolve({ answers: { task_resume: C('resume_task') } })
              : entryGate.promise,
          },
          isDecisionCurrent: () => true,
        }),
        runDirectTask: async () => { runs++; return { outcome: 'done', steps: [], state: {} } },
      },
    })
    const pending = entry.handle({ run: TWO_CARD_RUN, conversationKey: 'dm', message: '첫 번째', hosts: HOSTS })
    await new Promise(r => setTimeout(r, 10))
    store.forget('dm')
    entryGate.resolve({
      answers: {
        browser_entry: P(0.95),
        browser_entry_answer: P(0.05),
        browser_entry_card_0: P(0.95),
        browser_entry_card_1: P(kind === 'browser' ? 0.05 : 0.95),
      },
    })
    const out = await pending
    assert.equal(out.handled, false, kind)
    assert.equal(task.status, 'cancelled', kind)
    assert.equal(runs, 0, kind)
  }
})

test('cancel_task arriving after task already completed does not overwrite done status', async () => {
  const gate = deferred()
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: () => gate.promise }, isDecisionCurrent: () => true }),
      runDirectTask: async () => ({ outcome: 'done', steps: [], state: {} }),
    },
  })
  const pending = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '취소', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  task.status = 'done'
  gate.resolve({ answers: { task_resume: C('cancel_task') } })
  const out = await pending
  assert.equal(out.handled, false)
  assert.equal(task.status, 'done')
})

test('ask_page does not report running after task is cancelled during observe', async () => {
  const obsGate = deferred()
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'cannot_proceed', code: 'human_step' }
  const entry = createDirectBrowserEntry({
    store,
    openItems: () => true,
    cardTextInEntry: () => true,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: async () => ({
            answers: {
              open_browser_continue: P(0.01),
              open_browser_retry: P(0.01),
              open_browser_abandon: P(0.01),
              open_browser_ask_page: P(0.97),
            },
          }),
        },
        isDecisionCurrent: () => true,
        callTool: () => obsGate.promise,
      }),
      runDirectTask: async () => ({ outcome: 'done', steps: [], state: {} }),
    },
  })
  const pending = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '화면 뭐 보여?', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  task.status = 'cancelled'
  obsGate.resolve({ snapshot: { text: ['line1'] } })
  const out = await pending
  assert.equal(out.handled, false)
  assert.notEqual(out.status, 'running')
})

test('openItems abandon does not cancel a task that expired during decideOpenItem', async () => {
  let clock = 1000
  const gate = deferred()
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100 })
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'cannot_proceed', code: 'human_step' }
  const entry = createDirectBrowserEntry({
    store,
    now: () => clock,
    openItems: () => true,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: () => gate.promise }, isDecisionCurrent: () => true }),
      runDirectTask: async () => ({ outcome: 'done', steps: [], state: {} }),
    },
  })
  const pending = entry.handle({ run: ONE_CARD_RUN, conversationKey: 'dm', message: '아냐 됐어', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  clock += 500
  gate.resolve({
    answers: {
      open_browser_continue: P(0.01),
      open_browser_retry: P(0.01),
      open_browser_abandon: P(0.97),
      open_browser_ask_page: P(0.01),
    },
  })
  const out = await pending
  assert.equal(out.handled, false)
  assert.equal(task.status, 'paused')
})
