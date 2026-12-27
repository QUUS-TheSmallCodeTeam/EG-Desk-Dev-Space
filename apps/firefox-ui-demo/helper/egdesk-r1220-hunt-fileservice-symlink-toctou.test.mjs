// 임시 이름(승인 대기): round 20261220 lane hunt-fileservice symlink TOCTOU regression tests
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import fsSync from 'node:fs'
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

test('searchContents walkRoot and contentLines refuse directory swapped to outside symlink mid-walk', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-walk-out-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'root')
  const outside = path.join(base, 'outside')
  await fs.mkdir(path.join(root, 'sub'), { recursive: true })
  await fs.mkdir(outside, { recursive: true })
  await fs.writeFile(path.join(root, 'sub', 'a.txt'), 'safe inside a\n')
  await fs.writeFile(path.join(root, 'sub', 'b.txt'), 'safe inside b\n')
  await fs.writeFile(path.join(outside, 'a.txt'), 'OUTSIDE_SECRET_TOKEN_A\n')
  await fs.writeFile(path.join(outside, 'b.txt'), 'OUTSIDE_SECRET_TOKEN_B\n')

  let ticks = 0
  let swapped = false
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: null,
    now: () => {
      ticks++
      // Swap sub -> outside right as walkRoot iterates inside sub.
      if (ticks === 5 && !swapped) {
        swapped = true
        fsSync.renameSync(path.join(root, 'sub'), path.join(base, 'moved-sub'))
        fsSync.symlinkSync(outside, path.join(root, 'sub'))
      }
      return 1000
    },
  })
  const rh = await svc.registerRoot(root)
  const res = await svc.searchContents({ rootId: rh.rootId, query: 'OUTSIDE_SECRET_TOKEN' })
  assert.equal(swapped, true)
  assert.deepEqual(res.matches, [])
})

test('searchContents walkRoot refuses queued subdirectory whose ancestor is swapped to .git symlink', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-walk-git-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'root')
  await fs.mkdir(path.join(root, 'a', 'nested'), { recursive: true })
  await fs.mkdir(path.join(root, '.git', 'nested'), { recursive: true })
  await fs.writeFile(path.join(root, 'a', 'nested', 'normal.txt'), 'normal\n')
  await fs.writeFile(path.join(root, '.git', 'nested', 'secret.txt'), 'GIT_INTERNAL_SECRET\n')

  let ticks = 0
  let swapped = false
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: null,
    now: () => {
      ticks++
      // After a/nested is queued, replace ancestor a with a symlink to root/.git.
      if (ticks === 6 && !swapped) {
        swapped = true
        fsSync.renameSync(path.join(root, 'a'), path.join(base, 'moved-a'))
        fsSync.symlinkSync(path.join(root, '.git'), path.join(root, 'a'))
      }
      return 1000
    },
  })
  const rh = await svc.registerRoot(root)
  const res = await svc.searchContents({ rootId: rh.rootId, query: 'GIT_INTERNAL_SECRET' })
  assert.equal(swapped, true)
  assert.deepEqual(res.matches, [])
})

test('listDirectory fails closed without leaking outside sizes or handles if target is swapped mid-listing', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-list-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'root')
  const outside = path.join(base, 'outside')
  await fs.mkdir(path.join(root, 'sub'), { recursive: true })
  await fs.mkdir(outside, { recursive: true })
  await fs.writeFile(path.join(root, 'sub', 'a.txt'), '1')
  await fs.writeFile(path.join(root, 'sub', 'b.txt'), '2')
  await fs.writeFile(path.join(outside, 'a.txt'), 'OUTSIDE_A_1234567890')
  await fs.writeFile(path.join(outside, 'b.txt'), 'OUTSIDE_B_1234567890_LONGER')

  let calls = 0
  let swapped = false
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: null,
    makeId: () => {
      calls++
      // 1=rootId, 2=rootDirId, 3=subDirId, 4=handle for a.txt inside listDirectory
      if (calls === 4 && !swapped) {
        swapped = true
        fsSync.renameSync(path.join(root, 'sub'), path.join(base, 'moved-sub'))
        fsSync.symlinkSync(outside, path.join(root, 'sub'))
      }
      return `id-${calls}`
    },
  })
  const rh = await svc.registerRoot(root)
  const sub = await svc.resolvePath({ rootId: rh.rootId, path: 'sub' })
  await assert.rejects(
    svc.listDirectory({ directoryId: sub.id }),
    err => ['SYMLINK', 'RESOURCE_CHANGED', 'ROOT_ESCAPE'].includes(err?.code),
  )
  assert.equal(swapped, true)
  // Any handle minted during the aborted listing must not remain usable.
  await assert.rejects(svc.readFile({ fileId: 'id-4' }), { code: 'UNKNOWN_RESOURCE' })
})

test('readFile fails closed when an intermediate directory is swapped to an internal symlink during read', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-read-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'root')
  await fs.mkdir(path.join(root, 'dirA'), { recursive: true })
  await fs.mkdir(path.join(root, 'dirB'), { recursive: true })
  await fs.writeFile(path.join(root, 'dirA', 'big.txt'), Buffer.alloc(8 * 1024 * 1024, 65))

  const svc = createEGDeskFileService({ draftStore: makeDraftStore(), gitReview: null })
  const rh = await svc.registerRoot(root)
  const f = await svc.resolvePath({ rootId: rh.rootId, path: 'dirA/big.txt' })

  const readPromise = svc.readFile({ fileId: f.id }).then(r => ({ ok: true, r }), e => ({ ok: false, e }))
  await new Promise(resolve => setTimeout(resolve, 2))
  await fs.rename(path.join(root, 'dirA'), path.join(root, 'dirB', 'dirA'))
  await fs.symlink(path.join(root, 'dirB', 'dirA'), path.join(root, 'dirA'))
  const outcome = await readPromise
  assert.equal(outcome.ok, false, 'readFile must not succeed after intermediate dir became a symlink')
  assert.ok(['SYMLINK', 'RESOURCE_CHANGED', 'RESOURCE_UNAVAILABLE'].includes(outcome.e?.code), `unexpected code: ${outcome.e?.code}`)
})
