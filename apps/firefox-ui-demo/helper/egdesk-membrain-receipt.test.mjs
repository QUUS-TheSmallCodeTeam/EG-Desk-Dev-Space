import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { MEMBRAIN_AUTO_TEXT, autoSummary } from './egdesk-membrain-auto.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { createMembrainController } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Persisted receipts of automatic records (flag EGDESK_MEMBRAIN_AUTO). Fake client, fake writer, fake fetch; made-up sentences.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
function conceptsOnly() {
  const g = clone(seedGraph); const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id)); const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const RECORD = 'OO 서버는 지금 3번 랙에 있다'
const CANCEL = 'OO 기록 취소해줘'
const turnN = (n, conversationId = 'c1') => ({ conversationId, runId: `r${n}`, answerId: `a${n}` })
const client = { decide: async request => {
  const answers = Object.create(null)
  for (const q of request.questions) {
    if (q.name === 'membrain_correction') answers[q.name] = choice(request.input.includes(CANCEL) ? 'cancel' : 'keep')
    else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(request.input.startsWith(`Message:\n${RECORD}`) ? 'fact' : 'other')
    else if (q.name === 'membrain_fact_target') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v !== '목록에 없음'))
    else if (q.name === 'statement') answers.statement = choice('neither')
    else answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
  }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
function fixture(t, { auto = true } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-receipt-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, ...(auto ? { auto: () => true } : {}), store: () => store, client, writeText: async () => `${RECORD}.` })
  return { store, m }
}
const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
async function httpGet(store, m, url) {
  const sent = []
  const req = { method: 'GET', url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token } }
  await handleOntologyHttp(req, new URL(`http://127.0.0.1:39218${url}`), { binding, store, membrain: m, send: (status, data) => sent.push({ status, data }) })
  return sent.at(-1)
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }

test('1: after an automatic record, reading again gives the receipt on the same answerId', async t => {
  const { m, store } = fixture(t)
  const p = await m.propose({ message: RECORD, turn: turnN(1) }); await waitJob(m, p.jobId)
  const got = await m.receipts({ conversationId: 'c1' })
  assert.equal(got.receipts.length, 1)
  const [row] = got.receipts
  const viaHttp = await httpGet(store, m, '/ontology/transitions/receipts?conversationId=c1')
  assert.equal(viaHttp.status, 200); assert.deepEqual(viaHttp.data, got, 'the guarded route returns the same lines')
  assert.equal(row.answerId, 'a1'); assert.equal(row.runId, 'r1'); assert.equal(row.state, 'recorded')
  // Round n: the line is made of what the change log stored (known only after the write), so the finished job carries it; the propose-time line is only the stand-in before that
  assert.equal(row.text, m.job(p.jobId).receiptText, 'the same words as the live receipt of the finished job')
  assert.equal(row.text, MEMBRAIN_AUTO_TEXT.recorded(`${p.title} · 사실`))
})

test('2: after a revert the state is reverted, with the 되돌림 wording and no buttons field', async t => {
  const { m } = fixture(t)
  const p = await m.propose({ message: RECORD, turn: turnN(1) }); const job = await waitJob(m, p.jobId)
  const r = await m.propose({ message: CANCEL, turn: turnN(2) }); assert.equal(r.status, 'reverted')
  const [row] = (await m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(row.changeId, job.changeId); assert.equal(row.state, 'reverted'); assert.equal(row.answerId, 'a1')
  assert.match(row.text, /^기록을 되돌렸습니다: /)
  // Round n: the reverted line names the stored record, not the person's sentence (was autoSummary({ title, kind, message }))
  assert.equal(row.text, MEMBRAIN_AUTO_TEXT.undone(`${p.title} · 사실`)); assert.equal(row.text.includes(RECORD), false)
  assert.equal(typeof autoSummary, 'function')
  assert.equal('buttons' in row, false)
})

test('3: AUTO off - receipts() is null, the route is unknown, propose is unchanged, the log row has no auto fields', async t => {
  const { m, store } = fixture(t, { auto: false })
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.auto, undefined); assert.equal(p.receiptText, undefined)
  assert.equal(await m.receipts({ conversationId: 'c1' }), null)
  const off = await httpGet(store, m, '/ontology/transitions/receipts?conversationId=c1')
  assert.equal(off.status, 404, 'unknown route without the flag'); assert.equal(off.data.code, 'ONTOLOGY_ROUTE_NOT_FOUND')
  const j = m.confirm({ proposalId: p.proposalId, turn: turnN(1) }); await waitJob(m, j.jobId)
  const row = store.readGraph().membrainLog.at(-1)
  assert.equal(row.provenance.auto, undefined); assert.equal(row.provenance.autoSummary, undefined)
})

