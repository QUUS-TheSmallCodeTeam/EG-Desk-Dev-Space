// Round y O-12: live-audit defect fixes for P1-01 (SELF_SKIP place_topics pollution),
// P1-05 (place_topics hiding user fact revert), and P1-07 (Board topic chip click open/focus).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'
import { handleDeskHttp } from '../helper/egdesk-desk-http.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'
import { filterPlaceTopics, isPlaceTopicSelfConceptId, isPlaceTopicSelfNode, placeTopicPicks } from '../helper/egdesk-place-topics.mjs'
import { recordPlaceTopicsGraph, syncPlaceGraph } from '../helper/egdesk-place-topics-graph.mjs'
import { windowLogRevert } from '../helper/egdesk-ontology-window-log.mjs'
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs'
import * as PlaceTopicsUi from '../overlay/resources/EGDeskPlaceTopics.sys.mjs'
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

const BASE_COMMIT = 'c43afdb357550a5d86f83e184fb45fb4587d4f88'
const CANDIDATE_COMMIT = '0000000000000000000000000000000000000000'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')

const RAW_GRAPH = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')
const SEED_GRAPH = JSON.parse(RAW_GRAPH)
const T0 = Date.UTC(2026, 11, 6, 6, 40)
const BOARD_BODY = title => ({ version: 1, savedAt: T0, agenda: { id: 'logistics', title, memberCardIds: [], contextBindings: [] }, cards: [], shapes: [] })

const AUDIT_MIXED_SELECTED = [
  { id: 'ontology:time.present', title: 'Present Representative', timeSlice: 'present' },
  { id: 'ontology:time.future', title: 'Future Representative', timeSlice: 'planned' },
  { id: 'ontology:time.past', title: 'Past Representative', timeSlice: 'past' },
  { id: 'ontology:output.structured', title: 'Structured Output', timeSlice: 'unknown' },
  { id: 'ontology:entity.chat_memory', title: 'Chat Memory', timeSlice: 'unknown' },
  { id: 'ontology:egdesk.agenda', title: 'Board', timeSlice: 'unknown' },
  { id: 'ontology:egdesk.card', title: 'Card', timeSlice: 'unknown' },
  { id: 'ontology:egdesk.desk', title: 'Desk', timeSlice: 'unknown' },
  { id: 'ontology:server', title: '회사 서버', timeSlice: 'present' },
  { id: 'ontology:ram', title: 'RAM', timeSlice: 'present' },
  { id: 'ontology:server-rack', title: '서버랙', timeSlice: 'present' },
  { id: 'ontology-snapshot:company-server@present', title: '회사 서버 · 현재', timeSlice: 'present' },
]

function makeFixture(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-y-o12-desk-')
  const ontoDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-y-o12-onto-')))
  const onto = openOntologyStore({ dbPath: path.join(ontoDir, 'ontology.sqlite') })
  onto.importGraph(JSON.parse(RAW_GRAPH))
  const desk = openDeskStore({ dataDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
  desk.saveBoard('logistics', { body: BOARD_BODY('물류 Board'), expectedRevision: null })
  t.after(() => {
    try { onto.close() } catch {}
    try { desk.close() } catch {}
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(ontoDir, { recursive: true, force: true })
  })
  return { onto, desk }
}

function fakeReq(method, url, body = undefined, extraHeaders = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:39218', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extraHeaders }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

class DomEl {
  constructor(tag, props = {}, children = []) {
    this.tag = tag
    this.props = props || {}
    this.className = props?.class || ''
    this.style = { setProperty() {}, removeProperty() {}, ...(typeof props?.style === 'object' ? props.style : {}) }
    this.dataset = { ...(props?.data || {}) }
    this.attributes = {}
    this.clientWidth = 960
    this.clientHeight = 640
    this.scrollTop = 0
    this.scrollLeft = 0
    this.children = []
    this.parent = null
    this.isConnected = true
    this.listeners = {}
    this._classes = new Set(String(this.className).split(/\s+/).filter(Boolean))
    this.classList = {
      add: (...names) => { for (const n of names) this._classes.add(n); this.className = [...this._classes].join(' ') },
      remove: (...names) => { for (const n of names) this._classes.delete(n); this.className = [...this._classes].join(' ') },
      contains: (n) => this._classes.has(n),
    }
    this.append(...children)
  }
  append(...children) { for (const c of children) this.appendChild(c) }
  appendChild(child) { if (child instanceof DomEl) child.parent = this; if (child != null) this.children.push(child); return child }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight } }
  setAttribute(k, v) { this.attributes[k] = String(v) }
  removeAttribute(k) { delete this.attributes[k] }
  getAttribute(k) { return this.attributes[k] ?? null }
  focus() {}
  scrollIntoView() {}
  addEventListener(name, handler) { this.listeners[name] = handler }
  removeEventListener() {}
  closest(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null
    let cur = this
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur
      cur = cur.parent
    }
    return null
  }
  querySelectorAll(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null
    return this.find(n => (cls ? n.classList.contains(cls) : false))
  }
  contains(node) {
    let cur = node
    while (cur) { if (cur === this) return true; cur = cur.parent }
    return false
  }
  set textContent(v) { this.children = v ? [String(v)] : [] }
  get textContent() { return this.children.map(c => (c instanceof DomEl ? c.textContent : String(c))).join('') }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof DomEl) c.find(pred, out); return out }
}

