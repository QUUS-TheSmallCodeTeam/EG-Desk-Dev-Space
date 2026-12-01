import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { FACT_NONE, MULTI_THING_KINDS, MULTI_THING_TEXT, multiFactConfirmText, multiThingPrompt, planFact, readMultiThings } from './egdesk-membrain-facts.mjs'
import { judgmentKindOf } from './egdesk-decision-provider-fallback.mjs'
import { MEMBRAIN_FLAG_OPTIONS, recordingClient, runBatch, stubTextWriter } from './egdesk-membrain-batch.mjs'

// Round m (L182): EGDESK_MEMBRAIN_MULTI_THING. (Helpers copied from the L169 test.) Original header: flags EGDESK_MEMBRAIN_NEW_THING (a fact about a real thing the ontology does not have yet = 'a new thing + the fact') and EGDESK_MEMBRAIN_REMEMBER_PREV
// ("그렇게 알아둬" records the answer before). Fake decision client, fake engine; made-up sentences ('A사' stands for any company), no real data.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = value => JSON.parse(JSON.stringify(value))
function conceptsOnly() {
  const g = clone(seedGraph)
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
const firstLine = request => request.input.replace(/^Message:\n/, '').split('\n')[0]
// script: first line of the message → { fact, target, newThing, remember }
function client(script, calls = []) {
  return { calls, decide: async request => {
    calls.push(request)
    const plan = script[firstLine(request)] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_kind') answers[q.name] = choice(plan.fact ?? 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(plan.target ?? FACT_NONE)
      else if (q.name === 'membrain_fact_things') answers[q.name] = choice(plan.things ?? 'one', plan.thingsConfidence ?? 0.95)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice(plan.newThing ?? 'other', plan.newThingConfidence ?? 0.95)
      else if (q.name === 'membrain_remember_prev') answers[q.name] = choice(plan.remember ?? 'other')
      else if (q.name === 'statement') answers.statement = choice('neither')
      else if (q.name === 'plan') answers.plan = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t, graph = conceptsOnly()) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-newthing-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(graph)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
function make(fx, script, { flags = {}, prev = null, engine = () => 'A사 거래처' } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, store: () => fx.store, client: client(script, calls),
    ...(flags.newThing ? { newThing: () => true } : {}), ...(flags.multiThing ? { multiThing: () => true } : {}),
    writeText: async ({ prompt }) => { prompts.push(prompt); return typeof engine === 'function' ? engine(prompt) : engine } })
  return { m, calls, prompts }
}

const S_MULTI = 'A사, B사, C사는 모두 방문한 적이 있어.'
const S_ONE = 'A사는 방문한 적이 있어.'
const S_TWO = 'A사와 B사는 단가가 같아.'
const REPLY3 = JSON.stringify({ things: [{ name: 'A사', fact: 'A사는 방문한 적이 있다' }, { name: 'B사', fact: 'B사는 방문한 적이 있다' }, { name: 'C사', fact: 'C사는 방문한 적이 있다' }] })
const sc = { [S_MULTI]: { fact: 'fact', things: 'three', newThing: 'real' }, [S_ONE]: { fact: 'fact', things: 'one', newThing: 'real' }, [S_TWO]: { fact: 'fact', things: 'two' } }

test('planFact: the count question rides on the kind request; 2+ sure is new_facts with a number; one, unsure, or off keep the old path', async () => {
  const calls = []
  const r = await planFact({ graph: conceptsOnly(), message: S_MULTI, client: client(sc, calls), newThing: true, multiThing: true })
  assert.equal(r.status, 'new_facts'); assert.equal(r.count, 3); assert.equal(r.plus, false); assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].questions.map(q => q.name), ['membrain_fact_kind', 'membrain_fact_target', 'membrain_fact_things'])
  assert.deepEqual(calls[0].questions[2].choices.map(c => c.value), Object.keys(MULTI_THING_KINDS))
  const many = await planFact({ graph: conceptsOnly(), message: 'x', client: client({ x: { fact: 'fact', things: 'many' } }), newThing: true, multiThing: true })
  assert.deepEqual([many.status, many.count, many.plus], ['new_facts', 4, true])
  const one = await planFact({ graph: conceptsOnly(), message: S_ONE, client: client(sc), newThing: true, multiThing: true })
  assert.equal(one.status, 'new_fact')
  const unsure = await planFact({ graph: conceptsOnly(), message: S_MULTI, client: client({ [S_MULTI]: { fact: 'fact', things: 'three', thingsConfidence: 0.4, newThing: 'real' } }), newThing: true, multiThing: true })
  assert.equal(unsure.status, 'new_fact', 'unsure count falls back to the single path')
  const notFact = await planFact({ graph: conceptsOnly(), message: 'y', client: client({ y: { fact: 'other', things: 'three' } }), newThing: true, multiThing: true })
  assert.equal(notFact.status, 'none')
  // multiThing without newThing means nothing; off: no extra question and identical request bytes
  const a = [], b = [], c = []
  await planFact({ graph: conceptsOnly(), message: S_MULTI, client: client(sc, a), newThing: true })
  await planFact({ graph: conceptsOnly(), message: S_MULTI, client: client(sc, b), newThing: true, multiThing: false })
  await planFact({ graph: conceptsOnly(), message: S_MULTI, client: client(sc, c), newThing: false, multiThing: true })
  assert.equal(JSON.stringify(a[0]), JSON.stringify(b[0])); assert.equal(a[0].questions.some(q => q.name === 'membrain_fact_things'), false)
  assert.equal(c[0].questions.some(q => q.name === 'membrain_fact_things'), false)
})

