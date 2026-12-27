import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'

function makeInRunRuntime(t, { steerImpl, interruptImpl } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'egd-r1220-inrun-carry-'))
  const store = openChatStore({ dataDir, ownerScope: 'synthetic' })
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }) })

  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    store,
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      inRunMessages: { mode: () => 'on' },
    },
  })
  chat.setConnection(true)
  const engine = chat.engines.get('codex')
  engine.steerContract = () => ({ ok: true })
  if (steerImpl) engine.steerTurn = steerImpl
  if (interruptImpl) engine.interruptTurn = interruptImpl

  const key = 'room-inrun'
  store.createConversation({ clientThreadId: key, localConversationId: 'gen-1' })
  store.bindNative({ clientThreadId: key, conversationId: 'conv-1', engineId: 'codex' })
  chat.threads.set('conv-1', { id: 'conv-1', clientThreadId: key, engineId: 'codex' })
  const run = chat.ensureRun('conv-1', 'turn-1', {
    clientThreadId: key,
    conversationId: 'conv-1',
    requestId: 'req-0',
    nativeTurnId: 'turn-1',
    localRunId: 'lrun-1',
  }, false)
  return { chat, run, key }
}

test('settleInRunMessage interrupt on held-open browser run does not carry the stop text into the next turn', async t => {
  const { chat, run, key } = makeInRunRuntime(t)
  chat.browserRunHolds.set(run, { phase: 'working', turnId: run.runId, cancelled: false, timer: null, key })
  chat.acceptInRunMessage(run, { requestId: 'req-stop', message: '그만해, 취소할게' })

  const decision = await chat.settleInRunMessage(run, 'req-stop', 'interrupt')
  assert.equal(decision, 'interrupt')
  assert.equal(run.status, 'interrupted')
  assert.deepEqual(chat.carriedInputFor(key), [], 'honored stop message must not be carried into next turn')
})

test('settleInRunMessage interrupt whose engine finishes the turn before returning does not carry stop text', async t => {
  let chatRef = null
  let runRef = null
  const { chat, run, key } = makeInRunRuntime(t, {
    interruptImpl: async () => {
      await chatRef.finish(runRef, { id: 'turn-1', status: 'interrupted', items: [], error: null, itemsView: 'full' })
    },
  })
  chatRef = chat
  runRef = run
  chat.acceptInRunMessage(run, { requestId: 'req-stop-2', message: '취소해줘' })

  const decision = await chat.settleInRunMessage(run, 'req-stop-2', 'interrupt')
  assert.equal(decision, 'interrupt')
  assert.deepEqual(chat.carriedInputFor(key), [])
})

test('settleInRunMessage steer that succeeds as turn finishes is not duplicated into next turn', async t => {
  let chatRef = null
  let runRef = null
  const { chat, run, key } = makeInRunRuntime(t, {
    steerImpl: async () => {
      await chatRef.finish(runRef, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
      return { turnId: 'turn-1' }
    },
  })
  chatRef = chat
  runRef = run
  chat.acceptInRunMessage(run, { requestId: 'req-steer-ok', message: 'B부터 해줘' })

  const decision = await chat.settleInRunMessage(run, 'req-steer-ok', 'steer')
  assert.equal(decision, 'steer')
  assert.deepEqual(chat.carriedInputFor(key), [], 'delivered steer message must not be replayed on next turn')
})

test('settleInRunMessage steer that fails after turn finishes still carries the undelivered message to next turn', async t => {
  let chatRef = null
  let runRef = null
  const { chat, run, key } = makeInRunRuntime(t, {
    steerImpl: async () => {
      await chatRef.finish(runRef, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
      throw new Error('turn already completed')
    },
  })
  chatRef = chat
  runRef = run
  chat.acceptInRunMessage(run, { requestId: 'req-steer-fail', message: 'C도 확인해줘' })

  const decision = await chat.settleInRunMessage(run, 'req-steer-fail', 'steer')
  assert.equal(decision, 'failed')
  assert.deepEqual(
    chat.carriedInputFor(key),
    [{ type: 'text', text: 'C도 확인해줘', text_elements: [] }],
    'failed steer message must be preserved for the next turn',
  )
})

test('F4a: failed steer message after finish preserves arrival order ahead of later pending messages', async t => {
  const gate = Promise.withResolvers()
  const { chat, run, key } = makeInRunRuntime(t, {
    steerImpl: async () => {
      await gate.promise
      throw new Error('turn already completed')
    },
  })
  chat.acceptInRunMessage(run, { requestId: 'req-first', message: 'FIRST' })
  chat.acceptInRunMessage(run, { requestId: 'req-second', message: 'SECOND' })

  const settling = chat.settleInRunMessage(run, 'req-first', 'steer')
  await chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  gate.resolve()
  const decision = await settling

  assert.equal(decision, 'failed')
  assert.deepEqual(
    chat.carriedInputFor(key).map(x => x.text),
    ['FIRST', 'SECOND'],
    'earlier failed steer must remain before later pending message',
  )
})

test('F4b: failed interrupt after turn already completed does not stay stuck pending and is carried', async t => {
  const gate = Promise.withResolvers()
  const { chat, run, key } = makeInRunRuntime(t, {
    interruptImpl: async () => {
      await gate.promise
      throw new Error('rpc failed after completion')
    },
  })
  chat.acceptInRunMessage(run, { requestId: 'req-stop-fail', message: 'STOP_AFTER_DONE' })

  const settling = chat.settleInRunMessage(run, 'req-stop-fail', 'interrupt')
  await chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  gate.resolve()
  const decision = await settling

  assert.equal(decision, 'failed')
  assert.deepEqual(chat.pendingInRunMessages(run), [], 'failed interrupt must not remain stuck in pending')
  assert.deepEqual(
    chat.carriedInputFor(key).map(x => x.text),
    ['STOP_AFTER_DONE'],
    'unhonored message after non-interrupted completion must be carried',
  )
})
