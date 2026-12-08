import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import {
  MEMBRAIN_CREATE_TEXT,
  CREATE_NONE,
  SUBJECT_QUESTION_TEXT,
  SUBJECT_QUESTION_DISTINCT_NAMED,
  STATEMENT_KINDS,
  STATEMENT_KINDS_DEV_ENTITY,
  checkCreateDraft,
  conceptPool,
  subjectsOfGraph,
  createPrompt,
  planCreate,
} from './egdesk-membrain-create.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'

// Round l (L101): MemBrain creates a subject and its first snapshot (present or plan) from a conversation; fake decision client, fake engine.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
// The shape L100 seeds with "system description layer only": no business subject, no snapshot, only the ontology's own description pages (built here, not read from L100).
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
const TURN = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
const E1 = '우리 회사 서버는 지금 맥북 한 대에 윈도우 가상머신으로 돌려.'
const E2 = '내년엔 서버 랙으로 바꿀 거야.'
const E3 = '사무실 서버 말인데, 메모리 늘렸어.'
// script: message → { statement, subject } the fake decision model "reads"; subject may be a label or CREATE_NONE. Unlisted messages: neither.
function decisionClient(script, { calls = [] } = {}) {
  return { calls, decide: async request => {
    calls.push(request)
    const said = request.input.replace(/^Message:\n/, '').split('\n')[0]
    const plan = script[said] ?? { statement: 'neither' }
    const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(c => c.value)
      if (q.name === 'statement') answers.statement = choice(plan.statement)
      else if (q.name === 'subject') answers.subject = choice(plan.subject ?? CREATE_NONE)
      else if (q.name === 'plan') answers.plan = choice(values.find(v => v === 'no listed plan') ?? values[0])
      else answers[q.name] = choice(values[0])
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const draft = (subject, components, body = '# x\n\n본문입니다.', links = []) => JSON.stringify({ subject, components, links, body })
const comp = (name, extra = {}) => ({ name, use: null, parent: null, relation: 'runs_on', kind: 'hardware', ...extra })
function fixture(t, graph = systemOnlyGraph()) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-create-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(graph)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges']
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }
function make(fx, script, answers, { createEnabled = true, enabled = true } = {}) {
  const calls = [], prompts = []
  const queue = Array.isArray(answers) ? [...answers] : null
  const m = createMembrainOntology({ enabled: () => enabled, createEnabled: () => createEnabled, store: () => fx.store, client: decisionClient(script, { calls }),
    writeText: async ({ prompt }) => { prompts.push(prompt); const next = queue ? queue.shift() : answers; return typeof next === 'function' ? next(prompt) : next } })
  return { m, calls, prompts }
}
async function createFlow(m, message, turn) {
  const p = await m.propose({ message, turn })
  if (p.status !== 'proposal') return { p }
  const c = m.confirm({ proposalId: p.proposalId, turn })
  assert.equal(c.status, 'running')
  return { p, job: await waitJob(m, c.jobId) }
}
const subjectIds = g => [...new Set(g.snapshots.map(s => s.subjectId))]

test('E1 a present state creates the subject and its present snapshot; the proposal writes nothing; revert is byte-exact', async t => {
  const fx = fixture(t)
  const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  assert.equal(before.snapshots.length, 0)
  const { m, calls, prompts } = make(fx, { [E1]: { statement: 'present' } },
    draft('회사 서버', [comp('맥북'), comp('Windows 가상머신', { parent: 0, relation: 'runs', kind: 'software' })], '# 회사 서버\n\n맥북 한 대에서 Windows 가상머신으로 돈다.'))
  const p = await m.propose({ message: E1, turn: TURN })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'create')
  assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.presentNew)
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].questions.map(q => q.name), ['statement'], 'no subjects yet: no subject question')
  assert.equal(JSON.stringify(fx.store.readGraph()), JSON.stringify(before), 'a proposal alone writes nothing'); assert.equal(prompts.length, 0)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done'); assert.equal(prompts.length, 1)
  assert.match(prompts[0], /person's words\]\n우리 회사 서버는 지금/)
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.deepEqual(subjectIds(g), ['회사-서버'])
  const snap = g.snapshots[0]
  assert.deepEqual([snap.timeSlice, snap.status, snap.continuesFrom, snap.label], ['present', 'observed', null, '회사 서버 · 현재'])
  const subject = g.nodes.find(n => n.id === '회사-서버')
  assert.equal(subject.label, '회사 서버'); assert.equal(g.nodes.length, before.nodes.length + 4); assert.equal(g.nodeCount, g.nodes.length)
  const occ = g.occurrences.filter(o => o.snapshotId === snap.snapshotId)
  assert.deepEqual(occ.map(o => [o.label, o.relation, o.layer, o.parentRef == null]), [['회사 서버', 'contains', 'virtual', true], ['맥북', 'runs_on', 'physical', false], ['Windows 가상머신', 'runs', 'virtual', false]])
  assert.equal(occ[2].parentRef, occ[1].refId)
  assert.match(g.nodes.find(n => n.id === snap.id).body, /^# 회사 서버 · 현재\n\n/)
  const entry = g.membrainLog.at(-1)
  assert.equal(entry.changeId, job.changeId); assert.equal(entry.kind, 'create_present'); assert.equal(entry.provenance.source, 'membrain')
  assert.equal(JSON.stringify(g).includes(E1), false, 'the person\'s words are kept as a hash')
  assert.equal(new DatabaseSync(fx.dbPath).prepare('PRAGMA user_version').get().user_version, ONTOLOGY_STORE_SCHEMA_VERSION)
  assert.deepEqual(await m.revert({ changeId: job.changeId }), { status: 'reverted', changeId: job.changeId, reverted: true, changed: entry.added.length })
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  // the same turn asked again after a kept change is answered from the log (no second decision call)
})

