import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'

// Round p batch 3, lane CONFLICT2 (philosophy P10, P15, P17). In the ontology window's record list a record whose value was replaced rests quieter, and (flag EGDESK_ONTOLOGY_LOG_LINK,
// graph.logLink) its name is a quiet link to its fact: the window's own selection and camera, a ring once, the Desk untouched. Fake elements, fake fetch, made-up facts.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = v => JSON.parse(JSON.stringify(v))
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n')
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'
const BASE = 'd22e5323', LANE = 'lane/p3-conflict2'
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
const conceptId = () => seed.occurrences.find(o => o.timeSlice === 'present' && o.parentRef).conceptId
const noteEntry = (changeId, factId, at, cid) => ({ changeId, kind: 'fact_note', at, subjectId: cid, aboutConceptId: cid, provenance: { scope: 'agent', confirmedByPerson: true },
  added: [{ collection: 'nodes', key: factId, record: { id: factId, type: 'fact', about: cid, label: factId, value: factId, scope: { agentLabel: '이름 없는 Agent' } } }], changes: [] })
// the 32GB then 64GB case: the older value is replaced by the newer one
function graphOf({ logLink = true, replaced = true } = {}) {
  const cid = conceptId(), g = clone(seed)
  g.windowLog = true
  if (logLink) g.logLink = true
  const scope = { agentLabel: '이름 없는 Agent' }
  g.nodes.push({ id: 'fact-old', type: 'fact', about: cid, label: '옛 값', value: '옛 값', scope, ...(replaced ? { supersededBy: 'fact-new', supersededAt: '2026-01-01T00:00:00.000Z' } : {}) },
    { id: 'fact-new', type: 'fact', about: cid, label: '새 값', value: '새 값', scope })
  g.membrainLog = [noteEntry('chg-1', 'fact-old', '2026-01-01T00:00:00.000Z', cid), noteEntry('chg-2', 'fact-new', '2026-01-01T00:01:00.000Z', cid)]
  return g
}
const openLog = body => byTest(body, 'ontology-log-toggle')[0].props.onclick({ stopPropagation() {} })
const logRows = body => byTest(body, 'ontology-log-list')[0].children.filter(e => e instanceof Element && e.props?.role === 'listitem')
const ev = (extra = {}) => ({ stopPropagation() {}, preventDefault() {}, ...extra })
// newest first: [0] is the current value (chg-2), [1] the replaced one (chg-1)

test('a replaced record is marked superseded from the graph, the current one is not', async t => {
  const { body } = fixture(t, graphOf()); await settled(); openLog(body)
  const [now, old] = logRows(body)
  assert.equal(now.dataset.changeId, 'chg-2'); assert.equal(old.dataset.changeId, 'chg-1')
  assert.match(old.className, /egd-ontology-window-log-row-superseded/); assert.equal(old.dataset.conflict, 'superseded')
  assert.doesNotMatch(now.className, /superseded/); assert.equal(now.dataset.conflict, undefined)
})

test('no replacement in the graph: no row is marked (the mark comes from data only)', async t => {
  const { body } = fixture(t, graphOf({ replaced: false })); await settled(); openLog(body)
  assert.ok(logRows(body).every(r => !/superseded/.test(r.className) && r.dataset.conflict === undefined))
})

test('with the link flag each row name is a quiet link (role=link, tabindex 0, a span, not a button)', async t => {
  const { body } = fixture(t, graphOf()); await settled(); openLog(body)
  const links = byTest(body, 'ontology-log-link')
  assert.equal(links.length, 2)
  for (const link of links) { assert.equal(link.tag, 'span'); assert.equal(link.props.role, 'link'); assert.equal(link.props.tabindex, '0'); assert.equal(link.props.class, 'egd-ontology-record-link') }
  assert.deepEqual(links.map(l => l.dataset.factId), ['fact-new', 'fact-old'])
  assert.equal(body.find(e => e.tag === 'button' && logRows(body).includes(e.parent) && e.props?.data?.testid !== 'ontology-log-revert').length, 0)
})

