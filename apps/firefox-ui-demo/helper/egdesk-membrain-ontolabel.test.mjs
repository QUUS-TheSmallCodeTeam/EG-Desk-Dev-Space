// Round n (lane ONTOLABEL, flag EGDESK_MEMBRAIN_AUTO only): the receipt's name tag of a single fact is made of the closed values its judgment chose (kept in the row's provenance),
// the tooltip carries the whole recorded text. Made-up names and sentences; fake client, fake writer, fake DOM, a real store in a temp directory.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { JUDGED_KINDS, MEMBRAIN_AUTO_TEXT, RECEIPT_DETAIL_CHARS, RECEIPT_OWN_WORDS_CHARS, judgedOf, recordDetail, recordSummary } from './egdesk-membrain-auto.mjs'
import { createMembrainController, placeReceipts, receiptLines } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const sha = value => createHash('sha256').update(String(value)).digest('hex')
const SAID = '참고로 가나 계측이라는 업체와 이번 달부터 거래를 시작했어.'
const factNode = (id, label, about, value) => ({ collection: 'nodes', key: id, record: { id, label, type: 'fact', about, value } })
const thingNode = (id, label) => ({ collection: 'nodes', key: id, record: { id, label, type: 'concept_handle' } })
const rowOf = (judged, { made = true, value = SAID, scope } = {}) => ({ kind: 'fact_note', provenance: { messageHash: sha(SAID), ...(judged ? { judged } : {}), ...(scope ? { scope } : {}) },
  added: [...(made ? [thingNode('t1', '가나 계측')] : []), factNode('f1', '가나 계측 · 사실', 't1', value)] })
const graph = { nodes: [{ id: 't1', label: '가나 계측' }] }

test('1: closed judgment values → name tag; every tag is one constant; the sentence is never in the line', () => {
  assert.deepEqual(Object.keys(MEMBRAIN_AUTO_TEXT.judged), [...JUDGED_KINDS])
  assert.equal(recordSummary(rowOf({ kind: 'fact', thing: 'new' }), { hash: sha }), '가나 계측 · 새 대상 · 사실')
  assert.equal(recordSummary(rowOf({ kind: 'fact', thing: 'listed' }, { made: false }), { hash: sha, graph }), '가나 계측 · 사실')
  assert.equal(recordSummary(rowOf({ kind: 'changed', thing: 'listed' }, { made: false }), { hash: sha, graph }), '가나 계측 · 바뀐 값')
  assert.equal(recordSummary(rowOf({ kind: 'guide', thing: 'new' }), { hash: sha }), '가나 계측 · 새 대상 · 지침')
  assert.equal(recordSummary(rowOf({ kind: 'guide', thing: 'listed' }, { made: false }), { hash: sha, graph }), '가나 계측 · 지침')
  for (const kind of JUDGED_KINDS) for (const thing of ['new', 'listed']) assert.equal(recordSummary(rowOf({ kind, thing }), { hash: sha }).includes('참고로'), false)
  assert.equal(MEMBRAIN_AUTO_TEXT.recorded(recordSummary(rowOf({ kind: 'fact', thing: 'new' }), { hash: sha })), '기억 지도에 기록했습니다: 가나 계측 · 새 대상 · 사실')
  assert.equal(MEMBRAIN_AUTO_TEXT.undone(recordSummary(rowOf({ kind: 'changed', thing: 'listed' }), { hash: sha })), '기록을 되돌렸습니다: 가나 계측 · 바뀐 값')
})

test('2: no value, an unknown value or an Agent\'s own record → the line is exactly the earlier one (the stored label)', () => {
  const before = recordSummary(rowOf(null), { hash: sha })
  assert.equal(before, '가나 계측 · 사실')
  for (const judged of [{}, { kind: 'fact' }, { thing: 'new' }, { kind: 'trade_started', thing: 'new' }, { kind: 'fact', thing: 'maybe' }, 'fact', 7])
    assert.equal(recordSummary(rowOf(judged), { hash: sha }), before)
  assert.equal(judgedOf({ kind: 'trade_started', thing: 'new' }), null); assert.equal(judgedOf(), null)
  const mine = rowOf({ kind: 'changed', thing: 'new' }, { scope: 'agent' }); mine.added[1].record.label = '가나 계측 · 사실 (조사 담당)'
  assert.equal(recordSummary(mine, { hash: sha }), '가나 계측 · 사실 (조사 담당)')
  // a value that is not the person's own sentence keeps "name: value", with or without judged values
  assert.equal(recordSummary(rowOf({ kind: 'fact', thing: 'new' }, { value: '거래 시작(이번 달)' }), { hash: sha }), '가나 계측: 거래 시작(이번 달)')
})

