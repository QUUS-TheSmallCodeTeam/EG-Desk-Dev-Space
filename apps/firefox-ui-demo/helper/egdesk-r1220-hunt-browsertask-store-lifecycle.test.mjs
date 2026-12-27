import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserTaskStore } from './egdesk-browser-task.mjs'

test('store.create evicts dead/expired tasks before live tasks and cancels/aborts evicted live task', () => {
  let clock = 1000
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 500, maxTasks: 2 })
  const liveTask = store.create({ conversationKey: 'dm1', cardId: 'c1', goal: 'live' })
  const ac1 = new AbortController(); liveTask.abort = ac1
  const doneTask = store.create({ conversationKey: 'dm2', cardId: 'c2', goal: 'done' })
  doneTask.status = 'done'

  const third = store.create({ conversationKey: 'dm3', cardId: 'c3', goal: 'new' })
  assert.equal(store.get(liveTask.taskId), liveTask, 'live task should not be evicted while a done task exists')
  assert.equal(ac1.signal.aborted, false)
  assert.equal(store.get(doneTask.taskId), null, 'done task should be evicted first')
  assert.equal(store.get(third.taskId), third)

  const ac3 = new AbortController(); third.abort = ac3
  const fourth = store.create({ conversationKey: 'dm4', cardId: 'c4', goal: 'fourth' })
  assert.equal(store.get(liveTask.taskId), null, 'oldest live task is evicted when all slots are live')
  assert.equal(liveTask.status, 'cancelled', 'evicted live task must be marked cancelled')
  assert.equal(ac1.signal.aborted, true, 'evicted live task must be aborted')
  assert.equal(store.get(third.taskId), third)
  assert.equal(store.get(fourth.taskId), fourth)
})

test('store.retry rejects TTL-expired, evicted, and foreign-store tasks', () => {
  let clock = 1000
  const store = createBrowserTaskStore({ now: () => clock, ttlMs: 100, maxTasks: 1 })
  const expired = store.create({ conversationKey: 'dm1', cardId: 'c1', goal: 'g1' })
  expired.status = 'paused'; expired.pause = { kind: 'cannot_proceed', code: 'human_step' }
  clock += 500
  assert.equal(store.active('dm1'), null)
  assert.equal(store.retry(expired), false, 'TTL-expired task must not be retried')
  assert.equal(expired.status, 'paused')

  const evicted = store.create({ conversationKey: 'dm2', cardId: 'c1', goal: 'g2' })
  evicted.status = 'paused'; evicted.pause = { kind: 'cannot_proceed', code: 'human_step' }
  store.create({ conversationKey: 'dm3', cardId: 'c2', goal: 'g3' })
  assert.equal(store.get(evicted.taskId), null)
  assert.equal(store.retry(evicted), false, 'evicted task must not be retried')
  assert.equal(evicted.status, 'cancelled')

  const other = createBrowserTaskStore({ now: () => clock, ttlMs: 100 })
  const foreign = other.create({ conversationKey: 'dm4', cardId: 'c1', goal: 'g4' })
  foreign.status = 'paused'; foreign.pause = { kind: 'cannot_proceed', code: 'human_step' }
  assert.equal(store.retry(foreign), false, 'foreign-store task must not be retried')
  assert.equal(foreign.status, 'paused')
})

test('store.retry and store.changeGoal clear stale fieldTried, askedCandidates, askedField, and question', () => {
  const store = createBrowserTaskStore()
  const task = store.create({ conversationKey: 'dm', cardId: 'c1', goal: '검색해줘' })
  task.status = 'paused'
  task.pause = { kind: 'need_context', code: 'detail_needed' }
  task.fieldTried = ['검색어']
  task.askedCandidates = ['A', 'B']
  task.askedField = { name: '검색어', selector: '#q' }
  task.question = '어떤 검색어를 입력할까요?'

  assert.equal(store.retry(task), true)
  assert.deepEqual(task.fieldTried, [])
  assert.deepEqual(task.askedCandidates, [])
  assert.equal(task.askedField, null)
  assert.equal(task.question, null)

  task.status = 'paused'
  task.pause = { kind: 'need_context', code: 'detail_needed' }
  task.fieldTried = ['검색어']
  task.askedCandidates = ['X', 'Y']
  task.askedField = { name: '검색어', selector: '#q' }
  task.question = '다시 물어봄'

  assert.equal(store.changeGoal('dm', '새검색어 검색해줘'), task)
  assert.deepEqual(task.fieldTried, [])
  assert.deepEqual(task.askedCandidates, [])
  assert.equal(task.askedField, null)
  assert.equal(task.question, null)
})
