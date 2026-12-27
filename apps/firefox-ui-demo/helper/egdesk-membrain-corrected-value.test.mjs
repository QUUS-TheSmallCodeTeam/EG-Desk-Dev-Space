import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { ONTOLOGY_STORE_SCHEMA_VERSION, openOntologyStore, validateOntologyGraph } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { MULTI_THING_TEXT } from './egdesk-membrain-facts.mjs'
import { untoldFacts } from './egdesk-corrected-value.mjs'
import { MEMBRAIN_CONFLICT_TEXT } from './egdesk-membrain-conflict.mjs'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { agentRecordsOf, graphForAgent, stripProhibitedFromGraph } from './egdesk-ontology-agent-scope.mjs'
import { usedItemsOfRun, usedRows } from '../overlay/resources/EGDeskMemoryUsed.sys.mjs'

// A value the person corrected is not written again (flag EGDESK_MEMBRAIN_CORRECTED_VALUES, only with EGDESK_MEMBRAIN_CONFLICT; the store's option correctedValues; off = the store as it was). Said again by the
// person it is written: it takes the place of the current value when the decision model says so, and stands beside it when nobody did; without the person's words it is refused. Made-up sentences, a fake decision model, a store in a temporary folder.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const sha = value => createHash('sha256').update(value).digest('hex')
function conceptsOnly() {
  const g = structuredClone(seedGraph)
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const THING = seedGraph.nodes.find(n => n.id === 'company-server') ? 'company-server' : seedGraph.nodes.find(n => n.type === 'concept_handle' && n.snapshotId == null && n.timeSlice == null).id
const OLD = '설치비는 52만 원이야', NOW = '설치비는 48만 원이야'
function open(t, on = true, graph = conceptsOnly()) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-corrected-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath, ...(on ? { correctedValues: () => true } : {}) })
  store.importGraph(graph)
  t.after(() => { try { store.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  return { store, dbPath }
}
const AUTO = { auto: true, source: 'membrain' }
let n = 0
const say = (store, text, extra = {}) => store.applyFactNote({ aboutConceptId: THING, label: '설치비 · 사실', text, said: text, provenance: { confirmationId: `c${++n}`, ...AUTO }, ...extra })
// 52 was said first, then corrected to 48 (the way the automatic record writes a replacement)
function corrected(store, scope = null) {
  const old = say(store, OLD, { scope })
  const now = say(store, NOW, { scope, conflict: { mode: 'replace', priors: [{ id: old.nodeId, source: { changeId: old.changeId } }] } })
  return { old, now }
}
const node = (store, id) => store.readGraph().nodes.find(item => item.id === id)
const live = store => store.readGraph().nodes.filter(item => item.type === 'fact' && !item.supersededBy).map(item => item.value)
const refused = (store, act) => {
  const before = JSON.stringify(store.readGraph())
  assert.throws(act, error => error.code === 'MEMORY_CORRECTED_VALUE' && error.httpStatus === 409)
  assert.equal(JSON.stringify(store.readGraph()), before, 'nothing was written')
}

test('an Agent or an engine that writes the corrected value back without the person\'s words is refused, whatever the spacing; other values are written as before', t => {
  const { store } = open(t)
  corrected(store)
  refused(store, () => say(store, OLD, { said: undefined }))
  for (const text of ['설치비는  52만원이야.', '설치비는 52만 원이다', '설치비는 52만 원입니다.', '설치비는 52만 원']) refused(store, () => say(store, text, { said: undefined }))
  refused(store, () => say(store, '금액 정리', { said: undefined, displayFact: OLD }))
  refused(store, () => say(store, OLD, { said: undefined, scope: { agentProfileId: 'agent-a', agentLabel: null } }), 'an Agent-only record of a value corrected for everyone')
  assert.deepEqual(live(store), [NOW])
  say(store, '설치비는 45만 원이야', { said: undefined }); say(store, NOW, { said: undefined })
  assert.deepEqual(live(store), [NOW, '설치비는 45만 원이야', NOW], 'only a replaced value is watched')
})

test('a number that only looks like the old one is another value; a value corrected about another thing is not this one', t => {
  const { store } = open(t)
  const old = say(store, '용량은 1.5GB')
  say(store, '용량은 2GB', { conflict: { mode: 'replace', priors: [{ id: old.nodeId, source: null }] } })
  say(store, '용량은 15GB', { said: undefined })
  refused(store, () => say(store, '용량은 1.5GB', { said: undefined }))
  for (const text of ['용량은 1.5TB', '용량은 1.5GB가 아니다']) { say(store, text, { said: undefined }) } // another unit, the opposite
  const other = seedGraph.nodes.find(item => item.id !== THING && item.type === 'concept_handle' && item.snapshotId == null && item.timeSlice == null)
  say(store, '용량은 1.5GB', { said: undefined, aboutConceptId: other.id })
  assert.equal(store.integrity().ok, true)
})

test('said again by the person: it takes the place of the current value when the decision model says it replaces it, undone byte for byte; with no such answer both stand', t => {
  const { store } = open(t)
  const { now } = corrected(store)
  const before = store.readGraph(), same = (one, other) => assert.deepEqual({ ...one, membrainLog: null, correctedValues: null }, { ...other, membrainLog: null, correctedValues: null })
  const again = say(store, OLD, { conflict: { mode: 'replace', priors: [{ id: now.nodeId, source: { changeId: now.changeId } }] } })
  assert.deepEqual(live(store), [OLD]); assert.equal(node(store, now.nodeId).supersededBy, again.nodeId)
  assert.deepEqual(told(store).map(c => c.summary), [`${OLD} | 전에는: ${NOW}`])
  store.revertChange(again.changeId)
  same(store.readGraph(), before); assert.deepEqual(live(store), [NOW])
  // nobody judged it: both are values of today, as without this option, and neither is told as what it was before
  const beside = open(t).store; corrected(beside); say(beside, OLD)
  assert.deepEqual(live(beside), [NOW, OLD]); assert.deepEqual(told(beside).map(c => c.summary), [NOW, OLD]); assert.equal(unfolded(beside).includes('전에는'), false)
})

test('undoing the correction still brings the old value back, and so does choosing the old value in the ontology window', t => {
  const { store } = open(t)
  const { old, now } = corrected(store)
  store.revertChange(now.changeId)
  assert.deepEqual(live(store), [OLD]); assert.equal('supersededBy' in node(store, old.nodeId), false)
  const second = open(t).store, pair = corrected(second)
  assert.equal(second.resolveFactConflict({ keepFactId: pair.old.nodeId }).status, 'resolved')
  assert.deepEqual(live(second), [OLD])
})

test('several things in one message: a line matching a corrected old value is never dropped silently; both stand and nothing is pushed out', async t => {
  const { store } = open(t)
  const { now } = corrected(store)
  const things = [{ aboutConceptId: THING, label: '설치비 · 사실', text: '설치비는 52만 원이다' }, { newConcept: { label: '운송비', body: '# 운송비\n\n운송비' }, label: '운송비 · 사실', text: '운송비는 10만 원이다' }]
  const before = store.readGraph(), done = store.applyFactNotes({ things, said: '설치비는 처음 말한 금액으로 하고 운송비는 10만 원이야', provenance: { confirmationId: `c${++n}` } })
  assert.deepEqual(live(store), [NOW, '설치비는 52만 원이다', '운송비는 10만 원이다'])
  assert.equal(node(store, now.nodeId).supersededBy, undefined, 'nothing is pushed out')
  assert.deepEqual([done.createdCount, done.skippedCount, done.aboutConceptIds.length], [1, undefined, 2])
  store.revertChange(done.changeId); assert.deepEqual({ ...store.readGraph(), membrainLog: null, correctedValues: null }, { ...before, membrainLog: null, correctedValues: null })
  // a single line reverting to the first value in indirect words is written too, never refused with MEMORY_CORRECTED_VALUE
  store.applyFactNotes({ things: things.slice(0, 1), said: '설치비는 처음 말한 금액으로 해', provenance: { confirmationId: `c${++n}`, ...AUTO } })
  assert.deepEqual(live(store), [NOW, '설치비는 52만 원이다'])
  assert.equal(store.integrity().ok, true)
  // from the talk on: both facts are written and counted in the receipt
  const talked = open(t).store, name = seedGraph.nodes.find(item => item.id === THING).label; corrected(talked)
  const pick = { membrain_fact_kind: 'fact', membrain_fact_things: 'two', membrain_fact_new_thing: 'real', statement: 'neither' }
  const client = { decide: async ({ questions }) => ({ model: 'fake', latencyMs: 1, usage: null, answers: Object.fromEntries(questions.map(q => { const value = pick[q.name] ?? q.choices.at(-1).value; return [q.name, { type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }] }] })) }) }
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, multiThing: () => true, store: () => talked, client,
    writeText: async () => JSON.stringify({ things: [{ name, fact: '설치비는 52만 원이다' }, { name: '운송비', fact: '운송비는 10만 원이다' }] }) })
  const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }, p = await m.propose({ message: '설치비는 처음 말한 금액으로 하고 운송비는 10만 원이야', turn })
  assert.equal(p.multiCount, 2); let job = m.confirm({ proposalId: p.proposalId, turn }); for (let k = 0; k < 200 && job.status === 'running'; k++) { await new Promise(r => setTimeout(r, 5)); job = m.job(job.jobId) }
  assert.equal(job.status, 'done'); assert.equal(job.doneText, MULTI_THING_TEXT.done(1, 1)); assert.deepEqual(live(talked), [NOW, '설치비는 52만 원이다', '운송비는 10만 원이다'])
})

