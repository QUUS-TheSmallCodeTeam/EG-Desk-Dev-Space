import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { FACT_KINDS, GUIDE_KINDS, MEMBRAIN_GUIDE_TEXT, cleanPrev, guideConfirmText, planFact } from './egdesk-membrain-facts.mjs'
import { MEMBRAIN_FLAG_OPTIONS, membrainOptionsFromFlags } from './egdesk-membrain-batch.mjs'

// Round m (L200): flag EGDESK_MEMBRAIN_GUIDE. Fake decision client and engine; made-up sentences ('OO' stands for any name), no real data.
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
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
const firstLine = request => request.input.replace(/^Message:\n/, '').split('\n')[0]
function client(script, calls = []) {
  return { calls, decide: async request => {
    calls.push(request)
    const plan = script[firstLine(request)] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_kind') answers[q.name] = choice(plan.fact === 'guide' ? 'other' : (plan.fact ?? 'other'))
      else if (q.name === 'membrain_guide') answers[q.name] = choice(plan.fact === 'guide' ? 'guide' : 'other')
      else if (q.name === 'membrain_fact_target' || q.name === 'membrain_guide_target') answers[q.name] = choice(plan.target ?? '목록에 없음')
      else if (q.name === 'membrain_remember_prev') answers[q.name] = choice(plan.remember ?? 'other')
      else if (q.name === 'statement') answers.statement = choice('neither')
      else answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t, graph = conceptsOnly()) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-guide-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(graph)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
function make(fx, script, { guide = true, prev = null, engine = 'OO 가이드라인' } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, store: () => fx.store, client: client(script, calls),
    ...(guide ? { guide: () => true } : {}), ...(prev ? { rememberPrev: () => true, prevOf: async () => prev } : {}),
    writeText: async ({ prompt }) => { prompts.push(prompt); return engine } })
  return { m, calls, prompts }
}
const ASK = '알았어. 네 생각을 OO 가이드라인으로 기억해둬'
const PREV = '네 생각을 정리하면, 고객 문의에는 하루 안에 첫 답을 하고 환불은 담당자 확인 뒤 안내합니다. token: abc123secret 입니다.'
const ONCE = 'OO 보고서를 오늘 안에 정리해줘'

test('guide: "remember your idea as the OO guideline" + the answer before → a guide proposal as a new thing named by the engine; recorded verbatim (the answer)', async t => {
  const fx = fixture(t)
  const { m, calls, prompts } = make(fx, { [ASK]: { remember: 'prev', fact: 'guide' } }, { prev: PREV })
  const p = await m.propose({ message: ASK, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.guide, true); assert.equal(p.newThing, true)
  assert.equal(p.confirmText, MEMBRAIN_GUIDE_TEXT.confirmPrev(p.confirmText.match(/"(.*)"$/)[1]))
  const factCall = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
  const kinds = factCall.questions.find(q => q.name === 'membrain_fact_kind').choices.map(c => c.value)
  assert.deepEqual(kinds, ['fact', 'other'])
  const gCall = calls.find(c => c.questions.some(q => q.name === 'membrain_guide'))
  assert.ok(gCall); assert.equal(gCall.input, factCall.input, 'same message')
  assert.equal(calls.some(c => c.questions.some(q => q.name === 'membrain_fact_new_thing')), false, 'no real-thing question for a guideline')
  assert.doesNotMatch(JSON.stringify(calls), /abc123secret/)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done')
  assert.match(prompts[0], /name of the guideline/)
  const g = fx.store.readGraph()
  const thing = g.nodes.find(n => n.label === 'OO 가이드라인')
  assert.ok(thing, 'a new thing named OO 가이드라인'); assert.match(thing.body, /지침으로 처음 기록한 대상/)
  const fact = g.nodes.find(n => n.type === 'fact')
  assert.equal(fact.value, cleanPrev(PREV)); assert.equal(fact.label, MEMBRAIN_GUIDE_TEXT.label('OO 가이드라인'))
})

test('guide: a listed thing of the same name is that thing (chosen by the decision model); the fact attaches to it, nothing new is made', async t => {
  const fx = fixture(t)
  const listed = fx.store.readGraph().nodes.find(n => n.type !== 'fact' && n.snapshotId == null && n.label)
  const before = fx.store.readGraph().nodes.length
  const { m } = make(fx, { [ASK]: { fact: 'guide', target: listed.label } })
  const p = await m.propose({ message: ASK, turn: turnN(2) })
  assert.equal(p.status, 'proposal'); assert.equal(p.guide, true); assert.equal(p.newThing, undefined); assert.equal(p.title, listed.label)
  assert.equal(p.confirmText, guideConfirmText({ label: listed.label, message: ASK }))
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(2) }).jobId)
  assert.equal(job.status, 'done')
  assert.equal(fx.store.readGraph().nodes.length, before + 1)
  assert.equal(fx.store.readGraph().nodes.find(n => n.type === 'fact').value, ASK)
})

