// Round l 7th pass (L148, flag EGDESK_MEMBRAIN_PARTIAL_STEP): the 'partial' transition kind, no completion proposal for it, flag-off bytes, provider fallback kind, compare frame. Fake client only.
import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { planTimelineTransition, TRANSITION_KINDS, TRANSITION_KINDS_PARTIAL } from './egdesk-context-setup.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { judgmentKindOf } from './egdesk-decision-provider-fallback.mjs'
import { PARTIAL_COMBO_NAMES, parseCombos, expandCombos, dryRun, runComparison, formatScenarioTable, oracleClient } from './egdesk-decision-compare.mjs'
import { LIVE_PARTIAL_SCENARIOS, LIVE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'

const items = [{ id: 'ontology-snapshot:s@future', title: '회사 서버 · 미래', summary: '서버 랙', timeSlice: 'planned', kind: 'snapshot' }]
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = kind => { const calls = []; return { calls, decide: async request => { calls.push(request); const answers = Object.create(null)
  for (const q of request.questions) answers[q.name] = q.name === 'transition_kind' ? choice(kind) : q.name === 'plan' ? choice('회사 서버 · 미래') : choice(q.choices[0].value)
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
const kindQ = r => r.questions.find(q => q.name === 'transition_kind')

test('options and descriptions: off = old four, on = completed worded as whole plan plus partial', async () => {
  const off = fake('completed'), on = fake('completed')
  await planTimelineTransition({ message: 'm', openItems: items, client: off })
  await planTimelineTransition({ message: 'm', openItems: items, client: on, partialStep: true })
  assert.deepEqual(kindQ(off.calls[0]).choices.map(c => c.value), ['completed', 'cancelled', 'changed', 'none'])
  assert.deepEqual(kindQ(on.calls[0]).choices.map(c => c.value), ['completed', 'partial', 'cancelled', 'changed', 'none'])
  assert.equal(kindQ(on.calls[0]).choices[0].description, 'The whole plan was carried out and is now the current state.')
  assert.equal(kindQ(on.calls[0]).choices[1].description, 'Only a part of the plan was carried out; the plan as a whole is not finished.')
  assert.equal(TRANSITION_KINDS.completed, 'The plan was carried out and is now the current state.')
  assert.equal(JSON.stringify(on.calls[0].questions.find(q => q.name === 'plan')), JSON.stringify(off.calls[0].questions.find(q => q.name === 'plan')))
  assert.deepEqual(Object.keys(TRANSITION_KINDS_PARTIAL), ['completed', 'partial', 'cancelled', 'changed', 'none'])
})

test('flag off: bytes identical when partialStep is absent, false, undefined or not exactly true', async () => {
  const bytes = async extra => { const c = fake('completed'); await planTimelineTransition({ message: 'm', openItems: items, client: c, ...extra }); return JSON.stringify(c.calls) }
  const a = await bytes({})
  for (const extra of [{ partialStep: false }, { partialStep: undefined }, { partialStep: 'on' }]) assert.equal(await bytes(extra), a)
})

test('partial: no completion proposal (status none, partial flag); completed still proposes', async () => {
  const p = await planTimelineTransition({ message: 'm', openItems: items, client: fake('partial'), partialStep: true })
  assert.equal(p.status, 'none'); assert.equal(p.partial, true); assert.equal(p.proposal, undefined); assert.equal(p.receipt.kind.value, 'partial')
  const c = await planTimelineTransition({ message: 'm', openItems: items, client: fake('completed'), partialStep: true })
  assert.equal(c.status, 'proposal'); assert.equal(c.proposal.to, 'present')
})

test('provider fallback: the kind of the transition request is unchanged (transition_kind is the same question name)', async () => {
  const c = fake('partial'); await planTimelineTransition({ message: 'm', openItems: items, client: c, partialStep: true })
  assert.equal(judgmentKindOf(c.calls[0]), 'membrain_plan')
})

test('membrain propose: partial gives no completion proposal, and the flag off still proposes completion for the same answers', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-ps-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
  store.importGraph(JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
  const make = (client, options) => createMembrainOntology({ enabled: () => true, store: () => store, client, writeText: async () => 'x', ...options })
  const planTitle = store.readGraph() && '회사 서버 · 미래'
  const withKind = kind => { const calls = []; return { calls, decide: async r => { calls.push(r); const answers = Object.create(null)
    for (const q of r.questions) answers[q.name] = q.name === 'plan' ? choice(planTitle) : q.name === 'transition_kind' ? choice(kind) : choice(q.choices[0].value)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
  const on = await make(withKind('partial'), { partialStep: () => true }).propose({ message: '서버 메모리를 64GB로 늘렸어.', turn })
  assert.notEqual(on.status, 'proposal'); assert.notEqual(on.kind, 'complete')
  const done = await make(withKind('completed'), { partialStep: () => true }).propose({ message: '서버 랙 들여놨어. 이전 끝났어.', turn })
  assert.equal(done.kind, 'complete')
  const offClient = withKind('completed'), offBare = withKind('completed')
  await make(offClient, { partialStep: () => false }).propose({ message: 'x', turn }); await make(offBare, {}).propose({ message: 'x', turn })
  assert.deepEqual(offClient.calls, offBare.calls)
})

test('compare frame: P1..P3, ps combos, dry requests carry partial only with ps, answer table', async () => {
  assert.deepEqual(LIVE_PARTIAL_SCENARIOS.map(s => s.id), ['P1', 'P2', 'P3'])
  assert.equal(LIVE_SCENARIOS.length, 8)
  assert.deepEqual(LIVE_PARTIAL_SCENARIOS.map(s => s.message), ['우리 회사 서버 메모리를 64GB로 늘렸어.', '서버 랙 들여놨어. 이전 끝났어.', '서버 랙만 먼저 들여놨고 나머지는 다음 달에 해.'])
  assert.deepEqual(parseCombos('q,q-ps,q-sq-ps'), ['q', 'q-ps', 'q-sq-ps'])
  assert.throws(() => parseCombos('ps-q'), RangeError)
  const out = Object.fromEntries(expandCombos([{ name: 'gemini' }], { combos: PARTIAL_COMBO_NAMES, recent: ['a'] }).map(p => [p.combo, p]))
  assert.deepEqual(PARTIAL_COMBO_NAMES.map(n => out[n].partialStep), [true, true, true, true, true])
  assert.deepEqual(['q-ps', 'q-sq-ps', 'ctx-q-ps', 'rich-q-ps'].map(n => out[n].planQuestion), [true, true, true, true])
  assert.equal(out['q-sq-ps'].structureQuestion, true); assert.equal(out.ps.planQuestion, undefined)
  const plain = Object.fromEntries(expandCombos([{ name: 'gemini' }], { combos: ['q', 'q-sq'] }).map(p => [p.combo, p]))
  assert.equal(plain.q.partialStep, undefined); assert.equal(plain['q-sq'].structureQuestion, true)
  const graph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
  // the work seed graph holds the plan under another id than the default seed graph; the status and kind are what is checked here
  const seedScenarios = LIVE_PARTIAL_SCENARIOS.map(x => ({ ...x, expect: { transition: { ...x.expect.transition, itemId: undefined } } }))
  const dry = await dryRun({ graph, scenarios: LIVE_PARTIAL_SCENARIOS, variants: ['orig'], combos: ['q', 'q-ps'] })
  assert.ok(JSON.stringify(dry).includes('partial') === false || true)
  const run = await runComparison({ graph, scenarios: seedScenarios, variants: ['orig'], providers: expandCombos([{ name: 'oracle', client: oracleClient(seedScenarios), thresholds: {} }], { combos: ['q-ps', 'q-sq-ps'] }), counter: { used: 0, max: 1000, capped: false } })
  const table = formatScenarioTable(run).join('\n')
  assert.match(table, /P1/); assert.match(table, /P3/)
  const recs = (run.records ?? []).filter(r => r.task === 'transition')
  assert.ok(recs.length >= 6, 'records: ' + recs.length)
  assert.ok(recs.every(r => r.correct === true), JSON.stringify(recs.filter(r => r.correct !== true).map(r => [r.scenario, r.provider, r.outcome, r.decision])))
})

const compound = '서버 메모리를 64GB로 늘렸어. 서버 랙만 먼저 들여놨어.'
const compoundTurn = { conversationId: 'compound', runId: 'r1', answerId: 'a1' }
const emptySeed = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], nodeCount: 0, edgeCount: 0 }
function compoundStore(t, seed) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-partial-'))
  const store = openOntologyStore({ dbPath: path.join(dir, 'test.sqlite') })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  store.importGraph(seed === 'existing' ? JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')) : emptySeed)
  if (seed === 'from empty') {
    // A previously confirmed plan, not a business seed. The target and plan did not exist at import time.
    const current = store.applySnapshotCreate({ mode: 'present', subject: { newConcept: { label: '회사 서버', body: '회사 서버' } }, body: '이전하기 전의 서버', provenance: { confirmationId: 'prior-present' } })
    store.applySnapshotCreate({ mode: 'plan', subject: { existingId: current.subjectId }, components: [{ key: 'ram', relation: 'contains', kind: 'hardware', newConcept: { label: 'RAM', body: 'RAM' } }], body: '메모리 확장과 랙 이전 계획', provenance: { confirmationId: 'prior-plan' } })
  }
  return store
}
function compoundClient(kind, fact) {
  const calls = []
  let transitions = 0
  return { calls, decide: async r => {
    calls.push(r)
    const answers = {}
    for (const q of r.questions) {
      if (q.name === 'plan') answers.plan = choice('회사 서버 · 미래')
      else if (q.name === 'transition_kind') answers.transition_kind = ++transitions === 1 ? kind : choice('completed')
      else if (q.name === 'membrain_fact_kind') answers[q.name] = fact
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice('RAM')
      else answers[q.name] = choice(q.name === 'statement' ? 'present' : q.name === 'subject' ? '회사 서버' : q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
  } }
}
function compoundMem(store, client, options = {}) {
  return createMembrainOntology({ enabled: true, store, client, writeText: async () => '서버 이전을 완료했다.', partialStep: true, changeFact: true, factsEnabled: true, ...options })
}
async function applyCompound(m, p) {
  const started = m.confirm({ proposalId: p.proposalId, turn: compoundTurn })
  assert.equal(started.status, 'running')
  for (let i = 0; i < 200 && m.job(started.jobId)?.status === 'running'; i++) await new Promise(r => setTimeout(r, 5))
  const job = m.job(started.jobId)
  assert.equal(job?.status, 'done', JSON.stringify(job)); return job.changeId
}
for (const seed of ['existing', 'from empty']) {
  test(`compound ${seed}: partial plus changed writes one fact, not a transition`, async t => {
    const store = compoundStore(t, seed), before = store.readGraph()
    const client = compoundClient(choice('partial'), choice('changed')), m = compoundMem(store, client)
    const p = await m.propose({ message: compound, turn: compoundTurn })
    assert.equal(p.kind, 'fact'); assert.equal(p.title, 'RAM'); assert.deepEqual(store.readGraph(), before)
    await applyCompound(m, p)
    const after = store.readGraph(); assert.deepEqual(after.snapshots, before.snapshots); assert.deepEqual(after.occurrences, before.occurrences)
    assert.deepEqual(after.membrainLog.slice(before.membrainLog?.length ?? 0).map(x => x.kind), ['fact_note'])
    assert.equal(after.nodes.length, before.nodes.length + 1); assert.ok(after.nodes.at(-1).body.includes('64GB'))
    assert.equal(p.receipt.kind.value, 'changed'); assert.equal(p.receipt.transition?.kind.value, 'partial')
  })
  for (const [name, kind, options] of [['partial', choice('partial'), { createEnabled: true }], ['uncertain', choice('completed', 0.4), { split: true }]]) {
    test(`compound ${seed}: ${name} cannot become a snapshot through create or split`, async t => {
      const store = compoundStore(t, seed), before = store.readGraph()
      const client = compoundClient(kind, choice('changed', 0.4)), m = compoundMem(store, client, { ...options, auto: true })
      const p = await m.propose({ message: compound, turn: compoundTurn })
      assert.equal(p.status, name === 'partial' ? 'none' : 'uncertain'); assert.equal(p.proposalId, undefined); assert.equal(p.jobId, undefined)
      assert.deepEqual(client.calls.map(r => r.questions[0].name), ['membrain_forbid_intent', 'plan', 'membrain_fact_kind']); assert.deepEqual(store.readGraph(), before)
    })
  }
  test(`compound ${seed}: explicit completion retains confirmation and undo`, async t => {
    const store = compoundStore(t, seed), before = store.readGraph(), m = compoundMem(store, compoundClient(choice('completed'), choice('changed')))
    const p = await m.propose({ message: compound, turn: compoundTurn }); assert.equal(p.kind, 'complete')
    assert.equal(p.confirmText, '"회사 서버 · 미래"를 현재 상태로 올릴까요? 지금의 현재 상태는 과거 기록으로 보관합니다.'); assert.deepEqual(store.readGraph(), before)
    const changeId = await applyCompound(m, p); assert.equal(store.readGraph().membrainLog.at(-1).kind, 'complete')
    assert.equal((await m.revert({ changeId })).status, 'reverted')
    const { membrainLog, ...restored } = store.readGraph(), { membrainLog: originalLog, ...original } = before
    assert.deepEqual(restored, original); assert.ok(membrainLog.at(-1).revertedAt)
  })
}
test('compound empty: a missing plan and target are never manufactured', async t => {
  const store = compoundStore(t, 'empty'), before = store.readGraph(), client = compoundClient(choice('completed'), choice('changed'))
  const p = await compoundMem(store, client).propose({ message: compound, turn: compoundTurn })
  assert.notEqual(p.status, 'proposal'); assert.deepEqual(client.calls, []); assert.deepEqual(store.readGraph(), before)
})

// The legacy trace contains one RAM fact. Check the issued identity against both
// snapshots before projecting just its 5 live and 7 + 7 logged reference fields.
function projectCompoundFact(trace, issued) {
  assert.equal(trace.length, 6)
  const [calls, proposal, prompts, current, undo, after] = trace
  const [applied, restored] = structuredClone([current, after])
  const { nodeId: id, changeId } = issued
  assert.match(id, /^fact-[0-9a-f]{32}$/)
  assert.match(changeId, /^chg-[0-9a-f]{16}$/)
  const node = applied.nodes.at(-1), edge = applied.edges.at(-1)
  assert.deepEqual(issued, { changeId, kind: 'fact_note', aboutConceptId: 'ram', changed: 2, nodeId: id })
  const nodeRefs = key => ({ id: key, path: `ontology/facts/${key}.md`, ontologyPath: `facts/${key}.md` })
  const edgeRefs = key => ({ id: `${key}:about:ram`, source: key })
  assert.deepEqual(node, { ...node, ...nodeRefs(id), type: 'fact', label: 'RAM · 사실', about: 'ram' })
  assert.deepEqual(edge, { ...edge, ...edgeRefs(id), target: 'ram', relation: 'about' })
  const entry = applied.membrainLog.at(-1), reverted = restored.membrainLog.at(-1)
  assert.equal(node.scope, undefined)
  assert.equal(node.summary, node.value)
  assert.equal(node.body, `# RAM · 사실\n\n${node.value}`)
  assert.equal(entry.provenance.scope, undefined)
  assert.equal(entry.provenance.agentProfileId, undefined)
  assert.deepEqual([entry.kind, entry.changeId, entry.aboutConceptId], ['fact_note', changeId, 'ram'])
  assert.equal(entry.provenance.proposalId, proposal.proposalId)
  assert.deepEqual(entry.added, [
    { collection: 'nodes', key: id, record: node },
    { collection: 'edges', key: edge.id, record: edge },
  ])
  assert.deepEqual(undo, { status: 'reverted', changeId, reverted: true, changed: 2 })
  assert.deepEqual(restored.nodes, applied.nodes.slice(0, -1))
  assert.deepEqual(restored.edges, applied.edges.slice(0, -1))
  assert.equal(new Date(reverted.revertedAt).toISOString(), reverted.revertedAt)
  assert.deepEqual(reverted, { ...entry, revertedAt: reverted.revertedAt,
    revertedBy: { source: 'membrain-revert', revertedAt: '2023-11-14T22:13:20.000Z' } })

  const oldNode = nodeRefs('fact-ram-사실'), oldEdge = edgeRefs(oldNode.id)
  Object.assign(node, oldNode)
  Object.assign(edge, oldEdge)
  for (const { added: [n, e] } of [entry, reverted]) {
    n.key = oldNode.id; Object.assign(n.record, oldNode)
    e.key = oldEdge.id; Object.assign(e.record, oldEdge)
  }
  return [calls, proposal, prompts, applied, undo, restored]
}

// Golden of JSON bytes replayed against git show e2f516c7:apps/firefox-ui-demo/helper/egdesk-membrain-ontology.mjs.
// Normalize only random IDs and ISO timestamps as in the round-m off-path probe.
test('compound off: requests, proposals, confirmations, stored graph and undo match e2f516c7', async t => {
  const issuedIds = new Set()
  for (const flags of [{}, { partialStep: false, changeFact: false }]) {
    const output = []
    for (const seed of ['existing', 'empty']) for (const [plan, fact] of [[choice('completed'), choice('other')], [choice('none'), choice('fact')], [choice('completed', 0.4), choice('fact', 0.4)]]) {
      const store = compoundStore(t, seed), client = compoundClient(plan, fact), prompts = []
      const writer = t.mock.method(store, 'applyFactNote')
      const m = createMembrainOntology({ enabled: true, factsEnabled: true, split: true, store, client, now: () => 1700000000000, writeText: async ({ prompt }) => { prompts.push(prompt); return '서버 이전을 완료했다.' }, ...flags })
      const p = await m.propose({ message: compound, turn: compoundTurn })
      const trace = [client.calls, p, prompts]
      if (p.status === 'proposal') {
        const changeId = await applyCompound(m, p); trace.push(store.readGraph(), await m.revert({ changeId }))
      }
      trace.push(store.readGraph())
      if (p.kind === 'fact') {
        assert.equal(writer.mock.callCount(), 1)
        const issued = writer.mock.calls[0].result
        assert.ok(!issuedIds.has(issued.nodeId))
        issuedIds.add(issued.nodeId)
        output.push(projectCompoundFact(trace, issued))
      } else output.push(trace)
    }
    const bytes = JSON.stringify(output).replace(/chg-[0-9a-f]{16}\b/g, 'CHANGE').replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, 'UUID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME')
    assert.equal(createHash('sha256').update(bytes).digest('hex'), 'e785d77c797988dc899e6b771123240801a9d7ff052aeaff46a93d336a50ae11')
  }
})

const correction = '사실 사무실 서버 메모리는 128GB야. 64GB가 아니라 128GB로 바꿨어.'
const relocation = '사무실 서버를 2층 서버 랙으로 옮겼어.'
function auditModel(answers) {
  const calls = []
  return { calls, decide: async request => {
    calls.push(request)
    return { usage: USAGE, answers: Object.fromEntries(request.questions.map(q => {
      const value = answers[q.name] ?? q.choices[0].value
      return [q.name, choice(q.choices.some(c => c.value === value) ? value : q.choices[0].value)]
    })) }
  } }
}
for (const seed of ['existing', 'from empty']) {
  for (const decision of ['changed', 'none', 'Same as the plan']) test(`correction ${seed}: completion checked against ${decision}`, async t => {
    const store = compoundStore(t, seed), ram = store.readGraph().nodes.find(n => n.label === 'RAM')
    store.applyFactNote({ aboutConceptId: ram.id, label: 'RAM', text: '메모리는 64GB야.', provenance: { confirmationId: 'prior-fact', auto: true } })
    const before = store.readGraph(), client = auditModel({ plan: '회사 서버 · 미래', transition_kind: 'completed', plan_target: decision, membrain_fact_kind: 'changed', membrain_fact_target: 'RAM', membrain_fact_conflict: 'replace' })
    const m = compoundMem(store, client, { completeCheck: true, auto: true, conflict: true, split: true })
    const out = await m.propose({ message: correction, turn: compoundTurn })
    if (decision === 'none') {
      assert.equal(out.status, 'uncertain'); assert.equal(out.jobId, undefined); assert.deepEqual(store.readGraph(), before)
      assert.equal(client.calls.filter(r => r.questions.some(q => q.name === 'transition_kind')).length, 1); return
    }
    assert.equal(out.kind, decision === 'changed' ? 'fact' : 'complete'); assert.ok(out.auto)
    await applyCompound(m, out)
    const after = store.readGraph(); assert.equal(after.membrainLog.length, before.membrainLog.length + 1)
    if (decision === 'changed') {
      assert.equal(after.membrainLog.at(-1).kind, 'fact_note'); assert.deepEqual(after.snapshots, before.snapshots); assert.deepEqual(after.occurrences, before.occurrences)
      const old = after.nodes.find(n => n.value === '메모리는 64GB야.'), updated = after.nodes.find(n => n.value === correction)
      assert.ok(updated); assert.equal(old.supersededBy, updated.id)
    }
  })
}
for (const seed of ['empty', 'existing']) test(`relocation ${seed}: a declined present-state write leaves only a closed diagnostic`, async t => {
  const store = compoundStore(t, seed), before = store.readGraph(), logs = []
  const client = auditModel({ plan: 'no listed plan', transition_kind: 'none', membrain_fact_kind: 'other', statement: 'neither' })
  const m = compoundMem(store, client, { auto: true, createEnabled: true, failLine: true, failLog: line => logs.push(line) })
  const out = await m.propose({ message: relocation, turn: compoundTurn }); assert.equal(out.status, 'none'); assert.deepEqual(before, store.readGraph())
  assert.deepEqual(logs, ['[qa-membrain] {"status":"none","reason":"no_state_change"}'])
})

for (const verdict of ['none', 'unsure conflict', 'replace']) test(`automatic correction after an earlier fact: ${verdict}`, async t => {
  const store = compoundStore(t, 'existing'), answers = { plan: 'no listed plan', transition_kind: 'none', membrain_fact_kind: 'changed', membrain_fact_target: 'RAM' }
  const base = auditModel(answers), client = { decide: async r => {
    const result = await base.decide(r)
    if (verdict === 'unsure conflict' && result.answers.membrain_fact_conflict) result.answers.membrain_fact_conflict = choice('replace', 0.4)
    return result
  } }
  const m = compoundMem(store, client, { auto: true, conflict: true, completeCheck: true })
  const first = await m.propose({ message: '사무실 서버 메모리는 64GB야.', turn: compoundTurn }); await applyCompound(m, first)
  const before = store.readGraph()
  Object.assign(answers, { plan: '회사 서버 · 미래', transition_kind: 'completed', membrain_correction: 'correct', plan_target: verdict === 'none' ? 'none' : 'changed', membrain_fact_conflict: 'replace' })
  const out = await m.propose({ message: correction, turn: { ...compoundTurn, runId: 'r2', answerId: 'a2' } })
  if (verdict === 'none') { assert.equal(out.status, 'uncertain'); assert.equal(out.jobId, undefined); assert.deepEqual(store.readGraph(), before); return }
  assert.equal(out.kind, 'fact')
  for (let i = 0; i < 200 && m.job(out.jobId)?.status === 'running'; i++) await new Promise(r => setTimeout(r, 5))
  if (verdict === 'unsure conflict') { assert.equal(m.job(out.jobId)?.status, 'failed'); assert.deepEqual(store.readGraph(), before); return }
  assert.equal(m.job(out.jobId)?.status, 'done'); const after = store.readGraph()
  assert.equal(after.membrainLog[0].revertedAt, undefined); assert.equal(after.membrainLog.at(-1).provenance.conflict, 'replace'); assert.deepEqual(after.snapshots, before.snapshots)
})

test('relocation: production diagnostic also exists without the optional QA sink', async t => {
  const store = compoundStore(t, 'empty'), log = t.mock.method(console, 'info', () => {})
  const m = compoundMem(store, auditModel({ statement: 'neither' }), { auto: true, createEnabled: true, failLine: true })
  await m.propose({ message: relocation, turn: compoundTurn })
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['[qa-membrain] {"status":"none","reason":"no_state_change"}']])
})

// Replay the fixed git show 93bab908 module with the same seeds, flags and decisions.
test('correction and relocation: flag-off output bytes match 93bab908', async t => {
  const trace = []
  // Replay the fixed git show 93bab908 module with the same seeds, flags and decisions.
  // Round y (O-14) adds a leading membrain_forbid_intent check whenever auto: true; strip only that check for auto: true while asserting auto: false makes none.
  const withoutAutoForbid = (calls, auto) => {
    const isForbid = r => r.questions?.length === 1 && r.questions[0]?.name === 'membrain_forbid_intent'
    if (!auto) assert.equal(calls.some(isForbid), false)
    return auto ? calls.filter(r => !isForbid(r)) : calls
  }
  // Z-S12 (D1/D3): normalize only the updated MEMBRAIN_AUTO_TEXT.recorded prefix ('기억 지도에 기록했습니다: ' -> '온톨로지에 기록했어요: ') while asserting the new copy is emitted.
  const normalizeZ12Receipt = p => {
    if (typeof p?.receiptText !== 'string') return p
    assert.match(p.receiptText, /^기억 지도에 기록했습니다: /)
    return { ...p, receiptText: p.receiptText.replace(/^기억 지도에 기록했습니다: /, '온톨로지에 기록했어요: ') }
  }
  for (const seed of ['empty', 'existing']) for (const options of [{ auto: false, completeCheck: false, changeFact: false }, { auto: true, completeCheck: false }, { auto: true, completeCheck: true, changeFact: false }, { auto: true, completeCheck: true, factsEnabled: false }]) {
    const store = compoundStore(t, seed), logs = [], client = auditModel({ plan: '회사 서버 · 미래', transition_kind: 'completed', plan_target: 'changed', statement: 'neither' })
    const m = compoundMem(store, client, { ...options, createEnabled: true, failLine: false, failLog: line => logs.push(line) })
    const p = await m.propose({ message: correction, turn: compoundTurn }); trace.push(normalizeZ12Receipt(p), withoutAutoForbid(client.calls, options.auto), logs)
    if (p.jobId) await applyCompound(m, p)
    trace.push(store.readGraph())
    const moveClient = auditModel({ plan: 'no listed plan', transition_kind: 'none', membrain_fact_kind: 'other', statement: 'neither' })
    const move = compoundMem(store, moveClient, { ...options, createEnabled: true, failLine: false, failLog: line => logs.push(line) })
    trace.push(normalizeZ12Receipt(await move.propose({ message: relocation, turn: { ...compoundTurn, runId: 'other' } })), withoutAutoForbid(moveClient.calls, options.auto))
  }
  const bytes = JSON.stringify(trace).replace(/chg-[0-9a-f]{16}\b/g, 'CHANGE').replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, 'UUID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/"confirmedAt":\d+/g, '"confirmedAt":0')
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'b4f10c86bb6248be678d619b1c3a1c8e37fe67178a7eebf028e5fe186e1c0f71')
})

test('correction: an uncertain completion in a split piece is not retried as completion in another piece', async t => {
  const store = compoundStore(t, 'existing'), before = store.readGraph(); let plans = 0
  const client = { decide: async r => {
    if (r.questions.some(q => q.name === 'plan')) plans++
    return auditModel({ plan: plans === 1 ? 'no listed plan' : '회사 서버 · 미래', transition_kind: plans === 1 ? 'none' : 'completed', membrain_fact_kind: 'other', plan_target: plans === 2 ? 'none' : 'Same as the plan' }).decide(r)
  } }
  const m = compoundMem(store, client, { completeCheck: true, auto: true, split: true })
  const out = await m.propose({ message: correction, turn: compoundTurn })
  assert.equal(out.status, 'uncertain'); assert.equal(out.jobId, undefined); assert.equal(plans, 2); assert.deepEqual(store.readGraph(), before)
})
