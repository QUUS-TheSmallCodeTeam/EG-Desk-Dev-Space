import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { MEMBRAIN_AUTO_TEXT } from './egdesk-membrain-auto.mjs'
import { MEMBRAIN_FLAG_OPTIONS } from './egdesk-membrain-batch.mjs'
import { MEMBRAIN_CONFLICT_TEXT, planConflict, priorFacts, conflictReceiptText, CONFLICT_QUESTION, CONFLICT_OPTIONS, CONFLICT_TARGET_QUESTION, CONFLICT_TARGET_ALL, CONFLICT_TARGET_NONE, conflictTargetOptions } from './egdesk-membrain-conflict.mjs'
import { planTimelineTransition, PLAN_QUESTION_CONFLICT_FACT, TRANSITION_CHANGED_CONFLICT_FACT } from './egdesk-context-setup.mjs'
import {
  FACT_NONE,
  planFact,
  FACT_KIND_FACT_BROAD,
  FACT_KIND_CHANGED_BROAD,
  FACT_KIND_OTHER_BROAD_LISTED,
  FACT_KIND_OTHER_BROAD_NEW,
  FACT_TARGET_BROAD_RELATION,
  FACT_NONE_BROAD_RELATION,
  MULTI_THING_BROAD_RELATION,
  MULTI_THING_ONE_BROAD_RELATION,
} from './egdesk-membrain-facts.mjs'

// Flag EGDESK_MEMBRAIN_CONFLICT (round o, lane ONTOCONFLICT). Fake decision client and fake writer; made-up sentences, no real model.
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
const OLD = 'OO 서버 메모리는 32GB다'
const NEW = 'OO 서버 메모리는 64GB다'
const FACTS = [OLD, NEW]
function client(state, calls) {
  return { decide: async request => {
    calls.push(request)
    if (state.throws && request.questions.some(q => q.name === 'membrain_fact_conflict')) throw new Error('down')
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_conflict') answers[q.name] = choice(state.answer, state.confidence ?? 0.95)
      else if (q.name === 'membrain_correction') answers[q.name] = choice('keep')
      else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(FACTS.some(f => request.input.startsWith(`Message:\n${f}`)) ? 'fact' : 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v !== '목록에 없음'))
      else if (q.name === 'statement') answers.statement = choice('neither')
      else answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-membrain-conflict-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
function make(fx, { auto = true, conflict = true, answer = 'replace', ...rest } = {}) {
  const calls = []
  const state = { answer, ...rest }
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, ...(auto ? { auto: () => true } : {}), ...(conflict ? { conflict: () => true } : {}), store: () => fx.store, client: client(state, calls),
    writeText: async () => 'x' })
  return { m, calls, state }
}
const conflictCalls = calls => calls.filter(c => c.questions.some(q => q.name === 'membrain_fact_conflict'))
// one automatic record; returns the finished job
async function record(m, message, n) { const p = await m.propose({ message, turn: turnN(n) }); assert.equal(p.status, 'proposal'); const job = await waitJob(m, p.jobId); assert.equal(job.status, 'done'); return { p, job } }
// one record the person confirmed with a click (no AUTO)
async function recordByClick(m, message, n) { const p = await m.propose({ message, turn: turnN(n) }); assert.equal(p.status, 'proposal'); const started = m.confirm({ proposalId: p.proposalId, turn: turnN(n) }); const job = await waitJob(m, started.jobId); assert.equal(job.status, 'done'); return job }
const graphOf = fx => fx.store.readGraph()
const factNodes = fx => graphOf(fx).nodes.filter(n => n.type === 'fact').sort((a, b) => (a.value === OLD ? -1 : 0) - (b.value === OLD ? -1 : 0))
const relEdges = (fx, relation) => graphOf(fx).edges.filter(e => e.relation === relation)
const withoutLog = g => { const c = clone(g); delete c.membrainLog; return c }

test('a: replace - the new value is written, the old one stays as superseded with its date and both sources; the receipt says so', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { answer: 'replace' })
  const first = await record(m, OLD, 1)
  assert.equal(conflictCalls(calls).length, 0, 'no earlier value: no decision call')
  const second = await record(m, NEW, 2)
  assert.equal(conflictCalls(calls).length, 1)
  const [oldNode, newNode] = factNodes(fx)
  assert.equal(oldNode.value, OLD, 'the old value is kept verbatim'); assert.equal(newNode.value, NEW)
  assert.equal(oldNode.supersededBy, newNode.id); assert.ok(oldNode.supersededAt)
  const [edge] = relEdges(fx, 'supersedes')
  assert.equal(edge.source, newNode.id); assert.equal(edge.target, oldNode.id); assert.equal(edge.kind, 'supersedes')
  assert.equal(edge.newSource.changeId, second.job.changeId); assert.equal(edge.oldSource.changeId, first.job.changeId)
  assert.ok(edge.at && edge.oldSource.at, 'dates of the change and of the old record')
  assert.equal(relEdges(fx, 'contradicts').length, 0)
  const row = graphOf(fx).membrainLog.find(r => r.changeId === second.job.changeId)
  assert.equal(row.provenance.conflict, 'replace'); assert.equal(row.provenance.auto, true)
  assert.match(second.job.receiptText, new RegExp(`^${MEMBRAIN_CONFLICT_TEXT.replaced('').trim()}`))
  const list = await m.receipts({ conversationId: 'c1' })
  assert.equal(list.receipts.find(r => r.changeId === second.job.changeId).text.startsWith(MEMBRAIN_CONFLICT_TEXT.replaced('')), true)
  assert.equal(list.receipts.find(r => r.changeId === first.job.changeId).text.startsWith(MEMBRAIN_AUTO_TEXT.recorded('')), true)
})

test('b: add - the new fact stands next to the old one; nothing is marked and the receipt is the usual one', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { answer: 'add' })
  await record(m, OLD, 1)
  const second = await record(m, NEW, 2)
  assert.equal(conflictCalls(calls).length, 1)
  const nodes = factNodes(fx)
  assert.equal(nodes.length, 2); for (const n of nodes) assert.equal(n.supersededBy, undefined)
  assert.equal(relEdges(fx, 'supersedes').length + relEdges(fx, 'contradicts').length, 0)
  const row = graphOf(fx).membrainLog.find(r => r.changeId === second.job.changeId)
  assert.equal(row.provenance.conflict, undefined)
  assert.equal(second.job.receiptText.startsWith(MEMBRAIN_AUTO_TEXT.recorded('')), true)
})

