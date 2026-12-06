import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG): the window's MemBrain log, revert, 'new' mark and discussed places.
const zoneSource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
const block = zoneSource.split('// window-log:begin')[1].split('// window-log:end')[0]
const L = new Function(`${block}\nreturn { ONTOLOGY_WINDOW_LOG_TEXT, windowLogRows, windowLogNewMarks, windowLogDiscussed, windowLogRefusal, windowLogAgo, windowLogPlanTime, windowLogFacts, windowLogScopeGraph, windowLogScopeAgents }`)()
const T = L.ONTOLOGY_WINDOW_LOG_TEXT
const NOW = Date.UTC(2026, 11, 1, 3, 0)
const ago = ms => new Date(NOW - ms).toISOString()
const MIN = 60000, HOUR = 60 * MIN
const nodeRec = (id, label, extra = {}) => ({ id, label, type: 'concept', ...extra })

const graph = () => ({
  schemaVersion: 3, windowLog: true,
  nodes: [nodeRec('company-server', '회사 서버'), nodeRec('rack', '서버 랙'), nodeRec('nas', 'NAS'), nodeRec('snap-future', '회사 서버 · 미래', { snapshotId: 'company-server@future' }),
    nodeRec('board:b1', 'A사', { type: 'place' }), nodeRec('board:b2', 'B사', { type: 'place' }), nodeRec('agent-note', '노트 · 비용담당 전용', { scope: { agentLabel: '비용담당' } })],
  snapshots: [{ snapshotId: 'company-server@future', id: 'snap-future', label: '회사 서버 · 미래', rootRef: 'r1', timeSlice: 'future' }],
  occurrences: [], referenceEdges: [],
  edges: [
    { id: 'company-server:discussed_at:board:b1', source: 'company-server', target: 'board:b1', relation: 'discussed_at', count: 3, lastAt: NOW - 5 * MIN },
    { id: 'company-server:discussed_at:board:b2', source: 'company-server', target: 'board:b2', relation: 'discussed_at', count: 1, lastAt: NOW - 3 * HOUR },
  ],
  membrainLog: [
    { changeId: 'c1', at: ago(50 * HOUR), kind: 'complete', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { roomName: 'A사 서버 방', messageSnippet: '회사 서버 NAS로 옮기는 거 끝났어' }, changes: [] },
    { changeId: 'c2', at: ago(2 * HOUR), kind: 'change', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { roomName: 'A사 서버 방' },
      changes: [{ collection: 'occurrences', key: 'ref1', before: { conceptId: 'rack' }, after: { conceptId: 'nas' } }], added: [{ collection: 'nodes', key: 'nas', record: nodeRec('nas', 'NAS') }] },
    { changeId: 'c3', at: ago(30 * MIN), kind: 'create_plan', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: {}, changes: [],
      added: [{ collection: 'nodes', key: 'nas', record: nodeRec('nas', 'NAS') }, { collection: 'nodes', key: 'snap-future', record: nodeRec('snap-future', '회사 서버 · 미래', { snapshotId: 'company-server@future' }) }, { collection: 'occurrences', key: 'ref9', record: { refId: 'ref9', conceptId: 'x' } }] },
    { changeId: 'c4', at: ago(20 * MIN), kind: 'agent_note', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { scope: 'agent', agentProfileId: 'p' }, changes: [],
      added: [{ collection: 'nodes', key: 'agent-note', record: nodeRec('agent-note', '노트', { scope: { agentLabel: '비용담당' } }) }] },
    { changeId: 'c5', at: ago(10 * MIN), kind: 'place_topics', subjectId: 'board:b1', snapshotId: null, provenance: { source: 'place_topics', confirmedByPerson: false, boardId: 'b1' }, changes: [] },
    { changeId: 'c6', at: ago(1 * MIN), kind: 'place_sync', subjectId: 'place', snapshotId: null, provenance: { source: 'place_sync', confirmedByPerson: false }, changes: [], revertedAt: ago(0) },
  ],
})