test('3: own words in the line are off by default; the compared variant shows short own words as "name: words", long ones keep the tag', () => {
  assert.equal(RECEIPT_OWN_WORDS_CHARS, 0)
  const short = '이번 달부터 거래 시작'
  const row = { ...rowOf({ kind: 'fact', thing: 'new' }, { value: short }), provenance: { messageHash: sha(short), judged: { kind: 'fact', thing: 'new' } } }
  assert.equal(recordSummary(row, { hash: sha }), '가나 계측 · 새 대상 · 사실')
  assert.equal(recordSummary(row, { hash: sha, ownWordsChars: 40 }), '가나 계측 · 새 대상: 이번 달부터 거래 시작')
  assert.equal(recordSummary({ ...row, provenance: { messageHash: sha(short) } }, { hash: sha, ownWordsChars: 40 }), '가나 계측: 이번 달부터 거래 시작')
  const long = '가'.repeat(41)
  assert.equal(recordSummary({ ...rowOf({ kind: 'fact', thing: 'new' }, { value: long }), provenance: { messageHash: sha(long), judged: { kind: 'fact', thing: 'new' } } }, { hash: sha, ownWordsChars: 40 }), '가나 계측 · 새 대상 · 사실')
})

test('4: tooltip text: the whole stored text per fact, clipped only at the detail limit; other kinds have none', () => {
  assert.equal(recordDetail(rowOf({ kind: 'fact', thing: 'new' })), `가나 계측: ${SAID}`)
  assert.equal(recordDetail(rowOf(null, { made: false }), { graph }), `가나 계측: ${SAID}`)
  assert.equal(recordDetail(rowOf(null, { made: false })), SAID)
  const two = { kind: 'fact_note', provenance: {}, added: [thingNode('t1', '가나 계측'), factNode('f1', 'x', 't1', '거래 시작'), factNode('f2', 'y', 'old', '납기 2주')] }
  assert.equal(recordDetail(two, { graph: { nodes: [{ id: 'old', label: '다라 상사' }] } }), '가나 계측: 거래 시작\n다라 상사: 납기 2주')
  assert.equal(recordDetail(rowOf(null, { value: '나'.repeat(5000) })).length, RECEIPT_DETAIL_CHARS)
  for (const row of [null, {}, { kind: 'create_plan', added: [thingNode('a', 'b')] }, { kind: 'fact_note', added: [] }, { kind: 'fact_note', added: [factNode('f', 'L', 't', '  ')] }]) assert.equal(recordDetail(row), '')
})

test('5: the drawn line: title only when a detail exists; without it the row is exactly as before', () => {
  const el = (tag, props = {}, ...children) => ({ tag, props, children })
  const stack = () => ({ firstChild: null, insertBefore(node) { node.parentNode = this } })
  const stored = { state: 'recorded', text: 'T', changeId: 'c', detail: `가나 계측: ${SAID}` }
  assert.deepEqual(receiptLines({ membrain: stored }), [{ testid: 'chat-membrain-receipt', text: 'T', state: 'recorded', detail: stored.detail }])
  assert.deepEqual(receiptLines({ liveMembrain: { status: 'receipt', text: 'T', detail: 'D' } }), [{ testid: 'chat-membrain-receipt', text: 'T', state: 'live', detail: 'D' }])
  assert.deepEqual(receiptLines({ membrain: { state: 'recorded', text: 'T' }, talk: { text: 'S' } }), [{ testid: 'chat-membrain-receipt', text: 'T', state: 'recorded' }, { testid: 'chat-settings-talk-receipt', text: 'S', state: 'stored' }])
  const withTitle = placeReceipts(stack(), receiptLines({ membrain: stored }), { el, answerId: 'a1' })
  assert.equal(withTitle.children[0].props.title, stored.detail); assert.equal(withTitle.children[0].children[0].children[0], 'T')
  const plain = placeReceipts(stack(), receiptLines({ membrain: { state: 'recorded', text: 'T' } }), { el, answerId: 'a1' })
  assert.deepEqual(plain.children[0].props, { class: 'egd-codex-run-status', role: 'status', data: { testid: 'chat-membrain-receipt', answerId: 'a1', state: 'recorded' } })
})

