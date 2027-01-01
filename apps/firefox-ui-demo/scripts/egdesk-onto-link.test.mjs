import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { createMembrainOntology } from '../helper/egdesk-membrain-ontology.mjs'
import { recordTarget } from '../helper/egdesk-membrain-auto.mjs'
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs'
import { RECORD_LINK_TEXT, createMembrainController, linkReceipt, placeReceipts, receiptLines, recordLink, recordOpenRequest, recordSource } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Lane ONTOLINK (flag EGDESK_MEMBRAIN_AUTO): the receipt line opens what it recorded in the ontology window; the window links back to the answer that recorded it.
// Fake client, fake writer, fake fetch, fake elements; made-up sentences. No new stored field: everything is read from the change-log row.
const here = name => new URL(name, import.meta.url)
const seedGraph = JSON.parse(readFileSync(here('../overlay/resources/ontology/graph.json'), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
function conceptsOnly() {
  const g = clone(seedGraph); const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id)); const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const RECORD = 'OO 서버는 지금 3번 랙에 있다'
const CANCEL = 'OO 기록 취소해줘'
const turnN = (n, conversationId = 'c1') => ({ conversationId, runId: `r${n}`, answerId: `a${n}` })
const client = { decide: async request => {
  const answers = Object.create(null)
  for (const q of request.questions) {
    if (q.name === 'membrain_correction') answers[q.name] = choice(request.input.includes(CANCEL) ? 'cancel' : 'keep')
    else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(request.input.startsWith(`Message:\n${RECORD}`) ? 'fact' : 'other')
    else if (q.name === 'membrain_fact_target') answers[q.name] = choice(q.choices.map(c => c.value).find(v => v !== '목록에 없음'))
    else if (q.name === 'statement') answers.statement = choice('neither')
    else answers[q.name] = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
  }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
function fixture(t, { auto = true } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-link-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, ...(auto ? { auto: () => true } : {}), store: () => store, client, writeText: async () => `${RECORD}.` })
  return { store, m }
}
const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
async function httpGet(store, m, url) {
  const sent = []
  const req = { method: 'GET', url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token } }
  await handleOntologyHttp(req, new URL(`http://127.0.0.1:39218${url}`), { binding, store, membrain: m, send: (status, data) => sent.push({ status, data }) })
  return sent.at(-1)
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }

// ---- bridge ----
test('bridge: recordTarget reads the target from what each kind of row already stores', () => {
  assert.deepEqual(recordTarget({ kind: 'fact_note', subjectId: 's', added: [{ collection: 'nodes', key: 'f1', record: { type: 'fact', about: 'chi-motors' } }] }), { conceptId: 'chi-motors' })
  assert.deepEqual(recordTarget({ kind: 'change', subjectId: 'company-server', snapshotId: 'company-server@future' }), { conceptId: 'company-server', snapshotId: 'company-server@future' })
  assert.deepEqual(recordTarget({ kind: 'create_plan', subjectId: 'x', added: [{ collection: 'snapshots', key: 'k', record: { snapshotId: 'x@future' } }] }), { conceptId: 'x', snapshotId: 'x@future' })
  assert.deepEqual(recordTarget({ kind: 'agent_note', added: [{ collection: 'nodes', key: 'note-1', record: { label: 'n' } }] }), { conceptId: 'note-1' })
  assert.equal(recordTarget({ kind: 'fact_note', added: [] }), null)
  assert.equal(recordTarget(null), null)
  assert.equal(recordTarget({ kind: 'change', snapshotId: 'x'.repeat(201) }), null)
})

