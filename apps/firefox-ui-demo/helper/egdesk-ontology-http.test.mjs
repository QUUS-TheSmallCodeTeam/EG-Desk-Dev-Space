import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { capabilityWorkspace, projectWikiReaderGraph } from './egdesk-ontology-capabilities.mjs'
import { createWikiReader } from './egdesk-ontology-wiki-reader.mjs'
import { inspectSqliteRuntime } from './egdesk-sqlite-runtime.mjs'
import { computeBridgeBuildHash } from './egdesk-bridge-build.mjs'
import { checkExistingOntologyBridge, createOntologyHttpHandler, handleOntologyHttp, ontologyHealth, ontologyProfileId, ontologyStoragePaths, openBoundOntologyStore, prepareOntologyProfileBinding, readOntologyProfileBinding } from './egdesk-ontology-http.mjs'
import { buildOntologyResourceNodes } from './resource-utilization.mjs'

const bundled = fileURLToPath(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const fixtureGraph = readFileSync(bundled)

function fixture(t, name = 'profile-a', graph = fixtureGraph) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-ontology-http-')))
  const profilePath = path.join(root, name)
  const dataDir = path.join(root, 'data')
  mkdirSync(profilePath, { mode: 0o700 })
  writeFileSync(path.join(profilePath, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  mkdirSync(path.join(profilePath, 'chrome', 'resources', 'ontology'), { recursive: true, mode: 0o755 })
  writeFileSync(path.join(profilePath, 'chrome', 'resources', 'ontology', 'graph.json'), graph, { mode: 0o600 })
  t.after(() => {
    assert.equal(realpathSync.native(root), root)
    rmSync(root, { recursive: true, force: true })
  })
  return { root, profilePath, dataDir }
}

function request(method, url, headers = {}) {
  const req = Readable.from([])
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:39218', ...headers }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}
async function call(options, method, url, headers = {}) {
  const sent = []
  const handled = await handleOntologyHttp(request(method, url, headers), new URL(url, 'http://127.0.0.1:39218'), { ...options, send: (status, data, responseHeaders) => sent.push({ status, data, responseHeaders }) })
  assert.ok(sent.length <= 1)
  return { handled, ...sent[0] }
}
const auth = binding => ({ 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token })

test('validated profile binding preserves its original baseline and token exactly once', t => {
  const { profilePath, dataDir } = fixture(t)
  const resources = path.join(profilePath, 'chrome', 'resources')
  const existingMode = statSync(resources).mode & 0o777
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  assert.equal(statSync(resources).mode & 0o777, existingMode, 'existing profile directory permissions are unchanged')
  const paths = ontologyStoragePaths({ dataDir, profileId: binding.profileId })
  assert.deepEqual(readOntologyProfileBinding(profilePath), binding)
  assert.match(binding.profileId, /^[a-f0-9]{64}$/)
  assert.match(binding.token, /^[a-f0-9]{64}$/)
  assert.ok(paths.dbPath.endsWith(`/ontology/profiles/${binding.profileId}/ontology.sqlite`))
  assert.deepEqual(readFileSync(paths.baselinePath), fixtureGraph)
  writeFileSync(path.join(profilePath, 'chrome', 'resources', 'ontology', 'graph.json'), '{"changed":true}')
  assert.deepEqual(prepareOntologyProfileBinding({ profilePath, dataDir }), binding)
  assert.deepEqual(readFileSync(paths.baselinePath), fixtureGraph, 'later overlay copies cannot replace the preserved source')
})

test('only validated profiles and private non-symlink binding files are accepted', t => {
  const { profilePath, dataDir } = fixture(t)
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const marker = path.join(profilePath, 'chrome', 'resources', 'egdesk-ontology-binding.json')
  writeFileSync(marker, JSON.stringify({ version: 1, profileId: '0'.repeat(64), token: binding.token }), { mode: 0o600 })
  assert.throws(() => readOntologyProfileBinding(profilePath), /invalid/)
  assert.throws(() => prepareOntologyProfileBinding({ profilePath, dataDir }), /invalid/)
  assert.throws(() => readOntologyProfileBinding(path.dirname(profilePath)), /verified/)
})

test('binding refuses a readable or symlinked profile token file', { skip: process.platform === 'win32' }, t => {
  const { profilePath, dataDir } = fixture(t)
  prepareOntologyProfileBinding({ profilePath, dataDir })
  const marker = path.join(profilePath, 'chrome', 'resources', 'egdesk-ontology-binding.json')
  chmodSync(marker, 0o644)
  assert.throws(() => readOntologyProfileBinding(profilePath), /private/)
  chmodSync(marker, 0o600)
  renameSync(marker, marker + '.held')
  symlinkSync(marker + '.held', marker)
  assert.throws(() => readOntologyProfileBinding(profilePath), /private/)
})

test('loopback, profile, and token guards precede any store access', async t => {
  const a = fixture(t, 'profile-a'), b = fixture(t, 'profile-b')
  const binding = prepareOntologyProfileBinding(a)
  const other = prepareOntologyProfileBinding(b)
  let opens = 0
  const graph = { schemaVersion: 3, nodes: [], snapshots: [], occurrences: [], referenceEdges: [] }
  const store = { readGraph: () => graph, status: () => ({ initialized: true, schemaVersion: 1 }), integrity: () => ({ ok: true }) }
  const options = { binding, store: () => { opens++; return store }, runtime: inspectSqliteRuntime() }
  assert.deepEqual([(await call(options, 'GET', '/ontology/graph', { ...auth(binding), origin: 'https://evil.example' })).status, opens], [403, 0])
  assert.deepEqual([(await call(options, 'GET', '/ontology/graph', auth(other))).status, opens], [409, 0])
  assert.deepEqual([(await call(options, 'GET', '/ontology/graph', { ...auth(binding), 'x-egdesk-ontology-token': '0'.repeat(64) })).status, opens], [403, 0])
  assert.deepEqual([(await call(options, 'GET', '/ontology/graph?profile=/tmp', auth(binding))).status, opens], [404, 0])
  const result = await call(options, 'GET', '/ontology/graph', auth(binding))
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, graph)
  assert.deepEqual(result.responseHeaders, { 'X-EGDesk-Ontology-Profile': binding.profileId })
  assert.equal(opens, 1)
  assert.equal((await call(options, 'GET', '/other', auth(binding))).handled, false)
})

const wikiRoute = '/ontology/wiki-reader'
const readerBinding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
const blankGraph = () => ({ schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] })

test('only authenticated local map reads can reach the host-selected wiki reader', async () => {
  const binding = readerBinding
  let attempts = 0
  const options = { binding, mapV2: true, wikiReader: () => { attempts++; throw new Error('private-file') } }
  const read = (overrides = {}, headers = {}, route = wikiRoute, method = 'GET') =>
    call({ ...options, ...overrides }, method, route, { ...auth(binding), ...headers })
  assert.equal((await read({ binding: null })).status, 503)
  assert.equal((await read({}, { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await read({}, { host: 'example.invalid' })).status, 403)
  assert.equal((await read({}, { 'x-egdesk-ontology-token': '0'.repeat(64) })).status, 403)
  assert.equal((await read({}, { 'x-egdesk-ontology-profile': '0'.repeat(64) })).status, 409)
  assert.equal((await read({ mapV2: () => false })).status, 404)
  assert.equal((await read({ wikiReader: null })).status, 404)
  assert.equal((await read({}, {}, wikiRoute, 'POST')).status, 404)
  assert.equal((await read({}, { 'content-length': '1' })).status, 404)
  assert.equal((await read({}, { 'transfer-encoding': 'chunked' })).status, 404)
  for (const query of ['?profile=other', '?root=here', '?workspace=other', '?path=elsewhere', '?includeResources=1',
    '?index=elsewhere', '?includeActivity=1', '?includeCoverage=1', '?includePreToolEntry=1']) {
    assert.equal((await read({}, {}, wikiRoute + query)).status, 404)
  }
  const raw = { ...blankGraph(), wikiReaderAvailable: true, readerActivity: { session: 'forged-personal' } }
  const store = { readGraph: () => raw }
  const forged = { ...blankGraph(), readerCoverage: { session: 'forged-coverage' }, readerNeedsRecheck: true }
  const personal = { store: { readGraph: () => forged }, wikiReader: null }
  assert.deepEqual((await read(personal, {}, '/ontology/graph')).data, { ...blankGraph(), mapV2: true })
  assert.deepEqual((await read({ ...personal, mapV2: false }, {}, '/ontology/graph')).data, blankGraph())
  assert.deepEqual(forged.readerCoverage, { session: 'forged-coverage' })
  assert.equal(forged.readerNeedsRecheck, true)
  for (const mapV2 of [true, false]) {
    const stored = { ...blankGraph(), readerNeedsRecheck: true }
    const response = await read({ ...personal, mapV2, store: { readGraph: () => stored } }, {}, '/ontology/graph')
    assert.equal(Object.hasOwn(response.data, 'readerNeedsRecheck'), false)
  }
  const route = { ...blankGraph(), readerDecisionRoute: { counts: { assignment: { local: 4 } } } }
  for (const mapV2 of [true, false]) {
    const config = { ...personal, mapV2, store: { readGraph: () => route } }
    const graph = (await read(config, {}, '/ontology/graph')).data
    assert.equal(Object.hasOwn(graph, 'readerDecisionRoute'), false)
    assert.equal(route.readerDecisionRoute.counts.assignment.local, 4)
  }
  assert.deepEqual((await read({ store, mapV2: false }, {}, '/ontology/graph')).data, blankGraph())
  assert.equal((await read({ store: null }, {}, '/ontology/graph')).status, 503)
  assert.equal(attempts, 0)
  assert.deepEqual((await read({ store }, {}, '/ontology/graph')).data, { ...blankGraph(), mapV2: true })
  assert.equal(raw.wikiReaderAvailable, true)
  assert.deepEqual(raw.readerActivity, { session: 'forged-personal' })
  const unavailable = await read()
  assert.equal(unavailable.status, 503)
  assert.doesNotMatch(JSON.stringify(unavailable.data), /private-file/)
  assert.equal(attempts, 2)
})

test('private conversation snapshots have no HTTP switch or graph source', async () => {
  const binding = readerBinding
  const base = { ...blankGraph(), schemaVersion: 3, mapV2: true, readerOnly: true,
    readerActivity: { stage: 'local_preparation', counts: {} } }
  const marker = { entries: [{ status: 'matched', visiblePages: 7 }] }
  for (const name of ['readerConversation', 'readerPromptTrace', 'readerConversationTrace']) {
    const saved = Object.freeze({ ...blankGraph(), [name]: marker })
    const wiki = Object.freeze({ ...base, [name]: marker })
    for (const mapV2 of [true, false]) {
      const opts = { binding, mapV2, wikiReader: () => wiki, store: { readGraph: () => saved } }
      const get = url => call(opts, 'GET', url, auth(binding))
      for (const route of ['/ontology/graph', '/ontology/graph?includeResources=1']) {
        assert.deepEqual((await get(route)).data,
          mapV2 ? { ...blankGraph(), mapV2: true, wikiReaderAvailable: true } : blankGraph())
      }
      const response = await get(wikiRoute)
      if (mapV2) assert.deepEqual(response.data, base)
      else assert.equal(response.status, 404)
      assert.equal((await get(wikiRoute + '?' + name + '=1')).status, 404)
      assert.equal(wiki[name], marker)
      assert.equal(saved[name], marker)
    }
  }
})

test('a pre-tool entry summary alone is stripped from personal graphs in both map modes without changing the source', async () => {
  const binding = readerBinding
  const saved = { ...blankGraph(), readerPreToolEntry: { stage: 'pre_tool_entry', counts: { t3Delegate: 19 } } }
  const raw = structuredClone(saved)
  const store = { readGraph: () => raw }
  for (const mapV2 of [false, true]) {
    for (const route of ['/ontology/graph', '/ontology/graph?includeResources=1']) {
      const response = await call({ binding, store, mapV2 }, 'GET', route, auth(binding))
      assert.equal(response.status, 200)
      assert.deepEqual(response.data, mapV2 ? { ...blankGraph(), mapV2: true } : blankGraph())
      assert.deepEqual(raw, saved)
    }
  }
})

test('a bound schema 1 wiki cannot expose its raw graph when map V2 is disabled', async () => {
  const binding = readerBinding
  const graph = { ...blankGraph(), wikiWorkspaces: [capabilityWorkspace()], privateText: 'hidden-content' }
  const store = { readGraph: () => graph }
  const off = await call({ binding, store, mapV2: false }, 'GET', '/ontology/graph?includeResources=1', auth(binding))
  assert.equal(off.status, 503)
  assert.doesNotMatch(JSON.stringify(off.data), /hidden-content|wikiWorkspaces/)
  const on = await call({ binding, store, mapV2: true }, 'GET', '/ontology/graph', auth(binding))
  assert.deepEqual(on.data, projectWikiReaderGraph(graph))
})

function readerFixture(t) {
  const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'wiki-reader-')))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const root = path.join(tmp, 'checkout'), other = path.join(tmp, 'other')
  const profiles = path.join(tmp, 'ontology', 'profiles'), profile = 'c'.repeat(64)
  const folder = path.join(profiles, profile)
  for (const dir of [root, other, folder]) mkdirSync(dir, { mode: 0o700, recursive: true })
  const env = { EGDESK_DEV_WIKI_READER_ROOT: root, EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }
  return { env, root, other, folder, dbPath: path.join(folder, 'ontology.sqlite') }
}