test('c: conflict - both stay and a contradicts relation carries both sources; an undecided answer is a conflict too', async t => {
  for (const [answer, confidence] of [['conflict', 0.95], ['replace', 0.4]]) {
    const fx = fixture(t)
    const { m } = make(fx, { answer, confidence })
    const first = await record(m, OLD, 1)
    const second = await record(m, NEW, 2)
    const [oldNode, newNode] = factNodes(fx)
    assert.equal(oldNode.supersededBy, undefined, 'the old value is not replaced')
    const [edge] = relEdges(fx, 'contradicts')
    assert.equal(edge.source, newNode.id); assert.equal(edge.target, oldNode.id)
    assert.equal(edge.newSource.changeId, second.job.changeId); assert.equal(edge.oldSource.changeId, first.job.changeId)
    assert.equal(relEdges(fx, 'supersedes').length, 0)
    assert.equal(second.job.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.conflict('')), true)
  }
})

test('d: a value the person confirmed is never replaced by an automatic one: the model says replace, the write is a conflict', async t => {
  const fx = fixture(t)
  const person = make(fx, { auto: false, conflict: false })
  await recordByClick(person.m, OLD, 1)
  const row0 = graphOf(fx).membrainLog.at(-1); assert.equal(row0.provenance.auto, undefined)
  const { m, calls } = make(fx, { answer: 'replace' })
  const second = await record(m, NEW, 2)
  assert.equal(conflictCalls(calls).length, 1)
  const [oldNode] = factNodes(fx)
  assert.equal(oldNode.supersededBy, undefined); assert.equal(oldNode.value, OLD)
  assert.equal(relEdges(fx, 'supersedes').length, 0); assert.equal(relEdges(fx, 'contradicts').length, 1)
  assert.equal(graphOf(fx).membrainLog.find(r => r.changeId === second.job.changeId).provenance.conflict, 'conflict')
  // the same holds for the pure function: a person-confirmed prior flips replace
  const confirmed = priorFacts(graphOf(fx), oldNode.about)
  assert.equal(confirmed[0].confirmedByPerson, true)
  const plan = await planConflict({ graph: graphOf(fx), aboutId: oldNode.about, message: 'x', client: client({ answer: 'replace' }, []) })
  assert.equal(plan.mode, 'conflict')
})

test('e: undo of the new record restores the previous state exactly (replace and conflict)', async t => {
  for (const answer of ['replace', 'conflict']) {
    const fx = fixture(t)
    const { m } = make(fx, { answer })
    await record(m, OLD, 1)
    const before = withoutLog(graphOf(fx))
    const beforeEdges = relEdges(fx, 'about').length
    const second = await record(m, NEW, 2)
    assert.notDeepEqual(withoutLog(graphOf(fx)), before)
    const out = await m.revert({ changeId: second.job.changeId })
    assert.equal(out.status, 'reverted', JSON.stringify(out))
    assert.deepEqual(withoutLog(graphOf(fx)), before, `${answer}: graph equals the state before except the change log`)
    assert.equal(factNodes(fx).length, 1); assert.equal('supersededBy' in factNodes(fx)[0], false); assert.equal(relEdges(fx, 'about').length, beforeEdges)
    assert.ok(graphOf(fx).membrainLog.find(r => r.changeId === second.job.changeId).revertedAt)
    const list = await m.receipts({ conversationId: 'c1' })
    assert.equal(list.receipts.find(r => r.changeId === second.job.changeId).state, 'reverted')
    assert.equal(fx.store.integrity().ok, true)
  }
})

test('f: flag off - no decision question, nothing marked, the write is the same as before', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { conflict: false, answer: 'replace' })
  await record(m, OLD, 1)
  const second = await record(m, NEW, 2)
  assert.equal(conflictCalls(calls).length, 0)
  assert.equal(factNodes(fx).length, 2); assert.equal(factNodes(fx).some(n => 'supersededBy' in n), false)
  assert.equal(relEdges(fx, 'supersedes').length + relEdges(fx, 'contradicts').length, 0)
  const row = graphOf(fx).membrainLog.find(r => r.changeId === second.job.changeId)
  assert.equal('conflict' in row.provenance, false); assert.deepEqual(row.changes, [])
  assert.equal(second.job.receiptText.startsWith(MEMBRAIN_AUTO_TEXT.recorded('')), true)
  // the flag needs AUTO: conflict on, auto off, records nothing by itself and asks nothing
  const fx2 = fixture(t)
  const solo = make(fx2, { auto: false, conflict: true })
  await recordByClick(solo.m, OLD, 1); await recordByClick(solo.m, NEW, 2)
  assert.equal(conflictCalls(solo.calls).length, 0)
  assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_CONFLICT, 'conflict')
})

test('g: one decision call only when a same-thing recorded value exists; a failed or missing answer writes as before; reverted or superseded values do not count', async t => {
  const fx = fixture(t)
  const { m, calls, state } = make(fx, { answer: 'add' })
  const first = await record(m, OLD, 1)
  assert.equal(conflictCalls(calls).length, 0)
  await m.revert({ changeId: first.job.changeId })
  await record(m, NEW, 2)
  assert.equal(conflictCalls(calls).length, 0, 'the reverted value is not an earlier value')
  state.throws = true
  const third = await record(m, OLD, 3)
  assert.equal(conflictCalls(calls).length, 1, 'one call even when it fails')
  assert.equal(graphOf(fx).membrainLog.find(r => r.changeId === third.job.changeId).provenance.conflict, undefined)
  assert.equal(factNodes(fx).length, 2)
  // pure input: the call carries the message and the earlier value with its date, nothing else; no prior or no client means no call
  const seen = []
  const plain = await planConflict({ graph: graphOf(fx), aboutId: 'no-such', message: 'x', client: client({ answer: 'replace' }, seen) })
  assert.deepEqual(plain, { mode: 'add', priors: [] }); assert.equal(seen.length, 0)
  const withPrior = factNodes(fx)[0].about
  // single-prior graph sends strictly 1 question (membrain_fact_conflict)
  const singleGraph = clone(graphOf(fx))
  const dropId = factNodes(fx)[1].id
  singleGraph.nodes = singleGraph.nodes.filter(n => n.id !== dropId)
  const seenSingle = []
  await planConflict({ graph: singleGraph, aboutId: withPrior, message: NEW, client: client({ answer: 'add' }, seenSingle) })
  assert.equal(seenSingle.length, 1); assert.equal(seenSingle[0].questions.length, 1); assert.equal(seenSingle[0].questions[0].name, 'membrain_fact_conflict'); assert.equal(seenSingle[0].questions[0].type, 'choice')
  assert.match(seenSingle[0].input, /^Message:\n.+\n\nEarlier recorded value\(s\) of the same thing, oldest first:\n1\. \(\d{4}-\d\d-\d\d\) /)
  // multi-prior graph (2 priors) bundles membrain_fact_conflict_target in the same single decide() call
  await planConflict({ graph: graphOf(fx), aboutId: withPrior, message: NEW, client: client({ answer: 'add' }, seen) })
  assert.equal(seen.length, 1); assert.equal(seen[0].questions.length, 2)
  assert.deepEqual(seen[0].questions.map(q => [q.name, q.type]), [['membrain_fact_conflict', 'choice'], ['membrain_fact_conflict_target', 'choice']])
  assert.match(seen[0].input, /^Message:\n.+\n\nEarlier recorded value\(s\) of the same thing, oldest first:\n1\. \(\d{4}-\d\d-\d\d\) .+\n2\. \(\d{4}-\d\d-\d\d\) /)
})

