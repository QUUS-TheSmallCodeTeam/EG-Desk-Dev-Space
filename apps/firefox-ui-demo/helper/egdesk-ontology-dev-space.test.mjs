import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import childProcess, { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildOntologyWorldLoopModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { ontologyProfileId } from './egdesk-ontology-http.mjs'
import { DEV_SPACE_SUBJECT, describeDevSpace, measureDevSpace, readDevSpacePlan, refreshDevSpace, updateDevSpacePlan } from './egdesk-ontology-dev-space.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { windowLogRevert } from './egdesk-ontology-window-log.mjs'

process.env.TZ = 'Asia/Seoul' // the text tells local days
const PROFILE = 'a'.repeat(64)
const T0 = Date.parse('2026-12-29T01:00:00Z'), MINUTE = 60_000, HOUR = 60 * MINUTE
const bundled = fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')

// An invented development space beside the bundled graph: a present that stopped some days ago, and a plan that continues from it.
function inventedGraph() {
  const graph = JSON.parse(bundled)
  const node = (id, label, type, more = {}) => ({ id, label, type, layer: 'runtime', summary: label, aliases: [], abbreviations: {}, path: `ontology/concepts/${id}.md`, ontologyPath: `concepts/${id}.md`, relations: {}, relationEdges: [], viewCells: [],
    subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: `# ${label}`, ...more })
  for (const [id, label] of [['firefox_overlay', 'EG-Desk 화면 (`overlay/`)'], ['helper_bridge', 'EG-Desk 서버 (`helper/`)'], ['membrain_wiki', '기억과 위키'], ['decision_engine_v2', '결정 모델 (`decision-2`)']]) graph.nodes.push(node(`egdesk.dev.${id}`, label, 'product_concept'))
  const snapshot = (slice, status, continuesFrom, places, edges) => {
    const id = `snapshot.egdesk_dev_space.${slice}`, snapshotId = `${DEV_SPACE_SUBJECT}@${slice}`, rootRef = places[0][0], label = slice === 'present' ? '현재 상태 스냅샷 (12월 16일)' : '목표 상태 스냅샷'
    const occurrences = places.map(([refId, concept, parentRef, relation, layer, text]) => ({ refId, conceptId: `egdesk.dev.${concept}`, parentRef, relation, layer, label: text }))
    const referenceEdges = edges.map(([sourceRef, relation, targetRef]) => ({ sourceRef, relation, targetRef }))
    graph.nodes.push(node(id, label, 'composite_snapshot', { subjectId: DEV_SPACE_SUBJECT, snapshotId, timeSlice: slice, snapshotStatus: status, continuesFrom, rootRef, occurrences: structuredClone(occurrences), referenceEdges: structuredClone(referenceEdges), path: `ontology/snapshots/${snapshotId}.md`, ontologyPath: `snapshots/${snapshotId}.md` }))
    graph.snapshots.push({ id, subjectId: DEV_SPACE_SUBJECT, snapshotId, timeSlice: slice, status, continuesFrom, rootRef, sourcePath: `ontology/snapshots/${snapshotId}.md`, label, occurrences: structuredClone(occurrences), referenceEdges: structuredClone(referenceEdges) })
    for (const item of occurrences) graph.occurrences.push({ ...item, snapshotDocId: id, snapshotId, subjectId: DEV_SPACE_SUBJECT, timeSlice: slice, status })
    referenceEdges.forEach((edge, index) => graph.referenceEdges.push({ id: `${id}:reference:${index}`, ...edge, declaredBy: id }))
  }
  snapshot('present', 'observed', null, [['p.space', 'firefox_overlay', null, 'contains', 'virtual', '시험판 0.1'], ['p.space.bridge', 'helper_bridge', 'p.space', 'connects_to', 'virtual', '시험판 서버'],
    ['p.space.ontology', 'membrain_wiki', 'p.space.bridge', 'manages', 'virtual', '배관 완료'], ['p.space.decision', 'decision_engine_v2', 'p.space.bridge', 'delegates_to', 'virtual', '결정 모델 (그날 확인함)']], [['p.space.ontology', 'grounds', 'p.space.decision']])
  snapshot('future', 'planned', `${DEV_SPACE_SUBJECT}@present`, [['f.space', 'firefox_overlay', null, 'contains', 'virtual', '시험판 1.0'], ['f.space.ontology', 'membrain_wiki', 'f.space', 'manages', 'virtual', '스스로 이어 적기']], [])
  return Object.assign(graph, { nodeCount: graph.nodes.length })
}

function space(t, { change = () => {}, readOnly = false } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egds-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const folder = path.join(dir, 'ontology/profiles', PROFILE), dbPath = path.join(folder, 'ontology.sqlite')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const graph = inventedGraph()
  change(graph)
  const open = use => { const store = openOntologyStore({ dbPath }); try { return use(store) } finally { store.close() } }
  open(store => store.importGraph(graph, { rawGraphJson: Buffer.from(JSON.stringify(graph)), sourceDocuments: [] }))
  const env = { HOME: dir, EGDESK_DATA_DIR: dir, ...(readOnly ? { EGDESK_DEV_WIKI_READONLY: 'on' } : {}) }
  let calls = 0
  return { dir, dbPath, open, graph: () => open(store => store.readGraph()), calls: () => calls, env,
    look: (found, minutes = 0, options = {}) => refreshDevSpace({ env, root: dir, now: T0 + minutes * MINUTE, maxAgeMs: 0, measure: async () => { calls += 1; return found }, ...options }) }
}
const commit = (id, at) => ({ id: id.repeat(40), at })
const found = ({ screen = {}, server = {}, code = {} } = {}) => ({
  mac: { model: 'MacBook Pro (14-inch, M5)', version: '26.6.2' },
  code: { source: commit('1', '2026-12-23T03:00:00.000Z'), hooks: commit('3', '2026-12-28T03:00:00.000Z'), build: 'c'.repeat(64), ahead: 12, work: { branch: 'int/try-paper', screens: 7, days: [{ day: '12/29', count: 2, titles: ['종이를 접는다'] }, { day: '12/28', count: 5, titles: ['가위를 옮긴다', '풀을 말린다'] }] }, ...code },
  server: { state: '켜져 있음', since: '2026-12-27T04:40:00.000Z', build: 'b'.repeat(64), version: commit('2', '2026-12-27T03:00:00.000Z'), screens: 0, ontology: { state: '닫혀 있음', note: '프로필 지정 없이 켜짐', since: '2026-12-27T04:40:00.000Z' }, ...server },
  screen: { state: '꺼져 있음', since: null, installedAt: '2026-12-23T08:00:00.000Z', build: 'a'.repeat(64), version: commit('1', '2026-12-23T03:00:00.000Z'), ...screen },
})
const opened = { ontology: { state: '열려 있음', note: null, since: null } }
const mineIn = graph => graph.snapshots.filter(item => item.subjectId === DEV_SPACE_SUBJECT)
const presentIn = graph => { const list = mineIn(graph).filter(item => item.timeSlice === 'present'); assert.equal(list.length, 1); return list[0] }
const withoutLog = ({ membrainLog, ...graph }) => graph

const silentPort = () => new Promise(resolve => { const server = http.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(String(port))) }) })

