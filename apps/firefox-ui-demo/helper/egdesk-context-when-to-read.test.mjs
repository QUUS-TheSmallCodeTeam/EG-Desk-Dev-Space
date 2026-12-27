// Memory step 3, part 2 (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, provisional name, default off): the list the decision model reads says when a person's rule or
// guideline is to be read, and among the rows that were picked by score a rule goes first. An ordinary fact gets no invented line.
// Every rule, company and person below is made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { DECISION_CONTEXT_KEY, candidatesFromOntologyGraph, contextDeliveryKey, prepareTurnContext } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { WHEN_LINES_MAX_CHARS, whenLines } from './egdesk-context-when-to-read.mjs'
import { answerFrom, catalogOf, itemsIn } from './egdesk-context-topic.support.mjs'

const listOf = request => catalogOf(request).map(item => item.line).join('\n')

const row = (nodeId, judged, over = {}) => ({ changeId: `chg-${nodeId}`, kind: 'fact_note', added: [{ collection: 'nodes', key: nodeId }], provenance: { confirmationId: `c-${nodeId}`, ...(judged ? { judged: { kind: judged } } : {}) }, ...over })
const GRAPH = {
  nodes: [
    { id: 'manual', type: 'concept_handle', label: '응대 매뉴얼', summary: '응대 방법' },
    { id: 'hanul', type: 'concept_handle', label: '하늘테크', summary: '거래처' },
    { id: 'guide', type: 'fact', label: '응대 매뉴얼 · 기록', summary: '첫 답은 존댓말로 한다', about: 'manual' },
    { id: 'fact', type: 'fact', label: '하늘테크 · 기록', summary: '설치비는 48만 원', about: 'hanul' },
    { id: 'undone', type: 'fact', label: '하늘테크 · 기록 둘', summary: '거둔 지침', about: 'hanul' },
    { id: 'rule', type: 'working_rule', label: '배포', summary: '배포 전에 온도를 확인한다', about: 'gone', timeSlice: 'future' },
    { id: 'likes', type: 'person_state', facet: 'preference', label: '회의 시간', summary: '회의는 오전이 좋다', timeSlice: 'present' },
    { id: 'liked', type: 'person_state', facet: 'preference', label: '회의 시간', summary: '회의는 오후가 좋다', timeSlice: 'past', supersededBy: 'likes' },
    { id: 'thinks', type: 'person_state', facet: 'evaluation', label: '새 장비', summary: '쓸 만하다', timeSlice: 'present' },
    { id: 'named', type: 'document', label: '환율표', summary: '월별 환율', whenToRead: '  Read when a price\nis in dollars ' },
  ],
  edges: [], snapshots: [{ snapshotId: 's1', label: '현재 구성', timeSlice: 'present' }],
  membrainLog: [row('guide', 'guide'), row('fact', 'fact'), row('undone', 'guide', { revertedAt: '2026-01-01T00:00:00Z' })],
}
const byId = (list, id) => list.find(c => c.id === `ontology:${id}`)

test('the graph mapper: only what the records mark as a rule, a guideline or a preference says when to read it', () => {
  const list = candidatesFromOntologyGraph(GRAPH, { whenToRead: true })
  const whens = Object.fromEntries(list.filter(c => 'whenToRead' in c).map(c => [c.id, c.whenToRead]))
  assert.deepEqual(whens, {
    'ontology:guide': 'Read when working on or answering about 응대 매뉴얼 (user rule/guideline)',
    'ontology:rule': 'Read when tasks or replies involve 배포 (user rule/guideline)',
    'ontology:likes': 'Read when tasks or replies involve 회의 시간 (user rule/guideline)',
    'ontology:named': 'Read when a price is in dollars',
  })
  assert.deepEqual(list.filter(c => c.guidance).map(c => c.id), ['ontology:guide', 'ontology:rule', 'ontology:likes'], 'a line of its own does not make a record a rule')
})

test('the graph mapper: a label that says it is a guideline counts, also an Agent-only one; off, nothing is added', () => {
  const graph = { nodes: [{ id: 'm', type: 'concept_handle', label: '보고서' }, { id: 'a', type: 'fact', label: '보고서 · 지침', about: 'm' }, { id: 'b', type: 'fact', label: '보고서 · 지침 · 비서 전용', about: 'm' },
    { id: 'c', type: 'fact', label: '지침 없는 기록', about: 'm' }, { id: 'd', type: 'fact', label: '보고서 · 기록', judgedKind: 'guide' }] }
  assert.deepEqual(candidatesFromOntologyGraph(graph, { whenToRead: true }).filter(c => c.guidance).map(c => c.id), ['ontology:a', 'ontology:b', 'ontology:d'])
  for (const list of [candidatesFromOntologyGraph(GRAPH), candidatesFromOntologyGraph(GRAPH, { whenToRead: false })]) assert.ok(list.every(c => !('whenToRead' in c) && !('guidance' in c)))
  const plain = list => list.map(({ whenToRead, guidance, loadText, ...rest }) => rest)
  assert.deepEqual(plain(candidatesFromOntologyGraph(GRAPH, { whenToRead: true })), plain(candidatesFromOntologyGraph(GRAPH)), 'nothing else about a candidate changes')
})

