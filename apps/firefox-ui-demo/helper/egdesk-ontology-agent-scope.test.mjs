import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { AGENT_SCOPE_TEXT, agentScopeOn, graphForAgent, agentRecordsOf, nodeVisibleTo, prohibitedValueFactIds } from './egdesk-ontology-agent-scope.mjs'
import { MEMBRAIN_TEXT, chipView, entryFromPropose, createMembrainController } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
// The window's row builder lives inside createOntologyZone (the module scope may hold only the factory); its marked block is evaluated here on its own.
const zoneSource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
const { AGENT_RECORD_TEXT, agentRecordRows } = new Function(`${zoneSource.split('// agent-records:begin')[1].split('// agent-records:end')[0]}\nreturn { AGENT_RECORD_TEXT, agentRecordRows }`)()

// Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE): common layer + Agent-only records in the one ontology store.
const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const FUTURE = 'company-server@future'
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const TURN = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const MSG = '서버 랙 말고 NAS로 가기로 했어'
const A = 'a'.repeat(32), B = 'b'.repeat(32)
const decisionClient = () => ({ decide: async request => { const answers = Object.create(null)
  for (const q of request.questions) { const values = q.choices.map(c => c.value)
    answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래') : q.name === 'transition_kind' ? choice('changed') : q.name === 'plan_part' ? choice('해당 없음') : choice(values[0]) }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } })
const writeText = async () => '# x\n\n서버 대신 NAS를 둔다. 견적은 이 대화 기준이다.'
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-agent-scope-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(JSON.parse(rawGraph.toString('utf8')))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }
const note = (fx, agentProfileId, agentLabel, title, body) => fx.store.applyAgentNote({ agentProfileId, agentLabel, snapshotId: FUTURE, kind: 'change', label: `${title} · ${agentLabel} 전용`, body, provenance: { confirmationId: `c-${agentProfileId}` } })
const make = (fx, who, extra = {}) => createMembrainOntology({ enabled: () => true, store: () => fx.store, client: decisionClient(), writeText, agentScope: () => true, agentOf: () => who, ...extra })

test('flag helper: only the exact value on turns it on', () => {
  assert.equal(agentScopeOn({}), false); assert.equal(agentScopeOn({ EGDESK_ONTOLOGY_AGENT_SCOPE: '1' }), false); assert.equal(agentScopeOn({ EGDESK_ONTOLOGY_AGENT_SCOPE: 'on' }), true)
})

test('read rule: Agent A\'s record is not in Agent B\'s turn candidates; the common layer is in both; no Agent or no scope option sees common only', t => {
  const fx = fixture(t)
  const common = candidatesFromOntologyGraph(fx.store.readGraph()).map(c => c.id).sort()
  const a = note(fx, A, '비용담당', '견적', '# 견적\n\nNAS 견적 120만 원'), b = note(fx, B, '서버담당', '사양', '# 사양\n\nNAS 4베이')
  const graph = fx.store.readGraph()
  const ids = opts => candidatesFromOntologyGraph(graph, opts).map(c => c.id).sort()
  const idA = `ontology:${a.nodeId}`, idB = `ontology:${b.nodeId}`
  const forA = ids({ agentScope: { agentProfileId: A } }), forB = ids({ agentScope: { agentProfileId: B } })
  assert.ok(forA.includes(idA)); assert.ok(!forA.includes(idB))
  assert.ok(forB.includes(idB)); assert.ok(!forB.includes(idA))
  for (const list of [forA, forB]) for (const id of common) assert.ok(list.includes(id), `common ${id} in both`)
  assert.deepEqual(forA.filter(id => id !== idA), common); assert.deepEqual(forB.filter(id => id !== idB), common)
  // fail closed: no Agent named, no option at all, an unknown Agent
  for (const o of [{ agentScope: { agentProfileId: null } }, {}, { agentScope: { agentProfileId: 'c'.repeat(32) } }]) assert.deepEqual(ids(o), common)
  // a malformed scope belongs to nobody
  const bad = JSON.parse(JSON.stringify(graph)); bad.nodes.find(n => n.id === a.nodeId).scope = 'x'
  assert.ok(!candidatesFromOntologyGraph(bad, { agentScope: { agentProfileId: A } }).some(c => c.id === idA))
  assert.equal(nodeVisibleTo({ scope: { agentProfileId: A } }, A), true); assert.equal(nodeVisibleTo({ scope: { agentProfileId: A } }, null), false); assert.equal(nodeVisibleTo({}, null), true)
})

test('Board Thread members: each member turn (collect with that member\'s Agent) sees its own record only', async t => {
  const fx = fixture(t)
  const a = note(fx, A, '비용담당', '견적', '# 견적\n\nNAS 견적 120만 원'), b = note(fx, B, '서버담당', '사양', '# 사양\n\nNAS 4베이')
  const ids = async agentProfileId => (await collectDecisionCandidates({ body: {}, ontologyStore: () => fx.store, ontologyAgentScope: { agentProfileId } })).candidates.map(c => c.id)
  const [mA, mB, mNone] = [await ids(A), await ids(B), await ids(null)]
  assert.ok(mA.includes(`ontology:${a.nodeId}`) && !mA.includes(`ontology:${b.nodeId}`))
  assert.ok(mB.includes(`ontology:${b.nodeId}`) && !mB.includes(`ontology:${a.nodeId}`))
  assert.ok(!mNone.includes(`ontology:${a.nodeId}`) && !mNone.includes(`ontology:${b.nodeId}`))
  // the bridge reads the Agent from the run's binding or the Board member, never the message
  const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /agentScopeOn\(\) \? \{ ontologyAgentScope: \{ agentProfileId: context\?\.profileRun\?\.binding\?\.profileId \?\? context\?\.profileBinding\?\.profileId \?\? context\?\.board\?\.profileId \?\? null \} \}/)
})

test('write rule: an Agent DM report is that Agent\'s own record, the common layer is untouched, and revert is byte-exact', async t => {
  const fx = fixture(t)
  const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  const m = make(fx, { profileId: A, label: '비용담당' })
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.status, 'proposal'); assert.equal(p.scope, 'agent'); assert.ok(p.confirmText.endsWith(AGENT_SCOPE_TEXT.privateNote))
  const started = m.confirm({ proposalId: p.proposalId, turn: TURN })
  const job = await waitJob(m, started.jobId)
  assert.equal(job.status, 'done'); assert.equal(job.scope, 'agent')
  const after = fx.store.readGraph()
  const mine = after.nodes.filter(n => n.scope)
  assert.equal(mine.length, 1); assert.deepEqual(mine[0].scope, { agentProfileId: A, agentLabel: '비용담당' }); assert.equal(mine[0].about, FUTURE)
  assert.equal(after.nodes.length, before.nodes.length + 1); assert.equal(after.nodeCount, after.nodes.length)
  // the common rows (everything but the one added node) are what they were
  const commonOf = g => withoutLog({ ...g, nodes: g.nodes.filter(n => !n.scope), nodeCount: g.nodes.filter(n => !n.scope).length })
  assert.equal(commonOf(after), commonOf(before))
  assert.equal(after.snapshots.find(s => s.snapshotId === FUTURE).status, 'planned')
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.equal(new DatabaseSync(fx.dbPath).prepare('PRAGMA user_version').get().user_version, ONTOLOGY_STORE_SCHEMA_VERSION)
  assert.equal(after.membrainLog.at(-1).provenance.scope, 'agent'); assert.equal(after.membrainLog.at(-1).provenance.agentProfileId, A)
  // another Agent asking the same sentence is not answered from A's private record
  const other = await make(fx, { profileId: B, label: '서버담당' }).propose({ message: MSG, turn: { ...TURN, runId: 'r2' } })
  assert.equal(other.status, 'proposal')
  // revert
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('promote: only a confirmation with scope common writes the common layer (as before); the button exists only on an Agent-only proposal', async t => {
  const fx = fixture(t)
  const m = make(fx, { profileId: A, label: '비용담당' })
  const p = await m.propose({ message: MSG, turn: TURN })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN, scope: 'common' }).jobId)
  assert.equal(job.status, 'done'); assert.equal(job.scope, 'common')
  const after = fx.store.readGraph()
  assert.equal(after.nodes.filter(n => n.scope).length, 0)
  assert.match(after.nodes.find(n => n.id === after.snapshots.find(s => s.snapshotId === FUTURE).id).body, /NAS/)
  assert.equal(after.membrainLog.at(-1).kind, 'change')
  // UI: the button only for scope agent
  assert.deepEqual(chipView(entryFromPropose({ status: 'proposal', proposalId: 'p', confirmText: 'T', scope: 'agent' })).buttons.map(b => b.label), ['확인', AGENT_SCOPE_TEXT.promote, '닫기'])
  assert.deepEqual(chipView(entryFromPropose({ status: 'proposal', proposalId: 'p', confirmText: 'T' })).buttons.map(b => b.label), ['확인', '닫기'])
  assert.equal(MEMBRAIN_TEXT.promote, AGENT_SCOPE_TEXT.promote)
})

