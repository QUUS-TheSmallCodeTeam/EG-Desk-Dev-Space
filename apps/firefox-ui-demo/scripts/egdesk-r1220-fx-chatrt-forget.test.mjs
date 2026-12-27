import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'

for (const count of [0, 1, 2, 249, 499, 500, 501, 1001]) test(`R1a: rollback after ${count} newer deletes`, async () => {
  const row = { clientThreadId: 'fail', localConversationId: 'gen', conversationId: 'c', engineId: 'codex', engineProfileId: 'slot' }
  const store = {
    getConversation: id => id === 'fail' ? row : null,
    deleteConversation(id) {
      if (id === 'fail') throw new Error('busy')
      return { deleted: false, rows: 0, backups: [] }
    },
  }
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, store })
  const engine = chat.engines.get('codex')
  const gate = Promise.withResolvers()
  engine.threadDeleteSupported = () => true
  engine.deleteThread = () => gate.promise
  const ids = chat.deletedConversations
  for (let i = 0; i < 500; i++) ids.add(`old-${i}`)
  const original = [...ids]
  const failed = chat.forgetConversationNow('fail')
  assert.ok(ids.has('fail'))
  const committed = Array.from({ length: count }, (_, i) => `ok-${i}`)
  for (const id of committed) {
    await chat.forgetConversationNow(id)
    assert.ok(ids.has(id))
  }
  gate.resolve({ state: 'deleted' })
  assert.equal((await failed).history.failed, true)
  assert.equal(chat.deletedConversations, ids)
  assert.equal(ids.size, 500)
  assert.ok(!ids.has('fail'))
  assert.deepEqual([...ids].filter(id => id.startsWith('ok-')), committed.slice(-500))
  const expected = [...original, ...committed].slice(-500)
  assert.equal([...ids][0], expected[0])
  assert.deepEqual([...ids], expected)
  if (!count) assert.deepEqual([...ids], Array.from({ length: 500 }, (_, i) => `old-${i}`))
})
