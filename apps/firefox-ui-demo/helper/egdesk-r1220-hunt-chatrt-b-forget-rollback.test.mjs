import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'

function makeForgetFixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'egd-r1220-forget-rollback-'))
  const store = openChatStore({ dataDir, ownerScope: 'synthetic' })
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const emitted = []
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    emit: event => emitted.push(event),
    emitLegacy: () => {},
    store,
  })
  chat.setConnection(true)
  return { chat, store, emitted }
}

test('failed store.deleteConversation rolls back deletedConversations so surviving conversation still emits', async t => {
  const { chat, store, emitted } = makeForgetFixture(t)
  const key = 'room-survive'
  store.createConversation({ clientThreadId: key, localConversationId: 'gen-1' })
  store.bindNative({ clientThreadId: key, conversationId: 'conv-1', engineId: 'codex', engineProfileId: 'slot-1' })
  chat.threads.set('conv-1', { id: 'conv-1', clientThreadId: key, engineId: 'codex' })
  const run = chat.ensureRun('conv-1', 'turn-1', { clientThreadId: key, conversationId: 'conv-1', requestId: 'req-1', nativeTurnId: 'turn-1' }, false)

  const origDelete = store.deleteConversation.bind(store)
  store.deleteConversation = () => { throw new Error('sqlite busy') }
  const res = await chat.forgetConversation(key)
  assert.equal(res.history.failed, true)
  assert.equal(chat.deletedConversations.has(key), false, 'failed deletion must not keep key in deletedConversations')

  emitted.length = 0
  chat.emit(run, 'message.delta', { messageId: 'm1', delta: 'still alive' }, 'm1')
  assert.equal(emitted.length, 1, 'surviving conversation must continue emitting events')

  store.deleteConversation = origDelete
  const done = await chat.forgetConversation(key)
  assert.equal(done.history.deleted, true)
  assert.equal(chat.deletedConversations.has(key), true, 'committed deletion keeps key in deletedConversations')
  emitted.length = 0
  chat.emit(run, 'message.delta', { messageId: 'm1', delta: 'suppressed' }, 'm1')
  assert.equal(emitted.length, 0, 'committed deletion suppresses late events')
})

test('failed conversation_memory forgetter (503) rolls back deletedConversations', async t => {
  const { chat, store, emitted } = makeForgetFixture(t)
  const key = 'room-mem-fail'
  store.createConversation({ clientThreadId: key, localConversationId: 'gen-1' })
  chat.threads.set('conv-2', { id: 'conv-2', clientThreadId: key, engineId: 'codex' })
  const run = chat.ensureRun('conv-2', 'turn-2', { clientThreadId: key, conversationId: 'conv-2', requestId: 'req-2', nativeTurnId: 'turn-2' }, false)
  chat.onForgetConversation('conversation_memory', () => { throw new Error('memory store down') })

  await assert.rejects(() => chat.forgetConversation(key), { httpStatus: 503 })
  assert.equal(chat.deletedConversations.has(key), false)
  emitted.length = 0
  chat.emit(run, 'message.delta', { messageId: 'm2', delta: 'alive after 503' }, 'm2')
  assert.equal(emitted.length, 1)
})

test('replacement conversation created during deleteThread is not poisoned by deletedConversations', async t => {
  const { chat, store, emitted } = makeForgetFixture(t)
  const key = 'room-replaced'
  store.createConversation({ clientThreadId: key, localConversationId: 'gen-old' })
  store.bindNative({ clientThreadId: key, conversationId: 'conv-old', engineId: 'codex', engineProfileId: 'slot-1' })
  const engine = chat.engines.get('codex')
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  engine.threadDeleteSupported = () => true
  engine.deleteThread = async () => {
    entered.resolve()
    await resume.promise
    return { state: 'deleted' }
  }

  const pending = chat.forgetConversation(key)
  await entered.promise
  store.deleteConversation(key)
  store.createConversation({ clientThreadId: key, localConversationId: 'gen-new' })
  resume.resolve()

  const out = await pending
  assert.equal(out.history.failed, true)
  assert.equal(chat.deletedConversations.has(key), false, 'replacement conversation must not be poisoned as deleted')

  chat.threads.set('conv-new', { id: 'conv-new', clientThreadId: key, engineId: 'codex' })
  const newRun = chat.ensureRun('conv-new', 'turn-new', { clientThreadId: key, conversationId: 'conv-new', requestId: 'req-new', nativeTurnId: 'turn-new' }, false)
  emitted.length = 0
  chat.emit(newRun, 'message.delta', { messageId: 'm-new', delta: 'new generation works' }, 'm-new')
  assert.equal(emitted.length, 1)
})

test('F3a: failed forgetConversation at 500-entry cap restores previously evicted deletedConversations IDs', async t => {
  const { chat, store } = makeForgetFixture(t)
  for (let i = 0; i < 500; i++) chat.deletedConversations.add(`old-${i}`)
  assert.equal(chat.deletedConversations.size, 500)

  const key = 'room-cap-fail'
  store.createConversation({ clientThreadId: key, localConversationId: 'gen-1' })
  store.deleteConversation = () => { throw new Error('disk full') }

  const res = await chat.forgetConversation(key)
  assert.equal(res.history.failed, true)
  assert.equal(chat.deletedConversations.has(key), false)
  assert.equal(chat.deletedConversations.has('old-0'), true, 'evicted deleted ID must be restored on rollback')
  assert.equal(chat.deletedConversations.size, 500)
})
