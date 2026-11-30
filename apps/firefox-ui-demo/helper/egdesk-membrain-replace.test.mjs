import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { MEMBRAIN_CREATE_TEXT, MEMBRAIN_REPLACE_TEXT, REPLACE_NONE, createPrompt, createWrite, createConfirmText } from './egdesk-membrain-create.mjs'
import { judgmentKindOf } from './egdesk-decision-provider-fallback.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'

// Round l 6th pass (L141, flag EGDESK_MEMBRAIN_REPLACE): a new present leaves out the part the message says was swapped; fake decision client, fake engine.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function systemOnlyGraph() {
  const g = JSON.parse(JSON.stringify(seedGraph))
  g.nodes = g.nodes.filter(n => n.snapshotId == null && isOntologySelfDescription(n))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const unsure = value => ({ type: 'choice', choice: value, confidence: 0.4, probabilities: [{ value, probability: 0.4 }, { value: '__other', probability: 0.35 }] })
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
const E1 = '우리 회사 서버는 지금 맥북 한 대에 윈도우 가상머신으로 돌려.'
const MOVE = '회사 서버 NAS로 옮기는 거 끝났어.'
const ADD = '사무실 서버 말인데, 메모리 늘렸어.'
// script: message → { statement, subject, dropped: part label | REPLACE_NONE | 'unsure' | 'throw' }
function decisionClient(script, { calls = [] } = {}) {
  return { calls, decide: async request => {
    calls.push(request)
    const said = request.input.replace(/^Message:\n/, '').split('\n')[0]
    const plan = script[said] ?? { statement: 'neither' }
    const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices?.map(c => c.value) ?? []
      if (q.name === 'statement') answers.statement = choice(plan.statement)
      else if (q.name === 'subject') answers.subject = choice(plan.subject)
      else if (q.name === 'membrain_create_dropped') {
        if (plan.dropped === 'throw') throw new Error('unreachable')
        answers.membrain_create_dropped = plan.dropped === 'unsure' ? unsure(values[1]) : choice(plan.dropped ?? REPLACE_NONE)
      } else if (q.name === 'plan') answers.plan = choice(values.find(v => v === 'no listed plan') ?? values[0])
      else answers[q.name] = choice(values[0])
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const draft = (subject, components, body = '# x\n\n본문입니다.', links = []) => JSON.stringify({ subject, components, links, body })
const comp = (name, extra = {}) => ({ name, use: null, parent: null, relation: 'runs_on', kind: 'hardware', ...extra })
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-replace-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(systemOnlyGraph())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges']
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
function make(fx, script, answers, { replace = true, fallbackActive = null } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, ...(replace === null ? {} : { replace: () => replace }), store: () => fx.store, client: decisionClient(script, { calls }),
    writeText: async ({ prompt }) => { prompts.push(prompt); return typeof answers === 'function' ? answers(prompt) : answers }, ...(fallbackActive ? { fallbackActive } : {}) })
  return { m, calls, prompts }
}
async function flow(m, message, turn) {
  const p = await m.propose({ message, turn })
  if (p.status !== 'proposal') return { p }
  const c = m.confirm({ proposalId: p.proposalId, turn })
  assert.equal(c.status, 'running')
  return { p, job: await waitJob(m, c.jobId) }
}
const E1_DRAFT = draft('회사 서버', [comp('맥북'), comp('Windows 가상머신', { parent: 0, relation: 'runs', kind: 'software' }), comp('RAM')], '# 회사 서버\n\n맥북에서 돈다.')
async function seeded(t) {
  const fx = fixture(t)
  const e1 = make(fx, { [E1]: { statement: 'present' } }, E1_DRAFT)
  await flow(e1.m, E1, turnN(1))
  return fx
}
const labels = (g, s) => g.occurrences.filter(o => o.snapshotId === s.snapshotId).map(o => o.label)
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }

