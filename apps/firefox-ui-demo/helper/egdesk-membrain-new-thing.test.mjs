import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { FACT_NONE, MEMBRAIN_NEW_THING_TEXT, MEMBRAIN_PREV_TEXT, NEW_THING_KINDS, PREV_MAX_CHARS, REMEMBER_PREV_HEADING, askRememberPrev, cleanPrev, newFactConfirmText, planFact, prevFactConfirmText } from './egdesk-membrain-facts.mjs'
import { judgmentKindOf, providerRuns } from './egdesk-decision-provider-fallback.mjs'
import { MEMBRAIN_FLAG_OPTIONS, membrainOptionsFromFlags, readTurns, recordingClient, runBatch, stubTextWriter } from './egdesk-membrain-batch.mjs'

// Round m (L169): flags EGDESK_MEMBRAIN_NEW_THING (a fact about a real thing the ontology does not have yet = 'a new thing + the fact') and EGDESK_MEMBRAIN_REMEMBER_PREV
// ("그렇게 알아둬" records the answer before). Fake decision client, fake engine; made-up sentences ('A사' stands for any company), no real data.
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
// script: first line of the message → { fact, target, newThing, remember }
function client(script, calls = []) {
  return { calls, decide: async request => {
    calls.push(request)
    const plan = script[firstLine(request)] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_kind') answers[q.name] = choice(plan.fact ?? 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(plan.target ?? FACT_NONE)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice(plan.newThing ?? 'other', plan.newThingConfidence ?? 0.95)
      else if (q.name === 'membrain_remember_prev') answers[q.name] = choice(plan.remember ?? 'other')
      else if (q.name === 'statement') answers.statement = choice('neither')
      else if (q.name === 'plan') answers.plan = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t, graph = conceptsOnly()) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-newthing-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(graph)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
function make(fx, script, { flags = {}, prev = null, engine = () => 'A사 거래처' } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, store: () => fx.store, client: client(script, calls),
    ...(flags.newThing ? { newThing: () => true } : {}), ...(flags.rememberPrev ? { rememberPrev: () => true } : {}), ...(prev ? { prevOf: async () => prev } : {}),
    writeText: async ({ prompt }) => { prompts.push(prompt); return typeof engine === 'function' ? engine(prompt) : engine } })
  return { m, calls, prompts }
}
const S_NEW = 'A사는 샘플도 괜찮다고 했어. 단가 120원이야.'
const S_GENERAL = '물은 100도에서 끓어. 표준 기압 기준이야.'
const S_OTHER = '옆 회사는 지난달 매출이 3억이래.'
const S_WHATIF = '만약 단가가 200원이면 어떨까 생각 중이야.'
const script = { [S_NEW]: { fact: 'fact', newThing: 'real' }, [S_GENERAL]: { fact: 'fact', newThing: 'other' }, [S_OTHER]: { fact: 'fact', newThing: 'other' }, [S_WHATIF]: { fact: 'other' } }

test('planFact: a fact about nothing listed is asked once more; a real thing of the person is a new thing + fact', async () => {
  const calls = []
  const r = await planFact({ graph: conceptsOnly(), message: S_NEW, client: client(script, calls), newThing: true })
  assert.equal(r.status, 'new_fact'); assert.equal(r.receipt.newThing.value, 'real'); assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].questions.map(q => q.name), ['membrain_fact_new_thing'])
  assert.deepEqual(calls[1].questions[0].choices.map(c => c.value), Object.keys(NEW_THING_KINDS))
  assert.equal(calls[1].input, calls[0].input)
})

test('planFact: general knowledge, someone else\'s company, a what-if: no proposal; unsure or unreachable second answer proposes nothing', async () => {
  for (const said of [S_GENERAL, S_OTHER]) {
    const r = await planFact({ graph: conceptsOnly(), message: said, client: client(script), newThing: true })
    assert.equal(r.status, 'none'); assert.equal(r.reason, 'not_a_real_thing')
  }
  const whatIf = []
  assert.equal((await planFact({ graph: conceptsOnly(), message: S_WHATIF, client: client(script, whatIf), newThing: true })).status, 'none')
  assert.equal(whatIf.length, 1, 'kind other: no second question')
  const unsure = await planFact({ graph: conceptsOnly(), message: S_NEW, client: client({ [S_NEW]: { fact: 'fact', newThing: 'real', newThingConfidence: 0.4 } }), newThing: true })
  assert.equal(unsure.status, 'uncertain')
  let n = 0
  const flaky = { decide: async request => { if (++n === 2) throw new Error('down'); return client(script).decide(request) } }
  assert.equal((await planFact({ graph: conceptsOnly(), message: S_NEW, client: flaky, newThing: true })).status, 'fallback')
})

