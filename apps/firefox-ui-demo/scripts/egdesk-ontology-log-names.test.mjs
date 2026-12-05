import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Round p batch 3, lane CONFLICT3 (philosophy P15, P17). A fact_note log entry has subjectId null, so its window-log row had an empty name. With the window log on, the row reads the concept the
// fact is about (the Agent-only list's own title rule) and the fact's value; CONFLICT2's link then lands on that name. Fake elements, made-up facts.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
const ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'
const BASE = '106f1e84', LANE = 'lane/p3-conflict3'
class Element {
  constructor(tag, props = {}, children = []) { this.tag = tag; this.props = props; this.className = props.class || ''; this.style = { setProperty() {}, removeProperty() {}, ...(typeof props.style === 'object' ? props.style : {}) }; this.dataset = { ...(props.data || {}) }; this.clientWidth = 800; this.clientHeight = 560
    this.children = []; this.parent = null; this.listeners = {}; this.marks = new Set()
    this.classList = { add: n => this.marks.add(n), remove: n => this.marks.delete(n), contains: n => this.marks.has(n) || String(this.className).split(' ').includes(n) }; this.append(...children) }
  append(...children) { for (const c of children) if (c != null) this.appendChild(c) }
  appendChild(c) { if (c instanceof Element) c.parent = this; this.children.push(c); return c }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  getBoundingClientRect() { return { width: 800, height: 560, left: 0, top: 0, right: 800, bottom: 560 } }
  setAttribute() {}
  focus() {}
  addEventListener(n, h) { this.listeners[n] = h }
  removeEventListener() {}
  set textContent(v) { this.children = v ? [v] : [] }
  get textContent() { return this.children.map(c => c instanceof Element ? c.textContent : c).join('') }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Element) c.find(pred, out); return out }
  querySelectorAll(sel) { const name = sel.replace(/^\./, ''); return this.find(e => e !== this && e.classList.contains(name)) }
}
const profile = 'a'.repeat(64), token = 'b'.repeat(64)
const response = body => ({ ok: true, status: 200, json: async () => body, headers: { get: n => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? profile : null) } })
const settled = () => new Promise(resolve => setImmediate(resolve))
function fixture(t, graph) {
  const oldFetch = globalThis.fetch, oldDocument = globalThis.document
  globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json') ? response({ version: 1, profileId: profile, token }) : response(graph))
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const identity = new Element('div'), body = new Element('div'), root = new Element('div'), cleanup = []
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) }
  const spy = name => () => (name === 'raiseCardZ' ? 1 : null)
  const svg = (tag, props = {}, ...c) => { const n = new Element(tag, props, c); if (props.onclick) n.listeners.click = props.onclick; return n }
  const el = (tag, props = {}, ...c) => { const n = new Element(tag, props || {}, c); for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on') && typeof v === 'function') n.listeners[k.slice(2)] = v; return n }
  const zone = createOntologyZone({ ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el, focusCanvasCard: spy('focusCanvasCard'), focusOpenSourceCard: () => null, raiseCardZ: spy('raiseCardZ'),
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard: spy('revealPlacedCanvasCard'), singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: svg, syncOntologyPresentationState() {},
    ontologyRecordLinks: { text: () => ({}), flashMs: () => 60 } })
  const card = zone.spawnOntologyMapCard()
  const fakeDocument = globalThis.document
  t.after(() => { globalThis.document = fakeDocument; cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDocument })
  return { card, body }
}
const byTest = (body, id) => body.find(e => e.props?.data?.testid === id)
const openLog = body => byTest(body, 'ontology-log-toggle')[0].props.onclick({ stopPropagation() {} })
const logRows = body => byTest(body, 'ontology-log-list')[0].children.filter(e => e instanceof Element && e.props?.role === 'listitem')
const spans = row => row.children.filter(e => e instanceof Element && e.tag === 'span' && !/record-link-slot/.test(e.className))
const ev = () => ({ stopPropagation() {}, preventDefault() {} })
const AGENT = '이름 없는 Agent'
// the real shape: subjectId null, an Agent-only concept "RAM" (stored label carries the tag), two facts about it, the older one superseded
const note = (changeId, factId, at, cid, value) => ({ changeId, kind: 'fact_note', at, subjectId: null, snapshotId: null, aboutConceptId: cid, provenance: { scope: 'agent', confirmedByPerson: true },
  added: [{ collection: 'nodes', key: factId, record: { id: factId, type: 'fact', about: cid, label: `RAM · 사실`, value, scope: { agentLabel: AGENT } } }], changes: [] })
