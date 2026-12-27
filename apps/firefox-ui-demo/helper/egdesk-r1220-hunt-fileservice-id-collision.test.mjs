// 임시 이름(승인 대기): round 20261220 lane hunt-fileservice duplicate ID collision regression tests
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createEGDeskFileService } from './egdesk-file-service.mjs'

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

test('registerRoot refuses duplicate rootId instead of overwriting an existing authorized root', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-id-root-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const r1 = path.join(base, 'r1')
  const r2 = path.join(base, 'r2')
  await fs.mkdir(r1)
  await fs.mkdir(r2)

  let i = 0
  const seq = ['root-dup', 'dir-1']
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: null,
    makeId: () => seq[i++] ?? 'root-dup',
  })
  const h1 = await svc.registerRoot(r1)
  await assert.rejects(svc.registerRoot(r2), { code: 'ID_COLLISION' })
  // Existing root handle must still describe r1, never r2.
  const desc = await svc.describeRoot(h1.rootId)
  assert.equal(desc.absolutePath, r1)
})

test('handle allocation refuses duplicate resourceId instead of redirecting an existing file handle', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-id-res-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  await fs.writeFile(path.join(base, 'a.txt'), 'FILE_A')
  await fs.writeFile(path.join(base, 'b.txt'), 'FILE_B')

  let i = 0
  const seq = ['root-1', 'dir-1', 'file-dup']
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: null,
    makeId: () => seq[i++] ?? 'file-dup',
  })
  const rh = await svc.registerRoot(base)
  const fA = await svc.resolvePath({ rootId: rh.rootId, path: 'a.txt' })
  await assert.rejects(svc.resolvePath({ rootId: rh.rootId, path: 'b.txt' }), { code: 'ID_COLLISION' })
  // Existing handle must still read FILE_A, never FILE_B.
  assert.equal((await svc.readFile({ fileId: fA.id })).text, 'FILE_A')
})

test('gitChanges refuses duplicate changeId instead of overwriting another change handle', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-id-chg-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))

  let i = 0
  const seq = ['root-1', 'dir-1', 'chg-dup']
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    makeId: () => seq[i++] ?? 'chg-dup',
    gitReview: {
      changes: async () => ({
        isRepo: true, branch: 'main', truncated: false, countsAvailable: true,
        files: [
          { relativePath: 'a.txt', previousPath: null, status: 'modified', additions: 1, deletions: 0, binary: false },
          { relativePath: 'b.txt', previousPath: null, status: 'modified', additions: 1, deletions: 0, binary: false },
        ],
      }),
    },
  })
  const rh = await svc.registerRoot(base)
  await assert.rejects(svc.gitChanges({ rootId: rh.rootId }), { code: 'ID_COLLISION' })
})

test('swapDraft refuses a colliding head equal to expectedHead so CAS head always advances', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-id-head-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  await fs.writeFile(path.join(base, 'a.txt'), 'init')

  let i = 0
  const seq = ['root-1', 'dir-1', 'file-1', 'draft-1', 'head-same']
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: null,
    makeId: () => seq[i++] ?? 'head-same',
  })
  const rh = await svc.registerRoot(base)
  const f = await svc.resolvePath({ rootId: rh.rootId, path: 'a.txt' })
  const d = await svc.createDraft({ fileId: f.id })
  await assert.rejects(
    svc.updateDraft({ draftId: d.id, expectedHead: d.head, text: 'updated', operationId: 'op-1' }),
    { code: 'ID_COLLISION' },
  )
  // Draft text must remain unchanged.
  assert.equal((await svc.readDraft({ draftId: d.id })).text, 'init')
})
