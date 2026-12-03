import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { modeGatedClient } from './egdesk-upper-bundle.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
import { createDreamGate, DREAM_GATE_MIN_GAP_MS } from './egdesk-membrain-dream-gate.mjs'
const graph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url)))
const message = '회사 서버는 현재 맥북이야.'
const stub = (p) => ({ type: 'predicate', probability: p })
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { resolve, promise }
}
const open = (t) => {
  const db = openOntologyStore({ dbPath: ':memory:' })
  db.importGraph(graph)
  t.after(() => db.close())
  return db
}
function harness(t, sequence, { mode = 'on', gateText = message } = {}) {
  const db = open(t),
    requests = [],
    writers = []
  const provider = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => 'fixture-key-never-sent',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      const [name] = Object.keys(body.questions),
        p = sequence[requests.length - 1]
      if (p === 'error') throw Error('fixture transport failure')
      return Response.json({
        answers: p === 'malformed' ? { [name]: { type: 'score', score: 1 } } : { [name]: { type: 'noul', noul: p } },
      })
    },
  })
  const client = modeGatedClient(provider, { mode: () => mode, configured: () => true })
  const dream = createDream({
    store: () => db,
    gate: createDreamGate({ client, gapMs: 0 }),
    engine: async (_run, text) => {
      writers.push(text)
      return '{"operations":[]}'
    },
  })
  dream.enqueue('room', { id: 't1', text: gateText, answer: 'must never be sent to Gemini' })
  return { db, requests, writers, done: dream.flush('room') }
}
for (const [scenario, answers, decisionCount, writerCount, reason] of [
  ['aligned, with independent missing-detail check', [1, 1, 0], 3, 0, 'aligned'],
  ['not aligned', [1, 0], 2, 1, 'not_aligned'],
  ['aligned and missing-detail checks disagree', [1, 1, 1], 3, 1, 'disagreement'],
  ['no world report twice', [0, 0], 2, 0, 'no_report'],
  ['no-report checks disagree', [0, 1], 2, 1, 'disagreement'],
  ['low-confidence result', [0.7], 1, 1, 'uncertain'],
  ['missing predicate', ['malformed'], 1, 1, 'uncertain'],
  ['transport fails', ['error'], 1, 1, 'uncertain'],
])
  test(scenario, async (t) => {
    const { db, requests, writers, done } = harness(t, answers)
    await done
    assert.equal(requests.length, decisionCount)
    assert.equal(writers.length, writerCount)
    const [row] = db.changeLog()
    assert.equal(row.kind, 'dream_gate')
    assert.deepEqual(row.provenance.turnIds, ['t1'])
    assert.equal(row.reason, reason)
    assert.equal(row.write, writerCount > 0)
    assert.equal(row.steps.length, decisionCount)
    assert.deepEqual(
      row.steps.map((s) => s.step),
      requests.map((r) => Object.keys(r.questions)[0].replace('dream_gate_', '')),
    )
    for (const r of requests) {
      assert.equal(Object.keys(r.questions).length, 1)
      assert.equal(Object.values(r.questions)[0].type, 'noul')
      assert.ok(!('criteria' in Object.values(r.questions)[0]))
      assert.ok(!r.input.includes('must never be sent to Gemini'))
    }
    if (answers[0] === 1) assert.ok(JSON.parse(requests[1].input).entries.snapshots.length)
    assert.ok(!JSON.stringify(row).includes(message))
  })
