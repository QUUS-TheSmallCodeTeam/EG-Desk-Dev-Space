import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { createMembrainOntology, checkNarrative, narrativePrompt, MEMBRAIN_CHANGE_TEXT, planDescription } from './egdesk-membrain-ontology.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'

const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const FUTURE = 'company-server@future', PRESENT = 'company-server@present'
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const decisionClient = (kind = 'completed', plan = '회사 서버 · 미래') => {
  const calls = []
  return { calls, decide: async request => { calls.push(request); const answers = Object.create(null)
    for (const q of request.questions) answers[q.name] = q.name === 'plan' ? choice(plan) : choice(kind)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t, { seed = true } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-test-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  if (seed) store.importGraph(JSON.parse(rawGraph.toString('utf8')))
  t.after(() => { store.close(); assert.match(path.basename(dir), /^egdesk-membrain-test-/); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const TURN = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const MSG = '회사 서버를 서버 랙으로 옮겼어'
const snap = (g, id) => g.snapshots.find(s => s.snapshotId === id)
const body = (g, id) => g.nodes.find(n => n.id === snap(g, id).id).body
const userVersion = dbPath => { const db = new DatabaseSync(dbPath); try { return db.prepare('PRAGMA user_version').get().user_version } finally { db.close() } }

test('store: complete swaps present and planned in one transaction, keeps old values, and reverts exactly', t => {
  const { store, dbPath } = fixture(t)
  const before = store.readGraph()
  const hashBefore = JSON.stringify(before)
  const done = store.applySnapshotTransition({ kind: 'complete', snapshotId: FUTURE, body: '# 아무 제목\n\n서버는 이제 서버 랙에 있다.', provenance: { confirmationId: 'conf-1', turn: TURN } })
  const after = store.readGraph()
  assert.deepEqual(store.integrity(), { ok: true, issues: [] })
  assert.equal(snap(after, FUTURE).timeSlice, 'present'); assert.equal(snap(after, FUTURE).status, 'observed'); assert.equal(snap(after, FUTURE).label, '회사 서버 · 현재')
  assert.equal(snap(after, PRESENT).timeSlice, 'past'); assert.equal(snap(after, PRESENT).status, 'superseded'); assert.equal(snap(after, PRESENT).label, '회사 서버 · 과거')
  assert.equal(snap(after, FUTURE).continuesFrom, PRESENT)
  assert.equal(body(after, FUTURE), '# 회사 서버 · 현재\n\n서버는 이제 서버 랙에 있다.')
  assert.equal(body(after, PRESENT).split('\n')[0], '# 회사 서버 · 과거')
  assert.ok(after.occurrences.filter(o => o.snapshotId === FUTURE).every(o => o.timeSlice === 'present' && o.status === 'observed'))
  assert.equal(after.membrainLog.length, 1)
  assert.equal(after.membrainLog[0].provenance.confirmationId, 'conf-1')
  assert.deepEqual(after.membrainLog[0].provenance.turn, TURN)
  assert.equal(userVersion(dbPath), ONTOLOGY_STORE_SCHEMA_VERSION)
  assert.equal(store.changeLog()[0].changeId, done.changeId)
  // revert: only the log entry differs from the original graph
  store.revertChange(done.changeId)
  const reverted = store.readGraph()
  assert.equal(reverted.membrainLog[0].revertedAt !== undefined, true)
  delete reverted.membrainLog
  assert.equal(JSON.stringify(reverted), hashBefore)
  assert.deepEqual(store.integrity(), { ok: true, issues: [] })
  assert.throws(() => store.revertChange(done.changeId), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
})

test('store: pre-write checks refuse and leave every row untouched', t => {
  const { store } = fixture(t)
  const original = JSON.stringify(store.readGraph())
  const bad = (args, code) => { assert.throws(() => store.applySnapshotTransition(args), e => e.code === code, JSON.stringify(args).slice(0, 80)); assert.equal(JSON.stringify(store.readGraph()), original) }
  const provenance = { confirmationId: 'c' }
  bad({ kind: 'complete', snapshotId: FUTURE, body: 'x' }, 'INVALID_ONTOLOGY_CHANGE') // no provenance
  bad({ kind: 'complete', snapshotId: FUTURE, body: '  ', provenance }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ kind: 'complete', snapshotId: FUTURE, provenance }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ kind: 'cancel', snapshotId: FUTURE, body: 'x', provenance }, 'INVALID_ONTOLOGY_CHANGE')
  bad({ kind: 'complete', snapshotId: 'nope@future', body: 'x', provenance }, 'ONTOLOGY_CHANGE_REFUSED')
  bad({ kind: 'complete', snapshotId: PRESENT, body: 'x', provenance }, 'ONTOLOGY_CHANGE_REFUSED') // not planned
  bad({ kind: 'complete', snapshotId: FUTURE, body: 'x', provenance, expectedGraphHash: 'f'.repeat(64) }, 'ONTOLOGY_CHANGED_SINCE')
  bad({ kind: 'move', snapshotId: FUTURE, body: 'x', provenance }, 'INVALID_ONTOLOGY_CHANGE')
})

test('store: cancel moves a plan to cancelled past and reverts; a change reverts once; a second change on the same plan is allowed after a revert', t => {
  const { store } = fixture(t)
  const c = store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: { confirmationId: 'c' } })
  const g = store.readGraph()
  assert.equal(snap(g, FUTURE).timeSlice, 'past'); assert.equal(snap(g, FUTURE).status, 'cancelled'); assert.equal(snap(g, PRESENT).timeSlice, 'present')
  assert.deepEqual(store.integrity(), { ok: true, issues: [] })
  store.revertChange(c.changeId)
  assert.equal(snap(store.readGraph(), FUTURE).timeSlice, 'future')
  const d = store.applySnapshotTransition({ kind: 'complete', snapshotId: FUTURE, body: 'x', provenance: { confirmationId: 'c2' } })
  assert.notEqual(d.changeId, c.changeId)
  assert.throws(() => store.revertChange(c.changeId), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
})

test('job: confirmation runs the fake engine, checks its text and writes with provenance', async t => {
  const { store } = fixture(t)
  const prompts = []
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient(), writeText: async ({ prompt, turn }) => { prompts.push({ prompt, turn }); return '```md\n# x\n\n서버는 서버 랙에 있다.\n```' } })
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'complete')
  assert.match(p.confirmText, /"회사 서버 · 미래"를 현재 상태로 올릴까요/)
  assert.equal(snap(store.readGraph(), FUTURE).timeSlice, 'future', 'a proposal alone writes nothing')
  assert.equal(prompts.length, 0, 'and starts no engine')
  const c = m.confirm({ proposalId: p.proposalId, turn: TURN })
  assert.equal(c.status, 'running')
  assert.equal(m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId, c.jobId, 'a second confirmation is the same job')
  const job = await waitJob(m, c.jobId)
  assert.equal(job.status, 'done')
  assert.equal(prompts.length, 1); assert.deepEqual(prompts[0].turn, TURN)
  assert.match(prompts[0].prompt, /서버 랙으로 옮겼어/)
  const g = store.readGraph()
  assert.equal(body(g, FUTURE), '# 회사 서버 · 현재\n\n서버는 서버 랙에 있다.')
  assert.equal(g.membrainLog[0].changeId, job.changeId)
  assert.equal(g.membrainLog[0].provenance.proposalId, p.proposalId)
  assert.match(g.membrainLog[0].provenance.confirmationId, /^conf-/)
  assert.equal(JSON.stringify(g).includes(MSG), false, 'the person\'s words are kept as a hash, not copied into the ontology')
  assert.deepEqual(await m.revert({ changeId: job.changeId }), { status: 'reverted', changeId: job.changeId, reverted: true, changed: g.membrainLog[0].changes.length })
})

