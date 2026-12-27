import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

function makeDraftRuntime() {
  const emitted = []
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    emit: event => emitted.push(event),
    emitLegacy: () => {},
    verifyFile: async () => null,
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      client: { decide: async () => ({ answers: {} }) },
      draftCheck: { mode: () => 'on' },
    },
  })
  chat.setConnection(true)
  chat.threads.set('conv-1', { id: 'conv-1', clientThreadId: 'room-1', engineId: 'codex' })
  const run = chat.ensureRun('conv-1', 'turn-1', {
    clientThreadId: 'room-1',
    conversationId: 'conv-1',
    requestId: 'req-1',
    nativeTurnId: 'turn-1',
    draftHold: true,
  }, true)
  return { chat, run, emitted }
}

test('finish with draft hold and turn.truncated does not drop turn.items final answer', async () => {
  const { chat, run } = makeDraftRuntime()
  await chat.finish(run, {
    id: 'turn-1',
    status: 'completed',
    truncated: true,
    itemsView: 'full',
    items: [
      { id: 'msg-1', type: 'agentMessage', phase: 'final_answer', text: 'Truncated turn final answer.', completionConfirmed: true },
    ],
  })
  assert.equal(run.status, 'completed')
  assert.deepEqual(
    run.messages.filter(m => m.role === 'assistant').map(m => m.text),
    ['Truncated turn final answer.'],
  )
})

test('finish with draft hold and truncated item in turn.items releases prior held item and applies overflowing item in order', async () => {
  const { chat, run } = makeDraftRuntime()
  await chat.applyItem(run, {
    id: 'msg-1',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'First held part.',
    completionConfirmed: true,
  }, true)
  assert.equal(run.messages.length, 0, 'first item is held before finish')

  await chat.finish(run, {
    id: 'turn-1',
    status: 'completed',
    truncated: false,
    itemsView: 'full',
    items: [
      { id: 'msg-2', type: 'agentMessage', phase: 'final_answer', text: 'Second truncated part.', truncated: true, completionConfirmed: true },
    ],
  })
  assert.equal(run.status, 'completed')
  assert.deepEqual(
    run.messages.filter(m => m.role === 'assistant').map(m => [m.id, m.text]),
    [['msg-1', 'First held part.'], ['msg-2', 'Second truncated part.']],
  )
})

test('applyItem waits for releaseDraftOriginal before applying an overflowing item so order is preserved', async () => {
  const { chat, run } = makeDraftRuntime()
  const order = []
  chat.verifyFile = async filePath => {
    await new Promise(resolve => setTimeout(resolve, 25))
    order.push(`verify:${filePath}`)
    return null
  }
  await chat.applyItem(run, {
    id: 'msg-1',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'See [a](/tmp/a.txt)',
    completionConfirmed: true,
  }, true)
  await chat.applyItem(run, {
    id: 'msg-2',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Overflow item.',
    truncated: true,
    completionConfirmed: true,
  }, true)
  assert.deepEqual(
    run.messages.filter(m => m.role === 'assistant').map(m => m.id),
    ['msg-1', 'msg-2'],
  )
  assert.equal(order.length, 1, 'prior held item finished artifact verification before overflowing item completed')
})

test('F1a: subsequent applyItem waits for in-flight releasePromise when draft guard is already passthrough', async () => {
  const { chat, run } = makeDraftRuntime()
  const gate = Promise.withResolvers()
  chat.verifyFile = async () => {
    await gate.promise
    return null
  }
  await chat.applyItem(run, {
    id: 'msg-1a',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'See [a](/tmp/a.txt)',
    completionConfirmed: true,
  }, true)
  await chat.applyItem(run, {
    id: 'msg-1b',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Second held part.',
    completionConfirmed: true,
  }, true)

  const guard = chat.topicAnswerGuards.get(run)
  const release = chat.releaseDraftOriginal(run, guard)
  const lateApply = chat.applyItem(run, {
    id: 'msg-2',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Arrived while releasing.',
    completionConfirmed: true,
  }, true)
  await new Promise(resolve => setTimeout(resolve, 10))
  gate.resolve()
  await Promise.all([release, lateApply])

  assert.deepEqual(
    run.messages.filter(m => m.role === 'assistant').map(m => m.id),
    ['msg-1a', 'msg-1b', 'msg-2'],
    'passthrough applyItem must wait for releasePromise before appending msg-2',
  )
})

test('F1b: finish waits for in-flight releasePromise when draft guard is already passthrough', async () => {
  const { chat, run, emitted } = makeDraftRuntime()
  const gate = Promise.withResolvers()
  chat.verifyFile = async () => {
    await gate.promise
    return null
  }
  await chat.applyItem(run, {
    id: 'msg-1a',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'See [a](/tmp/a.txt)',
    completionConfirmed: true,
  }, true)
  await chat.applyItem(run, {
    id: 'msg-1b',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Second held part.',
    completionConfirmed: true,
  }, true)

  const guard = chat.topicAnswerGuards.get(run)
  const release = chat.releaseDraftOriginal(run, guard)
  const finishing = chat.finish(run, {
    id: 'turn-1',
    status: 'completed',
    truncated: false,
    itemsView: 'full',
    items: [
      { id: 'msg-2', type: 'agentMessage', phase: 'final_answer', text: 'Final item.', completionConfirmed: true },
    ],
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(
    emitted.some(e => e.event === 'run.completed'),
    false,
    'run.completed must not emit before releasePromise finishes',
  )
  gate.resolve()
  await Promise.all([release, finishing])

  assert.deepEqual(
    run.messages.filter(m => m.role === 'assistant').map(m => m.id),
    ['msg-1a', 'msg-1b', 'msg-2'],
  )
  const msg1bIdx = emitted.findIndex(e => e.event === 'message.completed' && e.itemId === 'msg-1b')
  const completedIdx = emitted.findIndex(e => e.event === 'run.completed')
  assert.ok(msg1bIdx >= 0 && completedIdx > msg1bIdx, 'msg-1b must complete before run.completed')
})
