import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { createMembrainOntology, checkConceptName, MEMBRAIN_CHANGE_TEXT, STRUCTURE_NONE, CONCEPT_NONE, narrativePrompt } from './egdesk-membrain-ontology.mjs'

// Round k (L76): a plan 'change' also moves the plan's structure (an occurrence's concept), in one transaction, and reverts exactly.
const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const FUTURE = 'company-server@future'
const RACK_REF = 'future.server.computer.rack'
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const TURN = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const MSG = '서버 랙 말고 NAS로 가기로 했어'
// part: the option the fake decision model picks for 'plan_part'; to: for 'replacement'. A function gets the question.
const decisionClient = ({ part = '서버랙', to = CONCEPT_NONE, partConfidence = 0.95 } = {}) => {
  const calls = []
  return { calls, decide: async request => { calls.push(request); const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(c => c.value)
      answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래') : q.name === 'transition_kind' ? choice('changed')
        : q.name === 'plan_part' ? choice(part, partConfidence) : q.name === 'replacement' ? choice(typeof to === 'function' ? to(values) : to) : choice(values[0])
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-struct-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(JSON.parse(rawGraph.toString('utf8')))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges']
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }
const occurrenceOf = (g, ref = RACK_REF) => g.occurrences.find(o => o.refId === ref)
const engine = (names = {}) => { const prompts = []
  return { prompts, writeText: async ({ prompt }) => { prompts.push(prompt); return /Reply with only the short name/.test(prompt) ? (names.name ?? 'NAS') : '# x\n\n서버 대신 NAS를 둔다.' } } }
const make = (t, fx, client, writeText) => createMembrainOntology({ enabled: () => true, store: () => fx.store, client, writeText })

test('L76 store: an occurrence moves to an existing concept of the same layer and type; the three copies agree; revert is byte-exact', t => {
  const fx = fixture(t)
  const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  const done = fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\n맥북으로 간다.', provenance: { confirmationId: 'c1', turn: TURN }, structure: { refId: RACK_REF, toConceptId: 'macbook' } })
  const after = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.equal(occurrenceOf(after).conceptId, 'macbook'); assert.equal(occurrenceOf(after).label, 'MacBook')
  const snap = after.snapshots.find(s => s.snapshotId === FUTURE), doc = after.nodes.find(n => n.id === snap.id)
  assert.equal(snap.occurrences.find(o => o.refId === RACK_REF).conceptId, 'macbook'); assert.equal(doc.occurrences.find(o => o.refId === RACK_REF).conceptId, 'macbook')
  assert.equal(after.nodes.length, before.nodes.length)
  const entry = after.membrainLog.at(-1)
  assert.equal(entry.changes.find(c => c.collection === 'occurrences').before.conceptId, 'server-rack')
  assert.equal(entry.changes.find(c => c.collection === 'occurrences').after.conceptId, 'macbook')
  assert.equal(entry.added, undefined)
  assert.equal(new DatabaseSync(fx.dbPath).prepare('PRAGMA user_version').get().user_version, ONTOLOGY_STORE_SCHEMA_VERSION)
  fx.store.revertChange(done.changeId)
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('L76 store: a new concept node is added in the same transaction (copied layer/type, unique slug) and revert deletes it', t => {
  const fx = fixture(t)
  const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  const args = { kind: 'change', snapshotId: FUTURE, body: '# x\n\nNAS로 간다.', provenance: { confirmationId: 'c1' }, structure: { refId: RACK_REF, newConcept: { label: 'NAS', body: '# NAS\n\n짧은 본문' } } }
  const done = fx.store.applySnapshotTransition(args)
  const after = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  const node = after.nodes.at(-1), rack = before.nodes.find(n => n.id === 'server-rack')
  assert.equal(node.id, 'nas'); assert.equal(node.label, 'NAS'); assert.equal(node.layer, rack.layer); assert.equal(node.type, rack.type); assert.equal(node.body, '# NAS\n\n짧은 본문')
  assert.equal(after.nodeCount, before.nodeCount + 1); assert.equal(occurrenceOf(after).conceptId, 'nas')
  assert.equal(after.membrainLog.at(-1).added[0].key, 'nas')
  // a second change with the same label gets another id
  fx.store.revertChange(done.changeId)
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  const first = fx.store.applySnapshotTransition(args)
  const again = fx.store.applySnapshotTransition({ ...args, structure: { refId: 'future.server.computer.rack', newConcept: { label: 'NAS', body: '# NAS\n\n다시' } } })
  assert.deepEqual(fx.store.readGraph().nodes.slice(-2).map(n => n.id), ['nas', 'nas-2'])
  // reverting the older change while the newer one still uses its rows is refused and writes nothing
  const stuck = rowBytes(fx.dbPath)
  assert.throws(() => fx.store.revertChange(first.changeId), e => e.code === 'ONTOLOGY_CHANGED_SINCE')
  assert.equal(rowBytes(fx.dbPath), stuck)
  fx.store.revertChange(again.changeId); fx.store.revertChange(first.changeId)
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
})

test('L76 store: bad structure is refused and writes nothing', t => {
  const fx = fixture(t)
  const original = rowBytes(fx.dbPath), graphBefore = JSON.stringify(fx.store.readGraph())
  const bad = (structure, code, extra = {}) => { assert.throws(() => fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\ny', provenance: { confirmationId: 'c' }, structure, ...extra }), e => e.code === code, JSON.stringify(structure))
    assert.equal(rowBytes(fx.dbPath), original); assert.equal(JSON.stringify(fx.store.readGraph()), graphBefore) }
  bad({ refId: RACK_REF, toConceptId: 'nope' }, 'ONTOLOGY_CHANGE_REFUSED')
  bad({ refId: RACK_REF, toConceptId: 'server-rack' }, 'ONTOLOGY_CHANGE_REFUSED') // same concept
  bad({ refId: RACK_REF, toConceptId: 'desktop' }, 'ONTOLOGY_CHANGE_REFUSED') // other type
  bad({ refId: RACK_REF, toConceptId: 'snapshot.company_server.present' }, 'ONTOLOGY_CHANGE_REFUSED') // a snapshot document
  bad({ refId: 'present.server', toConceptId: 'macbook' }, 'ONTOLOGY_CHANGE_REFUSED') // an occurrence of another snapshot
  bad({ refId: RACK_REF }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ refId: RACK_REF, toConceptId: 'macbook', newConcept: { label: 'NAS', body: 'x' } }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ refId: RACK_REF, newConcept: { label: 'a\nb', body: 'x' } }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ refId: RACK_REF, newConcept: { label: 'x'.repeat(41), body: 'x' } }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ refId: RACK_REF, toConceptId: 'macbook' }, 'ONTOLOGY_CHANGED_SINCE', { expectedGraphHash: 'f'.repeat(64) })
  assert.throws(() => fx.store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: { confirmationId: 'c' }, structure: { refId: RACK_REF, toConceptId: 'macbook' } }), e => e.code === 'INVALID_ONTOLOGY_CHANGE')
})

