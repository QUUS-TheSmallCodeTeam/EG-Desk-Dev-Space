import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { RECORD_LINK_TEXT, recordSource } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Lane FACTASOF (flag EGDESK_MEMBRAIN_AUTO; philosophy P15): a remembered fact shows when it was recorded and, from a conversation answer, the quiet link back.
// Fake elements, fake fetch, made-up facts. No new words: RECORD_LINK_TEXT is reused.
const here = name => new URL(name, import.meta.url)
const seedGraph = JSON.parse(readFileSync(here('../overlay/resources/ontology/graph.json'), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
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
  t.after(() => { globalThis.document = fakeDocument; cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDocument })
  return { card, body }
}
const byTest = (body, id) => body.find(e => e.props?.data?.testid === id)
const stamp = ts => `T${ts}`
const links = opened => ({ text: () => RECORD_LINK_TEXT, flashMs: () => 1600, sourceOf: recordSource, openSource: s => { opened.push(s); return true }, formatTime: stamp })
const concept = () => seedGraph.occurrences.find(o => o.timeSlice === 'present' && o.parentRef)?.conceptId || seedGraph.occurrences[0].conceptId
const HOUR = 3600000
function factGraph(cid, extra = {}) {
  const at1 = Date.now() - 5 * HOUR, at2 = Date.now() - HOUR, at3 = Date.now() - 2 * HOUR
  const g = clone(seedGraph)
  g.nodes.push({ id: 'fact-a', type: 'fact', about: cid, label: '첫 사실', value: '첫 사실' }, { id: 'fact-b', type: 'fact', about: cid, label: '둘째 사실', value: '둘째 사실' }, { id: 'fact-c', type: 'fact', about: cid, label: '셋째 사실', value: '셋째 사실' })
  const note = (changeId, at, key, provenance) => ({ changeId, at: new Date(at).toISOString(), kind: 'fact_note', subjectId: cid, snapshotId: null, provenance, added: [{ collection: 'nodes', key, record: { type: 'fact', about: cid } }], changes: [] })
  g.membrainLog = [
    note('old', at1, 'fact-a', { auto: true, turn: { conversationId: 'c-old', answerId: 'a-old' } }),
    note('new', at2, 'fact-a', { auto: true, turn: { conversationId: 'c-new', answerId: 'a-new' } }),
    note('plain', at3, 'fact-b', { roomName: 'room' }),
  ]
  return { g: { ...g, windowLog: true, ...extra }, at2, at3 }
}
async function open(t, graph, rl) {
  const f = windowFixture(t, graph, rl); await settled()
  f.card._ontologyState.pendingConceptId = concept(); f.card._ontologyRender()
  return f
}

test('facts: with AUTO the date shows only with a record; the link only with conversation and answer ids; the newest record counts', async t => {
  const opened = [], { g, at2, at3 } = factGraph(concept(), { recordLinks: true })
  const { body } = await open(t, g, links(opened))
  const rows = byTest(body, 'ontology-facts')[0].find(e => e.className === 'egd-ontology-window-log-fact')
  assert.equal(rows.length, 3)
  const row = key => rows.find(r => r.textContent.includes(key))
  const timesOf = r => r.find(e => e.props?.data?.testid === 'ontology-fact-asof')
  assert.equal(timesOf(row('첫 사실'))[0].textContent, stamp(at2), 'the newer record replaced the older one: only the current time')
  assert.equal(timesOf(row('둘째 사실'))[0].textContent, stamp(at3))
  assert.equal(timesOf(row('셋째 사실')).length, 0, 'no record, no date')
  const src = r => r.find(e => e.props?.data?.testid === 'ontology-fact-source')
  assert.equal(src(row('첫 사실')).length, 1); assert.equal(src(row('첫 사실'))[0].textContent, RECORD_LINK_TEXT.fromTalk)
  assert.equal(src(row('둘째 사실')).length, 0, 'a record without a turn has no link')
  assert.equal(src(row('셋째 사실')).length, 0)
  src(row('첫 사실'))[0].listeners.click({ stopPropagation() {}, preventDefault() {} })
  assert.deepEqual(opened, [{ conversationId: 'c-new', answerId: 'a-new' }])
  assert.ok(row('첫 사실').find(e => e.tag === 'time')[0].props.datetime)
})

test('facts: AUTO off (no mark on the graph, or a caller without the deps) draws exactly the old rows', async t => {
  const { g } = factGraph(concept())
  const off = await open(t, g, links([]))
  const bare = await open(t, { ...g, recordLinks: true })
  for (const { body } of [off, bare]) {
    assert.equal(byTest(body, 'ontology-facts')[0].find(e => e.className === 'egd-ontology-fact-asof').length, 0)
    assert.equal(byTest(body, 'ontology-fact-asof').length, 0); assert.equal(byTest(body, 'ontology-fact-source').length, 0)
  }
  const rows = byTest(off.body, 'ontology-facts')[0].find(e => e.className === 'egd-ontology-window-log-fact')
  assert.ok(rows.every(r => r.children.length === 1 && typeof r.children[0] === 'string'))
})

const css = readFileSync(here('../overlay/CSS/eg-desk-surface.uc.css'), 'utf8')
const surface = readFileSync(here('../overlay/JS/eg-desk-surface.uc.js'), 'utf8')
test('look: one V9-FACTASOF block inside the look, before REVEAL, tokens only, every selector in the look', () => {
  const b = css.indexOf('/* EGD-DESIGN-V9-FACTASOF-BEGIN */'), e = css.indexOf('/* EGD-DESIGN-V9-FACTASOF-END */'), reveal = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')
  assert.ok(b > 0 && e > b && reveal > e)
  assert.equal(css.split('/* EGD-DESIGN-V9-FACTASOF-BEGIN */').length, 2)
  const block = css.slice(b, e).replace(/\/\*[\s\S]*?\*\//g, '')
  for (const sel of block.match(/^[^{}\n][^{}]*(?=\{)/gm)) assert.match(sel.trim(), /^:root\.egd-design-virtual /)
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(/)
  assert.equal(css.slice(0, b).includes('egd-ontology-fact-asof'), false)
})
test('surface: the time comes from the chat formatter, the ontology window has no other time format', () => {
  assert.match(surface, /formatTime: ts => \{ try \{ return typeof formatMessageTime === 'function' \? formatMessageTime\(ts\)/)
  const zone = readFileSync(here('../overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8')
  assert.match(zone, /graph\?\.recordLinks === true;/)
})

const BASE = '7434b26f'
let hasBase = true
try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: new URL('.', import.meta.url).pathname, stdio: 'ignore' }) } catch { hasBase = false }
const baseOf = p => execGitSyncCached(['show', `${BASE}:apps/firefox-ui-demo/${p}`], { cwd: new URL('.', import.meta.url).pathname, encoding: 'utf8', maxBuffer: 1 << 28 })
test('off identity (static vs 7434b26f): the old lines stay; only the guarded additions differ', { skip: !hasBase && 'base commit not in this checkout' }, () => {
  // Round o (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes change these files too)
  const laneOf = p => execGitSyncCached(['show', `33cbedc4:apps/firefox-ui-demo/${p}`], { cwd: new URL('.', import.meta.url).pathname, encoding: 'utf8', maxBuffer: 1 << 28 })
  const css = laneOf('overlay/CSS/eg-desk-surface.uc.css'), surface = laneOf('overlay/JS/eg-desk-surface.uc.js')
  const zoneNow = laneOf('overlay/resources/surface/EGDeskSurfaceOntology.mjs'), zoneOld = baseOf('overlay/resources/surface/EGDeskSurfaceOntology.mjs')
  const strip = s => s.split('\n').filter(l => !/FACTASOF|factAsOf|asOfAt/.test(l)).join('\n')
  // every old line of the facts range is still present in order once the lane's own lines are dropped from the new file (the two replaced lines are the only exceptions)
  const oldLines = zoneOld.split('\n'), newText = strip(zoneNow)
  const missing = oldLines.filter(l => l.trim() && !newText.includes(l))
  assert.ok(missing.length <= 3, `only the replaced lines may be missing: ${missing.join(' | ')}`)
  const row = "...facts.slice(0, 5).map((fact) => el('div', { role: 'listitem', class: 'egd-ontology-window-log-fact', title: fact.value }, fact.text))));"
  assert.ok(zoneOld.includes(row))
  const cssNow = css.replace(/\/\* EGD-DESIGN-V9-FACTASOF-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-FACTASOF-END \*\/\n\n/, '')
  assert.equal(cssNow, baseOf('overlay/CSS/eg-desk-surface.uc.css'))
  const surfOld = baseOf('overlay/JS/eg-desk-surface.uc.js')
  assert.equal(surface.split('\n').filter(l => !/lane FACTASOF/.test(l)).join('\n'), surfOld)
})