test('controller: promote sends scope common only for an Agent-only proposal; confirm sends none', async () => {
  const calls = []
  const fetch = async (url, init = {}) => { calls.push([init.method || 'GET', url.split('/').slice(-1)[0], init.body ? JSON.parse(init.body) : null])
    const body = url.startsWith('chrome:') ? { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) } : url.endsWith('propose') ? { status: 'proposal', proposalId: 'p1', confirmText: 'T', scope: 'agent' }
      : url.endsWith('confirm') ? { status: 'running', jobId: 'job-1' } : { status: 'done', changeId: 'chg' }
    return { ok: true, json: async () => body } }
  for (const [method, scope] of [['promote', 'common'], ['confirm', undefined]]) {
    calls.length = 0
    const c = createMembrainController({ fetch, sleep: async () => {} })
    await c.ensure('k', { message: 'm', turn: TURN }); await c[method]('k', TURN)
    assert.deepEqual(calls.find(x => x[1] === 'confirm')[2], { proposalId: 'p1', turn: TURN, ...(scope ? { scope } : {}) })
  }
})

test('flag off: no Agent lookup, no scope field, same sentence, same common write and same bytes as an instance without the options', async t => {
  const run = async options => {
    const fx = fixture(t)
    const m = createMembrainOntology({ enabled: () => true, store: () => fx.store, client: decisionClient(), writeText, ...options })
    const p = await m.propose({ message: MSG, turn: TURN })
    const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
    return { p, job, graph: fx.store.readGraph(), bytes: rowBytes(fx.dbPath) }
  }
  let asked = 0
  const off = await run({ agentScope: () => false, agentOf: () => { asked++; return { profileId: A, label: 'x' } } })
  const none = await run({})
  assert.equal(asked, 0)
  assert.equal(off.p.scope, undefined); assert.ok(!off.p.confirmText.includes(AGENT_SCOPE_TEXT.privateNote)); assert.equal(off.p.confirmText, none.p.confirmText)
  assert.equal(off.job.status, 'done'); assert.equal(off.job.scope, undefined)
  assert.equal(off.bytes, none.bytes); assert.equal(off.graph.nodes.filter(n => n.scope).length, 0)
  // candidates without any scoped node are the same with or without the option
  assert.deepEqual(candidatesFromOntologyGraph(off.graph, { agentScope: { agentProfileId: A } }).map(c => c.id), candidatesFromOntologyGraph(off.graph).map(c => c.id))
  assert.equal(graphForAgent(off.graph, A), off.graph)
})

