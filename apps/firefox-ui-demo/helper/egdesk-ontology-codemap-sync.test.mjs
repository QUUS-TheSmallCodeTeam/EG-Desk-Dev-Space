import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CODEMAP_RUST_FLAG,
  createCodeMapBridge,
  resolveCodeMapExecutable,
} from './egdesk-codemap-bridge.mjs'
import {
  DEFAULT_EGDESK_CONCEPT_MAPPINGS,
  deriveSeedMappingsFromGraph,
  enrichCodeLinks,
  isCodeMapAvailable,
  codeMapConceptText,
  reconcileCodeLinksForFiles,
  resolveCodeLinkFile,
  resolveCodeLinkLocation,
  seedCodeLinksFromCodeMap,
} from './egdesk-ontology-codemap-sync.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { CODEMAP_CONTEXT_KEY, CodexChatRuntime } from './codex-chat-runtime.mjs'
import { parseSyncCliArgs, runOntologySyncCli } from '../scripts/egdesk-ontology-sync-codemap.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RUST_DIR = path.resolve(HERE, '..', 'helper-rust', 'code-map')
const BUNDLED_GRAPH_PATH = fileURLToPath(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const RAW_GRAPH = fs.readFileSync(BUNDLED_GRAPH_PATH)
const BASE_GRAPH = () => JSON.parse(RAW_GRAPH.toString('utf8'))
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'codemap-sync-test',
  GIT_AUTHOR_EMAIL: 'codemap-sync-test@localhost',
  GIT_COMMITTER_NAME: 'codemap-sync-test',
  GIT_COMMITTER_EMAIL: 'codemap-sync-test@localhost',
}

function makeTempDir(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}

function makeStoreFixture(t) {
  const dir = makeTempDir('eg-sync-store-')
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(BASE_GRAPH(), { rawGraphJson: RAW_GRAPH, sourceLabel: 'sync-test' })
  t.after(() => {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { dir, dbPath, store }
}

function makeGitRepo(baseDir, name = 'repo') {
  const root = path.join(baseDir, name)
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'src', 'desk.mjs'),
    [
      'export function openDesk() {',
      '  return { ready: true, version: 1 }',
      '}',
      '',
      'export function renderCard(card) {',
      '  return card?.id ?? null',
      '}',
      '',
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(root, 'src', 'agenda.mjs'),
    'export function mergeAgenda(a, b) { return { ...a, ...b } }\n',
  )
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main'], { env: GIT_ENV })
  execFileSync('git', ['-C', root, 'add', '-A'], { env: GIT_ENV })
  execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'init'], { env: GIT_ENV })
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { env: GIT_ENV, encoding: 'utf8' }).trim()
  return { root: fs.realpathSync.native(root), head }
}

function resolveLiveBinary() {
  try {
    return resolveCodeMapExecutable({ helperRustDir: RUST_DIR, env: process.env })
  } catch {
    return null
  }
}

test('reconcileCodeLinksForFiles fails quietly without touching store when codeMap is disabled or errors', async t => {
  const { dir, store } = makeStoreFixture(t)
  const repoId = '7453f0f31234567890abcdef1234567890abcdef'
  const created = store.upsertCodeLink({
    conceptId: 'egdesk.desk',
    repoId,
    filePath: 'src/desk.mjs',
    symbolName: 'openDesk',
    fingerprint: 'fp-desk-1',
    relation: 'implemented_in',
  })
  assert.equal(created.link.status, 'active')

  // Disabled codeMap
  const disabledBridge = { isEnabled: () => false, links: async () => { throw new Error('must not be called') } }
  assert.equal(isCodeMapAvailable(disabledBridge), false)
  const resOff = await reconcileCodeLinksForFiles({
    store,
    codeMap: disabledBridge,
    repoRoot: dir,
    filePaths: ['src/desk.mjs'],
  })
  assert.equal(resOff.ok, false)
  assert.equal(resOff.code, 'CODEMAP_UNAVAILABLE')
  assert.equal(store.getCodeLink(created.link.id).status, 'active')

  // Throwing codeMap leaves existing link untouched
  const failingBridge = {
    isEnabled: () => true,
    links: async () => { throw Object.assign(new Error('stdio pipe broken'), { code: 'CODEMAP_BRIDGE_DISCONNECTED' }) },
  }
  const resErr = await reconcileCodeLinksForFiles({
    store,
    codeMap: failingBridge,
    repoRoot: dir,
    filePaths: ['src/desk.mjs'],
  })
  assert.equal(resErr.ok, false)
  assert.equal(resErr.code, 'CODEMAP_BRIDGE_DISCONNECTED')
  assert.equal(store.getCodeLink(created.link.id).status, 'active')

  // enrichCodeLinks returns unmodified links when codeMap is off
  const plain = await enrichCodeLinks({ store, codeMap: disabledBridge, repoId, repoRoot: dir })
  assert.equal(plain.length, 1)
  assert.equal(Object.hasOwn(plain[0], 'anchorState'), false)
})