test('the present is carried on once: the stopped one becomes the past, the plan continues from the new one, and the same values write nothing', async t => {
  const at = space(t), before = at.graph()
  const first = await at.look(found())
  assert.deepEqual([first.measured, first.recorded], [true, true])
  const graph = at.graph(), present = presentIn(graph)
  assert.equal(present.continuesFrom, `${DEV_SPACE_SUBJECT}@present`)
  assert.equal(present.evidenceAt, new Date(T0).toISOString())
  const old = graph.snapshots.find(item => item.snapshotId === present.continuesFrom)
  assert.deepEqual([old.timeSlice, old.status, old.label], ['past', 'superseded', '과거 상태 스냅샷 (12월 16일)'])
  assert.equal(mineIn(graph).find(item => item.timeSlice === 'future').continuesFrom, present.snapshotId)
  assert.equal(graph.nodes.length, before.nodes.length + 3, 'the snapshot document and the two concepts it did not have')
  assert.equal(graph.edges.length, before.edges.length)

  const by = Object.fromEntries(present.occurrences.map(item => [item.key ?? item.conceptId, item]))
  assert.deepEqual([by.screen.conceptId, by.screen.parentRef, by.server.parentRef, by.ontology.parentRef, by.macos.parentRef], ['egdesk.dev.firefox_overlay', null, by.screen.refId, by.server.refId, by.mac.refId])
  assert.deepEqual([by.mac.layer, by.macos.layer, by.server.layer], ['physical', 'virtual', 'virtual'])
  assert.equal(by['egdesk.dev.decision_engine_v2'].label, '결정 모델', 'what is not measured keeps its name, not the result of that day')
  assert.equal(by.ontology.stateFrom, '2026-12-27T04:40:00.000Z', 'when it began, where that is known')
  assert.deepEqual([by.screen.stateFrom, by.screen.versionFrom, by.mac.versionFrom], [null, '2026-12-23T08:00:00.000Z', null], 'what was only seen for the first time did not begin now')
  const relation = (from, to) => present.referenceEdges.find(edge => edge.sourceRef === from && edge.targetRef === to)?.relation
  assert.equal(relation('p.space', by.screen.refId), 'continues_as')
  assert.equal(relation('p.space.bridge', by.server.refId), 'reconfigured_as')
  assert.equal(relation(by.ontology.refId, by['egdesk.dev.decision_engine_v2'].refId), 'grounds')

  const again = await at.look(found(), 90)
  assert.deepEqual([again.measured, again.recorded], [true, false])
  assert.deepEqual(at.graph(), graph)
  assert.equal(again.view.measuredAt, new Date(T0 + 90 * MINUTE).toISOString(), 'the time of the last look is kept outside the ontology')
})

test('the window draws the parts, their links and what continued', async t => {
  const at = space(t)
  await at.look(found())
  await at.look(found({ server: opened }), 120)
  const { focusedTopic } = buildOntologyWorldLoopModel(at.graph(), { subjectId: DEV_SPACE_SUBJECT })
  const frame = focusedTopic.reader.timeline.find(item => item.slice === 'present')
  assert.equal(frame.example, false)
  assert.equal(frame.root.label, 'EG-Desk 화면 · 꺼져 있음 · 12/23 판(111111111)')
  assert.deepEqual(new Set(frame.parts.map(part => part.label)), new Set(['EG-Desk 서버 · 켜져 있음 · 12/27 판(222222222)', '온톨로지 · 열려 있음', '본 저장소 main · 12/23 판(111111111)', 'AI들이 쓰는 위키 플러그인 · 12/28 판(333333333)', 'MacBook Pro (14-inch, M5)', 'macOS 26.6.2', '결정 모델']))
  assert.deepEqual(frame.changes.map(item => [item.kind, item.before.label, item.after.label]), [['reconfigured_as', '온톨로지 · 닫혀 있음 (프로필 지정 없이 켜짐)', '온톨로지 · 열려 있음']])
  assert.equal(frame.continued.length, 6)
})