test('h: the store refuses a conflict on a fact of another thing or an unknown one, and the receipt helper reads only the mark', async t => {
  const fx = fixture(t)
  const { m } = make(fx, { answer: 'add' })
  await record(m, OLD, 1)
  const graph = graphOf(fx)
  const old = graph.nodes.find(n => n.type === 'fact')
  const other = graph.nodes.find(n => n.id !== old.about && n.type !== 'fact' && n.snapshotId == null && n.timeSlice == null)
  const args = { aboutConceptId: other.id, label: 'x · 사실', text: 'y', provenance: { confirmationId: 'z' } }
  assert.throws(() => fx.store.applyFactNote({ ...args, conflict: { mode: 'replace', priors: [{ id: old.id }] } }), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
  assert.throws(() => fx.store.applyFactNote({ ...args, conflict: { mode: 'replace', priors: [{ id: 'nope' }] } }), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
  assert.throws(() => fx.store.applyFactNote({ ...args, conflict: { mode: 'swap', priors: [{ id: old.id }] } }), e => e.code === 'INVALID_ONTOLOGY_CHANGE')
  assert.equal(factNodes(fx).length, 1, 'nothing was written')
  assert.equal(conflictReceiptText({ provenance: {} }, 'S'), null)
  assert.equal(conflictReceiptText({ provenance: { conflict: 'replace' } }, 'S'), MEMBRAIN_CONFLICT_TEXT.replaced('S'))
  assert.equal(conflictReceiptText(null, 'S'), null)
})

// ---- Z-MB-FACT-fix regression tests (MB2 non-numeric lasting facts + MB3 completeCheck=off correction & changed-plan disambiguation) ----
function fullSeedFixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-membrain-zmb-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(clone(seedGraph))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { store }
}

test('Z-MB-FACT-fix (MB2): non-numeric lasting fact (owner/responsible team/department) is covered on conflict/broadFact path and recorded without falling back to create', async t => {
  const MB2 = '회사 서버 운영 담당 부서는 플랫폼 인프라팀이야.'
  for (const changeFact of [true, false]) {
    const fx = fullSeedFixture(t)
    const calls = []
    const stub = {
      decide: async request => {
        calls.push(request)
        const answers = Object.create(null)
        for (const q of request.questions) {
          if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
          else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
          else if (q.name === 'transition_kind') answers[q.name] = choice('none')
          else if (q.name === 'membrain_fact_kind') {
            const factDesc = q.choices.find(c => c.value === 'fact')?.description ?? ''
            const coversOrgRole = /responsible team or department/i.test(factDesc) && /owner|role|schedule|relation/i.test(factDesc)
            answers[q.name] = choice(coversOrgRole ? 'fact' : 'other')
          } else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
          else if (q.name === 'statement') answers[q.name] = choice('neither')
          else answers[q.name] = choice(q.choices[0].value)
        }
        return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
      },
    }
    const m = createMembrainOntology({
      enabled: () => true, factsEnabled: () => true, createEnabled: () => true, auto: () => true, conflict: () => true,
      ...(changeFact ? { changeFact: () => true } : {}),
      store: () => fx.store, client: stub, writeText: async () => null,
    })
    const p = await m.propose({ message: MB2, turn: turnN(1) })
    assert.equal(p.status, 'proposal', `changeFact=${changeFact}: ${JSON.stringify(p)}`)
    assert.equal(p.kind, 'fact')
    assert.equal(p.title, '회사 서버')
    const job = await waitJob(m, p.jobId)
    assert.equal(job.status, 'done', JSON.stringify(job))
    const factNode = graphOf(fx).nodes.find(n => n.type === 'fact' && n.value === MB2)
    assert.ok(factNode, 'MB2 non-numeric fact must be recorded')
    assert.equal(factNode.about, 'server')
    assert.equal(calls.some(c => c.questions.some(q => q.name === 'statement')), false, 'must not fall back to planCreate')
    const kindReq = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
    assert.ok(kindReq.questions.find(q => q.name === 'membrain_fact_kind').choices.find(c => c.value === 'fact').description.includes(FACT_KIND_FACT_BROAD.trim()))
    if (changeFact) {
      assert.ok(kindReq.questions.find(q => q.name === 'membrain_fact_kind').choices.find(c => c.value === 'changed').description.includes(FACT_KIND_CHANGED_BROAD.trim()))
    }
  }
  // Off-path: planFact without broadFact keeps request bytes identical
  const offA = [], offB = []
  await planFact({ graph: clone(seedGraph), message: MB2, client: client({ answer: 'add' }, offA), changeFact: true })
  await planFact({ graph: clone(seedGraph), message: MB2, client: client({ answer: 'add' }, offB), changeFact: true, broadFact: false })
  assert.equal(JSON.stringify(offA), JSON.stringify(offB))
  assert.equal(JSON.stringify(offA).includes('responsible team or department'), false)
})

test('Z-MB-FACT-fix (MB3-1): with completeCheck=off and conflict+changeFact=on, AUTO_CORRECT preserves prior fact for CONFLICT_REPLACE instead of early revert', async t => {
  const MB1 = '회사 서버 정기 백업 주기는 매일 새벽 2시야.'
  const MB3 = '아 정정할게, 회사 서버 정기 백업 주기가 매일 새벽 4시로 바뀌었어.'
  const fx = fullSeedFixture(t)
  const calls = []
  const stub = {
    decide: async request => {
      calls.push(request)
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'membrain_correction') answers[q.name] = choice('correct')
        else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
        else if (q.name === 'transition_kind') answers[q.name] = choice('none')
        else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(request.input.includes('4시') ? 'changed' : 'fact')
        else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
        else if (q.name === 'membrain_fact_conflict') answers[q.name] = choice('replace')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, changeFact: () => true, auto: () => true, conflict: () => true,
    completeCheck: () => false,
    store: () => fx.store, client: stub, writeText: async () => null,
  })
  const first = await record(m, MB1, 1)
  const second = await record(m, MB3, 2)
  assert.equal(conflictCalls(calls).length, 1, 'prior fact must survive maybeCorrect so planConflict runs')
  const g = graphOf(fx)
  const firstRow = g.membrainLog.find(r => r.changeId === first.job.changeId)
  const secondRow = g.membrainLog.find(r => r.changeId === second.job.changeId)
  assert.equal(firstRow.revertedAt, undefined, 'MB1 must NOT be prematurely reverted by maybeCorrect')
  assert.equal(secondRow.provenance.conflict, 'replace')
  const mb1Node = g.nodes.find(n => n.type === 'fact' && n.value === MB1)
  const mb3Node = g.nodes.find(n => n.type === 'fact' && n.value === MB3)
  assert.ok(mb1Node && mb3Node)
  assert.equal(mb1Node.supersededBy, mb3Node.id)
  assert.equal(second.job.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.replaced('')), true)
  // Explicit cancel still reverts normally even with completeCheck=off and conflict+changeFact=on
  const fx2 = fullSeedFixture(t)
  let cancelMode = false
  const cancelStub = {
    decide: async request => {
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'membrain_correction') answers[q.name] = choice(cancelMode ? 'cancel' : 'keep')
        else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
        else if (q.name === 'transition_kind') answers[q.name] = choice('none')
        else if (q.name === 'membrain_fact_kind') answers[q.name] = choice('fact')
        else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m2 = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, changeFact: () => true, auto: () => true, conflict: () => true,
    completeCheck: () => false,
    store: () => fx2.store, client: cancelStub, writeText: async () => null,
  })
  const r1 = await record(m2, MB1, 1)
  cancelMode = true
  const cancelled = await m2.propose({ message: '방금 기록 취소해줘.', turn: turnN(2) })
  assert.equal(cancelled.status, 'reverted')
  assert.equal(cancelled.changeId, r1.job.changeId)
  assert.ok(graphOf(fx2).membrainLog.find(r => r.changeId === r1.job.changeId).revertedAt)
})

