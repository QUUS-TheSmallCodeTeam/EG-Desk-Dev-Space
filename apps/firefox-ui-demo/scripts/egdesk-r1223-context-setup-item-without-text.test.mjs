import test from 'node:test'
import assert from 'node:assert/strict'
import { DECISION_CONTEXT_KEY, candidatesFromOntologyGraph, contextDeliveryKey, prepareTurnContext } from '../helper/egdesk-context-setup.mjs'

// A stand-in for the decision model: every item is judged relevant unless `answers` says otherwise. Synthetic input only.
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.05 }] })
const decision = (answers = {}, relevant = 0.9) => ({ async decide(request) {
  const sent = request.beforeDispatch ? request.beforeDispatch() : request
  return { model: 'stub', latencyMs: 1, usage: null, answers: Object.fromEntries(sent.questions.map(q => [q.name,
    answers[q.name] ?? (q.type === 'predicate' ? { type: 'predicate', probability: relevant } : choice(q.name === 'answer_type' ? 'answer' : 'not_time_specific'))])) }
} })

test('an attached item with no summary and no text reaches the engine by its title, not as a bare id', async () => {
  const graph = { nodes: [], edges: [], snapshots: [{ snapshotId: 's1', label: '서버 이전 전 상태', timeSlice: 'past' }] }
  const candidates = [...candidatesFromOntologyGraph(graph), { id: 'empty', title: '빈 메모', summary: '', loadText: () => '  ' }]
  const result = await prepareTurnContext({ message: '전에는 어땠어?', candidates, client: decision() })
  assert.deepEqual(result.selected.map(item => item.id), ['ontology-snapshot:s1', 'empty'])
  const packet = result.extraContext[DECISION_CONTEXT_KEY]
  assert.match(packet, /\[item id=ontology-snapshot:s1 [^\]]*\]\n서버 이전 전 상태/)
  assert.match(packet, /\[item id=empty [^\]]*\]\n빈 메모/)
  for (const candidate of candidates) assert.equal(result.deliveredKeys.get(candidate.id), await contextDeliveryKey(candidate))
})

test('an item that has text of its own is sent as before, and a guarded item without text is still left out', async () => {
  const result = await prepareTurnContext({ message: '질문', client: decision(), candidates: [{ id: 'a', title: '제목', summary: '요약' },
    { id: 'g', title: '보호된 제목', mandatory: true, mayRead: () => true, loadText: () => '' }] })
  assert.ok(result.extraContext[DECISION_CONTEXT_KEY].endsWith('[item id=a kind=document time=unknown]\n요약'))
  assert.deepEqual(result.selected.map(item => item.id), ['a'])
})
