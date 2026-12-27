import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { createEGDeskPortableBundle, loadEGDeskPortableDependencies } from './egdesk-portable-bundle.mjs'
import { createExportSink, createPortableService } from './egdesk-portable-service.mjs'

const T0 = 1_765_000_000_000
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) })
  return dir
}

async function buildCraftedBundle(deps, rootJson, childSpecs) {
  const objects = new Map()
  const nodes = new Map()
  const rootBytes = Buffer.from(rootJson, 'utf8')
  const rootHash = sha256(rootBytes)
  objects.set(rootHash, rootBytes)
  const childIds = []
  for (const { id, type, title, json } of childSpecs) {
    const bytes = Buffer.from(json, 'utf8')
    const hash = sha256(bytes)
    objects.set(hash, bytes)
    nodes.set(id, { id, type, scopeRootId: 'desk', title, refs: [], objects: [{ sha256: hash, role: 'body' }] })
    childIds.push(id)
  }
  nodes.set('desk', { id: 'desk', type: 'board', scopeRootId: 'desk', title: 'Desk', refs: childIds, objects: [{ sha256: rootHash, role: 'body' }] })

  const chunks = []
  const sink = {
    atomicPublish: true,
    stagingProtection: 'encrypted',
    writable: new Writable({ write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb() } }),
    publish: async () => ({ fileName: 'crafted.egdesk' }),
    abort: async () => {},
  }
  const bundle = createEGDeskPortableBundle({
    objectProvider: {
      async openExportSnapshot() {
        return {
          getNode: async id => nodes.get(id) ?? null,
          listEvents: async () => [{ id: 'exported', ownerId: 'desk', kind: 'state', at: T0 }],
          getObjectMeta: async hash => objects.has(hash) ? { size: objects.get(hash).length, portableApproved: true, scopeRootId: 'desk' } : null,
          openObject: async hash => Readable.from([objects.get(hash)]),
          close: async () => {},
        }
      },
    },
    importStore: {
      beginStage: async () => { throw new Error('unused') },
      reopenRepresentative: async () => false,
    },
    codec: deps.codec,
    envelope: deps.envelope,
  })
  const plan = await bundle.planExport({ rootIds: ['desk'] })
  await bundle.exportPlan({ planId: plan.planId, sink })
  return Buffer.concat(chunks)
}