// Everyday Korean phrasing (처음 말한 금액, 두 시, 원래 분, 과장님, 세 명, 이번 달 말, 쉰두 만 원 등): never dropped by text heuristics.
test('several things in one message: indirect Korean wording for a corrected old value is written beside the current one without dropping', t => {
  const cost = { aboutConceptId: null, label: '운송비 · 사실', text: '운송비는 10만 원이다' }
  const cases = [
    ['설치비는 52만 원이야', '설치비는 48만 원이야', '설치비는 52만 원이다', ['설치비는 처음 말한 금액으로 하고 운송비는 10만 원이야', '설치비는 쉰두 만 원이고 운송비는 10만 원이야']],
    ['회의는 14시야', '회의는 16시야', '회의는 14시다', ['회의는 두 시로 하고 운송비는 10만 원이야']],
    ['담당은 김과장이야', '담당은 박대리야', '담당은 김과장이다', ['담당은 원래 분으로 하고 운송비는 10만 원이야', '담당은 과장님으로 하고 운송비는 10만 원이야']],
    ['인원은 3명이야', '인원은 5명이야', '인원은 3명이다', ['인원은 세 명으로 하고 운송비는 10만 원이야']],
    ['납기는 12월 31일이야', '납기는 1월 15일이야', '납기는 12월 31일이다', ['납기는 이번 달 말로 하고 운송비는 10만 원이야']],
  ]
  const other = seedGraph.nodes.find(item => item.id !== THING && item.type === 'concept_handle' && item.snapshotId == null && item.timeSlice == null).id
  for (const [first, now, line, messages] of cases) for (const message of messages) {
    const { store } = open(t); replace(store, now, say(store, first))
    const done = store.applyFactNotes({ things: [{ aboutConceptId: THING, label: '한빛물산 · 사실', text: line }, { ...cost, aboutConceptId: other }], said: message, provenance: { confirmationId: `c${++n}`, ...AUTO } })
    assert.deepEqual(live(store), [now, line, cost.text], `"${message}" / "${line}"`); assert.equal(done.skippedCount, undefined)
  }
})

test('several things in one message, one of them a forgotten value: only that line is left out, and nothing of it stays; with the option off the whole record is refused', t => {
  for (const on of [true, false]) {
    const { store } = open(t, on), gone = say(store, OLD); store.applyMemoryForbid({ factId: gone.nodeId })
    const before = JSON.stringify(store.readGraph()), things = [{ aboutConceptId: THING, label: '설치비 · 사실', text: OLD }, { newConcept: { label: '운송비', body: '# 운송비\n\n운송비' }, label: '운송비 · 사실', text: '운송비는 10만 원이다' }]
    const act = (list = things) => store.applyFactNotes({ things: list, said: '운송비는 10만 원이고 설치비는 그대로야', provenance: { confirmationId: `c${++n}` } })
    const no = error => error.code === 'MEMORY_PROHIBITED' && error.httpStatus === 409
    assert.throws(() => act(things.slice(0, 1)), no); assert.equal(JSON.stringify(store.readGraph()), before, 'nothing else to write: refused as before')
    if (!on) { assert.throws(act, no); assert.equal(JSON.stringify(store.readGraph()), before); continue }
    const done = act()
    assert.deepEqual(live(store), ['운송비는 10만 원이다']); assert.deepEqual([done.createdCount, done.skippedCount, done.changed], [1, 1, 3])
    assert.equal(done.aboutConceptIds.includes(THING), false); assert.equal(store.integrity().ok, true)
    assert.throws(() => say(store, OLD), no, 'the forgotten value is still not written')
  }
})

test('what the person writes in the ontology window is written as before, a value that was corrected too', t => {
  const { store } = open(t)
  const first = store.recordPersonFact({ subjectId: THING, factText: OLD })
  store.editPersonFact({ factId: first.factId, newFactText: NOW })
  const again = store.recordPersonFact({ subjectId: THING, factText: OLD })
  assert.equal(again.status, 'recorded'); assert.deepEqual(live(store), [NOW, OLD])
  assert.equal(store.editPersonFact({ factId: again.factId, newFactText: '운송비는 10만 원이야' }).status, 'edited'); assert.deepEqual(live(store), [NOW, '운송비는 10만 원이야'])
})

