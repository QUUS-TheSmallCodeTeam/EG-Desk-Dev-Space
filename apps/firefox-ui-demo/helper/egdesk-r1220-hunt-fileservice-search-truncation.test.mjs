// 임시 이름(승인 대기): round 20261220 lane hunt-fileservice search truncation & grep fallback tests
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createEGDeskFileService } from './egdesk-file-service.mjs'
import { EGDESK_GIT_REVIEW_LIMITS } from './egdesk-git-review.mjs'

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

test('search reports truncated: true when maxDepth skips deeper directories', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-depth-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  await fs.mkdir(path.join(base, 'd1', 'd2', 'd3'), { recursive: true })
  await fs.writeFile(path.join(base, 'd1', 'd2', 'd3', 'deep-needle.txt'), 'deep')

  const svc = createEGDeskFileService({ draftStore: makeDraftStore(), gitReview: null })
  const rh = await svc.registerRoot(base)
  const limited = await svc.search({ rootId: rh.rootId, query: 'deep-needle', maxDepth: 1 })
  assert.equal(limited.matches.length, 0)
  assert.equal(limited.truncated, true)

  // When maxDepth is large enough to traverse all directories, truncated stays false.
  const full = await svc.search({ rootId: rh.rootId, query: 'deep-needle', maxDepth: 5 })
  assert.equal(full.matches.length, 1)
  assert.equal(full.truncated, false)
})

test('searchContents walk mode reports truncated: true when per-file match cap drops remaining hits', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-perfile-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const cap = EGDESK_GIT_REVIEW_LIMITS.grepMatchesPerFile
  const over = Array.from({ length: cap + 15 }, (_, i) => `needle line ${i + 1}`).join('\n') + '\n'
  await fs.writeFile(path.join(base, 'over.txt'), over)

  const svc = createEGDeskFileService({ draftStore: makeDraftStore(), gitReview: null })
  const rh = await svc.registerRoot(base)
  const res = await svc.searchContents({ rootId: rh.rootId, query: 'needle line', limit: cap })
  assert.equal(res.matches.length, cap)
  assert.equal(res.truncated, true)

  // Exact match count equal to cap with no dropped matches keeps truncated: false.
  const exact = Array.from({ length: cap }, (_, i) => `exact line ${i + 1}`).join('\n') + '\n'
  await fs.writeFile(path.join(base, 'over.txt'), exact)
  const exactRes = await svc.searchContents({ rootId: rh.rootId, query: 'exact line', limit: cap })
  assert.equal(exactRes.matches.length, cap)
  assert.equal(exactRes.truncated, false)
})

test('searchContents falls back to walk when gitReview.grep returns a malformed result without matches array', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egd-hunt-fs-badgrep-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  await fs.writeFile(path.join(base, 'note.txt'), 'find this needle\n')

  const svc = createEGDeskFileService({
    draftStore: makeDraftStore(),
    gitReview: { grep: async () => ({ truncated: false }) },
  })
  const rh = await svc.registerRoot(base)
  const res = await svc.searchContents({ rootId: rh.rootId, query: 'needle' })
  assert.equal(res.source, 'walk')
  assert.equal(res.matches.length, 1)
  assert.equal(res.matches[0].relativePath, 'note.txt')
})