function graphOf({ occurrence = true, scopeLabel = AGENT, logLink = true, windowLog = true, memberGraph = false } = {}) {
  const g = clone(seed), scope = { agentLabel: scopeLabel }
  g.windowLog = windowLog; if (logLink) g.logLink = true
  const template = g.occurrences.find(o => o.timeSlice === 'present' && o.parentRef)
  g.nodes.push({ id: 'mem-x', type: 'thing', label: `RAM · ${scopeLabel} 전용`, summary: 'x', scope })
  if (occurrence) g.occurrences.push({ ...clone(template), conceptId: 'mem-x', refId: 'mem-x-ref' })
  g.nodes.push({ id: 'f-old', type: 'fact', about: 'mem-x', label: 'RAM · 사실', value: '32GB', scope, supersededBy: 'f-new', supersededAt: '2026-01-01T00:00:00.000Z' },
    { id: 'f-new', type: 'fact', about: 'mem-x', label: 'RAM · 사실', value: '64GB', scope })
  g.membrainLog = [note('c1', 'f-old', '2026-01-01T00:00:00.000Z', 'mem-x', '32GB'), note('c2', 'f-new', '2026-01-01T00:03:00.000Z', 'mem-x', '64GB')]
  return g
}

test('both fact rows read the subject (RAM) and the value; the older one is faded', async t => {
  const { body } = fixture(t, graphOf()); await settled(); openLog(body)
  const [now, old] = logRows(body)
  assert.equal(now.dataset.changeId, 'c2')
  assert.equal(spans(now)[0].textContent, 'RAM · 64GB'); assert.equal(spans(old)[0].textContent, 'RAM · 32GB')
  assert.match(old.className, /superseded/); assert.doesNotMatch(now.className, /superseded/)
  // the same name the Agent-only list shows
  assert.match(byTest(body, 'ontology-agent-records')[0].textContent, /RAM/)
})

test('with an occurrence of the concept in the window both names are links that open the concept', async t => {
  const { card, body } = fixture(t, graphOf()); await settled(); openLog(body)
  const links = byTest(body, 'ontology-log-link')
  assert.deepEqual(links.map(l => [l.dataset.factId, l.textContent]), [['f-new', 'RAM · 64GB'], ['f-old', 'RAM · 32GB']])
  links[1].props.onclick(ev())
  assert.equal(card._ontologyState.selectedConceptId, 'mem-x')
})

test('without an occurrence of the concept the name is plain text (no link, no invented target)', async t => {
  const { body } = fixture(t, graphOf({ occurrence: false })); await settled(); openLog(body)
  assert.equal(byTest(body, 'ontology-log-link').length, 0)
  assert.deepEqual(logRows(body).map(r => spans(r)[0].textContent), ['RAM · 64GB', 'RAM · 32GB'])
})

test('the link flag off keeps the names but no link; window log off keeps the old empty name', async t => {
  const a = fixture(t, graphOf({ logLink: false })); await settled(); openLog(a.body)
  assert.equal(byTest(a.body, 'ontology-log-link').length, 0)
  assert.equal(spans(logRows(a.body)[0])[0].textContent, 'RAM · 64GB')
  const g = graphOf({ windowLog: false }); g.windowLog = false
  const zoneSrc = readFileSync(path.join(appDir, ONT_REL), 'utf8')
  assert.match(zoneSrc, /graph\?\.windowLog !== true \|\| entry\?\.kind !== 'fact_note'/)
})

test('the graph lacking the fact or the concept keeps the empty name; a scope the list would not show hides it', async t => {
  const g1 = graphOf(); g1.nodes = g1.nodes.filter(n => n.id !== 'mem-x')
  const a = fixture(t, g1); await settled(); openLog(a.body)
  assert.deepEqual(logRows(a.body).map(r => spans(r)[0].textContent), ['', ''])
  const g2 = graphOf(); g2.nodes = g2.nodes.filter(n => n.id !== 'f-old')
  const b = fixture(t, g2); await settled(); openLog(b.body)
  assert.deepEqual(logRows(b.body).map(r => spans(r)[0].textContent), ['RAM · 64GB', ''])
  // the title rule is the list's: the stored tag is cut once
  const c = fixture(t, graphOf({ scopeLabel: 'Alpha' })); await settled(); openLog(c.body)
  assert.equal(spans(logRows(c.body)[0])[0].textContent, 'RAM · 64GB')
  assert.match(byTest(c.body, 'ontology-agent-records')[0].textContent, /Alpha 전용 RAM|RAM/)
})

test('off identity: the lane only adds the helper and two hook lines to the window-log rows', t => {
  let base, lane
  try { base = execGitSyncCached(['show', `${BASE}:apps/firefox-ui-demo/${ONT_REL}`], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); lane = execGitSyncCached(['show', `${LANE}:apps/firefox-ui-demo/${ONT_REL}`], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('commit not in this checkout') }
  const start = lane.indexOf('  // Lane CONFLICT3'), end = lane.indexOf('  function windowLogRows(')
  const without = lane.slice(0, start) + lane.slice(end)
  const strip = s => s.replace('factName?.target || ', '').split('\n').filter(l => !/factName/.test(l)).join('\n')
  assert.equal(strip(without), strip(base))
})