test('job: engine failures and bad text write nothing and leave a closed reason', async t => {
  const cases = [['engine_unavailable', async () => null], ['engine_failed', async () => { throw new Error('boom') }], ['engine_empty', async () => '   '],
    ['engine_text_rejected', async () => '{"a":1}'], ['engine_text_rejected', async () => 'x'.repeat(9000)]]
  for (const [reason, writeText] of cases) {
    const { store } = fixture(t)
    const before = JSON.stringify(store.readGraph())
    const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient(), writeText })
    const p = await m.propose({ message: MSG, turn: TURN })
    const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
    assert.deepEqual([job.status, job.reason], ['failed', reason])
    assert.equal(JSON.stringify(store.readGraph()), before)
  }
  const { store } = fixture(t)
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient(), writeText: async () => 'ok', timeoutMs: 1 })
  const slow = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient(), timeoutMs: 20,
    writeText: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) })
  const p = await slow.propose({ message: MSG, turn: TURN })
  assert.equal((await waitJob(slow, slow.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)).reason, 'engine_timeout')
  void m
})

test('job: the ontology changed after the proposal → nothing is written', async t => {
  const { store } = fixture(t)
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient(), writeText: async () => '# t\n\ntext' })
  const p = await m.propose({ message: MSG, turn: TURN })
  store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: { confirmationId: 'other' } })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.deepEqual([job.status, job.reason], ['failed', 'ontology_changed'])
  assert.equal(store.readGraph().membrainLog.length, 1)
})

