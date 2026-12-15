// 임시 이름(승인 대기): persistence-reopen-stress-1216 regression suite
// Covers real disk persistence, concurrency, crash-recovery, Korean NFD portable roundtrip,
// and UTF-16 surrogate-pair preservation bugs uncovered by persistence-reopen-stress-1216.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { attachmentFileName, createContextAttachmentProvider, createManagedDraftProvider } from './egdesk-portable-providers.mjs'
import { collectPortableExtras } from './egdesk-portable-extras.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'

const sha256 = data => createHash('sha256').update(data).digest('hex')
const OWNER = 'email:persist-regression@example.com'

function makePrivateDir(t, prefix = 'egdesk-persist-reg-') {
  const base = fs.realpathSync.native(os.tmpdir())
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, prefix)))
  fs.chmodSync(dir, 0o700)
  t.after(() => {
    assert.equal(fs.realpathSync.native(dir), dir)
    assert.ok(path.basename(dir).startsWith(prefix))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('context-store: capture() serializes with pruneToolOutputs() so shared blobs are never deleted mid-capture', async t => {
  const root = makePrivateDir(t)
  const dataDir = path.join(root, 'data')
  const filesDir = path.join(root, 'files')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 })

  let clock = 1797300000000
  const store = new ImmutableContextStore({ dataDir, now: () => (clock += 1000), allowedRoots: [filesDir] })
  const sharedText = '공유 블롭 보호 테스트 🚀👩‍💻 — must survive concurrent pruneToolOutputs'
  const limits = { maxBytes: 1024 * 1024, maxCount: 1, maxTotalBytes: 1024 * 1024, maxAgeMs: 1000 }

  await store.captureToolOutput(OWNER, { conversationId: 'c1', runId: 'r1', answerId: 'a1' }, { text: sharedText, tool: 'spill_tool' }, { limits })
  clock += 10_000 // expire tool output

  // Interleave pruneToolOutputs right between blob() and putRecord('sources').
  const origPutRecord = store.putRecord.bind(store)
  let prunePromise = null
  store.putRecord = async (owner, kind, record, id) => {
    if (kind === 'sources' && !prunePromise) {
      prunePromise = store.pruneToolOutputs(OWNER, { limits })
      await new Promise(resolve => setTimeout(resolve, 35))
    }
    return origPutRecord(owner, kind, record, id)
  }

  const cap = await store.capture(OWNER, 'th-1', {
    id: 'user-att', kind: 'browser', label: '공유 캡처',
    content: { text: sharedText, truncated: false },
  })
  if (prunePromise) await prunePromise

  const proj = await store.readProjection(OWNER, cap.sourceId)
  assert.equal(proj.text, sharedText)

  // Verify lock is cleanly released even when capture() aborts via assertActive().
  await assert.rejects(
    store.capture(OWNER, 'th-1', { id: 'abort-att', kind: 'browser', label: '중단', content: { text: 'abort', truncated: false } }, {
      assertActive: () => { throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' }) },
    }),
    err => err.code === 'CANCELLED',
  )
  const afterAbort = await store.capture(OWNER, 'th-1', { id: 'after-abort', kind: 'browser', label: '이후', content: { text: 'ok after abort', truncated: false } })
  assert.equal((await store.readProjection(OWNER, afterAbort.sourceId)).text, 'ok after abort')
})

test('context-store: listRecords() tolerates concurrent pruneToolOutputs() unlink without crashing with CONTEXT_NOT_FOUND', async t => {
  const root = makePrivateDir(t)
  const dataDir = path.join(root, 'data')
  const filesDir = path.join(root, 'files')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 })

  let clock = 1797310000000
  const store = new ImmutableContextStore({ dataDir, now: () => (clock += 1000), allowedRoots: [filesDir] })
  const limits = { maxBytes: 1024 * 1024, maxCount: 1, maxTotalBytes: 1024 * 1024, maxAgeMs: 1000 }

  const victim = await store.captureToolOutput(OWNER, { conversationId: 'c1', runId: 'r1', answerId: 'a1' }, { text: 'victim spill', tool: 'tool_a' }, { limits })
  const survivor = await store.capture(OWNER, 'th-1', { id: 'keep', kind: 'browser', label: '유지', content: { text: 'kept source', truncated: false } })
  clock += 10_000 // expire victim

  // Deterministically delete victim between readdir() and getRecord() inside listRecords().
  const origGetRecord = store.getRecord.bind(store)
  let pruned = false
  store.getRecord = async (owner, kind, id) => {
    if (kind === 'sources' && id === victim.sourceId && !pruned) {
      pruned = true
      await store.pruneToolOutputs(OWNER, { limits })
    }
    return origGetRecord(owner, kind, id)
  }

  const listed = await store.listRecords(OWNER, 'sources')
  assert.equal(pruned, true)
  assert.equal(listed.some(r => r.id === survivor.sourceId), true)
  assert.equal(listed.some(r => r.id === victim.sourceId), false)
})