test('4: another conversation never shows these receipts', async t => {
  const { m } = fixture(t)
  const p1 = await m.propose({ message: RECORD, turn: turnN(1, 'c1') }); await waitJob(m, p1.jobId)
  assert.deepEqual((await m.receipts({ conversationId: 'c2' })).receipts, [])
  assert.deepEqual((await m.receipts({ conversationId: '' })).receipts, [])
  assert.equal((await m.receipts({ conversationId: 'c1' })).receipts.length, 1)
})

test('5: the controller loads once per conversation, draws by answerId, shows a reverted one, and survives a new controller (restart)', async () => {
  const calls = []
  const rows = { c1: [{ changeId: 'x1', answerId: 'a1', runId: 'r1', state: 'recorded', text: '온톨로지에 기록했어요: OO' }, { changeId: 'x2', answerId: 'a3', runId: 'r3', state: 'reverted', text: '기록을 되돌렸어요: PP' }] }
  const fetchFake = async (url, init) => {
    calls.push(String(url))
    if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    const conv = decodeURIComponent(String(url).split('conversationId=')[1] || '')
    return { ok: true, json: async () => ({ status: 'ok', receipts: rows[conv] || [] }) }
  }
  let drawn = 0
  const make = () => createMembrainController({ fetch: fetchFake, invalidate: () => { drawn += 1 }, sleep: async () => {} })
  const c = make()
  assert.equal(c.receiptFor('c1', 'a1'), null, 'first draw: nothing yet, a load starts')
  await new Promise(r => setTimeout(r, 20))
  assert.equal(c.receiptFor('c1', 'a1').text, '온톨로지에 기록했어요: OO'); assert.equal(c.receiptFor('c1', 'a1').state, 'recorded')
  assert.equal(c.receiptFor('c1', 'a3').state, 'reverted')
  assert.equal(c.receiptFor('c1', 'a2'), null, 'an answer without a record shows nothing')
  assert.equal(c.receiptFor('c2', 'a1'), null, 'another conversation does not see them')
  await new Promise(r => setTimeout(r, 20))
  assert.equal(c.receiptFor('c2', 'a1'), null)
  assert.equal(calls.filter(u => u.includes('receipts?conversationId=c1')).length, 1, 'one read per conversation')
  assert.ok(drawn >= 1)
  const restarted = make(); restarted.receiptFor('c1', 'a1'); await new Promise(r => setTimeout(r, 20))
  assert.equal(restarted.receiptFor('c1', 'a1').text, '온톨로지에 기록했어요: OO', 'a new window reads the same lines from the log')
})

test('6: a failed read retries later, never loops, and the surface wiring is flag-gated', async () => {
  let t = 1000, fail = true, reads = 0
  const fetchFake = async url => {
    if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    reads += 1
    if (fail) throw new Error('down')
    return { ok: true, json: async () => ({ status: 'ok', receipts: [{ answerId: 'a1', state: 'recorded', text: 'T' }] }) }
  }
  const c = createMembrainController({ fetch: fetchFake, now: () => t })
  c.receiptFor('c1', 'a1'); await new Promise(r => setTimeout(r, 20))
  c.receiptFor('c1', 'a1'); await new Promise(r => setTimeout(r, 20)); assert.equal(reads, 1, 'no retry before the wait')
  t += 6000; fail = false; c.receiptFor('c1', 'a1'); await new Promise(r => setTimeout(r, 20))
  assert.equal(c.receiptFor('c1', 'a1').text, 'T')
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /message\.role === 'assistant' && message\.answerId && message\.conversationId && codex\.membrainOntologyUi === true/)
  // AUTO off: the bridge answers 404 once; the window never asks again and draws nothing
  let off = 0
  const fetch404 = async url => (String(url).startsWith('chrome://') ? { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) } : (off += 1, { ok: false, status: 404, json: async () => ({}) }))
  const c404 = createMembrainController({ fetch: fetch404, now: () => t })
  c404.receiptFor('c1', 'a1'); await new Promise(r => setTimeout(r, 20)); t += 60000
  assert.equal(c404.receiptFor('c1', 'a1'), null); await new Promise(r => setTimeout(r, 20)); assert.equal(off, 1)
})