test('E2 a plan creates a future snapshot that continues from the present, reusing a concept the graph has (no duplicate)', async t => {
  const fx = fixture(t)
  const e1 = make(fx, { [E1]: { statement: 'present' } }, draft('회사 서버', [comp('맥북'), comp('Windows 가상머신', { parent: 0, relation: 'runs', kind: 'software' })]))
  assert.equal((await createFlow(e1.m, E1, turnN(1))).job.status, 'done')
  const mid = fx.store.readGraph(), bytesMid = rowBytes(fx.dbPath)
  const windows = mid.nodes.find(n => n.label === 'Windows 가상머신')
  assert.ok(windows && conceptPool(mid).some(c => c.id === windows.id), 'a concept the conversation created is reusable later')
  const e2 = make(fx, { [E2]: { statement: 'plan', subject: '회사 서버' } }, draft(null, [comp('서버랙'), comp('Windows 가상머신', { use: windows.id, parent: 0, relation: 'runs', kind: 'software' })], '# 회사 서버\n\n내년에 서버랙으로 바꾼다.'))
  const p = await e2.m.propose({ message: E2, turn: turnN(2) })
  assert.equal(p.status, 'proposal'); assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.plan('회사 서버')); assert.equal(p.title, '회사 서버')
  assert.deepEqual(e2.calls.at(-1).questions.map(q => q.name), ['statement', 'subject'])
  assert.deepEqual(e2.calls.at(-1).questions[1].choices.map(c => c.value), ['회사 서버', CREATE_NONE])
  const job = await waitJob(e2.m, e2.m.confirm({ proposalId: p.proposalId, turn: turnN(2) }).jobId)
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.deepEqual(subjectIds(g), ['회사-서버'], 'still one subject')
  const present = g.snapshots.find(s => s.timeSlice === 'present'), plan = g.snapshots.find(s => s.timeSlice === 'future')
  assert.deepEqual([plan.status, plan.continuesFrom, plan.subjectId, plan.label], ['planned', present.snapshotId, '회사-서버', '회사 서버 · 미래'])
  assert.equal(present.status, 'observed', 'the present is untouched')
  assert.equal(g.nodes.filter(n => n.label === 'Windows 가상머신').length, 1)
  const occ = g.occurrences.filter(o => o.snapshotId === plan.snapshotId)
  assert.equal(occ.find(o => o.label === 'Windows 가상머신').conceptId, windows.id)
  assert.equal(occ.find(o => o.label === '서버랙').layer, 'physical')
  assert.equal(g.nodes.length, mid.nodes.length + 2, 'a doc node and one new concept (서버랙)')
  assert.equal(g.membrainLog.at(-1).kind, 'create_plan')
  // a planned snapshot now exists, so the existing transition flow can see it
  assert.equal((await e2.m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(mid)); assert.equal(rowBytes(fx.dbPath), bytesMid)
})

