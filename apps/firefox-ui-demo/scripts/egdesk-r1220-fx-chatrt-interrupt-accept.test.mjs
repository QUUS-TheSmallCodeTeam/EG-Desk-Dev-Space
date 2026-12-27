import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'

async function fixture({ onCancel, onRpc } = {}) {
  const requests = [], events = [], cancellations = []
  const chat = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'thread' } }
      if (method === 'turn/start') return { turn: { id: 'turn', status: 'inProgress', items: [] } }
      if (method === 'turn/interrupt') {
        const request = Promise.withResolvers()
        requests.push(request)
        if (requests.length === 1) onRpc?.()
        return request.promise
      }
      return {}
    },
    toolProviders: [{
      cancelRun(run) {
        cancellations.push(run.status)
        if (cancellations.length === 1) onCancel?.()
      },
    }],
    respond: () => true,
    emit: event => events.push(event),
  })
  chat.setConnection(true)
  const { conversationId, runId } = await chat.send({ message: 'hi', clientThreadId: 'room' })
  const ids = { conversationId, runId }
  const stop = () => chat.interrupt(ids)
  const complete = status => chat.handleNotification({
    method: 'turn/completed', params: { threadId: conversationId, turn: { id: runId, status, items: [] } },
  }, 'codex')
  const terminalEvents = () => events.filter(e => ['run.stop_requested', 'run.completed'].includes(e.event)).map(e => [e.event, e.details.status])
  return { chat, requests, ids, stop, complete, terminalEvents, cancellations, run: chat.findRun(ids) }
}

for (const status of ['interrupted', 'completed', 'failed']) {
  test(`interrupt: ${status} during one shared request, then a late stop`, async () => {
    const { requests, ids, stop, complete, terminalEvents } = await fixture()
    const first = stop(), joined = stop()
    assert.equal(requests.length, 1)
    await complete(status)
    const late = { ...ids, accepted: false, alreadyTerminal: true, status }
    // The terminal check precedes coalescing: a new caller did not cause this stop.
    assert.deepEqual(await stop(), late)
    requests[0].resolve({})
    const expected = status === 'interrupted' ? { ...ids, accepted: true, stopRequested: true } : late
    assert.deepEqual(await Promise.all([first, joined]), [expected, expected])
    assert.deepEqual(await stop(), late)
    assert.equal(requests.length, 1)
    assert.deepEqual(terminalEvents(), [['run.completed', status]])
  })
}

test('interrupt: acknowledgment before completion emits one stop request and accepts both callers', async () => {
  const { requests, ids, stop, complete, terminalEvents } = await fixture()
  const first = stop(), joined = stop()
  requests[0].resolve({})
  const accepted = { ...ids, accepted: true, stopRequested: true }
  assert.deepEqual(await Promise.all([first, joined]), [accepted, accepted])
  assert.deepEqual(await stop(), accepted)
  await complete('interrupted')
  assert.equal(requests.length, 1)
  assert.deepEqual(terminalEvents(), [['run.stop_requested', 'inProgress'], ['run.completed', 'interrupted']])
})

test('interrupt: disconnected status is not a confirmed stop', async () => {
  const { chat, requests, ids, stop, terminalEvents } = await fixture()
  const first = stop()
  chat.setConnection(false)
  requests[0].resolve({})
  assert.deepEqual(await first, { ...ids, accepted: false, alreadyTerminal: false, status: 'unknown' })
  assert.deepEqual(terminalEvents(), [])
})

test('interrupt: rejected RPC releases the slot, retry can finish before its acknowledgment', async () => {
  const { requests, ids, stop, complete, terminalEvents } = await fixture()
  const first = stop()
  requests[0].reject(new Error('unavailable'))
  await assert.rejects(first)
  const retry = stop()
  assert.equal(requests.length, 2)
  await complete('interrupted')
  requests[1].resolve({})
  assert.deepEqual(await retry, { ...ids, accepted: true, stopRequested: true })
  assert.deepEqual(terminalEvents(), [['run.completed', 'interrupted']])
})

