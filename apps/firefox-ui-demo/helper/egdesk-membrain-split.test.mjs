import test from 'node:test'
import assert from 'node:assert/strict'
import { createMembrainOntology, splitSentences } from './egdesk-membrain-ontology.mjs'
import { FACT_NONE } from './egdesk-membrain-facts.mjs'
import { readFileSync } from 'node:fs'

// Round m (L194): EGDESK_MEMBRAIN_SPLIT. Fake decision client; made-up sentences ('A사' is any company), no real data.
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const firstLine = request => request.input.replace(/^Message:\n/, '').split('\n')[0]
// script: first line of the message → fact kind ('fact' proposes a new thing)
function client(script, calls) {
  return { decide: async request => {
    calls.push(request)
    const plan = script[firstLine(request)] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_kind') answers[q.name] = choice(plan.fact ?? 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(FACT_NONE)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice(plan.fact === 'fact' ? 'real' : 'other')
      else if (q.name === 'plan') answers.plan = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
      else if (q.name === 'statement') answers.statement = choice('neither')
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const store = { readGraph: () => seed }
function make(script, split) {
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, store: () => store, client: client(script, calls), writeText: async () => 'x', ...(split === undefined ? {} : { split: () => split }) })
  return { m, calls }
}
const turn = { conversationId: 'c', runId: 'r1', answerId: 'a1' }
const FEEDBACK = '좋았어, 잘 정리했네요.'
const FACT = 'A사는 지난달부터 새 단가표를 쓴다.'
const MIXED = `${FEEDBACK} ${FACT}`
const sc = { [FACT]: { fact: 'fact' } }

test('splitSentences: . ? ! and newline, pieces under 8 characters dropped, at most 3', () => {
  assert.deepEqual(splitSentences('가나다라마바사아. 아자차카타파하하? 네! 열두글자가 넘는 문장이야!\n넷째 문장도 길게 쓴다.'), ['가나다라마바사아.', '아자차카타파하하?', '열두글자가 넘는 문장이야!'])
  assert.deepEqual(splitSentences('버전 1.2 를 쓴다'), ['버전 1.2 를 쓴다'])
  assert.deepEqual(splitSentences(''), [])
})

test('on: a mixed message that is no proposal as a whole proposes the fact sentence; receipt keeps the piece count; whole message is context only', async () => {
  const { m, calls } = make(sc, true)
  const r = await m.propose({ message: MIXED, turn })
  assert.equal(r.status, 'proposal'); assert.equal(r.kind, 'fact')
  assert.deepEqual(r.receipt.split, { pieces: 2, judged: 2, proposed: true })
  assert.ok(r.confirmText.includes(FACT)); assert.equal(r.confirmText.includes(FEEDBACK), false, 'the proposal names the sentence only')
  const pieceCall = calls.find(c => firstLine(c) === FACT)
  assert.ok(pieceCall.input.startsWith(`Message:\n${FACT}`)); assert.ok(pieceCall.input.includes(MIXED), 'whole message rides as context')
  const wholeCalls = calls.filter(c => firstLine(c) === FEEDBACK && c.input.includes(`Message:\n${MIXED}`))
  assert.equal(wholeCalls.length, 0)
})

test('on: one sentence adds no call; a whole message that already proposes adds no call; nothing found keeps the whole result with the counts', async () => {
  const a = make({ [FACT]: { fact: 'fact' } }, true), b = make({ [FACT]: { fact: 'fact' } }, false)
  const ra = await a.m.propose({ message: FACT, turn }), rb = await b.m.propose({ message: FACT, turn })
  assert.equal(a.calls.length, b.calls.length); assert.equal(ra.receipt.split, undefined); assert.equal(ra.status, 'proposal')
  const whole = make({ [MIXED]: { fact: 'fact' } }, true), wholeOff = make({ [MIXED]: { fact: 'fact' } }, false)
  const rw = await whole.m.propose({ message: MIXED, turn }); await wholeOff.m.propose({ message: MIXED, turn })
  assert.equal(rw.status, 'proposal'); assert.equal(whole.calls.length, wholeOff.calls.length); assert.equal(rw.receipt.split, undefined)
  const none = make({}, true)
  const rn = await none.m.propose({ message: MIXED, turn })
  assert.notEqual(rn.status, 'proposal'); assert.deepEqual(rn.receipt?.split, { pieces: 2, judged: 2, proposed: false })
})

test('off (or absent): identical requests and result to before, no split receipt', async () => {
  const off = make(sc, false), absent = make(sc, undefined)
  const ro = await off.m.propose({ message: MIXED, turn }), ra = await absent.m.propose({ message: MIXED, turn })
  assert.equal(ro.status, ra.status); assert.notEqual(ro.status, 'proposal'); assert.equal(JSON.stringify(off.calls), JSON.stringify(absent.calls))
  assert.equal(JSON.stringify(ro).includes('"split"'), false)
  assert.equal(off.calls.some(c => firstLine(c) === FACT), false)
})