test('L76 job: the decision model picks an existing concept → confirmation names it, one engine turn, text and structure change together, revert', async t => {
  const fx = fixture(t); const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  const client = decisionClient({ to: values => values.find(v => v === 'MacBook') })
  const e = engine(); const m = make(t, fx, client, e.writeText)
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'change')
  assert.equal(p.confirmText, '"회사 서버 · 미래" 계획을 이번 대화 내용으로 고칠까요? (서버랙 → MacBook) 지금 계획은 되돌릴 수 있게 기록해 둡니다.')
  assert.deepEqual(p.structure, { from: '서버랙', to: 'MacBook' })
  // the second question offers same layer/type concepts only (not the replaced one), plus the none option
  const second = client.calls.at(-1).questions[0]
  assert.equal(second.name, 'replacement'); assert.ok(second.choices.some(c => c.value === 'MacBook') && second.choices.some(c => c.value === CONCEPT_NONE) && !second.choices.some(c => c.value === '서버랙'))
  assert.ok(!second.choices.some(c => c.value === 'Desktop'))
  assert.equal(client.calls.at(-2).questions[0].choices[0].value, STRUCTURE_NONE)
  assert.equal(rowBytes(fx.dbPath), bytesBefore) // propose wrote nothing
  const c = m.confirm({ proposalId: p.proposalId, turn: TURN }); assert.equal(c.status, 'running')
  const job = await waitJob(m, c.jobId); assert.equal(job.status, 'done')
  assert.equal(e.prompts.length, 1); assert.match(e.prompts[0], /"MacBook" in place of "서버랙"/)
  const after = fx.store.readGraph()
  assert.equal(occurrenceOf(after).conceptId, 'macbook'); assert.equal(after.nodes.find(n => n.id === after.snapshots.find(s => s.snapshotId === FUTURE).id).body, '# 회사 서버 · 미래\n\n서버 대신 NAS를 둔다.')
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
})

test('L76 job: "목록에 없음" → after the confirmation the engine names the new concept, the store adds it; a bad name writes nothing', async t => {
  const fx = fixture(t); const before = fx.store.readGraph(), bytesBefore = rowBytes(fx.dbPath)
  const e = engine({ name: ' "NAS" ' }); const m = make(t, fx, decisionClient(), e.writeText)
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.confirmText, `"회사 서버 · 미래" 계획을 이번 대화 내용으로 고칠까요? (서버랙 → ${MEMBRAIN_CHANGE_TEXT.newConcept}) 지금 계획은 되돌릴 수 있게 기록해 둡니다.`)
  assert.equal(rowBytes(fx.dbPath), bytesBefore)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done'); assert.equal(e.prompts.length, 2)
  assert.match(e.prompts[0], /short name/); assert.match(e.prompts[1], /"NAS" in place of "서버랙"/)
  const after = fx.store.readGraph(); const node = after.nodes.at(-1)
  assert.equal(node.label, 'NAS'); assert.equal(node.id, 'nas'); assert.equal(node.body, `# NAS\n\n${MEMBRAIN_CHANGE_TEXT.conceptBody({ planTitle: '회사 서버 · 미래', from: '서버랙' })}`)
  assert.equal(occurrenceOf(after).conceptId, 'nas'); assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  await m.revert({ changeId: job.changeId })
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytesBefore)
  // names the engine may not give
  for (const name of ['', 'x'.repeat(41), 'a\nb', '{"name":"NAS"}', '[NAS]', '```\nNAS\n```', '서버랙']) {
    const bad = engine({ name }); const m2 = make(t, fx, decisionClient(), bad.writeText)
    const p2 = await m2.propose({ message: MSG, turn: TURN })
    const j2 = await waitJob(m2, m2.confirm({ proposalId: p2.proposalId, turn: TURN }).jobId)
    assert.equal(j2.status, 'failed', JSON.stringify(name)); assert.match(j2.reason, /^engine_/); assert.equal(bad.prompts.length, name === '' ? 1 : 1)
    assert.equal(rowBytes(fx.dbPath), bytesBefore)
  }
  assert.deepEqual(checkConceptName('  NAS  '), { name: 'NAS' }); assert.equal(checkConceptName('가'.repeat(40)).name.length, 40)
})

