import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { VISUAL_BRIEF_LIMITS } from '../helper/egdesk-brief-schema.mjs'
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-hunt-bs-note-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('upsertBriefUserNote returns INVALID_BRIEF without mutating user-note card body', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  const seeded = store.present({
    id: 'brief-note-cap',
    title: 'Note Cap Test',
    blocks: [
      { id: 'c1', type: 'callout', body: 'base' },
      { id: 'user-note-1', type: 'callout', title: 'My Note', body: 'initial body' },
    ],
  })
  assert.equal(seeded.ok, true)

  for (let i = 0; i < VISUAL_BRIEF_LIMITS.maxUserNotes; i++) {
    const res = store.upsertBriefUserNote('brief-note-cap', {
      nodeId: `note-${i}`,
      blockIndex: 0,
      text: `note ${i}`,
    })
    assert.equal(res.ok, true)
  }

  const beforeSeq = store.stats().seq
  const rejected = store.upsertBriefUserNote('brief-note-cap', {
    nodeId: 'sb-brief-note-cap-user-note-1',
    blockId: 'user-note-1',
    blockIndex: 1,
    text: 'overflow text',
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'INVALID_BRIEF')
  assert.equal(store.stats().seq, beforeSeq)
  assert.equal(store.get('brief-note-cap').blocks[1].body, 'initial body')

  // Updating an existing note while at cap still succeeds
  const updated = store.upsertBriefUserNote('brief-note-cap', {
    nodeId: 'note-0',
    blockIndex: 0,
    text: 'updated note 0',
  })
  assert.equal(updated.ok, true)
  assert.equal(updated.userNotesCount, VISUAL_BRIEF_LIMITS.maxUserNotes)
})

test('appendBriefUserCard always assigns a user-note-* id compatible with editing and removal', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  store.present({
    id: 'brief-long-card-id',
    title: 'Long Card ID',
    blocks: [{ id: 'c1', type: 'callout', body: 'base' }],
  })

  const tooLongId = 'user-note-' + 'a'.repeat(70)
  const added = store.appendBriefUserCard('brief-long-card-id', {
    blockId: tooLongId,
    title: 'Memo',
    body: 'original',
  })
  assert.equal(added.ok, true)
  assert.ok(/^user-note-[A-Za-z0-9_.:-]{1,64}$/.test(added.block.id), `expected removable id, got ${added.block.id}`)

  const edited = store.upsertBriefUserNote('brief-long-card-id', {
    nodeId: added.nodeId,
    blockId: added.block.id,
    blockIndex: added.blockIndex,
    text: 'edited body',
  })
  assert.equal(edited.ok, true)
  assert.equal(edited.brief.blocks[added.blockIndex].body, 'edited body')

  const removed = store.removeBriefUserCard('brief-long-card-id', added.block.id)
  assert.equal(removed.ok, true)
  assert.equal(removed.removedBlockId, added.block.id)
})

test('appendBriefUserCard ensures returned nodeId stays within NOTE_TOKEN_RE limit for long brief id (F3-1)', t => {
  const store = createVisualBriefStore({ dataDir: makeTempDir(t) })
  const longBriefId = 'brief-' + 'b'.repeat(30)
  const seeded = store.present({
    id: longBriefId,
    title: 'Long Brief ID',
    blocks: [{ id: 'c1', type: 'callout', body: 'base' }],
  })
  assert.equal(seeded.ok, true)

  const maxSuffixId = 'user-note-' + 'a'.repeat(64)
  const added = store.appendBriefUserCard(longBriefId, {
    blockId: maxSuffixId,
    title: 'Memo',
    body: 'original',
  })
  assert.equal(added.ok, true)
  assert.ok(added.nodeId.length <= 96, `expected nodeId <= 96 chars, got ${added.nodeId.length}`)

  const edited = store.upsertBriefUserNote(longBriefId, {
    nodeId: added.nodeId,
    blockId: added.block.id,
    text: 'updated note without blockIndex',
  })
  assert.equal(edited.ok, true)
  assert.equal(edited.userNotes[0].nodeId, added.nodeId)
  assert.equal(edited.brief.blocks[added.blockIndex].body, 'updated note without blockIndex')
})