test('planFact: nothing listed at all still asks the kind (flag on); flag off stays "no_target" with no call', async () => {
  const empty = { nodes: [], edges: [], snapshots: [], occurrences: [] }
  const calls = []
  const on = await planFact({ graph: empty, message: S_NEW, client: client(script, calls), newThing: true })
  assert.equal(on.status, 'new_fact'); assert.deepEqual(calls.map(c => c.questions.map(q => q.name)), [['membrain_fact_kind'], ['membrain_fact_new_thing']])
  const off = []
  assert.deepEqual(await planFact({ graph: empty, message: S_NEW, client: client(script, off) }), { status: 'none', reason: 'no_target' })
  assert.equal(off.length, 0)
})

test('flag off: planFact request bytes and results are identical with and without the parameter', async () => {
  const a = [], b = []
  const ra = await planFact({ graph: conceptsOnly(), message: S_NEW, client: client(script, a) })
  const rb = await planFact({ graph: conceptsOnly(), message: S_NEW, client: client(script, b), newThing: false })
  assert.equal(JSON.stringify(a), JSON.stringify(b)); assert.deepEqual(ra, rb)
  assert.equal(ra.status, 'none'); assert.equal(ra.reason, 'no_listed_target'); assert.equal(a.length, 1)
})

test('propose + confirm: the engine names the thing, the store adds the thing, the fact and the edge in one change; revert removes all three', async t => {
  const fx = fixture(t)
  const before = rowBytes(fx.dbPath)
  const { m, calls, prompts } = make(fx, script, { flags: { newThing: true }, engine: () => '"A사 거래처"' })
  const p = await m.propose({ message: S_NEW, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'fact'); assert.equal(p.newThing, true); assert.equal(p.title, null)
  assert.equal(p.confirmText, MEMBRAIN_NEW_THING_TEXT.confirm(S_NEW)); assert.equal(p.confirmText, newFactConfirmText({ message: S_NEW }))
  assert.ok(!/\u2014/.test(p.confirmText))
  assert.equal(rowBytes(fx.dbPath), before, 'propose writes nothing')
  assert.equal(prompts.length, 0)
  const c = m.confirm({ proposalId: p.proposalId, turn: turnN(1) })
  const job = await waitJob(m, c.jobId)
  assert.equal(job.status, 'done'); assert.ok(job.changeId)
  assert.equal(prompts.length, 1); assert.match(prompts[0], /short name of the thing the fact is about/)
  const g = fx.store.readGraph()
  const thing = g.nodes.find(n => n.label === 'A사 거래처'); assert.ok(thing); assert.equal(thing.type, 'concept_handle')
  const fact = g.nodes.find(n => n.type === 'fact' && n.about === thing.id)
  assert.ok(fact); assert.equal(fact.value, S_NEW); assert.equal(fact.label, 'A사 거래처 · 사실')
  assert.ok(g.edges.some(e => e.source === fact.id && e.target === thing.id && e.relation === 'about'))
  assert.equal(g.membrainLog.at(-1).kind, 'fact_note')
  // the next fact about the same name attaches to the thing (nothing new is made)
  const second = make(fx, { 'A사 납기는 2주야.': { fact: 'fact', newThing: 'real' } }, { flags: { newThing: true }, engine: () => 'a사 거래처' })
  const p2 = await second.m.propose({ message: 'A사 납기는 2주야.', turn: turnN(2) })
  assert.equal(p2.newThing, true)
  const j2 = await waitJob(second.m, second.m.confirm({ proposalId: p2.proposalId, turn: turnN(2) }).jobId)
  assert.equal(j2.status, 'done')
  const g2 = fx.store.readGraph()
  assert.equal(g2.nodes.filter(n => n.label === 'A사 거래처').length, 1)
  assert.equal(g2.nodes.filter(n => n.type === 'fact' && n.about === thing.id).length, 2)
  assert.equal((await m.revert({ changeId: j2.changeId })).status, 'reverted')
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(rowBytes(fx.dbPath), before)
})

test('confirm: an engine that fails or names nothing usable writes nothing; a changed ontology is refused', async t => {
  for (const engine of [() => null, () => '', () => '```x```', () => 'x'.repeat(80)]) {
    const fx = fixture(t); const before = rowBytes(fx.dbPath)
    const { m } = make(fx, script, { flags: { newThing: true }, engine })
    const p = await m.propose({ message: S_NEW, turn: turnN(1) })
    const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
    assert.equal(job.status, 'failed'); assert.equal(rowBytes(fx.dbPath), before)
  }
  const fx = fixture(t)
  const { m } = make(fx, script, { flags: { newThing: true } })
  const p = await m.propose({ message: S_NEW, turn: turnN(1) })
  fx.store.applyFactNote({ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: 'x', provenance: { confirmationId: 'c' } })
  assert.equal((await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)).reason, 'ontology_changed')
})