test('L76 job: the engine failing on the text after a new name writes nothing (no half-added node)', async t => {
  const fx = fixture(t); const bytesBefore = rowBytes(fx.dbPath)
  let n = 0
  const m = make(t, fx, decisionClient(), async () => (++n === 1 ? 'NAS' : '{"a":1}'))
  const p = await m.propose({ message: MSG, turn: TURN })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'failed'); assert.equal(rowBytes(fx.dbPath), bytesBefore)
})

test('L76: "해당 없음", an unsure part, a failing decision call and zero reading all leave the text-only change as before', async t => {
  const fx = fixture(t); const bytesBefore = rowBytes(fx.dbPath)
  for (const client of [decisionClient({ part: STRUCTURE_NONE }), decisionClient({ partConfidence: 0.5 }), decisionClient({ part: '목록에 없는 값' })]) {
    const e = engine(); const m = make(t, fx, client, e.writeText)
    const p = await m.propose({ message: MSG, turn: TURN })
    assert.equal(p.confirmText, MEMBRAIN_CHANGE_TEXT.confirm('회사 서버 · 미래')); assert.equal(p.structure, undefined)
    assert.doesNotMatch(p.confirmText, /→/)
    const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
    assert.equal(job.status, 'done'); assert.equal(e.prompts.length, 1); assert.doesNotMatch(e.prompts[0], /structure change/)
    assert.equal(occurrenceOf(fx.store.readGraph()).conceptId, 'server-rack')
    assert.equal(fx.store.readGraph().membrainLog.at(-1).changes.every(c => c.collection === 'nodes'), true)
    await m.revert({ changeId: job.changeId })
    assert.equal(rowBytes(fx.dbPath), bytesBefore)
  }
  // the second call throws: text only
  let calls = 0
  const flaky = { decide: async request => { calls++; if (request.questions[0].name === 'plan_part' || request.questions[0].name === 'replacement') throw new Error('boom'); return decisionClient().decide(request) } }
  const m = make(t, fx, flaky, engine().writeText)
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.status, 'proposal'); assert.equal(p.confirmText, MEMBRAIN_CHANGE_TEXT.confirm('회사 서버 · 미래'))
})

test('L76 job: the graph changed after the proposal → the structure change is refused and nothing is written', async t => {
  const fx = fixture(t)
  const e = engine(); const m = make(t, fx, decisionClient(), e.writeText)
  const p = await m.propose({ message: MSG, turn: TURN })
  // another change lands between propose and confirm
  fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\n다른 변경', provenance: { confirmationId: 'other' } })
  const bytes = rowBytes(fx.dbPath)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'failed'); assert.equal(job.reason, 'ontology_changed'); assert.equal(rowBytes(fx.dbPath), bytes); assert.equal(e.prompts.length, 0)
})

test('L76 flag off: no decision call, no engine, no write, the file is unchanged', async t => {
  const fx = fixture(t); const bytes = rowBytes(fx.dbPath); const client = decisionClient(); const e = engine()
  const m = createMembrainOntology({ enabled: () => false, store: () => fx.store, client, writeText: e.writeText })
  assert.deepEqual(await m.propose({ message: MSG, turn: TURN }), { status: 'disabled' })
  assert.equal(client.calls.length, 0); assert.equal(e.prompts.length, 0); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('L76 prompt: the structure line appears only for a change that carries a structure', () => {
  const base = { message: 'm', plannedTitle: 'P', plannedBody: 'b', currentTitle: 'C', currentBody: 'c' }
  assert.doesNotMatch(narrativePrompt({ ...base, kind: 'change' }), /structure change/)
  assert.match(narrativePrompt({ ...base, kind: 'change', structureChange: { from: 'A', to: 'B' } }), /"B" in place of "A"/)
  // L129: a completion may now carry a structure change too (EGDESK_MEMBRAIN_COMPLETE_CHECK); without one the prompt is as before
  assert.doesNotMatch(narrativePrompt({ ...base, kind: 'complete' }), /structure change/)
  assert.match(narrativePrompt({ ...base, kind: 'complete', structureChange: { from: 'A', to: 'B' } }), /"B" in place of "A"/)
})