// ---- the real path ----
const seedGraph = () => JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function conceptsOnly() {
  const g = seedGraph(); const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id)); const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const NONE = '목록에 없음'
// script: { kind, target: 'none' | 'first' | <label>, guide? } → the fake decision model's closed answers
function fakeClient(script) {
  const log = []
  return { log, decide: async request => {
    log.push(request.questions.map(q => q.name))
    const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(c => c.value)
      if (q.name === 'membrain_fact_kind') answers[q.name] = choice(script.kind)
      else if (q.name === 'membrain_fact_target' || q.name === 'membrain_guide_target') answers[q.name] = choice(script.target === 'none' ? NONE : script.target === 'first' ? values.find(v => v !== NONE) : script.target)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice('real')
      else if (q.name === 'membrain_guide') answers[q.name] = choice(script.guide ? 'guide' : 'other')
      else if (q.name === 'membrain_fact_things') answers[q.name] = choice('one')
      else if (q.name === 'statement') answers.statement = choice('neither')
      else answers[q.name] = choice(values.find(v => v === 'no listed plan') ?? values[0])
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t, script, { auto = true, full = false, flags = {}, name = 'Chi Motors' } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-ontolabel-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(full ? seedGraph() : conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const client = fakeClient(script)
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, ...Object.fromEntries(Object.entries(flags).map(([k, v]) => [k, () => v])), ...(auto ? { auto: () => true } : {}), store: () => store, client, writeText: async () => name })
  return { store, m, client }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }
const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const NEW_SAID = 'Chi Motors라는 업체와 이번 달부터 거래를 시작했어.'

test('6: a new thing: the judgment\'s values are stored in the row\'s provenance; line "name · 새 대상 · 사실"; tooltip the whole sentence; no extra decision call', async t => {
  const { m, store, client } = fixture(t, { kind: 'fact', target: 'none' }, { flags: { newThing: true } })
  const p = await m.propose({ message: NEW_SAID, turn }); const job = await waitJob(m, p.jobId)
  assert.equal(job.status, 'done')
  assert.equal(job.receiptText, '기억 지도에 기록했습니다: Chi Motors · 새 대상 · 사실')
  assert.equal(job.receiptDetail, `Chi Motors: ${NEW_SAID}`)
  const row = store.changeLog().at(-1)
  assert.deepEqual(row.provenance.judged, { kind: 'fact', thing: 'new' })
  const [shown] = (await m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(shown.text, job.receiptText); assert.equal(shown.detail, job.receiptDetail); assert.equal(shown.text.includes('거래'), false)
  // the same decision requests as without this lane: the kind and target request, then the new-thing request
  assert.deepEqual(client.log.filter(names => names.some(n => n.startsWith('membrain_fact'))), [['membrain_fact_kind', 'membrain_fact_target'], ['membrain_fact_new_thing']])
  store.revertChange(row.changeId, { provenance: { source: 't' } })
  const [undone] = (await m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(undone.text, '기록을 되돌렸습니다: Chi Motors · 새 대상 · 사실'); assert.equal(undone.detail, job.receiptDetail)
})

test('7: a name the graph already has is attached, not made: stored thing is "listed" and the line says no new thing', async t => {
  const existing = conceptsOnly().nodes.find(n => n.type !== 'fact' && typeof n.label === 'string' && n.label.length <= 30)
  const { m, store } = fixture(t, { kind: 'fact', target: 'none' }, { flags: { newThing: true }, name: existing.label })
  const p = await m.propose({ message: NEW_SAID, turn }); const job = await waitJob(m, p.jobId)
  assert.equal(job.status, 'done')
  assert.deepEqual(store.changeLog().at(-1).provenance.judged, { kind: 'fact', thing: 'listed' })
  assert.equal(job.receiptText, `기억 지도에 기록했습니다: ${existing.label} · 사실`)
})

test('8: a changed value of a listed thing → "name · 바뀐 값"; a guideline → "name · 새 대상 · 지침"', async t => {
  const a = fixture(t, { kind: 'changed', target: 'first' }, { full: true, flags: { changeFact: true } })
  const pa = await a.m.propose({ message: '메모리를 64GB로 늘렸어.', turn }); const ja = await waitJob(a.m, pa.jobId)
  assert.equal(ja.status, 'done')
  assert.deepEqual(a.store.changeLog().at(-1).provenance.judged, { kind: 'changed', thing: 'listed' })
  assert.equal(ja.receiptText, `기억 지도에 기록했습니다: ${pa.title} · 바뀐 값`); assert.equal(ja.receiptDetail, `${pa.title}: 메모리를 64GB로 늘렸어.`)
  const b = fixture(t, { kind: 'other', target: 'none', guide: true }, { flags: { guide: true }, name: '응대 매뉴얼' })
  const pb = await b.m.propose({ message: '고객 문의는 하루 안에 답한다는 걸 응대 매뉴얼로 기억해둬.', turn }); const jb = await waitJob(b.m, pb.jobId)
  assert.equal(jb.status, 'done')
  assert.deepEqual(b.store.changeLog().at(-1).provenance.judged, { kind: 'guide', thing: 'new' })
  assert.equal(jb.receiptText, '기억 지도에 기록했습니다: 응대 매뉴얼 · 새 대상 · 지침')
})

test('9: AUTO off: the row has no judged value and no auto field, the job no receipt text or detail, receipts() is null, provenance keys as before', async t => {
  const { m, store } = fixture(t, { kind: 'fact', target: 'none' }, { auto: false, flags: { newThing: true } })
  const p = await m.propose({ message: NEW_SAID, turn })
  assert.equal(p.status, 'proposal'); assert.equal(p.receiptText, undefined)
  const started = m.confirm({ proposalId: p.proposalId, turn }); const job = await waitJob(m, started.jobId)
  assert.equal(job.status, 'done'); assert.equal(job.receiptText, undefined); assert.equal(job.receiptDetail, undefined)
  assert.deepEqual(Object.keys(job).sort(), ['changeId', 'jobId', 'kind', 'status'])
  const row = store.changeLog().at(-1)
  assert.equal('judged' in row.provenance, false); assert.equal('auto' in row.provenance, false)
  assert.deepEqual(Object.keys(row.provenance).sort(), ['confirmationId', 'confirmedAt', 'messageHash', 'proposalId', 'source', 'turn'])
  assert.equal(await m.receipts({ conversationId: 'c1' }), null)
})

test('10: the window keeps the detail from the finished job and from the stored list', async () => {
  const fetch = async (url, init = {}) => {
    const key = (init.method || 'GET') + ' ' + url.split('/').slice(-1)[0].replace(/job-.*/, 'job').replace(/\?.*/, '')
    const body = url.startsWith('chrome:') ? { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) } : ({
      'POST propose': { status: 'proposal', proposalId: 'p1', confirmText: 'x', auto: true, jobId: 'job-1', receiptText: '온톨로지에 기록했어요: 처음 줄' },
      'GET job': { status: 'done', changeId: 'chg-1', receiptText: '온톨로지에 기록했어요: Chi Motors · 새 대상 · 사실', receiptDetail: `Chi Motors: ${NEW_SAID}` },
      'GET receipts': { status: 'ok', receipts: [{ changeId: 'chg-1', answerId: 'a1', runId: 'r1', state: 'recorded', text: '온톨로지에 기록했어요: Chi Motors · 새 대상 · 사실', detail: `Chi Motors: ${NEW_SAID}` }, { changeId: 'chg-0', answerId: 'a0', runId: 'r0', state: 'recorded', text: '옛 줄' }] } })[key]
    return { ok: body != null, status: body != null ? 200 : 404, json: async () => body }
  }
  const c = createMembrainController({ fetch, sleep: async () => {} })
  await c.ensure('k', { message: NEW_SAID, turn })
  assert.deepEqual(c.entry('k'), { status: 'receipt', text: '온톨로지에 기록했어요: Chi Motors · 새 대상 · 사실', detail: `Chi Motors: ${NEW_SAID}` })
  for (let i = 0; i < 50 && !c.receiptFor('c1', 'a1'); i++) await new Promise(r => setTimeout(r, 2)) // the finished job already asked for the stored list
  assert.deepEqual(c.receiptFor('c1', 'a1'), { state: 'recorded', text: '온톨로지에 기록했어요: Chi Motors · 새 대상 · 사실', changeId: 'chg-1', detail: `Chi Motors: ${NEW_SAID}` })
  assert.deepEqual(c.receiptFor('c1', 'a0'), { state: 'recorded', text: '옛 줄', changeId: 'chg-0' })
})