// A store with a talk: record(message) runs the automatic record of one message; judge.relation is what the fake decision model says of it and the facts already there.
function talk(store) {
  const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }] })
  const judge = { relation: 'replace' }
  const client = { decide: async ({ questions }) => ({ model: 'fake', latencyMs: 1, usage: null, answers: Object.fromEntries(questions.map(q => {
    const values = q.choices.map(c => c.value)
    const pick = { membrain_fact_conflict: judge.relation, membrain_correction: 'keep', membrain_fact_kind: 'fact', statement: 'neither', membrain_fact_target: values.find(v => v !== '목록에 없음') }[q.name]
    return [q.name, choice(pick ?? values.find(v => v === 'no listed plan') ?? values[0])]
  })) }) }
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, auto: () => true, conflict: () => true, store: () => store, client, writeText: async () => 'x' })
  let i = 0
  const record = async message => {
    i += 1
    const p = await m.propose({ message, turn: { conversationId: 'c1', runId: `r${i}`, answerId: `a${i}` } })
    for (let k = 0; k < 200; k++) { const job = m.job(p.jobId); if (job.status !== 'running') return job; await new Promise(r => setTimeout(r, 5)) }
    throw new Error('job did not finish')
  }
  return { judge, record }
}

test('talk to record: 52, then 48, then 52 again: the decision model says what it is, and with "one more fact" or no answer nothing is pushed out', async t => {
  for (const [relation, want] of [['replace', [OLD]], ['add', [NOW, OLD]]]) {
    const { store } = open(t), { judge, record } = talk(store)
    assert.equal((await record(OLD)).status, 'done'); assert.equal((await record(NOW)).status, 'done'); assert.deepEqual(live(store), [NOW])
    judge.relation = relation
    const job = await record(OLD) // the same sentence in the same conversation: a new statement, not a repeat of the old record
    assert.equal(job.status, 'done'); assert.deepEqual(live(store), want)
    assert.equal(job.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.replaced('')), relation === 'replace', 'the line under the answer says what was done')
  }
})

// What an answering engine and the decision model are given of these facts, and what the line under the answer unfolds.
const told = store => candidatesFromOntologyGraph(store.readGraph(), { conflictRead: true }).filter(c => c.id.startsWith('ontology:fact-'))
const toldText = store => told(store).map(c => `${c.summary}\n${c.loadText?.() ?? ''}`).join('\n')
const unfolded = store => {
  const graph = stripProhibitedFromGraph(store.readGraph()), items = told(store).map(c => ({ id: c.id, title: c.title, source: `ontology/facts/${c.id.slice('ontology:'.length)}.md` }))
  return usedRows(usedItemsOfRun({ activities: [{ kind: 'decisionContext', detail: { attached: true, items } }] }), { graph }).map(row => `${row.what} ${row.where}`).join('\n')
}
const replace = (store, text, prior, extra = {}) => say(store, text, { conflict: { mode: 'replace', priors: [{ id: prior.nodeId, source: { changeId: prior.changeId } }] }, ...extra })

test('a correction judged wrongly once: the value it pushed out, said again, stands beside the good one instead of pushing it out', async t => {
  for (const [first, second] of [['담당은 김과장이야', NOW], ['담당 김과장', '설치비 48만 원'], ['한빛물산 담당은 김과장이야', '한빛물산 주소는 서울이야'], ['설치비는 48만 원으로 해', '운송비도 10만 원으로 해']]) {
    const { store } = open(t), { judge, record } = talk(store)
    await record(first); await record(second); assert.deepEqual(live(store), [second], 'judged wrongly: one fact replaced the other')
    judge.relation = 'add'; await record(first)
    assert.deepEqual(live(store), [second, first]); assert.deepEqual(told(store).map(item => item.summary), [second, first], 'a value of today is not told as an earlier one'); assert.equal(unfolded(store).includes('전에는'), false)
    // several things in one message: nobody is asked, both stand
    const several = open(t).store; replace(several, second, say(several, first))
    several.applyFactNotes({ things: [{ aboutConceptId: THING, label: '담당 · 사실', text: first }], said: first, provenance: { confirmationId: `c${++n}`, ...AUTO } })
    assert.deepEqual(live(several), [second, first]); assert.equal(several.integrity().ok, true)
  }
})

// What is given to AI (the answering engine and the decision model) and unfolded under the answer.
// Broken-chain replaced facts stay out of AI and out of "전에는", while the ontology map (stripProhibitedFromGraph) still shows un-forgotten replaced records as (옛).
const given = store => `${toldText(store)}\n${unfolded(store)}\n${JSON.stringify(graphForAgent(store.readGraph(), null))}`
const reopened = (t, dbPath, on = true) => { const store = openOntologyStore({ dbPath, ...(on ? { correctedValues: () => true } : {}) }); t.after(() => { try { store.close() } catch {} }); return store }
const forget = (store, fact) => store.applyMemoryForbid({ factId: fact.nodeId })

test('one value of a chain forgotten: no value of it is told as "전에는" any more, in whatever words it was written; the value of today stays', t => {
  for (const [first, now, again, mark] of [
    [OLD, NOW, OLD, '52만'], [OLD, NOW, '설치비 다시 520,000원으로 해', '52만'], ['설치비는 오십이만 원이야', NOW, OLD, '오십이만'],
    ['번호는 010-0000-1234야', '번호는 010-0000-9999야', '번호 다시 010-0000-1234로 해', '0000-1234'], ['할인율은 15%야', '할인율은 10%야', '할인율은 15퍼센트로 다시', '15%'], ['김과장이 담당이야', '이제 박대리가 맡아', '담당은 김과장이야', '김과장'],
  ]) {
    const { store, dbPath } = open(t)
    const a = say(store, first), b = replace(store, now, a), c = replace(store, again, b)
    assert.ok(toldText(store).includes('전에는'), 'before: it says what it was')
    forget(store, c)
    assert.deepEqual(live(store), [now]); assert.equal(given(store).includes(mark), false, `${first} → ${now} → ${again}`); assert.equal(given(store).includes('전에는'), false)
    assert.ok(node(store, a.nodeId), 'the earlier record itself is not removed: nobody asked for it')
    assert.equal(stripProhibitedFromGraph(store.readGraph()).nodes.some(item => item.id === c.nodeId), false, 'the forgotten value itself is gone from the ontology map too')
    // what comes later is a value of the same chain: still nothing of before
    const d = replace(store, '새 값은 이것이야', b); assert.deepEqual(told(store).map(item => item.summary), ['새 값은 이것이야']); assert.equal(given(store).includes(now), false)
    const e = replace(store, '더 새 값', d); assert.equal(unfolded(store).includes('전에는'), false, 'broken chain stays quiet in the unfolded line too'); assert.ok(e)
    assert.equal(store.integrity().ok, true); store.close()
    const later = reopened(t, dbPath); assert.deepEqual(told(later).map(item => item.summary), ['더 새 값']); assert.equal(given(later).includes(mark), false); assert.ok(d)
  }
})