test('rows: newest first, kind, target, structure arrow, created, when, source for every record kind', () => {
  const rows = L.windowLogRows(graph(), NOW)
  assert.deepEqual(rows.map(r => r.changeId), ['c6', 'c5', 'c4', 'c3', 'c2', 'c1'])
  const by = Object.fromEntries(rows.map(r => [r.changeId, r]))
  assert.equal(by.c1.kindLabel, '완료'); assert.equal(by.c1.target, '회사 서버 · 미래'); assert.equal(by.c1.source, 'A사 서버 방'); assert.equal(by.c1.when, '2일 전'); assert.equal(by.c1.snippet, '회사 서버 NAS로 옮기는 거 끝났어')
  assert.equal(by.c2.kindLabel, '변경'); assert.equal(by.c2.detail, '서버 랙 → NAS'); assert.equal(by.c2.when, '2시간 전')
  assert.equal(by.c3.kindLabel, '새로 만듦 · 계획'); assert.equal(by.c3.detail, '새로: NAS'); assert.equal(by.c3.source, '출처 기록 없음'); assert.equal(by.c3.when, '30분 전')
  assert.equal(by.c4.kindLabel, 'Agent 기록'); assert.equal(by.c4.source, '비용담당 전용')
  assert.equal(by.c5.kindLabel, '논의 관측'); assert.equal(by.c5.source, '확인 없는 관측'); assert.equal(by.c5.target, 'A사')
  assert.equal(by.c6.kindLabel, '장소 정리'); assert.equal(by.c6.reverted, true); assert.equal(by.c6.when, '1분 전')
  assert.equal(L.windowLogRows({ membrainLog: [{ changeId: 'z', kind: 'future_kind', at: 'bad' }] }, NOW)[0].kindLabel, '기록')
  assert.deepEqual(L.windowLogRows({}, NOW), [])
})

test('newest unreverted user record and newest unreverted observation can each be reverted (place_topics does not hide user revert); without the bridge mark nobody can', () => {
  const rows = L.windowLogRows(graph(), NOW)
  assert.deepEqual(rows.filter(r => r.canRevert).map(r => r.changeId), ['c5', 'c4'])
  assert.equal(L.windowLogRows({ ...graph(), windowLog: undefined }, NOW).some(r => r.canRevert), false)
})

test('refusal reasons are short sentences; unknown reasons use the existing failure sentence', () => {
  assert.equal(L.windowLogRefusal('changed_since'), '이후에 바뀐 내용이 있어 되돌릴 수 없습니다.')
  assert.equal(L.windowLogRefusal('not_latest'), '가장 최근 기록부터 되돌릴 수 있습니다.')
  assert.equal(L.windowLogRefusal('already_reverted'), '이미 되돌렸습니다.')
  assert.equal(L.windowLogRefusal('whatever'), '되돌리지 못했습니다. 다시 시도하세요.')
})

test('new marks: created or structure-changed things within a day, not reverted, not Agent-only or places', () => {
  const marks = L.windowLogNewMarks(graph(), NOW)
  assert.deepEqual([...marks.conceptIds].sort(), ['nas'])
  assert.deepEqual([...marks.refIds], ['ref9'])
  const old = graph(); old.membrainLog[2].at = ago(30 * HOUR); old.membrainLog[1].at = ago(30 * HOUR)
  assert.equal(L.windowLogNewMarks(old, NOW).conceptIds.size, 0)
  const undone = graph(); undone.membrainLog[2].revertedAt = ago(0); undone.membrainLog[1].revertedAt = ago(0)
  assert.equal(L.windowLogNewMarks(undone, NOW).refIds.size, 0)
})

test('discussed places: the discussed_at edges of the concept, most recent first, with count and time', () => {
  const rows = L.windowLogDiscussed(graph(), ['company-server', undefined], NOW)
  assert.deepEqual(rows.map(r => r.text), ['A사 · 3회 · 5분 전', 'B사 · 1회 · 3시간 전'])
  assert.deepEqual(L.windowLogDiscussed(graph(), ['nas'], NOW), [])
})

// ---- the window itself ----
class Element {
  constructor(tag, props = {}, children = []) { this.tag = tag; this.props = props; this.className = props.class || ''; this.style = { setProperty() {}, removeProperty() {}, ...(typeof props.style === 'object' ? props.style : {}) }; this.dataset = {}; this.clientWidth = 800; this.clientHeight = 560
        this.children = []; this.parent = null; this.listeners = {}; this.classList = { add() {}, remove() {}, contains() { return false } }; this.append(...children) }
  append(...children) { for (const child of children) this.appendChild(child) }
  appendChild(child) { if (child instanceof Element) child.parent = this; this.children.push(child); return child }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  getBoundingClientRect() { return { width: 800, height: 560, left: 0, top: 0, right: 800, bottom: 560 } }
  setAttribute() {}
  focus() {}
  addEventListener(name, handler) { this.listeners[name] = handler }
  removeEventListener() {}
  set textContent(value) { this.children = value ? [value] : [] }
  get textContent() { return this.children.map(c => c instanceof Element ? c.textContent : c).join('') }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Element) c.find(pred, out); return out }
}
const profile = 'a'.repeat(64), token = 'b'.repeat(64)
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: n => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? profile : null) } })
const settled = () => new Promise(resolve => setImmediate(resolve))
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))

