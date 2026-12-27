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
const TWO = { clientThreadId: 'dm', runId: 'r1', browserBinding: { cards: [{ cardId: 'card1', permission: 'interact' }, { cardId: 'card2', permission: 'interact' }] } }
const HOSTS = { card1: 'a.example.test', card2: 'b.example.test' }

test('Probe 1B: resuming lock is released before finalize(outcomeSink) so a re-paused task accepts a follow-up handle()', async () => {
  const sinkGate = deferred()
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  let runs = 0, sinkCalls = 0
  const entry = createDirectBrowserEntry({
    store,
    outcomeSink: () => {
      sinkCalls++
      return sinkCalls === 1 ? sinkGate.promise : Promise.resolve({ status: 'written' })
    },
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { task_resume: C('resume_task') } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async () => {
        runs++
        return runs === 1
          ? { outcome: 'escalated', reason: 'human_step', steps: [{ url: 'https://a.example.test/x', actions: [] }], state: {} }
          : { outcome: 'done', steps: [{ url: 'https://a.example.test/y', actions: [] }], state: {} }
      },
    },
  })
  const p1 = entry.handle({ run: ONE, conversationKey: 'dm', message: '답1', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(task.status, 'paused')
  const o2 = await entry.handle({ run: ONE, conversationKey: 'dm', message: '했어', hosts: HOSTS })
  sinkGate.resolve({ status: 'written' })
  const o1 = await p1
  assert.equal(o1.status, 'paused')
  assert.equal(o2.handled, true)
  assert.equal(o2.status, 'done')
  assert.equal(runs, 2)
})

test('Probe 1C: answer resume refreshes updatedAt so task does not expire mid-run', async () => {
  let clock = 1000
  const inFlight = deferred()
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100, maxTasks: 1 })
  const task = store.create({ conversationKey: 'dm', cardId: 'card1', goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'detail_needed' }
  const entry = createDirectBrowserEntry({
    store,
    now: () => clock,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { task_resume: C('resume_task') } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async () => inFlight.promise,
    },
  })
  clock = 1090
  const pending = entry.handle({ run: ONE, conversationKey: 'dm', message: '답변', hosts: HOSTS })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(task.updatedAt, 1090)
  clock = 1110
  assert.equal(store.active('dm'), task)
  inFlight.resolve({ outcome: 'done', steps: [], state: {} })
  const out = await pending
  assert.equal(out.status, 'done')
})

test('Probe 1D: settle change with blank message rejects before binding a card', async () => {
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: null, goal: 'g' })
  task.status = 'paused'; task.pause = { kind: 'need_context', code: 'card_choice_needed' }
  let decideCalls = 0
  const entry = createDirectBrowserEntry({
    store,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: {
          decide: async () => {
            decideCalls++
            return { answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95), browser_entry_card_1: P(0.05) } }
          },
        },
        isDecisionCurrent: () => true,
      }),
      runDirectTask: async () => ({ outcome: 'done', steps: [], state: {} }),
    },
  })
  const out = await entry.settle({ run: TWO, conversationKey: 'dm', optionId: 'change', message: '   ', hosts: HOSTS })
  assert.deepEqual(out, { handled: false, reason: 'not_paused' })
  assert.equal(decideCalls, 0)
  assert.equal(task.cardId, null)
  assert.equal(task.pause?.code, 'card_choice_needed')
})
