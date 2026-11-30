// Round l 8th pass (L149, flag EGDESK_MEMBRAIN_CHANGE_FACT): the 'changed' kind of the fact question, a changed value kept as a fact, a same-composition present not proposed, flag-off bytes,
// provider fallback kind, compare frame (M1..M4, facts-change). Fake client only.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { planFact, FACT_KINDS, FACT_KINDS_CHANGE, FACT_TARGET_MOST_SPECIFIC, factTargets } from './egdesk-membrain-facts.mjs'
import { planCreate, SAME_COMPOSITION_TEXT, REPLACE_NONE, CREATE_NONE } from './egdesk-membrain-create.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { judgmentKindOf } from './egdesk-decision-provider-fallback.mjs'
import { FACT_COMBO_NAMES, parseCombos, expandCombos, dryRun, runComparison, formatScenarioTable, oracleClient } from './egdesk-decision-compare.mjs'
import { LIVE_CHANGE_SCENARIOS, LIVE_CHANGE_CONV_SCENARIOS, LIVE_FACT_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { parseArgs } from '../scripts/egdesk-decision-compare.mjs'

const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const graph = () => JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const fakeFact = (kind, target, log = []) => ({ log, decide: async r => { log.push(r); const answers = Object.create(null)
  for (const q of r.questions) answers[q.name] = choice(q.name === 'membrain_fact_kind' ? kind : target)
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } })
const node = (id, label) => ({ id, label, type: 'hardware_resource', summary: `${label} summary` })
const occ = (refId, conceptId, label, parentRef, snapshotId, timeSlice) => ({ refId, conceptId, parentRef, label, snapshotId, subjectId: 'cs', timeSlice })
// the F1..F6 / M1..M4 sentences name 맥북, 서버 랙, RAM and Disk: a conversation-like graph that holds them
const factGraph = () => ({ nodes: ['RAM', 'Disk', '맥북', '서버 랙', '회사 서버'].map(l => node(l, l)), edges: [],
  snapshots: [{ snapshotId: 'cs@present', id: 'cs@present', subjectId: 'cs', timeSlice: 'present', label: '회사 서버 · 현재' }, { snapshotId: 'cs@future', id: 'cs@future', subjectId: 'cs', timeSlice: 'future', label: '회사 서버 · 미래' }],
  occurrences: [occ('a', '회사 서버', '회사 서버', null, 'cs@present', 'present'), occ('b', '맥북', '맥북', 'a', 'cs@present', 'present'), occ('c', 'RAM', 'RAM', 'b', 'cs@present', 'present'), occ('d', 'Disk', 'Disk', 'b', 'cs@present', 'present'),
    occ('e', '회사 서버', '회사 서버', null, 'cs@future', 'future'), occ('f', '서버 랙', '서버 랙', 'e', 'cs@future', 'future')] })
const kindQ = r => r.questions.find(q => q.name === 'membrain_fact_kind')

test('fact kind question: off = fact and other; on = fact, changed, other with the value-changed description', async () => {
  const off = fakeFact('other', 'RAM'), on = fakeFact('other', 'RAM')
  await planFact({ graph: graph(), message: 'm', client: off })
  await planFact({ graph: graph(), message: 'm', client: on, changeFact: true })
  assert.deepEqual(kindQ(off.log[0]).choices.map(c => c.value), ['fact', 'other'])
  assert.deepEqual(kindQ(on.log[0]).choices.map(c => c.value), ['fact', 'changed', 'other'])
  assert.match(kindQ(on.log[0]).choices[1].description, /number or a setting.*changed to a new value.*not a value change/)
  assert.deepEqual(Object.keys(FACT_KINDS_CHANGE), ['fact', 'changed', 'other']); assert.deepEqual(Object.keys(FACT_KINDS), ['fact', 'other'])
})

test('changed kind proposes the value after the change as a fact about the part (RAM, Disk); candidates hold the current parts', async () => {
  const names = factTargets(graph(), { focus: true }).map(t => t.label)
  assert.ok(names.includes('RAM') && names.includes('Disk'), names.join())
  for (const [target, label] of [['RAM', 'RAM'], ['Disk', 'Disk']]) {
    const found = await planFact({ graph: graph(), message: '메모리를 64GB로 늘렸어.', client: fakeFact('changed', target), changeFact: true, focus: true })
    assert.equal(found.status, 'fact'); assert.equal(found.fact.label, label)
  }
  // without the flag the same answer is not a fact; 'other' stays none
  assert.notEqual((await planFact({ graph: graph(), message: 'm', client: fakeFact('changed', 'RAM') })).status, 'fact')
  assert.equal((await planFact({ graph: graph(), message: 'm', client: fakeFact('other', 'RAM'), changeFact: true })).status, 'none')
})

test('flag off: planFact and planCreate request bytes identical when changeFact is absent, false, undefined or not exactly true', async () => {
  const bytes = async (extra) => { const c = fakeFact('fact', 'RAM'); await planFact({ graph: graph(), message: 'm', client: c, ...extra }); return JSON.stringify(c.log) }
  const a = await bytes({})
  for (const extra of [{ changeFact: false }, { changeFact: undefined }, { changeFact: 'on' }]) assert.equal(await bytes(extra), a)
  const createClient = () => { const log = []; return { log, decide: async r => { log.push(r); const answers = Object.create(null)
    for (const q of r.questions) answers[q.name] = choice(q.name === 'statement' ? 'present' : q.name === 'subject' ? '회사 서버' : q.name === 'membrain_create_dropped' ? REPLACE_NONE : q.choices[0].value)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
  const cb = async extra => { const c = createClient(); const out = await planCreate({ graph: graph(), message: 'm', client: c, replace: true, ...extra }); return JSON.stringify([c.log, out.status]) }
  const base = await cb({})
  for (const extra of [{ changeFact: false }, { changeFact: undefined }, { changeFact: 'on' }]) assert.equal(await cb(extra), base)
  assert.match(base, /"create"/)
})

test('same composition: no new part and nothing dropped is not proposed; a new part is; unsure or failing proposes as before', async () => {
  const make = (added, { dropped = REPLACE_NONE } = {}) => { const log = []; return { log, decide: async r => { log.push(r); if (added === 'throw' && r.questions.some(q => q.name === 'membrain_create_added')) throw new Error('x'); const answers = Object.create(null)
    for (const q of r.questions) answers[q.name] = q.name === 'statement' ? choice('present') : q.name === 'subject' ? choice('회사 서버') : q.name === 'membrain_create_dropped' ? choice(dropped) : q.name === 'membrain_create_added' ? choice(added === 'unsure' ? 'same' : added, added === 'unsure' ? 0.3 : 0.95) : choice(q.choices[0].value)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
  const same = make('same'); const out = await planCreate({ graph: graph(), message: '우리 회사 서버 메모리를 64GB로 늘렸어.', client: same, replace: true, changeFact: true })
  assert.equal(out.status, 'none'); assert.equal(out.reason, 'no_structure_change')
  const q = same.log.flatMap(r => r.questions).find(x => x.name === 'membrain_create_added')
  assert.deepEqual(q.choices.map(c => c.value), ['adds', 'same']); assert.equal(q.instructions, SAME_COMPOSITION_TEXT.question)
  assert.match(JSON.stringify(same.log.at(-1).input), /Parts now recorded: .*RAM/)
  assert.equal((await planCreate({ graph: graph(), message: 'm', client: make('adds'), replace: true, changeFact: true })).status, 'create')
  assert.equal((await planCreate({ graph: graph(), message: 'm', client: make('unsure'), replace: true, changeFact: true })).status, 'create')
  assert.equal((await planCreate({ graph: graph(), message: 'm', client: make('throw'), replace: true, changeFact: true })).status, 'create')
  // a dropped part: the question is not asked, the new present is proposed
  const dropping = make('same', { dropped: 'MacBook' }); const d = await planCreate({ graph: graph(), message: 'm', client: dropping, replace: true, changeFact: true })
  assert.equal(d.status, 'create'); assert.ok(d.create.drop)
  assert.ok(!dropping.log.flatMap(r => r.questions).some(x => x.name === 'membrain_create_added'))
  // without the replace step, nothing is known about drops: no question
  const noReplace = make('same'); assert.equal((await planCreate({ graph: graph(), message: 'm', client: noReplace, changeFact: true })).status, 'create')
  assert.ok(!noReplace.log.flatMap(r => r.questions).some(x => x.name === 'membrain_create_added'))
  assert.ok(CREATE_NONE)
})

test('membrain propose: changed value proposes a fact about RAM; flag off proposes none of it; same-composition create is not proposed', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-cf-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
  store.importGraph(graph())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
  const client = (kind) => { const log = []; return { log, decide: async r => { log.push(r); const answers = Object.create(null)
    for (const q of r.questions) answers[q.name] = choice(q.name === 'plan' ? 'no listed plan' : q.name === 'membrain_fact_kind' ? kind : q.name === 'membrain_fact_target' ? 'RAM' : q.name === 'statement' ? 'present' : q.name === 'subject' ? '회사 서버' : q.name === 'membrain_create_dropped' ? REPLACE_NONE : q.name === 'membrain_create_added' ? 'same' : q.choices.at(-1).value)
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
  const make = (c, options) => createMembrainOntology({ enabled: () => true, store: () => store, client: c, writeText: async () => 'x', ...options })
  const msg = '우리 회사 서버 메모리를 64GB로 늘렸어.'
  const fact = await make(client('changed'), { factsEnabled: () => true, changeFact: () => true }).propose({ message: msg, turn })
  assert.equal(fact.status, 'proposal'); assert.equal(fact.kind, 'fact'); assert.equal(fact.title, 'RAM')
  const off = await make(client('changed'), { factsEnabled: () => true, changeFact: () => false }).propose({ message: msg, turn })
  assert.notEqual(off.kind, 'fact')
  // same composition: facts say 'other', create sees present of the listed subject with nothing dropped and nothing added
  const base = { factsEnabled: () => true, createEnabled: () => true, replace: () => true }
  const oldWay = await make(client('other'), { ...base, changeFact: () => false }).propose({ message: msg, turn })
  assert.equal(oldWay.kind, 'create')
  const flagged = await make(client('other'), { ...base, changeFact: () => true }).propose({ message: msg, turn })
  assert.notEqual(flagged.status, 'proposal'); assert.equal(flagged.reason, 'no_structure_change')
  const offA = client('other'), offB = client('other')
  await make(offA, { ...base, changeFact: () => false }).propose({ message: msg, turn }); await make(offB, base).propose({ message: msg, turn })
  assert.deepEqual(offA.log, offB.log)
})

test('provider fallback: the added question rests with the create judgment, the fact question with the facts judgment', () => {
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_create_added' }] }), 'membrain_create')
  assert.equal(judgmentKindOf({ questions: [{ name: 'membrain_fact_kind' }, { name: 'membrain_fact_target' }] }), 'membrain_facts')
})

test('compare frame: M1..M4, facts-change combo, dry requests, answer table; F1..F6 also run with facts-change', async () => {
  assert.deepEqual(LIVE_CHANGE_SCENARIOS.map(s => s.id), ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'])
  assert.deepEqual(LIVE_CHANGE_SCENARIOS.map(s => s.message), ['우리 회사 서버 메모리를 64GB로 늘렸어.', '회사 서버 디스크를 2TB로 바꿨어.', '회사 서버 메모리를 늘릴까 고민 중이야.', 'B사 서버 메모리를 64GB로 늘렸대.', '우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가.', '우리 회사 서버에 UPS를 하나 달았어.'])
  assert.deepEqual(LIVE_CHANGE_SCENARIOS.map(s => s.expect.fact.label ?? null), ['RAM', 'Disk', null, null, null, null])
  assert.ok(FACT_COMBO_NAMES.includes('facts-change')); assert.deepEqual(parseCombos('facts,facts-change'), ['facts', 'facts-change'])
  const parsed = parseArgs(['--dry', '--live-change', '--combos', 'facts,facts-change'])
  assert.equal(parsed.liveChange, true)
  const out = Object.fromEntries(expandCombos([{ name: 'gemini' }], { combos: FACT_COMBO_NAMES }).map(p => [p.combo, p]))
  assert.equal(out['facts-change'].changeFact, true); assert.equal(out.facts.changeFact, undefined); assert.equal(out['facts-targets'].changeFact, undefined)
  const all = [...LIVE_FACT_SCENARIOS, ...LIVE_CHANGE_SCENARIOS]
  const dry = await dryRun({ graph: factGraph(), scenarios: all, combos: ['facts', 'facts-change'] })
  assert.ok(dry.byGroup.every(g => g.task === 'fact' && g.requests === 1))
  const run = await runComparison({ graph: factGraph(), scenarios: all, variants: ['orig'], providers: expandCombos([{ name: 'oracle', client: oracleClient(all), thresholds: {} }], { combos: ['facts', 'facts-change'] }), counter: { used: 0, max: 1000, capped: false } })
  const bad = run.records.filter(r => r.correct !== true)
  const byCombo = c => run.records.filter(r => r.provider === `oracle-${c}`)
  assert.equal(byCombo('facts-change').length, all.length)
  // 'facts' without the flag cannot answer the changed kind: the dry oracle falls back to 'fact' there, so M1 and M2 still read as facts
  assert.deepEqual(bad.map(r => [r.scenario, r.provider]), [], JSON.stringify(bad.map(r => [r.scenario, r.provider, r.outcome, r.decision])))
})

test('L151: target question gets the most-specific sentence only with changeFact; off bytes identical; fact task records top and the table prints the options line', async () => {
  const targetQ = c => c.log[0].questions.find(q => q.name === 'membrain_fact_target').instructions
  const off = fakeFact('fact', 'RAM'), on = fakeFact('fact', 'RAM'), onFocus = fakeFact('fact', 'RAM')
  await planFact({ graph: graph(), message: 'm', client: off }); await planFact({ graph: graph(), message: 'm', client: on, changeFact: true }); await planFact({ graph: graph(), message: 'm', client: onFocus, changeFact: true, focus: true })
  assert.equal(targetQ(on), targetQ(off) + FACT_TARGET_MOST_SPECIFIC); assert.equal(targetQ(onFocus).endsWith(FACT_TARGET_MOST_SPECIFIC), true)
  assert.doesNotMatch(targetQ(off), /most specific/)
  const topClient = { decide: async r => ({ answers: Object.fromEntries(r.questions.map(q => [q.name, { type: 'choice', choice: q.choices[0].value, confidence: 0.9, probabilities: q.choices.slice(0, 4).map((c, i) => ({ value: c.value, probability: 0.9 - i * 0.2 })) }])), model: 'm', usage: USAGE, latencyMs: 1 }) }
  const run = await runComparison({ graph: factGraph(), scenarios: [LIVE_CHANGE_SCENARIOS[0]], variants: ['orig'], providers: [{ name: 'p', client: topClient, thresholds: {} }], counter: { used: 0, max: 100, capped: false } })
  const rec = run.records[0]
  assert.deepEqual(Object.keys(rec.top), ['membrain_fact_kind', 'membrain_fact_target']); assert.equal(rec.top.membrain_fact_kind.length, 2)
  assert.match(formatScenarioTable(run).join('\n'), /M1\/orig 선택지/)
})

test('L153: changeFact narrows fact targets to the things of the person\'s records (no general RAM); off bytes identical; M7 frame', async () => {
  const conv = { nodes: ['RAM', '맥북', '회사 서버', '윈도우 가상머신'].map(l => node(l === 'RAM' ? 'ram' : l, l)), edges: [],
    snapshots: [{ snapshotId: 'cs@present', id: 'cs@present', subjectId: 'cs', timeSlice: 'present', label: '회사 서버 · 현재' }],
    occurrences: [occ('a', '회사 서버', '회사 서버', null, 'cs@present', 'present'), occ('b', '윈도우 가상머신', '윈도우 가상머신', 'a', 'cs@present', 'present'), occ('c', '맥북', '맥북', 'a', 'cs@present', 'present')] }
  const labels = c => c.log[0].questions.find(q => q.name === 'membrain_fact_target').choices.map(x => x.value)
  const off = fakeFact('fact', 'RAM'), on = fakeFact('fact', 'RAM'), explicit = fakeFact('fact', 'RAM')
  await planFact({ graph: conv, message: 'm', client: off }); await planFact({ graph: conv, message: 'm', client: on, changeFact: true }); await planFact({ graph: conv, message: 'm', client: explicit, focus: true, changeFact: true })
  assert.ok(labels(off).includes('RAM')); assert.ok(!labels(on).includes('RAM')); assert.deepEqual(labels(on), labels(explicit))
  assert.equal(JSON.stringify(on.log), JSON.stringify(explicit.log))
  const found = await planFact({ graph: conv, message: '사무실 서버 말인데, 메모리 늘렸어.', client: fakeFact('changed', 'RAM'), changeFact: true })
  assert.notEqual(found.fact?.label, 'RAM')
  // flag off bytes identical to the plain call
  const plain = fakeFact('fact', '맥북'), flagOff = fakeFact('fact', '맥북')
  await planFact({ graph: conv, message: 'm', client: plain }); await planFact({ graph: conv, message: 'm', client: flagOff, changeFact: false })
  assert.equal(JSON.stringify(plain.log), JSON.stringify(flagOff.log))
  assert.deepEqual(LIVE_CHANGE_CONV_SCENARIOS.map(s => [s.id, s.message]), [['M7', '사무실 서버 말인데, 메모리 늘렸어.']])
  assert.equal(parseArgs(['--dry', '--live-change-conv']).liveChangeConv, true)
  const run = await runComparison({ graph: conv, scenarios: LIVE_CHANGE_CONV_SCENARIOS, variants: ['orig'], providers: expandCombos([{ name: 'oracle', client: oracleClient(LIVE_CHANGE_CONV_SCENARIOS), thresholds: {} }], { combos: ['facts-change'] }), counter: { used: 0, max: 100, capped: false } })
  assert.ok(run.records.every(r => r.correct === true), JSON.stringify(run.records.map(r => [r.decision, r.correct])))
  const wrong = await runComparison({ graph: conv, scenarios: LIVE_CHANGE_CONV_SCENARIOS, variants: ['orig'], providers: [{ name: 'w', client: fakeFact('fact', 'RAM'), thresholds: {} }], counter: { used: 0, max: 100, capped: false } })
  assert.ok(wrong.records.every(r => r.correct === false))
})

test('L157: FACT_TARGETS alone adds the most-specific sentence once; off bytes identical; both flags together keep one sentence; kind question not changed to the changed kind', async () => {
  const targetQ = c => c.log[0].questions.find(q => q.name === 'membrain_fact_target').instructions
  const kindQ = c => c.log[0].questions.find(q => q.name === 'membrain_fact_kind')
  const off = fakeFact('fact', 'RAM'), offAgain = fakeFact('fact', 'RAM'), focus = fakeFact('fact', 'RAM'), both = fakeFact('fact', 'RAM'), change = fakeFact('fact', 'RAM')
  await planFact({ graph: graph(), message: 'm', client: off }); await planFact({ graph: graph(), message: 'm', client: offAgain, focus: false })
  await planFact({ graph: graph(), message: 'm', client: focus, focus: true }); await planFact({ graph: graph(), message: 'm', client: both, focus: true, changeFact: true }); await planFact({ graph: graph(), message: 'm', client: change, changeFact: true })
  assert.equal(JSON.stringify(off.log), JSON.stringify(offAgain.log)); assert.doesNotMatch(targetQ(off), /most specific/)
  assert.equal(targetQ(focus).endsWith(FACT_TARGET_MOST_SPECIFIC), true); assert.equal(targetQ(focus).split(FACT_TARGET_MOST_SPECIFIC).length, 2)
  assert.equal(targetQ(both), targetQ(change)); assert.equal(targetQ(both).split(FACT_TARGET_MOST_SPECIFIC).length, 2)
  assert.equal(kindQ(focus).choices.some(c => c.value === 'changed'), false, 'no changed kind with FACT_TARGETS alone')
  assert.equal(kindQ(both).choices.some(c => c.value === 'changed'), true)
})
