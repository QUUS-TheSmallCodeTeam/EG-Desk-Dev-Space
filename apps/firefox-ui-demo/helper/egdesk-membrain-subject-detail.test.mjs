import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'
import { CREATE_NONE, planCreate, subjectsOfGraph, SUBJECT_DETAIL_TEXT, SUBJECT_QUESTION_TEXT, MAX_DETAIL_NAMES } from './egdesk-membrain-create.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { dryRun, oracleClient, runComparison, parseCombos, formatScenarioTable } from './egdesk-decision-compare.mjs'
import { LIVE_CREATE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { main as compareMain, parseArgs } from '../scripts/egdesk-decision-compare.mjs'

// Round l 6th pass (L143, flag EGDESK_MEMBRAIN_SUBJECT_DETAIL): the subject question's option description names the subject's present parts and open plan. Fake client only.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const node = (id, label) => ({ id, label, type: 'hardware_resource', summary: `${label} summary` })
const NOW = ['컴퓨터', 'MacBook', 'CPU', 'Disk', 'macOS', 'RAM', '메모리 카드']
const occ = (snap, slice, names, root = '회사 서버') => [{ refId: `${snap}-r`, conceptId: 'cs', parentRef: null, label: root, snapshotId: snap, subjectId: 'company-server', timeSlice: slice },
  ...names.map((name, i) => ({ refId: `${snap}-${i}`, conceptId: `c-${name}`, parentRef: `${snap}-r`, label: name, snapshotId: snap, subjectId: 'company-server', timeSlice: slice }))]
const graph = (planNames = ['컴퓨터', '서버랙']) => ({
  nodes: [node('cs', '회사 서버')],
  edges: [],
  snapshots: [{ snapshotId: 'p', subjectId: 'company-server', timeSlice: 'present', status: 'observed', label: '회사 서버 · 현재' },
    { snapshotId: 'f', subjectId: 'company-server', timeSlice: 'future', status: 'planned', label: '회사 서버 · 미래' }],
  occurrences: [...occ('p', 'present', NOW), ...occ('f', 'future', planNames)],
})
const fake = log => ({ async decide(request) {
  log.push(request)
  const answers = Object.create(null)
  for (const q of request.questions) answers[q.name] = choice(q.name === 'statement' ? 'present' : q.choices.find(c => c.value === '회사 서버')?.value ?? q.choices[0].value)
  return { answers, model: 'm', usage: USAGE, latencyMs: 1 }
} })
const subjectChoices = request => request.questions.find(q => q.name === 'subject').choices

test('option description: off = as before (no detail words), on = present parts (max 6) and the plan names the present does not hold', () => {
  const off = subjectsOfGraph(graph())[0].description
  assert.doesNotMatch(off, /지금 구성/)
  assert.equal(off, subjectsOfGraph(graph(), { detail: false })[0].description)
  const on = subjectsOfGraph(graph(), { detail: true })[0].description
  assert.ok(on.startsWith('지금 구성: 컴퓨터, MacBook, CPU, Disk, macOS, RAM; 계획: 서버랙'), on)
  assert.ok(!on.slice(0, on.indexOf('Holds')).includes('메모리 카드'), 'only the first six present parts')
  assert.ok(on.endsWith(off), 'the older Holds list stays')
  assert.equal(MAX_DETAIL_NAMES, 6)
  assert.equal(SUBJECT_DETAIL_TEXT.plan(['a', 'b']), '계획: a, b')
})

test('option description: a plan with nothing new names its root; no plan or no present part leaves the matching piece out', () => {
  assert.match(subjectsOfGraph(graph(['컴퓨터']), { detail: true })[0].description, /계획: 회사 서버\. /)
  const noPlan = graph(); noPlan.snapshots = noPlan.snapshots.slice(0, 1); noPlan.occurrences = noPlan.occurrences.filter(o => o.snapshotId === 'p')
  const d = subjectsOfGraph(noPlan, { detail: true })[0].description
  assert.match(d, /^지금 구성: .*\. Holds/); assert.doesNotMatch(d, /계획/)
})

test('planCreate: flag off sends the same request bytes as before, on changes only the subject option description', async () => {
  const a = [], b = [], c = []
  await planCreate({ graph: graph(), message: '회사 서버는 지금 맥북이야.', client: fake(a) })
  await planCreate({ graph: graph(), message: '회사 서버는 지금 맥북이야.', client: fake(b), subjectDetail: false })
  await planCreate({ graph: graph(), message: '회사 서버는 지금 맥북이야.', client: fake(c), subjectDetail: true })
  assert.equal(JSON.stringify(a[0]), JSON.stringify(b[0]))
  assert.notEqual(JSON.stringify(a[0]), JSON.stringify(c[0]))
  // L147: the subject question text and the none option description change too (name said = that subject; none only when no listed subject; a changed composition is no new thing)
  const strip = req => JSON.stringify({ ...req, questions: req.questions.map(q => (q.name === 'subject' ? { ...q, instructions: '', choices: q.choices.map(({ description, ...rest }) => rest) } : q)) })
  assert.equal(strip(a[0]), strip(c[0]))
  const desc = subjectChoices(c[0]).find(x => x.value === '회사 서버').description
  assert.match(desc, /^계획: 서버랙\. Holds: /)
  assert.doesNotMatch(desc, /지금 구성/, 'the present-parts line is out of the create question')
  assert.equal(subjectChoices(c[0]).at(-1).description, SUBJECT_QUESTION_TEXT.none)
  assert.notEqual(subjectChoices(c[0]).at(-1).description, subjectChoices(a[0]).at(-1).description)
  const asked = req => req.questions.find(q => q.name === 'subject').instructions
  assert.equal(asked(c[0]), SUBJECT_QUESTION_TEXT.question(CREATE_NONE))
  assert.match(asked(c[0]), /name of a listed subject.*that subject/); assert.match(asked(c[0]), /only if/); assert.match(asked(c[0]), /still the same subject/)
  assert.doesNotMatch(asked(c[0]), /a new thing\./)
  const d = []
  await planCreate({ graph: graph(), message: '회사 서버는 지금 맥북이야.', client: fake(d), subjectDetail: true, recent: ['앞 문장'] })
  assert.ok(asked(d[0]).endsWith(SUBJECT_QUESTION_TEXT.earlier))
  assert.ok(!asked(a[0]).includes('only if'), 'flag off keeps the old question text')
})

const DRAFT = JSON.stringify({ subject: '회사 서버', components: [{ name: '맥북', use: null, parent: null, relation: 'runs_on', kind: 'hardware' }], links: [], body: '# 회사 서버\n\n맥북에서 돈다.' })
const systemOnly = () => { const g = JSON.parse(JSON.stringify(seedGraph)); g.nodes = g.nodes.filter(n => n.snapshotId == null && isOntologySelfDescription(n))
  const ids = new Set(g.nodes.map(n => n.id)); g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length; return g }
const waitJob = async (m, id) => { for (let i = 0; i < 200; i++) { const j = m.job(id); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }

test('ontology job: the subject options carry the detail only with the create flag and the subject-detail flag both on', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'l143-job-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') }); store.importGraph(systemOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const answer = request => ({ answers: Object.fromEntries(request.questions.map(q => [q.name, choice(q.name === 'statement' ? 'present' : q.name === 'subject' ? (q.choices.find(c => c.value === '회사 서버') ? '회사 서버' : CREATE_NONE) : q.choices[0].value)])), model: 'm', usage: USAGE, latencyMs: 1 })
  const calls = []
  let detail = false
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, subjectDetail: () => detail, store: () => store, client: { decide: async r => { calls.push(r); return answer(r) } }, writeText: async () => DRAFT })
  const p1 = await m.propose({ message: '우리 회사 서버는 지금 맥북 한 대야.', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  assert.equal(p1.status, 'proposal')
  assert.equal((await waitJob(m, m.confirm({ proposalId: p1.proposalId, turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } }).jobId)).status, 'done')
  const described = () => subjectChoices(calls.at(-1)).find(c => c.value === '회사 서버').description
  await m.propose({ message: '회사 서버는 지금 맥북 두 대야.', turn: { conversationId: 'c1', runId: 'r2', answerId: 'a2' } })
  assert.doesNotMatch(described(), /지금 구성/)
  assert.doesNotMatch(calls.at(-1).questions.find(q => q.name === 'subject').instructions, /only if/)
  detail = true
  await m.propose({ message: '회사 서버는 지금 맥북 세 대야.', turn: { conversationId: 'c1', runId: 'r3', answerId: 'a3' } })
  assert.doesNotMatch(described(), /지금 구성/) // a subject with no open plan has only the Holds list
  assert.match(calls.at(-1).questions.find(q => q.name === 'subject').instructions, /only if/)
  assert.equal(subjectChoices(calls.at(-1)).at(-1).description, SUBJECT_QUESTION_TEXT.none)
})