test('E3 the same thing under another name attaches to the existing subject: no new subject, the old present goes to past, revert is byte-exact', async t => {
  const fx = fixture(t)
  const e1 = make(fx, { [E1]: { statement: 'present' } }, draft('회사 서버', [comp('맥북'), comp('Windows 가상머신', { parent: 0, relation: 'runs', kind: 'software' })], '# 회사 서버\n\n맥북에서 돈다.'))
  await createFlow(e1.m, E1, turnN(1))
  const mid = fx.store.readGraph(), bytesMid = rowBytes(fx.dbPath)
  const { m, prompts } = make(fx, { [E3]: { statement: 'present', subject: '회사 서버' } }, draft(null, [comp('RAM 증설', { kind: 'hardware', parent: null })], '# 회사 서버\n\n맥북 한 대에서 돌고 메모리를 늘렸다.'))
  const p = await m.propose({ message: E3, turn: turnN(3) })
  assert.equal(p.status, 'proposal'); assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.present('회사 서버') + MEMBRAIN_CREATE_TEXT.keepsOld)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(3) }).jobId)
  assert.equal(job.status, 'done')
  assert.match(prompts[0], /current composition of 회사 서버\]\n맥북, Windows 가상머신/)
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.deepEqual(subjectIds(g), ['회사-서버']); assert.equal(g.nodes.filter(n => n.label === '회사 서버').length, 1, 'no second subject concept')
  assert.deepEqual(g.snapshots.map(s => [s.timeSlice, s.status]), [['past', 'superseded'], ['present', 'observed']])
  const fresh = g.snapshots[1]
  assert.equal(fresh.continuesFrom, g.snapshots[0].snapshotId)
  assert.equal(g.snapshots[0].label, '회사 서버 · 과거'); assert.equal(fresh.label, '회사 서버 · 현재')
  const occ = g.occurrences.filter(o => o.snapshotId === fresh.snapshotId)
  assert.deepEqual(occ.map(o => o.label), ['회사 서버', '맥북', 'Windows 가상머신', 'RAM 증설'], 'the old composition is carried over, the new part added')
  assert.equal(new Set(g.occurrences.map(o => o.refId)).size, g.occurrences.length)
  assert.match(g.nodes.find(n => n.id === g.snapshots[0].id).body, /^# 회사 서버 · 과거/)
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(mid)); assert.equal(rowBytes(fx.dbPath), bytesMid)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('E3b on the seeded graph the existing present is superseded the same way, and a plan on a subject with an open plan proposes nothing', async t => {
  const fx = fixture(t, JSON.parse(JSON.stringify(seedGraph)))
  const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  const subjects = subjectsOfGraph(before)
  assert.deepEqual(subjects.map(s => [s.subjectId, s.label, s.hasPresent, s.hasPlan]), [['company-server', '회사 서버', true, true]])
  const { m, calls } = make(fx, { [E3]: { statement: 'present', subject: '회사 서버' }, [E2]: { statement: 'plan', subject: '회사 서버' } }, draft(null, [], '# 회사 서버\n\n메모리를 늘렸다.'))
  const none = await m.propose({ message: E2, turn: turnN(2) })
  assert.deepEqual([none.status, none.reason], ['none', 'plan_exists'])
  assert.ok(calls.some(c => c.questions.some(q => q.name === 'plan')), 'the plan-transition judgment still runs first on the seeded graph')
  const { job } = await createFlow(m, E3, turnN(3))
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  assert.deepEqual(g.snapshots.map(s => [s.snapshotId, s.timeSlice, s.status]).slice(0, 3), [['company-server@future', 'future', 'planned'], ['company-server@present', 'past', 'superseded'], ['company-server@present-2', 'present', 'observed']])
  assert.equal(g.occurrences.filter(o => o.snapshotId === 'company-server@present-2').length, 7)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  await m.revert({ changeId: job.changeId })
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
})

test('E4 assumption, question, someone else\'s company, denial: zero proposals and no engine call; an unsure answer proposes nothing either', async t => {
  const fx = fixture(t)
  const msgs = ['만약 우리 서버를 NAS로 바꾸면 비용이 얼마나 들까?', '우리 서버가 지금 뭐로 돌아가더라?', 'B사 서버는 지금 맥북 한 대에서 돌아간대.', '우리는 서버를 아직 아무것도 안 옮겼어. 알아보기만 했어.']
  const before = rowBytes(fx.dbPath)
  const { m, prompts, calls } = make(fx, {}, draft('x', [comp('y')]))
  for (const [i, message] of msgs.entries()) {
    const p = await m.propose({ message, turn: turnN(10 + i) })
    assert.equal(p.status, 'none', message)
  }
  assert.equal(calls.length, 4); assert.equal(prompts.length, 0); assert.equal(rowBytes(fx.dbPath), before)
  // statement unsure
  const unsure = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => fx.store, writeText: async () => draft('x', [comp('y')]),
    client: { decide: async () => ({ answers: { statement: choice('present', 0.4) }, usage: USAGE, model: 'fake' }) } })
  assert.equal((await unsure.propose({ message: E1, turn: TURN })).status, 'uncertain')
  // subject unsure (the listed subject exists but the model is not sure which)
  const fx2 = fixture(t, JSON.parse(JSON.stringify(seedGraph)))
  const unsure2 = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => fx2.store, writeText: async () => null,
    client: { decide: async request => ({ answers: Object.fromEntries(request.questions.map(q => [q.name, q.name === 'subject' ? choice('회사 서버', 0.3) : q.name === 'statement' ? choice('present') : q.name === 'plan' ? choice('no listed plan') : choice(q.choices[0].value)])), usage: USAGE, model: 'fake' }) } })
  assert.equal((await unsure2.propose({ message: E3, turn: TURN })).status, 'uncertain', 'unsure which subject: no duplicate and no wrong attach')
  // the decision model is unreachable
  const down = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => fx.store, writeText: async () => null, client: { decide: async () => { throw new Error('down') } } })
  assert.equal((await down.propose({ message: E1, turn: TURN })).status, 'fallback')
})