test('confirm sentence: one constant place, the count as a number, particle fixed; question name rests with the fact judgments', () => {
  assert.equal(multiFactConfirmText({ message: S_MULTI, count: 3 }), MULTI_THING_TEXT.confirm('3개', S_MULTI)); assert.match(MULTI_THING_TEXT.confirm('3개', 'a'), /3개를/)
  assert.match(multiFactConfirmText({ message: S_MULTI, count: 4, plus: true }), /새 대상 4개 이상을/)
  assert.match(multiFactConfirmText({ message: S_MULTI, count: 3, fromAnswer: true }), /^앞 답에서/)
  assert.ok(![MULTI_THING_TEXT.confirm('3개', 'a'), MULTI_THING_TEXT.confirmPrev('3개', 'a')].some(x => /\u2014/.test(x)))
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_fact_things' }] }), 'membrain_facts')
})

test('propose + confirm: one proposal; engine names the things; one change adds every thing, fact and edge; one revert removes all', async t => {
  const fx = fixture(t); const before = rowBytes(fx.dbPath)
  const { m, prompts } = make(fx, sc, { flags: { newThing: true, multiThing: true }, engine: () => REPLY3 })
  const p = await m.propose({ message: S_MULTI, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'fact'); assert.equal(p.newThing, true); assert.equal(p.multiCount, 3)
  assert.equal(p.confirmText, multiFactConfirmText({ message: S_MULTI, count: 3 })); assert.match(p.confirmText, /3개를/)
  assert.equal(rowBytes(fx.dbPath), before, 'propose writes nothing')
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done'); assert.equal(prompts.length, 1); assert.match(prompts[0], /message is about: 3/)
  const g = fx.store.readGraph()
  for (const name of ['A사', 'B사', 'C사']) {
    const thing = g.nodes.find(n => n.label === name); assert.ok(thing, name); assert.equal(thing.type, 'concept_handle')
    const fact = g.nodes.find(n => n.type === 'fact' && n.about === thing.id); assert.ok(fact); assert.equal(fact.value, `${name}는 방문한 적이 있다`)
    assert.ok(g.edges.some(e => e.source === fact.id && e.target === thing.id && e.relation === 'about'))
  }
  assert.equal(g.membrainLog.filter(r => r.kind === 'fact_note').length, 1)
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(rowBytes(fx.dbPath), before)
})

test('same name attaches to the existing thing; duplicates in the reply collapse; at most 6; bad replies write nothing', async t => {
  const fx = fixture(t)
  const existing = fx.store.readGraph().nodes.find(n => n.type !== 'fact' && n.snapshotId == null && n.timeSlice == null && n.label && n.label.length < 30 && !/\n/.test(n.label))
  const reply = JSON.stringify({ things: [{ name: existing.label.toUpperCase(), fact: '기존 대상에 붙는 사실' }, { name: 'A사', fact: '새 사실' }, { name: 'a사', fact: '중복' }, ...['D', 'E', 'F', 'G', 'H'].map(x => ({ name: `${x}사`, fact: `${x} 사실` }))] })
  const before = fx.store.readGraph()
  const { m } = make(fx, sc, { flags: { newThing: true, multiThing: true }, engine: () => reply })
  const p = await m.propose({ message: S_MULTI, turn: turnN(1) })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done');
  const g = fx.store.readGraph()
  assert.equal(g.nodes.filter(n => n.label.toLowerCase() === existing.label.toLowerCase()).length, before.nodes.filter(n => n.label.toLowerCase() === existing.label.toLowerCase()).length, 'nothing new for the existing name')
  assert.ok(g.nodes.some(n => n.type === 'fact' && n.about === existing.id && n.value === '기존 대상에 붙는 사실'))
  assert.equal(g.nodes.length - before.nodes.length, 12 - 1, '5 new things + 6 facts')
  for (const engine of [() => null, () => 'not json', () => '{"things":[]}', () => '{"things":[{"name":"x"}]}']) {
    const f2 = fixture(t); const b2 = rowBytes(f2.dbPath)
    const k = make(f2, sc, { flags: { newThing: true, multiThing: true }, engine })
    const q = await k.m.propose({ message: S_MULTI, turn: turnN(2) })
    const j = await waitJob(k.m, k.m.confirm({ proposalId: q.proposalId, turn: turnN(2) }).jobId)
    assert.equal(j.status, 'failed'); assert.equal(rowBytes(f2.dbPath), b2)
  }
  assert.deepEqual(readMultiThings('```json\n' + REPLY3 + '\n```', { checkName: name => ({ name }) }).things.map(x => x.name), ['A사', 'B사', 'C사'])
  assert.equal(multiThingPrompt({ message: 'm', count: 2 }).includes('"things":[{"name"'), true)
})

test('count one keeps the L169 path; flag off is the L169 behavior; multi flag without new-thing asks nothing more', async t => {
  const fx = fixture(t)
  const on = make(fx, sc, { flags: { newThing: true, multiThing: true }, engine: () => '"A사"' })
  const p = await on.m.propose({ message: S_ONE, turn: turnN(1) })
  assert.equal(p.multiCount, undefined); assert.match(p.confirmText, /새 대상을 온톨로지에 만들고 이 사실을/)
  const job = await waitJob(on.m, on.m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done'); assert.match(on.prompts[0], /short name of the thing the fact is about/)
  const off = make(fixture(t), sc, { flags: { newThing: true } })
  const q = await off.m.propose({ message: S_MULTI, turn: turnN(2) })
  assert.equal(q.multiCount, undefined); assert.equal(off.calls.some(c => c.questions.some(x => x.name === 'membrain_fact_things')), false)
  const noNew = make(fixture(t), sc, { flags: { multiThing: true } })
  await noNew.m.propose({ message: S_MULTI, turn: turnN(3) })
  assert.equal(noNew.calls.some(c => c.questions.some(x => x.name === 'membrain_fact_things')), false)
})

test('store applyFactNotes: one record, refuses a duplicate thing and more than 6; flag table lists the new flag; batch replay with surrogate names', async t => {
  const fx = fixture(t); const before = rowBytes(fx.dbPath)
  const nc = n => ({ newConcept: { label: n, body: `# ${n}\n\n본문` }, label: `${n} · 사실`, text: `${n} 사실` })
  const done = fx.store.applyFactNotes({ things: [nc('X1'), nc('X2')], provenance: { confirmationId: 'k1' } })
  assert.equal(done.createdCount, 2); assert.equal(done.changed, 6)
  assert.throws(() => fx.store.applyFactNotes({ things: Array.from({ length: 7 }, (_, i) => nc(`Y${i}`)), provenance: { confirmationId: 'k2' } }))
  const anyId = fx.store.readGraph().nodes.find(n => n.type === 'concept_handle').id
  assert.throws(() => fx.store.applyFactNotes({ things: [{ aboutConceptId: anyId, label: 'a · 사실', text: 'a' }, { aboutConceptId: anyId, label: 'b · 사실', text: 'b' }], provenance: { confirmationId: 'k3' } }))
  assert.equal((await fx.store.revertChange(done.changeId)).changeId !== undefined, true)
  assert.equal(rowBytes(fx.dbPath), before)
  assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_MULTI_THING, 'multiThing')
  const f2 = fixture(t)
  const turns = [{ id: 't1', text: S_MULTI, conversation: 'c' }]
  const result = await runBatch({ turns, store: f2.store, client: recordingClient(client(sc)), writeText: stubTextWriter(), flags: { EGDESK_MEMBRAIN_FACTS: 'on', EGDESK_MEMBRAIN_NEW_THING: 'on', EGDESK_MEMBRAIN_MULTI_THING: 'on' }, mode: 'replay', apply: 'all' })
  assert.equal(result.rows[0].multiCount, 3); assert.equal(result.rows[0].job?.status, 'done')
  const names = f2.store.readGraph().nodes.filter(n => /^대상 \d$/.test(n.label)).map(n => n.label).sort()
  assert.deepEqual(names, ['대상 1', '대상 2', '대상 3'])
})
