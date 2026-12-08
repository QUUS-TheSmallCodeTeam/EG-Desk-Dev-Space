import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { MEMBRAIN_AUTO_TEXT, RECEIPT_CHARS, RECEIPT_LIST_MAX, autoSummary, recordSummary } from './egdesk-membrain-auto.mjs'
import { createMembrainController, placeReceipts, receiptLines } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Round n (lane RCPT2): the receipt line is made of the values the change log stored; both receipts sit in one block right under the answer bubble.
// Made-up names and sentences; fake client, fake writer, fake DOM.
const sha = value => createHash('sha256').update(String(value)).digest('hex')
const SAID = '참고로 가나 계측이라는 업체와 이번 달부터 거래를 시작했어.'
const factNode = (id, label, about, value) => ({ collection: 'nodes', key: id, record: { id, label, type: 'fact', about, value } })
const thingNode = (id, label) => ({ collection: 'nodes', key: id, record: { id, label, type: 'concept_handle' } })

test('1: structure values → summary: a new thing with the person\'s own words gives the stored record label, never the sentence', () => {
  const row = { kind: 'fact_note', provenance: { messageHash: sha(SAID) }, added: [thingNode('t1', '가나 계측'), factNode('f1', '가나 계측 · 사실', 't1', SAID)] }
  const line = recordSummary(row, { hash: sha })
  assert.equal(line, '가나 계측 · 사실')
  assert.equal(MEMBRAIN_AUTO_TEXT.recorded(line), '기억 지도에 기록했습니다: 가나 계측 · 사실')
  assert.equal(MEMBRAIN_AUTO_TEXT.undone(line), '기록을 되돌렸습니다: 가나 계측 · 사실')
  assert.equal(line.includes('참고로'), false)
})

test('2: a stored value that is not the person\'s sentence is joined as "name: value"; several things are listed, then counted', () => {
  const two = { kind: 'fact_note', provenance: { messageHash: sha(SAID) }, added: [thingNode('t1', '가나 계측'), factNode('f1', '가나 계측 · 사실', 't1', '거래 시작(이번 달)'), factNode('f2', '다라 · 사실', 'old', '납기 2주')] }
  assert.equal(recordSummary(two, { hash: sha, graph: { nodes: [{ id: 'old', label: '다라 상사' }] } }), '가나 계측: 거래 시작(이번 달), 다라 상사: 납기 2주')
  const many = { kind: 'fact_note', provenance: {}, added: [1, 2, 3, 4, 5].flatMap(n => [thingNode(`t${n}`, `대상${n}`), factNode(`f${n}`, `대상${n} · 사실`, `t${n}`, `값${n}`)]) }
  const line = recordSummary(many, { hash: sha })
  assert.equal(line, `대상1: 값1, 대상2: 값2, 대상3: 값3 ${MEMBRAIN_AUTO_TEXT.more(5 - RECEIPT_LIST_MAX)}`)
  const long = { kind: 'fact_note', provenance: {}, added: [thingNode('t1', '가'.repeat(80)), factNode('f1', 'x', 't1', '나'.repeat(300))] }
  assert.ok(recordSummary(long, { hash: sha }).length <= RECEIPT_CHARS, 'clipped')
})