test('decision model: which plan and what happened is its answer; cancel needs no engine; unsure or unrelated proposes nothing', async t => {
  const { store } = fixture(t)
  let engineCalls = 0
  const writeText = async () => { engineCalls++; return 'x' }
  const make = client => createMembrainOntology({ enabled: () => true, store: () => store, client, writeText })
  const cancel = await make(decisionClient('cancelled')).propose({ message: '서버 이전 계획은 취소했어', turn: TURN })
  assert.equal(cancel.kind, 'cancel'); assert.match(cancel.confirmText, /취소된 기록으로 과거에 보관할까요/)
  const m = make(decisionClient('cancelled'))
  const p = await m.propose({ message: '서버 이전 계획은 취소했어', turn: TURN })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done'); assert.equal(engineCalls, 0)
  assert.equal(snap(store.readGraph(), FUTURE).status, 'cancelled')
  const fresh = fixture(t).store
  const make2 = client => createMembrainOntology({ enabled: () => true, store: () => fresh, client, writeText })
  assert.equal((await make2(decisionClient('completed', 'no listed plan')).propose({ message: '점심 뭐 먹지', turn: TURN })).status, 'none')
  const changed = await make2(decisionClient('changed')).propose({ message: '서버 계획이 바뀌었어', turn: TURN })
  assert.deepEqual([changed.status, changed.kind], ['proposal', 'change'])
})

test('flag off: no proposal, no engine, no decision call, no write, no route; the file is unchanged', async t => {
  const { store, dbPath } = fixture(t)
  const before = JSON.stringify(store.readGraph())
  const client = decisionClient(); let engine = 0
  const m = createMembrainOntology({ enabled: () => false, store: () => store, client, writeText: async () => { engine++; return 'x' } })
  assert.deepEqual(await m.propose({ message: MSG, turn: TURN }), { status: 'disabled' })
  assert.deepEqual(m.confirm({ proposalId: 'prop-x', turn: TURN }), { status: 'disabled' })
  assert.deepEqual(await m.revert({ changeId: 'chg-x' }), { status: 'disabled' })
  assert.equal(client.calls.length, 0); assert.equal(engine, 0)
  assert.equal(JSON.stringify(store.readGraph()), before)
  assert.equal(store.changeLog().length, 0)
  assert.equal(userVersion(dbPath), ONTOLOGY_STORE_SCHEMA_VERSION)
  // without the object the handler has no transitions route at all
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const sent = []
  const req = Readable.from([]); Object.assign(req, { method: 'POST', url: '/ontology/transitions/propose', headers: { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token }, socket: { remoteAddress: '127.0.0.1' } })
  await handleOntologyHttp(req, new URL('http://127.0.0.1:39218/ontology/transitions/propose'), { binding, store, send: (s, d) => sent.push([s, d.code]) })
  assert.deepEqual(sent, [[404, 'ONTOLOGY_ROUTE_NOT_FOUND']])
})