test('bridge: the receipt of an automatic record names its target; a reverted one keeps it with state reverted; the store format is untouched', async t => {
  const { m, store } = fixture(t)
  const version = () => store.status?.().userVersion
  const before = version()
  const p = await m.propose({ message: RECORD, turn: turnN(1) }); await waitJob(m, p.jobId)
  const [row] = (await m.receipts({ conversationId: 'c1' })).receipts
  const logRow = store.changeLog().find(item => item.changeId === row.changeId)
  const about = logRow.added.find(item => item.collection === 'nodes' && item.record.type === 'fact').record.about
  assert.equal(row.state, 'recorded'); assert.deepEqual(row.target, { conceptId: about })
  assert.ok(store.readGraph().nodes.some(node => node.id === about), 'the target is a thing of the graph')
  assert.deepEqual(Object.keys(logRow.provenance.turn).sort(), ['answerId', 'conversationId', 'runId'], 'the row stores the turn it always stored; nothing new')
  assert.equal('target' in logRow, false)
  const viaHttp = await httpGet(store, m, '/ontology/transitions/receipts?conversationId=c1')
  assert.deepEqual(viaHttp.data.receipts[0].target, { conceptId: about })
  const undo = await m.propose({ message: CANCEL, turn: turnN(2) })
  assert.equal(undo.status, 'reverted')
  const [after] = (await m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(after.state, 'reverted'); assert.deepEqual(after.target, { conceptId: about }); assert.equal(after.answerId, 'a1')
  assert.equal(version(), before)
})

test('bridge: AUTO on marks the graph for the window (recordLinks); AUTO off sends the graph as it was and has no receipts', async t => {
  const on = fixture(t), off = fixture(t, { auto: false })
  const graphOn = (await httpGet(on.store, on.m, '/ontology/graph')).data, graphOff = (await httpGet(off.store, off.m, '/ontology/graph')).data
  assert.equal(graphOn.recordLinks, true)
  assert.equal('recordLinks' in graphOff, false)
  assert.deepEqual(graphOff, await off.store.readGraph(), 'off: the body is the stored graph, nothing added')
  const { recordLinks, ...rest } = graphOn
  assert.deepEqual(rest, await on.store.readGraph())
  assert.equal(await off.m.receipts({ conversationId: 'c1' }), null)
  assert.equal((await httpGet(off.store, off.m, '/ontology/transitions/receipts?conversationId=c1')).status, 404)
  assert.equal((await httpGet(off.store, null, '/ontology/graph')).data.recordLinks, undefined, 'no MemBrain at all: no mark')
})

// ---- the receipt line ----
// a small element: what placeReceipts builds through el(), with the few DOM calls linkReceipt uses
function fakeEl(tag, props = {}, ...children) {
  const node = { tag, props, attrs: {}, listeners: {}, classes: new Set(String(props.class || '').split(' ').filter(Boolean)), style: {}, dataset: { ...(props.data || {}) }, children: children.filter(c => c != null), parentNode: null,
    setAttribute(name, value) { node.attrs[name] = value }, addEventListener(name, handler) { node.listeners[name] = handler } }
  node.classList = { add: name => node.classes.add(name) }
  return node
}
const stackOf = () => { const stack = { children: [], insertBefore(node, ref) { node.parentNode = stack; const i = ref ? stack.children.indexOf(ref) : -1; if (i < 0) stack.children.push(node); else stack.children.splice(i, 0, node); return node }, get firstChild() { return stack.children[0] || null } }; return stack }
const TEXT = '온톨로지에 기록했어요: Chi Motors · 사실'
const shape = block => JSON.stringify(block.children.map(line => [line.tag, line.props, [...line.classes], line.attrs, Object.keys(line.listeners), line.children.map(c => [c.tag, c.props, [...c.classes], c.attrs, c.style, c.dataset, Object.keys(c.listeners), c.children])]))

// MERGE5: with lane ONTOLABEL the stored line may carry its whole recorded text; the line keeps it as its tooltip and the link shows it above its own hint.
test('receipt: a line with a detail (ONTOLABEL) keeps the detail on the line and in the link tooltip', () => {
  const stored = { state: 'recorded', text: TEXT, changeId: 'ch1', detail: 'Chi Motors: 납기 3주', target: { conceptId: 'chi-motors' } }
  const block = placeReceipts(stackOf(), receiptLines({ membrain: stored }), { el: fakeEl, answerId: 'a1' })
  const link = linkReceipt(block, stored, () => {})
  assert.equal(block.children[0].props.title, 'Chi Motors: 납기 3주'); assert.equal(link.attrs.title, 'Chi Motors: 납기 3주\n' + RECORD_LINK_TEXT.openHint)
})

test('receipt: a stored line with a target is a quiet link (not a button); pressing it asks to open that target with the answer it sits under', () => {
  const stored = { state: 'recorded', text: TEXT, changeId: 'ch1', target: { conceptId: 'chi-motors' } }
  const lines = receiptLines({ membrain: stored, talk: { text: 'T' } })
  assert.deepEqual(lines, [{ testid: 'chat-membrain-receipt', text: TEXT, state: 'recorded' }, { testid: 'chat-settings-talk-receipt', text: 'T', state: 'stored' }], 'the lines are what they were')
  const block = placeReceipts(stackOf(), lines, { el: fakeEl, answerId: 'a1' })
  const asked = []
  const link = linkReceipt(block, stored, found => asked.push(recordOpenRequest(found, { conversationId: 'c1', answerId: 'a1' })))
  const line = block.children[0]
  assert.equal(link, line.children[0]); assert.equal(line.props.role, 'status'); assert.equal(line.dataset.testid, 'chat-membrain-receipt')
  assert.equal(link.tag, 'span', 'text, not a button'); assert.deepEqual(link.attrs, { role: 'link', tabindex: '0', title: RECORD_LINK_TEXT.openHint })
  assert.deepEqual([...link.classes], ['egd-codex-receipt-link']); assert.deepEqual(link.children, [TEXT]); assert.equal(link.style.cursor, 'pointer')
  assert.deepEqual(link.dataset, { testid: 'chat-membrain-receipt-link', changeId: 'ch1', conceptId: 'chi-motors', snapshotId: '', state: 'recorded' })
  link.listeners.click({ stopPropagation() {}, preventDefault() {} })
  link.listeners.keydown({ key: 'Enter', stopPropagation() {}, preventDefault() {} }); link.listeners.keydown({ key: 'a' })
  const want = { changeId: 'ch1', conceptId: 'chi-motors', snapshotId: '', reverted: false, conversationId: 'c1', answerId: 'a1' }
  assert.deepEqual(asked, [want, want], 'a click and Enter each ask once; another key asks nothing')
  const talk = block.children[1].children[0]
  assert.deepEqual([talk.attrs, Object.keys(talk.listeners), [...talk.classes]], [{}, [], []], 'the other line is untouched')
})

test('receipt: a reverted record opens as a reverted record', () => {
  const stored = { state: 'reverted', text: '기록을 되돌렸어요: Chi Motors · 사실', changeId: 'ch1', target: { conceptId: 'chi-motors', snapshotId: 'chi-motors@present' } }
  const block = placeReceipts(stackOf(), receiptLines({ membrain: stored }), { el: fakeEl, answerId: 'a1' })
  let asked = null
  const link = linkReceipt(block, stored, found => { asked = recordOpenRequest(found, { conversationId: 'c1', answerId: 'a1' }) })
  assert.equal(link.dataset.state, 'reverted')
  link.listeners.click()
  assert.deepEqual(asked, { changeId: 'ch1', conceptId: 'chi-motors', snapshotId: 'chi-motors@present', reverted: true, conversationId: 'c1', answerId: 'a1' })
})

test('receipt: no target, a live line or no handler leave the block exactly as it was placed', () => {
  const make = (membrain, extra = {}) => placeReceipts(stackOf(), receiptLines({ membrain, ...extra }), { el: fakeEl, answerId: 'a1' })
  const bare = { state: 'recorded', text: TEXT, changeId: 'ch1' }
  const was = shape(make(bare))
  let block = make(bare); assert.equal(linkReceipt(block, bare, () => { throw new Error('never') }), null); assert.equal(shape(block), was, 'no target named by the bridge: a plain line')
  const targeted = { ...bare, target: { conceptId: 'x' } }
  block = make(targeted); assert.equal(linkReceipt(block, targeted, null), null); assert.equal(shape(block), was, 'no handler: a plain line')
  // a live line (the record is not read back from the bridge yet) is never linked
  block = placeReceipts(stackOf(), receiptLines({ liveMembrain: { status: 'receipt', text: TEXT } }), { el: fakeEl, answerId: 'a1' })
  const live = shape(block); assert.equal(linkReceipt(block, { state: 'recorded', text: TEXT, target: { conceptId: 'x' } }, () => {}), null); assert.equal(shape(block), live)
  assert.equal(linkReceipt(null, targeted, () => {}), null)
  assert.equal(recordLink({ target: { conceptId: 7 } }), null); assert.equal(recordLink({ target: {} }), null); assert.equal(recordLink(null), null)
  assert.equal(recordOpenRequest({}, { conversationId: 'c', answerId: 'a' }), null)
})

test('receipt: the controller keeps the target the bridge named, and nothing more when it named none', async () => {
  const marker = { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const rows = [{ changeId: 'ch1', answerId: 'a1', runId: 'r1', state: 'recorded', text: TEXT, target: { conceptId: 'chi-motors', extra: 'dropped' } }, { changeId: 'ch2', answerId: 'a2', runId: 'r2', state: 'reverted', text: 'R' }]
  const c = createMembrainController({ fetch: async url => ({ ok: true, status: 200, json: async () => (String(url).endsWith('.json') ? marker : { status: 'ok', receipts: rows }) }) })
  await c.loadReceipts('c1')
  assert.deepEqual(c.receiptFor('c1', 'a1'), { state: 'recorded', text: TEXT, changeId: 'ch1', target: { conceptId: 'chi-motors' } })
  assert.deepEqual(c.receiptFor('c1', 'a2'), { state: 'reverted', text: 'R', changeId: 'ch2' })
})

test('source: the turn a change record stored gives the conversation and the answer; a record without one gives nothing', () => {
  assert.deepEqual(recordSource({ provenance: { turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } } }), { conversationId: 'c1', answerId: 'a1' })
  assert.equal(recordSource({ provenance: { turn: { conversationId: 'c1' } } }), null)
  assert.equal(recordSource({ provenance: {} }), null); assert.equal(recordSource(null), null)
})

// ---- the ontology window ----
class Element {
  constructor(tag, props = {}, children = []) { this.tag = tag; this.props = props; this.className = props.class || ''; this.style = { setProperty() {}, removeProperty() {}, ...(typeof props.style === 'object' ? props.style : {}) }; this.dataset = { ...(props.data || {}) }; this.clientWidth = 800; this.clientHeight = 560
    this.children = []; this.parent = null; this.listeners = {}; this.marks = new Set()
    this.classList = { add: name => this.marks.add(name), remove: name => this.marks.delete(name), contains: name => this.marks.has(name) || String(this.className).split(' ').includes(name) }; this.append(...children) }
  append(...children) { for (const child of children) if (child != null) this.appendChild(child) }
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
  querySelectorAll(selector) { const name = selector.replace(/^\./, ''); return this.find(e => e !== this && e.classList.contains(name)) }
}
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: n => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? binding.profileId : null) } })
const settled = () => new Promise(resolve => setImmediate(resolve))
function windowFixture(t, graph, recordLinks) {
  const oldFetch = globalThis.fetch, oldDocument = globalThis.document
  globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json') ? response(200, { version: 1, ...binding }) : response(200, graph))
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const identity = new Element('div'), body = new Element('div'), root = new Element('div'), cleanup = []
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup(fn) { cleanup.push(fn) } }
  const svg = (tag, props = {}, ...children) => { const node = new Element(tag, props, children); if (props.onclick) node.listeners.click = props.onclick; return node }
  const el = (tag, props = {}, ...children) => { const node = new Element(tag, props || {}, children); for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on') && typeof v === 'function') node.listeners[k.slice(2)] = v; return node }
  const zone = createOntologyZone({ ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1, resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: svg, syncOntologyPresentationState() {}, ...(recordLinks ? { ontologyRecordLinks: recordLinks } : {}) })
  const card = zone.spawnOntologyMapCard()
  const fakeDocument = globalThis.document
  // several windows in one test: each cleans up with its own fake document in place
  t.after(() => { globalThis.document = fakeDocument; cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDocument })
  return { card, body }
}
const byTest = (body, id) => body.find(e => e.props?.data?.testid === id)
const linksOf = opened => ({ text: () => RECORD_LINK_TEXT, flashMs: () => 1600, sourceOf: recordSource, openSource: source => { opened.push(source); return true } })
const someConcept = () => seedGraph.occurrences.find(o => o.timeSlice === 'present' && o.parentRef)?.conceptId || seedGraph.occurrences[0].conceptId
const focusOn = (card, request) => { card._ontologyState.pendingConceptId = request.conceptId || null; card._ontologyState.pendingSnapshotId = request.snapshotId || null
  // as the surface's openOntologyRecord sets it: not enumerable, so the window's saved state never holds it
  Object.defineProperty(card._ontologyState, 'recordFocus', { enumerable: false, writable: true, configurable: true,
    value: { changeId: request.changeId || '', reverted: request.reverted === true, conversationId: request.conversationId || '', answerId: request.answerId || '', flashMs: 1600, flashUntil: 0, refId: null } }); card._ontologyRender() }