test('context-store: getRecord() throws typed SNAPSHOT_CORRUPT on truncated/null JSON; listRecords() preserves valid siblings and still fails closed on CONTEXT_FORBIDDEN', async t => {
  const root = makePrivateDir(t)
  const dataDir = path.join(root, 'data')
  const filesDir = path.join(root, 'files')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 })

  const store = new ImmutableContextStore({ dataDir, allowedRoots: [filesDir] })
  const valid = await store.capture(OWNER, 'th-ok', { id: 'ok', kind: 'browser', label: '정상', content: { text: 'valid sibling', truncated: false } })
  const sourcesDir = await store.directory(OWNER, 'sources')
  const truncId = randomUUID()
  const nullId = randomUUID()
  fs.writeFileSync(path.join(sourcesDir, `${truncId}.json`), '{"id":"half-written', { mode: 0o600 })
  fs.writeFileSync(path.join(sourcesDir, `${nullId}.json`), 'null', { mode: 0o600 })

  await assert.rejects(
    store.getRecord(OWNER, 'sources', truncId),
    err => !(err instanceof SyntaxError) && err.code === 'SNAPSHOT_CORRUPT' && err.httpStatus === 409,
  )
  await assert.rejects(
    store.getRecord(OWNER, 'sources', nullId),
    err => !(err instanceof TypeError) && err.code === 'SNAPSHOT_CORRUPT' && err.httpStatus === 409,
  )

  // Valid sibling survives listRecords() and subsequent captureToolOutput() prune checks.
  const listed = await store.listRecords(OWNER, 'sources')
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, valid.sourceId)

  // Tampered ownerScope MUST still fail closed with CONTEXT_FORBIDDEN (never silently skipped).
  const forgedId = randomUUID()
  fs.writeFileSync(path.join(sourcesDir, `${forgedId}.json`), JSON.stringify({ id: forgedId, ownerScope: '0'.repeat(64) }), { mode: 0o600 })
  await assert.rejects(store.listRecords(OWNER, 'sources'), err => err.code === 'CONTEXT_FORBIDDEN' && err.httpStatus === 403)
})

test('portable-providers: Korean NFD managed draft names normalize to NFC on export while unsafe/secret names remain omitted', async t => {
  const root = makePrivateDir(t)
  const draftDir = path.join(root, 'drafts')
  fs.mkdirSync(draftDir, { recursive: true, mode: 0o700 })

  const drafts = await openEGDeskManagedDraftStore({ directory: draftDir, ownerScope: 'local-owner' })
  const nfdName = `${'회의록-초안'.normalize('NFD')}.md`
  const nfcName = `${'회의록-초안'.normalize('NFC')}.md`
  await drafts.create({ id: 'draft-nfd-0001', head: 'h1', name: nfdName, text: '# 한글 NFD 초안 🚀\n' })
  await drafts.create({ id: 'draft-sec-0002', head: 'h2', name: '.env.local', text: 'SECRET=1' })
  await drafts.create({ id: 'draft-bad-0003', head: 'h3', name: '../escape.md', text: 'nope' })
  drafts.close()

  const provider = createManagedDraftProvider({ directory: draftDir, ownerScope: 'local-owner' })
  t.after(() => provider.close())

  const { entries, manifest } = await collectPortableExtras({
    attachments: null,
    fileDrafts: provider,
    include: { attachments: false, fileDrafts: true },
    scope: 'desk',
    boardIds: new Set(),
  })

  assert.equal(entries.length, 1)
  assert.equal(entries[0].payload.name, nfcName)
  assert.deepEqual(manifest.fileDrafts.included.map(i => i.name), [nfcName])
  assert.equal(manifest.fileDrafts.omitted.some(o => o.reason === 'secret'), true)
  assert.equal(manifest.fileDrafts.omitted.some(o => o.reason === 'unsafe-name'), true)
})