test('comparison frame: --live-create dry builds C1..C5, subject-detail combos, parse accepts the flag', async () => {
  assert.deepEqual(LIVE_CREATE_SCENARIOS.map(s => s.id), ['C1', 'C2', 'C3', 'C4', 'C5'])
  assert.deepEqual(parseCombos('default,subject-detail,ctx-subject-detail'), ['default', 'subject-detail', 'ctx-subject-detail'])
  const out = await dryRun({ graph: graph(), scenarios: LIVE_CREATE_SCENARIOS, combos: ['default', 'subject-detail'] })
  assert.equal(out.byGroup.length, 5 * 3 * 2)
  assert.ok(out.byGroup.every(g => g.task === 'create' && g.requests === 1 && g.questions[0] === 2))
  const sizes = []
  for (const detail of [false, true]) {
    const log = []
    await runComparison({ providers: [{ name: 'p', client: { decide: async r => { log.push(r); return fake([]).decide(r) } }, subjectDetail: detail }], graph: graph(), scenarios: LIVE_CREATE_SCENARIOS.slice(0, 1), variants: ['orig', 'rev'] })
    sizes.push(JSON.stringify(log[0].questions).length)
  }
  assert.ok(sizes[0] < sizes[1], 'the detail combination sends longer option descriptions')
  const opts = parseArgs(['--dry', '--live-create', '--combos', 'default,subject-detail'])
  assert.equal(opts.liveCreate, true)
})

