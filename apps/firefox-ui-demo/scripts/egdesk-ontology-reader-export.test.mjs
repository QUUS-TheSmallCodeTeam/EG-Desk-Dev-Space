import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs, { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { REPO_MARKERS } from '../../../plugins/egdesk-dev-wiki/src/readers.mjs'
import { bindHostObservation, capabilityWorkspace, inspectHookSettings, planCapabilityChange, probeCodexWikiHooks, projectWikiReaderGraph } from '../helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { createWikiReader } from '../helper/egdesk-ontology-wiki-reader.mjs'
import { buildOntologyWorldLoopModel, ONTOLOGY_HUMAN_MAP_TEXT } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { createOntologyReaderView, mountOntologyReaderPanel } from '../overlay/resources/surface/EGDeskSurfaceOntologyReader.mjs'
import { renderLocalMacSnapshot, renderWikiConversationSnapshot, renderWikiReaderDemo, renderWikiReaderSnapshot } from './egdesk-ontology-reader-export.mjs'

const T = ONTOLOGY_HUMAN_MAP_TEXT.reader
const exporter = fileURLToPath(new URL('./egdesk-ontology-reader-export.mjs', import.meta.url))
const first = '2025-03-04T05:06:07.123Z'
const last = '2025-03-04T05:06:07.456Z'

function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-export-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'checkout'), other = path.join(dir, 'other')
  const profiles = path.join(dir, 'ontology', 'profiles'), profile = 'b'.repeat(64)
  const folder = path.join(profiles, profile), dbPath = path.join(folder, 'ontology.sqlite')
  const dataDir = path.join(dir, 'app')
  for (const name of [root, other, folder, dataDir]) mkdirSync(name, { recursive: true, mode: 0o700 })
  const env = { EGDESK_DEV_WIKI_READER_ROOT: root, EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles,
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile, EGDESK_DATA_DIR: dataDir }
  const graph = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    wikiWorkspaces: [capabilityWorkspace(other), capabilityWorkspace(root)],
    originalPath: dbPath, privateText: 'envelope-canary', query: 'query-canary' }
  const save = (fill = () => {}) => {
    const store = openOntologyStore({ dbPath })
    try {
      store.importGraph(graph, { sourceDocuments: [{ path: 'source-canary.md', bytes: Buffer.from('archive-canary') }] })
      fill(store)
    } finally { store.close() }
  }
  return { dir, root, other, folder, dbPath, env, dataDir, graph, save }
}

// Construct valid evidence for three distinct subjects. Only one is public in this checkout.
function runtime(f, checkout, version, scoped = false) {
  const plan = planCapabilityChange(f.graph, {
    provider: 'nodejs', target: 'node', feature: 'runtime', version, environment: 'session',
    aspect: 'presence', kind: 'observation', source: 'runtime', layer: 'virtual', state: 'yes',
    timeSlice: 'present', sourceHash: 'd'.repeat(64), at: first,
  }, capabilityWorkspace(checkout))
  for (const { collection, record } of plan.added) {
    if (collection === 'nodes' && record.id === plan.id) {
      record.body = 'evidence-canary</script>'
      record.provenance = { path: f.dbPath, note: 'provenance-canary' }
      if (scoped) record.scope = { agentProfileId: 'agent-canary' }
    }
    f.graph[collection].push(record)
  }
}

// Read the JSON argument independently of the executable renderer and its copy constants.
function topics(html) {
  const data = html.match(/\)\(document,(\[.*?\]),\{"/)
  assert.ok(data, 'the standalone reader receives a JSON array')
  return JSON.parse(data[1])
}

test('the HTML contains only public display data for the pinned checkout and leaves the store unchanged', t => {
  const f = fixture(t)
  runtime(f, f.other, '24.7.1')
  runtime(f, f.root, '24.7.2', true)
  runtime(f, f.root, '24.7.3')
  f.save()
  const files = readdirSync(f.folder), bytes = readFileSync(f.dbPath)
  const html = renderWikiReaderSnapshot(f)
  assert.deepEqual(topics(html).map(topic => topic.label), ['Node.js 24.7.3'])
  assert.ok(!html.includes(f.dir))
  assert.ok(!/canary|24\.7\.[12]\b|[a-f0-9]{32}|capability-evidence\.|ontology\.sqlite/i.test(html))
  assert.ok(!/wikiWorkspaces?|sourceHash|membrainLog|originalPath|agentProfileId|privateText|payload_json/.test(html))
  for (const row of f.graph.occurrences) {
    for (const key of ['snapshotId', 'subjectId', 'refId', 'conceptId']) assert.ok(!html.includes(row[key]), key)
  }
  assert.ok(html.includes("default-src 'none'") && html.includes("form-action 'none'"))
  assert.ok(!/<script[^>]+\bsrc=|<link\b|@import\b|\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/i.test(html))
  assert.deepEqual(readdirSync(f.folder), files)
  assert.deepEqual(readFileSync(f.dbPath), bytes)
})

test('missing or mismatched pins, app storage and restricted or empty projections have no fallback', t => {
  const f = fixture(t)
  runtime(f, f.root, '24.7.3')
  f.save()
  for (const env of [{}, { ...f.env, EGDESK_DEV_WIKI_READER_ROOT: f.dataDir },
    { ...f.env, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'a'.repeat(64) }]) {
    assert.throws(() => renderWikiReaderSnapshot({ env, dataDir: f.dataDir }))
  }
  assert.throws(() => renderWikiReaderSnapshot({ env: f.env, dataDir: f.dir }))
  for (const restricted of [true, false]) {
    const other = fixture(t)
    if (restricted) {
      runtime(other, other.root, '24.7.3')
      other.graph.scope = { agentProfileId: 'agent-canary' }
    }
    other.save()
    assert.throws(() => renderWikiReaderSnapshot(other))
  }
})

function history(f, listing = null, earlier, providers = ['antigravity', 'codex'], arrange = parts => parts) {
  f.save(store => {
    const capture = (timeSlice, at, continuesFrom) => {
      const current = timeSlice === 'present'
      const part = (key, parentKey, provider, target, feature, version, source, hash) => ({
        key, parentKey, observation: { provider, target, feature, version, source, timeSlice, at,
          kind: 'observation', state: 'yes', layer: key === 'host' ? 'physical' : 'virtual',
          aspect: feature === 'hooks' ? 'declaration' : 'presence', sourceHash: hash.repeat(64),
          environment: source === 'device' ? 'device' : 'workspace' },
      })
      const hook = name => {
        if (!listing) return part(name, 'os', name, 'egdesk-dev-wiki', 'hooks', 'checkout', 'inspection', 'e')
        const settings = inspectHookSettings(name, f.root)
        assert.equal(settings.state, 'yes', name)
        return { key: name, parentKey: 'os',
          observation: bindHostObservation(current ? settings : { ...settings, timeSlice, at }, f.root) }
      }
      const stages = current && listing ? listing.records.map(observation => ({
        key: observation.aspect, parentKey: observation.aspect === 'presence' ? 'os' : 'presence', observation,
      })) : []
      return store.recordCapabilitySnapshot({
        subject: listing ? 'workspace-wiki-settings' : 'local-workspace',
        concept: 'development-workspace', layer: 'virtual', timeSlice,
        continuesFrom, expectedGraphHash: store.status().graphHash,
        parts: arrange([
          part('host', null, 'apple', 'mac15-4', 'computer', 'unversioned', 'device', 'a'),
          part('os', 'host', 'apple', 'macos', 'operating-system', current ? '14.3' : '14.2', 'device', current ? 'c' : 'b'),
          ...providers.filter(name => name === 'codex' || current || listing).map(hook), ...stages,
        ]),
      }, { root: f.root })
    }
    if (earlier) capture('past', earlier)
    const prior = capture('past', first)
    capture('present', listing?.at || last, prior.snapshotId)
  })
}

test('two observations in the same second keep exact instants, containment and explicit role links', t => {
  const f = fixture(t)
  history(f)
  const [topic] = topics(renderWikiReaderSnapshot(f))
  const [past, now] = topic.frames
  assert.deepEqual(topic.frames.map(frame => frame.at), [Date.parse(first), Date.parse(last)])
  assert.deepEqual(topic.columns.map(c => [c.slice, c.keys]), [['past', [past.key]], ['present', [now.key]], ['future', []]])
  assert.equal(now.basis, past.key)
  const [root, host, os, added, codex] = now.rows
  assert.deepEqual(now.rows.map(p => p.parentKey), [null, root.itemKey, host.itemKey, os.itemKey, os.itemKey])
  assert.deepEqual([host.layer, os.layer, os.label], ['physical', 'virtual', 'macOS 14.3'])
  assert.deepEqual([added.proof.engine, codex.proof.engine], ['Antigravity', 'Codex'])
  // The plugin declarations here are separate from workspace settings.
  assert.deepEqual(now.rows.slice(1).map(p => p.proof.role), ['host', 'os', '', ''])
  assert.equal(added.conceptId, codex.conceptId)
  assert.notEqual(added.itemKey, codex.itemKey)
  assert.deepEqual(new Set(now.continued.map(p => [p.kind, p.before, p.after])), new Set([
    ['continues_as', past.rows[1].itemKey, host.itemKey], ['continues_as', past.rows[3].itemKey, codex.itemKey],
  ]))
  assert.deepEqual(now.changes.map(p => [p.kind, p.before, p.after]), [
    ['reconfigured_as', past.rows[2].itemKey, os.itemKey], ['after', null, added.itemKey],
  ])
})

// Run the shipped script unchanged, with just the DOM operations it needs. No app or bridge globals.
class Element {
  constructor(tag) {
    this.tag = tag
    this.children = []
    this.dataset = {}
    this.style = { setProperty(name, value) { this[name] = value } }
    this.attrs = {}
    this.listeners = new Map()
  }
  append(...items) {
    for (const child of items) if (child instanceof Element) child.parentNode = this
    this.children.push(...items)
  }
  appendChild(node) {
    this.append(node)
    return node
  }
  before(node) {
    const siblings = this.parentNode.children
    node.parentNode = this.parentNode
    siblings.splice(siblings.indexOf(this), 0, node)
  }
  after(node) {
    node.remove()
    const siblings = this.parentNode.children
    node.parentNode = this.parentNode
    siblings.splice(siblings.indexOf(this) + 1, 0, node)
  }
  get nextElementSibling() {
    const siblings = this.parentNode?.children
    return siblings?.slice(siblings.indexOf(this) + 1).find(n => n instanceof Element) ?? null
  }
  getAttribute(key) { return this.attrs[key] ?? null }
  remove() {
    if (!this.parentNode) return
    this.parentNode.children = this.parentNode.children.filter(child => child !== this)
    this.parentNode = null
  }
  setPointerCapture(id) { this.captured = id }
  focus() { this.focused = true }
  scrollIntoView(options) { this.scrollRequest = options }
  getBoundingClientRect() {
    if (this.dataset.testid === 'ontology-reader-conversation-stop') {
      const [x, top, width, height] = boxes['ontology-reader-conversation-rail']
      const left = x + Number(this.dataset.position) * width / 7
      return { left, top, width: width / 7, height, right: left + width / 7, bottom: top + height }
    }
    // An offset 800 x 400 field, with the drop zone and time track below it.
    const [x, y, width, height] = boxes[this.dataset.role] || boxes[this.dataset.testid] || boxes[this.attrs.class]
    const left = x + 8 * parseFloat(this.style['--dx'] || 0)
    const top = y + 4 * parseFloat(this.style['--dy'] || 0)
    return { left, top, width, height, right: left + width, bottom: top + height }
  }
  set textContent(text) { this.children = text ? [text] : [] }
  get textContent() { return this.children.map(n => n.textContent ?? n).join('') }
  setAttribute(key, value) {
    this.attrs[key] = String(value)
    if (key === 'hidden') this.hidden = true
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(handler)
  }
  removeEventListener(type, handler) {
    const listeners = this.listeners.get(type)
    if (listeners) this.listeners.set(type, listeners.filter(fn => fn !== handler))
  }
  fire(type, init = {}) {
    const event = { type, target: this, currentTarget: this, stopPropagation() {}, preventDefault() { this.defaultPrevented = true },
      ...(typeof init === 'string' ? { key: init } : init) }
    for (const handler of this.listeners.get(type) || []) handler(event)
    return event
  }
}

const boxes = {
  // Simulate a dock whose fixed descendants start away from the viewport origin.
  'egd-reader-history-float': [107, 53, 136, 51],
  'ontology-reader-conversation-rail': [100, 150, 700, 64],
  'ontology-reader-field': [40, 20, 800, 400], 'ontology-reader-drop': [340, 430, 200, 50],
  'ontology-reader-folder': [860, 100, 120, 60], 'ontology-reader-slip': [860, 180, 120, 40],
  'ontology-reader-entry-pull': [80, 940, 640, 76],
  'ontology-reader-position': [80, 430, 240, 50],
  'egd-reader-check-empty': [680, 40, 120, 60],
  'egd-reader-track': [100, 510, 680, 30],
  'ontology-reader-dial': [80, 496, 720, 64], 'ontology-reader-history-target': [100, 430, 680, 50],
  'ontology-reader-history-receipt': [100, 600, 300, 80], 'ontology-reader-history-citation': [480, 600, 300, 80],
  host: [80, 308, 680, 84], os: [112, 236, 624, 68],
  codex: [144, 124, 216, 120], antigravity: [488, 140, 216, 104], claude: [712, 132, 100, 112],
  list: [256, 60, 184, 68], approval: [444, 64, 80, 60], activation: [528, 64, 80, 60],
}

function openSnapshot(html, { beforeMount, conversation = false, offline = T.offline } = {}) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.equal(scripts.length, 1)
  const script = scripts[0][1]
  for (const renderer of [createOntologyReaderView, mountOntologyReaderPanel]) {
    assert.ok(script.includes(renderer.toString()), renderer.name)
  }
  const main = new Element('main'), body = new Element('body')
  body.appendChild(main)
  const document = { body, querySelector: selector => selector === 'main' ? main : null,
    createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag) }
  beforeMount?.(document, main)
  runInNewContext(script, { document }, { timeout: 2000 })
  const practice = body.textContent.includes('연습용 예시')
  assert.ok(body.textContent.includes(practice ? '모든 시각과 수치는 예시예요' : offline))
  assert.ok(body.textContent.includes(T.readonly))
  if (!practice) assert.doesNotMatch(html, /mountPractice|연습용 예시|ontology-reader-practice/)
  return readerControls(main, body, conversation)
}

function readerControls(main, page = main, conversation = false) {
  const walk = node => node instanceof Element ? [node, ...node.children.flatMap(walk)] : []
  const all = name => walk(page).filter(node => node.dataset.testid === 'ontology-reader-' + name)
  const one = (name, predicate = () => true) => {
    const matches = all(name).filter(predicate)
    assert.equal(matches.length, 1, name)
    return matches[0]
  }
  if (conversation) one('conversation-tab')
  else assert.ok(walk(main).some(node => node.tag === 'svg'))
  one.all = all
  one.host = main
  return one
}

test('an offline projection distinguishes a source lost at capture from a missing subject', t => {
  const f = fixture(t)
  const dir = path.join(f.root, '.codex')
  mkdirSync(dir)
  const file = path.join(dir, 'hooks.json')
  const original = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command',
    command: '"/fixture/bin/egdesk-dev-wiki" hook SessionStart' }] }] } })
  writeFileSync(file, original)
  const checked = inspectHookSettings('codex', f.root)
  const proposal = planCapabilityChange(f.graph, checked, capabilityWorkspace(f.root))
  for (const { collection, record } of proposal.added) f.graph[collection].push(record)
  history(f)
  const read = () => openSnapshot(renderWikiReaderSnapshot(f))
  assert.equal(read().all('recheck').length, 0)
  writeFileSync(file, '{}')
  const saved = renderWikiReaderSnapshot(f)
  assert.ok(!saved.includes(checked.sourceHash))
  const one = openSnapshot(saved)
  assert.equal(one('recheck').textContent, T.savedPartial)
  one('dial').fire('keydown', 'Home')
  assert.equal(one('recheck').textContent, T.savedPartial)
  writeFileSync(file, original)
  assert.equal(read().all('recheck').length, 0)
  assert.equal(openSnapshot(saved)('recheck').textContent, T.savedPartial)
})

test('closing the proof waits for native dispatch and cannot hide a newer selection', t => {
  const f = fixture(t)
  history(f)
  const one = openSnapshot(renderWikiReaderSnapshot(f))
  one('evidence').fire('click')
  const sheet = one('origin'), queue = []
  sheet.ownerDocument = { defaultView: { requestAnimationFrame: fn => queue.push(fn) } }
  one('origin-close').fire('click')
  one('origin-close').fire('click')
  assert.equal(queue.length, 1)
  assert.equal(sheet.hidden, false)
  one('evidence').fire('click')
  queue.shift()()
  assert.equal(sheet.hidden, false)
  sheet.onkeydown({ key:'Escape', stopPropagation() {} })
  assert.equal(sheet.hidden, false)
  queue.shift()()
  assert.equal(sheet.hidden, true)
  const mark = one('evidence')
  mark.fire('click')
  let restored = false
  mark.focus = () => { restored = true }
  sheet.onkeydown({ key:'Escape', stopPropagation() {} })
  sheet.ownerDocument.activeElement = one('dial')
  queue.shift()()
  assert.equal(sheet.hidden, true)
  assert.equal(restored, false, 'finishing a dismissal must not steal focus from a later selection')
})

function layerButtons(one, parts) {
  const table = one('table')
  assert.equal(table.dataset.shape, 'layers')
  assert.equal(one.all('part').length, parts.length)
  const workspace = table.dataset.presentation === 'workspace'
  const layers = [...new Set(parts.map(part => part.layer))].sort()
  const field = workspace ? one('field') : bundlePart(table, 'plane')
  const labels = workspace ? field : bundlePart(field, 'strata')
  assert.deepEqual(labels.textContent.match(/물리|가상/g)?.sort(), layers.map(layer => T.layer[layer]).sort())
  if (!workspace) assert.deepEqual(bundleParts(field, 'stratum').map(n => n.dataset.layer).sort(), layers)
  return parts.map(part => {
    const button = one('part', node => node.dataset.readerKey === 'part:' + part.itemKey)
    assert.equal(button.tag, 'button')
    assert.equal(button.dataset.layer, part.layer)
    if (workspace) assert.equal(button.dataset.role, part.proof.role)
    assert.ok(!historyElements(button).some(node => node.tag === 'svg'), part.label)
    return button
  })
}

test('the shared scene follows the selected occurrence across time and opens only its own proof', t => {
  const f = fixture(t)
  history(f)
  const html = renderWikiReaderSnapshot(f)
  const [past, present] = topics(html)[0].frames
  const one = openSnapshot(html)
  const part = name => one('part', node => node.textContent.includes(name))
  layerButtons(one, present.rows.slice(1))
  assert.ok(part('macOS').attrs['aria-label'].includes('14.3'))
  part('Codex').fire('click')
  assert.ok(one('position').textContent.includes('Codex'))
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  layerButtons(one, past.rows.slice(1))
  assert.ok(part('macOS').attrs['aria-label'].includes('14.2'))
  assert.ok(one('position').textContent.includes('Codex'))
  one('dial').fire('keydown', 'End')
  assert.equal(one('table').dataset.slice, 'present')
  assert.equal(part('Codex').attrs['aria-pressed'], 'true')
  part('Antigravity').fire('click')
  assert.ok(one('time', n => n.dataset.readerKey === 'time:past').textContent.includes(T.noItem))
  one('evidence').fire('click')
  const origin = one('origin')
  assert.equal(origin.hidden, false)
  assert.ok(origin.textContent.includes('Antigravity') && !origin.textContent.includes('Codex'))
  assert.ok(origin.textContent.includes(T.declarationOnly))
  one('origin-close').fire('click')
  assert.equal(origin.hidden, true)
  one('time', n => n.dataset.readerKey === 'time:future').fire('click')
  assert.ok(one('empty').textContent.includes(T.emptySlot.future))
})

const codexEvents = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'SubagentStart', 'PostToolUse', 'Stop']
const wikiCommand = (root, event) => '"' + root + '/plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki" hook ' + event

// The counted records must go through the host's normal validation. Only the in-memory
// transport sees the synthetic list. No CLI is launched and no configuration is read.
async function measuredList(t, root, { trusted = 4, enabled = false } = {}) {
  mkdirSync(path.join(root, '.git'))
  for (const marker of REPO_MARKERS) {
    mkdirSync(path.dirname(path.join(root, marker)), { recursive: true })
    writeFileSync(path.join(root, marker), '')
  }
  const hooks = codexEvents.map((event, index) => ({
    handlerType: 'command', command: wikiCommand(root, event),
    eventName: event[0].toLowerCase() + event.slice(1), source: 'project', sourcePath: path.join(root, '.codex/hooks.json'),
    key: 'key-canary-' + index, currentHash: 'hash-canary', displayOrder: index, timeoutSec: 10, isManaged: false,
    trustStatus: index < trusted ? 'trusted' : 'untrusted', enabled,
  }))
  const host = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
  host.stdin.on('finish', () => host.emit('close'))
  host.stdin.on('data', bytes => {
    const { id } = JSON.parse(bytes)
    if (!id) return
    const result = id === 1 ? { userAgent: 'Fixture/0.180.0' } : { data: [{ cwd: root, hooks, errors: [], warnings: [] }] }
    queueMicrotask(() => host.stdout.write(JSON.stringify({ id, result }) + '\n'))
  })
  const launch = t.mock.method(childProcess, 'spawn', () => host)
  try {
    return await probeCodexWikiHooks({ cwd: root, launch })
  } finally { launch.mock.restore() }
}

test('the listing preserves full, partial and zero counts independently without inferring execution', async t => {
  const f = fixture(t)
  const listing = await measuredList(t, f.root)
  assert.equal(listing.error, null)
  f.save(store => {
    for (const record of listing.records) {
      store.recordCapability({ record, expectedGraphHash: store.status().graphHash }, { root: f.root })
    }
  })
  const html = renderWikiReaderSnapshot(f)
  assert.ok(!html.includes(f.dir) && !html.includes('canary'))
  const frames = topics(html).flatMap(topic => topic.frames)
  assert.equal(frames.length, 3)
  const counts = {}
  for (const frame of frames) {
    assert.equal(frame.at, Date.parse(listing.at))
    const { role, aspect, observedCount, expectedCount, state, verified } = frame.rows[0].proof
    counts[aspect] = [observedCount, expectedCount, state, role, verified]
  }
  assert.deepEqual(counts, {
    [T.aspect.presence]: [6, 6, 'yes', 'list', true],
    [T.aspect.trust]: [4, 6, 'unknown', 'approval', false],
    [T.aspect.activation]: [0, 6, 'no', 'activation', false],
  })
})

test('a single current listing keeps the session, list and finding inspection controls', async t => {
  const f = fixture(t)
  const listing = await measuredList(t, f.root)
  const record = listing.records.find(r => r.aspect === 'presence')
  f.save(store => store.recordCapability({ record, expectedGraphHash: store.status().graphHash }, { root: f.root }))
  const one = openSnapshot(renderWikiReaderSnapshot(f))
  assert.equal(one('table').dataset.slice, 'present')
  assert.equal(one('table').dataset.shape, 'record')
  assert.equal(one.all('dial').length, 0)
  assert.equal(one.all('field').length, 0)
  for (const [key, label] of [['session', T.session(record.version)], ['list', T.listTitle], ['finding', T.listResult.yes]]) {
    one('inspect', n => n.dataset.readerKey === 'photo:' + key).fire('click')
    assert.ok(one('position').textContent.includes(label))
  }
  assert.ok(one('table').textContent.includes(T.listLimit))
})

// Both settings were declared at both instants. Only the later Codex list was measured.
async function workspaceFixture(t, { earlier, providers, arrange } = {}) {
  const f = fixture(t)
  // Current declarations are rechecked against the bytes in this checkout.
  const settings = (folder, content, name = 'hooks.json') => {
    const dir = path.join(f.root, folder)
    mkdirSync(dir)
    writeFileSync(path.join(dir, name), JSON.stringify(content), { flag: 'wx' })
  }
  settings('.codex', { hooks: Object.fromEntries(codexEvents.map(event => [
    event, [{ hooks: [{ type: 'command', command: wikiCommand(f.root, event) }] }],
  ])) })
  settings('.agents', { 'egdesk-dev-wiki': { SessionStart: [
    { type: 'command', command: '"' + f.root + '/plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki" hook-agy SessionStart' },
  ] } })
  if (providers?.includes('claude')) settings('.claude', { hooks: { SessionStart: [
    { hooks: [{ type: 'command', command: wikiCommand(f.root, 'SessionStart') }] },
  ] } }, 'settings.json')
  const listing = await measuredList(t, f.root, { trusted: 6, enabled: true })
  assert.equal(listing.error, null)
  history(f, listing, earlier, providers, arrange)
  return f
}

async function workProfile(t) {
  const f = await workspaceFixture(t)
  const html = renderWikiReaderSnapshot(f)
  assert.ok(!html.includes(f.dir) && !html.includes('canary'))
  const one = openSnapshot(html)
  assert.equal(one('table').dataset.presentation, 'workspace')
  const part = role => one('part', n => n.dataset.role === role)
  const offset = role => {
    const { style } = part(role)
    return [style['--dx'], style['--dy']]
  }
  return { one, part, offset }
}

const activity = {
  stage: 'local_preparation', firstDay: '2026-12-14', lastDay: '2026-12-27', readAt: '2026-12-27T00:00:00.000Z',
  counts: { guidancePrepared: 11, directiveReplaced: 2, delegationChecked: 7, delegationConflict: 3 },
}
// The first aggregate bucket still begins at UTC midnight, which is 09:00 in Korea.
const activityPeriod = '2026.12.14 09:00 – 2026.12.27 09:00 KST 조회'

// Keep the projected topic and event handlers. An alternate engine only affects this in-memory display fixture.
async function liveWorkspace(t, engine, providers) {
  const { env, dataDir } = await workspaceFixture(t, { providers })
  const graph = createWikiReader(env, dataDir)({ includeActivity: false })
  const { focusedTopic: topic } = buildOntologyWorldLoopModel(graph)
  if (engine) {
    const frame = topic.reader.timeline.find(f => f.slice === 'present')
    for (const part of frame.parts) {
      if (['list', 'approval', 'activation'].includes(part.proof?.role)) part.proof = { ...part.proof, engine }
    }
  }
  const el = (tag, props = {}, ...children) => {
    const node = new Element(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue
      if (key === 'data') Object.assign(node.dataset, value)
      else if (key === 'style') Object.assign(node.style, value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : value)
    }
    node.append(...children.flat().filter(c => c != null && c !== false))
    return node
  }
  const renderSubjectReader = createOntologyReaderView({ el, svgEl: el })
  return (options = {}) => {
    const host = new Element('main')
    mountOntologyReaderPanel({ host, topics: [topic], resolve: id => id === topic.id ? topic : null,
      state: {}, el, renderSubjectReader, isCurrent: () => true, T, ...options })
    const one = readerControls(host)
    assert.equal(one('table').dataset.presentation, 'workspace')
    return one
  }
}

function layerChecks(one) {
  for (const name of ['activity', 'activity-result', 'folder', 'slip']) assert.equal(one.all(name).length, 0, name)
  one('part', n => n.dataset.role === 'activation').fire('click', { detail: 0 })
  assert.equal(one('table').dataset.layered, 'true')
}

function activityResult(one, period = activityPeriod) {
  const result = one('activity-result')
  assert.equal(result.tag, 'div')
  assert.equal(result.attrs.class, 'egd-reader-activity-result')
  assert.equal(result.attrs.role, 'status')
  const children = one('activity').children
  const slips = one.all('slip')[0].parentNode
  const note = children.find(n => n.attrs.class === 'egd-reader-activity-note')
  assert.ok(children.indexOf(one('folder')) >= 0)
  assert.ok(children.indexOf(one('folder')) < children.indexOf(result))
  assert.ok(children.indexOf(result) < children.indexOf(slips))
  assert.ok(children.indexOf(slips) < children.indexOf(note))
  assert.equal(note.textContent, period)
  assert.deepEqual(result.children.map(n => [n.tag, n.attrs.class]), [
    ['span', 'egd-reader-result-name'], ['span', 'egd-reader-result-help'], ['span', 'egd-reader-result-scope'],
  ])
  assert.doesNotMatch(result.textContent, /세션|프로필|canary/)
  return result
}

function assertIdleResult(one) {
  const result = activityResult(one)
  assert.deepEqual(result.children.map(n => n.textContent), [
    '쪽지를 누르거나 위로 끌어 맞대 보세요', '', '어느 대화의 횟수인지는 적혀 있지 않아요',
  ])
  assert.equal(one('check-result').textContent, T.checkSame)
}

test('local preparation slips do not establish which setup ran or what a session received or followed', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ activity })
  layerChecks(one)
  assert.equal(one('activity').dataset.state, 'ready')
  assert.equal(one('folder').tag, 'button')
  assert.equal(one('folder').attrs['aria-expanded'], 'false')
  assert.equal(one.all('slip').length, 0)
  assert.equal(one.all('activity-result').length, 0)
  one('folder').fire('click')
  assert.equal(one('folder').attrs['aria-expanded'], 'true')
  assert.equal(one.all('slip').length, 4)
  assertIdleResult(one)
  const pressed = n => n.attrs['aria-pressed'] === 'true'
  assert.equal(one('activity').dataset.near, 'false')
  for (const [key, count] of Object.entries(activity.counts)) {
    const label = T.activityLabels[key]
    const slip = one('slip', n => n.textContent.includes(label))
    assert.equal(slip.tag, 'button')
    assert.equal(slip.textContent, label + T.activityCount(count))
    slip.fire('click')
    assert.equal(one('activity').dataset.near, 'true')
    const selected = one('slip', pressed)
    assert.equal(one('slip', n => n.dataset.near === 'true'), selected)
    assert.ok(selected.textContent.includes(label))
    const fields = activityResult(one).children.map(n => n.textContent)
    assert.deepEqual(fields, [label + ' ' + T.activityCount(count), T.activityHelp[key], T.activityRelated('Codex')])
    if (key === 'guidancePrepared') assert.deepEqual(fields, [
      '안내 준비 11회', '안내를 준비한 횟수예요. AI가 받았는지, 따랐는지는 몰라요.',
      'Codex 위키 훅과는 작업 폴더만 같아요. 이 훅의 횟수인지는 몰라요.',
    ])
    assert.equal(one('check-result').textContent, T.checkSame)
    assert.ok(one('table').textContent.includes(T.checkEmpty + T.checkAbsent))
  }
  assert.equal(one('activity').fire('keydown', 'Escape').defaultPrevented, true)
  assert.equal(one.all('slip').length, 4)
  assert.equal(one('activity').dataset.near, 'false')
  assert.ok(!one.all('slip').some(pressed))
  assertIdleResult(one)
  assert.equal(one('activity').fire('keydown', 'Escape').defaultPrevented, true)
  assert.equal(one.all('slip').length, 0)
  assert.equal(one.all('activity-result').length, 0)
  assert.equal(one('folder').attrs['aria-expanded'], 'false')
  assert.equal(one('table').dataset.layered, 'true')

  one('folder').fire('click')
  one.all('slip')[0].fire('click')
  assert.equal(one('activity').dataset.near, 'true')
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  for (const name of ['activity', 'activity-result', 'folder', 'slip', 'check-result']) assert.equal(one.all(name).length, 0, name)
  one('dial').fire('keydown', 'End')
  assert.equal(one('table').dataset.layered, 'false')
  layerChecks(one)
  assert.equal(one('activity').dataset.near, 'false')
  one('folder').fire('click')
  assert.equal(one.all('slip').length, 4)
  assert.ok(!one.all('slip').some(pressed))
  assertIdleResult(one)
})

test('cancelling a slip drag leaves no match and reopening the folder or panel clears a prior match', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const one = mount({ activity, state })
  layerChecks(one)
  one('folder').fire('click')
  const slip = () => one('slip', n => n.textContent.includes(T.activityLabels.guidancePrepared))
  const dragTo = role => {
    const target = role === 'position' ? one('position') : one('part', n => n.dataset.role === role)
    const { left, top, width, height } = target.getBoundingClientRect()
    return drag(slip(), left + width / 2 - 920, top + height / 2 - 200)
  }
  const cancel = dragTo('approval')
  assert.equal(slip().dataset.dragging, 'true')
  cancel('pointercancel')
  assert.equal(slip().style.transform, '')
  assert.equal(slip().dataset.dragging, 'false')
  assert.equal(one('activity').dataset.near, 'false')
  assertIdleResult(one)
  const release = dragTo('approval')
  one('activity').fire('keydown', 'Escape')
  release('pointerup')
  assert.equal(slip().dataset.near, 'false')
  assert.equal(one('check-result').textContent, T.checkSame)
  // Dropping on the blank receipt cell must not fill it.
  drag(slip(), -180, -130)('pointerup')
  assert.equal(activityResult(one).children[1].textContent, T.activityNotReceipt)
  assert.equal(one('check-result').textContent, T.checkSame)
  assert.ok(one('table').textContent.includes(T.checkEmpty + T.checkAbsent))
  assert.equal(slip().dataset.near, 'false')
  for (const role of ['approval', 'activation', 'position']) {
    dragTo(role)('pointerup')
    assert.equal(slip().dataset.near, 'true', role)
    assert.equal(activityResult(one).children[0].textContent, '안내 준비 11회', role)
    assert.equal(one('check-result').textContent, T.checkSame)
    one('folder').fire('click')
    one('folder').fire('click')
    assert.equal(slip().dataset.near, 'false')
    assertIdleResult(one)
  }
  slip().fire('click')
  assert.equal(slip().dataset.near, 'true')
  const refreshed = mount({ activity, state })
  assert.equal(refreshed('folder').attrs['aria-expanded'], 'false')
  assert.equal(refreshed('check-result').textContent, T.checkSame)
  refreshed('folder').fire('click')
  assert.equal(refreshed.all('slip').length, 4)
  assert.ok(refreshed.all('slip').every(n => n.dataset.near === 'false'))
  assertIdleResult(refreshed)
})

test('the text view includes the full local period, scope and all four counts', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ activity })
  layerChecks(one)
  one('appearance').fire('click')
  assert.equal(one('appearance').textContent, T.sceneMode)
  const text = one.host.textContent
  for (const value of [T.activityTitle, T.activityScope, activityPeriod, T.activityRelated('Codex'), T.activityNotReceipt]) {
    assert.ok(text.includes(value), value)
  }
  for (const [key, count] of Object.entries(activity.counts)) {
    assert.ok(text.includes(T.activityLabels[key] + ' ' + T.activityCount(count)), key)
    assert.ok(text.includes(T.activityHelp[key]), key)
  }
})

test('a KST year rollover keeps the UTC days and only public activity fields in both views', async t => {
  const mount = await liveWorkspace(t, 'Antigravity')
  const one = mount({ activity: {
    ...activity, firstDay: '2026-12-18', lastDay: '2026-12-31', readAt: '2026-12-31T15:04:59.900Z',
    originalPath: '/private/path-canary', conversation: 'text-canary', sessionId: 'session-canary', agentProfileId: 'profile-canary',
  } })
  const period = '2026.12.18 09:00 – 2027.01.01 00:04 KST 조회'
  const publicOnly = node => {
    assert.doesNotMatch(JSON.stringify([node.attrs, node.dataset, node.style]), /canary/)
    for (const child of node.children) {
      if (child instanceof Element) publicOnly(child)
      else assert.doesNotMatch(String(child), /canary/)
    }
  }
  layerChecks(one)
  one('folder').fire('click')
  one('slip', n => n.textContent.includes(T.activityLabels.delegationChecked)).fire('click')
  const result = activityResult(one, period)
  assert.equal(result.children[2].textContent, T.activityRelated('Antigravity'))
  assert.match(result.children[2].textContent, /^Antigravity 위키 훅/)
  publicOnly(one.host)
  one('appearance').fire('click')
  assert.ok(one.host.textContent.includes(period))
  assert.ok(one.host.textContent.includes(T.activityRelated('Antigravity')))
  publicOnly(one.host)
  // A local change of year cannot shift the first or last UTC bucket forward.
  const shifted = mount({ activity: {
    ...activity, firstDay: '2026-12-19', lastDay: '2027-01-01', readAt: '2026-12-31T15:04:59.900Z',
  } })
  layerChecks(shifted)
  assert.equal(shifted('activity').dataset.state, 'unavailable')
  assert.equal(shifted.all('folder').length, 0)
})

test('omitted, disconnected, empty and partially recorded activity remain distinct', async t => {
  const mount = await liveWorkspace(t)
  const personal = mount()
  layerChecks(personal)
  for (const name of ['activity', 'activity-result', 'folder', 'slip']) assert.equal(personal.all(name).length, 0, name)
  personal('appearance').fire('click')
  assert.ok(!personal.host.textContent.includes(T.activityTitle))
  for (const [state, value, message] of [
    ['unavailable', null, T.activityMissing], ['empty', { ...activity, counts: {} }, T.activityEmpty],
  ]) {
    const one = mount({ activity: value })
    layerChecks(one)
    assert.equal(one('activity').dataset.state, state)
    assert.ok(one('activity').textContent.includes(message), state)
    assert.doesNotMatch(one('activity').textContent.replace(T.activityNoZero, ''), /\b0\s*(?:회|번)/)
    for (const name of ['folder', 'slip', 'activity-result']) assert.equal(one.all(name).length, 0, name)
  }
  const partial = mount({ activity: { ...activity, counts: { guidancePrepared: 11 } } })
  layerChecks(partial)
  assert.equal(partial('activity').dataset.state, 'ready')
  partial('folder').fire('click')
  assert.equal(partial.all('slip').length, 4)
  for (const [key, label] of Object.entries(T.activityLabels)) {
    const slip = partial('slip', n => n.textContent.includes(label))
    const known = key === 'guidancePrepared'
    const value = known ? T.activityCount(11) : T.activityUnknown
    assert.equal(slip.textContent, label + value)
    slip.fire('click')
    const result = activityResult(partial)
    assert.deepEqual(result.children.map(n => n.textContent), [
      label + ' ' + value, known ? T.activityHelp[key] : T.activityEmptyLimit, T.activityRelated('Codex'),
    ])
    assert.equal(partial('check-result').textContent, T.checkSame)
    assert.doesNotMatch(result.textContent, /\b0\s*(?:회|번)/)
  }
  assert.doesNotMatch(partial('activity').textContent, /\b0\s*(?:회|번)/)
  partial('appearance').fire('click')
  for (const [key, label] of Object.entries(T.activityLabels)) {
    const known = key === 'guidancePrepared'
    assert.ok(partial.host.textContent.includes(label + ' ' + (known ? T.activityCount(11) : T.activityUnknown)))
    assert.equal(partial.host.textContent.includes(T.activityHelp[key]), known, key)
  }
})

test('a portable export never consults the pinned activity index or renders a folder in either view', async t => {
  const f = await workspaceFixture(t)
  const index = path.join(f.dataDir, 'agent-wiki', '.egdesk-dev-wiki.t3-index.sqlite')
  mkdirSync(path.dirname(index), { mode: 0o700 })
  f.env.EGDESK_DEV_WIKI_READER_INDEX = index
  // The missing fixture file is enough to detect a read attempt, even if the reader falls back silently.
  const stats = t.mock.method(fs, 'lstatSync')
  const consulted = () => stats.mock.calls.some(call => call.arguments[0] === index)
  createWikiReader(f.env, f.dataDir)()
  assert.equal(consulted(), true)
  stats.mock.resetCalls()
  const html = renderWikiReaderSnapshot(f)
  assert.equal(consulted(), false)
  assert.doesNotMatch(JSON.stringify(topics(html)), /readerActivity|local_preparation|guidancePrepared|canary/)
  assert.doesNotMatch(html, /"stage":"(?:local_preparation|prompt_preparation|decision_route|pre_tool_entry)"|<title>[^<]*연습용 예시/)
  const one = openSnapshot(html)
  for (const name of ['practice', 'practice-reset', 'bundle']) assert.equal(one.all(name).length, 0, name)
  assertNoRoutes(one)
  assertNoEntry(one)
  layerChecks(one)
  for (const name of ['activity', 'activity-result', 'folder', 'slip']) assert.equal(one.all(name).length, 0, name)
  one('appearance').fire('click')
  assert.equal(one('appearance').textContent, T.sceneMode)
  for (const value of [T.activityTitle, T.activityMissing, T.activityEmpty]) assert.ok(!one.host.textContent.includes(value))
})

function pointer(node, type, clientX, clientY, pointerId = 7) {
  node.fire(type, { button: 0, isPrimary: true, pointerId, clientX, clientY })
}

function drag(node, dx, dy) {
  const rect = node.getBoundingClientRect()
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
  pointer(node, 'pointerdown', x, y)
  assert.equal(node.captured, 7)
  pointer(node, 'pointermove', x + dx, y + dy)
  return type => pointer(node, type, x + dx, y + dy)
}

test('dragging the list moves only its two children, and a child can move independently', async t => {
  const { one, part, offset } = await workProfile(t)
  const stages = ['list', 'approval', 'activation']
  const other = ['codex', 'antigravity', 'os', 'host']
  assert.equal(one.all('part').length, 7)
  for (const role of stages) assert.ok(part(role).textContent.includes(T.readCount(6, 6)))
  for (const role of stages.slice(1)) assert.ok(part(role).attrs['aria-label'].includes(T.within(T.listMark('Codex'))))
  const release = drag(part('list'), 40, 20)
  assert.equal(one('table').dataset.carry, 'true')
  assert.equal(part('list').dataset.held, 'true')
  for (const role of stages) assert.equal(part(role).dataset.group, 'true', role)
  for (const role of other) assert.equal(part(role).dataset.group, 'false', role)
  release('pointerup')
  assert.equal(one('table').dataset.shifted, 'true')
  assert.equal(part('list').attrs['aria-pressed'], 'true')
  for (const role of stages) assert.deepEqual(offset(role), ['5%', '5%'], role)
  for (const role of other) assert.deepEqual(offset(role), ['0%', '0%'], role)
  const key = part('approval').fire('keydown', 'ArrowLeft')
  assert.equal(key.defaultPrevented, true)
  assert.deepEqual(offset('approval'), ['3.5%', '5%'])
  for (const role of ['list', 'activation']) assert.deepEqual(offset(role), ['5%', '5%'], role)
  one('reset').fire('click')
  assert.equal(one('table').dataset.shifted, 'false')
  for (const role of [...stages, ...other]) assert.deepEqual(offset(role), ['0%', '0%'], role)
})

test('keyboard movement follows containment, ignores modifiers and can be undone with Escape', async t => {
  const { one, part, offset } = await workProfile(t)
  part('os').fire('keydown', { key: 'ArrowRight', ctrlKey: true })
  part('os').fire('keydown', { key: 'ArrowUp', isComposing: true })
  assert.equal(one('table').dataset.shifted, 'false')
  part('os').fire('keydown', { key: 'ArrowUp', shiftKey: true })
  for (const role of ['os', 'codex', 'antigravity', 'list', 'approval', 'activation']) {
    assert.deepEqual(offset(role), ['0%', '-7.5%'], role)
  }
  assert.deepEqual(offset('host'), ['0%', '0%'])
  assert.equal(one('table').fire('keydown', 'Escape').defaultPrevented, true)
  assert.equal(one('table').dataset.shifted, 'false')
  drag(part('codex'), -40, 0)('pointerup')
  assert.deepEqual(offset('codex'), ['-5%', '0%'])
  for (const role of ['antigravity', 'os', 'host', 'list', 'approval', 'activation']) {
    assert.deepEqual(offset(role), ['0%', '0%'], role)
  }
})

test('cancelling a drag restores the last placement and clears the drop target without pinning', async t => {
  const { one, part, offset } = await workProfile(t)
  part('list').fire('keydown', 'ArrowRight')
  const before = one('position').textContent
  const list = part('list')
  const cancel = drag(list, 80, 360)
  assert.equal(one('drop').dataset.over, 'true')
  pointer(list, 'pointerup', 440, 454, 8)
  assert.equal(one('table').dataset.carry, 'true')
  cancel('pointercancel')
  assert.equal(one('table').dataset.carry, 'false')
  assert.equal(one.all('board').length, 0)
  assert.equal(one('position').textContent, before)
  for (const role of ['list', 'approval', 'activation']) {
    assert.deepEqual(offset(role), ['1.5%', '0%'], role)
    assert.equal(part(role).dataset.group, undefined)
  }
  assert.notEqual(one('drop').dataset.over, 'true')
})

test('matching settings keeps measured stages on Codex alone and never copies them to a different time', async t => {
  const { one, part } = await workProfile(t)
  const cancel = drag(part('codex'), 120, 0)
  assert.equal(one('table').dataset.snap, 'true')
  cancel('lostpointercapture')
  assert.equal(one('table').dataset.snap, 'false')
  assert.equal(one.all('joint').length, 0)
  drag(part('codex'), 120, 0)('pointerup')
  assert.equal(one('match').attrs['aria-pressed'], 'true')
  const joint = () => one('joint').children.map(n => n.textContent)
  assert.deepEqual(joint(), [
    T.tagConcept, T.bothDeclared, T.bothInside('macOS 14.3'),
    T.onlyHere('Codex', [T.listed, T.admission, T.active].join(' · ')), T.unseenHere('Antigravity'),
  ])
  part('antigravity').fire('click')
  one('evidence').fire('click')
  const origin = one('origin')
  assert.equal(origin.hidden, false)
  assert.ok(origin.textContent.includes(T.hookSetting('Antigravity')) && origin.textContent.includes(T.declarationOnly))
  assert.ok(!origin.textContent.includes('Codex') && !origin.textContent.includes(T.settingLimit))
  one('match').fire('click')
  assert.equal(one('origin').hidden, true)
  assert.equal(one('table').dataset.joined, 'false')
  one('dial').fire('keydown', 'Home')
  one('match').fire('click')
  assert.deepEqual(joint(), [T.tagConcept, T.bothDeclared, T.bothInside('macOS 14.2')])
  one('match').fire('click')
  assert.equal(one.all('joint').length, 0)
})

test('scrubbing previews the earlier field without committing, then drops missing stages on navigation', async t => {
  const { one, part } = await workProfile(t)
  part('approval').fire('click')
  one('evidence').fire('click')
  assert.equal(one('origin').hidden, false)
  assert.ok(one('origin').textContent.includes(T.settingLimit))
  assert.ok(!one('origin').textContent.includes(T.aspect.activation))
  one('origin-close').fire('click')
  const dial = one('dial')
  assert.equal(dial.attrs['aria-valuenow'], '1')
  pointer(dial, 'pointerdown', 780, 525)
  pointer(dial, 'pointermove', 440, 525)
  assert.equal(dial.dataset.between, 'true')
  assert.ok(dial.textContent.includes(T.between))
  pointer(dial, 'pointermove', 100, 525)
  assert.equal(one('dial'), dial)
  assert.equal(dial.attrs['aria-valuenow'], '0')
  assert.equal(one('table').dataset.slice, 'present')
  const preview = one('temporary')
  assert.equal(preview.dataset.slice, 'past')
  assert.equal(preview.attrs['aria-hidden'], 'true')
  assert.ok(preview.textContent.includes('14.2') && !preview.textContent.includes(T.listMark('Codex')))
  pointer(dial, 'pointercancel', 100, 525)
  assert.equal(one.all('temporary').length, 0)
  assert.equal(dial.attrs['aria-valuenow'], '1')
  assert.equal(part('approval').attrs['aria-pressed'], 'true')
  pointer(dial, 'pointerdown', 780, 525)
  pointer(dial, 'pointermove', 100, 525)
  pointer(dial, 'pointerup', 100, 525)
  assert.equal(one('table').dataset.slice, 'past')
  assert.deepEqual(one.all('part').map(n => n.dataset.role).sort(), ['antigravity', 'codex', 'host', 'os'])
  assert.ok(one.all('part').every(n => n.attrs['aria-pressed'] === 'false'))
  assert.equal(one('origin').hidden, true)
  one('evidence').fire('click')
  const origin = one('origin').textContent
  assert.ok(origin.includes('14.2') && !origin.includes('14.3'))
  assert.ok(!origin.includes(T.settingLimit) && !origin.includes(T.listLimit))
})

test('the activation chip overlaps approval in place, keeping the session evidence gap visible', async t => {
  const { one, part, offset } = await workProfile(t)
  const panel = () => one('table')
  assert.equal(panel().dataset.checks, 'true')
  assert.ok(panel().textContent.includes(T.checkHint))
  assert.ok(panel().textContent.includes(T.checkAbsent))
  const slide = drag(part('activation'), -84, 0)
  assert.equal(panel().dataset.checkSnap, 'true')
  slide('pointercancel')
  assert.equal(panel().dataset.layered, 'false')
  assert.equal(panel().dataset.checkSnap, 'false')
  drag(part('activation'), -84, 0)('pointerup')
  assert.equal(panel().dataset.layered, 'true')
  assert.equal(panel().dataset.motion, 'layer')
  assert.equal(part('activation').attrs['aria-expanded'], 'true')
  assert.equal(one('check-result').textContent, T.checkSame)
  assert.ok(panel().textContent.includes(T.checkAbsent))
  assert.doesNotMatch(panel().textContent, /6\/6|↔/)
  assert.equal(one.all('pin').length, 0)
  one('keep').fire('click')
  assert.equal(panel().dataset.motion, '')
  assert.equal(panel().dataset.layered, 'true')
  panel().fire('keydown', 'Escape')
  assert.equal(panel().dataset.layered, 'false')
  assert.equal(one.all('pin').length, 1)
  part('activation').fire('click', { detail: 0 })
  assert.equal(panel().dataset.layered, 'true')
  drag(part('activation'), 112, 20)('pointerup')
  assert.equal(panel().dataset.layered, 'false')
  assert.deepEqual(offset('activation'), ['14%', '5%'])
  part('activation').fire('click')
  one('dial').fire('keydown', 'ArrowLeft')
  assert.equal(panel().dataset.layered, 'false')
  assert.equal(one.all('check-result').length, 0)
  assert.ok(!panel().textContent.includes(T.checkAbsent))
})

test('approval and activation stack by drag or keyboard without merging evidence or changing the selected pin', async t => {
  const { one, part } = await workProfile(t)
  part('approval').fire('click')
  one('keep').fire('click')
  assert.ok(one('board').textContent.includes(T.compareNext))
  part('activation').fire('click')
  one('keep').fire('click')
  const board = one('board'), [a,b] = one.all('pin')
  const bounds = left => () => ({ left, right: left + 120, top: 540, bottom: 620, width: 120, height: 80 })
  a.getBoundingClientRect = a.parentNode.getBoundingClientRect = bounds(10)
  b.getBoundingClientRect = b.parentNode.getBoundingClientRect = bounds(150)
  assert.ok(board.textContent.includes(T.compareTogether))
  assert.ok(a.textContent.includes(T.admission))
  assert.ok(!a.textContent.includes('신뢰'))
  assert.ok(one('delta').textContent.includes(T.checkSame))
  assert.doesNotMatch(board.textContent, /6\/6|↔/)
  assert.ok(one('delta').textContent.includes(T.compareSeparate))
  const original = [a.textContent,b.textContent]
  const over = drag(a, 140, 0)
  assert.equal(b.parentNode.dataset.target, 'true')
  over('pointercancel')
  assert.equal(board.dataset.stacked, 'false')
  assert.equal(a.parentNode.style.transform, '')
  const abort = drag(b, -140, 0)
  board.fire('keydown', 'Escape')
  abort('pointerup')
  assert.equal(board.dataset.stacked, 'false')
  drag(a, 140, 0)('pointerup')
  assert.equal(board.dataset.stacked, 'true')
  assert.equal(one('stack').attrs['aria-pressed'], 'true')
  one('stack').fire('click', { detail: 0 })
  assert.equal(board.dataset.stacked, 'false')
  one('stack').fire('click', { detail: 0 })
  assert.equal(board.dataset.stacked, 'true')
  board.fire('keydown', 'Escape')
  assert.equal(board.dataset.stacked, 'false')
  assert.deepEqual(one.all('pin').map(n => n.textContent), original)
  assert.equal(part('activation').attrs['aria-pressed'], 'true')
  one('pin-undo').fire('click')
  assert.equal(one.all('stack').length, 0)
  assert.equal(one.all('delta').length, 0)
})

test('two pins revisit their own time, selection and proof even when the concept is shared', async t => {
  const { one, part } = await workProfile(t)
  const drop = drag(part('os'), 16, 185)
  assert.equal(one('drop').dataset.over, 'true')
  drop('pointerup')
  assert.equal(one('board').dataset.count, '1')
  assert.equal(one('keep').attrs['aria-pressed'], 'true')
  assert.equal(one('keep').attrs.disabled, '')
  one('dial').fire('keydown', 'ArrowLeft')
  assert.equal(part('os').attrs['aria-pressed'], 'true')
  assert.equal(one('keep').attrs['aria-pressed'], 'false')
  one('keep').fire('click')
  assert.equal(one('board').dataset.count, '2')
  assert.ok(one('board').textContent.includes(T.compareTimes))
  assert.ok(one('delta').textContent.includes(T.compareValue('14.3', '14.2')))
  part('antigravity').fire('click')
  assert.equal(one('keep').attrs.disabled, '')
  for (const [i, slice, version, other] of [[0, 'present', '14.3', '14.2'], [1, 'past', '14.2', '14.3']]) {
    const pin = one('pin', n => n.dataset.readerKey === 'pin:' + i)
    assert.ok(pin.textContent.includes(slice === 'present' ? T.atCapture : T.slices[slice]) && pin.textContent.includes(version))
    assert.ok(!pin.textContent.includes(T.slices.present))
    pin.fire('click')
    assert.equal(one('table').dataset.slice, slice)
    assert.equal(part('os').attrs['aria-pressed'], 'true')
    assert.equal(one('origin').hidden, true)
    one('evidence').fire('click')
    const proof = one('origin')
    assert.equal(proof.hidden, false)
    assert.ok(proof.textContent.includes(T.proofSource.device) && proof.textContent.includes(version))
    assert.ok(!proof.textContent.includes(other) && !proof.textContent.includes('Codex'))
    one('origin-close').fire('click')
  }
  one('unpin', n => n.dataset.readerKey === 'unpin:0').fire('click')
  assert.ok(one('pin').textContent.includes('14.2'))
  one('unpin').fire('click')
  assert.equal(one.all('board').length, 0)
})

test('exported roles distinguish settings, a negative listing, execution and historical turn evidence', t => {
  const f = fixture(t)
  const observation = (aspect, patch = {}) => bindHostObservation({
    feature: 'hooks', target: 'wiki-hook-delivery', provider: 'codex', version: '0.180.0',
    kind: 'observation', layer: 'virtual', source: 'runtime', environment: 'session',
    state: 'yes', timeSlice: 'past', at: first, sourceHash: 'e'.repeat(64), aspect, ...patch,
  }, f.root)
  f.save(store => {
    const capture = (subject, parts) => store.recordCapabilitySnapshot({
      subject, concept: 'dev-wiki', layer: 'virtual', timeSlice: 'past', parts, expectedGraphHash: store.status().graphHash,
    }, { root: f.root })
    capture('workspace-wiki-settings', ['codex', 'antigravity'].map((provider, i) => ({
      key: 'placement-canary-' + i, observation: observation('declaration', {
        provider, target: 'workspace-settings', source: 'inspection', version: 'checkout', environment: 'workspace',
      }),
    })))
    capture('wiki-turn-evidence', [
      { key: 'receipt', observation: observation('receipt') },
      { key: 'citation', observation: observation('citation', { at: last }) },
    ])
    for (const record of [
      observation('presence', { source: 'inspection', target: 'codex-hook-list', state: 'no' }),
      observation('execution', { provider: 'antigravity', version: 'checkout' }),
      observation('execution', { provider: 'nodejs', target: 'node', feature: 'runtime', version: '24.7.3' }),
    ]) store.recordCapability({ record, expectedGraphHash: store.status().graphHash }, { root: f.root })
  })
  const frames = topics(renderWikiReaderSnapshot(f)).flatMap(topic => topic.frames)
  const roles = frame => frame.rows.slice(1).map(p => p.proof.role)
  assert.deepEqual(roles(frames.find(frame => frame.presentation === 'workspace')), ['codex', 'antigravity'])
  assert.deepEqual(roles(frames.find(frame => frame.presentation === 'turn')), ['receipt', 'citation'])
  const singles = frames.filter(frame => !frame.composite).map(frame => frame.rows[0].proof)
  assert.deepEqual(singles.map(p => [p.role, p.state, p.verified]).sort(), [
    ['', 'yes', true], ['event', 'yes', true], ['list', 'no', false],
  ])
  assert.doesNotMatch(JSON.stringify(frames), /canary|sourceHash|evidenceId|refId|[a-f0-9]{32}|wiki-hook-delivery/)
})

test('each saved proof keeps its own clock when pinned inside a later composition', t => {
  const f = fixture(t)
  f.save(store => {
    const row = (aspect, at) => ({ key:aspect, observation:bindHostObservation({
      feature:'hooks', target:'wiki-hook-delivery', provider:'codex', version:'0.180.0',
      kind:'observation', layer:'virtual', source:'runtime', environment:'session',
      state:'yes', timeSlice:'past', at, sourceHash:'a'.repeat(64), aspect,
    }, f.root) })
    store.recordCapabilitySnapshot({
      subject:'wiki-turn-evidence', concept:'dev-wiki', layer:'virtual', timeSlice:'past',
      parts:[row('receipt',first),row('citation','2025-03-04T05:22:46.840Z')], expectedGraphHash:store.status().graphHash,
    },{root:f.root})
  })
  const html = renderWikiReaderSnapshot(f), one = openSnapshot(html)
  const [received, quoted] = topics(html)[0].frames[0].rows.slice(1)
  assert.notEqual(received.proof.clock,quoted.proof.clock)
  one('part', n => n.dataset.role === 'receipt').fire('click')
  one('keep').fire('click')
  assert.ok(one('pin').textContent.includes(received.proof.clock))
  assert.ok(!one('pin').textContent.includes(quoted.proof.clock))
})

test('absent and unknown checks have public names without claiming execution, receipt or citation', t => {
  const f = fixture(t)
  const check = (aspect, state, patch = {}) => bindHostObservation({
    feature: 'hooks', target: 'wiki-hook-delivery', provider: 'codex', version: '0.180.0',
    kind: 'observation', layer: 'virtual', source: 'runtime', environment: 'session',
    timeSlice: 'past', at: first, sourceHash: 'e'.repeat(64), aspect, state, ...patch,
  }, f.root)
  f.save(store => {
    for (const record of [
      check('execution', 'no'),
      check('execution', 'unknown', { timeSlice: 'present', at: last }),
      check('receipt', 'no'),
      check('citation', 'unknown'),
      check('presence', 'unknown', { provider: 'provider-canary', target: 'target-canary', feature: 'feature-canary' }),
    ]) store.recordCapability({ record, expectedGraphHash: store.status().graphHash }, { root: f.root })
  })
  const html = renderWikiReaderSnapshot(f)
  assert.doesNotMatch(html, /wiki-hook-delivery|canary/)
  const records = topics(html)
  const execution = records.find(topic => topic.frames[0].rows[0].proof.aspect === T.aspect.execution)
  assert.equal(execution.label, T.hookTitle('Codex') + ' · 실행 여부')
  assert.deepEqual(execution.frames.map(frame => [frame.slice, frame.rows[0].proof.state]), [
    ['past', 'no'], ['present', 'unknown'],
  ])
  assert.equal(records.length, 4)
  for (const { label, frames } of records) {
    for (const frame of frames) {
      const [row] = frame.rows
      const { proof } = row
      assert.ok(label && label.includes(proof.aspect))
      assert.deepEqual([frame.title, row.label, proof.name], [label, label, label])
      assert.deepEqual([frame.presentation, proof.role, proof.confirmed, proof.verified, proof.note], ['', '', '', false, ''])
      assert.equal(proof.result, proof.aspect + ' ' + T.outcome[proof.state])
    }
  }
  const one = openSnapshot(html)
  assert.ok(one('position').textContent.includes(execution.label))
  one('evidence').fire('click')
  assert.ok(one('origin').textContent.includes('실행 미확인'))
  assert.ok(!one('origin').textContent.includes(T.executionObserved))
})

test('an unfamiliar check keeps its public name and parent when pinned', t => {
  const f = fixture(t)
  // Only positive observations can be composed. An unfamiliar type still
  // needs a public label for the pin without inventing a presentation role.
  const observation = bindHostObservation({
    feature: 'feature-canary', target: 'target-canary', provider: 'provider-canary', version: '1.0',
    kind: 'observation', layer: 'virtual', source: 'runtime', environment: 'session',
    timeSlice: 'past', at: first, sourceHash: 'a'.repeat(64), aspect: 'presence', state: 'yes',
  }, f.root)
  f.save(store => store.recordCapabilitySnapshot({
    subject: 'subject-canary', concept: 'concept-canary', layer: 'virtual', timeSlice: 'past',
    parts: [{ key: 'placement-canary', observation }], expectedGraphHash: store.status().graphHash,
  }, { root: f.root }))
  const html = renderWikiReaderSnapshot(f)
  assert.doesNotMatch(html, /canary/)
  const [root, part] = topics(html)[0].frames[0].rows
  assert.equal(part.parentKey, root.itemKey)
  assert.deepEqual([part.proof.role, part.proof.verified], ['', true])
  assert.equal(part.label, T.checkName(T.scope.session, T.aspect.presence))
  const one = openSnapshot(html)
  one('part').fire('click')
  one('keep').fire('click')
  assert.ok(one('pin').textContent.includes(part.label))
  assert.ok(one('pin').textContent.includes(part.proof.result))
})

test('a role cannot be supplied by a label, a plan, a stale check or an incompatible observation', t => {
  const f = fixture(t)
  runtime(f, f.root, '24.7.3')
  const graph = projectWikiReaderGraph(f.graph, { root: f.root })
  const { subjectId } = graph.snapshots[0]
  const base = { ...graph.readerEvidence[0], feature: 'hooks', target: 'codex-hook-list',
    provider: 'codex', source: 'inspection', role: 'event', name: 'Codex' }
  const proof = patch => {
    const model = buildOntologyWorldLoopModel({ ...graph, readerEvidence: [{ ...base, ...patch }] }, { subjectId })
    return model.focusedTopic.reader.timeline[0].root.proof
  }
  assert.equal(proof({}).role, 'list')
  for (const patch of [{ stale: true }, { environment: 'simulation' }, { timeSlice: 'future' },
    { kind: 'plan', source: 'roadmap', timeSlice: 'future' }]) {
    const p = proof(patch)
    assert.deepEqual([p.role, p.verified], ['', false])
  }
  for (const patch of [{ provider: 'antigravity' }, { target: 'workspace-settings' }, { feature: 'computer' },
    { environment: 'workspace' }, { source: 'runtime' }, { aspect: 'execution' },
    { target: 'wiki-hook-delivery', source: 'runtime', aspect: 'receipt' },
    { target: 'wiki-hook-delivery', source: 'runtime', aspect: 'execution', state: 'no' }]) {
    assert.equal(proof(patch).role, '')
  }
})

test('the CLI creates a private standalone file and refuses to overwrite an existing file', t => {
  const f = fixture(t)
  runtime(f, f.root, '24.7.3')
  f.save()
  const output = path.join(f.dir, 'reader.html'), existing = path.join(f.dir, 'kept.html')
  const run = file => spawnSync(process.execPath, [exporter, file], {
    cwd: f.dir, encoding: 'utf8', timeout: 15000,
    env: { ...f.env, HOME: f.dir, TMPDIR: f.dir, NODE_OPTIONS: '--max-old-space-size=832' },
  })
  const result = run(output)
  assert.equal(result.status, 0, result.stderr)
  const saved = readFileSync(output, 'utf8')
  assert.ok(saved.startsWith('<!doctype html>') && saved.includes(mountOntologyReaderPanel.toString()))
  assert.deepEqual(topics(saved).map(topic => topic.label), ['Node.js 24.7.3'])
  if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o600)
  writeFileSync(existing, 'keep these bytes', { flag: 'wx' })
  const refused = run(existing)
  assert.equal(refused.status, 1)
  assert.equal(readFileSync(existing, 'utf8'), 'keep these bytes')
  assert.ok(![refused.stdout, refused.stderr].join('').includes(f.dir))
})

// Runs the CLI in a temporary folder. A refusal prints one fixed line and no path.
function folderFixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'reader-folder-'))
  const dir = realpathSync.native(base)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const real = path.join(dir, 'real'), elsewhere = path.join(dir, 'elsewhere')
  mkdirSync(path.join(real, 'inner'), { recursive: true })
  mkdirSync(elsewhere)
  const run = (args, preload) => spawnSync(process.execPath, [
    ...(preload ? ['--no-warnings', '--import', 'data:text/javascript,' + encodeURIComponent(preload)] : []), exporter, ...args,
  ], {
    cwd: dir, encoding: 'utf8', timeout: 15000,
    env: { HOME: dir, TMPDIR: dir, REAL: real, ELSEWHERE: elsewhere, NODE_OPTIONS: '--max-old-space-size=832' },
  })
  const refuse = (args, preload) => {
    const result = run(args, preload)
    assert.deepEqual([result.status, result.stdout], [1, ''], args.join(' '))
    assert.match(result.stderr, /^Could not export [^\n]*\n$/)
    assert.ok(!result.stderr.includes(dir))
  }
  return { base, dir, real, elsewhere, run, refuse }
}

test('the CLI refuses a path with parent steps or a linked folder anywhere above the file', { skip: process.platform === 'win32' }, t => {
  const { base, dir, real, run, refuse } = folderFixture(t)
  const alias = path.join(dir, 'alias'), dangling = path.join(dir, 'dangling'), file = path.join(dir, 'file')
  fs.symlinkSync(real, alias, 'dir')
  fs.symlinkSync(path.join(dir, 'nowhere'), dangling, 'dir')
  writeFileSync(file, 'keep these bytes')
  for (const target of [
    real + '/../copy.html', real + '/inner/../copy.html', real + '/./copy.html', real + '//copy.html',
    alias + '/copy.html', alias + '/inner/copy.html', alias + '/../copy.html', dangling + '/copy.html', file + '/copy.html',
  ]) refuse(['--demo', target])
  for (const mode of ['--demo-plan', '--this-mac']) refuse([mode, alias + '/copy.html'])
  assert.deepEqual(readdirSync(dir).sort(), ['alias', 'dangling', 'elsewhere', 'file', 'real'])
  assert.deepEqual([readdirSync(real), readdirSync(path.join(real, 'inner'))], [['inner'], []])
  assert.equal(readFileSync(file, 'utf8'), 'keep these bytes')
  // macOS reaches its temporary folder through a system link, which is allowed.
  for (const [name, folder] of [['given.html', base], ['resolved.html', dir]]) {
    const saved = run(['--demo', path.join(folder, 'real', name)])
    assert.equal(saved.status, 0, saved.stderr)
  }
  assert.deepEqual(readdirSync(real).sort(), ['given.html', 'inner', 'resolved.html'])
})

test('the CLI checks the folder before drawing and again just before saving', { skip: process.platform === 'win32' }, t => {
  const { dir, real, elsewhere, refuse } = folderFixture(t)
  const alias = path.join(dir, 'alias')
  fs.symlinkSync(elsewhere, alias, 'dir')
  rmSync(path.join(real, 'inner'), { recursive: true })
  // Drawing the page is the first use of Function.prototype.toString.
  const preload = [
    "import { rmdirSync, symlinkSync } from 'node:fs'",
    "const original = Function.prototype.toString",
    "Function.prototype.toString = function () {",
    "  if (process.env.REAL) { rmdirSync(process.env.REAL); symlinkSync(process.env.ELSEWHERE, process.env.REAL, 'dir'); delete process.env.REAL }",
    "  return original.call(this)",
    "}",
  ].join('\n')
  refuse(['--demo', path.join(alias, 'copy.html')], preload)
  assert.equal(fs.lstatSync(real).isDirectory(), true, 'a linked folder is refused before anything is drawn')
  refuse(['--demo', path.join(real, 'copy.html')], preload)
  assert.equal(fs.lstatSync(real).isSymbolicLink(), true, 'the folder was replaced while the page was being drawn')
  assert.deepEqual(readdirSync(elsewhere), [])
})

test('unlinked concepts share only the visible concept key, and links stay in their own frame', () => {
  // The host currently supplies role-complete histories. Exercise the private
  // serializer with an ambiguous reader model without adding a graph input to the CLI.
  const shared = 'shared-canary'
  const frame = (slice, itemKey) => {
    const key = slice + '-canary'
    const root = { itemKey: key, label: 'Root', links: [] }
    const part = { itemKey, parentKey: key, label: 'Part', conceptId: shared, links: [],
      proof: { statements: [], evidenceId: 'proof-canary', refId: 'ref-canary', sourceHash: 'hash-canary' } }
    return { key, slice, readerOnly: true, root, parts: [part], byKey: new Map([[key, root], [itemKey, part]]),
      unlinked: [], changes: [], continued: [] }
  }
  const prior = frame('past', 'prior-canary'), now = frame('present', shared)
  now.basis = prior.key
  now.unlinked.push({ conceptId: shared, name: 'Part', before: 'Root', after: 'Root', evidenceId: 'proof-canary' })
  now.root.links.push({ key: shared, label: 'Part', kind: 'refers_to' },
    { key: prior.parts[0].itemKey, label: 'outside-canary', kind: 'refers_to' })
  const timeline = [prior, now]
  const topic = { id: shared, label: 'Topic', reader: { timeline, byKey: new Map(timeline.map(f => [f.key, f])),
    columns: timeline.map(f => ({ slice: f.slice, frames: [f] })) } }
  const source = readFileSync(exporter, 'utf8')
  const serializer = source.slice(source.indexOf('const invalid ='), source.indexOf('function mountSnapshot('))
  const json = runInNewContext(serializer + '\nJSON.stringify(freezeView(graph))', {
    graph: { schemaVersion: 3, readerOnly: true, mapV2: true }, T,
    buildOntologyWorldLoopModel: () => ({ topics: [topic], focusedTopic: topic }),
  }, { timeout: 1000 })
  assert.doesNotMatch(json, /canary|evidenceId|refId|sourceHash/)
  const [saved] = JSON.parse(json)
  const [before, after] = saved.frames
  const [root, part] = after.rows
  assert.equal(new Set([saved.id, part.itemKey, part.conceptId]).size, 3)
  assert.equal(root.itemKey, after.key)
  assert.equal(after.basis, before.key)
  assert.equal(part.conceptId, before.rows[1].conceptId)
  assert.deepEqual(after.unlinked, [{ conceptId: part.conceptId, name: 'Part', before: 'Root', after: 'Root' }])
  assert.deepEqual(root.links, [{ key: part.itemKey, label: 'Part', kind: 'refers_to' }])
})

test('two places of one concept keep separate pins and proofs when revisiting the topic', t => {
  const f = fixture(t)
  runtime(f, f.root, '24.7.3')
  history(f)
  const html = renderWikiReaderSnapshot(f)
  assert.doesNotMatch(html, /canary|capability-evidence\.|[a-f0-9]{32}|evidenceId|sourceHash/)
  const one = openSnapshot(html)
  const choose = title => one('subject', n => n.attrs.title === title).fire('click')
  const engines = ['Codex', 'Antigravity']
  choose(T.workspace)
  for (const name of engines) {
    one('part', n => n.textContent.includes(name)).fire('click')
    one('keep').fire('click')
  }
  choose(T.workspace)
  assert.ok(one('board').textContent.includes(T.comparePlaces))
  choose(T.node('24.7.3'))
  assert.equal(one.all('pin').length, 0)
  choose(T.workspace)
  assert.equal(one('board').dataset.count, '2')
  for (const name of engines) {
    one('pin', n => n.textContent.includes(name)).fire('click')
    one('evidence').fire('click')
    assert.deepEqual(engines.filter(engine => one('origin').textContent.includes(engine)), [name])
    one('origin-close').fire('click')
  }
})

test('following the same concept to another topic and back restores only the destination pins', t => {
  const f = fixture(t)
  f.save(store => {
    for (const provider of ['codex', 'antigravity']) {
      const observation = { provider, target: 'egdesk-dev-wiki', feature: 'hooks', version: 'checkout',
        kind: 'observation', state: 'yes', layer: 'virtual', aspect: 'declaration', source: 'inspection',
        environment: 'workspace', timeSlice: 'past', at: first, sourceHash: 'e'.repeat(64) }
      store.recordCapabilitySnapshot({
        subject: 'project-' + provider, concept: 'dev-wiki', layer: 'virtual', timeSlice: 'past',
        parts: [{ key: 'settings', observation }], expectedGraphHash: store.status().graphHash,
      }, { root: f.root })
    }
  })
  const one = openSnapshot(renderWikiReaderSnapshot(f))
  assert.equal(one.all('subject').length, 2)
  one('part').fire('click')
  one('keep').fire('click')
  const firstPin = one('pin').textContent
  one('other').fire('click')
  assert.equal(one.all('pin').length, 0)
  one('keep').fire('click')
  const secondPin = one('pin').textContent
  assert.notEqual(firstPin, secondPin)
  one('return').fire('click')
  assert.equal(one('pin').textContent, firstPin)
  assert.equal(one('keep').attrs['aria-pressed'], 'true')
  one('unpin').fire('click')
  one('other').fire('click')
  assert.equal(one('pin').textContent, secondPin)
  assert.equal(one('keep').attrs['aria-pressed'], 'true')
  one('subject', n => n.attrs['aria-pressed'] === 'false').fire('click')
  assert.equal(one.all('pin').length, 0)
})

test('a slow touch leaves one empty outline at the last keyboard position until Escape', async t => {
  const { one, part, offset } = await workProfile(t)
  part('approval').fire('keydown', 'ArrowRight')
  const block = part('approval'), before = block.getBoundingClientRect()
  const status = one('position').textContent
  for (const text of [block.textContent, block.attrs['aria-label'], block.attrs.title, status]) {
    assert.ok(text.includes(T.admission) && !text.includes(T.aspect.trust))
  }
  const touch = (type, x, y) => block.fire(type, {
    button: 0, isPrimary: true, pointerType: 'touch', pointerId: 9, clientX: x, clientY: y,
  })
  touch('pointerdown', before.left, before.top)
  touch('pointermove', before.left + 3, before.top)
  assert.equal(one.all('drag-origin').length, 0)
  touch('pointermove', before.left + 4, before.top)
  const outline = one('drag-origin')
  assert.equal(outline.tag, 'span')
  assert.equal(outline.attrs['aria-hidden'], 'true')
  assert.equal(outline.textContent, '')
  assert.deepEqual(outline.getBoundingClientRect(), before)
  touch('pointermove', 440, 454)
  assert.equal(one('drag-origin'), outline)
  assert.deepEqual(outline.getBoundingClientRect(), before)
  assert.equal(one('drop').dataset.over, 'true')
  assert.equal(one('table').fire('keydown', { key: 'Escape', isComposing: true }).defaultPrevented, undefined)
  assert.equal(one('table').fire('keydown', 'Escape').defaultPrevented, true)
  touch('pointermove', 442, 454)
  touch('pointerup', 442, 454)
  assert.equal(one.all('drag-origin').length, 0)
  assert.equal(one('table').dataset.carry, 'false')
  assert.equal(one('position').textContent, status)
  assert.deepEqual(offset('approval'), ['1.5%', '0%'])
  assert.equal(one.all('pin').length, 0)
})

test('the tray follows the selected clock and only the release point decides a drop', async t => {
  const { one, part, offset } = await workProfile(t)
  const checkTime = () => {
    const clock = one('dial').attrs['aria-valuetext'].match(/\d\d:\d\d$/)[0]
    assert.equal(one('drop').textContent, clock + ' 모습으로 남기기')
  }
  const cancel = drag(part('os'), 16, 185)
  checkTime()
  cancel('lostpointercapture')
  assert.equal(one.all('drag-origin').length, 0)
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  const os = part('os')
  drag(os, 16, 185)
  checkTime()
  assert.equal(one('drop').dataset.over, 'true')
  pointer(os, 'pointerup', 448, 270)
  assert.equal(one.all('pin').length, 0)
  assert.deepEqual(offset('os'), ['3%', '0%'])
  const moved = part('os')
  drag(moved, 8, 0)
  assert.equal(one('drop').dataset.over, 'false')
  pointer(moved, 'pointerup', 440, 454)
  assert.equal(one.all('pin').length, 1)
  const retry = drag(part('os'), 0, 185)
  assert.equal(one('drop').textContent, T.holding)
  assert.equal(one('drop').dataset.over, 'false')
  retry('pointerup')
  assert.equal(one.all('drag-origin').length, 0)
  assert.equal(one.all('pin').length, 1)
  assert.deepEqual(offset('os'), ['3%', '0%'])

  part('codex').fire('click')
  one('keep').fire('click')
  const before = offset('antigravity')
  const full = drag(part('antigravity'), -180, 262)
  assert.equal(one('drop').textContent, T.pinnedLimit)
  assert.equal(one('drop').dataset.over, 'false')
  full('pointerup')
  assert.equal(one.all('drag-origin').length, 0)
  assert.equal(one.all('pin').length, 2)
  assert.deepEqual(offset('antigravity'), before)
})

test('undo consumes one pin edit and puts removed occurrences back in their original order', async t => {
  const { one, part } = await workProfile(t)
  drag(part('os'), 16, 185)('pointerup')
  const board = one('board'), siblings = board.parentNode.children
  const notice = one('pin-notice')
  assert.equal(siblings[siblings.indexOf(board) + 1], notice)
  assert.equal(notice.attrs.role, 'status')
  assert.equal(notice.textContent, '남겼어요 · 되돌리기')
  assert.equal(one('pin-undo').tag, 'button')
  one('pin-undo').fire('click', { detail: 0 })
  assert.equal(one.all('board').length, 0)
  assert.equal(one.all('pin-notice').length, 0)

  one('keep').fire('click')
  one('dial').fire('keydown', 'ArrowLeft')
  one('keep').fire('click', { detail: 0 })
  const labels = () => one.all('pin').map(p => p.textContent)
  const both = labels()
  assert.equal(both.length, 2)
  one('pin-undo').fire('click')
  assert.ok(one('pin').textContent.includes('14.3'))
  assert.equal(one.all('pin-undo').length, 0)
  one('keep').fire('click')
  const superseded = one('pin-undo')
  one('unpin', n => n.dataset.readerKey === 'unpin:0').fire('click', { detail: 0 })
  superseded.fire('click')
  assert.ok(one('pin').textContent.includes('14.2'))
  assert.equal(one('pin-notice').textContent, '뺐어요 · 되돌리기')
  const undo = one('pin-undo')
  undo.fire('click')
  assert.deepEqual(labels(), both)
  assert.equal(one.all('pin-undo').length, 0)
  for (const [i, version] of ['14.3', '14.2'].entries()) {
    one('pin', n => n.dataset.readerKey === 'pin:' + i).fire('click')
    one('evidence').fire('click')
    assert.ok(one('origin').textContent.includes(version))
    one('origin-close').fire('click')
  }
  one('unpin', n => n.dataset.readerKey === 'unpin:1').fire('click')
  one('unpin').fire('click')
  assert.equal(one.all('board').length, 0)
  undo.fire('click')
  assert.equal(one.all('pin').length, 0)
  one('pin-undo').fire('click')
  assert.ok(one('pin').textContent.includes('14.3'))
  assert.equal(one.all('pin-notice').length, 0)
})

test('a toggle can be undone after removing the last pin, but a topic visit ends the edit', t => {
  const f = fixture(t)
  runtime(f, f.root, '24.7.3')
  history(f)
  const one = openSnapshot(renderWikiReaderSnapshot(f))
  const switchTopic = () => one('subject', n => n.attrs['aria-pressed'] === 'false').fire('click')
  one('subject', n => n.attrs.title === T.workspace).fire('click')
  one('part', n => n.textContent.includes('Codex')).fire('click')
  one('keep').fire('click')
  one('keep').fire('click')
  assert.equal(one.all('pin').length, 0)
  assert.equal(one('pin-notice').dataset.action, 'remove')
  one('pin-undo').fire('click')
  assert.ok(one('pin').textContent.includes('Codex'))
  one('unpin').fire('click')
  const expired = one('pin-undo')
  switchTopic()
  assert.equal(one.all('pin-undo').length, 0)
  switchTopic()
  expired.fire('click')
  assert.equal(one.all('pin').length, 0)
  assert.equal(one.all('pin-undo').length, 0)
})

const comparisonTimes = {
  receipt: '2026-12-26T18:24:46.843Z',
  citation: '2026-12-26T18:24:58.102Z',
  activation: '2026-12-26T20:09:24.127Z',
}

// Project a workspace and one independent response through the same isolated reader.
async function comparisonFixture(t) {
  const f = await workspaceFixture(t)
  const store = openOntologyStore({ dbPath: f.dbPath })
  try {
    const parts = ['receipt', 'citation'].map(aspect => ({ key: aspect, observation: bindHostObservation({
      feature: 'hooks', target: 'wiki-hook-delivery', provider: 'codex', version: '0.180.0',
      kind: 'observation', layer: 'virtual', source: 'runtime', environment: 'session',
      state: 'yes', timeSlice: 'past', at: comparisonTimes[aspect], sourceHash: 'e'.repeat(64), aspect,
    }, f.root) }))
    store.recordCapabilitySnapshot({
      subject: 'wiki-turn-evidence', concept: 'dev-wiki', layer: 'virtual', timeSlice: 'past',
      parts, expectedGraphHash: store.status().graphHash,
    }, { root: f.root })
  } finally { store.close() }
  const graph = createWikiReader(f.env, f.dataDir)({ includeActivity: false })
  const models = buildOntologyWorldLoopModel(graph).topics.map(({ id, label }) => ({
    id, label, reader: buildOntologyWorldLoopModel(graph, { subjectId: id }).focusedTopic.reader,
  }))
  const workspace = models.find(m => m.label === T.workspaceHooks)
  const turn = models.find(m => m.label === T.turnTitle)
  assert.ok(workspace && turn)
  const response = turn.reader.timeline[0]
  // The generic workspace uses a different root concept. Match it only in this display fixture.
  for (const frame of workspace.reader.timeline) {
    frame.root.conceptId = response.root.conceptId
    for (const part of frame.parts) {
      if (['list', 'approval', 'activation'].includes(part.proof.role)) part.proof.at = comparisonTimes.activation
    }
  }
  const current = workspace.reader.timeline.find(frame => frame.slice === 'present')
  const prior = workspace.reader.timeline.find(frame => frame.slice === 'past')
  const atRole = (frame, role) => frame.parts.find(p => p.proof.role === role)
  const activation = atRole(current, 'activation'), listing = atRole(current, 'list')
  const receipt = atRole(response, 'receipt'), citation = atRole(response, 'citation')
  assert.ok(activation.conceptId && activation.conceptId === receipt.conceptId && receipt.conceptId === citation.conceptId)
  // Make any substitution of a composition clock or display label for an individual proof observable.
  prior.at = Date.parse('2026-12-26T18:00:00.000Z')
  prior.time = '2026.12.27 03:00'
  current.at = Date.parse('2026-12-26T20:10:00.000Z')
  current.time = '2026.12.27 05:10'
  response.at = Date.parse(first)
  response.time = '2001.01.01 01:01'
  for (const item of [activation, receipt, citation]) item.proof.clock = '2001.01.01 01:01:01'
  const fixture = { topics: [workspace, turn], workspace, turn, prior, current, response, activation, listing, receipt, citation }
  const el = (tag, props = {}, ...children) => {
    const node = new Element(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue
      if (key === 'data') Object.assign(node.dataset, value)
      else if (key === 'style') Object.assign(node.style, value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : value)
    }
    node.append(...children.flat().filter(c => c != null && c !== false))
    return node
  }
  const renderSubjectReader = createOntologyReaderView({ el, svgEl: el })
  let revision = 0
  return (adjust = () => {}, state = {}) => {
    const data = structuredClone(fixture)
    adjust(data)
    const host = new Element('main'), mounted = ++revision
    const resolve = id => data.topics.find(topic => topic.id === id)
    mountOntologyReaderPanel({ host, topics: data.topics, resolve, state, el, renderSubjectReader,
      isCurrent: () => mounted === revision, T, activity: data.activity,
      decisionRoute: data.decisionRoute, preToolEntry: data.preToolEntry })
    return readerControls(host)
  }
}

function historyElements(node) {
  return node instanceof Element ? [node, ...node.children.flatMap(historyElements)] : []
}

function historyNodes(root, name) {
  return historyElements(root).filter(n => n.attrs.class?.split(' ').includes('egd-reader-history-' + name))
}

function historyNode(root, name) {
  const found = historyNodes(root, name)
  assert.equal(found.length, 1, name)
  return found[0]
}

function assertHistoryTick(one, anchor, position) {
  const rail = historyNode(one('history'), 'rail')
  assert.equal(rail.dataset.anchor, anchor)
  assert.equal(one('history-' + anchor).parentNode, rail)
  if (position === null) {
    assert.equal(historyNodes(rail, 'tick').length, 0)
    assert.equal(rail.style['--history-at'], undefined)
    return
  }
  const tick = historyNode(rail, 'tick')
  assert.equal(tick.attrs['aria-hidden'], 'true')
  assert.equal(tick.style.left, position)
  assert.equal(rail.style['--history-at'], position)
  const sun = historyElements(one('history')).find(n => n.attrs.class === 'egd-reader-sun')
  assert.ok(sun?.style.left)
  assert.equal(rail.style['--history-sun-at'], sun.style.left)
}

function assertComparison(one, picked = 'none') {
  const section = one('history'), target = one('history-target')
  assert.equal(section.dataset.picked, picked)
  assert.equal(section.dataset.arriving, 'none')
  assert.equal(historyNode(section, 'rail').dataset.anchor, picked === 'none' ? 'receipt' : picked)
  assert.equal(target.dataset.filled, String(picked !== 'none'))
  for (const role of ['receipt', 'citation']) {
    const chip = one('history-' + role)
    assert.equal(chip.tag, 'button')
    assert.equal(chip.attrs['aria-pressed'], String(picked === role))
  }
  if (picked === 'none') {
    assert.equal(historyNode(target, 'result').textContent, '쪽지를 구슬에 대면 시차가, 구슬을 쪽지로 옮기면 그때 기록이 보여요.')
    assert.equal(one.all('history-snapshot').length, 0)
    assert.equal(one.all('history-open').length, 0)
    assert.equal(one.all('history-clear').length, 0)
  } else {
    const actions = historyNode(section, 'actions')
    assert.equal(historyNode(actions, 'snapshot'), one('history-snapshot'))
    assert.equal(one('history-snapshot').textContent, '위 블록을 그때로')
    assert.equal(historyNode(actions, 'open'), one('history-open'))
    assert.equal(historyNode(actions, 'clear'), one('history-clear'))
    assert.equal(one('history-open').textContent, picked === 'receipt' ? '이 수신 기록 열기' : '이 인용 기록 열기')
    assert.equal(one('history-clear').textContent, '비교 접기')
  }
}

test('the history rail compares individual KST instants and never attributes receipt to activation', async t => {
  const mount = await comparisonFixture(t)
  const one = mount(data => { data.activity = activity })
  const section = one('history')
  const panel = one('table'), spread = panel.parentNode
  assert.ok(panel.attrs.class.includes('egd-reader-cutaway'))
  assert.ok(spread.attrs.class.includes('egd-reader-spread'))
  assert.equal(spread.dataset.chronology, 'true')
  assert.equal(spread.children[spread.children.indexOf(panel) + 1], section)
  assert.equal(section.attrs.class, 'egd-reader-history')
  assert.equal(historyNode(section, 'target'), one('history-target'))
  const heading = historyNode(section, 'heading')
  assert.ok(heading.textContent.includes('다른 시점의 기록') && heading.textContent.includes('한국 시각'))
  const reference = historyNode(one('history-target'), 'reference').textContent
  assert.equal(reference, '활성 확인 · 2026.12.27 05:09:24.127')
  const rail = historyNode(section, 'rail')
  const dial = one('dial')
  assert.equal(dial.attrs.role, 'slider')
  assert.ok(dial.attrs.class.includes('egd-reader-dial'))
  const contents = historyElements(section)
  const order = [heading, one('history-target'), dial, rail].map(n => contents.indexOf(n))
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])))
  assert.doesNotMatch(section.textContent + dial.attrs['aria-valuetext'], /UTC/)
  const chips = historyNodes(rail, 'chip')
  assert.equal(chips.length, 2)
  for (const [role, time] of [['receipt', '03:24:46.843'], ['citation', '03:24:58.102']]) {
    const chip = one('history-' + role)
    assert.ok(chips.includes(chip))
    assert.equal(chip.dataset.later, 'false')
    assert.equal(historyNode(chip, 'clock').textContent, '2026.12.27 ' + time)
  }
  assert.doesNotMatch(section.textContent, /canary|2001\.01|01:01:01|capability\.|[a-f0-9]{32}/)
  assertComparison(one)
  one('history-receipt').fire('click', { detail: 0 })
  assertComparison(one, 'receipt')
  assert.equal(historyNode(one('history-target'), 'result').textContent, '이 수신 기록은 활성을 확인한 시각보다 1시간 44분 37.284초 앞서요.')
  assert.equal(historyNode(one('history-target'), 'caution').textContent, '이 설정 때문에 받았는지는 기록에 없어요.')
  const staleOpen = one('history-open')
  const tap = one('history-citation')
  pointer(tap, 'pointerdown', 410, 640)
  pointer(tap, 'pointerup', 411, 640)
  tap.fire('click', { detail: 1 })
  staleOpen.fire('click')
  assertComparison(one, 'citation')
  assert.equal(historyNode(one('history-target'), 'result').textContent, '이 인용 기록은 활성을 확인한 시각보다 1시간 44분 26.025초 앞서요.')
  assert.equal(historyNode(one('history-target'), 'caution').textContent, '이 설정 때문에 인용했는지는 기록에 없어요.')
  one('history-clear').fire('click')
  assertComparison(one)
  assert.equal(one.all('pin').length, 0)

  one('history-receipt').fire('click')
  one('part', n => n.dataset.role === 'activation').fire('click')
  assert.equal(one('table').dataset.layered, 'true')
  assert.equal(one.all('history').length, 0)
  assert.equal(one('folder').attrs['aria-expanded'], 'false')
  one('folder').fire('click')
  assertIdleResult(one)
  one('part', n => n.dataset.role === 'activation').fire('click')
  assert.equal(one.all('activity').length, 0)
  assertComparison(one)
  one('history-citation').fire('click')
  one('appearance').fire('click')
  assert.equal(one.all('history').length, 0)
  one('appearance').fire('click')
  assertComparison(one)
})

test('KST clocks always show milliseconds and the comparison preserves exact, whole and fractional seconds', async t => {
  const mount = await comparisonFixture(t)
  for (const [at, clock, later, distance] of [
    ['2026-12-26T20:09:23.127Z', '05:09:23.127', 'false', '1초 앞서요.'],
    ['2026-12-26T20:09:24.000Z', '05:09:24.000', 'false', '0.127초 앞서요.'],
    ['2026-12-26T20:09:24.126Z', '05:09:24.126', 'false', '0.001초 앞서요.'],
    [comparisonTimes.activation, '05:09:24.127', 'false', null],
    ['2026-12-26T20:09:24.128Z', '05:09:24.128', 'true', '0.001초 뒤예요.'],
    ['2026-12-26T20:09:24.227Z', '05:09:24.227', 'true', '0.100초 뒤예요.'],
    ['2026-12-26T20:09:25.177Z', '05:09:25.177', 'true', '1.050초 뒤예요.'],
    ['2026-12-26T20:10:24.132Z', '05:10:24.132', 'true', '1분 0.005초 뒤예요.'],
  ]) {
    const one = mount(({ citation }) => { citation.proof.at = at })
    assert.equal(historyNode(one('history-citation'), 'clock').textContent, '2026.12.27 ' + clock)
    assert.equal(one('history-citation').dataset.later, later)
    one('history-citation').fire('click')
    assertComparison(one, 'citation')
    const expected = distance === null ? '이 인용 기록과 활성 확인의 시각이 같아요.'
      : '이 인용 기록은 활성을 확인한 시각보다 ' + distance
    assert.equal(historyNode(one('history-target'), 'result').textContent, expected, at)
  }
})

test('visiting a proof returns to its comparison, but moving the dial starts a fresh comparison', async t => {
  const mount = await comparisonFixture(t)
  const one = mount()
  for (const role of ['receipt', 'citation']) {
    one('history-' + role).fire('click', { detail: 0 })
    one('history-open').fire('click', { detail: 0 })
    assert.equal(one('table').dataset.presentation, 'turn')
    assert.equal(one('part', n => n.dataset.role === role).attrs['aria-pressed'], 'true')
    assert.equal(one.all('history').length, 0)
    assert.equal(one('history-back').textContent, '구성으로 돌아가기')
    one('history-back').fire('click', { detail: 0 })
    assert.equal(one('table').dataset.presentation, 'workspace')
    assert.equal(one.all('history-back').length, 0)
    assertComparison(one, role)
  }
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  for (const name of ['history', 'history-target', 'history-open', 'history-back']) assert.equal(one.all(name).length, 0)
  assert.notEqual(one('table').parentNode.dataset.chronology, 'true')
  assert.equal(one('dial').parentNode, one('table'))
  one('dial').fire('keydown', 'End')
  assert.equal(one('table').dataset.slice, 'present')
  assertComparison(one)
})

test('a matching name cannot join a different concept, engine, incomplete frame or invalid proof', async t => {
  const mount = await comparisonFixture(t)
  assertComparison(mount())
  const rejected = (change, reason) => {
    const one = mount(change)
    assert.equal(one.all('history').length, 0, reason)
    assert.equal(one.all('history-open').length, 0, reason)
  }
  rejected(({ response }) => { response.root.conceptId = 'other-workspace' }, 'root concept')
  rejected(({ activation }) => { activation.conceptId = 'other-hook' }, 'hook concept')
  rejected(({ receipt }) => { receipt.proof.engine = 'Antigravity' }, 'engine')
  rejected(({ receipt }) => { receipt.parentKey = 'unrelated-response' }, 'foreign parent')
  rejected(({ activation, current }) => { activation.parentKey = current.root.itemKey }, 'not a child of the list')
  rejected(({ listing }) => { listing.proof.at = first }, 'different listing instant')
  rejected(({ response, receipt }) => { response.byKey.delete(receipt.itemKey) }, 'unavailable occurrence')
  rejected(({ topics, turn }) => { topics.push({ ...turn, id: 'ambiguous-turn' }) }, 'ambiguous response topic')
  for (const which of ['current', 'response']) {
    for (const flag of ['planned', 'cancelled', 'partial', 'unverified', 'example']) {
      rejected(data => { data[which][flag] = true }, which + ' ' + flag)
    }
  }
  const onlyReceipt = one => {
    assert.equal(one('history').dataset.picked, 'none')
    assert.equal(one.all('history-citation').length, 0)
    assertHistoryTick(one, 'receipt', '50%')
    assert.equal(historyNode(one('history-target'), 'result').textContent, T.historySingle)
    one('history-receipt').fire('click')
    assert.equal(one('history').dataset.picked, 'receipt')
    assert.equal(one('history-open').textContent, '이 수신 기록 열기')
  }
  onlyReceipt(mount(({ citation }) => { citation.proof.at = '2026-12-26T18:24:46.842Z' }))
  onlyReceipt(mount(({ citation }) => { citation.proof.engine = 'Antigravity' }))
  onlyReceipt(mount(({ citation }) => { citation.conceptId = 'unrelated-hook' }))
  for (const patch of [
    { verified: false }, { stale: true }, { simulation: true }, { stale: undefined }, { simulation: undefined },
    { state: 'unknown' }, { wasPlan: true }, { at: 'invalid' }, { at: '2026-02-30T10:20:30.000Z' },
  ]) {
    for (const role of ['activation', 'receipt']) {
      rejected(data => Object.assign(data[role].proof, patch), role + ' ' + Object.keys(patch)[0])
    }
    onlyReceipt(mount(({ citation }) => Object.assign(citation.proof, patch)))
  }
})

test('the latest receipt cannot borrow a citation from another response or break an exact time tie', async t => {
  const mount = await comparisonFixture(t)
  const pair = at => mount(({ turn, response, citation }) => {
    const other = structuredClone(response)
    other.key += '-other'
    other.root.itemKey = other.key
    for (const part of other.parts) {
      part.itemKey += '-other'
      part.parentKey = other.key
      if (part.proof.role === 'receipt') part.proof.at = at
    }
    other.byKey = new Map([other.root, ...other.parts].map(p => [p.itemKey, p]))
    turn.reader.byKey.set(other.key, other)
    turn.reader.timeline.push(other)
    turn.reader.columns.find(c => c.slice === 'past').frames.push(other)
    response.parts = response.parts.filter(part => part !== citation)
    response.root.children = response.parts
    response.byKey.delete(citation.itemKey)
  })
  assert.equal(pair(comparisonTimes.receipt).all('history').length, 0)
  const one = pair('2026-12-26T18:23:46.843Z')
  assert.equal(one.all('history-citation').length, 0)
  assert.equal(historyNode(one('history-receipt'), 'clock').textContent, '2026.12.27 03:24:46.843')
  one('history-receipt').fire('click')
  assert.equal(one('history-open').textContent, '이 수신 기록 열기')
  one('history-open').fire('click')
  assert.equal(one('part', n => n.dataset.role === 'receipt').attrs['aria-pressed'], 'true')
  assert.equal(one.all('part').some(n => n.dataset.role === 'citation'), false)
})

test('refreshing the projection cannot reopen removed or replaced evidence', async t => {
  const mount = await comparisonFixture(t)
  const state = {}
  const one = mount(undefined, state)
  one('history-receipt').fire('click')
  const previousOpen = one('history-open')
  const missing = mount(({ topics }) => { topics.pop() }, state)
  assert.equal(missing.all('history').length, 0)
  previousOpen.fire('click')
  assert.equal(missing('table').dataset.presentation, 'workspace')
  const restored = mount(undefined, state)
  assertComparison(restored)
  restored('history-citation').fire('click')
  const changed = mount(({ citation }) => { citation.proof.at = '2026-12-26T20:10:24.127Z' }, state)
  assertComparison(changed)
  assert.equal(changed('history-citation').dataset.later, 'true')
  changed('history-citation').fire('click')
  assertComparison(changed, 'citation')
  assert.ok(historyNode(changed('history-target'), 'result').textContent.includes('1분 뒤예요.'))
  changed('history-open').fire('click')
  const removed = mount(({ topics }) => { topics.pop() }, state)
  assert.equal(removed('table').dataset.presentation, 'workspace')
  assert.equal(removed.all('history-back').length, 0)
  assert.equal(removed.all('history-open').length, 0)

  const snapshotState = {}
  const visiting = mount(undefined, snapshotState)
  visiting('history-receipt').fire('click')
  visiting('history-snapshot').fire('click')
  const previousRestore = visiting('history-restore')
  const withdrawn = mount(({ topics }) => { topics.pop() }, snapshotState)
  previousRestore.fire('click')
  for (const name of ['history', 'history-context', 'history-restore']) assert.equal(withdrawn.all(name).length, 0)
})

test('history drag previews are transient and dropping on either the result or the dial compares a proof', async t => {
  const mount = await comparisonFixture(t)
  const one = mount()
  const begin = () => {
    const target = one('history-target'), chip = one('history-receipt')
    target.getBoundingClientRect = () => ({ left: 100, top: 600, right: 320, bottom: 680, width: 220, height: 80 })
    chip.getBoundingClientRect = () => ({ left: 400, top: 600, right: 560, bottom: 680, width: 160, height: 80 })
    const end = drag(chip, -270, 0)
    assert.equal(target.dataset.near, 'true')
    assert.equal(target.dataset.filled, 'false')
    const ghost = historyNode(one.host, 'float')
    assert.notEqual(ghost.attrs.role, 'dialog')
    assert.equal(ghost.attrs['aria-hidden'], 'true')
    assert.equal(historyNode(ghost, 'clock').textContent, '2026.12.27 03:24:46.843')
    const [left, top] = boxes['egd-reader-history-float']
    assert.equal(parseFloat(ghost.style.left) + left, 210)
    assert.equal(parseFloat(ghost.style.top) + top, 640)
    return end
  }
  const clean = () => {
    assert.equal(historyNodes(one.host, 'float').length, 0)
    assert.equal(one('history-target').dataset.near, 'false')
    assertComparison(one)
  }
  for (const type of ['pointercancel', 'lostpointercapture']) {
    begin()(type)
    clean()
  }
  const release = begin()
  one('history').fire('keydown', 'Escape')
  release('pointerup')
  clean()
  begin()
  pointer(one('history-receipt'), 'pointerup', 370, 640)
  clean()
  begin()('pointerup')
  assert.equal(historyNodes(one.host, 'float').length, 0)
  assertComparison(one, 'receipt')
  one('history').fire('keydown', { key: 'Escape', isComposing: true })
  assertComparison(one, 'receipt')
  one('history').fire('keydown', 'Escape')
  clean()

  // The citation starts at (630, 640). The dial at (440, 525) is outside the result.
  drag(one('history-citation'), -190, -115)('pointercancel')
  clean()
  drag(one('history-citation'), -190, -115)('pointerup')
  assertComparison(one, 'citation')
  assert.equal(one('table').dataset.slice, 'present')
  assert.equal(one.all('history-context').length, 0)
})

function assertVisitedSnapshot(one, message, index = 0) {
  assert.equal(one('table').dataset.presentation, 'workspace')
  assert.equal(one('table').dataset.slice, 'past')
  assert.equal(one('dial').attrs['aria-valuenow'], String(index))
  assert.equal(one.all('history-target').length, 0)
  assert.equal(one.all('history-open').length, 0)
  assert.equal(one.all('history-back').length, 0)
  assert.equal(one('history-context').attrs.role, 'status')
  assert.equal(one('history-context').textContent, message)
  assert.equal(one('history-use').textContent, T.historyUseUnknown)
  assert.equal(one('history-restore').textContent, '보던 기록으로')
}

test('the snapshot button visits the last actual configuration and restores the selected comparison', async t => {
  const mount = await comparisonFixture(t)
  const one = mount()
  one('history-receipt').fire('click', { detail: 0 })
  assert.equal(one.all('history-use').length, 0)
  one('history-snapshot').fire('click', { detail: 0 })
  assertVisitedSnapshot(one, '03:24:46.843 이전의 마지막 기록이에요.')
  assert.equal(one('history-use').textContent, '이 구성이 답변에 쓰였는지는 알 수 없어요.')
  assert.equal(one.all('history-device').length, 0)
  assert.ok(one('table').textContent.includes('14.2'))
  assert.equal(one.all('part').some(n => n.dataset.role === 'activation'), false)
  one('history-restore').fire('click', { detail: 0 })
  assert.equal(one('table').dataset.slice, 'present')
  assert.equal(one.all('history-context').length, 0)
  assert.equal(one.all('history-use').length, 0)
  assert.equal(one.all('history-restore').length, 0)
  assertComparison(one, 'receipt')
  one('history-open').fire('click')
  assert.equal(one('table').dataset.presentation, 'turn')
  assert.equal(one.all('history-restore').length, 0)
  one('history-back').fire('click')
  assertComparison(one, 'receipt')
  one('history-snapshot').fire('click')
  const oldRestore = one('history-restore')
  one('dial').fire('keydown', 'End')
  oldRestore.fire('click')
  assert.equal(one.all('history-context').length, 0)
  assert.equal(one.all('history-use').length, 0)
  assert.equal(one.all('history-restore').length, 0)
  assertComparison(one)
})

test('dragging the knob over a chip previews a destination and visits only the released chip', async t => {
  const mount = await comparisonFixture(t)
  const one = mount()
  const dial = one('dial')
  const overReceipt = () => {
    pointer(dial, 'pointerdown', 780, 525)
    pointer(dial, 'pointermove', 250, 640)
    assert.equal(one('history').dataset.arriving, 'receipt')
    assert.equal(one('table').dataset.slice, 'present')
    assert.equal(one.all('history-restore').length, 0)
  }
  for (const type of ['pointercancel', 'lostpointercapture']) {
    overReceipt()
    pointer(dial, type, 250, 640)
    assertComparison(one)
    assert.equal(dial.attrs['aria-valuenow'], '1')
  }
  overReceipt()
  assert.equal(dial.fire('keydown', 'Escape').defaultPrevented, true)
  pointer(dial, 'pointerup', 250, 640)
  assertComparison(one)
  overReceipt()
  pointer(dial, 'pointerup', 440, 640)
  assertComparison(one)
  assert.equal(one('table').dataset.slice, 'present')
  overReceipt()
  pointer(dial, 'pointermove', 630, 640)
  assert.equal(one('history').dataset.arriving, 'citation')
  pointer(dial, 'pointerup', 630, 640)
  assertVisitedSnapshot(one, '03:24:58.102 이전의 마지막 기록이에요.')
  one('history-restore').fire('click')
  assertComparison(one, 'citation')
})

// A second independent historical occurrence supplies a distinct stop even when its time is tied.
function addWorkspaceStop({ workspace, prior }, at) {
  const copy = structuredClone(prior)
  copy.key += '-extra'
  copy.root.itemKey = copy.key
  copy.at = at
  copy.time = new Date(at + 9 * 3600000).toISOString().slice(0, 16).replaceAll('-', '.').replace('T', ' ')
  for (const part of copy.parts) {
    part.itemKey += '-extra'
    part.parentKey += '-extra'
  }
  copy.byKey = new Map([copy.root, ...copy.parts].map(p => [p.itemKey, p]))
  workspace.reader.byKey.set(copy.key, copy)
  workspace.reader.timeline.splice(1, 0, copy)
  workspace.reader.columns.find(c => c.slice === 'past').frames.unshift(copy)
  return copy
}

test('receipt and citation select their own latest eligible stop, including exact times and ties', async t => {
  const mount = await comparisonFixture(t)
  const received = Date.parse(comparisonTimes.receipt)
  // The middle stop is just 1 ms after receipt. Both gaps use their ordinal midpoint.
  const one = mount(data => addWorkspaceStop(data, received + 1))
  assert.equal(one('dial').attrs['aria-valuemax'], '2')
  assertHistoryTick(one, 'receipt', '25%')
  one('history-receipt').fire('click')
  assertHistoryTick(one, 'receipt', '25%')
  one('history-snapshot').fire('click')
  assertVisitedSnapshot(one, '03:24:46.843 이전의 마지막 기록이에요.', 0)
  assert.equal(one.all('history-device').length, 0)
  assertHistoryTick(one, 'receipt', '25%')
  one('history-restore').fire('click')
  one('history-citation').fire('click')
  assertHistoryTick(one, 'citation', '75%')
  one('history-snapshot').fire('click')
  assertVisitedSnapshot(one, '03:24:58.102 이전의 마지막 기록이에요.', 1)
  // This copy has the same host data as the earlier stop, but no link from the current configuration.
  assert.equal(one('history-device').textContent, T.historyDeviceUnknown)
  assert.doesNotMatch(one('history-device').textContent, /답변|답에/)
  assertHistoryTick(one, 'citation', '75%')
  one('history-restore').fire('click')
  assert.equal(one.all('history-device').length, 0)
  assert.equal(one.all('history-use').length, 0)
  assertHistoryTick(one, 'citation', '75%')
  one('history-clear').fire('click')
  assertHistoryTick(one, 'receipt', '25%')
  const exact = mount(({ prior }) => { prior.at = received })
  assertHistoryTick(exact, 'receipt', '0%')
  exact('history-receipt').fire('click')
  exact('history-snapshot').fire('click')
  assertVisitedSnapshot(exact, '03:24:46.843 같은 시각에 확인한 기록이에요.')
  assert.equal(exact.all('history-device').length, 0)
  exact('history').fire('keydown', 'Escape')
  assert.equal(exact.all('history-use').length, 0)
  assertComparison(exact, 'receipt')
  const self = mount(({ citation, current }) => { citation.proof.at = new Date(current.at).toISOString() })
  self('history-citation').fire('click')
  self('history-snapshot').fire('click')
  assert.equal(self('table').dataset.slice, 'present')
  assert.equal(self('history-context').textContent, T.historySame('05:10:00.000'))
  assert.equal(self.all('history-device').length, 0)
  assert.equal(self('history-use').textContent, T.historyUseUnknown)
  self('history-restore').fire('click')
  assert.equal(self.all('history-use').length, 0)
  assertComparison(self, 'citation')
  for (const [adjust, message] of [
    [({ prior }) => { prior.at = received + 1 }, T.historyMissing],
    [data => addWorkspaceStop(data, data.prior.at), T.historyTie],
    [({ prior }) => { prior.planned = true }, T.historyMissing],
    [({ prior }) => { prior.cancelled = true }, T.historyMissing],
    [({ prior }) => { prior.partial = true }, T.historyMissing],
    [({ prior }) => { prior.unverified = true }, T.historyMissing],
    [({ prior }) => { prior.root.conceptId = 'another-workspace' }, T.historyMissing],
  ]) {
    const stay = mount(adjust)
    stay('history-receipt').fire('click')
    stay('history-snapshot').fire('click')
    assert.equal(stay('table').dataset.slice, 'present', message)
    assert.equal(stay('history-context').textContent, message)
    assert.equal(stay.all('history-device').length, 0, message)
    assert.equal(stay.all('history-use').length, 0, message)
    stay('history-restore').fire('click')
    assertComparison(stay, 'receipt')
  }
})

test('visiting an earlier configuration needs a unique physical host continuation at every step to omit the device caution', async t => {
  const mount = await comparisonFixture(t)
  const hostLink = pair => pair.after?.proof?.role === 'host'
  const visit = adjust => {
    const one = mount(data => {
      const { prior, current } = data
      // The receipt still selects prior. Insert a linked configuration between prior and current.
      const middle = addWorkspaceStop(data, Date.parse(comparisonTimes.receipt) + 1)
      middle.basis = prior.key
      middle.hasBasis = true
      middle.comparable = true
      middle.continued = prior.parts.map((before, i) => ({ kind: 'continues_as', before, after: middle.parts[i] }))
      current.basis = middle.key
      for (const pair of [...current.continued, ...current.changes]) {
        if (pair.before) pair.before = middle.parts[prior.parts.indexOf(pair.before)]
      }
      assert.ok(current.continued.some(hostLink))
      adjust?.(middle, current, prior)
    })
    one('history-receipt').fire('click')
    one('history-snapshot').fire('click')
    assertVisitedSnapshot(one, '03:24:46.843 이전의 마지막 기록이에요.')
    return one.all('history-device').map(node => node.textContent)
  }
  assert.deepEqual(visit(), [])
  const unknown = [T.historyDeviceUnknown]
  assert.deepEqual(visit((middle, current, prior) => {
    const host = middle.continued.find(hostLink).before
    prior.parts = prior.parts.filter(part => part !== host)
    prior.byKey.delete(host.itemKey)
    prior.root.children = host.children
    for (const child of host.children) child.parentKey = prior.root.itemKey
    middle.continued = middle.continued.filter(pair => pair.before !== host)
  }), unknown, 'the earlier configuration contains only virtual parts')
  assert.deepEqual(visit(middle => {
    middle.continued = middle.continued.filter(pair => !hostLink(pair))
  }), unknown, 'only virtual links survive the earlier step')
  assert.deepEqual(visit((middle, current) => {
    const host = current.continued.find(hostLink)
    current.continued = current.continued.filter(pair => pair !== host)
    current.changes.push({ ...host, kind: 'replaced_by' })
  }), unknown, 'a replacement at the later step cannot carry the earlier host')
  assert.deepEqual(visit(middle => {
    middle.continued.push({ ...middle.continued.find(hostLink) })
  }), unknown, 'ambiguous host links')
})

test('a marker follows the selected proof to an exact stop or the middle of a shared gap', async t => {
  const mount = await comparisonFixture(t)
  const cited = Date.parse(comparisonTimes.citation)
  const exact = mount(data => addWorkspaceStop(data, cited))
  assertHistoryTick(exact, 'receipt', '25%')
  exact('history-citation').fire('click', { detail: 0 })
  assertHistoryTick(exact, 'citation', '50%')
  exact('history-open').fire('click')
  exact('history-back').fire('click')
  assertHistoryTick(exact, 'citation', '50%')
  exact('history').fire('keydown', 'Escape')
  assertHistoryTick(exact, 'receipt', '25%')

  const edge = mount(({ citation, current }) => { citation.proof.at = new Date(current.at).toISOString() })
  edge('history-citation').fire('click')
  assertHistoryTick(edge, 'citation', '100%')
  // Both proofs can lie over the opposite chip in a narrow reader. The anchor
  // must still change, even when the tick and the order of the chips do not.
  for (const [adjust, position] of [
    [data => addWorkspaceStop(data, cited + 1), '25%'],
    [undefined, '50%'],
    [data => addWorkspaceStop(data, Date.parse(comparisonTimes.receipt) - 1), '75%'],
  ]) {
    const shared = mount(adjust)
    assertHistoryTick(shared, 'receipt', position)
    shared('history-citation').fire('click')
    assertHistoryTick(shared, 'citation', position)
    const chips = historyNodes(shared('history'), 'chip')
    assert.equal(chips[0], shared('history-receipt'))
    assert.equal(chips[1], shared('history-citation'))
    shared('history-citation').fire('click')
    assertHistoryTick(shared, 'receipt', position)
  }
})

test('the selected proof has no marker outside the timeline or on ambiguous stops', async t => {
  const mount = await comparisonFixture(t)
  const early = mount(({ prior }) => { prior.at = Date.parse(comparisonTimes.receipt) + 1 })
  assertHistoryTick(early, 'receipt', null)
  early('history-citation').fire('click')
  assertHistoryTick(early, 'citation', '50%')
  early('history-clear').fire('click')
  assertHistoryTick(early, 'receipt', null)

  const late = mount(({ citation, current }) => { citation.proof.at = new Date(current.at + 1).toISOString() })
  assertHistoryTick(late, 'receipt', '50%')
  late('history-citation').fire('click')
  assertComparison(late, 'citation')
  assertHistoryTick(late, 'citation', null)
  late('history-receipt').fire('click')
  assertHistoryTick(late, 'receipt', '50%')
  for (const adjust of [
    data => addWorkspaceStop(data, data.prior.at),
    data => addWorkspaceStop(data, data.prior.at - 1),
    ({ prior }) => { prior.at = NaN },
  ]) {
    const one = mount(adjust)
    assertComparison(one)
    assertHistoryTick(one, 'receipt', null)
    one('history-citation').fire('click')
    assertComparison(one, 'citation')
    assertHistoryTick(one, 'citation', null)
  }
})

const coverage = {
  stage: 'prompt_preparation', firstDay: activity.firstDay, lastDay: activity.lastDay, readAt: activity.readAt,
  counts: {
    hookEvidence: { prepared: 30, repeated: 0, missing: 1 },
    composition: { prepared: 19, repeated: 0, missing: 0 },
    design: { prepared: 19, repeated: 2, missing: 0 },
  },
}

function bundleParts(root, name) {
  return historyElements(root).filter(node => node.attrs.class?.split(' ').includes('egd-reader-' + name))
}

function bundlePart(root, name) {
  const matches = bundleParts(root, name)
  assert.equal(matches.length, 1, name)
  return matches[0]
}

const leaf = (one, section) => one('leaf', node => node.dataset.section === section)

function leafPlacement(one, section) {
  const node = leaf(one, section)
  return [node.dataset.slot, node.style['--leaf-x'], node.style['--leaf-y']]
}

function assertNoLeafComparison(one) {
  assert.equal(one.all('bundle-join').length, 0)
  for (const name of ['bundle-compare', 'bundle-difference', 'bundle-limit']) {
    assert.equal(bundleParts(one.host, name).length, 0, name)
  }
  for (const bundle of one.all('bundle')) {
    assert.equal(bundle.dataset.joined, 'false')
    assert.equal(bundle.dataset.near, 'false')
  }
}

function assertLeafComparison(one, difference = null) {
  const bundle = one('bundle'), joined = difference !== null
  const leaves = bundlePart(bundle, 'leaves'), compare = bundlePart(bundle, 'bundle-compare')
  const siblings = leaves.parentNode.children
  assert.equal(siblings[siblings.indexOf(leaves) + 1], compare)
  const note = bundlePart(bundle, 'bundle-note')
  assert.equal(note.parentNode, leaves.parentNode)
  assert.equal(note.attrs.role, 'status')
  assert.equal(bundle.dataset.joined, String(joined))
  assert.equal(bundle.dataset.near, 'false')
  const join = one('bundle-join')
  assert.equal(bundlePart(compare, 'bundle-join'), join)
  assert.equal(join.tag, 'button')
  assert.equal(join.attrs.type, 'button')
  assert.equal(join.dataset.readerKey, 'bundle-join')
  assert.equal(join.attrs['aria-pressed'], String(joined))
  assert.equal(join.textContent, joined ? '다시 떼기' : '속지 맞대기')
  if (!joined) {
    assert.equal(bundleParts(bundle, 'bundle-difference').length, 0)
    assert.equal(bundleParts(bundle, 'bundle-limit').length, 0)
    return
  }
  const result = bundlePart(compare, 'bundle-difference')
  assert.equal(result.tag, 'span')
  assert.equal(result.attrs.role, 'status')
  assert.equal(result.textContent, difference)
  const limit = bundlePart(compare, 'bundle-limit')
  assert.equal(limit.parentNode, result.parentNode)
  assert.equal(limit.textContent, '같은 질문에 쓰려던 것인지, AI가 받았거나 답에 썼는지는 알 수 없어요.')
}

function assertBundle(one, open) {
  const bundle = one('bundle'), handle = one('bundle-handle')
  assert.equal(bundle, bundlePart(one.host, 'bundle'))
  assert.equal(bundle.dataset.open, String(open))
  assert.equal(handle, bundlePart(bundle, 'bundle-handle'))
  assert.equal(handle.tag, 'button')
  assert.equal(handle.attrs['aria-expanded'], String(open))
  assert.equal(bundlePart(handle, 'bundle-name').textContent, '질문에 붙이려고 준비한 횟수')
  assert.doesNotMatch(handle.textContent, /UTC/)
  if (!open) {
    assert.equal(one.all('leaf').length, 0)
    assert.doesNotMatch(bundle.textContent, /\d+회/)
    assertNoLeafComparison(one)
  }
}

function assertLeaves(one, ...selected) {
  const expected = new Set(selected)
  const extra = { hookEvidence: ' 별도로 준비 못 함 1회', composition: '', design: ' 이미 준비 2회' }
  const slots = new Set()
  const leaves = bundlePart(bundlePart(one('bundle'), 'bundle-body'), 'leaves')
  // The three labels keep their original places even when a different pair is out.
  assert.deepEqual(one.all('leaf').map(n => [n.dataset.section, n.dataset.inset]),
    [['hookEvidence', '0'], ['composition', '1'], ['design', '2']])
  for (const [section, label] of Object.entries({ hookEvidence: '훅 근거', composition: '구성', design: '설계' })) {
    const node = leaf(one, section)
    assert.ok(historyElements(leaves).includes(node))
    assert.equal(node.tag, 'button')
    assert.ok(node.attrs.class.split(' ').includes('egd-reader-leaf'))
    assert.equal(bundlePart(node, 'leaf-name').tag, 'span')
    assert.equal(bundlePart(node, 'leaf-name').textContent, label)
    assert.equal(node.attrs['aria-pressed'], String(expected.has(section)), section)
    const depth = Number(node.style['--leaf-depth'])
    assert.equal(depth, coverage.counts[section].prepared / 30, section)
    if (expected.has(section)) {
      assert.match(node.dataset.slot, /^[01]$/)
      slots.add(node.dataset.slot)
      const count = bundlePart(node, 'leaf-count')
      const main = '준비 ' + coverage.counts[section].prepared + '회'
      assert.equal(count.tag, 'span')
      assert.deepEqual(count.children.filter(n => n.tag === 'strong').map(n => n.textContent), [main])
      assert.equal(count.textContent, main + extra[section])
      if (extra[section]) assert.equal(bundlePart(count, 'leaf-extra').textContent, extra[section])
    } else {
      assert.equal(node.dataset.slot, undefined)
      assert.doesNotMatch(node.textContent, /\d+회/)
    }
  }
  assert.equal(slots.size, expected.size)
  if (expected.size < 2) assertNoLeafComparison(one)
}

test('the bundle keeps both selected leaves until one is returned and Escape follows selection order', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ coverage, activity })
  assertBundle(one, false)
  const reader = historyElements(one.host).find(n => n.attrs.class?.split(' ').includes('egd-ontology-reader'))
  assert.ok(historyElements(reader).includes(one('bundle')))
  assert.ok(!historyElements(one('table').parentNode).includes(one('bundle')))
  assert.equal(bundlePart(one('bundle-handle'), 'bundle-period').textContent, activityPeriod)
  one('bundle-handle').fire('click', { detail: 0 })
  assertBundle(one, true)
  const body = bundlePart(one('bundle'), 'bundle-body')
  assert.equal(bundlePart(body, 'bundle-scope').textContent, '공통 훅과 Antigravity를 함께 셌어요. 위 시간선과 별개예요.')
  const note = () => bundlePart(one('bundle'), 'bundle-note')
  assert.equal(note().attrs.role, 'status')
  assert.equal(note().textContent, '속지를 당기면 횟수가 보여요.')
  assertLeaves(one)
  leaf(one, 'design').fire('click', { detail: 0 })
  assertLeaves(one, 'design')
  assert.equal(note().textContent, '질문에 붙일 준비를 한 횟수예요. AI가 받았는지, 답에 반영했는지는 이 집계에 없어요.')
  leaf(one, 'hookEvidence').fire('click')
  assertLeaves(one, 'design', 'hookEvidence')
  assert.equal(note().textContent, '같은 질문에 쓰려던 것인지는 알 수 없어요. AI가 받았는지, 답에 썼는지도 이 숫자에 없어요.')
  assert.deepEqual(leafPlacement(one, 'design'), ['0', '0px', '0px'])
  assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['1', '0px', '0px'])
  leaf(one, 'composition').fire('click')
  assertLeaves(one, 'design', 'hookEvidence')
  assert.equal(note().textContent, '한 장을 넣으면 꺼낼 수 있어요.')
  assert.deepEqual(leafPlacement(one, 'design'), ['0', '0px', '0px'])
  assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['1', '0px', '0px'])
  leaf(one, 'design').fire('click')
  assertLeaves(one, 'hookEvidence')
  assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['1', '0px', '0px'])
  assert.equal(note().textContent, T.bundleHelp)
  leaf(one, 'composition').fire('click')
  assertLeaves(one, 'hookEvidence', 'composition')
  assert.deepEqual(leafPlacement(one, 'composition'), ['0', '0px', '0px'])
  assert.equal(note().textContent, T.bundlePair)
  // The newest selection is now in slot zero, ahead of the older leaf in slot one.
  one('bundle').fire('keydown', { key: 'Escape', isComposing: true })
  assertLeaves(one, 'hookEvidence', 'composition')
  one('bundle').fire('keydown', 'Escape')
  assertLeaves(one, 'hookEvidence')
  assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['1', '0px', '0px'])
  one('bundle').fire('keydown', 'Escape')
  assertLeaves(one)
  assert.equal(note().textContent, T.bundlePrompt)
  one('bundle').fire('keydown', 'Escape')
  assertBundle(one, false)
  one('bundle-handle').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  one('bundle-handle').fire('click')
  assertBundle(one, false)
  one('bundle-handle').fire('click')
  assertLeaves(one)
})

async function pinnedReaderIndex(f) {
  const { DatabaseSync } = await import('node:sqlite')
  const { createHash } = await import('node:crypto')
  const index = path.join(f.dataDir, 'agent-wiki', '.egdesk-dev-wiki.t3-index.sqlite')
  mkdirSync(path.dirname(index), { mode: 0o700 })
  writeFileSync(index, '', { flag: 'wx', mode: 0o600 })
  const scope = (root, file = f.dbPath) => createHash('sha256').update(JSON.stringify([root, file])).digest('hex')
  const edit = callback => {
    const db = new DatabaseSync(index)
    try { callback(db) } finally { db.close() }
  }
  f.env.EGDESK_DEV_WIKI_READER_INDEX = index
  return { index, scope, edit }
}

test('a public live total from an isolated host index never travels in the portable reader', async t => {
  const f = await workspaceFixture(t)
  const { index, scope, edit } = await pinnedReaderIndex(f)
  edit(db => {
    db.exec('CREATE TABLE hook_context_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, section TEXT, prepared INTEGER, repeated INTEGER, missing INTEGER)')
    const add = db.prepare('INSERT INTO hook_context_daily VALUES (?, ?, ?, ?, ?, ?, ?)')
    add.run(scope(f.root), coverage.firstDay, 'common', 'hookEvidence', 351821, 0, 1)
    add.run(scope(f.root), coverage.lastDay, 'antigravity', 'hookEvidence', 253142, 2, 0)
    add.run(scope(f.other), coverage.lastDay, 'common', 'design', 416987, 0, 0)
  })
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(coverage.readAt) })
  const read = createWikiReader(f.env, f.dataDir)
  const plain = read({ includeActivity: false })
  assert.ok(plain.readerOnly && plain.snapshots.length)
  assert.equal(Object.hasOwn(plain, 'readerCoverage'), false)
  assert.equal(Object.hasOwn(plain, 'readerActivity'), false)
  assert.deepEqual(read(), { ...plain, readerCoverage: {
    ...coverage, counts: { hookEvidence: { prepared: 604963, repeated: 2, missing: 1 } },
  } })
  const stats = t.mock.method(fs, 'lstatSync')
  const html = renderWikiReaderSnapshot(f)
  assert.ok(!stats.mock.calls.some(call => call.arguments[0] === index))
  assert.doesNotMatch(JSON.stringify(topics(html)), /readerCoverage|prompt_preparation|hookEvidence|canary/)
  assert.doesNotMatch(html, /\b(?:351821|253142|604963|416987)\b/)
  assert.ok(!html.includes(scope(f.root)) && !html.includes(f.dir))
  const one = openSnapshot(html)
  for (const view of [T.textMode, T.sceneMode]) {
    assert.equal(one('appearance').textContent, view)
    assert.equal(one.all('bundle').length, 0)
    assertNoLeafComparison(one)
    assert.ok(!one.host.textContent.includes(T.bundleName))
    one('appearance').fire('click')
  }
})

// Only the test layout needs rectangles. Reapply them after each committed interaction.
function bundleLayout(one, width = 720) {
  const box = (node, left, top, width, height) => {
    node.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height })
  }
  const wide = width >= 640
  const folderWidth = wide ? 300 : width
  const slotWidth = (wide ? width - folderWidth : width) / 2
  box(one('table'), 40, 20, 800, 460)
  box(one('table').parentNode, 40, 20, 800, 540)
  box(one('bundle'), 80, 680, width, 320)
  box(one('bundle-handle'), 80, 680, folderWidth, 60)
  if (!one.all('leaf').length) return
  box(bundlePart(one('bundle'), 'leaves'), 80, 750, width, 200)
  for (const [i, node] of one.all('leaf').entries()) {
    if (node.dataset.slot === undefined) {
      box(node, 90 + i * folderWidth / 3, wide ? 790 : 870, folderWidth / 3 - 20, 60)
    } else {
      const inset = wide ? 26 : 10
      const slot = Number(node.dataset.slot), sheetWidth = slotWidth - 2 * inset
      const start = 80 + (wide ? folderWidth : 0)
      if (one('bundle').dataset.joined === 'true') {
        box(node, start + slotWidth - (slot === 0 ? sheetWidth : 0), 790, sheetWidth, 60)
      } else {
        const base = start + inset + slot * slotWidth
        box(node, base + parseFloat(node.style['--leaf-x']), 790 + parseFloat(node.style['--leaf-y']), sheetWidth, 60)
      }
    }
  }
}

test('vertical pulls open and close the bundle and a cancelled drag preserves the last leaf placement', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ coverage, activity })
  bundleLayout(one)
  drag(one('bundle-handle'), 80, 0)('pointerup')
  assertBundle(one, false)
  drag(one('bundle-handle'), 0, -70)('pointercancel')
  assertBundle(one, false)
  drag(one('bundle-handle'), 0, -70)('pointerup')
  assertBundle(one, true)
  bundleLayout(one)
  const sheet = () => leaf(one, 'hookEvidence')
  const position = () => [sheet().style['--leaf-x'], sheet().style['--leaf-y']]
  assert.deepEqual(position(), ['0px', '0px'])
  // The first pull opens at the automatic slot. Only a second pull moves the open leaf.
  drag(sheet(), 16, -12)('pointerup')
  assertLeaves(one, 'hookEvidence')
  assert.deepEqual(position(), ['0px', '0px'])
  bundleLayout(one)
  drag(sheet(), 16, -12)('pointerup')
  assert.deepEqual(position(), ['16px', '-12px'])
  bundleLayout(one, 480)
  drag(sheet(), 24, 0)('pointerup')
  assert.deepEqual(position(), ['16px', '-12px'])
  bundleLayout(one)
  for (const type of ['pointercancel', 'lostpointercapture', 'Escape']) {
    const release = drag(sheet(), -70, 60)
    assert.equal(sheet().dataset.dragging, 'true')
    if (type === 'Escape') {
      one('bundle').fire('keydown', 'Escape')
      release('pointerup')
    } else release(type)
    assert.equal(sheet().dataset.dragging, 'false')
    assert.equal(sheet().style.transform, '')
    assert.deepEqual(position(), ['16px', '-12px'])
    assertLeaves(one, 'hookEvidence')
  }
  // Clamp the requested position to the outside edge before CSS further limits each slot.
  drag(sheet(), 900, 600)('pointerup')
  bundleLayout(one)
  const bounds = bundlePart(one('bundle'), 'leaves').getBoundingClientRect()
  assert.equal(sheet().getBoundingClientRect().right, bounds.right)
  assert.equal(sheet().getBoundingClientRect().bottom, bounds.bottom)
  drag(one('bundle-handle'), 0, 70)('pointerup')
  assertBundle(one, false)
  one('bundle-handle').fire('click')
  assertLeaves(one)
  assert.deepEqual(position(), ['0px', '0px'])
  bundleLayout(one, 480)
  drag(sheet(), 50, -30)('pointerup')
  assertLeaves(one, 'hookEvidence')
  assert.deepEqual(position(), ['0px', '0px'])
  bundleLayout(one, 480)
  drag(sheet(), 50, -30)('pointerup')
  assert.deepEqual(position(), ['0px', '0px'])
  leaf(one, 'design').fire('click')
  assertLeaves(one, 'hookEvidence', 'design')
  assert.deepEqual(leafPlacement(one, 'design'), ['1', '0px', '0px'])
  bundleLayout(one, 480)
  drag(sheet(), 0, -110)('pointerup')
  assertLeaves(one, 'design')
  assert.deepEqual(leafPlacement(one, 'design'), ['1', '0px', '0px'])
})

test('a leaf released inside a narrow folder does not land on the timeline behind it', async t => {
  const one = (await liveWorkspace(t))({ coverage, activity })
  one('bundle-handle').fire('click')
  bundleLayout(one, 338)
  one('dial').getBoundingClientRect = () => ({ left: 80, top: 850, width: 338, height: 100, right: 418, bottom: 950 })
  drag(leaf(one, 'hookEvidence'), 24, 0)('pointerup')
  assertLeaves(one, 'hookEvidence')
  assert.equal(bundlePart(one('bundle'), 'bundle-note').textContent, T.bundleHelp)
})

test('pulling a third leaf waits for a free slot and preserves the other manual placement', async t => {
  const one = (await liveWorkspace(t))({ coverage, activity })
  const pull = (section, dx, dy) => {
    bundleLayout(one)
    return drag(leaf(one, section), dx, dy)
  }
  one('bundle-handle').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  leaf(one, 'design').fire('click')
  pull('design', -18, 12)('pointerup')
  const retained = ['1', '-18px', '12px']
  assert.deepEqual(leafPlacement(one, 'design'), retained)
  pull('composition', 36, 5)('pointerup')
  assertLeaves(one, 'hookEvidence', 'design')
  assert.equal(bundlePart(one('bundle'), 'bundle-note').textContent, '한 장을 넣으면 꺼낼 수 있어요.')
  assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['0', '0px', '0px'])
  assert.deepEqual(leafPlacement(one, 'design'), retained)
  leaf(one, 'hookEvidence').fire('click')
  assertLeaves(one, 'design')
  assert.deepEqual(leafPlacement(one, 'design'), retained)
  pull('composition', 36, 5)('pointerup')
  assertLeaves(one, 'design', 'composition')
  assert.equal(bundlePart(one('bundle'), 'bundle-note').textContent, T.bundlePair)
  assert.deepEqual(leafPlacement(one, 'composition'), ['0', '0px', '0px'])
  assert.deepEqual(leafPlacement(one, 'design'), retained)
  pull('composition', -15, 15)('pointerup')
  assert.deepEqual(leafPlacement(one, 'composition'), ['0', '-15px', '15px'])
  const release = pull('design', 35, -22)
  assert.equal(leaf(one, 'design').dataset.dragging, 'true')
  assert.equal(one('bundle').fire('keydown', 'Escape').defaultPrevented, true)
  release('pointerup')
  assertLeaves(one, 'design', 'composition')
  assert.deepEqual(leafPlacement(one, 'composition'), ['0', '-15px', '15px'])
  assert.deepEqual(leafPlacement(one, 'design'), retained)
  one('bundle').fire('keydown', 'Escape')
  assertLeaves(one, 'design')
  assert.deepEqual(leafPlacement(one, 'design'), retained)
})

test('the comparison button and Escape restore the two leaves before returning them in reverse order', async t => {
  const one = (await liveWorkspace(t))({ coverage, activity })
  one('bundle-handle').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  assertNoLeafComparison(one)
  leaf(one, 'composition').fire('click')
  assertLeafComparison(one)
  const note = () => bundlePart(one('bundle'), 'bundle-note')
  assert.equal(note().textContent, T.bundlePair)
  bundleLayout(one)
  drag(leaf(one, 'hookEvidence'), -14, 12)('pointerup')
  bundleLayout(one)
  drag(leaf(one, 'composition'), 16, -10)('pointerup')
  const separate = () => {
    assertLeaves(one, 'hookEvidence', 'composition')
    assertLeafComparison(one)
    assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['0', '-14px', '12px'])
    assert.deepEqual(leafPlacement(one, 'composition'), ['1', '16px', '-10px'])
  }
  separate()
  const difference = '훅 근거가 구성보다 11회 많아요.'
  // A keyboard-activated native button dispatches a click with no pointer detail.
  one('bundle-join').fire('click', { detail: 0 })
  assertLeafComparison(one, difference)
  assert.equal(one('table').dataset.joined, 'false')
  assert.ok(one('table').textContent.includes(T.checkEmpty + T.checkAbsent))
  one('bundle-join').fire('click', { detail: 1 })
  separate()
  one('bundle-join').fire('click')
  leaf(one, 'design').fire('click')
  assertLeaves(one, 'hookEvidence', 'composition')
  assertLeafComparison(one, difference)
  assert.equal(note().textContent, T.bundleFull)
  bundleLayout(one)
  drag(leaf(one, 'design'), 32, 10)('pointerup')
  assertLeafComparison(one, difference)
  assert.equal(note().textContent, T.bundleFull)
  one('bundle').fire('keydown', { key: 'Escape', isComposing: true })
  assertLeafComparison(one, difference)
  assert.equal(one('bundle').fire('keydown', 'Escape').defaultPrevented, true)
  separate()
  one('bundle').fire('keydown', 'Escape')
  assertLeaves(one, 'hookEvidence')
  assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['0', '-14px', '12px'])
  one('bundle').fire('keydown', 'Escape')
  assertLeaves(one)
  one('bundle').fire('keydown', 'Escape')
  assertBundle(one, false)
})

test('equal preparation counts follow slot order even when the later selection fills the first slot', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ coverage, activity })
  one('bundle-handle').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  leaf(one, 'design').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  leaf(one, 'composition').fire('click')
  assert.deepEqual(leafPlacement(one, 'composition'), ['0', '0px', '0px'])
  assert.deepEqual(leafPlacement(one, 'design'), ['1', '0px', '0px'])
  one('bundle-join').fire('click', { detail: 0 })
  // Both have 19 preparations. Only design also has two repeats.
  assertLeafComparison(one, '구성과 설계의 준비 횟수가 같아요.')
  leaf(one, 'composition').fire('click')
  assertLeaves(one, 'design')
  assert.deepEqual(leafPlacement(one, 'design'), ['1', '0px', '0px'])
  leaf(one, 'hookEvidence').fire('click')
  assertLeafComparison(one)
  const reversed = mount({ coverage, activity })
  reversed('bundle-handle').fire('click')
  leaf(reversed, 'design').fire('click')
  leaf(reversed, 'composition').fire('click')
  bundleLayout(reversed, 480)
  const release = drag(leaf(reversed, 'design'), 240, 0)
  assert.equal(reversed('bundle').dataset.near, 'true')
  release('pointerup')
  assertLeafComparison(reversed, '설계와 구성의 준비 횟수가 같아요.')
})

test('a drag can join the two centers or bring their facing edges together, and pulling apart restores both positions', async t => {
  const one = (await liveWorkspace(t))({ coverage, activity })
  one('bundle-handle').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  leaf(one, 'composition').fire('click')
  const left = () => leaf(one, 'hookEvidence')
  const right = () => leaf(one, 'composition')
  bundleLayout(one)
  drag(left(), -16, 10)('pointerup')
  bundleLayout(one)
  drag(right(), 14, -12)('pointerup')
  const restored = () => {
    assertLeafComparison(one)
    assert.deepEqual(leafPlacement(one, 'hookEvidence'), ['0', '-16px', '10px'])
    assert.deepEqual(leafPlacement(one, 'composition'), ['1', '14px', '-12px'])
    assert.equal(left().dataset.dragging, 'false')
    assert.equal(right().dataset.dragging, 'false')
  }
  const approach = (edge = false) => {
    bundleLayout(one)
    const a = left().getBoundingClientRect(), b = right().getBoundingClientRect()
    // Leave a small gap between facing edges, with the pointer still outside the other sheet.
    const release = edge ? drag(right(), a.right + 4 - b.left, a.top - b.top)
      : drag(left(), b.left - a.left, b.top - a.top)
    assert.equal(one('bundle').dataset.near, 'true')
    assert.equal(one('bundle').dataset.joined, 'false')
    assert.equal(one('bundle-join').attrs['aria-pressed'], 'false')
    assert.equal(bundleParts(one('bundle'), 'bundle-difference').length, 0)
    return release
  }
  restored()
  for (const type of ['pointercancel', 'lostpointercapture', 'Escape']) {
    const release = approach()
    if (type === 'Escape') {
      assert.equal(one('bundle').fire('keydown', 'Escape').defaultPrevented, true)
      release('pointerup')
    } else release(type)
    restored()
  }
  const origin = left().getBoundingClientRect()
  approach()
  const x = origin.left + origin.width / 2, y = origin.top + origin.height / 2
  pointer(left(), 'pointermove', x, y)
  assert.equal(one('bundle').dataset.near, 'false')
  pointer(left(), 'pointerup', x, y)
  restored()
  approach()('pointerup')
  const difference = '훅 근거가 구성보다 11회 많아요.'
  assertLeafComparison(one, difference)
  bundleLayout(one)
  drag(left(), -90, 0)('pointercancel')
  assertLeafComparison(one, difference)
  bundleLayout(one)
  drag(left(), -90, 0)('pointerup')
  restored()
  approach(true)('pointerup')
  assertLeafComparison(one, difference)
  one('bundle-join').fire('click')
  restored()
})

test('a leaf dropped on a configuration, a time or Codex returns without assigning the total', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ coverage, activity })
  one('bundle-handle').fire('click')
  leaf(one, 'composition').fire('click')
  for (const [x, y, reason] of [
    [420, 350, '합계라서 한 시점에 둘 수 없어요.'],
    [440, 525, '합계라서 한 시점에 둘 수 없어요.'],
    [250, 180, '공통과 Antigravity를 함께 센 횟수라 Codex 몫을 따로 알 수 없어요.'],
  ]) {
    leaf(one, 'hookEvidence').fire('click')
    assertLeaves(one, 'composition', 'hookEvidence')
    bundleLayout(one)
    const node = leaf(one, 'hookEvidence')
    const rect = node.getBoundingClientRect()
    const peer = leaf(one, 'composition').getBoundingClientRect()
    pointer(node, 'pointerdown', rect.left + rect.width / 2, rect.top + rect.height / 2)
    pointer(node, 'pointermove', peer.left + peer.width / 2, peer.top + peer.height / 2)
    assert.equal(one('bundle').dataset.near, 'true')
    // The final drop target takes precedence over a previous comparison preview.
    pointer(node, 'pointerup', x, y)
    assertLeaves(one, 'composition')
    assert.equal(bundlePart(one('bundle'), 'bundle-note').textContent, reason)
    assert.equal(one('table').dataset.slice, 'present')
    assert.equal(one('table').dataset.layered, 'false')
    assert.equal(one.all('pin').length, 0)
  }
})

test('the bundle keeps the same checkout totals across time and clears the selection on text view or remount', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const one = mount({ coverage, activity, state })
  one('bundle-handle').fire('click')
  leaf(one, 'hookEvidence').fire('click')
  const totals = one('bundle').textContent
  const envelope = bundlePart(one('bundle'), 'bundle-envelope').textContent
  assert.ok(envelope.includes('판단 준비 집계'))
  for (const [key, count] of Object.entries(activity.counts)) {
    assert.ok(envelope.includes(T.activityLabels[key] + ' ' + count + '회'), key)
  }
  assert.doesNotMatch(envelope, /훅 근거|준비 30회|누락|준비 못 함/)
  for (const [key, slice] of [['Home', 'past'], ['End', 'present']]) {
    one('dial').fire('keydown', key)
    assert.equal(one('table').dataset.slice, slice)
    assertLeaves(one, 'hookEvidence')
    assert.equal(one('bundle').textContent, totals)
  }
  leaf(one, 'composition').fire('click')
  one('bundle-join').fire('click')
  assertLeafComparison(one, '훅 근거가 구성보다 11회 많아요.')
  one('appearance').fire('click')
  assert.equal(one.all('bundle').length, 0)
  assert.equal(one.all('leaf').length, 0)
  assertNoLeafComparison(one)
  one('appearance').fire('click')
  assertBundle(one, false)
  one('bundle-handle').fire('click')
  assertLeaves(one)
  leaf(one, 'design').fire('click')
  leaf(one, 'composition').fire('click')
  one('bundle-join').fire('click')
  const stale = one('bundle-join')
  const fresh = mount({ coverage, activity, state })
  stale.fire('click')
  assertBundle(fresh, false)
  fresh('bundle-handle').fire('click')
  assertLeaves(fresh)
  layerChecks(fresh)
  fresh('folder').fire('click')
  assertIdleResult(fresh)
  assert.doesNotMatch(fresh('activity').textContent, /훅 근거|준비 30회|누락 1회|준비 못 함 1회/)
})

test('decision totals require the exact same read instant in the bundle but keep their own folder and period', async t => {
  const mount = await liveWorkspace(t)
  for (const [summary, period] of [
    // The displayed minute and even the UTC day range match, but the read was separate.
    [{ ...coverage, readAt: '2026-12-27T00:00:00.001Z' }, activityPeriod],
    [{ ...coverage, firstDay: '2026-12-18', lastDay: '2026-12-31', readAt: '2026-12-31T15:04:59.900Z' },
      '2026.12.18 09:00 – 2027.01.01 00:04 KST 조회'],
  ]) {
    const one = mount({ coverage: summary, activity })
    assert.equal(bundlePart(one('bundle-handle'), 'bundle-period').textContent, period)
    one('bundle-handle').fire('click')
    leaf(one, 'hookEvidence').fire('click')
    assertLeaves(one, 'hookEvidence')
    assert.equal(bundlePart(one('bundle'), 'bundle-envelope').textContent, '판단 준비 집계 · ' + T.activityMissing)
    assert.equal(bundlePart(one('bundle'), 'bundle-note').textContent, T.bundleHelp)
    assert.ok(one('table').textContent.includes(T.checkEmpty + T.checkAbsent))
    layerChecks(one)
    one('folder').fire('click')
    assertIdleResult(one)
    one('slip', n => n.textContent.includes(T.activityLabels.guidancePrepared)).fire('click')
    const result = activityResult(one, activityPeriod)
    assert.equal(result.children[0].textContent, '안내 준비 11회')
    assert.equal(result.children[1].textContent, T.activityHelp.guidancePrepared)
    assert.ok(one('table').textContent.includes(T.checkEmpty + T.checkAbsent))
  }
})

test('a partial bundle shows only recorded sections and never treats an absent decision total as zero', async t => {
  const mount = await liveWorkspace(t)
  const partial = {
    ...coverage, firstDay: '2026-12-18', lastDay: '2026-12-31', readAt: '2026-12-31T15:04:59.900Z',
    counts: { composition: { prepared: 0, repeated: 4, missing: 0 }, design: { prepared: 0, repeated: 0, missing: 6 } },
    originalPath: 'path-canary', sessionId: 'session-canary', agentProfileId: 'profile-canary',
    prompt: 'prompt-canary', channels: { common: 71239, antigravity: 72841 },
  }
  for (const [decision, expected] of [
    [null, T.activityMissing],
    [{ ...activity, firstDay: partial.firstDay, lastDay: partial.lastDay, readAt: partial.readAt, counts: {} }, T.bundleEmpty],
  ]) {
    const one = mount({ coverage: partial, activity: decision })
    assert.equal(bundlePart(one('bundle-handle'), 'bundle-period').textContent, '2026.12.18 09:00 – 2027.01.01 00:04 KST 조회')
    one('bundle-handle').fire('click')
    assert.deepEqual(one.all('leaf').map(node => node.dataset.section), ['composition', 'design'])
    leaf(one, 'composition').fire('click')
    leaf(one, 'design').fire('click')
    assert.equal(bundlePart(leaf(one, 'composition'), 'leaf-count').textContent, '이미 준비 4회')
    assert.equal(bundlePart(leaf(one, 'design'), 'leaf-count').textContent, '준비 못 함 6회')
    one('bundle-join').fire('click')
    assertLeafComparison(one, '구성과 설계의 준비 횟수가 같아요.')
    assert.ok(bundlePart(one('bundle'), 'bundle-envelope').textContent.includes(expected))
    assert.doesNotMatch(one('bundle').textContent, /0회|훅 근거/)
    for (const node of historyElements(one.host)) {
      assert.doesNotMatch(JSON.stringify([node.attrs, node.dataset, node.style, node.textContent]), /canary|71239|72841/)
    }
  }
})

test('missing or malformed prompt coverage never hides valid decision counts or creates empty paper', async t => {
  const mount = await liveWorkspace(t)
  const none = one => {
    for (const name of ['bundle', 'bundle-handle', 'leaf']) assert.equal(one.all(name).length, 0, name)
    assertNoLeafComparison(one)
    assert.ok(!one.host.textContent.includes(T.bundleName))
  }
  none(mount())
  none(mount({ activity: { ...activity, readerCoverage: coverage } }))
  const withRow = row => ({ ...coverage, counts: { ...coverage.counts, design: row } })
  const row = coverage.counts.design
  for (const invalid of [
    null, activity, { ...coverage, counts: {} }, { ...coverage, counts: [] },
    { ...coverage, firstDay: '2026-12-15' }, { ...coverage, lastDay: '2026-12-26' },
    { ...coverage, readAt: '2026-12-27T09:00:00+09:00' },
    { ...coverage, counts: { ...coverage.counts, other: row } },
    withRow(null), withRow({ prepared: 3, missing: 0 }), withRow({ ...row, common: 3 }),
    withRow({ prepared: 0, repeated: 0, missing: 0 }),
    withRow({ ...row, prepared: '8' }), withRow({ ...row, prepared: Number.MAX_SAFE_INTEGER }),
    withRow({ ...row, repeated: -1 }), withRow({ ...row, missing: 1.25 }),
  ]) none(mount({ coverage: invalid, activity }))
  const independent = mount({ activity, coverage: withRow({ ...row, repeated: NaN }) })
  none(independent)
  layerChecks(independent)
  independent('folder').fire('click')
  assertIdleResult(independent)
  assert.equal(independent.all('slip').length, 4)
  const partial = mount({ coverage, activity: { ...activity, counts: { delegationChecked: 7 } } })
  partial('bundle-handle').fire('click')
  assert.equal(bundlePart(partial('bundle'), 'bundle-envelope').textContent, '판단 준비 집계 · 위임 전 대조 7회')
})

test('a workspace title alone cannot carry the bundle into a frame outside the public reader', async t => {
  const mount = await liveWorkspace(t)
  const { env, dataDir } = await workspaceFixture(t)
  const { focusedTopic: topic } = buildOntologyWorldLoopModel(createWikiReader(env, dataDir)({ includeActivity: false }))
  // Keep the same title, parts and presentation so only the projection boundary changes.
  topic.reader.timeline.find(frame => frame.slice === 'past').readerOnly = false
  const one = mount({ coverage, activity, topics: [topic], resolve: () => topic })
  one('bundle-handle').fire('click')
  leaf(one, 'design').fire('click')
  leaf(one, 'composition').fire('click')
  one('bundle-join').fire('click')
  assert.equal(one('bundle').dataset.joined, 'true')
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  assert.equal(one.all('bundle').length, 0)
  assert.equal(one.all('leaf').length, 0)
  assertNoLeafComparison(one)
  assert.ok(!one.host.textContent.includes(T.bundleName))
  one('dial').fire('keydown', 'End')
  assertBundle(one, false)
  one('bundle-handle').fire('click')
  assertLeaves(one)
})

const routeWindow = { firstDay: '2026-12-21', lastDay: '2027-01-03', readAt: '2027-01-03T23:59:59.999Z' }
const routeSummary = (counts, period = routeWindow) => ({ stage: 'decision_route', ...period, counts })
// A permissive fixture lets the reader encounter duplicate keys and malformed values.
const routeTable = 'CREATE TABLE decision_route_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, purpose TEXT, event TEXT, count INTEGER)'
const addReplyColumn = 'ALTER TABLE decision_route_daily ADD COLUMN invalid_reply_count INTEGER NOT NULL DEFAULT 0'

async function decisionRouteFixture(t) {
  const f = fixture(t)
  runtime(f, f.root, '24.7.3')
  f.graph.readerDecisionRoute = { sessionId: 'forged-route-canary' }
  f.graph.readerPreToolEntry = { sessionId: 'forged-entry-canary', counts: { command: 749831 } }
  f.save()
  const { index, scope, edit } = await pinnedReaderIndex(f)
  const bound = scope(f.root)
  const add = (db, purpose, counts, { day = routeWindow.lastDay, channel = 'common', hash = bound } = {}) => {
    const insert = db.prepare('INSERT INTO decision_route_daily (scope_hash, utc_day, channel, purpose, event, count) VALUES (?, ?, ?, ?, ?, ?)')
    for (const [event, count] of Object.entries(counts)) insert.run(hash, day, channel, purpose, event, count)
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(routeWindow.readAt) })
  const read = createWikiReader(f.env, f.dataDir)
  const projection = read({ includeActivity: false })
  assert.ok(projection.readerOnly && projection.snapshots.length)
  assert.equal(Object.hasOwn(projection, 'readerDecisionRoute'), false)
  assert.equal(Object.hasOwn(projection, 'readerPreToolEntry'), false)
  return { ...f, index, scope, edit, bound, add, read, projection }
}

test('decision routes keep overlapping stages by purpose on the pinned checkout and profile for 14 UTC days', async t => {
  const f = await decisionRouteFixture(t)
  const { add, read, projection, bound } = f
  const adjacent = path.join(f.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, 'c'.repeat(64), 'ontology.sqlite')
  const latest = { switchOff: 3, switchOn: 2, local: 3, model: 2, attempted: 2, answered: 2 }
  const delegation = { switchOn: 1, fallback: 1, blocked: 1 }
  const assignment = { switchOff: 1, switchOn: 2, local: 3 }
  f.edit(db => {
    db.exec(routeTable)
    // A single attempt can produce both a valid intermediate answer and an unconfirmed stage.
    add(db, 'prompt', { switchOn: 2, priority: 1, local: 1, attempted: 1, answered: 1, unconfirmed: 1, fallback: 1 },
      { day: routeWindow.firstDay })
    add(db, 'prompt', latest, { channel: 'antigravity' })
    add(db, 'delegation', delegation)
    add(db, 'assignment', assignment)
    add(db, 'prompt', { switchOff: 16, local: 16 }, { day: '2026-12-20' })
    add(db, 'prompt', { switchOn: 4, local: 4 }, { day: '2027-01-04' })
    add(db, 'assignment', { switchOn: 32, local: 32 }, { hash: f.scope(f.other) })
    add(db, 'delegation', { switchOff: 64, local: 64 }, { hash: f.scope(f.root, adjacent) })
    db.exec('CREATE TABLE local_decision_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, event TEXT, count INTEGER)')
    db.prepare("INSERT INTO local_decision_daily VALUES (?, ?, 'common', 'guidancePrepared', 7)").run(bound, routeWindow.lastDay)
    db.exec('CREATE TABLE hook_context_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, section TEXT, prepared INTEGER, repeated INTEGER, missing INTEGER)')
    db.prepare("INSERT INTO hook_context_daily VALUES (?, ?, 'common', 'design', 5, 0, 0)").run(bound, routeWindow.lastDay)
    db.exec("CREATE TABLE decision_ledger (session_id TEXT, cost INTEGER); INSERT INTO decision_ledger VALUES ('ledger-canary', 912731)")
  })
  const files = () => [f.dbPath, f.index].map(file => [readdirSync(path.dirname(file)), readFileSync(file), statSync(file).mtimeMs])
  const before = files()
  const prompt = { switchOff: 3, switchOn: 4, priority: 1, local: 4, model: 2, fallback: 1, attempted: 3, answered: 3, unconfirmed: 1 }
  const result = read()
  assert.deepEqual(result, { ...projection,
    readerActivity: { ...routeWindow, stage: 'local_preparation', counts: { guidancePrepared: 7 } },
    readerCoverage: { ...routeWindow, stage: 'prompt_preparation', counts: { design: { prepared: 5, repeated: 0, missing: 0 } } },
    readerDecisionRoute: routeSummary({ prompt, delegation, assignment }),
  })
  assert.doesNotMatch(JSON.stringify(result.readerDecisionRoute), /canary|common|antigravity|session|ledger|912731|[a-f0-9]{64}/)
  t.mock.timers.tick(1)
  const tomorrow = { firstDay: '2026-12-22', lastDay: '2027-01-04', readAt: '2027-01-04T00:00:00.000Z' }
  assert.deepEqual(read().readerDecisionRoute, routeSummary({
    prompt: { ...latest, switchOn: 6, local: 7 }, delegation, assignment,
  }, tomorrow))
  assert.deepEqual(files(), before)
})

test('decision routes distinguish empty and partial counts from an absent or unsupported table', async t => {
  const { read, projection, add, edit, bound } = await decisionRouteFixture(t)
  edit(db => {
    db.exec('CREATE TABLE local_decision_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, event TEXT, count INTEGER)')
    db.prepare("INSERT INTO local_decision_daily VALUES (?, ?, 'common', 'delegationChecked', 1)").run(bound, routeWindow.lastDay)
    const base = { ...projection, readerActivity: { ...routeWindow, stage: 'local_preparation', counts: { delegationChecked: 1 } } }
    assert.deepEqual(read(), base)
    db.exec(routeTable)
    assert.deepEqual(read(), { ...base, readerDecisionRoute: routeSummary({}) })
    const assignment = { switchOn: 2, local: 2 }
    add(db, 'assignment', assignment)
    assert.deepEqual(read(), { ...base, readerDecisionRoute: routeSummary({ assignment }) })
    db.exec('ALTER TABLE decision_route_daily RENAME TO records; CREATE VIEW decision_route_daily AS SELECT * FROM records')
    assert.deepEqual(read(), base)
    db.exec('DROP VIEW decision_route_daily; CREATE TABLE decision_route_daily (scope_hash TEXT)')
    assert.deepEqual(read(), base)
  })
})

test('malformed daily route rows withhold the entire route summary while leaving other counts intact', async t => {
  const { read, projection, add, edit, bound } = await decisionRouteFixture(t)
  edit(db => {
    db.exec('CREATE TABLE hook_context_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, section TEXT, prepared INTEGER, repeated INTEGER, missing INTEGER)')
    db.prepare("INSERT INTO hook_context_daily VALUES (?, ?, 'common', 'design', 1, 0, 0)").run(bound, routeWindow.lastDay)
    const base = { ...projection, readerCoverage: { ...routeWindow, stage: 'prompt_preparation',
      counts: { design: { prepared: 1, repeated: 0, missing: 0 } } } }
    db.exec(routeTable)
    const valid = { switchOff: 1, local: 1 }
    add(db, 'delegation', valid)
    const intact = { ...base, readerDecisionRoute: routeSummary({ delegation: valid }) }
    assert.deepEqual(read(), intact)
    const reject = (purpose, counts, options) => {
      add(db, purpose, counts, options)
      assert.deepEqual(read(), base, [purpose, ...Object.entries(counts), JSON.stringify(options)].join(' '))
      db.exec("DELETE FROM decision_route_daily WHERE purpose != 'delegation'")
    }
    for (const count of [0, -1, 1.5, null, 'bad-count', 9007199254740992n]) {
      reject('prompt', { switchOff: count, local: count })
    }
    reject('prompt', valid, { day: '2027-01-00' })
    reject('prompt', valid, { day: '2026-12-31\0extra' })
    reject('prompt', valid, { channel: 'Common' })
    reject('notification', valid)
    reject('prompt', { ...valid, 'session-canary': 1 })
    reject('assignment', valid, { channel: 'antigravity' })
    reject('assignment', { switchOn: 1, attempted: 1, answered: 1, model: 1 })
    reject('assignment', { switchOn: 1, fallback: 1 })
    assert.deepEqual(read(), intact)
    add(db, 'delegation', valid)
    assert.deepEqual(read(), base, 'duplicate daily keys must not be counted twice')
  })
})

test('route partitions and stage bounds must hold for each day, channel and purpose before merging', async t => {
  const { read, projection, add, edit } = await decisionRouteFixture(t)
  edit(db => {
    db.exec(routeTable)
    for (const counts of [
      { switchOn: 1 }, { switchOn: 1, local: 2 },
      { switchOff: 1, local: 1, priority: 1 },
      { switchOn: 1, switchOff: 1, priority: 1, local: 1, fallback: 1 },
      { switchOn: 1, priority: 1, local: 1, attempted: 1 },
      { switchOn: 1, priority: 1, local: 1, blocked: 1 },
      { switchOn: 1, attempted: 1, unconfirmed: 1, model: 1 },
      { switchOn: 1, fallback: 1, answered: 1 },
      { switchOn: 1, fallback: 1, unconfirmed: 1 },
      { switchOn: 1, fallback: 1, attempted: 2 },
      { switchOn: 1, fallback: 1, blocked: 2 },
    ]) {
      add(db, 'prompt', counts)
      assert.deepEqual(read(), projection, JSON.stringify(counts))
      db.exec('DELETE FROM decision_route_daily')
    }
    for (const extra of [{ priority: 1 }, { attempted: 1 }, { blocked: 1 }]) {
      add(db, 'assignment', { switchOn: 1, local: 1, ...extra })
      assert.deepEqual(read(), projection, JSON.stringify(extra))
      db.exec('DELETE FROM decision_route_daily')
    }
    // These two errors cancel if a reader validates only after folding the rows.
    for (const [purpose, options] of [
      ['prompt', { day: routeWindow.firstDay }], ['prompt', { channel: 'antigravity' }], ['delegation', {}],
    ]) {
      add(db, 'prompt', { switchOn: 2, local: 1 })
      add(db, purpose, { switchOn: 1, local: 2 }, options)
      assert.deepEqual(read(), projection, JSON.stringify({ purpose, options }))
      db.exec('DELETE FROM decision_route_daily')
    }
  })
})

test('legacy attempts survive the index upgrade and only positive format errors appear in the route summary', async t => {
  const { read, projection, add, edit } = await decisionRouteFixture(t)
  edit(db => {
    db.exec(routeTable)
    const legacy = { switchOn: 1, attempted: 1, answered: 1, model: 1 }
    add(db, 'prompt', legacy, { day: routeWindow.firstDay })
    const before = { ...projection, readerDecisionRoute: routeSummary({ prompt: legacy }) }
    assert.deepEqual(read(), before)
    db.exec(addReplyColumn)
    assert.deepEqual(read(), before)
    // A prompt can have separate classification, index and body requests on the same hook.
    add(db, 'prompt', { switchOn: 1, attempted: 1, answered: 1, unconfirmed: 1, fallback: 1 })
    add(db, 'prompt', { switchOn: 2, attempted: 2, fallback: 2 }, { channel: 'antigravity' })
    db.prepare("UPDATE decision_route_daily SET invalid_reply_count = count WHERE utc_day = ? AND event = 'attempted'").run(routeWindow.lastDay)
    add(db, 'prompt', { switchOn: 1, attempted: 1, fallback: 1 }, { day: '2027-01-04' })
    db.exec("UPDATE decision_route_daily SET invalid_reply_count = 1 WHERE utc_day = '2027-01-04' AND event = 'attempted'")
    const prompt = { switchOn: 4, attempted: 4, answered: 2, unconfirmed: 1, invalidReply: 3, model: 1, fallback: 3 }
    assert.deepEqual(read(), { ...projection, readerDecisionRoute: routeSummary({ prompt }) })
    assert.deepEqual(read({ includeActivity: false }), projection)
  })
})

test('only an attempted row can report a nonnegative integer format error count within its own attempts', async t => {
  const { read, projection, add, edit, bound } = await decisionRouteFixture(t)
  edit(db => {
    db.exec(routeTable)
    const prompt = { switchOn: 1, attempted: 1, fallback: 1 }
    const assignment = { switchOff: 1, local: 1 }
    add(db, 'prompt', prompt)
    add(db, 'assignment', assignment)
    db.exec('CREATE TABLE local_decision_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, event TEXT, count INTEGER)')
    db.prepare("INSERT INTO local_decision_daily VALUES (?, ?, 'common', 'guidancePrepared', 1)").run(bound, routeWindow.lastDay)
    const base = { ...projection, readerActivity: { ...routeWindow, stage: 'local_preparation', counts: { guidancePrepared: 1 } } }
    const healthy = { ...base, readerDecisionRoute: routeSummary({ prompt, assignment }) }
    for (const upgraded of [false, true]) {
      // Permit NULL here to simulate a damaged column without changing the real writer.
      if (upgraded) db.exec('ALTER TABLE decision_route_daily ADD COLUMN invalid_reply_count INTEGER DEFAULT 0')
      assert.deepEqual(read(), healthy)
      for (const event of ['invalidReply', 'inputTokens']) {
        add(db, 'prompt', { [event]: 1 })
        assert.deepEqual(read(), base, event)
        db.prepare('DELETE FROM decision_route_daily WHERE event = ?').run(event)
      }
    }
    const update = db.prepare('UPDATE decision_route_daily SET invalid_reply_count = ? WHERE event = ?')
    for (const value of [null, -1, 0.5, 'usage-canary', 2, 9007199254740992n]) {
      update.run(value, 'attempted')
      assert.deepEqual(read(), base, String(value))
    }
    update.run(0, 'attempted')
    for (const event of ['switchOn', 'fallback', 'local', 'switchOff']) {
      update.run(1, event)
      assert.deepEqual(read(), base, event)
      update.run(0, event)
    }
    assert.deepEqual(read(), healthy)
  })
})

test('a single delegation attempt cannot borrow an attempt from another day to cover two outcomes', async t => {
  const { read, projection, add, edit } = await decisionRouteFixture(t)
  edit(db => {
    db.exec(routeTable)
    const first = { switchOn: 1, attempted: 1, model: 1, answered: 1 }
    add(db, 'delegation', first, { day: routeWindow.firstDay })
    add(db, 'delegation', { switchOn: 1, attempted: 1, fallback: 1 })
    add(db, 'delegation', { unconfirmed: 1 }, { day: routeWindow.firstDay })
    assert.deepEqual(read(), projection, 'the single-call constraint applies to older indexes too')
    db.exec("DELETE FROM decision_route_daily WHERE event = 'unconfirmed'")
    db.exec(addReplyColumn)
    const move = db.prepare("UPDATE decision_route_daily SET invalid_reply_count = (utc_day = ?) WHERE event = 'attempted'")
    move.run(routeWindow.firstDay)
    assert.deepEqual(read(), projection)
    move.run(routeWindow.lastDay)
    const delegation = { switchOn: 2, attempted: 2, model: 1, answered: 1, fallback: 1, invalidReply: 1 }
    assert.deepEqual(read(), { ...projection, readerDecisionRoute: routeSummary({ delegation }) })
    add(db, 'delegation', { unconfirmed: 1 })
    assert.deepEqual(read(), projection)
  })
})

test('the reader accepts exact route counts but omits totals beyond the safe integer limit', async t => {
  const { read, projection, add, edit } = await decisionRouteFixture(t)
  edit(db => {
    db.exec(routeTable)
    const prompt = { switchOff: Number.MAX_SAFE_INTEGER, local: Number.MAX_SAFE_INTEGER }
    add(db, 'prompt', prompt)
    assert.deepEqual(read(), { ...projection, readerDecisionRoute: routeSummary({ prompt }) })
    add(db, 'prompt', { switchOn: 1, fallback: 1 }, { channel: 'antigravity' })
    assert.deepEqual(read(), projection, 'all individual event totals fit but the hook count does not')
  })
})

test('profile-only evidence, discovery and portable copies never consult the decision route index', async t => {
  const f = await decisionRouteFixture(t)
  const prompt = { switchOff: 851317, local: 851317 }
  f.edit(db => {
    db.exec(routeTable)
    f.add(db, 'prompt', prompt)
  })
  const stats = t.mock.method(fs, 'lstatSync')
  const touched = () => stats.mock.calls.some(call => call.arguments[0] === f.index)
  assert.deepEqual(f.read(), { ...f.projection, readerDecisionRoute: routeSummary({ prompt }) })
  assert.equal(touched(), true)
  stats.mock.resetCalls()
  assert.deepEqual(f.read({ includeActivity: false, includeDecisionRoute: true }), f.projection)
  assert.equal(createWikiReader(f.env, f.dir)(), null)
  const detached = { ...f.env, EGDESK_DEV_WIKI_READER_INDEX: undefined }
  const copy = createWikiReader(detached, f.dataDir)
  const html = renderWikiReaderSnapshot(f)
  assert.equal(html, renderWikiReaderSnapshot({ env: detached, dataDir: f.dataDir }))
  assert.doesNotMatch(JSON.stringify(topics(html)), /readerDecisionRoute|decision_route|switchOff|canary/)
  assert.doesNotMatch(html, /851317|forged-route-canary/)
  assert.ok(!html.includes(f.bound) && !html.includes(f.dir))
  detached.EGDESK_DEV_WIKI_READER_INDEX = f.index
  assert.deepEqual(copy({ includeActivity: true, index: f.index }), f.projection)
  for (const scopedGraph of [false, true]) {
    const restricted = fixture(t)
    runtime(restricted, restricted.root, '24.7.3', !scopedGraph)
    if (scopedGraph) restricted.graph.scope = { agentProfileId: 'profile-canary' }
    restricted.save()
    restricted.env.EGDESK_DEV_WIKI_READER_INDEX = f.index
    const result = createWikiReader(restricted.env, restricted.dataDir)()
    if (scopedGraph) assert.equal(result, null)
    else {
      assert.equal(result.snapshots.length, 0)
      assert.equal(Object.hasOwn(result, 'readerDecisionRoute'), false)
      assert.equal(Object.hasOwn(result, 'readerPreToolEntry'), false)
    }
    assert.throws(() => renderWikiReaderSnapshot(restricted))
  }
  assert.equal(touched(), false)
})

const decisionRoute = routeSummary({
  prompt: { switchOn: 4, switchOff: 6, local: 8, model: 1, fallback: 1,
    priority: 2, attempted: 2, answered: 2, unconfirmed: 1, blocked: 1 },
  assignment: { switchOff: 3, local: 3 },
})
const routeNames = { prompt: '질문 자료 고르기', assignment: 'T3에 따로 맡기기', delegation: '안에서 나눠 맡기기' }
const routeShort = { prompt: '질문 자료', assignment: 'T3', delegation: '내부 위임' }
const routeLabels = {
  local: '이 컴퓨터에서 고름', model: '모델이 고름', fallback: '실패 후 이 컴퓨터에서 고름', priority: '직접 지시 등 우선',
  attempted: '중계 시도', blocked: '보내기 전에 멈춤', answered: '유효한 답 확인', unconfirmed: '모델에 전달됐는지 모름',
  invalidReply: '답 형식이 맞지 않음',
}
const observedTags = Object.keys(routeLabels).filter(event => Object.hasOwn(decisionRoute.counts.prompt, event))
const pocket = (one, purpose) => one('route-pocket', node => node.dataset.purpose === purpose)
const routeTag = (one, event) => one('route-tag', node => node.dataset.event === event)
const routePart = (one, name) => bundlePart(one('routes'), 'route-' + name)
const routeParts = (one, name) => bundleParts(one('routes'), 'route-' + name)

function assertNoRoutes(one) {
  for (const name of ['routes', 'route-pocket', 'route-tag', 'route-twin']) assert.equal(one.all(name).length, 0, name)
  for (const name of ['routes', 'route-paper', 'route-comparison']) assert.equal(bundleParts(one.host, name).length, 0, name)
}

function assertRoutes(one, purpose = '', event = '', peer = '') {
  const routes = one('routes')
  const data = routes.dataset
  assert.deepEqual([data.purpose, data.event, data.peer, data.near], [purpose, event, peer, ''])
  assert.deepEqual(new Set(historyElements(routes).map(node => node.dataset.testid).filter(Boolean)),
    new Set(['ontology-reader-routes', 'ontology-reader-route-pocket', ...(one.all('route-tag').length ? ['ontology-reader-route-tag'] : []),
      ...(peer ? ['ontology-reader-route-twin'] : [])]))
  assert.equal(one.all('route-twin').length, peer ? 2 : 0)
  assert.deepEqual(routeParts(one, 'paper').map(n => n.dataset.purpose), purpose ? [purpose] : [])
  assert.equal(routeParts(one, 'comparison').length, peer ? 1 : 0)
  for (const node of one.all('route-pocket')) {
    assert.equal(node.attrs['aria-pressed'], String(node.dataset.purpose === purpose))
  }
  for (const node of one.all('route-tag')) assert.equal(node.attrs['aria-pressed'], String(node.dataset.event === event))
  const detail = routePart(one, 'detail')
  if (!purpose) {
    assert.equal(one.all('route-tag').length, 0)
    assert.equal(detail.textContent, '이 작업 폴더에서 본 기록이에요. 봉투에서 종이를 꺼내 보세요.')
  } else {
    const pockets = routePart(one, 'pockets')
    assert.equal(routes.children[routes.children.indexOf(pockets) + 1], routePart(one, 'paper'))
    assert.equal(detail.attrs.role, 'status')
    assert.equal(routePart(one, 'limit').textContent, '고른 결과를 작업하는 AI가 받았는지, 그대로 따랐는지는 알 수 없어요.')
    if (event) {
      const tag = routeTag(one, event), group = tag.parentNode
      assert.ok(routeParts(one, 'group').includes(group))
      const i = group.children.indexOf(tag)
      assert.equal(group.children[i + 1], detail)
      if (peer) assert.equal(group.children[i + 2], routePart(one, 'comparison'))
    } else {
      assert.equal(detail.parentNode, routePart(one, 'paper'))
      if (one.all('route-tag').length) assert.ok(detail.textContent.includes('당기면 뜻이 보여요. 다른 봉투에 대면 같은 항목을 견줘요.'))
    }
  }
  assert.doesNotMatch(routes.textContent, /(?:^|\D)0회|성공률/)
}

test('the three route pockets use their own read clock and show only observed switches and stages', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ coverage, activity, decisionRoute })
  const checkHead = () => {
    const routes = one('routes'), bundle = one('bundle')
    assert.equal(routes, bundlePart(one.host, 'routes'))
    assert.equal(routes.tag, 'section')
    assert.equal(routes.parentNode, bundle.parentNode)
    const siblings = bundle.parentNode.children
    assert.equal(siblings[siblings.indexOf(bundle) + 1], routes)
    const head = routePart(one, 'head')
    assert.equal(bundlePart(head, 'route-title').textContent, '자료를 어떻게 골랐나')
    assert.equal(bundlePart(head, 'route-period').textContent, '2026.12.21 09:00 – 2027.01.04 08:59 KST 조회')
    assert.equal(bundlePart(one('bundle-handle'), 'bundle-period').textContent, activityPeriod)
    const pockets = bundleParts(routePart(one, 'pockets'), 'route-pocket')
    assert.deepEqual(pockets.map(n => n.dataset.purpose), Object.keys(routeNames))
    for (const node of pockets) {
      const purpose = node.dataset.purpose
      assert.equal(node, pocket(one, purpose))
      assert.equal(node.tag, 'button')
      assert.equal(node.dataset.readerKey, 'route:' + purpose)
      assert.equal(bundlePart(node, 'route-name').textContent, routeNames[purpose])
      assert.equal(bundlePart(node, 'route-insert').attrs['aria-hidden'], 'true')
      assert.deepEqual(bundleParts(node, 'route-empty').map(n => n.textContent), purpose === 'delegation' ? ['기록 없음'] : [])
    }
  }
  assertRoutes(one)
  checkHead()
  pocket(one, 'prompt').fire('click')
  assertRoutes(one, 'prompt')
  checkHead()
  const switches = routePart(one, 'switch').textContent
  for (const text of ['그때 본 설정', '켜짐 4회', '꺼짐 6회']) assert.ok(switches.includes(text), text)
  const groups = routeParts(one, 'group')
  assert.deepEqual(groups.map(group => bundlePart(group, 'route-group-name').textContent), ['어떻게 골랐나', '중계 기록'])
  assert.ok(routePart(one, 'detail').textContent.includes(T.routeOverlap))
  assert.equal(one.all('route-tag').length, observedTags.length)
  for (const event of observedTags) {
    const node = routeTag(one, event)
    assert.equal(node.tag, 'button')
    assert.equal(bundlePart(node, 'route-cord').attrs['aria-hidden'], 'true')
    assert.ok(bundleParts(routePart(one, 'paper'), 'route-tag').includes(node))
    assert.equal(node.dataset.readerKey, 'route-tag:' + event)
    assert.equal(node.textContent, routeLabels[event] + ' ' + decisionRoute.counts.prompt[event] + '회')
  }
  pocket(one, 'prompt').fire('click')
  assertRoutes(one)
  pocket(one, 'assignment').fire('click')
  assertRoutes(one, 'assignment')
  assert.match(routePart(one, 'switch').textContent, /꺼짐 3회/)
  assert.deepEqual(one.all('route-tag').map(n => n.textContent), ['이 컴퓨터에서 고름 3회'])
  assert.equal(routeParts(one, 'group').length, 1)
  pocket(one, 'delegation').fire('click')
  assertRoutes(one, 'delegation')
  assert.match(routePart(one, 'switch').textContent, /기록 없음/)
  assert.equal(routeParts(one, 'group').length, 0)
  assert.equal(one.all('route-tag').length, 0)
})

function routeTwin(one, side) {
  const matches = routeParts(one, 'twin').filter(node => node.dataset.side === side)
  assert.equal(matches.length, 1, side)
  return matches[0]
}

function assertRouteComparison(one, event, peer, counts = decisionRoute.counts) {
  assertRoutes(one, 'prompt', event, peer)
  const comparison = routePart(one, 'comparison')
  assert.equal(comparison.attrs.role, 'status')
  const name = bundlePart(comparison, 'route-compare-name')
  assert.equal(name.tag, 'span')
  assert.equal(name.textContent, routeLabels[event])
  assert.equal(name.parentNode, comparison)
  assert.equal(routeParts(one, 'twin').length, 2)
  for (const [side, purpose] of [['self', 'prompt'], ['peer', peer]]) {
    const twin = routeTwin(one, side), n = counts[purpose]?.[event]
    assert.equal(twin.tag, 'button')
    assert.equal(twin.parentNode, comparison)
    assert.equal(twin.dataset.empty, String(!n))
    const label = bundlePart(twin, 'route-twin-name'), value = bundlePart(twin, 'route-twin-value')
    assert.deepEqual([label.tag, label.textContent], ['span', routeShort[purpose]])
    assert.deepEqual([value.tag, value.textContent], ['span', n ? n + '회' : '기록 없음'])
  }
  const text = comparison.textContent
  const other = counts[peer]?.[event]
  assert.equal(bundleParts(comparison, 'route-missing').length, other ? 0 : 1)
  assert.equal(text.match(/\d+회/g).length, other ? 2 : 1)
  assert.equal(text.includes('기록 없음'), !other)
  assert.equal(text.includes('견줄 수 없어요'), !other)
  assert.doesNotMatch(text, /차이|합계|총합|많아요|적어요|성공률|%/)
}

test('keyboard selection compares only the same tag and Escape unwinds the comparison, tag and pocket in order', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ decisionRoute })
  const press = node => node.fire('click', { detail: 0 })
  const escape = () => assert.equal(one('routes').fire('keydown', 'Escape').defaultPrevented, true)
  press(pocket(one, 'prompt'))
  assert.equal(pocket(one, 'prompt').scrollRequest?.block, 'nearest')
  for (const event of observedTags) {
    press(routeTag(one, event))
    assertRoutes(one, 'prompt', event)
    assert.equal(routeTag(one, event).scrollRequest?.block, 'nearest')
    assert.ok(routePart(one, 'detail').textContent.includes(T.routeHints[event]), event)
  }
  press(routeTag(one, 'local'))
  press(pocket(one, 'assignment'))
  assertRouteComparison(one, 'local', 'assignment')
  one('routes').fire('keydown', { key: 'Escape', isComposing: true })
  assertRouteComparison(one, 'local', 'assignment')
  escape()
  assertRoutes(one, 'prompt', 'local')
  assert.ok(routePart(one, 'detail').textContent.includes(T.routeHints.local))
  escape()
  assertRoutes(one, 'prompt')
  escape()
  assertRoutes(one)
  assert.ok(!one('routes').fire('keydown', 'Escape').defaultPrevented)

  // A missing tag on a recorded purpose and a wholly unobserved purpose are both unknown.
  press(pocket(one, 'prompt'))
  press(routeTag(one, 'unconfirmed'))
  for (const peer of ['assignment', 'delegation']) {
    press(pocket(one, peer))
    assertRouteComparison(one, 'unconfirmed', peer)
    escape()
  }
})

test('format errors remain distinct from a confirmed answer and an unknown delivery on the same prompt', async t => {
  const mount = await liveWorkspace(t)
  const prompt = { ...decisionRoute.counts.prompt, invalidReply: 2 }
  const delegation = { switchOn: 1, attempted: 1, fallback: 1, invalidReply: 1 }
  const counts = { ...decisionRoute.counts, prompt, delegation }
  const one = mount({ decisionRoute: routeSummary(counts) })
  pocket(one, 'prompt').fire('click')
  const relay = routeParts(one, 'group').find(group => bundlePart(group, 'route-group-name').textContent === '중계 기록')
  assert.deepEqual(bundleParts(relay, 'route-tag').map(node => node.textContent), [
    '중계 시도 2회', '보내기 전에 멈춤 1회', '유효한 답 확인 2회', '모델에 전달됐는지 모름 1회', '답 형식이 맞지 않음 2회',
  ])
  const invalid = routeTag(one, 'invalidReply')
  assert.equal(invalid.dataset.readerKey, 'route-tag:invalidReply')
  invalid.fire('click')
  assertRoutes(one, 'prompt', 'invalidReply')
  assert.ok(routePart(one, 'detail').textContent.includes('사용량은 보고됐지만 답으로 쓰지 못했어요.'))
  pocket(one, 'delegation').fire('click')
  assertRouteComparison(one, 'invalidReply', 'delegation', counts)
  pocket(one, 'prompt').fire('click')
  pocket(one, 'delegation').fire('click')
  assertRoutes(one, 'delegation')
  assert.deepEqual(one.all('route-tag').map(node => node.dataset.event), ['fallback', 'attempted', 'invalidReply'])
  for (const bad of [
    { prompt: { ...prompt, invalidReply: 0 } }, { prompt: { ...prompt, invalidReply: 3 } },
    { delegation: { ...delegation, answered: 1 } }, { delegation: { ...delegation, unconfirmed: 1 } },
    { delegation: { switchOn: 1, attempted: 1, model: 1, answered: 1, unconfirmed: 1 } },
    { assignment: { ...counts.assignment, invalidReply: 1 } },
  ]) assertNoRoutes(mount({ decisionRoute: routeSummary({ ...counts, ...bad }) }))
})

// The mock has no layout engine. Give each freshly rendered pocket a distinct drop target.
function routeLayout(one) {
  const box = (item, left, top, width, height) => {
    item.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height })
  }
  box(one('routes'), 80, 680, 720, 540)
  box(routePart(one, 'pockets'), 80, 740, 720, 96)
  one.all('route-pocket').forEach((item, i) => box(item, 170 + 144 * i, 740 + 5 * i, 150, 84))
  one.all('route-tag').forEach((item, i) => box(item, 90 + 240 * (i % 3), 900 + 60 * Math.floor(i / 3), 220, 48))
  routeParts(one, 'twin').forEach(item => box(item, item.dataset.side === 'self' ? 220 : 400, 1030, 170, 52))
}

function routeDrag(one, node, dy, peer) {
  routeLayout(one)
  if (!peer) return drag(node, 0, dy)
  const source = node.getBoundingClientRect(), target = pocket(one, peer).getBoundingClientRect()
  return drag(node, target.left - source.left + (target.width - source.width) / 2, target.top - source.top + (target.height - source.height) / 2)
}

test('a pull previews the insert and a moving tag previews only the pocket under the pointer', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const one = mount({ decisionRoute, state })
  const source = pocket(one, 'prompt'), insert = bundlePart(source, 'route-insert')
  const amount = () => Number(insert.style['--route-pull'] ?? source.style['--route-pull'] ?? 0)
  const cancel = routeDrag(one, source, -8)
  const partial = amount()
  assert.ok(partial > 0 && partial <= 1)
  const rect = source.getBoundingClientRect()
  pointer(source, 'pointermove', rect.left + rect.width / 2, rect.top - 120)
  assert.ok(amount() >= partial && amount() <= 1)
  cancel('pointercancel')
  assert.equal(amount(), 0)
  assertRoutes(one)

  pocket(one, 'prompt').fire('click')
  const tag = routeTag(one, 'local'), cord = bundlePart(tag, 'route-cord')
  const variable = key => cord.style[key] ?? tag.style[key]
  const echo = purpose => bundleParts(pocket(one, purpose), 'route-echo').map(node => node.textContent).join('')
  const release = routeDrag(one, tag, 0, 'assignment')
  assert.equal(one('routes').dataset.near, 'assignment')
  assert.match(echo('assignment'), /3회/)
  assert.equal(routeParts(one, 'comparison').length, 0)
  const length = variable('--route-length'), angle = variable('--route-angle')
  assert.ok(length?.endsWith('px') && parseFloat(length) > 0)
  assert.ok(angle?.endsWith('rad') && Number.isFinite(parseFloat(angle)))
  const next = pocket(one, 'delegation').getBoundingClientRect()
  pointer(tag, 'pointermove', next.left + next.width / 2, next.top + next.height / 2)
  assert.equal(one('routes').dataset.near, 'delegation')
  assert.equal(echo('assignment'), '')
  assert.match(echo('delegation'), /기록 없음/)
  assert.notEqual(variable('--route-angle'), angle)
  assert.equal(routeParts(one, 'comparison').length, 0)
  assert.deepEqual(state.reader.route, { purpose: 'prompt', event: '', peer: '' })
  release('lostpointercapture')
  assertRoutes(one, 'prompt')
  assert.equal(echo('delegation'), '')

  // An in-flight comparison is reversible even when another pair was already on the paper.
  routeTag(one, 'local').fire('click')
  pocket(one, 'assignment').fire('click')
  assertRouteComparison(one, 'local', 'assignment')
  const previous = routePart(one, 'comparison')
  const finish = routeDrag(one, routeTag(one, 'unconfirmed'), 0, 'delegation')
  assert.equal(one('routes').dataset.near, 'delegation')
  assert.match(echo('delegation'), /기록 없음/)
  assert.equal(routePart(one, 'comparison'), previous)
  one('routes').fire('keydown', 'Escape')
  finish('pointerup')
  assertRouteComparison(one, 'local', 'assignment')
  assert.equal(echo('delegation'), '')
})

test('route pulls commit at twelve pixels and cancelled previews restore the previously selected tag', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ decisionRoute })
  const pull = dy => routeDrag(one, pocket(one, 'prompt'), dy)
  const cancel = (release, type) => {
    if (type === 'Escape') one('routes').fire('keydown', 'Escape')
    else release(type)
    release('pointerup')
  }
  pull(-11)('pointerup')
  assertRoutes(one)
  const cancellations = ['Escape', 'pointercancel', 'lostpointercapture']
  for (const type of cancellations) {
    cancel(pull(-12), type)
    assertRoutes(one)
  }
  pull(-12)('pointerup')
  assertRoutes(one, 'prompt')
  routeDrag(one, routeTag(one, 'blocked'), -24)('pointerup')
  assertRoutes(one, 'prompt', 'blocked')
  assert.ok(routePart(one, 'detail').textContent.includes(T.routeHints.blocked))
  const preview = () => {
    const release = routeDrag(one, routeTag(one, 'local'), 0, 'assignment')
    assert.equal(routeTag(one, 'local').dataset.dragging, 'true')
    assert.equal(one('routes').dataset.near, 'assignment')
    assert.equal(routeParts(one, 'comparison').length, 0)
    return release
  }
  for (const type of cancellations) {
    cancel(preview(), type)
    assertRoutes(one, 'prompt', 'blocked')
    assert.equal(routeTag(one, 'local').dataset.dragging, 'false')
    assert.equal(routeTag(one, 'local').style.transform, '')
    assert.ok(routePart(one, 'detail').textContent.includes(T.routeHints.blocked))
  }
  preview()('pointerup')
  assertRouteComparison(one, 'local', 'assignment')
  for (const type of cancellations) {
    cancel(pull(12), type)
    assertRouteComparison(one, 'local', 'assignment')
  }
  pull(11)('pointerup')
  assertRouteComparison(one, 'local', 'assignment')
  pull(12)('pointerup')
  assertRoutes(one)
})

function compareLocalRoutes(one) {
  pocket(one, 'prompt').fire('click')
  routeTag(one, 'local').fire('click')
  pocket(one, 'assignment').fire('click')
  assertRouteComparison(one, 'local', 'assignment')
}

test('either comparison tag detaches by click or outward pull while its original selection stays in place', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ decisionRoute })
  pocket(one, 'prompt').fire('click')
  routeTag(one, 'local').fire('click')
  for (const [side, sign] of [['self', -1], ['peer', 1]]) {
    const pair = () => {
      pocket(one, 'assignment').fire('click')
      assertRouteComparison(one, 'local', 'assignment')
      return routeTwin(one, side)
    }
    const pull = (dx, dy) => {
      routeLayout(one)
      return drag(routeTwin(one, side), dx, dy)
    }
    pair().fire('click', { detail: 0 })
    assertRoutes(one, 'prompt', 'local')
    pair()
    for (const [dx, dy] of [[11 * sign, 0], [-24 * sign, 0], [0, 28]]) {
      pull(dx, dy)('pointerup')
      assertRouteComparison(one, 'local', 'assignment')
    }
    for (const type of ['pointercancel', 'lostpointercapture', 'Escape']) {
      const release = pull(30 * sign, 0)
      if (type === 'Escape') one('routes').fire('keydown', 'Escape')
      else release(type)
      release('pointerup')
      assertRouteComparison(one, 'local', 'assignment')
    }
    pull(12 * sign, 0)('pointerup')
    assertRoutes(one, 'prompt', 'local')
    assert.ok(routePart(one, 'detail').textContent.includes(T.routeHints.local))
  }
  pocket(one, 'delegation').fire('click')
  assertRouteComparison(one, 'local', 'delegation')
  routeTwin(one, 'peer').fire('click')
  assertRoutes(one, 'prompt', 'local')
})

test('opening the preparation bundle or a route puts the other away, and navigation discards comparisons', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const one = mount({ decisionRoute, coverage, activity, state })
  one('bundle-handle').fire('click')
  leaf(one, 'design').fire('click')
  assertLeaves(one, 'design')
  compareLocalRoutes(one)
  assertBundle(one, false)
  one('bundle-handle').fire('click')
  assertRoutes(one)
  assertLeaves(one)
  assert.ok(bundlePart(one('bundle'), 'bundle-envelope').textContent.includes('안내 준비 11회'))
  for (const [key, slice] of [['Home', 'past'], ['End', 'present']]) {
    compareLocalRoutes(one)
    one('dial').fire('keydown', key)
    assert.equal(one('table').dataset.slice, slice)
    assertRoutes(one)
  }
  compareLocalRoutes(one)
  one('appearance').fire('click')
  assert.equal(one('appearance').textContent, T.sceneMode)
  assertNoRoutes(one)
  one('appearance').fire('click')
  assertRoutes(one)
  compareLocalRoutes(one)
  const stale = routeTag(one, 'model')
  const fresh = mount({ decisionRoute, coverage, activity, state })
  stale.fire('click')
  assertRoutes(fresh)
  assertBundle(fresh, false)
  layerChecks(fresh)
  pocket(fresh, 'prompt').fire('click')
  assertRoutes(fresh, 'prompt')
  // A valid answer at some stage says nothing about receipt in this configuration.
  routeTag(fresh, 'answered').fire('click')
  assertRoutes(fresh, 'prompt', 'answered')
  assert.equal(fresh('check-result').textContent, T.checkSame)
  assert.ok(fresh('table').textContent.includes(T.checkEmpty + T.checkAbsent))
  fresh('folder').fire('click')
  assertRoutes(fresh)
  assertIdleResult(fresh)
})

test('only public workspace frames have route pockets and a topic change clears the old selection', async t => {
  const mount = await comparisonFixture(t)
  const one = mount(data => {
    data.decisionRoute = decisionRoute
    data.prior.readerOnly = false
  })
  compareLocalRoutes(one)
  one('subject', node => node.attrs.title === T.turnTitle).fire('click')
  assertNoRoutes(one)
  one('subject', node => node.attrs.title === T.workspaceHooks).fire('click')
  assertRoutes(one)
  compareLocalRoutes(one)
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  assertNoRoutes(one)
  one('dial').fire('keydown', 'End')
  assertRoutes(one)
})

test('empty route pockets open without counts and malformed dates or events cannot create any pockets', async t => {
  const mount = await liveWorkspace(t)
  const empty = mount({ decisionRoute: routeSummary({}) })
  assertRoutes(empty)
  for (const purpose of Object.keys(routeNames)) {
    assert.equal(bundlePart(pocket(empty, purpose), 'route-empty').textContent, '기록 없음')
    pocket(empty, purpose).fire('click')
    assertRoutes(empty, purpose)
    assert.match(routePart(empty, 'switch').textContent, /그때 본 설정.*기록 없음/)
    assert.ok(routePart(empty, 'detail').textContent.includes(T.routeNoObservation))
    assert.equal(routeParts(empty, 'group').length, 0)
    assert.doesNotMatch(empty('routes').textContent, /\d+회|켜짐|꺼짐/)
  }
  const prompt = decisionRoute.counts.prompt
  const broken = changes => routeSummary({ ...decisionRoute.counts, prompt: { ...prompt, ...changes } })
  assertNoRoutes(mount())
  for (const invalid of [
    null, coverage, { ...decisionRoute, firstDay: '2026-12-22' }, { ...decisionRoute, lastDay: '2027-01-04' },
    { ...decisionRoute, readAt: '2027-01-04T08:59:59.999+09:00' },
    { ...decisionRoute, readAt: '2027-01-03T24:00:00.000Z' },
    routeSummary([]), routeSummary({ prompt: {} }), routeSummary({ prompt, extra: prompt }),
    routeSummary({ assignment: prompt }), broken({ common: 1 }), broken({ blocked: 0 }), broken({ answered: '2' }),
    broken({ local: 7 }), broken({ attempted: 3 }), broken({ unconfirmed: 3 }), broken({ priority: 1.5 }),
    broken({ local: Number.MAX_SAFE_INTEGER, switchOff: Number.MAX_SAFE_INTEGER - 2 }),
  ]) {
    const one = mount({ decisionRoute: invalid, coverage, activity })
    assertNoRoutes(one)
    assertBundle(one, false)
  }
})

test('route rendering and saved selections cannot carry private fields, channel totals or raw records', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const one = mount({ state, decisionRoute: { ...decisionRoute,
    originalPath: 'path-canary', sessionId: 'session-canary', agentProfileId: 'profile-canary',
    name: 'name-canary', prompt: 'text-canary', channels: { common: 71239, antigravity: 72841 },
    usage: { inputTokens: 803177 }, reply: 'reply-canary',
  } })
  compareLocalRoutes(one)
  assert.deepEqual(state.reader.route, { purpose: 'prompt', event: 'local', peer: 'assignment' })
  for (const node of historyElements(one('routes'))) {
    assert.doesNotMatch(JSON.stringify([node.attrs, node.style, node.dataset, node.textContent]), /canary|71239|72841|common|antigravity|inputTokens|803177/i)
  }
  assert.doesNotMatch(JSON.stringify([state.reader, ...state.topics]), /canary|71239|72841|switchOn|readAt|firstDay|decision_route|inputTokens|803177/)
  const offline = openSnapshot(renderWikiReaderSnapshot(await workspaceFixture(t)))
  assertNoRoutes(offline)
  offline('appearance').fire('click')
  assertNoRoutes(offline)
})

const entryTable = 'CREATE TABLE pre_tool_entry_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, kind TEXT, count INTEGER)'
const entrySummary = (counts, period = routeWindow) => ({ stage: 'pre_tool_entry', ...period, counts })
const entryNames = {
  command: '직접 명령', functionsWrapper: '감싼 코드', read: '읽기', edit: '편집',
  delegate: '내부 위임', t3Delegate: 'T3 독립 배정', t3Followup: 'T3 후속',
}
const preToolEntry = entrySummary({ command: 5, functionsWrapper: 7, read: 11, edit: 13, delegate: 17, t3Delegate: 19, t3Followup: 23 })

test('pre-tool entries merge only matching checkout and profile rows in the current 14 UTC days', async t => {
  const f = await decisionRouteFixture(t)
  const adjacent = path.join(f.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, 'c'.repeat(64), 'ontology.sqlite')
  const { firstDay, lastDay } = routeWindow
  f.edit(db => {
    db.exec(entryTable)
    const add = db.prepare('INSERT INTO pre_tool_entry_daily VALUES (?, ?, ?, ?, ?)')
    add.run(f.bound, firstDay, 'common', 'command', 2)
    add.run(f.bound, lastDay, 'antigravity', 'command', 3)
    add.run(f.bound, lastDay, 'common', 'read', 5)
    add.run(f.bound, lastDay, 'antigravity', 'read', 6)
    add.run(f.bound, lastDay, 'antigravity', 'edit', 13)
    for (const kind of ['functionsWrapper', 'delegate', 't3Delegate', 't3Followup']) {
      add.run(f.bound, lastDay, 'common', kind, preToolEntry.counts[kind])
    }
    add.run(f.bound, '2026-12-20', 'common', 'edit', 29)
    add.run(f.bound, '2027-01-04', 'common', 'edit', 31)
    add.run(f.scope(f.other), lastDay, 'common', 't3Delegate', 37)
    add.run(f.scope(f.root, adjacent), lastDay, 'common', 't3Followup', 41)
  })
  const before = readFileSync(f.index), files = readdirSync(path.dirname(f.index))
  assert.deepEqual(f.read(), { ...f.projection, readerPreToolEntry: preToolEntry })
  assert.deepEqual(f.read({ includeActivity: false }), f.projection)
  t.mock.timers.tick(1)
  const tomorrow = { firstDay: '2026-12-22', lastDay: '2027-01-04', readAt: '2027-01-04T00:00:00.000Z' }
  assert.deepEqual(f.read().readerPreToolEntry, entrySummary({ ...preToolEntry.counts, command: 3, edit: 44 }, tomorrow))
  assert.deepEqual(readFileSync(f.index), before)
  assert.deepEqual(readdirSync(path.dirname(f.index)), files)
})

test('missing or damaged entry rows withhold only that summary and an empty table stays observable', async t => {
  const { read, projection, add, edit, bound } = await decisionRouteFixture(t)
  edit(db => {
    db.exec(routeTable)
    const assignment = { switchOff: 1, local: 1 }
    add(db, 'assignment', assignment)
    const base = { ...projection, readerDecisionRoute: routeSummary({ assignment }) }
    assert.deepEqual(read(), base)
    db.exec(entryTable)
    assert.deepEqual(read(), { ...base, readerPreToolEntry: entrySummary({}) })
    const insert = db.prepare('INSERT INTO pre_tool_entry_daily VALUES (?, ?, ?, ?, ?)')
    const { firstDay, lastDay } = routeWindow
    insert.run(bound, firstDay, 'common', 'edit', 9)
    const healthy = { ...base, readerPreToolEntry: entrySummary({ edit: 9 }) }
    assert.deepEqual(read(), healthy)
    const remove = db.prepare('DELETE FROM pre_tool_entry_daily WHERE rowid = ?')
    const reject = (kind, count, channel = 'common', day = lastDay) => {
      const { lastInsertRowid } = insert.run(bound, day, channel, kind, count)
      assert.deepEqual(read(), base, [kind, count, channel, day].join(' '))
      remove.run(lastInsertRowid)
    }
    for (const value of [0, -1, null, 0.5, 'value-canary', 9007199254740992n]) reject('edit', value)
    for (const kind of ['functionsWrapper', 'delegate', 't3Delegate', 't3Followup']) reject(kind, 1, 'antigravity')
    reject('read', 1, 'Common')
    reject('session-canary', 1)
    reject('command', 1, 'common', '2026-12-32')
    reject('command', 1, 'common', '2026-12-31\0extra')
    reject('edit', 1, 'common', firstDay)
    reject('edit', Number.MAX_SAFE_INTEGER, 'antigravity')
    assert.deepEqual(read(), healthy)
    db.exec('ALTER TABLE pre_tool_entry_daily RENAME TO records; CREATE VIEW pre_tool_entry_daily AS SELECT * FROM records')
    assert.deepEqual(read(), base)
    db.exec('DROP VIEW pre_tool_entry_daily; CREATE TABLE pre_tool_entry_daily (scope_hash TEXT, utc_day TEXT, kind TEXT)')
    assert.deepEqual(read(), base)
  })
})

test('only a live wiki read consults entry counts, never health, the personal graph or an exported workspace', async t => {
  const { handleOntologyHttp } = await import('../helper/egdesk-ontology-http.mjs')
  const f = await workspaceFixture(t)
  const { index, scope, edit } = await pinnedReaderIndex(f)
  edit(db => {
    db.exec(entryTable)
    db.prepare("INSERT INTO pre_tool_entry_daily VALUES (?, ?, 'common', 't3Followup', 918271)").run(scope(f.root), routeWindow.lastDay)
  })
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(routeWindow.readAt) })
  const wikiReader = createWikiReader(f.env, f.dataDir)
  const forged = { readerPreToolEntry: { conversation: 'personal-entry-canary' } }
  const personal = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], ...forged }
  const store = { readGraph: () => personal, status: () => ({ initialized: true, ...forged }), integrity: () => ({ ok: true }) }
  // Invoke the handler directly with a synthetic profile. No socket is opened.
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const headers = { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token }
  const get = async (url, mapV2 = true) => {
    const sent = []
    await handleOntologyHttp({ method: 'GET', url, headers }, new URL(url, 'http://' + headers.host),
      { binding, store, mapV2, wikiReader, send: (status, data) => sent.push({ status, data }) })
    assert.deepEqual(sent.map(response => response.status), [200])
    return sent[0].data
  }
  const stats = t.mock.method(fs, 'lstatSync')
  const touched = () => stats.mock.calls.some(call => call.arguments[0] === index)
  const hidden = /readerPreToolEntry|pre_tool_entry|t3Followup|918271|canary/
  for (const map of [true, false]) {
    const graph = await get('/ontology/graph', map)
    assert.equal(!!graph.wikiReaderAvailable, map)
    assert.doesNotMatch(JSON.stringify(graph), hidden)
  }
  assert.equal(personal.readerPreToolEntry, forged.readerPreToolEntry)
  const health = await get('/ontology/health')
  assert.equal(health.ready, true)
  assert.doesNotMatch(JSON.stringify(health), hidden)
  assert.equal(createWikiReader(f.env, f.dir)(), null)
  const html = renderWikiReaderSnapshot(f)
  assert.doesNotMatch(JSON.stringify(topics(html)), hidden)
  assert.doesNotMatch(html, /918271|personal-entry-canary/)
  assert.ok(!html.includes(scope(f.root)) && !html.includes(f.dir))
  const copy = openSnapshot(html)
  assertNoEntry(copy)
  copy('appearance').fire('click')
  assertNoEntry(copy)
  assert.equal(touched(), false)
  assert.deepEqual((await get('/ontology/wiki-reader')).readerPreToolEntry, entrySummary({ t3Followup: 918271 }))
  assert.equal(touched(), true)
})

const entryKinds = Object.keys(entryNames)
const entryFolds = one => bundleParts(one('entry-pull'), 'entry-fold')

function assertNoEntry(one) {
  assert.equal(one.all('entry-strip').length, 0)
  assert.equal(one.all('entry-pull').length, 0)
  for (const part of ['entry-strip', 'entry-limit', 'entry-hint', 'entry-keys']) {
    assert.equal(bundleParts(one.host, part).length, 0, part)
  }
  assert.ok(!one.host.textContent.includes('실행 전에 도착한 요청'))
}

function assertEntry(one, position, counts = preToolEntry.counts, dragging = false) {
  const strip = one('entry-strip'), pull = one('entry-pull')
  const selected = entryKinds[position - 1] ?? ''
  assert.deepEqual([strip.dataset.open, strip.dataset.kind, strip.dataset.dragging],
    [String(position > 0), selected, String(dragging)])
  const head = bundlePart(strip, 'entry-head'), limit = bundlePart(strip, 'entry-limit')
  assert.equal(strip.children[strip.children.indexOf(head) + 1], limit)
  assert.ok(strip.children.indexOf(limit) < strip.children.indexOf(pull))
  const prefix = one.all('routes').length ? '위 봉투와 따로 센 기록이에요. ' : ''
  assert.equal(limit.textContent, prefix + '실행됐는지, 끝났는지, 몇 명이 일했는지는 몰라요.')
  assert.equal(bundlePart(strip, 'entry-hint').textContent, '칸을 짚으면 횟수가 보여요. 손잡이를 누르면 접혀요.')
  assert.equal(bundlePart(strip, 'entry-keys').textContent, '화살표로 한 칸씩, Esc로 접어요.')
  const grip = bundlePart(pull, 'entry-grip')
  assert.equal(pull.children.at(-1), grip)
  assert.equal(grip.textContent, position ? '접기' : '끝을 당겨 보세요')
  assert.equal(pull.attrs['aria-valuenow'], String(position))
  if (!position) assert.equal(pull.attrs['aria-valuetext'], '끝을 당겨 보세요')
  const folds = entryFolds(one)
  assert.deepEqual(folds.map(fold => fold.dataset.kind), entryKinds)
  for (const fold of folds) {
    const kind = fold.dataset.kind, active = kind === selected
    const name = bundlePart(fold, 'entry-name'), value = bundlePart(fold, 'entry-value')
    assert.equal(fold.dataset.active, String(active), kind)
    assert.deepEqual([fold.tag, name.tag, value.tag], ['span', 'span', 'span'])
    assert.equal(name.textContent, entryNames[kind])
    const missing = !Object.hasOwn(counts, kind)
    assert.equal(fold.dataset.missing, String(missing), kind)
    const expected = missing ? '기록 없음' : '요청 ' + counts[kind] + '회'
    // CSS hides the stack when closed. Missing labels stay on the open folds between selections.
    assert.equal(value.textContent, active || missing ? expected : '', kind)
    if (active) assert.equal(pull.attrs['aria-valuetext'], entryNames[kind] + ', ' + expected + ', 7칸 중 ' + position + '번째')
  }
  assert.doesNotMatch(strip.textContent, /(?:^|\D)0회|성공률|실행 완료|차단됨/)
}

test('one entry slider after the route pockets cycles through seven request kinds without comparing totals', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ preToolEntry, decisionRoute, coverage, activity })
  const strip = one('entry-strip'), pull = one('entry-pull'), routes = one('routes')
  assert.equal(strip, bundlePart(one.host, 'entry-strip'))
  assert.equal(strip.tag, 'section')
  assert.equal(routes.parentNode.children[routes.parentNode.children.indexOf(routes) + 1], strip)
  const head = bundlePart(strip, 'entry-head')
  const title = bundlePart(head, 'entry-title'), period = bundlePart(head, 'entry-period')
  assert.deepEqual([title.tag, title.textContent], ['span', '실행 전에 도착한 요청'])
  assert.deepEqual([period.tag, period.textContent], ['span', '2026.12.21 09:00 – 2027.01.04 08:59 KST 조회'])
  assert.equal(pull, bundlePart(strip, 'entry-pull'))
  // The help labels are siblings of the sole focus target, outside the slider's accessible value.
  const hints = [bundlePart(strip, 'entry-hint'), bundlePart(strip, 'entry-keys')]
  assert.ok(hints.every(node => node.parentNode === strip && strip.children.indexOf(node) > strip.children.indexOf(pull)))
  assert.deepEqual([pull.tag, pull.attrs.role, pull.attrs.tabindex, pull.attrs['aria-valuemin'], pull.attrs['aria-valuemax']],
    ['div', 'slider', '0', '0', '7'])
  assert.equal(bundlePart(pull, 'entry-grip').tag, 'span')
  const folds = bundlePart(pull, 'entry-folds')
  assert.equal(folds.tag, 'div')
  assert.ok(entryFolds(one).every(fold => fold.parentNode === folds))
  const tabs = () => historyElements(one('entry-strip')).filter(n => n.tag === 'button' || Number(n.attrs.tabindex) >= 0)
  assertEntry(one, 0)
  for (const key of [null, 'Enter', ' ']) {
    for (const position of [1, 2, 3, 4, 5, 6, 7, 0]) {
      if (key) one('entry-pull').fire('keydown', key)
      else one('entry-pull').fire('click')
      assertEntry(one, position)
      assert.equal(tabs().length, 1)
      assert.equal(tabs()[0], one('entry-pull'))
    }
  }
  assertRoutes(one)
  assertBundle(one, false)
  assert.equal(one('table').dataset.slice, 'present')
})

test('the grip folds the strip, names select a single fold, and keyboard endpoints select actual kinds', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ preToolEntry })
  const press = init => one('entry-pull').fire('keydown', init)
  const click = target => one('entry-pull').fire('click', { target, detail: 1 })
  click(bundlePart(one('entry-pull'), 'entry-grip'))
  assertEntry(one, 1)
  click(bundlePart(entryFolds(one)[4], 'entry-name'))
  assertEntry(one, 5)
  assert.equal(one('entry-pull').dataset.keyboard, undefined)
  for (const [code, position] of [['ArrowRight', 6], ['ArrowLeft', 5], ['ArrowUp', 4], ['ArrowDown', 5], ['Home', 1], ['End', 7]]) {
    assert.equal(press(code).defaultPrevented, true)
    assert.equal(one('entry-pull').dataset.keyboard, 'true')
    assertEntry(one, position)
  }
  one('entry-pull').fire('blur')
  assert.equal(one('entry-pull').dataset.keyboard, undefined)
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    press({ key: 'Home', ...extra })
    assertEntry(one, 7)
  }
  click(bundlePart(one('entry-pull'), 'entry-grip'))
  assertEntry(one, 0)
  press('End')
  assertEntry(one, 7)
  press('Escape')
  assertEntry(one, 0)
  press('Enter')
  assertEntry(one, 1)
})

test('pointer capture can retarget taps to the slider without losing the name or grip that was pressed', async t => {
  const one = (await liveWorkspace(t))({ preToolEntry })
  const pull = one('entry-pull')
  const tap = target => {
    const point = { button: 0, pointerId: 1, clientX: 10, clientY: 21 }
    pull.fire('pointerdown', { ...point, target })
    pull.fire('pointerup', point)
    pull.fire('lostpointercapture', point)
    pull.fire('click', { ...point, target: pull, detail: 1 })
  }
  tap(bundlePart(pull, 'entry-grip'))
  assertEntry(one, 1)
  tap(bundlePart(entryFolds(one)[5], 'entry-name'))
  assertEntry(one, 6)
  tap(bundlePart(pull, 'entry-grip'))
  assertEntry(one, 0)
})

test('the first 12 pixels unfold one entry and every further 32 pixels unfold one more on either axis', async t => {
  const mount = await liveWorkspace(t)
  const one = mount({ preToolEntry })
  const pull = one('entry-pull')
  for (const [dx, dy, position] of [
    [11, 0, 0], [0, 12, 1], [43, 0, 1], [44, 0, 2], [0, 75, 2], [0, 76, 3], [76, 5, 3], [0, 350, 7],
  ]) {
    const release = drag(pull, dx, dy)
    assertEntry(one, position, preToolEntry.counts, true)
    release('pointerup')
    assertEntry(one, position)
    // The native click following pointerup must not advance the slider a second time.
    pull.fire('click', { detail: 1 })
    assertEntry(one, position)
    pull.fire('keydown', 'Escape')
    assertEntry(one, 0)
  }
  drag(pull, 76, 0)('pointerup')
  drag(pull, 0, -44)('pointerup')
  assertEntry(one, 1)
  drag(pull, -12, 0)('pointerup')
  assertEntry(one, 0)
})

test('cancelling an entry preview restores its original fold and leaves an independent comparison untouched', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const one = mount({ preToolEntry, decisionRoute, state })
  compareLocalRoutes(one)
  const pull = one('entry-pull'), table = one('table'), comparison = routePart(one, 'comparison')
  const saved = structuredClone(state)
  for (const start of [0, 1]) {
    if (start) pull.fire('keydown', 'Home')
    for (const type of ['pointercancel', 'lostpointercapture', 'Escape']) {
      const release = drag(pull, 0, 44)
      assertEntry(one, start + 2, preToolEntry.counts, true)
      if (type === 'Escape') assert.equal(pull.fire('keydown', 'Escape').defaultPrevented, true)
      else release(type)
      assertEntry(one, start)
      release('pointerup')
      assertEntry(one, start)
      assert.equal(one('table'), table)
      assert.equal(routePart(one, 'comparison'), comparison)
      assertRouteComparison(one, 'local', 'assignment')
      assert.deepEqual(state, saved)
    }
  }
  pull.fire('keydown', 'Escape')
  assertEntry(one, 0)
  assert.ok(!pull.fire('keydown', 'Escape').defaultPrevented)
})

test('open folds label missing kinds before selection and reveal only the active request count', async t => {
  const mount = await liveWorkspace(t)
  const counts = { command: 2, t3Delegate: 3 }
  const one = mount({ preToolEntry: entrySummary(counts), decisionRoute })
  const pull = one('entry-pull')
  const values = () => entryFolds(one).map(fold => bundlePart(fold, 'entry-value').textContent)
  const firstFold = ['요청 2회', '기록 없음', '기록 없음', '기록 없음', '기록 없음', '', '기록 없음']
  assertEntry(one, 0, counts)
  pull.fire('click')
  assertEntry(one, 1, counts)
  assert.deepEqual(values(), firstFold)
  pull.fire('click', { target: bundlePart(entryFolds(one)[2], 'entry-value'), detail: 1 })
  assertEntry(one, 3, counts)
  assert.equal(pull.attrs['aria-valuetext'], '읽기, 기록 없음, 7칸 중 3번째')
  assert.doesNotMatch(pull.textContent, /요청 \d+회/)
  pull.fire('click', { target: bundlePart(entryFolds(one)[5], 'entry-name'), detail: 1 })
  assertEntry(one, 6, counts)
  assert.equal(pull.attrs['aria-valuetext'], 'T3 독립 배정, 요청 3회, 7칸 중 6번째')
  const cancel = drag(pull, -76, 0)
  assertEntry(one, 3, counts, true)
  cancel('pointercancel')
  assertEntry(one, 6, counts)
  pull.fire('click', { target: bundlePart(pull, 'entry-grip'), detail: 1 })
  assertEntry(one, 0, counts)
  assert.doesNotMatch(pull.textContent, /요청 \d+회/)
  pull.fire('keydown', 'Enter')
  assertEntry(one, 1, counts)
  assert.deepEqual(values(), firstFold)
  assertRoutes(one)
})

test('empty and partial strips keep all seven folds while invalid entry summaries leave the other folders alone', async t => {
  const mount = await liveWorkspace(t)
  for (const counts of [{}, { read: 4, t3Followup: 2 }]) {
    const one = mount({ preToolEntry: entrySummary(counts) })
    assertEntry(one, 0, counts)
    for (let i = 1; i <= 7; i++) {
      one('entry-pull').fire('keydown', 'ArrowDown')
      assertEntry(one, i, counts)
    }
  }
  assertNoEntry(mount())
  for (const invalid of [
    null, activity, decisionRoute, entrySummary(null), entrySummary([]),
    { ...preToolEntry, firstDay: '2026-12-22' }, { ...preToolEntry, lastDay: '2027-01-04' },
    { ...preToolEntry, readAt: '2027-01-04T08:59:59.999+09:00' },
    entrySummary({ read: 1, common: 2 }), entrySummary({ read: 1, sessionId: 'private-canary' }),
    ...[null, -1, 0, 1.5, '3', NaN, Number.MAX_SAFE_INTEGER + 1].map(edit => entrySummary({ read: 1, edit })),
  ]) {
    const one = mount({ preToolEntry: invalid, coverage, decisionRoute })
    assertNoEntry(one)
    assertBundle(one, false)
    assertRoutes(one)
  }
})

test('entry counts stay out of text, selection history and private frames, and each new view starts folded', async t => {
  const mount = await liveWorkspace(t)
  const state = {}
  const counts = { command: 493817, t3Followup: 741259 }
  const input = { ...entrySummary(counts), originalPath: 'path-canary', name: 'name-canary', sessionId: 'session-canary',
    tool: 'tool-canary', body: 'body-canary', channels: { common: 729491, antigravity: 739591 } }
  const one = mount({ preToolEntry: input, state })
  const open = view => {
    assertEntry(view, 0, counts)
    view('entry-pull').fire('click')
    assertEntry(view, 1, counts)
    view('entry-pull').fire('keydown', 'End')
    assertEntry(view, 7, counts)
  }
  open(one)
  for (const node of historyElements(one('entry-strip'))) {
    assert.doesNotMatch(JSON.stringify([node.attrs, node.style, node.dataset, node.textContent]), /canary|729491|739591|common|antigravity/i)
  }
  for (const [key, slice] of [['Home', 'past'], ['End', 'present']]) {
    one('dial').fire('keydown', key)
    assert.equal(one('table').dataset.slice, slice)
    open(one)
  }
  one('appearance').fire('click')
  assertNoEntry(one)
  assert.doesNotMatch(one.host.textContent, /493817|741259|canary/)
  one('appearance').fire('click')
  open(one)
  const stale = one('entry-pull')
  const fresh = mount({ preToolEntry: input, state })
  stale.fire('keydown', 'Home')
  assertEntry(fresh, 0, counts)
  const privateFields = /pre_tool_entry|t3Followup|493817|741259|canary/
  assert.doesNotMatch(JSON.stringify([state.reader, ...state.topics]), privateFields)
  const shared = await comparisonFixture(t)
  const topicState = {}
  const other = shared(data => {
    data.preToolEntry = input
    data.prior.readerOnly = false
  }, topicState)
  open(other)
  other('subject', node => node.attrs.title === T.turnTitle).fire('click')
  assertNoEntry(other)
  assert.doesNotMatch(JSON.stringify([topicState.reader, ...topicState.topics]), privateFields)
  other('subject', node => node.attrs.title === T.workspaceHooks).fire('click')
  open(other)
  other('dial').fire('keydown', 'Home')
  assert.equal(other('table').dataset.slice, 'past')
  assertNoEntry(other)
  other('dial').fire('keydown', 'End')
  assertEntry(other, 0, counts)
})

test('the practice export is fixed, self-contained and has just one response between two configurations', t => {
  const stats = t.mock.method(fs, 'lstatSync', () => assert.fail('unexpected workspace lookup'))
  const html = renderWikiReaderDemo()
  const lesson = renderWikiReaderDemo('plan')
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(first) })
  const unrelated = { env: { EGDESK_DEV_WIKI_READER_ROOT: 'root-canary' }, dataDir: 'data-canary',
    activity: { ...activity, counts: { guidancePrepared: 918271 } }, originalPath: 'source-canary' }
  assert.ok(renderWikiReaderDemo(unrelated) === html, 'the demo takes neither a live projection nor a clock')
  assert.ok(renderWikiReaderDemo('plan') === lesson)
  assert.equal(stats.mock.callCount(), 0)
  for (const page of [html, lesson]) {
    assert.doesNotMatch(page, /canary|918271|[a-f0-9]{32}|ontology\.sqlite|EGDESK_|sourceHash|agentProfileId|payload_json/i)
    assert.ok(page.includes("default-src 'none'") && page.includes("form-action 'none'"))
    assert.doesNotMatch(page, /<script[^>]+\bsrc=|<link\b|@import\b|\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/i)
    assert.doesNotMatch(page, /mountConversationTrace|개인용 사본/)
    assert.match(page, /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{[^}]*\[data-practice-next\]/)
  }
  const data = topics(html)
  assert.deepEqual(data.map(t => t.label), [T.workspaceHooks, T.turnTitle, '계획과 실측'])
  assert.deepEqual(topics(lesson), data)
  const [observed, plan] = data[2].frames
  assert.deepEqual(data[2].frames.map(f => f.slice), ['present', 'future'])
  assert.ok(observed.at > plan.at && plan.planned && !observed.planned)
  assert.equal(Object.hasOwn(observed, 'planComparison'), false)
  assert.deepEqual(plan.planComparison, { observedAt: new Date(observed.at).toISOString(),
    matched: 2, total: 3, relationsMatched: 1, relationsTotal: 2 })
  const [host, os] = planExampleParts(plan), [device, system] = planExampleParts(observed)
  assert.deepEqual(new Set(plan.planPairs), new Set([
    { planned: host.itemKey, observed: device.itemKey }, { planned: os.itemKey, observed: system.itemKey },
  ]))
  const frames = data.find(t => t.label === T.workspaceHooks).frames
  assert.deepEqual(frames.map(f => f.slice), ['past', 'present'])
  const turns = data.find(t => t.label === T.turnTitle).frames
  assert.equal(turns.length, 1)
  const pair = turns[0].rows.slice(1).map(row => row.proof)
  assert.deepEqual(pair.map(p => p.role), ['receipt', 'citation'])
  const [receipt, citation] = pair.map(p => Date.parse(p.at))
  assert.equal(citation - receipt, 12000)
  assert.ok(frames[0].at < receipt && citation < frames[1].at)
})

test('the standalone practice reader visits both notes, scrubs time and resets from another topic', () => {
  const html = renderWikiReaderDemo()
  const [past, present] = topics(html).find(topic => topic.label === T.workspaceHooks).frames
  const one = openSnapshot(html)
  assert.ok(!historyElements(one.host.parentNode).some(n => n.tag === 'button' && /^저장(하기)?$/.test(n.textContent)))
  const initial = () => {
    assert.match(one('practice').textContent, /연습용 예시/)
    assert.equal(one('practice').parentNode, one.host.parentNode)
    assert.equal(one('practice-reset').tag, 'button')
    assert.equal(one('practice-reset').textContent, '처음 자리로')
    assert.equal(one('table').dataset.presentation, 'workspace')
    layerButtons(one, present.rows.slice(1))
    assert.equal(one('table').dataset.slice, 'present')
    assert.equal(one('table').dataset.layered, 'false')
    assert.equal(one('entry-strip').dataset.open, 'false')
    assert.equal(one('bundle').dataset.open, 'false')
    assertComparison(one)
  }
  initial()
  for (const role of ['receipt', 'citation']) {
    one('history-' + role).fire('click')
    assertComparison(one, role)
    assertHistoryTick(one, role, '50%')
    one('history-snapshot').fire('click')
    assert.equal(one('table').dataset.slice, 'past')
    one('history-restore').fire('click')
    assert.equal(one('table').dataset.slice, 'present')
    assertComparison(one, role)
  }
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  layerButtons(one, past.rows.slice(1))
  layerChecks(one)
  assert.equal(one('check-result').textContent, T.checkCounts(4, 3))
  one('dial').fire('keydown', 'End')
  initial()
  one('history-receipt').fire('click')
  one('history-open').fire('click')
  assert.equal(one('table').dataset.presentation, 'turn')
  assert.equal(one.all('entry-strip').length, 0)
  one('practice-reset').fire('click')
  initial()
})

function practiceGuide(t, lesson) {
  let notify
  const one = openSnapshot(renderWikiReaderDemo(lesson), {
    beforeMount(document, host) {
      const create = document.createElement
      document.createElement = tag => {
        const node = create(tag)
        if (tag === 'button') node.querySelector = selector => {
          assert.equal(selector, '.egd-reader-inscription')
          return bundleParts(node, 'inscription')[0] ?? null
        }
        return node
      }
      document.body.querySelector = selector => {
        assert.equal(selector, 'header.practice > button.practice-guide')
        const header = document.body.children.find(n => n.tag === 'header' && n.attrs.class === 'practice')
        return header?.children.find(n => n.tag === 'button' && n.attrs.class === 'practice-guide') ?? null
      }
      host.querySelectorAll = selector => {
        if (selector === 'details.egd-reader-notes') return historyElements(host)
          .filter(n => n.tag === 'details' && n.attrs.class === 'egd-reader-notes')
        const match = selector.match(/^\[data-(testid|role|reader-key)="([^"]+)"\]$/)
        assert.ok(match, selector)
        const key = match[1] === 'reader-key' ? 'readerKey' : match[1]
        return historyElements(host).filter(node => node.dataset[key] === match[2])
      }
      host.querySelector = selector => host.querySelectorAll(selector)[0] ?? null
      // Deliver a batch for both redraws and in-place changes to a held piece.
      document.defaultView = { MutationObserver: class {
        constructor(callback) { this.callback = callback }
        observe(target, options) {
          assert.equal(target, host)
          assert.equal(options.childList, true)
          assert.equal(options.attributes, true)
          for (const key of ['data-plan-overlay', 'data-plan-picked']) assert.ok(options.attributeFilter.includes(key))
          notify = this.callback
        }
      } }
    },
  })
  const follow = (target, words = /\S/, { pointer = false } = {}) => {
    notify()
    const guide = one('practice-guide'), table = one('table')
    // A primary press can move focus out of the table before the guide receives its click.
    if (pointer && !guide.fire('mousedown', { button: 0 }).defaultPrevented) {
      table.fire('focusout', { target, relatedTarget: guide })
      notify()
    }
    assert.equal(guide.tag, 'button')
    assert.equal(guide.attrs['aria-live'], 'polite')
    assert.equal(guide.hidden, false)
    assert.match(guide.textContent, words)
    target.focus = t.mock.fn()
    target.click = () => assert.fail('the guide must not click the control')
    delete target.scrollRequest
    guide.fire('click', { detail: pointer ? 1 : 0 })
    assert.equal(target.focus.mock.callCount(), 1, guide.textContent)
    assert.equal(one('table'), table)
  }
  return { one, notify, follow }
}

test('the practice plan CLI writes the same self-contained lesson without a configured workspace', t => {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-lesson-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'plan.html')
  const result = spawnSync(process.execPath, [exporter, '--demo-plan', file], {
    cwd: dir, encoding: 'utf8', timeout: 15000,
    env: { HOME: dir, TMPDIR: dir, TZ: process.env.TZ, NODE_OPTIONS: '--max-old-space-size=832' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(dir), ['plan.html'])
  assert.ok(readFileSync(file, 'utf8') === renderWikiReaderDemo('plan'))
})

test('the practice plan guide follows actual checks in either order and resets to the requested start', t => {
  for (const lesson of ['plan', undefined]) {
    const { one, follow } = practiceGuide(t, lesson)
    const subject = title => one('subject', n => n.attrs.title === title)
    const initial = () => {
      assert.match(one('practice').textContent, /연습용 예시/)
      assert.equal(subject(lesson ? '계획과 실측' : T.workspaceHooks).attrs['aria-pressed'], 'true')
      assert.equal(one('table').dataset.slice, lesson ? 'future' : 'present')
      if (lesson) {
        assert.equal(one('dial').attrs['aria-valuenow'], '0')
        assert.match(one('dial').attrs['aria-valuetext'], /11:30/)
        follow(one('plan-handle'), /포개/)
        assert.equal(one('table').dataset.planOverlay, 'off')
      } else follow(one('dial'), /왼쪽/)
    }
    initial()
    if (!lesson) {
      subject('계획과 실측').fire('click')
      const future = one('time', n => n.dataset.readerKey === 'time:future')
      follow(future, /계획/)
      assert.equal(one('table').dataset.slice, 'present')
      future.fire('click')
    }
    const handle = one('plan-handle')
    const point = (target, words) => {
      follow(target, words)
      assert.equal(target.dataset.practiceNext, 'true')
      assert.equal(historyElements(one.host).filter(n => n.dataset.practiceNext === 'true').length, 1)
    }
    point(handle, /포개/)
    handle.fire('keydown', 'Enter')
    const virtual = match => one('part', n => n.dataset.layer === 'virtual' && n.dataset.planMatch === match)
    const confirmed = virtual('yes'), unknown = virtual('unknown')
    point(confirmed, /1번째/)
    assert.equal(one('plan-summary').nextElementSibling, one('practice-guide'))
    assert.equal(one('practice-facts').parentNode.attrs.class, 'egd-reader-notes')
    assert.match(one('practice-facts').textContent, /같은 부품 2개, 같은 관계 1개/)
    assert.equal(one.all('plan-detail').length, 0)
    // Checking the device must not count as checking either virtual occurrence.
    const device = one('part', n => n.dataset.layer === 'physical' && n.dataset.planMatch === 'yes')
    device.fire('click')
    point(confirmed, /1번째/)
    assert.equal(device.dataset.planPicked, 'true')
    const [firstPart, nextPart] = lesson ? [confirmed, unknown] : [unknown, confirmed]
    firstPart.fire('click')
    point(nextPart, lesson ? /2번째/ : /1번째/)
    assert.equal(firstPart.dataset.planPicked, 'true')
    assert.equal(one('plan-detail').dataset.match, firstPart.dataset.planMatch)
    nextPart.fire('click')
    point(handle, /떼/)
    assert.equal(nextPart.dataset.planPicked, 'true')
    assert.equal(one('plan-detail').dataset.match, nextPart.dataset.planMatch)
    handle.fire('click')
    point(handle, /처음으로 돌아/)
    assert.equal(one('practice-facts').hidden, true)
    assert.equal(one('practice-facts').textContent, '')
    assert.equal(one('table').dataset.planOverlay, 'off')
    assert.equal(one.all('plan-detail').length, 0)
    if (lesson) {
      subject(T.workspaceHooks).fire('click')
      follow(one('dial'), /왼쪽/)
      one('history-receipt').fire('click')
      one('history-open').fire('click')
    } else subject(T.turnTitle).fire('click')
    assert.equal(one('table').dataset.presentation, 'turn')
    assert.equal(one('table').dataset.slice, 'past')
    one('practice-reset').fire('click')
    initial()
  }
})

function practiceTraceKeyboard(t) {
  const { one, notify } = practiceGuide(t)
  const guide = one('practice-guide')
  let active
  // Bubble focusout from the previous control, including the guide's native
  // focus return. Deliver the observer batch before the next user action.
  const focus = next => {
    const prior = active
    active = next
    if (prior === next) return
    for (let node = prior; node; node = node.parentNode) {
      node.fire('focusout', { target: prior, relatedTarget: next })
    }
    notify()
  }
  guide.focus = t.mock.fn(() => focus(guide))
  const visit = role => {
    const panel = one('table'), source = tracePiece(one, role)
    panel.contains = node => historyElements(panel).includes(node)
    assert.equal(panel.contains(guide), false)
    focus(source)
    source.focus = t.mock.fn(() => focus(source))
    source.click = () => assert.fail('visiting the guide must not operate the source')
    assert.ok(!source.fire('keydown', 'Tab').defaultPrevented)
    assert.equal(source.fire('keydown', ' ').defaultPrevented, true)
    notify()
    assert.match(guide.textContent, /Space/)
    assert.ok(!source.fire('keydown', { key: 'Tab', shiftKey: true }).defaultPrevented)
    assert.equal(source.fire('keydown', 'Tab').defaultPrevented, true)
    assert.equal(active, guide)
    assert.equal(guide.focus.mock.calls.at(-1).arguments[0].preventScroll, true)
    assert.match(guide.textContent, /Space/)
    assertTraceTarget(one, role, 0)
    return source
  }
  return { one, guide, focus, visit }
}

test('the practice guide returns a lifted source on keyboard activation before Escape or a two-pin drop', t => {
  const { one, guide, visit } = practiceTraceKeyboard(t)
  for (const role of ['host', 'codex']) {
    for (const cancel of [true, false]) {
      const source = visit(role)
      delete source.scrollRequest
      const key = role === 'host' ? 'Enter' : ' '
      assert.ok(!guide.fire('keydown', key).defaultPrevented)
      guide.fire('click', { detail: 0 })
      assert.equal(source.focus.mock.callCount(), 1)
      assert.equal(source.focus.mock.calls[0].arguments[0].preventScroll, true)
      assert.equal(source.scrollRequest.block, 'center')
      assert.equal(source.dataset.practiceTarget, 'true')
      assert.equal(tracePiece(one, role), source)
      assertTraceTarget(one, role, 0)
      assert.equal(source.fire('keydown', cancel ? 'Escape' : ' ').defaultPrevented, true)
      if (!cancel) {
        if (role === 'host') openTracedPair(one, ['host', 'host'], 'continued')
        else openTracedPair(one, ['codex', 'antigravity'], 'distinct')
        undoTracedPair(one)
      }
      assertTraceReady(one)
    }
  }
})

test('the practice guide cancels a lift on Escape or outside focus without activating another control', t => {
  const { one, guide, focus, visit } = practiceTraceKeyboard(t)
  for (const next of [one('practice-reset'), one('history-receipt'), null]) {
    const source = visit('host')
    assert.ok(!guide.fire('keydown', 'Tab').defaultPrevented)
    focus(next)
    assert.equal(source.focus.mock.callCount(), 0)
    assertTraceReady(one)
    assertTraceUsage(one)
    assert.equal(one('dial').attrs['aria-valuenow'], '1')
    assert.equal(one.all('history-open').length, 0)
  }
  const source = visit('codex')
  assert.ok(!guide.fire('keydown', { key: 'Escape', isComposing: true }).defaultPrevented)
  assertTraceTarget(one, 'codex')
  assert.equal(guide.fire('keydown', 'Escape').defaultPrevented, true)
  assert.ok(!guide.fire('keydown', 'Escape').defaultPrevented)
  assert.equal(source.focus.mock.callCount(), 0)
  assertTraceReady(one)
  assertTraceUsage(one)

  focus(source)
  source.fire('keydown', ' ')
  const other = tracePiece(one, 'host'), visits = guide.focus.mock.callCount()
  focus(other)
  assertTraceTarget(one, 'codex')
  assert.ok(!other.fire('keydown', 'Tab').defaultPrevented)
  assert.equal(guide.focus.mock.callCount(), visits)
  focus(one('practice-reset'))
  assertTraceReady(one)
  assertTraceUsage(one)
})

test('the practice guide points to the result before undo and then returns to the time dial', t => {
  const { one, follow } = practiceGuide(t)
  follow(one('dial'), /왼쪽/)
  for (const role of ['host', 'codex']) {
    const source = tracePiece(one, role)
    source.fire('keydown', ' ')
    follow(source, /\S/, { pointer: role === 'codex' })
    assertTraceTarget(one, role, 0)
    source.fire('keydown', ' ')
    follow(assertTraceResult(one), /자세히.*밖으로.*되돌/)
    assert.equal(one.all('board').length, 0)
    one('trace-open').fire('click', { detail: 0 })
    assert.equal(one.all('trace-result').length, 0)
    assert.equal(one.all('trace-open').length, 0)
    follow(one('pin-undo'), /되돌리/)
    assert.equal(one('board').dataset.stacked, 'true')
    assert.equal(one.all('pin').length, 2)
    undoTracedPair(one)
    follow(one('dial'), /왼쪽/)
    assert.equal(one('table').dataset.slice, 'present')
  }
})

test('the practice guide focuses each current control without operating it and starts over on reset', t => {
  const { one, notify, follow: focus } = practiceGuide(t)
  const follow = (target, words) => {
    focus(target, words)
    assert.equal(target.focus.mock.calls[0].arguments[0].preventScroll, true)
    assert.equal(target.scrollRequest?.block, 'center')
    assert.equal(target.dataset.practiceTarget, 'true')
  }
  follow(one('dial'), /왼쪽/)
  one('dial').fire('keydown', 'Home')
  assert.equal(one('table').dataset.slice, 'past')
  follow(one('part', n => n.dataset.role === 'activation'), /활성.*승인/)
  layerChecks(one)
  follow(one('dial'), /오른쪽/)
  one('dial').fire('keydown', 'End')
  assert.equal(one('table').dataset.slice, 'present')
  follow(one('history-receipt'), /수신/)
  one('practice-reset').fire('click')
  follow(one('dial'), /왼쪽/)
  one('history-receipt').fire('click')
  notify()
  one('history-open').fire('click')
  notify()
  assert.equal(one('table').dataset.presentation, 'turn')
  one('match').fire('click')
  assert.equal(one('table').dataset.joined, 'true')
  follow(one('history-back'), /12초/)
})

test('practice settings, slips, leaves, route tags and request folds work inside the saved HTML', () => {
  const one = openSnapshot(renderWikiReaderDemo())
  one('match').fire('click')
  assert.equal(one('table').dataset.joined, 'true')
  one('match').fire('click')
  layerChecks(one)
  assert.equal(one('check-result').textContent, T.checkSame)
  assert.equal(one('activity').dataset.state, 'ready')
  one('folder').fire('click')
  assert.equal(one.all('slip').length, 4)
  one('slip', n => n.textContent.includes(T.activityLabels.guidancePrepared)).fire('click')
  assert.equal(one('activity').dataset.near, 'true')
  assert.match(one('activity-result').textContent, /예시 11회/)
  one('practice-reset').fire('click')
  assert.equal(one.all('activity').length, 0)
  one('bundle-handle').fire('click')
  assert.deepEqual(one.all('leaf').map(n => n.dataset.section), ['hookEvidence', 'composition', 'design'])
  for (const key of ['hookEvidence', 'design']) leaf(one, key).fire('click')
  one('bundle-join').fire('click')
  assert.equal(one('bundle').dataset.joined, 'true')
  assert.match(bundlePart(one('bundle'), 'bundle-envelope').textContent, /\d+회/)
  pocket(one, 'prompt').fire('click')
  routeTag(one, 'local').fire('click')
  pocket(one, 'assignment').fire('click')
  assertRouteComparison(one, 'local', 'assignment', { prompt: { local: 8 }, assignment: { local: 5 } })
  one('entry-pull').fire('keydown', 'Home')
  for (const [kind, count] of [['command', 5], ['read', 3], ['t3Delegate', 2]]) {
    const fold = entryFolds(one).find(n => n.dataset.kind === kind)
    if (kind !== 'command') one('entry-pull').fire('click', { target: fold, detail: 1 })
    assert.equal(one('entry-strip').dataset.kind, kind)
    assert.equal(bundlePart(fold, 'entry-value').textContent, '예시 요청 ' + count + '회')
  }
  one('practice-reset').fire('click')
  assert.equal(one('entry-strip').dataset.open, 'false')
  assert.equal(one('routes').dataset.purpose, '')
})

function pinObservationFixture(t, revisions) {
  const f = fixture(t)
  f.save(store => {
    let continuesFrom
    for (const { timeSlice, hostAt = first, hostHash = timeSlice === 'past' ? 'a' : 'b',
      osAt, version = '14.3', pluginAt, detached } of revisions) {
      const base = { provider: 'apple', kind: 'observation', source: 'device', environment: 'device',
        aspect: 'presence', state: 'yes', timeSlice }
      const { snapshotId } = store.recordCapabilitySnapshot({
        subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice,
        continuesFrom: detached ? undefined : continuesFrom, expectedGraphHash: store.status().graphHash,
        parts: [
          { key: 'host', observation: { ...base, target: 'mac15-4', feature: 'computer', layer: 'physical',
            version: 'unversioned', at: hostAt, sourceHash: hostHash.repeat(64) } },
          { key: 'os', parentKey: 'host', observation: { ...base, target: 'macos', feature: 'operating-system',
            layer: 'virtual', version, at: osAt, sourceHash: (version === '14.3' ? 'c' : 'd').repeat(64) } },
          ...(pluginAt ? [{ key: 'codex', parentKey: 'os', observation: {
            provider: 'codex', target: 'egdesk-dev-wiki', feature: 'hooks', version: 'checkout',
            kind: 'observation', source: 'inspection', environment: 'workspace', layer: 'virtual',
            aspect: 'declaration', state: 'yes', timeSlice, at: pluginAt, sourceHash: 'e'.repeat(64),
          } }] : []),
        ],
      }, { root: f.root })
      continuesFrom = snapshotId
    }
  })
  return pinProjections(f)
}

function pinProjections(f) {
  const graph = createWikiReader(f.env, f.dataDir)({ includeActivity: false })
  const { focusedTopic: topic } = buildOntologyWorldLoopModel(graph)
  const html = renderWikiReaderSnapshot(f)
  const [saved] = topics(html)
  return { graph, topic, html, saved }
}

function mountPinTopic(topic, document) {
  const el = (tag, props = {}, ...children) => {
    const node = document?.createElement(tag) ?? new Element(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue
      if (key === 'data') Object.assign(node.dataset, value)
      else if (key === 'style') Object.assign(node.style, value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : value)
    }
    node.append(...children.flat().filter(c => c != null && c !== false))
    return node
  }
  const host = el('main')
  document?.body.appendChild(host)
  mountOntologyReaderPanel({ host, topics: [topic], resolve: id => id === topic.id ? topic : null, state: {},
    el, renderSubjectReader: createOntologyReaderView({ el, svgEl: el }), isCurrent: () => true, T })
  return readerControls(host)
}

// Public pairs refer to parts. The saved reader re-keys both ends independently.
function assertPinRelation(before, after, role, kind) {
  const key = frame => (frame.parts ?? frame.rows).find(p => p.proof?.role === role).itemKey
  const from = key(before), to = key(after)
  const links = [...after.continued, ...after.changes]
    .map(p => [p.kind, p.before?.itemKey ?? p.before, p.after?.itemKey ?? p.after])
    .filter(([, a, b]) => a === from || b === to)
  assert.equal(after.basis, before.key)
  assert.deepEqual(links, [[kind, from, to]], role)
}

function assertPinIdentity(one, state, layer, reusedClock = null) {
  const board = one('board'), label = one('identity'), delta = one('delta')
  const samples = bundleParts(board, 'sample')
  const times = bundleParts(board, 'pin-when')
  assert.equal(times.length, 2)
  assert.equal(board.dataset.identity, state)
  assert.equal(bundlePart(board, 'identity'), label)
  assert.deepEqual(samples.map(s => s.dataset.layer), [layer, layer])
  const index = board.children.indexOf(label)
  assert.equal(board.children[index - 2], samples[0])
  assert.equal(board.children[index - 1], samples[1])
  assert.equal(board.children[index + 1], delta)
  const comparison = () => [bundlePart(board, 'board-label').textContent, bundlePart(delta, 'delta-value').textContent,
    ...one.all('pin').map(p => p.attrs['aria-label']), ...times.map(t => t.textContent)]
  const original = comparison()
  if (reusedClock) {
    for (const pin of one.all('pin')) assert.ok(pin.attrs['aria-label'].includes(reusedClock))
  }
  const check = stacked => {
    assert.equal(board.dataset.reused === 'true', Boolean(reusedClock))
    assert.equal(board.dataset.stacked, String(stacked))
    assert.equal(one('stack').attrs['aria-pressed'], String(stacked))
    assert.equal(label.hidden, !stacked)
    for (const time of times) assert.equal(Boolean(time.hidden), stacked && Boolean(reusedClock))
    if (stacked) {
      assert.ok(label.textContent.trim())
      assert.doesNotMatch(label.textContent, /[\r\n]|capability-evidence\.|[a-f0-9]{32}/)
      if (reusedClock) {
        const once = T.pinObservedOnce(reusedClock)
        assert.equal(label.textContent.split(reusedClock).length, 2)
        if (state === 'continued') assert.equal(label.textContent, once)
        else {
          assert.ok(label.textContent.includes(once))
          assert.ok(label.textContent.includes(T.pinSystemGap))
        }
      }
    }
    assert.deepEqual(comparison(), original)
  }
  check(false)
  one('stack').fire('click', { detail: 0 })
  check(true)
  board.fire('keydown', 'Escape')
  check(false)
  const [a, b] = one.all('pin')
  const bounds = left => () => ({ left, right: left + 120, top: 540, bottom: 620, width: 120, height: 80 })
  a.getBoundingClientRect = samples[0].getBoundingClientRect = bounds(10)
  b.getBoundingClientRect = samples[1].getBoundingClientRect = bounds(150)
  drag(a, 140, 0)('pointercancel')
  check(false)
  drag(a, 140, 0)('pointerup')
  check(true)
}

function assertNoPinIdentity(one) {
  const board = one('board')
  assert.equal(Object.hasOwn(board.dataset, 'identity'), false)
  assert.equal(one.all('identity').length, 0)
  one('stack').fire('click', { detail: 0 })
  assert.equal(board.dataset.stacked, 'true')
  assert.notEqual(board.dataset.reused, 'true')
  for (const time of bundleParts(board, 'pin-when')) assert.ok(!time.hidden)
  assert.equal(Object.hasOwn(board.dataset, 'identity'), false)
  assert.equal(one.all('identity').length, 0)
  board.fire('keydown', 'Escape')
}

test('public and saved pins distinguish a reused observation, coincident readings and a one-millisecond change', t => {
  // A backfilled machine reading and the first live reading have identical
  // public values and instants. Only the two live compositions share a proof.
  const { graph, topic, html, saved } = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first },
    { timeSlice: 'present', osAt: new Date(Date.parse(last) - 1).toISOString() },
    { timeSlice: 'present', osAt: last },
  ])
  const sourceIds = new Set(graph.occurrences.map(o => o.evidenceId).filter(Boolean))
  assert.equal(sourceIds.size, 5)
  for (const [past, middle, now] of [topic.reader.timeline, saved.frames]) {
    assertPinRelation(past, middle, 'host', 'reconfigured_as')
    assertPinRelation(past, middle, 'os', 'continues_as')
    assertPinRelation(middle, now, 'host', 'continues_as')
    assertPinRelation(middle, now, 'os', 'continues_as')
  }
  const projected = topic.reader.timeline.map(frame => frame.parts.map(p => p.proof))
  const archived = saved.frames.map(frame => frame.rows.slice(1).map(p => p.proof))
  for (const proofs of [projected, archived]) {
    const hosts = proofs.map(rows => rows.find(p => p.role === 'host'))
    const systems = proofs.map(rows => rows.find(p => p.role === 'os'))
    assert.deepEqual(hosts.map(p => p.at), [first, first, first])
    assert.notEqual(hosts[0].observationKey, hosts[1].observationKey)
    assert.equal(hosts[1].observationKey, hosts[2].observationKey)
    assert.equal(systems[1].clock, systems[2].clock)
    assert.equal(Date.parse(systems[2].at) - Date.parse(systems[1].at), 1)
    const keys = proofs.flat().map(p => p.observationKey)
    assert.ok(keys.every(key => typeof key === 'string' && key.length > 0))
    assert.equal(new Set(keys).size, sourceIds.size)
    assert.doesNotMatch(JSON.stringify(proofs), /capability-evidence\.|evidenceId|sourceHash|[a-f0-9]{32}/)
  }
  for (const id of sourceIds) assert.ok(!html.includes(id))
  for (const proof of projected.flat()) assert.ok(!html.includes(JSON.stringify(proof.observationKey)))
  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    for (const [layer, move, heading, difference, state] of [
      ['physical', 'ArrowLeft', T.compareReused, T.reusedObservation, 'continued'],
      ['physical', 'Home', T.compareCoincident, T.coincidentObservation, 'uncertain'],
      ['virtual', 'ArrowLeft', T.compareTimes, T.compareResult, 'continued'],
      ['virtual', 'Home', T.compareTimes, T.compareResult, 'uncertain'],
    ]) {
      const one = open()
      one('part', node => node.dataset.layer === layer).fire('click')
      one('keep').fire('click')
      one('dial').fire('keydown', move)
      assert.equal(one('table').dataset.slice, 'past')
      one('keep').fire('click')
      assert.equal(one.all('pin').length, 2)
      assert.equal(bundlePart(one('board'), 'board-label').textContent, heading)
      assert.equal(bundlePart(one('delta'), 'delta-value').textContent, difference)
      assert.doesNotMatch(one('board').textContent, /capability-evidence\.|[a-f0-9]{32}/)
      const reusedClock = heading === T.compareReused ? projected[2].find(p => p.role === 'host').clock : null
      assertPinIdentity(one, state, layer, reusedClock)
      for (const [slot, position] of [[0, 2], [1, move === 'Home' ? 0 : 1]]) {
        one('pin', n => n.dataset.readerKey === 'pin:' + slot).fire('click')
        assert.equal(one('dial').attrs['aria-valuenow'], String(position))
        assert.equal(one('part', n => n.dataset.layer === layer).attrs['aria-pressed'], 'true')
        assert.equal(one('board').dataset.stacked, 'false')
        assert.equal(one('identity').hidden, true)
      }
    }
  }
})

test('a reused OS reading keeps its single clock and uncertainty across a changed machine', t => {
  const { topic, html, saved } = pinObservationFixture(t, [
    { timeSlice: 'present', osAt: first },
    { timeSlice: 'present', osAt: first, hostAt: last, hostHash: 'f' },
  ])
  const system = f => (f.parts ?? f.rows).find(p => p.proof?.role === 'os').proof
  for (const [past, now] of [topic.reader.timeline, saved.frames]) {
    assertPinRelation(past, now, 'host', 'reconfigured_as')
    assertPinRelation(past, now, 'os', 'continues_as')
    assert.ok(system(now).observationKey)
    assert.equal(system(past).observationKey, system(now).observationKey)
  }
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    one('part', n => n.dataset.layer === 'virtual').fire('click')
    one('keep').fire('click')
    one('dial').fire('keydown', 'Home')
    one('keep').fire('click')
    assert.equal(bundlePart(one('board'), 'board-label').textContent, T.compareReused)
    assert.equal(bundlePart(one('delta'), 'delta-value').textContent, T.reusedObservation)
    assertPinIdentity(one, 'uncertain', 'virtual', system(topic.reader.timeline[1]).clock)
  }
})

test('public and saved pins follow multiple measured steps but stop at an unlinked backfill', t => {
  const { topic, html, saved } = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first },
    { timeSlice: 'present', osAt: new Date(Date.parse(last) - 2).toISOString(), detached: true },
    { timeSlice: 'present', osAt: new Date(Date.parse(last) - 1).toISOString() },
    { timeSlice: 'present', osAt: last },
  ])
  for (const [past, start, middle, now] of [topic.reader.timeline, saved.frames]) {
    assert.equal(start.basis, null)
    assert.equal(start.continued.length + start.changes.length, 0)
    const host = f => (f.parts ?? f.rows).find(p => p.proof?.role === 'host')
    assert.equal(host(past).label, host(start).label)
    assert.equal(host(past).proof.at, host(start).proof.at)
    for (const role of ['host', 'os']) {
      assertPinRelation(start, middle, role, 'continues_as')
      assertPinRelation(middle, now, role, 'continues_as')
    }
  }
  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    const gap = open()
    const machine = () => gap('part', n => n.dataset.layer === 'physical')
    machine().fire('click')
    gap('keep').fire('click')
    gap('dial').fire('keydown', 'Home')
    assert.equal(machine().attrs['aria-pressed'], 'false')
    machine().fire('click')
    gap('keep').fire('click')
    assert.equal(bundlePart(gap('board'), 'board-label').textContent, T.compareCoincident)
    assertPinIdentity(gap, 'uncertain', 'physical')

    const linked = open()
    linked('dial').fire('keydown', 'Home')
    linked('dial').fire('keydown', 'ArrowRight')
    assert.equal(linked('dial').attrs['aria-valuenow'], '1')
    linked('part', n => n.dataset.layer === 'virtual').fire('click')
    linked('keep').fire('click')
    linked('dial').fire('keydown', 'End')
    assert.equal(linked('dial').attrs['aria-valuenow'], '3')
    linked('keep').fire('click')
    assertPinIdentity(linked, 'continued', 'virtual')
  }
})

test('public and saved pins distinguish engine settings without treating session stages as instances', async t => {
  const { topic, html, saved } = pinProjections(await workspaceFixture(t))
  for (const [past, now] of [topic.reader.timeline, saved.frames]) {
    const settings = (now.parts ?? now.rows).filter(p => p.proof?.settings)
    assert.deepEqual(settings.map(p => p.proof.engine).sort(), ['Antigravity', 'Codex'])
    assert.ok(settings.every(p => p.proof.verified && p.conceptId === settings[0].conceptId))
    assertPinRelation(past, now, 'codex', 'continues_as')
    assertPinRelation(past, now, 'os', 'reconfigured_as')
  }
  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    const select = (one, role) => {
      one('part', n => n.dataset.role === role).fire('click')
      one('keep').fire('click')
    }
    const settings = open()
    select(settings, 'codex')
    select(settings, 'antigravity')
    assertPinIdentity(settings, 'distinct', 'virtual')
    for (const [slot, role] of [[0, 'codex'], [1, 'antigravity']]) {
      settings('pin', n => n.dataset.readerKey === 'pin:' + slot).fire('click')
      assert.equal(settings('part', n => n.dataset.role === role).attrs['aria-pressed'], 'true')
      assert.equal(settings('identity').hidden, true)
    }

    const changed = open()
    select(changed, 'codex')
    changed('dial').fire('keydown', 'Home')
    changed('keep').fire('click')
    assertPinIdentity(changed, 'uncertain', 'virtual')

    for (const [left, right] of [['approval', 'activation'], ['host', 'os']]) {
      const one = open()
      select(one, left)
      select(one, right)
      assertNoPinIdentity(one)
    }
  }
})

const tracePiece = (one, role) => one('part', n => n.dataset.role === role)
const traceHandle = (one, role) => one('trace-handle', n => n.dataset.source === role)
const traceStops = one => bundleParts(one('dial'), 'stop')
const traceHint = one => bundlePart(one('table'), 'trace-hint')

function assertCarryCleared(carry) {
  assert.equal(carry.hidden, true)
  assert.equal(carry.textContent, '')
}

function assertTraceCarry(one, role, snapped = true) {
  const carry = one('trace-carry')
  assert.equal(carry.tag, 'span')
  assert.equal(carry.attrs['aria-hidden'], 'true')
  assert.equal(carry.parentNode, one('table').parentNode)
  assert.ok(carry.parentNode.attrs.class.split(' ').includes('egd-reader-spread'))
  if (!role) return assertCarryCleared(carry)
  assert.equal(carry.hidden, false)
  assert.equal(carry.dataset.source, role)
  assert.equal(carry.dataset.snapped, String(snapped))
  assert.match(carry.textContent, /^(?:Mac|기기|Codex)\n\d\d\.\d\d \d\d:\d\d$/)
  assert.equal(carry.textContent.startsWith(T.providers.codex), role === 'codex')
  return carry
}

function assertTraceHandles(one, roles) {
  assert.equal(one.all('trace-handle').length, roles.length)
  assert.equal(one.all('trace-cue').length, roles.length)
  assertTraceCarry(one)
  for (const role of roles) {
    const piece = tracePiece(one, role), handle = traceHandle(one, role)
    assert.equal(piece.tag, 'button')
    assert.ok(piece.attrs.class.split(' ').includes('egd-cut-piece'))
    assert.equal(piece.attrs['aria-keyshortcuts'], 'Space')
    assert.ok(piece.attrs['aria-label'].includes(role === 'host' ? T.traceClock : T.traceTypes))
    assert.equal(handle.tag, 'span')
    assert.equal(handle.parentNode, piece)
    assert.equal(bundlePart(piece, 'trace-handle'), handle)
    const cue = one('trace-cue', node => node.parentNode === handle)
    assert.equal(cue.tag, 'span')
    assert.equal(cue.textContent, role === 'host' ? T.traceEarlier : T.traceBeside)
  }
}

function assertTraceUsage(one, ...used) {
  for (const role of ['host', 'codex']) {
    assert.equal(traceHandle(one, role).dataset.used, String(used.includes(role)), role)
  }
}

function assertTraceReady(one) {
  for (const name of ['trace-result', 'trace-finding', 'trace-frames', 'trace-open', 'trace-sample', 'pin']) {
    assert.equal(one.all(name).length, 0, name)
  }
  assertTraceHandles(one, ['host', 'codex'])
  assert.equal(traceHint(one).attrs.role, 'status')
  assert.equal(traceHint(one).hidden, true)
  const panel = one('table')
  const index = panel.children.indexOf(traceHint(one))
  assert.ok(index > panel.children.indexOf(one('drop')))
  assert.equal(panel.children[index + 1], bundlePart(panel, 'rail'))
  assert.notEqual(one('dial').dataset.tracing, 'true')
  for (const n of [...one.all('part'), ...traceStops(one)]) assert.ok(!n.dataset.trace)
}

function assertTraceTarget(one, role, slot) {
  const host = role === 'host'
  assertTraceCarry(one, role)
  assert.equal(traceHint(one).hidden, false)
  assert.ok(traceHint(one).textContent.trim())
  if (!host) assert.equal(traceHint(one).textContent, T.traceSetting)
  assert.equal(one('table').dataset.shifted, 'false')
  assert.equal(one.all('pin').length, 0)
  for (const piece of one.all('part')) {
    const expected = piece.dataset.role === role ? 'source'
      : !host && piece.dataset.role === 'antigravity' ? 'target' : ''
    assert.equal(piece.dataset.trace || '', expected, piece.dataset.role)
  }
  if (host) assert.equal(one('dial').dataset.tracing, 'true')
  for (const stop of traceStops(one)) {
    const other = host && stop.dataset.slot !== one('dial').attrs['aria-valuenow']
    assert.equal(stop.dataset.trace || '', !other ? '' : stop.dataset.slot === String(slot) ? 'target' : 'available')
  }
}

function assertTraceResult(one) {
  const result = one('trace-result'), finding = one('trace-finding'), open = one('trace-open')
  assert.equal(one('table').dataset.slice, 'present')
  assert.equal(one('table').dataset.shifted, 'false')
  assert.equal(one('table').dataset.joined, 'false')
  const settings = one.all('part').some(n => n.dataset.role === 'antigravity')
  assertTraceHandles(one, settings ? ['host', 'codex'] : ['host'])
  assert.equal(traceHandle(one, result.dataset.identity === 'distinct' ? 'codex' : 'host').dataset.used, 'true')
  for (const name of ['board', 'pin', 'stack']) assert.equal(one.all(name).length, 0, name)
  assert.equal(one('pin-notice').dataset.action, 'pair')
  assert.equal(one('pin-undo').tag, 'button')
  assert.ok(!result.hidden && !finding.hidden && !open.hidden)
  assert.equal(bundlePart(result, 'trace-finding'), finding)
  assert.equal(finding.attrs.role, 'status')
  assert.ok(finding.textContent.trim())
  if (result.dataset.identity === 'distinct') {
    assert.equal(one.all('trace-frames').length, 0)
    assert.equal(bundleParts(result, 'trace-frames').length, 0)
  } else {
    const frames = one('trace-frames')
    assert.equal(frames.tag, 'span')
    assert.equal(bundlePart(result, 'trace-frames'), frames)
    assert.equal(result.children[result.children.indexOf(finding) + 1], frames)
    assert.ok(!frames.hidden && frames.textContent.startsWith('구성 시각 '))
  }
  assert.equal(result.attrs['aria-label'], finding.textContent)
  assert.ok(open.attrs['aria-label'].includes(finding.textContent))
  assert.equal(open.tag, 'button')
  assert.equal(open.focused, true)
  assert.ok(open.textContent.includes(T.traceOpen))
  const samples = one.all('trace-sample')
  assert.equal(samples.length, result.dataset.reused === 'true' ? 1 : 2)
  const inside = historyElements(open)
  for (const [i, sample] of samples.entries()) {
    assert.ok(inside.includes(sample) && !sample.hidden)
    const name = bundlePart(sample, 'trace-name'), clock = bundlePart(sample, 'trace-clock')
    assert.ok(!name.hidden && !clock.hidden)
    if (result.dataset.identity === 'distinct') {
      assert.equal(name.textContent, i === 0 ? T.providers.codex : T.providers.antigravity)
    } else {
      assert.match(name.textContent, /기기|Mac|노트북/)
    }
    assert.match(clock.textContent, /\d\d:\d\d/)
    assert.ok(open.attrs['aria-label'].includes(name.textContent))
    assert.ok(open.textContent.includes(clock.textContent))
  }
  assert.ok(result.textContent.replace(open.textContent, '').trim())
  const attributes = historyElements(result).map(n => [n.attrs, n.dataset])
  assert.doesNotMatch(result.textContent + JSON.stringify(attributes),
    /capability-evidence\.|sourceHash|observationKey|evidenceId|[a-f0-9]{32}|canary/i)
  return open
}

function openTracedPair(one, roles, identity, { reusedClock, coincident = false } = {}) {
  const open = assertTraceResult(one)
  const clocks = one.all('trace-sample').map(sample => bundlePart(sample, 'trace-clock').textContent)
  const { identity: reported, reused } = one('trace-result').dataset
  const finding = one('trace-finding').textContent
  assert.equal(reported, identity)
  assert.equal(reused, String(Boolean(reusedClock)))
  const summary = { continued: T.traceContinued, uncertain: T.traceUncertain, distinct: T.traceDistinct }
  assert.equal(finding, reusedClock ? T.traceSameObservation : coincident ? T.traceCoincident : summary[identity])
  open.fire('click', { detail: 0 })
  assert.equal(one.all('trace-result').length, 0)
  assert.equal(one.all('trace-finding').length, 0)
  assert.equal(one.all('trace-frames').length, 0)
  assert.equal(one.all('trace-open').length, 0)
  assert.equal(one.all('trace-sample').length, 0)
  const board = one('board')
  assert.equal(one.all('trace-handle').length, 0)
  assert.equal(one.all('trace-cue').length, 0)
  assert.equal(one.all('pin').length, 2)
  assert.deepEqual(bundleParts(board, 'sample').map(s => s.dataset.stage), roles)
  assert.equal(board.dataset.identity, reported)
  assert.equal(board.dataset.reused ?? 'false', reused)
  assert.equal(board.dataset.stacked, 'true')
  assert.equal(one('stack').attrs['aria-pressed'], 'true')
  assert.equal(one('stack').focused, true)
  assert.equal(one('identity').hidden, false)
  const details = { continued: T.pinDeviceLink, uncertain: T.pinDeviceGap, distinct: T.pinOtherSetting }
  assert.equal(one('identity').textContent, reusedClock ? T.pinObservedOnce(reusedClock) : details[identity])
  const times = bundleParts(board, 'pin-when')
  assert.deepEqual(times.map(time => Boolean(time.hidden)), [Boolean(reusedClock), Boolean(reusedClock)])
  for (const [i, time] of times.entries()) {
    assert.ok(time.textContent.includes(clocks[reusedClock ? 0 : i]), time.textContent)
  }
  if (reusedClock || coincident) {
    if (coincident) assert.equal(clocks[0], clocks[1])
    if (reusedClock) assert.ok(reusedClock.includes(clocks[0]))
    assert.notEqual(T.traceSameObservation, T.traceCoincident)
    assert.equal(bundlePart(board, 'board-label').textContent, reusedClock ? T.compareReused : T.compareCoincident)
    assert.equal(bundlePart(one('delta'), 'delta-value').textContent, reusedClock ? T.reusedObservation : T.coincidentObservation)
    assert.doesNotMatch(finding + board.textContent, /다른 때|다른 시각|다른 시간/)
  }
  assert.equal(one('table').dataset.slice, 'present')
  assert.equal(one('table').dataset.shifted, 'false')
  assert.equal(one('table').dataset.joined, 'false')
  assert.equal(one('pin-notice').dataset.action, 'pair')
  assert.equal(one('pin-undo').tag, 'button')
}

function assertTraceRestored(one, source) {
  assert.equal(one.all('board').length, 0)
  assert.equal(one.all('pin-notice').length, 0)
  assert.equal(one.all('pin-undo').length, 0)
  assert.equal(tracePiece(one, source).focused, true)
  assertTraceReady(one)
  assert.equal(traceHandle(one, source).dataset.used, 'true')
}

function undoTracedPair(one) {
  const source = bundleParts(one('board'), 'sample')[0].dataset.stage
  one('pin-undo').fire('click')
  assertTraceRestored(one, source)
}

test('public and saved workspace handles show a result before details and undo both pins from either view', async t => {
  // Only the middle configuration has an explicit continuation into the present.
  const { topic, html, saved } = pinProjections(await workspaceFixture(t, { earlier: '2025-03-01T00:00:00.000Z' }))
  const link = p => [p.kind, p.before?.itemKey, p.after?.itemKey]
  const records = () => topic.reader.timeline.map(f => ({
    basis: f.basis, parts: f.parts.map(p => [p.itemKey, p.parentKey, p.proof]),
    continued: f.continued.map(link), changes: f.changes.map(link),
  }))
  const original = structuredClone(records())
  for (const [oldest, middle, now] of [topic.reader.timeline, saved.frames]) {
    const model = f => (f.parts ?? f.rows).find(p => p.proof?.role === 'host').label
    assert.equal(model(oldest), model(now))
    assert.equal(middle.basis, null)
    assert.ok(oldest.at < middle.at)
    assertPinRelation(middle, now, 'host', 'continues_as')
  }
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    const key = (role, value) => tracePiece(one, role).fire('keydown', value)
    assertTraceReady(one)
    assertTraceUsage(one)
    key('host', { key: ' ', isComposing: true })
    key('codex', { key: ' ', ctrlKey: true })
    assertTraceReady(one)
    assert.equal(key('host', ' ').defaultPrevented, true)
    key('host', { key: ' ', repeat: true })
    assertTraceTarget(one, 'host', 1)
    const hint = traceHint(one).textContent
    const sourceReading = one('trace-carry').textContent
    key('host', 'ArrowLeft')
    assertTraceTarget(one, 'host', 0)
    assert.notEqual(traceHint(one).textContent, hint)
    assert.equal(one('trace-carry').textContent, sourceReading)
    key('host', 'ArrowRight')
    assertTraceTarget(one, 'host', 1)
    assert.equal(one('trace-carry').textContent, sourceReading)
    key('host', 'Escape')
    assertTraceReady(one)
    assertTraceUsage(one)
    assert.equal(one('dial').attrs['aria-valuenow'], '2')

    // Exercise the opposite order to the pointer path, where the host goes first.
    const used = []
    for (const [role, action] of [['codex', 'Escape'], ['host', 'undo']]) {
      key(role, ' ')
      assertTraceUsage(one, ...used)
      const carry = assertTraceCarry(one, role)
      const proof = topic.reader.timeline[2].parts.find(p => p.proof.role === role).proof
      const name = role === 'host' ? T.hostDefault : T.providers.codex
      assert.equal(carry.textContent, name + '\n' + proof.clock.slice(5, 16))
      key(role, ' ')
      assertCarryCleared(carry)
      const open = assertTraceResult(one)
      assert.equal(bundlePart(one.all('trace-sample')[0], 'trace-name').textContent, name)
      used.push(role)
      assertTraceUsage(one, ...used)
      assert.equal(one('dial').attrs['aria-valuenow'], '2')
      assert.deepEqual(records(), original)
      if (action === 'undo') one('pin-undo').fire('click')
      else one('trace-result').fire('keydown', { key: 'Escape', target: open })
      assertTraceRestored(one, role)
      assertTraceUsage(one, ...used)
      assert.equal(one('dial').attrs['aria-valuenow'], '2')
    }

    const clocks = topic.reader.timeline.map(f => f.parts.find(p => p.proof.role === 'host').proof.clock)
    for (const [slot, identity] of [[0, 'uncertain'], [1, 'continued']]) {
      key('host', ' ')
      if (slot === 0) key('host', 'ArrowLeft')
      key('host', ' ')
      openTracedPair(one, ['host', 'host'], identity)
      const pins = one.all('pin')
      assert.ok(pins[0].attrs['aria-label'].includes(clocks[2]))
      assert.ok(pins[1].attrs['aria-label'].includes(clocks[slot]))
      assert.equal(one('dial').attrs['aria-valuenow'], '2')
      undoTracedPair(one)
    }
    key('codex', ' ')
    assertTraceTarget(one, 'codex')
    key('codex', ' ')
    openTracedPair(one, ['codex', 'antigravity'], 'distinct')
    undoTracedPair(one)

    // Replace the settings comparison without opening either detail board.
    const position = one('position').textContent
    traceHandle(one, 'codex').fire('click', { detail: 1 })
    tracePiece(one, 'antigravity').fire('click')
    const settings = assertTraceResult(one)
    assert.equal(one('trace-finding').textContent, T.traceDistinct)
    const compareHost = end => {
      const handle = traceHandle(one, 'host')
      pointer(handle, 'pointerdown', 750, 318)
      pointer(handle, 'pointermove', 440, 525)
      assertTraceTarget(one, 'host', 1)
      pointer(handle, end, 440, 525)
    }
    compareHost('pointercancel')
    assert.equal(assertTraceResult(one), settings)
    assert.equal(one('trace-finding').textContent, T.traceDistinct)
    compareHost('pointerup')
    const host = assertTraceResult(one)
    assert.equal(one('trace-finding').textContent, T.traceContinued)
    assert.doesNotMatch(one('trace-result').textContent, /Codex|Antigravity/)
    for (const [i, sample] of one.all('trace-sample').entries()) {
      assert.ok(host.attrs['aria-label'].includes(clocks[2 - i]))
      assert.ok(clocks[2 - i].includes(bundlePart(sample, 'trace-clock').textContent))
    }
    one('pin-undo').fire('click')
    assertTraceRestored(one, 'host')
    assert.equal(one('position').textContent, position)
    assert.equal(one('dial').attrs['aria-valuenow'], '2')
    assert.deepEqual(records(), original)
  }
  // Reopening the same projection starts a separate reader.
  assertTraceUsage(mountPinTopic(topic))
  assertTraceUsage(openSnapshot(html))
})

const allProviders = ['antigravity', 'codex', 'claude']
const settingsOf = one => one.all('part').filter(n => Object.hasOwn(T.providers, n.dataset.role))
const jointLines = one => one('joint').children.map(n => n.textContent)

test('a workspace of three checked settings keeps each of them as its own piece, pin and proof in the panel and the saved copy', async t => {
  const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders }))
  const now = topic.reader.timeline.at(-1), copy = saved.frames.at(-1)
  // Saving keeps the role, the reading and the place of each setting, under local keys only.
  for (const rows of [now.parts, copy.rows.slice(1)]) {
    const byRole = role => rows.find(p => p.proof.role === role)
    assert.deepEqual(rows.map(p => p.proof.role), ['host', 'os', 'antigravity', 'codex', 'claude', 'list', 'approval', 'activation'])
    for (const role of allProviders) {
      const { proof, parentKey, label } = byRole(role)
      assert.deepEqual([proof.engine, proof.settings, proof.verified, proof.state, label],
        [T.providers[role], true, true, 'yes', T.hookSetting(T.providers[role])])
      assert.equal(parentKey, byRole('os').itemKey)
    }
    // The listing, its approval and its activation stay with the session that was read.
    for (const role of ['list', 'approval', 'activation']) assert.equal(byRole(role).proof.engine, 'Codex')
    const claude = byRole('claude')
    assert.deepEqual([claude.proof.hookList, claude.proof.observedCount, claude.proof.expectedCount], [false, undefined, undefined])
    assert.ok(rows.every(p => p.parentKey !== claude.itemKey))
  }
  assert.deepEqual(copy.rows.slice(1).map(p => [p.label, p.proof.at, p.proof.result, p.proof.note]),
    now.parts.map(p => [p.label, p.proof.at, p.proof.result, p.proof.note]))
  assert.doesNotMatch(html, /canary|sourceHash|\.claude|settings\.json|[a-f0-9]{32}/)

  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    const one = open()
    assert.equal(one('table').dataset.shape, 'layers')
    assert.ok(one('table').attrs.class.split(' ').includes('egd-reader-cutaway'))
    assert.equal(one.all('part').length, 8)
    for (const role of allProviders) {
      const piece = tracePiece(one, role)
      assert.equal(bundlePart(piece, 'piece-name').textContent, T.providers[role])
      assert.equal(bundlePart(piece, 'piece-meta').textContent, T.hookRegistered)
      assert.equal(piece.dataset.observed, 'yes')
      assert.ok(piece.attrs['aria-label'].startsWith(T.hookSetting(T.providers[role])))
    }
    tracePiece(one, 'os').fire('pointerenter')
    checkWorkspacePeers(one, 'os', 'host', 'codex', 'antigravity', 'claude', 'list')
    tracePiece(one, 'os').fire('pointerleave')
    // Every pair can be pinned, in either order, and each pin returns to its own piece.
    for (const [a, b] of [['claude', 'codex'], ['antigravity', 'claude'], ['codex', 'antigravity']]) {
      const pinned = open()
      for (const role of [a, b]) {
        tracePiece(pinned, role).fire('click')
        pinned('keep').fire('click')
      }
      assertPinIdentity(pinned, 'distinct', 'virtual')
      for (const [slot, role] of [a, b].entries()) {
        const pin = pinned('pin', n => n.dataset.readerKey === 'pin:' + slot)
        assert.ok(pin.attrs['aria-label'].includes(T.hookSetting(T.providers[role])))
        pin.fire('click')
        assert.deepEqual(pinned.all('part').filter(n => n.attrs['aria-pressed'] === 'true').map(n => n.dataset.role), [role])
      }
    }
    tracePiece(one, 'claude').fire('click')
    one('evidence').fire('click')
    const origin = one('origin').textContent
    assert.ok(origin.includes(T.hookSetting('Claude')) && origin.includes(T.declarationOnly))
    assert.ok(!origin.includes('Codex') && !origin.includes('Antigravity') && !origin.includes(T.settingLimit))
    // The same checkout had all three earlier, without the session's stages.
    one('origin-close').fire('click')
    one('dial').fire('keydown', 'Home')
    assert.deepEqual(one.all('part').map(n => n.dataset.role).sort(), ['antigravity', 'claude', 'codex', 'host', 'os'])
  }
  for (const width of [304, 430, 560, 900, 1100]) atPlaneWidth(width, () => {
    const pieces = openSnapshot(html).all('part').map(n => ({ role: n.dataset.role, ...unitSeat(n) }))
    assert.equal(pieces.length, 8)
    for (const [i, a] of pieces.entries()) for (const b of pieces.slice(i + 1)) {
      assert.ok(!crosses(a, b), [width, a.role, b.role].join(' '))
    }
  })
})

test('a Claude setting takes its role only from an inspected file, never from a document, a plan or a session row', async t => {
  const { graph } = pinProjections(await workspaceFixture(t, { providers: allProviders }))
  const rows = graph.readerEvidence.filter(row => row.provider === 'claude')
  assert.ok(rows.length && rows.every(row => row.source === 'inspection' && row.target === 'workspace-settings'))
  const mount = patch => {
    const { focusedTopic } = buildOntologyWorldLoopModel({ ...graph,
      readerEvidence: graph.readerEvidence.map(row => rows.includes(row) ? { ...row, role: 'claude', name: 'Claude', ...patch } : row) })
    return { topic: focusedTopic, roles: focusedTopic.reader.timeline.at(-1).parts.map(p => p.proof?.role) }
  }
  assert.ok(mount({}).roles.includes('claude'))
  for (const patch of [...Object.keys(T.proofSource).filter(source => source !== 'inspection').map(source => ({ source })),
    { source: undefined }, { kind: 'plan', source: 'roadmap' }, { kind: 'plan' }, { kind: 'document_claim', source: 'readme' },
    { stale: true }, { environment: 'session' }, { environment: 'simulation' }, { aspect: 'activation' }, { feature: 'computer' },
    { target: 'codex-hook-list', aspect: 'presence', environment: 'session' }, { target: 'egdesk-dev-wiki' }, { provider: 'gemini' }]) {
    const { topic, roles } = mount(patch)
    assert.ok(!roles.includes('claude'), JSON.stringify(patch))
    assert.equal(roles.filter(role => role === 'list').length, 1, JSON.stringify(patch))
    // Without a role for every piece there is no cutaway to join or trace in.
    const one = mountPinTopic(topic)
    assert.ok(!one.all('part').some(n => n.dataset.role === 'claude'), JSON.stringify(patch))
    for (const name of ['match', 'trace-handle']) assert.equal(one.all(name).length, 0, name)
  }
})

test('each of three settings can be held against either of the others, one result at a time', async t => {
  const { topic, html } = pinProjections(await workspaceFixture(t, { providers: allProviders }))
  const engine = role => T.providers[role]
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    const key = (role, value) => tracePiece(one, role).fire('keydown', value)
    const targets = () => Object.fromEntries(settingsOf(one).filter(n => n.dataset.trace).map(n => [n.dataset.role, n.dataset.trace]))
    const samples = () => one.all('trace-sample').map(n => bundlePart(n, 'trace-name').textContent)
    assert.deepEqual(one.all('trace-handle').map(n => n.dataset.source).sort(), ['antigravity', 'claude', 'codex', 'host'])
    const used = new Set()
    const checkUsed = () => {
      for (const n of one.all('trace-handle')) assert.equal(n.dataset.used, String(used.has(n.dataset.source)), n.dataset.source)
    }
    // On the plane they stand as Antigravity, Codex, Claude. Arrows follow that order.
    for (const [source, left, right] of [['codex', 'antigravity', 'claude'], ['antigravity', 'codex', 'claude'], ['claude', 'antigravity', 'codex']]) {
      checkUsed()
      assert.ok(traceHandle(one, source).attrs.title.endsWith(engine(left) + ' 또는 ' + engine(right) + '에 놓아 보세요.'))
      assert.equal(key(source, ' ').defaultPrevented, true)
      assert.deepEqual(targets(), { [source]: 'source', [left]: 'target', [right]: 'available' })
      assert.equal(traceHint(one).textContent, T.traceAt(engine(left)))
      assert.ok(one('trace-carry').textContent.startsWith(engine(source) + '\n'))
      key(source, 'ArrowLeft')
      assert.equal(targets()[left], 'target')
      key(source, 'ArrowRight')
      assert.deepEqual(targets(), { [source]: 'source', [left]: 'available', [right]: 'target' })
      assert.equal(traceHint(one).textContent, T.traceAt(engine(right)))
      key(source, 'ArrowRight')
      assert.equal(targets()[right], 'target')
      assert.equal(one('table').dataset.shifted, 'false')
      key(source, 'Escape')
      assert.deepEqual(targets(), {})
      checkUsed()
      for (const [steps, target] of [[0, left], [1, right]]) {
        key(source, ' ')
        for (let i = 0; i < steps; i++) key(source, 'ArrowRight')
        key(source, ' ')
        used.add(source)
        assert.equal(one('trace-finding').textContent, T.traceDistinct)
        assert.equal(one('trace-result').dataset.identity, 'distinct')
        assert.deepEqual(samples(), [engine(source), engine(target)])
        assert.doesNotMatch(one('trace-result').textContent, new RegExp([T.listed, T.admission, T.active].join('|')))
        checkUsed()
        one('trace-open').fire('click', { detail: 0 })
        assert.equal(one('identity').textContent, T.pinOtherSetting)
        assert.deepEqual(bundleParts(one('board'), 'sample').map(n => n.dataset.stage), [source, target])
        one('pin-undo').fire('click')
        assert.equal(one.all('board').length, 0)
        assert.equal(tracePiece(one, source).focused, true)
      }
    }
    // A pull lands on the setting under the pointer. A second pull replaces the result.
    const pull = (role, x, y, end = 'pointerup') => {
      const handle = traceHandle(one, role), rect = tracePiece(one, role).getBoundingClientRect()
      pointer(handle, 'pointerdown', rect.right - 10, rect.top + 10)
      pointer(handle, 'pointermove', 420, 40)
      assert.ok(traceHint(one).textContent.endsWith('에 놓아 보세요.'))
      assert.equal(one('trace-carry').dataset.snapped, 'false')
      pointer(handle, 'pointermove', x, y)
      assert.equal(one('trace-carry').dataset.snapped, 'true')
      pointer(handle, end, x, y)
    }
    pull('codex', 760, 180, 'pointercancel')
    assert.equal(one.all('trace-result').length, 0)
    pull('codex', 760, 180)
    assert.deepEqual(samples(), ['Codex', 'Claude'])
    pull('claude', 540, 180)
    assert.deepEqual(samples(), ['Claude', 'Antigravity'])
    // A tap on the third setting picks that one, not the first in the list.
    traceHandle(one, 'antigravity').fire('click', { detail: 1 })
    tracePiece(one, 'claude').fire('click')
    assert.deepEqual(samples(), ['Antigravity', 'Claude'])
    one('pin-undo').fire('click')
    assert.equal(one.all('trace-result').length, 0)
    assert.equal(one('table').dataset.shifted, 'false')
  }
})

test('joining three settings takes in all of them and leaves the listed stages with Codex', async t => {
  const { topic, html } = pinProjections(await workspaceFixture(t, { providers: allProviders }))
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    const seat = role => tracePiece(one, role).style
    const stages = [T.listed, T.admission, T.active].join(' · ')
    const joined = () => {
      assert.equal(one('table').dataset.joined, 'true')
      assert.equal(one('match').attrs['aria-pressed'], 'true')
      assert.deepEqual(jointLines(one), [T.tagConcept, T.allDeclared, T.allInside('macOS 14.3'),
        T.onlyHere('Codex', stages), T.unseenHere('Antigravity'), T.unseenHere('Claude')])
      assert.ok(one('position').textContent.includes('Codex, Antigravity와 Claude의 훅 설정'))
      assert.ok(one('position').textContent.includes(T.sameLayers))
      assert.equal(one.all('part').length, 8)
      // Each seat follows the previous one, and the note on the gap stands over the last two.
      const lefts = ['codex', 'antigravity', 'claude'].map(role => seat(role)['--x'])
      assert.deepEqual(lefts.map(x => x.match(/ - (\d) \* min/)[1]), ['3', '2', '1'])
      assert.equal(new Set(['codex', 'antigravity', 'claude'].map(role => seat(role)['--w'])).size, 1)
      assert.deepEqual(['codex', 'antigravity', 'claude'].map(role => seat(role).borderRadius), ['12px 0 0 12px', '0', '0 12px 12px 0'])
      const note = one('unseen')
      assert.equal(note.textContent, stages + T.noStages)
      assert.ok(note.style.left.includes(lefts[1]) && note.style.width.includes('2 * min') && note.style.top.includes('--check-top'))
      for (const role of ['host', 'os', 'list']) assert.equal(seat(role)['--x'], undefined, role)
    }
    one('match').fire('click')
    joined()
    // The outline left behind by a pull has the same seat as its piece.
    const release = drag(tracePiece(one, 'claude'), 10, 200)
    assert.equal(one('drag-origin').style['--x'], seat('claude')['--x'])
    release('pointercancel')
    joined()
    one('table').fire('keydown', 'Escape')
    assert.equal(one('table').dataset.joined, 'false')
    assert.equal(one.all('joint').length, 0)
    assert.ok(allProviders.every(role => seat(role).borderRadius == null))

    // A small step away from close neighbours only moves the piece.
    const offset = role => [seat(role)['--dx'], seat(role)['--dy']]
    tracePiece(one, 'claude').fire('keydown', 'ArrowRight')
    assert.equal(one('table').dataset.joined, 'false')
    assert.deepEqual(offset('claude'), ['1.5%', '0%'])
    for (const role of ['codex', 'antigravity', 'os', 'list']) assert.deepEqual(offset(role), ['0%', '0%'], role)
    tracePiece(one, 'claude').fire('keydown', 'ArrowUp')
    assert.deepEqual(offset('claude'), ['1.5%', '-3%'])
    one('reset').fire('click')
    // A step towards one neighbour joins the whole row, and undoing it returns every seat.
    tracePiece(one, 'claude').fire('keydown', 'ArrowLeft')
    joined()
    one('match').fire('click')
    for (const role of allProviders) assert.deepEqual(offset(role), ['0%', '0%'], role)
    drag(tracePiece(one, 'codex'), 120, 0)('pointerup')
    joined()
    tracePiece(one, 'claude').fire('click')
    assert.equal(one('table').dataset.joined, 'true')
    assert.ok(one('position').textContent.includes(T.hookSetting('Claude')))
    one('match').fire('click')
    one('dial').fire('keydown', 'Home')
    one('match').fire('click')
    assert.deepEqual(jointLines(one), [T.tagConcept, T.allDeclared, T.allInside('macOS 14.2')])
    assert.equal(one.all('unseen').length, 0)
    assert.match(seat('codex')['--x'], /^calc\(50% \+ -1\.5 \* min/)
  }
})

test('two settings that already stand close join only when one is moved towards the other', async t => {
  for (const [providers, first, second] of [[undefined, 'codex', 'antigravity'], [['claude', 'codex'], 'codex', 'claude'],
    [['claude', 'antigravity'], 'antigravity', 'claude']]) {
    const { topic, html } = pinProjections(await workspaceFixture(t, { providers }))
    const seats = [boxes[first], boxes[second]]
    // On a narrow card 12px lie between them, less than the reach of the snap.
    boxes[first] = [144, 124, 216, 120]
    boxes[second] = [372, 140, 216, 104]
    try {
      for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
        const piece = role => tracePiece(one, role), table = () => one('table').dataset
        const offset = role => [piece(role).style['--dx'], piece(role).style['--dy']]
        for (const [role, dx, dy, x, y] of [[first, -40, 0, '-5%', '0%'], [second, 40, 0, '5%', '0%'],
          [first, -8, 20, '-1%', '5%'], [second, 8, -20, '1%', '-5%']]) {
          const release = drag(piece(role), dx, dy), where = [role, dx, dy].join(' ')
          assert.equal(table().snap, 'false', where)
          release('pointerup')
          assert.deepEqual([table().joined, one('match').attrs['aria-pressed'], one.all('joint').length], ['false', 'false', 0], where)
          assert.deepEqual(offset(role), [x, y], where)
          assert.deepEqual(offset(role === first ? second : first), ['0%', '0%'], where)
          one('reset').fire('click')
        }
        // Up and down keeps the distance. So does an arrow key that leads away.
        drag(piece(first), 0, -20)('pointerup')
        assert.equal(table().joined, 'false')
        one('reset').fire('click')
        for (const [role, key, x] of [[first, 'ArrowLeft', '-1.5%'], [second, 'ArrowRight', '1.5%']]) {
          piece(role).fire('keydown', key)
          assert.deepEqual([table().joined, offset(role)[0]], ['false', x], key)
          one('reset').fire('click')
        }
        // A piece that was moved away joins on its way back, and so does each step towards the other.
        drag(piece(second), 40, 0)('pointerup')
        const back = drag(piece(second), -40, 0)
        assert.equal(table().snap, 'true')
        back('pointerup')
        assert.equal(table().joined, 'true')
        one('match').fire('click')
        assert.equal(table().joined, 'false')
        for (const [role, key] of [[first, 'ArrowRight'], [second, 'ArrowLeft']]) {
          piece(role).fire('keydown', key)
          assert.equal(table().joined, 'true', key)
          one('match').fire('click')
        }
      }
    } finally {
      [boxes[first], boxes[second]] = seats
    }
  }
})

test('Claude pairs with either other setting on the terms of a pair, and an unverified one never joins', async t => {
  for (const [providers, first, second, stages] of [
    [['claude', 'codex'], 'codex', 'claude', true], [['claude', 'antigravity'], 'antigravity', 'claude', false],
  ]) {
    const { topic, html } = pinProjections(await workspaceFixture(t, { providers }))
    for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
      assert.deepEqual(one.all('trace-handle').map(n => n.dataset.source).sort(), [first, 'host'])
      assert.ok(traceHandle(one, first).attrs.title.endsWith(' · Claude에 놓아 보세요.'))
      tracePiece(one, second).fire('keydown', ' ')
      assert.equal(one('trace-carry').hidden, true)
      tracePiece(one, first).fire('keydown', ' ')
      assert.equal(traceHint(one).textContent, T.traceSetting)
      tracePiece(one, first).fire('keydown', ' ')
      assert.equal(one('trace-finding').textContent, T.traceDistinct)
      assert.deepEqual(one.all('trace-sample').map(n => bundlePart(n, 'trace-name').textContent), [T.providers[first], 'Claude'])
      one('pin-undo').fire('click')
      one('match').fire('click')
      // The listing was read in a Codex session. It says nothing about a pair without Codex.
      assert.deepEqual(jointLines(one), [T.tagConcept, T.bothDeclared, T.bothInside('macOS 14.3'),
        ...(stages ? [T.onlyHere('Codex', [T.listed, T.admission, T.active].join(' · ')), T.unseenHere('Claude')] : [])])
      assert.ok(one('position').textContent.includes(T.pairTitle(T.providers[first], 'Claude')))
      assert.ok(one('position').textContent.includes(T.sameLayer))
      assert.equal(one.all('unseen').length, stages ? 1 : 0)
      assert.deepEqual([first, second].map(role => tracePiece(one, role).style['--x']), ['var(--left-paper)', 'var(--right-paper)'])
      assert.deepEqual([first, second].map(role => tracePiece(one, role).style.borderRadius), ['12px 0 0 12px', '0 12px 12px 0'])
    }
  }
  // A readable Claude file without the hook is an unresolved check. It keeps its piece, outside the pair.
  const { graph } = pinProjections(await workspaceFixture(t, { providers: allProviders }))
  const { focusedTopic } = buildOntologyWorldLoopModel({ ...graph,
    readerEvidence: graph.readerEvidence.map(row => row.provider === 'claude' ? { ...row, state: 'unknown' } : row) })
  const one = mountPinTopic(focusedTopic)
  assert.equal(tracePiece(one, 'claude').dataset.observed, 'unsure')
  assert.ok(!tracePiece(one, 'claude').textContent.includes(T.hookRegistered))
  assert.deepEqual(one.all('trace-handle').map(n => n.dataset.source).sort(), ['codex', 'host'])
  one('match').fire('click')
  assert.deepEqual(jointLines(one).slice(1, 3), [T.bothDeclared, T.bothInside('macOS 14.3')])
  assert.deepEqual(jointLines(one).slice(4), [T.unseenHere('Antigravity')])
  assert.ok(!one('joint').textContent.includes('Claude'))
  assert.deepEqual(['antigravity', 'claude'].map(role => tracePiece(one, role).style.borderRadius), ['0 12px 12px 0', '10px'])
})

test('a leaf dropped on any of three settings names that setting without assigning it a share', async t => {
  const mount = await liveWorkspace(t, null, allProviders)
  const one = mount({ coverage, activity })
  one('bundle-handle').fire('click')
  for (const [role, x, y] of [['codex', 250, 180], ['antigravity', 600, 180], ['claude', 760, 180]]) {
    leaf(one, 'hookEvidence').fire('click')
    bundleLayout(one)
    const node = leaf(one, 'hookEvidence'), rect = node.getBoundingClientRect()
    pointer(node, 'pointerdown', rect.left + rect.width / 2, rect.top + rect.height / 2)
    pointer(node, 'pointermove', x, y)
    pointer(node, 'pointerup', x, y)
    assertLeaves(one)
    assert.equal(bundlePart(one('bundle'), 'bundle-note').textContent,
      '공통과 Antigravity를 함께 센 횟수라 ' + T.providers[role] + ' 몫을 따로 알 수 없어요.')
    assert.doesNotMatch(tracePiece(one, role).textContent, /\d+회/)
    assert.equal(one.all('pin').length, 0)
  }
})

test('the immediately preceding host remains reachable when a 39-frame dial samples its ticks', async t => {
  const { topic } = pinProjections(await workspaceFixture(t, { earlier: '2025-03-01T00:00:00.000Z' }))
  const [oldest, previous, current] = topic.reader.timeline
  // Pad the earlier history in memory. Only the final two frames share a continuation.
  const earlier = Array.from({ length: 36 }, (_, i) => ({
    ...oldest, key: 'earlier-' + i, at: oldest.at + i + 1,
  }))
  const timeline = [oldest, ...earlier, previous, current]
  const reader = { ...topic.reader, timeline, byKey: new Map(timeline.map(f => [f.key, f])),
    columns: topic.reader.columns.map(c => ({ ...c, frames: timeline.filter(f => f.slice === c.slice) })) }
  const one = mountPinTopic({ ...topic, reader })
  const key = value => tracePiece(one, 'host').fire('keydown', value)
  const previousTicks = () => traceStops(one).filter(stop => stop.dataset.slot === '37')
  assert.equal(one('dial').attrs['aria-valuemax'], '38')
  assert.equal(one('dial').attrs['aria-valuenow'], '38')
  assert.equal(previousTicks().length, 0)
  // Pointer hit-testing uses the continuous track, even in the gap between
  // sampled ticks. Leaving it must remove the temporary stop immediately.
  const grip = traceHandle(one, 'host')
  const x = 100 + 680 * 37 / 38
  pointer(grip, 'pointerdown', 120, 90)
  pointer(grip, 'pointermove', x, 525)
  assertTraceTarget(one, 'host', 37)
  assert.equal(previousTicks().length, 1)
  pointer(grip, 'pointermove', x, 400)
  assert.equal(previousTicks().length, 0)
  pointer(grip, 'pointerup', x, 400)
  assertTraceReady(one)
  key(' ')
  assertTraceTarget(one, 'host', 37)
  assert.equal(previousTicks().length, 1)
  assert.equal(traceHint(one).textContent, T.traceAt(previous.time || previous.date))
  key('ArrowLeft')
  assertTraceTarget(one, 'host', 36)
  assert.equal(previousTicks().length, 0)
  assert.equal(traceHint(one).textContent, T.traceAt(oldest.time || oldest.date))
  key('ArrowRight')
  assertTraceTarget(one, 'host', 37)
  assert.equal(previousTicks().length, 1)
  assert.equal(traceHint(one).textContent, T.traceAt(previous.time || previous.date))
  key(' ')
  openTracedPair(one, ['host', 'host'], 'continued')
  assert.deepEqual(traceStops(one).filter(stop => stop.dataset.pinned === 'true').map(stop => stop.dataset.slot), ['37', '38'])
  const clock = previous.parts.find(p => p.proof.role === 'host').proof.clock
  assert.ok(one.all('pin')[1].attrs['aria-label'].includes(clock))
  assert.equal(one('dial').attrs['aria-valuenow'], '38')
})

test('Escape on a dragged dial drops the held host and restores ordinary arrow navigation', () => {
  const one = openSnapshot(renderWikiReaderDemo())
  traceHandle(one, 'host').fire('click', { detail: 1 })
  assertTraceTarget(one, 'host', 0)
  const dial = one('dial')
  pointer(dial, 'pointerdown', 780, 525)
  pointer(dial, 'pointermove', 100, 525)
  assert.equal(dial.dataset.tracking, 'true')
  assertTraceCarry(one, 'host')
  assert.equal(dial.fire('keydown', 'Escape').defaultPrevented, true)
  assert.equal(dial.dataset.tracking, 'false')
  assert.equal(dial.attrs['aria-valuenow'], '1')
  assertTraceReady(one)
  pointer(dial, 'pointerup', 100, 525)
  assertTraceReady(one)
  assertTraceUsage(one)
  one('dial').fire('keydown', 'ArrowLeft')
  assert.equal(one('dial').attrs['aria-valuenow'], '0')
  assert.equal(one('table').dataset.slice, 'past')
  assertTraceReady(one)
  assertTraceUsage(one)
})

function heldHostOnHistoryDial() {
  const one = openSnapshot(renderWikiReaderDemo())
  const panel = one('table'), dial = one('dial')
  // The history rail is a sibling of the panel. Use the rendered subtree for
  // contains() and send bubbling events to their listeners in this fake DOM.
  panel.contains = node => historyElements(panel).includes(node)
  assert.equal(panel.contains(dial), false)
  assert.ok(historyElements(one('history')).includes(dial))
  traceHandle(one, 'host').fire('click', { detail: 1 })
  panel.fire('focusout', { target: tracePiece(one, 'host'), relatedTarget: dial })
  assertTraceTarget(one, 'host', 0)
  return { one, panel, dial }
}

test('Escape back inside the panel cancels the dial drag before pointer release', () => {
  const { one, panel, dial } = heldHostOnHistoryDial()
  const button = one('match')
  assert.equal(button.tag, 'button')
  assert.ok(panel.contains(button))
  pointer(dial, 'pointerdown', 780, 525)
  pointer(dial, 'pointermove', 100, 525)
  assert.equal(dial.dataset.tracking, 'true')
  assert.equal(dial.attrs['aria-valuenow'], '0')
  dial.fire('focusout', { relatedTarget: button })
  assertTraceCarry(one, 'host')
  assert.equal(panel.fire('keydown', { key: 'Escape', target: button }).defaultPrevented, true)
  assertTraceCarry(one)
  assert.equal(dial.dataset.tracking, 'false')
  assert.equal(dial.attrs['aria-valuenow'], '1')
  pointer(dial, 'pointermove', 110, 525)
  pointer(dial, 'pointerup', 100, 525)
  assert.equal(one('dial').dataset.tracking, 'false')
  assert.equal(one('dial').attrs['aria-valuenow'], '1')
  assert.equal(one('table').dataset.slice, 'present')
  assertTraceReady(one)
  assertTraceUsage(one)
})

test('leaving the dial for a receipt releases the host and restores arrow navigation', () => {
  const { one, panel, dial } = heldHostOnHistoryDial()
  const receipt = one('history-receipt')
  assert.equal(panel.contains(receipt), false)
  assert.ok(historyElements(one('history')).includes(receipt))
  dial.fire('focusout', { relatedTarget: receipt })
  assertTraceReady(one)
  assertTraceUsage(one)
  assert.equal(one('dial').attrs['aria-valuenow'], '1')
  one('dial').focus()
  one('dial').fire('keydown', 'ArrowLeft')
  assert.equal(one('dial').attrs['aria-valuenow'], '0')
  assert.equal(one('table').dataset.slice, 'past')
  assertTraceReady(one)
  assertTraceUsage(one)
})

test('undo after opening a comparison restores the document scroll only in a standalone reader', async t => {
  const { topic, html } = pinProjections(await workspaceFixture(t))
  const page = document => {
    const body = document.scrollingElement = document.body
    body.scrollTop = 80
    class PageElement extends Element {
      get ownerDocument() { return document }
      get parentElement() { return this.parentNode }
      getBoundingClientRect() {
        const rect = super.getBoundingClientRect()
        return { ...rect, top: rect.top - body.scrollTop, bottom: rect.bottom - body.scrollTop }
      }
    }
    document.createElement = tag => new PageElement(tag)
    return document
  }
  const embedded = mountPinTopic(topic, page({ body: new Element('body') }))
  const saved = openSnapshot(html, { beforeMount(document, host) { host.ownerDocument = page(document) } })
  for (const one of [embedded, saved]) {
    const scroller = one.host.ownerDocument.scrollingElement
    const source = tracePiece(one, 'host')
    const originalY = source.getBoundingClientRect().top
    source.fire('keydown', ' ')
    source.fire('keydown', ' ')
    openTracedPair(one, ['host', 'host'], 'continued')
    // The detail view has moved the source up, but it is still visible.
    scroller.scrollTop = 240
    assert.notEqual(tracePiece(one, 'host').getBoundingClientRect().top, originalY)
    undoTracedPair(one)
    assert.equal(scroller.scrollTop, one === saved ? 80 : 240)
    if (one === saved) assert.equal(tracePiece(one, 'host').getBoundingClientRect().top, originalY)
  }
})

test('public and saved direct comparisons distinguish one reused reading from two readings at the same instant', t => {
  const f = fixture(t)
  const folder = path.join(f.root, '.codex')
  mkdirSync(folder)
  writeFileSync(path.join(folder, 'hooks.json'), JSON.stringify({ hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: wikiCommand(f.root, 'SessionStart') }] }],
  } }), { flag: 'wx' })
  const settings = inspectHookSettings('codex', f.root)
  assert.equal(settings.state, 'yes')
  // Only the OS advances the configuration clock. The backfill and both live
  // captures have identical host bytes and instants, but only the live pair shares a reading.
  f.save(store => {
    let continuesFrom
    // Two OS updates one millisecond apart share a display minute on the next day.
    const update = Date.parse(last) + 86_400_000 + 60_000
    const middle = new Date(update - 1).toISOString()
    for (const [timeSlice, at] of [['past', first], ['present', middle], ['present', new Date(update).toISOString()]]) {
      const device = { provider: 'apple', source: 'device', environment: 'device', kind: 'observation',
        aspect: 'presence', state: 'yes', timeSlice }
      const { snapshotId } = store.recordCapabilitySnapshot({
        subject: 'workspace-wiki-settings', concept: 'development-workspace', layer: 'virtual', timeSlice,
        continuesFrom, expectedGraphHash: store.status().graphHash,
        parts: [
          { key: 'host', observation: { ...device, feature: 'computer', target: 'mac15-4', layer: 'physical',
            version: 'unversioned', sourceHash: 'a'.repeat(64), at: first } },
          { key: 'os', parentKey: 'host', observation: { ...device, feature: 'operating-system', target: 'macos',
            layer: 'virtual', version: '14.3', sourceHash: 'b'.repeat(64), at } },
          { key: 'codex', parentKey: 'os', observation: bindHostObservation({ ...settings, timeSlice, at: first }, f.root) },
        ],
      }, { root: f.root })
      continuesFrom = snapshotId
    }
  })
  const { topic, html, saved } = pinProjections(f)
  const host = frame => (frame.parts ?? frame.rows).find(p => p.proof?.role === 'host').proof
  for (const frames of [topic.reader.timeline, saved.frames]) {
    const [past, middle, now] = frames
    assertPinRelation(past, middle, 'host', 'continues_as')
    assertPinRelation(middle, now, 'host', 'continues_as')
    assert.deepEqual(frames.map(frame => host(frame).at), [first, first, first])
    assert.ok(frames.every(frame => host(frame).observationKey))
    assert.notEqual(host(past).observationKey, host(now).observationKey)
    assert.equal(host(middle).observationKey, host(now).observationKey)
  }
  const clock = host(topic.reader.timeline[2]).clock
  assert.ok(clock)
  const [pastMinute, middleMinute, currentMinute] = topic.reader.timeline.map(frame => frame.time.slice(5, 16))
  assert.equal(middleMinute, currentMinute)
  assert.notEqual(pastMinute.slice(0, 5), currentMinute.slice(0, 5))
  assert.notEqual(clock.slice(5, 16), currentMinute)
  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    const drilled = open()
    tracePiece(drilled, 'host').fire('click')
    drilled('drill').fire('click')
    const reading = () => bundlePart(tracePiece(drilled, 'host'), 'piece-clock').textContent
    assert.equal(reading(), T.pieceCheckedAt(clock, topic.reader.timeline[2].time))
    drilled('dial').fire('keydown', 'ArrowLeft')
    assert.equal(drilled('dial').attrs['aria-valuenow'], '1')
    assert.deepEqual(drilled.all('part').map(n => n.dataset.role).sort(), ['host', 'os'])
    assert.equal(reading(), T.pieceCheckedAt(clock, topic.reader.timeline[1].time))
    for (const slot of [1, 0]) {
      const one = open()
      tracePiece(one, 'host').fire('click')
      const machine = tracePiece(one, 'host')
      assert.equal(machine.attrs['aria-pressed'], 'true')
      machine.fire('keydown', ' ')
      if (slot === 0) machine.fire('keydown', 'ArrowLeft')
      assertTraceTarget(one, 'host', slot)
      // The device reading predates the last two configurations.
      assert.equal(one('trace-carry').textContent, T.hostDefault + '\n' + clock.slice(5, 16))
      machine.fire('keydown', ' ')
      assert.ok(one('trace-open').attrs['aria-label'].includes(clock))
      assert.equal(one('trace-frames').textContent, slot === 1
        ? '구성 시각 둘 다 ' + currentMinute
        : '구성 시각 ' + pastMinute + ' · ' + currentMinute)
      for (const sample of one.all('trace-sample')) {
        assert.equal(bundlePart(sample, 'trace-clock').textContent, clock.slice(5, 16))
      }
      openTracedPair(one, ['host', 'host'], 'continued', slot === 1 ? { reusedClock: clock } : { coincident: true })
    }
  }
})

test('practice handles accept a tap or drag and cancel without moving the pieces or the dial', () => {
  const html = renderWikiReaderDemo()
  const [past, present] = topics(html).find(topic => topic.label === T.workspaceHooks).frames
  const clock = role => present.rows.find(row => row.proof?.role === role).proof.clock.slice(5, 16)
  const one = openSnapshot(html)
  assertTraceReady(one)
  assertTraceUsage(one)
  assert.notEqual(T.traceTimeDrop, T.traceSettingDrop)
  assert.deepEqual([T.traceEarlier, T.traceBeside], ['다른 때와', '옆 설정과'])
  const lift = role => {
    const handle = traceHandle(one, role)
    const rect = tracePiece(one, role).getBoundingClientRect()
    pointer(handle, 'pointerdown', rect.right - 10, rect.top + 10)
    assert.equal(handle.captured, 7)
    return handle
  }
  // The track runs from (100, 525) to (780, 525). Its current end is not a peer.
  const host = lift('host')
  pointer(host, 'pointermove', 780, 525)
  assert.deepEqual(traceStops(one).map(n => n.dataset.trace || ''), ['available', ''])
  assert.equal(traceHint(one).hidden, false)
  assert.equal(traceHint(one).textContent, T.traceTimeDrop)
  const carriedHost = assertTraceCarry(one, 'host', false)
  assert.equal(carriedHost.textContent, T.machineType + '\n' + clock('host'))
  pointer(host, 'pointermove', 100, 525)
  assertTraceTarget(one, 'host', 0)
  assert.equal(traceHint(one).textContent, T.traceAt(past.time))
  assert.equal(one('trace-carry').textContent, T.machineType + '\n' + clock('host'))
  assertTraceUsage(one)
  pointer(host, 'pointercancel', 100, 525)
  assertCarryCleared(carriedHost)
  assertTraceReady(one)
  assertTraceUsage(one)

  // Escape ends the grab even while the pointer is still captured over a valid stop.
  const escaped = lift('host')
  pointer(escaped, 'pointermove', 100, 525)
  assertTraceTarget(one, 'host', 0)
  const escape = one('table').fire('keydown', { key: 'Escape', target: tracePiece(one, 'host') })
  assert.equal(escape.defaultPrevented, true)
  assertTraceReady(one)
  pointer(escaped, 'pointermove', 110, 525)
  assertTraceReady(one)
  pointer(escaped, 'pointerup', 110, 525)
  assertTraceReady(one)
  assertTraceUsage(one)

  const missed = lift('host')
  pointer(missed, 'pointermove', 100, 525)
  assertTraceCarry(one, 'host')
  pointer(missed, 'pointerup', 440, 525)
  assertTraceReady(one)
  assertTraceUsage(one)
  const device = lift('host')
  pointer(device, 'pointermove', 100, 525)
  const placed = assertTraceCarry(one, 'host')
  pointer(device, 'pointerup', 100, 525)
  assertCarryCleared(placed)
  assertTraceUsage(one, 'host')
  assert.equal(one('trace-frames').textContent,
    '구성 시각 ' + past.time.slice(5, 16) + ' · ' + present.time.slice(11, 16))
  openTracedPair(one, ['host', 'host'], 'continued')
  assert.equal(one('dial').attrs['aria-valuenow'], '1')
  undoTracedPair(one)
  assertTraceUsage(one, 'host')

  // Leaving a valid target restores the hint. Releasing there does not count as use.
  const away = lift('codex')
  pointer(away, 'pointermove', 540, 180)
  assertTraceTarget(one, 'codex')
  pointer(away, 'pointermove', 400, 180)
  assert.equal(traceHint(one).hidden, false)
  assert.equal(traceHint(one).textContent, T.traceSettingDrop)
  assertTraceCarry(one, 'codex', false)
  pointer(away, 'pointerup', 400, 180)
  assertTraceReady(one)
  assertTraceUsage(one, 'host')
  const setting = lift('codex')
  pointer(setting, 'pointermove', 400, 180)
  assert.equal(tracePiece(one, 'antigravity').dataset.trace, 'available')
  assert.equal(traceHint(one).textContent, T.traceSettingDrop)
  const carriedSetting = assertTraceCarry(one, 'codex', false)
  assert.equal(carriedSetting.textContent, T.providers.codex + '\n' + clock('codex'))
  pointer(setting, 'pointermove', 540, 180)
  assertTraceTarget(one, 'codex')
  assert.equal(one('trace-carry').textContent, T.providers.codex + '\n' + clock('codex'))
  assertTraceUsage(one, 'host')
  pointer(setting, 'pointerup', 540, 180)
  assertCarryCleared(carriedSetting)
  assertTraceUsage(one, 'host', 'codex')
  openTracedPair(one, ['codex', 'antigravity'], 'distinct')
  undoTracedPair(one)
  assertTraceUsage(one, 'host', 'codex')

  traceHandle(one, 'host').fire('click', { detail: 1 })
  assertTraceTarget(one, 'host', 0)
  one('dial').fire('click', { detail: 1, clientX: 100 })
  openTracedPair(one, ['host', 'host'], 'continued')
  undoTracedPair(one)
  traceHandle(one, 'codex').fire('click', { detail: 1 })
  assertTraceTarget(one, 'codex')
  tracePiece(one, 'antigravity').fire('click')
  openTracedPair(one, ['codex', 'antigravity'], 'distinct')
  one('practice-reset').fire('click')
  assertTraceReady(one)
})

test('pulling a comparison off the result needs both travel and clearance, and cancellation keeps the pair', () => {
  const one = openSnapshot(renderWikiReaderDemo())
  const source = tracePiece(one, 'host')
  source.fire('keydown', ' ')
  source.fire('keydown', ' ')
  const open = assertTraceResult(one), result = one('trace-result')
  result.getBoundingClientRect = () => ({ left: 100, top: 200, right: 360, bottom: 320, width: 260, height: 120 })
  open.getBoundingClientRect = () => ({ left: 110, top: 230, right: 300, bottom: 300, width: 190, height: 70 })
  const pull = (from, to, end = 'pointerup') => {
    pointer(open, 'pointerdown', from, 260)
    pointer(open, 'pointermove', to, 260)
    pointer(open, end, to, 260)
  }
  pull(150, 70, 'pointercancel')
  assert.equal(assertTraceResult(one), open)
  pull(130, 87) // 43 px of travel, 13 px outside
  assert.equal(assertTraceResult(one), open)
  pull(150, 89) // 61 px of travel, only 11 px outside the result
  assert.equal(assertTraceResult(one), open)
  pull(130, 86) // 44 px of travel, 14 px outside
  assertTraceRestored(one, 'host')
  assertTraceUsage(one, 'host')
})

test('practice keeps body selection and movement separate from handles and hides conflicting actions', () => {
  const one = openSnapshot(renderWikiReaderDemo())
  const part = role => tracePiece(one, role)
  const noHandles = () => {
    assert.equal(one.all('trace-handle').length, 0)
    assert.equal(one.all('trace-cue').length, 0)
    if (one.all('trace-carry').length) assertTraceCarry(one)
  }
  part('host').fire('click')
  assert.equal(part('host').attrs['aria-pressed'], 'true')
  assertTraceReady(one)
  one('keep').fire('click')
  assert.equal(one.all('pin').length, 1)
  noHandles()
  one('pin-undo').fire('click')
  assertTraceReady(one)
  part('host').fire('keydown', 'ArrowRight')
  assert.equal(part('host').style['--dx'], '1.5%')
  one('reset').fire('click')
  drag(part('codex'), -40, 0)('pointerup')
  assert.equal(part('codex').style['--dx'], '-5%')
  assert.equal(part('antigravity').style['--dx'], '0%')
  assert.equal(one.all('pin').length, 0)
  one('reset').fire('click')
  one('match').fire('click')
  assert.equal(one('table').dataset.joined, 'true')
  noHandles()
  one('match').fire('click')
  assertTraceReady(one)
  layerChecks(one)
  noHandles()
  one('folder').fire('click')
  assert.equal(one.all('slip').length, 4)
  noHandles()
  one('practice-reset').fire('click')
  one('history-receipt').fire('click')
  one('history-open').fire('click')
  assert.equal(one('table').dataset.presentation, 'turn')
  noHandles()
})

test('public and saved pins show both OS versions when only the observation time matches', t => {
  // The later host reading advances the composition clock independently of the OS checks.
  const { topic, html, saved } = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first, version: '14.2' },
    { timeSlice: 'present', hostAt: last, osAt: first, version: '14.3' },
  ])
  for (const frames of [topic.reader.timeline, saved.frames]) {
    assert.deepEqual(frames.map(f => f.at), [Date.parse(first), Date.parse(last)])
    const systems = frames.map(f => (f.parts ?? f.rows).find(p => p.proof?.role === 'os').proof)
    assert.deepEqual(systems.map(p => [p.at, p.version, p.verified]), [[first, '14.2', true], [first, '14.3', true]])
    assert.ok(systems.every(p => p.observationKey))
    assert.notEqual(systems[0].observationKey, systems[1].observationKey)
  }
  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    for (const [move, left, right] of [['Home', '14.3', '14.2'], ['End', '14.2', '14.3']]) {
      const one = open()
      if (move === 'End') one('dial').fire('keydown', 'Home')
      one('part', n => n.dataset.layer === 'virtual').fire('click')
      one('keep').fire('click')
      one('dial').fire('keydown', move)
      assert.equal(one('table').dataset.slice, move === 'Home' ? 'past' : 'present')
      one('keep').fire('click')
      const board = one('board')
      assert.deepEqual(one.all('pin').map(pin => bundlePart(pin, 'pin-name').textContent), [T.os(left), T.os(right)])
      assert.equal(bundlePart(board, 'board-label').textContent, '같은 관측 시각 · 두 구성')
      assert.equal(bundlePart(one('delta'), 'delta-value').textContent, left + ' ↔ ' + right)
      for (const text of [T.compareReused, T.reusedObservation, T.coincidentObservation]) {
        assert.ok(!board.textContent.includes(text), text)
      }
      assertPinIdentity(one, 'uncertain', 'virtual')
    }
  }
})

test('public and saved pins compare verified Codex plugin declarations without a presentation role', t => {
  // The source hash and inspection instant match in all three frames. Only
  // the two later compositions refer to the same plugin inspection.
  const { graph, topic, html, saved } = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first, pluginAt: first },
    { timeSlice: 'present', osAt: new Date(Date.parse(last) - 1).toISOString(), pluginAt: first },
    { timeSlice: 'present', osAt: last, pluginAt: first },
  ])
  const declarations = graph.occurrences.filter(o => o.role === 'codex')
  assert.equal(declarations.length, 3)
  const source = status => declarations.find(o => o.status === status).evidenceId
  assert.equal(source('observed'), source('superseded'))
  assert.notEqual(source('observed'), source('historical'))
  for (const row of declarations) {
    assert.match(row.evidenceId, /^capability-evidence\.[a-f0-9]{32}$/)
    assert.ok(!html.includes(row.evidenceId))
  }
  for (const frames of [topic.reader.timeline, saved.frames]) {
    assert.deepEqual(frames.map(f => f.at), [Date.parse(first), Date.parse(last) - 1, Date.parse(last)])
    const proofs = frames.map(f => (f.parts ?? f.rows).find(p => p.proof?.engine === 'Codex').proof)
    assert.equal(proofs.length, 3)
    for (const p of proofs) {
      assert.deepEqual([p.role, p.declaration, p.settings, p.verified, p.at], ['', true, false, true, first])
      assert.ok(typeof p.observationKey === 'string' && p.observationKey.length > 0)
      if (frames === topic.reader.timeline) assert.ok(!html.includes(JSON.stringify(p.observationKey)))
    }
    assert.notEqual(proofs[0].observationKey, proofs[1].observationKey)
    assert.equal(proofs[1].observationKey, proofs[2].observationKey)
    assert.doesNotMatch(JSON.stringify(proofs), /capability-evidence\.|evidenceId|sourceHash|[a-f0-9]{32}/)
  }
  const clock = topic.reader.timeline[0].parts.find(p => p.proof?.declaration).proof.clock
  for (const open of [() => mountPinTopic(topic), () => openSnapshot(html)]) {
    for (const [move, heading, reason] of [
      ['ArrowLeft', T.compareReused, T.reusedObservation],
      ['Home', T.compareCoincident, T.coincidentObservation],
    ]) {
      const one = open()
      const plugin = () => one('part', n => n.textContent.includes('Codex'))
      plugin().fire('click')
      one('keep').fire('click')
      one('dial').fire('keydown', move)
      assert.equal(plugin().attrs['aria-pressed'], 'true')
      one('keep').fire('click')
      const board = one('board')
      assert.equal(one.all('pin').length, 2)
      assert.equal(bundlePart(board, 'board-label').textContent, heading)
      assert.equal(bundlePart(one('delta'), 'delta-value').textContent, reason)
      assert.ok(!board.textContent.includes(T.compareTimes))
      assertNoPinIdentity(one)
      for (const pin of one.all('pin')) {
        assert.ok(bundlePart(pin, 'pin-when').textContent.includes(clock))
        assert.equal(bundlePart(pin, 'pin-name').textContent, T.hookTitle('Codex'))
        assert.equal(bundlePart(pin, 'pin-result').textContent, T.declared)
      }
      one('evidence').fire('click')
      assert.equal(one('origin').hidden, false)
      assert.ok(one('origin').textContent.includes(T.declarationOnly))
      assert.doesNotMatch(board.textContent + one('origin').textContent, /capability-evidence\.|[a-f0-9]{32}/)
    }
  }
})

// Private conversation snapshot. Drive the saved HTML itself, without a
// host session, transcript, bridge or live wiki activity index.
const conversationKinds = ['system', 'question', 'decision', 'delivery', 'citation', 'request', 'output']
const conversationTime = ms => new Date(Date.parse(first) + ms).toISOString()

function conversationTrace() {
  // The standalone host receipt predates both the first stored preparation
  // and this fixture's first workspace snapshot.
  return { status: 'available', hostAvailable: true, trimmed: false, entries: [
    { status: 'matched', at: conversationTime(3000), preparedAt: conversationTime(3010),
      route: 'model', pick_s1: 'answered', pick_s2: 'answered', classify_turn: 'invalidReply',
      selected: 5, included: 2, submittedAt: conversationTime(3020), receivedAt: conversationTime(3030),
      citedAt: conversationTime(3040), requestedAt: conversationTime(3050), requestKind: 'read', returnedAt: conversationTime(3060) },
    { status: 'prepared', at: conversationTime(1000), preparedAt: conversationTime(1010),
      route: 'local', pick_s1: 'none', pick_s2: 'none', classify_turn: 'none', selected: 3, included: 1 },
    { status: 'host', submittedAt: conversationTime(-2000), receivedAt: conversationTime(-1990),
      visiblePages: 4, requestedAt: conversationTime(-1980), requestKind: 'other' },
  ] }
}

function openConversation(f, trace = conversationTrace()) {
  const html = renderWikiConversationSnapshot({ ...f, trace })
  const one = openSnapshot(html, { conversation: true })
  const control = name => one('conversation-' + name)
  const stops = () => one.all('conversation-stop')
  const stop = i => one('conversation-stop', n => n.dataset.position === String(i))
  const click = name => control(name).fire('click', { detail: 0 })
  const select = i => stop(i).fire('click', { detail: 0 })
  const active = () => {
    const selected = stops().filter(n => n.attrs['aria-pressed'] === 'true')
    assert.equal(selected.length, 1)
    return Number(selected[0].dataset.position)
  }
  const key = value => stop(active()).fire('keydown', value)
  return { html, one, control, stops, stop, click, select, key, active }
}

function assertConversationPrivate(html, f) {
  for (const marker of [f.dir, f.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE, 'canary', 'ontology.sqlite',
    'capability-evidence.', '연습용 예시', 'mountPractice', 'ontology-reader-practice']) {
    assert.ok(!html.includes(marker), 'private content must stay outside the standalone document')
  }
  assert.ok(!/[a-f0-9]{32}|<script[^>]+\bsrc=|<link\b|@import\b|\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/i.test(html))
  assert.ok(html.includes("default-src 'none'") && html.includes("form-action 'none'"))
}

test('only the conversation export opens on the private rail and the public and practice pages ignore trace input', async t => {
  const f = await workspaceFixture(t)
  const ordinary = renderWikiReaderSnapshot(f)
  const practice = renderWikiReaderDemo()
  const trace = conversationTrace()
  const bytes = readFileSync(f.dbPath)
  const { html, control } = openConversation(f, trace)
  assertConversationPrivate(html, f)
  assert.ok(html.includes('개인용 사본'))
  assert.equal(control('tab').textContent.trim(), '이 대화')
  assert.equal(control('wiki').textContent.trim(), '개발 위키')
  assert.equal(control('tab').attrs['aria-pressed'], 'true')
  assert.equal(control('wiki').attrs['aria-pressed'], 'false')
  assert.deepEqual(topics(html), topics(ordinary))
  assert.deepEqual(readFileSync(f.dbPath), bytes)
  assert.ok(renderWikiReaderSnapshot({ ...f, trace }) === ordinary)
  assert.ok(renderWikiReaderDemo({ ...f, trace }) === practice)
  for (const other of [ordinary, practice]) {
    assert.ok(!other.includes('mountConversationTrace') && !other.includes('개인용 사본'))
    assert.ok(!other.includes(trace.entries[0].receivedAt))
    const reader = openSnapshot(other)
    assert.equal(reader.all('conversation-rail').length, 0)
    assert.equal(reader.all('conversation-tab').length, 0)
  }
  assert.throws(() => renderWikiConversationSnapshot({ ...f, trace, dataDir: f.dir }))
})

test('the private export excludes unexpected fields, identifiers and unsafe values even in inline script data', async t => {
  const f = await workspaceFixture(t)
  const trace = conversationTrace()
  const extras = { serial: 987645321, path: f.dbPath, sessionId: 'session-canary', turnId: 'turn-canary',
    call_id: 'call-canary', promptHash: 'c'.repeat(64), textHash: 'd'.repeat(64), turnHash: 'e'.repeat(64),
    title: 'title-canary', prompt: 'prompt-canary', text: 'body-canary</script><script>leak()</script>' }
  const tainted = { ...trace, ...extras, entries: trace.entries.map(row => ({ ...row, ...extras })) }
  assert.ok(renderWikiConversationSnapshot({ ...f, trace: tainted }) === renderWikiConversationSnapshot({ ...f, trace }))
  for (const input of [
    { ...trace, entries: [{ ...trace.entries[0], requestKind: 'tool-canary' }, trace.entries[2]] },
    { ...trace, entries: [{ ...trace.entries[1], route: 'route-canary' }, trace.entries[2]] },
    { ...trace, entries: [{ ...trace.entries[0], receivedAt: 'time-canary' }, trace.entries[2]] },
    { ...trace, entries: [{ status: 'unknown-canary', ...extras }, trace.entries[2]] },
  ]) {
    const html = renderWikiConversationSnapshot({ ...f, trace: input })
    assertConversationPrivate(html, f)
    assert.ok(!html.includes(String(extras.serial)))
    assert.equal(html.match(/<script>/g)?.length, 1)
  }
  assert.throws(() => renderWikiConversationSnapshot({ ...f, trace: { status: 'unavailable', entries: [] } }))
  assert.throws(() => renderWikiConversationSnapshot({ ...f, trace: { ...trace, entries: Array(33).fill(trace.entries[0]) } }))
})

function assertConversationStops(view, known, selected, label = '질문', afterDelivery = 'citation') {
  const { control, stops, active } = view
  const nodes = stops()
  assert.equal(nodes.length, 7)
  const rail = historyElements(control('rail'))
  const afterLabel = { citation: '인용', reply: '첫 답변', boundary: '다음 입력' }[afterDelivery]
  for (const [i, node] of nodes.entries()) {
    assert.ok(rail.includes(node))
    assert.equal(node.tag, 'button')
    assert.equal(node.dataset.position, String(i))
    const kind = i === 4 ? afterDelivery : conversationKinds[i]
    assert.equal(node.dataset.kind, kind)
    assert.equal(node.dataset.known, String(known.includes(i)), kind)
    assert.equal(node.attrs['aria-pressed'], String(selected === i))
    assert.equal(node.attrs.tabindex, selected === i ? '0' : '-1')
    assert.ok(node.attrs['aria-label'].startsWith(['구성', label, '판정', '전달', afterLabel, '요청', '출력'][i] + ','))
  }
  assert.equal(active(), selected)
  for (const name of ['when', 'detail', 'summary', 'index']) assert.match(control(name).textContent, /\S/, name)
}

function sequenceEntry(ms, following) {
  const row = conversationTrace().entries[0]
  for (const field of ['citedAt', 'requestedAt', 'requestKind', 'returnedAt']) delete row[field]
  return { ...row, at: conversationTime(ms), preparedAt: conversationTime(ms + 10),
    submittedAt: conversationTime(ms + 20), receivedAt: conversationTime(ms + 30),
    ...(following ? { following } : {}) }
}

function sequenceEvents(ms) {
  return { replyAt: conversationTime(ms + 40), requestedAt: conversationTime(ms + 50),
    requestKind: 'read', returnedAt: conversationTime(ms + 60) }
}

test('private sequence shows the first reply, request and output in order without claiming citation or compliance', async t => {
  const f = await workspaceFixture(t)
  // Both ends of the reply interval are inclusive, even at millisecond precision.
  const entries = [40, 30, 50].map((offset, i) => {
    const ms = 3000 - i * 1000
    return sequenceEntry(ms, { ...sequenceEvents(ms), replyAt: conversationTime(ms + offset) })
  })
  const view = openConversation(f, { ...conversationTrace(), entries })
  assertConversationPrivate(view.html, f)
  const { control, stop, select, key } = view
  for (const [i, time] of ['14:06:10.163', '14:06:09.153', '14:06:08.173'].entries()) {
    if (i) view.click('next')
    assertConversationStops(view, [0, 1, 2, 3, 4, 5, 6], 6, '질문', 'reply')
    assert.match(control('summary').textContent, /순서/)
    assert.ok(stop(4).attrs['aria-label'].includes(time))
    assert.match(control('evidence').textContent, /(?:이행|준수).*(?:알 수 없|확인되지 않|몰라요)/)
    assert.doesNotMatch(control('evidence').textContent, /인용 ·|같은 질문에서/)
    select(4)
    assert.match(control('when').textContent, /^첫 답변/)
    assert.match(control('detail').textContent, /인용.*(?:확인되지 않|알 수 없|몰라요)/)
    key('ArrowRight')
    assert.equal(view.active(), 5)
    assert.match(control('detail').textContent, /읽기.*요청/)
    key('ArrowRight')
    assert.equal(view.active(), 6)
    assert.match(control('detail').textContent, /같은 호출.*출력/)
  }
})

test('private sequence keeps missing steps empty and never treats a first reply as a boundary', async t => {
  const trace = conversationTrace()
  const entries = [trace.entries[0], sequenceEntry(2000, { replyAt: conversationTime(2040) }),
    sequenceEntry(1000, { requestedAt: conversationTime(1050), requestKind: 'read' })]
  const view = openConversation(await workspaceFixture(t), { ...trace, entries })
  assertConversationStops(view, [0, 1, 2, 3, 4, 5, 6], 6)
  view.click('next')
  assertConversationStops(view, [0, 1, 2, 3, 4], 4, '질문', 'reply')
  view.select(4)
  view.key('ArrowRight')
  assert.equal(view.control('index').textContent, '2 / 3')
  assert.equal(view.active(), 5)
  view.click('next')
  assertConversationStops(view, [0, 1, 2, 3, 5], 5, '질문', 'reply')
  assert.doesNotMatch(view.control('evidence').textContent, /첫 답변 ·|출력 ·/)
})

test('private sequence crosses the next input boundary once to the newer question by key or click', async t => {
  const f = await workspaceFixture(t)
  const next = sequenceEntry(5000, sequenceEvents(5000))
  const source = sequenceEntry(3000, { nextSubmittedAt: next.submittedAt })
  // Neither input order nor the latest question identifies the destination.
  const entries = [source, sequenceEntry(1000), sequenceEntry(7000), next]
  const view = openConversation(f, { ...conversationTrace(), entries })
  const { control, stop, key, click, select } = view
  assert.equal(control('index').textContent, '1 / 4')
  click('next')
  for (const via of ['key', 'click']) {
    click('next')
    assert.equal(control('index').textContent, '3 / 4')
    assertConversationStops(view, [0, 1, 2, 3, 4], 4, '질문', 'boundary')
    assert.match(stop(4).attrs['aria-label'], /^다음 입력, 2025\.03\.04 14:06:12\.143,/)
    assert.doesNotMatch(control('evidence').textContent, /첫 답변 ·|요청 ·|출력 ·/)
    delete stop(1).focused
    if (via === 'key') {
      assert.equal(key('ArrowRight').defaultPrevented, true)
    } else {
      select(3)
      select(4)
      assert.equal(control('index').textContent, '3 / 4')
      assert.equal(view.active(), 4)
      stop(4).fire('click', { detail: 1 })
    }
    assert.equal(control('index').textContent, '2 / 4')
    assertConversationStops(view, [0, 1, 2, 3, 4, 5, 6], 1, '질문', 'reply')
    assert.equal(stop(1).focused, true)
    assert.match(control('when').textContent, /^질문/)
    assert.match(control('evidence').textContent, /호스트 제출 기록 · 2025\.03\.04 14:06:12\.143/)
  }
})

// A rejected sequence must not change even the private data embedded in the script.
function assertIgnoredSequences(f, entries, reason) {
  const render = rows => renderWikiConversationSnapshot({ ...f, trace: { ...conversationTrace(), entries: rows } })
  const html = render(entries)
  assertConversationPrivate(html, f)
  assert.ok(html === render(entries.map(({ following, ...row }) => row)), reason)
}

test('private sequence discards malformed or reversed events and preserves ordinary evidence', async t => {
  const f = await workspaceFixture(t)
  const corrupt = [
    ms => ({ ...sequenceEvents(ms), replyAt: conversationTime(ms + 29) }),
    ms => ({ ...sequenceEvents(ms), requestedAt: conversationTime(ms + 29) }),
    ms => ({ ...sequenceEvents(ms), returnedAt: conversationTime(ms + 49) }),
    ms => ({ ...sequenceEvents(ms), replyAt: conversationTime(ms + 61) }),
    ms => ({ ...sequenceEvents(ms), requestedAt: conversationTime(ms + 50).replace('Z', '+00:00') }),
    ms => ({ ...sequenceEvents(ms), requestKind: 'tool-canary' }),
    ms => ({ ...sequenceEvents(ms), returnedAt: 'time-canary' }),
    ms => ({ requestedAt: conversationTime(ms + 50) }),
    ms => ({ replyAt: conversationTime(ms + 40), returnedAt: conversationTime(ms + 60) }),
    ms => [sequenceEvents(ms)],
  ]
  assertIgnoredSequences(f, corrupt.map((make, i) => {
    const ms = (i + 1) * 1000
    return sequenceEntry(ms, make(ms))
  }), 'a damaged sequence must not leave behind a valid-looking fragment')

  const [, prepared] = conversationTrace().entries
  assertIgnoredSequences(f, [
    { ...prepared, following: sequenceEvents(1000) },
    { ...prepared, at: conversationTime(2000), preparedAt: conversationTime(2010),
      origin: 't3Completion', following: sequenceEvents(2000) },
    { status: 'host', visiblePages: 2, submittedAt: conversationTime(3020), receivedAt: conversationTime(3030),
      following: sequenceEvents(3000) },
    { ...sequenceEntry(4000, sequenceEvents(4000)), citedAt: conversationTime(4045) },
    { ...sequenceEntry(5000, sequenceEvents(5000)), requestedAt: conversationTime(5055), requestKind: 'edit' },
    { ...sequenceEntry(6000, sequenceEvents(6000)), returnedAt: conversationTime(6060) },
    { ...sequenceEntry(7000, sequenceEvents(7000)), requestKind: 'read' },
  ], 'only a matched entry without legacy evidence can opt in')
})

test('private sequence rejects ambiguous boundaries, skipped questions and events across the next submission', async t => {
  const f = await workspaceFixture(t)
  const boundary = (ms, target) => sequenceEntry(ms, { nextSubmittedAt: conversationTime(target + 20) })
  assertIgnoredSequences(f, [
    boundary(1000, 2000), sequenceEntry(2000), sequenceEntry(2000),
    boundary(3000, 4000), sequenceEntry(3000), sequenceEntry(4000),
    boundary(5000, 7000), sequenceEntry(6000), sequenceEntry(7000),
    boundary(8000, 9000), { status: 'host', visiblePages: 1, submittedAt: conversationTime(9020), receivedAt: conversationTime(9030) },
    boundary(10000, 10005), sequenceEntry(10005), // Submitted before delivery.
    sequenceEntry(11000, { ...sequenceEvents(11000), nextSubmittedAt: conversationTime(12020) }), sequenceEntry(12000),
    sequenceEntry(13000, sequenceEvents(13000)), sequenceEntry(13035), // Output came after the next submission.
    sequenceEntry(14000, { nextSubmittedAt: conversationTime(15000) }), sequenceEntry(15000), // Hook time, not submission.
    boundary(16000, 17000), // No destination in the exported interval.
  ], 'both sides must be unique, adjacent matched entries with strictly ordered clocks')
})

test('private sequence keeps raw text, identifiers and arbitrary nested fields out of the saved HTML', async t => {
  const f = await workspaceFixture(t)
  const trace = { ...conversationTrace(), entries: [
    sequenceEntry(3000, sequenceEvents(3000)), sequenceEntry(1000, { nextSubmittedAt: conversationTime(3020) }),
  ] }
  const extras = { reply: 'reply-canary</script>', prompt: 'prompt-canary', output: 'output-canary',
    sessionId: 'session-canary', turnId: 'turn-canary', call_id: 'call-canary', path: f.dbPath,
    arbitrary: { serial: 987645321, digest: 'c'.repeat(64) } }
  const entries = trace.entries.map(row => ({ ...row, ...extras, following: { ...row.following, ...extras } }))
  const html = renderWikiConversationSnapshot({ ...f, trace: { ...trace, entries } })
  assertConversationPrivate(html, f)
  assert.ok(html === renderWikiConversationSnapshot({ ...f, trace }))
  assert.ok(renderWikiReaderSnapshot({ ...f, trace }) === renderWikiReaderSnapshot(f))
  assert.ok(renderWikiReaderDemo({ trace }) === renderWikiReaderDemo())
})

test('the private rail starts on the last human entry and keeps a prior automated selection reachable in time order', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const source = { ...trace.entries[1], origin: 't3Completion', at: conversationTime(4200), preparedAt: conversationTime(4320),
    selected: 0, included: 0, route:'model', pick_s1:'answered', pick_s2:'answered', classify_turn:'answered',
    prompt: 'private-canary', receivedAt: conversationTime(4325), requestedAt: conversationTime(4330), requestKind: 'edit' }
  const view = openConversation(f, { ...trace, entries: [...trace.entries, source] })
  const { click, control, key } = view
  assertConversationPrivate(view.html,f)
  assert.equal(control('index').textContent, '2 / 4')
  assert.match(control('previous').textContent, /알림/)
  assert.match(control('previous').attrs['aria-label'], /작업 완료 알림/)
  click('previous')
  assert.equal(control('index').textContent, '1 / 4')
  assert.equal(control('question').textContent, 'T3 작업 완료 알림')
  assertConversationStops(view, [0,1,2], 2, '알림')
  assert.match(control('summary').textContent, /자동 알림.*질문으로 처리/)
  assert.match(control('detail').textContent, /Gemini.*없어요/)
  assert.doesNotMatch(control('evidence').textContent, /같은 질문에서|호스트 제출/)
  assert.match(control('evidence').textContent, /최종 선별 응답 확인/)
  key('ArrowDown')
  assert.equal(control('index').textContent, '2 / 4')
  assertConversationStops(view, [0,1,2,3,4,5,6], 6)
  click('next')
  assert.doesNotMatch(control('previous').textContent, /알림/)
  assertConversationStops(view, [0,1,2], 2, '입력')
  const only = openConversation(f, { ...trace, entries:[source] })
  assert.equal(only.control('chooser').hidden,true)
  assertConversationStops(only, [0,1,2], 2, '알림')
})

test('the private rail separates a matched turn, preparation alone and host evidence alone', async t => {
  const view = openConversation(await workspaceFixture(t))
  const { click, control, key } = view
  const position = () => control('index').textContent
  const matching = position()
  assertConversationStops(view, [0, 1, 2, 3, 4, 5, 6], 6)
  assert.equal(control('previous').disabled, true)
  assert.match(control('summary').textContent, /판정과 전달이 같은 질문/)
  assert.match(control('evidence').textContent, /응답 분류 응답 형식 불일치/)
  assert.match(control('evidence').textContent, /호스트 제출 기록 · 2025\.03\.04 14:06:10\.143/)
  const detail = () => control('detail').textContent
  assert.match(detail(), /성공.*알 수 없/)
  view.select(2)
  assert.match(detail(), /Gemini.*5쪽.*2쪽/)
  view.select(4)
  assert.match(detail(), /제목/)
  view.select(5)
  assert.match(detail(), /읽기.*실행 여부.*알 수 없/)
  click('next')
  const preparation = position()
  assert.notEqual(preparation, matching)
  assertConversationStops(view, [0, 1, 2], 2, '입력')
  assert.match(control('summary').textContent, /들어왔는지는 확인되지 않/)
  assert.match(detail(), /로컬.*3쪽.*1쪽/)
  view.select(3)
  assert.match(detail(), /도착.*확인되지 않/)
  key('ArrowDown')
  assert.notEqual(position(), matching)
  assert.notEqual(position(), preparation)
  assertConversationStops(view, [1, 3, 5], 5)
  assert.equal(control('next').disabled, true)
  assert.match(control('summary').textContent, /판정 기록과는 연결되지 않/)
  assert.doesNotMatch(control('evidence').textContent, /후보 선택|응답 분류|호스트 제출 기록/)
  view.select(2)
  assert.match(detail(), /골랐는지 확인되지 않/)
  view.select(3)
  assert.match(detail(), /4쪽/)
  view.select(0)
  assert.equal(control('inspect').hidden, true)
  key('ArrowUp')
  assert.equal(position(), preparation)
  click('previous')
  assert.equal(position(), matching)
})

test('훅 출처', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const [matched, prepared, host] = trace.entries
  const entries = [
    { ...matched, hookReceipt: true }, sequenceEntry(2500), { ...sequenceEntry(2000), hookReceipt: 'true' },
    { ...prepared, hookReceipt: true }, { ...host, hookReceipt: true },
  ]
  const provenance = { type: 'harness', hook: true, id: 'provenance-canary' }
  const raw = {
    sessionId: 'session-canary', metadata: { client_authored: false, source: 'metadata-canary' }, provenance,
    payload: {
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-canary', content_item_metadata: [{ provenance }] },
      content: [{ type: 'input_image', detail: 'original', image_url: 'data:image/png;base64,Y2FuYXJ5' }],
    },
  }
  const view = openConversation(f, { ...trace, ...raw, entries: entries.map(row => ({ ...row, ...raw })) })
  assertConversationPrivate(view.html, f)
  const clean = { ...trace, entries: [entries[0], sequenceEntry(2500), sequenceEntry(2000), prepared, host] }
  assert.ok(view.html === renderWikiConversationSnapshot({ ...f, trace: clean }))

  for (const [i, row] of entries.entries()) {
    if (i) view.click('next')
    view.select(3)
    const stop = view.stop(3)
    assert.equal(view.active(), 3)
    assert.equal(stop.dataset.kind, 'delivery')
    assert.equal(stop.dataset.known, String(row.status !== 'prepared'))
    const detail = view.control('detail').textContent
    if (row.status === 'matched' && row.hookReceipt === true) {
      assert.match(detail, /훅.*2쪽/)
      assert.match(stop.attrs['aria-label'], /훅/)
      assert.match(detail, /붙였|들어왔|도착|전달|수신|받았/)
      assert.doesNotMatch(detail, /(?:이행|성공|준수|반영)(?:했어요|됐어요|했습니다|됐습니다| 완료)/)
    } else {
      assert.doesNotMatch(detail + stop.attrs['aria-label'], /훅/)
    }
  }
})

test('질문 층을 훑는 손을 놓거나 취소하면 해당 질문과 전달 지점만 남는다', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const entries = Array.from({ length: 4 }, (_, i) => ({ ...sequenceEntry(4000 - i * 500), hookReceipt: i !== 1 }))
  const { control, active, select, click } = openConversation(f, { ...trace, entries })
  const stack = control('stack')
  stack.getBoundingClientRect = () => ({ left: 10, top: 40, width: 192, height: 44 })
  const fire = (name, at, more) => stack.fire('pointer' + name, {
    pointerId: 7, button: 0, clientX: 10 + (at - .5) * 48, clientY: 62, ...more,
  })
  const status = () => [stack.attrs['aria-valuenow'], stack.dataset.preview, active()]
  select(1)
  fire('down', 2, { isPrimary: false })
  assert.deepEqual(status(), ['1','false',1])
  for (const cancel of [
    () => fire('cancel', 4), () => stack.fire('lostpointercapture', { pointerId: 7 }),
    () => fire('up', 4, { clientY: 85 }), () => stack.fire('keydown', 'Escape'),
    () => stack.fire('blur'), () => { click('wiki'); click('tab') },
  ]) {
    fire('down', 2)
    assert.equal(stack.captured, 7)
    assert.deepEqual(status(), ['2','true',3])
    fire('move', 4)
    fire('up', 3, { pointerId: 8 })
    assert.deepEqual(status(), ['4','true',3])
    cancel()
    fire('up', 4)
    assert.deepEqual(status(), ['1','false',1])
  }
  fire('down', 1)
  fire('up', 3)
  assert.deepEqual(status(), ['3','false',3])
  fire('down', 4)
  fire('up', 4)
  assert.deepEqual(status(), ['4','true',3])
  fire('down', 4)
  fire('up', 4)
  assert.deepEqual(status(), ['4','false',3])
})

test('질문 층', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const open = entries => openQuestionStack(f, { ...trace, entries })
  const check = (view, hooks, position, preview = false) => {
    const stack = view.control('stack'), chooser = view.control('chooser')
    assert.ok(!chooser.hidden && historyElements(chooser).includes(stack))
    assert.equal(stack.tag, 'div')
    assert.equal(stack.attrs.role, 'slider')
    assert.equal(stack.attrs.tabindex, '0')
    assert.equal(stack.attrs['aria-valuemin'], '1')
    assert.equal(stack.attrs['aria-valuemax'], String(hooks.length))
    assert.equal(stack.attrs['aria-valuenow'], String(position))
    assert.equal(view.control('index').textContent, position + ' / ' + hooks.length)
    assert.equal(stack.dataset.preview, String(preview))
    const sheets = view.one.all('conversation-sheet')
    assert.equal(sheets.length, hooks.length)
    const contents = historyElements(stack)
    for (const [i, sheet] of sheets.entries()) {
      assert.ok(contents.includes(sheet))
      assert.equal(sheet.tag, 'span')
      assert.equal(sheet.dataset.hook, String(hooks[i]))
      assert.equal(sheet.dataset.chosen, String(i + 1 === position))
    }
  }
  const [matched, prepared, host] = trace.entries
  // Supply the rows out of order. Only the second and sixth in time order
  // have a matching receipt with a boolean hook marker.
  const view = open([
    { ...host, hookReceipt: true }, { ...sequenceEntry(2000), hookReceipt: 'true', included: 1 },
    sequenceEntry(-4000), { ...prepared, hookReceipt: true }, matched,
    { ...sequenceEntry(-3000), hookReceipt: true, included: 5 },
    { ...sequenceEntry(2500), hookReceipt: true, included: 3 },
  ])
  const hooks = [false, true, false, false, false, true, false]
  const { control, active, select, click } = view
  const press = key => control('stack').fire('keydown', key)
  const reading = () => [active(), ...['index', 'when', 'detail', 'summary'].map(name => control(name).textContent)]
  const preview = (key, position, pages) => {
    press(key)
    check(view, hooks, position, true)
    assert.equal(active(), 3)
    assert.match(control('when').textContent, /^전달/)
    const detail = control('detail').textContent
    assert.ok(detail.includes(pages + '쪽'))
    assert.equal(detail.includes('훅'), hooks[position - 1])
  }
  check(view, hooks, 1)
  select(2)
  const original = reading()
  preview('ArrowRight', 2, 3)
  preview('ArrowDown', 6, 5)
  preview('ArrowUp', 2, 3)
  preview('ArrowRight', 3, 1)
  press('Escape')
  check(view, hooks, 1)
  assert.deepEqual(reading(), original)

  preview('ArrowDown', 2, 3)
  const delivery = reading()
  assert.match(delivery.at(-1), /\d\d:\d\d.*훅 수신 확인/)
  press('Enter')
  check(view, hooks, 2)
  assert.deepEqual(reading().slice(0, -1), delivery.slice(0, -1))
  assert.match(control('summary').textContent, /^솟은 2개 층.*훅 수신/)
  select(1)
  const committed = reading()
  preview('End', 7, 2)
  preview('ArrowLeft', 6, 5)
  preview('Home', 1, 2)
  control('stack').fire('blur')
  check(view, hooks, 2)
  assert.deepEqual(reading(), committed)
  click('previous')
  check(view, hooks, 1)
  click('next')
  check(view, hooks, 2)

  for (const count of [2, 32]) {
    const rows = Array.from({ length: count }, (_, i) => ({ ...sequenceEntry(i * 1000), hookReceipt: i === 0 }))
    const boundary = open(rows), flags = rows.map(row => row.hookReceipt).reverse()
    check(boundary, flags, 1)
    boundary.control('stack').fire('keydown', 'End')
    check(boundary, flags, count, true)
  }
  const single = open([matched])
  assert.equal(single.control('chooser').hidden, true)
  assert.equal(single.one.all('conversation-stack').length, 0)
})

test('an unreadable conversation and an empty interval do not create question stops or block the wiki', async t => {
  const f = await workspaceFixture(t)
  for (const hostAvailable of [true, false]) {
    const { one, control, click, stops } = openConversation(f, { status: 'available', hostAvailable, entries: [], trimmed: false })
    assert.equal(one('conversation').dataset.empty, 'true')
    assert.equal(stops().length, 0)
    assert.match(control('summary').textContent, hostAvailable ? /표시할 질문 기록이 없/ : /기록을 읽지 못/)
    click('wiki')
    assert.equal(one('table').dataset.presentation, 'workspace')
    click('tab')
    assert.equal(control('tab').attrs['aria-pressed'], 'true')
  }
})

test('the private rail follows keyboard endpoints and keeps the question and selected moment across tabs', async t => {
  const view = openConversation(await workspaceFixture(t))
  const { select, click, active, control, key, one } = view
  const reading = () => ['index', 'when', 'summary', 'detail'].map(name => control(name).textContent)
  select(3)
  assert.equal(active(), 3)
  const delivery = reading()
  for (const [value, destination] of [['ArrowRight', 4], ['ArrowLeft', 3], ['Home', 0], ['End', 6]]) {
    key(value)
    assert.equal(active(), destination)
  }
  assert.notDeepEqual(reading(), delivery)
  click('next')
  select(1)
  const prior = reading()
  click('wiki')
  assert.equal(control('wiki').attrs['aria-pressed'], 'true')
  assert.equal(one('conversation').hidden, true)
  assert.ok(historyElements(one.host).some(node => node.tag === 'svg'))
  assert.equal(one('table').dataset.presentation, 'workspace')
  click('tab')
  assert.equal(one('conversation').hidden, false)
  assert.equal(active(), 1)
  assert.deepEqual(reading(), prior)
})

test('only the latest workspace snapshot before the question opens in the wiki reader', async t => {
  const f = await workspaceFixture(t, { earlier: conversationTime(-500) })
  const view = openConversation(f)
  const { one, select, click, active, control } = view
  select(0)
  const detail = control('detail').textContent
  assert.equal(control('inspect').hidden, false)
  assert.match(view.stop(0).attrs['aria-label'], /2025\.03\.04 14:06:07\.123/)
  click('inspect')
  assert.equal(one('table').dataset.presentation, 'workspace')
  assert.equal(one('table').dataset.slice, 'past')
  assert.equal(one('dial').attrs['aria-valuenow'], '1')
  assert.ok(one('table').textContent.includes('14.2'))
  assert.ok(!one.all('part').some(node => node.dataset.role === 'activation'))
  click('tab')
  assert.equal(active(), 0)
  assert.equal(control('detail').textContent, detail)
  click('next')
  click('next')
  select(0)
  assert.equal(view.stop(0).dataset.known, 'false')
  assert.equal(control('inspect').hidden, true)
  // A composition at the exact submission time is not an earlier one.
  const coincident = openConversation(f, { ...conversationTrace(), entries: [
    { status: 'host', submittedAt: conversationTime(-500), receivedAt: first, visiblePages: 1 },
  ] })
  coincident.select(0)
  assert.equal(coincident.stop(0).dataset.known, 'false')
  assert.equal(coincident.control('inspect').hidden, true)
})

test('the private rail commits a pointer release and cancels a preview on interruption or capture loss', async t => {
  const { control, select, active, stop } = openConversation(await workspaceFixture(t))
  const point = (rail, type, index) => {
    const box = stop(index).getBoundingClientRect()
    pointer(rail, type, box.left + box.width / 2, box.top + box.height / 2)
  }
  select(3)
  const rail = control('rail')
  rail.hasPointerCapture = id => rail.captured === id
  rail.releasePointerCapture = id => {
    assert.equal(rail.captured, id)
    rail.captured = null
  }
  point(rail, 'pointerdown', 3)
  point(rail, 'pointermove', 6)
  assert.equal(rail.captured, 7)
  point(rail, 'pointerup', 6)
  assert.equal(rail.captured, null)
  stop(3).fire('click', { detail: 1 })
  assert.equal(active(), 6)
  for (const reason of ['pointercancel', 'lostpointercapture']) {
    const target = control('rail')
    const before = control('detail').textContent
    point(target, 'pointerdown', 6)
    point(target, 'pointermove', 0)
    assert.equal(active(), 0)
    assert.equal(target.dataset.held, 'true')
    target.fire(reason, { pointerId: 7 })
    assert.equal(target.dataset.held, 'false')
    assert.equal(active(), 6)
    assert.equal(control('detail').textContent, before)
    point(target, 'pointerup', 0)
    assert.equal(active(), 6)
  }
})

// A second planned OS uses the same proof as the first, but has its own role
// and relation. A single observed OS cannot satisfy both occurrences.
function planOverlayFixture(t, { observedAt = last, cancel = false, guestFirst = false } = {}) {
  const f = fixture(t)
  f.save(store => {
    const binding = { root: f.root }
    let planId
    for (const timeSlice of observedAt > first ? ['future', 'present'] : ['present', 'future']) {
      const planned = timeSlice === 'future'
      const proof = (feature, target, layer) => store.recordCapability({
        expectedGraphHash: store.status().graphHash,
        record: { provider: 'apple', feature, target, layer, environment: 'device', aspect: 'presence',
          version: '14.2', state: 'yes', timeSlice, kind: planned ? 'plan' : 'observation',
          source: planned ? 'roadmap' : 'device', at: planned ? first : observedAt, sourceHash: 'a'.repeat(64) },
      }, binding).id
      const host = proof('computer', 'mac15-4', 'physical')
      const os = proof('operating-system', 'macos', 'virtual')
      const parts = [{ key: 'host', evidenceId: host }, { key: 'os', parentKey: 'host', evidenceId: os }]
      const relations = [{ sourceRole: 'os', relation: 'runs_on', targetRole: 'host' }]
      if (planned) {
        parts.splice(guestFirst ? 1 : parts.length, 0, { key: 'guest', parentKey: 'host', evidenceId: os })
        relations.push({ sourceRole: 'guest', relation: 'implemented_by', targetRole: 'host' })
      }
      const snapshot = store.recordCapabilitySnapshot({
        subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice,
        parts, relations, expectedGraphHash: store.status().graphHash,
      }, binding)
      if (planned) planId = snapshot.snapshotId
    }
    if (cancel) store.applySnapshotTransition({ snapshotId: planId, kind: 'cancel',
      expectedGraphHash: store.status().graphHash, provenance: { confirmationId: 'cancel-plan-overlay' } })
  })
  return pinProjections(f)
}

function showPlan(one) {
  one('time', node => node.dataset.readerKey === 'time:future').fire('click')
  assert.equal(one('table').dataset.slice, 'future')
}

function assertNoPlanHandle(one) {
  for (const name of ['plan-handle', 'plan-underlay']) assert.equal(one.all(name).length, 0, name)
  assert.equal(one('table').dataset.planOverlay, undefined)
}

test('the saved reader carries only the five public comparison fields on a plan with a strictly later observation', t => {
  const { topic, saved, html } = planOverlayFixture(t)
  for (const frames of [topic.reader.timeline, saved.frames]) {
    assert.deepEqual(frames.map(frame => frame.slice), ['present', 'future'])
    const [actual, plan] = frames
    assert.equal(Object.hasOwn(actual, 'planComparison'), false)
    assert.deepEqual(plan.planComparison, { observedAt: last, matched: 2, total: 3, relationsMatched: 1, relationsTotal: 2 })
    assert.equal(plan.at, Date.parse(first))
    assert.equal(plan.planned, true)
    assert.equal(plan.basis, null)
    assert.deepEqual(plan.continued, [])
  }
  assert.doesNotMatch(html, /capability-evidence\.|sourceHash|[a-f0-9]{32}|canary/i)
  for (const observedAt of [first, '2025-03-04T05:06:07.122Z']) {
    const earlier = planOverlayFixture(t, { observedAt })
    assert.ok(earlier.saved.frames.every(frame => !Object.hasOwn(frame, 'planComparison')))
    const one = openSnapshot(earlier.html)
    showPlan(one)
    assert.deepEqual(bundleParts(one('dial'), 'stop').map(n => n.dataset.slice), ['present', 'future'])
    assert.equal(one('dial').attrs['aria-valuenow'], '1')
    assertNoPlanHandle(one)
    assert.equal(one.all('plan-summary').length, 0)
  }
})

test('a comparable plan and its measurement follow recording time on the dial without reordering saved frames', t => {
  const { topic, html } = planOverlayFixture(t)
  const practice = openSnapshot(renderWikiReaderDemo('plan'))
  for (const one of [mountPinTopic(topic), openSnapshot(html), practice]) {
    const check = index => {
      const dial = one('dial'), stops = bundleParts(dial, 'stop')
      assert.deepEqual(stops.map(n => [n.dataset.slice, n.style.left]), [['future', '0%'], ['present', '100%']])
      assert.equal(one('table').dataset.slice, stops[index].dataset.slice)
      assert.equal(dial.attrs['aria-valuenow'], String(index))
      assert.equal(dial.attrs['aria-valuetext'], stops[index].attrs.title)
      assert.equal(bundlePart(dial, 'sun').style.left, stops[index].style.left)
      if (one === practice) {
        assert.match(stops[0].attrs.title, /11:30/)
        assert.match(stops[1].attrs.title, /12:00/)
      }
    }
    if (one !== practice) {
      check(1)
      showPlan(one)
    }
    check(0)
    one('dial').fire('keydown', 'ArrowRight')
    check(1)
    assertNoPlanHandle(one)
    one('dial').fire('keydown', 'ArrowLeft')
    check(0)
    const dial = one('dial')
    pointer(dial, 'pointerdown', 100, 525)
    pointer(dial, 'pointermove', 780, 525)
    assert.equal(one('temporary').dataset.slice, 'present')
    assert.equal(one('table').dataset.slice, 'future')
    pointer(dial, 'pointerup', 780, 525)
    check(1)
    one('dial').fire('keydown', 'Home')
    check(0)
    assert.equal(one('table').dataset.planOverlay, 'off')
  }
  assert.deepEqual(topic.reader.timeline.map(frame => frame.slice), ['present', 'future'])
  assert.deepEqual(topics(html)[0].frames.map(frame => frame.slice), ['present', 'future'])
})

test('a cancelled plan remains in history without a measured outline or comparison result', t => {
  const { saved, html } = planOverlayFixture(t, { cancel: true })
  assert.ok(saved.frames.some(frame => frame.cancelled && frame.slice === 'past'))
  assert.ok(saved.frames.every(frame => !Object.hasOwn(frame, 'planComparison')))
  const one = openSnapshot(html)
  one('time', node => node.dataset.readerKey === 'time:past').fire('click')
  assert.equal(one('table').dataset.slice, 'past')
  assertNoPlanHandle(one)
  assert.equal(one.all('plan-summary').length, 0)
})

// Synthetic clicks can reach a zero-width table. Use the actual hit targets
// of the saved page, including on a narrow desk inside a wider window.
test('Firefox can select a plan and operate its comparison on an ordinary table', async t => {
  const { withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  const dir = mkdtempSync(path.join(tmpdir(), 'reader-plane-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'plan.html')
  writeFileSync(file, planOverlayFixture(t).html, { mode: 0o600, flag: 'wx' })
  try {
    await withHeadlessGecko(async session => {
      const script = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const hit = async selector => {
        const point = await script(selector => {
          const e = document.querySelector(selector)
          if (!e) return null
          e.scrollIntoView({ block: 'center', behavior: 'instant' })
          const r = e.getBoundingClientRect()
          const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
          return e.contains(document.elementFromPoint(x, y)) ? { x, y } : null
        }, selector)
        assert.ok(point, selector + ' must be reachable')
        return point
      }
      const move = p => ({ type: 'pointerMove', origin: 'viewport', duration: 0, ...p })
      const down = { type: 'pointerDown', button: 0 }, up = { type: 'pointerUp', button: 0 }
      const pointer = (...actions) => session.send('WebDriver:PerformActions', { actions: [
        { type: 'pointer', id: 'reader-mouse', parameters: { pointerType: 'mouse' }, actions },
      ] })
      const mode = () => script(() => document.querySelector('.egd-reader-table')?.dataset.planOverlay)
      await session.setViewport(950, 780)
      for (const width of [950, 320]) {
        await session.navigate(pathToFileURL(file).href + '?width=' + width)
        const size = await script(width => {
          document.body.style.width = width + 'px'
          const table = document.querySelector('.egd-reader-table')
          return [table.clientWidth, document.body.scrollWidth]
        }, width)
        assert.deepEqual(size, [width, width])
        await pointer(move(await hit('[data-reader-key="time:future"]')), down, up)
        assert.equal(await mode(), 'off')
        const handle = await hit('.egd-reader-plan-handle')
        await pointer(move(handle), down, move({ ...handle, x: handle.x + 60, duration: 90 }))
        assert.equal(await mode(), 'drag')
        await pointer(up)
        assert.equal(await mode(), 'on')
        await session.pressKey('Escape')
        assert.equal(await mode(), 'off')
        await session.pressKey(' ')
        assert.equal(await mode(), 'on')
        const chosen = () => script(() => {
          const ticket = document.querySelector('.egd-reader-plan-detail')
          if (!ticket) return null
          const bounds = ticket.getBoundingClientRect()
          const board = document.querySelector('.egd-reader-table').getBoundingClientRect()
          return [ticket.dataset.match, ticket.querySelector('.egd-reader-plan-name').textContent,
            !!ticket.querySelector('button'), bounds.left >= board.left && bounds.right <= board.right &&
              bounds.bottom <= board.bottom && ticket.scrollWidth <= ticket.clientWidth]
        })
        await pointer(move(await hit('.egd-reader-mark[data-plan-match="yes"][data-layer="virtual"]')), down, up)
        assert.deepEqual(await chosen(), ['yes', '운영체제 · 1번째', true, true])
        await pointer(move(await hit('.egd-reader-plan-detail button')), down, up)
        await hit('[data-testid="ontology-reader-origin-close"]')
        await session.pressKey('Escape')
        await session.send('WebDriver:ExecuteAsyncScript', {
          script: 'const done = arguments[arguments.length - 1];requestAnimationFrame(() => done(true))', args: [],
        })
        assert.ok(await script(() => document.querySelector('.egd-reader-origin').hidden))
        assert.deepEqual(await chosen(), ['yes', '운영체제 · 1번째', true, true])
        await pointer(move(await hit('.egd-reader-mark[data-plan-match="unknown"]')), down, up)
        assert.deepEqual(await chosen(), ['unknown', '운영체제 · 2번째', false, true])
        await session.pressKey('Escape')
        assert.equal(await chosen(), null)
        assert.equal(await mode(), 'on')
        await session.pressKey('Enter')
        assert.deepEqual(await chosen(), ['unknown', '운영체제 · 2번째', false, true])
        await session.pressKey('Escape')
        await session.pressKey('Escape')
        assert.equal(await mode(), 'off')
        assert.ok(await script(() => document.body.scrollWidth <= document.body.clientWidth))
      }
    }, { prefix: 'reader-plan-' })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

function checkPlanOverlay(one, state, pressed = state === 'on') {
  const table = one('table'), summary = one('plan-summary'), underlay = one('plan-underlay')
  const handle = one('plan-handle'), live = bundlePart(summary, 'plan-live')
  assert.equal(table.dataset.slice, 'future')
  assert.equal(table.dataset.ink, 'true')
  assert.equal(table.dataset.planOverlay, state)
  assert.equal(handle.attrs['aria-pressed'], String(pressed))
  assert.equal(summary.dataset.state, state)
  assert.equal(underlay.hidden, state === 'off')
  assert.equal(summary.hidden, state === 'off')
  assert.equal(live.attrs.role, 'status')
  if (state === 'off') assert.equal(summary.textContent, '')
  else {
    assert.match(bundlePart(summary, 'plan-count').textContent, /부품\s*2개.*관계\s*1개/)
    assert.match(bundlePart(summary, 'plan-time').textContent, /07\.456\s*실측.*07\.123\s*계획/)
    assert.match(bundlePart(summary, 'plan-note').textContent, /몰라요|알 수 없|확인할 수 없/)
  }
  if (state === 'on') assert.match(live.textContent, /부품\s*2개.*관계\s*1개.*07\.456/)
  else assert.equal(live.textContent, '')
}

test('a narrow mounted plan settles its small projection and handle seat synchronously before ResizeObserver fires', t => {
  const { html } = planOverlayFixture(t)
  const measureAt = width => {
    const observers = []
    const one = openSnapshot(html, {
      beforeMount(document, main) {
        const connected = node => {
          for (let cur = node; cur; cur = cur.parentNode) if (cur === main) return true
          return false
        }
        document.defaultView = {
          ResizeObserver: class {
            constructor(fn) { this.fn = fn; observers.push(this) }
            observe() {}
            disconnect() {}
          },
        }
        const wrap = base => tag => {
          const node = base(tag)
          node.ownerDocument = document
          Object.defineProperty(node, 'isConnected', { get() { return connected(this) } })
          Object.defineProperty(node, 'clientWidth', { get() { return connected(this) ? width : 0 } })
          return node
        }
        document.createElement = wrap(document.createElement)
      },
    })
    showPlan(one)
    const table = one('table'), plane = bundlePart(table, 'plane')
    return { spatial: plane.dataset.spatial, seatX: table.style['--plan-seat-x'], observers: observers.length }
  }
  const narrow = measureAt(320), wide = measureAt(950)
  assert.ok(narrow.observers > 0 && wide.observers > 0, 'ResizeObserver was registered without firing')
  assert.equal(narrow.spatial, 'small', 'narrow mounted scene settles small projection synchronously')
  assert.equal(wide.spatial, 'wide', 'wide mounted scene stays wide')
  assert.notEqual(narrow.seatX, wide.seatX, 'narrow handle seat is already settled before the next animation frame')
})

test('only the future table gets a separate inert measured outline and a six-dot comparison button', t => {
  const { topic, saved, html } = planOverlayFixture(t)
  const original = structuredClone(topic.reader)
  for (const offline of [false, true]) {
    let focused
    const createElement = tag => {
      const node = new Element(tag)
      node.focus = () => { focused = node }
      return node
    }
    const one = offline ? openSnapshot(html, { beforeMount(document) { document.createElement = createElement } })
      : mountPinTopic(topic, { body: new Element('body'), createElement })
    assert.equal(one('table').dataset.slice, 'present')
    assertNoPlanHandle(one)
    assert.equal(one.all('plan-summary').length, 0)
    showPlan(one)
    const table = one('table'), plane = bundlePart(table, 'plane'), art = bundlePart(plane, 'art')
    const handle = one('plan-handle'), underlay = one('plan-underlay'), summary = one('plan-summary')
    const spread = table.parentNode
    assert.ok(spread.attrs.class.split(' ').includes('egd-reader-spread'))
    assert.equal(spread.children[spread.children.indexOf(table) + 1], summary)
    const index = table.children.indexOf(plane)
    assert.equal(table.children[index - 1], underlay)
    assert.equal(table.children[index + 1], handle)
    const guide = bundlePart(table, 'plan-guide')
    for (const drawing of [underlay, guide]) {
      assert.equal(drawing.tag, 'svg')
      assert.equal(drawing.attrs.viewBox, art.attrs.viewBox)
      assert.equal(drawing.attrs['aria-hidden'], 'true')
      assert.equal(drawing.attrs.focusable, 'false')
      assert.ok(Object.hasOwn(drawing.attrs, 'inert'))
      assert.equal(drawing.attrs['pointer-events'], 'none')
      assert.ok(historyElements(drawing).some(node => node.tag === 'path'))
      assert.ok(historyElements(drawing).every(node => !['text', 'button', 'a'].includes(node.tag) && !node.listeners.size))
    }
    const imprints = bundleParts(guide, 'plan-imprint')
    assert.deepEqual(imprints.map(n => n.dataset.planRole), ['shell', 'object'])
    assert.deepEqual(imprints.map(n => n.attrs.transform), bundleParts(underlay, 'plan-anchor').map(n => n.attrs.transform))
    // Only one of the two identically named OS occurrences has a measured counterpart.
    const [, os] = planExampleParts(offline ? saved.frames[1] : topic.reader.timeline[1])
    const x = parseFloat(planMark(one, os).style.left) * 8
    assert.ok(imprints[1].attrs.transform.startsWith('translate(' + x + ' '))
    assert.notEqual(guide.style.display, 'none')
    assert.equal(bundleParts(guide, 'plan-link').length, 0)
    const ids = historyElements(table).map(node => node.attrs.id).filter(Boolean)
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(handle.tag, 'button')
    assert.equal(handle.attrs['aria-label'], '실측에 포개기')
    assert.equal(bundleParts(handle, 'plan-dot').filter(node => node.tag === 'span').length, 6)
    checkPlanOverlay(one, 'off')
    const position = one('position').textContent
    const time = one('dial').attrs['aria-valuenow']
    const check = state => {
      checkPlanOverlay(one, state)
      assert.equal(guide.style.display === 'none', state === 'on')
      assert.equal(one('plan-handle'), handle)
      assert.equal(focused, handle)
      assert.equal(one('position').textContent, position)
      assert.equal(one('dial').attrs['aria-valuenow'], time)
    }
    handle.fire('click', { detail: 1 })
    check('on')
    for (const [key, state] of [['Enter', 'off'], [' ', 'on'], ['Escape', 'off']]) {
      assert.equal(handle.fire('keydown', key).defaultPrevented, true)
      check(state)
    }
    handle.fire('click', { detail: 0 })
    check('on')
    one('time', node => node.dataset.readerKey === 'time:present').fire('click')
    assertNoPlanHandle(one)
    showPlan(one)
    checkPlanOverlay(one, 'off')
  }
  assert.deepEqual(structuredClone(topic.reader), original)
})

test('plan outlines and their shared contact follow projected seats across a resize', t => {
  const { topic } = planOverlayFixture(t)
  const [host, os] = planExampleParts(topic.reader.timeline[1])
  const doc = planGestureDocument(), observers = new Map()
  doc.defaultView.ResizeObserver = class {
    constructor(callback) { this.callback = callback }
    observe(node) {
      if (!observers.has(node)) observers.set(node, [])
      observers.get(node).push(this.callback)
    }
  }
  const one = mountPinTopic(topic, doc)
  showPlan(one)
  const table = one('table'), plane = bundlePart(table, 'plane')
  table.isConnected = true
  const guide = bundlePart(table, 'plan-guide'), underlay = one('plan-underlay')
  const check = () => {
    for (const [index, part] of [host, os].entries()) {
      const mark = planMark(one, part)
      const x = parseFloat(mark.style.left) * 8, y = parseFloat(mark.style.top) * 5.4
      const seat = bundleParts(plane, 'occurrence')[index]
      const outline = bundlePart(seat, 'layer-face').attrs.d
      assert.match(outline, /^M/)
      for (const group of [bundleParts(guide, 'plan-imprint')[index], bundleParts(underlay, 'plan-anchor')[index]]) {
        const [, tx, ty] = group.attrs.transform.match(/^translate\((\S+) (\S+)\)$/)
        assert.ok(Math.abs(tx - x) < .01 && Math.abs(ty - y - 24) < .01)
        assert.equal(bundlePart(group, 'measure-face').attrs.d, outline)
      }
    }
    return bundlePart(underlay, 'plan-link').attrs.d
  }
  const wide = check()
  one('plan-handle').fire('click')
  for (const width of [390, 800]) {
    Object.assign(plane, { clientWidth: width, isConnected: true })
    for (const resize of observers.get(plane)) resize()
    assert.equal(check() === wide, width === 800)
    assert.equal(table.dataset.planOverlay, 'on')
  }
})

test('a horizontal plan pull previews without announcing or moving time, then commits exactly once', t => {
  const { html } = planOverlayFixture(t)
  const one = openSnapshot(html)
  showPlan(one)
  const handle = one('plan-handle'), dial = one('dial')
  const position = dial.attrs['aria-valuenow']
  const pull = (dx, dy) => {
    pointer(handle, 'pointerdown', 740, 80)
    assert.equal(handle.captured, 7)
    pointer(handle, 'pointermove', 740 + dx, 80 + dy)
    return reason => {
      pointer(handle, reason, 740 + dx, 80 + dy)
      if (reason === 'pointerup') handle.fire('click', { detail: 1 })
      assert.equal(one('dial'), dial)
      assert.equal(dial.attrs['aria-valuenow'], position)
    }
  }
  for (const active of [false, true]) {
    const initial = active ? 'on' : 'off'
    for (const reason of ['pointercancel', 'lostpointercapture']) {
      const release = pull(-45, 2)
      checkPlanOverlay(one, 'drag', active)
      release(reason)
      checkPlanOverlay(one, initial)
    }
    const vertical = pull(2, 50)
    vertical('pointerup')
    checkPlanOverlay(one, initial)
    const horizontal = pull(active ? 45 : -45, 2)
    checkPlanOverlay(one, 'drag', active)
    horizontal('pointerup')
    checkPlanOverlay(one, active ? 'off' : 'on')
  }
  const release = pull(-45, 0)
  assert.equal(handle.fire('keydown', 'Escape').defaultPrevented, true)
  release('pointerup')
  checkPlanOverlay(one, 'off')
})

// Two public frames can share a clock. Give the second a distinct identity
// in each view index without changing the stored single-frame fixture.
function duplicatePlanFrame(reader, frame) {
  const copy = structuredClone(frame)
  const key = value => value && value + '-duplicate'
  copy.key = key(copy.key)
  copy.byKey.clear()
  for (const part of [copy.root, ...copy.parts]) {
    part.itemKey = key(part.itemKey)
    part.parentKey = key(part.parentKey)
    for (const link of part.links) link.key = key(link.key)
    copy.byKey.set(part.itemKey, part)
  }
  reader.timeline.push(copy)
  reader.byKey.set(copy.key, copy)
  reader.columns.find(c => c.slice === frame.slice).frames.push(copy)
  return copy
}

test('only public competing plans or observations get an ambiguity notice, never a guessed handle', t => {
  const { topic } = planOverlayFixture(t)
  const inspect = (adjust, ambiguous = false) => {
    const reader = structuredClone(topic.reader)
    const [observed, plan] = reader.timeline
    adjust(reader, observed, plan)
    const one = mountPinTopic({ id: topic.id, label: topic.label, reader })
    showPlan(one)
    assertNoPlanHandle(one)
    if (!ambiguous) return assert.equal(one.all('plan-summary').length, 0)
    const summary = one('plan-summary')
    assert.equal(summary.dataset.state, 'ambiguous')
    assert.ok(summary.textContent.trim())
    assert.doesNotMatch(summary.textContent, /\d|같은 부품|같은 관계/)
  }
  for (const index of [0, 1]) {
    inspect(reader => duplicatePlanFrame(reader, reader.timeline[index]), true)
    inspect(reader => { duplicatePlanFrame(reader, reader.timeline[index]).hidden = true })
    for (const flag of ['unverified', 'cancelled', 'partial', 'example', 'hidden'])
      inspect(reader => { reader.timeline[index][flag] = true })
    inspect(reader => { reader.timeline[index].parts[0].proof.stale = true })
  }
  inspect((reader, actual, plan) => { delete plan.planComparison })
  inspect((reader, actual) => {
    reader.timeline.shift()
    reader.byKey.delete(actual.key)
    reader.columns.find(col => col.slice === 'present').frames.length = 0
  })
  inspect((reader, actual) => { actual.parts[0].proof.verified = false })
  inspect((reader, actual) => { actual.parts[0].proof.hidden = true })
  for (const patch of [{ observedAt: first }, { observedAt: 'invalid' }, { matched: 3 }, { total: 4 },
    { relationsMatched: 2 }, { relationsTotal: 1 }, { sourceHash: 'forbidden' }]) {
    inspect((reader, actual, plan) => Object.assign(plan.planComparison, patch))
  }
})

function planGestureDocument() {
  const doc = new Element('document')
  doc.body = new Element('body')
  doc.defaultView = new Element('window')
  doc.createElement = tag => {
    const node = new Element(tag)
    node.ownerDocument = doc
    node.focus = () => { doc.activeElement = node }
    node.releasePointerCapture = id => { if (node.captured === id) node.captured = null }
    return node
  }
  return doc
}

function beginPlanPull(one, id) {
  const handle = one('plan-handle')
  pointer(handle, 'pointerdown', 740, 80, id)
  assert.equal(handle.captured, id)
  pointer(handle, 'pointermove', 695, 82, id)
  checkPlanOverlay(one, 'drag')
  return handle
}

test('a new plan pull can start before the interrupted pointer comes up', t => {
  const { topic } = planOverlayFixture(t)
  for (const reason of ['Escape', 'blur', 'window blur', 'dial']) {
    const doc = planGestureDocument()
    const one = mountPinTopic(topic, doc)
    showPlan(one)
    const handle = beginPlanPull(one, 7)
    if (reason === 'Escape') handle.fire('keydown', 'Escape')
    else if (reason === 'blur') handle.fire('blur')
    else if (reason === 'window blur') doc.defaultView.fire('blur')
    else {
      const dial = one('dial')
      pointer(dial, 'pointerdown', 100, 525, 9)
      pointer(dial, 'pointermove', 780, 525, 9)
      assert.equal(one('temporary').dataset.slice, 'present')
      pointer(dial, 'pointercancel', 780, 525, 9)
      assert.equal(one.all('temporary').length, 0)
      assert.equal(dial.attrs['aria-valuenow'], '0')
    }
    checkPlanOverlay(one, 'off')
    assert.equal(handle.captured, null, reason)
    assert.equal(beginPlanPull(one, 8), handle)
    pointer(handle, 'pointerup', 695, 82, 7)
    handle.fire('click', { detail: 1, pointerId: 7 })
    assert.equal(handle.captured, 8)
    checkPlanOverlay(one, 'drag')
    pointer(handle, 'pointerup', 695, 82, 8)
    checkPlanOverlay(one, 'on')
    handle.fire('click', { detail: 1, pointerId: 8 })
    checkPlanOverlay(one, 'on')
  }
})

test('an accessible click after plan capture loss does not revive the cancelled pointer click', t => {
  const { html } = planOverlayFixture(t)
  for (const reason of ['pointercancel', 'lostpointercapture']) {
    const one = openSnapshot(html)
    showPlan(one)
    const handle = beginPlanPull(one, 7)
    pointer(handle, reason, 695, 82, 7)
    checkPlanOverlay(one, 'off')
    handle.fire('click', { detail: 0 })
    checkPlanOverlay(one, 'on')
    handle.fire('click', { detail: 1, pointerId: 7 })
    checkPlanOverlay(one, 'on')
  }
})

test('a hidden and replaced plan handle cannot steal focus or time, and a tap survives capture loss after release', t => {
  const { topic } = planOverlayFixture(t)
  const doc = planGestureDocument()
  const prior = mountPinTopic(topic, doc)
  showPlan(prior)
  const old = beginPlanPull(prior, 7)
  doc.hidden = true
  doc.fire('visibilitychange')
  checkPlanOverlay(prior, 'off')
  prior.host.remove()
  old.isConnected = false
  doc.hidden = false
  doc.fire('visibilitychange')
  const one = mountPinTopic(topic, doc)
  showPlan(one)
  const dial = one('dial'), handle = one('plan-handle')
  dial.focus()
  pointer(old, 'pointerup', 695, 82, 7)
  old.fire('click', { detail: 1, pointerId: 7 })
  old.fire('keydown', 'Enter')
  assert.equal(doc.activeElement, dial)
  assert.equal(one('dial'), dial)
  assert.equal(dial.attrs['aria-valuenow'], '0')
  checkPlanOverlay(one, 'off')
  pointer(handle, 'pointerdown', 740, 80, 8)
  pointer(handle, 'pointerup', 740, 80, 8)
  pointer(handle, 'lostpointercapture', 740, 80, 8)
  checkPlanOverlay(one, 'off')
  handle.fire('click', { detail: 1, pointerId: 8 })
  checkPlanOverlay(one, 'on')
  assert.equal(doc.activeElement, handle)
})

// The two planned OS parts share a label and a proof. Identify the fixture's
// occurrences by their explicit edges, independently of row order or names.
function planExampleParts(frame) {
  const parts = frame.parts ?? frame.rows.slice(1)
  const from = kind => parts.find(p => p.links.some(link => link.kind === kind))
  return [parts.find(p => p.layer === 'physical'), from('runs_on'), from('implemented_by')]
}

function planMark(one, part) {
  return one('part', node => node.dataset.readerKey === 'part:' + part.itemKey)
}

test('dragging a plan layer follows the pointer, commits past halfway and preserves taps and vertical pinning', t => {
  const { topic, saved, html } = planOverlayFixture(t)
  const panel = mountPinTopic(topic, planGestureDocument())
  for (const [one, plan] of [[panel, topic.reader.timeline[1]], [openSnapshot(html), saved.frames[1]]]) {
    showPlan(one)
    const [, os] = planExampleParts(plan)
    const body = planMark(one, os), table = one('table'), dial = one('dial')
    const art = bundlePart(bundlePart(table, 'plane'), 'art')
    table.clientWidth = 800
    table.getBoundingClientRect = () => ({ left: 40, top: 20, width: 800, height: 400 })
    art.getBoundingClientRect = () => ({ left: 210, top: 50, width: 480, height: 324 })
    const slide = () => table.style['--plan-slide'] ?? ''
    const guide = bundlePart(table, 'plan-guide')
    const settled = mode => {
      assert.equal(one('table'), table)
      assert.equal(one('dial'), dial)
      assert.equal(dial.attrs['aria-valuenow'], '0')
      assert.equal(slide(), '')
      assert.equal(body.dataset.registered, mode === 'on' ? 'yes' : undefined)
      assert.equal(guide.style.display === 'none', mode === 'on')
      assert.equal(one.all('pin').length, 0)
      assert.equal(one.all('plan-detail').length, 0)
      checkPlanOverlay(one, mode)
    }
    const send = (type, dx = 0, dy = 0) => pointer(body, type, 360 + dx, 150 + dy)
    settled('off')
    for (const [from, direction, to] of [['off', 1, 'on'], ['on', -1, 'off']]) {
      const start = from === 'off' ? 48 : 0
      // Pushing away from the other sheet at either endpoint must not toggle it.
      send('pointerdown')
      send('pointermove', -direction * 32, 1)
      assert.equal(slide(), start + 'px')
      send('pointerup', -direction * 32, 1)
      settled(from)
      for (const [end, distance] of [['pointerup', 23], ['pointerup', 24], ['pointercancel', 32],
        ['lostpointercapture', 32], ['Escape', 32], ['pointerup', 25]]) {
        send('pointerdown')
        send('pointermove', direction * 12, 1)
        assert.equal(slide(), start - direction * 12 + 'px')
        send('pointermove', direction * distance, 2)
        assert.equal(slide(), start - direction * distance + 'px')
        checkPlanOverlay(one, 'drag', from === 'on')
        assert.equal(guide.style.display, 'none')
        if (end === 'Escape') {
          assert.equal(table.fire('keydown', { key: 'Escape', target: body }).defaultPrevented, true)
          settled(from)
          send('pointerup', direction * distance, 2)
        } else send(end, direction * distance, 2)
        settled(end === 'pointerup' && distance > 24 ? to : from)
      }
      if (to === 'on') {
        send('pointerdown')
        send('pointerup')
        body.fire('click', { detail: 1 })
        const detail = one('plan-detail')
        assert.equal(detail.dataset.match, 'yes')
        send('pointerdown')
        send('pointermove', -32, 2)
        assert.equal(slide(), '32px')
        send('pointercancel', -32, 2)
        assert.equal(slide(), '')
        assert.equal(one('plan-detail'), detail)
        assert.equal(body.dataset.planPicked, 'true')
        body.fire('click', { detail: 1 })
        settled('on')
      }
    }
    send('pointerdown')
    send('pointermove', 1, 305)
    assert.equal(slide(), '')
    assert.equal(one('drop').dataset.over, 'true')
    send('pointerup', 1, 305)
    assert.ok(one('pin').textContent.includes(os.label))
    assert.equal(planMark(one, os).attrs['aria-pressed'], 'true')
  }
})

// The buttons are fixed hit targets. Their SVG pieces move independently.
function layerElement(tag) {
  const node = new Element(tag)
  if (tag === 'svg') node.querySelector = selector => {
    if (selector === '.egd-reader-plan-base') return bundleParts(node, 'plan-base')[0] ?? null
    const prop = selector.match(/^\[data-prop="(\d+)"\]$/)
    assert.ok(prop, selector)
    return historyElements(node).find(n => String(n.dataset.prop) === prop[1]) ?? null
  }
  return node
}

function openLayerSnapshot(html, offline) {
  return openSnapshot(html, { offline, beforeMount(document) {
    document.createElementNS = (_, tag) => layerElement(tag)
  } })
}

test('plan pairs select one verified or unknown part in place in the panel and its local-key copy', t => {
  const { topic, saved, html } = planOverlayFixture(t)
  const panel = mountPinTopic(topic, { body: new Element('body'), createElement: layerElement })
  const copy = openLayerSnapshot(html)
  for (const [one, [observed, plan]] of [[panel, topic.reader.timeline], [copy, saved.frames]]) {
    const [host, os, guest] = planExampleParts(plan)
    const [device, system] = planExampleParts(observed)
    assert.equal(Object.hasOwn(observed, 'planPairs'), false)
    assert.deepEqual(new Set(plan.planPairs), new Set([
      { planned: host.itemKey, observed: device.itemKey }, { planned: os.itemKey, observed: system.itemKey },
    ]))
    showPlan(one)
    const table = one('table'), handle = one('plan-handle'), ticket = bundlePart(table, 'ticket')
    const original = ticket.children.filter(child => !child.hidden)
    const caption = () => bundlePart(handle, 'plan-caption').textContent
    const marks = layerButtons(one, [host, os, guest])
    const names = ['컴퓨터', '운영체제 · 1번째', '운영체제 · 2번째']
    assert.deepEqual(marks.map(mark => mark.dataset.role), ['shell', 'object', 'object'])
    assert.deepEqual(marks.map(mark => bundlePart(mark, 'inscription').textContent), ['컴퓨터', '1번째', '2번째'])
    assert.equal(bundlePart(table, 'place-group').textContent, '운영체제')
    assert.equal(bundlePart(one('position'), 'stamp').textContent, '계획')
    const art = bundlePart(bundlePart(table, 'plane'), 'art')
    const pieces = [bundlePart(art, 'plan-base'), ...historyElements(art).filter(n => n.dataset.prop != null)]
    const seated = ({ base, left, right } = {}) => {
      // Joining aligns both verified layers. Inspecting one adds only its own finding.
      const registered = table.dataset.planOverlay === 'on' ? ['yes', 'yes', undefined] : [undefined, undefined, undefined]
      assert.deepEqual(pieces.map(node => node.dataset.registered), registered)
      assert.deepEqual(marks.map(node => node.dataset.registered), registered)
      assert.deepEqual(pieces.map(node => node.dataset.planSeat), [base, left, right])
    }
    const picked = () => marks.flatMap((node, i) => node.dataset.planPicked === 'true' ? [i] : [])
    const clear = () => {
      assert.equal(picked().length, 0)
      assert.ok(original.every(node => !node.hidden))
      assert.ok(bundleParts(ticket, 'plan-detail').every(node => node.hidden))
    }
    assert.equal(caption(), '포개기')
    assert.equal(handle.attrs.title, '실측에 포개기')
    seated()
    handle.fire('click')
    assert.equal(caption(), '떼기')
    seated()
    assert.deepEqual(marks.map(node => node.dataset.planMatch), ['yes', 'yes', 'unknown'])
    const select = (index, key) => {
      const mark = marks[index]
      mark.focus()
      // The fake DOM does not generate the native button click.
      if (!key || !mark.fire('keydown', key).defaultPrevented) mark.fire('click', { detail: key ? 0 : 1 })
      assert.equal(one('table').dataset.planOverlay, 'on')
      assert.equal(bundlePart(one('table'), 'ticket'), ticket)
      assert.deepEqual(picked(), [index])
      assert.equal(mark.attrs['aria-pressed'], 'true')
      for (const value of [mark.attrs.title, mark.attrs['aria-label']]) {
        assert.ok(value.includes(names[index]))
        assert.deepEqual(value.match(/물리|가상/g), [T.layer[mark.dataset.layer]])
        assert.ok(!value.endsWith(' · '))
      }
      assert.ok(original.every(node => node.hidden))
      const detail = bundlePart(ticket, 'plan-detail')
      assert.equal(detail.dataset.match, mark.dataset.planMatch)
      assert.equal(bundlePart(detail, 'plan-name').textContent, names[index])
      return detail
    }
    const known = select(1)
    seated({ left: 'yes' })
    assert.equal(bundlePart(known, 'plan-finding').textContent, '실측 기록과 일치해요')
    const proof = bundlePart(known, 'plan-proof').textContent
    assert.match(proof, /07\.456\s*실측/)
    assert.ok(proof.includes(T.link.runs_on) && !proof.includes(T.link.implemented_by))
    const anchors = bundleParts(one('plan-underlay'), 'plan-anchor')
    const link = bundlePart(one('plan-underlay'), 'plan-link')
    assert.deepEqual(anchors.map(n => n.tag), ['g', 'g'])
    assert.equal(anchors.filter(n => n.dataset.planPicked === 'true').length, 1)
    assert.equal(link.tag, 'path')
    assert.notEqual(link.style.display, 'none')
    const evidence = bundlePart(known, 'evidence')
    assert.equal(evidence.dataset.testid, 'ontology-reader-evidence')
    evidence.fire('click')
    assert.ok(one('origin').textContent.includes(system.label))
    one('origin-close').fire('click')
    const unknown = select(2, 'Enter')
    seated({ left: 'yes', right: 'unknown' })
    assert.match(bundlePart(unknown, 'plan-finding').textContent, /확인되지 않았어요/)
    assert.doesNotMatch(unknown.textContent, /\d\d:\d\d|실행 환경|구현 수단|근거/)
    assert.equal(bundleParts(unknown, 'evidence').length, 0)
    assert.equal(link.style.display, 'none')
    assert.ok(anchors.every(n => n.dataset.planPicked !== 'true'))
    marks[2].fire('click')
    clear()
    seated({ left: 'yes' })
    select(0, ' ')
    seated({ base: 'yes', left: 'yes' })
    for (const mode of ['on', 'off']) {
      assert.equal(table.fire('keydown', { key: 'Escape', target: marks[0] }).defaultPrevented, true)
      assert.equal(table.dataset.planOverlay, mode)
      clear()
      seated(mode === 'on' ? { base: 'yes', left: 'yes' } : {})
    }
    assert.equal(caption(), '포개기')

    // Checking the second occurrence first cannot confirm the first one.
    handle.fire('click')
    seated()
    select(2)
    seated({ right: 'unknown' })
    const prior = select(1, 'Enter')
    seated({ left: 'yes' })
    pointer(handle, 'pointerdown', 695, 82)
    pointer(handle, 'pointermove', 740, 80)
    assert.equal(table.dataset.planOverlay, 'drag')
    pointer(handle, 'pointercancel', 740, 80)
    assert.equal(table.dataset.planOverlay, 'on')
    assert.deepEqual(picked(), [1])
    assert.equal(bundlePart(ticket, 'plan-detail'), prior)
    seated({ left: 'yes' })
    select(2)
    seated({ left: 'yes', right: 'unknown' })
    handle.fire('click', { detail: 0 })
    assert.equal(table.dataset.planOverlay, 'off')
    assert.equal(caption(), '포개기')
    clear()
    seated()
    marks[1].fire('click')
    assert.ok(one('position').textContent.includes(os.label))
    assert.equal(bundleParts(one.host, 'plan-detail').length, 0)
  }
})

test('plan pairs open the measured occurrence despite swapped names and clear on time changes', t => {
  const { topic } = planOverlayFixture(t, { guestFirst: true })
  const [observed, plan] = topic.reader.timeline
  // A historical copy with the same clock is not the present measurement.
  const past = duplicatePlanFrame(topic.reader, observed)
  topic.reader.columns.find(c => c.slice === 'present').frames.pop()
  topic.reader.columns.find(c => c.slice === 'past').frames.push(past)
  topic.reader.timeline.unshift(topic.reader.timeline.pop())
  Object.assign(past, { slice: 'past', status: T.historical })
  const [device, system] = planExampleParts(observed)
  const [host, os, guest] = planExampleParts(plan)
  const name = device.label
  device.label = system.label
  system.label = name
  // Number equal siblings in this frame's order. Only the explicit pair
  // carries the observation, even when it now appears second.
  assert.equal(guest.placeOrdinal, 1)
  assert.equal(os.placeOrdinal, 2)
  plan.planPairs.reverse()
  const one = mountPinTopic(topic)
  for (const slice of ['present', 'past']) {
    showPlan(one)
    checkPlanOverlay(one, 'off')
    one('plan-handle').fire('click')
    assert.equal(bundlePart(planMark(one, guest), 'inscription').textContent, '1번째')
    assert.equal(bundlePart(planMark(one, os), 'inscription').textContent, '2번째')
    planMark(one, guest).fire('click')
    assert.equal(one('plan-detail').dataset.match, 'unknown')
    assert.equal(bundleParts(one('plan-detail'), 'evidence').length, 0)
    planMark(one, os).fire('click')
    assert.equal(one('plan-detail').dataset.match, 'yes')
    bundlePart(bundlePart(one('table'), 'plan-detail'), 'evidence').fire('click')
    const origin = one('origin')
    assert.equal(origin.hidden, false)
    assert.ok(origin.textContent.includes(system.label) && origin.textContent.includes(T.versionObserved))
    assert.ok(!origin.textContent.includes(T.modelObserved))
    one('origin-close').fire('click')
    one('time', n => n.dataset.readerKey === 'time:' + slice).fire('click')
    assert.equal(one('table').dataset.slice, slice)
    assertNoPlanHandle(one)
    assert.equal(bundleParts(one.host, 'plan-detail').length, 0)
  }
})

test('a plan distinguishes equal names under different devices by parent without inferring a match', t => {
  const { topic } = planOverlayFixture(t)
  const plan = topic.reader.timeline[1]
  const [host, os, guest] = planExampleParts(plan)
  // Only the two devices are siblings. Each has one OS with the same name.
  const other = { ...host, itemKey: host.itemKey + '-other', children: [guest] }
  host.children = [os]
  host.placeOrdinal = 1
  other.placeOrdinal = 2
  delete os.placeOrdinal
  delete guest.placeOrdinal
  guest.parentKey = other.itemKey
  guest.links = []
  plan.root.children.push(other)
  plan.parts.push(other)
  plan.byKey.set(other.itemKey, other)
  delete plan.planComparison
  delete plan.planPairs
  const one = mountPinTopic(topic)
  showPlan(one)
  for (const [device, system, parent] of [[host, os, '컴퓨터 · 1번째'], [other, guest, '컴퓨터 · 2번째']]) {
    if (device === other) planMark(one, other).fire('click')
    assertNoPlanHandle(one)
    assert.equal(bundlePart(planMark(one, device), 'inscription').textContent, parent)
    const mark = planMark(one, system)
    const name = bundlePart(mark, 'inscription').textContent
    assert.equal(name, system.label)
    assert.ok(mark.attrs['aria-label'].includes(system.label + ' · ' + parent))
    assert.equal(mark.dataset.planMatch, undefined)
    assert.ok(!historyElements(mark).some(n => n.tag === 'svg'))
  }
})

test('plan pairs with missing or repeated keys leave only the aggregate comparison', t => {
  const { topic } = planOverlayFixture(t)
  for (const key of ['absent', 'missing', 'planned', 'observed']) {
    const reader = structuredClone(topic.reader)
    const plan = reader.timeline[1]
    if (key === 'absent') delete plan.planPairs
    else if (key === 'missing') delete plan.planPairs[1].observed
    else plan.planPairs[1][key] = plan.planPairs[0][key]
    const one = mountPinTopic({ ...topic, reader })
    showPlan(one)
    one('plan-handle').fire('click')
    checkPlanOverlay(one, 'on')
    assert.equal(bundleParts(one('table'), 'plan-guide').length, 0)
    assert.ok(bundleParts(one('table'), 'mark').every(node => !node.dataset.planMatch && !node.dataset.registered))
    for (const name of ['plan-anchor', 'plan-link', 'plan-detail']) assert.equal(bundleParts(one('table'), name).length, 0)
  }
})

test('Firefox follows the practice plan guide and keeps the ticket in place across width changes', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-practice-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'plan.html')
  const result = spawnSync(process.execPath, [exporter, '--demo-plan', file], {
    cwd: dir, encoding: 'utf8', timeout: 15000, env: { HOME: dir, TMPDIR: dir, NODE_OPTIONS: '--max-old-space-size=832' },
  })
  assert.equal(result.status, 0, result.stderr)
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const center = async selector => {
        const point = await run(s => {
          const node = document.querySelector(s), r = node.getBoundingClientRect()
          const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
          return node.contains(document.elementFromPoint(x, y)) ? { x, y } : null
        }, selector)
        assert.ok(point, selector + ' must be reachable without scrolling')
        return point
      }
      const click = async selector => session.send('WebDriver:PerformActions', { actions: [
        { type: 'pointer', id: 'practice-mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pointerMove', origin: 'viewport', duration: 0, ...await center(selector) },
          { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
        ] },
      ] })
      // Measure in the resize task, before a transition can hide a clipped ticket.
      const fit = async width => assert.deepEqual(await run(w => {
        document.body.style.width = w + 'px'
        const table = document.querySelector('.egd-reader-table').getBoundingClientRect()
        const r = document.querySelector('.egd-reader-ticket').getBoundingClientRect()
        return [window.innerWidth, table.width, r.width > 0 && r.height > 0 && r.left >= table.left &&
          r.right <= table.right && r.top >= table.top && r.bottom <= table.bottom, window.scrollY]
      }, width), [728, width, true, 0])
      const check = async (mode, picked, seats) => assert.deepEqual(await run(() => [
        document.querySelector('.egd-reader-table').dataset.planOverlay,
        document.querySelector('.egd-reader-dial').getAttribute('aria-valuenow'),
        Array.from(document.querySelectorAll('.egd-reader-mark[data-registered="yes"]'), n => n.dataset.planMatch),
        Array.from(document.querySelectorAll('.egd-reader-mark[data-plan-picked="true"]'), n => n.dataset.planMatch),
        Array.from(document.querySelectorAll('[data-plan-seat]'), n => n.dataset.planSeat), window.scrollY,
      ]), [mode, '0', mode === 'on' ? ['yes', 'yes'] : [], picked, seats, 0])
      const paint = async on => assert.deepEqual(await run(active => {
        const visible = selector => {
          const node = document.querySelector(selector)
          return node.getClientRects().length > 0 && window.getComputedStyle(node).visibility === 'visible'
        }
        // Gecko serializes sRGB mixes as color(srgb ...) or rgb()/rgba().
        const rgb = color => (color.match(/[\d.]+/g) || []).slice(0, 3)
          .map(n => Number(n) / (color.startsWith('rgb') ? 255 : 1))
        const art = document.querySelector('.egd-reader-art')
        const layers = Array.from(art.querySelectorAll('.egd-reader-layer-face'), face => {
          const style = window.getComputedStyle(face)
          if (face.parentNode.dataset.registered === 'yes') return style.stroke === 'none' && 'joined'
          const [r, g, b] = rgb(style.stroke)
          return b > r && b > g && style.strokeWidth === '1px' && style.strokeDasharray === 'none' && 'plan'
        })
        const measured = document.querySelectorAll(active ? '.egd-reader-plan-anchor' : '.egd-reader-plan-imprint')
        const sheet = measured[0].ownerSVGElement
        return [visible('.egd-reader-plan-guide'), visible('.egd-reader-plan-underlay'),
          Math.round(sheet.getBoundingClientRect().left - art.getBoundingClientRect().left), layers,
          Array.from(measured, group => {
            const face = group.querySelector('.egd-reader-measure-face')
            const edge = group.querySelector('.egd-reader-measure-edge')
            const top = window.getComputedStyle(face).fill, side = window.getComputedStyle(edge).fill
            const [r, g, b] = rgb(top)
            return Math.min(r, g, b) > .8 && r >= b && side !== 'none' && top !== side &&
              edge.getBoundingClientRect().bottom > face.getBoundingClientRect().bottom
          })]
      }, on), [!on, on, on ? 0 : 48, on ? ['joined', 'joined', 'plan'] : ['plan', 'plan', 'plan'], [true, true]])
      const facts = () => run(() => {
        const node = document.querySelector('.egd-reader-notes .practice-facts')
        return node.getClientRects().length ? node.innerText : ''
      })
      const handle = '.egd-reader-plan-handle'
      const mark = match => '.egd-reader-mark[data-layer="virtual"][data-plan-match="' + match + '"]'
      await session.setViewport(728, 900)
      await session.navigate(pathToFileURL(file).href)
      // Use the rendered surfaces. A pale outline alone can look identical
      // to the measured sheet in a dark room while still passing paint().
      const night = async active => assert.deepEqual(await run(joined => {
        const q = s => document.querySelector('.egd-reader-' + s)
        const box = s => q(s).getBoundingClientRect()
        const layer = q('plan-base').querySelector('.egd-reader-layer-face')
        const planned = layer.getBoundingClientRect()
        const measured = document.querySelector((joined ? '.egd-reader-plan-anchor' : '.egd-reader-plan-imprint') +
          '[data-plan-role="shell"] .egd-reader-measure-face').getBoundingClientRect()
        const ink = window.getComputedStyle(q('mark[data-layer="physical"] .egd-reader-inscription')).color
        const rgba = color => (color.match(/[\d.]+/g) || []).map((n,i) => Number(n) / (i < 3 && color.startsWith('rgb') ? 255 : 1))
        const [r,g,b,a = 1] = rgba(window.getComputedStyle(layer).fill)
        const letters = rgba(ink).slice(0,3)
        return [
          joined ? letters.every(c => c < .4) : letters.every(c => c > .9) && b > r + .2 && b > g && a >= .8,
          !joined || ['x','y','width','height'].every(k => Math.abs(planned[k] - measured[k]) < 1),
          box('lower').right < planned.left && box('upper').right < box('mark[data-layer="virtual"] .egd-reader-inscription').left,
          box('plan-handle').left > box('lower').right && box('plan-caption').bottom <= planned.bottom + 1,
          document.querySelector('.practice-guide').getBoundingClientRect().top > measured.bottom,
        ]
      }, active), [true, true, true, true, true])
      await run(() => { document.documentElement.style.colorScheme = 'dark' })
      await fit(320)
      await night(false)
      await fit(728)
      await paint(false)
      await center(handle)
      await click('.practice-guide')
      assert.ok(await run(s => document.activeElement.matches(s), handle))
      await check('off', [], [])
      await session.pressKey('Enter')
      await check('on', [], [])
      await paint(true)
      await center(mark('unknown'))
      await click(mark('yes'))
      await check('on', ['yes'], ['yes'])
      assert.ok(await run(link => document.querySelector('.egd-reader-plan-proof').innerText.includes(link) &&
        document.querySelector('.egd-reader-plan-link[data-plan-picked="true"]').getClientRects().length > 0, T.link.runs_on))
      await fit(320)
      await night(true)
      await run(() => { document.documentElement.style.colorScheme = 'light' })
      await center(mark('yes'))
      await center('.egd-reader-plan-detail button')
      await click(mark('unknown'))
      await check('on', ['unknown'], ['yes', 'unknown'])
      assert.equal(await facts(), '')
      await click('.egd-reader-notes > summary')
      assert.match(await facts(), /같은 부품 2개, 같은 관계 1개/)
      await click(handle)
      await check('off', [], [])
      await paint(false)
      assert.equal(await facts(), '')
      assert.match(await run(() => document.querySelector('.practice-guide').innerText), /처음으로 돌아/)
      await fit(728)
      await click('[data-testid="ontology-reader-subject"][title="' + T.workspaceHooks + '"]')
      assert.equal(await run(() => document.querySelector('.egd-reader-table').dataset.presentation), 'workspace')
      await click('[data-testid="ontology-reader-practice-reset"]')
      await check('off', [], [])
      assert.match(await run(() => document.querySelector('.practice-guide').innerText), /포개/)
    }, { prefix: 'reader-practice-plan-' })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('private sequence drags the selected boundary and linked question in both directions only on release', async t => {
  const next = sequenceEntry(5000, sequenceEvents(5000))
  const source = sequenceEntry(3000, { nextSubmittedAt: next.submittedAt })
  const entries = [source, sequenceEntry(1000), sequenceEntry(7000), next]
  const view = openConversation(await workspaceFixture(t), { ...conversationTrace(), entries })
  const { control, stop, click, active } = view
  const rail = control('rail'), bead = control('bead')
  const box = rail.getBoundingClientRect()
  // Give the hanging bead room and use the positions assigned by the saved reader.
  rail.getBoundingClientRect = () => ({ ...box, height: 320, bottom: box.top + 320 })
  const center = node => ({
    x: box.left + parseFloat(node.style['--pin-x']), y: box.top + parseFloat(node.style['--pin-y']),
  })
  for (const node of view.stops()) node.getBoundingClientRect = () => {
    const { x, y } = center(node)
    return { left: x - 12, top: y - 12, width: 24, height: 24, right: x + 12, bottom: y + 12 }
  }
  rail.hasPointerCapture = id => rail.captured === id
  rail.releasePointerCapture = id => {
    assert.equal(rail.captured, id)
    rail.captured = null
  }
  const index = () => control('index').textContent
  const pull = (target, dx, dy = 0, end = 'pointerup') => {
    const { x, y } = center(target), before = index()
    rail.fire('pointerdown', { target, button: 0, isPrimary: true, pointerId: 7, clientX: x, clientY: y })
    pointer(rail, 'pointermove', x + dx, y + dy)
    assert.equal(rail.captured, 7)
    assert.equal(rail.dataset.held, 'true')
    assert.equal(index(), before)
    if (end === 'Escape') assert.equal(view.key('Escape').defaultPrevented, true)
    else pointer(rail, end, x + dx, y + dy)
    assert.equal(rail.dataset.held, 'false')
    assert.equal(rail.captured, null)
    if (end !== 'pointerup') pointer(rail, 'pointerup', x + dx, y + dy)
    if (target !== bead && (end === 'pointerup' || end === 'Escape')) target.fire('click', { detail: 1 })
  }
  click('next')
  click('next')
  const boundary = () => {
    assert.equal(index(), '3 / 4')
    assertConversationStops(view, [0, 1, 2, 3, 4], 4, '질문', 'boundary')
  }
  const question = () => {
    assert.equal(index(), '2 / 4')
    assertConversationStops(view, [0, 1, 2, 3, 4, 5, 6], 1, '질문', 'reply')
  }
  for (const fromBead of [true, false]) {
    for (const [direction, start, finish] of [[1, boundary, question], [-1, question, boundary]]) {
      start()
      const target = fromBead ? bead : stop(active()), home = center(bead)
      for (const [distance, dy, end] of [[43, 0], [-44, 0], [44, 25], [44, -25], [box.width, 0],
        [60, 0, 'Escape'], [60, 0, 'pointercancel'], [60, 0, 'lostpointercapture']]) {
        pull(target, direction * distance, dy, end)
        start()
        assert.deepEqual(center(bead), home)
      }
      pull(target, direction * (fromBead ? 44 : 60), direction * 24)
      finish()
    }
  }
  pull(stop(3), 44)
  boundary()
  // An ordinary drop on the delivery point still selects it on the same row.
  const from = center(stop(4)), to = center(stop(3))
  pull(stop(4), to.x - from.x, to.y - from.y)
  assert.equal(index(), '3 / 4')
  assert.equal(active(), 3)
  view.select(1)
  pull(stop(1), -44)
  assert.equal(index(), '3 / 4')
  assert.equal(active(), 1)
})

test('private sequence skips contradictory completion rows and breaks links across damaged questions', async t => {
  const f = await workspaceFixture(t)
  const next = sequenceEntry(5000)
  const source = sequenceEntry(3000, { nextSubmittedAt: next.submittedAt })
  for (const damaged of [
    { ...sequenceEntry(4000), origin: 't3Completion' },
    { ...source, receivedAt: 'invalid-canary' },
    { ...next, preparedAt: conversationTime(5021) },
    { ...sequenceEntry(4000), included: 6 },
  ]) {
    const entries = [source, damaged, next]
    const view = openConversation(f, { ...conversationTrace(), entries })
    assertConversationPrivate(view.html, f)
    assert.equal(view.control('index').textContent, '1 / 2')
    assert.match(view.control('evidence').textContent, /호스트 제출 기록 · 2025\.03\.04 14:06:12\.143/)
    view.click('next')
    assert.equal(view.control('index').textContent, '2 / 2')
    assertConversationStops(view, [0, 1, 2, 3], 3)
    assert.match(view.control('evidence').textContent, /호스트 제출 기록 · 2025\.03\.04 14:06:10\.143/)
    assert.doesNotMatch(view.control('evidence').textContent, /다음 입력 ·/)
    view.select(4)
    view.key('ArrowRight')
    assert.equal(view.control('index').textContent, '2 / 2')
    assert.equal(view.active(), 5)
  }
})

test('saved conditions show only the choices recorded for this input and fold when leaving it', async t => {
  const f = await workspaceFixture(t)
  const ms = Date.parse('2026-12-27T14:59:58.123Z') - Date.parse(first)
  const entries = [
    { ...sequenceEntry(ms), saved: { at: conversationTime(ms + 5), deadline: '2026-12-28T00:00:00.000Z', tier: 'standard' } },
    { ...sequenceEntry(4000), saved: { at: conversationTime(4010), tier: 'fast' } },
    { ...sequenceEntry(3000), saved: { at: conversationTime(3000), deadline: 'withdraw', tier: 'withdraw' } },
    { ...sequenceEntry(2000), saved: { at: conversationTime(2005), deadline: conversationTime(2000 + 30 * 86400000) } },
    sequenceEntry(1000),
  ]
  const view = openConversation(f, { ...conversationTrace(), entries })
  const { one, click, control, select, active, key } = view
  assertConversationPrivate(view.html, f)
  const record = control('record'), slip = control('slip'), saved = control('saved')
  assert.equal(record.parentNode, one('conversation'))
  assert.equal(record.nextElementSibling, control('rail'))
  assert.equal(control('rail').nextElementSibling, control('finding'))
  assert.equal(record.style['--egd-input-x'], view.stop(1).style['--pin-x'])
  assert.deepEqual(record.children.map(n => n.tag), ['button', 'p'])
  for (const [node, tag, name] of [[record, 'div', 'record'], [slip, 'button', 'slip'], [saved, 'p', 'saved']]) {
    assert.equal(node.tag, tag)
    assert.equal(node.attrs.class, 'egd-reader-conversation-' + name)
  }
  const expanded = open => {
    assert.equal(slip.attrs['aria-expanded'], String(open))
    assert.equal(saved.hidden, !open)
  }
  const choices = (...values) => {
    assert.equal(record.hidden, false)
    expanded(false)
    assert.deepEqual(slip.children.map(n => [n.tag, n.attrs.class, n.textContent]).sort(),
      values.map(text => ['span', 'egd-reader-conversation-' + (text.startsWith('마감') ? 'limit' : 'tier'), text]).sort())
  }
  choices('마감 12.28 09:00', '속도 Standard')
  const initial = active()
  click('slip')
  expanded(true)
  assert.match(saved.textContent, /23:59:58\.128 저장/)
  assert.match(control('evidence').textContent, /지시 저장 · 2026\.12\.27 23:59:58\.128/)
  assert.match(saved.textContent, /알 수 없|확인할 수 없|확인되지 않|별도 확인|미확인/)
  assert.doesNotMatch(saved.textContent, /마감 12\.28|속도 Standard/)
  assert.equal(active(), initial)
  select(1)
  expanded(false)
  click('slip')
  click('wiki')
  click('tab')
  expanded(false)
  assert.equal(active(), 1)
  click('slip')
  key('ArrowDown')
  choices('속도 Fast')
  click('next')
  choices('마감 철회', '속도 철회')
  click('next')
  choices('마감 04.03 14:06')
  click('slip')
  click('next')
  assert.equal(record.hidden, true)
  assert.equal(record.textContent, '')
})

test('saved conditions respond to the slip keys and commit a vertical pull only from 32 pixels', async t => {
  const row = sequenceEntry(3000)
  row.saved = { at: row.at, tier: 'standard' }
  const { control, active, click } = openConversation(await workspaceFixture(t), { ...conversationTrace(), entries: [row] })
  const record = control('record'), slip = control('slip'), saved = control('saved')
  const initial = active()
  const pull = (dy, end = 'pointerup') => {
    const hidden = saved.hidden
    pointer(slip, 'pointerdown', 250, 240)
    pointer(slip, 'pointermove', 250, 240 + dy)
    assert.equal(record.dataset.pull, dy > 0 ? 'open' : 'close')
    assert.ok(Math.abs(parseFloat(record.style['--egd-slip-pull'])) > 0)
    assert.equal(saved.hidden, hidden)
    pointer(slip, end, 250, 240 + dy)
    assert.equal(record.dataset.pull, undefined)
    assert.equal(saved.hidden, end === 'pointerup' && Math.abs(dy) >= 32 ? !hidden : hidden)
  }
  pull(31)
  pull(40, 'pointercancel')
  pull(40, 'lostpointercapture')
  pull(32)
  pull(-31)
  pull(-32)
  for (const [key, open] of [['ArrowDown', true], ['ArrowUp', false], ['Enter', true], ['Escape', false], [' ', true]]) {
    const event = slip.fire('keydown', key)
    if (!event.defaultPrevented && (key === 'Enter' || key === ' ')) click('slip')
    assert.equal(saved.hidden, !open, key)
    assert.equal(slip.attrs['aria-expanded'], String(open), key)
    assert.equal(active(), initial)
  }
})

test('saved conditions stay with distinct receipts even when the host submitted two inputs in one millisecond', async t => {
  const row = sequenceEntry(3000)
  const first = { ...row, saved: { at: conversationTime(3002), tier: 'standard' } }
  const second = { ...row, receivedAt: conversationTime(3031), saved: { at: conversationTime(3003), tier: 'fast' } }
  const view = openConversation(await workspaceFixture(t), { ...conversationTrace(), entries: [first, second] })
  const recordedTier = () => view.control('slip').textContent
  assert.equal(recordedTier(), '속도 Standard')
  view.click('next')
  assert.equal(recordedTier(), '속도 Fast')
  view.click('previous')
  assert.equal(recordedTier(), '속도 Standard')
})

test('saved conditions omit the entire record from the HTML on invalid values, timing or ambiguous submission', async t => {
  const f = await workspaceFixture(t), row = sequenceEntry(3000)
  const saved = { at: conversationTime(3005), deadline: conversationTime(5000), tier: 'fast' }
  const render = entries => renderWikiConversationSnapshot({ ...f, trace: { ...conversationTrace(), entries } })
  const clean = render([row])
  for (const invalid of [
    { extra: 'private-canary' }, { tier: 'Fast' }, { at: saved.at.replace('Z', '+00:00') },
    { at: conversationTime(2999) }, { at: conversationTime(3011) }, { deadline: saved.at },
    { deadline: saved.deadline.replace('Z', '+00:00') }, { deadline: conversationTime(3001 + 30 * 86400000) },
  ]) assert.ok(render([{ ...row, saved: { ...saved, ...invalid } }]) === clean, JSON.stringify(invalid))
  for (const entries of [[{ ...row, status: 'prepared' }], [{ ...row, status: 'host' }],
    [{ ...row, preparedAt: conversationTime(3021) }], [{ ...row, receivedAt: conversationTime(3019) }],
    [row, { ...row, at: conversationTime(3001) }]]) {
    assert.ok(render(entries.map(entry => ({ ...entry, saved }))) === render(entries))
  }
})

test('offline sibling ordinals keep each shared OS observation reachable by its displayed number', t => {
  const f = fixture(t)
  f.save(store => {
    const binding = { root: f.root }
    const observe = (feature, target, layer, version) => store.recordCapability({
      expectedGraphHash: store.status().graphHash,
      record: { provider: 'apple', feature, target, layer, version, environment: 'device', aspect: 'presence',
        kind: 'observation', source: 'device', state: 'yes', timeSlice: 'present', at: first, sourceHash: 'a'.repeat(64) },
    }, binding).id
    const host = observe('computer', 'mac15-4', 'physical', 'unversioned')
    const os = observe('operating-system', 'macos', 'virtual', '14.3')
    store.recordCapabilitySnapshot({
      subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice: 'present',
      expectedGraphHash: store.status().graphHash,
      parts: [{ key: 'host-canary', evidenceId: host },
        ...['red-canary', 'green-canary', 'blue-canary'].map(key => ({ key, parentKey: 'host-canary', evidenceId: os }))],
    }, binding)
  })
  const html = renderWikiReaderSnapshot(f)
  assert.ok(!html.includes(f.dir))
  assert.doesNotMatch(html, /canary|capability-evidence\.|[a-f0-9]{32}|evidenceId|sourceHash/)
  const one = openSnapshot(html)
  const parts = topics(html)[0].frames[0].rows.slice(1)
  const systems = layerButtons(one, parts).slice(1)
  const names = ['macOS 14.3 · 1번째', 'macOS 14.3 · 2번째', 'macOS 14.3 · 3번째']
  assert.deepEqual(systems.map(node => bundlePart(node, 'inscription').textContent), ['1번째', '2번째', '3번째'])
  systems.forEach((node, i) => assert.ok(node.attrs['aria-label'].includes(names[i])))
  const destination = card => bundlePart(card, 'destination').textContent
  const selected = () => one('part', node => node.attrs['aria-pressed'] === 'true').dataset.readerKey
  systems[0].fire('click')
  assert.equal(selected(), systems[0].dataset.readerKey)
  for (const [from, to] of [[1, 2], [2, 1], [1, 3]]) {
    one('other').fire('click')
    assert.deepEqual(one.all('postcard').map(destination).sort(), names.filter((_, i) => i + 1 !== from))
    const card = one('postcard', node => destination(node) === names[to - 1])
    assert.ok(card.attrs['aria-label'].includes(names[to - 1]))
    card.fire('click')
    assert.equal(selected(), systems[to - 1].dataset.readerKey)
  }
})

function macLayerSnapshot(root, version, calls = []) {
  return renderLocalMacSnapshot({
    root, platform: 'darwin',
    run(file, args) {
      calls.push([file, ...args])
      return file === '/usr/sbin/sysctl' ? 'Mac17,2\n' : version
    },
  })
}

test('the local Mac snapshot opens both captured layers offline without a live probe or editing controls', async t => {
  const f = fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(first) })
  const calls = []
  const render = version => macLayerSnapshot(f.root, version, calls)
  const html = await render('26.6.2\n')
  assert.deepEqual(calls.toSorted(), [['/usr/bin/sw_vers', '-productVersion'], ['/usr/sbin/sysctl', '-n', 'hw.model']])
  assertConversationPrivate(html, f)
  assert.doesNotMatch(html, /EGDESK_|sourceHash|wikiWorkspace|evidenceId|agentProfileId|payload_json|mountConversationTrace/)
  assert.doesNotMatch(html, /projectLocalMac|sysctl|sw_vers|hw\.model|child_process|execFile|openOntologyStore|writeFile|localStorage|indexedDB/)
  assert.doesNotMatch(html, /<(?:form|input|select|textarea)\b|\bcontenteditable\b/i)

  const data = topics(html)
  assert.equal(data.length, 1)
  assert.equal(data[0].frames.length, 1)
  const [frame] = data[0].frames
  assert.deepEqual([frame.slice, frame.status, frame.at], ['present', T.observed, Date.parse(first)])
  const [root, host, os] = frame.rows
  assert.deepEqual(frame.rows.map(row => row.parentKey), [null, root.itemKey, host.itemKey])
  assert.deepEqual([host, os].map(row => [row.label, row.layer, row.proof.at]), [
    [T.machine('Mac17,2'), 'physical', first], [T.os('26.6.2'), 'virtual', first],
  ])

  const one = openSnapshot(html, { offline: '층을 아래로 끌어 탁자에 놓아 보세요' })
  assert.equal(one('table').dataset.capture, 'true')
  assert.equal(one('summary').textContent, T.capturedAt(frame.time))
  for (const control of ['time', 'layers', 'home', 'position']) assert.equal(one.all(control).length, 0)
  for (const [index, part, result] of [[0, host, T.modelObserved], [1, os, T.versionObserved]]) {
    layerButtons(one, [host, os])[index].fire('click')
    assert.ok(one('position').textContent.includes(T.atCapture))
    assert.ok(one('position').textContent.includes(part.label))
    one('evidence').fire('click')
    const origin = one('origin')
    assert.equal(origin.hidden, false)
    for (const text of [part.label, result, T.proofSource.device, T.observationTime, frame.time]) {
      assert.ok(origin.textContent.includes(text), text)
    }
    assert.ok(!historyElements(one.host).some(node => ['input', 'form', 'select', 'textarea'].includes(node.tag)
      || Object.hasOwn(node.attrs, 'contenteditable')))
    one('origin-close').fire('click')
  }
  assert.equal(calls.length, 2)
  await assert.rejects(render('26.6.2\nprivate-canary\n'), { message: 'HOST_OBSERVATION_UNAVAILABLE' })
  assert.deepEqual(readdirSync(f.root), [])
  assert.deepEqual(readdirSync(f.folder), [])
})

// Use the saved mark positions in the scene's 800 x 540 coordinate space.
function measureLayerScene(one) {
  const plane = bundlePart(one('table'), 'plane')
  const box = { left: 0, top: 0, width: 800, height: 540 }
  Object.assign(plane, { isConnected: true, clientWidth: box.width, getClientRects: () => [box], getBoundingClientRect: () => box })
  for (const mark of one.all('part')) mark.getBoundingClientRect = () => {
    const width = parseFloat(mark.style.width) * 8, height = parseFloat(mark.style.height) * 5.4
    return { width, height, left: parseFloat(mark.style.left) * 8 - width / 2, top: parseFloat(mark.style.top) * 5.4 - height / 2 }
  }
  // The names of the layers, and the one name of several siblings, stand on the planes beside the parts.
  for (const name of [...bundlePart(plane, 'strata').children, ...bundleParts(plane, 'place-group')]) name.getBoundingClientRect = () =>
    ({ width: 30, height: 16, left: parseFloat(name.style.left) * 8 - 15, top: parseFloat(name.style.top) * 5.4 - 8 })
}

function checkLayerTies(one, focus, ...links) {
  const plane = bundlePart(one('table'), 'plane'), art = bundlePart(plane, 'art')
  const peers = new Map(links.map(([part, kind]) => [planMark(one, part), kind]))
  const active = focus && planMark(one, focus)
  for (const [i, mark] of one.all('part').entries()) {
    const piece = art.querySelector(mark.dataset.role === 'shell' ? '.egd-reader-plan-base' : '[data-prop="' + i + '"]')
    const kind = peers.get(mark)
    assert.equal(piece.tag, 'g')
    for (const node of [mark, piece]) {
      assert.equal(node.dataset.relate, mark === active ? 'focus' : kind ? 'peer' : undefined)
      if (kind) assert.deepEqual(node.dataset.kinds.split(' ').sort(), [...new Set(['contains', kind])].sort())
      else assert.equal(node.dataset.kinds, undefined)
    }
  }
  const paths = one.all('tie')
  assert.deepEqual(paths.map(n => [n.dataset.kind, n.dataset.direction]).sort(), links.map(([, k, d]) => [k, d]).sort())
  // At rest the planes carry no words. A piece that is pointed at or chosen has one on every line.
  const words = one.all('relation-word')
  assert.deepEqual(bundleParts(plane, 'relation-word'), words)
  assert.deepEqual(words.map(n => n.textContent), paths.map(n => n.dataset.kind === 'contains' ? '구성' : T.link[n.dataset.kind]))
  if (!links.length) return
  for (const [peer, kind] of peers) {
    const label = kind === 'contains' ? '구성' : T.link[kind]
    for (const mark of [active, peer]) assert.ok(mark.attrs['aria-description']?.includes(label), label)
  }
  for (const kind of ['runs_on', 'implemented_by']) {
    assert.equal(active.attrs['aria-description'].includes(T.link[kind]), links.some(([, k]) => k === kind))
  }
  const ties = bundlePart(plane, 'ties')
  assert.equal(ties.tag, 'svg')
  assert.deepEqual(bundleParts(ties, 'tie'), paths)
  assert.ok(paths.every(n => n.tag === 'path' && /^M/.test(n.attrs.d) && !/NaN|Infinity/.test(n.attrs.d)))
  assert.ok(!historyElements(ties).some(n => n.tag === 'text'))
  assert.doesNotMatch(JSON.stringify(historyElements(plane).map(n => n.dataset)), /canary|capability-evidence\.|evidenceId|sourceHash|[a-f0-9]{32}/)
}

function checkLayerPerspective(one, pov) {
  const plane = bundlePart(one('table'), 'plane'), scene = one('perspective')
  assert.ok(bundlePart(plane, 'perspective') === scene)
  assert.equal(scene.tag, 'svg')
  assert.equal(scene.dataset.pov, pov)
  assert.equal(bundleParts(plane, 'relation-word').length, one.all('tie').length)
  const center = one.all('sheet').filter(n => n.dataset.position === 'center')
  assert.deepEqual(center.map(n => n.dataset.layer).sort(), ['physical', 'virtual'])
  const corners = layer => {
    const sheet = center.find(n => n.dataset.layer === layer)
    assert.ok(historyElements(scene).includes(sheet))
    assert.equal(sheet.tag, 'polygon')
    assert.equal(sheet.dataset.slice, 'present')
    const points = sheet.attrs.points.trim().split(/\s+/).map(pair => pair.split(',').map(v => v ? Number(v) : NaN))
    assert.equal(points.length, 4)
    assert.ok(points.every(p => p.length === 2 && p.every(Number.isFinite)))
    const [[left, back], [right, backRight], [nearRight, front], [nearLeft, frontLeft]] = points
    assert.equal(back, backRight)
    assert.equal(front, frontLeft)
    assert.ok(back < front && nearLeft < left && left < right && right < nearRight)
    return points
  }
  const upper = corners('virtual'), lower = corners('physical')
  // The same stack is translated in depth. Both rims remain exposed.
  const depth = lower[0][1] - upper[0][1]
  assert.ok(depth > 0 && depth < (upper[3][1] - upper[0][1]) / 2)
  for (const [i, [x, y]] of upper.entries()) {
    assert.equal(lower[i][0], x)
    assert.ok(Math.abs(lower[i][1] - y - depth) < 0.01)
  }
  return { upper, lower }
}

test('offline layer relations keep selection and move both surfaces with the POV in captured and measured parts', async t => {
  const mac = await macLayerSnapshot(fixture(t).root, '26.6.2\n')
  const measured = pinObservationFixture(t, [{ timeSlice: 'present', osAt: last, pluginAt: last }])
  for (const [html, offline] of [[mac, '층을 아래로 끌어 탁자에 놓아 보세요'], [measured.html]]) {
    const one = openLayerSnapshot(html, offline)
    const parts = topics(html)[0].frames[0].rows.slice(1)
    const host = parts.find(p => p.layer === 'physical'), os = parts.find(p => p.parentKey === host.itemKey)
    const child = parts.find(p => p.parentKey === os.itemKey)
    const initial = checkLayerPerspective(one, 'virtual')
    planMark(one, host).fire('click')
    const physicalView = checkLayerPerspective(one, 'physical')
    // Moving down one depth step brings the whole lower face into the former upper position.
    assert.deepEqual(physicalView.lower, initial.upper)
    measureLayerScene(one)
    assert.equal(planMark(one, host).dataset.relate, 'focus')
    const system = planMark(one, os)
    for (const [start, end] of [['pointerenter', 'pointerleave'], ['focus', 'blur']]) {
      system.fire(start)
      checkLayerTies(one, os, [host, 'contains', 'in'], ...(child ? [[child, 'contains', 'out']] : []))
      assert.equal(planMark(one, host).attrs['aria-pressed'], 'true')
      system.fire(end)
      checkLayerTies(one, host, [os, 'contains', 'out'])
    }
    system.fire('click')
    assert.deepEqual(checkLayerPerspective(one, 'virtual'), initial)
  }
})

test('offline layer relations distinguish the two identically named practice parts before comparison', () => {
  const html = renderWikiReaderDemo('plan'), one = openLayerSnapshot(html)
  const [host, os, guest] = planExampleParts(topics(html).find(t => t.label === '계획과 실측').frames[1])
  assert.equal(one('table').dataset.planOverlay, 'off')
  assert.equal(os.label, guest.label)
  measureLayerScene(one)
  for (const [part, kind] of [[os, 'runs_on'], [guest, 'implemented_by']]) {
    planMark(one, part).fire('pointerenter')
    checkLayerTies(one, part, [host, kind, 'out'])
    planMark(one, part).fire('pointerleave')
    checkLayerTies(one)
  }
  planMark(one, host).fire('focus')
  checkLayerTies(one, host, [os, 'runs_on', 'in'], [guest, 'implemented_by', 'in'])
  planMark(one, host).fire('blur')
  checkLayerTies(one)
})

test('a part that slides under a resting pointer is not pointed at, and a plan taken off leaves nothing lit', () => {
  const html = renderWikiReaderDemo('plan'), one = openLayerSnapshot(html)
  const [host, os] = planExampleParts(topics(html).find(t => t.label === '계획과 실측').frames[1])
  measureLayerScene(one)
  let reader = one('table')
  while (reader.dataset.testid !== 'ontology-reader') reader = reader.parentNode
  const handle = one('plan-handle'), system = planMark(one, os), resting = { screenX: 420, screenY: 260 }
  reader.fire('pointermove', resting)
  for (const mode of ['on', 'off']) {
    handle.fire('click')
    assert.equal(one('table').dataset.planOverlay, mode)
    system.fire('pointerenter', resting)
    checkLayerTies(one)
    assert.equal(one('table').dataset.pointing, undefined)
  }
  // The first move on it points at it, and so does coming from elsewhere.
  system.fire('pointermove', { screenX: 423, screenY: 260 })
  checkLayerTies(one, os, [host, 'runs_on', 'out'])
  system.fire('pointerleave')
  checkLayerTies(one)
  system.fire('pointerenter', { screenX: 460, screenY: 260 })
  checkLayerTies(one, os, [host, 'runs_on', 'out'])
  system.fire('pointerleave')
  // What was pointed at before the plan was laid on does not come back with the plan.
  system.fire('focus')
  checkLayerTies(one, os, [host, 'runs_on', 'out'])
  handle.fire('click')
  handle.fire('click')
  assert.equal(one('table').dataset.planOverlay, 'off')
  checkLayerTies(one)
})

function workspacePlanes(one, slice, pov) {
  const field = one('field'), scene = one('perspective')
  assert.equal(one('table').dataset.presentation, 'workspace')
  assert.equal(one('table').dataset.slice, slice)
  assert.ok(field.attrs.class.split(' ').includes('egd-cut-field'))
  assert.ok(bundlePart(field, 'perspective') === scene)
  assert.equal(scene.tag, 'svg')
  assert.equal(scene.dataset.pov, pov)
  const center = one.all('sheet').filter(n => n.dataset.position === 'center')
  assert.deepEqual(center.map(n => n.dataset.layer).sort(), ['physical', 'virtual'])
  for (const sheet of center) {
    assert.ok(historyElements(scene).includes(sheet) && sheet.tag === 'polygon' && sheet.attrs.points)
    assert.equal(sheet.dataset.slice, slice)
  }
  return Object.fromEntries(center.map(n => [n.dataset.layer, n.attrs.points]))
}

function checkWorkspacePeers(one, focus, ...peers) {
  const part = role => tracePiece(one, role)
  for (const node of one.all('part')) {
    const { role, relate, kinds } = node.dataset
    assert.ok(node.attrs.class.split(' ').includes('egd-cut-piece'))
    assert.equal(relate, role === focus ? 'focus' : peers.includes(role) ? 'peer' : undefined, role)
    assert.equal(kinds, peers.includes(role) ? 'contains' : undefined, role)
    assert.doesNotMatch(node.attrs['aria-description'] ?? '', /실행 환경|구현 수단/)
  }
  const lit = one.all('joint-path').filter(n => n.dataset.axis !== 'time' && n.dataset.bright === 'true')
  assert.deepEqual(lit.map(n => n.dataset.axis).sort(),
    peers.map(role => part(role).dataset.layer === part(focus).dataset.layer ? 'local' : 'layer').sort())
  assert.equal(bundleParts(one('field'), 'relation-word').length, 0)
}

test('offline workspace layers follow direct neighbours, clear stale focus and return after both comparisons', async t => {
  const { one: saved, part } = await workProfile(t)
  const practice = openSnapshot(renderWikiReaderDemo())
  practice('history-receipt').fire('click')
  assertComparison(practice, 'receipt')
  for (const one of [saved, practice]) {
    const initial = workspacePlanes(one, 'present', 'virtual')
    const system = tracePiece(one, 'os')
    system.fire('pointerenter')
    checkWorkspacePeers(one, 'os', 'host', 'codex', 'antigravity', 'list')
    system.fire('pointerleave')
    checkWorkspacePeers(one)

    const compare = (toggle, mode, pov, before) => {
      toggle()
      assert.equal(one('table').dataset[mode], 'true')
      for (const name of ['perspective', 'sheet', 'joint-path']) assert.equal(one.all(name).length, 0, name)
      toggle()
      assert.equal(one('table').dataset[mode], 'false')
      assert.deepEqual(workspacePlanes(one, 'present', pov), before)
    }
    compare(() => tracePiece(one, 'activation').fire('click'), 'layered', 'virtual', initial)
    tracePiece(one, 'host').fire('click')
    const physical = workspacePlanes(one, 'present', 'physical')
    assert.notEqual(physical.physical, initial.physical)
    assert.notEqual(physical.virtual, initial.virtual)
    assert.equal(physical.physical, initial.virtual)
    checkWorkspacePeers(one, 'host', 'os')

    // The host has an explicit continuation. The temporary OS highlight does not.
    const selected = tracePiece(one, 'host').dataset.readerKey
    tracePiece(one, 'os').fire('pointerenter')
    one('dial').fire('keydown', 'Home')
    workspacePlanes(one, 'past', 'physical')
    assert.notEqual(tracePiece(one, 'host').dataset.readerKey, selected)
    checkWorkspacePeers(one, 'host', 'os')
    one('dial').fire('keydown', 'End')
    assert.equal(tracePiece(one, 'host').dataset.readerKey, selected)
    checkWorkspacePeers(one, 'host', 'os')
    compare(() => one('match').fire('click'), 'joined', 'physical', physical)
  }

  // Approval has no earlier observation. Change time while the OS is still under the pointer.
  part('approval').fire('click')
  part('os').fire('pointerenter')
  checkWorkspacePeers(saved, 'os', 'host', 'codex', 'antigravity', 'list')
  saved('dial').fire('keydown', 'Home')
  workspacePlanes(saved, 'past', 'virtual')
  assert.deepEqual(saved.all('part').map(n => n.dataset.role).sort(), ['antigravity', 'codex', 'host', 'os'])
  checkWorkspacePeers(saved)
  part('os').fire('pointerenter')
  checkWorkspacePeers(saved, 'os', 'host', 'codex', 'antigravity')
})

test('workspace drill-down keeps only the current branch in both readers', async t => {
  const { topic, html } = pinProjections(await workspaceFixture(t))
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    const piece = role => tracePiece(one, role)
    const check = (expected, bridges) => {
      assert.deepEqual(one.all('part').map(n => n.dataset.role).sort(), expected)
      assert.equal(one.all('joint-path').filter(n => n.dataset.axis === 'layer').length, bridges)
      assert.equal(one.all('wing').filter(n => n.dataset.slice === 'future').length, 0)
      assert.equal(one.all('sheet').filter(n => n.dataset.slice === 'future').length, 0)
      assert.equal(one.all('drill').length, 0)
    }
    piece('host').fire('click')
    one('drill').fire('click')
    check(['host', 'os'], 1)
    const host = workspacePlanes(one, 'present', 'physical')
    const wings = () => one.all('wing').filter(n => n.dataset.kind === 'part').map(n => n.textContent)
    const initialWings = wings()
    assert.equal(initialWings.length, 2)
    piece('os').fire('click')
    check(['antigravity', 'codex', 'list', 'os'], 0)
    const system = workspacePlanes(one, 'present', 'virtual')
    assert.equal(host.physical, system.virtual)
    piece('list').fire('click')
    check(['activation', 'approval', 'list'], 0)
    assert.deepEqual(wings(), [])
    one('table').fire('keydown', 'Escape')
    assert.deepEqual(workspacePlanes(one, 'present', 'virtual'), system)
    check(['antigravity', 'codex', 'list', 'os'], 0)
    one('back').fire('click')
    check(['host', 'os'], 1)
    assert.deepEqual(wings(), initialWings)
    assert.deepEqual(workspacePlanes(one, 'present', 'physical'), host)
  }
})

test('a carried device reading keeps its observation time when entering the next configuration', t => {
  const { topic, html } = pinObservationFixture(t, [
    { timeSlice: 'present', osAt: first },
    { timeSlice: 'present', osAt: new Date(Date.parse(last) + 86_400_000).toISOString() },
  ])
  const device = frame => frame.parts.find(part => part.layer === 'physical').proof
  const [previous, current] = topic.reader.timeline
  assert.equal(device(previous).observationKey, device(current).observationKey)
  assert.notEqual(device(current).clock, current.time)
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    one('part', n => n.dataset.layer === 'physical').fire('click')
    one('drill').fire('click')
    const stamp = bundlePart(one('position'), 'stamp').textContent
    assert.ok(stamp.includes(device(previous).clock))
    assert.ok(!stamp.includes(current.time))
  }
})

test('offline time path', t => {
  const { html, saved } = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first },
    { timeSlice: 'present', osAt: new Date(Date.parse(last) - 1).toISOString() },
    { timeSlice: 'present', osAt: last },
  ])
  assert.doesNotMatch(html, /canary|ontology\.sqlite|EGDESK_|wikiWorkspace|capability-evidence\.|evidenceId|sourceHash|[a-f0-9]{32}/)
  const [past, middle, now] = saved.frames
  assertPinRelation(past, middle, 'host', 'reconfigured_as')
  assertPinRelation(middle, now, 'host', 'continues_as')
  assertPinRelation(past, middle, 'os', 'continues_as')
  assertPinRelation(middle, now, 'os', 'continues_as')

  for (const role of ['host', 'os']) {
    const one = openSnapshot(html)
    const row = index => saved.frames[index].rows.find(part => part.proof?.role === role)
    // All three labels and displayed clocks coincide. Check the actual occurrence.
    const selected = index => {
      assert.equal(one('dial').attrs['aria-valuenow'], String(index))
      const pressed = one('part', node => node.attrs['aria-pressed'] === 'true')
      assert.equal(pressed.dataset.readerKey, 'part:' + row(index).itemKey)
      assert.equal(pressed.dataset.layer, row(index).layer)
    }
    one('part', node => node.dataset.layer === row(2).layer).fire('click')
    selected(2)
    for (const [key, destination, steps] of [
      ['Home', 0, ['구성 변경', '이어짐']],
      ['End', 2, ['구성 변경', '이어짐']],
    ]) {
      one('dial').fire('keydown', key)
      selected(destination)
      const journey = one('journey')
      if (role === 'host') {
        assert.deepEqual(journey.textContent.match(/이어짐|구성 변경/g), steps)
      } else {
        assert.ok(journey.textContent.includes(T.pinSystemGap))
        for (const claim of [T.pinSystemLink, T.pinDeviceLink, T.traceContinued]) {
          assert.ok(!journey.textContent.includes(claim), claim)
        }
      }
      const waypoint = one('waypoint')
      assert.ok(historyElements(journey).includes(waypoint))
      waypoint.fire('click')
      selected(1)
      one('journey-back').fire('click')
      selected(destination)
      one('evidence').fire('click')
      const origin = one('origin')
      assert.equal(origin.hidden, false)
      assert.ok(origin.textContent.includes(row(destination).label))
      assert.ok(origin.textContent.includes(T.proofSource.device))
      one('origin-close').fire('click')
    }
  }
})

const moveHostA = { key: 'host-a', target: 'mac15-4', hash: 'a' }
const moveHostB = { key: 'host-b', target: 'mac17-2', hash: 'b' }

function parentMoveFixture(t, before = [moveHostA, moveHostB], after = before) {
  const f = fixture(t)
  f.save(store => {
    const capture = (timeSlice, at, hosts, parentKey, continuesFrom) => {
      const base = { provider: 'apple', kind: 'observation', source: 'device', environment: 'device',
        aspect: 'presence', state: 'yes', timeSlice, at }
      const host = ({ key, target, hash, feature = 'computer' }) => ({ key, observation: { ...base, target, feature,
        layer: 'physical', version: 'unversioned', sourceHash: hash.repeat(64) } })
      return store.recordCapabilitySnapshot({
        subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice,
        continuesFrom, expectedGraphHash: store.status().graphHash,
        parts: [...hosts.map(host),
          { key: 'os', parentKey, observation: { ...base, target: 'macos', feature: 'operating-system',
            layer: 'virtual', version: '14.3', sourceHash: 'c'.repeat(64) } }],
      }, { root: f.root })
    }
    const prior = capture('past', first, before, 'host-a')
    capture('present', last, after, 'host-b', prior.snapshotId)
  })
  return pinProjections(f)
}

test('Parent move keeps the OS continuation and reports its change of host in the public and saved reader', t => {
  const { graph, topic, saved, html } = parentMoveFixture(t)
  const part = (slice, role) => graph.occurrences.find(o => o.timeSlice === slice && o.role === role)
  assert.equal(part('past', 'os').parentRef, part('past', 'host-a').refId)
  assert.equal(part('present', 'os').parentRef, part('present', 'host-b').refId)
  for (const role of ['host-a', 'host-b', 'os']) {
    const from = part('past', role).refId, to = part('present', role).refId
    assert.deepEqual(graph.referenceEdges.filter(e => e.sourceRef === from && e.targetRef === to)
      .map(e => e.relation), ['continues_as'], role)
  }
  for (const frames of [topic.reader.timeline, saved.frames]) {
    assertPinRelation(frames[0], frames[1], 'os', 'continues_as')
    assert.deepEqual(frames.map(frame => {
      const parts = frame.parts ?? frame.rows
      const os = parts.find(p => p.proof?.role === 'os')
      return parts.find(p => p.itemKey === os.parentKey).label
    }), [T.machine('Mac15,4'), T.machine('Mac17,2')])
  }
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    one('appearance').fire('click')
    const diff = bundlePart(one.host, 'changes').textContent
    assert.match(diff, /위치 이동/)
    assert.ok(diff.includes(T.os('14.3')))
    assert.ok(!diff.includes(T.noChanges))
  }
})

test('Parent move is not inferred from a renamed OS with an explicit continuation to its next version', t => {
  // The same OS role and digest continue as the parent of the plugin in both records.
  const { topic, saved, html } = pinObservationFixture(t, [
    { timeSlice: 'past', hostHash: 'a', version: '14.1', osAt: first, pluginAt: first },
    { timeSlice: 'present', hostHash: 'a', version: '14.2', osAt: last, pluginAt: last },
  ])
  for (const frames of [topic.reader.timeline, saved.frames]) {
    assertPinRelation(frames[0], frames[1], 'os', 'continues_as')
    assert.deepEqual(frames.map(frame => {
      const parts = frame.parts ?? frame.rows
      const plugin = parts.find(p => p.proof?.declaration)
      return parts.find(p => p.itemKey === plugin.parentKey).label
    }), [T.os('14.1'), T.os('14.2')])
  }
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    one('appearance').fire('click')
    const diff = bundlePart(one.host, 'changes').textContent
    assert.ok(diff.includes(T.difference))
    assert.doesNotMatch(diff, /위치 이동/)
  }
})

test('Parent move distinguishes the old and new positions of two hosts sharing one model observation', t => {
  const { graph, topic, saved, html } = parentMoveFixture(t, [moveHostA, { ...moveHostA, key: moveHostB.key }])
  for (const slice of ['past', 'present']) {
    const hosts = graph.occurrences.filter(o => o.timeSlice === slice && o.layer === 'physical')
    assert.equal(hosts.length, 2)
    assert.notEqual(hosts[0].refId, hosts[1].refId)
    assert.ok(hosts[0].evidenceId)
    assert.equal(hosts[0].evidenceId, hosts[1].evidenceId)
  }
  const model = T.machine('Mac15,4')
  const path = model + ' · 1번째 → 2번째'
  for (const [one, frames] of [[mountPinTopic(topic), topic.reader.timeline], [openSnapshot(html), saved.frames]]) {
    assertPinRelation(frames[0], frames[1], 'os', 'continues_as')
    assert.deepEqual(frames.map(frame => {
      const parts = frame.parts ?? frame.rows
      const os = parts.find(p => p.proof?.role === 'os')
      const parent = parts.find(p => p.itemKey === os.parentKey)
      return [parent.label, parent.placeOrdinal]
    }), [[model, 1], [model, 2]])
    one('appearance').fire('click')
    const change = one('change')
    assert.equal(bundlePart(change, 'relation').textContent, T.placementChange)
    assert.equal(bundlePart(change, 'change-name').textContent, T.os('14.3') + ' · ' + path)
    one('appearance').fire('click')
    one('part', node => node.dataset.layer === 'virtual').fire('click')
    assert.ok(one('table').textContent.includes(T.placementChange + ' · ' + path))
  }
})

test('Parent move requires both host continuations even when the OS itself continues', t => {
  const both = [moveHostA, moveHostB]
  const replacement = host => ({ ...host, feature: 'workstation', hash: 'd' })
  for (const [before, after, kind] of [
    [both, [moveHostB], 'before'],
    [[moveHostA], both, 'after'],
    [both, [replacement(moveHostA), moveHostB], 'replaced_by'],
    [both, [moveHostA, replacement(moveHostB)], 'replaced_by'],
    [both, [{ ...moveHostA, hash: 'f' }, moveHostB], 'reconfigured_as'],
    [both, [moveHostA, { ...moveHostB, hash: 'f' }], 'reconfigured_as'],
  ]) {
    const { topic, saved, html } = parentMoveFixture(t, before, after)
    for (const [one, frames] of [[mountPinTopic(topic), topic.reader.timeline], [openSnapshot(html), saved.frames]]) {
      assertPinRelation(frames[0], frames[1], 'os', 'continues_as')
      assert.deepEqual(frames[1].changes.map(change => change.kind), [kind])
      one('appearance').fire('click')
      const diff = bundlePart(one.host, 'changes').textContent
      assert.ok(diff.includes(T.difference))
      assert.doesNotMatch(diff, /위치 이동/)
      one('appearance').fire('click')
      one('part', node => node.dataset.layer === 'virtual').fire('click')
      assert.ok(one('position').textContent.includes(T.os('14.3')))
      assert.doesNotMatch(one('table').textContent, /위치 이동/)
    }
  }
})

function openQuestionStack(f, trace) {
  const view = openConversation(f, trace)
  if (trace.entries.length > 1) {
    view.control('stack').getBoundingClientRect = () => ({ left: 10, top: 40, width: 272, height: 44 })
  }
  return view
}

test('질문 층은 32건에서 가까운 다섯 장을 같은 자리에 확대하고 취소하면 이전 단계로 돌아간다', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const entries = Array.from({ length: 32 }, (_, i) => ({
    ...sequenceEntry((32 - i) * 1000), selected: 32, included: i + 1, hookReceipt: [1, 8, 17, 28].includes(i + 1),
  }))
  const open = rows => {
    const view = openQuestionStack(f, { ...trace, entries: rows })
    const stack = view.control('stack'), sheets = view.one.all('conversation-sheet')
    const weights = () => sheets.map(s => Number(s.style['--egd-sheet-weight'] ?? 1))
    const large = () => sheets.flatMap((s, i) => s.dataset.magnified === 'true' ? [i + 1] : [])
    return { ...view, stack, weights, large, summary: () => view.control('summary').textContent }
  }
  const { stack, control, active, select, weights, large, summary } = open(entries)
  const fire = (phase, x) => pointer(stack, 'pointer' + phase, 10 + x, 62)
  const tap = x => { fire('down', x); fire('up', x) }
  const check = (position, preview, step = 3) => {
    assert.equal(stack.attrs['aria-valuenow'], String(position))
    assert.equal(stack.dataset.preview, String(preview))
    assert.equal(active(), step)
    if (step === 3) assert.ok(control('detail').textContent.includes(position + '쪽'))
  }
  assert.equal(weights().length, 32)
  assert.equal(new Set(weights()).size, 1)
  assert.deepEqual(large(), [])
  assert.match(summary(), /솟은 4개 층.*훅 수신/)
  const middle = 16.5 * 272 / 32
  tap(middle)
  check(17, true)
  assert.deepEqual(large(), [15, 16, 17, 18, 19])
  assert.match(summary(), /훅 수신 확인/)
  const expanded = weights()
  const before = (middle - 2.5 * 28) / 14, after = (272 - middle - 2.5 * 28) / 13
  assert.equal(expanded[16], 28)
  assert.ok(expanded.every((w, i) => Math.abs(w - (i < 14 ? before : i > 18 ? after : 28)) < 0.01))
  const right = middle + 28, left = middle - 28
  tap(right)
  check(18, true)
  assert.match(summary(), /훅 출처 미확인/)
  assert.deepEqual(weights(), expanded)
  tap(right)
  check(18, false)
  assert.deepEqual(large(), [])
  select(2)
  for (const end of ['outside', 'cancel', 'up']) {
    tap(middle)
    fire('down', middle)
    fire('move', left)
    check(16, true)
    if (end === 'outside') fire('up', 280)
    else fire(end, left)
    if (end === 'up') check(16, false)
    else check(18, false, 2)
  }
  for (const [key, position] of [['Home', 1], ['ArrowDown', 8], ['End', 32], ['ArrowUp', 28]]) {
    stack.fire('keydown', key)
    check(position, true)
    assert.ok(large().includes(position))
  }

  // The fifth and twenty-eighth centres used to land on a neighbour after
  // magnification. A second tap at the exact same pixel must always commit.
  stack.fire('keydown', 'Escape')
  for (let i = 0; i < entries.length; i++) {
    const x = Math.round((i + 0.5) * 272 / entries.length)
    tap(x)
    check(i + 1, true)
    const start = weights().slice(0, i).reduce((sum, value) => sum + value, 0)
    assert.ok(start <= x && x < start + weights()[i])
    tap(x)
    check(i + 1, false)
  }

  const [, prepared, host] = trace.entries
  const notice = { ...prepared, origin: 't3Completion', at: conversationTime(2000), preparedAt: conversationTime(2010) }
  const nine = open([...entries.slice(0, 6), notice, prepared, host])
  for (const key of ['End', 'ArrowLeft', 'ArrowLeft']) {
    nine.stack.fire('keydown', key)
    assert.deepEqual(nine.large(), [])
    assert.equal(new Set(nine.weights()).size, 1)
  }
  assert.match(nine.summary(), /자동 알림/)
  nine.stack.fire('keydown', 'Enter')
  assert.match(nine.summary(), /자동 알림.*질문으로 처리/)
  nine.click('next')
  assert.match(nine.summary(), /들어왔는지는 확인되지 않/)
  nine.click('next')
  assert.match(nine.summary(), /판정 기록과는 연결되지 않/)
})

function editionEntry(ms, ...editions) {
  return { ...sequenceEntry(ms), hookReceipt: true, selected: editions.length, included: editions.length, editions }
}

function priorEdition({ submittedAt, receivedAt }, slot) {
  return { submittedAt, receivedAt, slot }
}

function visibleEditions(view) {
  const list = bundlePart(view.one('conversation'), 'conversation-editions')
  assert.ok(view.control('finding').nextElementSibling === list)
  assert.equal(list.tag, 'div')
  assert.ok(!list.hidden)
  assert.equal(view.active(), 3)
  return bundleParts(list, 'conversation-edition')
}

test('전달 판은 글 순번을 따라 다른 판과 같은 판을 직접 왕복하고 다른 질문으로 이동하면 돌아가기를 지운다', async t => {
  const f = await workspaceFixture(t)
  const oldest = editionEntry(1000, { rev: 2, stale: false })
  const older = editionEntry(3000, { rev: 1, stale: false }, { rev: 4, stale: true })
  const latest = editionEntry(5000, { rev: 5, stale: false, prior: priorEdition(older, 2) },
    { rev: 2, stale: true, prior: priorEdition(oldest, 1) })
  const trace = { ...conversationTrace(), entries: [older, latest, oldest, sequenceEntry(4000)] }
  const view = openConversation(f, trace)
  assertConversationPrivate(view.html, f)
  assert.ok(renderWikiReaderSnapshot({ ...f, trace }) === renderWikiReaderSnapshot(f))
  const index = () => view.control('index').textContent
  const rows = () => visibleEditions(view)
  const texts = name => bundleParts(view.one('conversation'), 'conversation-edition-' + name).map(node => {
    assert.equal(node.tag, 'span')
    return node.textContent
  })
  const warning = '받을 때 원문 변경·누락 표시가 있었어요.'
  view.select(2)
  assert.ok(bundlePart(view.one('conversation'), 'conversation-editions').hidden)
  assert.deepEqual(view.stops().filter(n => Object.hasOwn(n.dataset, 'editions')).map(n => n.dataset.position), ['3'])
  assert.equal(view.stop(3).dataset.editions, 'true')
  assert.equal(bundlePart(view.stop(3), 'conversation-label').textContent, '전달')
  view.select(3)
  assert.deepEqual(rows().map(n => n.tag), ['button', 'button'])
  assert.deepEqual(texts('name'), ['1번째 글 · 5판', '2번째 글 · 2판'])
  assert.deepEqual(texts('hop'), ['앞서 4판 · 14:06:10', '앞서 같은 판 · 14:06:08'])
  assert.deepEqual(texts('source'), [warning])
  assert.equal(bundlePart(rows()[1], 'conversation-edition-source').textContent, warning)

  for (const [from, to, position, keyboard] of [[0, 1, '3 / 4', false], [1, 0, '4 / 4', true]]) {
    if (keyboard) rows()[from].fire('keydown', 'Enter')
    else rows()[from].fire('click')
    assert.equal(index(), position)
    const lift = rows()[to]
    assert.equal(lift.tag, 'button')
    assert.equal(lift.dataset.lift, 'true')
    assert.ok(lift.focused)
    assert.match(lift.textContent, /14:06:12로 돌아가기/)
    assert.deepEqual(texts('name'), from === 1 ? ['2판'] : ['1번째 글 · 1판', '2번째 글 · 4판'])
    assert.deepEqual(texts('source'), from === 1 ? [] : [warning])
    if (keyboard) lift.fire('keydown', 'Escape')
    else lift.fire('click')
    assert.equal(index(), '1 / 4')
    assert.ok(rows()[from].focused)
    assert.ok(rows().every(n => n.dataset.lift !== 'true'))
  }
  rows()[0].fire('click')
  view.click('previous')
  assert.equal(index(), '2 / 4')
  assert.ok(!Object.hasOwn(view.stop(3).dataset, 'editions'))
  assert.ok(bundlePart(view.one('conversation'), 'conversation-editions').hidden)
  view.click('next')
  view.select(3)
  assert.deepEqual(rows().map(n => n.tag), ['div', 'div'])
  assert.deepEqual(texts('name'), ['1번째 글 · 1판', '2번째 글 · 4판'])
  assert.deepEqual(texts('source'), [warning])
  assert.doesNotMatch(view.one('conversation').textContent, /돌아가기/)
})

test('전달 판은 훅 수신이 없거나 한 글이라도 잘못되면 목록 전체를 사본에서 뺀다', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const good = { rev: 3, stale: false }
  const privateFields = { id: 'page-canary', title: 'title-canary', source: 'source-canary',
    pageHash: 'a'.repeat(64), editionHash: 'c'.repeat(64) }
  const entries = [null, { rev: 0 }, { rev: 1.5 }, { rev: 2 ** 53 }, { rev: '3' }, { stale: 1 }, privateFields]
    .map((bad, i) => editionEntry(12000 - i * 1000, good, bad && { ...good, ...bad }))
  const [, prepared, host] = trace.entries
  entries.push({ ...editionEntry(5000, good), included: 2, selected: 2 },
    { ...editionEntry(4000, good), hookReceipt: 'true' }, { ...editionEntry(3000, good), hookReceipt: false },
    { ...prepared, hookReceipt: true, editions: [good] }, { ...host, hookReceipt: true, editions: Array(4).fill(good) })
  const view = openConversation(f, { ...trace, entries })
  assertConversationPrivate(view.html, f)
  const clean = entries.map(({ editions, ...row }) => row)
  assert.ok(view.html === renderWikiConversationSnapshot({ ...f, trace: { ...trace, entries: clean } }))
  for (const i of entries.keys()) {
    if (i) view.click('next')
    view.select(3)
    assert.equal(view.control('index').textContent, (i + 1) + ' / ' + entries.length)
    assert.ok(!Object.hasOwn(view.stop(3).dataset, 'editions'))
    assert.ok(bundleParts(view.one('conversation'), 'conversation-editions').every(list => list.hidden))
  }
})

test('전달 판은 이전 질문의 시각이나 글 순번이 맞지 않으면 판은 남기고 연결만 뺀다', async t => {
  const f = await workspaceFixture(t), trace = conversationTrace()
  const page = { rev: 2, stale: false }
  const older = editionEntry(1000, page), prior = priorEdition(older, 1)
  const unmarked = { ...sequenceEntry(2000), hookReceipt: true }
  const twice = editionEntry(3000, page)
  const repeated = editionEntry(4000, { ...page, prior })
  // The first attempted link was received at the exact instant of the new submission.
  const overlap = editionEntry(4990, page), future = editionEntry(20000, page)
  const attempts = [
    priorEdition(overlap, 1), priorEdition(future, 1), priorEdition(unmarked, 1), priorEdition(twice, 1),
    { ...prior, submittedAt: conversationTime(1021) }, { ...prior, receivedAt: conversationTime(1031) },
    { ...prior, slot: 0 }, { ...prior, slot: 2 }, { ...prior, pageHash: 'd'.repeat(64) },
  ].map((link, i) => editionEntry(5000 + i * 1000, { ...page, prior: link }))
  const entries = [...attempts, future, overlap, older, unmarked, twice, { ...twice, receivedAt: conversationTime(3031) },
    repeated, { ...repeated, receivedAt: conversationTime(4031) }]
  const view = openConversation(f, { ...trace, entries })
  assertConversationPrivate(view.html, f)
  const clean = entries.map(row => row.editions ? { ...row, editions: [page] } : row)
  assert.ok(view.html === renderWikiConversationSnapshot({ ...f, trace: { ...trace, entries: clean } }))
  for (const [i, row] of entries.toSorted((a, b) => b.submittedAt.localeCompare(a.submittedAt)).entries()) {
    if (i) view.click('next')
    view.select(3)
    if (row === unmarked) {
      assert.ok(!Object.hasOwn(view.stop(3).dataset, 'editions'))
      assert.ok(bundlePart(view.one('conversation'), 'conversation-editions').hidden)
      continue
    }
    assert.equal(view.stop(3).dataset.editions, 'true')
    assert.deepEqual(visibleEditions(view).map(n => [n.tag, n.textContent]), [['div', '2판']])
  }
})

// Lay every element out at one CSS width before the reader measures it.
function atPlaneWidth(width, run) {
  Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, writable: true, value: width })
  try { return run() } finally { delete Element.prototype.clientWidth }
}

const unitPoints = text => text.trim().split(/\s+/).map(pair => pair.split(',').map(Number))

// Both scenes in the drawing's own 800 x 540 units.
function unitSeat({ style }) {
  if (style['--x'] == null) {
    const w = parseFloat(style.width) * 8, h = parseFloat(style.height) * 5.4
    const x = parseFloat(style.left) * 8, y = parseFloat(style.top) * 5.4
    return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 }
  }
  const left = parseFloat(style['--x']) * 8, top = parseFloat(style['--y']) * 5.4
  return { left, right: left + parseFloat(style['--w']) * 8, top, bottom: top + parseFloat(style['--h']) * 5.4 }
}

const crosses = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .01 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .01

const virtualStyles = () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  return css.slice(css.indexOf('/* One camera projects both the working copy and the saved scene. */'))
}

test('a lone device rests on the exposed lower plane, and its grip and caption end inside that surface', t => {
  const { topic, html } = planOverlayFixture(t)
  const css = virtualStyles()
  const rule = css.slice(css.indexOf('/* The grip rides the device it moves.'))
  // Read the offsets that the stylesheet applies to the published seat.
  const rise = Number(rule.match(/margin-top: calc\(var\(--table-plane\) \* var\(--plan-seat-y\) - (\d+)px\)/)[1])
  const gap = Number(rule.match(/plan-caption \{ top: calc\(100% \+ (\d+)px\)/)[1])
  assert.match(rule, /plan-role="shell"\] > \*\|path \{ scale: none; \}/, 'a stretched contour would leave the plane')
  // 304px and 320px cards, the 728px and 900px desks, and a wide drawing.
  for (const width of [277, 291, 524, 537, 648]) atPlaneWidth(width, () => {
    for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
      showPlan(one)
      const table = one('table'), px = width / 800
      const marks = one.all('part'), device = marks.find(n => n.dataset.layer === 'physical')
      const seat = unitSeat(device)
      const center = layer => unitPoints(one('sheet', n => n.dataset.position === 'center' && n.dataset.layer === layer).attrs.points)
      const front = center('virtual')[2][1], floor = center('physical')[2][1]
      assert.ok(seat.top >= front && seat.bottom <= floor, 'the device stands on the strip the front plane leaves in view')
      for (const mark of marks.filter(n => n !== device)) {
        assert.ok(parseFloat(mark.style.top) < parseFloat(device.style.top))
        assert.ok(unitSeat(mark).bottom < seat.top)
      }
      assert.ok(Math.abs(table.style['--plan-seat-x'] * 800 + 400 - seat.left) < .01)
      assert.ok(Math.abs(table.style['--plan-seat-y'] * 800 + 270 - seat.bottom) < .01)
      const [top, bottom] = [seat.top, seat.bottom].map(y => (y - 270) * px)
      const grip = table.style['--plan-seat-y'] * width - rise
      // A 44px grip with a 1px border, then one line of the 12px caption.
      const caption = grip + 43 + gap
      assert.ok(caption >= top && caption + 15.6 <= bottom - 2, width + 'px caption')
      const over = Math.max(...marks.filter(n => n !== device).map(n => (unitSeat(n).bottom - 270) * px))
      assert.ok(grip > over, width + 'px grip clears the virtual row')
    }
  })
})

test('layer names and a sibling name follow the projection clear of the seats, the wings and the time connectors', t => {
  const { topic, html } = planOverlayFixture(t)
  const measured = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first, pluginAt: first }, { timeSlice: 'present', osAt: last, pluginAt: last },
  ])
  const check = (one, width) => {
    const plane = bundlePart(one('table'), 'plane'), px = width / 800
    const seats = one.all('part').filter(n => n.attrs.class.includes('egd-reader-mark')).map(unitSeat)
    const sheets = one.all('sheet').map(n => [n.dataset, unitPoints(n.attrs.points)])
    const lines = one.all('joint-path').filter(n => n.dataset.axis === 'time')
      .map(n => n.attrs.d.slice(1).split('L').map(p => p.split(',').map(Number)))
    const names = []
    for (const [name, layer] of [['upper', 'virtual'], ['lower', 'physical']]) {
      for (const node of bundleParts(plane, name)) {
        const left = parseFloat(node.style.left) * 8, y = parseFloat(node.style.top) * 5.4
        const size = width < 545 ? 11 : 14
        const box = { left, right: left + 2 * size / px, top: y - (size / 2 + 2) / px, bottom: y + (size / 2 + 2) / px }
        const [[l0, t0], , , [l1, b1]] = sheets.find(([d]) => d.position === 'center' && d.layer === layer)[1]
        assert.ok(y > t0 && y < b1 && left > l0 + (l1 - l0) * (y - t0) / (b1 - t0), name + ' stands on its own plane')
        const front = sheets.find(([d]) => d.position === 'center' && d.layer === 'virtual')[1][2][1]
        if (layer === 'physical') assert.ok(box.top >= front, 'the lower name is not on the front plane')
        for (const [d, [, [x0, y0], [x1, y1]]] of sheets) if (d.position === 'left' && y > y0 && y < y1) {
          assert.ok(left > x0 + (x1 - x0) * (y - y0) / (y1 - y0), name + ' clears the earlier time')
        }
        for (const seat of seats) assert.ok(!crosses(box, seat), name + ' clears every seat at ' + width)
        for (const route of lines) for (let i = 1; i < route.length; i++) for (let k = 0; k <= 40; k++) {
          const [x, yy] = [0, 1].map(j => route[i - 1][j] + (route[i][j] - route[i - 1][j]) * k / 40)
          assert.ok(x < box.left || x > box.right || yy < box.top || yy > box.bottom, name + ' clears the connector')
        }
        names.push(box)
      }
    }
    if (names.length === 2) assert.ok(!crosses(...names))
    for (const node of bundleParts(plane, 'place-group')) {
      const group = one.all('part').filter(n => n.dataset.ordinal).map(unitSeat)
      const middle = (Math.min(...group.map(s => s.left)) + Math.max(...group.map(s => s.right))) / 2
      const gap = Math.min(...group.map(s => s.top)) - parseFloat(node.style.top) * 5.4
      assert.ok(Math.abs(parseFloat(node.style.left) * 8 - middle) < .01)
      assert.ok(gap * px > 10 && gap < 40, 'the shared name stays with the seats it describes')
    }
    return names.length
  }
  for (const width of [277, 291, 524, 648, 800]) atPlaneWidth(width, () => {
    for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
      showPlan(one)
      assert.equal(bundleParts(one('table'), 'place-group').length, 1)
      assert.equal(check(one, width), 2)
      one.all('part').find(n => n.dataset.layer === 'physical').fire('click')
      assert.equal(one('perspective').dataset.pov, 'physical')
      check(one, width)
    }
    for (const layer of ['physical', 'virtual']) {
      const one = openSnapshot(measured.html)
      assert.equal(check(one, width), 2)
      // An opened system shows only its own plane, and only that plane's name.
      one.all('part').find(n => n.dataset.layer === layer).fire('click')
      assert.equal(check(one, width), new Set(one.all('part').map(n => n.dataset.layer)).size)
    }
  })
})

test('a side time keeps its far corners inside the drawing with one or two times on that side', t => {
  const { topic } = planOverlayFixture(t)
  const [observed] = topic.reader.timeline
  const past = duplicatePlanFrame(topic.reader, observed)
  topic.reader.columns.find(c => c.slice === 'present').frames.pop()
  topic.reader.columns.find(c => c.slice === 'past').frames.push(past)
  Object.assign(past, { slice: 'past', status: T.historical })
  for (const width of [291, 800]) atPlaneWidth(width, () => {
    const one = mountPinTopic(topic)
    for (const [slice, left] of [['present', 1], ['future', 2], ['past', 0]]) {
      one('time', n => n.dataset.readerKey === 'time:' + slice).fire('click')
      for (const pov of ['virtual', 'physical']) {
        if (one('perspective').dataset.pov !== pov) one.all('part').find(n => n.dataset.layer === pov).fire('click')
        assert.equal(one('perspective').dataset.pov, pov)
        const sheets = one.all('sheet')
        assert.equal(sheets.filter(n => n.dataset.position === 'left').length, 2 * left)
        for (const sheet of sheets) for (const [, y] of unitPoints(sheet.attrs.points)) {
          assert.ok(y >= 4 && y <= 540, [width, slice, pov, sheet.dataset.position, y].join(' '))
        }
      }
    }
  })
})

test('a side label uses its part\'s own reading and names a cancelled plan as cancelled', t => {
  const cancelled = planOverlayFixture(t, { cancel: true })
  const one = mountPinTopic(cancelled.topic)
  assert.equal(one('table').dataset.slice, 'present')
  const wing = one('wing', n => n.dataset.kind === 'time')
  assert.equal(wing.textContent, T.cancelled)
  assert.ok(wing.attrs['aria-label'].startsWith(T.cancelled + ' · '))
  assert.equal(wing.attrs.title, wing.attrs['aria-label'])
  // The later configuration carries a device reading from the day before.
  const later = new Date(Date.parse(last) + 86_400_000).toISOString()
  const carried = pinObservationFixture(t, [
    { timeSlice: 'past', hostHash: 'a', osAt: first }, { timeSlice: 'present', hostHash: 'a', osAt: later },
  ])
  const [, current] = carried.topic.reader.timeline
  const device = current.parts.find(p => p.layer === 'physical')
  assert.notEqual(device.proof.clock, current.time)
  for (const view of [mountPinTopic(carried.topic), openSnapshot(carried.html)]) {
    view('time', n => n.dataset.readerKey === 'time:past').fire('click')
    const parts = view.all('wing').filter(n => n.dataset.kind === 'part')
    const label = parts.find(n => n.textContent === device.label).attrs['aria-label']
    assert.ok(label.includes(device.proof.clock) && !label.includes(current.time))
    const other = parts.find(n => n.textContent !== device.label).attrs['aria-label']
    assert.ok(other.includes(current.time))
    assert.ok(view('wing', n => n.dataset.kind === 'time').attrs['aria-label'].includes(current.time))
  }
})

test('a drag outline copies the projected seat, and a lifted check stays under the hand on the planes', async t => {
  const { one, part } = await workProfile(t)
  const seat = node => ['--x', '--y', '--w', '--h', '--pov-skew'].map(name => node.style[name])
  for (const role of ['codex', 'os', 'activation']) {
    const release = drag(part(role), 16, 12)
    const ghost = one('drag-origin')
    assert.ok(seat(ghost).every(value => value != null))
    assert.deepEqual(seat(ghost), seat(part(role)), role)
    release('pointercancel')
    assert.equal(one.all('drag-origin').length, 0)
  }
  for (const role of ['activation', 'approval']) {
    if (one('table').dataset.shifted === 'true') one('reset').fire('click')
    part('activation').fire('click', { detail: 0 })
    assert.equal(one('table').dataset.layered, 'true')
    // The stacked scene is shorter. The two planes need a taller field.
    const field = one('field'), chip = part(role)
    const height = () => field.dataset.spatial ? 540 : 380
    field.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: height(), right: 800, bottom: height() })
    const place = (node, tall, spatial) => {
      const { style } = node, n = name => parseFloat(style[name] || 0) / 100
      const [x, y, w, h] = spatial ? [n('--x') * 800, n('--y') * tall, n('--w') * 800, n('--h') * tall] : [96, 38, 152, 72]
      const left = x + n('--dx') * 800, top = y + n('--dy') * tall
      return { left, top, width: w, height: h, right: left + w, bottom: top + h }
    }
    chip.getBoundingClientRect = () => place(chip, height(), Boolean(field.dataset.spatial))
    const from = chip.getBoundingClientRect()
    drag(chip, 180, 60)('pointerup')
    assert.equal(one('table').dataset.layered, 'false')
    // The next render is the first one with the projected coordinates.
    const landed = place(part(role), 540, true)
    assert.ok(Math.abs(landed.left + landed.width / 2 - (from.left + from.width / 2 + 180)) < .01, role)
    assert.ok(Math.abs(landed.top + landed.height / 2 - (from.top + from.height / 2 + 60)) < .01, role)
  }
})

test('a longer name wraps on the same surface instead of widening it', async t => {
  const { html } = pinProjections(await workspaceFixture(t))
  const name = topics(html)[0].frames.at(-1).rows.find(p => p.proof?.role === 'os').label
  const long = name + ' 개발 작업실에서 쓰는 아주 긴 이름의 운영체제 환경'
  const seats = source => {
    const one = openSnapshot(source)
    return one.all('part').map(n => [n.dataset.role, ...Object.values(unitSeat(n)).map(v => Math.round(v * 100) / 100)])
  }
  assert.ok(html.includes(JSON.stringify(name)))
  const renamed = html.replaceAll(JSON.stringify(name), JSON.stringify(long))
  for (const width of [304, 900]) atPlaneWidth(width, () => {
    assert.ok(tracePiece(openSnapshot(renamed), 'os').textContent.includes(long))
    assert.deepEqual(seats(renamed), seats(html))
  })
})

test('pieces of an opened or complete workspace never share space at card, tablet or desk width', async t => {
  const { html } = pinProjections(await workspaceFixture(t, { earlier: '2025-03-03T05:06:07.123Z' }))
  for (const width of [304, 320, 430, 560, 640, 900, 1100]) atPlaneWidth(width, () => {
    const one = openSnapshot(html)
    const check = () => {
      const pieces = one.all('part').map(n => {
        // The lean moves the two ends sideways by half the box's height.
        const box = unitSeat(n), tall = width <= 620 ? 566 : Math.min(620, Math.max(435, width * .6))
        const lean = Math.abs(Math.tan(parseFloat(n.style['--pov-skew']))) * (box.bottom - box.top) * tall / 540 / 2 * 800 / width
        return { role: n.dataset.role, ...box, left: box.left - lean, right: box.right + lean }
      })
      for (const [i, a] of pieces.entries()) for (const b of pieces.slice(i + 1)) {
        assert.ok(!crosses(a, b), [width, a.role, b.role].join(' '))
      }
      return pieces
    }
    assert.equal(check().length, 7)
    for (const role of ['host', 'os', 'list']) {
      const piece = tracePiece(one, role)
      assert.equal(piece.dataset.expandable, 'true')
      piece.fire('click')
      if (one.all('drill').length) one('drill').fire('click')
      assert.equal(tracePiece(one, role).attrs['aria-expanded'], 'true')
      assert.ok(check().length >= 2)
    }
  })
})

test('only the check that moves keeps a six-dot grip, and hints and dots keep their own space', async t => {
  const { one, part } = await workProfile(t)
  const check = part('activation')
  assert.equal(check.attrs['aria-expanded'], 'false')
  assert.equal(check.dataset.expandable, undefined)
  for (const role of ['host', 'os', 'list']) {
    assert.equal(part(role).attrs['aria-expanded'], 'false', role)
    assert.equal(part(role).dataset.expandable, 'true', role)
  }
  assert.ok(one('table').textContent.includes(T.checkHint))
  const css = virtualStyles()
  const block = (start, from = 0) => {
    const at = css.indexOf(start, from)
    assert.ok(at >= 0, start)
    let depth = 0
    for (let i = css.indexOf('{', at + start.length - 1); i < css.length; i++) {
      if (css[i] === '{') depth++
      else if (css[i] === '}' && !--depth) return css.slice(at, i + 1)
    }
  }
  assert.match(block('&[data-expandable="true"] {'), /flex-direction: column;[\s\S]*&::before \{ content: none; \}/)
  assert.match(block('& > .egd-reader-check-hint:not([hidden]), & > .egd-reader-grab-hint {'), /transform: none;[\s\S]*text-align: center;/)
  assert.doesNotMatch(block('& .egd-reader-pips {'), /position: absolute/)
  assert.doesNotMatch(css.slice(0, css.indexOf('/* EGD-DESIGN-V9-ONTOLOGY-READER-END */')), /overflow-wrap: anywhere|!important/)
})

test('putting back, matching and a slipped press keep the opened level, and only the trail leaves it', async t => {
  const { topic, html } = pinProjections(await workspaceFixture(t))
  for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
    const piece = role => tracePiece(one, role)
    const level = ['antigravity', 'codex', 'list', 'os']
    const opened = selected => {
      assert.deepEqual(one.all('part').map(n => n.dataset.role).sort(), level)
      if (selected) assert.equal(piece(selected).attrs['aria-pressed'], 'true')
    }
    piece('os').fire('click')
    opened('os')
    // A press that slips a few pixels moves the piece without closing the level.
    drag(piece('codex'), 5, 0)('pointerup')
    opened('codex')
    assert.equal(one('table').dataset.shifted, 'true')
    one('reset').fire('click')
    opened('os')
    assert.equal(one('table').dataset.shifted, 'false')
    assert.equal(one('perspective').dataset.pov, 'virtual')
    drag(piece('codex'), 5, 0)('pointercancel')
    opened('os')
    piece('codex').fire('click')
    opened('codex')
    piece('codex').fire('click')
    opened('os')
    one('match').fire('click')
    opened('os')
    assert.equal(one('table').dataset.joined, 'true')
    assert.ok(one('position').textContent.includes(T.sameLayer))
    one('match').fire('click')
    opened('os')
    one('match').fire('click')
    one('table').fire('keydown', 'Escape')
    assert.equal(one('table').dataset.joined, 'false')
    opened('os')
    one('table').fire('keydown', 'Escape')
    assert.deepEqual(one.all('part').map(n => n.dataset.role).sort(), ['host', 'os'])
    // Without an opened level, putting back returns to the whole scene and its front plane.
    one('back').fire('click')
    piece('host').fire('keydown', 'ArrowRight')
    assert.equal(one('perspective').dataset.pov, 'physical')
    one('reset').fire('click')
    assert.equal(one('perspective').dataset.pov, 'virtual')
    assert.equal(one.all('part').length, 7)
  }
})

test('a slipped press on an opened container in the plain scene does not leave it', async t => {
  const html = await macLayerSnapshot(fixture(t).root, '26.6.2\n')
  const one = openLayerSnapshot(html, '층을 아래로 끌어 탁자에 놓아 보세요')
  const parts = topics(html)[0].frames[0].rows.slice(1)
  const host = parts.find(p => p.layer === 'physical')
  planMark(one, host).fire('click')
  if (one.all('drill').length) one('drill').fire('click')
  assert.equal(planMark(one, host).attrs['aria-expanded'], 'true')
  measureLayerScene(one)
  const table = one('table')
  table.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 540, right: 800, bottom: 540 })
  bundlePart(bundlePart(table, 'plane'), 'art').getBoundingClientRect = table.getBoundingClientRect
  drag(planMark(one, host), 5, 0)('pointerup')
  assert.equal(planMark(one, host).attrs['aria-expanded'], 'true')
  assert.equal(planMark(one, host).attrs['aria-pressed'], 'true')
})

// The stylesheet holds a side name inside a narrow card. Read its rules, then
// lay each name out in card pixels exactly as those rules do.
function sideNames(one, { card, plane, drift }) {
  const css = virtualStyles()
  const strip = Number(css.match(/egd-reader-wing\[data-rank\] \{ min-width: (\d+)px; \}/)[1])
  return one.all('wing').filter(n => n.dataset.kind === 'time').map(node => {
    const { position, rank } = node.dataset
    const selector = 'button\\.egd-reader-wing\\[data-position="' + position + '"\\]' + (rank ? '\\[data-rank="' + rank + '"\\]' : '')
    const rule = css.match(new RegExp('& > ' + selector +
      ' \\{ left: (max|min)\\(var\\(--card-(start|end)\\) ([+-]) (\\d+)px, var\\(--wing-x\\)(?: ([+-]) (\\d+)px)?\\); \\}'))
    assert.ok(rule, [position, rank].join(' '))
    const signed = (sign, n) => sign ? Number(sign + n) : 0
    const edge = (rule[2] === 'start' ? 0 : card) + signed(rule[3], rule[4])
    const left = card / 2 + drift - plane / 2
    const own = left + parseFloat(node.style['--wing-x']) / 100 * plane + signed(rule[5], rule[6])
    const wide = Math.max(rank ? strip : 44, parseFloat(node.style.width) / 100 * plane), x = Math[rule[1]](edge, own)
    return { name: node.textContent, position, rank, left: x - wide / 2, right: x + wide / 2 }
  })
}

test('every side name and every sheet corner stays inside a narrow card, with one or two times on that side', t => {
  const css = virtualStyles()
  assert.match(css, /--card-start: calc\(50% - 50cqi - var\(--plane-shift\) - var\(--plan-offset, 0px\)\);\s*--card-end: calc\(var\(--card-start\) \+ 100cqi\);/)
  const label = css.match(/&\[data-spatial="small"\] \{[\s\S]*?egd-reader-wing > span \{([^}]*)\}/)[1]
  assert.match(label, /white-space: normal;/, 'a saved time wraps between its words instead of losing letters')
  assert.match(label, /word-break: keep-all;/)
  // The practice desk moves its plane by 9px, and by 24px more while its sheet is apart or joined.
  assert.match(css, /&\[data-plan-parts="true"\]\[data-plan-desk="true"\] \{ --plane-shift: 9px; \}/)
  const three = planOverlayFixture(t).topic
  const past = duplicatePlanFrame(three.reader, three.reader.timeline[0])
  three.reader.columns.find(c => c.slice === 'present').frames.pop()
  three.reader.columns.find(c => c.slice === 'past').frames.push(past)
  Object.assign(past, { slice: 'past', status: T.historical })
  for (const card of [304, 320, 360, 390, 430]) {
    const desk = Math.min(card * .91, 478)
    atPlaneWidth(desk, () => {
      const one = openSnapshot(renderWikiReaderDemo('plan'))
      assert.equal(one('table').dataset.planDesk, 'true')
      for (const slide of [-24, 24]) {
        const names = sideNames(one, { card, plane: desk, drift: 9 + slide })
        assert.ok(names.length)
        for (const n of names) assert.ok(n.left >= 0 && n.right <= card, [card, slide, n.name, n.left, n.right].join(' '))
      }
      const corners = one.all('sheet').flatMap(n => unitPoints(n.attrs.points)).map(([x]) => card / 2 + 9 - 24 + (x - 400) * desk / 800)
      assert.ok(Math.min(...corners) >= 0, card + 'px plan sheet ' + Math.min(...corners))
    })
    atPlaneWidth(card, () => {
      const one = mountPinTopic(three)
      for (const slice of ['present', 'future', 'past']) {
        one('time', n => n.dataset.readerKey === 'time:' + slice).fire('click')
        const names = sideNames(one, { card, plane: card, drift: 0 })
        for (const [i, a] of names.entries()) {
          assert.ok(a.left >= 0 && a.right <= card, [card, slice, a.name].join(' '))
          // Two words of two syllables, each 24px wide at 12px.
          assert.ok(a.right - a.left >= 24)
          for (const b of names.slice(i + 1)) assert.ok(a.right <= b.left + .5 || b.right <= a.left + .5, [card, slice, a.name, b.name, a.left, a.right, b.left, b.right].join(' '))
        }
        const corners = one.all('sheet').flatMap(n => unitPoints(n.attrs.points)).map(([x]) => x)
        assert.ok(Math.min(...corners) >= 0 && Math.max(...corners) <= 800)
      }
    })
  }
})

test('a single capture keeps both planes, their cards and their dots inside its table in either view', async t => {
  const f = fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(first) })
  const html = await macLayerSnapshot(f.root, '26.6.2\n')
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const frozen = source.match(/\.egd-reader-table\[data-capture="true"\] \{\s*--table-center: 50%;\s*--table-top: (\d+)%;\s*--table-plane: min\((\d+)cqi, (\d+)px\);/)
  assert.ok(frozen)
  const [top, share, cap] = frozen.slice(1).map(Number)
  const grown = source.match(/@container egd-reader \(min-width: 621px\) \{\s*:root\.egd-design-virtual \.egd-ontology-reader\.egd-reader-visual \.egd-reader-table\[data-capture="true"\] \{\s*--table-height: calc\(var\(--table-plane\) \* ([\d.]+) \+ (\d+)px\);/)
  assert.ok(grown, 'the table height follows the drawing instead of a separate guess')
  const [slope, rest] = grown.slice(1).map(Number)
  for (const card of [621, 640, 664, 700, 768, 900, 1024, 1195, 1440]) {
    const plane = Math.min(card * share / 100, cap), height = plane * slope + rest, middle = height * top / 100
    atPlaneWidth(plane, () => {
      const one = openSnapshot(html, { offline: '층을 아래로 끌어 탁자에 놓아 보세요' })
      const y = units => middle + (units - 270) * plane / 800
      const check = pov => {
        assert.equal(one('perspective').dataset.pov, pov)
        for (const sheet of one.all('sheet')) for (const [, v] of unitPoints(sheet.attrs.points)) {
          assert.ok(y(v) >= 6 && y(v) <= height - 6, [card, pov, sheet.dataset.layer, y(v), height].join(' '))
        }
        const seats = one.all('part').map(unitSeat)
        assert.equal(seats.length, 2)
        for (const seat of seats) assert.ok(y(seat.bottom) <= height - 12, [card, pov, y(seat.bottom), height].join(' '))
      }
      check('virtual')
      one.all('part').find(n => n.dataset.layer === 'physical').fire('click')
      check('physical')
    })
  }
})

test('the source tabs keep one line, and the scene takes the rest of the card', () => {
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(source, /\n:root\.egd-design-virtual \.egd-ontology-body:has\(> \.egd-ontology-sources\) \{ grid-template-rows: auto minmax\(0, 1fr\); \}/)
})

// Flatten the nested rules of the reader's part of the app sheet.
function flatRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ''), rules = []
  let at = 0
  const split = list => {
    const out = ['']
    let depth = 0
    for (const c of list) {
      if ('(['.includes(c)) depth++
      if (')]'.includes(c)) depth--
      if (c === ',' && !depth) out.push('')
      else out[out.length - 1] += c
    }
    return out.map(s => s.trim().replace(/\s+/g, ' '))
  }
  const block = (parents, conditions, rule) => {
    for (let start = at; at < text.length; at++) {
      const c = text[at]
      if (c === '(') { for (let depth = 0; ; at++) if (text[at] === '(') depth++; else if (text[at] === ')' && !--depth) break }
      else if (c === ';' || c === '}') {
        const line = text.slice(start, at).trim().replace(/\s+/g, ' ')
        if (line && rule) rule.lines.push(line)
        start = at + 1
        if (c === '}') return
      } else if (c === '{') {
        const head = text.slice(start, at++).trim()
        if (head[0] === '@') block(parents, [...conditions, head], /^@(media|container)/.test(head) && parents ? nested(null, parents, [...conditions, head]) : null)
        else {
          const own = split(head)
          const full = parents ? own.flatMap(s => parents.map(p => s.includes('&') ? s.replaceAll('&', p) : p + ' ' + s)) : own
          block(full, conditions, nested(own, full, conditions, parents))
        }
        start = at + 1
      }
    }
  }
  const nested = (own, full, conditions, parents = null) => {
    const rule = { own, full, conditions, parents, lines: [] }
    rules.push(rule)
    return rule
  }
  block(null, [], null)
  return rules
}

const subject = selector => selector.replace(/\[[^\]]*\]|\([^()]*\)/g, m => m.replace(/[\s>+~]/g, '_')).split(/[\s>+~]+/).at(-1)

test('under the app sheet\'s default namespace, every drawing rule names its SVG element and none nests under one', () => {
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(source, /^@namespace url\("http:\/\/www\.w3\.org\/1999\/xhtml"\);$/m)
  const js = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntologyReader.mjs', import.meta.url), 'utf8')
  const drawn = new Set(['egd-reader-plan-anchor', 'egd-reader-plan-imprint'])
  for (const [, value] of js.matchAll(/svgEl\('\w+', \{[^{}]*?class: ?([^,{}]+)/g)) {
    for (const [, name] of value.matchAll(/'(egd-[a-z-]*[a-z])'/g)) drawn.add(name)
  }
  for (const name of ['sheet', 'joint', 'port', 'far-part', 'layer-face', 'layer-edge', 'layer-shade', 'stratum', 'perspective', 'art', 'measure-face']) {
    assert.ok(drawn.has('egd-reader-' + name), name)
  }
  // Pages under comparison are HTML and share the sheet's class.
  const shared = 'egd-reader-sheet'
  const names = compound => [...compound.replace(/:(?:not|has)\([^()]*\)/g, '').matchAll(/\.([\w-]+)/g)].map(m => m[1])
  const compounds = selector => selector.replace(/\[[^\]]*\]|\([^()]*(?:\([^()]*\)[^()]*)*\)/g, m => m.replace(/[\s>+~]/g, '_')).split(/[\s>+~]+/).filter(Boolean)
  // Under this namespace a nested & stands for HTML elements only, and so does a class without a prefix.
  const unreachable = rule => {
    const under = rule.parents?.some(p => subject(p).startsWith('*|')) && (!rule.own || rule.own.some(s => s.includes('&') || !s.startsWith('*|')))
    return under || rule.own?.some(s => compounds(s).some(c => !c.startsWith('*|') &&
      (/^:is\([^)]*\*\|/.test(c) || names(c).some(n => drawn.has(n) && n !== shared))))
  }
  const begin = source.indexOf('/* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN */'), end = source.indexOf('/* EGD-DESIGN-V9-ONTOLOGY-READER-END */')
  const start = source.indexOf('/* The app\'s sheet declares XHTML as its default namespace.')
  assert.ok(begin > 0 && start > begin && end > start)
  const added = flatRules(source.slice(start, end))
  assert.ok(added.length > 150)
  assert.deepEqual(added.filter(unreachable).map(r => r.own?.join(', ') || r.full.join(', ')), [])
  for (const [element, name, property] of [['polygon', 'sheet', 'fill'], ['polygon', 'sheet', 'stroke'], ['path', 'joint', 'stroke'],
    ['circle', 'port', 'fill'], ['polygon', 'far-part', 'fill']]) {
    assert.ok(added.some(r => r.full.some(s => s.endsWith('*|svg.egd-reader-perspective *|' + element + '.egd-reader-' + name)) &&
      r.lines.some(line => line.startsWith(property + ': '))), name + ' ' + property)
  }
  // The rules above that the namespace turns off are repeated, declaration for declaration.
  const plain = selector => compounds(selector.replace(/\s*>\s*/g, ' > ')).length && selector.replace(/\s*>\s*/g, ' > ').split(' ')
    .map(c => !c.includes('*|') && names(c).some(n => drawn.has(n)) ? c.replace(/^(?=[.:])/, '*|*') : c).join(' ')
    .replace('[data-plan-seat][data-plan-seat=', '[data-plan-seat=')
  const facts = rules => rules.flatMap(r => r.full.flatMap(s => r.lines.map(line => [r.conditions.join(' '), plain(s), line].join(' | '))))
  const repeated = new Set(facts(added))
  const lost = facts(flatRules(source.slice(begin, start)).filter(unreachable))
  assert.ok(lost.length > 45)
  // Stretching the shell's contour at 428px and below was already undone for the shared projection.
  assert.deepEqual(lost.filter(line => !repeated.has(line) && !line.startsWith('@container egd-reader (max-width: 620px) @container egd-reader (max-width: 428px)')), [])
})

// One device that holds a dozen systems, seen at two linked times.
function crowdedFixture(t, count) {
  const f = fixture(t)
  f.save(store => {
    const binding = { root: f.root }
    let continuesFrom
    for (const timeSlice of ['past', 'present']) {
      const proof = (feature, target, layer, version, hash) => store.recordCapability({
        expectedGraphHash: store.status().graphHash,
        record: { provider: 'apple', feature, target, layer, environment: 'device', aspect: 'presence', version, state: 'yes',
          timeSlice, kind: 'observation', source: 'device', at: timeSlice === 'past' ? first : last, sourceHash: hash.repeat(64) },
      }, binding).id
      const parts = [{ key: 'host', evidenceId: proof('computer', 'mac15-4', 'physical', 'unversioned', 'a') }]
      for (let i = 1; i <= count; i++) {
        parts.push({ key: 'os' + i, parentKey: 'host', evidenceId: proof('operating-system', 'macos', 'virtual', '14.' + i, 'b') })
      }
      continuesFrom = store.recordCapabilitySnapshot({ subject: 'local-workspace', concept: 'development-workspace',
        layer: 'virtual', timeSlice, continuesFrom, parts, expectedGraphHash: store.status().graphHash }, binding).snapshotId
    }
  })
  return pinProjections(f)
}

test('the saved copy pages through every part of a crowded device on its planes', t => {
  const { html } = crowdedFixture(t, 12)
  const labels = Array.from({ length: 12 }, (_, i) => T.os('14.' + (i + 1)))
  for (const width of [304, 390, 476, 640]) atPlaneWidth(width, () => {
    const one = openSnapshot(html), seen = []
    const marks = () => one.all('part').filter(n => n.attrs.class.includes('egd-reader-mark') && !n.hidden)
    marks().find(n => n.dataset.layer === 'physical').fire('click')
    one('drill').fire('click')
    const start = marks().map(n => n.dataset.readerKey).join()
    do {
      const shown = marks().filter(n => n.dataset.layer === 'virtual').map(n => bundlePart(n, 'inscription').textContent)
      assert.ok(shown.length >= 4 && shown.length < 12)
      assert.ok(one('bunch').textContent.includes('+' + (12 - shown.length)))
      assert.ok(one('bunch').attrs['aria-label'].includes(T.layer.virtual + ' 12개 중 '))
      seen.push(...shown)
      one('bunch').fire('click')
    } while (marks().map(n => n.dataset.readerKey).join() !== start && seen.length < 48)
    assert.deepEqual([...new Set(seen)].sort(), [...labels].sort())
  })
})

// The declarations a control takes from the rules whose whole chain of
// compounds is met, in order, by its ancestors.
function declaredFor(rules, chain) {
  const has = (compound, node) => compound.replace(/^:root/, '.root').replace(/^button/, '')
    .split('.').filter(Boolean).every(name => node.split(' ').includes(name))
  return rules.filter(rule => !rule.conditions.length && rule.full.some(selector => {
    if (/[:[](?!root)/.test(selector)) return false
    const parts = selector.split(/[\s>]+/)
    if (!has(parts.pop(), chain.at(-1))) return false
    let at = 0
    return parts.every(part => { while (at < chain.length - 1) if (has(part, chain[at++])) return true; return false })
  })).flatMap(rule => rule.lines)
}

test('the personal list, the wiki tab and a saved page draw one chevron and one way back', async t => {
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(source, /^@namespace url\("http:\/\/www\.w3\.org\/1999\/xhtml"\);$/m)
  const reader = /\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//
  const { html } = crowdedFixture(t, 3)
  // The saved page carries this same text, so one set of rules serves all three.
  assert.ok(html.includes(source.match(reader)[1]))
  const rules = flatRules(source.match(reader)[1]).filter(r => r.full.some(s => /\.egd-reader-(?:chevron|home)$/.test(s)))
  const root = 'root egd-design-virtual', drawing = 'egd-ontology-reader egd-reader-visual'
  for (const host of ['egd-ontology-human-list-panel', 'egd-ontology-wiki-reader-host', 'saved']) {
    const chevron = [...new Set(declaredFor(rules, [root, host, drawing, 'egd-reader-chevron']))].sort()
    assert.deepEqual(chevron, ['flex: none', 'font-size: 16px', 'line-height: 1'], host)
    const home = declaredFor(rules, [root, host, drawing, 'egd-reader-trail', 'egd-reader-home'])
    assert.ok(home.includes('min-width: 44px') && home.includes('min-height: 44px'), host + ' ' + home)
    assert.ok(!home.some(line => /^(?:position|inset|top|left|right|bottom|margin-top|translate|transform):/.test(line)), host + ' ' + home)
  }
  // Forced colors drop the fill that shows this is a button, so its edge takes over as it did on the table.
  const forced = rules.filter(r => r.conditions.join() === '@media (forced-colors: active)' && r.full.some(s => /\.egd-reader-trail > button\.egd-reader-home$/.test(s)))
  assert.deepEqual(forced.flatMap(r => r.lines), ['border-color: ButtonText'])
})

// Picks a part of the present on one of its two planes. Both leave the whole scene.
const intoPlane = { virtual: '.egd-reader-mark[data-layer="virtual"]', physical: '.egd-reader-mark[data-layer="physical"]' }

test('the way back leaves the scene on the saved page too, with the earlier time still seated in it', t => {
  const { topic, html } = crowdedFixture(t, 3)
  for (const width of [280, 320, 500, 620, 900]) atPlaneWidth(width, () => {
    for (const layer of Object.keys(intoPlane)) for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
      assert.equal(one.all('home').length, 0)
      one.all('part').find(n => n.attrs.class.includes('egd-reader-mark') && n.dataset.layer === layer).fire('click')
      const inside = (node, name) => { while (node && !node.attrs.class?.split(' ').includes('egd-reader-' + name)) node = node.parentNode; return Boolean(node) }
      const check = () => {
        const home = one('home'), wing = one('wing', n => n.dataset.position === 'left' && n.dataset.kind === 'time')
        assert.equal(bundlePart(one('table'), 'perspective').dataset.pov, layer)
        assert.deepEqual([inside(home, 'trail'), inside(home, 'table'), inside(wing, 'trail'), inside(wing, 'table')], [true, false, false, true], width + ' ' + layer)
      }
      check()
      if (layer === 'physical') {
        one('drill').fire('click')
        check()
      }
      one('home').fire('click')
      assert.equal(one.all('home').length, 0)
      // On a short screen the scene's own place can be out of view. It moves only then.
      assert.equal(one('position').focused, true, width + ' ' + layer)
      assert.deepEqual({ ...one('position').scrollRequest }, { block: 'nearest', inline: 'nearest', behavior: 'instant' }, width + ' ' + layer)
    }
  })
})

test('Firefox paints both planes, their pieces and their connectors from the complete app sheet', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-app-sheet-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(source, /^@namespace url\("http:\/\/www\.w3\.org\/1999\/xhtml"\);$/m)
  const reader = /\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//
  // The saved page carries the reader's rules without the namespace. Replace
  // them with the untouched app sheet, in a style element of its own.
  const inApp = (name, html) => {
    const copy = html.replace(source.match(reader)[1], '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>')
    assert.ok(copy.length > html.length + source.length / 2)
    const file = path.join(dir, name + '.html')
    writeFileSync(file, copy)
    return pathToFileURL(file).href
  }
  const f = fixture(t)
  const linked = pinObservationFixture(t, [
    { timeSlice: 'past', osAt: first, pluginAt: first }, { timeSlice: 'present', osAt: last, pluginAt: last },
  ])
  const pages = { plan: inApp('plan', renderWikiReaderDemo('plan')), mac: inApp('mac', await macLayerSnapshot(f.root, '26.6.2\n')),
    linked: inApp('linked', linked.html), crowd: inApp('crowd', crowdedFixture(t, 12).html) }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const paints = () => run(() => {
        const sheet = document.querySelector('style[data-app-sheet]').sheet
        const read = selector => Array.from(document.querySelectorAll(selector), node => {
          const { fill, stroke, strokeDasharray } = window.getComputedStyle(node)
          return { fill, stroke, strokeDasharray, ink: node.closest('.egd-reader-plane')?.dataset.ink || '', bright: node.dataset.bright || '' }
        })
        return { namespaced: Array.from(sheet.cssRules).some(rule => rule.cssText.startsWith('@namespace')),
          sheets: read('polygon.egd-reader-sheet'), faces: read('.egd-reader-art path.egd-reader-layer-face'),
          joints: read('path.egd-reader-joint'), ports: read('circle.egd-reader-port'), far: read('polygon.egd-reader-far-part') }
      })
      const rgb = color => (color.match(/[\d.]+/g) || []).slice(0, 3).map(n => Number(n) / (color.startsWith('rgb') ? 255 : 1))
      const check = (name, found, kinds) => {
        assert.equal(found.namespaced, true, name)
        for (const kind of kinds) {
          assert.ok(found[kind].length, name + ' ' + kind)
          for (const { fill, stroke } of found[kind]) {
            assert.notEqual(fill, 'rgb(0, 0, 0)', name + ' ' + kind)
            assert.notEqual(stroke, 'none', name + ' ' + kind)
          }
        }
      }
      await session.setViewport(900, 720)
      await session.navigate(pages.plan)
      const plan = await paints()
      check('plan', plan, ['sheets', 'faces', 'joints', 'ports'])
      assert.ok(plan.joints.every(n => n.fill === 'none'))
      const ink = plan.faces.filter(n => n.ink === 'true')
      assert.ok(ink.length)
      for (const { stroke } of ink) {
        const [r, , b] = rgb(stroke)
        assert.ok(b > r, 'a planned surface keeps its blue edge: ' + stroke)
      }
      // Card names stay whole in a 320px frame.
      await run(() => { document.body.style.width = '320px' })
      await session.send('WebDriver:ExecuteAsyncScript', { script: 'const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done(true)));' })
      const cut = await run(() => {
        const table = document.querySelector('.egd-reader-table').getBoundingClientRect()
        return Array.from(document.querySelectorAll('.egd-reader-wing[data-kind="time"] > span'), node => {
          const box = node.getBoundingClientRect()
          return [node.textContent, box.left >= table.left, box.right <= table.right, node.scrollWidth <= node.clientWidth + 1]
        })
      })
      assert.ok(cut.length)
      assert.deepEqual(cut.map(row => row.slice(1)), cut.map(() => [true, true, true]), JSON.stringify(cut))
      // The Mac copy keeps both planes and both cards on its table, in either view.
      await session.navigate(pages.mac)
      check('mac', await paints(), ['sheets', 'faces', 'joints', 'ports'])
      const spill = () => run(() => {
        const table = document.querySelector('.egd-reader-table').getBoundingClientRect()
        const nodes = document.querySelectorAll('polygon.egd-reader-sheet, .egd-reader-mark, .egd-reader-pips')
        return Array.from(nodes, node => node.getBoundingClientRect()).filter(box => box.height &&
          (box.bottom > table.bottom - 4 || box.top < table.top)).length
      })
      assert.equal(await spill(), 0)
      await run(() => document.querySelector('.egd-reader-mark[data-layer="physical"]').click())
      assert.equal(await run(() => document.querySelector('.egd-reader-perspective').dataset.pov), 'physical')
      assert.equal(await spill(), 0)
      // Linked parts at another time are painted too, and the raised layer takes its sheets along.
      await session.navigate(pages.linked)
      check('linked', await paints(), ['sheets', 'faces', 'joints', 'ports', 'far'])
      const heights = () => run(() => ['polygon.egd-reader-sheet[data-position="center"]', '.egd-reader-mark'].flatMap(selector =>
        ['virtual', 'physical'].map(layer => document.querySelector(selector + '[data-layer="' + layer + '"]').getBoundingClientRect().top)))
      const flat = await heights()
      await run(() => document.querySelector('.egd-reader-layers').click())
      assert.equal(await run(() => document.querySelector('.egd-reader-table').dataset.layers), 'apart')
      const raised = (await heights()).map((top, i) => flat[i] - top)
      assert.ok(raised[0] > 10 && Math.abs(raised[0] - raised[2]) < 1.5, 'the sheet rises with its pieces: ' + raised)
      assert.ok(Math.abs(raised[1]) < 1 && Math.abs(raised[3]) < 1, 'the physical layer stays: ' + raised)
      // A dozen parts keep separate touch targets at every card width.
      await session.navigate(pages.crowd)
      await run(() => document.querySelector('.egd-reader-mark[data-layer="physical"]').click())
      await run(() => document.querySelector('[data-testid="ontology-reader-drill"]').click())
      for (const width of [680, 390, 304]) {
        await run(w => { document.body.style.width = w + 'px' }, width)
        // The reader measures its plane in a resize callback.
        await new Promise(resolve => setTimeout(resolve, 250))
        const boxes = await run(() => {
          const table = document.querySelector('.egd-reader-table').getBoundingClientRect()
          return Array.from(document.querySelectorAll('.egd-reader-plane > :is(.egd-reader-mark, .egd-reader-bunch)'), node => {
            const { left, right, top, bottom, width, height } = node.getBoundingClientRect()
            return { name: node.textContent, left: left - table.left, right: right - table.left, top, bottom, width, height, room: table.width }
          }).filter(box => box.width)
        })
        assert.ok(boxes.length >= 5 && boxes.length < 14, width + 'px shows one group: ' + boxes.length)
        for (const [i, a] of boxes.entries()) {
          assert.ok(a.width >= 43.5 && a.height >= 43.5 && a.left >= -.5 && a.right <= a.room + .5, width + ' ' + JSON.stringify(a))
          for (const b of boxes.slice(i + 1)) {
            const over = Math.min(a.right - b.left, b.right - a.left, a.bottom - b.top, b.bottom - a.top)
            assert.ok(over < 1, [width, a.name, b.name, over].join(' '))
          }
        }
      }
      // One line of source tabs above the scene, inside a card of a fixed height.
      const rows = await run(() => {
        const make = (name, ...children) => {
          const node = document.createElement('div')
          node.className = name
          node.append(...children)
          return node
        }
        const tab = document.createElement('button')
        tab.textContent = '개인'
        const body = make('egd-ontology-body', make('egd-ontology-sources', tab), make('egd-ontology-stage'))
        body.style.cssText = 'height:503px;width:600px'
        document.body.append(body)
        const [tabs, stage] = Array.from(body.children, node => node.getBoundingClientRect().height)
        body.remove()
        return [tabs, stage]
      })
      assert.ok(rows[0] > 0 && rows[0] < 60, 'the tabs take one line: ' + rows)
      assert.ok(Math.abs(rows[0] + rows[1] - 503) < 2, 'the scene takes the rest: ' + rows)
    }, { prefix: 'reader-app-sheet-' })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

test('Firefox keeps the way back clear of the side times, the path and the cards at every width', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-way-back-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(source, /^@namespace url\("http:\/\/www\.w3\.org\/1999\/xhtml"\);$/m)
  const reader = /\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//
  const { html } = crowdedFixture(t, 3)
  const inHost = name => {
    const copy = html.replace(source.match(reader)[1], '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>')
      .replace('<main class="egd-ontology-human-list-panel">', '<main class="' + name + '">')
    assert.ok(copy.includes('<main class="' + name + '">'))
    const file = path.join(dir, name + '.html')
    writeFileSync(file, copy)
    return pathToFileURL(file).href
  }
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      const chevrons = [], steps = {}
      // The saved page forbids eval, which the resize measures with. Resize before the first one opens.
      await session.setViewport(1000, 900)
      for (const host of ['egd-ontology-human-list-panel', 'egd-ontology-wiki-reader-host']) {
        const page = inHost(host)
        for (const width of [320, 360, 500, 620, 900]) for (const [layer, part] of Object.entries(intoPlane)) {
          await session.navigate(page)
          await run(w => { document.body.style.cssText = 'margin: 0; width: ' + w + 'px' }, width)
          // The reader measures its plane in a resize callback.
          await new Promise(resolve => setTimeout(resolve, 250))
          // A picked part, then the group inside it when it holds one.
          for (const next of [part, 'button.egd-reader-drill']) {
            const where = [host, width, layer, next].join(' ')
            const pressed = await run(selector => {
              const node = document.querySelector(selector)
              node?.click()
              return Boolean(node)
            }, next)
            if (!pressed) { assert.notEqual(next, part, where); continue }
            steps[layer] = next
            await new Promise(resolve => setTimeout(resolve, 250))
            const found = await run(() => {
              const home = document.querySelector('button.egd-reader-home')
              home.scrollIntoView({ block: 'center', behavior: 'instant' })
              home.focus({ focusVisible: true })
              const box = node => {
                const { left, right, top, bottom, width, height } = node.getBoundingClientRect()
                return { name: node.getAttribute('class') + ' ' + node.textContent.slice(0, 20), left, right, top, bottom, width, height }
              }
              const drawn = selector => Array.from(document.querySelectorAll(selector), box).filter(b => b.width && b.height)
              const own = box(home), style = window.getComputedStyle(home)
              return { own, room: box(document.querySelector('.egd-ontology-reader')), view: document.documentElement.clientWidth,
                pov: document.querySelector('.egd-reader-perspective').dataset.pov,
                left: drawn('button.egd-reader-wing[data-position="left"]'), times: drawn('button.egd-reader-wing[data-kind="time"]'),
                path: Array.from(home.parentElement.children).filter(n => n !== home).map(box).filter(b => b.width && b.height),
                others: drawn('.egd-reader-topic-title, button.egd-reader-wing[data-position="right"], .egd-reader-mark, ' +
                  'polygon.egd-reader-sheet, .egd-reader-dial, .egd-reader-grip'),
                onTop: home.contains(document.elementFromPoint((own.left + own.right) / 2, (own.top + own.bottom) / 2)),
                focus: document.activeElement === home && home.tabIndex === 0 && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 }
            })
            const { own, room } = found
            assert.equal(found.pov, layer, where)
            assert.ok(found.left.length && found.times.length && found.path.length && found.others.length > 1, where)
            for (const other of [...found.left, ...found.path, ...found.others]) {
              const x = Math.min(own.right, other.right) - Math.max(own.left, other.left)
              const y = Math.min(own.bottom, other.bottom) - Math.max(own.top, other.top)
              assert.equal(Math.max(0, Math.min(x, y)), 0, where + ' over ' + other.name)
            }
            for (const target of [own, ...found.times]) assert.ok(target.width >= 43.5 && target.height >= 43.5, where + ' ' + JSON.stringify(target))
            assert.ok(own.left >= Math.max(0, room.left) - .5 && own.right <= Math.min(found.view, room.right) + .5 &&
              own.top >= room.top - .5 && own.bottom <= room.bottom + .5, where + ' ' + JSON.stringify([own, room]))
            assert.ok(found.onTop && found.focus, where)
          }
        }
        assert.equal(steps.physical, 'button.egd-reader-drill', 'the device opens the group inside it')
        chevrons.push(await run(() => {
          const mark = document.createElement('span')
          mark.className = 'egd-reader-chevron'
          document.querySelector('.egd-ontology-reader').append(mark)
          const { flex, fontSize, lineHeight } = window.getComputedStyle(mark)
          return { flex, fontSize, lineHeight }
        }))
      }
      assert.deepEqual(chevrons, Array(2).fill({ flex: '0 0 auto', fontSize: '16px', lineHeight: '16px' }))
    }, { prefix: 'reader-way-back-' })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

// A plan for three programs, and a later look at them that found one, missed
// one and could not tell about the last. The documents and a second look
// disagree about the one that was found. Without that second look, the three
// parts all fit on their plane.
function verdictFixture(t, { rerun = true } = {}) {
  const f = fixture(t)
  f.save(store => {
    const binding = { root: f.root }
    const record = (target, kind, source, state) => store.recordCapability({
      expectedGraphHash: store.status().graphHash,
      record: { provider: 'nodejs', feature: 'runtime', target, layer: 'virtual', environment: 'session', aspect: 'presence',
        // An unreleased build. The reader masks its version, so the server
        // has to tell its observations apart with a group of its own.
        version: target === 'program' ? 'a1b2c3d' : '1.3', state, kind, source, timeSlice: kind === 'plan' ? 'future' : 'present',
        at: kind === 'observation' ? last : first, sourceHash: 'a'.repeat(64) },
    }, binding).id
    const take = (timeSlice, parts) => store.recordCapabilitySnapshot({ subject: 'project-wiki', concept: 'dev-wiki', layer: 'virtual',
      timeSlice, parts: parts.map(([key, evidenceId]) => ({ key, evidenceId, parentKey: null })),
      expectedGraphHash: store.status().graphHash }, binding)
    take('future', ['program', 'absent', 'unsure'].map(name => [name, record(name, 'plan', 'roadmap', 'yes')]))
    record('program', 'document_claim', 'manual', 'no')
    record('program', 'document_claim', 'release_notes', 'yes')
    take('present', [['program', record('program', 'observation', 'inspection', 'yes')],
      ...(rerun ? [['rerun', record('program', 'observation', 'runtime', 'no')]] : []),
      ['absent', record('absent', 'observation', 'inspection', 'no')],
      ['unsure', record('unsure', 'observation', 'inspection', 'unknown')]])
  })
  return pinProjections(f)
}
const verdictText = node => node.children.filter(n => n.attrs?.class === 'egd-reader-verdict').map(n => n.textContent).join()

test('the saved copy keeps each plan status and both sides of each conflict, and nothing the server used to group them', t => {
  const { graph, saved, html, topic } = verdictFixture(t)
  assert.ok(graph.readerEvidence.some(row => Number.isSafeInteger(row.conflictGroup)), 'the source does carry its local group')
  const [now, plan] = saved.frames
  assert.deepEqual(plan.rows.map(row => row.proof?.planStatus), [undefined, 'matched', 'verified_absent', 'unobserved'])
  assert.deepEqual(plan.rows.concat(now.rows).filter(row => row.proof).map(row => Object.hasOwn(row.proof, 'planStatus')),
    [true, true, true, false, false, false, false])
  const papers = { kind: 'claim_vs_claim', left: { source: 'manual', state: 'no', observedAt: first }, right: { source: 'release_notes', state: 'yes', observedAt: first } }
  const looks = { kind: 'observation_vs_observation', left: { source: 'inspection', state: 'yes', observedAt: last }, right: { source: 'runtime', state: 'no', observedAt: last } }
  assert.deepEqual(now.rows.map(row => row.proof?.conflicts), [undefined,
    [papers, { kind: 'claim_vs_observation', left: papers.left, right: looks.left }, looks],
    [papers, { kind: 'claim_vs_observation', left: papers.right, right: looks.right }, looks], undefined, undefined])
  assert.deepEqual(now.rows.map(row => row.proof?.conflicts), [topic.reader.timeline[0].root, ...topic.reader.timeline[0].parts].map(p => p.proof?.conflicts))
  assert.ok(plan.rows.every(row => !row.proof?.conflicts))
  assert.doesNotMatch(html, /conflictGroup|a1b2c3d|sourceHash|[a-f0-9]{32}|canary/i)

  const one = openSnapshot(html)
  const kinds = root => bundleParts(root, 'conflict').map(n => n.dataset.kind)
  const parts = () => one.all('part')
  assert.deepEqual(parts().map(n => [n.dataset.conflict, n.dataset.observed]), [['true', undefined], ['true', 'absent'], [undefined, 'absent'], [undefined, 'unsure']])
  assert.deepEqual(parts().slice(0, 3).map(verdictText), ['기록 엇갈림', '없음 · 엇갈림', '없음'])
  one('evidence').fire('click')
  assert.deepEqual(kinds(one('origin')), ['claim_vs_claim', 'claim_vs_observation', 'observation_vs_observation', 'claim_vs_observation', 'observation_vs_observation'])
  parts()[1].fire('click')
  assert.deepEqual(kinds(one('findings')), ['claim_vs_claim', 'claim_vs_observation', 'observation_vs_observation'])
  showPlan(one)
  assert.deepEqual(parts().map(n => [n.dataset.planStatus, verdictText(n)]), [['matched', ''], ['verified_absent', '실측에 없음'], ['unobserved', '']])
  parts()[1].fire('click')
  assert.equal(one('findings').textContent, '실측에서 없는 것으로 확인했어요.')
})

test('freezing a view rebuilds plan statuses and conflicts from known words, whatever else the model carries', t => {
  const { graph } = verdictFixture(t)
  // The shipped function over a model with fields it was never meant to see.
  const source = readFileSync(exporter, 'utf8')
  const [body] = source.match(/^const invalid = [\s\S]*?(?=^\/\/ The browser recreates)/m)
  const freeze = change => new Function('buildOntologyWorldLoopModel', 'T', body + '\nreturn freezeView')((...args) => {
    const model = buildOntologyWorldLoopModel(...args)
    for (const frame of model.focusedTopic?.reader?.timeline ?? []) for (const part of frame.parts) if (part.proof) part.proof = change(part.proof, frame)
    return model
  }, T)(graph)[0].frames
  const proofs = change => freeze(change).map(frame => frame.rows.map(row => row.proof).filter(Boolean))
  const clean = proofs(p => p)
  const secret = { conflictGroup: 7, token: 'token-canary', path: '/private/path-canary', sourceHash: 'c'.repeat(64) }
  const dirty = side => ({ ...side, ...secret, note: 'note-canary' })
  assert.deepEqual(proofs(p => ({ ...p, ...secret, ...(p.conflicts ? { conflicts: p.conflicts.map(c => ({ ...dirty(c), left: dirty(c.left), right: dirty(c.right) })) } : {}) })), clean)
  // The copy shares no object with the model it came from.
  const live = []
  const [now] = proofs(p => { live.push(...(p.conflicts ?? []).flatMap(c => [c, c.left, c.right])); return p })
  assert.ok(live.length && now.flatMap(p => p.conflicts ?? []).every(c => [c, c.left, c.right].every(o => !live.includes(o))))

  const pair = clean[0][0].conflicts[0]
  const conflictsOf = conflicts => proofs(p => ({ ...p, conflicts }))[0][0]
  for (const bad of [{ kind: 'token-canary' }, { kind: 'toString' }, { kind: undefined }, { left: null }, { right: 'manual' }, { left: { ...pair.left, source: 'token-canary' } },
    { left: { ...pair.left, source: 'constructor' } }, { left: { ...pair.left, source: ['manual'] } }, { right: { ...pair.right, state: 'unknown' } }, { right: { ...pair.right, state: 'token-canary' } },
    { right: { ...pair.right, observedAt: 'token-canary' } }, { right: { ...pair.right, observedAt: '2025-03-04' } }, { right: { ...pair.right, observedAt: Date.parse(first) } }]) {
    assert.deepEqual(conflictsOf([{ ...pair, ...bad }, pair]).conflicts, [pair], JSON.stringify(bad))
    assert.equal(Object.hasOwn(conflictsOf([{ ...pair, ...bad }]), 'conflicts'), false, JSON.stringify(bad))
  }
  for (const value of [null, {}, 'token-canary', [null], [[]]]) assert.equal(Object.hasOwn(conflictsOf(value), 'conflicts'), false)
  // A status that is missing or unfamiliar stays missing. It is never an open one.
  for (const planStatus of [undefined, null, 'token-canary', ['matched'], true, 'toString'])
    assert.ok(proofs(p => ({ ...p, planStatus })).flat().every(p => !Object.hasOwn(p, 'planStatus')), String(planStatus))
})

test('verdicts are drawn on SVG elements by name, from the palette, and in the forced colours of the system', () => {
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const start = source.indexOf('/* A verdict stands under the name'), end = source.indexOf('/* EGD-DESIGN-V9-ONTOLOGY-READER-END */')
  assert.ok(start > 0 && end > start)
  const block = source.slice(start, end), rules = flatRules(block)
  assert.doesNotMatch(block, /!important|:has\(|#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i)
  const faces = rules.filter(rule => rule.full.some(selector => /\*\|/.test(selector)))
  for (const rule of faces) {
    assert.ok(!rule.parents?.some(parent => parent.includes('*|')), 'nothing nests under an SVG element: ' + rule.full)
    // From the drawing down, every step names its element.
    for (const selector of rule.full) assert.match(selector, /^:root[^|]*\*\|svg\.egd-reader-art \*\|g\.egd-reader-occurrence > \*\|g[^|]*\*\|path[^|]*$/)
  }
  const lines = (name, forced = false) => faces.filter(rule => rule.conditions.some(c => c.includes('forced-colors')) === forced &&
    rule.full.some(s => s.includes(name) && s.endsWith('egd-reader-layer-face'))).flatMap(rule => rule.lines)
  const [absent, unsure, conflict] = ['[data-plan-status="verified_absent"]', '[data-observed="unsure"]', '[data-conflict="true"]'].map(name => lines(name))
  for (const [found, dash] of [[absent, '6 4'], [unsure, '0 5']]) assert.ok(found.includes('stroke-dasharray: ' + dash), found.join())
  assert.ok(conflict.length && !conflict.some(line => line.startsWith('stroke-dasharray')), 'a conflict is a firm line')
  for (const name of ['[data-plan-status="verified_absent"]', '[data-observed]', '[data-conflict]'])
    assert.deepEqual(lines(name, true).sort(), ['fill: Canvas', 'stroke: CanvasText'], name)
})

test('a picked part of a plan keeps the lettering of its sheet unless it has settled on the measured stone', () => {
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const start = source.indexOf('/* A verdict stands under the name'), end = source.indexOf('/* EGD-DESIGN-V9-ONTOLOGY-READER-END */')
  // Classes, attributes and states, as far as these selectors use them.
  const weight = selector => {
    const [plain, inner] = [selector.replace(/:(?:is|not)\([^()]*\)/g, ''), selector.match(/:(?:is|not)\([^()]*\)/g) ?? []]
    const count = s => (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length
    return count(plain) + inner.reduce((n, s) => n + Math.max(...s.slice(s.indexOf('(') + 1, -1).split(',').map(count)), 0)
  }
  const inscription = rules => rules.filter(rule => rule.lines.some(line => line.startsWith('color:'))).flatMap(rule =>
    rule.full.filter(s => s.endsWith('.egd-reader-inscription')).map(selector => ({ selector, lines: rule.lines, conditions: rule.conditions })))
  const added = inscription(flatRules(source.slice(start, end)))
  assert.equal(added.length, 1)
  const [{ selector, lines, conditions }] = added
  assert.deepEqual([lines, conditions], [['color: var(--plan-letter)'], []])
  assert.match(selector, /\.egd-reader-plane\[data-shape="layers"\]\[data-ink="true"\] > button\.egd-reader-mark:not\(\[data-registered="yes"\]\):is\(/)
  // The ink of a picked part is set earlier in the sheet, for every plane.
  const reader = source.slice(source.indexOf('/* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN */'), start)
  const ink = inscription(flatRules(reader)).filter(rule => rule.lines.includes('color: var(--table-ink)') && rule.selector.includes('[aria-pressed="true"]'))
  assert.ok(ink.length)
  for (const rule of ink) assert.ok(weight(selector) > weight(rule.selector), rule.selector)
})

test('Firefox keeps each verdict inside its piece and clear of every name, neighbour and line below at every width', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs')
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable')
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'reader-verdict-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const reader = /\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//
  const sheets = html => ({ saved: html, app: html.replace(source.match(reader)[1], '').replace('</head>', () => '<style data-app-sheet>' + source + '</style></head>') })
  const { html } = verdictFixture(t), pages = sheets(html)
  assert.ok(pages.app.length > html.length + source.length / 2)
  for (const [name, text] of Object.entries(sheets(verdictFixture(t, { rerun: false }).html))) pages[name + ' three'] = text
  for (const [name, text] of Object.entries(pages)) writeFileSync(path.join(dir, name + '.html'), text)
  try {
    await withHeadlessGecko(async session => {
      const run = async (fn, ...args) => (await session.send('WebDriver:ExecuteScript',
        { script: 'return (' + fn + ')(...arguments)', args })).value
      // The reader measures its plane in a resize callback.
      const settle = () => new Promise(resolve => setTimeout(resolve, 250))
      const press = async selector => {
        assert.ok(await run(selector => {
          const node = document.querySelector(selector)
          node?.click()
          return Boolean(node)
        }, selector), selector)
        await settle()
      }
      const measure = () => run(() => {
        const box = node => {
          const { left, right, top, bottom, width, height } = node.getBoundingClientRect()
          return { name: (node.getAttribute('class') || node.tagName) + ' ' + node.textContent.slice(0, 24), left, right, top, bottom, width, height }
        }
        const drawn = (root, selector) => Array.from(root.querySelectorAll(selector)).filter(n => n.getClientRects().length).map(box).filter(b => b.width && b.height)
        // The lines of a text, as far as its own element lets them show.
        const words = node => {
          const range = document.createRange(), own = box(node)
          range.selectNodeContents(node)
          const ink = range.getBoundingClientRect()
          return { ...own, left: Math.max(own.left, ink.left), right: Math.min(own.right, ink.right) }
        }
        const table = document.querySelector('.egd-reader-table')
        const marks = Array.from(table.querySelectorAll('.egd-reader-plane > .egd-reader-mark')).filter(n => n.getClientRects().length)
        // The drawn piece can be lower than the 44px button that stands on it.
        const outlines = Array.from(table.querySelectorAll('svg.egd-reader-art g.egd-reader-occurrence > g > path.egd-reader-layer-face'), box).filter(b => b.width)
        const outline = mark => {
          const own = box(mark), far = b => Math.hypot(b.left + b.right - own.left - own.right, b.top + b.bottom - own.top - own.bottom)
          return outlines.toSorted((a, b) => far(a) - far(b))[0]
        }
        const face = node => {
          const { stroke, strokeWidth, strokeDasharray, strokeLinecap } = window.getComputedStyle(node)
          return [stroke, parseFloat(strokeWidth), strokeDasharray.split(/[\s,]+/).map(n => parseFloat(n) || 0).join(' '), strokeLinecap].join(' | ')
        }
        const seat = key => face(table.querySelector('svg.egd-reader-art g.egd-reader-occurrence > g' + key + ' > path.egd-reader-layer-face'))
        return { table: box(table), spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          pieces: marks.map(mark => ({ box: box(mark), face: outline(mark), told: !!mark.querySelector('.egd-reader-verdict'),
            words: Array.from(mark.querySelectorAll('.egd-reader-inscription, .egd-reader-verdict')).filter(n => n.getClientRects().length).map(words) })),
          verdicts: Array.from(table.querySelectorAll('.egd-reader-verdict'), n => n.textContent),
          faces: Object.fromEntries(['[data-conflict="true"]', '[data-observed="absent"]:not([data-conflict])', '[data-observed="unsure"]', '[data-plan-status="verified_absent"]', '[data-plan-status="matched"]']
            .filter(key => table.querySelector('g.egd-reader-occurrence > g' + key)).map(key => [key, seat(key)])),
          around: drawn(document, '.egd-reader-dial, .egd-reader-grip, .egd-reader-topic-title, .egd-reader-ticket, button.egd-reader-home, .egd-reader-wing'),
          below: drawn(document, '.egd-reader-findings > *'), after: drawn(document, '.egd-reader-spread > :not(.egd-reader-table, .egd-reader-findings), .egd-reader-notes') }
      })
      const over = (a, b) => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)))
      const clear = (list, where) => list.forEach((a, i) => list.slice(i + 1).forEach(b => assert.equal(over(a, b), 0, where + ': ' + a.name + ' over ' + b.name)))
      const check = (found, where) => {
        assert.ok(found.spill <= 0, where + ' scrolls sideways')
        clear(found.pieces.map(p => p.box), where)
        for (const { box, face, words, told } of found.pieces) {
          assert.ok(box.width >= 43.5 && box.height >= 43.5, where + ' ' + box.name)
          // Half of the firmest outline lies inside the face. No word may touch it.
          for (const text of told ? words : []) assert.ok(text.left >= face.left + 1 && text.right <= face.right - 1 && text.top >= face.top + 1 && text.bottom <= face.bottom - 1,
            where + ' ' + text.name + ' touches its outline ' + JSON.stringify([text, face]))
          clear(words, where)
        }
        const written = found.pieces.flatMap(p => p.words)
        for (const text of written) for (const other of found.around) assert.equal(over(text, other), 0, where + ': ' + text.name + ' over ' + other.name)
        clear([found.table, ...found.below, ...found.after.filter(b => over(b, found.table) === 0)], where)
        for (const line of found.below) assert.ok(line.left >= found.table.left - .5 && line.right <= found.table.right + .5 && line.top >= found.table.bottom - .5, where + ' ' + line.name)
      }
      // How far each name on a plan stands out from the piece below it. A part
      // that has settled on the measured stone is no longer on that sheet.
      const contrast = () => run(() => {
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
        const paint = (...colors) => {
          canvas.clearRect(0, 0, 1, 1)
          for (const color of colors) {
            canvas.fillStyle = color
            canvas.fillRect(0, 0, 1, 1)
          }
          const [r, g, b] = Array.from(canvas.getImageData(0, 0, 1, 1).data, n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
          return .2126 * r + .7152 * g + .0722 * b
        }
        const table = document.querySelector('.egd-reader-table'), style = node => window.getComputedStyle(node)
        const middle = node => { const b = node.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] }
        const faces = Array.from(table.querySelectorAll('svg.egd-reader-art g.egd-reader-occurrence > g > path.egd-reader-layer-face'))
        return Object.fromEntries(Array.from(table.querySelectorAll('.egd-reader-plane > .egd-reader-mark[data-plan-status]:not([data-registered="yes"])'), mark => {
          const [x, y] = middle(mark), far = node => { const [a, b] = middle(node); return Math.hypot(a - x, b - y) }
          const [face] = faces.toSorted((a, b) => far(a) - far(b))
          // The sheet is see-through, so it takes some of the table below it.
          const below = ['Canvas', style(table).backgroundColor, style(face).fill]
          const [light, dark] = [paint(...below), paint(...below, style(mark.querySelector('.egd-reader-inscription')).color)].sort((a, b) => b - a)
          return [mark.dataset.planStatus, (light + .05) / (dark + .05)]
        }))
      })
      const open = async (name, width) => {
        await session.navigate(pathToFileURL(path.join(dir, name + '.html')).href)
        await run(w => { document.body.style.cssText = 'margin: 0; width: ' + w + 'px' }, width)
        await settle()
      }
      const showFuture = () => press('[data-testid="ontology-reader-time"][data-reader-key="time:future"]')
      // The saved page forbids eval, which the resize measures with. Resize before the first one opens.
      await session.setViewport(1000, 900)
      for (const name of ['saved', 'app']) for (const width of [304, 390, 500, 620, 900]) {
        const where = name + ' ' + width
        // What is still open is a row of round dots, unlike the dashes of an absence.
        await open(name + ' three', width)
        const three = await measure()
        check(three, where + ' three')
        assert.deepEqual([three.pieces.length, three.verdicts.map(text => text.replace('기록 ', ''))], [3, ['엇갈림', '없음', '미확인']], where)
        assert.deepEqual(['[data-observed="unsure"]', '[data-observed="absent"]:not([data-conflict])'].map(key => three.faces[key]?.split(' | ').slice(1).join(' | ')),
          ['2 | 0 5 | round', '1.5 | 6 4 | butt'], where)
        await press('.egd-reader-mark[data-observed="unsure"]')
        check(await measure(), where + ' three unsure')

        await open(name, width)
        const now = await measure()
        check(now, where)
        assert.ok(now.verdicts.length >= 2 && now.verdicts.every(text => /엇갈림|없음/.test(text)), where + ' ' + now.verdicts)
        assert.notEqual(now.faces['[data-conflict="true"]'], now.faces['[data-observed="absent"]:not([data-conflict])'], where)
        await press('.egd-reader-mark[data-conflict="true"]')
        const picked = await measure()
        check(picked, where + ' picked')
        assert.equal(picked.below.length, 3, where)
        await showFuture()
        const plan = await measure()
        check(plan, where + ' plan')
        assert.equal(plan.verdicts.join(), '실측에 없음', where)
        assert.notEqual(plan.faces['[data-plan-status="verified_absent"]'], plan.faces['[data-plan-status="matched"]'], where)
        await press('.egd-reader-mark[data-plan-status="verified_absent"]')
        const absent = await measure()
        check(absent, where + ' absent')
        assert.equal(absent.below.length, 1, where)
      }
      // A picked name stays as legible as its neighbours, by day and by night.
      for (const name of ['saved', 'app']) for (const scheme of ['light', 'dark']) {
        await open(name, 500)
        await run(scheme => { document.documentElement.style.colorScheme = scheme }, scheme)
        await showFuture()
        const pick = async (status, names) => {
          await press('.egd-reader-mark[data-plan-status="' + status + '"]')
          assert.equal(await run(status => document.querySelector('.egd-reader-mark[data-plan-status="' + status + '"]').getAttribute('aria-pressed'), status), 'true')
          const found = await contrast()
          assert.deepEqual(Object.keys(found).sort(), names)
          for (const [part, ratio] of Object.entries(found)) assert.ok(ratio >= 4.5, [name, scheme, status + ' picked', part, ratio.toFixed(2)].join(' '))
        }
        for (const status of ['verified_absent', 'unobserved', 'matched']) await pick(status, ['matched', 'unobserved', 'verified_absent'])
        await open(name, 500)
        await showFuture()
        await press('.egd-reader-plan-handle')
        for (const status of ['verified_absent', 'unobserved']) await pick(status, ['unobserved', 'verified_absent'])
      }
    // One Firefox for every width and theme. It is stopped at this limit.
    }, { prefix: 'reader-verdict-', timeoutMs: 120000 })
  } catch (error) {
    const reason = geckoSkipReason(error)
    if (!reason) throw error
    t.skip(reason)
  }
})

// A second device with the same system and settings. Every part is an occurrence
// of its own. The hook list and its checks were read on the first device only.
const stageKeys = ['presence', 'trust', 'activation']
const secondDevice = (parts, target = 'mac17-2') => parts.filter(p => !stageKeys.includes(p.key)).map(p => ({ ...p,
  key: p.key + '-b', parentKey: p.parentKey && p.parentKey + '-b',
  observation: p.key === 'host' ? { ...p.observation, target, ...(target === 'mac15-4' ? {} : { sourceHash: 'f'.repeat(64) }) } : p.observation }))
const twoDevices = parts => [...parts, ...secondDevice(parts)]

// The pieces of the two devices in the drawing's units, by the parents in the record.
function devicePieces(one, rows) {
  const row = key => rows.find(p => p.itemKey === key)
  return one.all('part').map(node => {
    const key = node.dataset.readerKey.slice('part:'.length)
    let host = row(key)
    while (host.proof.role !== 'host') host = row(host.parentKey)
    return { node, key, parentKey: row(key).parentKey, role: node.dataset.role, host: host.itemKey, ...unitSeat(node) }
  })
}
const devicePart = (one, rows, role, slot) => devicePieces(one, rows).filter(p => p.role === role)[slot].node
const pressedKeys = one => one.all('part').filter(n => n.attrs['aria-pressed'] === 'true').map(n => n.dataset.readerKey)

test('two devices with the same roles stand side by side on both planes, each under its own parts at every width', async t => {
  const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange: twoDevices }))
  const now = topic.reader.timeline.at(-1)
  assert.deepEqual(saved.frames.at(-1).rows.slice(1).map(p => p.proof.role), ['host', 'os', ...allProviders, 'list', 'approval', 'activation', 'host', 'os', ...allProviders])
  for (const width of [277, 304, 390, 470, 560, 640, 900, 1200]) atPlaneWidth(width, () => {
    for (const [one, rows] of [[mountPinTopic(topic), now.parts], [openSnapshot(html), saved.frames.at(-1).rows]]) {
      const table = one('table'), where = width + 'px '
      assert.ok(table.attrs.class.split(' ').includes('egd-reader-cutaway'), where)
      assert.deepEqual([table.dataset.shape, table.dataset.presentation, table.dataset.hosts, one('field').dataset.layered], ['layers', 'workspace', '2', 'true'])
      assert.ok(bundlePart(one('position'), 'scope').textContent === '기기 2대' && one('position').textContent.includes(T.hookStageOnly))
      workspacePlanes(one, 'present', 'virtual')
      const pieces = devicePieces(one, rows), hosts = pieces.filter(p => p.role === 'host')
      assert.deepEqual([pieces.length, new Set(pieces.map(p => p.key)).size, hosts.length], [13, 13, 2])
      for (const [i, a] of pieces.entries()) for (const b of pieces.slice(i + 1)) {
        assert.ok(!crosses(a, b), where + a.role + ' ' + b.role)
        // Where both devices have a part at one height, the first one's comes first.
        if (a.host !== b.host && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)) assert.ok(a.right <= b.left + .01, where + a.role + ' ' + b.role)
      }
      for (const host of hosts) {
        const os = pieces.find(p => p.role === 'os' && p.host === host.key)
        assert.equal(host.node.dataset.layer, 'physical')
        assert.equal(os.node.dataset.layer, 'virtual')
        assert.ok(Math.abs(os.left - host.left) < .1 && Math.abs(os.right - host.right) < .1 && os.bottom <= host.top, where)
      }
      // One way for each parent and child. Both ends lie on the parts that it joins.
      const ways = one.all('joint-path').filter(n => n.dataset.axis !== 'time')
      const parents = pieces.filter(p => p.role !== 'host')
      assert.deepEqual([ways.length, ways.filter(n => n.dataset.axis === 'layer').length], [parents.length, 2], where)
      const on = ([x, y], p) => x >= p.left - 1 && x <= p.right + 1 && y >= p.top - 1 && y <= p.bottom + 1
      for (const part of parents) {
        const holder = pieces.find(p => p.key === part.parentKey)
        assert.equal(holder.host, part.host)
        assert.equal(ways.filter(n => {
          const points = unitPoints(n.attrs.d.slice(1).replaceAll('L', ' '))
          const [a, b] = [points[0], points.at(-1)]
          return (on(a, part) && on(b, holder)) || (on(a, holder) && on(b, part))
        }).length, 1, where + part.role)
      }
    }
  })
})

test('no way of a second line passes behind the part beside it or into the column of the other device', async t => {
  // Without checks above it the hook list stands beside the three settings: four
  // parts without children. The other device holds the three alone, or the same four.
  const listed = both => parts => {
    const own = parts.filter(p => !['trust', 'activation'].includes(p.key))
    return [...own, ...secondDevice(own), ...(both ? own.filter(p => p.key === 'presence') : [])
      .map(p => ({ ...p, key: p.key + '-b', parentKey: p.parentKey + '-b' }))]
  }
  const paired = new Set()
  for (const both of [false, true]) {
    const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange: listed(both) }))
    for (const width of [277, 304, 390, 470, 560, 640, 760, 900, 1200]) atPlaneWidth(width, () => {
      for (const [one, rows] of [[mountPinTopic(topic), topic.reader.timeline.at(-1).parts], [openSnapshot(html), saved.frames.at(-1).rows]]) {
        const pieces = devicePieces(one, rows), where = [width, both, ''].join(' ')
        assert.deepEqual([one('table').dataset.hosts, pieces.length], ['2', both ? 12 : 11], where)
        const on = ([x, y], p) => x >= p.left - 1 && x <= p.right + 1 && y >= p.top - 1 && y <= p.bottom + 1
        const ways = one.all('joint-path').filter(n => n.dataset.axis !== 'time').map(n => {
          const route = unitPoints(n.attrs.d.slice(1).replaceAll('L', ' ')), ends = [route[0], route.at(-1)]
          const points = route.slice(1).flatMap(([x, y], i) => Array.from({ length: 41 }, (_, k) =>
            [route[i][0] + (x - route[i][0]) * k / 40, route[i][1] + (y - route[i][1]) * k / 40]))
          const holds = (p, q) => q.key === p.parentKey && (on(ends[0], p) && on(ends[1], q) || on(ends[0], q) && on(ends[1], p))
          return { part: pieces.find(p => pieces.some(q => holds(p, q))), points }
        })
        assert.equal(new Set(ways.map(w => w.part?.key)).size, pieces.length - 2, where)
        for (const { part, points } of ways) for (const p of pieces) if (![part.key, part.parentKey].includes(p.key)) {
          const behind = points.find(([x, y]) => x > p.left && x < p.right && y > p.top && y < p.bottom)
          assert.equal(behind, undefined, where + part.role + ' behind ' + p.role)
        }
        const hosts = pieces.filter(p => p.role === 'host')
        const [first, second] = hosts.map(h => ways.filter(w => w.part.host === h.key).flatMap(w => w.points))
        for (const [x, y] of first) for (const [u, v] of second) if (Math.abs(y - v) < 3) assert.ok(x < u, where + [x, y, u, v])
        // Two parts on a second line leave by the two sides of their line.
        for (const { key } of hosts) {
          const line = pieces.filter(p => p.host === key && ['claude', 'list'].includes(p.role)).sort((a, b) => a.left - b.left)
          const above = pieces.filter(p => p.host === key && p.role === 'antigravity')[0].top - 1
          if (line.length < 2 || line[0].top !== line[1].top || line[0].top > above) continue
          paired.add(width)
          for (const [i, side] of ['left', 'right'].entries()) {
            const { points: [from] } = ways.find(w => w.part.key === line[i].key)
            assert.ok(Math.abs(from[0] - line[i][side]) < 1, where + line[i].role)
          }
        }
      }
    })
  }
  for (const width of [390, 640, 760, 900]) assert.ok(paired.has(width), width + 'px')
})

test('of three devices the way beside the last part of each clears its upright corners and the edge of the sheet', async t => {
  // Three settings alone on each device. One stands behind the other two, and
  // its way to the system goes around them.
  const three = parts => {
    const own = parts.filter(p => !stageKeys.includes(p.key))
    return [...own, ...secondDevice(own), ...secondDevice(own, 'mac16-1').map(p => ({ ...p, key: p.key.replace(/-b$/, '-c'), parentKey: p.parentKey?.replace(/-b$/, '-c') }))]
  }
  const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange: three }))
  const around = new Map()
  for (const width of [700, 760, 840, 900, 960, 1040, 1100, 1200]) atPlaneWidth(width, () => {
    for (const [one, rows] of [[mountPinTopic(topic), topic.reader.timeline.at(-1).parts], [openSnapshot(html), saved.frames.at(-1).rows]]) {
      const pieces = devicePieces(one, rows), hosts = [...new Set(pieces.map(p => p.host))]
      assert.deepEqual([one('table').dataset.hosts, hosts.length, pieces.length], ['3', 3, 15], width + 'px')
      const sheet = one.all('sheet').find(n => n.dataset.layer === 'virtual' && n.dataset.position === 'center')
      const [topLeft, topRight, right, left] = unitPoints(sheet.attrs.points)
      const across = (a, b, y) => a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
      for (const way of one.all('joint-path').filter(n => n.dataset.axis !== 'time')) {
        const route = unitPoints(way.attrs.d.slice(1).replaceAll('L', ' '))
        if (route.length < 5) continue
        const [, from, to] = route, near = pieces.filter(p => p.bottom > from[1] && p.top < to[1] && !(route[0][1] > p.top && route[0][1] < p.bottom))
        for (const y of [from[1], to[1]]) {
          const x = across(from, to, y), edge = Math.min(x - across(topLeft, left, y), across(topRight, right, y) - x)
          assert.ok(edge >= 1, [width, 'edge', edge].join(' '))
        }
        for (const p of near) for (const y of [p.top, p.bottom]) {
          const x = across(from, to, y), gap = Math.max(x - p.right, p.left - x)
          assert.ok(gap >= 1.9, [width, hosts.indexOf(p.host), p.role, gap].join(' '))
          around.set(width, (around.get(width) || new Set()).add(hosts.indexOf(p.host)))
        }
      }
    }
  })
  for (const width of [700, 760, 840]) assert.deepEqual([...around.get(width)].sort(), [0, 1, 2], width + 'px')
})

test('a part of the second device opens its own proof, pin and level, never those of the first', async t => {
  const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange: twoDevices }))
  const [first, second] = [T.machine('Mac15,4'), T.machine('Mac17,2')]
  for (const [open, frames] of [[() => mountPinTopic(topic), topic.reader.timeline.map(f => f.parts)], [() => openSnapshot(html), saved.frames.map(f => f.rows)]]) {
    const one = open(), rows = frames.at(-1), part = (role, slot = 1) => devicePart(one, rows, role, slot)
    const proof = () => {
      one('evidence').fire('click')
      const text = one('origin').textContent
      one('origin-close').fire('click')
      return text
    }
    // Hovering lights the parts around this occurrence alone.
    part('os').fire('pointerenter')
    const lit = devicePieces(one, rows).filter(p => p.node.dataset.relate)
    assert.deepEqual(lit.map(p => p.role).sort(), ['antigravity', 'claude', 'codex', 'host', 'os'])
    assert.equal(new Set(lit.map(p => p.host)).size, 1)
    assert.ok(lit.some(p => p.node === part('os') && p.node.dataset.relate === 'focus'))
    part('os').fire('pointerleave')
    for (const role of ['codex', 'claude', 'host']) for (const [slot, name, other] of [[1, second, first], [0, first, second]]) {
      const key = part(role, slot).dataset.readerKey
      part(role, slot).fire('click')
      assert.deepEqual(pressedKeys(one), [key], role)
      assert.equal(one('perspective').dataset.pov, role === 'host' ? 'physical' : 'virtual')
      assert.ok(one('position').textContent.includes(name) && !one('position').textContent.includes(other), role)
      assert.ok(proof().includes(name) && !proof().includes(other), role)
    }
    // Both devices hold the same setting. Each keeps a pin and returns to its own piece.
    const keys = [0, 1].map(slot => part('codex', slot).dataset.readerKey)
    for (const slot of [0, 1]) {
      part('codex', slot).fire('click')
      one('keep').fire('click')
    }
    const setting = T.hookSetting('Codex')
    assert.equal(bundlePart(one('delta'), 'delta-value').textContent, T.compareValue(setting + ' · ' + first, setting + ' · ' + second))
    for (const [slot, name] of [first, second].entries()) {
      const pin = one('pin', n => n.dataset.readerKey === 'pin:' + slot)
      assert.ok(pin.attrs['aria-label'].includes(setting + ' · ' + name))
      pin.fire('click')
      assert.deepEqual(pressedKeys(one), [keys[slot]])
    }

    const opened = open(), piece = (role, slot = 0) => devicePart(opened, rows, role, slot)
    const level = () => devicePieces(opened, rows).map(p => p.role).sort()
    const [, hostB] = devicePieces(opened, rows).filter(p => p.role === 'host')
    const only = roles => {
      assert.deepEqual(level(), roles)
      assert.ok(devicePieces(opened, rows).every(p => p.host === hostB.key))
      assert.equal(Object.hasOwn(opened('table').dataset, 'hosts'), false)
    }
    hostB.node.fire('click')
    opened('drill').fire('click')
    only(['host', 'os'])
    piece('os').fire('click')
    only(['antigravity', 'claude', 'codex', 'os'])
    piece('claude').fire('click')
    assert.ok(opened('position').textContent.includes(second))
    // What compares the settings of one device stays off on the way down as well.
    for (const name of ['match', 'trace-handle']) assert.equal(opened.all(name).length, 0, name)
    opened('table').fire('keydown', 'Escape')
    only(['antigravity', 'claude', 'codex', 'os'])
    opened('back').fire('click')
    only(['host', 'os'])
    opened('back').fire('click')
    assert.equal(opened.all('part').length, 13)
    assert.equal(opened('table').dataset.hosts, '2')
    // The words, the earlier time and the way back leave both devices in place.
    opened('appearance').fire('click')
    assert.equal(opened.all('table').length, 0)
    assert.ok(opened.host.textContent.includes(first) && opened.host.textContent.includes(second))
    opened('appearance').fire('click')
    opened('dial').fire('keydown', 'Home')
    assert.deepEqual([opened('table').dataset.slice, opened('table').dataset.hosts, devicePieces(opened, frames[0]).length], ['past', '2', 10])
    devicePart(opened, frames[0], 'os', 1).fire('pointerenter')
    assert.equal(devicePieces(opened, frames[0]).filter(p => p.node.dataset.relate).length, 5)
    opened('dial').fire('keydown', 'End')
    assert.deepEqual([opened('table').dataset.slice, opened.all('part').length], ['present', 13])
  }
})

test('two devices of one model are told apart by their place in the record', async t => {
  const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders,
    arrange: parts => [...parts, ...secondDevice(parts, 'mac15-4')] }))
  const model = T.machine('Mac15,4')
  for (const [one, rows] of [[mountPinTopic(topic), topic.reader.timeline.at(-1).parts], [openSnapshot(html), saved.frames.at(-1).rows]]) {
    for (const [slot, name] of [T.numberAt(model, 1), T.numberAt(model, 2)].entries()) {
      const host = devicePart(one, rows, 'host', slot)
      assert.equal(bundlePart(host, 'piece-name').textContent, name)
      const codex = devicePart(one, rows, 'codex', slot)
      assert.ok(codex.attrs['aria-label'].includes(T.within(name + ' · ' + T.os('14.3'))))
      codex.fire('click')
      one('evidence').fire('click')
      assert.ok(one('origin').textContent.includes(T.hookSetting('Codex') + ' · ' + name))
      one('origin-close').fire('click')
      one('keep').fire('click')
    }
    assert.deepEqual(one.all('pin').map((pin, i) => pin.attrs['aria-label'].includes(T.numberAt(model, i + 1))), [true, true])
  }
})

test('the evidence and the level of a part are named with its device, by place when both are one model', async t => {
  const [first, second] = [T.machine('Mac15,4'), T.machine('Mac17,2')]
  const cases = [
    [undefined, ['']],
    [twoDevices, [first, second]],
    [parts => [...parts, ...secondDevice(parts, 'mac15-4')], [T.numberAt(first, 1), T.numberAt(first, 2)]],
  ]
  for (const [arrange, devices] of cases) {
    const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange }))
    for (const [open, rows] of [[() => mountPinTopic(topic), topic.reader.timeline.at(-1).parts], [() => openSnapshot(html), saved.frames.at(-1).rows]]) {
      const named = new Set()
      for (const [slot, device] of devices.entries()) for (const role of ['host', 'os', 'claude']) {
        const one = open()
        devicePart(one, rows, role, slot).fire('click')
        // Alone, a device adds nothing to the names of its parts.
        const name = role === 'host' ? device || first : (role === 'os' ? T.os('14.3') : T.hookSetting('Claude')) + (device && ' · ' + device)
        const labels = () => {
          assert.equal(one('evidence').attrs['aria-label'], T.selectEvidence(name))
          return one.all('drill').map(n => n.attrs['aria-label'])
        }
        // A system opens on the first press and a setting holds nothing.
        assert.deepEqual(labels(), role === 'host' ? [name + ' 하위 구성 펼치기'] : [])
        if (role === 'host') {
          one('drill').fire('click')
          assert.deepEqual(labels(), [])
        }
        named.add(one('evidence').attrs['aria-label'])
      }
      assert.equal(named.size, 3 * devices.length)
    }
  }
})

test('a check of one device never meets a check of another across two times, unless the records follow the device', async t => {
  // The earlier time gets the same hook list and checks, on each device it holds.
  const stages = ['list', 'approval', 'activation']
  const build = async (arrange, change = () => {}) => {
    const { html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange }))
    const copy = structuredClone(saved), checks = copy.frames[1].rows.filter(r => stages.includes(r.proof?.role))
    for (const [f, { rows }] of copy.frames.entries()) for (const [d, os] of rows.filter(r => r.proof?.role === 'os').entries()) {
      if (rows.some(r => r.parentKey === os.itemKey && r.proof.role === 'list')) continue
      const key = role => ['check', f, d, role].join('-')
      rows.push(...checks.map(r => ({ ...r, itemKey: key(r.proof.role), parentKey: r.proof.role === 'list' ? os.itemKey : key('list') })))
    }
    change(...copy.frames)
    return { frames: copy.frames, html: html.replace(JSON.stringify([saved]), () => JSON.stringify([copy])) }
  }
  const compare = ({ frames, html }, ...picks) => {
    const one = openSnapshot(html)
    for (const [time, slot, role] of picks) {
      one('dial').fire('keydown', time ? 'End' : 'Home')
      devicePart(one, frames[time].rows, role, slot).fire('click')
      one('keep').fire('click')
    }
    return [bundlePart(one('board'), 'board-label').textContent, one('board').dataset.checks,
      bundlePart(one('delta'), 'delta-value').textContent, bundlePart(one('delta'), 'delta-note').textContent]
  }
  const together = [T.compareTogether, 'true', T.checkSame, T.compareSeparate]
  const devices = [T.machine('Mac15,4'), T.machine('Mac17,2')]
  const said = { approval: T.sessionSetting('Codex', T.admission), activation: 'Codex 위키 훅 활성화' }
  const apart = (...picks) => [picks[0][0] === picks[1][0] ? T.comparePlaces : T.compareTimes, 'false',
    T.compareValue(...picks.map(([, slot, role]) => said[role] + ' · ' + devices[slot])), T.compareDrag]
  const pairs = (from, to) => [[[...from, 'approval'], [...to, 'activation']], [[...to, 'activation'], [...from, 'approval']]]

  // One device alone still compares its stages, now and with the time before.
  const alone = await build()
  for (const [from, to] of [[0, 1], [1, 0], [1, 1]]) for (const pair of pairs([from, 0], [to, 0])) assert.deepEqual(compare(alone, ...pair), together)

  const both = await build(twoDevices)
  for (const [from, to] of [[0, 1], [1, 0], [0, 0], [1, 1]]) for (const x of [0, 1]) for (const y of [0, 1]) {
    for (const pair of pairs([from, x], [to, y])) assert.deepEqual(compare(both, ...pair), x === y ? together : apart(...pair), [from, x, to, y].join())
  }
  // The second device came later. The first record names no device beside its parts.
  const joined = await build(parts => parts.some(p => p.key === 'presence') ? twoDevices(parts) : parts)
  assert.deepEqual(compare(joined, [0, 0, 'approval'], [1, 0, 'activation']), together)
  assert.deepEqual(compare(joined, [0, 0, 'approval'], [1, 1, 'activation']),
    [T.compareTimes, 'false', T.compareValue(said.approval, said.activation + ' · ' + devices[1]), T.compareDrag])

  // Without exactly one link from a device to itself, equal names are no proof.
  const hosts = frame => frame.rows.filter(r => r.proof?.role === 'host').map(r => r.itemKey)
  const cut = await build(twoDevices, (past, now) => { now.continued = now.continued.filter(c => c.after !== hosts(now)[0]) })
  assert.deepEqual(compare(cut, [0, 0, 'approval'], [1, 0, 'activation']), apart([0, 0, 'approval'], [1, 0, 'activation']))
  assert.deepEqual(compare(cut, [0, 1, 'approval'], [1, 1, 'activation']), together)
  const split = await build(twoDevices, (past, now) => { now.continued.push({ kind: 'continues_as', before: hosts(past)[0], after: hosts(now)[1] }) })
  for (const slot of [0, 1]) assert.deepEqual(compare(split, [0, slot, 'approval'], [1, slot, 'activation']), apart([0, slot, 'approval'], [1, slot, 'activation']))
})

test('what joins, traces or stacks the parts of one device stays off beside another, and the dial names the time', async t => {
  const shared = parts => [...twoDevices(parts), ...parts.filter(p => stageKeys.includes(p.key))
    .map(p => ({ ...p, key: p.key + '-b', parentKey: p.parentKey + '-b' }))]
  // Alone, the same record offers each of them.
  const alone = pinProjections(await workspaceFixture(t, { providers: allProviders }))
  for (const one of [mountPinTopic(alone.topic), openSnapshot(alone.html)]) {
    assert.deepEqual(['match', 'trace-handle'].map(name => one.all(name).length), [1, 4])
    assert.deepEqual([one('table').dataset.checks, Object.hasOwn(one('table').dataset, 'hosts')], ['true', false])
  }
  for (const arrange of [twoDevices, shared]) {
    const { topic, html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange }))
    for (const [one, frames] of [[mountPinTopic(topic), topic.reader.timeline.map(f => f.parts)], [openSnapshot(html), saved.frames.map(f => f.rows)]]) {
      const table = () => one('table'), rows = frames.at(-1)
      const off = () => {
        for (const name of ['match', 'trace-handle', 'trace-cue', 'trace-carry', 'check-result', 'history', 'joint']) assert.equal(one.all(name).length, 0, name)
        assert.deepEqual([table().dataset.checks, table().dataset.layered, table().dataset.joined], ['false', 'false', 'false'])
        for (const text of [T.checkHint, T.checkAbsent, T.checkSame]) assert.ok(!table().textContent.includes(text), text)
      }
      off()
      // A check is an ordinary piece here. A press or a drag never stacks it.
      const check = devicePart(one, rows, 'activation', 0)
      assert.equal(check.attrs['aria-expanded'], undefined)
      check.fire('click')
      off()
      assert.equal(devicePart(one, rows, 'activation', 0).attrs['aria-pressed'], 'true')
      drag(devicePart(one, rows, 'activation', 0), -84, 0)('pointerup')
      off()
      one('reset').fire('click')
      // Neither does a setting snap to its neighbour, or to the same one next door.
      for (const dx of [-60, 60, 300]) {
        const release = drag(devicePart(one, rows, 'antigravity', 0), dx, 0)
        assert.notEqual(table().dataset.snap, 'true')
        assert.notEqual(table().dataset.checkSnap, 'true')
        release('pointercancel')
        off()
      }
      const dial = one('dial'), before = one.all('part').length
      pointer(dial, 'pointerdown', 780, 525)
      pointer(dial, 'pointermove', 100, 525)
      const preview = one('temporary')
      assert.deepEqual([preview.dataset.slice, preview.attrs['aria-hidden']], ['past', 'true'])
      assert.ok(!preview.attrs.class.includes('egd-cut-preview') && preview.textContent.trim())
      assert.deepEqual([one.all('part').length, one.all('field').length], [before, 1])
      pointer(dial, 'pointercancel', 100, 525)
      assert.equal(one.all('temporary').length, 0)
      pointer(dial, 'pointerdown', 780, 525)
      pointer(dial, 'pointermove', 100, 525)
      pointer(dial, 'pointerup', 100, 525)
      assert.deepEqual([table().dataset.slice, table().dataset.hosts], ['past', '2'])
      off()
    }
  }
})

test('a record that leaves the owner of a part open never becomes a section of several devices', async t => {
  const extra = (parts, from, key, parentKey, patch = {}) => {
    const part = parts.find(p => p.key === from)
    return { ...part, key, parentKey, observation: { ...part.observation, ...patch } }
  }
  const plugin = { feature: 'hooks', target: 'egdesk-dev-wiki', provider: 'codex', version: 'checkout' }
  const cases = {
    'two systems on the only device': parts => [...parts, extra(parts, 'os', 'os-2', 'host')],
    'two systems on the second device': parts => [...twoDevices(parts), extra(parts, 'os', 'os-c', 'host-b')],
    'one setting twice on a device': parts => [...twoDevices(parts), extra(parts, 'codex', 'codex-c', 'os-b')],
    'a system on no device': parts => [...twoDevices(parts), extra(parts, 'os', 'os-c', null)],
    'a setting on no device': parts => [...twoDevices(parts), extra(parts, 'claude', 'claude-c', null)],
    'a device inside another': parts => twoDevices(parts).map(p => p.key === 'host-b' ? { ...p, parentKey: 'host' } : p),
    'a part without a role': parts => [...twoDevices(parts), { ...extra(parts, 'os', 'plugin', 'os-b', plugin) }],
  }
  for (const [name, arrange] of Object.entries(cases)) {
    const { topic, html } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange }))
    for (const one of [mountPinTopic(topic), openSnapshot(html)]) {
      assert.ok(!one('table').attrs.class.split(' ').includes('egd-reader-cutaway'), name)
      assert.equal(Object.hasOwn(one('table').dataset, 'hosts'), false, name)
      for (const control of ['match', 'trace-handle']) assert.equal(one.all(control).length, 0, name)
    }
  }
  // A saved record can also name an environment on the other device.
  const { html, saved } = pinProjections(await workspaceFixture(t, { providers: allProviders, arrange: twoDevices }))
  const linked = slot => {
    const copy = structuredClone(saved)
    for (const { rows } of copy.frames) {
      const [codex, systems] = [rows.filter(p => p.proof?.role === 'codex')[1], rows.filter(p => p.proof?.role === 'os')]
      codex.links = [{ kind: 'runs_on', label: '실행 환경', key: systems[slot].itemKey }]
    }
    return openSnapshot(html.replace(JSON.stringify([saved]), () => JSON.stringify([copy])))('table').attrs.class.includes('egd-reader-cutaway')
  }
  assert.deepEqual([linked(1), linked(0)], [true, false])
})