// Nobody said which it is, so the value said again stands beside the current one, with no link to the earlier record of it. Forgotten or undone, it must not come back as "전에는: ..." of that earlier record.
test('a value that stood beside the current one forgotten or undone: the earlier record of it is not told as "전에는", in whatever words it was written; the records stay as they are', async t => {
  const other = seedGraph.nodes.find(item => item.id !== THING && item.type === 'concept_handle' && item.snapshotId == null && item.timeSlice == null).id
  const spoken = store => `${toldText(store)}\n${unfolded(store)}`
  for (const [isForget, act] of [[true, (store, fact) => forget(store, fact)], [false, (store, fact) => store.revertChange(fact.changeId)]]) for (const [first, now, again, mark] of [[OLD, NOW, OLD, '52만'], [OLD, NOW, '설치비 다시 520,000원으로 해', '52만'], ['번호는 010-0000-1234야', '번호는 010-0000-9999야', '번호 다시 01000001234로 해', '0000-1234']]) {
    const { store, dbPath } = open(t)
    const a = say(store, first), kept = say(store, '용량은 1GB', { aboutConceptId: other }); replace(store, '용량은 2GB', kept, { aboutConceptId: other }); replace(store, now, a)
    const c = say(store, again)
    assert.deepEqual(live(store).slice(-2), [now, again]); act(store, c)
    assert.deepEqual(told(store).map(item => item.summary), ['용량은 2GB', now], 'anything written before the forget or undo tells no "전에는"'); assert.equal(spoken(store).includes(mark), false)
    assert.equal(stripProhibitedFromGraph(store.readGraph()).nodes.some(item => item.id === a.nodeId), !(isForget && first === again), isForget && first === again ? 'the exact forgotten value is hidden from the ontology map too' : 'the ontology window still has the replaced record: nobody asked to forget it')
    store.close(); assert.equal(spoken(reopened(t, dbPath)).includes(mark), false)
    // the same when the earlier record still stood at that time and is corrected only later
    const { store: later } = open(t), d = say(later, first); act(later, say(later, again))
    await new Promise(r => setTimeout(r, 3)); const e = replace(later, now, d); assert.deepEqual(told(later).map(item => item.summary), [now]); assert.equal(spoken(later).includes(mark), false)
    // what is written after that is told as before
    replace(later, '새 값은 이것이야', e); assert.deepEqual(told(later).map(item => item.summary), [`새 값은 이것이야 | 전에는: ${now}`]); assert.equal(spoken(later).includes(mark), false)
    // the change log keeps 200 rows: found once, it stays found
    const graph = later.readGraph(); assert.ok(graph.correctedValues.quiet.includes(d.nodeId)); graph.membrainLog = []
    const trimmed = open(t, true, graph).store; assert.equal(spoken(trimmed).includes(mark), false); assert.ok(trimmed.readGraph().correctedValues.quiet.includes(d.nodeId))
  }
})

test('the value just recorded undone ("52만 원은 잊어 줘" taken as an undo): the earlier 52 is not told as "전에는" either', t => {
  const { store } = open(t)
  const a = say(store, OLD), b = replace(store, NOW, a), c = replace(store, OLD, b)
  store.revertChange(c.changeId)
  assert.deepEqual(told(store).map(item => item.summary), [NOW]); assert.equal(toldText(store).includes('52만'), false); assert.equal(unfolded(store).includes('52만'), false)
  // undoing a plain correction gives the old value back as the value of today
  const plain = open(t).store, e = say(plain, OLD), f = replace(plain, NOW, e); plain.revertChange(f.changeId); assert.deepEqual(told(plain).map(item => item.summary), [OLD])
})

test('a middle value forgotten: the value before it does not come back as a value of today; the last one forgotten: the one it replaced stands again', t => {
  const { store } = open(t)
  const a = say(store, '설치비는 50만 원이야'), b = replace(store, OLD, a), c = replace(store, NOW, b)
  forget(store, b)
  assert.deepEqual(live(store), [NOW]); assert.equal(node(store, a.nodeId).supersededBy, c.nodeId); assert.equal(/5[02]만/.test(given(store)), false)
  const last = open(t).store, g = say(last, OLD), h = replace(last, '설치비는 52만 원이 아니라 48만 원이야', g)
  forget(last, h); assert.deepEqual(told(last).map(item => item.summary), [OLD])
  for (const s of [store, last]) assert.equal(s.integrity().ok, true)
})

test('nothing else goes with a forgotten value: another matter of the same amount, a chain judged wrongly, another person, another day; and it can be said again', t => {
  // [facts said one after another; '>' replaces the one before it] , the one forgotten, what stays of today
  for (const [lines, gone, stay] of [
    [['김과장 수당은 30만 원이야', '> 김과장 수당은 40만 원이야', '> 김과장 수당은 30만 원이야', '박대리 수당은 30만 원이야'], 3, ['김과장 수당은 30만 원이야']],
    [['월 사용료 52만 원', '> 월 사용료 48만 원', '> 월 사용료 52만 원', '설치비 52만 원'], 3, ['월 사용료 52만 원']],
    [['월 사용료는 52만 원이야', '> 설치비는 52만 원이야', '월 사용료는 52만 원이야'], 1, ['월 사용료는 52만 원이야']],
    [['한빛물산 결제 금액 52만 원', '> 한빛물산 결제 금액 48만 원', '한빛상사 결제 금액 52만 원'], 2, ['한빛물산 결제 금액 48만 원']],
    [['납기 3월 5일', '> 납기 3월 9일', '회의 3월 5일 오후 2시'], 2, ['납기 3월 9일']],
    [['담당은 김과장이야', '> 담당은 박대리야', '김과장 연락처 010-0000-1234'], 2, ['담당은 박대리야']],
  ]) {
    const { store, dbPath } = open(t), said = []
    for (const line of lines) said.push(line.startsWith('> ') ? replace(store, line.slice(2), said.at(-1)) : say(store, line))
    const removed = store.readGraph().nodes.filter(item => item.type === 'fact').length
    forget(store, said[gone])
    const names = () => [...new Set(told(store).map(item => item.summary.split(' | ')[0]))]
    assert.deepEqual(names(), stay, lines.join(' / ')); assert.equal(store.readGraph().nodes.filter(item => item.type === 'fact').length, removed - 1, 'one record goes')
    const map = stripProhibitedFromGraph(store.readGraph()).nodes.filter(item => item.type === 'fact' && !item.supersededBy).map(item => item.value)
    assert.deepEqual([...new Set(map)], stay, 'the ontology window shows the same')
    store.close(); const later = reopened(t, dbPath); assert.ok(told(later).some(item => item.summary.startsWith(stay[0])))
    say(later, lines[0]); assert.deepEqual([...new Set(live(later))].sort(), [...new Set([...stay, lines[0]])].sort(), 'said again, it is written and pushes nothing out')
  }
})

