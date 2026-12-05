import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'
import * as TalkFx from '../overlay/resources/EGDeskTalkFx.sys.mjs'

// Round o, lane CONFLICTVIS (philosophy P17: show the result, do not explain). The ontology window draws what lane ONTOCONFLICT records:
// a replaced fact faded behind the current one, two contradicting facts side by side joined by a dashed line, one short mark on a new pair.
// Fake elements, fake fetch, made-up facts. No new words.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const here = name => new URL(name, import.meta.url)
const seedGraph = JSON.parse(readFileSync(here('../overlay/resources/ontology/graph.json'), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n')
const css = read(CSS_REL), ont = read(ONT_REL)
class Element {
  constructor(tag, props = {}, children = []) { this.tag = tag; this.props = props; this.className = props.class || ''; this.style = { setProperty() {}, removeProperty() {}, ...(typeof props.style === 'object' ? props.style : {}) }; this.dataset = { ...(props.data || {}) }; this.clientWidth = 800; this.clientHeight = 560
    this.children = []; this.parent = null; this.listeners = {}; this.marks = new Set(); this.attrs = {}
    this.classList = { add: name => this.marks.add(name), remove: name => { this.marks.delete(name); this.className = String(this.className).split(' ').filter(c => c !== name).join(' ') }, contains: name => this.marks.has(name) || String(this.className).split(' ').includes(name) }; this.append(...children) }
  append(...children) { for (const child of children) if (child != null) this.appendChild(child) }
  appendChild(child) { if (child instanceof Element) child.parent = this; this.children.push(child); return child }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  getBoundingClientRect() { return { width: 800, height: 560, left: 0, top: 0, right: 800, bottom: 560 } }
  setAttribute(k, v) { this.attrs[k] = v }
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
function windowFixture(t, graph) {
  const oldFetch = globalThis.fetch, oldDocument = globalThis.document
  globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json') ? response(200, { version: 1, ...binding }) : response(200, graph))
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const identity = new Element('div'), body = new Element('div'), root = new Element('div'), cleanup = []
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup(fn) { cleanup.push(fn) } }
  const svg = (tag, props = {}, ...children) => { const node = new Element(tag, props, children); if (props.onclick) node.listeners.click = props.onclick; return node }
  const el = (tag, props = {}, ...children) => { const node = new Element(tag, props || {}, children); for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on') && typeof v === 'function') node.listeners[k.slice(2)] = v; return node }
  const zone = createOntologyZone({ ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1, resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: svg, syncOntologyPresentationState() {} })
  const card = zone.spawnOntologyMapCard()
  const fakeDocument = globalThis.document
  t.after(() => { globalThis.document = fakeDocument; cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDocument })
  return { card, body }
}
const byTest = (body, id) => body.find(e => e.props?.data?.testid === id)
const concept = () => seedGraph.occurrences.find(o => o.timeSlice === 'present' && o.parentRef)?.conceptId || seedGraph.occurrences[0].conceptId
function facts(cid, { replaced = false, disagree = false } = {}) {
  const g = clone(seedGraph)
  g.windowLog = true
  g.nodes.push({ id: 'fact-old', type: 'fact', about: cid, label: '옛 값', value: '옛 값', ...(replaced ? { supersededBy: 'fact-new', supersededAt: '2026-01-01T00:00:00.000Z' } : {}) },
    { id: 'fact-new', type: 'fact', about: cid, label: '새 값', value: '새 값' },
    { id: 'fact-x', type: 'fact', about: cid, label: '갑 값', value: '갑 값' }, { id: 'fact-y', type: 'fact', about: cid, label: '을 값', value: '을 값' })
  g.edges = [...(g.edges || [])]
  if (replaced) g.edges.push({ id: 'fact-new:supersedes:fact-old', source: 'fact-new', target: 'fact-old', relation: 'supersedes', kind: 'supersedes' })
  if (disagree) g.edges.push({ id: 'fact-y:contradicts:fact-x', source: 'fact-y', target: 'fact-x', relation: 'contradicts', kind: 'contradicts' })
  return g
}
async function open(t, graph) {
  const f = windowFixture(t, graph); await settled()
  f.card._ontologyState.pendingConceptId = concept(); f.card._ontologyRender()
  return f
}
const rowsOf = body => byTest(body, 'ontology-facts')[0].find(e => /\begd-ontology-window-log-fact\b/.test(e.className))
const rowOf = (body, text) => rowsOf(body).find(r => r.textContent.includes(text))
const dump = node => node instanceof Element ? { tag: node.tag, cls: node.className, data: node.dataset, kids: node.children.map(dump) } : node

test('a superseded fact is faded right behind the one that replaced it, still in the list and readable by focus', async t => {
  const { body } = await open(t, facts(concept(), { replaced: true }))
  const rows = rowsOf(body).map(r => r.textContent.slice(0, 3))
  assert.equal(rows.length, 4, 'nothing is removed')
  assert.ok(rows.indexOf('옛 값') === rows.indexOf('새 값') + 1, 'right behind the current one')
  const old = rowOf(body, '옛 값'), now = rowOf(body, '새 값')
  assert.match(old.className, /egd-ontology-fact-superseded/); assert.equal(old.dataset.conflict, 'superseded'); assert.equal(old.attrs.tabindex, '0')
  assert.doesNotMatch(now.className, /superseded/); assert.equal(now.dataset.conflict, undefined)
  assert.equal(old.props.title, '옛 값', 'the value is still readable on hover')
  assert.equal(byTest(body, 'ontology-fact-pair').length, 0)
})

test('two contradicting facts stand side by side in one group with a dashed line between them', async t => {
  const { body } = await open(t, facts(concept(), { disagree: true }))
  const pairs = byTest(body, 'ontology-fact-pair')
  assert.equal(pairs.length, 1)
  const kids = pairs[0].children
  assert.equal(kids.length, 3)
  assert.equal(kids[1].props.data.testid, 'ontology-fact-contradicts'); assert.equal(kids[1].props['aria-hidden'], 'true'); assert.equal(kids[1].children.length, 0, 'a line, no words')
  assert.deepEqual([kids[0], kids[2]].map(k => k.dataset.conflict), ['contradicts', 'contradicts'])
  assert.deepEqual(new Set([kids[0].textContent, kids[2].textContent].map(x => x.slice(0, 3))), new Set(['갑 값', '을 값']))
  assert.equal(pairs[0].props.role, 'presentation')
})

test('marks come only from graph facts: no mark on the graph, no mark in the window (same DOM, flag off)', async t => {
  const plain = facts(concept())
  const unrelated = clone(plain); unrelated.edges.push({ id: 'u1', source: 'fact-new', target: 'fact-old', relation: 'about', kind: 'about' }) // another relation is not a mark
  const a = await open(t, plain), b = await open(t, unrelated)
  assert.deepEqual(dump(byTest(a.body, 'ontology-facts')[0]), dump(byTest(b.body, 'ontology-facts')[0]))
  const root = byTest(a.body, 'ontology-facts')[0]
  assert.equal(root.find(e => /conflict|superseded|disagree|fact-pair/.test(e.className)).length, 0)
  assert.ok(rowsOf(a.body).every(r => r.dataset.conflict === undefined && r.attrs.tabindex === undefined && r.children.length === 1 && typeof r.children[0] === 'string'))
  // the words of a fact do not decide anything: a value that says "replaced" is an ordinary row
  const words = clone(plain); words.nodes.find(n => n.id === 'fact-old').value = '대체됨 모순'
  const w = await open(t, words)
  assert.equal(w.body.find(e => /egd-ontology-fact-(superseded|disagree)/.test(e.className)).length, 0)
})

test('a new mark made while the window is open rings the pair once; what was there at the first look is not marked', async t => {
  const cid = concept()
  const timers = [], realSet = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length }
  t.after(() => { globalThis.setTimeout = realSet })
  const first = facts(cid, { replaced: true })
  const f = await open(t, first)
  assert.equal(f.body.find(e => /egd-ontology-conflict-change/.test(e.className) || e.marks.has('egd-ontology-conflict-change')).length, 0, 'the first look only remembers')
  f.card._ontologyGraph = facts(cid, { replaced: true, disagree: true }); f.card._ontologyRender()
  const marked = () => f.body.find(e => e.marks.has('egd-ontology-conflict-change') || /egd-ontology-conflict-change/.test(e.className))
  const got = marked()
  assert.ok(got.some(e => e.props?.data?.testid === 'ontology-fact-pair'), 'the new pair is marked')
  assert.ok(!got.some(e => /superseded/.test(e.className)), 'the old supersede is not marked again')
  const ring = timers.filter(x => x.ms <= 1300 && x.ms > 1000)
  assert.ok(ring.length >= 1, 'taken off by a timer of about the pulse time'); assert.ok(ring.every(x => x.ms <= TalkFx.TALKFX_PULSE_MS))
  f.card._ontologyRender(); assert.ok(marked().length > 0, 'a redraw inside the moment keeps the mark')
  const realNow = Date.now; Date.now = () => realNow() + 2000; t.after(() => { Date.now = realNow })
  ring[0].fn()
  assert.equal(f.body.find(e => /egd-ontology-conflict-change/.test(e.className)).length, 0, 'the mark is taken off')
  f.card._ontologyRender(); assert.equal(marked().length, 0, 'not marked again for the same pair')
  Date.now = realNow
  // a new supersede marks the pair of rows too
  f.card._ontologyGraph = (() => { const g = facts(cid, { replaced: true, disagree: true }); g.nodes.find(n => n.id === 'fact-x').supersededBy = 'fact-y'; g.edges.push({ id: 'fact-y:supersedes:fact-x', source: 'fact-y', target: 'fact-x', relation: 'supersedes' }); return g })()
  f.card._ontologyRender()
  assert.ok(f.body.find(e => /superseded/.test(e.className) && /egd-ontology-conflict-change/.test(e.className)).length === 1)
})

test('the mark time is the TALKFX pulse time, in the script and the stylesheet', () => {
  assert.match(ont, new RegExp(`const CONFLICT_MARK_MS = ${TalkFx.TALKFX_PULSE_MS};`))
  assert.ok(css.includes(`animation-duration: ${TalkFx.TALKFX_PULSE_MS}ms;`, css.indexOf('EGD-DESIGN-V9-CONFLICTVIS-BEGIN')))
})

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */'
const BEGIN = '/* EGD-DESIGN-V9-CONFLICTVIS-BEGIN */', END = '/* EGD-DESIGN-V9-CONFLICTVIS-END */'
test('the look: one marked block inside the look, before REVEAL, every selector under the root class, tokens only, paint only', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1)
  const b = css.indexOf(BEGIN), e = css.indexOf(END)
  assert.ok(css.indexOf(LOOK_BEGIN) < b && b < e && e < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL')
  const block = css.slice(b, e + END.length)
  assert.equal(css.split('CONFLICTVIS').length - 1, block.split('CONFLICTVIS').length - 1, 'nothing of the lane outside its block')
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '')
  const preludes = [...bare.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim()).filter(p => !p.startsWith('@keyframes') && !/^(0%|100%)/.test(p))
  assert.ok(preludes.length >= 8)
  for (const prelude of preludes) for (const sel of prelude.split(/,(?![^(]*\))/)) assert.ok(sel.trim().startsWith(':root.egd-design-virtual'), sel)
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'tokens only')
  assert.doesNotMatch(bare, /(?<![-\w])(?:margin|position|left|top|transform|content|visibility)\s*:/, 'paint only')
  assert.doesNotMatch(block, /\u2014/)
  assert.match(bare, /\.egd-ontology-fact-pair > \.egd-ontology-fact-contradicts \{[^}]*border-top: 2px dashed var\(--egd-warning-ink\)/)
  assert.match(bare, /\.egd-ontology-fact-superseded \{\s*opacity: 0\.5;/)
  assert.match(bare, /superseded:is\(:hover, :focus, :focus-within\) \{\s*opacity: 1;/, 'readable on hover or focus')
})

test('reduced motion: the mark stands still (the ring is unconditional, only the animation stops)', () => {
  const block = css.slice(css.indexOf(BEGIN), css.indexOf(END))
  assert.match(block, /:root\.egd-design-virtual\[data-egd-motion="reduce"\] \.egd-ontology-conflict-change \{ animation: none !important; \}/)
  const ring = block.slice(block.indexOf('.egd-ontology-fact-pair.egd-ontology-conflict-change {'))
  assert.match(ring, /^[^}]*outline: 2px solid var\(--egd-warning-ink\);/, 'the still ring is in the unconditional rule')
  assert.doesNotMatch(block, /prefers-reduced-motion/, 'the look keeps its one reduced-motion rule')
  assert.doesNotMatch(block, /no-preference/)
})