test('a guideline written by the real store is recognized, and is gone once it is taken back', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-when-'))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
  store.importGraph({ ...seed, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], nodeCount: 0, edgeCount: 0 })
  const done = store.applyFactNote({ newConcept: { label: '견적 규칙', body: '# 견적 규칙\n\n처음 기록한 대상입니다.' }, label: '견적 규칙 · 기록', text: '금액은 부가세를 빼고 적는다', provenance: { confirmationId: 'c1', judged: { kind: 'guide', thing: 'new' } } })
  const read = () => candidatesFromOntologyGraph(store.readGraph(), { whenToRead: true }).filter(c => c.guidance).map(c => c.whenToRead)
  assert.deepEqual(read(), ['Read when working on or answering about 견적 규칙 (user rule/guideline)'])
  store.revertChange(done.changeId)
  assert.deepEqual(read(), [])
})

test('the collector passes the option on only when it is asked to', async () => {
  const ontologyStore = { readGraph: async () => GRAPH }
  const off = (await collectDecisionCandidates({ ontologyStore })).candidates, on = (await collectDecisionCandidates({ ontologyStore, ontologyWhenToRead: true })).candidates
  assert.ok(off.every(c => !('whenToRead' in c)))
  assert.equal(byId(on, 'guide').guidance, true)
})

// ---- the list the decision model reads ----
const ask = async (candidates, over = {}, says = {}) => {
  const requests = []
  const out = await prepareTurnContext({ message: '이 일 좀 봐 줘', candidates, client: { async decide(request) { requests.push(request); return { answers: answerFrom(says)(request), model: 'm', usage: null, latencyMs: 1 } } }, ...over })
  return { out, request: requests[0] }
}

test('the list shows the line right after the title, only with the switch on; the item itself is the same', async () => {
  const candidates = candidatesFromOntologyGraph(GRAPH, { whenToRead: true })
  const on = await ask(candidates, { topicTwoPass: {} }, { rel: { '응대 매뉴얼 · 기록': 0.9 } }), off = await ask(candidates, {}, { rel: { '응대 매뉴얼 · 기록': 0.9 } })
  assert.match(listOf(on.request), /\| 응대 매뉴얼 · 기록 \| when=Read when working on or answering about 응대 매뉴얼 \(user rule\/guideline\) \| 첫 답은 존댓말로 한다/)
  assert.equal(listOf(on.request).match(/ \| when=/g).length, 4)
  assert.ok(!listOf(off.request).includes('when='))
  assert.equal(on.out.extraContext[DECISION_CONTEXT_KEY], off.out.extraContext[DECISION_CONTEXT_KEY])
  assert.equal(await contextDeliveryKey(byId(candidates, 'guide')), await contextDeliveryKey(byId(candidatesFromOntologyGraph(GRAPH), 'guide')))
  assert.deepEqual((await ask(candidatesFromOntologyGraph(GRAPH))).request.input, off.request.input, 'off, the request is the one of before')
})

test('the lines together stay under a limit, and a rule gets its line before anything else', () => {
  const long = 'x'.repeat(150)
  const list = [...Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, whenToRead: `${i} ${long}` })), { id: 'rule', whenToRead: `rule ${long}`, guidance: true }, { id: 'bare' }]
  const lines = whenLines(list)
  assert.ok(lines.has(list[60]))
  assert.ok(lines.size > 10 && lines.size < 40)
  assert.ok([...lines.values()].reduce((n, line) => n + line.length, 0) <= WHEN_LINES_MAX_CHARS)
  assert.ok(!lines.has(list[61]))
})

test('among the rows picked by score a rule is attached first; what the person named still comes before it', async () => {
  const facts = Array.from({ length: 10 }, (_, i) => ({ id: `ontology:f${i}`, title: `자료 ${'가나다라마바사아자차'[i]}`, summary: `내용 ${i}` }))
  const rule = { id: 'ontology:r', title: '표기 규칙', summary: '부가세를 빼고 적는다', whenToRead: 'Read when a price is written', guidance: true }
  const rel = { ...Object.fromEntries(facts.map(f => [f.title, 0.95])), '표기 규칙': 0.8 }
  const on = await ask([...facts, rule], { topicTwoPass: {}, message: '자료 차 좀 봐 줘' }, { rel }), off = await ask([...facts, rule], { message: '자료 차 좀 봐 줘' }, { rel })
  assert.deepEqual(itemsIn(on.out.extraContext[DECISION_CONTEXT_KEY]).slice(0, 2), ['ontology:f9', 'ontology:r'])
  assert.equal(on.out.selected.length, 8)
  assert.ok(!itemsIn(off.out.extraContext[DECISION_CONTEXT_KEY]).includes('ontology:r'), 'off, the lower score is what was left out')
  const low = await ask([...facts, rule], { topicTwoPass: {} }, { rel: { ...rel, '표기 규칙': 0.1 } })
  assert.ok(!itemsIn(low.out.extraContext[DECISION_CONTEXT_KEY]).includes('ontology:r'), 'a rule that is not needed is not attached because it is a rule')
})

test('the bridge hands both options on only while the switch is on', () => {
  const source = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.ok(source.includes("...(process.env.EGDESK_CONTEXT_TOPIC_TWO_PASS === 'on' ? { topicTwoPass: () => true } : {})"))
  assert.ok(source.includes("...(process.env.EGDESK_CONTEXT_TOPIC_TWO_PASS === 'on' ? { ontologyWhenToRead: true } : {})"))
})
