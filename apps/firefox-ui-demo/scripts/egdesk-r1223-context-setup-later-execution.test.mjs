import test from 'node:test'
import assert from 'node:assert/strict'
import { DECISION_CONTEXT_KEY, prepareTurnContext } from '../helper/egdesk-context-setup.mjs'
import { dmQuotedEventCandidates } from '../helper/egdesk-decision-candidates.mjs'

// A stand-in for the decision model: every item is judged relevant unless `answers` says otherwise. Synthetic input only.
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.05 }] })
const decision = (answers = {}, relevant = 0.9) => ({ async decide(request) {
  const sent = request.beforeDispatch ? request.beforeDispatch() : request
  return { model: 'stub', latencyMs: 1, usage: null, answers: Object.fromEntries(sent.questions.map(q => [q.name,
    answers[q.name] ?? (q.type === 'predicate' ? { type: 'predicate', probability: relevant } : choice(q.name === 'answer_type' ? 'answer' : 'not_time_specific'))])) }
} })

const ask = async times => {
  const quotedEvents = { dmId: 'd', allowed: true, events: [{ id: 'e', dmId: 'd', title: '배포 보고', quote: '배포했어요', observedAt: '2026-12-20T00:00:00Z',
    records: { execution: [{ id: 'r', dmId: 'd', title: '배포 실행', summary: '실행 기록', ...times }] } }] }
  const result = await prepareTurnContext({ message: '그때 정말 실행됐어?', dmQuotedEvent: true, quotedEvents,
    client: decision({ quoted_event_ref: choice('E0'), quoted_evidence_basis: choice('execution') }) })
  assert.ok(DECISION_CONTEXT_KEY in result.extraContext)
  return result.quotedEvent
}
test('a run recorded after the quoted event is no proof of it, also when its first time field is unusable', async () => {
  const later = '2026-12-21T00:00:00Z'
  for (const times of [{ startedAt: later }, { startedAt: '', at: later }, { startedAt: 'yesterday', recordedAt: later }, { startedAt: null, at: '', recordedAt: later }]) {
    const answer = await ask(times)
    assert.equal(answer.status, 'unconfirmed', JSON.stringify(times))
    assert.deepEqual(answer.evidence.execution, [])
  }
})
test('a run before the quoted event still proves it', async () => {
  for (const times of [{ startedAt: '2026-12-19T00:00:00Z' }, { startedAt: '', at: '2026-12-19T00:00:00Z' }]) assert.equal((await ask(times)).status, 'resolved')
})

test('the collector keeps a later run out too, and hands on the usable time instead of an empty one', () => {
  const later = '2026-12-21T00:00:00Z', before = '2026-12-19T00:00:00.000Z'
  const collect = times => dmQuotedEventCandidates({ dmId: 'd', allowed: true, events: [{ id: 'e', dmId: 'd', title: '배포 보고', observedAt: '2026-12-20T00:00:00Z' }],
    records: [{ id: 'r', dmId: 'd', eventId: 'e', recordKind: 'execution', title: '배포 실행', ...times }] }).events[0].records.execution.map(row => row.at)
  for (const times of [{ startedAt: later }, { startedAt: '', at: later }, { startedAt: 'yesterday', recordedAt: later }]) assert.deepEqual(collect(times), [], JSON.stringify(times))
  assert.deepEqual(collect({ startedAt: '', at: before }), [before])
})