test('propose: general knowledge, someone else\'s company and a what-if give no proposal; flag off gives none for the new-thing sentence and never calls the engine', async t => {
  const fx = fixture(t)
  const on = make(fx, script, { flags: { newThing: true } })
  for (const said of [S_GENERAL, S_OTHER, S_WHATIF]) assert.notEqual((await on.m.propose({ message: said, turn: turnN(9) })).status, 'proposal', said)
  const off = make(fx, script)
  assert.notEqual((await off.m.propose({ message: S_NEW, turn: turnN(1) })).status, 'proposal')
  assert.equal(off.calls.some(c => c.questions.some(q => q.name === 'membrain_fact_new_thing')), false)
  const noFacts = createMembrainOntology({ enabled: () => true, factsEnabled: () => false, newThing: () => true, store: () => fx.store, client: client(script), writeText: async () => null })
  assert.notEqual((await noFacts.propose({ message: S_NEW, turn: turnN(2) })).status, 'proposal', 'needs the facts flag')
})

const PREV = '네 생각을 정리하면, B사 담당자 연락 창구는 구매팀 한 곳으로 통일하는 것이 좋습니다. token: abc123secret 입니다.'
const ASK = '그렇게 알아둬'
test('remember prev: a pointing message takes the answer before (masked, clipped) as the content of a new-thing fact; the sentence says so', async t => {
  const fx = fixture(t)
  // L193: the judgments read the message first, then the answer (the answer's words are in the same input)
  const sc = { ...script, [ASK]: { remember: 'prev', fact: 'fact', newThing: 'real' } }
  const { m, calls } = make(fx, sc, { flags: { newThing: true, rememberPrev: true }, prev: PREV })
  const p = await m.propose({ message: ASK, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.newThing, true)
  assert.equal(p.confirmText, MEMBRAIN_NEW_THING_TEXT.confirmPrev(p.confirmText.match(/"(.*)"$/)[1]))
  assert.equal(p.receipt.rememberPrev.value, 'prev')
  const remember = calls.find(c => c.questions.some(q => q.name === 'membrain_remember_prev'))
  assert.ok(remember); assert.doesNotMatch(JSON.stringify(calls), /abc123secret/)
  const factCall = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
  assert.equal(firstLine(factCall), ASK)
  assert.ok(factCall.input.includes(REMEMBER_PREV_HEADING) && factCall.input.includes(cleanPrev(PREV)), 'the fact judgment reads the message and the masked answer together')
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done')
  const fact = fx.store.readGraph().nodes.find(n => n.type === 'fact')
  assert.equal(fact.value, cleanPrev(PREV)); assert.doesNotMatch(fact.value, /abc123secret/)
})

test('remember prev: a fact about a listed thing uses the "앞 답" line; "other" or no previous answer leaves the message itself; clip and mask', async t => {
  const fx = fixture(t)
  const lis = cleanPrev('MacBook 메모리는 32GB입니다.')
  const { m } = make(fx, { [ASK]: { remember: 'prev', fact: 'fact', target: 'MacBook' } }, { flags: { rememberPrev: true }, prev: 'MacBook 메모리는 32GB입니다.' })
  const p = await m.propose({ message: ASK, turn: turnN(1) })
  assert.equal(p.kind, 'fact'); assert.equal(p.confirmText, prevFactConfirmText({ label: p.title, message: lis })); assert.match(p.confirmText, /^"[^"]+"에 앞 답의 이 내용을/)
  // the message itself says something else: the answer before is not used
  const other = make(fixture(t), { [ASK]: { remember: 'other', fact: 'other' } }, { flags: { rememberPrev: true }, prev: 'MacBook 메모리는 32GB입니다.' })
  assert.notEqual((await other.m.propose({ message: ASK, turn: turnN(2) })).status, 'proposal')
  assert.equal(other.calls.some(c => c.questions.some(q => q.name === 'membrain_remember_prev')), true)
  // no previous answer: no question at all
  const none = make(fixture(t), { [ASK]: { remember: 'prev' } }, { flags: { rememberPrev: true }, prev: '   ' })
  await none.m.propose({ message: ASK, turn: turnN(3) })
  assert.equal(none.calls.some(c => c.questions.some(q => q.name === 'membrain_remember_prev')), false)
  assert.equal(cleanPrev('x'.repeat(PREV_MAX_CHARS + 500)).length, PREV_MAX_CHARS)
  assert.equal(cleanPrev(null), '')
  assert.equal((await askRememberPrev({ message: ASK, prev: '', client: client({}) })).status, 'skipped')
  assert.equal((await askRememberPrev({ message: ASK, prev: PREV, client: { decide: async () => { throw new Error('x') } } })).status, 'fallback')
  assert.ok(MEMBRAIN_PREV_TEXT.confirm('A', 'b').includes('앞 답'))
})

test('flag off: the remember-prev flag and the new-thing flag change nothing (same calls, same results as an instance without them)', async t => {
  const sentences = [S_NEW, ASK, S_GENERAL]
  const base = make(fixture(t), { ...script, [ASK]: { remember: 'prev' } }, { prev: PREV })
  const offFlags = make(fixture(t), { ...script, [ASK]: { remember: 'prev' } }, { prev: PREV })
  const noPrevOf = make(fixture(t), { ...script, [ASK]: { remember: 'prev' } })
  const results = []
  for (const said of sentences) for (const x of [base, offFlags, noPrevOf]) results.push(JSON.stringify(await x.m.propose({ message: said, turn: turnN(sentences.indexOf(said) + 1) }), (k, v) => (k === 'proposalId' ? undefined : v)))
  for (let i = 0; i < results.length; i += 3) assert.equal(results[i], results[i + 1]), assert.equal(results[i], results[i + 2])
  assert.equal(JSON.stringify(base.calls), JSON.stringify(noPrevOf.calls))
  // remember flag on but no prevOf (no source of the answer before): same as off
  const noSource = make(fixture(t), { [ASK]: { remember: 'prev' } }, { flags: { rememberPrev: true } })
  await noSource.m.propose({ message: ASK, turn: turnN(7) })
  assert.equal(noSource.calls.some(c => c.questions.some(q => q.name === 'membrain_remember_prev')), false)
})

test('provider fallback: both new question names rest with the fact memo', () => {
  const ask = name => ({ questions: [{ name }] })
  assert.equal(judgmentKindOf(ask('membrain_fact_new_thing')), 'membrain_facts')
  assert.equal(judgmentKindOf(ask('membrain_remember_prev')), 'membrain_facts')
  assert.equal(providerRuns('openai', 'membrain_facts'), false)
})

test('batch tool: flag table, offline writer and prev text from the real-case rows run both flags', async t => {
  assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_NEW_THING, 'newThing'); assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_REMEMBER_PREV, 'rememberPrev')
  const { options } = membrainOptionsFromFlags({ EGDESK_MEMBRAIN_FACTS: 'on', EGDESK_MEMBRAIN_NEW_THING: 'on' })
  assert.equal(options.newThing(), true); assert.equal(options.rememberPrev(), false)
  const fx = fixture(t)
  const turns = readTurns([JSON.stringify({ id: 'x1', user: { text: ASK }, prev: { text: PREV } }), JSON.stringify({ id: 'x2', user: { text: S_NEW }, prev: null })].join('\n'))
  const sc = { ...script, [ASK]: { remember: 'prev', fact: 'fact', newThing: 'real' } }
  const inner = client(sc)
  const result = await runBatch({ turns, store: fx.store, client: recordingClient(inner), writeText: stubTextWriter(), flags: { EGDESK_MEMBRAIN_FACTS: 'on', EGDESK_MEMBRAIN_NEW_THING: 'on', EGDESK_MEMBRAIN_REMEMBER_PREV: 'on' }, mode: 'replay', apply: 'all' })
  assert.deepEqual(result.rows.map(r => [r.label, r.newThing === true, r.job?.status]), [['fact', true, 'done'], ['fact', true, 'done']])
  assert.equal(fx.store.readGraph().nodes.filter(n => n.type === 'fact').length, 2)
  assert.ok(result.rows[0].calls.some(c => c.questions.some(q => q.name === 'membrain_remember_prev')))
})