test('changes within an hour stay one snapshot, a later one is a new one, and taking all of them back leaves what was there', async t => {
  const at = space(t), before = withoutLog(at.graph()), count = () => mineIn(at.graph()).length
  await at.look(found())
  assert.equal(count(), 3)
  for (const minutes of [10, 20, 30]) assert.equal((await at.look(found({ screen: { state: minutes === 20 ? '꺼져 있음' : '켜져 있음', since: minutes === 20 ? null : new Date(T0 + minutes * MINUTE).toISOString() } }), minutes)).recorded, true)
  assert.equal(count(), 3)
  const folded = presentIn(at.graph())
  assert.equal(folded.continuesFrom, `${DEV_SPACE_SUBJECT}@present`)
  assert.equal(folded.occurrences.find(item => item.key === 'screen').state, '켜져 있음')
  assert.equal(folded.occurrences.find(item => item.key === 'server').versionFrom, '2026-12-27T04:40:00.000Z')
  assert.equal(at.graph().membrainLog.length, 1, 'and one row to take back')

  const later = await at.look(found({ screen: { state: '켜져 있음', since: new Date(T0 + 30 * MINUTE).toISOString() }, server: opened }), 70)
  assert.equal(count(), 4)
  assert.deepEqual(later.view.changes[0], { at: new Date(T0 + 70 * MINUTE).toISOString(), key: 'ontology', label: '온톨로지', from: '닫혀 있음 (프로필 지정 없이 켜짐)', to: '열려 있음' })
  at.open(store => { for (const row of store.changeLog().filter(item => !item.revertedAt).reverse()) store.revertChange(row.changeId) })
  assert.deepEqual(withoutLog(at.graph()), before)
})

test('commits alone are told at once and written once a day, or with the next thing that changes', async t => {
  const at = space(t), moved = id => ({ code: { hooks: commit(id, '2026-12-29T02:00:00.000Z') } })
  await at.look(found())
  const graph = at.graph(), hooksIn = value => presentIn(value).occurrences.find(item => item.key === 'hooks').version
  const soon = await at.look(found(moved('4')), 120)
  assert.deepEqual([soon.recorded, soon.view.parts.find(part => part.key === 'hooks').version], [false, '444444444'])
  assert.deepEqual(at.graph(), graph)
  assert.equal((await at.look(found({ ...moved('5'), server: opened }), 180)).recorded, true)
  assert.equal(hooksIn(at.graph()), '555555555')
  assert.equal((await at.look(found({ ...moved('6'), server: opened }), 26 * 60)).recorded, false)
  assert.equal((await at.look(found({ ...moved('6'), server: opened }), 28 * 60)).recorded, true)
  assert.equal(hooksIn(at.graph()), '666666666')
})

test('a value that could not be read is told as such and is no change', async t => {
  const at = space(t)
  await at.look(found())
  const graph = at.graph()
  const { view, recorded } = await at.look({ mac: {}, code: {}, server: {}, screen: {} }, 80)
  assert.equal(recorded, false)
  assert.deepEqual(at.graph(), graph)
  assert.deepEqual([...new Set(view.parts.map(part => part.state))], ['확인 못 함'])
  assert.equal(view.open.length, 0)
})

test('what a person takes back stays away until something else changes, and their own newest change can still be taken back', async t => {
  const at = space(t)
  const own = at.open(store => store.recordPersonFact({ subjectId: 'server', factText: '시험 서버는 창가에 있다' }))
  await at.look(found())
  const mine = at.open(store => store.changeLog().at(-1))
  assert.equal(mine.provenance.confirmedByPerson, false)
  assert.equal(at.open(store => windowLogRevert({ store, changeId: own.changeId })).status, 'reverted')
  assert.equal(at.open(store => windowLogRevert({ store, changeId: mine.changeId })).status, 'reverted')
  for (const [same, minutes] of [[found(), 5], [found({ code: { hooks: commit('4', '2026-12-29T02:00:00.000Z') } }), 10], [found({ server: { state: null, build: null, version: null, ontology: undefined } }), 15], [found(), 26 * 60]]) assert.equal((await at.look(same, minutes)).recorded, false)
  assert.equal(presentIn(at.graph()).snapshotId, `${DEV_SPACE_SUBJECT}@present`)
  assert.equal((await at.look(found({ server: opened }), 27 * 60)).recorded, true)
})

test('a forbidden concept is not brought back', async t => {
  const at = space(t, { change: graph => Object.assign(graph.nodes.find(node => node.id === 'egdesk.dev.decision_engine_v2'), { prohibited: true }) })
  assert.equal((await at.look(found())).recorded, true)
  assert.equal(presentIn(at.graph()).occurrences.some(item => item.conceptId === 'egdesk.dev.decision_engine_v2'), false)
  const whole = space(t, { change: graph => Object.assign(graph.nodes.find(node => node.id === 'egdesk.dev.firefox_overlay'), { prohibited: true }) }), before = whole.graph()
  assert.equal((await whole.look(found())).recorded, false)
  assert.deepEqual(whole.graph(), before)
})

test('nothing is measured again while it is fresh, and nothing is written where writing is not allowed', async t => {
  const at = space(t)
  await at.look(found())
  for (const [minutes, maxAgeMs] of [[5, 10 * MINUTE], [-1, 0]]) { // another conversation measured a moment after this one began
    const soon = await at.look(found({ server: opened }), minutes, { maxAgeMs })
    assert.deepEqual([soon.measured, soon.recorded, at.calls()], [false, false, 1])
  }
  assert.equal((await at.look(null, 60 * 24, { budgetMs: 0 })).view.measuredAt, new Date(T0).toISOString())
  fs.rmSync(path.join(at.dir, 'ontology/.egdesk-dev-space.json'))
  assert.equal((await at.look(null, 60 * 24, { budgetMs: 0 })).view.parts.find(part => part.key === 'server').version, '222222222', 'the ontology itself remembers what was there')

  for (const [other, options] of [[space(t, { readOnly: true }), {}], [space(t), { record: false }]]) {
    const before = other.graph(), files = fs.readdirSync(path.join(other.dir, 'ontology'))
    const { view, measured, recorded } = await other.look(found(), 0, options)
    assert.deepEqual([measured, recorded, view.parts.length], [true, false, 7])
    assert.deepEqual([other.graph(), fs.readdirSync(path.join(other.dir, 'ontology'))], [before, files])
  }
  const empty = path.join(at.dir, 'nothing')
  assert.deepEqual(await refreshDevSpace({ env: { HOME: at.dir, EGDESK_DATA_DIR: empty }, measure: () => assert.fail('measured without a store') }), { view: null, measured: false, recorded: false })
  assert.equal(fs.existsSync(empty), false)
})