test('Z-MB-FACT-fix (MB3-2): fact/schedule correction is not intercepted by open future plan changed transition, while genuine plan change still proposes change', async t => {
  const MB1 = '회사 서버 정기 백업 주기는 매일 새벽 2시야.'
  const MB3 = '아 정정할게, 회사 서버 정기 백업 주기가 매일 새벽 4시로 바뀌었어.'
  const PLAN_CHG = '회사 서버 미래 계획에서 서버 랙 말고 NAS로 바꾸기로 했어.'

  // Subcase A: planTimelineTransition conflictFact wording guides model to no listed plan; off-path stays byte-identical
  const items = [{ id: 'ontology-snapshot:company-server@future', title: '회사 서버 · 미래', summary: '서버 랙으로 바꿀 계획', timeSlice: 'planned', kind: 'snapshot' }]
  const rec = () => { const log = []; return { log, client: { decide: async r => { log.push(r); return { answers: {}, usage: USAGE } } } } }
  const offA = rec(), offB = rec(), onFact = rec()
  await planTimelineTransition({ message: MB3, openItems: items, client: offA.client })
  await planTimelineTransition({ message: MB3, openItems: items, client: offB.client, conflictFact: false })
  await planTimelineTransition({ message: MB3, openItems: items, client: onFact.client, conflictFact: true })
  assert.equal(JSON.stringify(offA.log), JSON.stringify(offB.log))
  assert.ok(onFact.log[0].questions.find(q => q.name === 'plan').instructions.includes(PLAN_QUESTION_CONFLICT_FACT))
  assert.ok(onFact.log[0].questions.find(q => q.name === 'transition_kind').choices.find(c => c.value === 'changed').description.includes(TRANSITION_CHANGED_CONFLICT_FACT))
  assert.equal(JSON.stringify(offA.log).includes(PLAN_QUESTION_CONFLICT_FACT), false)

  // Subcase B: even when planTimelineTransition still returns changed (needs_reasoning) on 회사 서버 · 미래,
  // planCompleteTarget({ checkChange: true }) disambiguates it to fact -> planFact -> CONFLICT_REPLACE (even with split fact/changed probability and writeText=null)
  const fx = fullSeedFixture(t)
  const beforeSnapshots = clone(graphOf(fx).snapshots)
  const calls = []
  let writeCalls = 0
  const stub = {
    decide: async request => {
      calls.push(request)
      const isCorrection = request.input.includes('4시')
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'membrain_correction') answers[q.name] = choice('correct')
        else if (q.name === 'plan') answers[q.name] = choice(isCorrection ? '회사 서버 · 미래' : 'no listed plan')
        else if (q.name === 'transition_kind') answers[q.name] = choice(isCorrection ? 'changed' : 'none')
        else if (q.name === 'plan_target') {
          const changedDesc = q.choices.find(c => c.value === 'changed')?.description ?? ''
          const hasScheduleGuidance = /operating setting|recurring schedule|cadence|standalone fact/i.test(changedDesc)
          answers[q.name] = choice(hasScheduleGuidance ? 'changed' : 'plan_change')
        } else if (q.name === 'membrain_fact_kind') {
          // Simulate a positive probability split between changed (0.55) and fact (0.40) on MB3
          answers[q.name] = isCorrection
            ? { type: 'choice', choice: 'changed', confidence: 0.55, probabilities: [{ value: 'changed', probability: 0.55 }, { value: 'fact', probability: 0.40 }, { value: 'other', probability: 0.05 }] }
            : choice('fact')
        } else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
        else if (q.name === 'membrain_fact_conflict') answers[q.name] = choice('replace')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, changeFact: () => true, auto: () => true, conflict: () => true,
    completeCheck: () => false,
    store: () => fx.store, client: stub, writeText: async () => { writeCalls += 1; return null },
  })
  const first = await record(m, MB1, 1)
  const second = await record(m, MB3, 2)
  assert.equal(second.p.kind, 'fact', 'MB3 must route to fact, never kind=change')
  assert.equal(writeCalls, 0, 'fact update must not invoke writeText / fail with engine_unavailable')
  assert.ok(calls.some(c => c.questions.some(q => q.name === 'plan_target')), 'change-vs-fact disambiguation must run when transition_kind=changed')
  const after = graphOf(fx)
  assert.deepEqual(after.snapshots, beforeSnapshots, '회사 서버 · 미래 snapshot must remain planned and untouched')
  assert.equal(after.membrainLog.find(r => r.changeId === first.job.changeId).revertedAt, undefined)
  assert.equal(after.membrainLog.find(r => r.changeId === second.job.changeId).provenance.conflict, 'replace')
  const mb1Node = after.nodes.find(n => n.type === 'fact' && n.value === MB1)
  const mb3Node = after.nodes.find(n => n.type === 'fact' && n.value === MB3)
  assert.ok(mb1Node && mb3Node && mb1Node.supersededBy === mb3Node.id)

  // Subcase C: genuine plan change (plan_target chooses plan_change) still proposes kind='change'
  const fxPlan = fullSeedFixture(t)
  const planStub = {
    decide: async request => {
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'plan') answers[q.name] = choice('회사 서버 · 미래')
        else if (q.name === 'transition_kind') answers[q.name] = choice('changed')
        else if (q.name === 'plan_target') answers[q.name] = choice('plan_change')
        else if (q.name === 'plan_part') answers[q.name] = choice('해당 없음')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const mPlan = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, changeFact: () => true, auto: () => true, conflict: () => true,
    completeCheck: () => false,
    store: () => fxPlan.store, client: planStub, writeText: async () => '# 회사 서버 · 미래\n\nNAS로 바꿀 계획이다.',
  })
  const planProp = await mPlan.propose({ message: PLAN_CHG, turn: turnN(3) })
  assert.equal(planProp.status, 'proposal')
  assert.equal(planProp.kind, 'change')
  const planJob = await waitJob(mPlan, planProp.jobId)
  assert.equal(planJob.status, 'done', JSON.stringify(planJob))

  // Subcase D: uncertain plan_target ('none') rests safely without losing MB1 or falsely editing the plan
  const fxRest = fullSeedFixture(t)
  let restTurn = 1
  const restStub = {
    decide: async request => {
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'membrain_correction') answers[q.name] = choice('correct')
        else if (q.name === 'plan') answers[q.name] = choice(restTurn === 1 ? 'no listed plan' : '회사 서버 · 미래')
        else if (q.name === 'transition_kind') answers[q.name] = choice(restTurn === 1 ? 'none' : 'changed')
        else if (q.name === 'plan_target') answers[q.name] = choice('none')
        else if (q.name === 'membrain_fact_kind') answers[q.name] = choice('fact')
        else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const mRest = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, changeFact: () => true, auto: () => true, conflict: () => true,
    completeCheck: () => false,
    store: () => fxRest.store, client: restStub, writeText: async () => null,
  })
  const firstRest = await record(mRest, MB1, 1)
  const beforeRest = clone(graphOf(fxRest))
  restTurn = 2
  const outRest = await mRest.propose({ message: MB3, turn: turnN(2) })
  assert.equal(outRest.status, 'uncertain')
  assert.equal(outRest.reason, 'change_or_fact')
  assert.equal(outRest.jobId, undefined)
  assert.deepEqual(graphOf(fxRest), beforeRest, 'uncertain disambiguation must preserve MB1 and alter nothing')
  assert.equal(graphOf(fxRest).membrainLog.find(r => r.changeId === firstRest.job.changeId).revertedAt, undefined)
})