// the bridge's prevOf, taken from its source and run against a fake chat store
test('bridge prevOf: the assistant\'s last finished answer before this turn\'s message, this conversation only', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const src = bridge.match(/prevOf: (turn => \{[\s\S]*?)\n    \/\/ Round l \(L128\)/)[1].replace(/,\s*$/, '')
  const msg = (role, text, extra = {}) => ({ role, text, ...extra })
  const stores = { dm: [msg('assistant', 'a0'), msg('user', 'u1', { localRunId: 'L1' }), msg('assistant', 'a1'), msg('assistant', 'streaming', { status: 'streaming' }), msg('user', 'now', { localRunId: 'L2' }), msg('assistant', 'later')], first: [msg('user', 'only', { localRunId: 'F1' })] }
  const runs = { dm: { clientThreadId: 'dm', localRunId: 'L2' }, first: { clientThreadId: 'first', localRunId: 'F1' }, none: null }
  const chat = { runFor: turn => runs[turn.runId] ?? null, store: { listMessages: id => ({ messages: stores[id], nextCursor: null, hasMore: false }) } }
  const prevOf = new Function('chat', `return (${src})`)(chat)
  assert.equal(prevOf({ runId: 'dm' }), 'a1'); assert.equal(prevOf({ runId: 'first' }), ''); assert.equal(prevOf({ runId: 'none' }), '')
})

