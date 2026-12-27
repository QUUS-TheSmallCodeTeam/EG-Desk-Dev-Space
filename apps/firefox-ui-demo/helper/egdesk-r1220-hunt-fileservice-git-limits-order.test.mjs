// 임시 이름(승인 대기): round 20261220 lane hunt-fileservice gitFileDiff size cap & gitChanges ordering tests
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createEGDeskFileService } from './egdesk-file-service.mjs'
import { createEGDeskGitReview, EGDESK_GIT_REVIEW_LIMITS } from './egdesk-git-review.mjs'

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

test('gitFileDiff enforces patchMaxBytes when an untracked file grows concurrently before readFile', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-git-grow-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const target = path.join(base, 'grow.txt')
  await fs.writeFile(target, 'small\n')

  let calls = 0
  let grew = false
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    makeId: () => {
      calls++
      // 1=rootId, 2=dirId, 3=changeId, 4=handleForRelative('grow.txt')
      if (calls === 4 && !grew) {
        grew = true
        const fd = fsSync.openSync(target, 'r+')
        try { fsSync.writeSync(fd, Buffer.alloc(2 * 1024 * 1024, 65), 0, 2 * 1024 * 1024, 0) }
        finally { fsSync.closeSync(fd) }
      }
      return `id-${calls}`
    },
    gitReview: {
      changes: async () => ({
        isRepo: true, branch: 'main', truncated: false, countsAvailable: true,
        files: [{ relativePath: 'grow.txt', previousPath: null, status: 'untracked', additions: null, deletions: null, binary: false }],
      }),
      newFilePatch: createEGDeskGitReview().newFilePatch,
    },
  })
  const rh = await svc.registerRoot(base)
  const ch = await svc.gitChanges({ rootId: rh.rootId })
  const diff = await svc.gitFileDiff({ changeId: ch.files[0].changeId })
  assert.equal(grew, true)
  assert.deepEqual([diff.tooLarge, diff.truncated, diff.patch, diff.hunks.length], [true, true, '', 0])
})

test('gitFileDiff enforces patchMaxBytes when an untracked file under 1 MiB expands past 1 MiB as a patch', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-git-exp-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  // 450,000 lines of "a\n" = 900,000 bytes (< 1 MiB raw), but "+" per line expands to ~1.35 MiB (> patchMaxBytes).
  const body = 'a\n'.repeat(450_000)
  assert.ok(Buffer.byteLength(body, 'utf8') < EGDESK_GIT_REVIEW_LIMITS.patchMaxBytes)
  await fs.writeFile(path.join(base, 'manylines.txt'), body)

  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: {
      changes: async () => ({
        isRepo: true, branch: 'main', truncated: false, countsAvailable: true,
        files: [{ relativePath: 'manylines.txt', previousPath: null, status: 'untracked', additions: null, deletions: null, binary: false }],
      }),
      newFilePatch: createEGDeskGitReview().newFilePatch,
    },
  })
  const rh = await svc.registerRoot(base)
  const ch = await svc.gitChanges({ rootId: rh.rootId })
  const diff = await svc.gitFileDiff({ changeId: ch.files[0].changeId })
  assert.deepEqual([diff.tooLarge, diff.truncated, diff.patch, diff.hunks.length], [true, true, '', 0])
})

test('out-of-order slow gitChanges completion cannot evict newer changeIds', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-git-order-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))

  let releaseSlow
  let callNum = 0
  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: {
      changes: async () => {
        callNum++
        if (callNum === 1) {
          await new Promise(resolve => { releaseSlow = resolve })
          return { isRepo: true, branch: 'main', truncated: false, countsAvailable: true, files: [{ relativePath: 'stale.txt', previousPath: null, status: 'modified', additions: 1, deletions: 0, binary: false }] }
        }
        return { isRepo: true, branch: 'main', truncated: false, countsAvailable: true, files: [{ relativePath: `fresh-${callNum}.txt`, previousPath: null, status: 'modified', additions: 1, deletions: 0, binary: false }] }
      },
      fileDiff: async (_rootPath, { relativePath }) => ({ patch: relativePath, hunks: [], binary: false, truncated: false }),
    },
  })
  const rh = await svc.registerRoot(base)
  const slowPromise = svc.gitChanges({ rootId: rh.rootId })
  while (!releaseSlow) await new Promise(resolve => setTimeout(resolve, 1)) // both look at the disk first, and the later one may be done with it sooner
  const second = await svc.gitChanges({ rootId: rh.rootId })
  const third = await svc.gitChanges({ rootId: rh.rootId })
  releaseSlow()
  const firstStale = await slowPromise

  // Both newer generations (second and third) must remain valid after slow first resolves.
  assert.equal((await svc.gitFileDiff({ changeId: second.files[0].changeId })).relativePath, 'fresh-2.txt')
  assert.equal((await svc.gitFileDiff({ changeId: third.files[0].changeId })).relativePath, 'fresh-3.txt')
  // The obsolete first response (superseded by two newer generations) must not be active.
  await assert.rejects(svc.gitFileDiff({ changeId: firstStale.files[0].changeId }), { code: 'UNKNOWN_CHANGE' })
})