test('many changes keep a bounded past in one line, five rows to take back, and every row a person made', async t => {
  const at = space(t), own = at.open(store => store.recordPersonFact({ subjectId: 'server', factText: '시험 서버는 창가에 있다' })), kept = at.graph().membrainLog.length
  for (let turn = 0; turn < 45; turn += 1) assert.equal((await at.look(found(turn % 2 ? { server: opened } : {}), turn * 90)).recorded, true)
  const graph = at.graph(), mine = mineIn(graph), pasts = mine.filter(item => item.timeSlice === 'past')
  assert.ok(pasts.length <= 40, String(pasts.length))
  assert.equal(new Set(mine.map(item => item.label)).size, mine.length, 'every past carries its own name')
  assert.equal(graph.membrainLog.length, kept + 5)
  const ids = new Map(mine.map(item => [item.snapshotId, item])), chain = []
  for (let item = presentIn(graph); item; item = ids.get(item.continuesFrom)) chain.push(item)
  assert.deepEqual([chain.length, chain.at(-1).snapshotId], [pasts.length + 1, `${DEV_SPACE_SUBJECT}@present`], 'the oldest one, which a person put there, is still where the line begins')
  const refs = new Set(graph.occurrences.map(item => item.refId))
  for (const item of mine) for (const edge of item.referenceEdges) assert.ok(refs.has(edge.sourceRef) && refs.has(edge.targetRef))
  assert.equal(at.open(store => store.integrity()).ok, true)
  assert.equal(at.open(store => windowLogRevert({ store, changeId: own.changeId })).status, 'reverted')
  const back = at.graph()
  at.open(store => store.revertChange(back.membrainLog.at(-1).changeId))
  assert.equal(presentIn(at.graph()).snapshotId, presentIn(graph).continuesFrom)
})

test('a present that takes the place of the last one is written in one step, or not at all', async t => {
  const at = space(t)
  await at.look(found())
  const before = at.graph(), { changeId } = before.membrainLog.at(-1)
  let asked = 0
  assert.throws(() => at.open(store => store.applyMeasuredPresent({ by: 'dev_space', plan: graph => {
    asked += 1
    if (asked === 1) return { fold: changeId }
    assert.equal(presentIn(graph).snapshotId, `${DEV_SPACE_SUBJECT}@present`)
    throw new Error('stopped half way')
  } })), /stopped half way/)
  assert.deepEqual(at.graph(), before)
  // Another process measured later and wrote first: the older look adds nothing.
  await at.look(found({ server: opened }), 120)
  const newest = at.graph()
  fs.rmSync(path.join(at.dir, 'ontology/.egdesk-dev-space.json'))
  assert.equal((await at.look(found({ screen: { state: '켜져 있음' } }), 110)).recorded, false)
  assert.deepEqual(at.graph(), newest)
})

test('a question about what is in the ontology is answered with what every AI may read', async t => {
  const at = space(t, { change: graph => Object.assign(graph.nodes.find(node => node.id === 'egdesk.dev.decision_engine_v2'), { prohibited: true }) })
  const { view } = await at.look(found()), told = query => describeDevSpace(view, { now: T0, query, max: 1500 }), [other] = view.holds.subjects
  assert.equal(view.holds.concepts, at.graph().nodes.length)
  const answer = told('온톨로지에 뭐 들어 있어?')
  assert.match(answer.split('\n')[1], /^- 온톨로지에 든 것: 개념 \d+개, 관계 \d+개\. /)
  assert.match(answer, /EG-Desk 화면/)
  assert.doesNotMatch(answer, /결정 모델/)
  assert.ok(told(`${other.label}는 지금 뭐로 돼 있어?`).startsWith(`이지데스크 온톨로지에 적힌 것 (기기를 잰 값이 아님)\n- ${other.label} · 현재`))
})

test('a store another process is writing to is left alone, without waiting for it', async t => {
  const at = space(t), other = new DatabaseSync(at.dbPath)
  other.exec('BEGIN IMMEDIATE')
  const started = Date.now(), { view, measured, recorded } = await at.look(found())
  assert.deepEqual([measured, recorded, view.parts[1].state], [true, false, '켜져 있음'])
  assert.ok(Date.now() - started < 1000)
  other.exec('ROLLBACK')
  other.close()
  assert.equal((await at.look(found(), 1)).recorded, true)
  assert.deepEqual((await refreshDevSpace({ env: at.env, now: T0 + HOUR, maxAgeMs: 0, measure: async () => { throw new Error('no') } })).recorded, false)
})

test('a server that keeps the store open sees the new present, and its write on the older graph is refused', async t => {
  const at = space(t), server = openOntologyStore({ dbPath: at.dbPath })
  try {
    const seen = server.status().graphHash
    assert.equal((await at.look(found())).recorded, true)
    assert.match(presentIn(server.readGraph()).snapshotId, /@present-20261229-1000$/)
    assert.throws(() => server.recordPersonFact({ subjectId: 'server', factText: '시험 서버는 창가에 있다', expectedGraphHash: seen }), { code: 'ONTOLOGY_CHANGED_SINCE' })
    server.recordPersonFact({ subjectId: 'server', factText: '시험 서버는 창가에 있다' })
    assert.equal((await at.look(found({ server: opened }), 120)).recorded, true)
    assert.equal(server.integrity().ok, true)
  } finally { server.close() }
})