test('click, Enter and Space select the fact\'s concept inside the window, centre its own camera, ring once; the Desk is not touched', async t => {
  for (const press of ['click', 'Enter', ' ']) {
    const { card, body, deskCalls } = fixture(t, graphOf(), 60); await settled(); openLog(body)
    const state = card._ontologyState
    state.cameraByCell = { 'present:virtual': { x: 90, y: -40, zoom: 1.6 } }
    const before = deskCalls.length
    const link = byTest(body, 'ontology-log-link').find(l => l.dataset.factId === 'fact-old')
    if (press === 'click') link.props.onclick(ev()); else link.props.onkeydown(ev({ key: press }))
    assert.equal(state.selectedConceptId, conceptId(), press)
    assert.equal(deskCalls.length, before, 'no Desk camera or card call')
    const cams = Object.values(state.cameraByCell)
    assert.ok(cams.some(c => c.x === 0 && c.y === 0), 'the graph view of this window is centred')
    assert.ok(cams.every(c => c.zoom === 1.6 || c.zoom === 1), 'zoom not rewritten')
    const marked = body.find(e => e.marks.has('egd-ontology-record-mark'))
    assert.ok(marked.some(e => e.dataset.refId === state.selectedRefId), 'the concept box rings')
    assert.ok(marked.some(e => e.dataset.factId === 'fact-old'), 'the fact row rings')
    await new Promise(r => setTimeout(r, 120))
    assert.equal(body.find(e => e.marks.has('egd-ontology-record-mark')).length, 0, 'the ring ends')
  }
  const { card, body } = fixture(t, graphOf()); await settled(); openLog(body)
  byTest(body, 'ontology-log-link')[0].props.onkeydown(ev({ key: 'a' }))
  assert.equal(body.find(e => e.marks.has('egd-ontology-record-mark')).length, 0, 'other keys do nothing')
  assert.equal(card._ontologyState.mark, undefined)
})

test('after the click the fact list shows both values: the replaced one superseded, the fact row carries its id', async t => {
  const { body } = fixture(t, graphOf()); await settled(); openLog(body)
  byTest(body, 'ontology-log-link')[1].props.onclick(ev())
  const rows = byTest(body, 'ontology-facts')[0].find(e => /egd-ontology-window-log-fact\b/.test(e.className))
  assert.deepEqual(new Set(rows.map(r => r.dataset.factId)), new Set(['fact-old', 'fact-new']))
  assert.match(rows.find(r => r.dataset.factId === 'fact-old').className, /fact-superseded/)
})

test('flag off (graph without logLink): no link, no data attribute, the name is a plain span as before; the fade still comes from data', async t => {
  const { body } = fixture(t, graphOf({ logLink: false })); await settled(); openLog(body)
  assert.equal(byTest(body, 'ontology-log-link').length, 0)
  assert.equal(body.find(e => e.props?.role === 'link').length, 0)
  assert.equal(body.find(e => e.dataset?.factId !== undefined).length, 0)
  assert.match(logRows(body)[1].className, /superseded/)
})

test('a row whose fact is gone from the graph (reverted) or whose concept has no place is a plain row', async t => {
  const g = graphOf(); g.nodes = g.nodes.filter(n => n.id !== 'fact-old')
  const a = fixture(t, g); await settled(); openLog(a.body)
  assert.deepEqual(byTest(a.body, 'ontology-log-link').map(l => l.dataset.factId), ['fact-new'])
  const h = graphOf(); h.nodes.find(n => n.id === 'fact-new').about = 'no-such-concept'; h.nodes.find(n => n.id === 'fact-old').about = 'no-such-concept'
  const b = fixture(t, h); await settled(); openLog(b.body)
  assert.equal(byTest(b.body, 'ontology-log-link').length, 0)
})

