import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { FACT_NONE } from './egdesk-membrain-facts.mjs'
import { buildSplitBatch, createProbeClient, createReplayClient } from './egdesk-membrain-split-batch.mjs'

// Round m (L206): EGDESK_MEMBRAIN_SPLIT_BATCH. Fake decision client that reads the batched request the way a model would (each question names its input); made-up sentences, no real data.
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const firstLine = text => text.replace(/^Message:\n/, '').split('\n')[0]
// the message a question is about: in a batched request the input named by "About Input k only", else the request's own input
function messageOf(request, question) {
  const k = /^About Input (\d+) only/.exec(typeof question.instructions === 'string' ? question.instructions : '')?.[1]
  if (!k) return firstLine(request.input)
  const block = request.input.split(`### Input ${k}\n`)[1].split('\n\n### Input ')[0]
  return firstLine(block)
}
function client(script, calls, { failBatch = false } = {}) {
  return { decide: async request => {
    calls.push(request)
    if (failBatch && request.questions.some(q => /#\d+$/.test(q.name))) throw new Error('down')
    const answers = Object.create(null)
    for (const q of request.questions) {
      const base = q.name.replace(/#\d+$/, ''), plan = script[messageOf(request, q)] ?? {}
      if (base === 'membrain_fact_kind') answers[q.name] = choice(plan.fact ?? 'other')
      else if (base === 'membrain_fact_target') answers[q.name] = choice(FACT_NONE)
      else if (base === 'membrain_fact_new_thing') answers[q.name] = choice(plan.fact === 'fact' ? 'real' : 'other')
      else if (base === 'statement') answers[q.name] = choice(plan.statement ?? 'neither')
      else if (base === 'plan') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const store = { readGraph: () => seed }
function make(script, { split = true, batch = true, create = false, failBatch = false } = {}) {
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, ...(create ? { createEnabled: () => true } : {}), store: () => store, client: client(script, calls, { failBatch }), writeText: async () => 'x',
    ...(split === null ? {} : { split: () => split }), ...(batch === null ? {} : { splitBatch: () => batch }) })
  return { m, calls }
}
const turn = { conversationId: 'c', runId: 'r1', answerId: 'a1' }
const FEEDBACK = '좋았어, 잘 정리했네요.'
const ASK = '다음 주 일정도 한번 봐줄래요?'
const FACT = 'A사는 지난달부터 새 단가표를 쓴다.'
const MIXED = `${FEEDBACK} ${FACT}`
const THREE = `${FEEDBACK} ${ASK} ${FACT}`
const sc = { [FACT]: { fact: 'fact' } }
const pick = r => ({ status: r.status, kind: r.kind, title: r.title, newThing: r.newThing, confirmText: r.confirmText })
const factKindCalls = calls => calls.filter(c => c.questions.some(q => q.name.startsWith('membrain_fact_kind')))

test('mixed message: the proposal (kind, target sentence, confirmation) equals the unbatched split; the whole message is judged once, the pieces in one call', async () => {
  const on = make(sc), off = make(sc, { batch: false })
  const ron = await on.m.propose({ message: MIXED, turn }), roff = await off.m.propose({ message: MIXED, turn })
  assert.equal(ron.status, 'proposal'); assert.deepEqual(pick(ron), pick(roff))
  assert.ok(ron.confirmText.includes(FACT)); assert.equal(ron.confirmText.includes(FEEDBACK), false)
  assert.deepEqual(ron.receipt.split, { pieces: 2, judged: 2, proposed: true, batched: { calls: 1, questions: ron.receipt.split.batched.questions } })
  assert.equal(roff.receipt.split.batched, undefined)
  assert.ok(on.calls.length < off.calls.length, `${on.calls.length} < ${off.calls.length}`)
})

test('two or three pieces: the first-stage questions of every piece are ONE request, named with the piece number', async () => {
  for (const [message, count] of [[MIXED, 2], [THREE, 3]]) {
    const { m, calls } = make(sc)
    const r = await m.propose({ message, turn })
    assert.equal(r.status, 'proposal')
    const batched = calls.filter(c => c.questions.some(q => /#\d+$/.test(q.name)))
    assert.equal(batched.length, 1, 'one batched request')
    for (let n = 1; n <= count; n++) assert.ok(batched[0].questions.some(q => q.name === `membrain_fact_kind#${n}`), `fact_kind#${n}`)
    assert.equal(batched[0].questions.some(q => q.name === `membrain_fact_kind#${count + 1}`), false)
    assert.equal(new Set(batched[0].questions.map(q => q.name)).size, batched[0].questions.length)
    assert.equal(r.receipt.split.batched.calls, 1)
    // the whole message (plan + fact: 2 calls) + the batch + the one follow-up (new thing) of the piece that goes on
    assert.equal(calls.length, 4)
    assert.equal(calls.filter(c => c.questions.some(q => q.name === 'membrain_fact_new_thing')).length, 1)
    assert.ok(batched[0].input.includes(FACT)); assert.ok(batched[0].questions.every(q => q.instructions.startsWith('About Input ')))
  }
})

test('the same proposals as the unbatched split on a mixed set of messages (feedback only, fact only, instruction + fact, nothing)', async () => {
  const script = { [FACT]: { fact: 'fact' }, [ASK]: { fact: 'other' } }
  for (const message of [`${FEEDBACK} ${ASK}`, `${ASK} ${FACT}`, THREE, `${FACT} ${FEEDBACK}`, `${FEEDBACK}\n${FEEDBACK}`]) {
    const on = make(script), off = make(script, { batch: false })
    const ron = await on.m.propose({ message, turn }), roff = await off.m.propose({ message, turn })
    assert.deepEqual(pick(ron), pick(roff), message)
    assert.equal(ron.receipt?.split?.proposed, roff.receipt?.split?.proposed)
    assert.ok(on.calls.length <= off.calls.length, message)
  }
})

test('create statements are in the batch too, and a piece that says "present" still goes on with its own create flow', async () => {
  const script = { [FACT]: { fact: 'other', statement: 'present' } }
  const on = make(script, { create: true }), off = make(script, { batch: false, create: true })
  const ron = await on.m.propose({ message: MIXED, turn }), roff = await off.m.propose({ message: MIXED, turn })
  assert.deepEqual(pick(ron), pick(roff)); assert.equal(ron.status, 'proposal'); assert.equal(ron.kind, 'create')
  const batched = on.calls.find(c => c.questions.some(q => /#\d+$/.test(q.name)))
  assert.ok(batched.questions.some(q => q.name === 'statement#1') && batched.questions.some(q => q.name === 'statement#2'))
  assert.ok(on.calls.length < off.calls.length)
})

test('batch off (or absent): requests and result identical to the unbatched split; batch without split: no split at all', async () => {
  const off = make(sc, { batch: false }), absent = make(sc, { batch: null })
  const ro = await off.m.propose({ message: THREE, turn }), ra = await absent.m.propose({ message: THREE, turn })
  assert.equal(JSON.stringify(off.calls), JSON.stringify(absent.calls)); const bare = r => JSON.stringify(r).replace(/"proposalId":"[^"]*"/, "")
  assert.equal(bare(ro), bare(ra))
  assert.equal(JSON.stringify(ro).includes('batched'), false); assert.equal(off.calls.some(c => c.questions.some(q => /#\d+$/.test(q.name))), false)
  const noSplit = make(sc, { split: false, batch: true }), none = make(sc, { split: null, batch: null })
  const rn = await noSplit.m.propose({ message: THREE, turn }); await none.m.propose({ message: THREE, turn })
  assert.equal(JSON.stringify(noSplit.calls), JSON.stringify(none.calls)); assert.equal(JSON.stringify(rn).includes('split'), false)
})

test('one sentence: no extra call and no batch (also when the whole message already proposes)', async () => {
  for (const script of [sc, {}]) {
    const on = make(script), off = make(script, { batch: false }), plain = make(script, { split: false, batch: false })
    const ron = await on.m.propose({ message: FACT, turn }); await off.m.propose({ message: FACT, turn }); await plain.m.propose({ message: FACT, turn })
    assert.equal(on.calls.length, plain.calls.length); assert.equal(JSON.stringify(on.calls), JSON.stringify(plain.calls)); assert.equal(ron.receipt?.split, undefined)
  }
  const whole = make({ [MIXED]: { fact: 'fact' } }), wholeOff = make({ [MIXED]: { fact: 'fact' } }, { batch: false })
  const rw = await whole.m.propose({ message: MIXED, turn }); await wholeOff.m.propose({ message: MIXED, turn })
  assert.equal(rw.status, 'proposal'); assert.equal(whole.calls.length, wholeOff.calls.length); assert.equal(rw.receipt.split, undefined)
})

test('a failed batched request: every piece asks for itself as before (same result), the receipt says the batch failed', async () => {
  const bad = make(sc, { failBatch: true }), off = make(sc, { batch: false })
  const rb = await bad.m.propose({ message: MIXED, turn }), ro = await off.m.propose({ message: MIXED, turn })
  assert.deepEqual(pick(rb), pick(ro)); assert.equal(rb.receipt.split.batched.failed, true); assert.equal(rb.receipt.split.batched.calls, 1)
})

test('nothing found: whole result kept, counts and the batch call recorded; usage of the batch counted once', async () => {
  const { m, calls } = make({})
  const r = await m.propose({ message: THREE, turn })
  assert.notEqual(r.status, 'proposal'); assert.equal(r.receipt.split.pieces, 3); assert.equal(r.receipt.split.judged, 3); assert.equal(r.receipt.split.proposed, false); assert.equal(r.receipt.split.batched.calls, 1)
  assert.equal(calls.length, 3, 'whole message (2 calls) + one batch')
})

test('buildSplitBatch / replay: renamed questions, answers returned under the original names once; other requests go through', async () => {
  const q = (name, instructions) => ({ type: 'choice', name, instructions, choices: [{ value: 'a' }, { value: 'b' }] })
  const recorded = [[{ input: 'Message:\none', questions: [q('x', 'Why?')] }], [{ input: 'Message:\ntwo', questions: [q('x', 'Why?'), q('y', 'How?')] }, { input: 'Message:\ntwo', questions: [q('x', 'again')] }]]
  const built = buildSplitBatch(recorded)
  assert.deepEqual(built.request.questions.map(item => item.name), ['x#1', 'x#2', 'y#2'])
  assert.ok(built.request.questions[1].instructions.startsWith('About Input 2 only')); assert.ok(built.request.input.includes('### Input 1\nMessage:\none') && built.request.input.includes('### Input 2\nMessage:\ntwo'))
  const sent = []
  const real = { decide: async request => { sent.push(request); return { answers: {}, usage: null } } }
  const result = { answers: { 'x#1': choice('a'), 'x#2': choice('b'), 'y#2': choice('a') }, model: 'm', usage: USAGE }
  const replay = createReplayClient({ client: real, built, result, index: 1 })
  const got = await replay.decide(recorded[1][0])
  assert.deepEqual(Object.keys(got.answers), ['x', 'y']); assert.equal(got.answers.x.choice, 'b'); assert.equal(sent.length, 0)
  await replay.decide(recorded[1][0]); assert.equal(sent.length, 1, 'a second identical request is not served twice')
  await replay.decide({ input: 'Message:\nother', questions: [q('z', 'Z?')] }); assert.equal(sent.length, 2)
  const probe = []; const answered = await createProbeClient(probe).decide({ input: 'i', questions: [q('x', 'Why?')] })
  assert.equal(probe.length, 1); assert.equal(answered.answers.x.type, 'missing')
  assert.equal(buildSplitBatch([[], []]), null)
})