test('R1 the model says the MacBook was replaced: the new present drops it and what sits below it, keeps the rest, adds NAS; reference edges follow; revert is byte-exact', async t => {
  const fx = await seeded(t)
  const mid = fx.store.readGraph(), bytesMid = rowBytes(fx.dbPath)
  const { m, calls, prompts } = make(fx, { [MOVE]: { statement: 'present', subject: '회사 서버', dropped: '맥북' } }, draft(null, [comp('NAS')], '# 회사 서버\n\nNAS에서 돈다.'))
  const p = await m.propose({ message: MOVE, turn: turnN(2) })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'create')
  assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.present('회사 서버') + ' (맥북 → 새 개념) 그 아래 구성도 함께 뺍니다.' + MEMBRAIN_CREATE_TEXT.keepsOld)
  const dq = calls.map(c => c.questions.map(q => q.name)); assert.deepEqual(dq, [['statement', 'subject'], ['membrain_create_dropped'], ['membrain_create_dropped_inside']]) // L144: a branch with parts below is asked once more (all of it / one part inside)
  const q = calls[1].questions[0]
  assert.equal(q.choices[0].value, REPLACE_NONE); assert.deepEqual(q.choices.map(c => c.value).slice(1), ['맥북', 'RAM']) // L144: only branches are options; the leaf Windows 가상머신 is named in the 맥북 option text
  assert.equal(judgmentKindOf(calls[1]), 'membrain_create')
  assert.equal(JSON.stringify(fx.store.readGraph()), JSON.stringify(mid), 'a proposal alone writes nothing')
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(2) }).jobId)
  assert.equal(job.status, 'done')
  assert.match(prompts[0], /current composition of 회사 서버\]\nRAM\n/); assert.match(prompts[0], /gone from the composition[^\n]*\]\n맥북, Windows 가상머신/)
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.deepEqual(g.snapshots.map(s => [s.timeSlice, s.status]), [['past', 'superseded'], ['present', 'observed']])
  assert.deepEqual(labels(g, g.snapshots[0]), ['회사 서버', '맥북', 'Windows 가상머신', 'RAM'], 'the past keeps everything')
  assert.deepEqual(labels(g, g.snapshots[1]), ['회사 서버', 'RAM', 'NAS'])
  const fresh = g.snapshots[1].snapshotId
  const refs = new Set(g.occurrences.filter(o => o.snapshotId === fresh).map(o => o.refId))
  for (const e of g.referenceEdges.filter(e => e.declaredBy === g.snapshots[1].id)) assert.ok((refs.has(e.sourceRef) && refs.has(e.targetRef)) || e.relation === 'continues_as', 'no edge into a dropped part')
  assert.deepEqual(g.membrainLog.at(-1).dropped.length, 2)
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(mid)); assert.equal(rowBytes(fx.dbPath), bytesMid)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('R2 a leaf part: no "below" sentence, only that part leaves', async t => {
  const fx = await seeded(t)
  const { m } = make(fx, { [MOVE]: { statement: 'present', subject: '회사 서버', dropped: 'RAM' } }, draft(null, [comp('NAS')]))
  const p = await m.propose({ message: MOVE, turn: turnN(2) })
  assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.present('회사 서버') + ' (RAM → 새 개념)' + MEMBRAIN_CREATE_TEXT.keepsOld)
  const { job } = await flow(m, MOVE, turnN(3)); assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  assert.deepEqual(labels(g, g.snapshots[1]), ['회사 서버', '맥북', 'Windows 가상머신', 'NAS'])
})

test('R3 nothing replaced, an unsure answer, or an unreachable model: everything is carried over as before, no extra words', async t => {
  for (const dropped of [REPLACE_NONE, 'unsure', 'throw']) {
    const fx = await seeded(t)
    const { m, prompts } = make(fx, { [ADD]: { statement: 'present', subject: '회사 서버', dropped } }, draft(null, [comp('RAM 증설')]))
    const p = await m.propose({ message: ADD, turn: turnN(2) })
    assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.present('회사 서버') + MEMBRAIN_CREATE_TEXT.keepsOld, dropped)
    const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(2) }).jobId)
    assert.equal(job.status, 'done'); assert.doesNotMatch(prompts[0], /gone from the composition/)
    const g = fx.store.readGraph()
    assert.deepEqual(labels(g, g.snapshots[1]), ['회사 서버', '맥북', 'Windows 가상머신', 'RAM', 'RAM 증설'], dropped)
    assert.equal(g.membrainLog.at(-1).dropped, undefined)
  }
})