test('a value forgotten in the version before this one: opened with this one, its chain tells no "전에는"', t => {
  for (const again of [OLD, '설치비 다시 52만 원으로 해', '설치비는 52만 원입니다']) {
    const { store, dbPath } = open(t, false) // the store as it is without the option
    const a = say(store, OLD), b = replace(store, NOW, a), c = replace(store, again, b); forget(store, c); store.close()
    const now = reopened(t, dbPath)
    assert.deepEqual(told(now).map(item => item.summary), [NOW], again); assert.equal(given(now).includes('52만'), false)
    // the change log keeps 200 rows; the chain stays closed after the row of the forgetting is gone
    for (let i = 0; i < 3; i++) say(now, `메모 ${i}`)
    const graph = now.readGraph(); assert.ok(graph.correctedValues.broken.includes(a.nodeId)); graph.membrainLog = []
    const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-trimmed-'))), trimmed = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite'), correctedValues: () => true })
    t.after(() => { try { trimmed.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
    trimmed.importGraph(graph); assert.equal(given(trimmed).includes('52만'), false)
  }
})

test('several things in one message, one of them forgotten or replaced in a closed chain: the other keeps when it was said and that it was automatic', async t => {
  const { store } = open(t)
  const done = store.applyFactNotes({ things: [{ aboutConceptId: THING, label: '설치비 · 사실', text: OLD }, { newConcept: { label: '운송비', body: '# 운송비\n\n운송비' }, label: '운송비 · 사실', text: '운송비는 10만 원이야' }], said: '설치비는 52만 원이고 운송비는 10만 원이야', provenance: { confirmationId: `c${++n}`, ...AUTO, messageSnippet: '설치비는 52만 원이고 운송비는 10만 원이야' } })
  const first = store.readGraph().nodes.find(item => item.value === OLD), b = replace(store, NOW, { nodeId: first.id, changeId: done.changeId }), c = replace(store, OLD, b)
  forget(store, c)
  assert.equal(given(store).includes('52만'), false)
  const ship = store.readGraph().nodes.find(item => item.value === '운송비는 10만 원이야')
  assert.ok(stripProhibitedFromGraph(store.readGraph()).membrainLog.some(row => row.provenance?.auto === true && row.added?.some(item => item.key === ship.id)))
  await new Promise(r => setTimeout(r, 3))
  const ship12 = replace(store, '운송비는 12만 원이야', { nodeId: ship.id, changeId: done.changeId }, { aboutConceptId: ship.about })
  assert.deepEqual(told(store).map(item => item.summary).filter(text => text.startsWith('운송비')), ['운송비는 12만 원이야'])
  replace(store, '운송비는 15만 원이야', ship12, { aboutConceptId: ship.about })
  assert.deepEqual(told(store).map(item => item.summary).filter(text => text.startsWith('운송비')), ['운송비는 15만 원이야 | 전에는: 운송비는 12만 원이야'])
})

test('option off: said, corrected, said again, forgotten and read exactly as before this option was there', t => {
  const { store } = open(t, false)
  const a = say(store, OLD), b = replace(store, NOW, a), c = replace(store, OLD, b), other = say(store, '점검비는 52만 원이야')
  assert.deepEqual(told(store).map(item => [item.summary, item.loadText()]), [OLD, '점검비는 52만 원이야'].map(text => [text, `# 설치비 · 사실\n\n${text}`]), 'no "전에는"')
  assert.equal(unfolded(store).includes('전에는'), false); assert.equal('correctedValues' in store.readGraph(), false)
  store.applyMemoryForbid({ factId: c.nodeId })
  // the record that was forgotten goes, the one it had replaced stands again, and every other record stays as it is
  assert.deepEqual(store.readGraph().nodes.filter(item => item.type === 'fact').map(item => [item.id, item.supersededBy]), [[a.nodeId, b.nodeId], [b.nodeId, null], [other.nodeId, undefined]])
  assert.deepEqual(store.readGraph().prohibitions.map(rule => rule.factId), [c.nodeId]); assert.deepEqual(live(store), [NOW, '점검비는 52만 원이야'])
  assert.deepEqual(told(store).map(item => item.summary), [NOW, '점검비는 52만 원이야'])
  // a middle one: the value before it stands again too
  const middle = open(t, false).store, e = say(middle, '설치비는 50만 원이야'), f = replace(middle, OLD, e); replace(middle, NOW, f)
  middle.applyMemoryForbid({ factId: f.nodeId }); assert.deepEqual(live(middle), ['설치비는 50만 원이야', NOW])
})

test('option off: the old value is written beside the current one with no mark, as before; what is stored with the option on opens in a store without it', t => {
  const off = open(t, false).store
  corrected(off)
  say(off, OLD, { said: undefined }); off.recordPersonFact({ subjectId: THING, factText: '운송비' })
  assert.deepEqual(live(off), [NOW, OLD, '운송비'])
  assert.equal(off.readGraph().edges.filter(e => e.relation === 'supersedes').length, 1)
  const { store, dbPath } = open(t)
  corrected(store); say(store, OLD)
  const graph = store.readGraph(), fields = list => [...new Set(list.flatMap(item => Object.keys(item)))].sort()
  // the same fields as a replacement already writes; no new column, table or version
  assert.deepEqual(fields(graph.edges.filter(e => e.relation === 'supersedes')), fields(off.readGraph().edges.filter(e => e.relation === 'supersedes')))
  assert.deepEqual(fields(graph.nodes.filter(e => e.type === 'fact')), fields(off.readGraph().nodes.filter(e => e.type === 'fact' && !e.humanDecision)))
  assert.deepEqual(fields(graph.membrainLog), fields(off.readGraph().membrainLog.filter(row => row.kind === 'fact_note')))
  validateOntologyGraph(graph); store.close()
  const db = new DatabaseSync(dbPath, { readOnly: true })
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, ONTOLOGY_STORE_SCHEMA_VERSION); assert.equal(ONTOLOGY_STORE_SCHEMA_VERSION, 1); db.close()
  const plain = openOntologyStore({ dbPath })
  const { correctedValues, ...stored } = graph
  assert.equal(correctedValues.on, true)
  try { const { correctedValues: mark, ...read } = plain.readGraph(); assert.equal(mark?.on ?? false, false, 'the readers of this store tell nothing new'); assert.equal(sha(JSON.stringify(read)), sha(JSON.stringify(stored))); assert.equal(plain.integrity().ok, true) } finally { plain.close() }
})

test('a change row with an item that names nothing does not keep the memory from opening', () => {
  assert.deepEqual(untoldFacts({ nodes: [{ id: 'f', type: 'fact', about: 'x' }], membrainLog: [{ kind: 'fact_note', at: '2026-12-01', added: [{ collection: 'edges' }, { collection: 'nodes' }] }] }), { broken: [], quiet: [] })
})

