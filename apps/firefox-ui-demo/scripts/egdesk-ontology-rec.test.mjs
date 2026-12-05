import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lintOntologyGraph } from '../helper/egdesk-ontology-lint.mjs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Round p batch 4, lane ONTOREC (philosophy P10, P15, P17). The Agent-only list reads like the window log (a fact row ends with its value, a replaced fact rests quieter) and the lint
// does not call a replaced fact or a fact about the same thing a duplicate name. Fake elements, made-up facts shaped like the real 32GB then 64GB data.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n')
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'
const BASE = 'd1df259c', LANE = 'lane/p4-ontorec'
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
  const spy = name => () => { deskCalls.push(name); return name === 'raiseCardZ' ? 1 : null }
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
const agentRows = body => byTest(body, 'ontology-agent-records')[0].children.filter(e => e instanceof Element && e.props?.role === 'listitem')
const scope = { agentProfileId: 'agent-1', agentLabel: null }
const nodeOf = (id, extra) => ({ id, label: id, aliases: [], relations: {}, relationEdges: [], ...extra })
function graphOf({ replaced = true } = {}) {
  const g = clone(seed)
  g.nodes.push(nodeOf('ram', { type: 'concept_handle', label: 'RAM · 이름 없는 Agent 전용', scope }),
    nodeOf('fact-ram-old', { type: 'fact', about: 'ram', label: 'RAM · 사실 · 이름 없는 Agent 전용', value: '회사 서버 메모리는 32GB야', scope, ...(replaced ? { supersededBy: 'fact-ram-new', supersededAt: '2026-01-01T00:00:00.000Z' } : {}) }),
    nodeOf('fact-ram-new', { type: 'fact', about: 'ram', label: 'RAM · 사실 · 이름 없는 Agent 전용', value: '회사 서버 메모리는 64GB야', scope }),
    nodeOf('fact-long', { type: 'fact', about: 'ram', label: 'x', value: 'g'.repeat(200), scope }),
    nodeOf('fact-nov', { type: 'fact', about: 'ram', label: '라벨만', scope }))
  return g
}

test('agent list: two replaced/current facts read differently and only the replaced one is quiet', async t => {
  const { body } = fixture(t, graphOf()); await settled()
  const rows = agentRows(body), by = id => rows.find(r => r.dataset.recordId === id)
  assert.match(by('fact-ram-old').textContent, /32GB야$/); assert.match(by('fact-ram-new').textContent, /64GB야$/)
  assert.notEqual(by('fact-ram-old').textContent, by('fact-ram-new').textContent)
  assert.match(by('fact-ram-old').className, /egd-ontology-agent-record-superseded/); assert.equal(by('fact-ram-old').dataset.conflict, 'superseded'); assert.equal(by('fact-ram-old').props.tabindex, '0')
  assert.doesNotMatch(by('fact-ram-new').className, /superseded/); assert.equal(by('fact-ram-new').dataset.conflict, undefined)
  assert.doesNotMatch(by('ram').className, /superseded/); assert.equal(by('ram').textContent, '이름 없는 Agent 전용 RAM')
})

test('agent list: the detail is the value cut at 120, else the label; no supersededBy in the graph means no fade', async t => {
  const { body } = fixture(t, graphOf({ replaced: false })); await settled()
  const rows = agentRows(body), by = id => rows.find(r => r.dataset.recordId === id)
  assert.ok(rows.every(r => !/superseded/.test(r.className) && r.dataset.conflict === undefined))
  assert.ok(by('fact-long').textContent.endsWith('g'.repeat(119) + '…'))
  assert.ok(by('fact-nov').textContent.endsWith('라벨만'))
})

test('agent list: a graph without scoped nodes draws no list', async t => {
  const { body } = fixture(t, clone(seed)); await settled()
  assert.equal(byTest(body, 'ontology-agent-records').length, 0)
})

