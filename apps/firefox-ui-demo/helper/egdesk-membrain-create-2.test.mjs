import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { CREATE_NONE, checkCreateDraft } from './egdesk-membrain-create.mjs'
import { MEMBRAIN_FACT_TEXT, FACT_NONE } from './egdesk-membrain-facts.mjs'
import { AGENT_SCOPE_TEXT, graphForAgent } from './egdesk-ontology-agent-scope.mjs'
import { candidatesFromOntologyGraph, isOntologySelfDescription } from './egdesk-context-setup.mjs'
import { judgmentKindOf, providerRuns } from './egdesk-decision-provider-fallback.mjs'
import { compareSemantics, compareGraphs } from '../scripts/egdesk-ontology-compare.mjs'

// Round l (L114): MemBrain creation 2nd step: reference edges between the parts, continues_from of open plans, and the fact memo (flag EGDESK_MEMBRAIN_FACTS). Fake decision client, fake engine.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = value => JSON.parse(JSON.stringify(value))
// the seed's concepts and description pages, without any snapshot: what an empty-start ontology has once its parts exist as concepts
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
// script: message → { statement, subject } (creation) and/or { fact: 'fact'|'other', target } (fact memo); unlisted messages: neither / other
function decisionClient(script, { calls = [] } = {}) {
  return { calls, decide: async request => {
    calls.push(request)
    const said = request.input.replace(/^Message:\n/, '').split('\n')[0]
    const plan = script[said] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(c => c.value)
      if (q.name === 'statement') answers.statement = choice(plan.statement ?? 'neither')
      else if (q.name === 'subject') answers.subject = choice(plan.subject ?? CREATE_NONE)
      else if (q.name === 'membrain_fact_kind') answers[q.name] = plan.factConfidence ? choice(plan.fact ?? 'other', plan.factConfidence) : choice(plan.fact ?? 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(plan.target ?? FACT_NONE)
      else if (q.name === 'plan') answers.plan = choice(values.find(v => v === 'no listed plan') ?? values[0])
      else answers[q.name] = choice(values[0])
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const draft = (subject, components, links = [], body = '# x\n\n본문입니다.') => JSON.stringify({ subject, components, links, body })
const part = (name, use, extra = {}) => ({ name, use, parent: null, relation: 'runs_on', kind: 'hardware', ...extra })
function fixture(t, graph) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-create2-')))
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
const withoutLog = graph => { const copy = clone(graph); delete copy.membrainLog; return JSON.stringify(copy) }
function make(fx, script, answers, options = {}) {
  const { createEnabled = true, factsEnabled = false, agentScope = false, agentOf = null, fallbackActive = null } = options
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => createEnabled, factsEnabled: () => factsEnabled, store: () => fx.store, client: decisionClient(script, { calls }),
    ...(agentScope ? { agentScope: () => true, agentOf: async () => agentOf } : {}), ...(fallbackActive ? { fallbackActive } : {}),
    writeText: async ({ prompt }) => { prompts.push(prompt); return typeof answers === 'function' ? answers(prompt) : answers } })
  return { m, calls, prompts }
}
async function flow(m, message, turn, scope) {
  const p = await m.propose({ message, turn })
  if (p.status !== 'proposal') return { p }
  const c = m.confirm({ proposalId: p.proposalId, turn, ...(scope ? { scope } : {}) })
  assert.equal(c.status, 'running')
  return { p, job: await waitJob(m, c.jobId) }
}

const E1 = '우리 회사 서버는 지금 맥북 한 대에 윈도우 가상머신으로 돌려.'
const E2 = '내년엔 서버 랙으로 바꿀 거야.'
// the engine's drafts for E1 and E2 (what a model writes when it reuses the seed's concepts)
const E1_DRAFT = draft('회사 서버', [
  part('컴퓨터', 'computer'),
  part('MacBook', 'macbook', { parent: 0, relation: 'instance_of' }),
  part('macOS', 'macos', { parent: 1, relation: 'runs', kind: 'software' }),
  part('CPU', 'cpu', { parent: 1, relation: 'composed_of' }), part('RAM', 'ram', { parent: 1, relation: 'composed_of' }), part('Disk', 'disk', { parent: 1, relation: 'composed_of' }),
], [{ from: null, to: 0, relation: 'implemented_by' }, { from: 0, to: 1, relation: 'refers_to' }], '# 회사 서버\n\n맥북 한 대에서 돈다.')
const E2_DRAFT = draft(null, [
  part('컴퓨터 / PC', 'computer'),
  part('서버랙', 'server-rack', { parent: 0, relation: 'instance_of' }),
  part('Windows OS', 'windows-os', { parent: 1, relation: 'runs', kind: 'software' }),
  part('CPU', 'cpu', { parent: 1, relation: 'composed_of' }), part('RAM', 'ram', { parent: 1, relation: 'composed_of' }), part('Disk', 'disk', { parent: 1, relation: 'composed_of' }),
], [{ from: null, to: 0, relation: 'implemented_by' }, { from: 0, to: 1, relation: 'refers_to' }], '# 회사 서버\n\n서버랙으로 바꿀 계획이다.')

async function dialogGraph(t, e1Draft, e2Draft) {
  const fx = fixture(t, conceptsOnly())
  const first = make(fx, { [E1]: { statement: 'present' } }, e1Draft)
  assert.equal((await flow(first.m, E1, turnN(1))).job.status, 'done')
  const second = make(fx, { [E2]: { statement: 'plan', subject: '회사 서버' } }, e2Draft)
  const done = await flow(second.m, E2, turnN(2))
  assert.equal(done.job.status, 'done', done.job.reason)
  return fx
}
const asSeedSubject = graph => { // the person's two names of one thing: the dialog's root concept answers to the seed's 'server'
  const copy = clone(graph); copy.nodes.find(n => n.id === '회사-서버').aliases.push('server'); return copy
}

test('E5 shape: a graph made by conversation passes the semantic comparison against the seed-started one (reference edges included), also after the plan is completed', async t => {
  const dialog = await dialogGraph(t, E1_DRAFT, E2_DRAFT)
  const seeded = fixture(t, clone(seedGraph))
  const g = dialog.store.readGraph()
  assert.deepEqual(dialog.store.integrity(), { ok: true, issues: [] })
  const edgeOf = (snapshotId) => g.referenceEdges.filter(e => e.declaredBy === g.snapshots.find(s => s.snapshotId === snapshotId).id).map(e => e.relation).sort()
  assert.deepEqual(edgeOf('회사-서버@present'), ['implemented_by', 'refers_to'])
  assert.deepEqual(edgeOf('회사-서버@future'), ['continues_as', 'implemented_by', 'refers_to'])
  const doc = g.nodes.find(n => n.id === g.snapshots.find(s => s.snapshotId === '회사-서버@future').id)
  assert.equal(doc.referenceEdges.length, 3, 'the document node carries its nested copy')
  const a = seeded.store.readGraph()
  const first = compareSemantics(a, asSeedSubject(g), { subjectMap: { 'company-server': '회사-서버' } })
  assert.deepEqual(first.diffs, []); assert.equal(first.verdict, 'pass')
  // S3 on both: the plan becomes the present, the present becomes past
  for (const [store, snapshotId] of [[seeded.store, 'company-server@future'], [dialog.store, '회사-서버@future']]) {
    store.applySnapshotTransition({ kind: 'complete', snapshotId, body: '# x\n\n서버랙으로 옮겼다.', provenance: { confirmationId: 'c' } })
  }
  const after = compareSemantics(seeded.store.readGraph(), asSeedSubject(dialog.store.readGraph()), { subjectMap: { 'company-server': '회사-서버' } })
  assert.deepEqual(after.diffs, []); assert.equal(after.verdict, 'pass')
  assert.ok(compareGraphs(seeded.store.readGraph(), asSeedSubject(dialog.store.readGraph()), { subjectMap: { 'company-server': '회사-서버' } }).semantics.units >= 2)
})

test('E5 control: without the reference edges (the old creation) the same comparison reports the difference', async t => {
  const noLinks = s => s.replace(/"links":\[[^\]]*\]/, '"links":[]')
  const dialog = await dialogGraph(t, noLinks(E1_DRAFT), noLinks(E2_DRAFT))
  const seeded = fixture(t, clone(seedGraph))
  const result = compareSemantics(seeded.store.readGraph(), asSeedSubject(dialog.store.readGraph()), { subjectMap: { 'company-server': '회사-서버' } })
  assert.equal(result.verdict, 'fail')
  assert.ok(result.diffs.some(d => d.kind === 'referenceEdge.concept'), JSON.stringify(result.diffs))
})

test('a new present moves the open plan\'s continues_from, carries the old reference edges over, and revert is byte-exact', async t => {
  const fx = fixture(t, clone(seedGraph))
  const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  assert.equal(before.snapshots.find(s => s.snapshotId === 'company-server@future').continuesFrom, 'company-server@present')
  const E3 = '사무실 서버 말인데, 메모리 늘렸어.'
  const { m } = make(fx, { [E3]: { statement: 'present', subject: '회사 서버' } }, draft(null, [], [], '# 회사 서버\n\n메모리를 늘렸다.'))
  const { job } = await flow(m, E3, turnN(3))
  assert.equal(job.status, 'done', job.reason)
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  const plan = g.snapshots.find(s => s.snapshotId === 'company-server@future')
  assert.equal(plan.continuesFrom, 'company-server@present-2')
  assert.equal(g.nodes.find(n => n.id === plan.id).continuesFrom, 'company-server@present-2', 'the plan document node agrees')
  assert.deepEqual(g.snapshots.find(s => s.snapshotId === 'company-server@present-2').continuesFrom, 'company-server@present')
  const fresh = g.snapshots.find(s => s.snapshotId === 'company-server@present-2')
  const edges = g.referenceEdges.filter(e => e.declaredBy === fresh.id)
  const own = new Set(fresh.occurrences.map(o => o.refId)), planned = new Set(plan.occurrences.map(o => o.refId))
  assert.deepEqual(edges.filter(e => own.has(e.sourceRef) && own.has(e.targetRef)).map(e => e.relation).sort(), ['implemented_by', 'refers_to'])
  const from = edges.filter(e => !own.has(e.sourceRef))
  assert.equal(from.find(e => e.targetRef === fresh.rootRef).sourceRef, 'present.server')
  assert.ok(from.every(e => e.relation === 'continues_as' && own.has(e.targetRef)) && from.length === fresh.occurrences.length, 'each part it took along goes on from the same part')
  assert.deepEqual(edges.filter(e => planned.has(e.targetRef)).map(e => e.relation).sort(), ['continues_as', 'migrates_to', 'reconfigured_as', 'replaced_by'], 'what the plan says goes on from here')
  const chain = candidatesFromOntologyGraph(g).find(c => c.id === 'ontology-snapshot:company-server@future')
  assert.deepEqual(chain.links.filter(l => l.type === 'follows_from').map(l => l.to), ['ontology-snapshot:company-server@present-2'])
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('a closed plan (cancelled or done) is not moved: only open plans continue from the new present', async t => {
  const g0 = clone(seedGraph)
  const fx = fixture(t, g0)
  fx.store.applySnapshotTransition({ kind: 'cancel', snapshotId: 'company-server@future', provenance: { confirmationId: 'c0' } })
  const E3 = '사무실 서버 말인데, 메모리 늘렸어.'
  const { m } = make(fx, { [E3]: { statement: 'present', subject: '회사 서버' } }, draft(null, [], [], '# 회사 서버\n\n메모리를 늘렸다.'))
  assert.equal((await flow(m, E3, turnN(3))).job.status, 'done')
  assert.equal(fx.store.readGraph().snapshots.find(s => s.snapshotId === 'company-server@future').continuesFrom, 'company-server@present')
})

test('the engine\'s links are checked: closed relations, containment, range, duplicates, the key is required', () => {
  const comps = [part('컴퓨터', null), part('맥북', null, { parent: 0, relation: 'instance_of' })]
  const ok = checkCreateDraft(draft('서버', comps, [{ from: null, to: 0, relation: 'implemented_by' }, { from: 0, to: 1, relation: 'refers_to' }]))
  assert.deepEqual(ok.draft.links, [{ from: null, relation: 'implemented_by', to: 0 }, { from: 0, relation: 'refers_to', to: 1 }])
  const bad = [
    [{ from: 1, to: 0, relation: 'implemented_by' }], // not containment
    [{ from: null, to: 1, relation: 'implemented_by' }], // 1 sits under 0
    [{ from: null, to: 0, relation: 'contains' }], // not a link relation
    [{ from: null, to: 5, relation: 'implemented_by' }], [{ from: 3, to: 1, relation: 'refers_to' }], [{ from: null, to: 0 }],
    [{ from: null, to: 0, relation: 'implemented_by' }, { from: null, to: 0, relation: 'implemented_by' }], 'x',
  ]
  for (const links of bad) assert.deepEqual(checkCreateDraft(draft('서버', comps, links)), { reason: 'engine_draft_rejected' }, JSON.stringify(links))
  assert.deepEqual(checkCreateDraft(JSON.stringify({ subject: '서버', components: comps, body: 'x' })), { reason: 'engine_draft_rejected' })
})

test('the store refuses malformed links and writes nothing', t => {
  const fx = fixture(t, conceptsOnly())
  const bytes = rowBytes(fx.dbPath)
  const base = { mode: 'present', subject: { newConcept: { label: 'S', body: 'b' } }, body: 'x', provenance: { confirmationId: 'c' },
    components: [{ key: 'a', parentKey: null, relation: 'runs_on', kind: 'hardware', conceptId: 'computer' }, { key: 'b', parentKey: 'a', relation: 'instance_of', kind: 'hardware', conceptId: 'macbook' }] }
  for (const links of [[{ fromKey: 'b', toKey: 'a', relation: 'refers_to' }], [{ fromKey: null, toKey: 'b', relation: 'refers_to' }], [{ fromKey: null, toKey: 'a', relation: 'nope' }], [{ fromKey: 'zz', toKey: 'a', relation: 'refers_to' }]]) {
    assert.throws(() => fx.store.applySnapshotCreate({ ...base, links }), error => error.code === 'INVALID_ONTOLOGY_CHANGE')
  }
  assert.equal(rowBytes(fx.dbPath), bytes)
})

// ---- fact memo ----
const NAS_CONCEPT = { id: 'nas', label: 'NAS', type: 'hardware_resource', layer: 'architecture', summary: '네트워크 저장 장치' }
function withNas() {
  const g = conceptsOnly()
  const template = g.nodes.find(n => n.id === 'macbook')
  g.nodes.push({ ...clone(template), ...NAS_CONCEPT, aliases: [], abbreviations: {}, path: 'ontology/concepts/nas.md', ontologyPath: 'concepts/nas.md', body: '# NAS\n\n네트워크 저장 장치.' })
  g.nodeCount = g.nodes.length
  return g
}
const S9 = 'NAS 견적 120만 원이었어'
const factScript = { [S9]: { fact: 'fact', target: 'NAS' } }
const AGENT_COST = { profileId: 'cost-agent', label: '비용담당' }
const AGENT_SERVER = { profileId: 'server-agent', label: '서버담당' }

test('S9 fact memo (common): proposal names the target and the words, nothing is written before the confirmation, the node and its edge land, revert is byte-exact, a repeat is answered from the log', async t => {
  const fx = fixture(t, withNas())
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const { m, calls, prompts } = make(fx, factScript, 'unused', { factsEnabled: true })
  const p = await m.propose({ message: S9, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'fact'); assert.equal(p.title, 'NAS')
  assert.equal(p.confirmText, MEMBRAIN_FACT_TEXT.confirm('NAS', S9)); assert.equal(p.confirmText, '"NAS"에 이 사실을 붙여 기록할까요? "NAS 견적 120만 원이었어"')
  const asked = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
  assert.deepEqual(asked.questions.map(q => q.name), ['membrain_fact_kind', 'membrain_fact_target'])
  assert.ok(asked.questions[1].choices.some(c => c.value === 'NAS') && asked.questions[1].choices.some(c => c.value === FACT_NONE))
  assert.equal(JSON.stringify(fx.store.readGraph()), JSON.stringify(before)); assert.equal(rowBytes(fx.dbPath), bytes)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done', job.reason); assert.equal(prompts.length, 0, 'no engine turn: the words are kept as they are')
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  const fact = g.nodes.find(n => n.type === 'fact')
  assert.deepEqual([fact.label, fact.about, fact.value, fact.scope], ['NAS · 사실', 'nas', S9, undefined])
  assert.match(fact.body, /^# NAS · 사실\n\nNAS 견적 120만 원이었어$/)
  assert.deepEqual(g.edges.filter(e => e.source === fact.id).map(e => [e.relation, e.target]), [['about', 'nas']])
  assert.equal(g.nodeCount, g.nodes.length); assert.equal(g.edgeCount, g.edges.length)
  const candidate = candidatesFromOntologyGraph(g).find(c => c.id === `ontology:${fact.id}`)
  assert.equal(candidate.loadText().includes(S9), true); assert.deepEqual(candidate.links.map(l => l.to), ['ontology:nas'])
  assert.equal(g.membrainLog.at(-1).kind, 'fact_note')
  assert.equal((await m.propose({ message: S9, turn: turnN(2) })).status, 'applied', 'the same words are not recorded twice')
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('S9 fact memo with Agent scope: the Agent\'s own record by default (the other Agent and a turn without an Agent never see it); promote writes it to the common layer', async t => {
  const fx = fixture(t, withNas())
  const own = make(fx, factScript, 'unused', { factsEnabled: true, agentScope: true, agentOf: AGENT_COST })
  const p = await own.m.propose({ message: S9, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.scope, 'agent'); assert.ok(p.confirmText.endsWith(` ${AGENT_SCOPE_TEXT.privateNote}`))
  const job = await waitJob(own.m, own.m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.deepEqual([job.status, job.scope], ['done', 'agent'])
  const g = fx.store.readGraph()
  const fact = g.nodes.find(n => n.type === 'fact')
  assert.deepEqual(fact.scope, { agentProfileId: 'cost-agent', agentLabel: '비용담당' })
  assert.equal(fact.label, AGENT_SCOPE_TEXT.noteLabel('NAS · 사실', '비용담당'))
  assert.equal(g.membrainLog.at(-1).provenance.scope, 'agent')
  const sees = id => graphForAgent(g, id).nodes.some(n => n.id === fact.id)
  assert.deepEqual([sees('cost-agent'), sees('server-agent'), sees(null)], [true, false, false])
  assert.equal(candidatesFromOntologyGraph(g, { agentScope: { agentProfileId: 'server-agent' } }).some(c => c.id === `ontology:${fact.id}`), false)
  assert.equal(graphForAgent(g, 'server-agent').edges.some(e => e.source === fact.id), false, 'its edge is hidden with it')
  // the other Agent asking the same words does not hit the first Agent's log row
  const other = make(fx, factScript, 'unused', { factsEnabled: true, agentScope: true, agentOf: AGENT_SERVER })
  assert.equal((await other.m.propose({ message: S9, turn: turnN(2) })).status, 'proposal')
  // promote: the common layer
  const promote = make(fx, factScript, 'unused', { factsEnabled: true, agentScope: true, agentOf: AGENT_SERVER })
  const q = await promote.m.propose({ message: S9, turn: turnN(3) })
  const done = await waitJob(promote.m, promote.m.confirm({ proposalId: q.proposalId, turn: turnN(3), scope: 'common' }).jobId)
  assert.deepEqual([done.status, done.scope], ['done', 'common'])
  const common = fx.store.readGraph().nodes.filter(n => n.type === 'fact' && n.scope === undefined)
  assert.equal(common.length, 1); assert.equal(common[0].value, S9)
  assert.equal(graphForAgent(fx.store.readGraph(), null).nodes.some(n => n.id === common[0].id), true)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  // another Agent's own fact is never offered as a target nor as a reusable concept in the creation prompt
  assert.equal(fx.store.readGraph().nodes.filter(n => n.type === 'fact').length, 2)
})

test('guards: a question, an assumption, someone else\'s thing, a plan, an unsure kind or an unlisted target propose nothing and write nothing', async t => {
  const fx = fixture(t, withNas())
  const bytes = rowBytes(fx.dbPath)
  const script = {
    'NAS 견적이 얼마였지?': { fact: 'other' }, '만약 NAS 견적이 120만 원이면 어떨까?': { fact: 'other' }, 'B사 NAS 견적은 120만 원이래.': { fact: 'other' },
    '내년엔 NAS로 바꿀 거야.': { fact: 'other' }, '120만 원 정도였던 것 같아': { fact: 'fact', factConfidence: 0.4, target: 'NAS' },
    '프린터 견적 30만 원이었어': { fact: 'fact', target: FACT_NONE },
  }
  const { m, prompts } = make(fx, script, 'unused', { factsEnabled: true, createEnabled: false })
  let n = 0
  for (const message of Object.keys(script)) {
    const p = await m.propose({ message, turn: turnN(++n) })
    assert.notEqual(p.status, 'proposal', message)
  }
  assert.equal(prompts.length, 0); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('flag off: no fact judgment is asked and the store bytes and calls are the same as before; ontology flag off disables it', async t => {
  const fx = fixture(t, withNas())
  const bytes = rowBytes(fx.dbPath)
  const off = make(fx, factScript, 'unused', { factsEnabled: false, createEnabled: false })
  const p = await off.m.propose({ message: S9, turn: turnN(1) })
  assert.notEqual(p.status, 'proposal')
  assert.equal(off.calls.some(c => c.questions.some(q => /^membrain_fact/.test(q.name))), false)
  const withCreate = make(fx, { [S9]: { statement: 'neither' } }, 'unused', { factsEnabled: false, createEnabled: true })
  assert.notEqual((await withCreate.m.propose({ message: S9, turn: turnN(2) })).status, 'proposal')
  assert.equal(withCreate.calls.some(c => c.questions.some(q => /^membrain_fact/.test(q.name))), false)
  assert.equal(rowBytes(fx.dbPath), bytes)
  const noOntology = createMembrainOntology({ enabled: () => false, factsEnabled: () => true, store: () => fx.store, client: decisionClient(factScript), writeText: async () => null })
  assert.equal((await noOntology.propose({ message: S9, turn: turnN(3) })).status, 'disabled')
})

test('while the other decision provider answers, the fact judgment rests: by the proposal gate and by the provider settings', async t => {
  const fx = fixture(t, withNas())
  let resting = true
  const { m, calls } = make(fx, factScript, 'unused', { factsEnabled: true, fallbackActive: () => resting })
  assert.deepEqual(await m.propose({ message: S9, turn: turnN(1) }), { status: 'skipped', reason: 'provider_fallback' })
  assert.equal(calls.length, 0)
  resting = false
  assert.equal((await m.propose({ message: S9, turn: turnN(2) })).status, 'proposal')
  const request = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
  assert.equal(judgmentKindOf(request), 'membrain_facts')
  assert.equal(providerRuns('openai', 'membrain_facts'), false); assert.equal(providerRuns('gemini', 'membrain_facts'), true)
})

test('store: a fact needs a real concept; snapshot documents, facts, other Agents\' records and stale hashes are refused and write nothing', t => {
  const fx = fixture(t, clone(seedGraph))
  const bytes = rowBytes(fx.dbPath)
  const ok = { aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '2023년식', provenance: { confirmationId: 'c' } }
  for (const bad of [{ aboutConceptId: 'nope' }, { aboutConceptId: 'snapshot.company_server.present' }, { label: '' }, { text: '  ' }, { provenance: {} }, { scope: { agentProfileId: '' } }]) {
    assert.throws(() => fx.store.applyFactNote({ ...ok, ...bad }), error => ['INVALID_ONTOLOGY_CHANGE', 'INVALID_ONTOLOGY_GRAPH', 'ONTOLOGY_CHANGE_REFUSED'].includes(error.code), JSON.stringify(bad))
  }
  assert.throws(() => fx.store.applyFactNote({ ...ok, expectedGraphHash: 'x' }), error => error.code === 'ONTOLOGY_CHANGED_SINCE')
  assert.equal(rowBytes(fx.dbPath), bytes)
  const done = fx.store.applyFactNote({ ...ok, scope: { agentProfileId: 'a1', agentLabel: null } })
  const fact = fx.store.readGraph().nodes.find(n => n.id === done.nodeId)
  assert.throws(() => fx.store.applyFactNote({ ...ok, aboutConceptId: fact.id }), error => error.code === 'ONTOLOGY_CHANGE_REFUSED', 'no fact on a fact')
  assert.equal(fx.store.revertChange(done.changeId).reverted, true); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('the creation prompt never offers a fact or another Agent\'s record as a reusable concept', async t => {
  const fx = fixture(t, withNas())
  fx.store.applyFactNote({ aboutConceptId: 'nas', label: 'NAS · 사실', text: S9, scope: { agentProfileId: 'a1', agentLabel: null }, provenance: { confirmationId: 'c' } })
  fx.store.applyFactNote({ aboutConceptId: 'nas', label: 'NAS · 사실 2', text: S9, provenance: { confirmationId: 'c2' } })
  const { m, prompts } = make(fx, { [E1]: { statement: 'present' } }, E1_DRAFT)
  await flow(m, E1, turnN(1))
  assert.equal(/사실/.test(prompts[0]), false)
  assert.equal(isOntologySelfDescription({ layer: 'x', type: 'fact' }), false)
})