test('R4 flag off or absent: the same calls, the same words, the same bytes as a graph without the flag', async t => {
  const run = async replace => {
    const fx = await seeded(t)
    const { m, calls } = make(fx, { [MOVE]: { statement: 'present', subject: '회사 서버', dropped: '맥북' } }, draft(null, [comp('NAS')]), { replace })
    const { p, job } = await flow(m, MOVE, turnN(2))
    assert.equal(job.status, 'done')
    return { text: p.confirmText, names: calls.map(c => c.questions.map(q => q.name)), graph: JSON.stringify(fx.store.readGraph().occurrences.map(o => [o.label, o.status])) }
  }
  const off = await run(false), absent = await run(null)
  assert.deepEqual(off, absent)
  assert.deepEqual(off.names, [['statement', 'subject']])
  assert.equal(off.text, MEMBRAIN_CREATE_TEXT.present('회사 서버') + MEMBRAIN_CREATE_TEXT.keepsOld)
  assert.match(off.graph, /맥북/)
  // the create flag off wins over the replace flag
  const fx = await seeded(t)
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => false, replace: () => true, store: () => fx.store, client: decisionClient({}), writeText: async () => null })
  assert.notEqual((await m.propose({ message: MOVE, turn: turnN(5) })).kind, 'create')
})

test('R5 a new subject, a plan and a message with no present: no replace question; while the other provider answers it rests', async t => {
  const fx = fixture(t)
  const a = make(fx, { [E1]: { statement: 'present' } }, E1_DRAFT)
  await a.m.propose({ message: E1, turn: turnN(1) })
  assert.deepEqual(a.calls.map(c => c.questions.map(q => q.name)), [['statement']])
  const fx2 = await seeded(t)
  let seen = null
  const b = make(fx2, { [MOVE]: { statement: 'present', subject: '회사 서버', dropped: '맥북' } }, draft(null, [comp('NAS')]), { fallbackActive: () => (seen?.length ?? 0) >= 2 })
  seen = b.calls
  const r = await b.m.propose({ message: MOVE, turn: turnN(2) })
  assert.equal(r.status, 'proposal'); assert.equal(r.confirmText, MEMBRAIN_CREATE_TEXT.present('회사 서버') + MEMBRAIN_CREATE_TEXT.keepsOld, 'the judgment rests: nothing is dropped')
  const job = await waitJob(b.m, b.m.confirm({ proposalId: r.proposalId, turn: turnN(2) }).jobId)
  assert.equal(job.status, 'done'); const g2 = fx2.store.readGraph(); assert.deepEqual(labels(g2, g2.snapshots[1]), ['회사 서버', '맥북', 'Windows 가상머신', 'RAM', 'NAS'])
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_create_dropped' }] }), 'membrain_create')
})

test('R6 store: drop is validated (only a present over a present, only a part of it), a root or foreign ref writes nothing', async t => {
  const fx = await seeded(t)
  const g = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const present = g.snapshots[0]
  const root = g.occurrences.find(o => o.snapshotId === present.snapshotId && o.parentRef == null)
  const base = { mode: 'present', subject: { existingId: present.subjectId }, components: [], body: '# x\n\n본문', provenance: { confirmationId: 'k', source: 'membrain' } }
  for (const drop of [{ refId: root.refId }, { refId: 'nope' }, { refId: '' }, 'x']) assert.throws(() => fx.store.applySnapshotCreate({ ...base, drop }), /INVALID|refused|part|drop/i)
  assert.throws(() => fx.store.applySnapshotCreate({ ...base, mode: 'plan', drop: { refId: 'x' } }), /drop/)
  assert.equal(rowBytes(fx.dbPath), bytes)
})

test('R7 guards: the prompt and the write input carry nothing new unless a part is dropped; the sentence has no em dash', () => {
  const a = createPrompt({ message: 'm', mode: 'present', existing: { label: 'S' }, base: { parts: ['a'], body: 'b' } })
  assert.equal(a, createPrompt({ message: 'm', mode: 'present', existing: { label: 'S' }, base: { parts: ['a'], body: 'b' }, removed: [] }))
  assert.match(createPrompt({ message: 'm', mode: 'present', existing: { label: 'S' }, base: { parts: ['a'], body: 'b' }, removed: ['x'] }), /\nx\n/)
  const w = createWrite({ mode: 'present', subjectId: 's', draft: { subject: null, components: [], links: [], body: 'b' } })
  assert.equal('drop' in w, false)
  assert.equal(createConfirmText({ mode: 'present', subjectLabel: 'S', hasPresent: true }), MEMBRAIN_CREATE_TEXT.present('S') + MEMBRAIN_CREATE_TEXT.keepsOld)
  assert.equal(/—/.test(JSON.stringify(MEMBRAIN_REPLACE_TEXT) + REPLACE_NONE), false)
})