test('window: a record opened from its receipt selects the item, marks it for a moment and links back to the conversation and the answer', async t => {
  const opened = [], conceptId = someConcept()
  const { card, body } = windowFixture(t, clone(seedGraph), linksOf(opened))
  await settled()
  assert.equal(byTest(body, 'ontology-record-focus').length, 0, 'no receipt asked: nothing extra')
  focusOn(card, { conceptId, changeId: 'ch1', conversationId: 'c1', answerId: 'a1' })
  assert.equal(card._ontologyState.selectedConceptId, conceptId)
  const [strip] = byTest(body, 'ontology-record-focus')
  assert.equal('recordFocus' in { ...card._ontologyState }, false, 'the state copy that is saved with the Desk does not hold the focus')
  assert.equal(strip.dataset.state, 'recorded'); assert.equal(strip.dataset.found, 'true'); assert.equal(byTest(body, 'ontology-record-reverted').length, 0)
  const [back] = byTest(body, 'ontology-record-source')
  assert.equal(back.tag, 'span'); assert.equal(back.props.role, 'link'); assert.equal(back.textContent, '이 대화에서 기록')
  back.listeners.click({ stopPropagation() {}, preventDefault() {} })
  assert.deepEqual(opened, [{ conversationId: 'c1', answerId: 'a1' }])
  const marked = body.find(e => e.marks.has('egd-ontology-record-mark'))
  assert.ok(marked.length >= 1); assert.ok(marked.every(e => e.dataset.refId === card._ontologyState.selectedRefId && e.dataset.recordMark === 'recorded'))
  // another selection ends the focus: the line and the link go away
  const other = card._ontologyGraph.occurrences.find(o => o.conceptId !== conceptId && o.timeSlice === card._ontologyState.activePane)
  card._ontologyState.selectedRefId = other.refId; card._ontologyState.selectedId = other.refId; card._ontologyRender()
  assert.equal(card._ontologyState.recordFocus, null); assert.equal(byTest(body, 'ontology-record-focus').length, 0)
})

