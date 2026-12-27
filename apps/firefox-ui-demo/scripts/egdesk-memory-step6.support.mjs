// The world of the two tests of step 6 of the memory (egdesk-memory-step6-*.test.mjs): the real stores and the real upkeep with an engine that answers what it is told to,
// and the real '기억' tab in a stand-in document that asks the real routes. No running app, no model and no window is touched.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { createAgentWikiHttpHandler, createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs'
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs'
import { createMemoryUpkeep } from '../helper/egdesk-memory-upkeep.mjs'
import { wikiOfEveryAgent } from '../helper/egdesk-wiki-agent-read.mjs'
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs'
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'

const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
export const PROFILE = 'a'.repeat(64), TOKEN = 'b'.repeat(64)
export const HOUR = 3_600_000

function conceptsOnly() {
  const g = structuredClone(seedGraph), docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}

export function world(t, { answers = [], names = {}, agentLabelOf = id => names[id] ?? null } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-step6-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => store.close())
  const wiki = createAgentWikiRuntime({ dataDir: dir })
  t.after(() => wiki.close())
  const root = path.join(dir, 'work')
  mkdirSync(root)
  const w = { dir, store, wiki, root, now: Date.now(), timers: [], words: new Map(), answers: [...answers] }
  let n = 0
  w.about = store.applyFactNote({ newConcept: { label: '대한물산', body: '거래처' }, label: '첫 메모', text: '대한물산은 부산에 있는 거래처예요', provenance: { confirmationId: 'seed', auto: true } }).thingId
  w.note = (text, { provenance = {}, ...extra } = {}) => store.applyFactNote({ aboutConceptId: w.about, label: '메모', text, ...extra,
    provenance: { confirmationId: `t-${++n}`, auto: true, turn: { conversationId: 'c-old', runId: `old-${n}`, answerId: `old-a${n}` }, ...provenance } }).nodeId
  w.node = id => store.readGraph().nodes.find(item => item.id === id)
  w.upkeep = createMemoryUpkeep({ dataDir: dir, store: () => store, wiki, now: () => w.now, resolveRoot: id => (id === 'root-1' ? root : null), readTurn: turn => w.words.get(turn.runId) ?? null,
    engine: async () => ({ status: 'ok', text: JSON.stringify(w.answers.shift() ?? { changes: [] }) }), agentLabelOf,
    setTimer: (fn, ms) => { const timer = { fn, ms, on: true, unref() {} }; w.timers.push(timer); return timer }, clearTimer: timer => { timer.on = false } })
  t.after(() => w.upkeep.close())
  w.sweep = async () => { w.now += 10_000; w.upkeep.sweepPending({ reason: 'startup' }); await w.upkeep.flush() }
  w.fire = async () => { const live = w.timers.filter(timer => timer.on); w.now += Math.max(0, ...live.map(timer => timer.ms)); for (const timer of live) { timer.on = false; timer.fn() } await w.upkeep.flush() }
  w.say = async text => {
    const runId = `run-${++n}`
    w.words.set(runId, text)
    w.upkeep.onTurnCompleted({ engineId: 'codex', engineProfileId: null, conversationId: 'c-new', runId, answerId: `a-${runId}`, clientThreadId: 'ui-c-new', requestId: `q-${runId}`, agentProfileId: null, text })
    await w.upkeep.flush()
  }
  w.history = (windowLog = true) => w.upkeep.history({ forPeople: true, windowLog })
  w.item = (id, windowLog = true) => w.history(windowLog).changes.flatMap(row => row.items).find(item => item.id === id)
  return w
}
export const replace = (value, quote, extra = {}) => ({ changes: [{ id: 'F1', op: 'replace', value, quote, ...extra }] })
export const only = (item, fields) => Object.fromEntries(fields.map(field => [field, item[field]]))
export async function ask(options, method, url, body = null) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN }, socket: { remoteAddress: '127.0.0.1' } })
  let out = null
  await handleOntologyHttp(req, new URL(url, 'http://127.0.0.1:39218'), { binding: { profileId: PROFILE, token: TOKEN }, send: (status, data) => { out = [status, data] }, ...options })
  return out
}