const settled = () => new Promise(resolve => setImmediate(resolve))
const PROFILE = 'a'.repeat(64)
const TOKEN = 'b'.repeat(64)
const okJson = (body) => ({
  ok: true, status: 200, json: async () => body,
  headers: { get: (h) => (h.toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
})

function safeGit(args) {
  try {
    const out = execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return { ok: true, guarded: false, out }
  } catch (error) {
    if (error?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by test guard' }
    return { ok: false, guarded: false, reason: error?.message || String(error) }
  }
}

function gitShow(rev, relFromApp) {
  assert.match(rev, /^[0-9a-f]{7,40}$/)
  return safeGit(['show', `${rev}:apps/firefox-ui-demo/${relFromApp}`])
}

function materializeCommit(rev, destDir, entryFiles) {
  const loaded = new Set()
  const copy = rel => {
    const norm = path.posix.normalize(rel)
    if (loaded.has(norm)) return
    loaded.add(norm)
    const res = gitShow(rev, norm)
    assert.ok(res.ok, `git show ${rev}:${norm} failed: ${res.reason}`)
    const outPath = path.join(destDir, norm)
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, res.out)
    if (norm.endsWith('.mjs')) {
      for (const m of res.out.matchAll(/^\s*(?:import|export)\b[^'\n]*\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/gm)) {
        copy(path.posix.join(path.posix.dirname(norm), m[1]))
      }
    }
  }
  for (const file of entryFiles) copy(file)
}

function extractOpenOntologyConcept(surfaceSrc) {
  const start = surfaceSrc.indexOf('  function openOntologyCardSnapshot()')
  const from = start >= 0 ? start : surfaceSrc.indexOf('  function openOntologyConcept(')
  assert.ok(from >= 0, 'openOntologyConcept not found')
  const end = surfaceSrc.indexOf('  function openOntologyRecord(', from)
  assert.ok(end > from, 'openOntologyRecord marker not found')
  return surfaceSrc.slice(from, end)
}

// ============================================================================
// 1. P1-01: SELF_SKIP=on blocks system self-description concepts from place_topics & Board chips
// ============================================================================
test('P1-01: SELF_SKIP=on blocks system meta concepts from place_topics, ontology graph, and Board chips while keeping real user topics', async t => {
  const { onto, desk } = makeFixture(t)
  // Add a real user subject (테스트 프린터) as in the O-1 audit
  const created = onto.applyFactNote({
    newConcept: { label: '테스트 프린터', body: '사용자의 테스트 프린터 모델은 블루젯-900이다.' },
    label: '모델',
    text: '내 테스트 프린터 모델은 블루젯-900이야.',
    provenance: { confirmationId: 'conf-printer-1', source: 'membrain-fact', turn: { conversationId: 'conv-1', runId: 'run-4a', answerId: 'ans-4a' } },
  })
  const printerNode = onto.readGraph().nodes.find(n => n.label === '테스트 프린터')
  assert.ok(printerNode?.id)

  const selected = [
    ...AUDIT_MIXED_SELECTED,
    { id: `ontology:${printerNode.id}`, title: '테스트 프린터', timeSlice: 'present' },
  ]

  // Record via CodexChatRuntime.prototype.recordPlaceTopics with SELF_SKIP=on
  const run = { status: 'completed', runId: 'run-p1-01' }
  const rt = {
    placeTopicPending: new Map([[run, { boardId: 'logistics', selected }]]),
    placeTopicsOn: () => true,
    now: () => T0 + 100,
    decisionContext: {
      ontologySelfSkip: () => true,
      placeSource: () => desk,
      placeTopicsGraph: { enabled: () => true, ontology: () => onto },
    },
  }
  CodexChatRuntime.prototype.recordPlaceTopics.call(rt, run)

  // Desk store place_topics must have ZERO system self-description concepts
  const stored = desk.placeTopics('logistics')
  const storedIds = stored.map(x => x.id)
  for (const noise of ['ontology:time.present', 'ontology:time.future', 'ontology:time.past', 'ontology:output.structured', 'ontology:entity.chat_memory', 'ontology:egdesk.agenda', 'ontology:egdesk.card', 'ontology:egdesk.desk']) {
    assert.equal(storedIds.includes(noise), false, `Desk place_topics must exclude ${noise}`)
  }
  for (const real of ['ontology:server', 'ontology:ram', 'ontology:server-rack', 'ontology-snapshot:company-server@present', `ontology:${printerNode.id}`]) {
    assert.ok(storedIds.includes(real), `Desk place_topics must keep real user topic ${real}`)
  }

  // Ontology graph discussed_at edges & place_topics log must also have ZERO system concepts
  const graph = onto.readGraph()
  const discussedSources = graph.edges.filter(e => e.relation === 'discussed_at').map(e => e.source)
  for (const noise of ['time.present', 'time.future', 'time.past', 'output.structured', 'entity.chat_memory', 'egdesk.agenda']) {
    assert.equal(discussedSources.includes(noise), false, `Graph discussed_at must exclude ${noise}`)
  }
  assert.ok(discussedSources.includes('server'))
  assert.ok(discussedSources.includes('ram'))
  assert.ok(discussedSources.includes(printerNode.id))

  // Even if legacy polluted system rows already exist in Desk store, GET /v1/boards/:id/place-topics with SELF_SKIP=on hides them
  desk.recordPlaceTopics('logistics', placeTopicPicks(AUDIT_MIXED_SELECTED), { turnId: 'legacy-turn', at: T0 + 200 })
  const sentOn = []
  await handleDeskHttp(fakeReq('GET', '/v1/boards/logistics/place-topics'), new URL('http://127.0.0.1:39218/v1/boards/logistics/place-topics'), {
    store: desk, placeTopics: () => true, ontologySelfSkip: () => true, send: (status, data) => sentOn.push({ status, data }),
  })
  assert.equal(sentOn[0].status, 200)
  const chipsOn = PlaceTopicsUi.topicChips(sentOn[0].data.topics)
  assert.ok(chipsOn.length > 0)
  for (const chip of chipsOn) {
    assert.equal(isPlaceTopicSelfConceptId(chip.conceptId), false, `Board chip must not expose system concept: ${chip.conceptId}`)
  }
  assert.ok(chipsOn.some(c => c.title === '회사 서버' || c.title === 'RAM' || c.title === '서버랙' || c.title === '테스트 프린터'))

  // syncPlaceGraph with selfSkip=true does not sync polluted legacy Desk rows into the ontology graph
  syncPlaceGraph({ ontology: onto, desk, selfSkip: true })
  const syncedSources = onto.readGraph().edges.filter(e => e.relation === 'discussed_at').map(e => e.source)
  assert.equal(syncedSources.includes('time.present'), false)
  assert.equal(syncedSources.includes('output.structured'), false)
  assert.equal(syncedSources.includes('entity.chat_memory'), false)

  // Node classification checks against seed graph.json
  for (const id of ['time.present', 'time.future', 'time.past', 'output.structured', 'entity.chat_memory', 'egdesk.agenda', 'egdesk.card']) {
    const node = SEED_GRAPH.nodes.find(n => n.id === id)
    assert.equal(isPlaceTopicSelfNode(node), true, `${id} should be classified as self-description`)
  }
  for (const id of ['server', 'ram', 'server-rack', 'macbook', 'windows-os', 'macos', 'snapshot.company_server.present']) {
    const node = SEED_GRAPH.nodes.find(n => n.id === id)
    assert.equal(isPlaceTopicSelfNode(node), false, `${id} should remain a real user topic`)
  }
  assert.ok(created.changeId)
})

// ============================================================================
// 2. P1-05: Background place_topics log does NOT hide/block user fact revert
// ============================================================================
test('P1-05: background place_topics logs stacked above a user MemBrain fact keep revert available in Map V2, window log, and HTTP revert', async t => {
  const { onto } = makeFixture(t)
  // Step 1: User records a MemBrain fact (64GB RAM)
  const factRes = onto.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: '사무실 서버 메모리를 64GB로 늘렸어.',
    provenance: { confirmationId: 'conf-ram-64', source: 'membrain-fact', roomName: 'Codex 236', turn: { conversationId: 'conv-236', runId: 'run-1', answerId: 'ans-1' } },
  })
  const factChangeId = factRes.changeId
  assert.ok(factChangeId)

  // Step 2: Next turns append background place_topics observations on top of the log stack
  const obs1 = onto.applyPlaceObservations({ boardId: 'logistics', boardTitle: '물류 Board', topics: [{ conceptId: 'server' }], turnId: 'run-2', at: T0 + 1000 })
  const obs2 = onto.applyPlaceObservations({ boardId: 'logistics', boardTitle: '물류 Board', topics: [{ conceptId: 'ram' }], turnId: 'run-3', at: T0 + 2000 })
  assert.ok(obs1.changeId && obs2.changeId)

  // Map V2 world model (디버그 -> 변경 로그) must still mark the user fact canRevert === true
  const graphWithLog = { ...onto.readGraph(), windowLog: true, mapV2: true }
  const vm = MapV2.buildOntologyWorldModel(graphWithLog)
  const factLogRow = vm.logs.find(l => l.changeId === factChangeId)
  const obs2LogRow = vm.logs.find(l => l.changeId === obs2.changeId)
  const obs1LogRow = vm.logs.find(l => l.changeId === obs1.changeId)
  assert.equal(factLogRow?.canRevert, true, 'User fact must stay revertible under Map V2 even after place_topics logs')
  assert.equal(obs2LogRow?.canRevert, true, 'Newest place_topics observation stays revertible')
  assert.equal(obs1LogRow?.canRevert, false, 'Older place_topics observation behind obs2 stays non-revertible')

  // Map V2 UI renders the revert button on the user fact row
  const oldFetch = globalThis.fetch
  const oldDoc = globalThis.document
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN })
    return okJson(graphWithLog)
  }
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const root = new DomEl('div', { class: 'egd-ontology-card' })
  const identity = new DomEl('div')
  const body = new DomEl('div')
  root.appendChild(body)
  const cleanups = []
  t.after(() => { cleanups.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc })
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el: (tag, props, ...children) => new DomEl(tag, props, children),
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: (tag, props, ...children) => new DomEl(tag, props, children),
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, humanMapOn: () => false, designOn: () => true },
  })
  const card = zone.spawnOntologyMapCard()
  await settled()
  // Open 변경 로그 section in Map V2
  const logToggle = body.find(e => e.dataset?.testid === 'ontology-map-v2-logs-toggle')[0]
  assert.ok(logToggle)
  logToggle.props.onclick({ stopPropagation() {} })
  const revertBtns = body.find(e => e.dataset?.testid === 'ontology-map-v2-log-revert')
  assert.ok(revertBtns.some(btn => btn.dataset.changeId === factChangeId), 'UI must render revert button on user fact row')

  // Server-side windowLogRevert + HTTP POST /ontology/log/revert succeeds for the user fact
  const sent = []
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/log/revert', { changeId: factChangeId }, { 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN }),
    new URL('http://127.0.0.1:39218/ontology/log/revert'),
    { binding: { profileId: PROFILE, token: TOKEN }, store: onto, windowLog: () => true, send: (status, data) => sent.push({ status, data }) },
  )
  assert.equal(sent[0].status, 200)
  assert.equal(sent[0].data.status, 'reverted')
  assert.equal(onto.readGraph().nodes.some(n => n.type === 'fact' && n.value === '사무실 서버 메모리를 64GB로 늘렸어.'), false)
  // Background place_topics edges remain untouched when only the user fact is reverted
  assert.equal(onto.readGraph().edges.some(e => e.relation === 'discussed_at' && e.source === 'ram'), true)
  // And the background observation itself can still be reverted afterwards
  assert.equal(windowLogRevert({ store: onto, changeId: obs2.changeId }).status, 'reverted')
  assert.ok(card)
})

