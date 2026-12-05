import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Round o (lane LINTGO, flag EGDESK_ONTOLOGY_LINT): a lint finding about an existing concept is a quiet link that selects it inside the ontology window. Fake elements, fake fetch, no real window.
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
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
function fixture(t, graph, flashMs = 1600) {
  const oldFetch = globalThis.fetch, oldDocument = globalThis.document
  globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json') ? response({ version: 1, profileId: profile, token }) : response(graph))
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const identity = new Element('div'), body = new Element('div'), root = new Element('div'), cleanup = [], deskCalls = []
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) }
  const spy = name => (...a) => { deskCalls.push(name); return name === 'raiseCardZ' ? 1 : null }
  const svg = (tag, props = {}, ...c) => { const n = new Element(tag, props, c); if (props.onclick) n.listeners.click = props.onclick; return n }
  const el = (tag, props = {}, ...c) => { const n = new Element(tag, props || {}, c); for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on') && typeof v === 'function') n.listeners[k.slice(2)] = v; return n }
  const zone = createOntologyZone({ ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el, focusCanvasCard: spy('focusCanvasCard'), focusOpenSourceCard: () => null, raiseCardZ: spy('raiseCardZ'),
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard: spy('revealPlacedCanvasCard'), singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: svg, syncOntologyPresentationState() {},
    ontologyRecordLinks: { text: () => ({}), flashMs: () => flashMs } })
  const card = zone.spawnOntologyMapCard()
  const fakeDocument = globalThis.document
  t.after(() => { globalThis.document = fakeDocument; cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDocument })
  return { card, body, deskCalls }
}
const byTest = (body, id) => body.find(e => e.props?.data?.testid === id)
const pair = () => { const child = seed.occurrences.find(o => o.timeSlice === 'present' && o.parentRef); const parent = seed.occurrences.find(o => o.refId === child.parentRef); return { a: child.conceptId, b: parent.conceptId } }
function lintGraph(extra = {}, lint) {
  const { a, b } = pair()
  const g = clone(seed)
  g.nodes.push({ id: 'solo-concept', label: '혼자 있는 개념', type: 'concept' })
  g.lint = lint || [
    { id: 'shared_name:1', kind: 'shared_name', subject: a, refs: [b], detail: 'x' },
    { id: 'orphan:2', kind: 'orphan', subject: 'solo-concept', refs: ['solo-concept'], detail: 'x' },
    { id: 'missing_ref:3', kind: 'missing_ref', subject: 'no-such-concept', refs: ['also-missing'], detail: 'x' },
  ]
  return Object.assign(g, extra)
}
const open = (body) => byTest(body, 'ontology-log-toggle')[0].props.onclick({ stopPropagation() {} })

test('link only for a concept that exists and has a place in the window; the others stay plain rows', async t => {
  const { body } = fixture(t, { ...lintGraph(), windowLog: true }); await settled()
  open(body)
  const rows = body.find(e => e.props?.data?.kind === 'lint')
  assert.equal(rows.length, 3)
  const links = byTest(body, 'ontology-lint-go')
  assert.equal(links.length, 1)
  assert.equal(links[0].parent, rows[0]); assert.equal(links[0].tag, 'span'); assert.equal(links[0].props.role, 'link'); assert.equal(links[0].props.tabindex, '0'); assert.equal(links[0].props.class, 'egd-ontology-record-link')
  assert.equal(body.find(e => e.tag === 'button' && e.parent === rows[0]).length, 0, 'not a button')
  assert.equal(rows[0].textContent, rows[0].textContent.replace(/\s+$/, ''))
  assert.equal(rows[1].find(e => e.props?.role === 'link').length, 0)
  assert.equal(rows[2].find(e => e.props?.role === 'link').length, 0)
})

