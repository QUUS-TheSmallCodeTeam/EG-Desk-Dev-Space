// 임시 이름(승인 대기): round 20261220 lane hunt-fileservice draft validation, validLeaf & null-arg tests
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createEGDeskFileService, FileSurfaceError } from './egdesk-file-service.mjs'

function makeDraftStore() {
  const records = new Map()
  return {
    records,
    async create(record) { records.set(record.id, structuredClone(record)) },
    async get(id) { return structuredClone(records.get(id) || null) },
    async compareAndSwap(id, expectedHead, next) {
      if (records.get(id)?.head !== expectedHead) throw Object.assign(new Error('conflict'), { code: 'DRAFT_CONFLICT' })
      records.set(id, structuredClone(next))
      return structuredClone(next)
    },
  }
}

test('saveDraft rejects corrupted NUL/surrogate text and missing bufferRevision instead of returning success', async () => {
  const store = makeDraftStore()
  const svc = createEGDeskFileService({ draftStore: store, gitReview: null })

  store.records.set('d-nul', { id: 'd-nul', head: 'h0', fileId: 'f1', text: 'bad\0text', baseText: 'ok', bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64) })
  await assert.rejects(
    svc.saveDraft({ draftId: 'd-nul', expectedHead: 'h0', bufferRevision: 0, operationId: 'op-1' }),
    { code: 'INVALID_TEXT' },
  )

  store.records.set('d-sur', { id: 'd-sur', head: 'h0', fileId: 'f1', text: 'bad\uD800text', baseText: 'ok', bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64) })
  await assert.rejects(
    svc.saveDraft({ draftId: 'd-sur', expectedHead: 'h0', bufferRevision: 0, operationId: 'op-2' }),
    { code: 'INVALID_TEXT' },
  )

  store.records.set('d-norev', { id: 'd-norev', head: 'h0', fileId: 'f1', text: 'ok', baseText: 'ok', sourceHash: 'a'.repeat(64) })
  await assert.rejects(
    svc.saveDraft({ draftId: 'd-norev', expectedHead: 'h0', operationId: 'op-3' }),
    { code: 'INVALID_DRAFT' },
  )
})

test('updateDraft and diffDraft fail with INVALID_DRAFT on corrupted stored draft fields', async () => {
  const store = makeDraftStore()
  const svc = createEGDeskFileService({ draftStore: store, gitReview: null })

  store.records.set('d-badrev', { id: 'd-badrev', head: 'h0', fileId: 'f1', text: 'ok', baseText: 'ok', bufferRevision: 'broken', savedRevision: 0 })
  await assert.rejects(
    svc.updateDraft({ draftId: 'd-badrev', expectedHead: 'h0', text: 'next', operationId: 'op-1' }),
    { code: 'INVALID_DRAFT' },
  )

  store.records.set('d-badtext', { id: 'd-badtext', head: 'h0', fileId: 'f1', text: null, baseText: 'ok', bufferRevision: 0, savedRevision: 0 })
  await assert.rejects(svc.diffDraft({ draftId: 'd-badtext' }), { code: 'INVALID_DRAFT' })
})

test('swapDraft rejects empty or mismatched compareAndSwap return value instead of reporting success', async () => {
  const brokenStore = {
    async create() {},
    async get() { return { id: 'd1', head: 'h0', fileId: 'f1', text: 'a', baseText: 'a', bufferRevision: 0, savedRevision: 0 } },
    async compareAndSwap() { return {} },
  }
  const svc = createEGDeskFileService({ draftStore: brokenStore, gitReview: null })
  await assert.rejects(
    svc.updateDraft({ draftId: 'd1', expectedHead: 'h0', text: 'b', operationId: 'op-1' }),
    { code: 'INVALID_DRAFT' },
  )
})

test('saveAs rejects unpaired UTF-16 surrogates in fileName with INVALID_NAME', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-leaf-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  await fs.writeFile(path.join(base, 'src.txt'), 'hello')
  let called = false
  const adapter = {
    capability: 'descriptor-relative-create-only',
    async createFile({ bytes }) {
      called = true
      return { created: true, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, dev: '1', ino: '2' }
    },
  }
  const svc = createEGDeskFileService({ draftStore: makeDraftStore(), createOnlyAdapter: adapter, gitReview: null })
  const rh = await svc.registerRoot(base)
  const f = await svc.resolvePath({ rootId: rh.rootId, path: 'src.txt' })
  const d = await svc.createDraft({ fileId: f.id })
  await assert.rejects(
    svc.saveAs({ draftId: d.id, expectedHead: d.head, directoryId: rh.directoryId, fileName: 'bad\uD800name.txt', operationId: 'op-1' }),
    { code: 'INVALID_NAME' },
  )
  assert.equal(called, false)
})

test('public service methods reject null or omitted options with FileSurfaceError instead of raw TypeError', async () => {
  const svc = createEGDeskFileService({ draftStore: makeDraftStore(), gitReview: null })
  const methods = [
    'listDirectory', 'search', 'searchContents', 'readFile',
    'createDraft', 'readDraft', 'updateDraft', 'saveDraft',
    'diffDraft', 'sourceStatus', 'reconnectDraft', 'saveAs',
    'gitStatus', 'gitChanges', 'gitFileDiff', 'resolvePath',
    'saveOriginal', 'revertReviewed', 'deleteCreated',
  ]
  for (const method of methods) {
    for (const arg of [undefined, null]) {
      await assert.rejects(
        () => (arg === undefined ? svc[method]() : svc[method](arg)),
        err => err instanceof FileSurfaceError,
        `${method}(${arg}) must throw FileSurfaceError`,
      )
    }
  }
})
