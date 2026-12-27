import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'

for (const [count, repeat] of [[0, 'o0'], [0, 'x'], [500, 'x'], [550, 'x'], [1, 'x'], [499, 'x']]) {
  test(`R1a: earlier rollback after ${count} commits and another delete of ${repeat}`, async () => {
    const gate = Promise.withResolvers()
    let row = { clientThreadId: 'x', localConversationId: 'g', conversationId: 'c', engineId: 'codex', engineProfileId: 'slot' }
    const store = {
      getConversation: id => id === 'x' ? row : null,
      deleteConversation(id) {
        if (id === 'x' && row) throw new Error('busy')
        return { deleted: false, rows: 0, backups: [] }
      },
    }
    const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, store })
    const engine = chat.engines.get('codex')
    engine.threadDeleteSupported = () => true
    engine.deleteThread = () => gate.promise
    const ids = chat.deletedConversations
    for (let i = 0; i < 500; i++) ids.add(`o${i}`)
    const expected = new Set(ids)
    const first = chat.forgetConversationNow('x')
    assert.ok(ids.has('x'))
    const commit = async id => {
      const out = await chat.forgetConversationNow(id)
      assert.equal(out.history.rows, 0)
      assert.ok(ids.has(id))
      assert.equal(ids.size, 500)
      expected.delete(id)
      expected.add(id)
      if (expected.size > 500) expected.delete(expected.values().next().value)
    }
    for (let i = 0; i < count; i++) await commit(`new-${i}`)
    if (repeat === 'x') row = null
    await commit(repeat)
    gate.resolve({ state: 'deleted' })
    assert.equal((await first).history.failed, true)
    assert.equal(chat.deletedConversations, ids)
    assert.equal(ids.size, 500)
    assert.equal([...ids].at(-1), repeat)
    assert.equal([...ids][0], [...expected][0])
    assert.deepEqual([...ids], [...expected])
  })
}

for (const second of ['x', 'o0']) for (const firstOut of [0, 1]) {
  test(`R1a: both attempts fail for x and ${second}, release ${firstOut} first`, async () => {
    const gates = [Promise.withResolvers(), Promise.withResolvers()]
    const store = {
      getConversation: id => ({ clientThreadId: id, localConversationId: `g-${id}`, conversationId: `c-${id}`, engineId: 'codex', engineProfileId: 'slot' }),
      deleteConversation() { throw new Error('busy') },
    }
    const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, store })
    const engine = chat.engines.get('codex')
    let index = 0
    engine.threadDeleteSupported = () => true
    engine.deleteThread = () => gates[index++].promise
    const ids = chat.deletedConversations
    for (let i = 0; i < 500; i++) ids.add(`o${i}`)
    const expected = [...ids]
    const pending = [chat.forgetConversationNow('x'), chat.forgetConversationNow(second)]
    assert.equal(index, 2)
    gates[firstOut].resolve({ state: 'deleted' })
    assert.equal((await pending[firstOut]).history.failed, true)
    const other = 1 - firstOut
    const protectedWhilePending = ids.has(other ? second : 'x')
    gates[other].resolve({ state: 'deleted' })
    assert.equal((await pending[other]).history.failed, true)
    assert.ok(protectedWhilePending)
    assert.deepEqual([...ids], expected)
  })
}
