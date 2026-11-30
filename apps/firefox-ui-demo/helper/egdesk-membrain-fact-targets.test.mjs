import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FACT_NONE, FACT_TARGET_TEXT, factPlacesOf, factTargets, planFact } from './egdesk-membrain-facts.mjs'
import { graphForAgent } from './egdesk-ontology-agent-scope.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { dryRun, oracleClient, runComparison } from './egdesk-decision-compare.mjs'
import { LIVE_FACT_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { main as compareMain, parseArgs } from '../scripts/egdesk-decision-compare.mjs'

// Round l 5th pass (L138, flag EGDESK_MEMBRAIN_FACT_TARGETS): the fact target candidates are the things the person's records use. Fake decision client; no real model.
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const node = (id, label, extra = {}) => ({ id, label, type: 'hardware_resource', summary: `${label} summary`, ...extra })
const graph = () => ({
  nodes: [node('ram', 'RAM'), node('meta-model', 'Meta Model'), node('회사-서버', '회사 서버'), node('맥북', '맥북'), node('서버-랙', '서버 랙'), node('윈도우-가상머신', '윈도우 가상머신'),
    node('other-note', 'Other Note', { scope: { agentProfileId: 'agent-b', agentLabel: 'B' } })],
  edges: [],
  snapshots: [{ snapshotId: '회사-서버@present', id: '회사-서버@present', subjectId: '회사-서버', timeSlice: 'present', status: 'observed', label: '회사 서버 · 현재' },
    { snapshotId: '회사-서버@future', id: '회사-서버@future', subjectId: '회사-서버', timeSlice: 'future', status: 'planned', label: '회사 서버 · 미래' }],
  occurrences: [
    { refId: 'a', conceptId: '회사-서버', parentRef: null, label: '회사 서버', snapshotId: '회사-서버@present', subjectId: '회사-서버', timeSlice: 'present' },
    { refId: 'b', conceptId: '맥북', parentRef: 'a', label: '맥북', snapshotId: '회사-서버@present', subjectId: '회사-서버', timeSlice: 'present' },
    { refId: 'c', conceptId: '윈도우-가상머신', parentRef: 'a', label: '윈도우 가상머신', snapshotId: '회사-서버@present', subjectId: '회사-서버', timeSlice: 'present' },
    { refId: 'd', conceptId: '회사-서버', parentRef: null, label: '회사 서버', snapshotId: '회사-서버@future', subjectId: '회사-서버', timeSlice: 'future' },
    { refId: 'e', conceptId: '서버-랙', parentRef: 'd', label: '서버 랙', snapshotId: '회사-서버@future', subjectId: '회사-서버', timeSlice: 'future' }],
})
function fake(log, { kind = 'fact', target = '맥북' } = {}) {
  return { decide: async request => { log.push(request)
    const answers = Object.create(null)
    for (const q of request.questions) answers[q.name] = choice(q.name === 'membrain_fact_kind' ? kind : target)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const targetQuestion = request => request.questions.find(q => q.name === 'membrain_fact_target')
const kindQuestion = request => request.questions.find(q => q.name === 'membrain_fact_kind')

test('candidate list: focus keeps only the things the person records use, in graph order; seed concepts and Agent-only records are left out', () => {
  const g = graph()
  assert.deepEqual(factTargets(g, { focus: true }).map(t => t.id), ['회사-서버', '맥북', '서버-랙', '윈도우-가상머신'].sort((a, b) => g.nodes.findIndex(n => n.id === a) - g.nodes.findIndex(n => n.id === b)))
  assert.deepEqual(factTargets(g).map(t => t.id).slice(0, 4), ['회사-서버', '맥북', '서버-랙', '윈도우-가상머신'].sort((a, b) => g.nodes.findIndex(n => n.id === a) - g.nodes.findIndex(n => n.id === b)))
  assert.ok(factTargets(g).some(t => t.id === 'ram'), 'unfocused list still holds the general concepts')
  assert.ok(!factTargets(g, { focus: true }).some(t => ['ram', 'meta-model', 'other-note'].includes(t.id)))
  const empty = { ...g, occurrences: [] }
  assert.deepEqual(factTargets(empty, { focus: true }), factTargets(empty), 'no occurrence at all: the full list as before')
})

test('candidate descriptions say where the thing sits; places are snapshot labels, deduplicated, at most 3', () => {
  const g = graph()
  assert.deepEqual(factPlacesOf(g, '맥북'), ['회사 서버 · 현재의 구성'])
  assert.deepEqual(factPlacesOf(g, '회사-서버'), ['회사 서버 · 현재의 구성', '회사 서버 · 미래의 구성'])
  assert.deepEqual(factPlacesOf(g, 'ram'), [])
  assert.equal(FACT_TARGET_TEXT.placeOf('회사 서버 · 현재'), '회사 서버 · 현재의 구성')
})

test('planFact with focus: target question lists used things + none option, with a where-line; the kind question is byte-identical', async () => {
  const on = [], off = []
  const r = await planFact({ graph: graph(), message: '참고로 지금 맥북 메모리는 32GB야.', client: fake(on), focus: true })
  await planFact({ graph: graph(), message: '참고로 지금 맥북 메모리는 32GB야.', client: fake(off) })
  assert.equal(r.status, 'fact'); assert.equal(r.fact.conceptId, '맥북')
  const labels = targetQuestion(on[0]).choices.map(c => c.value)
  assert.ok(labels.includes('맥북') && labels.includes(FACT_NONE) && !labels.includes('RAM') && !labels.includes('Meta Model'))
  assert.match(JSON.stringify(targetQuestion(on[0]).choices.find(c => c.value === '맥북')), /Used in: 회사 서버 · 현재의 구성\./)
  assert.notEqual(JSON.stringify(kindQuestion(on[0])), JSON.stringify(kindQuestion(off[0])), 'L139: the fact kind names a settled figure (quote, price) only when focused')
  assert.match(JSON.stringify(kindQuestion(on[0])), /quote, a price/); assert.doesNotMatch(JSON.stringify(kindQuestion(off[0])), /quote, a price/)
  assert.equal(JSON.stringify(kindQuestion(on[0]).choices.find(c => c.value === 'other')), JSON.stringify(kindQuestion(off[0]).choices.find(c => c.value === 'other')))
  assert.match(JSON.stringify(targetQuestion(on[0]).choices.find(c => c.value === FACT_NONE)), /another company's or another person's thing/)
  assert.doesNotMatch(JSON.stringify(targetQuestion(off[0])), /another company's/)
  // narrowed list: the none choice is always there, also when only one candidate remains
  const one = []
  await planFact({ graph: { ...graph(), occurrences: [graph().occurrences[1]] }, message: 'x', client: fake(one), focus: true })
  assert.ok(targetQuestion(one[0]).choices.some(c => c.value === FACT_NONE))
  assert.equal(on[0].input, off[0].input)
  assert.ok(targetQuestion(off[0]).choices.some(c => c.value === 'RAM'))
})

test('flag off: planFact request bytes are identical with and without the new parameter (focus false / absent)', async () => {
  const a = [], b = []
  await planFact({ graph: graph(), message: '맥북은 2021년에 샀어.', client: fake(a) })
  await planFact({ graph: graph(), message: '맥북은 2021년에 샀어.', client: fake(b), focus: false })
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.doesNotMatch(JSON.stringify(a), /Used in:/)
})

test('Agent scope: graphForAgent still hides another Agent record, and focus never adds it back', async () => {
  const g = graph()
  const own = graphForAgent(g, 'agent-a'), mine = graphForAgent(g, 'agent-b')
  assert.ok(!factTargets(own, { focus: true }).some(t => t.id === 'other-note'))
  assert.ok(!own.nodes.some(n => n.id === 'other-note'))
  assert.ok(mine.nodes.some(n => n.id === 'other-note'))
  assert.ok(!factTargets(mine, { focus: true }).some(t => t.id === 'other-note'), 'Agent-only notes are never fact targets')
})

test('membrain job: factTargets flag reaches planFact only when the facts flag is on; off keeps the request bytes', async () => {
  const run = async (opts) => {
    const log = []
    const m = createMembrainOntology({ enabled: () => true, createEnabled: () => false, factsEnabled: () => opts.facts, ...(opts.ft === undefined ? {} : { factTargets: () => opts.ft }), store: () => ({ readGraph: () => graph() }), client: fake(log), recentOf: () => [] })
    await m.propose({ message: '참고로 지금 맥북 메모리는 32GB야.', turn: { conversationId: 'c', runId: 'r', answerId: 'a' } }).catch(() => null)
    return log.filter(r => targetQuestion(r))
  }
  const base = await run({ facts: true }), flagged = await run({ facts: true, ft: true }), off = await run({ facts: true, ft: false }), noFacts = await run({ facts: false, ft: true })
  assert.equal(base.length, 1); assert.equal(flagged.length, 1); assert.equal(noFacts.length, 0)
  assert.equal(JSON.stringify(base), JSON.stringify(off))
  assert.match(JSON.stringify(flagged), /Used in:/); assert.doesNotMatch(JSON.stringify(base), /Used in:/)
})

test('comparison frame: --live-facts dry builds the fact requests, facts-targets combo carries the where-lines, parse accepts the flag', async () => {
  const out = await dryRun({ graph: graph(), scenarios: LIVE_FACT_SCENARIOS, combos: ['facts', 'facts-targets'] })
  assert.equal(out.byGroup.length, LIVE_FACT_SCENARIOS.length * 3 * 2)
  assert.ok(out.byGroup.every(g => g.task === 'fact' && g.requests === 1 && g.questions[0] === 2))
  const opts = parseArgs(['--dry', '--live-facts', '--combos', 'facts,facts-targets'])
  assert.equal(opts.liveFacts, true); assert.deepEqual(opts.comboList, ['facts', 'facts-targets'])
  assert.throws(() => parseArgs(['--combos', 'facts-targetz']))
})

test('comparison frame: the answer table judges the six sentences (facts, a stated fact on 서버 랙, three guards)', async () => {
  const ids = LIVE_FACT_SCENARIOS.map(s => s.id)
  assert.deepEqual(ids, ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'])
  const run = await runComparison({ providers: [{ name: 'oracle', client: oracleClient(LIVE_FACT_SCENARIOS) }], graph: graph(), scenarios: LIVE_FACT_SCENARIOS, variants: ['orig', 'rev'] })
  assert.equal(run.records.length, 12)
  assert.ok(run.records.every(r => r.correct === true), JSON.stringify(run.records.filter(r => r.correct !== true)))
  assert.deepEqual(run.records.filter(r => r.variant === 'orig').map(r => r.decision), ['fact:맥북', 'fact:맥북', 'fact:서버 랙', 'none', 'none', 'none'])
  // a wrong target is judged wrong (L154: F2 now accepts RAM too, so the wrong target for F2 is 서버 랙)
  const wrong = { decide: async request => ({ answers: Object.fromEntries(request.questions.map(q => [q.name, choice(q.name === 'membrain_fact_kind' ? 'fact' : '서버 랙')])), model: 'm', usage: USAGE, latencyMs: 1 }) }
  const bad = await runComparison({ providers: [{ name: 'w', client: wrong }], graph: graph(), scenarios: LIVE_FACT_SCENARIOS.slice(1, 2), variants: ['orig', 'rev'] })
  assert.ok(bad.records.every(r => r.correct === false))
})

test('comparison CLI: --live-facts --dry with a conversation graph file runs and prints no key', async t => {
  const lines = []
  const dir = mkdtempSync(path.join(os.tmpdir(), 'l138-')), file = { pathname: path.join(dir, 'graph.json') }
  writeFileSync(file.pathname, JSON.stringify(graph())); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const code = await compareMain(['--dry', '--live-facts', '--graph', file.pathname, '--combos', 'facts,facts-targets'], { print: l => lines.push(l) })
  assert.equal(code, 0); assert.match(lines.join('\n'), /nothing was sent/)
})