test('3: a new record lists its parts; a plan change names the plan, its state and the moved part', () => {
  const created = { kind: 'create_plan', added: [{ collection: 'snapshots', key: 's1', record: { snapshotId: 's1', label: '사무실 서버 (계획)' } },
    { collection: 'occurrences', key: 'r0', record: { refId: 'r0', parentRef: null, label: '사무실 서버' } }, { collection: 'occurrences', key: 'r1', record: { refId: 'r1', parentRef: 'r0', label: '랙 A' } },
    { collection: 'occurrences', key: 'r2', record: { refId: 'r2', parentRef: 'r0', conceptId: 'c2' } }, { collection: 'nodes', key: 'c2', record: { id: 'c2', label: '전원 장치' } }] }
  assert.equal(recordSummary(created), '사무실 서버 (계획): 랙 A, 전원 장치')
  const graph = { snapshots: [{ snapshotId: 's1', label: '사무실 서버 (계획)' }], nodes: [{ id: 'c1', label: '랙 A' }, { id: 'c3', label: '랙 B' }] }
  assert.equal(recordSummary({ kind: 'cancel', snapshotId: 's1', changes: [] }, { graph }), '사무실 서버 (계획): 취소')
  assert.equal(recordSummary({ kind: 'complete', snapshotId: 's1', changes: [{ collection: 'snapshots', key: 's1', before: { label: '사무실 서버 (계획)' }, after: { label: '사무실 서버 (현재)' } }] }, {}), '사무실 서버 (계획): 완료')
  assert.equal(recordSummary({ kind: 'change', snapshotId: 's1', changes: [{ collection: 'occurrences', key: 'r1', before: { conceptId: 'c1' }, after: { conceptId: 'c3' } }] }, { graph }), '사무실 서버 (계획): 변경, 랙 A → 랙 B')
  assert.equal(recordSummary({ kind: 'agent_note', transition: 'cancel', added: [{ collection: 'nodes', key: 'n', record: { label: '사무실 서버 메모' } }] }), '사무실 서버 메모: 취소')
})

test('4: no structure value → "" and the caller keeps the earlier line (start of the words, clipped)', () => {
  for (const row of [null, {}, { kind: 'fact_note', added: [] }, { kind: 'fact_note', added: [factNode('f', 'L', 'gone', 'v')] }, { kind: 'create_plan', added: [] }, { kind: 'cancel', snapshotId: 'x', changes: [] }, { kind: 'place_topics', added: [thingNode('p', '장소')] }])
    assert.equal(recordSummary(row, { hash: sha }), '')
  const fallback = autoSummary({ title: null, kind: 'fact', message: SAID.repeat(3) })
  assert.ok(fallback.length <= 40 && fallback.startsWith('참고로'), 'the old line is the clipped start of the words')
})

// ---- the real path: fake client, fake writer, a real store in a temp directory ----
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function conceptsOnly() {
  const g = JSON.parse(JSON.stringify(seedGraph)); const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id)); const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const CANCEL = '방금 기록 취소해줘'
const client = { decide: async request => {
  const answers = Object.create(null)
  for (const q of request.questions) {
    if (q.name === 'membrain_correction') answers[q.name] = choice(request.input.includes(CANCEL) ? 'cancel' : 'keep')
    else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(request.input.startsWith(`Message:\n${SAID}`) ? 'fact' : 'other')
    else if (q.name === 'membrain_fact_target') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v !== '목록에 없음'))
    else if (q.name === 'statement') answers.statement = choice('neither')
    else answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
  }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
function fixture(t, { auto = true } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-receipt2-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, ...(auto ? { auto: () => true } : {}), store: () => store, client, writeText: async () => 'x' })
  return { store, m }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })

test('5: recorded and reverted lines of a real automatic record carry the stored label, not the sentence; an old row without values keeps its saved line', async t => {
  const { m, store } = fixture(t)
  const p = await m.propose({ message: SAID, turn: turnN(1) }); const job = await waitJob(m, p.jobId)
  assert.equal(job.status, 'done')
  assert.equal(job.receiptText, `기억 지도에 기록했습니다: ${p.title} · 사실`)
  const [row] = (await m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(row.text, job.receiptText); assert.equal(row.text.includes('참고로'), false)
  const r = await m.propose({ message: CANCEL, turn: turnN(2) })
  assert.equal(r.status, 'reverted'); assert.equal(r.receiptText, MEMBRAIN_AUTO_TEXT.reverted)
  const [undone] = (await m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(undone.state, 'reverted'); assert.equal(undone.text, `기록을 되돌렸습니다: ${p.title} · 사실`)
  // the saved line of a row whose stored values give nothing
  const saved = store.changeLog().at(-1)
  assert.equal(recordSummary({ ...saved, added: [] }, { hash: sha }), '')
  assert.equal(typeof saved.provenance.autoSummary, 'string')
})

test('6: AUTO off: the job has no receiptText, the log row no auto fields, receipts() is null', async t => {
  const { m, store } = fixture(t, { auto: false })
  const p = await m.propose({ message: SAID, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.receiptText, undefined)
  const j = m.confirm({ proposalId: p.proposalId, turn: turnN(1) }); const done = await waitJob(m, j.jobId)
  assert.equal(done.status, 'done'); assert.equal('receiptText' in done, false)
  assert.deepEqual(Object.keys(done).sort(), ['changeId', 'jobId', 'kind', 'status'])
  assert.equal(store.changeLog().at(-1).provenance.auto, undefined)
  assert.equal(await m.receipts({ conversationId: 'c1' }), null)
})

test('7: the window shows the finished job\'s line as the live receipt (the propose-time line only when the job has none)', async () => {
  const jobs = [{ status: 'done', receiptText: '온톨로지에 기록했어요: 가나 계측 · 사실' }, { status: 'done' }]
  const fetchFake = async (url, init) => {
    if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (String(url).includes('/propose')) return { ok: true, json: async () => ({ status: 'proposal', auto: true, jobId: 'j1', receiptText: '온톨로지에 기록했어요: 참고로 가나…' }) }
    if (String(url).includes('/jobs/')) return { ok: true, json: async () => jobs.shift() }
    return { ok: true, json: async () => ({ status: 'ok', receipts: [] }) }
  }
  const c = createMembrainController({ fetch: fetchFake, sleep: async () => {} })
  await c.ensure('c1/r1', { turn: turnN(1) })
  assert.deepEqual(c.entry('c1/r1'), { status: 'receipt', text: '온톨로지에 기록했어요: 가나 계측 · 사실' })
  await c.ensure('c1/r2', { turn: turnN(2) })
  assert.deepEqual(c.entry('c1/r2'), { status: 'receipt', text: '온톨로지에 기록했어요: 참고로 가나…' })
})

// ---- placement: a small fake DOM (parentNode, nextSibling, insertBefore, appendChild) ----
function fakeEl(tag, props = {}, ...children) {
  const node = { tag, props, children: [], parentNode: null,
    get firstChild() { return this.children[0] ?? null },
    get nextSibling() { const list = this.parentNode?.children ?? []; return list[list.indexOf(this) + 1] ?? null },
    insertBefore(child, ref) { child.parentNode = this; const at = ref ? this.children.indexOf(ref) : -1; if (at < 0) this.children.push(child); else this.children.splice(at, 0, child); return child },
    appendChild(child) { return this.insertBefore(child, null) } }
  for (const child of children) if (child && typeof child === 'object') node.appendChild(child); else if (typeof child === 'string') node.text = child
  return node
}
const named = name => fakeEl('div', { name })
const order = stack => stack.children.map(c => c.props.name ?? c.props.data?.testid)
function stackOf(rows) { const stack = fakeEl('div', { name: 'stack' }); for (const row of rows) stack.appendChild(row); return stack }

test('8: DOM order: bubble → receipts → suggestion buttons → time; two receipts are one block', () => {
  const line = named('bubble'), result = named('suggestions'), briefing = named('briefing-request'), meta = named('time')
  const stack = stackOf([line, result, meta])
  const lines = receiptLines({ membrain: { state: 'recorded', text: '온톨로지에 기록했어요: 가나 계측 · 사실' }, talk: { text: '이 대화는 더 꼼꼼하게 답하도록 바꿨어요' } })
  const block = placeReceipts(stack, lines, { el: fakeEl, after: line, answerId: 'a1' })
  stack.insertBefore(briefing, meta) // the briefing request is added later, just above the time (as the surface does)
  assert.deepEqual(order(stack), ['bubble', 'chat-receipts', 'suggestions', 'briefing-request', 'time'])
  assert.equal(block.props.data.count, '2')
  assert.deepEqual(block.children.map(c => [c.props.data.testid, c.props.data.state, c.children[0].text]), [
    ['chat-membrain-receipt', 'recorded', '온톨로지에 기록했어요: 가나 계측 · 사실'], ['chat-settings-talk-receipt', 'stored', '이 대화는 더 꼼꼼하게 답하도록 바꿨어요']])
  assert.ok(block.children.every(c => c.props.class === 'egd-codex-run-status' && c.props.role === 'status'), 'the same quiet line as before, no buttons')
  // a mention row added later right under the bubble stays above the block; a fold row is part of the bubble
  const line2 = named('bubble'), fold = named('fold'), stack2 = stackOf([line2, fold, named('suggestions'), named('time')])
  placeReceipts(stack2, receiptLines({ talk: { text: 'T' } }), { el: fakeEl, after: fold, answerId: 'a2' })
  stack2.insertBefore(named('mentions'), line2.nextSibling)
  assert.deepEqual(order(stack2), ['bubble', 'mentions', 'fold', 'chat-receipts', 'suggestions', 'time'])
})

test('9: stored line wins over the live one; a reverted record keeps its state; nothing to show adds nothing (flags off: same DOM)', () => {
  assert.deepEqual(receiptLines({}), [])
  assert.deepEqual(receiptLines({ membrain: null, talk: null, liveMembrain: { text: '' }, liveTalk: null }), [])
  assert.deepEqual(receiptLines({ membrain: { state: 'reverted', text: 'A' }, liveMembrain: { text: 'B' }, liveTalk: { status: 'receipt', text: 'C' } }),
    [{ testid: 'chat-membrain-receipt', text: 'A', state: 'reverted' }, { testid: 'chat-settings-talk-receipt', text: 'C', state: 'live' }])
  const stack = stackOf([named('bubble'), named('suggestions'), named('time')])
  assert.equal(placeReceipts(stack, [], { el: fakeEl, after: stack.children[0] }), null)
  assert.deepEqual(order(stack), ['bubble', 'suggestions', 'time'])
})

test('10: the surface draws receipts only through the one block, behind the two existing flags', () => {
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.equal(surface.split('Receipts.placeReceipts(messageStack').length, 2, 'one place')
  assert.match(surface, /if \(message\.role === 'assistant' && message\.answerId && \(codex\.membrainOntologyUi === true \|\| codex\.chatSettingsTalkUi === true\)\) \{/)
  assert.match(surface, /after: answerFold\?\.parentNode === messageStack \? answerFold : messageLine/)
  assert.doesNotMatch(surface, /testid: 'chat-membrain-receipt'/, 'no second copy of the line in the surface')
  assert.equal(surface.split("testid: 'chat-settings-talk-receipt'").length, 2, 'only the end-of-conversation stand-in (a turn without an answer bubble) is left')
  // the block is placed after the stack is built and before the rows that are added just above the time
  const at = text => { const i = surface.indexOf(text); assert.ok(i > 0, text); return i }
  assert.ok(at("const messageStack = el('div', { class: 'egd-codex-message-stack' }") < at('Receipts.placeReceipts(messageStack'))
  assert.ok(at('Receipts.placeReceipts(messageStack') < at('if (briefingRequest) messageStack.insertBefore(briefingRequest'))
  // every draw starts with an empty "already drawn under the answer" set, declared before the render function reads it
  assert.ok(at('let membrainLiveDrawn = new Set()') < at('membrainLiveDrawn = new Set();'))
  assert.ok(at('membrainLiveDrawn = new Set();') < at('membrainLiveDrawn.add('))
})
