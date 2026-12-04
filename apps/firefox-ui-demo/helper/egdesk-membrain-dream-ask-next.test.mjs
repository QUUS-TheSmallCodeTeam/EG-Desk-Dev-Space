import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { ASK_NEXT_INSTRUCTION, createDreamAskNext } from './egdesk-membrain-dream-ask-next.mjs'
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
          evidence: [{ mood:'statement', turnId: data.freshIds[0], start: 0, end: data.turns.at(-1).sourceSpans.at(-1).end }],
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
  // Even a context shaper that drops all candidate entries cannot remove the fixed cue or its bounded data.
  chat.shapeEngineContext = () => ({ context: null, spilled: new Set() })
  const next = await send('three', 'A', first.conversationId),
    ctx = wire.at(-1).additionalContext
  assert.equal(ctx.egdesk_dream_clarifications.kind, 'untrusted')
  assert.deepEqual(JSON.parse(ctx.egdesk_dream_clarifications.value), [{ about: 'bench', text: question }])
  const input = wire.at(-1).input
  assert.equal(input[0].text, 'bench three')
  assert.equal(input.length, 2)
  assert.match(input[1].text, /required step/)
  assert.match(input[1].text, /one sentence/)
  assert.match(input[1].text, /only if the current message already answers it/)
  assert.ok(!input[1].text.includes(question))
  assert.equal(ctx.egdesk_dream_clarification_rule, undefined)
  const remaining = () => chat.dreamAskNext.pending(first.conversationId, null).length
  assert.equal(remaining(), 1, 'native acceptance is not publication')
  await end(next)
  assert.equal(remaining(), 1, 'no final answer to the person')
  const retry = await send('retry', 'A', first.conversationId)
  assert.equal(wire.at(-1).input.at(-1).text, input[1].text)
  const note = (method, id, phase, text) =>
    chat.handleNotification({
      method,
      params: { threadId: retry.conversationId, turnId: retry.runId, item: { id, type: 'agentMessage', phase, text } },
    })
  await note('item/completed', 'work', 'commentary', 'Some work')
  assert.equal(remaining(), 1)
  await note('item/started', 'result', 'final_answer', '')
  assert.equal(remaining(), 1)
  await note('item/completed', 'result', 'final_answer', 'The answer is here.')
  assert.equal(remaining(), 0)
  assert.ok(events.some((e) => e.event === 'message.completed' && e.details.text === 'The answer is here.'))
  await end(retry)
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

test('multiple questions stay FIFO, one per published answer', () => {
  const a = createDreamAskNext(),
    cid = 'c',
    rows = ['q1', 'q2'].map((id, i) => ({
      kind: 'dream_question',
      changeId: id,
      about: 'fixture',
      reason: 'Which field ' + i + '?',
      provenance: { conversationId: cid, answerId: 'old' },
    }))
  for (const r of rows) a.committed(cid, null, { membrainLog: rows }, r.changeId)
  const run = {},
    ticket = a.ticket(cid, null)
  assert.deepEqual(
    JSON.parse(ticket.context.egdesk_dream_clarifications.value).map((x) => x.text),
    ['Which field 0?'],
  )
  a.bind(run, ticket)
  a.published(run)
  a.published(run)
  assert.deepEqual(
    a.pending(cid, null).map((q) => q.id),
    ['q2'],
  )
})

test('ASK_NEXT cue enforces direct question formatting and rejects declarative substitutes without exposing untrusted data in input', () => {
  const a = createDreamAskNext(),
    cid = 'c-cue',
    secret = 'Whether the scheduled job was registered has not been confirmed.'
  a.committed(
    cid,
    null,
    {
      membrainLog: [
        {
          kind: 'dream_question',
          changeId: 'q-cue',
          about: 'scheduled job',
          reason: secret,
          provenance: { conversationId: cid, answerId: 'a1' },
        },
      ],
    },
    'q-cue',
  )
  const ticket = a.ticket(cid, null)
  assert.equal(ticket.cue.text, ASK_NEXT_INSTRUCTION)
  assert.match(ticket.cue.text, /ending with "\?"/)
  assert.match(ticket.cue.text, /Never substitute a declarative statement/)
  assert.match(ticket.cue.text, /read both its "about" subject and "text" gap/)
  assert.match(ticket.cue.text, /rejecting one alternative without naming the actual source\/answer/)
  assert.ok(!ticket.cue.text.includes(secret))
  assert.equal(ticket.context.egdesk_dream_clarifications.kind, 'untrusted')
  assert.deepEqual(JSON.parse(ticket.context.egdesk_dream_clarifications.value), [{ about: 'scheduled job', text: secret }])
})

test('DREAM writer prompt adds direct-question rule only when ASK_NEXT pendingQuestions is wired', async (t) => {
  const db = openOntologyStore({ dbPath: ':memory:' })
  db.importGraph(JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))))
  t.after(() => db.close())
  const prompts = []
  const mk = (pendingQuestions) =>
    createDream({
      store: () => db,
      pendingQuestions,
      engine: async (_run, prompt) => {
        prompts.push(prompt)
        return JSON.stringify({ operations: [] })
      },
    })
  const offDream = mk(null)
  offDream.enqueue('room-off', { id: 't1', text: 'test note', answerId: 'a1' })
  await offDream.flush('room-off')
  const ask = createDreamAskNext()
  const onDream = mk(ask.pending)
  onDream.enqueue('room-on', { id: 't2', text: 'test note', answerId: 'a2' })
  await onDream.flush('room-on')
  assert.equal(prompts.length, 2)
  assert.doesNotMatch(prompts[0], /question\.reason MUST be one short, directly askable question/)
  assert.match(prompts[1], /question\.reason MUST be one short, directly askable question/)
  assert.match(prompts[1], /use kind "hold" instead/)
})