function windowFixture(t, serve) {
  const oldFetch = globalThis.fetch, oldDocument = globalThis.document
  const requests = []
  globalThis.fetch = async (url, options) => { requests.push({ url, options }); return serve(url, options) }
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const identity = new Element('div'), body = new Element('div'), root = new Element('div'), cleanup = []
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup(fn) { cleanup.push(fn) } }
  const zone = createOntologyZone({ ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el: (tag, props, ...children) => new Element(tag, props, children),
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1, resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: (tag, props = {}, ...children) => new Element(tag, props, children), syncOntologyPresentationState() {} })
  const card = zone.spawnOntologyMapCard()
  t.after(() => { cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDocument })
  return { card, body, requests }
}
const withLog = (extra = {}) => ({ ...JSON.parse(JSON.stringify(seed)), windowLog: true, ...extra })
const serveGraph = (getGraph, onRevert) => (url, options) => {
  if (url.endsWith('egdesk-ontology-binding.json')) return response(200, { version: 1, profileId: profile, token })
  if (url.endsWith('/ontology/graph')) return response(200, getGraph())
  if (url.endsWith('/ontology/log/revert')) return onRevert(JSON.parse(options.body))
  throw new Error(`Unexpected ${url}`)
}
const logOf = () => [
  { changeId: 'k1', at: new Date(Date.now() - 3 * HOUR).toISOString(), kind: 'complete', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { roomName: 'A사 방' }, changes: [] },
  { changeId: 'k2', at: new Date(Date.now() - 5 * MIN).toISOString(), kind: 'place_topics', subjectId: 'board:it', snapshotId: null, provenance: { source: 'place_topics', confirmedByPerson: false }, changes: [] },
]

test('window: flag off (no windowLog mark) draws nothing extra even when the graph has a log', async t => {
  const g = { ...withLog(), windowLog: undefined, membrainLog: logOf() }
  const { card, body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('no') }))
  await settled()
  assert.ok(card._ontologyGraph)
  assert.equal(body.find(e => e.props?.data?.testid === 'ontology-window-log').length, 0)
  assert.doesNotMatch(body.textContent, /MemBrain 기록/)
})

test('window: the log panel toggles open, lists newest first, offers the revert on the newest only; refusal shows the reason; success reloads', async t => {
  let g = { ...withLog(), membrainLog: logOf() }
  let answer = { status: 'refused', reason: 'changed_since' }
  const { card, body, requests } = windowFixture(t, serveGraph(() => g, () => response(200, answer)))
  await settled()
  const byTest = id => body.find(e => e.props?.data?.testid === id)
  assert.equal(byTest('ontology-window-log').length, 1)
  assert.equal(byTest('ontology-log-list').length, 0)
  byTest('ontology-log-toggle')[0].props.onclick({ stopPropagation() {} })
  assert.equal(byTest('ontology-log-list').length, 1)
  const rows = body.find(e => e.props?.role === 'listitem' && e.props?.data?.changeId)
  assert.deepEqual(rows.map(e => e.props.data.changeId), ['k2', 'k1'])
  assert.match(rows[0].textContent, /논의 관측.*확인 없는 관측/)
  assert.equal(byTest('ontology-log-revert').length, 2)
  assert.equal(byTest('ontology-log-revert')[0].parent, rows[0])
  assert.equal(byTest('ontology-log-revert')[1].parent, rows[1])
  byTest('ontology-log-revert')[0].props.onclick({ stopPropagation() {} })
  await settled(); await settled()
  const call = requests.find(r => r.url.endsWith('/ontology/log/revert'))
  assert.equal(call.options.method, 'POST'); assert.deepEqual(JSON.parse(call.options.body), { changeId: 'k2' })
  assert.equal(call.options.headers['X-EGDesk-Ontology-Token'], token)
  assert.match(body.textContent, /이후에 바뀐 내용이 있어 되돌릴 수 없습니다\./)
  // success: the window reloads the graph (the revert marked the entry)
  answer = { status: 'reverted', changeId: 'k2' }
  g = { ...withLog(), membrainLog: logOf().map(e => (e.changeId === 'k2' ? { ...e, revertedAt: new Date().toISOString() } : e)) }
  byTest('ontology-log-revert')[0].props.onclick({ stopPropagation() {} })
  await settled(); await settled(); await settled()
  assert.doesNotMatch(body.textContent, /이후에 바뀐 내용/)
  const after = body.find(e => e.props?.role === 'listitem' && e.props?.data?.changeId)
  assert.match(after[0].textContent, /되돌림/)
  assert.deepEqual(byTest('ontology-log-revert')[0].parent.props.data.changeId, 'k1')
})