test('guide: a one-off work instruction (decision model says other) gets no proposal; the same name text without the flag sends identical bytes', async t => {
  const fx = fixture(t)
  const on = make(fx, { [ONCE]: { fact: 'other' } })
  assert.notEqual((await on.m.propose({ message: ONCE, turn: turnN(3) })).status, 'proposal')
  // flag off: the request is byte-identical to a planFact call that never heard of guide
  const graph = conceptsOnly(); const a = [], b = []
  await planFact({ graph, message: ASK, client: client({}, a) })
  await planFact({ graph, message: ASK, client: client({}, b), guide: false })
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.deepEqual(a[0].questions[0].choices.map(c => c.value), Object.keys(FACT_KINDS))
  const onCalls = []
  await planFact({ graph, message: ASK, client: client({}, onCalls), guide: true })
  // L208: the first request is byte-identical on or off; the answer other adds exactly one follow-up call
  assert.equal(JSON.stringify(a[0]), JSON.stringify(onCalls[0]))
  assert.equal(onCalls.length, 2); assert.deepEqual(onCalls[1].questions[0].choices.map(c => c.value), Object.keys(GUIDE_KINDS))
  assert.equal(a.length, 1)
  // flag off in the ontology: a guide answer is never reached, no proposal
  const off = make(fx, { [ASK]: { fact: 'guide' } }, { guide: false })
  assert.notEqual((await off.m.propose({ message: ASK, turn: turnN(4) })).status, 'proposal')
  assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_GUIDE, 'guide')
  assert.equal(membrainOptionsFromFlags({ EGDESK_MEMBRAIN_FACTS: 'on', EGDESK_MEMBRAIN_GUIDE: 'on' }).options.guide(), true)
})

test('guide (L208): a fact turn sends the same request and gets the same proposal with the flag on or off; other then "not a guideline" gives no proposal', async t => {
  const FACT = 'A사 서버 메모리는 32GB다'
  const graph = conceptsOnly(); const listed = graph.nodes.find(n => n.type !== 'fact' && n.label)
  const off = [], on = []
  const ro = await planFact({ graph, message: FACT, client: client({ [FACT]: { fact: 'fact', target: listed.label } }, off) })
  const rn = await planFact({ graph, message: FACT, client: client({ [FACT]: { fact: 'fact', target: listed.label } }, on), guide: true })
  assert.equal(ro.status, 'fact'); assert.equal(rn.status, 'fact'); assert.equal(rn.guide, undefined)
  assert.equal(JSON.stringify(off), JSON.stringify(on)); assert.equal(on.length, 1)
  const none = []
  const r = await planFact({ graph, message: ONCE, client: client({ [ONCE]: { fact: 'other' } }, none), guide: true })
  assert.equal(r.status, 'none'); assert.equal(none.length, 2); assert.equal(r.receipt.guide.value, 'other')
  const fx = fixture(t); const { m } = make(fx, { [ONCE]: { fact: 'other' } })
  assert.notEqual((await m.propose({ message: ONCE, turn: turnN(9) })).status, 'proposal')
})