test('the text tells first what changes the next step, each thing once, within the length', async t => {
  const at = space(t), { view } = await at.look(found())
  const lines = describeDevSpace(view, { now: T0 }).split('\n')
  assert.equal(lines[0], '이지데스크 지금 상태 (12/29 10:00에 이 맥에서 잼)')
  assert.equal(lines[1], '- EG-Desk 서버는 켜져 있지만 앱의 온톨로지는 닫혀 있음 (프로필 지정 없이 켜짐)')
  assert.equal(lines[2], '- 화면, 서버, 플러그인의 판이 서로 다름')
  const text = lines.join('\n')
  assert.ok(text.length <= 600)
  assert.equal(text.match(/닫혀 있음/g).length, 1)
  assert.match(text, /AI들이 쓰는 위키 플러그인: 12\/28 판\(333333333\), main보다 커밋 12개 앞섬/)
  assert.match(text, /고친 화면은 아직 설치되지 않음: 설치된 판 뒤로 화면 코드 커밋 7개가 int\/try-paper에 있고 main에도 안 합쳐짐/)
  const told = (query, more) => describeDevSpace(view, { now: T0, query, more, max: 1500 }).split('\n')
  assert.equal(told('')[2 + 7], '- 요즘 커밋: 12/29 2개, 12/28 5개. 가장 최근: 종이를 접는다')
  assert.deepEqual(told('', ['- 사람이 정한 것: 종이부터 접는다']).slice(-3).map(line => line.slice(0, 14)), ['- 사람이 정한 것: 종이', '- 요즘 커밋: 12/29', '- 계획: 시험판 1.0 '], 'an older plan never stands before what was decided')
  assert.equal(told('서버는 언제 바뀌었어?')[1], '- 12/27 13:40 서버: 12/27 판(222222222), 켜져 있음')
  assert.deepEqual(told('어제랑 뭐가 달라졌어?').slice(1, 4), ['- 12/29 커밋 2개, 그중 최근 1개: 종이를 접는다', '- 12/28 커밋 5개, 그중 최근 2개: 가위를 옮긴다 / 풀을 말린다', '- 커밋 전부: git log int/try-paper'])
  assert.match(told('온톨로지 서버 좀 켜 줘').join('\n'), /온톨로지를 여는 법: 지금 서버를 끄고 EGDESK_FIREFOX_PROFILE에 .+run-codex-bridge\.sh를 켬/)
  assert.doesNotMatch(text, /온톨로지를 여는 법|온톨로지에 든 것/)
  const lent = { ...view, parts: view.parts.map(part => part.key === 'ontology' ? { ...part, note: 'T3가 켠 서버, 이지데스크를 열면 함께 열림' } : part) }
  assert.doesNotMatch(describeDevSpace(lent, { now: T0, query: '온톨로지 서버 좀 켜 줘', max: 1500 }), /지금 서버를 끄고/, 'the server T3 started is not one to stop')
  assert.ok(describeDevSpace(view, { now: T0, max: 120 }).length <= 120)
  assert.doesNotMatch(text, /전용 책상/, 'no such desk here, no line')
  let minute = 0
  const trial = async value => describeDevSpace((await at.look({ ...found(), trial: value }, minute += 1)).view, { now: T0, max: 1500 }).split('\n').filter(line => line.includes('전용 책상'))
  assert.deepEqual(await trial({ state: '켜져 있음', screens: 1, covered: 'window-dialog' }), ['- 이 컴퓨터의 전용 책상(T3 연결은 egdesk-project에서 확인): 켜져 있음, Firefox 안내 창이 가리고 있음. 약관이나 개인정보 선택은 사용자가 직접 확인'])
  assert.deepEqual(await trial({ state: '켜져 있음', screens: 0, covered: null }), ['- 이 컴퓨터의 전용 책상(T3 연결은 egdesk-project에서 확인): 서버만 켜져 있고 창은 닫혀 있음'])
  assert.deepEqual(await trial({ state: '꺼져 있음' }), ['- 이 컴퓨터의 전용 책상(T3 연결은 egdesk-project에서 확인): 꺼져 있음'])
  assert.match(describeDevSpace(view, { now: T0 + 26 * HOUR }).split('\n')[0], /그 뒤로는 다시 재지 않음\)$/)
  assert.equal(describeDevSpace(null), '')

  const fine = (await at.look(found({ screen: { build: 'c'.repeat(64) }, server: { ...opened, build: 'c'.repeat(64) } }), 5)).view
  assert.deepEqual(fine.open, [])
  assert.match(describeDevSpace(fine, { now: T0, max: 1500 }), /- 서버: .+, 온톨로지를 읽고 쓸 수 있음$/m)
  const stopped = (await at.look(found({ server: { state: '꺼져 있음', ontology: undefined } }), 6)).view
  assert.match(describeDevSpace(stopped, { now: T0 }).split('\n')[1], /^- EG-Desk 서버가 꺼져 있어 온톨로지도 닫혀 있음$/)
})