test('window: a reverted record opens with the reverted state; an item that is gone is not marked', async t => {
  const opened = []
  const { card, body } = windowFixture(t, clone(seedGraph), linksOf(opened))
  await settled()
  focusOn(card, { conceptId: someConcept(), changeId: 'ch1', reverted: true, conversationId: 'c1', answerId: 'a1' })
  let [strip] = byTest(body, 'ontology-record-focus')
  assert.equal(strip.dataset.state, 'reverted'); assert.equal(byTest(body, 'ontology-record-reverted')[0].textContent, '되돌린 기록'); assert.equal(byTest(body, 'ontology-record-source').length, 1)
  assert.ok(body.find(e => e.marks.has('egd-ontology-record-mark')).every(e => e.dataset.recordMark === 'reverted'))
  focusOn(card, { conceptId: 'gone-with-the-revert', changeId: 'ch2', reverted: true, conversationId: 'c1', answerId: 'a2' });
  [strip] = byTest(body, 'ontology-record-focus')
  assert.equal(strip.dataset.state, 'reverted'); assert.equal(strip.dataset.found, 'false')
  assert.equal(body.find(e => e.marks.has('egd-ontology-record-mark')).length, 0)
})

test('window: a log row links back to its own turn only while the bridge marks the graph; the focused record is shown in the list without a press', async t => {
  const HOURS = 3600000
  const log = [
    { changeId: 'k1', at: new Date(Date.now() - 3 * HOURS).toISOString(), kind: 'complete', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { roomName: 'A사 방' }, changes: [] },
    { changeId: 'k2', at: new Date(Date.now() - HOURS).toISOString(), kind: 'fact_note', subjectId: 'company-server', snapshotId: null, provenance: { auto: true, roomName: 'A사 방', turn: { conversationId: 'c9', runId: 'r9', answerId: 'a9' } }, changes: [] },
  ]
  const opened = []
  const on = windowFixture(t, { ...clone(seedGraph), windowLog: true, recordLinks: true, membrainLog: log }, linksOf(opened))
  await settled()
  assert.equal(byTest(on.body, 'ontology-log-list').length, 0, 'closed until asked')
  focusOn(on.card, { conceptId: 'company-server', changeId: 'k2', conversationId: 'c9', answerId: 'a9' })
  const [list] = byTest(on.body, 'ontology-log-list')
  assert.ok(list, 'the list is open on the focused record')
  const sources = byTest(list, 'ontology-log-source')
  assert.equal(sources.length, 1, 'only the row that stored a turn'); assert.equal(sources[0].textContent, '이 대화에서 기록')
  sources[0].listeners.click({ stopPropagation() {} })
  assert.deepEqual(opened, [{ conversationId: 'c9', answerId: 'a9' }])
  assert.ok(list.find(e => e.dataset.changeId === 'k2')[0].marks.has('egd-ontology-record-mark'))
  byTest(on.body, 'ontology-log-toggle')[0].listeners.click({ stopPropagation() {} })
  assert.equal(byTest(on.body, 'ontology-log-list').length, 0, 'the toggle still closes it')
  // AUTO off (no mark on the graph): the same log draws no link
  const off = windowFixture(t, { ...clone(seedGraph), windowLog: true, membrainLog: log }, linksOf(opened))
  await settled()
  byTest(off.body, 'ontology-log-toggle')[0].listeners.click({ stopPropagation() {} })
  assert.equal(byTest(off.body, 'ontology-log-list').length, 1); assert.equal(byTest(off.body, 'ontology-log-source').length, 0)
  // a caller without the lane's deps (older surface, tests) draws no link either
  const bare = windowFixture(t, { ...clone(seedGraph), windowLog: true, recordLinks: true, membrainLog: log })
  await settled()
  byTest(bare.body, 'ontology-log-toggle')[0].listeners.click({ stopPropagation() {} })
  assert.equal(byTest(bare.body, 'ontology-log-source').length, 0)
})