test('the canonical look fades the replaced Agent-only row with the focus/hover restore pair, inside the look, before REVEAL', () => {
  const css = read(CSS_REL), b = css.indexOf('/* EGD-DESIGN-V9-ONTOREC-BEGIN */'), e = css.indexOf('/* EGD-DESIGN-V9-ONTOREC-END */')
  assert.ok(b > 0 && e > b && css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */') > e)
  const block = css.slice(b, e)
  for (const sel of block.split('{').slice(0, -1).map(x => x.split('}').pop().trim()).filter(x => x && !x.startsWith('/*') && !x.startsWith('@'))) assert.ok(sel.startsWith(':root.egd-design-virtual'), sel)
  assert.match(block, /\.egd-ontology-agent-record-superseded \{\s*opacity: 0\.5;/)
  assert.match(block, /superseded:is\(:hover, :focus, :focus-visible, :focus-within\) \{\s*opacity: 1;/)
  assert.doesNotMatch(block, /#[0-9a-f]{3,6}\b|rgb\(/i)
})

test('lint: a replaced fact and its replacement are not a name overlap', () => {
  const g = graphOf()
  g.edges = []
  g.nodes = g.nodes.filter(n => n.id !== 'fact-long' && n.id !== 'fact-nov')
  const shared = lintOntologyGraph(g).findings.filter(f => f.kind === 'shared_name')
  assert.deepEqual(shared.map(f => f.refs), [], 'the replaced 32GB fact is history')
  const g2 = graphOf({ replaced: false }); g2.nodes = g2.nodes.filter(n => n.id !== 'fact-long' && n.id !== 'fact-nov')
  assert.deepEqual(lintOntologyGraph(g2).findings.filter(f => f.kind === 'shared_name').map(f => f.refs), [['fact-ram-new', 'fact-ram-old']], 'two live facts with one name stay a finding')
})

test('lint: a fact named like the thing it is about is that thing\'s note; two real concepts with one name stay a finding', () => {
  const g = { nodes: [nodeOf('tau', { label: 'Tau Gears', type: 'concept_handle' }), nodeOf('fact-tau', { label: 'Tau Gears', type: 'fact', about: 'tau' })], edges: [{ id: 'e', source: 'fact-tau', target: 'tau', relation: 'about' }], snapshots: [], occurrences: [], referenceEdges: [] }
  assert.deepEqual(lintOntologyGraph(g).findings.filter(f => f.kind === 'shared_name'), [])
  g.nodes.push(nodeOf('tau2', { label: 'tau gears', type: 'concept_handle' }))
  assert.deepEqual(lintOntologyGraph(g).findings.filter(f => f.kind === 'shared_name').map(f => f.refs), [['tau', 'tau2']])
  const h = { nodes: [nodeOf('a', { label: 'N' }), nodeOf('b', { label: 'N' })], edges: [], snapshots: [], occurrences: [], referenceEdges: [] }
  assert.equal(lintOntologyGraph(h).findings.filter(f => f.kind === 'shared_name').length, 1)
})

function outsideEquals(rel, strip, allowAdded, allowChangedBase = () => false) {
  let base, lane
  try {
    const show = ref => execGitSyncCached(['show', `${ref}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n')
    base = show(BASE); lane = show(LANE)
  } catch { return null }
  const baseLines = base.split('\n'), laneLines = strip(lane).split('\n')
  let at = 0
  for (const line of baseLines) {
    if (allowChangedBase(line)) continue
    const found = laneLines.indexOf(line, at)
    assert.notEqual(found, -1, `${rel}: missing base line: ${line.slice(0, 90)}`)
    at = found + 1
  }
  const added = laneLines.filter(line => !baseLines.includes(line) && line.trim())
  for (const line of added) assert.ok(allowAdded(line), `${rel}: unexpected added line: ${line.slice(0, 120)}`)
  return true
}
const cutBlock = (text, a, b) => { const i = text.indexOf(a), j = text.indexOf(b); return i < 0 || j < i ? text : text.slice(0, i) + text.slice(j + b.length) }

const cutSection = (text, a, b) => cutBlock(text, a, b)
test('off identity vs base: surface module outside the marked section and the three hook lines', t => {
  let base, lane
  try { const show = ref => execGitSyncCached(['show', `${ref}:./${ONT_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); base = show(BASE); lane = show(LANE) } catch { t.skip('base or lane commit not in this checkout'); return }
  let back = cutBlock(lane, '  // EGD-DESIGN-V9-ONTOREC-JS-BEGIN', '  // EGD-DESIGN-V9-ONTOREC-JS-END\n')
  const hooks = [
    ["      const marks = typeof agentRecordFactMarks === 'function' ? agentRecordFactMarks(node, title) : {};\n      return { id: String(node.id ?? ''), title: marks.title ?? title, tag, text: typeof node.summary === 'string' ? node.summary : '', ...(marks.superseded ? { superseded: true } : {}) };", "      return { id: String(node.id ?? ''), title, tag, text: typeof node.summary === 'string' ? node.summary : '' };"],
    ["class: row.superseded ? 'egd-ontology-agent-record egd-ontology-agent-record-superseded' : 'egd-ontology-agent-record', role: 'listitem', data: row.superseded ? { recordId: row.id, conflict: 'superseded' } : { recordId: row.id }, title: row.text, ...(row.superseded ? { tabindex: '0' } : {}) },", "class: 'egd-ontology-agent-record', role: 'listitem', data: { recordId: row.id }, title: row.text },"]]
  for (const [a, b] of hooks) { assert.ok(back.includes(a)); back = back.replace(a, b) }
  assert.equal(back, base)
})
test('off identity vs base: CSS outside the one block equals base; lint changes only the name-overlap loop', t => {
  let base, lane, lintBase, lintLane
  try { const show = (ref, rel) => execGitSyncCached(['show', `${ref}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); base = show(BASE, CSS_REL); lane = show(LANE, CSS_REL); lintBase = show(BASE, 'helper/egdesk-ontology-lint.mjs'); lintLane = show(LANE, 'helper/egdesk-ontology-lint.mjs') } catch { t.skip('base or lane commit not in this checkout'); return }
  assert.equal(cutBlock(lane, '/* EGD-DESIGN-V9-ONTOREC-BEGIN */', '/* EGD-DESIGN-V9-ONTOREC-END */\n\n'), base)
  const cut = s => s.slice(0, s.indexOf('  // 3. one alias')) + s.slice(s.indexOf('  const findings = ['))
  assert.equal(cut(lintLane), cut(lintBase))
})
test('hygiene: no em dash, no personal path in the added lines', () => {
  for (const rel of [CSS_REL, ONT_REL, 'helper/egdesk-ontology-lint.mjs']) {
    const t = read(rel), pick = (a, b) => t.slice(t.indexOf(a), t.indexOf(b))
    const added = rel === CSS_REL ? pick('/* EGD-DESIGN-V9-ONTOREC-BEGIN */', '/* EGD-DESIGN-V9-ONTOREC-END */') : rel === ONT_REL ? pick('// EGD-DESIGN-V9-ONTOREC-JS-BEGIN', '// EGD-DESIGN-V9-ONTOREC-JS-END') : pick('// 3. one alias', 'const findings = [')
    assert.ok(added.length > 100, rel); assert.doesNotMatch(added, /\u2014|\/Users\//)
  }
  assert.doesNotMatch(readFileSync(new URL(import.meta.url), 'utf8').replace(/\\u2014/g, ''), /\u2014|\/Users\//)
})
