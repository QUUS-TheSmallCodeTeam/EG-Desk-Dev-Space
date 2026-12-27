import test from 'node:test'
import assert from 'node:assert/strict'
import { DECISION_CONTEXT_KEY, planBranchContext, prepareTurnContext } from '../helper/egdesk-context-setup.mjs'

// A stand-in for the decision model: every item is judged relevant unless `answers` says otherwise. Synthetic input only.
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.05 }] })
const decision = (answers = {}, relevant = 0.9) => ({ async decide(request) {
  const sent = request.beforeDispatch ? request.beforeDispatch() : request
  return { model: 'stub', latencyMs: 1, usage: null, answers: Object.fromEntries(sent.questions.map(q => [q.name,
    answers[q.name] ?? (q.type === 'predicate' ? { type: 'predicate', probability: relevant } : choice(q.name === 'answer_type' ? 'answer' : 'not_time_specific'))])) }
} })

const body = '본문'.repeat(100)
test('an item cut to the packet limit is recorded as cut, and only the part that was sent counts as evidence', async () => {
  const result = await prepareTurnContext({ message: '질문', maxChars: 120, draftFileText: true, client: decision(),
    candidates: [{ id: 'workspace:a.txt', title: 'a.txt', summary: '600 bytes', loadText: () => body }] })
  const sent = result.extraContext[DECISION_CONTEXT_KEY].split(']\n').pop()
  assert.ok(sent.length > 0 && sent.length < body.length)
  assert.equal(result.receipt.selected[0].textSource, 'full-truncated')
  assert.equal(result.draftEvidence[0].text, `a.txt \u2014 600 bytes\n${sent}`)
})

test('an item with no room for any of its text is reported as left out, not as attached', async () => {
  const result = await prepareTurnContext({ message: '질문', maxChars: 20, client: decision(), candidates: [{ id: 'a', title: 't', summary: body }] })
  assert.equal(result.status, 'empty')
  assert.deepEqual(result.selected, [])
  assert.deepEqual(result.receipt.dropped, [{ id: 'a', reason: 'unreadable_or_over_budget' }])
})

test('a what-if packet whose base used the whole limit lists no fact it did not send', async () => {
  const result = await planBranchContext({ message: '바꾸면?', maxChars: 60, client: decision({ branch_base: choice('[현재] 지금') }),
    bases: [{ id: 'b', title: '지금', summary: body, timeSlice: 'present' }], facts: [{ id: 'f', title: '사실', summary: '내용', timeSlice: 'present' }] })
  assert.equal(result.status, 'ready')
  assert.ok(!result.extraContext[DECISION_CONTEXT_KEY].includes('내용'))
  assert.deepEqual(result.facts, [])
  assert.deepEqual(result.receipt.facts, [])
})