test('200 changes later the row of the corrected value is gone from the change log: the old value does not come back as a value of today', t => {
  for (const on of [true, false]) {
    const { store } = open(t, on); corrected(store); const graph = store.readGraph(); graph.membrainLog = []
    const later = open(t, on, graph).store
    assert.deepEqual(told(later).map(item => item.summary), on ? [`${NOW} | 전에는: ${OLD}`] : [NOW])
  }
})

test('same exact sentence already standing for the same Agent and thing: forgetting or undoing does not bring the older row back, and a later correction steps both aside', t => {
  const other = seedGraph.nodes.find(item => item.id !== THING && item.type === 'concept_handle' && item.snapshotId == null && item.timeSlice == null).id
  // 1) Forgetting 48 after 52 -> 48 -> 52 (exact same text): only one 52 stays active; later 45 leaves no 52 behind.
  const { store } = open(t)
  say(store, '거래처는 한빛물산이야')
  const a = say(store, OLD), b = replace(store, NOW, a), c = say(store, OLD)
  forget(store, b)
  assert.deepEqual(live(store), ['거래처는 한빛물산이야', OLD])
  assert.equal(node(store, a.nodeId).supersededBy, c.nodeId)
  replace(store, '설치비는 45만 원으로 내렸어', c)
  assert.deepEqual(live(store), ['거래처는 한빛물산이야', '설치비는 45만 원으로 내렸어'])
  assert.deepEqual(told(store).map(item => item.summary), ['거래처는 한빛물산이야', '설치비는 45만 원으로 내렸어'])
  assert.equal(store.integrity().ok, true)

  // 2) Undoing a wrong replacement after repeating the exact same text: only one row stays active; later correction steps both aside.
  const { store: undone } = open(t)
  const k1 = say(undone, '담당은 김과장이야'), wrong = replace(undone, NOW, k1), k2 = say(undone, '담당은 김과장이야')
  undone.revertChange(wrong.changeId)
  assert.deepEqual(live(undone), ['담당은 김과장이야'])
  assert.equal(node(undone, k1.nodeId).supersededBy, k2.nodeId)
  replace(undone, '담당은 박대리야', k2)
  assert.deepEqual(live(undone), ['담당은 박대리야'])
  assert.deepEqual(told(undone).map(item => item.summary), ['담당은 박대리야'])
  assert.equal(undone.integrity().ok, true)

  // 3) Only exact character-for-character match on the same Agent and same thing skips resurrection.
  const { store: diffWords } = open(t)
  const w1 = say(diffWords, OLD), w2 = replace(diffWords, NOW, w1); say(diffWords, '설치비는 520,000원이야')
  forget(diffWords, w2)
  assert.deepEqual(live(diffWords), [OLD, '설치비는 520,000원이야'])

  const { store: diffScope } = open(t)
  const s1 = say(diffScope, OLD, { scope: { agentProfileId: 'agent-a', agentLabel: null } })
  const s2 = replace(diffScope, NOW, s1, { scope: { agentProfileId: 'agent-a', agentLabel: null } })
  say(diffScope, OLD, { scope: { agentProfileId: 'agent-b', agentLabel: null } })
  diffScope.applyMemoryForbid({ factId: s2.nodeId, scope: { agentProfileId: 'agent-a' } })
  assert.equal(live(diffScope).filter(v => v === OLD).length, 2, 'different Agent does not block restoring agent-a')

  const { store: diffThing } = open(t)
  const t1 = say(diffThing, OLD), t2 = replace(diffThing, NOW, t1); say(diffThing, OLD, { aboutConceptId: other })
  forget(diffThing, t2)
  assert.equal(live(diffThing).filter(v => v === OLD).length, 2, 'different thing does not block restoring this thing')

  // 4) Option off: behaves as before.
  const { store: off } = open(t, false)
  const o1 = say(off, OLD), o2 = replace(off, NOW, o1); say(off, OLD)
  forget(off, o2)
  assert.deepEqual(live(off), [OLD, OLD])
})

test('reverting the standing duplicate after forgetting or undoing a wrong replacement restores the original record with no dangling supersededBy', t => {
  for (const way of ['forbid', 'revert']) {
    const { store } = open(t)
    const a = say(store, OLD), b = replace(store, NOW, a), c = say(store, OLD)
    if (way === 'forbid') forget(store, b)
    else store.revertChange(b.changeId)
    assert.equal(node(store, a.nodeId).supersededBy, c.nodeId)
    store.revertChange(c.changeId)
    const afterA = node(store, a.nodeId)
    assert.equal(node(store, c.nodeId), undefined, `${way}: c is removed`)
    assert.ok(afterA && !afterA.supersededBy, `${way}: a is restored as a standing fact with no dangling supersededBy`)
    assert.deepEqual(live(store), [OLD], `${way}: original fact remains live`)
    assert.deepEqual(told(store).map(item => item.summary), [OLD], `${way}: original fact is still told`)
    assert.equal(store.editPersonFact({ factId: a.nodeId, newFactText: '설치비는 45만 원이야' }).status, 'edited', `${way}: restored fact can still be edited`)
    assert.equal(store.integrity().ok, true)
  }

  // Multiple old identical rows pointing to the standing duplicate: reverting the duplicate restores exactly one and links the other to the restored row.
  const { store: multi } = open(t)
  const a1 = say(multi, OLD), a2 = say(multi, OLD)
  const b = say(multi, NOW, { conflict: { mode: 'replace', priors: [{ id: a1.nodeId, source: { changeId: a1.changeId } }, { id: a2.nodeId, source: { changeId: a2.changeId } }] } })
  const c = say(multi, OLD)
  forget(multi, b)
  assert.equal(node(multi, a1.nodeId).supersededBy, c.nodeId)
  assert.equal(node(multi, a2.nodeId).supersededBy, c.nodeId)
  multi.revertChange(c.changeId)
  const g = multi.readGraph()
  const ids = new Set(g.nodes.map(item => item.id))
  const dangling = g.nodes.filter(item => item.type === 'fact' && typeof item.supersededBy === 'string' && item.supersededBy && !ids.has(item.supersededBy))
  assert.deepEqual(dangling, [], 'no dangling supersededBy remains')
  assert.deepEqual(live(multi), [OLD], 'only one identical row stands live')
  assert.equal(multi.integrity().ok, true)
})