test('portable-providers: attachmentFileName() preserves surrogate-pair emojis at 80-char cap without trailing space, and importCopy() serializes with pruneToolOutputs()', async t => {
  const taken = new Set()
  const emojiLabel = 'a'.repeat(79) + '🚀' + 'tail'
  const safeEmoji = attachmentFileName(emojiLabel, 'text/plain', taken)
  assert.ok(safeEmoji, 'attachmentFileName should produce a valid name')
  assert.equal(safeEmoji.isWellFormed(), true, 'must not split UTF-16 surrogate pair')
  assert.ok(safeEmoji.includes('🚀') || safeEmoji === `${'a'.repeat(79)}.txt`)

  const trailingSpaceLabel = 'a'.repeat(75) + '.txt ' + 'extra'
  const safeTrimmed = attachmentFileName(trailingSpaceLabel, 'text/plain', new Set())
  assert.equal(safeTrimmed, `${'a'.repeat(75)}.txt`, 'trailing space after slice must be trimmed instead of falling back to (2)')

  // Shared-blob race guard on importCopy() vs pruneToolOutputs()
  const root = makePrivateDir(t)
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  let clock = 1797320000000
  const store = new ImmutableContextStore({ dataDir, now: () => (clock += 1000), allowedRoots: [root] })
  const sharedBytes = Buffer.from('임포트 공유 블롭 🚀', 'utf8')
  const sharedHash = sha256(sharedBytes)
  const limits = { maxBytes: 1024 * 1024, maxCount: 1, maxTotalBytes: 1024 * 1024, maxAgeMs: 1000 }
  await store.captureToolOutput(OWNER, { conversationId: 'c1', runId: 'r1', answerId: 'a1' }, { text: sharedBytes.toString('utf8'), tool: 'imp_tool' }, { limits })
  clock += 10_000

  const origPutRecord = store.putRecord.bind(store)
  let prunePromise = null
  store.putRecord = async (owner, kind, record, id) => {
    if (kind === 'sources' && !prunePromise) {
      prunePromise = store.pruneToolOutputs(OWNER, { limits })
      await new Promise(resolve => setTimeout(resolve, 35))
    }
    return origPutRecord(owner, kind, record, id)
  }

  const provider = createContextAttachmentProvider({ store, ownerKey: () => OWNER })
  const imported = await provider.importCopy({ name: 'shared.txt', mime: 'text/plain', bytes: sharedBytes, sha256: sharedHash })
  if (prunePromise) await prunePromise
  assert.equal((await store.readProjection(OWNER, imported.id)).text, sharedBytes.toString('utf8'))
})

test('project-store: openEGDeskProjectStore() fails closed with typed PROJECT_STORE_CORRUPT (500) on corrupt DB without resetting bytes', async t => {
  const dir = makePrivateDir(t)
  const ownerScope = 'proj-corrupt-owner'
  const dbFile = path.join(dir, `projects-${sha256(ownerScope)}.sqlite`)
  const garbage = Buffer.from('CORRUPT TRUNCATED PROJECT SQLITE BYTES')
  fs.writeFileSync(dbFile, garbage, { mode: 0o600 })

  await assert.rejects(
    openEGDeskProjectStore({ directory: dir, ownerScope }),
    err => err.code === 'PROJECT_STORE_CORRUPT' && err.httpStatus === 500,
  )
  assert.deepEqual(fs.readFileSync(dbFile), garbage, 'corrupt project DB must never be reset or truncated')
})

