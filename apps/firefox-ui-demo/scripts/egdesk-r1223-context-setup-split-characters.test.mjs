import test from 'node:test'
import assert from 'node:assert/strict'
import { DECISION_CONTEXT_KEY, judgeBranchSave, prepareTurnContext } from '../helper/egdesk-context-setup.mjs'

// A stand-in for the decision model: every item is judged relevant unless `answers` says otherwise. Synthetic input only.
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.05 }] })
const decision = (answers = {}, relevant = 0.9) => ({ async decide(request) {
  const sent = request.beforeDispatch ? request.beforeDispatch() : request
  return { model: 'stub', latencyMs: 1, usage: null, answers: Object.fromEntries(sent.questions.map(q => [q.name,
    answers[q.name] ?? (q.type === 'predicate' ? { type: 'predicate', probability: relevant } : choice(q.name === 'answer_type' ? 'answer' : 'not_time_specific'))])) }
} })

test('a length limit never cuts an emoji in half', async () => {
  for (let itemChars = 40; itemChars < 44; itemChars++) {
    const result = await prepareTurnContext({ message: '질문', itemChars, candidates: [{ id: 'a', title: 't', loadText: () => '😀'.repeat(60) }], client: decision() })
    assert.ok(result.extraContext[DECISION_CONTEXT_KEY].isWellFormed(), `itemChars ${itemChars}`)
  }
  for (let maxChars = 60; maxChars < 64; maxChars++) {
    const result = await prepareTurnContext({ message: '질문', maxChars, candidates: [{ id: 'a', title: 't', loadText: () => '😀'.repeat(60) }], client: decision() })
    assert.ok(result.extraContext[DECISION_CONTEXT_KEY].isWellFormed(), `maxChars ${maxChars}`)
  }
  let input = null
  await judgeBranchSave({ message: `${'a'.repeat(3999)}😀`, answerText: `${'b'.repeat(11999)}😀`, client: { async decide(request) { input = request.input; return { answers: {} } } } })
  assert.ok(input.isWellFormed())
})