test('http: propose → confirm → job → revert through the guarded ontology routes', async t => {
  const { store } = fixture(t)
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const membrain = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient(), writeText: async () => '# t\n\n서버 랙으로 이동 완료' })
  const call = async (method, url, json, headers = {}) => {
    const sent = []
    const req = Readable.from(json ? [Buffer.from(JSON.stringify(json))] : []); Object.assign(req, { method, url, socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token, ...headers } })
    await handleOntologyHttp(req, new URL(`http://127.0.0.1:39218${url}`), { binding, store, membrain, send: (status, data) => sent.push({ status, data }) })
    return sent[0]
  }
  assert.equal((await call('POST', '/ontology/transitions/propose', { message: MSG }, { 'x-egdesk-ontology-token': 'c'.repeat(64) })).status, 403)
  const p = await call('POST', '/ontology/transitions/propose', { message: MSG, turn: TURN })
  assert.equal(p.status, 200); assert.equal(p.data.status, 'proposal')
  assert.equal((await call('GET', '/ontology/transitions/confirm')).status, 404)
  const c = await call('POST', '/ontology/transitions/confirm', { proposalId: p.data.proposalId, turn: TURN })
  assert.equal(c.status, 202)
  await waitJob(membrain, c.data.jobId)
  const j = await call('GET', `/ontology/transitions/jobs/${c.data.jobId}`)
  assert.equal(j.data.status, 'done')
  assert.equal((await call('GET', '/ontology/graph')).data.snapshots.find(s => s.snapshotId === FUTURE).timeSlice, 'present')
  assert.equal((await call('POST', '/ontology/transitions/revert', { changeId: j.data.changeId })).data.status, 'reverted')
  assert.equal(snap(store.readGraph(), FUTURE).timeSlice, 'future')
})

test('helpers: narrative check and prompt', () => {
  assert.deepEqual(checkNarrative('  hi  '), { text: 'hi' })
  assert.equal(checkNarrative(5).reason, 'engine_no_text')
  assert.match(narrativePrompt({ message: 'm', plannedTitle: 'P', plannedBody: 'pb', currentTitle: 'C', currentBody: 'cb' }), /\[planned page: P\]\npb/)
})

const CHANGE_MSG = '서버 랙 말고 NAS로 가기로 했어'
const futureText = g => body(g, FUTURE)