test('seedCodeLinksFromCodeMap enforces confirmed basis+commitSha requirements and skips missing targets', async t => {
  const { dir, store } = makeStoreFixture(t)
  const fakeCodeMap = {
    isEnabled: () => true,
    links: async ({ path: target }) => {
      if (target === 'src/desk.mjs') {
        return {
          repo_id: '7453f0f31234567890abcdef1234567890abcdef',
          head: 'abcdef1234567890abcdef1234567890abcdef12',
          shallow: false,
          confirmable: true,
          exists: true,
          anchor_blob: 'blob-desk-1',
          technical_bundle: {
            exists: true,
            blob: 'blob-desk-1',
            symbols: [
              { path: 'src/desk.mjs#openDesk', name: 'openDesk', line: 1, end_line: 3, fingerprint: 'fp-open-1' },
            ],
          },
        }
      }
      return {
        repo_id: '7453f0f31234567890abcdef1234567890abcdef',
        head: 'abcdef1234567890abcdef1234567890abcdef12',
        shallow: false,
        confirmable: true,
        exists: false,
        anchor_blob: null,
        technical_bundle: { exists: false, blob: null, symbols: [] },
      }
    },
  }

  // Confirmed without basis -> rejected
  await assert.rejects(
    seedCodeLinksFromCodeMap({
      store,
      codeMap: fakeCodeMap,
      repoRoot: dir,
      mappings: [{ conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk' }],
      confirmation: 'confirmed',
      commitSha: 'abcdef1234567890',
    }),
    err => err.code === 'CODE_LINK_BASIS_REQUIRED',
  )

  // Confirmed without commitSha -> rejected
  await assert.rejects(
    seedCodeLinksFromCodeMap({
      store,
      codeMap: fakeCodeMap,
      repoRoot: dir,
      mappings: [{ conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk' }],
      confirmation: 'confirmed',
      basis: 'owner-chat:msg-1',
    }),
    err => err.code === 'CODE_LINK_COMMIT_REQUIRED',
  )

  // Dry run previews verified anchors and skips missing file/symbol/concept without mutating store
  const dryRes = await seedCodeLinksFromCodeMap({
    store,
    codeMap: fakeCodeMap,
    repoRoot: dir,
    dryRun: true,
    mappings: [
      { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk' },
      { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'doesNotExist' },
      { conceptId: 'egdesk.card', filePath: 'src/missing.mjs' },
      { conceptId: 'nonexistent.concept', filePath: 'src/desk.mjs' },
    ],
  })
  assert.equal(dryRes.ok, true)
  assert.equal(dryRes.dryRun, true)
  assert.equal(dryRes.created.length, 1)
  assert.equal(dryRes.created[0].nodeId, 'src/desk.mjs#openDesk')
  assert.equal(dryRes.created[0].fingerprint, 'fp-open-1')
  assert.equal(dryRes.skipped.length, 3)
  assert.deepEqual(
    dryRes.skipped.map(s => s.reason).sort(),
    ['concept_not_found', 'file_not_found', 'symbol_not_found'],
  )
  assert.equal(store.listCodeLinks({ includeStale: true }).length, 0, 'dryRun must not write to store')

  // Confirmed with valid basis and commitSha writes only verified anchors
  const confirmedRes = await seedCodeLinksFromCodeMap({
    store,
    codeMap: fakeCodeMap,
    repoRoot: dir,
    confirmation: 'confirmed',
    basis: 'chat-turn:turn-42 confirmed desk entrypoint',
    commitSha: 'abcdef1234567890',
    declaredBy: 'agent-main',
    mappings: [
      { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk' },
      { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'hallucinatedSym' },
    ],
  })
  assert.equal(confirmedRes.ok, true)
  assert.equal(confirmedRes.created.length, 1)
  assert.equal(confirmedRes.skipped.length, 1)
  assert.equal(confirmedRes.created[0].confirmation, 'confirmed')
  assert.equal(confirmedRes.created[0].basis, 'chat-turn:turn-42 confirmed desk entrypoint')
  assert.equal(confirmedRes.created[0].commitSha, 'abcdef1234567890')
  assert.equal(store.listCodeLinks({ includeStale: true }).length, 1)

  const original = store.listCodeLinks()[0]
  const proposal = { store, codeMap: fakeCodeMap, repoRoot: dir, mappings: [
    { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk', note: 'generated' },
  ] }
  for (const dryRun of [true, false]) {
    const again = await seedCodeLinksFromCodeMap({ ...proposal, dryRun })
    assert.equal(again.updated.length, 0)
    assert.equal(again.skipped[0].reason, 'already_confirmed')
    assert.deepEqual(store.getCodeLink(original.id), original)
  }
  const manual = store.upsertCodeLink({ ...original, confirmation: 'proposed', source: 'manual', note: 'manual review' }).link
  await seedCodeLinksFromCodeMap(proposal)
  assert.deepEqual(store.getCodeLink(original.id), manual)
  store.markCodeLinksStale({ repoId: original.repoId, filePath: original.filePath, reason: 'needs_review' })
  const marked = store.getCodeLink(original.id)
  assert.equal(marked.status, 'stale')
  await reconcileCodeLinksForFiles({ store, codeMap: fakeCodeMap, repoRoot: dir, filePaths: [original.filePath] })
  assert.deepEqual(store.getCodeLink(original.id), marked)
})

test('code-links for-file verifies Git without Rust and refuses path or checkout changes during lookup', async t => {
  const dir = makeTempDir('eg-file-links-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { root, head } = makeGitRepo(dir)
  const filePath = 'src/desk.mjs', target = path.join(root, filePath)
  const unavailable = { code: 'CODE_LINK_UNAVAILABLE' }
  const resolve = (changes = {}) => resolveCodeLinkFile({ repoRoot: root, filePath, isProjectCurrent: () => true, ...changes })
  let calls = 0
  const off = { enabled: false, links: () => { calls++ } }
  assert.deepEqual(await resolve({ codeMap: off }), { repoId: head })
  assert.equal(calls, 0)
  assert.deepEqual(await resolve({ codeMap: { links: async () => { throw new Error('offline') } } }), { repoId: head })
  fs.symlinkSync(path.join(root, 'src'), path.join(root, 'alias'), 'dir')
  fs.symlinkSync(target, path.join(root, 'link.mjs'))
  for (const filePath of ['alias/desk.mjs', 'link.mjs', '.git/HEAD', '.GIT/config', 'src', '../desk.mjs',
    './src/desk.mjs', 'src//desk.mjs', 'src/../src/desk.mjs', 'src\\desk.mjs', '%2e%2e/desk.mjs',
    'src/desk.mjs#run', 'src/desk.mjs?', 'missing.mjs', target]) {
    assert.deepEqual(await resolve({ filePath }), unavailable)
  }
  const live = { root, path: filePath, repo_id: head, shallow: false }
  for (const change of [{ root: dir }, { path: 'other.mjs' }, { repo_id: head.slice(0, 8) }, { shallow: true }, { confirmable: false }]) {
    assert.deepEqual(await resolve({ codeMap: { links: () => ({ ...live, ...change }) } }), unavailable)
  }
  const codeMap = { links: () => live }
  assert.deepEqual(await resolve({ codeMap, isProjectCurrent: () => false }), { code: 'CODE_LINK_NO_PROJECT' })
  assert.deepEqual(await resolve({ codeMap, isProjectCurrent: () => {
    fs.renameSync(target, target + '.bak')
    fs.symlinkSync(target + '.bak', target)
    return true
  } }), unavailable)
  fs.unlinkSync(target)
  fs.renameSync(target + '.bak', target)
  fs.mkdirSync(path.join(root, 'src', '.git'))
  assert.deepEqual(await resolve({ codeMap }), unavailable)
  fs.rmdirSync(path.join(root, 'src', '.git'))
  fs.writeFileSync(path.join(root, '.git', 'shallow'), head + '\n')
  assert.deepEqual(await resolve(), unavailable)
})

test('code-link location without Rust verifies the checkout and resolves only existing regular files', async t => {
  const dir = makeTempDir('eg-location-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { root, head } = makeGitRepo(dir)
  const link = { repoId: head, filePath: 'src/desk.mjs', nodeId: 'src/desk.mjs#openDesk', symbolName: 'openDesk', status: 'active', line: 10 }
  const locate = (changes = {}, codeMap = null) => resolveCodeLinkLocation({ link: { ...link, ...changes }, repoRoot: root, codeMap })
  assert.deepEqual(await locate(), { line: null })
  assert.deepEqual(await locate({}, { links: async () => { throw new Error('offline') } }), { line: null })
  assert.deepEqual(await locate({ repoId: '0'.repeat(40) }), { code: 'CODE_LINK_OTHER_REPO' })
  assert.deepEqual(await locate({ repoId: head.slice(0, 8) }), { code: 'CODE_LINK_UNAVAILABLE' })
  assert.deepEqual(await resolveCodeLinkLocation({ link: { ...link, filePath: 'desk.mjs' }, repoRoot: path.join(root, 'src') }),
    { code: 'CODE_LINK_UNAVAILABLE' })
  fs.symlinkSync(path.join(root, 'src'), path.join(root, 'alias'), 'dir')
  for (const filePath of ['alias/desk.mjs', '.git/HEAD', 'src', '../desk.mjs', path.join(root, link.filePath)]) {
    assert.deepEqual(await locate({ filePath }), { code: 'CODE_LINK_UNAVAILABLE' })
  }
  assert.deepEqual(await locate({ filePath: 'gone.mjs' }), { code: 'CODE_LINK_UNAVAILABLE' })
  assert.deepEqual(await locate({ repoId: '0'.repeat(40), filePath: 'gone.mjs' }), { code: 'CODE_LINK_OTHER_REPO' })
  fs.mkdirSync(path.join(root, 'src', '.git'))
  assert.deepEqual(await locate(), { code: 'CODE_LINK_UNAVAILABLE' })
  fs.rmdirSync(path.join(root, 'src', '.git'))
  fs.writeFileSync(path.join(root, '.git', 'shallow'), head + '\n')
  assert.deepEqual(await locate(), { code: 'CODE_LINK_UNAVAILABLE' })
})

test('code-link location checks the exact symbol after a truncated file response, and the live blob for line ranges', async t => {
  const root = makeTempDir('eg-anchor-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, 'app.mjs'), '\nexport function run() {}\n')
  const repoId = 'f'.repeat(64)
  const live = { root, repo_id: repoId, shallow: false, exists: true }
  const codeMap = { links: async ({ path }) => path === 'app.mjs'
    ? { ...live, path, anchor_blob: 'file-fp', technical_bundle: { symbols: Array(200).fill({}) } }
    : { ...live, path, anchor_blob: 'symbol-fp', technical_bundle: { line: 2 } } }
  const locate = (symbolName, fingerprint, status = 'active') => resolveCodeLinkLocation({ repoRoot: root, codeMap,
    link: { repoId, filePath: 'app.mjs', nodeId: 'app.mjs#' + symbolName, symbolName, status, fingerprint } })
  assert.deepEqual(await locate('run', 'symbol-fp'), { line: 2 })
  assert.deepEqual(await locate('run', 'symbol-fp', 'stale'), { line: null })
  assert.deepEqual(await locate('L2', 'file-fp'), { line: 2 })
  assert.deepEqual(await locate('L2', 'old-fp'), { line: null })
})

test('live Rust code-map integration: seed, enrich, reconcile stale/recover, file deletion/restore, and CLI', async t => {
  const bin = resolveLiveBinary()
  if (!bin) {
    t.skip('Rust code-map binary not available in this checkout')
    return
  }

  const baseDir = makeTempDir('eg-sync-live-')
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }))
  const { root: repoRoot, head } = makeGitRepo(baseDir)

  const profile = 'a'.repeat(64)
  const dataDir = path.join(baseDir, 'data')
  const dbPath = path.join(dataDir, 'ontology', 'profiles', profile, 'ontology.sqlite')
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 })
  const store = openOntologyStore({ dbPath })
  store.importGraph(BASE_GRAPH(), { rawGraphJson: RAW_GRAPH, sourceLabel: 'live-sync' })
  t.after(() => store.close())

  const codeMap = createCodeMapBridge({
    env: { ...process.env, [CODEMAP_RUST_FLAG]: 'on' },
    executable: bin,
    defaultCwd: repoRoot,
    allowedRoots: [repoRoot],
  })
  t.after(() => codeMap.close())

  // 1) Seed real file & symbol anchors + verify missing ones are skipped
  const seeded = await seedCodeLinksFromCodeMap({
    store,
    codeMap,
    repoRoot,
    declaredBy: 'sync-live-test',
    mappings: [
      { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk', relation: 'implemented_in' },
      { conceptId: 'egdesk.card', filePath: 'src/desk.mjs', symbolName: 'renderCard', relation: 'implemented_in' },
      { conceptId: 'egdesk.agenda', filePath: 'src/agenda.mjs', relation: 'implemented_in' },
      { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'ghostSymbol', relation: 'implemented_in' },
      { conceptId: 'egdesk.card', filePath: 'src/ghost.mjs', relation: 'implemented_in' },
    ],
  })
  assert.equal(seeded.ok, true)
  assert.equal(seeded.created.length, 3)
  assert.equal(seeded.skipped.length, 2)
  assert.equal(seeded.commitSha, head)

  const openDeskLink = seeded.created.find(l => l.symbolName === 'openDesk')
  const renderCardLink = seeded.created.find(l => l.symbolName === 'renderCard')
  const agendaLink = seeded.created.find(l => l.filePath === 'src/agenda.mjs')
  assert.ok(openDeskLink && renderCardLink && agendaLink)
  assert.equal(openDeskLink.line, 1)
  assert.equal(openDeskLink.endLine, 3)
  const location = () => resolveCodeLinkLocation({ link: store.getCodeLink(openDeskLink.id), codeMap, repoRoot })
  assert.deepEqual(await location(), { line: 1 })

  // The same Rust response may carry no notes. Public links can still explain
  // an explicitly selected source, without sending ontology data to Rust.
  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => {} })
  chat.codeMap = {
    enabled: () => true,
    context: (...args) => codeMap.context(...args),
    concepts: (params, result) => codeMapConceptText({ store, codeMap, params, result }),
  }
  const openContext = () => chat.prepareCodeMapContext({ openFiles: ['src/desk.mjs'] }, {}, { cwd: repoRoot })
  assert.equal(await openContext(), null)
  assert.equal(fs.existsSync(path.join(repoRoot, '.git/code-map/map.sqlite')), false)
  execFileSync(bin, ['--cwd', repoRoot, 'scan'], { env: GIT_ENV })
  const rustResult = await codeMap.context({ cwd: repoRoot, paths: ['src/desk.mjs'], createIfMissing: false })
  assert.equal(rustResult.root, repoRoot)
  assert.equal(rustResult.repo_id, openDeskLink.repoId)
  assert.equal(rustResult.has_map, true)
  assert.equal(store.turnCodeConcepts({ repoRoot, repoId: rustResult.repo_id, filePaths: ['src/desk.mjs'] }).length, 2)
  const initialContext = await openContext()
  assert.match(initialContext, /제안.*egdesk\.desk.*implemented_in.*src\/desk\.mjs/)
  assert.match(initialContext, /제안.*egdesk\.card/)
  assert.doesNotMatch(initialContext, /egdesk\.agenda|확정/)

  // 2) Enrich read-only: all 3 links are current with live line ranges
  const enrichedBefore = await enrichCodeLinks({ store, codeMap, repoRoot, includeStale: true })
  assert.equal(enrichedBefore.length, 3)
  for (const item of enrichedBefore) {
    assert.equal(item.anchorState, 'current')
    assert.equal(item.anchorExists, true)
  }
  const enrichedOpen = enrichedBefore.find(l => l.id === openDeskLink.id)
  assert.deepEqual(enrichedOpen.lineRange, { start: 1, end: 3 })

  const repeat = { store, codeMap, repoRoot, mappings: [
    { conceptId: 'egdesk.desk', filePath: 'src/desk.mjs', symbolName: 'openDesk' },
  ] }
  const first = store.getCodeLink(openDeskLink.id)
  for (const dryRun of [true, false]) {
    const again = await seedCodeLinksFromCodeMap({ ...repeat, dryRun, commitSha: 'abcdef1234567890' })
    assert.equal(again.updated.length, 0)
    assert.equal(again.skipped[0].reason, 'unchanged')
    assert.deepEqual(store.getCodeLink(openDeskLink.id), first)
  }

  // 3) Edit ONLY openDesk body -> reconcile marks openDesk stale (`codemap_reconcile`), leaves renderCard active!
  const deskFile = path.join(repoRoot, 'src', 'desk.mjs')
  const origDeskContent = fs.readFileSync(deskFile, 'utf8')
  fs.writeFileSync(deskFile, origDeskContent.replace('version: 1', 'version: 2'))

  assert.deepEqual(await location(), { line: null })
  // Seeding must not rewrite the stored evidence just before reconciliation.
  const changed = await seedCodeLinksFromCodeMap(repeat)
  assert.equal(changed.skipped[0].reason, 'fingerprint_changed')
  assert.deepEqual(store.getCodeLink(openDeskLink.id), first)

  // Before reconcile: read-only enrich already detects anchorState='stale' without changing DB status
  const enrichedEdited = await enrichCodeLinks({ store, codeMap, repoRoot, filePath: 'src/desk.mjs', includeStale: true })
  const changedContext = await openContext()
  assert.doesNotMatch(changedContext, /egdesk\.desk/)
  assert.match(changedContext, /egdesk\.card/)
  assert.equal(enrichedEdited.find(l => l.id === openDeskLink.id).anchorState, 'stale')
  assert.equal(enrichedEdited.find(l => l.id === renderCardLink.id).anchorState, 'current')
  assert.equal(store.getCodeLink(openDeskLink.id).status, 'active', 'enrichCodeLinks must remain read-only')

  // Reconcile persists stale status
  const recStale = await reconcileCodeLinksForFiles({ store, codeMap, repoRoot, filePaths: ['src/desk.mjs'] })
  assert.equal(recStale.ok, true)
  assert.equal(recStale.markedStaleCount, 1)
  assert.equal(recStale.recoveredCount, 0)
  assert.deepEqual(recStale.staleIds, [openDeskLink.id])
  assert.equal(store.getCodeLink(openDeskLink.id).status, 'stale')
  assert.equal(store.getCodeLink(openDeskLink.id).staleReason, 'codemap_reconcile')
  assert.equal(store.getCodeLink(renderCardLink.id).status, 'active')

  // 4) Revert edit -> reconcile recovers openDesk back to active!
  fs.writeFileSync(deskFile, origDeskContent)
  const recRecover = await reconcileCodeLinksForFiles({ store, codeMap, repoRoot, filePaths: ['src/desk.mjs'] })
  assert.equal(recRecover.ok, true)
  assert.equal(recRecover.markedStaleCount, 0)
  assert.equal(recRecover.recoveredCount, 1)
  assert.deepEqual(recRecover.recoveredIds, [openDeskLink.id])
  assert.equal(store.getCodeLink(openDeskLink.id).status, 'active')
  assert.equal(store.getCodeLink(openDeskLink.id).staleReason, null)

  // 5) Delete file -> enrich reports 'missing' and reconcile marks stale; restore -> recovers active
  const agendaFile = path.join(repoRoot, 'src', 'agenda.mjs')
  const origAgenda = fs.readFileSync(agendaFile, 'utf8')
  fs.unlinkSync(agendaFile)

  const enrichedMissing = await enrichCodeLinks({ store, codeMap, repoRoot, filePath: 'src/agenda.mjs', includeStale: true })
  assert.equal(enrichedMissing[0].anchorState, 'missing')
  assert.equal(enrichedMissing[0].anchorExists, false)

  const recDeleted = await reconcileCodeLinksForFiles({ store, codeMap, repoRoot, filePaths: ['src/agenda.mjs'] })
  assert.equal(recDeleted.ok, true)
  assert.deepEqual(recDeleted.staleIds, [agendaLink.id])
  assert.equal(store.getCodeLink(agendaLink.id).status, 'stale')

  fs.writeFileSync(agendaFile, origAgenda)
  const recRestored = await reconcileCodeLinksForFiles({ store, codeMap, repoRoot, filePaths: ['src/agenda.mjs'] })
  assert.equal(recRestored.ok, true)
  assert.deepEqual(recRestored.recoveredIds, [agendaLink.id])
  assert.equal(store.getCodeLink(agendaLink.id).status, 'active')

  // 6) CLI --reconcile-only --dry-run on this temp profile DB
  let outBuf = ''
  let errBuf = ''
  const cliRes = await runOntologySyncCli(
    ['--repo', repoRoot, '--data-dir', dataDir, '--profile', profile, '--dry-run', '--reconcile-only', '--code-map-bin', bin, '--json'],
    { stdout: { write: chunk => { outBuf += chunk } }, stderr: { write: chunk => { errBuf += chunk } } },
  )
  assert.equal(cliRes.exitCode, 0, errBuf)
  const parsed = JSON.parse(outBuf)
  assert.equal(parsed.mode, 'dry-run')
  assert.equal(parsed.reconcileOnly, true)
  assert.equal(parsed.reconcile.counts.current, 3)
  assert.equal(parsed.reconcile.counts.stale, 0)
})

test('turn concepts require an exact, non-shallow map and matching live source paths', async () => {
  const params = { cwd: '/work', paths: ['src/desk.mjs', '../wrong', '/other/secret'] }
  const result = { root: '/work', repo_id: '1'.repeat(40), shallow: false, has_map: true,
    notes: [{ path: 'src/desk.mjs' }, { path: 'src/app.mjs#render', stale: 0 }, { path: 'src/gone', stale: 1 }] }
  const calls = []
  const store = { turnCodeConcepts(request) { calls.push(request); return [] } }
  for (const invalid of [{ root: '/elsewhere' }, { repo_id: 'bad' }, { shallow: true }, { has_map: false }]) {
    assert.equal(await codeMapConceptText({ store, params, result: { ...result, ...invalid } }), '')
  }
  assert.equal(calls.length, 0)
  assert.equal(await codeMapConceptText({ store, params, result }), '')
  assert.deepEqual(calls, [{ repoRoot: '/work', repoId: result.repo_id, filePaths: ['src/desk.mjs', 'src/app.mjs'] }])
})

test('codex-chat-runtime prepareCodeMapContext is opt-in, enforces 0-byte secrets, 800ms timeout, 1200-char cap, and silent fallback', async () => {
  const runtime = new CodexChatRuntime({ request: async () => ({}), respond: () => {} })
  const cwd = os.tmpdir()

  // 1) Default off -> returns null without calling anything
  assert.equal(runtime.codeMap, null)
  assert.equal(await runtime.prepareCodeMapContext({ message: 'check desk store' }, {}, { cwd }), null)

  // Disabled handle -> never calls context()
  let calls = 0
  runtime.codeMap = {
    enabled: () => false,
    context: async () => { calls += 1; return { context_text: 'should not run' } },
  }
  assert.equal(await runtime.prepareCodeMapContext({ message: 'check desk store' }, {}, { cwd }), null)
  assert.equal(calls, 0)

  // 2) Enabled -> passes prompt + sanitized openFiles and returns lightweight context
  const received = []
  runtime.codeMap = {
    enabled: () => true,
    context: async (params, opts) => {
      received.push({ params, opts })
      return { context_text: 'code-map notes:\n- apps/firefox-ui-demo/helper/egdesk-desk-store.mjs: Desk store' }
    },
  }
  const block = await runtime.prepareCodeMapContext(
    {
      message: 'Where is Desk state stored?',
      openFiles: ['apps/firefox-ui-demo/helper/egdesk-desk-store.mjs', '../outside/secret.txt'],
    },
    {},
    { cwd },
  )
  assert.equal(received.length, 1)
  assert.equal(received[0].opts.timeoutMs, 800)
  assert.equal(received[0].params.prompt, 'Where is Desk state stored?')
  assert.deepEqual(received[0].params.paths, ['apps/firefox-ui-demo/helper/egdesk-desk-store.mjs'])
  assert.equal(received[0].params.rejectSecrets, true)
  assert.equal(CODEMAP_CONTEXT_KEY, 'egdesk_codemap_context')
  assert.match(block, /egdesk-desk-store\.mjs/)

  // 3) 0-byte secret protection on prompt (never leaves to codeMap) and on returned context_text (never enters turn)
  const syntheticSecret = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-')
  const secretCalls = []
  runtime.codeMap = {
    enabled: () => true,
    context: async params => { secretCalls.push(params); return { context_text: 'ok' } },
  }
  const blockedPrompt = await runtime.prepareCodeMapContext({ message: `use ${syntheticSecret} please` }, {}, { cwd })
  assert.equal(blockedPrompt, null)
  assert.equal(secretCalls.length, 0, 'secret-bearing prompt without safe open files must not call codeMap.context')

  runtime.codeMap = {
    enabled: () => true,
    context: async () => ({ context_text: `leaked ${syntheticSecret}` }),
  }
  assert.equal(await runtime.prepareCodeMapContext({ message: 'check' }, {}, { cwd }), null)

  // 4) 1200-char hard limit
  runtime.codeMap = {
    enabled: () => true,
    context: async () => ({ context_text: 'x'.repeat(2500) }),
  }
  const clipped = await runtime.prepareCodeMapContext({ message: 'long output' }, {}, { cwd })
  assert.ok(typeof clipped === 'string' && clipped.length <= 1200 && clipped.endsWith('...'))

  // 5) 800ms timeout fallback (using fake timer so test finishes immediately)
  const timedRuntime = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => {},
    setTimer: fn => { setImmediate(fn); return 1 },
    clearTimer: () => {},
  })
  timedRuntime.codeMap = {
    enabled: () => true,
    context: () => new Promise(() => {}),
  }
  assert.equal(await timedRuntime.prepareCodeMapContext({ message: 'slow' }, {}, { cwd }), null)
  timedRuntime.codeMap.context = async () => ({ context_text: 'public memo' })
  for (const read of [() => new Promise(() => {}), () => { throw new Error('offline') }, () => syntheticSecret]) {
    timedRuntime.codeMap.concepts = read
    assert.equal(await timedRuntime.prepareCodeMapContext({ message: 'partial' }, {}, { cwd }), 'public memo')
  }

  // 6) Error / empty result -> silent null fallback
  runtime.codeMap = {
    enabled: () => true,
    context: async () => { throw new Error('boom') },
  }
  assert.equal(await runtime.prepareCodeMapContext({ message: 'error' }, {}, { cwd }), null)
  runtime.codeMap = {
    enabled: () => true,
    context: async () => ({ context_text: '   ' }),
  }
  assert.equal(await runtime.prepareCodeMapContext({ message: 'empty' }, {}, { cwd }), null)
})

test('CLI argument parser and deriveSeedMappingsFromGraph validate inputs and filter to existing concepts', () => {
  assert.throws(() => parseSyncCliArgs([]), /--repo is required/)
  assert.throws(() => parseSyncCliArgs(['--repo', '/tmp', '--data-dir', '/tmp', '--profile', 'not-hex']), /64-character/)
  assert.throws(
    () => parseSyncCliArgs(['--repo', '/tmp', '--data-dir', '/tmp', '--profile', 'a'.repeat(64), '--dry-run', '--apply']),
    /Cannot combine/,
  )
  const defaults = parseSyncCliArgs(['--repo', '/tmp', '--data-dir', '/tmp', '--profile', 'b'.repeat(64)])
  assert.equal(defaults.dryRun, true)
  assert.equal(defaults.apply, false)
  assert.equal(defaults.reconcileOnly, false)

  const g = BASE_GRAPH()
  const derived = deriveSeedMappingsFromGraph(g, { includeCoreMappings: true, includeSourcePaths: false })
  assert.ok(derived.length >= 5, 'bundled graph includes core product concepts like egdesk.desk/card/agenda/source.ref')
  const nodeIds = new Set(g.nodes.map(n => n.id))
  for (const item of derived) {
    assert.ok(nodeIds.has(item.conceptId), `derived mapping concept must exist in graph: ${item.conceptId}`)
  }
  assert.ok(DEFAULT_EGDESK_CONCEPT_MAPPINGS.some(m => m.conceptId === 'egdesk.dev.firefox_overlay'))
})