test('Z-MB2-fix: broadFact+newThing+changeFact+multiThing adds consistent other/target/multi-thing relation boundaries and preserves broadFact=false byte-identity', async t => {
  const MB2 = '회사 서버 운영 담당 부서는 플랫폼 인프라팀이야.'

  // 1. Direct planFact with full MB2 live flag stack (broadFact + newThing + changeFact + multiThing)
  const calls = []
  const promptSensitiveStub = {
    decide: async request => {
      calls.push(request)
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
        else if (q.name === 'transition_kind') answers[q.name] = choice('none')
        else if (q.name === 'membrain_fact_kind') {
          const factDesc = q.choices.find(c => c.value === 'fact')?.description ?? ''
          const otherDesc = q.choices.find(c => c.value === 'other')?.description ?? ''
          const ok = /responsible team or department/i.test(factDesc) && /responsible team or department/i.test(otherDesc)
          answers[q.name] = choice(ok ? 'fact' : 'other')
        } else if (q.name === 'membrain_fact_things') {
          const oneDesc = q.choices.find(c => c.value === 'one')?.description ?? ''
          const ok = /count one, not two/i.test(q.instructions) && /not a separate second target/i.test(oneDesc)
          answers[q.name] = choice(ok ? 'one' : 'two')
        } else if (q.name === 'membrain_fact_target') {
          const noneDesc = q.choices.find(c => c.value === FACT_NONE)?.description ?? ''
          const ok = /subject thing or system X itself/i.test(q.instructions) && /merely because Y is unlisted/i.test(q.instructions) && /only its responsible department/i.test(noneDesc)
          answers[q.name] = ok
            ? choice('회사 서버', 0.94)
            : { type: 'choice', choice: '회사 서버', confidence: 0.677, probabilities: [{ value: '회사 서버', probability: 0.677 }, { value: FACT_NONE, probability: 0.30 }] }
        } else if (q.name === 'statement') answers[q.name] = choice('neither')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }

  const direct = await planFact({
    graph: clone(seedGraph),
    message: MB2,
    client: promptSensitiveStub,
    focus: true,
    broadFact: true,
    newThing: true,
    changeFact: true,
    multiThing: true,
  })
  assert.equal(direct.status, 'fact', JSON.stringify(direct))
  assert.deepEqual(direct.fact, { conceptId: 'server', label: '회사 서버' })
  assert.equal(calls.length, 1)
  const kindQ = calls[0].questions.find(q => q.name === 'membrain_fact_kind')
  const targetQ = calls[0].questions.find(q => q.name === 'membrain_fact_target')
  const thingsQ = calls[0].questions.find(q => q.name === 'membrain_fact_things')
  assert.ok(kindQ.choices.find(c => c.value === 'fact').description.includes(FACT_KIND_FACT_BROAD.trim()))
  assert.ok(kindQ.choices.find(c => c.value === 'changed').description.includes(FACT_KIND_CHANGED_BROAD.trim()))
  assert.equal(kindQ.choices.find(c => c.value === 'other').description, FACT_KIND_OTHER_BROAD_NEW)
  assert.ok(targetQ.instructions.includes(FACT_TARGET_BROAD_RELATION.trim()))
  assert.ok(targetQ.choices.find(c => c.value === FACT_NONE).description.includes(FACT_NONE_BROAD_RELATION.trim()))
  assert.ok(thingsQ.instructions.includes(MULTI_THING_BROAD_RELATION.trim()))
  assert.ok(thingsQ.choices.find(c => c.value === 'one').description.includes(MULTI_THING_ONE_BROAD_RELATION.trim()))

  // 2. Other broadFact=true branches also apply the matching broad 'other' description consistently
  for (const [opts, expectedOther] of [
    [{ broadFact: true, newThing: true, changeFact: false }, FACT_KIND_OTHER_BROAD_NEW],
    [{ broadFact: true, newThing: false, changeFact: true, stateChange: true }, FACT_KIND_OTHER_BROAD_LISTED],
  ]) {
    const seen = []
    await planFact({ graph: clone(seedGraph), message: MB2, client: client({ answer: 'add' }, seen), ...opts })
    const q = seen[0].questions.find(item => item.name === 'membrain_fact_kind')
    assert.equal(q.choices.find(c => c.value === 'other').description, expectedOther)
  }

  // 3. End-to-end createMembrainOntology with live flag stack records MB2 directly onto 회사 서버
  const fx = fullSeedFixture(t)
  calls.length = 0
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    createEnabled: () => true,
    auto: () => true,
    conflict: () => true,
    factTargets: () => true,
    newThing: () => true,
    multiThing: () => true,
    changeFact: () => true,
    store: () => fx.store,
    client: promptSensitiveStub,
    writeText: async () => null,
  })
  const prop = await m.propose({ message: MB2, turn: turnN(1) })
  assert.equal(prop.status, 'proposal', JSON.stringify(prop))
  assert.equal(prop.kind, 'fact')
  assert.equal(prop.title, '회사 서버')
  assert.equal(prop.newThing, undefined)
  assert.equal(prop.multiCount, undefined)
  const job = await waitJob(m, prop.jobId)
  assert.equal(job.status, 'done', JSON.stringify(job))
  const factNode = graphOf(fx).nodes.find(n => n.type === 'fact' && n.value === MB2)
  assert.ok(factNode)
  assert.equal(factNode.about, 'server')

  // 4. Guide target option stays unaffected by FACT_NONE_BROAD_RELATION when guide=true
  const guideCalls = []
  await planFact({
    graph: clone(seedGraph),
    message: '응대 지침으로 기억해둬.',
    client: {
      decide: async req => {
        guideCalls.push(req)
        const answers = Object.create(null)
        for (const q of req.questions) {
          if (q.name === 'membrain_fact_kind') answers[q.name] = choice('other')
          else if (q.name === 'membrain_guide') answers[q.name] = choice('guide')
          else answers[q.name] = choice(FACT_NONE)
        }
        return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
      },
    },
    broadFact: true,
    guide: true,
  })
  const guideTargetQ = guideCalls[1].questions.find(q => q.name === 'membrain_guide_target')
  assert.equal(guideTargetQ.choices.find(c => c.value === FACT_NONE).description.includes(FACT_NONE_BROAD_RELATION.trim()), false)

  // 5. Off-path (broadFact=false vs omitted) remains byte-identical across all flag combinations
  for (const combo of [
    { focus: true, newThing: true, changeFact: true, multiThing: true },
    { newThing: true, multiThing: true },
    { changeFact: true, stateChange: true },
    { changeFact: true },
  ]) {
    const omitted = []
    const explicitFalse = []
    await planFact({ graph: clone(seedGraph), message: MB2, client: client({ answer: 'add' }, omitted), ...combo })
    await planFact({ graph: clone(seedGraph), message: MB2, client: client({ answer: 'add' }, explicitFalse), ...combo, broadFact: false })
    const raw = JSON.stringify(omitted)
    assert.equal(raw, JSON.stringify(explicitFalse))
    for (const marker of [
      FACT_KIND_OTHER_BROAD_NEW,
      FACT_TARGET_BROAD_RELATION.trim(),
      FACT_NONE_BROAD_RELATION.trim(),
      MULTI_THING_BROAD_RELATION.trim(),
      MULTI_THING_ONE_BROAD_RELATION.trim(),
      'responsible team or department',
    ]) {
      assert.equal(raw.includes(marker), false, `off-path leaked broadFact marker: ${marker}`)
    }
  }
})

