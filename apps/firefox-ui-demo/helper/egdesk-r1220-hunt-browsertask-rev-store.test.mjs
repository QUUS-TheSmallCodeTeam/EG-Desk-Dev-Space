import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserTaskStore, createDirectBrowserEntry } from './egdesk-browser-task.mjs'

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const P = p => ({ type: 'predicate', probability: p })
const RUN = { clientThreadId: 'dm', runId: 'r1', browserBinding: { cards: [{ cardId: 'card1', permission: 'interact' }] } }
const HOSTS = { card1: 'a.example.test' }

test('Probe 3A: evicting a TTL-expired running task cancels and aborts it so late done never runs outcomeSink', async () => {
  let clock = 1000, sinks = 0
  const inFlight = deferred()
  let taskRef = null
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100, maxTasks: 1 })
  const entry = createDirectBrowserEntry({
    store,
    now: () => clock,
    outcomeSink: async () => { sinks++; return { status: 'written' } },
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({ client: { decide: async () => ({ answers: { browser_entry: P(0.95), browser_entry_answer: P(0.05), browser_entry_card_0: P(0.95) } }) }, isDecisionCurrent: () => true }),
      runDirectTask: async () => { taskRef = store.active('dm'); return inFlight.promise },
    },
  })
  const pending = entry.handle({ run: RUN, conversationKey: 'dm', message: 'g', hosts: HOSTS })
  await new Promise(r => setImmediate(r))
  clock += 500
  store.create({ conversationKey: 'dm2', cardId: 'c2', goal: 'other' })
  assert.equal(store.get(taskRef.taskId), null)
  assert.equal(taskRef.status, 'cancelled')
  assert.equal(taskRef.abort?.signal?.aborted, true)
  inFlight.resolve({ outcome: 'done', steps: [{ url: 'https://a.example.test/x', actions: [] }], state: {} })
  const out = await pending
  assert.deepEqual(out, { handled: false, reason: 'task_cancelled' })
  assert.equal(taskRef.status, 'cancelled')
  assert.equal(sinks, 0)
})

test('Probe 3B: creating a new task in the same conversation cancels and aborts a TTL-expired running task', () => {
  let clock = 1000
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100 })
  const t1 = store.create({ conversationKey: 'dm', cardId: 'c1', goal: 'g1' })
  const ac1 = new AbortController(); t1.abort = ac1
  clock += 500
  store.create({ conversationKey: 'dm', cardId: 'c1', goal: 'g2' })
  assert.equal(t1.status, 'cancelled')
  assert.equal(ac1.signal.aborted, true)
})

test('Probe 3C: noteQuestion and markAsked ignore TTL-expired, evicted, and foreign tasks without reviving them', () => {
  let clock = 1000
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100, maxTasks: 2 })
  const t1 = store.create({ conversationKey: 'dm', cardId: 'c1', goal: 'g1' })
  t1.status = 'paused'; t1.pause = { kind: 'need_context', code: 'detail_needed' }
  clock += 500
  const t2 = store.create({ conversationKey: 'dm', cardId: 'c1', goal: 'g2' })
  t2.status = 'paused'; t2.pause = { kind: 'need_context', code: 'detail_needed' }
  store.noteQuestion(t1, '질문')
  store.markAsked(t1, true)
  assert.equal(t1.updatedAt, 1000)
  assert.equal(t1.question, null)
  assert.equal(t1.asked, false)
  assert.equal(store.paused('dm')?.taskId, t2.taskId)
  assert.equal(store.active('dm')?.taskId, t2.taskId)

  const other = createBrowserTaskStore({ now: () => clock, ttlMs: 100 })
  const foreign = other.create({ conversationKey: 'dm', cardId: 'c1', goal: 'foreign' })
  foreign.status = 'paused'; foreign.pause = { kind: 'need_context', code: 'detail_needed' }
  clock += 50
  store.noteQuestion(foreign, '외부 질문')
  store.markAsked(foreign, true)
  assert.equal(foreign.question, null)
  assert.equal(foreign.asked, false)
  assert.equal(foreign.updatedAt, 1500)
})

test('Probe 3D: changeGoal resets asked to false alongside clearing question', () => {
  const store = createBrowserTaskStore()
  const t = store.create({ conversationKey: 'dm', cardId: 'c1', goal: 'g' })
  t.status = 'paused'; t.pause = { kind: 'need_context', code: 'detail_needed' }
  store.markAsked(t, true)
  store.noteQuestion(t, '질문')
  store.changeGoal('dm', '새 목표')
  assert.equal(t.question, null)
  assert.equal(t.asked, false)
  assert.equal(store.brief('dm')?.asked, false)
  assert.equal(store.facts('dm')?.asked, false)
})
