import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

// L49: forgetConversation calls overlap no more: one runs at a time, in arrival order, and a failure does not stop the next.
test('concurrent forgets are serialized and a failure does not block the next', async () => {
  const proto = CodexChatRuntime.prototype
  let inflight = 0, max = 0; const order = []
  const fake = { forgetConversationNow: async (t) => { inflight++; max = Math.max(max, inflight); order.push(t); await new Promise(r => setTimeout(r, 5)); inflight--; if (t === 'b') throw new Error('boom'); return { accepted: true, t } } }
  const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map(t => proto.forgetConversation.call(fake, t)))
  assert.deepEqual(order, ['a', 'b', 'c', 'd']); assert.equal(max, 1)
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
})

// Only the store holds the original message IDs. A failed cleanup must leave them available for a retry.
function memoryFixture(fault) {
  const calls = [], refs = []
  let present = true, pending = 1
  const step = name => {
    calls.push(name)
    if (fault === name) throw new Error('private detail')
  }
  const runtime = {
    forgetConversationNow: CodexChatRuntime.prototype.forgetConversationNow,
    store: {
      getConversation: () => present ? { conversationId: 'native' } : null,
      localMessageIds() { step('read'); return present ? ['a', 'b'] : [] },
      deleteConversation() {
        step('history')
        const deleted = present; present = false
        return { deleted, rows: deleted ? 2 : 0, backups: [] }
      },
    },
    runs: new Map(), heartbeats: new Map(), heartbeatThreads: new Map(), deletedConversations: new Set(),
    postedInstead: new Set(), stoppedCommands: new Map(), carriedInRun: new Map(), turnMemoryNoted: new Set(),
    turnMemoryDelivered: new Map(), contextDelivered: new Map(), turnMemoryShadow: new Map(), turnMemoryLatest: new Map(),
    conversationForgetters: new Map([
      ['pending_readings', () => { step('pending_readings'); const n = pending; pending = 0; return n }],
      ['conversation_memory', ({ messageRefs }) => { refs.push([...messageRefs]); step('conversation_memory'); return messageRefs.length }],
    ]),
    threadEngines: new Map(), operationSlot: () => null,
    engines: new Map([['codex', { threadDeleteSupported: () => true, deleteThread: () => step('engine') }]]),
    pendingSendPreparations: [{ deleted: () => step('guard') }], releaseDeletedCodexEfforts: () => step('release'),
  }
  const forget = () => CodexChatRuntime.prototype.forgetConversation.call(runtime, { clientThreadId: 'room' })
  return { runtime, calls, refs, forget, recover() { fault = null; calls.length = 0 } }
}

for (const failure of ['read', 'pending_readings', 'conversation_memory']) {
  test(`forget stops before deletion on ${failure} failure and retries with original references`, async () => {
    const { forget, calls, refs, recover } = memoryFixture(failure)
    await assert.rejects(forget(), error => error.httpStatus === 503 && !error.message.includes('private detail'))
    const steps = ['read', 'pending_readings', 'conversation_memory', 'engine', 'history', 'guard', 'release']
    assert.deepEqual(calls, steps.slice(0, steps.indexOf(failure) + 1))
    recover()
    const retry = await forget()
    assert.equal(retry.accepted, true)
    assert.deepEqual(calls, steps)
    assert.deepEqual(refs.at(-1), ['chat-message:a', 'chat-message:b'])
    assert.equal(retry.modules.pending_readings, failure === 'conversation_memory' ? 0 : 1)
    recover()
    const again = await forget()
    assert.deepEqual(again.modules, { pending_readings: 0, conversation_memory: 0 })
    assert.deepEqual(refs.at(-1), [])
    assert.deepEqual(calls, ['read', 'pending_readings', 'conversation_memory', 'history', 'guard'])
  })
}

test('forget distinguishes missing reference results from an empty list, no store or no consumer', async () => {
  const { runtime, forget, refs, calls } = memoryFixture()
  for (const lookup of [undefined, () => null]) {
    runtime.store.localMessageIds = lookup
    await assert.rejects(forget(), { httpStatus: 503 })
    assert.deepEqual(calls, [])
  }
  runtime.store.localMessageIds = () => []
  assert.equal((await forget()).history.deleted, true)
  assert.deepEqual(refs, [[]])
  const noStore = memoryFixture()
  noStore.runtime.store = null
  assert.equal((await noStore.forget()).history, null)
  assert.deepEqual(noStore.calls, ['pending_readings', 'conversation_memory'])
  const unused = memoryFixture('read')
  unused.runtime.conversationForgetters.delete('conversation_memory')
  assert.equal((await unused.forget()).history.deleted, true)
})

test('forget preserves optional failures, engine remains and failed history guards', async () => {
  const partial = memoryFixture('engine')
  partial.runtime.conversationForgetters.set('work_placement', () => { throw new Error('optional') })
  const result = await partial.forget()
  assert.equal(result.accepted, true)
  assert.equal(result.modules.work_placement, 'failed')
  assert.equal(result.engineHistory[0].state, 'remains')
  assert.deepEqual(partial.calls.slice(-3), ['history', 'guard', 'release'])
  const failed = memoryFixture('history')
  assert.deepEqual((await failed.forget()).history, { deleted: false, failed: true })
  assert.deepEqual(failed.calls, ['read', 'pending_readings', 'conversation_memory', 'engine', 'history'])
})