test('no line is cut in the middle: long commit titles come whole and fewer, and what is left out is said with where to read it', async t => {
  const at = space(t), { view } = await at.look(found())
  const title = n => `${n}번째 종이는 책상 가장자리에서 두 번 접었다가 다시 펴도 처음 놓인 자리와 방향이 그대로 남는다`
  const long = { ...view, work: { ...view.work, days: ['12/29', '12/28', '12/27'].map(day => ({ day, count: 90, titles: [1, 2, 3, 4].map(title) })) } }
  const told = (query, max, more) => describeDevSpace(long, { now: T0, query, max, more }).split('\n')
  assert.ok(told('', 1500).some(line => line.endsWith(`가장 최근: ${title(1)}`)))
  const wide = told('어제랑 뭐가 달라졌어?', 4000), tight = told('어제랑 뭐가 달라졌어?', 1200)
  assert.equal(wide[1], `- 12/29 커밋 90개, 그중 최근 4개: ${[1, 2, 3, 4].map(title).join(' / ')}`)
  assert.equal(tight[1], `- 12/29 커밋 90개, 그중 최근 2개: ${[1, 2].map(title).join(' / ')}`)
  for (const lines of [wide, tight]) assert.ok(lines.includes('- 커밋 전부: git log int/try-paper'))
  // Only the commit titles give way. Every line of the state stays.
  assert.deepEqual(tight.filter(line => !line.includes('커밋 90개')), wide.filter(line => !line.includes('커밋 90개')))
  const small = told('', 420, ['- 사람이 정한 것: 종이부터 접는다'])
  assert.ok(small.join('\n').length <= 420)
  assert.equal(small.at(-1), '- 여기 다 싣지 못한 상태는 plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki now에서 봄')
  const whole = new Set(told('', 4000, ['- 사람이 정한 것: 종이부터 접는다']))
  for (const line of small.slice(0, -1)) assert.ok(whole.has(line), line)
})

test('measuring reads the server that answers and says so when none does', async t => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdm-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  let health = { bridge: { buildHash: 'd'.repeat(64) }, process: { screens: 1 }, ontology: { profileId: null, ready: false } }
  let inspections = 0
  const server = http.createServer((req, response) => {
    if (req.url === '/v1/desk/inspect') inspections++
    response.end(JSON.stringify(health))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { if (server.listening) server.close() })
  const env = { HOME: home, EGDESK_BRIDGE_PORT: String(server.address().port) }
  const measure = () => measureDevSpace({ env, root: home, profile: PROFILE, deadline: Date.now() + 5000, builds: {} })
  const closed = await measure()
  assert.deepEqual([closed.server.state, closed.server.screens, closed.server.version, closed.server.ontology.state, closed.server.ontology.note], ['켜져 있음', 1, null, '닫혀 있음', '프로필 지정 없이 켜짐'])
  assert.deepEqual(closed.screen, {}, 'no Firefox profile of this ontology here')
  // The server T3 started gives its port to EG-Desk: nobody has to stop it, and other AIs are using it.
  const byT3 = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'codex-bridge-server.mjs'], { stdio: 'ignore' })
  t.after(() => byT3.kill('SIGKILL'))
  const record = path.join(home, '.local/share/egdesk-dev-wiki/bridge')
  fs.mkdirSync(record, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(record, 'worker.json'), JSON.stringify({ pid: byT3.pid, commit: '1'.repeat(40) }), { mode: 0o600 })
  health = { ...health, process: { screens: 1, pid: byT3.pid } }
  const lent = (await measure()).server
  assert.deepEqual([lent.state, lent.ontology.state, lent.ontology.note], ['켜져 있음', '닫혀 있음', 'T3가 켠 서버, 이지데스크를 열면 함께 열림'])
  byT3.kill('SIGKILL')
  health = { ...health, process: { screens: 1 } }
  assert.equal(JSON.stringify(closed).includes(home), false)
  health = { ...health, ontology: { profileId: PROFILE, ready: true } }
  assert.deepEqual((await measure()).server.ontology, { state: '열려 있음', note: null, since: null })
  // The desk the AIs use themselves is told apart from the person's: its port is in its own private folder.
  assert.equal(closed.trial, null)
  const key = createHash('sha256').update(home).digest('hex').slice(0, 20)
  const folder = path.join(home, '.egdesk-projects', key), manifest = value => fs.writeFileSync(path.join(folder, 'project.json'), JSON.stringify(value))
  fs.mkdirSync(folder, { recursive: true })
  manifest({ version: 1, key, ports: [server.address().port, 1] })
  health = { ...health, ontologyMapObstruction: 'window-dialog' }
  assert.deepEqual((await measure()).trial, { state: '다른 프로필의 서버가 응답함' })
  assert.equal(inspections, 0, 'a reused port is not permission to inspect another desk')
  health.ontology.profileId = ontologyProfileId(path.join(folder, 'profile'))
  assert.deepEqual((await measure()).trial, { state: '켜져 있음', screens: 1, covered: 'window-dialog' })
  assert.equal(inspections, 1)
  const second = path.join(home, '.egdesk-projects', 'e'.repeat(20))
  fs.mkdirSync(second)
  fs.writeFileSync(path.join(second, 'project.json'), JSON.stringify({ version: 1, key: path.basename(second), ports: [server.address().port, 2] }))
  assert.deepEqual((await measure()).trial, { state: '작업 폴더가 여러 개여서 연결 대상 확인 필요' })
  assert.equal(inspections, 1)
  env.EGDESK_PROJECT_DESK_ROOT = home
  assert.equal((await measure()).trial.covered, 'window-dialog')
  env.EGDESK_PROJECT_DESK_ROOT = second
  assert.equal((await measure()).trial, null, 'an explicit missing checkout never falls back to another desk')
  assert.equal(inspections, 2)
  env.EGDESK_PROJECT_DESK_ROOT = home
  await new Promise(resolve => server.close(resolve))
  assert.deepEqual((await measure()).server, { state: '꺼져 있음' })
  assert.deepEqual((await measure()).trial, { state: '꺼져 있음' })
  manifest({ version: 1, key: 'another', ports: [1, 2] })
  assert.equal((await measure()).trial, null)
})