test('L72 store: change rewrites only the planned text in place, keeps the old text in the log, reverts exactly', t => {
  const { store, dbPath } = fixture(t)
  const g0 = store.readGraph(), before = JSON.stringify(g0)
  const c = store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# whatever\n\nNAS로 간다.', provenance: { confirmationId: 'c' }, expectedGraphHash: store.status().graphHash })
  const g = store.readGraph()
  assert.equal(c.kind, 'change')
  assert.equal(futureText(g), `# ${g0.nodes.find(n => n.id === snap(g0, FUTURE).id).label}\n\nNAS로 간다.`)
  assert.deepEqual(snap(g, FUTURE), snap(g0, FUTURE), 'snapshot record (id, slice, status, label) is untouched')
  assert.equal(JSON.stringify(g.snapshots.find(s => s.snapshotId === PRESENT)), JSON.stringify(g0.snapshots.find(s => s.snapshotId === PRESENT)))
  assert.equal(body(g, PRESENT), body(g0, PRESENT), 'the present is untouched')
  assert.equal(g.membrainLog[0].changes.length, 1)
  assert.equal(g.membrainLog[0].changes[0].before.body, body(g0, FUTURE), 'the previous text is kept')
  assert.deepEqual(store.integrity(), { ok: true, issues: [] })
  assert.equal(userVersion(dbPath), ONTOLOGY_STORE_SCHEMA_VERSION)
  store.revertChange(c.changeId)
  const back = store.readGraph(); delete back.membrainLog
  const orig = JSON.parse(before); delete orig.membrainLog
  assert.equal(JSON.stringify(back), JSON.stringify(orig))
  assert.throws(() => store.revertChange(c.changeId), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
})

test('L72 store: change refuses bad text, a non-plan target, a missing id and a stale hash, and writes nothing', t => {
  const { store } = fixture(t)
  const before = JSON.stringify(store.readGraph())
  const ok = { kind: 'change', snapshotId: FUTURE, body: 'x', provenance: { confirmationId: 'c' } }
  for (const bad of [{ body: '' }, { body: '  ' }, { body: undefined }, { body: 'x'.repeat(20001) }, { body: 'a\0b' }, { provenance: {} }, { provenance: undefined }])
    assert.throws(() => store.applySnapshotTransition({ ...ok, ...bad }), e => e.code === 'INVALID_ONTOLOGY_CHANGE')
  assert.throws(() => store.applySnapshotTransition({ ...ok, snapshotId: PRESENT }), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
  assert.throws(() => store.applySnapshotTransition({ ...ok, snapshotId: 'nope' }), e => e.code === 'ONTOLOGY_CHANGE_REFUSED')
  assert.throws(() => store.applySnapshotTransition({ ...ok, expectedGraphHash: 'f'.repeat(64) }), e => e.code === 'ONTOLOGY_CHANGED_SINCE')
  assert.equal(JSON.stringify(store.readGraph()), before)
  // revert refuses when the text was changed after (rows no longer hold what the change wrote)
  const c = store.applySnapshotTransition(ok)
  store.applySnapshotTransition({ ...ok, body: 'y', provenance: { confirmationId: 'c2' } })
  assert.throws(() => store.revertChange(c.changeId), e => e.code === 'ONTOLOGY_CHANGED_SINCE')
})

test('L72 job: a changed plan is proposed with the fixed sentence, writes nothing until confirmed, then the fake engine rewrites it', async t => {
  const { store } = fixture(t)
  const prompts = []
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient('changed'), writeText: async ({ prompt, turn }) => { prompts.push({ prompt, turn }); return '# x\n\n서버 대신 NAS를 도입한다.' } })
  const before = JSON.stringify(store.readGraph())
  const p = await m.propose({ message: CHANGE_MSG, turn: TURN })
  assert.deepEqual([p.status, p.kind], ['proposal', 'change'])
  assert.equal(p.confirmText, MEMBRAIN_CHANGE_TEXT.confirm('회사 서버 · 미래'))
  assert.equal(p.confirmText, '"회사 서버 · 미래" 계획을 이번 대화 내용으로 고칠까요? 지금 계획은 되돌릴 수 있게 기록해 둡니다.')
  assert.equal(JSON.stringify(store.readGraph()), before); assert.equal(prompts.length, 0)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done'); assert.equal(job.kind, 'change')
  assert.match(prompts[0].prompt, /still a plan/); assert.match(prompts[0].prompt, /NAS로 가기로/)
  const g = store.readGraph()
  assert.equal(snap(g, FUTURE).timeSlice, 'future'); assert.equal(snap(g, FUTURE).status, 'planned')
  assert.equal(futureText(g), '# 회사 서버 · 미래\n\n서버 대신 NAS를 도입한다.')
  assert.equal(g.membrainLog[0].provenance.proposalId, p.proposalId)
  assert.equal(JSON.stringify(g).includes(CHANGE_MSG), false)
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(JSON.stringify(store.readGraph().nodes), JSON.stringify(JSON.parse(before).nodes))
})