// ============================================================================
// 3. P1-07: Board topic chip click opens/reveals ontology window & focuses target topic
// ============================================================================
test('P1-07: clicking a Board topic chip reveals an off-screen open ontology card and focuses the clicked topic across Human Map, Map V2, and reload', async t => {
  // Part A: openOntologyConcept reveals an already-open off-screen ontology card
  const surfaceSrc = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const openFnSrc = extractOpenOntologyConcept(surfaceSrc)
  const existingCard = { id: 'egd-ontology-card-1', _ontologyState: {}, _renders: 0, _ontologyRender() { this._renders += 1 } }
  const reveals = []
  const spawned = []
  const runOpen = new Function('document', 'spawnOntologyMapCard', 'revealOpenCanvasCard', 'progressiveDisclosureOnSignal', `${openFnSrc}\nreturn openOntologyConcept;`)(
    { querySelectorAll: sel => (sel === '.egd-ontology-card' ? [existingCard] : []) },
    opts => { spawned.push(opts); return existingCard },
    (card, opts) => { reveals.push({ card, opts }) },
    () => {},
  )
  const returned = runOpen('server', '')
  assert.equal(returned, existingCard)
  assert.equal(reveals.length, 1, 'already-open ontology card must be brought into view via revealOpenCanvasCard')
  assert.equal(reveals[0].card, existingCard)
  assert.equal(reveals[0].opts.kind, 'ontology')
  assert.equal(existingCard._ontologyState.pendingConceptId, 'server')
  assert.equal(existingCard._renders, 1)

  // Part B: Human Map & Map V2 focus resolution for root concept handle, snapshot doc node, part, and newly created subject
  const { onto } = makeFixture(t)
  onto.applyFactNote({
    newConcept: { label: '테스트 프린터', body: '블루젯-900' },
    label: '모델',
    text: '내 테스트 프린터 모델은 블루젯-900이야.',
    provenance: { confirmationId: 'conf-p107-1', source: 'membrain-fact', turn: { conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1' } },
  })
  const fullGraph = { ...onto.readGraph(), mapV2: true, windowLog: true }
  const printerId = fullGraph.nodes.find(n => n.label === '테스트 프린터').id

  // Starting on 테스트 프린터, clicking Board topic chip for server / snapshot.company_server.present / ram switches back to company-server
  const byRootConcept = MapV2.buildOntologyHumanModel(fullGraph, { subjectId: printerId, pendingConceptId: 'server' })
  assert.equal(byRootConcept.focusedTopic.id, 'company-server')

  const bySnapDoc = MapV2.buildOntologyHumanModel(fullGraph, { subjectId: printerId, pendingConceptId: 'snapshot.company_server.present' })
  assert.equal(bySnapDoc.focusedTopic.id, 'company-server')
  assert.equal(bySnapDoc.selectedKey, 'snapshot:company-server@present')

  const byPart = MapV2.buildOntologyHumanModel(fullGraph, { subjectId: printerId, pendingConceptId: 'ram' })
  assert.equal(byPart.focusedTopic.id, 'company-server')
  assert.ok(byPart.selectedKey && byPart.selectedKey.includes('ram'))

  // Starting on company-server, clicking Board topic chip for 테스트 프린터 switches to 테스트 프린터
  const byNewSubject = MapV2.buildOntologyHumanModel(fullGraph, { subjectId: 'company-server', pendingConceptId: printerId })
  assert.equal(byNewSubject.focusedTopic.id, printerId)

  // Part C: Async reload race on already-open ontology card preserves pendingConceptId until fresh graph arrives
  const staleGraph = { ...JSON.parse(RAW_GRAPH), mapV2: true, windowLog: true }
  let resolveReload = null
  let fetchCount = 0
  const oldFetch = globalThis.fetch
  const oldDoc = globalThis.document
  globalThis.fetch = (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return Promise.resolve(okJson({ version: 1, profileId: PROFILE, token: TOKEN }))
    fetchCount += 1
    if (fetchCount === 1) return Promise.resolve(okJson(staleGraph))
    return new Promise(resolve => { resolveReload = () => resolve(okJson(fullGraph)) })
  }
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const root = new DomEl('div', { class: 'egd-ontology-card' })
  const identity = new DomEl('div')
  const body = new DomEl('div')
  root.appendChild(body)
  const cleanups = []
  let openCardRef = null
  t.after(() => { cleanups.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc })
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el: (tag, props, ...children) => new DomEl(tag, props, children),
    focusCanvasCard() {},
    focusOpenSourceCard: () => openCardRef,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: (tag, props, ...children) => new DomEl(tag, props, children),
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, humanMapOn: () => true, designOn: () => true },
  })
  openCardRef = zone.spawnOntologyMapCard()
  await settled()
  assert.equal(body.find(e => e.dataset?.testid === 'ontology-human-map')[0]?.dataset.subjectId, 'company-server')

  // Simulate chip click for newly created printer while card is already open (triggers async reload)
  const reopened = zone.spawnOntologyMapCard({ selectedConceptId: printerId })
  assert.equal(reopened, openCardRef)
  reopened._ontologyState.pendingConceptId = printerId
  reopened._ontologyState.pendingSnapshotId = null
  reopened._ontologyRender()
  // Stale graph did not have printerId yet; pendingConceptId must survive until reload resolves
  assert.equal(reopened._ontologyState.pendingConceptId, printerId)
  await settled()
  assert.ok(typeof resolveReload === 'function')
  resolveReload()
  await settled(); await settled()
  assert.equal(body.find(e => e.dataset?.testid === 'ontology-human-map')[0]?.dataset.subjectId, printerId)

  // Part D: Map V2 debug mode (humanMapOn: false) also focuses clicked Board topic chip
  const root2 = new DomEl('div', { class: 'egd-ontology-card' })
  const body2 = new DomEl('div')
  root2.appendChild(body2)
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN })
    return okJson(fullGraph)
  }
  const zoneV2 = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 2,
    el: (tag, props, ...children) => new DomEl(tag, props, children),
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root: root2, slots: { identity: new DomEl('div'), content: body2 }, onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: (tag, props, ...children) => new DomEl(tag, props, children),
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, humanMapOn: () => false, designOn: () => true },
  })
  const cardV2 = zoneV2.spawnOntologyMapCard()
  await settled()
  cardV2._ontologyState.pendingConceptId = printerId
  cardV2._ontologyRender()
  assert.equal(cardV2._ontologyState._mapV2.subjectId, printerId)
})