function observeRuntime(store, root, provider) {
  return store.recordCapability({ expectedGraphHash: store.status().graphHash,
    record: { provider, feature: 'runtime', target: 'node', version: '24.1', layer: 'virtual', aspect: 'presence',
      kind: 'observation', environment: 'session', source: 'runtime', state: 'yes', timeSlice: 'present',
      sourceHash: 'd'.repeat(64), at: '2025-01-01T00:00:00.000Z' } }, { root })
}

test('the app advertises a separate wiki without merging it, and the reader selects only the pinned checkout', async t => {
  const { env, root, other, folder, dbPath } = readerFixture(t)
  const binding = readerBinding
  let appReads = 0
  const options = { binding, mapV2: () => true, wikiReader: createWikiReader(env),
    store: { readGraph() { appReads++; return blankGraph() } } }
  const get = route => call(options, 'GET', route, auth(binding))
  const store = openOntologyStore({ dbPath })
  let expected
  try {
    store.importGraph({ ...blankGraph(), wikiWorkspaces: [capabilityWorkspace(other), capabilityWorkspace(root)],
      privateText: 'hidden-content', originalPath: dbPath })
    observeRuntime(store, other, 'elsewhere')
    const local = observeRuntime(store, root, 'nodejs')
    expected = projectWikiReaderGraph(store.readGraph(), { root })
    assert.deepEqual(expected.snapshots.map(s => s.snapshotId), [local.snapshotId])
    const revision = store.status().graphHash
    assert.deepEqual((await get('/ontology/graph')).data, { ...blankGraph(), mapV2: true, wikiReaderAvailable: true })
    const result = await get(wikiRoute)
    assert.equal(result.status, 200)
    assert.deepEqual(result.responseHeaders, { 'X-EGDesk-Ontology-Profile': binding.profileId })
    assert.deepEqual(result.data, expected)
    assert.doesNotMatch(JSON.stringify(result.data), /elsewhere|hidden-content|wikiWorkspaces|sourceHash|membrainLog|originalPath|body/)
    assert.equal(JSON.stringify(result.data).includes(dbPath), false)
    assert.equal(JSON.stringify(result.data).includes(binding.token), false)
    assert.equal(store.status().graphHash, revision)
    assert.equal(appReads, 1)
  } finally { store.close() }

  const files = readdirSync(folder), bytes = readFileSync(dbPath)
  assert.deepEqual((await get(wikiRoute)).data, expected)
  assert.deepEqual(readdirSync(folder), files)
  assert.deepEqual(readFileSync(dbPath), bytes)
  renameSync(dbPath, dbPath + '.held')
  assert.equal((await get(wikiRoute)).status, 503)
  assert.equal(appReads, 1)
  assert.equal((await get('/ontology/graph')).data.wikiReaderAvailable, undefined)
  assert.equal(existsSync(dbPath), false)
})

