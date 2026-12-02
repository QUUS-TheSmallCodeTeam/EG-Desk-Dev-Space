import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createDreamAskNext } from './egdesk-membrain-dream-ask-next.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
const question = 'Which bench was changed?',
  reason = { kind: 'question', about: 'bench', reason: question }
function setup(t, ask) {
  const db = openOntologyStore({ dbPath: ':memory:' })
  db.importGraph(JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))))
  t.after(() => db.close())
  let produce = () => [],
    last
  const d = createDream({
    store: () => db,
    pendingQuestions: ask.pending,
    onCommitted: (c, p, g, id, _run, resolves) => ask.committed(c, p, g, id, resolves),
    engine: async (_, s) => {
      const data = JSON.parse(s.slice(s.lastIndexOf('\n') + 1))
      last = data
      return JSON.stringify({
        operations: produce(data).map((op) => ({
          ...op,
          evidence: [{ turnId: data.freshIds[0], start: 0, end: data.turns.at(-1).sourceSpans.at(-1).end }],
        })),
      })
    },
  })
  return {
    db,
    d,
    write: (f) => {
      produce = f
    },
    last: () => last,
  }
}
test('the stored question is private to the next accepted room turn, never the original or a subsequent turn', async (t) => {
  const keys = ['EGDESK_MEMBRAIN_DREAM', 'EGDESK_MEMBRAIN_DREAM_ASK_NEXT'],
    saved = keys.map((k) => process.env[k])
  for (const k of keys) process.env[k] = 'on'
  t.after(() => keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i]))))
  let tn = 0,
    cn = 0
  const wire = [],
    events = [],
    chat = new CodexChatRuntime({
      respond() {},
      emit: (e) => events.push(e),
      request: async (m, p) => {
        if (m === 'thread/start') return { thread: { id: 'c' + ++cn } }
        if (m === 'turn/start') {
          wire.push(p)
          return { turn: { id: 't' + ++tn, status: 'inProgress' } }
        }
        return {}
      },
    })
  chat.setConnection(true)
  const w = setup(t, chat.dreamAskNext)
  chat.dream = w.d
  w.write(() => [reason])
  const send = (req, room, cid) =>
    chat.send({
      message: 'bench ' + req,
      requestId: req,
      clientThreadId: room,
      ...(cid ? { conversationId: cid } : {}),
    })
  const end = async (r) => {
    await chat.handleNotification({
      method: 'turn/completed',
      params: { threadId: r.conversationId, turn: { id: r.runId, status: 'completed', items: [] } },
    })
    await w.d.flush(r.conversationId)
  }
  const first = await send('one', 'A')
  assert.equal(wire[0].additionalContext?.egdesk_dream_clarifications, undefined)
  await end(first)
  assert.equal(w.db.changeLog().at(-1).kind, 'dream_question')
  assert.equal(chat.dreamAskNext.pending(first.conversationId, null).length, 1)
  const other = await send('two', 'B')
  assert.equal(wire.at(-1).additionalContext?.egdesk_dream_clarifications, undefined)
  w.write(() => [])
  await end(other)
  w.write(() => [reason])
  const next = await send('three', 'A', first.conversationId),
    ctx = wire.at(-1).additionalContext
  assert.equal(ctx.egdesk_dream_clarifications.kind, 'untrusted')
  assert.deepEqual(JSON.parse(ctx.egdesk_dream_clarifications.value), [{ about: 'bench', text: question }])
  assert.match(ctx.egdesk_dream_clarification_rule.value, /already answered/)
  assert.match(ctx.egdesk_dream_clarification_rule.value, /Do not answer it for them/)
  assert.equal(chat.dreamAskNext.pending(first.conversationId, null).length, 0)
  await end(next)
  const third = await send('four', 'A', first.conversationId)
  assert.equal(wire.at(-1).additionalContext?.egdesk_dream_clarifications, undefined)
  await end(third)
  assert.ok(!JSON.stringify(events).includes(question))
})
test('only a later committed answer clears its identified pending question; other scopes, holds and invalid writes do not', async (t) => {
  const ask = createDreamAskNext(),
    w = setup(t, ask),
    send = async (id, text) => {
      w.d.enqueue('room', { id, text, answerId: id })
      await w.d.flush('room')
    }
  w.write(() => [reason])
  await send('a', 'bench changed')
  const id = ask.pending('room', null)[0].id
  assert.equal(ask.ticket('room', 'other'), null)
  w.write(() => [{ kind: 'hold', about: 'bench', reason: 'not sure', resolvesQuestion: id }])
  await send('b', 'still unsure')
  assert.ok(ask.ticket('room', null))
  w.write(() => [{ kind: 'new_thing', label: 'not in text', resolvesQuestion: id }])
  await send('c', 'unclear')
  assert.ok(ask.ticket('room', null))
  const fact = {
    kind: 'world_observation',
    topic: 'bench',
    statement: 'bench is blue',
    timeSlice: 'present',
    layer: 'physical',
    temporalBasis: 'ongoing',
  }
  w.write(() => [{ ...fact, resolvesQuestion: 'unknown' }])
  await send('d', 'bench is blue')
  assert.ok(ask.ticket('room', null))
  w.write((data) => [
    {
      ...fact,
      statement: 'bench B was changed',
      temporalBasis: 'completed',
      timeSlice: 'past',
      resolvesQuestion: data.pendingQuestions[0].id,
    },
  ])
  await send('e', 'bench B was changed')
  assert.equal(w.db.changeLog().at(-1).kind, 'dream_world_observation')
  assert.equal(ask.ticket('room', null), null)
})