test('the engine\'s draft is checked: names, JSON schema, reuse ids, parents; any failure writes nothing and leaves a closed reason', async t => {
  const pool = [{ id: 'macbook', label: 'MacBook', type: 'hardware_resource' }]
  const bad = [
    ['engine_empty', '   '], ['engine_draft_rejected', 'not json'], ['engine_draft_rejected', '[]'], ['engine_draft_rejected', JSON.stringify({ subject: '서버', components: [comp('a')] })],
    ['engine_draft_rejected', JSON.stringify({ subject: '서버', components: [comp('a')], links: [], body: 'x', extra: 1 })],
    ['engine_name_rejected', draft('x'.repeat(41), [comp('a')])], ['engine_name_rejected', draft('두\n줄', [comp('a')])],
    ['engine_name_rejected', draft('{서버}', [comp('a')])], ['engine_name_rejected', draft(null, [comp('a')])],
    ['engine_name_rejected', draft('서버', [comp('')])], ['engine_name_rejected', draft('서버', [comp('y'.repeat(41))])],
    ['engine_draft_rejected', draft('서버', [])],
    ['engine_draft_rejected', draft('서버', [comp('a', { use: 'no-such-concept' })])],
    ['engine_draft_rejected', draft('서버', [comp('a', { parent: 0 })])], ['engine_draft_rejected', draft('서버', [comp('a'), comp('b', { parent: 1 })])],
    ['engine_draft_rejected', draft('서버', [comp('a', { relation: 'eats' })])], ['engine_draft_rejected', draft('서버', [comp('a', { kind: 'cloud' })])],
    ['engine_draft_rejected', draft('서버', Array.from({ length: 13 }, (_, i) => comp('p' + i)))],
    ['engine_text_rejected', draft('서버', [comp('a')], '   ')], ['engine_text_rejected', draft('서버', [comp('a')], 'z'.repeat(9000))],
    ['engine_name_rejected', draft('회사 서버', [comp('a')])], // the name of a subject the graph already has: a duplicate
  ]
  for (const [reason, raw] of bad) assert.equal(checkCreateDraft(raw, { pool, takenSubjectLabels: ['회사 서버'] }).reason, reason, raw.slice(0, 60))
  assert.equal(checkCreateDraft(draft('서버', [comp('a', { use: 'macbook' })]), { pool }).draft.components[0].use, 'macbook')
  assert.equal(checkCreateDraft('```json\n' + draft('서버', [comp('a')]) + '\n```', { pool }).draft.subject, '서버')
  assert.equal(checkCreateDraft(draft(null, []), { existing: true }).draft.components.length, 0, 'an existing subject may add no part')
  assert.equal(checkCreateDraft(draft('다른 이름', []), { existing: true }).reason, 'engine_draft_rejected', 'an existing subject is not renamed')
  const fx = fixture(t)
  const before = rowBytes(fx.dbPath), beforeGraph = JSON.stringify(fx.store.readGraph())
  const cases = [['engine_unavailable', async () => null], ['engine_failed', async () => { throw new Error('boom') }], ['engine_draft_rejected', async () => 'nope'], ['engine_name_rejected', async () => draft('x'.repeat(50), [comp('a')])]]
  for (const [reason, writeText] of cases) {
    const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => fx.store, client: decisionClient({ [E1]: { statement: 'present' } }), writeText })
    const { job } = await createFlow(m, E1, TURN)
    assert.deepEqual([job.status, job.reason], ['failed', reason])
    assert.equal(rowBytes(fx.dbPath), before); assert.equal(JSON.stringify(fx.store.readGraph()), beforeGraph)
  }
  const slow = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => fx.store, client: decisionClient({ [E1]: { statement: 'present' } }), timeoutMs: 20,
    writeText: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) })
  assert.equal((await createFlow(slow, E1, TURN)).job.reason, 'engine_timeout')
  assert.equal(rowBytes(fx.dbPath), before)
  // a subject name the graph already has (the engine did not attach it): refused, nothing written
  const first = make(fx, { [E1]: { statement: 'present' } }, draft('회사 서버', [comp('맥북')]))
  await createFlow(first.m, E1, turnN(1))
  const mid = rowBytes(fx.dbPath)
  const again = '우리 회사 서버가 지금 랙에 있어.'
  const dup = make(fx, { [again]: { statement: 'present', subject: CREATE_NONE } }, draft('회사 서버', [comp('맥북')]))
  assert.equal((await createFlow(dup.m, again, turnN(2))).job.reason, 'engine_name_rejected')
  assert.equal(rowBytes(fx.dbPath), mid)
})

test('a confirmation after the graph changed is refused and writes nothing', async t => {
  const fx = fixture(t)
  const { m } = make(fx, { [E1]: { statement: 'present' } }, draft('회사 서버', [comp('맥북')]))
  const p = await m.propose({ message: E1, turn: TURN })
  // another change lands first
  const other = make(fx, { 'x 서버는 지금 랙에 있다.': { statement: 'present' } }, draft('x 서버', [comp('랙')]))
  assert.equal((await createFlow(other.m, 'x 서버는 지금 랙에 있다.', turnN(5))).job.status, 'done')
  const after = rowBytes(fx.dbPath)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.deepEqual([job.status, job.reason], ['failed', 'ontology_changed'])
  assert.equal(rowBytes(fx.dbPath), after)
})