test('a turn without a known Agent while the flag is on is written as before (common), never to another Agent', async t => {
  const fx = fixture(t)
  const m = make(fx, null)
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.scope, undefined)
  assert.equal((await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)).status, 'done')
  assert.equal(fx.store.readGraph().nodes.filter(n => n.scope).length, 0)
})

test('store: a common plan never takes an Agent-only record as its concept; bad Agent notes are refused', t => {
  const fx = fixture(t)
  const n = note(fx, A, '비용담당', '견적', '# 견적\n\n본문')
  const RACK_REF = 'future.server.computer.rack'
  assert.throws(() => fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\ny', provenance: { confirmationId: 'c' }, structure: { refId: RACK_REF, toConceptId: n.nodeId } }), { code: 'ONTOLOGY_CHANGE_REFUSED' })
  const base = { agentProfileId: A, snapshotId: FUTURE, kind: 'change', label: 'L', body: 'b', provenance: { confirmationId: 'c' } }
  for (const bad of [{ snapshotId: 'nope' }, { label: '' }, { body: '' }, { kind: 'x' }, { provenance: {} }, { agentProfileId: '' }]) assert.throws(() => fx.store.applyAgentNote({ ...base, ...bad }))
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('ontology window rows show every Agent\'s record with its Agent; the same words as the helper; nothing without records', t => {
  const fx = fixture(t)
  assert.deepEqual(agentRecordRows(fx.store.readGraph()), [])
  note(fx, A, '비용담당', '견적', '# 견적\n\nNAS 견적 120만 원'); note(fx, B, null, '사양', '# 사양\n\n4베이')
  const rows = agentRecordRows(fx.store.readGraph())
  assert.equal(rows.length, 2); assert.equal(rows[0].tag, '비용담당 전용'); assert.equal(rows[1].tag, `${AGENT_SCOPE_TEXT.unknownAgent} 전용`)
  assert.equal(agentRecordsOf(fx.store.readGraph()).length, 2)
  assert.equal(AGENT_RECORD_TEXT.title, AGENT_SCOPE_TEXT.windowTitle); assert.equal(AGENT_RECORD_TEXT.unknownAgent, AGENT_SCOPE_TEXT.unknownAgent); assert.equal(AGENT_RECORD_TEXT.tag('x'), AGENT_SCOPE_TEXT.agentTag('x'))
})

// The forgotten values (EGDESK_MEMBRAIN_CORRECTED_VALUES): every rule has its own salt, so a fact is compared by hashing it once per rule. Made-up sentences.
const ruleDigest = (salt, owner, about, value) => crypto.createHash('sha256').update(JSON.stringify([salt, owner, about, value])).digest('hex')
const forget = (value, about, owner = null) => { const salt = crypto.randomBytes(16).toString('hex'); return { factId: `gone-${salt}`, salt, hashes: [...new Set([value, value.replace(/\s+/g, ' ').toLowerCase()])].map(v => ruleDigest(salt, owner, about, v)) } }
const factOf = (id, about, value, extra = {}) => ({ id, type: 'fact', about, value, ...extra })
// every hash the module takes while act runs
function hashesTaken(act) {
  const own = { createHash: crypto.createHash, hash: crypto.hash }; let taken = 0
  const put = names => { Object.assign(crypto, names); syncBuiltinESMExports() }
  put({ createHash: (...args) => { taken += 1; return own.createHash(...args) }, hash: (...args) => { taken += 1; return own.hash(...args) } })
  try { return { result: act(), taken } } finally { put(own) }
}

test('forgotten values: what was compared once is not compared again on the next read; a new fact or a newly forgotten value only adds itself', () => {
  const FACTS = 400, RULES = 50
  const facts = Array.from({ length: FACTS }, (_, i) => factOf(`f${i}`, `thing-${i % 20}`, `설치비는 ${i}만 원이야`))
  const prohibitions = Array.from({ length: RULES }, (_, i) => forget(`설치비는 ${i * 3}만 원이야`, `thing-${i}`))
  // the store hands out a new graph on every read
  const read = (extra = {}) => JSON.parse(JSON.stringify({ correctedValues: { on: true }, nodes: facts, prohibitions, ...extra }))
  const first = hashesTaken(() => prohibitedValueFactIds(read()))
  assert.ok(first.taken >= FACTS * (RULES - 1), 'every fact against every forgotten value, once'); assert.deepEqual([...first.result], ['f0', 'f30'])
  const again = hashesTaken(() => prohibitedValueFactIds(read()))
  assert.deepEqual([...again.result], ['f0', 'f30']); assert.ok(again.taken <= FACTS * 2, `${again.taken} hashes for a read that changed nothing`)
  const oneMoreFact = hashesTaken(() => prohibitedValueFactIds(read({ nodes: [...facts, factOf('new', 'thing-3', '설치비는 9만 원이야')] })))
  assert.deepEqual([...oneMoreFact.result], ['f0', 'f30', 'new']); assert.ok(oneMoreFact.taken <= FACTS * 2 + RULES * 2, `${oneMoreFact.taken} hashes for one more fact`)
  const oneMoreRule = hashesTaken(() => prohibitedValueFactIds(read({ prohibitions: [...prohibitions, forget('설치비는 27만 원이야', 'thing-7')] })))
  assert.deepEqual([...oneMoreRule.result], ['f0', 'f27', 'f30']); assert.ok(oneMoreRule.taken <= FACTS * 3, `${oneMoreRule.taken} hashes for one more forgotten value`)
  // the option off: nothing is hashed and nothing is hidden
  for (const correctedValues of [undefined, null, {}, { on: false }, { on: 'on' }]) assert.deepEqual(hashesTaken(() => prohibitedValueFactIds(read({ correctedValues })).size), { result: 0, taken: 0 })
})

test('forgotten values: whatever was read before, each read says what comparing everything anew says', () => {
  // the rule itself, written out: the exact or the normalized value, about the same thing, of the same Agent or common
  const norm = value => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
  const plain = graph => graph.nodes.filter(node => {
    const owner = node.scope?.agentProfileId ?? null, values = [node.value, node.displayFact].filter(v => typeof v === 'string' && v.trim()), told = values.length ? values : [node.summary].filter(v => typeof v === 'string' && v.trim())
    const about = [node.about, node.subjectId, node.aboutConceptId].filter(Boolean)
    return node.type === 'fact' && !(node.scope && !owner) && graph.prohibitions.some(rule => rule.salt && rule.hashes?.length && (about.length ? about : [null]).some(a => told.some(v => [owner, null].some(o => [v.trim(), norm(v)].some(w => rule.hashes.includes(ruleDigest(rule.salt, o, a, w)))))))
  }).map(node => node.id)
  const facts = [factOf('exact', 'install', '설치비는 52만 원이야'), factOf('spaced', 'install', ' 설치비는   52만 원이야 '), factOf('other-thing', 'ship', '설치비는 52만 원이야'), factOf('mine', 'install', 'NAS 비용', { scope: { agentProfileId: A } }),
    factOf('theirs', 'install', 'NAS 비용', { scope: { agentProfileId: B } }), factOf('broken-scope', 'install', '설치비는 52만 원이야', { scope: {} }), { id: 'shown', type: 'fact', subjectId: 'install', displayFact: '설치비는 52만 원이야' },
    { id: 'summary', type: 'fact', aboutConceptId: 'install', summary: '설치비는 52만 원이야' }, { id: 'no-thing', type: 'fact', value: '점심은 열두 시' }, { id: 'concept', type: 'concept_handle', about: 'install', value: '설치비는 52만 원이야' }, factOf('empty', 'install', ' ')]
  const install = forget('설치비는 52만 원이야', 'install'), mine = forget('NAS 비용', 'install', A), lunch = forget('점심은 열두 시', null), ship = forget('설치비는 52만 원이야', 'ship'), blank = { factId: 'x', salt: install.salt, hashes: [] }
  const seen = new Set()
  for (const prohibitions of [[install], [install, mine], [install, mine, blank, lunch], [install], [install, lunch], [mine], [{ ...install, hashes: mine.hashes }], [install, mine, blank, lunch, ship], [ship, install], [blank], [{ factId: 'y' }, null, install], []]) {
    for (const nodes of [facts, facts.map(node => (node.id === 'exact' ? { ...node, value: '설치비는 48만 원이야' } : node.id === 'other-thing' ? { ...node, about: 'install' } : node)), [...facts].reverse()]) {
      const graph = { correctedValues: { on: true }, nodes, prohibitions }, want = plain({ nodes, prohibitions: prohibitions.filter(Boolean) })
      assert.deepEqual([...prohibitedValueFactIds(graph)], want); assert.deepEqual([...prohibitedValueFactIds(graph)], want, 'read again'); want.forEach(id => seen.add(id))
    }
  }
  assert.deepEqual([...seen].sort(), ['exact', 'mine', 'no-thing', 'other-thing', 'shown', 'spaced', 'summary'])
})
