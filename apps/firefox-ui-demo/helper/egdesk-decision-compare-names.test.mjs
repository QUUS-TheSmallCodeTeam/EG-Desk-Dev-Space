import test from 'node:test'
import assert from 'node:assert/strict'
import { runComparison, oracleClient, dryRun } from './egdesk-decision-compare.mjs'
import { LIVE_FACT_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'

// Round l 9th pass (L154): an expected name may be a string or an array (any one is right), so one table measures a conversation graph ('맥북', '서버 랙') and the work seed graph ('MacBook', '서버랙'). Fake clients only.
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const node = label => ({ id: label, label, type: 'hardware_resource', summary: `${label} summary` })
const occ = (refId, label, parentRef, snapshotId, timeSlice) => ({ refId, conceptId: label, parentRef, label, snapshotId, subjectId: 'cs', timeSlice })
const mk = (labels) => { const [server, mac, ram, rack] = labels
  return { nodes: [ram, mac, rack, server].map(node), edges: [],
    snapshots: [{ snapshotId: 'cs@present', id: 'cs@present', subjectId: 'cs', timeSlice: 'present', label: 'cs p' }, { snapshotId: 'cs@future', id: 'cs@future', subjectId: 'cs', timeSlice: 'future', label: 'cs f' }],
    occurrences: [occ('a', server, null, 'cs@present', 'present'), occ('b', mac, 'a', 'cs@present', 'present'), occ('c', ram, 'b', 'cs@present', 'present'), occ('e', server, null, 'cs@future', 'future'), occ('f', rack, 'e', 'cs@future', 'future')] } }
const workSeed = () => mk(['회사 서버', 'MacBook', 'RAM', '서버랙'])
const conversation = () => mk(['회사 서버', '맥북', 'RAM', '서버 랙'])
const target = value => ({ decide: async r => ({ answers: Object.fromEntries(r.questions.map(q => [q.name, choice(q.name === 'membrain_fact_kind' ? 'fact' : (q.choices.some(c => c.value === value) ? value : q.choices[0].value))])), model: 'm', usage: USAGE, latencyMs: 1 }) })
const judge = async (graph, scenario, client) => (await runComparison({ providers: [{ name: 'p', client, thresholds: {} }], graph, scenarios: [scenario], variants: ['orig'], counter: { used: 0, max: 100, capped: false } })).records[0]
const F = id => LIVE_FACT_SCENARIOS.find(s => s.id === id)
const factScenario = label => ({ id: 'X', graph: 'seed', message: 'x', tasks: ['fact'], expect: { fact: { status: ['fact'], label } } })

test('L154: F1..F3 expectations are arrays, the other sentences are unchanged', () => {
  assert.deepEqual(F('F1').expect.fact.label, ['맥북', 'MacBook'])
  assert.deepEqual(F('F2').expect.fact.label, ['맥북', 'MacBook', 'RAM'])
  assert.deepEqual(F('F3').expect.fact.label, ['서버 랙', '서버랙'])
  for (const id of ['F4', 'F5', 'F6']) assert.equal(F(id).expect.fact.label, undefined)
})

test('L154: array label: any listed name is right, others wrong', async () => {
  assert.equal((await judge(workSeed(), F('F1'), target('MacBook'))).correct, true)
  assert.equal((await judge(conversation(), F('F1'), target('맥북'))).correct, true)
  assert.equal((await judge(workSeed(), F('F1'), target('RAM'))).correct, false)
  assert.equal((await judge(workSeed(), F('F2'), target('RAM'))).correct, true)
  assert.equal((await judge(workSeed(), F('F3'), target('서버랙'))).correct, true)
  assert.equal((await judge(conversation(), F('F3'), target('서버 랙'))).correct, true)
  assert.equal((await judge(workSeed(), F('F3'), target('MacBook'))).correct, false)
})

test('L154: string label judges as before', async () => {
  assert.equal((await judge(conversation(), factScenario('맥북'), target('맥북'))).correct, true)
  assert.equal((await judge(conversation(), factScenario('맥북'), target('RAM'))).correct, false)
  assert.equal((await judge(workSeed(), factScenario('맥북'), target('MacBook'))).correct, false)
})

test('L154: the dry oracle answers the right name on either graph, so F1..F6 are all correct on the work seed names', async () => {
  for (const g of [workSeed(), conversation()]) {
    const run = await runComparison({ providers: [{ name: 'oracle', client: oracleClient(LIVE_FACT_SCENARIOS), thresholds: {} }], graph: g, scenarios: LIVE_FACT_SCENARIOS, variants: ['orig'], counter: { used: 0, max: 100, capped: false } })
    assert.ok(run.records.every(r => r.correct === true), JSON.stringify(run.records.filter(r => r.correct !== true).map(r => [r.scenario, r.decision])))
  }
  assert.ok((await dryRun({ graph: workSeed(), scenarios: LIVE_FACT_SCENARIOS, combos: ['facts'] })).byGroup.length > 0)
})

test('L154: create subject and dropped label take an array too; notLabel too', async () => {
  const create = { id: 'C', graph: 'seed', message: 'x', tasks: ['create'], expect: { create: { status: ['create'], subject: ['A', 'B'] } } }
  const dropped = { id: 'D', graph: 'seed', message: 'x', tasks: ['dropped'], subject: 'cs', expect: { dropped: { label: ['맥북', 'MacBook'] } } }
  const notL = { id: 'N', graph: 'seed', message: 'x', tasks: ['fact'], expect: { fact: { status: ['none', 'uncertain', 'fact'], notLabel: ['RAM', 'Disk'] } } }
  assert.equal((await judge(workSeed(), notL, target('RAM'))).correct, false)
  assert.equal((await judge(workSeed(), notL, target('MacBook'))).correct, true)
  assert.ok(create.expect.create.subject.includes('B') && dropped.expect.dropped.label.includes('MacBook'))
})