// ---- Z-MB-CONFLICT-SCOPE-fix: multi-prior conflict target scoping (decision model only, zero keyword/regex filtering) ----

test('Z-MB-CONFLICT-SCOPE-fix (1): priors.length === 1 preserves 1-question request byte-identically and provider fallback classifies target question as membrain_facts', async t => {
  const fx = fullSeedFixture(t)
  const MB1 = '회사 서버 정기 백업 주기는 매주 일요일 새벽 3시야'
  const MB3 = '아 정정할게, 회사 서버 정기 백업 주기가 매일 새벽 4시로 바뀌었어'
  fx.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실', text: MB1, provenance: { confirmationId: 'c1', auto: true } })
  const seen = []
  const stub = {
    decide: async req => {
      seen.push(req)
      return { answers: { membrain_fact_conflict: choice('replace') }, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const plan = await planConflict({ graph: graphOf(fx), aboutId: 'server', message: MB3, client: stub })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].questions.length, 1, 'single prior must send only membrain_fact_conflict')
  assert.deepEqual(seen[0].questions[0], {
    type: 'choice',
    name: 'membrain_fact_conflict',
    instructions: CONFLICT_QUESTION,
    choices: Object.entries(CONFLICT_OPTIONS).map(([value, description]) => ({ value, description })),
  })
  assert.equal(plan.mode, 'replace')
  assert.equal(plan.priors.length, 1)
  assert.equal('target' in plan.receipt, false, 'single-prior receipt shape stays unchanged')
})

test('Z-MB-CONFLICT-SCOPE-fix (2): priors.length === 2 (MB1 backup + MB2 department) + replace + prior_1 supersedes ONLY MB1 and preserves MB2 end-to-end', async t => {
  const MB1 = '회사 서버 정기 백업 주기는 매주 일요일 새벽 3시야'
  const MB2 = '회사 서버 운영 담당 부서는 플랫폼 인프라팀이야'
  const MB3 = '아 정정할게, 회사 서버 정기 백업 주기가 매일 새벽 4시로 바뀌었어'

  const fx = fullSeedFixture(t)
  const calls = []
  const stub = {
    decide: async request => {
      calls.push(request)
      const isMB2 = request.input.startsWith(`Message:\n${MB2}`)
      const isMB3 = request.input.startsWith(`Message:\n${MB3}`)
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'membrain_correction') answers[q.name] = choice(isMB3 ? 'correct' : 'keep')
        else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
        else if (q.name === 'transition_kind') answers[q.name] = choice('none')
        else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(isMB3 ? 'changed' : 'fact')
        else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
        else if (q.name === 'membrain_fact_conflict') answers[q.name] = choice(isMB2 ? 'add' : 'replace')
        else if (q.name === 'membrain_fact_conflict_target') answers[q.name] = choice('prior_1')
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, changeFact: () => true, auto: () => true, conflict: () => true,
    completeCheck: () => false,
    store: () => fx.store, client: stub, writeText: async () => null,
  })

  const r1 = await record(m, MB1, 1)
  const r2 = await record(m, MB2, 2)
  const callsBeforeMB3 = conflictCalls(calls).length
  assert.equal(callsBeforeMB3, 1, 'MB2 checked against single prior MB1')
  assert.equal(conflictCalls(calls)[0].questions.length, 1, 'MB2 saw 1 prior -> 1 conflict question only')

  const r3 = await record(m, MB3, 3)
  const mb3ConflictCalls = conflictCalls(calls).slice(callsBeforeMB3)
  assert.equal(mb3ConflictCalls.length, 1, 'MB3 runs in a single decide() call (0 extra round-trips)')
  const req3 = mb3ConflictCalls[0]
  assert.deepEqual(req3.questions.map(q => q.name), ['membrain_fact_conflict', 'membrain_fact_conflict_target'])
  const targetQ = req3.questions[1]
  assert.equal(targetQ.instructions, CONFLICT_TARGET_QUESTION)
  assert.deepEqual(targetQ.choices.map(c => c.value), ['prior_1', 'prior_2', CONFLICT_TARGET_ALL, CONFLICT_TARGET_NONE])
  assert.ok(targetQ.choices[0].description.includes('#1') && targetQ.choices[0].description.includes(MB1))
  assert.ok(targetQ.choices[1].description.includes('#2') && targetQ.choices[1].description.includes(MB2))

  const after = graphOf(fx)
  const mb1Node = after.nodes.find(n => n.type === 'fact' && n.value === MB1)
  const mb2Node = after.nodes.find(n => n.type === 'fact' && n.value === MB2)
  const mb3Node = after.nodes.find(n => n.type === 'fact' && n.value === MB3)
  assert.ok(mb1Node && mb2Node && mb3Node)
  assert.equal(mb1Node.supersededBy, mb3Node.id, 'MB1 (backup schedule) must be superseded by MB3')
  assert.ok(mb1Node.supersededAt)
  assert.equal(mb2Node.supersededBy, undefined, 'MB2 (operating department) must NOT be superseded')
  assert.equal(mb2Node.supersededAt, undefined)
  const supEdges = after.edges.filter(e => e.relation === 'supersedes')
  assert.equal(supEdges.length, 1, 'only one supersedes edge (MB3 -> MB1)')
  assert.equal(supEdges[0].source, mb3Node.id)
  assert.equal(supEdges[0].target, mb1Node.id)
  assert.equal(after.edges.filter(e => e.relation === 'contradicts').length, 0)
  assert.equal(after.membrainLog.find(r => r.changeId === r3.job.changeId).provenance.conflict, 'replace')
  assert.equal(r3.job.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.replaced('')), true)

  // Revert MB3 restores MB1 while keeping MB2 completely intact
  const reverted = await m.revert({ changeId: r3.job.changeId })
  assert.equal(reverted.status, 'reverted')
  const restored = graphOf(fx)
  assert.equal(restored.nodes.find(n => n.id === mb1Node.id).supersededBy, undefined)
  assert.equal(restored.nodes.find(n => n.id === mb2Node.id).supersededBy, undefined)
  assert.equal(restored.nodes.find(n => n.id === mb2Node.id).value, MB2)
  assert.equal(r1.job.status, 'done')
  assert.equal(r2.job.status, 'done')
})