test('the same turn and the same message are answered from the log once the creation is kept; after revert it may ask again', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { [E1]: { statement: 'present' } }, draft('회사 서버', [comp('맥북')]))
  const { job } = await createFlow(m, E1, TURN)
  const n = calls.length
  assert.deepEqual(await m.propose({ message: E1, turn: TURN }), { status: 'applied', changeId: job.changeId })
  assert.deepEqual(await m.propose({ message: E1, turn: turnN(9) }).then(r => r.status), 'applied')
  assert.equal(calls.length, n, 'no further decision call')
  await m.revert({ changeId: job.changeId })
  assert.equal((await m.propose({ message: E1, turn: turnN(10) })).status, 'proposal')
})

test('flag off: identical to before: no creation judgment, no extra decision call, no write; ontology flag off: disabled', async t => {
  const fx = fixture(t, JSON.parse(JSON.stringify(seedGraph)))
  const bytes = rowBytes(fx.dbPath)
  const sets = {}, ask = {}
  for (const [name, options] of [['off', { createEnabled: false }], ['absent', null]]) {
    const calls = []
    const m = createMembrainOntology({ enabled: () => true, ...(options ?? {}), store: () => fx.store, client: decisionClient({ [E3]: { statement: 'present', subject: '회사 서버' } }, { calls }), writeText: async () => draft(null, []) })
    sets[name] = await m.propose({ message: E3, turn: TURN })
    ask[name] = calls.map(c => c.questions.map(q => q.name))
  }
  assert.deepEqual(sets.off.status, 'none'); assert.deepEqual(sets.off, sets.absent)
  assert.deepEqual(ask.off, [['plan', 'transition_kind']]); assert.deepEqual(ask.off, ask.absent)
  // no open plan to decide about on the system-only graph: without the flag no call is made at all
  const bare = fixture(t)
  const calls = []
  const m0 = createMembrainOntology({ enabled: () => true, store: () => bare.store, client: decisionClient({ [E1]: { statement: 'present' } }, { calls }), writeText: async () => draft('x', [comp('y')]) })
  assert.deepEqual((await m0.propose({ message: E1, turn: TURN })), { status: 'skipped', reason: 'no_open_plans' }); assert.equal(calls.length, 0)
  const disabled = make(bare, { [E1]: { statement: 'present' } }, draft('x', [comp('y')]), { enabled: false })
  assert.deepEqual(await disabled.m.propose({ message: E1, turn: TURN }), { status: 'disabled' }); assert.equal(disabled.calls.length, 0)
  const noOntologyFlag = createMembrainOntology({ enabled: () => false, createEnabled: () => true, store: () => bare.store, client: decisionClient({}), writeText: async () => null })
  assert.deepEqual(await noOntologyFlag.propose({ message: E1, turn: TURN }), { status: 'disabled' })
  assert.deepEqual(noOntologyFlag.confirm({ proposalId: 'x' }), { status: 'disabled' })
  assert.equal(rowBytes(fx.dbPath), bytes)
})

test('after the flag is switched off a pending creation does not run', async t => {
  const fx = fixture(t)
  let on = true
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => on, store: () => fx.store, client: decisionClient({ [E1]: { statement: 'present' } }), writeText: async () => draft('회사 서버', [comp('맥북')]) })
  const p = await m.propose({ message: E1, turn: TURN })
  on = false
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.deepEqual([job.status, job.reason], ['failed', 'disabled'])
})

