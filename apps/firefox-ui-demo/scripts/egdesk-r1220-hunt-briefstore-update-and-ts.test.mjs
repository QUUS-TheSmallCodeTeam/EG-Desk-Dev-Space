import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { VISUAL_BRIEF_LIMITS } from '../helper/egdesk-brief-schema.mjs'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-hunt-bs-upd-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('updateBrief rejects non-array blocks/appendBlocks and appendBlocks overflow past maxBlocks', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  const blocks = Array.from({ length: VISUAL_BRIEF_LIMITS.maxBlocks }, (_, i) => ({
    id: `blk-${i}`,
    type: 'callout',
    body: `body ${i}`,
  }))
  store.present({ id: 'brief-upd-cap', title: 'Cap', blocks })

  const badBlocks = store.updateBrief('brief-upd-cap', { blocks: 'not-an-array' })
  assert.equal(badBlocks.ok, false)
  assert.equal(badBlocks.code, 'INVALID_BRIEF')

  const badAppend = store.updateBrief('brief-upd-cap', { appendBlocks: 123 })
  assert.equal(badAppend.ok, false)
  assert.equal(badAppend.code, 'INVALID_BRIEF')

  const overflow = store.updateBrief('brief-upd-cap', {
    appendBlocks: [{ id: 'blk-overflow', type: 'callout', body: 'should not drop silently' }],
  })
  assert.equal(overflow.ok, false)
  assert.equal(overflow.code, 'MAX_BLOCKS_REACHED')
  assert.equal(store.get('brief-upd-cap').blocks.length, VISUAL_BRIEF_LIMITS.maxBlocks)
})

test('present and updateChecklistItem preserve monotonic updatedAt when clock moves backwards', t => {
  let clock = 10000
  const store = createVisualBriefStore({ dataDir: makeTempDir(t), now: () => clock })
  const first = store.present({
    id: 'brief-mono-ts',
    title: 'Initial',
    blocks: [{ id: 'chk', type: 'checklist', items: [{ id: 'it-1', label: 'A', status: 'todo' }] }],
  })
  assert.equal(first.ok, true)
  assert.equal(first.brief.createdAt, 10000)

  clock = 5000
  const checked = store.updateChecklistItem('brief-mono-ts', {
    blockId: 'chk',
    itemIndex: 0,
    status: 'done',
  })
  assert.equal(checked.ok, true)
  assert.ok(checked.brief.updatedAt > first.brief.updatedAt, `expected monotonic updatedAt, got ${checked.brief.updatedAt}`)

  clock = 4000
  const replaced = store.present({
    id: 'brief-mono-ts',
    title: 'Replaced',
    blocks: [{ id: 'chk', type: 'checklist', items: [{ id: 'it-1', label: 'A', status: 'todo' }] }],
  })
  assert.equal(replaced.ok, true)
  assert.ok(replaced.brief.updatedAt > checked.brief.updatedAt, `expected monotonic updatedAt, got ${replaced.brief.updatedAt}`)
  assert.equal(replaced.brief.createdAt, 10000)
})

test('updateBrief rejects non-array blocks/appendBlocks even when markdown is provided (F4-1)', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  store.present({
    id: 'brief-md-bad-blocks',
    title: 'Base',
    blocks: [{ id: 'c1', type: 'callout', body: 'base' }],
  })

  const badBlocks = store.updateBrief('brief-md-bad-blocks', {
    markdown: '# Updated\n\nBody',
    blocks: 'not-an-array',
  })
  assert.equal(badBlocks.ok, false)
  assert.equal(badBlocks.code, 'INVALID_BRIEF')

  const badAppend = store.updateBrief('brief-md-bad-blocks', {
    markdown: '# Updated 2\n\nBody 2',
    appendBlocks: 123,
  })
  assert.equal(badAppend.ok, false)
  assert.equal(badAppend.code, 'INVALID_BRIEF')
  assert.equal(store.get('brief-md-bad-blocks').title, 'Base')
})

test('nextMonotonicTs ignores non-safe-integer clock values like NaN (F4-3)', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t), now: () => NaN })
  const seeded = store.present({
    id: 'brief-nan-clock',
    title: 'NaN Clock',
    blocks: [{ id: 'chk', type: 'checklist', items: [{ id: 'it-1', label: 'A', status: 'todo' }] }],
  })
  assert.equal(seeded.ok, true)
  assert.ok(Number.isSafeInteger(seeded.brief.updatedAt) && seeded.brief.updatedAt > 0)

  const checked = store.updateChecklistItem('brief-nan-clock', {
    blockId: 'chk',
    itemIndex: 0,
    status: 'done',
  })
  assert.equal(checked.ok, true)
  assert.ok(Number.isSafeInteger(checked.brief.updatedAt), `expected safe integer updatedAt, got ${checked.brief.updatedAt}`)
  assert.equal(checked.brief.updatedAt, seeded.brief.updatedAt + 1)
})