test('the window is on while its profile lock is held open, and off when only the file is left', { skip: process.platform !== 'darwin' }, async t => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdm-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const folder = path.join(home, 'Library/Application Support/Firefox/Profiles/try.default'), lock = path.join(folder, '.parentlock')
  fs.mkdirSync(path.join(folder, 'chrome/resources'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'chrome/resources/egdesk-bridge-start.json'), JSON.stringify({ version: 1, root: path.join(home, 'gone'), buildHash: 'd'.repeat(64) }))
  const port = await silentPort()
  const measure = async () => (await measureDevSpace({ env: { HOME: home, EGDESK_BRIDGE_PORT: port }, root: home, profile: ontologyProfileId(folder), deadline: Date.now() + 5000, builds: {} })).screen
  const held = fs.openSync(lock, 'w')
  const on = await measure()
  assert.deepEqual([on.state, on.build, on.version], ['켜져 있음', 'd'.repeat(64), null], 'a build no commit has stays without one')
  assert.ok(Date.parse(on.since) <= Date.now() && on.installedAt)
  fs.closeSync(held)
  assert.deepEqual([(await measure()).state, (await measure()).stoppedAt], ['꺼져 있음', null])
  // Firefox writes its last step only when it closed by itself.
  const steps = path.join(folder, 'sessionCheckpoints.json')
  fs.writeFileSync(steps, JSON.stringify({ 'profile-after-change': true }))
  assert.equal((await measure()).stoppedAt, null)
  fs.writeFileSync(steps, JSON.stringify({ 'profile-after-change': true, 'profile-before-change': true }))
  fs.utimesSync(steps, new Date(T0), new Date(T0))
  assert.equal((await measure()).stoppedAt, new Date(T0).toISOString())
})

test('a sandbox that refuses ps leaves the rest of the server readable', async t => {
  const health = { bridge: { buildHash: 'd'.repeat(64) }, process: { pid: process.pid, screens: 0 }, ontology: { profileId: PROFILE, ready: true } }
  const server = http.createServer((_, response) => response.end(JSON.stringify(health)))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { execFile } = childProcess
  t.after(() => { childProcess.execFile = execFile; syncBuiltinESMExports(); server.close() })
  childProcess.execFile = (file, ...rest) => { if (file === 'ps') throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }); return execFile(file, ...rest) }
  syncBuiltinESMExports()
  const measured = await measureDevSpace({ env: { HOME: os.tmpdir(), EGDESK_BRIDGE_PORT: String(server.address().port) }, root: os.tmpdir(), profile: PROFILE, deadline: Date.now() + 5000, builds: {} })
  assert.deepEqual([measured.server.state, measured.server.since, measured.server.build, measured.server.ontology.state], ['켜져 있음', null, 'd'.repeat(64), '열려 있음'])
})

test('egdesk-dev-wiki now tells it in words, writes it down unless told not to, and says when there is no app here', async t => {
  const repo = fileURLToPath(new URL('../../..', import.meta.url)), at = space(t), port = await silentPort()
  const now = (args, more = {}) => spawnSync(process.execPath, ['--no-warnings', path.join(repo, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki.mjs'), 'now', ...args],
    { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, TZ: process.env.TZ, EGDESK_BRIDGE_PORT: port, ...at.env, ...more } })
  const looked = now(['--no-record'])
  assert.match(looked.stdout, /^이지데스크 지금 상태 \(.+에 이 맥에서 잼\)\n- EG-Desk 서버가 꺼져 있어 온톨로지도 닫혀 있음\n/)
  assert.deepEqual(fs.readdirSync(path.join(at.dir, 'ontology')), ['profiles'])
  assert.match(now([]).stdout, /앱의 온톨로지에 새 현재로 적었어요\.\n$/)
  const { view, measured, recorded } = JSON.parse(now(['--json']).stdout)
  assert.deepEqual([view.subject, measured, recorded], [DEV_SPACE_SUBJECT, true, false])
  assert.deepEqual([now(['--all']).status, now([], { EGDESK_DATA_DIR: path.join(at.dir, 'nothing') }).stderr], [1, 'egdesk-dev-wiki: 이 컴퓨터에 EG-Desk 앱의 온톨로지가 없어요. 앱을 한 번 켠 뒤 다시 불러 주세요\n'])
})

test('고정판을 켠 뒤에도 위키 플러그인의 판과 요즘 커밋을 저장소에서 잰다', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'egds-pin-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const repo = path.join(dir, 'repo'), git = (...args) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' }).stdout.trim()
  fs.mkdirSync(path.join(repo, '.codex'), { recursive: true })
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'first')
  git('checkout', '-q', '-b', 'int')
  git('commit', '-q', '--allow-empty', '-m', '고정판이 된 커밋')
  // A release is a plain folder named by its commit, and the settings of the main checkout point at the bin beside the releases.
  const id = git('rev-parse', 'HEAD'), base = path.join(dir, 'share/egdesk-dev-wiki'), helper = path.join(base, 'releases', id, 'apps/firefox-ui-demo/helper')
  fs.cpSync(fileURLToPath(new URL('.', import.meta.url)), helper, { recursive: true, filter: file => !path.extname(file) || (file.endsWith('.mjs') && !file.endsWith('.test.mjs')) })
  fs.mkdirSync(path.join(base, 'current'))
  fs.symlinkSync(path.join(base, 'releases', id), path.join(base, 'current/release'))
  fs.writeFileSync(path.join(repo, '.codex/hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `"${base}/bin/egdesk-dev-wiki" hook SessionStart` }] }] } }))
  const pinned = await import(pathToFileURL(path.join(helper, 'egdesk-ontology-dev-space.mjs')).href)
  const { code } = await pinned.measureDevSpace({ env: { HOME: dir, EGDESK_BRIDGE_PORT: '1' }, root: repo, profile: PROFILE, deadline: Date.now() + 5000, builds: {} })
  assert.deepEqual([code.hooks?.id, code.ahead, code.work?.days[0]?.count], [id, 1, 2])
})