for (const hook of ['onCancel', 'onRpc']) {
  for (const status of ['ack', 'completed', 'interrupted']) {
    test(`interrupt: synchronous reentry at ${hook} shares cancellation and RPC before ${status}`, async () => {
      let joined
      const f = await fixture({ [hook]: () => { joined = f.stop() } })
      const first = f.stop()
      const beforeSettlement = [...f.cancellations]
      if (status !== 'ack') await f.complete(status)
      for (const rpc of f.requests) rpc.resolve({})
      const results = await Promise.all([first, joined])
      assert.equal(f.requests.length, 1)
      assert.deepEqual(beforeSettlement, ['inProgress'])
      const expected = status === 'completed'
        ? { ...f.ids, accepted: false, alreadyTerminal: true, status }
        : { ...f.ids, accepted: true, stopRequested: true }
      assert.deepEqual(results, [expected, expected])
      assert.deepEqual(f.terminalEvents(), status === 'ack' ? [['run.stop_requested', 'inProgress']] : [['run.completed', status]])
      assert.equal(f.chat.pendingInterrupts.has(f.run), false)
    })
  }

  test(`interrupt: yieldComputerRun reenters at ${hook} without a second RPC`, async () => {
    let yielded
    const f = await fixture({ [hook]: () => { yielded = f.chat.yieldComputerRun(f.run, 'personUsing') } })
    const first = f.stop()
    for (const rpc of f.requests) rpc.resolve({})
    assert.equal((await first).accepted, true)
    assert.equal(yielded, true)
    assert.equal(f.requests.length, 1)
    assert.deepEqual(f.cancellations, ['inProgress'])
    assert.deepEqual(f.terminalEvents(), [['run.stop_requested', 'inProgress']])
    assert.equal(f.chat.pendingInterrupts.has(f.run), false)
  })
}

for (const status of ['interrupted', 'completed', 'failed', 'unknown', 'inProgress', 'unconfirmed']) {
  test(`interrupt: RPC rejection after ${status} requires confirmed interruption`, async () => {
    const f = await fixture()
    const callers = [f.stop(), f.stop()]
    assert.equal(f.requests.length, 1)
    if (status === 'unknown') f.chat.setConnection(false)
    else if (status === 'unconfirmed') f.run.status = 'interrupted'
    else if (status !== 'inProgress') await f.complete(status)
    assert.equal(f.run.stopConfirmed, status === 'interrupted')
    const before = f.terminalEvents()
    const error = new Error('no acknowledgment')
    f.requests[0].reject(error)
    for (const outcome of await Promise.allSettled(callers)) {
      if (status === 'interrupted') {
        assert.equal(outcome.status, 'fulfilled')
        assert.deepEqual(outcome.value, { ...f.ids, accepted: true, stopRequested: true })
        assert.deepEqual(before, [['run.completed', 'interrupted']])
      } else {
        assert.equal(outcome.status, 'rejected')
        assert.equal(outcome.reason, error)
      }
    }
    assert.deepEqual(f.terminalEvents(), before)
    assert.equal(f.run.stopRequested, false)
    assert.equal(f.chat.pendingInterrupts.has(f.run), false)
  })
}

for (const origin of ['provider', 'engine']) {
  test(`interrupt: synchronous ${origin} error propagates unchanged and permits retry`, async () => {
    const error = new Error('stop failed')
    const f = await fixture({ onCancel: () => { if (origin === 'provider') throw error } })
    const engine = f.chat.engineOf(f.ids.conversationId)
    const original = engine.interruptTurn
    if (origin === 'engine') engine.interruptTurn = () => { throw error }
    await assert.rejects(f.stop(), reason => reason === error)
    assert.equal(f.chat.pendingInterrupts.has(f.run), false)
    assert.deepEqual(f.terminalEvents(), [])
    engine.interruptTurn = original
    const retry = f.stop()
    assert.equal(f.requests.length, 1)
    f.requests[0].resolve({})
    assert.equal((await retry).accepted, true)
    assert.equal(f.chat.pendingInterrupts.has(f.run), false)
  })
}