test('mode off: no external decision calls, still one subscription writer', async (t) => {
  const { db, requests, writers, done } = harness(t, [], { mode: 'off' })
  await done
  assert.equal(requests.length, 0)
  assert.equal(writers.length, 1)
  assert.equal(db.changeLog()[0].steps[0].reason, 'decision_mode_off')
})
test('masked or oversized text is not sent and cannot justify skipping a change', async (t) => {
  for (const gateText of [['contact person', 'example.invalid'].join('@'), 'x'.repeat(24_001)]) {
    const { requests, db, writers, done } = harness(t, [], { gateText })
    await done
    assert.equal(requests.length, 0)
    assert.equal(writers.length, 1)
    assert.equal(db.changeLog()[0].steps[0].reason, 'restricted_input')
  }
})
test('paced across consecutive decisions; 429 cools all rooms without retries', async () => {
  let now = 1000
  const starts = []
  let exhausted = false
  const client = {
    async decide(req) {
      starts.push(now)
      if (exhausted)
        throw Object.assign(new Error('private error text'), {
          status: 429,
          code: 'rate_limited',
          retryAfterMs: 90_000,
        })
      return { answers: { [req.questions[0].name]: stub(0) } }
    },
  }
  const gate = createDreamGate({
      client,
      now: () => now,
      wait: async (ms) => {
        now += ms
      },
    }),
    args = { turns: [{ text: 'hey' }], ontology: { nodes: [], snapshots: [] } }
  assert.equal((await gate(args)).write, false)
  assert.equal(starts[1] - starts[0], DREAM_GATE_MIN_GAP_MS)
  exhausted = true
  assert.equal((await gate(args)).steps[0].reason, 'rate_limited')
  assert.equal((await gate(args)).steps[0].reason, 'paced_out')
  assert.equal(starts.length, 3)
  now += 90000
  exhausted = false
  assert.equal((await gate(args)).write, false)
})
test('both turn gates start before prior writer ends; stale skip cannot hide a concurrent world update', async (t) => {
  const db = open(t),
    started = deferred(),
    second = deferred(),
    release = deferred(),
    calls = []
  const g = createDream({
    store: () => db,
    gate: async ({ turns }) => {
      const first = turns.at(-1).id === 'a'
      if (!first) second.resolve()
      return { write: first, reason: first ? 'not_aligned' : 'aligned', steps: [] }
    },
    engine: async (run) => {
      calls.push(run)
      if (run === 'a') {
        started.resolve()
        await release.promise
        return JSON.stringify({
          operations: [{ kind: 'new_thing', label: '단테', evidence: [{ mood:'statement', turnId: 'a', quote: '단테' }] }],
        })
      }
      return '{"operations":[]}'
    },
  })
  g.enqueue('room', { id: 'a', text: '단테', run: 'a' })
  await started.promise
  g.enqueue('room', { id: 'b', text: '단테', run: 'b' })
  await second.promise
  assert.equal(g.pending('room'), true)
  assert.equal(g.afterCompact('room'), null)
  release.resolve()
  await g.flush('room')
  assert.deepEqual(calls, ['a', 'b'])
  assert.deepEqual(
    db
      .changeLog()
      .filter((r) => r.kind === 'dream_gate')
      .map((r) => [r.provenance.turnIds, r.reason]),
    [
      [['a'], 'not_aligned'],
      [['b'], 'stale_gate'],
    ],
  )
})
test('an empty ontology is never proof of alignment even when both decisions appear confident', async () => {
  const asks = []
  const gate = createDreamGate({
    gapMs: 0,
    client: {
      decide: async ({ questions: [q] }) => {
        asks.push(q.name)
        return { answers: { [q.name]: stub(1) } }
      },
    },
  })
  const r = await gate({ turns: [{ text: 'a report' }], ontology: { nodes: [], snapshots: [] } })
  assert.equal(r.write, true)
  assert.equal(r.reason, 'no_entries')
  assert.equal(asks.length, 2)
})
test('many rooms share one start pacer, excess work goes to the writer instead of forming an unbounded queue', async () => {
  let now = 0
  const times = [],
    clockWaits = []
  const client = {
    decide: async ({ questions: [q] }) => {
      times.push(now)
      return { answers: { [q.name]: stub(0.5) } }
    },
  }
  const gate = createDreamGate({
    client,
    now: () => now,
    wait: async (ms) => {
      clockWaits.push(ms)
      now += ms
    },
  })
  const output = await Promise.all(
    Array.from({ length: 6 }, () => gate({ turns: [{ text: 'x' }], ontology: { nodes: [] } })),
  )
  assert.deepEqual(times, [0, 4000, 8000])
  assert.deepEqual(clockWaits, [4000, 4000])
  assert.ok(output.every((r) => r.write))
  assert.equal(output.filter((r) => r.steps[0].reason === 'paced_out').length, 3)
})