test('store write path: input checks, refusals and a stale hash write nothing; two creates revert in order', t => {
  const fx = fixture(t)
  const before = rowBytes(fx.dbPath)
  const ok = { mode: 'present', subject: { newConcept: { label: 'A 서버', body: '# A 서버\n\n본문' } }, components: [{ key: 'c0', parentKey: null, relation: 'runs_on', kind: 'hardware', newConcept: { label: '랙', body: '# 랙\n\n본문' } }], body: '# x\n\n본문', provenance: { confirmationId: 'k1' } }
  const bads = [{ mode: 'x' }, { body: '' }, { provenance: {} }, { subject: {} }, { subject: { existingId: 'nope' } }, { subject: { newConcept: { label: 'a\nb', body: 'x' } } },
    { components: [{ key: 'c0', parentKey: 'zz', relation: 'runs_on', kind: 'hardware', conceptId: 'x' }] }, { components: [{ key: 'c0', parentKey: null, relation: 'bad', kind: 'hardware', conceptId: 'x' }] },
    { components: [{ key: 'c0', parentKey: null, relation: 'runs_on', kind: 'hardware', conceptId: 'no-such' }] }, { expectedGraphHash: 'stale' }]
  for (const patch of bads) assert.throws(() => fx.store.applySnapshotCreate({ ...ok, ...patch }), e => /^(INVALID_ONTOLOGY_CHANGE|ONTOLOGY_CHANGE_REFUSED|ONTOLOGY_CHANGED_SINCE)$/.test(e.code), JSON.stringify(patch))
  assert.equal(rowBytes(fx.dbPath), before)
  const a = fx.store.applySnapshotCreate(ok)
  const mid = rowBytes(fx.dbPath), midGraph = withoutLog(fx.store.readGraph())
  const b = fx.store.applySnapshotCreate({ ...ok, subject: { newConcept: { label: 'A 서버', body: '# A 서버\n\n두번째' } }, provenance: { confirmationId: 'k2' } })
  const g = fx.store.readGraph()
  assert.deepEqual(subjectIds(g), ['a-서버', 'a-서버-2'], 'same label: another id, not an overwrite')
  fx.store.revertChange(b.changeId)
  assert.equal(rowBytes(fx.dbPath), mid); assert.equal(withoutLog(fx.store.readGraph()), midGraph)
  fx.store.revertChange(a.changeId)
  assert.equal(rowBytes(fx.dbPath), before)
  assert.throws(() => fx.store.revertChange(a.changeId), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('the creation judgment: option lists are built by code; labels of one subject once; the prompt carries the pool and the schema', () => {
  const graph = JSON.parse(JSON.stringify(seedGraph))
  const subjects = subjectsOfGraph(graph)
  assert.equal(subjects.length, 1); assert.match(subjects[0].description, /^Holds: /)
  const pool = conceptPool(graph)
  assert.ok(pool.length > 0 && pool.every(c => c.label.length <= 40)); assert.ok(pool.some(c => c.id === 'macbook')); assert.ok(!pool.some(c => c.id.startsWith('snapshot.')))
  const prompt = createPrompt({ message: E1, mode: 'present', pool })
  assert.match(prompt, /"subject"/); assert.match(prompt, /macbook \| MacBook/); assert.match(prompt, /ONE JSON object/)
  assert.match(createPrompt({ message: E3, mode: 'present', existing: subjects[0], pool, base: { body: '# x', parts: ['맥북'] } }), /"subject": null/)
})

// Round l (Main, copy check 02:50): the new subject's page text uses the particle its name needs.
test('copy: the subject page text picks 은/는 by the name ending', async () => {
  const { MEMBRAIN_CREATE_TEXT, topicParticle } = await import('./egdesk-membrain-create.mjs')
  assert.equal(MEMBRAIN_CREATE_TEXT.subjectBody('회사 서버'), '"회사 서버"는 대화에서 처음 기록한 대상입니다.')
  assert.equal(MEMBRAIN_CREATE_TEXT.subjectBody('사무실 랙'), '"사무실 랙"은 대화에서 처음 기록한 대상입니다.')
  assert.equal(topicParticle('NAS'), '은(는)'); assert.equal(topicParticle('서버2'), '은(는)')
})

// Round z+ (Z-MB-DEV-ENTITY-fix): distinct named software project/app/service/server disambiguation and off-path byte-identity.
test('Z-MB-DEV-ENTITY-fix: broadSubject clarifies unlisted named software service chooses CREATE_NONE without loosening neither', async t => {
  const OM2 = 'svc-test-lite는 svc-test 위에 파일 3개만 덮어써서 조립하고 가짜 DB를 써.'
  const FP_Q = 'svc-test-lite는 어떤 DB를 쓰는 거야?'
  const promptSensitiveClient = (calls = []) => ({
    decide: async request => {
      calls.push(request)
      const firstLine = String(request.input).replace(/^Message:\n/, '').split('\n')[0]
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'plan') answers[q.name] = choice('no listed plan')
        else if (q.name === 'transition_kind') answers[q.name] = choice('none')
        else if (q.name === 'membrain_fact_kind') answers[q.name] = choice('other')
        else if (q.name === 'membrain_fact_target') answers[q.name] = choice('목록에 없음')
        else if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
        else if (q.name === 'statement') {
          const presentDesc = q.choices.find(c => c.value === 'present')?.description ?? ''
          const coversDev = /software project, app, service, server, database, or system/i.test(presentDesc)
          answers.statement = choice(firstLine === OM2 && coversDev ? 'present' : 'neither')
        } else if (q.name === 'subject') {
          const noneDesc = q.choices.find(c => c.value === CREATE_NONE)?.description ?? ''
          const coversDistinct = /distinct specific project, app, service, server, database, or system/i.test(q.instructions)
            && /distinct specific project, app, service, server, database, or system/i.test(noneDesc)
          answers.subject = coversDistinct
            ? choice(CREATE_NONE, 0.94)
            : { type: 'choice', choice: CREATE_NONE, confidence: 0.62, probabilities: [{ value: CREATE_NONE, probability: 0.62 }, { value: '회사 서버', probability: 0.36 }] }
        } else {
          answers[q.name] = choice(q.choices[0].value)
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  })

  // Direct planCreate with broadSubject=true selects CREATE_NONE confidently; broadSubject=false stays uncertain
  const onCalls = []
  const onRes = await planCreate({
    graph: JSON.parse(JSON.stringify(seedGraph)),
    message: OM2,
    client: promptSensitiveClient(onCalls),
    subjectDetail: true,
    broadSubject: true,
  })
  assert.equal(onRes.status, 'create', JSON.stringify(onRes))
  assert.equal(onRes.create.mode, 'present')
  assert.equal(onRes.create.subjectId, null)
  const stmtQ = onCalls[0].questions.find(q => q.name === 'statement')
  const subjQ = onCalls[0].questions.find(q => q.name === 'subject')
  assert.ok(stmtQ.choices.find(c => c.value === 'present').description.includes(STATEMENT_KINDS_DEV_ENTITY.present.trim()))
  assert.ok(stmtQ.choices.find(c => c.value === 'plan').description.includes(STATEMENT_KINDS_DEV_ENTITY.plan.trim()))
  assert.equal(stmtQ.choices.find(c => c.value === 'neither').description, STATEMENT_KINDS.neither)
  assert.ok(subjQ.instructions.includes(SUBJECT_QUESTION_DISTINCT_NAMED.question(CREATE_NONE).trim()))
  assert.ok(subjQ.choices.find(c => c.value === CREATE_NONE).description.includes(SUBJECT_QUESTION_DISTINCT_NAMED.none.trim()))

  // Question / non-statement stays 'neither'
  const fpRes = await planCreate({
    graph: JSON.parse(JSON.stringify(seedGraph)),
    message: FP_Q,
    client: promptSensitiveClient([]),
    subjectDetail: true,
    broadSubject: true,
  })
  assert.equal(fpRes.status, 'none')

  // End-to-end fallback from planFact -> planCreate inside createMembrainOntology passes broadSubject when newThing/conflict is on
  const fx = fixture(t, JSON.parse(JSON.stringify(seedGraph)))
  const ontoCalls = []
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    createEnabled: () => true,
    subjectDetail: () => true,
    newThing: () => true,
    store: () => fx.store,
    client: promptSensitiveClient(ontoCalls),
    writeText: async () => draft('svc-test-lite', [comp('가짜 DB', { kind: 'software', relation: 'runs' })], '# svc-test-lite\n\nsvc-test 위에 파일 3개만 덮어써서 조립하고 가짜 DB를 쓴다.'),
  })
  const prop = await m.propose({ message: OM2, turn: turnN(21) })
  assert.equal(prop.status, 'proposal', JSON.stringify(prop))
  assert.equal(prop.kind, 'create')
  assert.equal(prop.title, null)
  const createCall = ontoCalls.find(c => c.questions.some(q => q.name === 'subject'))
  assert.ok(createCall.questions.find(q => q.name === 'subject').instructions.includes(SUBJECT_QUESTION_DISTINCT_NAMED.question(CREATE_NONE).trim()))
})

test('Z-MB-DEV-ENTITY-fix: planCreate off-path (broadSubject off/omitted) is byte-identical to base commit', async t => {
  const BASE_COMMIT = '67991b3125bb6492a977824c45de5f5716f3acbd'
  const MSG = '우리 회사 서버는 지금 맥북 한 대야.'
  const logClient = log => ({
    decide: async request => {
      log.push(request)
      return { answers: { statement: choice('present'), subject: choice('회사 서버') }, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  })
  for (const subjectDetail of [false, true]) {
    const omitted = []
    const explicitOff = []
    await planCreate({ graph: JSON.parse(JSON.stringify(seedGraph)), message: MSG, client: logClient(omitted), subjectDetail })
    await planCreate({ graph: JSON.parse(JSON.stringify(seedGraph)), message: MSG, client: logClient(explicitOff), subjectDetail, broadSubject: false })
    assert.equal(JSON.stringify(omitted), JSON.stringify(explicitOff))
    assert.equal(JSON.stringify(omitted).includes('distinct specific project'), false)
    assert.equal(JSON.stringify(omitted).includes('software project, app, service'), false)
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], { cwd: repoRoot })
  } catch (err) {
    if (err?.code === 'EGUARD') { t.skip('git blocked by guard.mjs (EGUARD)'); return }
    t.skip('base commit unavailable'); return
  }
  const baseTmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-dev-create-base-'))
  t.after(() => rmSync(baseTmp, { recursive: true, force: true }))
  const archive = execFileSync('git', ['archive', BASE_COMMIT, 'apps/firefox-ui-demo/helper'], { cwd: repoRoot, maxBuffer: 1 << 29 })
  execFileSync('tar', ['-x', '-C', baseTmp], { input: archive })
  const baseCreate = await import(pathToFileURL(path.join(baseTmp, 'apps/firefox-ui-demo/helper/egdesk-membrain-create.mjs')))
  assert.equal(SUBJECT_QUESTION_TEXT.question(CREATE_NONE), baseCreate.SUBJECT_QUESTION_TEXT.question(CREATE_NONE))
  assert.equal(SUBJECT_QUESTION_TEXT.none, baseCreate.SUBJECT_QUESTION_TEXT.none)
  assert.equal(SUBJECT_QUESTION_TEXT.earlier, baseCreate.SUBJECT_QUESTION_TEXT.earlier)
  assert.deepEqual(STATEMENT_KINDS, baseCreate.STATEMENT_KINDS)
  for (const opts of [{}, { subjectDetail: true }, { subjectDetail: true, past: true }]) {
    const curLog = []
    const baseLog = []
    await planCreate({ graph: JSON.parse(JSON.stringify(seedGraph)), message: MSG, client: logClient(curLog), ...opts })
    await baseCreate.planCreate({ graph: JSON.parse(JSON.stringify(seedGraph)), message: MSG, client: logClient(baseLog), ...opts })
    assert.equal(JSON.stringify(curLog), JSON.stringify(baseLog), JSON.stringify(opts))
  }
})

test('Z-MB-POSSESSIVE-SUB-fix: broadSubject routes possessive subcomponent of listed subject to owner X while keeping standalone unlisted services on CREATE_NONE and off-path byte-identical', async () => {
  const C2 = '회사 서버의 PrimaryDB는 운영과 테스트가 단일 인스턴스 스키마 분리로 공유돼'
  const C5 = '회사 서버의 PrimaryDB는 운영이랑 테스트가 아예 서로 다른 물리 프로젝트로 분리돼 있어'
  const OM2 = 'svc-test-lite는 svc-test 위에 파일 3개만 덮어써서 조립하고 가짜 DB를 써.'

  assert.match(SUBJECT_QUESTION_DISTINCT_NAMED.question(CREATE_NONE), /"X's database Y" \/ "X의 Y" \/ "the Y of X"/)
  assert.match(SUBJECT_QUESTION_DISTINCT_NAMED.question(CREATE_NONE), /listed owner subject X itself/)
  assert.match(SUBJECT_QUESTION_DISTINCT_NAMED.question(CREATE_NONE), /standalone top-level subject itself/)
  assert.match(SUBJECT_QUESTION_DISTINCT_NAMED.none, /"X's database Y" \/ "X의 Y" \/ "the Y of X"/)
  assert.match(SUBJECT_QUESTION_DISTINCT_NAMED.none, /standalone top-level subject itself/)

  const possessiveClient = (calls = []) => ({
    decide: async request => {
      calls.push(request)
      const firstLine = String(request.input).replace(/^Message:\n/, '').split('\n')[0]
      const isPossessiveOwned = firstLine === C2 || firstLine === C5
      const isStandaloneUnlisted = firstLine === OM2
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'statement') {
          answers.statement = choice(isPossessiveOwned || isStandaloneUnlisted ? 'present' : 'neither')
        } else if (q.name === 'subject') {
          const noneDesc = q.choices.find(c => c.value === CREATE_NONE)?.description ?? ''
          const hasPossessive = /belonging to a listed subject/i.test(q.instructions)
            && /X의 Y/.test(q.instructions)
            && /listed owner subject X itself/i.test(q.instructions)
            && /belonging to a listed subject/i.test(noneDesc)
          const hasStandalone = /standalone top-level subject itself is an unlisted distinct specific project/i.test(q.instructions)
            && /standalone top-level subject itself is an unlisted distinct specific project/i.test(noneDesc)
          if (isPossessiveOwned) {
            answers.subject = hasPossessive
              ? choice('회사 서버', 0.94)
              : { type: 'choice', choice: '회사 서버', confidence: 0.61, probabilities: [{ value: '회사 서버', probability: 0.61 }, { value: CREATE_NONE, probability: 0.37 }] }
          } else if (isStandaloneUnlisted) {
            answers.subject = hasStandalone
              ? choice(CREATE_NONE, 0.95)
              : { type: 'choice', choice: CREATE_NONE, confidence: 0.60, probabilities: [{ value: CREATE_NONE, probability: 0.60 }, { value: '회사 서버', probability: 0.38 }] }
          } else {
            answers.subject = choice(CREATE_NONE)
          }
        } else {
          answers[q.name] = choice(q.choices[0].value)
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  })

  for (const [label, msg] of [['C2', C2], ['C5', C5]]) {
    const res = await planCreate({
      graph: JSON.parse(JSON.stringify(seedGraph)),
      message: msg,
      client: possessiveClient([]),
      subjectDetail: true,
      broadSubject: true,
    })
    assert.equal(res.status, 'create', `${label}: ${JSON.stringify(res)}`)
    assert.equal(res.create.subjectId, 'company-server')
    assert.equal(res.create.subjectLabel, '회사 서버')
  }

  const standaloneRes = await planCreate({
    graph: JSON.parse(JSON.stringify(seedGraph)),
    message: OM2,
    client: possessiveClient([]),
    subjectDetail: true,
    broadSubject: true,
  })
  assert.equal(standaloneRes.status, 'create', JSON.stringify(standaloneRes))
  assert.equal(standaloneRes.create.subjectId, null)

  // Off-path (broadSubject=false / omitted) stays free of possessive subcomponent wording
  for (const subjectDetail of [false, true]) {
    const omitted = []
    const explicitOff = []
    await planCreate({ graph: JSON.parse(JSON.stringify(seedGraph)), message: C2, client: possessiveClient(omitted), subjectDetail })
    await planCreate({ graph: JSON.parse(JSON.stringify(seedGraph)), message: C2, client: possessiveClient(explicitOff), subjectDetail, broadSubject: false })
    assert.equal(JSON.stringify(omitted), JSON.stringify(explicitOff))
    assert.equal(JSON.stringify(omitted).includes('X의 Y'), false)
    assert.equal(JSON.stringify(omitted).includes('standalone top-level subject'), false)
  }
})