test('window: a network failure of the revert shows the existing failure sentence', async t => {
  const g = { ...withLog(), membrainLog: logOf() }
  const { body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('offline') }))
  await settled()
  const find = id => body.find(e => e.props?.data?.testid === id)
  find('ontology-log-toggle')[0].props.onclick({ stopPropagation() {} })
  find('ontology-log-revert')[0].props.onclick({ stopPropagation() {} })
  await settled(); await settled()
  assert.match(body.textContent, /되돌리지 못했습니다\. 다시 시도하세요\./)
})

test('window: a new node gets the 새로 mark on the map; the selected concept lists the Boards it was discussed in', async t => {
  const g = withLog()
  const root = g.occurrences.find(o => o.timeSlice === 'present' && o.refId === g.snapshots.find(s => s.timeSlice === 'present').rootRef)
  assert.ok(root)
  g.nodes.push({ id: 'board:it', label: '전산', type: 'place', layer: 'runtime' })
  g.edges = [...(g.edges || []), { id: `${root.conceptId}:discussed_at:board:it`, source: root.conceptId, target: 'board:it', relation: 'discussed_at', count: 4, lastAt: Date.now() - 2 * MIN }]
  g.membrainLog = [{ changeId: 'n1', at: new Date().toISOString(), kind: 'create_present', subjectId: 'x', snapshotId: 'x@present', provenance: {}, changes: [],
    added: [{ collection: 'occurrences', key: root.refId, record: { refId: root.refId, conceptId: root.conceptId } }] }]
  const { body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('no') }))
  await settled()
  assert.ok(body.find(e => e.props?.class === 'egd-ontology-v2-new' || (e.className || '').includes('egd-ontology-v2-new')).length >= 1)
  assert.match(body.textContent, /새로/)
  const places = body.find(e => e.props?.data?.testid === 'ontology-discussed-places')
  assert.equal(places.length, 1)
  assert.match(places[0].textContent, /논의된 장소.*전산 · 4회 · 2분 전/)
})

