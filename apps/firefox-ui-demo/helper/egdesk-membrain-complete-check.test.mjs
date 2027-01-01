import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology, CONCEPT_NONE, CONCEPT_NONE_NEW, MEMBRAIN_COMPLETE_TEXT, TARGET_DIFFERENT, TARGET_SAME } from './egdesk-membrain-ontology.mjs'
import { RECENT_HEADING, RECENT_ONLY_THIS } from './egdesk-membrain-create.mjs'
import { judgmentKindOf, providerRuns } from './egdesk-decision-provider-fallback.mjs'
import { planTimelineTransition } from './egdesk-context-setup.mjs'

// Round l (L129): earlier messages as context for the plan-change judgments (EGDESK_MEMBRAIN_RECENT_CONTEXT) and the completion target check (EGDESK_MEMBRAIN_COMPLETE_CHECK). Fake client, fake engine.
const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const FUTURE = 'company-server@future'
const RACK_REF = 'future.server.computer.rack'
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const PRIOR = '회사 서버는 내년엔 서버 랙으로 바꿀 거야.'
const S2 = '서버 랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.'
const S3 = '회사 서버 NAS로 옮기는 거 끝났어.'
const SAME = '회사 서버 서버 랙으로 옮기는 거 끝났어.'
const S5 = '서버 랙을 살지 고민 중이야.'
const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const decisionClient = ({ kind = 'completed', target = TARGET_DIFFERENT, targetConfidence = 0.95, part = '서버랙', to = CONCEPT_NONE } = {}) => {
  const calls = []
  return { calls, decide: async request => { calls.push(request); const answers = Object.create(null)
    for (const q of request.questions) answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래') : q.name === 'transition_kind' ? choice(kind)
      : q.name === 'plan_target' ? choice(target, targetConfidence) : q.name === 'plan_part' ? choice(part) : q.name === 'replacement' ? choice(to) : choice(q.choices[0].value)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-cc-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath }); store.importGraph(JSON.parse(rawGraph.toString('utf8')))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dbPath, store }
}
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }
const waitJob = async (m, id) => { for (let i = 0; i < 200; i++) { const j = m.job(id); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }
const make = (fx, client, options = {}) => createMembrainOntology({ enabled: () => true, store: () => fx.store, client, writeText: async ({ prompt }) => (/Reply with only the short name/.test(prompt) ? 'NAS' : '# 회사 서버\n\nNAS로 옮겼다.'), ...options })
const strip = value => JSON.parse(JSON.stringify(value, (k, v) => (k === 'proposalId' ? undefined : v)))

test('planTimelineTransition: recent adds the heading to the input and the only-this sentence to both questions; empty recent is byte-identical', async () => {
  const items = [{ id: 'ontology-snapshot:x', title: 'X', timeSlice: 'planned', summary: 's' }]
  const a = decisionClient(), b = decisionClient()
  await planTimelineTransition({ message: S2, openItems: items, client: a })
  await planTimelineTransition({ message: S2, openItems: items, client: b, recent: [] })
  assert.deepEqual(a.calls, b.calls); assert.equal(a.calls[0].input, `Message:\n${S2}`)
  const c = decisionClient(); await planTimelineTransition({ message: S2, openItems: items, client: c, recent: [PRIOR] })
  assert.equal(c.calls[0].input, `Message:\n${S2}\n\n${RECENT_HEADING}\n- ${PRIOR}`)
  for (const q of c.calls[0].questions) assert.ok(q.prompt?.endsWith?.(RECENT_ONLY_THIS) || q.question?.endsWith?.(RECENT_ONLY_THIS) || JSON.stringify(q).includes(RECENT_ONLY_THIS.trim().slice(0, 30)))
})

test('S2 shape: with the flag the transition and structure judgments see the earlier sentence; without it nothing changes (bytes)', async t => {
  const fx = fixture(t), on = decisionClient({ kind: 'changed' }), off = decisionClient({ kind: 'changed' })
  const mOn = make(fx, on, { recentOf: () => [PRIOR], recentContext: () => true })
  const mOff = make(fx, off, { recentOf: () => [PRIOR] })
  const pOn = await mOn.propose({ message: S2, turn }), pOff = await mOff.propose({ message: S2, turn })
  assert.equal(pOn.status, 'proposal'); assert.equal(pOff.status, 'proposal')
  assert.ok(on.calls.length >= 2 && on.calls.every(c => c.input.includes(`${RECENT_HEADING}\n- ${PRIOR}`)))
  assert.ok(off.calls.length >= 2 && off.calls.every(c => c.input === `Message:\n${S2}` || c.input.startsWith(`Message:\n${S2}\n\nPlan:`)) && off.calls.every(c => !c.input.includes(PRIOR)))
  const bare = decisionClient({ kind: 'changed' }); await make(fx, bare).propose({ message: S2, turn })
  assert.deepEqual(off.calls, bare.calls, 'flag off: same requests as without any recentOf')
})

test('S3 shape: a rack plan reported done as NAS is proposed as completed WITH the change; confirming writes both and revert is byte-exact', async t => {
  const fx = fixture(t), client = decisionClient()
  const m = make(fx, client, { completeCheck: () => true })
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const p = await m.propose({ message: S3, turn })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'complete')
  assert.ok(p.confirmText.includes(MEMBRAIN_COMPLETE_TEXT.changed({ from: '서버랙', to: null }))); assert.ok(p.confirmText.includes('바뀐 채 완료'))
  assert.deepEqual(p.structure, { from: '서버랙', to: null })
  assert.ok(client.calls.some(c => c.questions.some(q => q.name === 'plan_target')))
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn }).jobId)
  assert.equal(job.status, 'done', JSON.stringify(job))
  const after = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.equal(after.snapshots.find(s => s.snapshotId === FUTURE).timeSlice, 'present')
  assert.equal(after.occurrences.find(o => o.refId === RACK_REF).conceptId, 'nas')
  assert.equal(after.membrainLog.at(-1).kind, 'complete'); assert.equal(after.membrainLog.at(-1).added[0].key, 'nas')
  assert.ok(m.revert)
  const reverted = await m.revert({ changeId: job.changeId })
  assert.equal(reverted.status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('S3 shape: an unsure target answer rests (no proposal, nothing pending); a different target that cannot be named rests too', async t => {
  const fx = fixture(t)
  const unsure = await make(fx, decisionClient({ targetConfidence: 0.5 }), { completeCheck: () => true }).propose({ message: S3, turn })
  assert.equal(unsure.status, 'uncertain'); assert.equal(unsure.reason, 'complete_target'); assert.equal(unsure.proposalId, undefined)
  const noName = await make(fx, decisionClient({ part: '해당 없음' }), { completeCheck: () => true }).propose({ message: S3, turn })
  assert.equal(noName.status, 'uncertain'); assert.equal(noName.reason, 'complete_target')
})

test('same target: a completion naming the plan\'s own part is proposed as today (no structure, same sentence as flag off)', async t => {
  const fx = fixture(t)
  const withCheck = await make(fx, decisionClient({ target: TARGET_SAME }), { completeCheck: () => true }).propose({ message: SAME, turn })
  const plain = await make(fx, decisionClient()).propose({ message: SAME, turn })
  assert.equal(withCheck.status, 'proposal'); assert.equal(withCheck.structure, undefined)
  assert.equal(withCheck.confirmText, plain.confirmText)
})

test('flag off: completion is byte-identical (no plan_target question, same requests and result)', async t => {
  const fx = fixture(t), a = decisionClient(), b = decisionClient()
  const pa = await make(fx, a).propose({ message: S3, turn })
  const pb = await make(fx, b, { completeCheck: () => false, recentContext: () => false, recentOf: () => [PRIOR] }).propose({ message: S3, turn })
  assert.deepEqual(a.calls, b.calls); assert.ok(a.calls.every(c => c.questions.every(q => q.name !== 'plan_target')))
  assert.deepEqual(strip(pa), strip(pb)); assert.equal(pa.structure, undefined)
})

test('S5 guard sentence: nothing happened to the plan -> no proposal and no completion check', async t => {
  const fx = fixture(t), client = decisionClient({ kind: 'none' })
  const r = await make(fx, client, { completeCheck: () => true, recentContext: () => true, recentOf: () => [PRIOR] }).propose({ message: S5, turn })
  assert.notEqual(r.status, 'proposal'); assert.ok(client.calls.every(c => c.questions.every(q => q.name !== 'plan_target')))
})

test('provider fallback: plan_target is a membrain_structure question that OpenAI rests; the check itself rests while the other provider answers', async t => {
  assert.equal(judgmentKindOf({ questions: [{ name: 'plan_target' }] }), 'membrain_structure')
  assert.equal(typeof providerRuns, 'function')
  const fx = fixture(t)
  const r = await make(fx, decisionClient(), { completeCheck: () => true, fallbackActive: () => true }).propose({ message: S3, turn })
  assert.deepEqual(r, { status: 'skipped', reason: 'provider_fallback' })
})

test('store: completion with a structure change moves the occurrence in the same transaction; text of the promoted plan stays consistent', t => {
  const fx = fixture(t), before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const done = fx.store.applySnapshotTransition({ kind: 'complete', snapshotId: FUTURE, body: '# x\n\nNAS.', provenance: { confirmationId: 'c1' }, structure: { refId: RACK_REF, toConceptId: 'macbook' } })
  const after = fx.store.readGraph(), snap = after.snapshots.find(s => s.snapshotId === FUTURE), doc = after.nodes.find(n => n.id === snap.id)
  assert.equal(snap.timeSlice, 'present')
  assert.equal(after.occurrences.find(o => o.refId === RACK_REF).conceptId, 'macbook'); assert.equal(snap.occurrences.find(o => o.refId === RACK_REF).conceptId, 'macbook'); assert.equal(doc.occurrences.find(o => o.refId === RACK_REF).conceptId, 'macbook')
  assert.equal(after.occurrences.find(o => o.refId === RACK_REF).timeSlice, 'present')
  fx.store.revertChange(done.changeId)
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('completeCheck + structureQuestion: forwards structureQuestion=true to planStructureChange for substitution completion', async t => {
  const fx = fixture(t)
  const calls = []
  const client = {
    decide: async request => {
      calls.push(structuredClone(request))
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'plan') answers[q.name] = choice('회사 서버 · 미래')
        else if (q.name === 'transition_kind') answers[q.name] = choice('completed')
        else if (q.name === 'plan_target') answers[q.name] = choice(TARGET_DIFFERENT)
        else if (q.name === 'plan_part') answers[q.name] = choice('서버랙')
        else if (q.name === 'plan_part_inside') answers[q.name] = choice(q.choices.find(c => c.value.startsWith('All of')).value)
        else if (q.name === 'replacement') answers[q.name] = choice(CONCEPT_NONE_NEW)
        else answers[q.name] = choice(q.choices[0].value)
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
  const m = make(fx, client, { completeCheck: () => true, structureQuestion: () => true })
  const p = await m.propose({ message: S3, turn })
  assert.equal(p.status, 'proposal')
  assert.equal(p.kind, 'complete')
  assert.deepEqual(p.structure, { from: '서버랙', to: null })
  const partCall = calls.find(c => c.questions.some(q => q.name === 'plan_part'))
  const insideCall = calls.find(c => c.questions.some(q => q.name === 'plan_part_inside'))
  const replCall = calls.find(c => c.questions.some(q => q.name === 'replacement'))
  assert.ok(partCall?.questions[0]?.instructions.includes('X 말고 Y'))
  assert.ok(insideCall, 'branch inside question runs when structureQuestion is on')
  assert.ok(replCall?.questions[0]?.choices.some(c => c.value === CONCEPT_NONE_NEW))
})