const readAt = '2026-01-03T23:59:59.432Z'
const activityScope = (root, file) => createHash('sha256').update(JSON.stringify([realpathSync(root), file])).digest('hex')
// Omit constraints so duplicate keys and invalid rows can also be exercised.
const coverageTable = `CREATE TABLE hook_context_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, section TEXT,
  prepared INTEGER, repeated INTEGER, missing INTEGER)`

function activityFixture(t, { visible = true } = {}) {
  const f = readerFixture(t)
  const store = openOntologyStore({ dbPath: f.dbPath })
  let graph
  try {
    store.importGraph({ ...blankGraph(), wikiWorkspaces: [capabilityWorkspace(f.root), capabilityWorkspace(f.other)],
      readerActivity: { conversation: 'forged-wiki' }, readerCoverage: { conversation: 'forged-coverage' },
      readerDecisionRoute: { conversation: 'forged-route' }, readerPreToolEntry: { conversation: 'forged-entry' } })
    observeRuntime(store, visible ? f.root : f.other, 'nodejs')
    graph = projectWikiReaderGraph(store.readGraph(), { root: f.root })
    assert.equal(graph.snapshots.length, visible ? 1 : 0)
    assert.equal(Object.hasOwn(graph, 'readerActivity'), false)
    assert.equal(Object.hasOwn(graph, 'readerCoverage'), false)
    assert.equal(Object.hasOwn(graph, 'readerDecisionRoute'), false)
    assert.equal(Object.hasOwn(graph, 'readerPreToolEntry'), false)
  } finally { store.close() }

  const dataDir = path.join(path.dirname(f.root), 'app')
  const index = path.join(dataDir, 'agent-wiki', '.egdesk-dev-wiki.t3-index.sqlite')
  mkdirSync(path.dirname(index), { recursive: true, mode: 0o700 })
  writeFileSync(index, '', { mode: 0o600 })
  const edit = callback => {
    const db = new DatabaseSync(index)
    try { callback(db) } finally { db.close() }
  }
  // Relax the writer's checks to let the reader encounter damaged rows.
  edit(db => db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE local_decision_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, event TEXT, count INTEGER,
      PRIMARY KEY (scope_hash, utc_day, channel, event))`))
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(readAt) })
  const env = { ...f.env, EGDESK_DEV_WIKI_READER_INDEX: index }
  return { ...f, env, graph, index, dataDir, edit, scope: activityScope(f.root, f.dbPath), read: createWikiReader(env, dataDir) }
}

test('only the host-pinned wiki GET exposes 14 UTC days of local totals without changing either file', async t => {
  const { env, dataDir, graph, read, edit, index, root, other, dbPath, scope } = activityFixture(t)
  const adjacent = path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, 'e'.repeat(64), 'ontology.sqlite')
  edit(db => {
    const add = db.prepare('INSERT INTO local_decision_daily VALUES (?, ?, ?, ?, ?)')
    add.run(scope, '2025-12-21', 'common', 'guidancePrepared', 2)
    add.run(scope, '2026-01-03', 'antigravity', 'guidancePrepared', 3)
    add.run(scope, '2026-01-02', 'common', 'directiveReplaced', 4)
    add.run(scope, '2026-01-01', 'antigravity', 'delegationChecked', 7)
    add.run(scope, '2026-01-01', 'common', 'delegationConflict', 1)
    add.run(scope, '2025-12-20', 'common', 'guidancePrepared', 10)
    add.run(scope, '2026-01-04', 'common', 'guidancePrepared', 20)
    add.run(scope, '2026-01-03', 'common', 'guidanceRepeated', 30)
    add.run(scope, '2026-01-03', 'other-channel', 'guidancePrepared', 40)
    add.run(activityScope(other, dbPath), '2026-01-03', 'common', 'guidancePrepared', 50)
    add.run(activityScope(root, adjacent), '2026-01-03', 'common', 'guidancePrepared', 60)
    db.exec(coverageTable)
    const cover = db.prepare('INSERT INTO hook_context_daily VALUES (?, ?, ?, ?, ?, ?, ?)')
    cover.run(scope, '2025-12-21', 'common', 'hookEvidence', 2, 0, 1)
    cover.run(scope, '2026-01-03', 'antigravity', 'hookEvidence', 3, 7, 0)
    cover.run(scope, '2026-01-03', 'common', 'hookEvidence', 1, 0, 2)
    cover.run(scope, '2026-01-02', 'common', 'composition', 0, 4, 0)
    cover.run(scope, '2025-12-21', 'antigravity', 'design', 0, 0, 5)
    cover.run(scope, '2025-12-20', 'common', 'design', 50, 50, 50)
    cover.run(scope, '2026-01-04', 'common', 'composition', 1, 1, 1)
    cover.run(activityScope(other, dbPath), '2026-01-03', 'common', 'hookEvidence', 60, 60, 60)
    cover.run(activityScope(root, adjacent), '2026-01-03', 'antigravity', 'design', 70, 70, 70)
    db.exec('CREATE TABLE pre_tool_entry_daily (scope_hash TEXT, utc_day TEXT, channel TEXT, kind TEXT, count INTEGER)')
    const entry = db.prepare('INSERT INTO pre_tool_entry_daily VALUES (?, ?, ?, ?, ?)')
    entry.run(scope, '2025-12-21', 'common', 'command', 2)
    entry.run(scope, '2026-01-03', 'antigravity', 'command', 3)
    entry.run(scope, '2026-01-03', 'common', 'functionsWrapper', 4)
    entry.run(scope, '2026-01-03', 'common', 't3Delegate', 1)
    entry.run(scope, '2025-12-20', 'common', 'edit', 20)
    entry.run(scope, '2026-01-04', 'antigravity', 'read', 6)
    entry.run(activityScope(other, dbPath), '2026-01-03', 'common', 'command', 30)
    entry.run(activityScope(root, adjacent), '2026-01-03', 'common', 't3Delegate', 40)
    db.exec("CREATE TABLE session_state (conversation TEXT); INSERT INTO session_state VALUES ('private-canary')")
  })
  const files = () => [dbPath, index].map(file => [readdirSync(path.dirname(file)), readFileSync(file), statSync(file).mtimeMs])
  const before = files()
  const binding = readerBinding
  const store = { readGraph: blankGraph, status: () => ({ initialized: true, readerPreToolEntry: { stage: 'pre_tool_entry' } }),
    integrity: () => ({ ok: true }) }
  const options = { binding, mapV2: true, wikiReader: read, store }
  const get = route => call(options, 'GET', route, auth(binding))
  const stats = t.mock.method(fs, 'lstatSync')
  const touched = () => stats.mock.calls.some(call => call.arguments[0] === index)
  const disabledEnv = { ...env, EGDESK_DEV_WIKI_READER_INDEX: undefined }
  const disabled = createWikiReader(disabledEnv, dataDir)
  disabledEnv.EGDESK_DEV_WIKI_READER_INDEX = index
  env.EGDESK_DEV_WIKI_READER_INDEX = undefined
  assert.deepEqual(disabled({ includeActivity: true, index, EGDESK_DEV_WIKI_READER_INDEX: index }), graph)
  assert.deepEqual(read({ includeActivity: false, includeCoverage: true, includePreToolEntry: true }), graph)
  for (const route of ['/ontology/graph', '/ontology/graph?includeResources=1']) {
    assert.deepEqual((await get(route)).data, { ...blankGraph(), mapV2: true, wikiReaderAvailable: true })
  }
  const health = await get('/ontology/health')
  assert.equal(health.data.ready, true)
  assert.doesNotMatch(JSON.stringify(health.data), /readerActivity|local_preparation|readerCoverage|prompt_preparation|readerDecisionRoute|decision_route|readerPreToolEntry|pre_tool_entry/)
  assert.equal(touched(), false)
  const result = await get(wikiRoute)
  assert.equal(result.status, 200)
  assert.equal(touched(), true)
  const counts = { guidancePrepared: 5, directiveReplaced: 4, delegationChecked: 7, delegationConflict: 1 }
  const period = { firstDay: '2025-12-21', lastDay: '2026-01-03', readAt }
  const coverage = {
    hookEvidence: { prepared: 6, repeated: 7, missing: 3 },
    composition: { prepared: 0, repeated: 4, missing: 0 },
    design: { prepared: 0, repeated: 0, missing: 5 },
  }
  assert.deepEqual(result.data, { ...graph,
    readerActivity: { stage: 'local_preparation', ...period, counts },
    readerCoverage: { stage: 'prompt_preparation', ...period, counts: coverage },
    readerPreToolEntry: { stage: 'pre_tool_entry', ...period, counts: { command: 5, functionsWrapper: 4, t3Delegate: 1 } } })
  assert.deepEqual(read({ includeActivity: false }), graph, 'a subsequent snapshot export excludes live summaries')
  const json = JSON.stringify(result.data)
  for (const value of [index, root, dbPath, scope, 'session_state', 'private-canary', 'forged-wiki', 'forged-coverage',
    'guidanceRepeated', 'hook_context_daily', 'forged-entry', 'pre_tool_entry_daily', 'antigravity', 'common']) {
    assert.equal(json.includes(value), false)
  }
  t.mock.timers.tick(1000)
  const next = read()
  const tomorrow = { firstDay: '2025-12-22', lastDay: '2026-01-04', readAt: '2026-01-04T00:00:00.432Z' }
  assert.deepEqual(next.readerActivity, { stage: 'local_preparation', ...tomorrow, counts: { ...counts, guidancePrepared: 23 } })
  assert.deepEqual(next.readerCoverage, { stage: 'prompt_preparation', ...tomorrow, counts: {
    hookEvidence: { prepared: 4, repeated: 7, missing: 2 }, composition: { prepared: 1, repeated: 5, missing: 1 },
  } })
  assert.deepEqual(next.readerPreToolEntry, { stage: 'pre_tool_entry', ...tomorrow,
    counts: { command: 3, functionsWrapper: 4, t3Delegate: 1, read: 6 } })
  assert.deepEqual(files(), before)
})

test('a snapshot visible only in another checkout does not authorize an index read', t => {
  const { graph, read, index } = activityFixture(t, { visible: false })
  const stats = t.mock.method(fs, 'lstatSync')
  assert.deepEqual(read(), graph)
  assert.equal(stats.mock.calls.some(call => call.arguments[0] === index), false)
})

test('an empty activity window differs from missing, redirected or invalid totals, including live WAL rows', t => {
  const { edit, read, graph, scope } = activityFixture(t)
  assert.deepEqual(read().readerActivity, { stage: 'local_preparation',
    firstDay: '2025-12-21', lastDay: '2026-01-03', readAt, counts: {} })
  edit(db => {
    const add = db.prepare("INSERT OR REPLACE INTO local_decision_daily VALUES (?, '2026-01-03', ?, 'guidancePrepared', ?)")
    add.run(scope, 'common', 5)
    assert.deepEqual(read().readerActivity.counts, { guidancePrepared: 5 })
    for (const invalid of [null, 0, -1, 1.5, '2bad', Number.MAX_SAFE_INTEGER - 1, 9007199254740992n]) {
      add.run(scope, 'antigravity', invalid)
      assert.deepEqual(read(), graph)
    }
    db.exec('ALTER TABLE local_decision_daily RENAME TO private_data')
    assert.deepEqual(read(), graph)
    db.exec("CREATE VIEW local_decision_daily AS SELECT * FROM private_data WHERE channel = 'common'")
    assert.deepEqual(read(), graph)
  })
})

test('coverage and local activity survive a missing or unreadable sibling independently', t => {
  const { graph, read, edit, scope } = activityFixture(t)
  const local = read()
  assert.equal(Object.hasOwn(local, 'readerCoverage'), false)
  const period = { stage: 'prompt_preparation', firstDay: '2025-12-21', lastDay: '2026-01-03', readAt }
  edit(db => {
    db.exec(coverageTable)
    assert.deepEqual(read(), { ...local, readerCoverage: { ...period, counts: {} } })
    db.prepare("INSERT INTO hook_context_daily VALUES (?, '2026-01-01', 'common', 'design', 0, 2, 0)").run(scope)
    const readerCoverage = { ...period, counts: { design: { prepared: 0, repeated: 2, missing: 0 } } }
    assert.deepEqual(read(), { ...local, readerCoverage })
    const add = db.prepare("INSERT INTO local_decision_daily VALUES (?, '2026-01-01', ?, 'guidancePrepared', ?)")
    add.run(scope, 'common', 9223372036854775807n)
    add.run(scope, 'antigravity', 1)
    assert.deepEqual(read(), { ...graph, readerCoverage }, 'an overflowing activity query cannot hide coverage')
    db.exec('DROP TABLE local_decision_daily')
    assert.deepEqual(read(), { ...graph, readerCoverage })
    db.exec('DROP TABLE hook_context_daily')
    assert.deepEqual(read(), graph)
  })
})

test('invalid daily coverage, duplicates, overflow and redirected reads omit the entire coverage summary only', t => {
  const { graph, read, edit, scope } = activityFixture(t)
  edit(db => {
    db.exec(coverageTable)
    db.prepare("INSERT INTO local_decision_daily VALUES (?, '2026-01-01', 'common', 'delegationChecked', 1)").run(scope)
    const local = { ...graph, readerActivity: { stage: 'local_preparation', firstDay: '2025-12-21',
      lastDay: '2026-01-03', readAt, counts: { delegationChecked: 1 } } }
    const add = db.prepare('INSERT INTO hook_context_daily VALUES (?, ?, ?, ?, ?, ?, ?)')
    add.run(scope, '2026-01-01', 'common', 'composition', 2, 3, 4)
    add.run(scope, '2026-01-01', 'common', 'design', 1, 1, 1)
    const clean = read()
    assert.deepEqual(clean.readerCoverage.counts.composition, { prepared: 2, repeated: 3, missing: 4 })
    for (const bad of [
      ['2026-01-00', 'common', 'composition', 1, 1, 1],
      ['2026-01-01', 'common', 'composition', 1, 1, 1],
      ['2026-01-02', 'private-channel', 'composition', 1, 1, 1],
      ['2026-01-02', 'common', '__proto__', 1, 1, 1],
      ...[[0, 0, 0], [-1, 1, 1], [1, null, 1], [1, 1, 1.5], ['raw-text', 1, 1],
        [Number.MAX_SAFE_INTEGER, 0, 0], [0, 9223372036854775807n, 0]]
        .map(values => ['2026-01-02', 'antigravity', 'composition', ...values]),
    ]) {
      const row = add.run(scope, ...bad)
      assert.deepEqual(read(), local)
      db.prepare('DELETE FROM hook_context_daily WHERE rowid = ?').run(row.lastInsertRowid)
    }
    assert.deepEqual(read(), clean)
    db.exec('ALTER TABLE hook_context_daily RENAME TO private_records')
    db.exec('CREATE VIEW hook_context_daily AS SELECT * FROM private_records')
    assert.deepEqual(read(), local)
    db.exec('DROP VIEW hook_context_daily; CREATE TABLE hook_context_daily (scope_hash TEXT)')
    assert.deepEqual(read(), local)
  })
})

test('the optional index path, permissions and sidecars are checked afresh without repairing unsafe files', { skip: process.platform === 'win32' }, async t => {
  const { env, dataDir, read, graph, index } = activityFixture(t)
  const dir = path.dirname(index)
  const binding = readerBinding
  const check = file => assert.deepEqual(createWikiReader({ ...env, EGDESK_DEV_WIKI_READER_INDEX: file }, dataDir)(), graph)
  assert.deepEqual(read().readerActivity.counts, {})
  check(path.relative(process.cwd(), index))
  check(dir + '/./' + path.basename(index))
  const personal = path.join(dataDir, 'ontology', 'profiles', binding.profileId, 'agent-wiki', path.basename(index))
  mkdirSync(path.dirname(personal), { recursive: true, mode: 0o700 })
  for (const target of [personal, index + '.other', path.join(dataDir, path.basename(index))]) {
    renameSync(index, target)
    check(target)
    assert.deepEqual(read(), graph)
    assert.equal(existsSync(index), false)
    renameSync(target, index)
  }
  for (const [file, mode] of [[dir, 0o700], [index, 0o600]]) {
    chmodSync(file, mode | 0o044)
    assert.deepEqual(read(), graph)
    assert.equal(statSync(file).mode & 0o777, mode | 0o044)
    chmodSync(file, mode)
    renameSync(file, file + '.held')
    symlinkSync(file + '.held', file)
    assert.deepEqual(read(), graph)
    rmSync(file)
    renameSync(file + '.held', file)
  }
  linkSync(index, index + '.alias')
  assert.deepEqual(read(), graph)
  rmSync(index + '.alias')
  for (const suffix of ['-wal', '-shm', '-journal']) {
    symlinkSync(index, index + suffix)
    assert.deepEqual(read(), graph)
    rmSync(index + suffix)
    writeFileSync(index + suffix, 'unpaired', { mode: 0o600 })
    if (suffix === '-shm') chmodSync(index + suffix, 0o644)
    assert.deepEqual(read(), graph)
    assert.equal(readFileSync(index + suffix, 'utf8'), 'unpaired')
    rmSync(index + suffix)
  }
  writeFileSync(index + '-wal', Buffer.alloc(32), { mode: 0o600 })
  writeFileSync(index + '-shm', 'truncated', { mode: 0o600 })
  assert.deepEqual(read(), graph)
  assert.equal(readFileSync(index + '-shm', 'utf8'), 'truncated')
  rmSync(index + '-wal')
  rmSync(index + '-shm')
  assert.deepEqual(read().readerActivity.counts, {})
  writeFileSync(index, 'damaged')
  const response = await call({ binding, mapV2: true, wikiReader: read }, 'GET', wikiRoute, auth(binding))
  assert.equal(response.status, 200)
  assert.deepEqual(response.data, graph)
  assert.equal(readFileSync(index, 'utf8'), 'damaged')
})

test('missing pins, mismatched workspaces and closed sources cannot select a default or adjacent profile', async t => {
  const { env, root, other, folder, dbPath } = readerFixture(t)
  const binding = readerBinding
  const get = (overrides = {}, route = wikiRoute) => call({ binding, mapV2: true,
    wikiReader: createWikiReader({ ...env, ...overrides }), store: { readGraph: blankGraph } }, 'GET', route, auth(binding))
  for (const key of Object.keys(env)) assert.equal((await get({ [key]: undefined })).status, 404)
  assert.equal((await get({ EGDESK_DEV_WIKI_READER_ROOT: '.' })).status, 404)
  assert.equal((await get({ EGDESK_DEV_WIKI_ONTOLOGY_DIR: folder + '/../profiles' })).status, 404)
  assert.equal((await get({ EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'C'.repeat(64) })).status, 404)
  const store = openOntologyStore({ dbPath })
  try { store.importGraph({ ...blankGraph(), wikiWorkspaces: [capabilityWorkspace(root)] }) } finally { store.close() }
  assert.equal((await get()).status, 200)
  const appSource = createWikiReader(env, path.dirname(root))
  assert.equal((await call({ binding, mapV2: true, wikiReader: appSource }, 'GET', wikiRoute, auth(binding))).status, 503)
  for (const invalid of [{ EGDESK_DEV_WIKI_READER_ROOT: other }, { EGDESK_DEV_WIKI_READER_ROOT: path.join(root, 'missing') },
    { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'e'.repeat(64) }]) {
    const result = await get(invalid)
    assert.equal(result.status, 503)
    assert.equal(JSON.stringify(result.data).includes(root), false)
    assert.equal((await get(invalid, '/ontology/graph')).data.wikiReaderAvailable, undefined)
  }
  if (process.platform !== 'win32') {
    chmodSync(dbPath, 0o644)
    assert.equal((await get()).status, 503)
    chmodSync(dbPath, 0o600)
    symlinkSync(dbPath, dbPath + '-wal')
    assert.equal((await get()).status, 503)
  }
})

test('a scoped wiki envelope stays closed even for a listed checkout', async t => {
  const { env, root, dbPath } = readerFixture(t)
  const store = openOntologyStore({ dbPath })
  try {
    store.importGraph({ ...blankGraph(), wikiWorkspaces: [capabilityWorkspace(root)], scope: { agentProfileId: 'restricted' } })
  } finally { store.close() }
  const options = { binding: readerBinding, wikiReader: createWikiReader(env), mapV2: true, store: { readGraph: blankGraph } }
  assert.equal((await call(options, 'GET', wikiRoute, auth(readerBinding))).status, 503)
  assert.equal((await call(options, 'GET', '/ontology/graph', auth(readerBinding))).data.wikiReaderAvailable, undefined)
})

test('health reports the actual SQLite runtime and bounded migration data without private paths', async t => {
  const { profilePath, dataDir } = fixture(t)
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const runtime = inspectSqliteRuntime()
  const store = { status: () => ({ initialized: true, schemaVersion: 1, sourceDocumentCount: 0, sourceHash: 'abc123', graphHash: 'f'.repeat(64), import: { rawGraphHash: 'a'.repeat(64), sourceLabel: '/Users/private/original.md' }, runtime: { error: '/Users/private' } }), integrity: () => ({ ok: true, issues: [] }) }
  const health = await ontologyHealth({ binding, store, runtime: { ...runtime, error: '/Users/private/problem' } })
  assert.equal(health.profileId, binding.profileId)
  assert.equal(health.sqlite.sqliteVersion, runtime.sqliteVersion)
  assert.equal(health.sqlite.patched, runtime.patched)
  assert.equal(health.sqlite.error, 'SQLite runtime probe failed')
  assert.equal(health.baseline.sourceMode, 'graph-only')
  assert.equal(health.baseline.import.rawGraphHash, 'a'.repeat(64))
  assert.doesNotMatch(JSON.stringify(health), /\/Users\/private|sourceLabel|token/)
  const response = await call({ binding, store, runtime }, 'GET', '/ontology/health', auth(binding))
  assert.equal(response.status, 200)
  assert.equal(response.data.ready, true)
})

test('real SQLite migration imports exact bytes once and never re-seeds an initialized DB', t => {
  const original = { ...JSON.parse(fixtureGraph), sourceHash: 'profile-specific-baseline' }
  const profileBytes = Buffer.from(JSON.stringify(original, null, 2))
  const { profilePath, dataDir } = fixture(t, 'profile-a', profileBytes)
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const paths = ontologyStoragePaths({ dataDir, profileId: binding.profileId })
  let store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  assert.deepEqual(store.readGraph(), original)
  assert.deepEqual(store.exportArchive().rawGraphJson, profileBytes, 'the profile graph, not the different bundled graph, was archived')
  assert.equal(store.status().sourceDocumentCount, 0, 'no unverified Markdown is attributed to the baseline')
  assert.equal(store.integrity().ok, true)
  store.close()

  const changed = { ...original, sourceHash: 'changed-after-migration' }
  writeFileSync(paths.baselinePath, JSON.stringify(changed))
  store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  assert.deepEqual(store.readGraph(), original)
  store.close()
  renameSync(paths.baselinePath, paths.baselinePath + '.held')
  store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  assert.deepEqual(store.readGraph(), original, 'initialized storage does not require a remaining seed file')
  store.close()
})

test('an existing archive with source documents is never replaced by a later legacy seed', t => {
  const { profilePath, dataDir } = fixture(t)
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const paths = ontologyStoragePaths({ dataDir, profileId: binding.profileId })
  const graph = JSON.parse(fixtureGraph)
  const sourceBytes = Buffer.from('# archived original\n')
  let store = openOntologyStore({ dbPath: paths.dbPath })
  store.importGraph(graph, { rawGraphJson: fixtureGraph, sourceDocuments: [{ path: 'ontology/original.md', bytes: sourceBytes }], sourceLabel: '/private/source-label' })
  store.close()
  writeFileSync(paths.baselinePath, JSON.stringify({ ...graph, sourceHash: 'different-seed' }))
  store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  const archive = store.exportArchive()
  assert.deepEqual(archive.rawGraphJson, fixtureGraph)
  assert.deepEqual(archive.sourceDocuments[0].bytes, sourceBytes)
  assert.equal(store.status().sourceDocumentCount, 1)
  store.close()
})

test('invalid seed or failing SQLite returns a bounded error without falling back to JSON', async t => {
  const { profilePath, dataDir } = fixture(t, 'bad-profile', Buffer.from('{bad json'))
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  assert.throws(() => openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore }))
  const paths = ontologyStoragePaths({ dataDir, profileId: binding.profileId })
  assert.equal(readFileSync(paths.baselinePath, 'utf8'), '{bad json')
  const response = await call({ binding, store: () => { throw new Error('/Users/private/secret SQLITE_IOERR') } }, 'GET', '/ontology/graph', auth(binding))
  assert.deepEqual(response.data, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' })
  assert.equal(response.status, 503)
  writeFileSync(paths.baselinePath, fixtureGraph)
  const recovered = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  assert.deepEqual(recovered.readGraph(), JSON.parse(fixtureGraph), 'retry imports only after the preserved seed is repaired')
  recovered.close()
})

test('actual loopback HTTP reads the temporary SQLite store and refuses another profile', async t => {
  const { profilePath, dataDir } = fixture(t)
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  let handler
  const server = createServer((req, res) => void handler(req, res, new URL(req.url, 'http://127.0.0.1')))
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const port = server.address().port
    handler = createOntologyHttpHandler({ binding, store, runtime: inspectSqliteRuntime(), port })
    const base = `http://127.0.0.1:${port}`
    const result = await fetch(`${base}/ontology/graph`, { headers: auth(binding) })
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.equal(result.headers.get('x-egdesk-ontology-profile'), binding.profileId)
    assert.match(result.headers.get('access-control-expose-headers'), /X-EGDesk-Ontology-Profile/i)
    assert.deepEqual(await result.json(), JSON.parse(fixtureGraph))
    const wrong = await fetch(`${base}/ontology/graph`, { headers: { ...auth(binding), 'x-egdesk-ontology-profile': 'f'.repeat(64) } })
    assert.equal(wrong.status, 409)
    assert.equal((await wrong.json()).code, 'ONTOLOGY_PROFILE_MISMATCH')
    const untrusted = await fetch(`${base}/ontology/graph`, { headers: { ...auth(binding), origin: 'https://example.com' } })
    assert.equal(untrusted.status, 403)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    store.close()
  }
})

