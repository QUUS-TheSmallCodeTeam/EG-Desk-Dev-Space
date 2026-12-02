import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { checkCreateDraft } from './egdesk-membrain-create.mjs'
import { membrainOptionsFromFlags } from './egdesk-membrain-batch.mjs'
import { qaTalkLogOn } from './egdesk-qa-talk-log.mjs'

const part = { name: 'part', kind: 'hardware', relation: 'runs_on', parent: null, use: null }
const draft = overrides => JSON.stringify({ subject: 'subject', components: [part], links: [], body: 'body', ...overrides })
const component = override => draft({ components: [{ ...part, ...override }] })
const link = override => draft({ links: [{ from: null, to: 0, relation: 'refers_to', ...override }] })

test('every rejected check keeps its old reason and opts into a short literal detail only', () => {
  const cases = [
    [null, 'no_text', 'engine_no_text'], [' ', 'empty', 'engine_empty'], ['{', 'json'], ['null', 'keys'], ['[]', 'keys'], ['{}', 'keys'], [draft({ extra: 2 }), 'keys'],
    [draft({ subject: 'changed' }), 'name', 'engine_draft_rejected', { existing: true }],
    ...[null, 'x'.repeat(41), 'a\nb', '{a}', 'taken'].map(subject => [draft({ subject }), 'name', 'engine_name_rejected']),
    [draft({ components: [] }), 'components_empty'], [draft({ subject: null, components: [] }), 'components_empty', 'engine_draft_rejected', { existing: true, requireComponents: true }],
    ...[null, Array(13).fill(part), [null], [{}]].map(components => [draft({ components }), 'component_shape']),
    ...['', 'x'.repeat(41)].map(name => [component({ name }), 'name', 'engine_name_rejected']),
    [component({ use: 'not-listed' }), 'component_use'], [component({ parent: 0 }), 'component_parent'], [draft({ components: [part, { ...part, parent: 1 }] }), 'component_parent'],
    [component({ relation: 'unknown' }), 'relation'], [component({ kind: 'unknown' }), 'kind'],
    ...[null, [null], [{}], Array(40).fill({})].map(links => [draft({ links }), 'links']),
    ...[{ to: -1 }, { to: 1 }, { from: -1 }, { from: 0 }, { relation: 'unknown' }].map(row => [link(row), 'links']),
    [draft({ links: Array(2).fill({ from: null, to: 0, relation: 'refers_to' }) }), 'links'],
    [draft({ body: 0 }), 'body'], ...[' ', 'a\0', 'z'.repeat(9000)].map(body => [draft({ body }), 'body', 'engine_text_rejected']),
  ]
  for (const [raw, reasonDetail, reason = 'engine_draft_rejected', extra] of cases) {
    const opts = { takenSubjectLabels: ['taken'], ...extra }
    assert.deepEqual(checkCreateDraft(raw, opts), { reason })
    assert.deepEqual(checkCreateDraft(raw, { ...opts, withDetail: true }), { reason, reasonDetail })
  }
  assert.deepEqual(checkCreateDraft(draft({}), { withDetail: true }), checkCreateDraft(draft({})))
})

const message = '시험 대화의 비공개 문장', turn = { conversationId: 'c', runId: 'r', answerId: 'a' }
const choice = value => ({ type: 'choice', choice: value, confidence: 0.99, probabilities: [{ value, probability: 0.99 }] })
test('only an automatic draft failure has opt-in job detail; QA needs both flags and writes no free text', async () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /failLine: \(\) => process.env.EGDESK_MEMBRAIN_FAIL_LINE === 'on', failLog: qaTalkLogOn\(\) \? line => console.error\(line\) : null/)
  assert.match(bridge, /EGDESK_MEMBRAIN_AUTO === 'on' && process.env.EGDESK_MEMBRAIN_FAIL_LINE === 'on' \? \{ membrainFailLine: true \} : \{\}/)
  for (const auto of [false, true]) for (const failLine of [false, true]) for (const qa of [false, true]) {
    const logs = [], writes = [], flags = { EGDESK_MEMBRAIN_AUTO: auto ? 'on' : 'off', EGDESK_MEMBRAIN_FAIL_LINE: failLine ? 'on' : 'off', EGDESK_TALK_JUDGMENT_LOG: qa ? 'on' : 'off' }
    const graph = { nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] }
    const m = createMembrainOntology({ ...membrainOptionsFromFlags(flags).options, enabled: () => true, createEnabled: () => true, failLog: qaTalkLogOn(flags) ? s => logs.push(s) : null,
      store: { readGraph: () => graph, applySnapshotCreate: x => writes.push(x) }, writeText: async () => draft({ subject: message, components: [] }),
      client: { decide: async ({ questions }) => ({ answers: Object.fromEntries(questions.map(q => [q.name, choice(q.name === 'statement' ? 'plan' : q.choices[0].value)])), model: 'fake', latencyMs: 1, usage: { inputTokens: 1, totalTokens: 1 } }) } })
    const p = await m.propose({ message, turn }); assert.equal(p.status, 'proposal'); assert.equal(Boolean(p.auto), auto)
    const jobId = p.jobId ?? m.confirm({ proposalId: p.proposalId, turn }).jobId
    for (let i = 0; m.job(jobId)?.status === 'running' && i < 100; ++i) await new Promise(resolve => setTimeout(resolve, 2))
    assert.deepEqual(m.job(jobId), { jobId, status: 'failed', kind: 'create', reason: 'engine_draft_rejected', ...(auto && failLine ? { reasonDetail: 'components_empty' } : {}) })
    assert.deepEqual(logs, auto && failLine && qa ? ['[qa-membrain] ' + JSON.stringify({ jobId, kind: 'create', reason: 'engine_draft_rejected', detail: 'components_empty' })] : [])
    assert.deepEqual(writes, [])
  }
})