// L169b: with the new-thing flag the kind question names real things listed or not. The fake model reads the question text: it answers 'fact' for an unlisted real thing only when the
// fact description says the thing may be unlisted (the measured failure: the old wording sent such a sentence to 'other').
import { NEW_THING_FACT_KINDS } from './egdesk-membrain-facts.mjs'
const S_SUPPLIER = '참고로 우리 인도 거래처 중에 B사라는 회사가 있는데, 지난달 샘플 승인을 받았어.'
const S_CT = '보통 CT는 1차 전류를 2차로 줄여서 측정하는 장치야.'
const S_SETUP = '우리 회사 출하검사 설비는 전류원이랑 저항박스로 구성돼 있어.'
function wordingClient(calls = []) {
  return { decide: async request => {
    calls.push(request)
    const said = firstLine(request)
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_kind') {
        const widened = /may or may not be listed/.test(JSON.stringify(q))
        answers[q.name] = choice(said === S_SUPPLIER && widened ? 'fact' : 'other')
      } else if (q.name === 'membrain_fact_target') answers[q.name] = choice(FACT_NONE)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice(said === S_SUPPLIER ? 'real' : 'other')
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const kindOf = request => request.questions.find(q => q.name === 'membrain_fact_kind')
test('flag on: an unlisted real thing (supplier) reaches the new-thing question; general knowledge and a composition stay "other"', async () => {
  const calls = []
  const r = await planFact({ graph: conceptsOnly(), message: S_SUPPLIER, client: wordingClient(calls), newThing: true, focus: true })
  assert.equal(r.status, 'new_fact'); assert.deepEqual(calls.map(c => c.questions.map(q => q.name).join()), ['membrain_fact_kind,membrain_fact_target', 'membrain_fact_new_thing'])
  for (const said of [S_CT, S_SETUP]) assert.equal((await planFact({ graph: conceptsOnly(), message: said, client: wordingClient(), newThing: true, focus: true })).status, 'none', said)
  assert.deepEqual(kindOf(calls[0]).choices.map(c => c.value), ['fact', 'other'])
  const fact = kindOf(calls[0]).choices.find(c => c.value === 'fact').description, other = kindOf(calls[0]).choices.find(c => c.value === 'other').description
  assert.equal(fact, NEW_THING_FACT_KINDS.fact); assert.equal(other, NEW_THING_FACT_KINDS.other)
  assert.match(other, /general knowledge/); assert.match(other, /instruction/); assert.match(other, /composed/)
})
test('flag off: the kind question is byte-identical to the old wording (focus on or off), and the widened wording only appears with the flag', async () => {
  for (const focus of [false, true]) {
    const base = [], explicitOff = [], on = []
    await planFact({ graph: conceptsOnly(), message: S_SUPPLIER, client: wordingClient(base), focus })
    await planFact({ graph: conceptsOnly(), message: S_SUPPLIER, client: wordingClient(explicitOff), focus, newThing: false })
    await planFact({ graph: conceptsOnly(), message: S_SUPPLIER, client: wordingClient(on), focus, newThing: true })
    assert.equal(JSON.stringify(base), JSON.stringify(explicitOff))
    assert.doesNotMatch(JSON.stringify(base), /may or may not be listed/)
    assert.notEqual(JSON.stringify(kindOf(base[0])), JSON.stringify(kindOf(on[0])))
  }
  // with the change-fact flag too: the three kinds stay, 'changed' keeps its own words
  const both = []
  await planFact({ graph: conceptsOnly(), message: S_SUPPLIER, client: wordingClient(both), newThing: true, changeFact: true })
  assert.deepEqual(kindOf(both[0]).choices.map(c => c.value).sort(), ['changed', 'fact', 'other'])
  assert.match(JSON.stringify(kindOf(both[0])), /may or may not be listed/)
})

// L193: scene-shaped turns (made-up text). A fake decision model that, like the real one, judges from what its input holds: it finds a recordable fact only where the input holds the fact's words.
const FACT_WORDS = 'C사 납품 단가는 개당 120원'
const PREV_FACT = `정리하면 ${FACT_WORDS}이고 월 3000개를 납품합니다.`
const SCENE_6 = '내가 지식을 학습시키는 것이니, 앞에서 말한 내용을 참고용으로 알아둬'
const SCENE_7 = '알았어. 네 정리를 응대 매뉴얼로 기억해둬'
function readingClient(calls = [], { gate = 'prev', gateConfidence = 0.95 } = {}) {
  return { calls, decide: async request => {
    calls.push(request)
    const holds = request.input.includes(FACT_WORDS)
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_remember_prev') answers[q.name] = choice(gate, gateConfidence)
      else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(holds ? 'fact' : 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(FACT_NONE)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice('real')
      else if (q.name === 'statement') answers.statement = choice('neither')
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function makeReading(fx, { on, prev = PREV_FACT, calls = [], ...clientOpts } = {}) {
  return { calls, m: createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, store: () => fx.store, client: readingClient(calls, clientOpts),
    ...(on ? { rememberPrev: () => true } : {}), prevOf: async () => prev, writeText: async () => 'C사 납품 단가' }) }
}
test('remember prev (L193): scene 6 and 7 shaped messages (the fact is only in the answer before, the person adds some words) propose the answer\'s fact; flag off proposes nothing', async t => {
  for (const [i, said] of [SCENE_6, SCENE_7].entries()) {
    const { m, calls } = makeReading(fixture(t), { on: true })
    const p = await m.propose({ message: said, turn: turnN(10 + i) })
    assert.equal(p.status, 'proposal', said); assert.equal(p.newThing, true)
    assert.equal(p.receipt.rememberPrev.value, 'prev')
    const factCall = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
    assert.equal(firstLine(factCall), said, 'the person\'s own words stay first in the judged text')
    assert.ok(factCall.input.includes(FACT_WORDS))
    assert.match(p.confirmText, /^앞 답에서 말한 새 대상을/)
    const gate = calls.find(c => c.questions.some(q => q.name === 'membrain_remember_prev'))
    assert.ok(gate.input.includes(FACT_WORDS) && gate.input.endsWith(PREV_FACT), 'the pointing question shows the whole answer')
    assert.match(gate.questions[0].prompt ?? gate.questions[0].question ?? JSON.stringify(gate.questions[0]), /in whole or in part/)
    // flag off: no pointing question, the message alone is judged, nothing is proposed
    const off = makeReading(fixture(t), { on: false })
    const none = await off.m.propose({ message: said, turn: turnN(20 + i) })
    assert.notEqual(none.status, 'proposal')
    assert.equal(off.calls.some(c => c.input.includes(FACT_WORDS)), false)
    assert.equal(off.calls.some(c => c.questions.some(q => q.name === 'membrain_remember_prev')), false)
  }
  // the decision model says the message does not point at the answer: the answer is not read at all
  const other = makeReading(fixture(t), { on: true, gate: 'other' })
  assert.notEqual((await other.m.propose({ message: SCENE_7, turn: turnN(30) })).status, 'proposal')
  assert.equal(other.calls.filter(c => c.input.includes(FACT_WORDS)).length, 1, 'only the pointing question shows the answer')
})

// Round m (L215): flag EGDESK_MEMBRAIN_RESEARCH (wording of the fact kind and new-thing descriptions only). Made-up sentences.
import { NEW_THING_KINDS_RESEARCH, RESEARCH_SCOPE } from './egdesk-membrain-facts.mjs'
const S_RESEARCH = 'B사는 ISO 인증을 받았고 제품군이 세 가지래.'
const researchScript = { [S_RESEARCH]: { fact: 'fact', newThing: 'real' } }
const optText = q => JSON.stringify(q.choices)
async function runResearch(t, flags) {
  const fx = fixture(t)
  const calls = [], m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, store: () => fx.store, client: client(researchScript, calls),
    newThing: () => flags.newThing !== false, ...(flags.research ? { research: () => true } : {}), writeText: async () => 'B사 거래처' })
  const p = await m.propose({ message: S_RESEARCH, turn: turnN(1) })
  return { p, calls }
}
const qOf = (calls, name) => calls.flatMap(c => c.questions).find(q => q.name === name)
test('research (L215): on adds the scope sentence to the fact kind and the new-thing choices; names, values and flow stay', async t => {
  const on = await runResearch(t, { research: true }), off = await runResearch(t, {})
  assert.ok(optText(qOf(on.calls, 'membrain_fact_kind')).includes(RESEARCH_SCOPE.trim()))
  const nt = qOf(on.calls, 'membrain_fact_new_thing')
  assert.ok(optText(nt).includes(RESEARCH_SCOPE.trim()))
  assert.ok(optText(nt).includes(NEW_THING_KINDS_RESEARCH.other))
  assert.equal(optText(nt).includes(NEW_THING_KINDS_RESEARCH.other.slice(0, 20)), true)
  assert.deepEqual(nt.choices.map(c => c.value), qOf(off.calls, 'membrain_fact_new_thing').choices.map(c => c.value))
  assert.deepEqual(on.calls.map(c => c.questions.map(q => q.name)), off.calls.map(c => c.questions.map(q => q.name)))
  // flow: the model answers real -> the same new-thing proposal as without the flag
  assert.equal(on.p.status, 'proposal'); assert.equal(on.p.newThing, true)
  assert.equal(off.p.status, 'proposal'); assert.equal(off.p.newThing, true)
  assert.equal(on.p.confirmText, off.p.confirmText)
})
test('research (L215): off is byte-identical (also research on without the new-thing flag changes nothing)', async t => {
  const off = await runResearch(t, {})
  const none = await runResearch(t, { newThing: false, research: true })
  const base = await runResearch(t, { newThing: false })
  assert.equal(JSON.stringify(none.calls), JSON.stringify(base.calls))
  const k = qOf(off.calls, 'membrain_fact_kind'), nt = qOf(off.calls, 'membrain_fact_new_thing')
  assert.ok(!optText(k).includes('researched') && !optText(nt).includes('researched'))
  assert.equal(k.choices.find(c => c.value === 'fact').description, NEW_THING_FACT_KINDS.fact)
  assert.deepEqual(nt.choices.map(c => c.description), [NEW_THING_KINDS.real, NEW_THING_KINDS.other])
  const again = await runResearch(t, {})
  assert.equal(JSON.stringify(again.calls), JSON.stringify(off.calls))
})