test('click and keyboard select the concept in the window, both ends get the record mark, the Desk is not touched', async t => {
  const { a, b } = pair()
  for (const press of ['click', 'Enter', ' ']) {
    const { card, body, deskCalls } = fixture(t, { ...lintGraph(), windowLog: true }, 60); await settled()
    open(body)
    const [link] = byTest(body, 'ontology-lint-go')
    const before = deskCalls.length
    if (press === 'click') link.props.onclick({ stopPropagation() {}, preventDefault() {} }); else link.props.onkeydown({ key: press, stopPropagation() {}, preventDefault() {} })
    assert.equal(card._ontologyState.selectedConceptId, a, press)
    assert.equal(deskCalls.length, before, 'no Desk camera / card call')
    const marked = body.find(e => e.marks.has('egd-ontology-record-mark'))
    assert.ok(marked.length >= 1); assert.ok(marked.every(e => e.dataset.recordMark === 'recorded'))
    assert.ok(marked.some(e => e.dataset.refId === card._ontologyState.selectedRefId))
    await new Promise(r => setTimeout(r, 120))
    assert.equal(body.find(e => e.marks.has('egd-ontology-record-mark')).length, 0, 'the mark ends after the moment')
  }
  const { body } = fixture(t, { ...lintGraph(), windowLog: true }); await settled(); open(body)
  const other = byTest(body, 'ontology-lint-go')[0]
  other.props.onkeydown({ key: 'a', stopPropagation() {}, preventDefault() {} })
  assert.equal(body.find(e => e.marks.has('egd-ontology-record-mark')).length, 0, 'other keys do nothing')
  assert.notEqual(a, b)
})

test('a finding of another kind selects without the pair mark', async t => {
  const { a } = pair()
  const g = lintGraph({ windowLog: true }, [{ id: 'orphan:9', kind: 'orphan', subject: a, refs: [a], detail: 'x' }])
  const { card, body } = fixture(t, g); await settled(); open(body)
  byTest(body, 'ontology-lint-go')[0].props.onclick({ stopPropagation() {}, preventDefault() {} })
  assert.equal(card._ontologyState.selectedConceptId, a)
  assert.equal(body.find(e => e.marks.has('egd-ontology-record-mark')).length, 0)
})

test('flag off (no graph.lint): no lint rows, no links, nothing extra', async t => {
  const g = lintGraph({ windowLog: true }); delete g.lint
  const { body } = fixture(t, g); await settled()
  assert.equal(byTest(body, 'ontology-lint-go').length, 0)
  assert.equal(body.find(e => e.props?.data?.kind === 'lint').length, 0)
})

test('static: the link reuses the quiet link and the window select path; no Desk call and no new words', () => {
  const src = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8')
  const part = src.split('function lintGoOccurrence')[1].split('// Round l (L109)')[0]
  assert.match(part, /selectOntologyOccurrence\(localState, model, target\.refId\)/)
  assert.doesNotMatch(part, /focusCanvasCard|revealPlacedCanvasCard|raiseCardZ|camera|[가-힣]/)
  assert.match(src, /recordQuietLink\(item\.subjectName, item\.text, 'ontology-lint-go'/)
  assert.equal((src.match(/ONTOLOGY_LINT_TEXT = Object\.freeze/g) || []).length, 1)
})

test('off identity: every base line of the surface file (except the one lint row line) is still there, in order; the additions are only the lint-go lines', t => {
  let base
  try { base = execGitSyncCached(['show', 'bd306cdd:apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs'], { cwd: new URL('.', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('base commit not in this checkout') }
  // Round o (Main, after merging): the lane's own commit, not the merged tree (CONFLICTVIS changes this file too)
  let nowText; try { nowText = execGitSyncCached(['show', 'db21ab79:apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs'], { cwd: new URL('.', import.meta.url), encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('lane commit not in this checkout') }
  const now = nowText.split('\n')
  const changed = line => line.includes("el('strong', {}, item.kindLabel), ' ', el('span', {}, item.text)));")
  let at = 0
  for (const line of base.split('\n')) {
    if (changed(line)) continue
    const found = now.indexOf(line, at)
    assert.notEqual(found, -1, `missing base line: ${line.slice(0, 80)}`)
    at = found + 1
  }
  const added = now.filter(line => !base.includes(line + '\n') && line.trim())
  assert.ok(added.length <= 40, `only the lint-go lines were added (${added.length})`)
})