test('static: the focus uses the window own selection and camera only; no Desk function, no new words in the section', () => {
  const src = read(ONT_REL)
  const part = src.split('// EGD-DESIGN-V9-CONFLICTLINK-JS-BEGIN')[1].split('// EGD-DESIGN-V9-CONFLICTLINK-JS-END')[0]
  assert.match(part, /selectOntologyOccurrence\(localState, model, target\.refId\)/)
  assert.match(part, /getOntologyCamera\(localState\)/)
  assert.doesNotMatch(part, /focusCanvasCard|revealPlacedCanvasCard|raiseCardZ|resolveCanvasCardPlacement|canvasCamera|viewport|[가-힣]/)
  assert.match(part, /recordQuietLink\(/)
  assert.doesNotMatch(part.replace(/^\s*\/\/.*$/gm, ''), /setTimeout|setInterval|requestAnimationFrame/, 'the section starts no timer of its own')
})

test('CSS: one block inside the look, before REVEAL; every selector under the root class; the fade names the keyboard focus; tokens only', () => {
  const css = read(CSS_REL)
  const b = css.indexOf('/* EGD-DESIGN-V9-CONFLICTLINK-BEGIN */'), e = css.indexOf('/* EGD-DESIGN-V9-CONFLICTLINK-END */'), reveal = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')
  const lookEnd = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */')
  assert.ok(b > 0 && e > b && css.split('EGD-DESIGN-V9-CONFLICTLINK-BEGIN').length === 2)
  assert.ok(e < reveal, 'before REVEAL'); assert.ok(lookEnd < 0 || e < lookEnd, 'inside the look')
  const block = css.slice(b, e)
  const rules = [...block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }))
  for (const r of rules) for (const s of r.sel.split(/,(?![^(]*\))/).map(x => x.trim()).filter(x => !x.startsWith('@'))) assert.ok(s.startsWith(':root.egd-design-virtual') || s.startsWith('@media'), s)
  const rest = rules.find(r => /opacity:\s*0\.5/.test(r.body)), wake = rules.find(r => /:is\([^)]*:hover[^)]*:focus-visible[^)]*:focus-within[^)]*\)/.test(r.sel) && /opacity:\s*1\b/.test(r.body))
  assert.doesNotMatch(rest.sel, /:not\(/, 'no pointer-only rest'); assert.ok(wake, 'hover, keyboard focus and focus inside bring it back to full'); assert.ok(wake.sel.startsWith(rest.sel))
  assert.match(block, /data-egd-motion="reduce"/)
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(|[가-힣]|\u2014/)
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

test('off identity vs base: surface module outside the marked section and the guarded hook lines', t => {
  const ok = outsideEquals(ONT_REL, text => cutBlock(text, '  // EGD-DESIGN-V9-CONFLICTLINK-JS-BEGIN', '  // EGD-DESIGN-V9-CONFLICTLINK-JS-END\n'),
    line => /logLink/.test(line), line => line.includes("el('span', {}, [row.target, row.detail].filter(Boolean).join(' · ')), ' ',"))
  if (!ok) t.skip('base or lane commit not in this checkout')
})
test('off identity vs base: CSS outside the one block equals base', t => {
  const ok = outsideEquals(CSS_REL, text => cutBlock(text, '/* EGD-DESIGN-V9-CONFLICTLINK-BEGIN */', '/* EGD-DESIGN-V9-CONFLICTLINK-END */\n\n'), () => false)
  if (!ok) t.skip('base or lane commit not in this checkout')
})
test('off identity vs base: bridge and http only gain the new flag lines', t => {
  const allowed = line => /logLink|LOG_LINK|CONFLICT2/.test(line) || /^\s*lint: \(\) => process\.env\.EGDESK_ONTOLOGY_LINT === 'on',$/.test(line)
  const changedBase = line => /lint: \(\) => process\.env\.EGDESK_ONTOLOGY_LINT === 'on' \}\)$/.test(line) || /boardMembershipTalk = null, lint = null, showTalk/.test(line) || /boardMembershipTalk, lint, showTalk/.test(line) || line.includes('send(200, recordLinks ? { ...linted, recordLinks: true } : linted,')
  const a = outsideEquals('helper/egdesk-ontology-http.mjs', x => x, line => allowed(line) || /logLink = null, showTalk|lint, logLink|memoTalk, logLink/.test(line) || /send\(200, recordLinks \? \{ \.\.\.linkedBody/.test(line), changedBase)
  const b = outsideEquals('helper/codex-bridge-server.mjs', x => x, allowed, changedBase)
  if (!a || !b) t.skip('base or lane commit not in this checkout')
})
test('hygiene: no em dash, no personal path in the added files', () => {
  for (const rel of [CSS_REL, ONT_REL]) {
    const section = read(rel).split('\n').filter(l => /CONFLICT2|CONFLICTLINK|logLink/.test(l)).join('\n')
    assert.doesNotMatch(section, /\u2014|\/Users\//)
  }
  assert.doesNotMatch(readFileSync(new URL(import.meta.url), 'utf8').replace(/\\u2014/g, ''), /\u2014|\/Users\//)
})
