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

test('Probe 2A: fieldText on + changeGoal during fallback does not bypass fallback guard or re-run runDirectTask', async () => {
  const store = createBrowserTaskStore()
  let calls = 0
  const entry = createDirectBrowserEntry({
    store,
    fieldText: () => true,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async () => {
        calls++
        if (calls === 1) {
          store.changeGoal('dm', '새 목표')
          return { outcome: 'fallback', reason: 'timeout', steps: [], state: {} }
        }
        return { outcome: 'done', steps: [], state: {} }
      },
    },
  })
  const out = await entry.handle({ run: RUN, conversationKey: 'dm', message: '원래 목표', hosts: HOSTS })
  assert.equal(calls, 1)
  assert.deepEqual(out, { handled: false, reason: 'fallback:timeout' })
})

test('Probe 2C: late onStep after forget() does not mutate cancelled task metadata', async () => {
  let clock = 1000
  const store = createBrowserTaskStore({ now: () => clock })
  const inFlight = deferred()
  let taskRef = null, onStepRef = null
  const entry = createDirectBrowserEntry({
    store,
    now: () => clock,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async (_r, req) => { taskRef = store.active('dm'); onStepRef = req.onStep; return inFlight.promise },
    },
  })
  const pending = entry.handle({ run: RUN, conversationKey: 'dm', message: 'g', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  store.forget('dm')
  clock = 2000
  onStepRef({ step: 3, action: 'egdesk_browser_navigate' })
  inFlight.resolve({ outcome: 'done', steps: [], state: {} })
  await pending
  assert.equal(taskRef.status, 'cancelled')
  assert.equal(taskRef.updatedAt, 1000)
  assert.equal(taskRef.lastActionAt, null)
  assert.equal(taskRef.lastKind, undefined)
})

test('Probe 2D: non-object runDirectTask return cancels task instead of leaving it running', async () => {
  const store = createBrowserTaskStore()
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async () => null,
    },
  })
  const out = await entry.handle({ run: RUN, conversationKey: 'dm', message: 'g', hosts: HOSTS })
  assert.deepEqual(out, { handled: false, reason: 'error' })
  assert.equal(store.active('dm'), null)
  assert.equal(store.facts('dm')?.status, 'cancelled')
})

test('Probe 2E: firstFieldText discards old-goal span if changeGoal occurs while picking', async () => {
  const pickGate = deferred()
  let pickedVal = null, firstTextOut = 'NOT_SET', calls = 0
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
            pickedVal = req.questions[0].choices[0].value
            return pickGate.promise
          },
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async (_r, req) => {
        calls++
        if (calls === 1) {
          const pr = req.firstFieldText('[F1] 검색어')
          await new Promise(r => setTimeout(r, 10))
          store.changeGoal('dm', '새검색어 검색해줘')
          pickGate.resolve({ answers: { field_text: C(pickedVal) } })
          firstTextOut = await pr
        }
        return { outcome: 'done', steps: [], state: {} }
      },
    },
  })
  const out = await entry.handle({ run: RUN, conversationKey: 'dm', message: '옛날검색어 검색해줘', hosts: HOSTS })
  assert.equal(out.status, 'done')
  assert.equal(calls, 2)
  assert.equal(firstTextOut, null)
})