test('L72 job: engine failures, bad text and a changed ontology write nothing for a change', async t => {
  const cases = [['engine_unavailable', async () => null], ['engine_failed', async () => { throw new Error('boom') }], ['engine_empty', async () => '  '],
    ['engine_text_rejected', async () => '[1]'], ['engine_text_rejected', async () => 'x'.repeat(9000)]]
  for (const [reason, writeText] of cases) {
    const { store } = fixture(t)
    const before = JSON.stringify(store.readGraph())
    const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient('changed'), writeText })
    const p = await m.propose({ message: CHANGE_MSG, turn: TURN })
    const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
    assert.deepEqual([job.status, job.reason], ['failed', reason]); assert.equal(JSON.stringify(store.readGraph()), before)
  }
  const { store } = fixture(t)
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient('changed'), writeText: async () => '# t\n\ntext' })
  const p = await m.propose({ message: CHANGE_MSG, turn: TURN })
  store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: { confirmationId: 'other' } })
  assert.equal((await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)).reason, 'ontology_changed')
})

test('L72 flag off: a changed report makes no proposal, engine call or write', async t => {
  const { store } = fixture(t)
  const before = JSON.stringify(store.readGraph()); const client = decisionClient('changed'); let engine = 0
  const m = createMembrainOntology({ enabled: () => false, store: () => store, client, writeText: async () => { engine++; return 'x' } })
  assert.deepEqual(await m.propose({ message: CHANGE_MSG, turn: TURN }), { status: 'disabled' })
  assert.equal(client.calls.length, 0); assert.equal(engine, 0); assert.equal(JSON.stringify(store.readGraph()), before)
})

test('L72 http: changed plan goes propose → confirm → job → revert through the same routes', async t => {
  const { store } = fixture(t)
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const membrain = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient('changed'), writeText: async () => '# t\n\nNAS로 변경' })
  const call = async (method, url, json) => {
    const sent = []
    const req = Readable.from(json ? [Buffer.from(JSON.stringify(json))] : []); Object.assign(req, { method, url, socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token } })
    await handleOntologyHttp(req, new URL(`http://127.0.0.1:39218${url}`), { binding, store, membrain, send: (status, data) => sent.push({ status, data }) })
    return sent[0]
  }
  const p = await call('POST', '/ontology/transitions/propose', { message: CHANGE_MSG, turn: TURN })
  assert.deepEqual([p.status, p.data.status, p.data.kind], [200, 'proposal', 'change'])
  const c = await call('POST', '/ontology/transitions/confirm', { proposalId: p.data.proposalId, turn: TURN })
  assert.equal(c.status, 202); await waitJob(membrain, c.data.jobId)
  const j = await call('GET', `/ontology/transitions/jobs/${c.data.jobId}`)
  assert.equal(j.data.status, 'done')
  assert.match((await call('GET', '/ontology/graph')).data.nodes.find(n => n.id === snap(store.readGraph(), FUTURE).id).body, /NAS로 변경/)
  assert.equal((await call('POST', '/ontology/transitions/revert', { changeId: j.data.changeId })).data.status, 'reverted')
  assert.doesNotMatch(futureText(store.readGraph()), /NAS로 변경/)
})

test('round j iso: the decision model reads each open plan with the labels its snapshot holds; an unsure answer returns its receipt and writes nothing', async t => {
  const { store } = fixture(t)
  const graph = store.readGraph()
  assert.match(planDescription(graph, FUTURE), /^Planned snapshot holds: 회사 서버, .*서버랙.*Windows OS/)
  assert.equal(planDescription(graph, 'nope@future'), '')
  assert.equal(planDescription(null, FUTURE), '')
  const client = decisionClient()
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client, writeText: async () => 'x' })
  await m.propose({ message: MSG, turn: TURN })
  const planQ = client.calls[0].questions.find(q => q.name === 'plan')
  const option = planQ.choices.find(c => c.value === '회사 서버 · 미래')
  assert.match(option.description, /서버랙/)
  const before = JSON.stringify(store.readGraph())
  const unsure = { decide: async request => { const answers = Object.create(null)
    for (const q of request.questions) answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래', 0.5) : choice('completed')
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
  const out = await createMembrainOntology({ enabled: () => true, store: () => store, client: unsure, writeText: async () => 'x' }).propose({ message: MSG, turn: TURN })
  assert.equal(out.status, 'uncertain')
  assert.equal(out.receipt.useCase, 'timeline.transition')
  assert.equal(out.receipt.plan.state !== 'accepted' || out.receipt.kind.state !== 'accepted', true)
  assert.equal(JSON.stringify(store.readGraph()), before)
})