test('off identity (static, lane commit vs base bd306cdd): only the marked section, the hook lines and the facts row builder change in the ontology module', t => {
  const git = args => execGitSyncCached(args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n')
  let base, lane
  try { base = git(['show', `bd306cdd:./${ONT_REL}`]); lane = git(['show', `lane/o-conflictvis:./${ONT_REL}`]) } catch { return t.skip('base commit or lane commit not in this checkout') }
  const cut = text => text.replace(/  \/\/ EGD-DESIGN-V9-CONFLICTVIS-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-CONFLICTVIS-JS-END\n/g, '')
  const was = cut(base).split('\n'), now = cut(lane).split('\n')
  const kept = []; let from = 0
  for (const line of was) { const at = now.indexOf(line, from); if (at >= 0) { kept.push(line); from = at + 1 } }
  const removed = was.filter(line => !kept.includes(line) || false)
  assert.ok(removed.length <= 8, `base lines changed: ${removed.length}`)
  for (const line of removed) assert.match(line, /facts\.slice\(0, 5\)\.map|const row = el\('div', \{ role: 'listitem', class: 'egd-ontology-window-log-fact'|const asOf = factAsOfNode|if \(asOf\) row\.appendChild|return row;|^\s*\}\)\)\);$|const log = Array|\.\.\.\(factAsOf && entry && Number/)
})
