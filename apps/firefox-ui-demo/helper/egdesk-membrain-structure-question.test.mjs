// Round l 6th pass (L142, flag EGDESK_MEMBRAIN_STRUCTURE_QUESTION): part/replacement question texts, option descriptions, flag-off identical bytes, compare frame combos and the judgment table.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { planStructureChange, STRUCTURE_QUESTION_PART, STRUCTURE_QUESTION_REPLACEMENT, CONCEPT_NONE, CONCEPT_NONE_NEW, createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { COMBO_NAMES, STRUCTURE_COMBO_NAMES, parseCombos, expandCombos, dryRun, runComparison, formatScenarioTable, oracleClient } from './egdesk-decision-compare.mjs'
import { COMPARE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'

const graph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const planNode = { snapshotId: 'company-server@future', label: '회사 서버 · 미래' }
const msg = '서버 랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.'
const spy = () => { const log = []; return { log, client: { async decide(request) { log.push(request); return { answers: {}, usage: {} } } } } }
const ask = async extra => { const s = spy(); await planStructureChange({ graph, snapshotId: planNode.snapshotId, planTitle: planNode.label, message: msg, client: s.client, ...extra }); return s.log[0] }
const q = r => r.questions.find(x => x.name === 'plan_part')

test('part question: on defines "X 말고 Y" and each option says where the part sits; off keeps the old text', async () => {
  const off = await ask({}), on = await ask({ structureQuestion: true })
  assert.ok(JSON.stringify(q(on)).includes(JSON.stringify(STRUCTURE_QUESTION_PART).slice(1, -1)))
  assert.match(STRUCTURE_QUESTION_PART, /"X 말고 Y" or "X 대신 Y"/)
  assert.match(STRUCTURE_QUESTION_PART, /the part that changes is X/)
  assert.match(JSON.stringify(q(off)), /Which listed part of the plan does it replace with something else\?/)
  assert.ok(!JSON.stringify(off).includes('X 말고 Y'))
  const parts = q(on).choices.filter(c => c.value !== '해당 없음')
  assert.ok(parts.length > 0)
  for (const c of parts) assert.match(c.description, /^Sits under .+ as ".+"; layer \S+; type \S+\./) // L144: a branch option text goes on after this sentence (names below, aliases)
  // the old description (relation of parent) is gone only when on
  assert.ok(q(off).choices.filter(c => c.value !== '해당 없음').every(c => !/^Sits under/.test(c.description ?? '')))
})

test('flag off: bytes identical with structureQuestion absent, false, undefined or not true', async () => {
  const a = JSON.stringify(await ask({}))
  for (const v of [false, undefined, 'on', 1]) assert.equal(JSON.stringify(await ask({ structureQuestion: v })), a)
})

test('replacement question: on pairs the Y meaning and the new-concept none option; off unchanged', async () => {
  const sent = []
  const watch = { async decide(r) { sent.push(r); return oracleClient().decide(r) } }
  await runComparison({ providers: expandCombos([{ name: 'w', client: watch }], { combos: ['q', 'q-sq'] }), graph, only: ['S2'], variants: ['orig'] })
  const [off, on] = sent.filter(r => r.questions[0].name === 'replacement')
  assert.ok(off && on, 'both reach the replacement question')
  const text = r => JSON.stringify(r.questions[0])
  assert.match(text(on), /Y is the replacement/)
  assert.ok(text(on).includes(JSON.stringify(STRUCTURE_QUESTION_REPLACEMENT(on.input.match(/Replaced part: (.+)$/m)[1])).slice(1, -1)))
  assert.ok(on.questions[0].choices.some(c => c.value === CONCEPT_NONE_NEW) && !on.questions[0].choices.some(c => c.value === CONCEPT_NONE))
  assert.ok(off.questions[0].choices.some(c => c.value === CONCEPT_NONE) && !off.questions[0].choices.some(c => c.value === CONCEPT_NONE_NEW))
  assert.equal(CONCEPT_NONE_NEW, '없음(새 개념)')
  assert.ok(!text(off).includes('X 말고 Y'))
})

test('the app wires the flag: only structureQuestion true sends it to planStructureChange', async () => {
  assert.ok(fs.readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8').includes("structureQuestion: () => process.env.EGDESK_MEMBRAIN_STRUCTURE_QUESTION === 'on'"))
  assert.equal(typeof createMembrainOntology, 'function')
})

test('combos: sq names parse; q-sq carries both; all/all-q unchanged', () => {
  assert.deepEqual(parseCombos('all-q'), [...COMBO_NAMES])
  assert.deepEqual(parseCombos('q,q-sq,sq'), ['q', 'q-sq', 'sq'])
  assert.ok(STRUCTURE_COMBO_NAMES.every(n => parseCombos(n).length === 1))
  assert.throws(() => parseCombos('sq-q'), RangeError)
  const out = Object.fromEntries(expandCombos([{ name: 'gemini' }], { combos: ['q', 'q-sq', 'sq', 'rich-ctx-q-sq'], recent: ['a'] }).map(p => [p.combo, p]))
  assert.deepEqual([out.q.planQuestion, out.q.structureQuestion], [true, undefined])
  assert.deepEqual([out['q-sq'].planQuestion, out['q-sq'].structureQuestion], [true, true])
  assert.deepEqual([out.sq.planQuestion, out.sq.structureQuestion], [undefined, true])
  assert.deepEqual([out['rich-ctx-q-sq'].richSummary, !!out['rich-ctx-q-sq'].recent, out['rich-ctx-q-sq'].planQuestion, out['rich-ctx-q-sq'].structureQuestion], [true, true, true, true])
  assert.equal(out['q-sq'].name, 'gemini-q-sq')
})

test('dry run: sq changes the structure requests of S2 (L144: one more request, the inside question), q alone does not', async () => {
  const dry = await dryRun({ graph, only: ['S2'], combos: ['q', 'q-sq'], variants: ['orig'] })
  const by = Object.fromEntries(dry.byGroup.filter(g => g.task === 'transition').map(g => [g.combo, g]))
  assert.equal(by.q.requests, 3); assert.equal(by['q-sq'].requests, 4) // L144: the branch with parts below is asked once more (plan_part_inside)
  const sent = []
  const watch = { async decide(r) { sent.push(r); return oracleClient().decide(r) } }
  await runComparison({ providers: expandCombos([{ name: 'w', client: watch }], { combos: ['q', 'q-sq'] }), graph, only: ['S2'], variants: ['orig'] })
  const asked = sent.filter(r => r.questions[0].name === 'plan_part').map(r => JSON.stringify(r.questions[0]))
  assert.equal(asked.length, 2)
  assert.ok(!asked[0].includes('X 말고 Y') && asked[1].includes('X 말고 Y'))
})

test('judgment table: S2 structure line shows the picked part, its confidence and the replacement', async () => {
  const run = await runComparison({ providers: expandCombos([{ name: 'oracle', client: oracleClient() }], { combos: ['q', 'q-sq'] }), graph, only: ['S2'], variants: ['orig'] })
  const lines = formatScenarioTable(run)
  const row = lines.find(l => l.startsWith('S2/orig 구조'))
  assert.ok(row, lines.join('\n'))
  const expect = COMPARE_SCENARIOS.find(s => s.id === 'S2').expect.structure
  assert.ok(row.includes(`part ${expect.from} 0.99`), row)
  assert.match(row, /repl .+ 0\.99/)
  assert.match(row, /structure part .* O/)
  assert.ok(lines.some(l => l.startsWith('S2/orig ') && !l.includes('구조')))
})

test('planStructureChange: excludes Agent-scoped and prohibited concepts from replacement candidates', async () => {
  const dirty = structuredClone(graph)
  const rack = dirty.nodes.find(n => n.id === 'server-rack')
  dirty.nodes.push(
    { id: 'agent-scoped-hw', label: 'AGENT_ONLY_HW', layer: rack.layer, type: rack.type, summary: 'private', scope: { agentProfileId: 'agent-a', agentLabel: 'A' } },
    { id: 'prohib-hw', label: 'PROHIBITED_HW', layer: rack.layer, type: rack.type, summary: 'prohibited', prohibited: true },
  )
  const sent = []
  const client = {
    async decide(request) {
      sent.push(request)
      const q = request.questions[0]
      const pick = q.name === 'plan_part' ? '서버랙' : q.name === 'plan_part_inside' ? q.choices[0].value : CONCEPT_NONE_NEW
      return { answers: { [q.name]: { type: 'choice', choice: pick, confidence: 0.95, probabilities: [{ value: pick, probability: 0.95 }, { value: '__other', probability: 0.02 }] } }, usage: {} }
    },
  }
  const out = await planStructureChange({ graph: dirty, snapshotId: planNode.snapshotId, planTitle: planNode.label, message: msg, client, structureQuestion: true })
  assert.equal(out.status, 'structure')
  const wire = JSON.stringify(sent)
  assert.equal(wire.includes('AGENT_ONLY_HW'), false)
  assert.equal(wire.includes('PROHIBITED_HW'), false)
})