// ============================================================================
// 4. Fixed-commit git show proof: BASE_COMMIT c43afdb3 fails all 3 reproductions ->
//    CANDIDATE_COMMIT passes all 3 + flags-off byte/behavior identity
// ============================================================================
test('y-O-12 git-show proof: BASE_COMMIT c43afdb3 fails P1-01/P1-05/P1-07 while CANDIDATE_COMMIT passes, and flags-off output is byte-identical', async t => {
  const probe = gitShow(BASE_COMMIT, 'helper/egdesk-place-topics.mjs')
  if (probe.guarded) { t.skip(probe.reason); return }
  assert.ok(probe.ok, `BASE_COMMIT ${BASE_COMMIT} not available: ${probe.reason}`)

  if (/^0+$/.test(CANDIDATE_COMMIT)) { t.skip('CANDIDATE_COMMIT not pinned yet'); return }
  const candProbe = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-place-topics.mjs')
  assert.ok(candProbe.ok, `CANDIDATE_COMMIT ${CANDIDATE_COMMIT} not available: ${candProbe.reason}`)

  const work = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-y-o12-proof-')))
  t.after(() => { rmSync(work, { recursive: true, force: true }) })

  const baseDir = path.join(work, 'base')
  const candDir = path.join(work, 'cand')
  const files = [
    'helper/egdesk-place-topics.mjs',
    'helper/egdesk-place-topics-graph.mjs',
    'helper/egdesk-desk-http.mjs',
    'helper/egdesk-desk-store.mjs',
    'helper/egdesk-ontology-store.mjs',
    'helper/egdesk-ontology-window-log.mjs',
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/EGDeskPlaceTopics.sys.mjs',
  ]
  materializeCommit(BASE_COMMIT, baseDir, files)
  materializeCommit(CANDIDATE_COMMIT, candDir, files)

  const loadSet = async (dir, tag) => ({
    pt: await import(`${pathToFileURL(path.join(dir, 'helper/egdesk-place-topics.mjs')).href}?v=${tag}`),
    ptg: await import(`${pathToFileURL(path.join(dir, 'helper/egdesk-place-topics-graph.mjs')).href}?v=${tag}`),
    deskHttp: await import(`${pathToFileURL(path.join(dir, 'helper/egdesk-desk-http.mjs')).href}?v=${tag}`),
    deskStore: await import(`${pathToFileURL(path.join(dir, 'helper/egdesk-desk-store.mjs')).href}?v=${tag}`),
    ontoStore: await import(`${pathToFileURL(path.join(dir, 'helper/egdesk-ontology-store.mjs')).href}?v=${tag}`),
    winLog: await import(`${pathToFileURL(path.join(dir, 'helper/egdesk-ontology-window-log.mjs')).href}?v=${tag}`),
    mapV2: await import(`${pathToFileURL(path.join(dir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')).href}?v=${tag}`),
  })

  const baseMods = await loadSet(baseDir, BASE_COMMIT)
  const candMods = await loadSet(candDir, CANDIDATE_COMMIT)

  // --- A. P1-01 Fail on BASE_COMMIT -> Pass on CANDIDATE_COMMIT ---
  const basePicksSelfSkip = baseMods.pt.placeTopicPicks(AUDIT_MIXED_SELECTED, { selfSkip: true, graph: SEED_GRAPH })
  assert.ok(basePicksSelfSkip.some(p => p.id === 'ontology:time.present'), 'BASE_COMMIT fails P1-01: system concepts leak into place_topics')
  const candPicksSelfSkip = candMods.pt.placeTopicPicks(AUDIT_MIXED_SELECTED, { selfSkip: true, graph: SEED_GRAPH })
  assert.equal(candPicksSelfSkip.some(p => p.id === 'ontology:time.present' || p.id === 'ontology:output.structured' || p.id === 'ontology:entity.chat_memory'), false, 'CANDIDATE_COMMIT passes P1-01')

  // --- B. P1-05 Fail on BASE_COMMIT -> Pass on CANDIDATE_COMMIT ---
  const runP105 = (mods, sub) => {
    const dir = path.join(work, sub)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const store = mods.ontoStore.openOntologyStore({ dbPath: path.join(dir, 'onto.sqlite') })
    try {
      store.importGraph(JSON.parse(RAW_GRAPH))
      const fact = store.applyFactNote({
        aboutConceptId: 'ram', label: 'RAM 용량', text: '64GB RAM',
        provenance: { confirmationId: 'c-ram', source: 'membrain-fact', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } },
      })
      store.applyPlaceObservations({ boardId: 'logistics', boardTitle: '물류 Board', topics: [{ conceptId: 'server' }], turnId: 'r2', at: T0 + 500 })
      const vm = mods.mapV2.buildOntologyWorldModel({ ...store.readGraph(), windowLog: true, mapV2: true })
      const canRevertFact = vm.logs.find(l => l.changeId === fact.changeId)?.canRevert === true
      const revertRes = mods.winLog.windowLogRevert({ store, changeId: fact.changeId })
      return { canRevertFact, revertRes }
    } finally { store.close() }
  }
  const baseP105 = runP105(baseMods, 'p105-base')
  assert.equal(baseP105.canRevertFact, false, 'BASE_COMMIT fails P1-05: user fact loses canRevert under place_topics')
  assert.equal(baseP105.revertRes.status, 'refused')
  assert.equal(baseP105.revertRes.reason, 'not_latest')

  const candP105 = runP105(candMods, 'p105-cand')
  assert.equal(candP105.canRevertFact, true, 'CANDIDATE_COMMIT passes P1-05: user fact keeps canRevert')
  assert.equal(candP105.revertRes.status, 'reverted')

  // --- C. P1-07 Fail on BASE_COMMIT -> Pass on CANDIDATE_COMMIT ---
  const baseSurface = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
  const candSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
  assert.ok(baseSurface.ok && candSurface.ok)
  assert.equal(extractOpenOntologyConcept(baseSurface.out).includes('revealOpenCanvasCard'), false, 'BASE_COMMIT fails P1-07: openOntologyConcept never reveals an already-open card')
  assert.equal(extractOpenOntologyConcept(candSurface.out).includes('revealOpenCanvasCard'), true, 'CANDIDATE_COMMIT passes P1-07: openOntologyConcept reveals an already-open card')

  const p107Graph = JSON.parse(RAW_GRAPH)
  p107Graph.nodes.push({ id: 'printer-1', label: '테스트 프린터', type: 'world_subject', layer: 'runtime' })
  const baseFocus = baseMods.mapV2.buildOntologyHumanModel(p107Graph, { subjectId: 'printer-1', pendingConceptId: 'snapshot.company_server.present' })
  assert.equal(baseFocus.focusedTopic.id, 'printer-1', 'BASE_COMMIT fails P1-07: snapshot document concept chip leaves subject unchanged')
  const candFocus = candMods.mapV2.buildOntologyHumanModel(p107Graph, { subjectId: 'printer-1', pendingConceptId: 'snapshot.company_server.present' })
  assert.equal(candFocus.focusedTopic.id, 'company-server', 'CANDIDATE_COMMIT passes P1-07: snapshot document concept chip focuses company-server')
  assert.equal(candFocus.selectedKey, 'snapshot:company-server@present')

  // --- D. Flags-OFF Byte/Behavior Identity (BASE_COMMIT vs CANDIDATE_COMMIT) ---
  // D1: placeTopicPicks without selfSkip
  assert.deepEqual(
    JSON.stringify(candMods.pt.placeTopicPicks(AUDIT_MIXED_SELECTED)),
    JSON.stringify(baseMods.pt.placeTopicPicks(AUDIT_MIXED_SELECTED)),
    'flags-off placeTopicPicks must be byte-identical to BASE_COMMIT',
  )

  // D2: Desk HTTP route with placeTopics=off (404) and with placeTopics=on, ontologySelfSkip=off
  const runDeskHttpOff = async (mods, sub, ptFlag) => {
    const dataDir = path.join(work, sub)
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    chmodSync(dataDir, 0o700)
    const desk = mods.deskStore.openDeskStore({ dataDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
    try {
      desk.saveBoard('logistics', { body: BOARD_BODY('물류 Board'), expectedRevision: null })
      desk.recordPlaceTopics('logistics', mods.pt.placeTopicPicks(AUDIT_MIXED_SELECTED), { turnId: 't1', at: T0 })
      const sent = []
      await mods.deskHttp.handleDeskHttp(
        fakeReq('GET', '/v1/boards/logistics/place-topics'),
        new URL('http://127.0.0.1:39218/v1/boards/logistics/place-topics'),
        { store: desk, placeTopics: () => ptFlag, send: (status, data) => sent.push({ status, data }) },
      )
      return JSON.stringify(sent)
    } finally { desk.close() }
  }
  assert.equal(await runDeskHttpOff(candMods, 'desk-off-cand', false), await runDeskHttpOff(baseMods, 'desk-off-base', false), 'placeTopics=off route is byte-identical')
  assert.equal(await runDeskHttpOff(candMods, 'desk-selfoff-cand', true), await runDeskHttpOff(baseMods, 'desk-selfoff-base', true), 'ontologySelfSkip=off route is byte-identical')

  // D3: Map V2 & Human Map models with windowLog=off and no pending focus
  const offGraph = JSON.parse(RAW_GRAPH)
  offGraph.membrainLog = [
    { changeId: 'chg-u1', at: '2026-12-06T06:00:00.000Z', kind: 'fact_note', subjectId: 'company-server', snapshotId: null, provenance: {}, changes: [] },
    { changeId: 'chg-p1', at: '2026-12-06T06:01:00.000Z', kind: 'place_topics', subjectId: 'board:logistics', snapshotId: null, provenance: { source: 'place_topics', confirmedByPerson: false }, changes: [] },
  ]
  assert.equal(
    JSON.stringify(candMods.mapV2.buildOntologyWorldModel(offGraph)),
    JSON.stringify(baseMods.mapV2.buildOntologyWorldModel(offGraph)),
    'windowLog=off buildOntologyWorldModel must be byte-identical to BASE_COMMIT',
  )
  assert.equal(
    JSON.stringify(candMods.mapV2.buildOntologyHumanModel(offGraph, { nowMs: T0 })),
    JSON.stringify(baseMods.mapV2.buildOntologyHumanModel(offGraph, { nowMs: T0 })),
    'plain buildOntologyHumanModel must be byte-identical to BASE_COMMIT',
  )

  // D4: eg-desk-surface.uc.js outside openOntologyConcept is byte-identical to BASE_COMMIT
  const stripOpenBlock = src => src.replace(extractOpenOntologyConcept(src), '/* OPEN_ONTOLOGY_CONCEPT */')
  assert.equal(stripOpenBlock(candSurface.out), stripOpenBlock(baseSurface.out), 'eg-desk-surface.uc.js outside openOntologyConcept must be byte-identical to BASE_COMMIT')

  // D5: syncPlaceGraph with SELF_SKIP off produces byte-identical graph
  const runSyncOff = (mods, sub) => {
    const dir = path.join(work, sub)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const deskDir = path.join(dir, 'desk')
    mkdirSync(deskDir, { recursive: true, mode: 0o700 })
    chmodSync(deskDir, 0o700)
    const onto = mods.ontoStore.openOntologyStore({ dbPath: path.join(dir, 'onto.sqlite') })
    const desk = mods.deskStore.openDeskStore({ dataDir: deskDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
    try {
      onto.importGraph(JSON.parse(RAW_GRAPH))
      desk.saveBoard('logistics', { body: BOARD_BODY('물류 Board'), expectedRevision: null })
      desk.recordPlaceTopics('logistics', mods.pt.placeTopicPicks(AUDIT_MIXED_SELECTED), { turnId: 't1', at: T0 })
      const prevEnv = process.env.EGDESK_ONTOLOGY_SELF_SKIP
      delete process.env.EGDESK_ONTOLOGY_SELF_SKIP
      try { mods.ptg.syncPlaceGraph({ ontology: onto, desk }) } finally {
        if (prevEnv !== undefined) process.env.EGDESK_ONTOLOGY_SELF_SKIP = prevEnv
      }
      const g = onto.readGraph()
      delete g.membrainLog
      return JSON.stringify(g)
    } finally { onto.close(); desk.close() }
  }
  assert.equal(runSyncOff(candMods, 'sync-off-cand'), runSyncOff(baseMods, 'sync-off-base'), 'SELF_SKIP=off syncPlaceGraph must be byte-identical to BASE_COMMIT')
})
