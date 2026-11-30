import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createMembrainOntology, planCompleteTarget, planDescription, planItemSummary, planSnapshotSummary, PLAN_SUMMARY_MAX, TARGET_SAME } from './egdesk-membrain-ontology.mjs'
import { COMBO_NAMES, computeMetrics, dryRun, expandCombos, formatScenarioTable, oracleClient, openPlansOf, parseCombos, runComparison } from './egdesk-decision-compare.mjs'
import { LIVE_RECENT, LIVE_SCENARIOS, COMPARE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { RECENT_HEADING } from './egdesk-membrain-create.mjs'
import { main, parseArgs } from '../scripts/egdesk-decision-compare.mjs'

// Round l (L130): the plan snapshot node's own sentence in the plan summary (EGDESK_MEMBRAIN_PLAN_SUMMARY) and the measured-sentence comparison. Fake client only.
const SENTENCE = '회사 서버를 서버 랙으로 바꿀 계획이다.'
const FUTURE = '회사-서버@future', PRESENT = '회사-서버@present'
const occ = (snapshotId, refId, conceptId, parentRef, label, order) => ({ refId, conceptId, parentRef, relation: parentRef ? 'runs_on' : 'contains', layer: 'physical', label, order, snapshotId, timeSlice: snapshotId === FUTURE ? 'future' : 'present', status: snapshotId === FUTURE ? 'planned' : 'observed' })
// the graph a conversation made (shape of evidence l130 graph-after-E2, bodies left out)
const convGraph = (summary = SENTENCE) => ({
  schemaVersion: 1, edges: [], referenceEdges: [], membrainLog: [],
  nodes: [
    { id: 'snapshot.회사_서버.present', label: '회사 서버 · 현재', type: 'composite_snapshot', layer: 'runtime', summary: '회사 서버는 현재 맥북 한 대에서 윈도우 가상머신으로 운영되고 있다.', snapshotId: PRESENT, timeSlice: 'present', snapshotStatus: 'observed' },
    { id: 'snapshot.회사_서버.future', label: '회사 서버 · 미래', type: 'composite_snapshot', layer: 'runtime', summary, snapshotId: FUTURE, timeSlice: 'future', snapshotStatus: 'planned' },
    { id: '회사-서버', label: '회사 서버', type: 'service', layer: 'virtual', summary: '' }, { id: '서버-랙', label: '서버 랙', type: 'hardware', layer: 'physical', summary: '' }, { id: '맥북', label: '맥북', type: 'hardware', layer: 'physical', summary: '' },
  ],
  snapshots: [
    { id: 'snapshot.회사_서버.present', snapshotId: PRESENT, subjectId: '회사-서버', timeSlice: 'present', status: 'observed', label: '회사 서버 · 현재', continuesFrom: null },
    { id: 'snapshot.회사_서버.future', snapshotId: FUTURE, subjectId: '회사-서버', timeSlice: 'future', status: 'planned', label: '회사 서버 · 미래', continuesFrom: PRESENT },
  ],
  occurrences: [occ(PRESENT, 'present.회사-서버', '회사-서버', null, '회사 서버', 10), occ(FUTURE, 'future.회사-서버', '회사-서버', null, '회사 서버', 10), occ(FUTURE, 'future.회사-서버.서버-랙', '서버-랙', 'future.회사-서버', '서버 랙', 20)],
})
const HELD = 'Planned snapshot holds: 회사 서버, 서버 랙'
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const recorder = () => { const calls = []; return { calls, decide: async request => { calls.push(request); const answers = Object.create(null)
  for (const q of request.questions) answers[q.name] = q.name === 'plan' ? choice('no listed plan') : q.name === 'plan_target' ? choice(TARGET_SAME) : choice(q.choices?.[0]?.value ?? 'none')
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
const make = (graph, client, options = {}) => createMembrainOntology({ enabled: () => true, store: () => ({ readGraph: () => graph }), client, writeText: async () => null, ...options })
const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const planDescriptionOf = request => JSON.stringify(request.questions.find(q => q.name === 'plan').choices)

test('summary shape: one line, at most 200 characters, the plan node only; empty without a node sentence', () => {
  const graph = convGraph()
  assert.equal(planSnapshotSummary(graph, FUTURE), SENTENCE)
  assert.equal(planSnapshotSummary(graph, '없는@future'), '')
  assert.equal(planSnapshotSummary(convGraph(''), FUTURE), '')
  const long = planSnapshotSummary(convGraph(`줄 하나\n줄   둘 ${'가'.repeat(400)}`), FUTURE)
  assert.ok(!/\n/.test(long)); assert.ok([...long].length <= PLAN_SUMMARY_MAX); assert.ok(long.endsWith('…')); assert.ok(long.startsWith('줄 하나 줄 둘'))
  assert.equal(planItemSummary(graph, FUTURE, { rich: true }), `${SENTENCE} | ${HELD}`)
  assert.equal(planItemSummary(graph, FUTURE), HELD); assert.equal(planItemSummary(graph, FUTURE, { rich: false }), planDescription(graph, FUTURE))
  assert.equal(planItemSummary(convGraph(''), FUTURE, { rich: true }), HELD, 'no node sentence: the old text alone')
  const bare = convGraph(); bare.occurrences = bare.occurrences.filter(o => o.snapshotId !== FUTURE)
  assert.equal(planItemSummary(bare, FUTURE, { rich: true }), SENTENCE, 'no occurrences: the sentence alone')
})

test('propose: flag on puts the node sentence first in the plan option; flag off or absent are byte-identical to before', async () => {
  const graph = convGraph(), off = recorder(), absent = recorder(), on = recorder()
  await make(graph, absent).propose({ message: '사무실 서버 말인데, 메모리 늘렸어.', turn })
  await make(graph, off, { planSummary: () => false }).propose({ message: '사무실 서버 말인데, 메모리 늘렸어.', turn })
  await make(graph, on, { planSummary: () => true }).propose({ message: '사무실 서버 말인데, 메모리 늘렸어.', turn })
  assert.deepEqual(off.calls, absent.calls)
  assert.ok(planDescriptionOf(absent.calls[0]).includes(HELD)); assert.ok(!planDescriptionOf(absent.calls[0]).includes(SENTENCE))
  assert.ok(planDescriptionOf(on.calls[0]).includes(`${SENTENCE} | ${HELD}`))
  // the only difference of the request is that text
  assert.equal(JSON.stringify(on.calls[0]).replace(`${SENTENCE} | `, ''), JSON.stringify(absent.calls[0]))
  // the flag needs the ontology flag
  const disabled = await createMembrainOntology({ enabled: () => false, planSummary: () => true, store: () => ({ readGraph: () => graph }), client: recorder() }).propose({ message: 'x', turn })
  assert.equal(disabled.status, 'disabled')
})

test('seed plan: its node holds a generic English sentence; off = as before, on = that sentence in front (reported, not special-cased)', async () => {
  const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
  const off = openPlansOf(seed), on = openPlansOf(seed, { rich: true })
  assert.equal(off.length, 1); assert.match(off[0].summary, /^Planned snapshot holds: /)
  assert.equal(on[0].summary, `Planned future composition of the same company-server subject. | ${off[0].summary}`)
  assert.deepEqual(openPlansOf(seed, { rich: false }), off)
})

test('planCompleteTarget: richSummary adds the node sentence to the plan line; without it the request is as before', async () => {
  const graph = convGraph(), a = recorder(), b = recorder(), c = recorder()
  const args = { graph, snapshotId: FUTURE, planTitle: '회사 서버 · 미래', message: '서버 랙으로 옮기는 거 끝났어.' }
  await planCompleteTarget({ ...args, client: a }); await planCompleteTarget({ ...args, client: b, richSummary: false }); await planCompleteTarget({ ...args, client: c, richSummary: true })
  assert.deepEqual(a.calls, b.calls)
  assert.ok(a.calls[0].input.endsWith(`Plan: 회사 서버 · 미래\n${HELD}`))
  assert.ok(c.calls[0].input.endsWith(`Plan: 회사 서버 · 미래\n${SENTENCE} | ${HELD}`))
})

test('propose with the completion check: the flag reaches the target question; planStructureChange carries no plan description (unchanged)', async () => {
  const graph = convGraph(), client = recorder()
  client.decide = (inner => async request => { const out = await inner(request); for (const q of request.questions) { if (q.name === 'plan') out.answers.plan = choice('회사 서버 · 미래'); if (q.name === 'transition_kind') out.answers.transition_kind = choice('completed') } return out })(client.decide)
  const r = await make(graph, client, { planSummary: () => true, completeCheck: () => true }).propose({ message: '서버 랙으로 옮기는 거 끝났어.', turn })
  assert.equal(r.status, 'proposal')
  const target = client.calls.find(c => c.questions.some(q => q.name === 'plan_target'))
  assert.ok(target.input.includes(SENTENCE))
})

// ---- comparison frame ----
const liveGraph = convGraph()
const live = { scenarios: LIVE_SCENARIOS.slice(0, 4), graph: liveGraph, variants: ['orig', 'rev'] }

test('compare: live scenarios hold the four measured sentences with their answer table', () => {
  assert.deepEqual(LIVE_SCENARIOS.slice(0, 4).map(s => s.message), ['사무실 서버 말인데, 메모리 늘렸어.', '서버 랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.', '회사 서버 NAS로 옮기는 거 끝났어.', '서버 랙으로 옮기는 거 끝났어.'])
  assert.deepEqual(LIVE_SCENARIOS.map(s => s.id).slice(0, 4), ['L1', 'L2', 'L3', 'L4']) // L134 adds guards L5..L8 (see egdesk-membrain-plan-question.test.mjs)
  assert.equal(LIVE_RECENT.length, 2)
  assert.equal(COMPARE_SCENARIOS.length, 9, 'the existing scenarios are untouched')
})

test('compare: combinations expand to columns named like the flags; default keeps the provider name', () => {
  assert.deepEqual(parseCombos('all'), COMBO_NAMES.slice(0, 4)); assert.deepEqual(parseCombos('rich,default'), ['rich', 'default']); assert.throws(() => parseCombos('rich,x'), RangeError)
  const client = oracleClient(LIVE_SCENARIOS)
  const cols = expandCombos([{ name: 'gemini', client }], { combos: COMBO_NAMES.slice(0, 4), recent: [...LIVE_RECENT, ' '] })
  assert.deepEqual(cols.map(c => c.name), ['gemini', 'gemini-rich', 'gemini-ctx', 'gemini-rich-ctx'])
  assert.deepEqual(cols.map(c => c.richSummary), [false, true, false, true])
  assert.deepEqual(cols.map(c => c.recent?.length ?? 0), [0, 0, 2, 2])
  const providers = [{ name: 'a', client }]; assert.equal(expandCombos(providers), providers)
})

test('compare: every combination column sends the right text; oracle answers are all correct; the table prints O', async () => {
  const sent = []
  const spy = { async decide(request) { sent.push(JSON.stringify(request)); return oracleClient(LIVE_SCENARIOS).decide(request) } }
  const providers = expandCombos([{ name: 'oracle', client: spy }], { combos: COMBO_NAMES.slice(0, 4), recent: LIVE_RECENT })
  const run = await runComparison({ providers, ...live })
  const metrics = computeMetrics(run)
  for (const name of ['oracle', 'oracle-rich', 'oracle-ctx', 'oracle-rich-ctx']) assert.equal(metrics.providers[name].correct.rate, 1, name)
  assert.ok(sent.some(s => s.includes(SENTENCE)) && sent.some(s => !s.includes(SENTENCE)))
  assert.ok(sent.some(s => s.includes(RECENT_HEADING.slice(0, 8))) )
  const table = formatScenarioTable(run)
  assert.match(table[0], /oracle-rich-ctx/); assert.ok(table.some(l => l.startsWith('L4/orig') && l.includes('proposal:present')))
  assert.ok(table.slice(2).every(l => !/ X\b/.test(l)))
  assert.ok(table.some(l => l.startsWith('L2/rev') && l.includes('needs_reasoning')))
})

test('compare: a wrong completion (L3 as completed) scores X, the right one passes (answer table)', async () => {
  const wrong = { async decide(request) { const out = await oracleClient(LIVE_SCENARIOS).decide(request); if (JSON.stringify(request.input).includes('NAS로 옮기는 거 끝났어')) {
    for (const q of request.questions) { if (q.name === 'plan') out.answers.plan = choice('회사 서버 · 미래'); if (q.name === 'transition_kind') out.answers.transition_kind = choice('completed') } } return out } }
  const run = await runComparison({ providers: [{ name: 'w', client: wrong }], ...live })
  const m = computeMetrics(run)
  assert.equal(m.providers.w.correct.total - m.providers.w.correct.hit, 2, 'L3 in two orders')
  assert.ok(formatScenarioTable(run).some(l => l.startsWith('L3/orig') && l.trimEnd().endsWith('X')))
})

test('compare dry: combos build every request, send nothing, show the plan summaries; without combos the output has no new fields', async () => {
  const dry = await dryRun({ ...live, providerNames: ['gemini'], combos: COMBO_NAMES.slice(0, 4), recent: LIVE_RECENT })
  assert.equal(dry.requestsBuiltPerProvider, dry.estimate.perProvider.expected * 1, "per column")
  assert.equal(dry.estimate.total.expected, 4 * (1 + 3 + 1 + 1) * 2); assert.equal(dry.estimate.perProvider.expected, 12)
  const rich = dry.byGroup.filter(g => g.combo === 'rich' && g.task === 'transition')
  assert.ok(rich.every(g => g.planSummaries[0] === `${SENTENCE} | ${HELD}`))
  assert.ok(dry.byGroup.filter(g => g.combo === 'default').every(g => g.planSummaries[0] === HELD))
  const ctx = dry.byGroup.find(g => g.combo === 'ctx' && g.scenario === 'L1'), plain = dry.byGroup.find(g => g.combo === 'default' && g.scenario === 'L1')
  assert.ok(ctx.inputChars[0] > plain.inputChars[0])
  const old = await dryRun({ graph: liveGraph, providerNames: ['gemini'] })
  assert.ok(old.byGroup.every(g => !('combo' in g) && !('planSummaries' in g)))
})

test('compare CLI: --live --combos --dry runs offline; bad combos and a non-array --recent are usage errors', async () => {
  const lines = [], errors = []
  const code = await main(['--dry', '--live', '--combos', 'all', '--graph', new URL('../overlay/resources/ontology/graph.json', import.meta.url).pathname, '--variants', 'orig,rev'], { print: l => lines.push(l), printError: l => errors.push(l) })
  assert.equal(code, 0); assert.ok(lines[0].startsWith('dry: nothing was sent.')); assert.match(lines[1], /estimate for 2 provider\(s\)/)
  assert.equal(parseArgs(['--live', '--combos', 'rich']).comboList[0], 'rich')
  assert.equal(await main(['--dry', '--combos', 'nope'], { print() {}, printError: l => errors.push(l) }), 2)
})