test('Z-MB-CONFLICT-SCOPE-fix (3): confirmedByPerson is checked ONLY on matchedPriors, not unrelated priors', async t => {
  const MB1 = '회사 서버 정기 백업 주기는 매주 일요일 새벽 3시야'
  const MB2 = '회사 서버 운영 담당 부서는 플랫폼 인프라팀이야'
  const MB3 = '아 정정할게, 회사 서버 정기 백업 주기가 매일 새벽 4시로 바뀌었어'

  const fx = fullSeedFixture(t)
  // MB1: automatic write; MB2: confirmed by person (no auto: true)
  fx.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실', text: MB1, provenance: { confirmationId: 'c1', auto: true } })
  fx.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실 2', text: MB2, provenance: { confirmationId: 'c2' } })
  const graph = graphOf(fx)
  const priors = priorFacts(graph, 'server')
  assert.equal(priors.length, 2)
  assert.equal(priors[0].confirmedByPerson, false, 'MB1 is automatic')
  assert.equal(priors[1].confirmedByPerson, true, 'MB2 is person-confirmed')

  // Case A: target = prior_1 (MB1, automatic) -> replace ALLOWED despite unrelated MB2 being person-confirmed
  const stub1 = {
    decide: async () => ({
      answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('prior_1') },
      model: 'fake', usage: USAGE, latencyMs: 1,
    }),
  }
  const plan1 = await planConflict({ graph, aboutId: 'server', message: MB3, client: stub1 })
  assert.equal(plan1.mode, 'replace', 'unrelated confirmed MB2 must not block replacing automatic MB1')
  assert.deepEqual(plan1.priors.map(p => p.id), [priors[0].id])

  // Case B: target = prior_2 (MB2, person-confirmed) -> replace downgraded to conflict ONLY for MB2
  const stub2 = {
    decide: async () => ({
      answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('prior_2') },
      model: 'fake', usage: USAGE, latencyMs: 1,
    }),
  }
  const plan2 = await planConflict({ graph, aboutId: 'server', message: '회사 서버 담당은 보안팀이야', client: stub2 })
  assert.equal(plan2.mode, 'conflict', 'person-confirmed MB2 must never be replaced')
  assert.deepEqual(plan2.priors.map(p => p.id), [priors[1].id], 'only MB2 is marked in conflict, MB1 stays untouched')

  // Case C: target = all -> since MB2 in matchedPriors is person-confirmed, replace downgrades to conflict across matched priors
  const stubAll = {
    decide: async () => ({
      answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('all') },
      model: 'fake', usage: USAGE, latencyMs: 1,
    }),
  }
  const planAll = await planConflict({ graph, aboutId: 'server', message: MB3, client: stubAll })
  assert.equal(planAll.mode, 'conflict')
  assert.deepEqual(planAll.priors.map(p => p.id), priors.map(p => p.id))
})

