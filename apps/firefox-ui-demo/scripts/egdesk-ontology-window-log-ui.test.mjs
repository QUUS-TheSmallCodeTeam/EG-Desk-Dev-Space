import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG): the window's MemBrain log, revert, 'new' mark and discussed places.
const zoneSource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
const block = zoneSource.split('// window-log:begin')[1].split('// window-log:end')[0]
const L = new Function(`${block}\nreturn { ONTOLOGY_WINDOW_LOG_TEXT, windowLogRows, windowLogNewMarks, windowLogDiscussed, windowLogRefusal, windowLogAgo }`)()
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

test('only the newest change that is not reverted can be reverted from the list (an observation too); without the bridge mark nobody can', () => {
  const rows = L.windowLogRows(graph(), NOW)
  assert.deepEqual(rows.filter(r => r.canRevert).map(r => r.changeId), ['c5'])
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
  assert.equal(byTest('ontology-log-revert').length, 1)
  assert.equal(byTest('ontology-log-revert')[0].parent, rows[0])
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