test('when a busy machine cannot read the commit in time, the build measured before still tells its day', async t => {
  const at = space(t), late = found({ screen: { version: null } })
  const line = view => describeDevSpace(view, { now: T0, max: 1500 }).split('\n').find(text => text.startsWith('- 화면: '))
  assert.match(line((await at.look(late)).view), /^- 화면: 몇 월 며칠 판인지는 확인 못 함\(aaaaaaaaa\), /, 'nothing measured before')
  assert.match(line((await at.look(found(), 1)).view), /^- 화면: 12\/23 판\(111111111\), /)
  assert.match(line((await at.look(late, 2)).view), /^- 화면: 12\/23 판\(111111111\), /)
  assert.match(line((await at.look(found({ screen: { version: null, build: 'd'.repeat(64) } }), 3)).view), /몇 월 며칠 판인지는 확인 못 함\(ddddddddd\)/, 'another build is not named after the old one')
})

test('readDevSpacePlan and updateDevSpacePlan update the planned future snapshot without touching past or present, and revert cleanly', async t => {
  const at = space(t)
  await at.look(found())
  const beforeGraph = at.graph()
  const beforeNonFuture = beforeGraph.snapshots.filter(item => item.timeSlice !== 'future')
  const beforeBytes = fs.readFileSync(at.dbPath)

  // Read-only plan inspection leaves ontology.sqlite untouched.
  const initialPlan = readDevSpacePlan({ env: at.env })
  assert.ok(initialPlan)
  assert.equal(initialPlan.snapshotId, `${DEV_SPACE_SUBJECT}@future`)
  assert.equal(initialPlan.timeSlice, 'future')
  assert.equal(initialPlan.status, 'planned')
  assert.equal(initialPlan.rootLabel, '시험판 1.0')
  assert.deepEqual(fs.readFileSync(at.dbPath), beforeBytes)

  const nextSpec = {
    label: '목표 상태 스냅샷 (12/31 갱신)',
    rootLabel: 'EG-Desk 실사용 완성 v1.0',
    parts: [
      { refId: 'f.space.ontology', conceptId: 'egdesk.dev.membrain_wiki', relation: 'manages', layer: 'virtual', label: '온톨로지 레이어·코드 링크 실연결' },
      { key: 'decision', conceptId: 'egdesk.dev.decision_engine_v2', relation: 'orchestrates', layer: 'virtual', label: '결정 모델·훅 관측 정합성 검증' },
    ],
  }

  // Dry-run preview computes changes with zero writes.
  const preview = await updateDevSpacePlan({ env: at.env, ...nextSpec, apply: false })
  assert.equal(preview.applied, false)
  assert.equal(preview.unchanged, false)
  assert.equal(preview.plan.rootLabel, nextSpec.rootLabel)
  assert.deepEqual(fs.readFileSync(at.dbPath), beforeBytes)

  // Read-only env refuses apply.
  await assert.rejects(() => updateDevSpacePlan({ env: { ...at.env, EGDESK_DEV_WIKI_READONLY: 'on' }, ...nextSpec, apply: true }), { code: 'ONTOLOGY_READONLY' })

  // Invalid concept or layer is refused before writing.
  await assert.rejects(() => updateDevSpacePlan({
    env: at.env,
    parts: [{ key: 'bad', conceptId: 'no.such.concept', layer: 'virtual', label: '잘못된 개념' }],
    apply: true,
  }), { code: 'INVALID_PLAN_UPDATE' })
  await assert.rejects(() => updateDevSpacePlan({
    env: at.env,
    parts: [{ key: 'bad', conceptId: 'egdesk.dev.membrain_wiki', layer: 'invalid', label: '잘못된 층' }],
    apply: true,
  }), { code: 'INVALID_PLAN_UPDATE' })

  // Apply updates only the future planned snapshot; past and present snapshots remain intact.
  const updated = await updateDevSpacePlan({ env: at.env, ...nextSpec, apply: true })
  assert.equal(updated.applied, true)
  assert.equal(updated.unchanged, false)
  assert.ok(updated.changeId)
  assert.equal(updated.plan.timeSlice, 'future')
  assert.equal(updated.plan.status, 'planned')
  assert.equal(updated.plan.rootLabel, nextSpec.rootLabel)
  assert.deepEqual(updated.plan.parts.map(p => p.label), nextSpec.parts.map(p => p.label))
  assert.ok(updated.plan.saidAt)

  const afterGraph = at.graph()
  assert.deepEqual(afterGraph.snapshots.filter(item => item.timeSlice !== 'future'), beforeNonFuture)
  assert.equal(at.open(store => store.integrity()).ok, true)

  // Idempotent second apply with same spec writes nothing.
  const repeat = await updateDevSpacePlan({ env: at.env, ...nextSpec, apply: true })
  assert.equal(repeat.applied, false)
  assert.equal(repeat.unchanged, true)

  // describeDevSpace surfaces the updated plan cleanly.
  const { view } = await at.look(null, 5, { budgetMs: 0 })
  const described = describeDevSpace(view, { now: T0, max: 2000 })
  assert.match(described, /EG-Desk 실사용 완성 v1\.0/)
  assert.match(described, /온톨로지 레이어·코드 링크 실연결/)

  // Revert restores the exact prior plan and preserves integrity.
  at.open(store => store.revertChange(updated.changeId))
  const revertedPlan = readDevSpacePlan({ env: at.env })
  assert.equal(revertedPlan.rootLabel, '시험판 1.0')
  assert.equal(revertedPlan.parts.length, 1)
  assert.equal(at.open(store => store.integrity()).ok, true)
})
