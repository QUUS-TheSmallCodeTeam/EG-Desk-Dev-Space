import test from 'node:test'
import assert from 'node:assert/strict'
import { DECISION_CONTEXT_KEY, prepareTurnContext } from '../helper/egdesk-context-setup.mjs'

// A stand-in for the decision model: every item is judged relevant unless `answers` says otherwise. Synthetic input only.
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.05 }] })
const decision = (answers = {}, relevant = 0.9) => ({ async decide(request) {
  const sent = request.beforeDispatch ? request.beforeDispatch() : request
  return { model: 'stub', latencyMs: 1, usage: null, answers: Object.fromEntries(sent.questions.map(q => [q.name,
    answers[q.name] ?? (q.type === 'predicate' ? { type: 'predicate', probability: relevant } : choice(q.name === 'answer_type' ? 'answer' : 'not_time_specific'))])) }
} })

test('an item named in the message is attached whether its Hangul is composed or decomposed (macOS file names)', async () => {
  const name = '견적서.xlsx'
  for (const [typed, held] of [['NFC', 'NFC'], ['NFC', 'NFD'], ['NFD', 'NFC'], ['NFD', 'NFD']]) {
    for (const field of ['title', 'aliases']) {
      const item = { id: 'file', title: 'x1', summary: '120 bytes', [field]: field === 'title' ? name.normalize(held) : [name.normalize(held)] }
      const result = await prepareTurnContext({ message: `${name.normalize(typed)} 보여줘`, candidates: [item], client: decision({}, 0.1) })
      assert.deepEqual(result.selected.map(row => row.reason), ['mentioned'], `${typed} message, ${held} ${field}`)
      assert.ok(DECISION_CONTEXT_KEY in result.extraContext)
    }
  }
})

test('an item the message does not name stays out', async () => {
  const result = await prepareTurnContext({ message: '견적 보여줘', candidates: [{ id: 'file', title: '계약서.xlsx'.normalize('NFD') }], client: decision({}, 0.1) })
  assert.equal(result.status, 'empty')
})