test('timers: the module needs no timer of its own and the window code stays in window scope (no .sys.mjs involved)', () => {
  assert.equal(/(^|[^.\w$])(setTimeout|setInterval|requestAnimationFrame)\s*\(/m.test(block), false)
  const sys = readFileSync(new URL('../overlay/resources/EGDeskMembrainOntology.sys.mjs', import.meta.url), 'utf8')
  assert.equal(/EGDESK_ONTOLOGY_WINDOW_LOG|windowLog/.test(sys), false, 'the system-scope module is untouched by this feature')
})

// ---- Round l (L118): plan time, facts, scope view ----
const pt = (expression, start, end, unit = 'year') => ({ plannedTime: { expression, basis: start ? 'sent_at' : 'unknown', unit: start ? unit : null, start, end } })
test('plan time line: dated shapes (year, quarter, month, day, range) with the words in brackets; undated says it as said; none draws nothing', () => {
  assert.equal(L.windowLogPlanTime(pt('내년', '2027-01-01', '2027-12-31')), '계획 시점: 2027년 (내년)')
  assert.equal(L.windowLogPlanTime(pt('3분기', '2027-07-01', '2027-09-30', 'quarter')), '계획 시점: 2027년 3분기 (3분기)')
  assert.equal(L.windowLogPlanTime(pt('다음 달', '2027-01-01', '2027-01-31', 'month')), '계획 시점: 2027년 1월 (다음 달)')
  assert.equal(L.windowLogPlanTime(pt('내일', '2026-12-02', '2026-12-02', 'day')), '계획 시점: 2026-12-02 (내일)')
  assert.equal(L.windowLogPlanTime(pt('12월 첫째 주', '2026-12-01', '2026-12-07', 'week')), '계획 시점: 2026-12-01 ~ 2026-12-07 (12월 첫째 주)')
  assert.equal(L.windowLogPlanTime(pt('이사 끝나면', null, null)), '계획 시점: 이사 끝나면 (날짜 미정)')
  assert.equal(L.windowLogPlanTime(pt(null, '2027-01-01', '2027-12-31')), '계획 시점: 2027년')
  assert.equal(L.windowLogPlanTime(pt(null, null, null)), '')
  assert.equal(L.windowLogPlanTime({}), ''); assert.equal(L.windowLogPlanTime(null), '')
})

const scoped = () => {
  const g = graph()
  g.nodes.push(
    { id: 'fact-a', label: '사실 a', type: 'fact', about: 'company-server', value: '메모리를 64GB로 늘렸다', scope: { agentProfileId: 'p-cost', agentLabel: '비용담당' } },
    { id: 'fact-c', label: '사실 c', type: 'fact', about: 'company-server', value: '맥북 한 대에서 돌린다' },
    { id: 'fact-s', label: '사실 s', type: 'fact', about: 'company-server', value: '서버담당만 아는 것', scope: { agentProfileId: 'p-srv', agentLabel: '서버담당' } },
    { id: 'fact-n', label: '사실 n', type: 'fact', about: 'nas', value: 'NAS 견적 120만 원' })
  g.membrainLog.push(
    { changeId: 'f1', at: ago(15 * MIN), kind: 'fact_note', subjectId: null, snapshotId: null, provenance: {}, changes: [], added: [{ collection: 'nodes', key: 'fact-c', record: { id: 'fact-c' } }] },
    { changeId: 'f2', at: ago(14 * MIN), kind: 'fact_note', subjectId: null, snapshotId: null, provenance: { scope: 'agent', agentProfileId: 'p-cost' }, changes: [], added: [{ collection: 'nodes', key: 'fact-a', record: { id: 'fact-a', scope: { agentProfileId: 'p-cost', agentLabel: '비용담당' } } }] },
    { changeId: 'f3', at: ago(13 * MIN), kind: 'fact_note', subjectId: null, snapshotId: null, provenance: { scope: 'agent', agentProfileId: 'p-srv' }, changes: [], added: [{ collection: 'nodes', key: 'fact-s', record: { id: 'fact-s', scope: { agentProfileId: 'p-srv', agentLabel: '서버담당' } } }] })
  g.nodes.find(n => n.id === 'agent-note').scope = { agentProfileId: 'p-cost', agentLabel: '비용담당' }
  g.membrainLog.find(e => e.changeId === 'c4').provenance.agentProfileId = 'p-cost'; g.membrainLog.find(e => e.changeId === 'c4').added[0].record.scope = { agentProfileId: 'p-cost', agentLabel: '비용담당' }
  return g
}
test('facts of a concept: the person\'s words, when, common or Agent-only; other concepts\' facts do not appear; kind 사실', () => {
  const rows = L.windowLogFacts(scoped(), 'company-server', NOW)
  assert.deepEqual(rows.map(r => r.id), ['fact-s', 'fact-a', 'fact-c'])
  assert.equal(rows[2].text, '맥북 한 대에서 돌린다 · 15분 전 · 공통')
  assert.equal(rows[1].text, '메모리를 64GB로 늘렸다 · 14분 전 · 비용담당 전용')
  assert.equal(L.windowLogFacts(scoped(), 'nas', NOW).length, 1)
  assert.deepEqual(L.windowLogFacts(scoped(), 'rack', NOW), []); assert.deepEqual(L.windowLogFacts({}, 'x', NOW), []); assert.deepEqual(L.windowLogFacts(scoped(), undefined, NOW), [])
  assert.equal(L.windowLogRows(scoped(), NOW).find(r => r.changeId === 'f1').kindLabel, '사실')
  assert.equal(L.windowLogRows(scoped(), NOW).find(r => r.changeId === 'f2').source, '비용담당 전용')
  const long = scoped(); long.nodes.find(n => n.id === 'fact-c').value = '가'.repeat(300)
  const clipped = L.windowLogFacts(long, 'company-server', NOW).find(r => r.id === 'fact-c')
  assert.equal(clipped.value.length, 300); assert.ok(clipped.text.length < 150)
})
test('scope view: all is the same graph object; common drops Agent-only nodes, edges and log rows; an Agent keeps common plus its own only', () => {
  const g = scoped()
  assert.equal(L.windowLogScopeGraph(g, 'all'), g); assert.equal(L.windowLogScopeGraph(g, undefined), g)
  assert.deepEqual(L.windowLogScopeAgents(g), [{ key: 'p-cost', label: '비용담당' }, { key: 'p-srv', label: '서버담당' }])
  const ids = view => L.windowLogScopeGraph(g, view).nodes.map(n => n.id)
  assert.equal(ids('common').some(id => ['fact-a', 'fact-s', 'agent-note'].includes(id)), false); assert.ok(ids('common').includes('fact-c'))
  assert.ok(ids('agent:p-cost').includes('fact-a') && ids('agent:p-cost').includes('agent-note') && ids('agent:p-cost').includes('fact-c')); assert.equal(ids('agent:p-cost').includes('fact-s'), false)
  const logIds = view => L.windowLogScopeGraph(g, view).membrainLog.map(e => e.changeId)
  assert.deepEqual(logIds('common'), ['c1', 'c2', 'c3', 'c5', 'c6', 'f1'])
  assert.deepEqual(logIds('agent:p-cost'), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'f1', 'f2'])
  assert.equal(L.windowLogFacts(L.windowLogScopeGraph(g, 'agent:p-srv'), 'company-server', NOW).map(r => r.id).join(), 'fact-s,fact-c')
  assert.equal(g.nodes.length, scoped().nodes.length, 'the input graph is not changed')
})