test('review: a turn whose change is logged and not reverted is answered from the log (no decision call, no second confirmation); another conversation cannot confirm it', async t => {
  const { store } = fixture(t)
  const client = decisionClient()
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client, writeText: async () => '서버 랙에서 Windows 가상 OS로 돌아간다.' })
  const p = await m.propose({ message: MSG, turn: TURN })
  assert.equal(p.status, 'proposal')
  assert.deepEqual(m.confirm({ proposalId: p.proposalId, turn: { conversationId: 'other', runId: 'r9', answerId: 'other/r9' } }), { status: 'turn_mismatch' })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done')
  const calls = client.calls.length
  const again = await m.propose({ message: MSG, turn: TURN })
  assert.deepEqual(again, { status: 'applied', changeId: job.changeId })
  assert.equal(client.calls.length, calls, 'no decision call for a logged turn')
  const other = await m.propose({ message: '서버 이전 계획은 취소했어', turn: { conversationId: 'c1', runId: 'r2', answerId: 'c1/r2' } }) // a different report still asks
  assert.notEqual(other.status, 'applied')
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal((await m.propose({ message: MSG, turn: TURN })).status, 'proposal', 'a reverted change can be proposed again')
})

test('review: another member run answering the same person message is answered from the log too; a different message still asks', async t => {
  const { store } = fixture(t)
  const client = decisionClient()
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client, writeText: async () => '서버 랙에서 Windows 가상 OS로 돌아간다.' })
  const p = await m.propose({ message: MSG, turn: TURN })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done')
  const calls = client.calls.length
  // a completed plan is no longer open, so another member's run of the same message proposes nothing and asks no decision model
  assert.deepEqual(await m.propose({ message: MSG, turn: { conversationId: 'c2', runId: 'r7', answerId: 'c2/r7' } }), { status: 'skipped', reason: 'no_open_plans' })
  assert.equal(client.calls.length, calls)
  assert.notEqual((await m.propose({ message: '서버 이전 계획은 취소했어', turn: { conversationId: 'c2', runId: 'r8', answerId: 'c2/r8' } })).status, 'applied')
})

test('second review: the same short sentence about another plan still asks; the same message on the same plan is answered from the log', async t => {
  const { store } = fixture(t)
  const changed = decisionClient('changed')
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client: changed, writeText: async () => 'NAS로 옮길 계획이다. 아직 옮기지 않았다.' })
  const p = await m.propose({ message: '끝났어', turn: TURN })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: TURN }).jobId)
  assert.equal(job.status, 'done')
  const sameOther = await m.propose({ message: '끝났어', turn: { conversationId: 'c2', runId: 'r7', answerId: 'c2/r7' } })
  assert.deepEqual(sameOther, { status: 'applied', changeId: job.changeId }, 'same message, same plan (a second Board Thread member)')
  const graph = store.readGraph()
  const other = createMembrainOntology({ enabled: () => true, store: () => store, client: decisionClient('changed', '없는 계획'), writeText: async () => 'x' })
  assert.notEqual((await other.propose({ message: '끝났어', turn: { conversationId: 'c3', runId: 'r1', answerId: 'c3/r1' } })).status, 'applied', 'not tied to that plan: asks as usual')
  assert.equal(JSON.stringify(store.readGraph()), JSON.stringify(graph))
})
