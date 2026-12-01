import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { FACT_NONE, FACT_RECENT_HEADING, FACT_WHOLE_HEADING } from './egdesk-membrain-facts.mjs'

// Round m (L216): with SPLIT and FACT_RECENT both on, a sentence piece's fact judgment sees the whole message, then the last 2 earlier messages. Fake client; invented sentences ("A사").
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const PRIOR = ['A사는 이미 두 번 방문했어.', 'B사 담당자는 김 과장이야.', 'C사 견적은 아직 안 왔어.']
const FEEDBACK = '좋았어, 잘 정리했네요.'
const POINT = '이 업체들은 모두 납기가 느리다.'
const WHOLE = `${FEEDBACK} ${POINT}`
// a model that only decides "fact about a new thing" when the earlier messages are in the request it reads
function client(calls) { return { decide: async request => {
  calls.push(request)
  const answers = Object.create(null)
  const seesEarlier = request.input.includes(FACT_RECENT_HEADING)
  for (const q of request.questions) {
    const base = q.name.replace(/#\d+$/, '')
    const own = request.input.startsWith(`Message:\n${POINT}`) || (/^About Input (\d+) only/.test(q.instructions ?? '') && request.input.split(`### Input ${/^About Input (\d+) only/.exec(q.instructions)[1]}\n`)[1]?.startsWith(`Message:\n${POINT}`))
    if (base === 'membrain_fact_kind') answers[q.name] = choice(own && seesEarlier ? 'fact' : 'other')
    else if (base === 'membrain_fact_target') answers[q.name] = choice(FACT_NONE)
    else if (base === 'membrain_fact_new_thing') answers[q.name] = choice('real')
    else if (base === 'plan') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
    else answers[q.name] = choice(q.choices[0].value)
  }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
const turn = { conversationId: 'c', runId: 'r1', answerId: 'a1' }
function make({ split = true, factRecent = true, batch = false } = {}) {
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, store: () => ({ readGraph: () => seed }), client: client(calls), writeText: async () => 'x',
    recentOf: async () => [...PRIOR, WHOLE], split: () => split, factRecent: () => factRecent, splitBatch: () => batch })
  return { m, calls }
}
const pieceFactCalls = calls => calls.filter(c => c.input.startsWith(`Message:\n${POINT}`) && c.questions.some(q => q.name === 'membrain_fact_kind'))

test('both flags on: the piece request is piece, whole message, then the last 2 earlier messages; a model that reads them answers a fact', async () => {
  const { m, calls } = make()
  const r = await m.propose({ message: WHOLE, turn })
  assert.equal(r.status, 'proposal'); assert.ok(r.confirmText.includes(POINT))
  const piece = pieceFactCalls(calls)
  assert.equal(piece.length, 1)
  assert.equal(piece[0].input, `Message:\n${POINT}\n\n${FACT_WHOLE_HEADING}\n${WHOLE}\n\n${FACT_RECENT_HEADING}\n- ${PRIOR[1]}\n- ${PRIOR[2]}`)
})

test('only one flag on: the piece request is the same as before this change', async () => {
  const a = make({ factRecent: false }), b = make({ split: false })
  await a.m.propose({ message: WHOLE, turn }); await b.m.propose({ message: WHOLE, turn })
  for (const c of a.calls) assert.equal(c.input.includes(FACT_WHOLE_HEADING) || c.input.includes(FACT_RECENT_HEADING), false)
  for (const c of b.calls) assert.equal(c.input.includes(FACT_WHOLE_HEADING), false)
  // split on, FACT_RECENT off: the piece still carries the whole message as the last earlier message (L194 form)
  assert.ok(pieceFactCalls(a.calls)[0].input.endsWith(`- ${WHOLE}`))
})

test('SPLIT_BATCH: the batched request carries the same input for the piece', async () => {
  const { m, calls } = make({ batch: true })
  const r = await m.propose({ message: WHOLE, turn })
  assert.equal(r.status, 'proposal')
  const batched = calls.filter(c => c.questions.some(q => /#\d+$/.test(q.name)))
  assert.equal(batched.length, 1)
  const blocks = batched[0].input.split(/### Input \d+\n/).map(b => b.split('\n\n### Input ')[0])
  const kinds = batched[0].questions.filter(q => q.name.startsWith('membrain_fact_kind#')).map(q => blocks[Number(/^About Input (\d+) only/.exec(q.instructions)[1])])
  const block = kinds.find(b => b.startsWith(`Message:\n${POINT}`))
  assert.equal(block, `Message:\n${POINT}\n\n${FACT_WHOLE_HEADING}\n${WHOLE}\n\n${FACT_RECENT_HEADING}\n- ${PRIOR[1]}\n- ${PRIOR[2]}`)
})
