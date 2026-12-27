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
import { createPortableService } from './egdesk-portable-service.mjs'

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

test('hunt-portsvc A3a: duplicate boardId within one bundle is rejected instead of corrupting board reference remapping', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a3a-')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  const rootJson = JSON.stringify({
    kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0,
    include: { chats: false, profiles: false, attachments: false, fileDrafts: false },
    extras: { attachments: null, fileDrafts: null },
    desk: { state: { version: 1, activeBoardId: 'board-alpha-1', cards: [] } },
  })
  const zipBytes = await buildCraftedBundle(deps, rootJson, [
    {
      id: 'board-1', type: 'board', title: 'Alpha First',
      json: JSON.stringify({ kind: 'egdesk.portable.board', v: 1, boardId: 'board-alpha-1', title: 'Alpha First', body: { agenda: { id: 'board-alpha-1' }, cards: [] } }),
    },
    {
      id: 'board-2', type: 'board', title: 'Alpha Duplicate',
      json: JSON.stringify({ kind: 'egdesk.portable.board', v: 1, boardId: 'board-alpha-1', title: 'Alpha Duplicate', body: { agenda: { id: 'board-alpha-1' }, cards: [] } }),
    },
  ])

  const svc = createPortableService({
    desk, dependencies: deps,
    location: () => ({ directory: path.join(dir, 'exports'), folder: 'custom' }),
    now: () => T0,
  })

  await assert.rejects(
    svc.importBundle({ bundle: zipBytes.toString('base64') }),
    error => error?.code === 'PORTABLE_FILE_DAMAGED' && error?.httpStatus === 400,
  )
  assert.equal(desk.listBoards().boards.length, 0, 'nothing written on duplicate boardId')
})

test('hunt-portsvc A3b: duplicate clientThreadId within one bundle is rejected instead of repointing chat cards', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a3b-')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  const chat = openChatStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => { chat.close(); desk.close() })
  const deps = await loadEGDeskPortableDependencies()

  const rootJson = JSON.stringify({
    kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0,
    include: { chats: true, profiles: false, attachments: false, fileDrafts: false },
    extras: { attachments: null, fileDrafts: null },
    desk: { state: { version: 1, cards: [{ id: 'c1', type: 'chat', runtimeState: { activeThreadId: 'thread-alpha-1' } }] } },
  })
  const zipBytes = await buildCraftedBundle(deps, rootJson, [
    {
      id: 'chat-1', type: 'chat', title: 'First Thread',
      json: JSON.stringify({ kind: 'egdesk.portable.chat', v: 1, clientThreadId: 'thread-alpha-1', title: 'First Thread', createdAt: T0, updatedAt: T0, truncated: false, runs: [{ messages: [{ role: 'user', text: 'first' }] }] }),
    },
    {
      id: 'chat-2', type: 'chat', title: 'Duplicate Thread',
      json: JSON.stringify({ kind: 'egdesk.portable.chat', v: 1, clientThreadId: 'thread-alpha-1', title: 'Duplicate Thread', createdAt: T0, updatedAt: T0, truncated: false, runs: [{ messages: [{ role: 'user', text: 'second' }] }] }),
    },
  ])

  const svc = createPortableService({
    desk, chat, dependencies: deps,
    location: () => ({ directory: path.join(dir, 'exports'), folder: 'custom' }),
    now: () => T0,
  })

  await assert.rejects(
    svc.importBundle({ bundle: zipBytes.toString('base64') }),
    error => error?.code === 'PORTABLE_FILE_DAMAGED' && error?.httpStatus === 400,
  )
  assert.equal(desk.current().state, null, 'nothing written on duplicate clientThreadId')
})

test('hunt-portsvc A4: invalid chat run requestId, localRunId, or depth > 64 fails in planImport before writing Desk or Boards', async t => {
  const deps = await loadEGDeskPortableDependencies()

  const makeDeepObj = depth => {
    let obj = { leaf: 'ok' }
    for (let i = 0; i < depth; i++) obj = { nested: obj }
    return obj
  }

  const badRuns = [
    { label: 'empty requestId', run: { requestId: '', messages: [{ role: 'user', text: 'hi' }] } },
    { label: 'non-string requestId', run: { requestId: 123, messages: [{ role: 'user', text: 'hi' }] } },
    { label: 'empty localRunId', run: { localRunId: '', messages: [{ role: 'user', text: 'hi' }] } },
    { label: 'non-string localRunId', run: { localRunId: 42, messages: [{ role: 'user', text: 'hi' }] } },
    { label: 'deep nesting (>64)', run: { meta: makeDeepObj(70), messages: [{ role: 'user', text: 'hi' }] } },
  ]

  for (const { label, run } of badRuns) {
    const dir = await makeTempDir(t, 'egd-portsvc-a4-')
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
        id: 'board-1', type: 'board', title: 'Should Not Persist',
        json: JSON.stringify({ kind: 'egdesk.portable.board', v: 1, boardId: 'b-clean-1', title: 'Should Not Persist', body: { agenda: { id: 'b-clean-1' }, cards: [] } }),
      },
      {
        id: 'chat-1', type: 'chat', title: 'Bad Run Chat',
        json: JSON.stringify({ kind: 'egdesk.portable.chat', v: 1, clientThreadId: 'thread-bad-run-1', title: 'Bad Run Chat', createdAt: T0, updatedAt: T0, truncated: false, runs: [run] }),
      },
    ])

    const svc = createPortableService({
      desk, chat, dependencies: deps,
      location: () => ({ directory: path.join(dir, 'exports'), folder: 'custom' }),
      now: () => T0,
    })

    await assert.rejects(
      svc.importBundle({ bundle: zipBytes.toString('base64') }),
      error => error?.code === 'PORTABLE_FILE_DAMAGED' && error?.httpStatus === 400,
      `${label}: must fail cleanly before any store write`,
    )
    assert.equal(desk.current().state, null, `${label}: Desk state must remain untouched`)
    assert.equal(desk.listBoards().boards.length, 0, `${label}: no Boards may be partially written`)
  }
})
