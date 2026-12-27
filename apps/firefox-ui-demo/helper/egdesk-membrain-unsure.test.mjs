import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { CREATE_NONE } from './egdesk-membrain-create.mjs'

const message = '참고로 물류팀 주간 회의는 매주 화요일 오전 10시야.'
const turn = { conversationId: 'conversation', runId: 'run', answerId: 'answer' }
const choice = (value, probability) => ({ type: 'choice', choice: value, confidence: probability, probabilities: [{ value, probability }] })
function setup(t, { auto = true, unsure = true, value = 'plan', write = null, shut = () => false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mb-unsure-')), store = openOntologyStore({ dbPath: join(dir, 'test.sqlite') })
  store.importGraph({ schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], nodeCount: 0, edgeCount: 0 })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const calls = [], time = { at: Date.now() }
  const m = createMembrainOntology({ enabled: true, createEnabled: true, planTime: true, auto, unsure, now: () => time.at, store: () => (shut() ? null : store),
    client: { decide: async req => { calls.push(req); return { answers: Object.fromEntries(req.questions.map(q => [q.name, q.name === 'statement' ? choice(value, 0.664) : choice(q.name === 'subject' ? CREATE_NONE : q.choices?.[0]?.value || 'none', 1)])), usage: null } } },
    writeText: async () => write?.() ?? JSON.stringify({ subject: '물류팀 회의', time_expression: '매주 화요일 오전 10시', components: [{ name: '주간 일정', kind: 'hardware', parent: null, relation: 'runs_on', use: null }], links: [], body: '# 물류팀 회의\n\n' + message }) })
  return { m, store, calls, time }
}
async function post(m, token, overrides = {}) {
  const url = new URL('http://127.0.0.1:39218/ontology/transitions/keep'), binding = { token: 'a'.repeat(64), profileId: 'b'.repeat(64) }
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ token }))]), { method: 'POST', url: url.pathname, headers: { host: url.host, 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token, ...overrides }, socket: { remoteAddress: '127.0.0.1' } })
  let sent
  await handleOntologyHttp(req, url, { binding, membrain: m, send: (status, body) => { sent = { status, body } } })
  return sent
}
test('uncertain asks nothing extra; authenticated keep forces only statement and runs the ordinary auto job once', async t => {
  const { m, store, calls } = setup(t), baseline = setup(t, { unsure: false })
  const plain = await baseline.m.propose({ message, turn }), { unsure, ...answer } = await m.propose({ message, turn })
  assert.deepEqual(answer, plain); assert.equal(plain.status, 'uncertain'); assert.deepEqual(calls, baseline.calls)
  assert.equal(unsure.value, 'plan'); assert.match(unsure.token, /^[\da-f-]{36}$/); assert.equal(store.readGraph().membrainLog?.length || 0, 0)
  assert.equal((await post(m, unsure.token, { 'x-egdesk-ontology-token': '' })).status, 403)
  assert.equal((await post(m, unsure.token, { 'x-egdesk-ontology-profile': '' })).status, 409)
  const before = calls.length, [one, two] = await Promise.all([post(m, unsure.token), post(m, unsure.token)])
  assert.deepEqual([one.status, two.status].sort(), [200, 404]); const kept = (one.status === 200 ? one : two).body
  assert.equal(kept.auto, true); assert.equal(kept.receipt.statement.confidence, 1); assert.equal(kept.receipt.statement.value, 'plan')
  assert.ok(calls.length > before, 'follow-up time question goes to the client'); assert.ok(calls.slice(before).every(req => req.questions.every(q => q.name !== 'statement')))
  for (let i = 0; i < 100 && m.job(kept.jobId)?.status === 'running'; i++) await new Promise(r => setTimeout(r, 5))
  assert.equal(m.job(kept.jobId)?.status, 'done', JSON.stringify(m.job(kept.jobId))); const [row] = store.readGraph().membrainLog
  assert.equal(row.provenance.auto, true); assert.equal(row.provenance.kept, true); assert.deepEqual(row.provenance.turn, turn)
  assert.equal((await m.receipts({ conversationId: turn.conversationId })).receipts.length, 1)
})
test('50 memory-only offers; oldest eviction, expiry at 30 minutes, no record for missing handles', async t => {
  const { m, calls, time, store } = setup(t); const tokens = []
  for (let n = 0; n < 51; n++) tokens.push((await m.propose({ message, turn })).unsure.token)
  assert.equal(new Set(tokens).size, 51); const before = calls.length
  assert.equal((await post(m, tokens[0])).status, 404); time.at += 30 * 60_000
  assert.equal((await post(m, tokens[50])).status, 404); assert.equal((await post(m, 'unknown')).status, 404)
  assert.equal(calls.length, before); assert.equal(store.readGraph().membrainLog?.length || 0, 0)
})
test('both flags required for route and offer; neither is not a recordable kind', async t => {
  for (const flags of [{ auto: false }, { unsure: false }]) {
    const { m } = setup(t, flags); assert.equal((await m.propose({ message, turn })).unsure, undefined)
    assert.equal((await post(m, 'unknown')).body.code, 'ONTOLOGY_ROUTE_NOT_FOUND')
  }
  assert.equal((await setup(t, { value: 'neither' }).m.propose({ message, turn })).unsure, undefined)
})
const settled = async (m, jobId) => { for (let i = 0; i < 200 && m.job(jobId)?.status === 'running'; i++) await new Promise(r => setTimeout(r, 5)); return m.job(jobId) }
test('a record that failed leaves the offer open: the same press later keeps it once, and what was kept is not offered again', async t => {
  let engine = 'down'
  const { m, store } = setup(t, { write: () => { if (engine === 'down') throw new Error('engine') } }), { token } = (await m.propose({ message, turn })).unsure
  const failed = await settled(m, (await post(m, token)).body.jobId)
  assert.equal(failed.status, 'failed'); assert.equal(failed.retry, true); assert.equal(store.readGraph().membrainLog?.length || 0, 0)
  engine = 'up'
  const [one, two] = await Promise.all([post(m, token), post(m, token)]); assert.deepEqual([one.status, two.status].sort(), [200, 404])
  const done = await settled(m, (one.status === 200 ? one : two).body.jobId); assert.equal(done.status, 'done'); assert.equal('retry' in done, false)
  assert.equal(store.readGraph().membrainLog.length, 1); assert.equal((await post(m, token)).status, 404)
})
test('while the memory cannot be opened the offer stays open and the answer says so; past its 30 minutes it stays closed', async t => {
  let shut = false
  const { m, store, time } = setup(t, { shut: () => shut }), { token } = (await m.propose({ message, turn })).unsure
  shut = true; for (let n = 0; n < 2; n++) assert.deepEqual(await post(m, token), { status: 200, body: { status: 'failed', retry: true } })
  time.at += 30 * 60_000; shut = false; assert.equal((await post(m, token)).status, 404); assert.equal(store.readGraph().membrainLog?.length || 0, 0)
})
test('what is already in the memory for this turn is not offered again', async t => {
  const { m, store } = setup(t), [first, second] = [(await m.propose({ message, turn })).unsure, (await m.propose({ message, turn })).unsure]
  await settled(m, (await post(m, first.token)).body.jobId); assert.equal(store.readGraph().membrainLog.length, 1)
  assert.deepEqual(await post(m, second.token), { status: 200, body: { status: 'failed' } }); assert.equal((await post(m, second.token)).status, 404)
  assert.equal(store.readGraph().membrainLog.length, 1)
})
test('what must not be remembered is not offered again', async t => {
  const { m, store } = setup(t), { token } = (await m.propose({ message, turn })).unsure
  store.applySnapshotCreate = () => { throw Object.assign(new Error('prohibited'), { code: 'MEMORY_PROHIBITED' }) }
  const failed = await settled(m, (await post(m, token)).body.jobId)
  assert.equal(failed.reason, 'memory_prohibited'); assert.equal('retry' in failed, false); assert.equal((await post(m, token)).status, 404)
})
