import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { EXTRA_KIND } from './egdesk-portable-extras.mjs'
import { createEGDeskPortableBundle, loadEGDeskPortableDependencies } from './egdesk-portable-bundle.mjs'
import { createPortableService } from './egdesk-portable-service.mjs'

const T0 = 1_765_000_000_000
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) })
  return dir
}

/** Build a valid .egdesk ZIP buffer from explicit root + child nodes (nodes may share object hashes). */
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
    writable: new (await import('node:stream')).Writable({
      write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb() },
    }),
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

test('hunt-portsvc A1: shared-object fan-out exceeding maxBundleBytes is rejected before JSON parsing amplification', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a1-')
  const exportDir = path.join(dir, 'exports')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  const rootJson = JSON.stringify({
    kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0,
    include: { chats: false, profiles: true, attachments: false, fileDrafts: false },
    extras: { attachments: null, fileDrafts: null },
    desk: { state: { version: 1, cards: [] } },
  })
  // One ~4 KB profile payload referenced by 40 distinct nodes = ~160 KB decoded payloads,
  // while the ZIP and unique staged objects stay well under maxBundleBytes (40 KB).
  const sharedProfileJson = JSON.stringify({
    kind: 'egdesk.portable.profile', v: 1, lifecycle: 'draft',
    body: {
      name: 'Amplified Agent',
      role: 'helper',
      instructions: 'x'.repeat(3800),
      tools: [],
      personality: { tone: 'plain', traits: [], speechNotes: '', examples: [], avoid: [] },
    },
  })
  const children = Array.from({ length: 40 }, (_, i) => ({
    id: `profile-${i + 1}`, type: 'artifact', title: `Profile ${i + 1}`, json: sharedProfileJson,
  }))
  const zipBytes = await buildCraftedBundle(deps, rootJson, children)
  assert.ok(zipBytes.length < 40_000, `crafted ZIP must fit under 40 KB (was ${zipBytes.length})`)

  const svc = createPortableService({
    desk,
    dependencies: deps,
    limits: { maxBundleBytes: 40_000 },
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })

  await assert.rejects(
    svc.inspectBundle({ bundle: zipBytes.toString('base64') }),
    error => error?.code === 'PORTABLE_FILE_TOO_LARGE' && error?.httpStatus === 413,
  )
  await assert.rejects(
    svc.importBundle({ bundle: zipBytes.toString('base64') }),
    error => error?.code === 'PORTABLE_FILE_TOO_LARGE' && error?.httpStatus === 413,
  )
  assert.equal(desk.current().state, null, 'nothing written to Desk when amplification budget is exceeded')
})

test('hunt-portsvc A2: empty Desk bundle (state null and no boards) fails before writing fileDrafts', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a2-')
  const exportDir = path.join(dir, 'exports')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  const draftText = 'draft must not be written for empty desk bundle'
  const draftHash = sha256(Buffer.from(draftText, 'utf8'))
  const rootJson = JSON.stringify({
    kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0,
    include: { chats: false, profiles: false, attachments: false, fileDrafts: true },
    extras: {
      attachments: null,
      fileDrafts: { included: [{ name: 'orphan.txt', bytes: Buffer.byteLength(draftText), sha256: draftHash }], omitted: [] },
    },
    desk: { state: null },
  })
  const draftJson = JSON.stringify({
    kind: EXTRA_KIND.fileDraft, v: 1, name: 'orphan.txt', sourceId: null,
    bytes: Buffer.byteLength(draftText), sha256: draftHash, text: draftText,
  })
  const zipBytes = await buildCraftedBundle(deps, rootJson, [
    { id: 'fileDraft-1', type: 'artifact', title: 'orphan.txt', json: draftJson },
  ])

  const writtenDrafts = []
  const svc = createPortableService({
    desk,
    fileDrafts: { importDraft: async item => { writtenDrafts.push(item); return { draftId: 'draft-1' } } },
    dependencies: deps,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })

  await assert.rejects(
    svc.importBundle({ bundle: zipBytes.toString('base64') }),
    error => error?.code === 'PORTABLE_FILE_DAMAGED' && error?.httpStatus === 400,
  )
  assert.equal(writtenDrafts.length, 0, 'no fileDrafts may be written when Desk bundle has neither state nor boards')
})