/** A document that keeps what is put into it, and the focus. Handlers are called as the window calls them. */
function standIn() {
  const doc = new EventTarget()
  function el(tag, props = {}, ...children) {
    const node = {
      ...props, tagName: tag.toUpperCase(), dataset: { ...props.data }, style: {}, children: [], isConnected: true,
      classList: { add() {}, remove() {}, toggle() {}, contains: name => props.class?.split(' ').includes(name) },
      addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [],
      querySelector(selector) { return [...this.walk()].find(item => item.classList.contains(selector.slice(1))) || null },
      replaceChildren(...items) { this.textContent = ''; this.append(...items) },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(item => item !== this) },
      setAttribute(name, value) { this[name] = value }, getAttribute(name) { return this[name] }, removeAttribute(name) { delete this[name] },
      closest: selector => (selector === '.egd-ontology-card' ? doc.card : null),
      focus() { doc.activeElement = this }, setSelectionRange() {},
      get textContent() { return this.children.map(item => item.textContent ?? item).join('') },
      set textContent(text) { if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = null; this.children = text ? [text] : [] },
      appendChild(item) { if (item && typeof item === 'object') item.parentNode = this; if (item != null) this.children.push(item); return item },
      append(...items) { items.flat().forEach(item => this.appendChild(item)) },
      *walk() { yield this; for (const item of this.children) if (item?.walk) yield* item.walk() },
      contains(item) { return [...this.walk()].includes(item) },
    }
    node.append(...children)
    return node
  }
  return { doc, el }
}
export const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve)) }

/**
 * The real memory window over a world(): its routes are answered by the real handlers. upkeep: another upkeep than the world's, null for a bridge without one.
 * everyAgent: the wiki of every Agent in one list (EGDESK_WIKI_AGENT_READ). hooks.before(method, path) may hold a request back or answer it.
 */
export async function memoryWindow(t, w, { upkeep = w.upkeep, everyAgent = false, windowLog = true, agentNames = {}, open = { viewMode: 'list' }, tab = true } = {}) {
  const { doc, el } = standIn(), cleanup = [], calls = [], hooks = {}, oldDocument = globalThis.document
  t.after(() => { globalThis.document = doc; cleanup.forEach(run => run()); if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument })
  const wikiHttp = createAgentWikiHttpHandler({ runtime: everyAgent ? wikiOfEveryAgent(w.wiki) : w.wiki, readBody: async req => req.body,
    send: (res, status, data) => Object.assign(res, { ok: status === 200, status, data: structuredClone(data) }) })
  async function fetchAgentWiki(route, { method = 'GET', body } = {}) {
    calls.push(`${method} ${route.split('?')[0]}`)
    const res = {}
    await wikiHttp({ method, body }, res, new URL(route, 'http://127.0.0.1:39218'))
    return res
  }
  t.mock.method(globalThis, 'fetch', async (url, { method = 'GET', body } = {}) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: PROFILE, token: TOKEN }) }
    const { pathname } = new URL(url)
    calls.push(`${method} ${pathname}`)
    const [status, data] = await hooks.before?.(method, pathname) ?? await ask({ store: w.store, mapV2: true, windowLog, ...(upkeep ? { upkeep } : {}) }, method, pathname, body ? JSON.parse(body) : null)
    return { ok: status === 200, status, headers: { get: () => PROFILE }, json: async () => structuredClone(data) }
  })
  globalThis.document = doc
  const content = el('div'), root = doc.card = el('div', {}, content)
  let shown = null
  const zone = createOntologyZone({ el, svgEl: el, fetchAgentWiki, allocCardSeq: () => 1, focusOpenSourceCard: () => shown, singletonSourceRef: () => ({}), resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    raiseCardZ: () => 1, focusCanvasCard() {}, revealPlacedCanvasCard() {}, syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true, agentName: id => agentNames[id] ?? null },
    spawnDeskWindowShell: () => ({ root, slots: { content, identity: el('div') }, onResize() {}, registerCleanup: run => cleanup.push(run) }) })
  const spawn = options => (shown = zone.spawnOntologyMapCard(options))
  spawn(open)
  await settle()
  const all = testid => [...root.walk()].filter(node => node.dataset.testid === testid)
  const one = (testid, text = null) => all(testid).find(node => text == null || node.textContent.includes(text))
  const press = async (testid, text = null) => {
    const node = typeof testid === 'string' ? one(testid, text) : testid
    assert.ok(node, `${testid} ${text ?? ''}: ${root.textContent}`)
    node.focus()
    node.onclick({ target: node })
    await settle()
  }
  if (tab) await press('ontology-view-tab-wiki')
  return { root, doc, zone, card: shown, spawn, all, one, press, calls, hooks, upkeepCalls: () => calls.filter(call => call.includes('/ontology/upkeep/')), state: () => shown._ontologyState._mapV2 }
}
