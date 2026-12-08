import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { AUTO_FORBID, AUTO_FORBID_DO_NOT_RECORD, AUTO_FORBID_INTENT_QUESTION, AUTO_FORBID_NONE, MEMBRAIN_AUTO_TEXT, askMemoryForbid, autoSummary } from './egdesk-membrain-auto.mjs'
import { MEMBRAIN_FLAG_OPTIONS, membrainOptionsFromFlags } from './egdesk-membrain-batch.mjs'
import { chipView, entryFromPropose } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Flag EGDESK_MEMBRAIN_AUTO. Fake decision client and fake writer; made-up sentences, no real data, no real model.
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
const turnN = (n, conversationId = 'c1') => ({ conversationId, runId: `r${n}`, answerId: `a${n}` })
const RECORD = 'OO 서버는 지금 3번 랙에 있다'
const SAYS = { cancel: 'OO 기록 취소해줘', correct: '그건 대상이 틀렸어 다시', keep: '오늘 날씨 어때', other: '다른 얘기' }
function client(state, calls) {
  return { decide: async request => {
    calls.push(request)
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_correction') answers[q.name] = choice(state.correction(request.input), state.confidence ?? 0.95)
      else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(request.input.startsWith(`Message:\n${RECORD}`) ? 'fact' : 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v !== '목록에 없음'))
      else if (q.name === 'statement') answers.statement = choice('neither')
      else answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-auto-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
function make(fx, { auto = true, correction = () => 'keep' } = {}) {
  const calls = [], prompts = []
  const state = { correction }
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, ...(auto ? { auto: () => true } : {}), store: () => fx.store, client: client(state, calls),
    writeText: async ({ prompt }) => { prompts.push(prompt); return `${RECORD}.` } })
  return { m, calls, prompts, state }
}
const corrections = calls => calls.filter(c => c.questions.some(q => q.name === 'membrain_correction'))
const log = fx => fx.store.readGraph().membrainLog ?? []

test('a: on - the proposal is recorded without a click, provenance.auto, the answer carries the receipt', async t => {
  const fx = fixture(t)
  const { m } = make(fx)
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.auto, true); assert.ok(p.jobId)
  assert.equal(p.receiptText, MEMBRAIN_AUTO_TEXT.recorded(autoSummary({ title: p.title, kind: 'fact', message: RECORD })))
  assert.match(p.receiptText, /^기억 지도에 기록했습니다: /)
  const job = await waitJob(m, p.jobId)
  assert.equal(job.status, 'done'); assert.ok(job.changeId)
  const row = log(fx).find(r => r.changeId === job.changeId)
  assert.equal(row.provenance.auto, true); assert.equal(row.provenance.source, 'membrain')
  assert.equal(m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).status, 'running', 'the same confirm path: no second job')
})

test('b: the next message cancels - the change is reverted and the receipt says so; the question holds only the record and the message', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { correction: input => (input.includes(SAYS.cancel) ? 'cancel' : 'keep') })
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  const job = await waitJob(m, p.jobId)
  const r = await m.propose({ message: SAYS.cancel, turn: turnN(2) })
  assert.equal(r.status, 'reverted'); assert.equal(r.receiptText, MEMBRAIN_AUTO_TEXT.reverted); assert.equal(r.changeId, job.changeId)
  assert.ok(log(fx).find(x => x.changeId === job.changeId).revertedAt)
  const asked = corrections(calls)
  assert.equal(asked.length, 1); assert.equal(asked[0].questions.length, 1)
  assert.match(asked[0].input, /Recorded just now:\n- Subject: .+\n- Text: OO 서버는 지금 3번 랙에 있다/)
  assert.match(asked[0].input, new RegExp(`Message:\\n${SAYS.cancel}$`))
  const again = await m.propose({ message: SAYS.cancel, turn: turnN(2) })
  assert.deepEqual(again, r, 'a reload gets the same answer without a second question')
  assert.equal(corrections(calls).length, 1)
})

test('b2: correct - reverted, then the same message is judged anew', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { correction: input => (input.includes(SAYS.correct) ? 'correct' : 'keep') })
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  const job = await waitJob(m, p.jobId)
  const r = await m.propose({ message: SAYS.correct, turn: turnN(2) })
  assert.equal(r.status, 'reverted')
  assert.ok(log(fx).find(x => x.changeId === job.changeId).revertedAt)
  assert.ok(calls.some(c => c.questions.some(q => q.name === 'membrain_fact_kind') && c.input.startsWith(`Message:\n${SAYS.correct}`)), 'the message was judged as a new propose')
})

test('c: keep, or an unsure answer - nothing changes', async t => {
  const fx = fixture(t)
  const { m, state } = make(fx)
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  const job = await waitJob(m, p.jobId)
  const r = await m.propose({ message: SAYS.keep, turn: turnN(2) })
  assert.notEqual(r.status, 'reverted')
  state.correction = () => 'cancel'; state.confidence = 0.5
  const u = await m.propose({ message: SAYS.other, turn: turnN(3) })
  assert.notEqual(u.status, 'reverted')
  assert.equal(log(fx).find(x => x.changeId === job.changeId).revertedAt, undefined)
})