test('forgetting a value under another name stops "전에는" on every earlier fact too, even after merging the two names', async t => {
  const other = seedGraph.nodes.find(item => item.id !== THING && item.type === 'concept_handle' && item.snapshotId == null && item.timeSlice == null).id
  const spoken = store => `${toldText(store)}\n${unfolded(store)}`
  for (const act of [(store, fact) => forget(store, fact), (store, fact) => store.revertChange(fact.changeId)]) {
    const { store, dbPath } = open(t)
    const { now } = corrected(store)
    assert.ok(toldText(store).includes('52만'), 'before forgetting: former value is shown')
    const elsewhere = say(store, OLD, { aboutConceptId: other })
    act(store, elsewhere)
    assert.deepEqual(told(store).map(item => item.summary), [NOW])
    assert.equal(spoken(store).includes('52만'), false)
    assert.equal(spoken(store).includes('전에는'), false)
    store.mergeSubjects({ targetId: THING, sourceId: other })
    assert.equal(spoken(store).includes('52만'), false, 'merging the two names does not bring back "전에는"')
    // values written after the forget still get "전에는" when later replaced
    await new Promise(r => setTimeout(r, 3))
    const v45 = replace(store, '설치비는 45만 원이야', now)
    replace(store, '설치비는 42만 원이야', v45)
    assert.deepEqual(told(store).map(item => item.summary), ['설치비는 42만 원이야 | 전에는: 설치비는 45만 원이야'])
    assert.equal(spoken(store).includes('52만'), false)
    store.close()
    assert.equal(spoken(reopened(t, dbPath)).includes('52만'), false)
  }
})

test('broken-chain replaced facts stay hidden from AI, while the ontology map still shows un-forgotten records as (옛) and never shows the forgotten value itself', t => {
  // Scenario 5: 김과장 -> (wrongly replaced by) 52만 -> 48만; forget 52만 -> map hides 52만, keeps 김과장 (옛) so the person can choose it again; AI sees only 48만.
  const { store: s1 } = open(t)
  const kim1 = say(s1, '담당은 김과장이야'), f52 = replace(s1, OLD, kim1), f48 = replace(s1, NOW, f52)
  forget(s1, f52)
  assert.equal(given(s1).includes('김과장'), false); assert.equal(given(s1).includes('52만'), false)
  const map1 = stripProhibitedFromGraph(s1.readGraph())
  assert.equal(JSON.stringify(map1).includes('52만'), false, 'forgotten 52만 is gone from the map')
  const kimMap1 = map1.nodes.find(item => item.id === kim1.nodeId)
  assert.ok(kimMap1 && kimMap1.supersededBy === f48.nodeId, 'un-forgotten 김과장 stays visible as (옛) in the ontology map')
  assert.equal(s1.resolveFactConflict({ keepFactId: kim1.nodeId }).status, 'resolved')
  assert.deepEqual(live(s1), ['담당은 김과장이야'])

  // Scenario 5b: 김과장 -> 52만 -> 48만; forget 48만 -> map hides 48만, keeps 김과장 (옛) and 52만 (current); AI sees only 52만.
  const { store: s2 } = open(t)
  const kim2 = say(s2, '담당은 김과장이야'), g52 = replace(s2, OLD, kim2), g48 = replace(s2, NOW, g52)
  forget(s2, g48)
  assert.equal(given(s2).includes('김과장'), false); assert.equal(given(s2).includes('48만'), false)
  assert.deepEqual(told(s2).map(item => item.summary), [OLD])
  const map2 = stripProhibitedFromGraph(s2.readGraph())
  assert.equal(JSON.stringify(map2).includes('48만'), false, 'forgotten 48만 is gone from the map')
  assert.ok(map2.nodes.some(item => item.id === kim2.nodeId && item.supersededBy === g52.nodeId), 'un-forgotten 김과장 stays visible as (옛) in the ontology map')

  // Agent-only records in the ontology window also keep un-forgotten replaced records while hiding the forgotten one.
  const { store: s3 } = open(t), scope = { agentProfileId: 'agent-a', agentLabel: '지안' }
  const ak = say(s3, '담당은 김과장이야', { scope }), a52 = replace(s3, OLD, ak, { scope }), a48 = replace(s3, NOW, a52, { scope })
  s3.applyMemoryForbid({ factId: a48.nodeId, scope: { agentProfileId: 'agent-a' } })
  const agentRecs = agentRecordsOf(s3.readGraph())
  assert.ok(agentRecs.some(item => item.id === ak.nodeId), 'un-forgotten agent record stays in the ontology window')
  assert.equal(agentRecs.some(item => item.id === a48.nodeId), false, 'forgotten agent record is gone from the ontology window')
  assert.equal(graphForAgent(s3.readGraph(), 'agent-a').nodes.some(item => item.id === ak.nodeId), false, 'AI still does not receive broken-chain replaced record')
})

test('oscillating back to a value (52 -> 48 -> 52) and forgetting it hides the earlier identical prohibited row from ontology map, Agent records list, and AI while preserving OFF behavior', t => {
  for (const how of ['chain_replace', 'side_add']) {
    const { store } = open(t)
    const a = say(store, OLD), b = replace(store, NOW, a)
    const c = how === 'chain_replace' ? replace(store, OLD, b) : say(store, OLD)
    forget(store, c)
    const map = stripProhibitedFromGraph(store.readGraph())
    const ai = graphForAgent(store.readGraph(), null)
    assert.equal(map.nodes.some(item => item.id === a.nodeId), false, `${how}: earlier identical forgotten row is hidden from ontology map`)
    assert.equal(JSON.stringify(map).includes('52만'), false, `${how}: forgotten value does not leak in ontology map`)
    assert.equal(ai.nodes.some(item => item.id === a.nodeId), false, `${how}: earlier identical forgotten row is hidden from AI`)
    assert.deepEqual(told(store).map(item => item.summary), [NOW])
  }

  // Agent-scoped 52 -> 48 -> 52, forget 52: hidden from Agent records list and map, while a common 52 stays untouched.
  const { store: scoped } = open(t), scope = { agentProfileId: 'agent-a', agentLabel: '지안' }
  const common52 = say(scoped, OLD)
  const a1 = say(scoped, OLD, { scope }), b1 = replace(scoped, NOW, a1, { scope }), c1 = replace(scoped, OLD, b1, { scope })
  scoped.applyMemoryForbid({ factId: c1.nodeId, scope: { agentProfileId: 'agent-a' } })
  const agentRecs = agentRecordsOf(scoped.readGraph())
  assert.equal(agentRecs.some(item => item.id === a1.nodeId), false, 'earlier identical forgotten agent record is hidden from Agent records list')
  assert.ok(agentRecs.some(item => item.id === b1.nodeId), 'standing non-forgotten agent record stays in Agent records list')
  const scopedMap = stripProhibitedFromGraph(scoped.readGraph())
  assert.equal(scopedMap.nodes.some(item => item.id === a1.nodeId), false, 'earlier identical forgotten agent record is hidden from map')
  assert.ok(scopedMap.nodes.some(item => item.id === common52.nodeId), 'common record with same text stays untouched when only Agent-scoped record was forgotten')

  // Option off: unchanged from existing app behavior.
  const { store: off } = open(t, false)
  const oa = say(off, OLD), ob = replace(off, NOW, oa), oc = replace(off, OLD, ob)
  forget(off, oc)
  assert.ok(stripProhibitedFromGraph(off.readGraph()).nodes.some(item => item.id === oa.nodeId), 'OFF mode keeps existing behavior unchanged')
})

