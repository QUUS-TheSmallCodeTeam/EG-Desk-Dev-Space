// Round k (L75): decision 3 (place summary), 4 (transition 0.80), 5 (ontology self-description skip, flag EGDESK_ONTOLOGY_SELF_SKIP).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { placeCandidates, collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { candidatesFromOntologyGraph, isOntologySelfDescription } from './egdesk-context-setup.mjs'
import { mergeTopics } from './egdesk-place-topics.mjs'
import { DEFAULT_DECISION_THRESHOLDS, decisionThresholds } from './egdesk-decision-questions.mjs'

const GRAPH = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const bodies = { co: { agenda: { title: 'A사' }, cards: [{ type: 'note', title: '비밀카드' }], memos: [{ text: '비밀메모' }] }, it: { agenda: { title: '전산', parentBoardId: 'co' }, cards: [{ type: 'note', title: '서버 현황' }] } }
const source = {
  visibleBoardsForAgent: () => ['co', 'it'],
  board: id => ({ board_id: id, title: bodies[id].agenda.title, head: { body: bodies[id] } }),
  boardPath: id => (id === 'it' ? [{ boardId: 'co', title: 'A사' }, { boardId: 'it', title: '전산' }] : [{ boardId: 'co', title: 'A사' }]),
}

test('decision 3: the summary has the origin mark and topic line only; the engine text keeps cards and notes', () => {
  const topicsOf = id => (id === 'it' ? mergeTopics([], [{ id: 'ontology:srv', title: '회사 서버', timeSlice: 'present' }], { turnId: 't', at: 5 }) : [])
  const off = placeCandidates({ placeSource: source, profileId: 'a', originBoardId: 'it' })
  assert.deepEqual(off.map(c => c.summary), ['이번 장소', ''])
  assert.deepEqual(off.map(c => c.title), ['A사 › 전산', 'A사'])
  for (const c of placeCandidates({ placeSource: source, profileId: 'a', originBoardId: 'it', topicsOf })) {
    assert.ok(!/카드|메모|서버 현황|비밀/.test(c.summary), c.summary)
  }
  assert.match(placeCandidates({ placeSource: source, profileId: 'a', originBoardId: 'it', topicsOf })[0].summary, /^이번 장소 · 이 장소의 주제: 회사 서버/)
  const co = placeCandidates({ placeSource: source, profileId: 'a', originBoardId: 'it' })[1]
  assert.equal(co.loadText(), '장소: A사\n카드: 비밀카드\n메모: 비밀메모')
})

test('decision 4: only the transition threshold moved, to 0.80', () => {
  assert.deepEqual({ ...DEFAULT_DECISION_THRESHOLDS }, { relevant: 0.5, relevantStrict: 0.8, choice: 0.75, margin: 0.2, done: 0.85, pageState: 0.7, transition: 0.8, saveBranch: 0.7 })
  assert.equal(decisionThresholds().transition, 0.8)
})

const SKIPPED = ['alternate.plan', 'architecture.runtime', 'axes/axis-space.md', 'axes/axis-time.md', 'axes/axis-virtual.md', 'axis.space', 'axis.time', 'axis.virtual', 'binding.action', 'binding.intent', 'binding.storage', 'binding.topology',
  'egdesk.ontology.canvas_rendering_plan', 'egdesk.ontology.index', 'egdesk.ontology.schema', 'egdesk.world', 'facet.action', 'facet.intent', 'facet.space', 'facet.storage', 'facet.time', 'facet.topology',
  'facets/facet-action.md', 'facets/facet-intent.md', 'facets/facet-space.md', 'facets/facet-storage.md', 'facets/facet-time.md', 'facets/facet-topology.md',
  'ontology.binding_type', 'ontology.canonical_concept', 'ontology.cross_facet_binding', 'ontology.facet', 'ontology.projection', 'operation.layer',
  'projection.chat_memory.action.file_read', 'projection.chat_memory.intent.context_input', 'projection.chat_memory.storage.trace_file', 'projection.chat_memory.time.past_evidence',
  'projection.desktop_runtime.action.app_execution', 'projection.desktop_runtime.space.desktop_plane', 'projection.desktop_runtime.storage.local_disk', 'projection.desktop_runtime.topology.hardware_os',
  'projection.llm_chat_session.action.message_send', 'projection.llm_chat_session.intent.context_binding', 'projection.llm_chat_session.space.chat_card', 'projection.llm_chat_session.storage.session_file',
  'projection.llm_chat_session.time.memory_trace', 'projection.llm_chat_session.topology.runtime', 'reality.base', 'simulated.state',
  'view.egdesk.faceted_concept_model', 'view.egdesk.world_graph', 'view.identity_rail', 'view.projection', 'view.time_sliced_flat_deck', 'view.time_sliced_spatial_pane']

test('decision 5: flag off keeps every candidate (104 = 102 nodes + 2 snapshots)', () => {
  assert.equal(candidatesFromOntologyGraph(GRAPH).length, 104)
  assert.deepEqual(candidatesFromOntologyGraph(GRAPH, { selfSkip: false }).map(c => c.id), candidatesFromOntologyGraph(GRAPH).map(c => c.id))
})

test('decision 5: graph.json drops exactly the ontology-layer and projection-layer nodes and the root page of each layer (type = layer); real targets and product concepts stay', () => {
  const all = candidatesFromOntologyGraph(GRAPH).map(c => c.id)
  const kept = candidatesFromOntologyGraph(GRAPH, { selfSkip: true }).map(c => c.id)
  const dropped = all.filter(id => !kept.includes(id)).map(id => id.replace(/^ontology:/, ''))
  assert.deepEqual(dropped, SKIPPED)
  assert.equal(dropped.length, 56)
  assert.equal(kept.length, 48)
  for (const id of ['server', 'server-rack', 'macbook', 'windows-os', 'macos', 'egdesk.agenda', 'output.structured', 'ontology-snapshot:company-server@present', 'ontology-snapshot:company-server@future', 'ontology:snapshot.company_server.future', 'ontology:snapshot.company_server.present'])
    assert.ok(kept.includes(id.includes(':') ? id : `ontology:${id}`), id)
  for (const id of ['time.past', 'time.present', 'time.future', 'plan', 'goal']) assert.ok(kept.includes(`ontology:${id}`), id)
})

test('decision 5: the rule is a pure function of layer', () => {
  assert.equal(isOntologySelfDescription({ id: 'x', layer: 'ontology', type: 'anything' }), true)
  assert.equal(isOntologySelfDescription({ id: 'x', layer: 'projection', type: 'projection' }), true)
  assert.equal(isOntologySelfDescription({ id: 'Time Facet', layer: 'runtime', type: 'product_concept' }), false)
  assert.equal(isOntologySelfDescription({ id: 'x' }), false)
  assert.equal(isOntologySelfDescription(null), false)
})

test('decision 5: collectDecisionCandidates passes the flag; default off', async () => {
  const store = { readGraph: async () => GRAPH }
  assert.equal((await collectDecisionCandidates({ ontologyStore: store })).candidates.length, 104)
  assert.equal((await collectDecisionCandidates({ ontologyStore: store, ontologySelfSkip: true })).candidates.length, 48)
})