const planSnapshotGraph = () => {
  const g = withLog(); const future = g.snapshots.find(s => s.timeSlice === 'future')
  future.plannedTime = { expression: '내년', basis: 'sent_at', unit: 'year', start: '2027-01-01', end: '2027-12-31' }
  return { g, future }
}
const pick = (card, occurrence) => { card._ontologyState.selectedRefId = occurrence.refId; card._ontologyState.selectedId = occurrence.refId; card._ontologyState.activePane = occurrence.timeSlice; card._ontologyRender() }
test('window: selecting a plan snapshot shows the plan time line; a present snapshot does not; flag off shows none', async t => {
  const { g, future } = planSnapshotGraph()
  const { card, body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('no') }))
  await settled()
  const find = id => body.find(e => e.props?.data?.testid === id)
  const presentRoot = g.occurrences.find(o => o.refId === g.snapshots.find(x => x.timeSlice === 'present').rootRef)
  pick(card, presentRoot)
  assert.equal(find('ontology-plan-time').length, 0)
  pick(card, g.occurrences.find(o => o.refId === future.rootRef))
  assert.equal(find('ontology-plan-time').length, 1)
  assert.equal(find('ontology-plan-time')[0].textContent, '계획 시점: 2027년 (내년)')
  g.windowLog = undefined; card._ontologyGraph = { ...g }; card._ontologyRender()
  assert.equal(find('ontology-plan-time').length, 0); assert.equal(find('ontology-facts').length, 0); assert.equal(find('ontology-scope-view').length, 0)
})
test('window: the selected concept lists its facts; the scope view switches all / common / Agent without changing the default', async t => {
  const g = withLog(); const sc = scoped()
  const root = g.occurrences.find(o => o.refId === g.snapshots.find(x => x.timeSlice === 'present').rootRef)
  const concept = root.conceptId
  const addFact = (id, value, scope) => g.nodes.push({ id, label: id, type: 'fact', about: concept, value, ...(scope ? { scope } : {}) })
  addFact('fact-c', '맥북 한 대에서 돌린다'); addFact('fact-a', '메모리를 64GB로 늘렸다', { agentProfileId: 'p-cost', agentLabel: '비용담당' }); addFact('fact-s', '서버담당만 아는 것', { agentProfileId: 'p-srv', agentLabel: '서버담당' })
  g.membrainLog = [{ changeId: 'f1', at: new Date(Date.now() - 15 * MIN).toISOString(), kind: 'fact_note', subjectId: null, snapshotId: null, provenance: {}, changes: [], added: [{ collection: 'nodes', key: 'fact-c', record: {} }] },
    { changeId: 'f2', at: new Date(Date.now() - 14 * MIN).toISOString(), kind: 'fact_note', subjectId: null, snapshotId: null, provenance: { scope: 'agent', agentProfileId: 'p-cost' }, changes: [], added: [{ collection: 'nodes', key: 'fact-a', record: { scope: { agentProfileId: 'p-cost', agentLabel: '비용담당' } } }] }]
  assert.ok(sc)
  const { card, body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('no') }))
  await settled()
  pick(card, root)
  const find = id => body.find(e => e.props?.data?.testid === id)
  const facts = () => find('ontology-facts')[0]?.find(e => e.props?.role === 'listitem').map(e => e.textContent) ?? []
  assert.equal(find('ontology-scope-view')[0].find(e => e.tag === 'button').map(e => e.textContent).join('|'), '모두|공통만|비용담당|서버담당')
  assert.equal(find('ontology-scope-view')[0].find(e => e.props?.['aria-pressed'] === 'true').map(e => e.props.data.scope).join(), 'all')
  assert.equal(facts().length, 3, 'default view: everything, as before')
  const click = value => { find('ontology-scope-view')[0].find(e => e.props?.data?.scope === value)[0].props.onclick({ stopPropagation() {} }) }
  click('common')
  assert.deepEqual(facts(), ['맥북 한 대에서 돌린다 · 15분 전 · 공통'])
  assert.equal(body.find(e => e.props?.data?.testid === 'ontology-agent-records').length, 0)
  click('agent:p-cost')
  assert.deepEqual(facts(), ['메모리를 64GB로 늘렸다 · 14분 전 · 비용담당 전용', '맥북 한 대에서 돌린다 · 15분 전 · 공통'])
  assert.equal(find('ontology-scope-view')[0].find(e => e.props?.['aria-pressed'] === 'true').map(e => e.props.data.scope).join(), 'agent:p-cost')
  click('all')
  assert.equal(facts().length, 3)
})
test('window: without any Agent-only record there is no scope selector and no empty panel', async t => {
  const g = withLog()
  const { body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('no') }))
  await settled()
  assert.equal(body.find(e => e.props?.data?.testid === 'ontology-scope-view').length, 0)
  assert.equal(body.find(e => e.props?.data?.testid === 'ontology-window-log').length, 0)
})