test('reverting conflict_resolve after re-selecting an older identical value (52 -> 48 -> 52, pick first 52, then undo) restores the chain without a cycle', t => {
  const assertNoCycle = store => {
    const facts = store.readGraph().nodes.filter(item => item.type === 'fact')
    const byId = new Map(facts.map(item => [item.id, item]))
    for (const fact of facts) {
      const seen = new Set()
      let cur = fact.id
      while (cur) {
        assert.equal(seen.has(cur), false, `supersededBy cycle detected at ${cur}`)
        seen.add(cur)
        cur = byId.get(cur)?.supersededBy ?? null
      }
    }
  }
  for (const on of [true, false]) {
    const { store } = open(t, on)
    const a = say(store, OLD), b = replace(store, NOW, a), c = replace(store, OLD, b)
    const resolved = store.resolveFactConflict({ keepFactId: a.nodeId })
    assert.equal(resolved.status, 'resolved')
    assert.deepEqual(live(store), [OLD])
    assertNoCycle(store)

    store.revertChange(resolved.changeId)
    assertNoCycle(store)
    assert.equal(node(store, a.nodeId).supersededBy, b.nodeId, `on=${on}: a points back to b`)
    assert.equal(node(store, b.nodeId).supersededBy, c.nodeId, `on=${on}: b still points to c`)
    assert.ok(!node(store, c.nodeId).supersededBy, `on=${on}: c stands live again`)
    assert.deepEqual(live(store), [OLD], `on=${on}: current memory does not disappear`)
    assert.deepEqual(told(store).map(item => item.summary), [OLD], `on=${on}: AI still receives current value`)
    assert.equal(store.integrity().ok, true)
  }
})

test('selecting an un-forgotten older fact across a forgotten prohibited link (50 -> 52 -> 48 -> 52, forget 52, pick 50) resolves cleanly while keeping OFF behavior unchanged', t => {
  const FIFTY = '설치비는 50만 원이야'
  const FORTY_FIVE = '설치비는 45만 원이야'
  // 1) Common chain: 50(d) -> 52(a) -> 48(b) -> 52(c), forget 52(c), then pick 50(d) in the ontology map.
  const { store } = open(t)
  const d = say(store, FIFTY), a = replace(store, OLD, d), b = replace(store, NOW, a), c = replace(store, OLD, b)
  forget(store, c)
  const mapBefore = stripProhibitedFromGraph(store.readGraph())
  assert.equal(mapBefore.nodes.some(item => item.id === a.nodeId), false, 'forgotten 52만 is hidden from the map')
  assert.equal(JSON.stringify(mapBefore).includes('52만'), false)
  const dInMap = mapBefore.nodes.find(item => item.id === d.nodeId)
  assert.ok(dInMap && dInMap.supersededBy === b.nodeId, 'un-forgotten 50만 stays visible as (옛) linked past hidden 52만 to 48만')
  assert.throws(() => store.resolveFactConflict({ keepFactId: a.nodeId }), err => err.code === 'MEMORY_PROHIBITED' && err.httpStatus === 409)

  const resolved = store.resolveFactConflict({ keepFactId: d.nodeId })
  assert.equal(resolved.status, 'resolved', 'choosing un-forgotten 50만 must resolve instead of noop')
  assert.deepEqual(resolved.supersededIds, [b.nodeId])
  assert.deepEqual(live(store), [FIFTY])
  assert.deepEqual(told(store).map(item => item.summary), [FIFTY])
  assert.equal(given(store).includes('52만'), false)
  const mapAfter = stripProhibitedFromGraph(store.readGraph())
  assert.equal(JSON.stringify(mapAfter).includes('52만'), false)
  assert.ok(mapAfter.nodes.some(item => item.id === d.nodeId && !item.supersededBy))
  assert.ok(mapAfter.nodes.some(item => item.id === b.nodeId && item.supersededBy === d.nodeId))
  assert.equal(store.integrity().ok, true)

  // Undoing that choice restores 48만 cleanly without a cycle.
  store.revertChange(resolved.changeId)
  assert.deepEqual(live(store), [NOW])
  assert.equal(stripProhibitedFromGraph(store.readGraph()).nodes.find(item => item.id === d.nodeId)?.supersededBy, b.nodeId)
  assert.equal(store.integrity().ok, true)

  // 2) Multi-hop chain with an un-forgotten node before the prohibited link: 50(d) -> 45(e) -> 52(a) -> 48(b) -> 52(c)
  const { store: multi } = open(t)
  const md = say(multi, FIFTY), me = replace(multi, FORTY_FIVE, md), ma = replace(multi, OLD, me), mb = replace(multi, NOW, ma), mc = replace(multi, OLD, mb)
  forget(multi, mc)
  const mRes = multi.resolveFactConflict({ keepFactId: md.nodeId })
  assert.equal(mRes.status, 'resolved')
  assert.deepEqual(mRes.supersededIds, [mb.nodeId], 'must skip hidden 52만 to supersede the active head 48만')
  assert.deepEqual(live(multi), [FIFTY])
  assert.equal(multi.integrity().ok, true)

  // 3) Agent-scoped chain works the same way.
  const { store: scoped } = open(t), scope = { agentProfileId: 'agent-a', agentLabel: '지안' }
  const sd = say(scoped, FIFTY, { scope }), sa = replace(scoped, OLD, sd, { scope }), sb = replace(scoped, NOW, sa, { scope }), sc = replace(scoped, OLD, sb, { scope })
  scoped.applyMemoryForbid({ factId: sc.nodeId, scope: { agentProfileId: 'agent-a' } })
  const sRes = scoped.resolveFactConflict({ keepFactId: sd.nodeId })
  assert.equal(sRes.status, 'resolved')
  assert.deepEqual(live(scoped), [FIFTY])
  assert.equal(agentRecordsOf(scoped.readGraph()).some(item => item.id === sa.nodeId), false)
  assert.equal(scoped.integrity().ok, true)

  // 4) Option off: unchanged from existing OFF behavior.
  const { store: off } = open(t, false)
  const od = say(off, FIFTY), oa = replace(off, OLD, od), ob = replace(off, NOW, oa), oc = replace(off, OLD, ob)
  forget(off, oc)
  assert.equal(off.resolveFactConflict({ keepFactId: od.nodeId }).status, 'noop')
  assert.ok(stripProhibitedFromGraph(off.readGraph()).nodes.some(item => item.id === oa.nodeId))
})

test('the bridge opens the store with the option of the same flag, only with EGDESK_MEMBRAIN_CONFLICT', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /openStore: options => openOntologyStore\(\{ \.\.\.options, correctedValues: \(\) => process\.env\.EGDESK_MEMBRAIN_CONFLICT === 'on' && process\.env\.EGDESK_MEMBRAIN_CORRECTED_VALUES === 'on' \}\)/)
})