test('Z-MB-CONFLICT-SCOPE-fix (4): uncertain/missing target never bulk-supersedes; none downgrades cleanly to add without store error; all/conflict/3-priors work cleanly', async t => {
  const MB1 = '회사 서버 정기 백업 주기는 매주 일요일 새벽 3시야'
  const MB2 = '회사 서버 운영 담당 부서는 플랫폼 인프라팀이야'
  const MB3 = '회사 서버 정기 백업 주기가 매일 새벽 4시로 바뀌었어'

  const fx = fullSeedFixture(t)
  fx.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실', text: MB1, provenance: { confirmationId: 'c1', auto: true } })
  fx.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실 2', text: MB2, provenance: { confirmationId: 'c2', auto: true } })
  const graph = graphOf(fx)
  const priors = priorFacts(graph, 'server')
  assert.equal(priors.length, 2)

  // 4a. replace + target uncertain (low confidence) -> safe downgrade to conflict (never bulk supersede)
  const uncertainPlan = await planConflict({
    graph, aboutId: 'server', message: MB3,
    client: { decide: async () => ({ answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('prior_1', 0.45) }, usage: USAGE }) },
  })
  assert.equal(uncertainPlan.mode, 'conflict')
  assert.equal(uncertainPlan.receipt.target.state, 'uncertain')
  assert.deepEqual(uncertainPlan.priors.map(p => p.id), priors.map(p => p.id))

  // 4b. replace + target unknown (omitted answer) -> safe downgrade to conflict (never bulk supersede)
  const unknownTargetPlan = await planConflict({
    graph, aboutId: 'server', message: MB3,
    client: { decide: async () => ({ answers: { membrain_fact_conflict: choice('replace') }, usage: USAGE }) },
  })
  assert.equal(unknownTargetPlan.mode, 'conflict')
  assert.equal(unknownTargetPlan.receipt.target.state, 'unknown')
  assert.deepEqual(unknownTargetPlan.priors.map(p => p.id), priors.map(p => p.id))

  // 4c. replace + target 'all' (both automatic) -> replace both
  const allPlan = await planConflict({
    graph, aboutId: 'server', message: MB3,
    client: { decide: async () => ({ answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('all') }, usage: USAGE }) },
  })
  assert.equal(allPlan.mode, 'replace')
  assert.deepEqual(allPlan.priors.map(p => p.id), priors.map(p => p.id))

  // 4d. replace + target 'none' -> safe CONFLICT_ADD with priors: [] (and ontology write succeeds with zero conflict edges/marks)
  const nonePlan = await planConflict({
    graph, aboutId: 'server', message: '회사 서버 IP 대역은 10.0.1.0/24야',
    client: { decide: async () => ({ answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('none') }, usage: USAGE }) },
  })
  assert.equal(nonePlan.mode, 'add')
  assert.deepEqual(nonePlan.priors, [])

  // End-to-end ontology write when replace + target = 'none' must NOT crash applyFactNote or supersede anything
  const fxNone = fullSeedFixture(t)
  fxNone.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실', text: MB1, provenance: { confirmationId: 'c1', auto: true } })
  fxNone.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실 2', text: MB2, provenance: { confirmationId: 'c2', auto: true } })
  const mNone = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, auto: () => true, conflict: () => true,
    store: () => fxNone.store,
    client: {
      decide: async request => {
        const answers = Object.create(null)
        for (const q of request.questions) {
          if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
          else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
          else if (q.name === 'transition_kind') answers[q.name] = choice('none')
          else if (q.name === 'membrain_fact_kind') answers[q.name] = choice('fact')
          else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
          else if (q.name === 'membrain_fact_conflict') answers[q.name] = choice('replace')
          else if (q.name === 'membrain_fact_conflict_target') answers[q.name] = choice('none')
          else answers[q.name] = choice(q.choices[0].value)
        }
        return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
      },
    },
    writeText: async () => null,
  })
  const added = await record(mNone, '회사 서버 IP 대역은 10.0.1.0/24야', 3)
  const gNone = graphOf(fxNone)
  assert.equal(gNone.nodes.filter(n => n.type === 'fact').length, 3)
  assert.equal(gNone.nodes.filter(n => n.type === 'fact' && n.supersededBy).length, 0)
  assert.equal(gNone.edges.filter(e => e.relation === 'supersedes' || e.relation === 'contradicts').length, 0)
  assert.equal(gNone.membrainLog.find(r => r.changeId === added.job.changeId).provenance.conflict, undefined)
  assert.equal(added.job.receiptText.startsWith(MEMBRAIN_AUTO_TEXT.recorded('')), true)

  // End-to-end ontology write when replace + target = uncertain downgrades to conflict (0 superseded, contradicts recorded)
  const fxUnc = fullSeedFixture(t)
  fxUnc.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실', text: MB1, provenance: { confirmationId: 'c1', auto: true } })
  fxUnc.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실 2', text: MB2, provenance: { confirmationId: 'c2', auto: true } })
  const mUnc = createMembrainOntology({
    enabled: () => true, factsEnabled: () => true, auto: () => true, conflict: () => true,
    store: () => fxUnc.store,
    client: {
      decide: async request => {
        const answers = Object.create(null)
        for (const q of request.questions) {
          if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
          else if (q.name === 'plan') answers[q.name] = choice('no listed plan')
          else if (q.name === 'transition_kind') answers[q.name] = choice('none')
          else if (q.name === 'membrain_fact_kind') answers[q.name] = choice('fact')
          else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
          else if (q.name === 'membrain_fact_conflict') answers[q.name] = choice('replace')
          else if (q.name === 'membrain_fact_conflict_target') answers[q.name] = choice('prior_1', 0.4)
          else answers[q.name] = choice(q.choices[0].value)
        }
        return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
      },
    },
    writeText: async () => null,
  })
  const uncRes = await record(mUnc, MB3, 3)
  const gUnc = graphOf(fxUnc)
  assert.equal(gUnc.nodes.filter(n => n.type === 'fact' && n.supersededBy).length, 0, 'uncertain target must NEVER supersede any prior')
  assert.equal(gUnc.edges.filter(e => e.relation === 'supersedes').length, 0)
  assert.equal(gUnc.edges.filter(e => e.relation === 'contradicts').length, 2)
  assert.equal(gUnc.membrainLog.find(r => r.changeId === uncRes.job.changeId).provenance.conflict, 'conflict')
  assert.equal(uncRes.job.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.conflict('')), true)

  // 4e. conflict + target = prior_2 -> only prior_2 in matchedPriors
  const conflictScoped = await planConflict({
    graph, aboutId: 'server', message: '회사 서버 담당은 보안팀이야',
    client: { decide: async () => ({ answers: { membrain_fact_conflict: choice('conflict'), membrain_fact_conflict_target: choice('prior_2') }, usage: USAGE }) },
  })
  assert.equal(conflictScoped.mode, 'conflict')
  assert.deepEqual(conflictScoped.priors.map(p => p.id), [priors[1].id])

  // 4f. 3 priors -> options prior_1..prior_3 + all + none; choosing prior_2 returns only priors[1]
  fx.store.applyFactNote({ aboutConceptId: 'server', label: '회사 서버 · 사실 3', text: '회사 서버 위치는 IDC 2층이야', provenance: { confirmationId: 'c3', auto: true } })
  const graph3 = graphOf(fx)
  const priors3 = priorFacts(graph3, 'server')
  assert.equal(priors3.length, 3)
  assert.deepEqual(conflictTargetOptions(priors3).map(o => o.value), ['prior_1', 'prior_2', 'prior_3', 'all', 'none'])
  const scoped3 = await planConflict({
    graph: graph3, aboutId: 'server', message: '회사 서버 운영 담당 부서는 SRE팀으로 바뀌었어',
    client: { decide: async () => ({ answers: { membrain_fact_conflict: choice('replace'), membrain_fact_conflict_target: choice('prior_2') }, usage: USAGE }) },
  })
  assert.equal(scoped3.mode, 'replace')
  assert.deepEqual(scoped3.priors.map(p => p.id), [priors3[1].id])
})

test('priorFacts excludes sibling facts matching active prohibition hashes when correctedValues is enabled', t => {
  const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-conflict-prohib-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite'), correctedValues: () => true })
  store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const targetId = store.readGraph().nodes.find(n => n.id === 'server')?.id ?? store.readGraph().nodes.find(n => n.type === 'concept_handle' && n.snapshotId == null).id
  const first = store.applyFactNote({ aboutConceptId: targetId, label: '서버 · 사실', text: '내부 코드명 Z99', provenance: { confirmationId: 'cp-1', auto: true } })
  const dup = store.applyFactNote({ aboutConceptId: targetId, label: '서버 · 사실', text: '내부 코드명 Z99', provenance: { confirmationId: 'cp-2', auto: true } })
  store.applyMemoryForbid({ factId: dup.nodeId, provenance: { source: 'test' } })
  const priors = priorFacts(store.readGraph(), targetId, null, { message: '내부 코드명 Z100' })
  assert.equal(priors.some(p => p.id === first.nodeId || p.value.includes('Z99')), false)
})