test('hunt-portsvc R1: planImport rejects invalid message localMessageId, role/run conflicts, bad refs, and >16MB runs before writing Desk/Boards', async t => {
  const deps = await loadEGDeskPortableDependencies()

  const invalidCases = [
    {
      label: 'empty message.localMessageId',
      runs: [{ messages: [{ role: 'user', text: 'hi', localMessageId: '' }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'non-string message.localMessageId',
      runs: [{ messages: [{ role: 'user', text: 'hi', localMessageId: 123 }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'duplicate localMessageId with conflicting role',
      runs: [{
        messages: [
          { role: 'user', text: 'q', localMessageId: 'lm-dup' },
          { role: 'assistant', text: 'a', localMessageId: 'lm-dup' },
        ],
      }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'localMessageId reused across two distinct runs',
      runs: [
        { messages: [{ role: 'user', text: 'r1', localMessageId: 'lm-cross' }] },
        { messages: [{ role: 'user', text: 'r2', localMessageId: 'lm-cross' }] },
      ],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'empty string in run.contextRefs',
      runs: [{ contextRefs: [''], messages: [{ role: 'user', text: 'hi' }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'null run.contextRefs',
      runs: [{ contextRefs: null, messages: [{ role: 'user', text: 'hi' }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'non-string in run.boardRefs',
      runs: [{ boardRefs: [123], messages: [{ role: 'user', text: 'hi' }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'non-string packetId in activities[].sourceRefs',
      runs: [{ activities: [{ sourceRefs: [{ packetId: 123 }] }], messages: [{ role: 'user', text: 'hi' }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'empty string in message.contextRefs',
      runs: [{ messages: [{ role: 'user', text: 'hi', contextRefs: [''] }] }],
      expectCode: 'PORTABLE_FILE_DAMAGED',
      expectStatus: 400,
    },
    {
      label: 'single run exceeding 16 MiB MAX_RECORD_BYTES',
      runs: [{ messages: [{ role: 'user', text: 'a'.repeat(16 * 1024 * 1024 + 1024) }] }],
      expectCode: 'PORTABLE_FILE_TOO_LARGE',
      expectStatus: 413,
    },
  ]

  for (const { label, runs, expectCode, expectStatus } of invalidCases) {
    const dir = await makeTempDir(t, 'egd-portsvc-r1-')
    const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
    const chat = openChatStore({ dataDir: dir, ownerScope: 'test-owner' })
    t.after(() => { chat.close(); desk.close() })

    const rootJson = JSON.stringify({
      kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0,
      include: { chats: true, profiles: false, attachments: false, fileDrafts: false },
      extras: { attachments: null, fileDrafts: null },
      desk: { state: { version: 1, cards: [] } },
    })
    const zipBytes = await buildCraftedBundle(deps, rootJson, [
      {
        id: 'board-1', type: 'board', title: 'No Partial Board',
        json: JSON.stringify({ kind: 'egdesk.portable.board', v: 1, boardId: 'b-no-partial', title: 'No Partial Board', body: { agenda: { id: 'b-no-partial' }, cards: [] } }),
      },
      {
        id: 'chat-1', type: 'chat', title: 'Invalid Run Chat',
        json: JSON.stringify({ kind: 'egdesk.portable.chat', v: 1, clientThreadId: 'thread-r1-check', title: 'Invalid Run Chat', createdAt: T0, updatedAt: T0, truncated: false, runs }),
      },
    ])

    const svc = createPortableService({
      desk, chat, dependencies: deps,
      limits: { maxBundleBytes: 24 * 1024 * 1024 },
      location: () => ({ directory: path.join(dir, 'exports'), folder: 'custom' }),
      now: () => T0,
    })

    await assert.rejects(
      svc.importBundle({ bundle: zipBytes.toString('base64') }),
      error => error?.code === expectCode && error?.httpStatus === expectStatus,
      `${label}: must fail with ${expectCode} (${expectStatus}) before any write`,
    )
    assert.equal(desk.current().state, null, `${label}: Desk state must remain null`)
    assert.equal(desk.listBoards().boards.length, 0, `${label}: zero Boards may be written`)
  }
})

test('hunt-portsvc R2: createExportSink abort() during publishCreateOnly() never leaks raw ENOENT or leaves published/part files', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-r2-')
  // Pre-populate 95 colliding filenames so publishCreateOnly loops across async fs calls.
  await fsp.writeFile(path.join(dir, 'race.egdesk'), 'existing')
  for (let i = 2; i <= 95; i++) {
    await fsp.writeFile(path.join(dir, `race (${i}).egdesk`), 'existing')
  }

  const sink = await createExportSink(dir, 'race.egdesk')
  const ended = new Promise(resolve => sink.writable.once('close', resolve))
  sink.writable.end(Buffer.from('payload-to-abort'))
  await ended

  const pubPromise = sink.publish()
  // Trigger abort() right as publishCreateOnly is looping through collisions.
  const abortPromise = new Promise(resolve => setImmediate(() => resolve(sink.abort())))

  await Promise.all([
    abortPromise,
    assert.rejects(pubPromise, error => error?.code === 'PORTABLE_EXPORT_FAILED' && error?.httpStatus === 500),
  ])

  const entries = await fsp.readdir(dir)
  assert.equal(entries.filter(n => n.endsWith('.part')).length, 0, 'no leftover .part files')
  assert.equal(entries.includes('race (96).egdesk'), false, 'aborted publish must not leave a newly published file')
  assert.equal(entries.length, 95, 'existing files remain untouched')
})

test('hunt-portsvc R3: selectChats stops on empty pages with ever-changing nextCursor instead of looping indefinitely', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-r3-')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  desk.saveCurrent({ parentGeneration: null, state: { version: 1, cards: [] } })

  let calls = 0
  const emptyAdvancingChat = {
    listConversations() {
      calls++
      if (calls > 200) throw new Error('SAFETY_BREAK_EMPTY_PAGE_LOOP')
      return { threads: [], hasMore: true, nextCursor: `cursor-${calls}` }
    },
    listRuns() { return { runs: [], hasMore: false, nextCursor: null } },
  }

  const svc = createPortableService({
    desk, chat: emptyAdvancingChat, dependencies: deps,
    location: () => ({ directory: path.join(dir, 'exports'), folder: 'custom' }),
    now: () => T0,
  })

  await assert.rejects(
    svc.exportBundle({ scope: 'desk', include: { chats: true, profiles: false } }),
    error => error?.code === 'CHAT_STORE_CORRUPT' && error?.httpStatus === 500,
  )
  assert.ok(calls <= 50, `must reject empty-page cursor loop promptly (took ${calls} calls)`)
})

test('hunt-portsvc R4: filesystem:file:// URI is blanked to about:blank while filesystem:https:// is preserved', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-r4-')
  const exportDir = path.join(dir, 'exports')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  desk.saveCurrent({
    parentGeneration: null,
    state: {
      version: 1,
      cards: [
        { id: 'b-local', type: 'browser', runtimeState: { uri: 'filesystem:file:///var/tmp/fs-secret.txt' }, sourceRef: { uri: 'filesystem:file:///var/tmp/fs-secret.txt' } },
        { id: 'b-web', type: 'browser', runtimeState: { uri: 'filesystem:https://example.test/temporary/ok.txt' }, sourceRef: { uri: 'filesystem:https://example.test/temporary/ok.txt' } },
      ],
    },
  })

  const svc = createPortableService({
    desk, dependencies: deps,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })
  const exported = await svc.exportBundle({ scope: 'desk', include: { chats: false, profiles: false } })
  const rawBytes = await fsp.readFile(path.join(exportDir, exported.fileName))
  assert.equal(rawBytes.includes('fs-secret.txt'), false, 'filesystem:file:// URI must be blanked')

  const destDir = await makeTempDir(t, 'egd-portsvc-r4-dest-')
  const destDesk = openDeskStore({ dataDir: destDir, ownerScope: 'dest-owner' })
  t.after(() => destDesk.close())
  const destSvc = createPortableService({
    desk: destDesk, dependencies: deps,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })
  await destSvc.importBundle({ fileRef: exported.fileRef })
  const [localCard, webCard] = destDesk.current().state.cards
  assert.equal(localCard.runtimeState.uri, 'about:blank')
  assert.equal(localCard.sourceRef.uri, 'about:blank')
  assert.equal(webCard.runtimeState.uri, 'filesystem:https://example.test/temporary/ok.txt')
})