test('reuse preflight checks profile, real SQLite safety, and build before any profile write', async t => {
  const { profilePath, dataDir } = fixture(t)
  const profileId = ontologyProfileId(profilePath), expectedBuild = 'a'.repeat(64)
  let body, status = 200, hang = false
  let testedPort
  const server = createServer((req, res) => {
    if (hang) return
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const port = server.address().port
    testedPort = port
    const runtime = inspectSqliteRuntime()
    const valid = { ok: true, port, bridge: { buildHash: expectedBuild }, ontology: { profileId, ready: false, sqlite: runtime } }
    const check = () => checkExistingOntologyBridge({ profilePath, port, expectedBuild, timeoutMs: 200 })
    body = valid
    assert.deepEqual(await check(), { state: 'compatible' }, 'temporarily unavailable ontology is allowed')
    body = { ...valid, bridge: { buildHash: computeBridgeBuildHash() } }
    assert.deepEqual(await checkExistingOntologyBridge({ profilePath, port, timeoutMs: 200 }), { state: 'compatible' }, 'the default is the current source build')
    assert.equal(existsSync(dataDir), false, 'reuse check did not create app data')
    assert.equal(existsSync(path.join(profilePath, 'chrome', 'resources', 'egdesk-ontology-binding.json')), false)
    for (const replacement of [undefined, 'f'.repeat(64)]) {
      body = { ...valid, ontology: { ...valid.ontology, profileId: replacement } }
      await assert.rejects(check(), { code: 'BRIDGE_PROFILE_MISMATCH' })
    }
    for (const sqlite of [
      { ...runtime, sqliteVersion: '3.50.4' },
      { ...runtime, sqliteVersion: null },
      { ...runtime, patched: false },
      { ...runtime, supported: false },
      { ...runtime, nodeVersion: '23.0.0' },
      { ...runtime, error: 'unavailable' },
    ]) {
      body = { ...valid, ontology: { ...valid.ontology, sqlite } }
      await assert.rejects(check(), { code: 'BRIDGE_SQLITE_UNSAFE' })
    }
    for (const buildHash of [undefined, 'f'.repeat(64)]) {
      body = { ...valid, bridge: { buildHash } }
      await assert.rejects(check(), { code: 'BRIDGE_BUILD_MISMATCH' })
    }
    for (const invalid of [null, 'bad-json', [], 'x'.repeat(260 * 1024)]) {
      body = invalid
      await assert.rejects(check(), { code: 'BRIDGE_HEALTH_UNAVAILABLE' })
    }
    status = 503
    body = valid
    await assert.rejects(check(), { code: 'BRIDGE_HEALTH_UNAVAILABLE' })
    status = 200
    hang = true
    await assert.rejects(check(), { code: 'BRIDGE_HEALTH_UNAVAILABLE' })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  assert.deepEqual(await checkExistingOntologyBridge({ profilePath, port: testedPort, expectedBuild, timeoutMs: 200 }), { state: 'absent' })
})

test('bridge health exposes the startup build and actual runtime without a provider call', () => {
  const source = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const from = source.indexOf("if (req.method === 'GET' && route === '/health')")
  const to = source.indexOf("if (req.method === 'GET' && route === '/system/resources')", from)
  assert.ok(from >= 0 && to > from)
  const block = source.slice(from, to)
  assert.match(block, /bridge:\s*\{\s*buildHash:\s*bridgeBuild\.buildHash\s*\}/)
  assert.match(block, /ontologyHealth\(\{ binding: ontologyBinding, store: ontologyStore, runtime: sqliteRuntime \}\)/)
  assert.doesNotMatch(block, /refreshAccountState|appServerRequest/)
})

test('Mac launcher checks reuse before profile writes and again before actual reuse', () => {
  const source = readFileSync(new URL('../scripts/run-firefox-mcp-target.sh', import.meta.url), 'utf8')
  const checks = [...source.matchAll(/--check-existing-bridge/g)].map(match => match.index)
  assert.equal(checks.length, 2)
  assert.ok(checks[0] < source.indexOf('--prepare-profile'))
  assert.ok(checks[0] < source.indexOf('"$SCRIPT_DIR/write-userjs.sh"'))
  assert.ok(checks[0] < source.indexOf('cp -R'))
  assert.ok(checks[1] < source.indexOf('nohup "$SCRIPT_DIR/run-codex-bridge.sh"'))
})

test('GET /ontology/graph stays byte-identical by default while ?includeResources=1 projects ephemeral resources without mutating SQLite', async t => {
  const { profilePath, dataDir } = fixture(t)
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir })
  const store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore })
  const nowMs = Date.UTC(2026, 11, 10, 6, 0, 0)
  const resetsAtMs = nowMs + 18 * 60 * 60 * 1000
  const resetsAtIso = new Date(resetsAtMs).toISOString()

  let resourceReads = 0
  const readResourceNodes = async () => {
    resourceReads += 1
    return buildOntologyResourceNodes({
      telemetry: { cpuPct: 16, memUsedRatio: 0.4, diskFreeGb: 75, batteryPct: 100, onAcPower: true, userForegroundActive: false, activeWorkers: 0 },
      quotas: [
        {
          engineId: 'codex-weekly',
          label: 'Codex 주간 한도',
          usedRatio: 0.2,
          windowStartMs: nowMs - 6 * 24 * 60 * 60 * 1000,
          resetsAtMs,
          perishable: true,
          isPaidCredit: false,
        },
      ],
      nowMs,
    }).nodes
  }

  let handler
  const server = createServer((req, res) => void handler(req, res, new URL(req.url, 'http://127.0.0.1')))
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const port = server.address().port
    handler = createOntologyHttpHandler({ binding, store, runtime: inspectSqliteRuntime(), port, readResourceNodes })
    const base = `http://127.0.0.1:${port}`

    // 1. Default GET /ontology/graph is 100% byte-identical and never calls readResourceNodes
    const defaultRes = await fetch(`${base}/ontology/graph`, { headers: auth(binding) })
    assert.equal(defaultRes.status, 200)
    const defaultBody = await defaultRes.json()
    assert.deepEqual(defaultBody, JSON.parse(fixtureGraph))
    assert.equal(resourceReads, 0)
    assert.equal(defaultBody.nodes.some(n => n.ephemeralResourceProjection === true), false)

    // 2. Opt-in GET /ontology/graph?includeResources=1 projects local machine + quota reset timeline
    const projectedRes = await fetch(`${base}/ontology/graph?includeResources=1`, { headers: auth(binding) })
    assert.equal(projectedRes.status, 200)
    assert.equal(projectedRes.headers.get('x-egdesk-ontology-profile'), binding.profileId)
    assert.equal(resourceReads, 1)
    const projectedBody = await projectedRes.json()

    const machineNode = projectedBody.nodes.find(n => n.id === 'resource:local-machine')
    const quotaNode = projectedBody.nodes.find(n => n.id === 'resource:quota:codex-weekly')
    const resetFact = projectedBody.nodes.find(n => n.id === 'fact:resource:quota:codex-weekly:reset')
    assert.ok(machineNode && machineNode.type === 'resource' && machineNode.ephemeralResourceProjection === true)
    assert.ok(quotaNode && quotaNode.type === 'resource' && quotaNode.ephemeralResourceProjection === true)
    assert.ok(resetFact && resetFact.timeSlice === 'future' && resetFact.at === resetsAtIso && resetFact.ephemeralResourceProjection === true)

    // 3. SQLite store remains 100% unmutated after ?includeResources=1
    assert.deepEqual(store.readGraph(), JSON.parse(fixtureGraph))

    // 4. Strict query guard rejects extra params or health query with 404 before reading resources
    const badExtraParam = await fetch(`${base}/ontology/graph?includeResources=1&profile=/tmp`, { headers: auth(binding) })
    assert.equal(badExtraParam.status, 404)
    const badHealthParam = await fetch(`${base}/ontology/health?includeResources=1`, { headers: auth(binding) })
    assert.equal(badHealthParam.status, 404)
    assert.equal(resourceReads, 1)

    // 5. Loopback/token guard still enforced for ?includeResources=1
    const badToken = await fetch(`${base}/ontology/graph?includeResources=1`, { headers: { ...auth(binding), 'x-egdesk-ontology-token': '0'.repeat(64) } })
    assert.equal(badToken.status, 403)
    assert.equal(resourceReads, 1)

    // 6. Fail-safe when readResourceNodes throws: returns base graph without 503
    const throwingRes = await call({
      binding,
      store,
      runtime: inspectSqliteRuntime(),
      readResourceNodes: async () => { throw new Error('telemetry probe failed') },
    }, 'GET', '/ontology/graph?includeResources=1', auth(binding))
    assert.equal(throwingRes.status, 200)
    assert.deepEqual(throwingRes.data, JSON.parse(fixtureGraph))
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    store.close()
  }
})