test('managed-drafts: fails closed with typed DRAFT_STORE_CORRUPT on corrupt DB, rejects symlinked sidecars, and throws typed INVALID_DRAFT on corrupt row payload', async t => {
  const root = makePrivateDir(t)
  const ownerScope = 'draft-corrupt-owner'
  const hash = sha256(ownerScope)

  // 1) Corrupt/truncated SQLite DB -> typed DRAFT_STORE_CORRUPT, bytes preserved
  const d1 = path.join(root, 'corrupt-db')
  fs.mkdirSync(d1, { recursive: true, mode: 0o700 })
  const dbPath1 = path.join(d1, `${hash}.sqlite`)
  const garbage = Buffer.from('NOT A SQLITE DATABASE')
  fs.writeFileSync(dbPath1, garbage, { mode: 0o600 })
  await assert.rejects(
    openEGDeskManagedDraftStore({ directory: d1, ownerScope }),
    err => err.code === 'DRAFT_STORE_CORRUPT',
  )
  assert.deepEqual(fs.readFileSync(dbPath1), garbage)

  // 2) Symlinked -wal sidecar -> INVALID_STORE_SCOPE
  const d2 = path.join(root, 'symlink-wal')
  fs.mkdirSync(d2, { recursive: true, mode: 0o700 })
  const decoy = path.join(root, 'decoy.txt')
  fs.writeFileSync(decoy, 'decoy', { mode: 0o600 })
  fs.symlinkSync(decoy, path.join(d2, `${hash}.sqlite-wal`))
  await assert.rejects(
    openEGDeskManagedDraftStore({ directory: d2, ownerScope }),
    err => err.code === 'INVALID_STORE_SCOPE',
  )

  // 3) Corrupt JSON inside a row: get() throws typed INVALID_DRAFT (never raw SyntaxError), list() keeps valid sibling
  const d3 = path.join(root, 'corrupt-row')
  fs.mkdirSync(d3, { recursive: true, mode: 0o700 })
  const ds = await openEGDeskManagedDraftStore({ directory: d3, ownerScope })
  await ds.create({ id: 'draft-ok', head: 'h1', name: 'ok.md', text: 'healthy' })
  ds.close()
  const rawDb = new DatabaseSync(path.join(d3, `${hash}.sqlite`))
  rawDb.prepare("INSERT INTO drafts (id, head, payload) VALUES ('draft-corrupt', 'h2', '{broken-json')").run()
  rawDb.close()

  const ds2 = await openEGDeskManagedDraftStore({ directory: d3, ownerScope })
  t.after(() => ds2.close())
  await assert.rejects(
    ds2.get('draft-corrupt'),
    err => !(err instanceof SyntaxError) && err.code === 'INVALID_DRAFT',
  )
  const validRows = await ds2.list()
  assert.deepEqual(validRows.map(r => r.id), ['draft-ok'])
})

test('wiki-adapter: openAgentWikiStore clip() preserves UTF-16 surrogate pairs at title/summary boundaries without U+FFFD corruption across SQLite cold-reopen', t => {
  const root = makePrivateDir(t)
  const wikiDb = path.join(root, 'agent-wiki.sqlite')

  // 159 ASCII chars + 🚀 (2 UTF-16 code units) crosses the 160-unit title cap;
  // 399 ASCII chars + 🚀 crosses the 400-unit summary cap.
  const boundaryTitle = 'A'.repeat(159) + '🚀' + 'tail'
  const boundarySummary = 'S'.repeat(399) + '🚀' + 'tail'

  const w1 = openAgentWikiStore({ dbPath: wikiDb, agentId: 'agent-surr' })
  const savedPage = w1.putPage({ id: 'page/surr', title: boundaryTitle, summary: boundarySummary, body: 'B'.repeat(40) })
  const savedEvent = w1.registerEvent({ kind: 'note', idempotencyKey: 'idem-surr', title: boundaryTitle, summary: boundarySummary, payload: { ok: true } })
  w1.close()

  const w2 = openAgentWikiStore({ dbPath: wikiDb, agentId: 'agent-surr' })
  t.after(() => w2.close())
  const reopenedPage = w2.getPage('page/surr')
  const reopenedEvent = w2.getEvent(savedEvent.eventId)
  for (const [label, value, expected] of [
    ['savedPage.title', savedPage.title, 'A'.repeat(159)],
    ['reopenedPage.title', reopenedPage.title, 'A'.repeat(159)],
    ['reopenedPage.summary', reopenedPage.summary, 'S'.repeat(399)],
    ['reopenedEvent.title', reopenedEvent.title, 'A'.repeat(159)],
    ['reopenedEvent.summary', reopenedEvent.summary, 'S'.repeat(399)],
  ]) {
    assert.equal(value.isWellFormed(), true, `${label} must be well-formed UTF-16`)
    assert.equal(value.includes('\uFFFD'), false, `${label} must not contain U+FFFD corruption: ${JSON.stringify(value.slice(-5))}`)
    assert.equal(value, expected)
  }
})