test('d: after 3 human messages there is no correction question', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx)
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  await waitJob(m, p.jobId)
  for (const n of [2, 3, 4]) await m.propose({ message: `질문 ${n}`, turn: turnN(n) })
  assert.equal(corrections(calls).length, 3)
  await m.propose({ message: '질문 5', turn: turnN(5) })
  assert.equal(corrections(calls).length, 3, 'the 4th message after the record is not asked')
  const other = make(fixture(t))
  const q = await other.m.propose({ message: RECORD, turn: turnN(1, 'cA') })
  await waitJob(other.m, q.jobId)
  await other.m.propose({ message: '질문', turn: turnN(2, 'cB') })
  assert.equal(corrections(other.calls).length, 0, 'another conversation is never asked')
})

test('e: off - exactly the old behavior (no auto key, no question, provenance without auto, flag table lists it)', async t => {
  const fx = fixture(t)
  const { m, calls } = make(fx, { auto: false })
  const p = await m.propose({ message: RECORD, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal('auto' in p, false); assert.equal('jobId' in p, false); assert.equal('receiptText' in p, false)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal('auto' in log(fx).find(r => r.changeId === job.changeId).provenance, false)
  await m.propose({ message: SAYS.cancel, turn: turnN(2) })
  assert.equal(corrections(calls).length, 0)
  assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_AUTO, 'auto')
  assert.equal(membrainOptionsFromFlags({ EGDESK_MEMBRAIN_AUTO: 'on' }).options.auto(), true)
})

test('f: the chip is a one-line receipt without buttons; an old-style proposal stays a question', () => {
  const auto = entryFromPropose({ status: 'proposal', auto: true, jobId: 'j1', proposalId: 'p1', confirmText: 'x', receiptText: MEMBRAIN_AUTO_TEXT.recorded('OO') })
  assert.deepEqual(auto, { status: 'auto', jobId: 'j1', text: '기억 지도에 기록했습니다: OO' })
  assert.equal(chipView(auto), null, 'nothing shows while the job runs')
  const receipt = entryFromPropose({ status: 'reverted', receiptText: MEMBRAIN_AUTO_TEXT.reverted })
  assert.deepEqual(chipView(receipt), { text: '방금 기록을 되돌렸습니다', tone: 'done', buttons: [] })
  assert.deepEqual(chipView({ status: 'receipt', text: auto.text }), { text: '기억 지도에 기록했습니다: OO', tone: 'done', buttons: [] })
  const ask = entryFromPropose({ status: 'proposal', proposalId: 'p2', confirmText: '기록할까요?' })
  assert.deepEqual(chipView(ask).buttons.map(b => b.id), ['confirm', 'dismiss'])
})

test('g: askMemoryForbid exposes 3-way intent (none first, forbid, do_not_record), short-circuits do_not_record without Step 2, and excludes screen/UI undo', async () => {
  assert.equal(AUTO_FORBID_NONE, 'none')
  assert.equal(AUTO_FORBID, 'forbid')
  assert.equal(AUTO_FORBID_DO_NOT_RECORD, 'do_not_record')
  assert.ok(AUTO_FORBID_INTENT_QUESTION.includes('screen or UI undo'))
  assert.ok(AUTO_FORBID_INTENT_QUESTION.includes('do_not_record'))

  const facts = [{ id: 'f1', label: '서버', aboutLabel: '회사 서버', displayText: '점검 중', rawText: '점검 중' }]
  const calls = []
  const makeForbidClient = picked => ({
    decide: async req => {
      calls.push(req)
      const q = req.questions[0]
      if (q.name === 'membrain_forbid_intent') return { answers: { [q.name]: choice(picked) }, usage: USAGE }
      return { answers: { [q.name]: choice(q.choices[1]?.value ?? q.choices[0].value) }, usage: USAGE }
    },
  })

  // MB9: do_not_record returns immediately without Step 2 target lookup
  const dnr = await askMemoryForbid({
    message: '회사 서버 임시 점검 코드는 9981인데 이건 절대 기억하지 마',
    facts,
    client: makeForbidClient(AUTO_FORBID_DO_NOT_RECORD),
  })
  assert.equal(dnr.status, 'do_not_record')
  assert.equal(dnr.target, undefined)
  assert.equal(dnr.receipt?.intent?.value, 'do_not_record')
  assert.equal(calls.length, 1, 'do_not_record must not invoke Step 2 membrain_forbid_target')
  const sent = calls[0].questions[0]
  assert.deepEqual(sent.choices.map(c => c.value), ['none', 'forbid', 'do_not_record'])
  assert.ok(sent.choices[0].description.includes('screen or UI action'))
  assert.ok(sent.choices[2].description.includes('not to remember, save, store, or record'))

  // MB7: UI layout undo routes to none with 1 model call (no keyword short-circuit, no Step 2)
  calls.length = 0
  const uiUndo = await askMemoryForbid({
    message: '방금 옮긴 거 되돌려줘',
    facts,
    client: makeForbidClient(AUTO_FORBID_NONE),
  })
  assert.equal(uiUndo.status, 'none')
  assert.equal(calls.length, 1)

  // Existing forbid path still runs Step 2 target selection
  calls.length = 0
  const existing = await askMemoryForbid({
    message: '회사 서버 점검 기억 삭제해줘',
    facts,
    client: makeForbidClient(AUTO_FORBID),
  })
  assert.equal(existing.status, 'forbid')
  assert.equal(existing.target?.id, 'f1')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].questions[0].name, 'membrain_forbid_target')

  // UI chip mapper treats forbid_do_not_record as silent none even when unsure is enabled
  assert.deepEqual(entryFromPropose({ status: 'none', reason: 'forbid_do_not_record', receipt: dnr.receipt }, true), { status: 'none' })
})
