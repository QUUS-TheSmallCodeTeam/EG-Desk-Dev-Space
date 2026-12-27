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
const RUN = { clientThreadId: 'dm', runId: 'r1', browserBinding: { cards: [{ cardId: 'card1', permission: 'interact' }] } }
const HOSTS = { card1: 'a.example.test' }

test('runDirectTask throwing clears abort/liveStep and marks task cancelled instead of stuck running', async () => {
  const store = createBrowserTaskStore()
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async (_run, req) => {
        req.onStep?.({ step: 2, action: 'egdesk_browser_navigate' })
        throw new Error('transport boom')
      },
    },
  })
  const out = await entry.handle({ run: RUN, conversationKey: 'dm', message: '이동해줘', hosts: HOSTS })
  assert.deepEqual(out, { handled: false, reason: 'error' })
  assert.equal(store.active('dm'), null)
  const facts = store.facts('dm')
  assert.equal(facts.status, 'cancelled')
  assert.equal(facts.active, false)
  const task = store.get(facts.taskId)
  assert.equal(task.abort, null)
  assert.equal(task.liveStep, 0)
})

test('forget() during runDirectTask does not overwrite task state/steps or touch cancelled task', async () => {
  const inFlight = deferred()
  const store = createBrowserTaskStore()
  let taskRef = null
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async () => {
        taskRef = store.active('dm')
        return inFlight.promise
      },
    },
  })
  const pending = entry.handle({ run: RUN, conversationKey: 'dm', message: '이동해줘', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  assert.ok(taskRef)
  const updatedBeforeForget = taskRef.updatedAt
  const stateBefore = taskRef.state
  const stepsBefore = taskRef.steps
  store.forget('dm')
  inFlight.resolve({ outcome: 'done', steps: [{ url: 'https://a.example.test/x', actions: [{ ok: true, tool: 'egdesk_browser_navigate' }] }], state: { polluted: true } })
  const out = await pending
  assert.deepEqual(out, { handled: false, reason: 'task_cancelled' })
  assert.equal(taskRef.status, 'cancelled')
  assert.equal(taskRef.steps, stepsBefore)
  assert.equal(taskRef.state, stateBefore)
  assert.equal(taskRef.updatedAt, updatedBeforeForget)
})

test('changeGoal() arriving during chosenText discards old-goal value and replans under the new goal', async () => {
  const pickGate = deferred()
  let pickedValue = null
  const seen = []
  const store = createBrowserTaskStore()
  const entry = createDirectBrowserEntry({
    store,
    fieldText: () => true,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: req => {
            if (req.questions[0].name === 'browser_entry') {
              return Promise.resolve({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } })
            }
            pickedValue = req.questions[0].choices[0].value
            return pickGate.promise
          },
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async (_run, req) => {
        seen.push({ goal: req.goal, values: req.values ?? null })
        if (seen.length === 1) return { outcome: 'needs_free_text', field: '[F1] 검색어', label: '검색어', steps: [], state: {} }
        return { outcome: 'done', steps: [], state: {} }
      },
    },
  })
  const pending = entry.handle({ run: RUN, conversationKey: 'dm', message: '옛날검색어 검색해줘', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  assert.ok(pickedValue)
  store.changeGoal('dm', '새검색어 검색해줘')
  pickGate.resolve({ answers: { field_text: C(pickedValue) } })
  const out = await pending
  assert.equal(out.status, 'done')
  assert.equal(seen.length, 2)
  assert.equal(seen[1].values, null, 'old-goal field value must not be passed to replanned segment')
  assert.match(seen[1].goal, /새검색어 검색해줘/)
})

test('changeGoal() arriving during chosenText with null pick replans instead of pausing on old undecided field', async () => {
  const pickGate = deferred()
  const seen = []
  const store = createBrowserTaskStore()
  const entry = createDirectBrowserEntry({
    store,
    fieldText: () => true,
    canContinue: () => true,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: req => {
            if (req.questions[0].name === 'browser_entry') {
              return Promise.resolve({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } })
            }
            return pickGate.promise
          },
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async (_run, req) => {
        seen.push({ goal: req.goal })
        if (seen.length === 1) {
          return {
            outcome: 'escalated',
            reason: 'uncertain',
            ranked: [{ value: '[F1] 검색어' }, { value: '[F2] 메모' }],
            steps: [{ url: 'https://a.example.test/x', actions: [] }],
            state: {},
          }
        }
        return { outcome: 'done', steps: [], state: {} }
      },
    },
  })
  const pending = entry.handle({ run: RUN, conversationKey: 'dm', message: '옛날검색어 검색해줘', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  store.changeGoal('dm', '새검색어 검색해줘')
  pickGate.resolve({ answers: { field_text: C('none') } })
  const out = await pending
  assert.equal(out.status, 'done')
  assert.equal(seen.length, 2)
  assert.match(seen[1].goal, /새검색어 검색해줘/)
})
