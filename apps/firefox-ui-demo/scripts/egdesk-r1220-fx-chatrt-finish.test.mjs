import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'

const turn = status => ({ id: 't', status, items: [], error: null, itemsView: 'full' })
for (const pending of [[], ['interrupted'], ['failed'], ['failed', 'interrupted'], ['interrupted', 'failed']]) {
  for (const moved of [false, true]) test(`R4f: settle rejects, pending=${pending}, moved=${moved}`, async () => {
    const events = []
    const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, emit: e => events.push(e), emitLegacy() {} })
    chat.setConnection(true)
    chat.threads.set('c', { id: 'c', clientThreadId: 'room', engineId: 'codex' })
    const run = chat.ensureRun('c', 't', { clientThreadId: 'room', conversationId: 'c', nativeTurnId: 't', draftHold: true }, true)
    let epoch = 1
    chat.runEpoch = () => epoch
    const gate = Promise.withResolvers()
    const error = new Error('settle rejected')
    chat.settleTopicAnswer = async (_, status) => { if (status === 'completed') await gate.promise }
    const first = chat.finish(run, turn('completed'))
    for (const status of pending) await chat.finish(run, turn(status))
    if (moved) epoch++
    gate.reject(error)
    await assert.rejects(first, e => e === error)
    const expected = moved ? undefined : pending.at(-1)
    assert.equal(run.status, expected ?? 'inProgress')
    assert.deepEqual(events.filter(e => e.event === 'run.completed').map(e => e.details.status), expected ? [expected] : [])
    assert.equal(chat.finishingRuns.has(run), false)
    assert.ok(!chat.pendingTerminalTurns?.has(run))
    if (!expected) {
      await chat.finish(run, turn('failed'))
      assert.equal(run.status, 'failed')
    }
  })
}