// ---- the surface and the look ----
const surface = readFileSync(here('../overlay/JS/eg-desk-surface.uc.js'), 'utf8')
const css = readFileSync(here('../overlay/CSS/eg-desk-surface.uc.css'), 'utf8')
test('surface: one receipt block, its open handler goes to the ontology window; the way back opens the conversation and marks the answer', () => {
  assert.equal(surface.split('Receipts.placeReceipts(messageStack').length, 2)
  assert.ok(surface.includes("{ el, after: answerFold?.parentNode === messageStack ? answerFold : messageLine, answerId: message.answerId });"), 'the block is placed as before')
  assert.ok(surface.includes("if (receiptBlock && autoReceipt?.target && typeof openOntologyRecord === 'function') membrainModule().linkReceipt(receiptBlock, autoReceipt, link => openOntologyRecord(membrainModule().recordOpenRequest(link, { conversationId: message.conversationId, answerId: message.answerId })));"))
  const open = surface.slice(surface.indexOf('function openOntologyRecord(request)'), surface.indexOf('function revealChatAnswer(source)'))
  assert.match(open, /spawnOntologyMapCard\(/); assert.match(open, /pendingConceptId = request\.conceptId \|\| null/); assert.match(open, /Object\.defineProperty\(card\._ontologyState, 'recordFocus', \{ enumerable: false, writable: true, configurable: true,\n\s+value: \{ changeId: request\.changeId \|\| '', reverted: request\.reverted === true/)
  const back = surface.slice(surface.indexOf('function revealChatAnswer(source)'), surface.indexOf('const ontologyRecordLinks = Object.freeze'))
  assert.match(back, /item\?\.conversationId === conversationId/); assert.match(back, /openCodexThreadFromRailSearch\(thread\.id\)/); assert.match(back, /item\.answerId === want\.answerId/)
  assert.match(back, /scrollIntoView/); assert.match(back, /egd-codex-answer-from-record/)
  assert.match(surface, /\n      ontologyRecordLinks,\n      openBoardProjectFileAt,/)
  // the chat draw reads the hoisted functions behind typeof (a harness evaluates draw pieces on their own)
  assert.match(surface, /typeof applyChatAnswerReveal === 'function' && \(revealChatAnswer\.pending \|\| revealChatAnswer\.shown\)/)
})

test('look: every rule of the lane sits inside the canonical design; a link has no box and underlines only on hover or focus; without motion only an edge is drawn', () => {
  const start = css.indexOf('/* EGD-DESIGN-V9-ONTOLINK-BEGIN */'), end = css.indexOf('/* EGD-DESIGN-V9-ONTOLINK-END */')
  assert.ok(start > 0 && end > start && end < css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */'))
  const block = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = block.split('\n').filter(line => /[{,]\s*$/.test(line) && !line.trim().startsWith('@'))
  assert.ok(selectors.length >= 8); assert.deepEqual(selectors.filter(line => !line.trim().startsWith(':root.egd-design-virtual')), [], 'design off: no rule of the lane applies')
  assert.match(block, /:is\(\.egd-codex-receipt-link, \.egd-ontology-record-link\) \{\n  color: inherit;\n  text-decoration: none;\n  border-radius: 3px;\n\}/, 'no box, no button look')
  assert.match(block, /:hover,\n[^\n]*:focus-visible \{\n  text-decoration: underline;/)
  assert.doesNotMatch(block, /rgba?\(|#[0-9a-f]{3,8}\b/i, 'tokens only')
  // the edge is a plain rule (drawn whenever the class is on); every animation sits behind 'motion is welcome', and the look's one reduced-motion rule takes the rest
  const motion = block.slice(block.indexOf('@media (prefers-reduced-motion: no-preference)'), block.indexOf(':root.egd-design-virtual[data-egd-motion="reduce"]'))
  const still = block.replace(motion, '')
  assert.equal(block.split('animation-name: egdv-record-mark-').length, 3); assert.equal(motion.split('animation-name: egdv-record-mark-').length, 3, 'both animations are inside the motion block')
  assert.match(still, /\.egd-ontology-record-mark > \.egd-ontology-v2-box-path \{\n  stroke: var\(--egd-mark-stroke\);\n  stroke-width: 3px;\n\}/)
  assert.match(still, /box-shadow: 0 0 0 2px var\(--egd-mark-stroke\);/)
  assert.match(still, /\[data-egd-motion="reduce"\][^\n]*\{ animation: none; \}/)
  assert.doesNotMatch(block, /prefers-reduced-motion: reduce/, 'the look keeps its one reduced-motion rule')
  assert.equal(css.slice(0, start).includes('egd-ontology-record-') || css.slice(0, start).includes('egd-codex-receipt-link'), false, 'nothing of the lane outside its block')
  assert.doesNotMatch(Object.values(RECORD_LINK_TEXT).join(''), /\u2014/)
})

// ---- Lane ONTOLINK2: the Desk stays as the person left it ----
const { recordCardShown, recordWindowPlacement, RECORD_ANSWER_FLASH_MS } = await import('../overlay/resources/EGDeskMembrainOntology.sys.mjs')
const DeskRules = await import('../overlay/resources/EGDeskSurfaceState.sys.mjs')
const SAFE_SCREEN = { left: 96, top: 72, right: 1380, bottom: 720 }
const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const onScreen = (rect, view, safe = SAFE_SCREEN) => rect.x * view.zoom + view.pan.x >= safe.left && rect.y * view.zoom + view.pan.y >= safe.top
  && (rect.x + rect.width) * view.zoom + view.pan.x <= safe.right && (rect.y + rect.height) * view.zoom + view.pan.y <= safe.bottom
const ONTO_BASE = DeskRules.canvasViewSize('ontology', { width: 1284, height: 648 })

test('back to the conversation: a Chat card on screen leaves the camera as it is; one off screen is brought in by a pan, zoom and card place untouched', () => {
  const chat = Object.freeze({ x: 300, y: 80, width: 440, height: 560 })
  const view = { pan: { x: 0, y: 0 }, zoom: 1.03 }
  assert.equal(onScreen(chat, view), true)
  assert.deepEqual(DeskRules.revealRectPan(chat, SAFE_SCREEN, view), { x: 0, y: 0 }, 'shown: the same pan, so the surface asks for no move')
  // the camera the review saw: the Chat card pushed out to the right
  const away = { pan: { x: 1240, y: -40 }, zoom: 1.03 }
  assert.equal(onScreen(chat, away), false)
  const pan = DeskRules.revealRectPan(chat, SAFE_SCREEN, away)
  assert.notDeepEqual(pan, away.pan); assert.equal(onScreen(chat, { pan, zoom: away.zoom }), true, 'the camera holds the whole card')
  assert.deepEqual(DeskRules.revealRectPan(chat, SAFE_SCREEN, { pan, zoom: away.zoom }), pan, 'a second press moves nothing')
  assert.deepEqual(chat, { x: 300, y: 80, width: 440, height: 560 })
  const back = surface.slice(surface.indexOf('function revealRecordChatCard()'), surface.indexOf('const ontologyRecordLinks = Object.freeze'))
  assert.match(back, /SurfaceState\.revealRectPan\(persistentEntityGeometry\(card\), safeViewportRect\(\), \{ pan: state\.panTarget, zoom: state\.zoomTarget \}\)/)
  assert.match(back, /if \(!pan \|\| \(pan\.x === state\.panTarget\.x && pan\.y === state\.panTarget\.y\)\) return false;\n(?:\s+if \(typeof jumpBackRemember === 'function'\) jumpBackRemember\(\);[^\n]*\n)?\s+state\.setCanvasPanTarget\?\.\(pan\);/, 'no move when the pan is the same; a pan only (smooth), never a zoom; round p batch 12 JUMPBACK may add one guarded remember line right before the pan')
  assert.doesNotMatch(back, /setCanvasViewportTarget|style\.(left|top|width|height)\s*=/, 'no zoom, no card geometry written')
  // order: the conversation, then the camera, then (after the camera has arrived) the scroll and the ring
  assert.ok(back.indexOf('openCodexThreadFromRailSearch(thread.id)') < back.indexOf('if (revealRecordChatCard())') && back.indexOf('if (revealRecordChatCard())') < back.indexOf('applyChatAnswerReveal();'))
  assert.match(back, /revealChatAnswer\.pending\.notBefore = Date\.now\(\) \+ recordCameraSettleMs\(\)/); assert.match(back, /if \(revealChatAnswer\.pending && !\(now < revealChatAnswer\.pending\.notBefore\)\)/)
})

test('answer ring: 1.2 s, drawn inside the canonical design with tokens only, stronger than the edge of a log row', () => {
  assert.equal(RECORD_ANSWER_FLASH_MS, 1200)
  assert.match(surface, /const now = Date\.now\(\), flashMs = ontologyRecordLinks\.answerFlashMs\(\);/)
  const start = css.indexOf('/* EGD-DESIGN-V9-ONTOLINK-BEGIN */'), end = css.indexOf('/* EGD-DESIGN-V9-ONTOLINK-END */')
  assert.match(css.slice(start, end), /:root\.egd-design-virtual \.egd-codex-message-stack\.egd-codex-answer-from-record\[data-from-record="true"\] \{\n  box-shadow: 0 0 0 3px var\(--egd-mark-stroke\), 0 0 0 8px var\(--egd-mark-fill\);\n\}/)
})

test('open window: shown enough keeps the camera; off screen asks for the reveal; unusable input never moves it', () => {
  const safe = { left: 0, top: 0, right: 1200, bottom: 700 }
  assert.equal(recordCardShown({ x: 100, y: 50, width: 700, height: 460 }, safe), true)
  assert.equal(recordCardShown({ x: -400, y: -100, width: 1760, height: 900 }, safe), true, 'a window larger than the screen that fills it')
  assert.equal(recordCardShown({ x: 1100, y: 50, width: 700, height: 460 }, safe), false, 'a sliver at the edge')
  assert.equal(recordCardShown({ x: 3000, y: 50, width: 700, height: 460 }, safe), false)
  assert.equal(recordCardShown(null, safe), true); assert.equal(recordCardShown({ x: 0, y: 0, width: 10, height: 10 }, null), true)
  const open = surface.slice(surface.indexOf('function openOntologyRecord(request)'), surface.indexOf('function recordChatCard()'))
  assert.match(open, /if \(card && wasOpen\.has\(card\) && ontologyRecordLinks\.module\(\)\.recordCardShown\(persistentEntityGeometry\(card\), safeViewportWorldRect\(\)\) === false\) revealOpenCanvasCard\(/)
  assert.doesNotMatch(open, /style\.(left|top|width|height)\s*=|setCanvasPanTarget|setCanvasViewportTarget/, 'this function writes no place and no camera itself')
})

test('new window from a receipt: beside the Chat card, never over it or any other card; the others are only read', () => {
  const safe = { left: 100, top: 80, right: 1380, bottom: 720 }
  const cases = [
    { name: 'room at the right', chat: { x: 140, y: 100, width: 440, height: 560 }, others: [] },
    { name: 'room at the left', chat: { x: 900, y: 100, width: 440, height: 560 }, others: [] },
    { name: 'the review Desk: a browser at the right, a memo at the lower left', chat: { x: 390, y: 90, width: 440, height: 560 }, others: [{ x: 900, y: 90, width: 520, height: 400 }, { x: 110, y: 380, width: 300, height: 220 }] },
    { name: 'a Chat that fills the view', chat: { x: 110, y: 90, width: 1250, height: 620 }, others: [{ x: 1500, y: 0, width: 400, height: 400 }] },
  ]
  for (const item of cases) {
    const before = JSON.stringify(item.others), chatBefore = JSON.stringify(item.chat)
    const placed = recordWindowPlacement({ opener: item.chat, safe, occupied: item.others, gap: 24, base: ONTO_BASE, placeBeside: DeskRules.placeBesideOpener })
    assert.ok(placed, item.name)
    assert.equal(hit(placed, item.chat), false, `${item.name}: not over the Chat`)
    for (const other of item.others) assert.equal(hit(placed, other), false, `${item.name}: not over another card`)
    assert.ok(placed.width >= ONTO_BASE.minWidth && placed.height >= ONTO_BASE.minHeight && placed.width <= ONTO_BASE.width && placed.height <= ONTO_BASE.height, `${item.name}: a size the window allows`)
    assert.equal(JSON.stringify(item.others), before, `${item.name}: other cards untouched`); assert.equal(JSON.stringify(item.chat), chatBefore)
  }
  // with room beside the Chat the window is on screen as placed: the reveal rule then leaves the camera alone (placement.inView)
  const roomy = recordWindowPlacement({ opener: cases[0].chat, safe, occupied: [], gap: 24, base: ONTO_BASE, placeBeside: DeskRules.placeBesideOpener })
  assert.equal(roomy.inView, true); assert.equal(roomy.x, 140 + 440 + 24); assert.ok(roomy.x + roomy.width <= safe.right)
  // without room on screen the two are framed together by the Desk's own paired camera (the Chat stays in view)
  const tight = recordWindowPlacement({ opener: cases[2].chat, safe, occupied: cases[2].others, gap: 24, base: ONTO_BASE, placeBeside: DeskRules.placeBesideOpener })
  if (!tight.inView) {
    const paired = DeskRules.pairedRevealCamera([tight, cases[2].chat], { left: 100, top: 80, right: 1380, bottom: 720 }, { pan: { x: 0, y: 0 }, zoom: 1, minZoom: 0 })
    assert.ok(paired); assert.equal(onScreen(cases[2].chat, paired, safe), true); assert.equal(onScreen(tight, paired, safe), true)
  }
  assert.equal(recordWindowPlacement({ opener: null, safe, base: ONTO_BASE, placeBeside: DeskRules.placeBesideOpener }), null)
  assert.equal(recordWindowPlacement({ opener: cases[0].chat, safe, base: ONTO_BASE }), null, 'no rule to place with: the usual way')
})

test('surface: the placement and the paired reveal are asked for only from a receipt in a Chat card; every other way of opening the window is as before', () => {
  const zone = readFileSync(here('../overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8')
  assert.match(zone, /function spawnOntologyMapCard\(initialState = \{\}, options = null\) \{/)
  // the zone's own line, run: a receipt's spot is used as it is given, and only a relation an Agent opened (productFocus) asks for a spot inside the view
  const [spot] = zone.match(/const placement = options\?\.placement \|\| resolveCanvasCardPlacement\([^;]*\);/)
  const ask = options => { const asked = []; return [new Function('options', 'resolveCanvasCardPlacement', `${spot} return placement;`)(options, (...args) => { asked.push(args); return 'usual' }), asked] }
  const usual = { avoidHud: false, margin: 12 }
  for (const options of [null, {}, { reveal: {} }]) assert.deepEqual(ask(options), ['usual', [['ontology', usual]]])
  assert.deepEqual(ask({ placement: 'beside', reveal: {} }), ['beside', []])
  assert.deepEqual(ask({ productFocus: {} }), ['usual', [['ontology', { ...usual, inViewport: true, avoidFirstEntryNotice: true }]]])
  // that relation's window opens where the person is looking, so the camera is not moved for it; every other window is revealed as before
  assert.match(zone, /if \(!options\?\.productFocus\) \{\n      if \(options\?\.reveal\) revealPlacedCanvasCard\(card, placement, options\.reveal\); else revealPlacedCanvasCard\(card, placement\);\n    \}/)
  // three callers pass options: the receipt's open (reached only through a receipt link, which exists only with AUTO on),
  // the memory-used facts mark (flag EGDESK_MEMORY_USED_FACTS, default off), and W7 world-loop used-memory receipt (flag EGDESK_ONTOLOGY_WORLD_LOOP, default off),
  // each opening the window by the same rule (beside its Chat card, paired reveal)
  const optionCalls = surface.match(/spawnOntologyMapCard\([^\n]*?\)[;\s]/g).filter(call => /reveal|placement/.test(call))
  assert.equal(optionCalls.length, 3)
  const factsOpen = surface.slice(surface.indexOf('EGD-DESIGN-V9-MEMUSED-JS-BEGIN'), surface.indexOf('EGD-DESIGN-V9-MEMUSED-JS-END'))
  assert.equal((factsOpen.match(/spawnOntologyMapCard\([^\n]*?\)[;\s]/g) || []).filter(call => /reveal|placement/.test(call)).length, 1, 'the second caller sits in the memory-used section')
  const worldLoopOpen = surface.slice(surface.indexOf('EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN'), surface.indexOf('EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END'))
  assert.equal((worldLoopOpen.match(/spawnOntologyMapCard\([^\n]*?\)[;\s]/g) || []).filter(call => /reveal|placement/.test(call)).length, 1, 'the third caller sits in the W7 world-loop section')
  const open = surface.slice(surface.indexOf('function openOntologyRecord(request)'), surface.indexOf('function recordChatCard()'))
  assert.match(open, /const placement = chatCard && !wasOpen\.size \? recordWindowPlacement\(chatCard\) : null;/)
  assert.match(open, /chatCard \? \{ \.\.\.\(placement \? \{ placement \} : \{\}\), reveal: \{ opener: chatCard, kind: 'ontology' \} \} : null\)/)
  const place = surface.slice(surface.indexOf('function recordWindowPlacement(opener)'), surface.indexOf('function revealRecordChatCard()'))
  assert.match(place, /\.filter\(node => node !== opener\)\.map\(persistentEntityGeometry\)/); assert.match(place, /placeBeside: SurfaceState\.placeBesideOpener/)
  assert.doesNotMatch(place, /style\./, 'cards are read, never written')
  // the receipt link (and so all of the above) exists only for an automatic record
  assert.equal(surface.split('openOntologyRecord(').length, 4, 'the declaration, the one receipt handler and the MEMSHOW talk caller')
})

test('new window on a crowded Desk (the reviewed one): no empty spot shares the screen with the Chat, so the window opens beside the Chat in front of the neighbour; the Chat stays in view', () => {
  const z = 1.03, screen = { left: 96, top: 72, right: 1328, bottom: 720 }
  const safe = { left: screen.left / z, top: screen.top / z, right: screen.right / z, bottom: screen.bottom / z }
  const base = DeskRules.canvasViewSize('ontology', { width: safe.right - safe.left, height: safe.bottom - safe.top })
  const chat = { x: 398 / z, y: 150 / z, width: 440, height: 480 }
  const others = [{ x: 960 / z, y: 160 / z, width: 600, height: 420 }, { x: 120 / z, y: 360 / z, width: 300, height: 230 }], before = JSON.stringify(others)
  const view = { pan: { x: 0, y: 0 }, zoom: z }
  const frames = spot => !!DeskRules.pairedRevealCamera([spot, chat], screen, { ...view, minZoom: DeskRules.semanticDetailZoomFloor([{ ...spot, kind: 'ontology' }, { ...chat, kind: 'chat', fontPx: 14 }]) })
  const placed = recordWindowPlacement({ opener: chat, safe, occupied: others, gap: 24, base, placeBeside: DeskRules.placeBesideOpener, frames })
  assert.equal(hit(placed, chat), false, 'never over the Chat'); assert.equal(JSON.stringify(others), before, 'the neighbours keep their place')
  const camera = placed.inView ? view : DeskRules.pairedRevealCamera([placed, chat], screen, { ...view, minZoom: DeskRules.semanticDetailZoomFloor([{ ...placed, kind: 'ontology' }, { ...chat, kind: 'chat', fontPx: 14 }]) })
  assert.ok(camera, 'the camera can hold both'); assert.equal(camera.zoom, z, 'by a pan, the zoom stays')
  assert.equal(onScreen(chat, camera, screen), true, 'the Chat is still on screen'); assert.equal(onScreen(placed, camera, screen), true, 'and so is the new window')
  // an empty Desk at the same camera: an empty spot is taken (nothing is covered), framed with the Chat
  const alone = recordWindowPlacement({ opener: chat, safe, occupied: [], gap: 24, base, placeBeside: DeskRules.placeBesideOpener, frames })
  assert.equal(hit(alone, chat), false); assert.equal(frames(alone), true)
  // an empty spot the camera can frame wins over a covered one
  const far = [{ x: chat.x + chat.width + 24 + 700, y: chat.y, width: 300, height: 300 }]
  const spot = recordWindowPlacement({ opener: chat, safe, occupied: far, gap: 24, base, placeBeside: DeskRules.placeBesideOpener, frames })
  assert.equal(far.some(other => hit(spot, other)), false)
  assert.match(surface, /frames: spot => \{ const chat = chatOpenerView\(opener\); return !!SurfaceState\.pairedRevealCamera\(\[spot, chat\], safeViewportRect\(\), \{ pan: state\.panTarget, zoom: state\.zoomTarget, minZoom: SurfaceState\.semanticDetailZoomFloor\(\[\{ \.\.\.spot, kind: 'ontology' \}, chat\]\) \}\); \} \}\)/)
})

test('round n: the answer mark lands on the stack inside the message row (the row carries the id, the stack is its child)', () => {
  const from = surface.indexOf('  function applyChatAnswerReveal() {'), to = surface.indexOf('  // What the ontology window gets for this lane');
  assert.ok(from > 0 && to > from);
  const make = new Function('state', 'revealChatAnswer', 'ontologyRecordLinks', 'document', 'window', `${surface.slice(from, to)} return applyChatAnswerReveal;`);
  const marks = [], scrolled = [];
  const stack = { dataset: {}, classList: { add: c => marks.push(c) }, scrollIntoView: o => scrolled.push(o) };
  const row = { dataset: { messageId: 'm1' }, closest: () => null, querySelector: sel => (sel === ':scope > .egd-codex-message-stack' ? stack : null) };
  const doc = { querySelectorAll: sel => (sel === '[data-testid="chat-message"]' ? [row] : []) };
  const reveal = { pending: { threadId: 't', conversationId: 'c', answerId: 'c/a', until: Date.now() + 8000 } };
  const st = { codex: { threads: [{ id: 't', messages: [{ role: 'assistant', id: 'm1', answerId: 'c/a', conversationId: 'c' }] }] } };
  make(st, reveal, { answerFlashMs: () => 1200 }, doc, { setTimeout: () => 0 })();
  assert.deepEqual(marks, ['egd-codex-answer-from-record']);
  assert.equal(stack.dataset.fromRecord, 'true');
  assert.equal(scrolled.length, 1);
  assert.equal(reveal.pending, null);
  assert.ok(reveal.shown && reveal.shown.answerId === 'c/a');
});

test('round n: a Chat that already shows the conversation is not opened again (no re-read line under the ring); any other state opens it, and the draw that opens it shows the answer', () => {
  const from = surface.indexOf('  function revealChatAnswer(source) {'), to = surface.indexOf('  function recordCameraSettleMs()');
  assert.ok(from > 0 && to > from);
  const run = (codex, extra = {}) => {
    const calls = [];
    const make = new Function('state', 'recordChatCard', 'spawnCodexChatCard', 'openCodexThreadFromRailSearch', 'revealRecordChatCard', 'applyChatAnswerReveal', 'recordCameraSettleMs', 'window',
      `${surface.slice(from, to)} return revealChatAnswer;`);
    const st = { codex: { threads: [{ id: 't', conversationId: 'c' }], ...codex }, ...extra };
    const fn = make(st, () => (extra.card === false ? null : { id: 'chat' }), () => calls.push('front'), () => calls.push('open'), () => false, () => calls.push('apply'), () => 420, { setTimeout: () => 0 });
    assert.equal(fn({ conversationId: 'c', answerId: 'c/a' }), true);
    return calls;
  };
  assert.deepEqual(run({ activeThreadId: 't', hudView: 'conversation' }), ['front', 'apply']);
  // Opening draws the log, which takes its place in the next frame: an answer shown before that frame would be moved away again (scripts/egdesk-answer-reveal-place.test.mjs).
  assert.deepEqual(run({ activeThreadId: 't', hudView: 'list' }), ['open']);
  assert.deepEqual(run({ activeThreadId: 'other', hudView: 'conversation' }), ['open']);
  assert.deepEqual(run({ activeThreadId: 't', hudView: 'conversation' }, { card: false }), ['open'], 'a closed Chat is opened');
  // That frame, run for real: the place first, then the answer that was asked for, on screen with its mark and no longer waiting.
  const frame = surface.slice(surface.indexOf('        requestAnimationFrame(() => {\n          if (!msgEl.isConnected || pendingMessageScroll !== scrollIntent) return;'), surface.indexOf('      else pendingMessageScroll = null; // no log drawn'));
  assert.ok(frame.includes('scrollIntent.place();') && frame.length < 900);
  for (const open of [{ activeThreadId: 't', hudView: 'list' }, { activeThreadId: 'other', hudView: 'conversation' }]) {
    const steps = [], frames = [], stack = { dataset: {}, classList: { add: name => steps.push(name) }, scrollIntoView: () => steps.push('answer') };
    const row = { dataset: { messageId: 'm1', threadId: 't' }, closest: () => null, querySelector: () => stack };
    const message = { role: 'assistant', id: 'm1', answerId: 'c/a', conversationId: 'c' }, st = { codex: { threads: [{ id: 't', conversationId: 'c', messages: [message] }], ...open } };
    const real = new Function('state', 'document', 'window', 'ontologyRecordLinks', 'recordChatCard', 'spawnCodexChatCard', 'revealRecordChatCard', 'requestAnimationFrame', 'scrollIntent', 'syncJumpBottom',
      `const msgEl = { isConnected: true }; let pendingMessageScroll = null;
      function openCodexThreadFromRailSearch() { pendingMessageScroll = scrollIntent; { ${frame} }
      ${surface.slice(from, surface.indexOf('  // What the ontology window gets for this lane'))} return revealChatAnswer;`)(
      st, { querySelectorAll: selector => (selector === '[data-testid="chat-message"]' ? [row] : []) }, { setTimeout: () => 0 }, { answerFlashMs: () => 1200 }, () => ({ id: 'chat' }), () => {}, () => false,
      done => frames.push(done), { place: () => steps.push('place') }, () => {});
    assert.equal(real({ conversationId: 'c', answerId: 'c/a' }), true);
    assert.deepEqual([steps.length, frames.length, !!real.pending], [0, 1, true], 'it waits for that frame');
    frames[0]();
    assert.deepEqual(steps, ['place', 'answer', 'egd-codex-answer-from-record']);
    assert.deepEqual([stack.dataset.fromRecord, real.pending, real.shown.answerId], ['true', null, 'c/a']);
  }
});
