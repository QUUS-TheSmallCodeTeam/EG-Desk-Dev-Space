import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

function makeFinishRaceRuntime() {
  const emitted = []
  const legacy = []
  let boardAdvanceCount = 0
  const gate = Promise.withResolvers()
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    emit: event => emitted.push(event),
    emitLegacy: event => legacy.push(event),
    verifyFile: async () => null,
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      client: { decide: async () => ({ answers: {} }) },
      draftCheck: { mode: () => 'on' },
    },
  })
  chat.advanceBoardChain = () => { boardAdvanceCount++ }
  chat.checkHeldDraft = async (_run, text) => {
    await gate.promise
    return text
  }
  chat.setConnection(true)
  chat.threads.set('conv-1', { id: 'conv-1', clientThreadId: 'room-1', engineId: 'codex' })
  const run = chat.ensureRun('conv-1', 'turn-1', {
    clientThreadId: 'room-1',
    conversationId: 'conv-1',
    requestId: 'req-1',
    nativeTurnId: 'turn-1',
    draftHold: true,
  }, true)
  return { chat, run, emitted, legacy, gate, getBoardAdvanceCount: () => boardAdvanceCount }
}

test('concurrent finish calls during async settleDraftAnswer emit run.completed and advanceBoardChain only once', async () => {
  const { chat, run, emitted, legacy, gate, getBoardAdvanceCount } = makeFinishRaceRuntime()
  await chat.applyItem(run, {
    id: 'msg-1',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Final answer waiting on draft check.',
    completionConfirmed: true,
  }, true)

  const first = chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  await new Promise(resolve => setTimeout(resolve, 10))
  const second = chat.finish(run, { id: 'turn-1', status: 'interrupted', items: [], error: null, itemsView: 'full' })
  gate.resolve()
  await Promise.all([first, second])

  const completedEvents = emitted.filter(e => e.event === 'run.completed')
  const legacyTerminals = legacy.filter(e => e.type === 'assistant-complete' || e.type === 'assistant-error')
  assert.equal(completedEvents.length, 1, 'run.completed must be emitted exactly once')
  assert.equal(legacyTerminals.length, 1, 'legacy terminal event must be emitted exactly once')
  assert.equal(getBoardAdvanceCount(), 1, 'advanceBoardChain must run exactly once')
  assert.equal(run.status, completedEvents[0].details.status)
})

test('finish releasing early for holdRunForBrowserReply does not block the later real finish', async () => {
  const { chat, run, emitted } = makeFinishRaceRuntime()
  let heldOnce = false
  chat.holdRunForBrowserReply = () => {
    if (!heldOnce) { heldOnce = true; return true }
    return false
  }
  chat.checkHeldDraft = async (_run, text) => text

  await chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  assert.equal(run.status, 'inProgress')
  assert.equal(emitted.filter(e => e.event === 'run.completed').length, 0)

  await chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  assert.equal(run.status, 'completed')
  assert.equal(emitted.filter(e => e.event === 'run.completed').length, 1)
})

test('F2a: concurrent interrupted finish during async settleDraftAnswer is preserved as the single terminal outcome', async () => {
  const { chat, run, emitted, gate } = makeFinishRaceRuntime()
  await chat.applyItem(run, {
    id: 'msg-1',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Draft awaiting check.',
    completionConfirmed: true,
  }, true)

  const first = chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  await new Promise(resolve => setTimeout(resolve, 10))
  const second = chat.finish(run, { id: 'turn-1', status: 'interrupted', items: [], error: null, itemsView: 'full' })
  gate.resolve()
  await Promise.all([first, second])

  const completedEvents = emitted.filter(e => e.event === 'run.completed')
  assert.equal(completedEvents.length, 1)
  assert.equal(run.status, 'interrupted')
  assert.equal(completedEvents[0].details.status, 'interrupted')
})

test('F2b: concurrent interrupted finish during settleDraftAnswer is not lost when holdRunForBrowserReply returns true', async () => {
  const { chat, run, emitted, gate } = makeFinishRaceRuntime()
  chat.holdRunForBrowserReply = () => true
  await chat.applyItem(run, {
    id: 'msg-1',
    type: 'agentMessage',
    phase: 'final_answer',
    text: 'Question awaiting check.',
    completionConfirmed: true,
  }, true)

  const first = chat.finish(run, { id: 'turn-1', status: 'completed', items: [], error: null, itemsView: 'full' })
  await new Promise(resolve => setTimeout(resolve, 10))
  const second = chat.finish(run, { id: 'turn-1', status: 'interrupted', items: [], error: null, itemsView: 'full' })
  gate.resolve()
  await Promise.all([first, second])

  const completedEvents = emitted.filter(e => e.event === 'run.completed')
  assert.equal(run.status, 'interrupted', 'interrupted finish must not leave run stuck inProgress')
  assert.equal(completedEvents.length, 1)
  assert.equal(completedEvents[0].details.status, 'interrupted')
})