// ---- L132: window polish ----
const topic = (id, minAgo, extra = {}) => ({ changeId: id, at: ago(minAgo * MIN), kind: 'place_topics', subjectId: 'board:b1', snapshotId: null, provenance: { source: 'place_topics', confirmedByPerson: false, boardId: 'b1' }, changes: [], ...extra })

test('L132 rows: consecutive observations fold into one line (count, place, newest time); MemBrain changes stay in the list; revert goes to the newest of the run', () => {
  const g = graph()
  g.membrainLog = [g.membrainLog[0], g.membrainLog[1], ...Array.from({ length: 12 }, (_, i) => topic(`t${i}`, 12 - i))]
  const rows = L.windowLogRows(g, NOW)
  assert.deepEqual(rows.map(r => r.changeId), ['t11', 'c2', 'c1'])
  assert.equal(rows[0].count, 12); assert.equal(rows[0].kindLabel, '논의 관측'); assert.equal(rows[0].target, '12건 · A사'); assert.equal(rows[0].when, '1분 전')
  assert.deepEqual(rows.filter(r => r.canRevert).map(r => r.changeId), ['t11', 'c2'])
  // an observation between two changes breaks the run; a single one stays an ordinary row
  const g2 = graph(); g2.membrainLog = [topic('a', 30), topic('b', 20), g.membrainLog[1], topic('c', 5)]
  const rows2 = L.windowLogRows(g2, NOW)
  assert.deepEqual(rows2.map(r => [r.changeId, r.count, r.target]), [['c', 1, 'A사'], ['c2', 1, '회사 서버 · 미래'], ['b', 2, '2건 · A사']])
  // another place or a reverted one is not folded in
  const g3 = graph(); g3.membrainLog = [topic('a', 30), topic('b', 20, { subjectId: 'board:b2' }), topic('c', 10, { revertedAt: ago(1) }), topic('d', 5)]
  assert.deepEqual(L.windowLogRows(g3, NOW).map(r => [r.changeId, r.count]), [['d', 1], ['c', 1], ['b', 1], ['a', 1]])
  // without the bridge mark nothing folds
  assert.equal(L.windowLogRows({ ...g2, windowLog: undefined }, NOW).length, 4)
})

test('L132 rows: eight lines after folding; an old MemBrain change is no longer pushed out by observations', () => {
  const g = graph()
  g.membrainLog = [{ ...g.membrainLog[0] }, ...Array.from({ length: 20 }, (_, i) => topic(`t${i}`, 25 - i))]
  assert.ok(L.windowLogRows(g, NOW).some(r => r.changeId === 'c1'))
})

test('L132 source order: room name, then the piece of the message, then "no source" only when both are missing', () => {
  const entry = provenance => ({ changeId: 'x', at: ago(MIN), kind: 'complete', subjectId: 'company-server', provenance, changes: [] })
  const src = provenance => L.windowLogRows({ ...graph(), membrainLog: [entry(provenance)] }, NOW)[0].source
  assert.equal(src({ roomName: 'Claude', messageSnippet: '서버 옮겼어' }), 'Claude')
  assert.equal(src({ messageSnippet: '서버 옮겼어' }), '서버 옮겼어')
  assert.equal(src({ roomName: '', messageSnippet: '' }), '출처 기록 없음')
  assert.equal(src({}), '출처 기록 없음')
})

test('L132 discussed places: the concept and its snapshot document edges to one Board become one line (counts add, latest time)', () => {
  const g = graph()
  g.edges = [
    { source: 'company-server', target: 'board:b1', relation: 'discussed_at', count: 5, lastAt: NOW - 13 * MIN },
    { source: 'snap-future', target: 'board:b1', relation: 'discussed_at', count: 4, lastAt: NOW - 4 * MIN },
    { source: 'snap-future', target: 'board:b2', relation: 'discussed_at', count: 1, lastAt: NOW - 3 * HOUR },
  ]
  const rows = L.windowLogDiscussed(g, ['company-server', 'snap-future'], NOW)
  assert.deepEqual(rows.map(r => r.text), ['A사 · 9회 · 4분 전', 'B사 · 1회 · 3시간 전'])
})