test('comparison frame: the answer table judges C1..C5 with statement and subject values, a wrong subject is judged wrong', async () => {
  const run = await runComparison({ providers: [{ name: 'oracle', client: oracleClient(LIVE_CREATE_SCENARIOS) }], graph: graph(), scenarios: LIVE_CREATE_SCENARIOS, variants: ['orig', 'rev'] })
  assert.equal(run.records.length, 10)
  assert.ok(run.records.every(r => r.correct === true), JSON.stringify(run.records.filter(r => r.correct !== true)))
  assert.deepEqual(run.records.filter(r => r.variant === 'orig').map(r => r.decision), ['create:present', 'create:present', 'none', 'none', 'none'])
  assert.equal(run.records[0].values.statement, 'present'); assert.equal(run.records[0].values.subject, '회사 서버')
  const table = formatScenarioTable(run).join('\n')
  assert.match(table, /C1\/orig +create:present st present 0\.99 sub 회사 서버 0\.99 O/)
  const wrong = { decide: async request => ({ answers: Object.fromEntries(request.questions.map(q => [q.name, choice(q.name === 'statement' ? 'present' : '목록에 없음')])), model: 'm', usage: USAGE, latencyMs: 1 }) }
  const bad = await runComparison({ providers: [{ name: 'w', client: wrong }], graph: graph(), scenarios: LIVE_CREATE_SCENARIOS.slice(0, 1), variants: ['orig', 'rev'] })
  assert.ok(bad.records.every(r => r.correct === false))
})

test('comparison CLI: --live-create --dry with a conversation graph file runs', async t => {
  const lines = []
  const dir = mkdtempSync(path.join(os.tmpdir(), 'l143-')), file = path.join(dir, 'graph.json')
  writeFileSync(file, JSON.stringify(graph())); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const code = await compareMain(['--dry', '--live-create', '--graph', file, '--combos', 'default,subject-detail,ctx-subject-detail'], { print: l => lines.push(l) })
  assert.equal(code, 0); assert.match(lines.join('\n'), /nothing was sent/)
})

test('L147 comparison frame: create records carry the top 3 options per question, the 선택지 row prints them, dry lists the subject options', async () => {
  const run = await runComparison({ providers: [{ name: 'oracle', client: oracleClient(LIVE_CREATE_SCENARIOS) }], graph: graph(), scenarios: LIVE_CREATE_SCENARIOS.slice(0, 1), variants: ['orig'] })
  assert.ok(run.records[0].top.statement.length >= 1 && run.records[0].top.subject.length >= 1)
  assert.match(formatScenarioTable(run).join('\n'), /C1\/orig 선택지 +statement: .*\| subject: 회사 서버 /)
  const out = await dryRun({ graph: graph(), scenarios: LIVE_CREATE_SCENARIOS.slice(0, 1), combos: ['default', 'subject-detail'], variants: ['orig'] })
  const [def, det] = out.byGroup.map(g => g.subjectQuestion[0])
  assert.deepEqual(def.options.map(o => o.value), ['회사 서버', CREATE_NONE])
  assert.match(det.question, /only if/); assert.doesNotMatch(def.question, /only if/)
  assert.match(det.options[0].description, /^계획: /)
})
