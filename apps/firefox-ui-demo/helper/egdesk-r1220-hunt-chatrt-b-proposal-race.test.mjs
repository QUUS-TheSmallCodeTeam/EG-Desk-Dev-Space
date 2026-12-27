import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

function makeProposalRaceRuntime(decideImpl) {
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      client: { decide: decideImpl },
      proposalRegistry: { mode: () => 'on' },
    },
  })
  chat.setConnection(true)
  chat.threads.set('conv-p', { id: 'conv-p', clientThreadId: 'room-p', engineId: 'codex' })
  return chat
}

test('slow registerProposals from an earlier run must not overwrite a newer run openProposals slot', async () => {
  const slowGate = Promise.withResolvers()
  let call = 0
  const chat = makeProposalRaceRuntime(async request => {
    call++
    if (call === 1) await slowGate.promise
    return {
      answers: Object.fromEntries(request.questions.map(q => [q.name, { type: 'predicate', probability: q.name.startsWith('pq_') ? 0.95 : 0.05 }])),
    }
  })

  const run1 = { conversationId: 'conv-p', clientThreadId: 'room-p', runId: 'turn-1', answerId: 'conv-p/turn-1', status: 'completed' }
  const run2 = { conversationId: 'conv-p', clientThreadId: 'room-p', runId: 'turn-2', answerId: 'conv-p/turn-2', status: 'completed' }

  const p1 = chat.registerProposals(run1, '이 순서대로 실행해도 될까요?', '실행 전 물어봐줘')
  // Run 2 finishes with a plain statement (no proposals) and supersedes run 1.
  await chat.registerProposals(run2, '완료했습니다.', '진행해줘')
  assert.deepEqual(chat.openItemsFor('conv-p'), [], 'run2 cleared open proposals')

  slowGate.resolve()
  await p1
  assert.deepEqual(chat.openItemsFor('conv-p'), [], 'stale run1 completion must not resurrect superseded proposals')
})

test('slow registerProposals from run1 must not overwrite newer proposals registered by run2', async () => {
  const slowGate = Promise.withResolvers()
  let call = 0
  const chat = makeProposalRaceRuntime(async request => {
    call++
    if (call === 1) await slowGate.promise
    return {
      answers: Object.fromEntries(request.questions.map(q => [q.name, { type: 'predicate', probability: q.name.startsWith('pq_') ? 0.95 : 0.05 }])),
    }
  })

  const run1 = { conversationId: 'conv-p', clientThreadId: 'room-p', runId: 'turn-1', answerId: 'conv-p/turn-1', status: 'completed' }
  const run2 = { conversationId: 'conv-p', clientThreadId: 'room-p', runId: 'turn-2', answerId: 'conv-p/turn-2', status: 'completed' }

  const p1 = chat.registerProposals(run1, '첫 번째 작업을 실행해도 될까요?', '첫 요청')
  await chat.registerProposals(run2, '두 번째 작업을 진행할까요?', '두 번째 요청')
  assert.deepEqual(chat.openItemsFor('conv-p').map(i => i.runId), ['turn-2'])

  slowGate.resolve()
  await p1
  assert.deepEqual(chat.openItemsFor('conv-p').map(i => i.runId), ['turn-2'], 'run2 proposal must stay intact')
})

test('registerProposals does not write proposals if conversation was deleted while decide was in flight', async () => {
  const gate = Promise.withResolvers()
  const chat = makeProposalRaceRuntime(async request => {
    await gate.promise
    return {
      answers: Object.fromEntries(request.questions.map(q => [q.name, { type: 'predicate', probability: q.name.startsWith('pq_') ? 0.95 : 0.05 }])),
    }
  })

  const run1 = { conversationId: 'conv-p', clientThreadId: 'room-p', runId: 'turn-1', answerId: 'conv-p/turn-1', status: 'completed' }
  const p1 = chat.registerProposals(run1, '실행해도 될까요?', '요청')
  chat.deletedConversations.add('room-p')
  gate.resolve()
  await p1
  assert.deepEqual(chat.openItemsFor('conv-p'), [], 'deleted conversation must not receive late proposals')
})