test('L132 window: the panel has its own box above the guide hint (no overlap) and uses the existing panel look in CSS', async t => {
  const g = { ...withLog(), membrainLog: logOf() }
  const { body } = windowFixture(t, serveGraph(() => g, () => { throw new Error('no') }))
  await settled()
  const [panel] = body.find(e => e.props?.data?.testid === 'ontology-window-log')
  assert.equal(panel.className, 'egd-ontology-window-log')
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const rule = name => css.match(new RegExp(`\\n\\${name} \\{([^}]*)\\}`))[1]
  const px = (text, prop) => Number(new RegExp(`${prop}: (\\d+)px`).exec(text)[1])
  const hint = rule('.egd-ontology-stage-hint'), panelCss = rule('.egd-ontology-window-log')
  const hintTop = px(hint, 'bottom') + 22 // the hint is one 10px line with 6px padding and a border
  assert.ok(parseInt(panel.style.bottom, 10) >= hintTop + 8, `panel bottom ${panel.style.bottom} clears the hint top ${hintTop}`)
  assert.ok(parseInt(panel.style.right, 10) >= px(hint, 'right') - 18 && panel.style.position === 'absolute')
  assert.match(panelCss, /background: rgba\(255, 255, 255, 0\.94\)/); assert.match(panelCss, /border: 1px solid/); assert.match(panelCss, /box-shadow/)
  // the minimap and zoom label are on the left: no overlap with a panel limited to 46% of the stage
  assert.ok(parseFloat(panel.style.maxWidth) <= 46)
})

test('L132 wiring: the bridge names a title-less room by its engine; flag-off panel code unchanged', async () => {
  const { windowLogRoomName } = await import('../helper/egdesk-ontology-window-log.mjs')
  assert.equal(windowLogRoomName({ title: 'A사 방', engineId: 'claude' }), 'A사 방')
  assert.equal(windowLogRoomName({ title: '', engineId: 'claude' }), 'Claude')
  assert.equal(windowLogRoomName({ title: null, engineId: 'codex' }), 'Codex')
  assert.equal(windowLogRoomName({ title: '  ', engineId: 'x' }), '')
  assert.match(readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8'), /windowLogRunRoomName\(\{ run, titleOf: id => chat\.store\?\.getConversation\?\.\(id\)\?\.title,\s+boardTitleOf: room => /)
  assert.match(readFileSync(new URL('../helper/egdesk-ontology-window-log.mjs', import.meta.url), 'utf8'), /windowLogRoomName\(\{ title: roomTitle \|\| boardTitle \|\| safeTitle\(id\), engineId: run\?\.engine\?\.id \}\)/) // L135: the same call, now inside the helper; Main 03:43: the bound Board's name comes before the member thread's own title
})

// Round l (Main, real window 03:20): a MemBrain-created past state (L117, kind create_past) had no kind name in the log and showed the generic '기록'.
test('window log: a created past state is named like the other creations', () => {
  const src = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
  assert.match(src, /create_present: '새로 만듦 · 현재', create_plan: '새로 만듦 · 계획', create_past: '새로 만듦 · 과거'/)
})

// Round l (Main, real window 03:42): the Agent-only record list sat over the zoom label and named the Agent twice per row.
test('agent records: placed above the minimap with a panel, the Agent named once per row', () => {
  const src = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
  assert.match(src, /position: 'absolute', left: '18px', bottom: '172px'/)
  assert.match(src, /label\.endsWith\(` · \$\{tag\}`\) \? label\.slice\(0, -\(` · \$\{tag\}`\)\.length\) : label/)
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(css, /\.egd-ontology-agent-records \{[^}]*background: rgba\(255, 255, 255, 0\.94\)/)
})

test('P15 window log: stale linked source and forbid rows never show the forbidden text', () => {
  const secret = 'sensitive-snippet', g = graph()
  g.membrainLog.push({ changeId: 'old', kind: 'fact_note', added: [{ key: 'secret-id', collection: 'nodes', record: { type: 'fact', value: secret } }], provenance: { messageSnippet: secret } },
    { changeId: 'removed', kind: 'forbid', targetId: 'secret-id', prohibited: true, provenance: { messageSnippet: secret } })
  const rows = L.windowLogRows(g, NOW)
  assert.ok(!JSON.stringify(rows).includes(secret))
  assert.ok(rows.some(r => r.changeId === 'c1' && r.snippet))
})

test('O-14 undo slot: old reversible user row keeps its button after a forbid', () => {
  const g = graph(); g.membrainLog.push({ changeId: 'f', kind: 'forbid', targetId: 'removed', prohibited: true })
  const rows = L.windowLogRows(g, NOW)
  assert.equal(rows.find(r => r.changeId === 'f').canRevert, false)
  assert.equal(rows.find(r => r.changeId === 'c4').canRevert, true)
  assert.equal(rows.find(r => r.changeId === 'c5').canRevert, true)
})
