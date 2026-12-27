import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'

const T0 = Date.UTC(2026, 10, 30, 9)

test('openDeskStore rejects utcOffsetMinutes beyond +-14h at open time instead of throwing TypeError on save', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-tz-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  for (const offset of [14 * 60 + 1, -(14 * 60 + 1), 15 * 60, -24 * 60]) {
    assert.throws(
      () => openDeskStore({ dataDir, ownerScope: `tz-${offset}`, utcOffsetMinutes: offset }),
      err => err.code === 'INVALID_STORE_OPTIONS' && err.httpStatus === 400,
      `utcOffsetMinutes=${offset}`,
    )
  }

  // Boundary values +-14h are valid and save cleanly.
  for (const offset of [14 * 60, -(14 * 60)]) {
    const store = openDeskStore({ dataDir, ownerScope: `tz-ok-${offset}`, now: () => T0, utcOffsetMinutes: offset })
    try {
      const saved = store.saveCurrent({ state: { version: 1, savedAt: T0 }, parentGeneration: null })
      assert.equal(saved.generation, 1)
    } finally {
      store.close()
    }
  }
})

test('corrupt Desk state_json/body_json non-objects and missing head revision fail with STORE_CORRUPT 500', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-corrupt-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'corrupt-desk-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())
  const file = path.join(dataDir, `desk-${store.ownerScopeHash}.sqlite`)

  store.saveCurrent({ state: { version: 1, savedAt: T0 }, parentGeneration: null })
  store.saveBoard('b-null', { body: { agenda: { title: 'Null' }, cards: [] }, expectedRevision: null })
  store.saveBoard('b-missing', { body: { agenda: { title: 'Missing' }, cards: [] }, expectedRevision: null })

  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP TRIGGER desk_generations_immutable;
    UPDATE desk_generations SET state_json='null';
    CREATE TRIGGER desk_generations_immutable BEFORE UPDATE ON desk_generations BEGIN SELECT RAISE(ABORT, 'desk generations are immutable'); END;
    DROP TRIGGER board_revisions_immutable;
    DROP TRIGGER board_revisions_kept;
    UPDATE board_revisions SET body_json='null' WHERE board_id='b-null';
    DELETE FROM board_revisions WHERE board_id='b-missing';
    CREATE TRIGGER board_revisions_immutable BEFORE UPDATE ON board_revisions BEGIN SELECT RAISE(ABORT, 'board revisions are immutable'); END;
    CREATE TRIGGER board_revisions_kept BEFORE DELETE ON board_revisions BEGIN SELECT RAISE(ABORT, 'board revisions are kept'); END;
  `)
  db.close()

  const isCorrupt = err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500
  assert.throws(() => store.current(), isCorrupt)
  assert.throws(() => store.generation(1), isCorrupt)
  assert.throws(() => store.board('b-null'), isCorrupt)
  assert.throws(() => store.board('b-missing'), isCorrupt)
  assert.throws(() => store.saveBoard('b-missing', { body: { cards: [] }, expectedRevision: 1 }), isCorrupt)
  assert.throws(() => store.importPrefs({ boards: [{ boardId: 'b-missing', body: { cards: [] } }] }), isCorrupt)
})

test('saveBoard and importPortable derive fallback title from verified serialized body (toJSON)', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-title-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'title-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())

  const makeTricky = (rawTitle, jsonTitle) => {
    const obj = { agenda: { title: rawTitle }, cards: [] }
    Object.defineProperty(obj, 'toJSON', {
      value: () => ({ agenda: { title: jsonTitle }, cards: [] }),
      enumerable: false,
    })
    return obj
  }

  const saved = store.saveBoard('b-save', { body: makeTricky('RAW_TITLE', 'VERIFIED_TITLE'), expectedRevision: null })
  assert.equal(saved.board.title, 'VERIFIED_TITLE')
  assert.equal(store.board('b-save').head.body.agenda.title, 'VERIFIED_TITLE')

  const imported = store.importPortable({ boards: [{ boardId: 'b-imp', body: makeTricky('RAW_IMP', 'VERIFIED_IMP') }] })
  assert.equal(imported.boards[0].title, 'VERIFIED_IMP')
  assert.equal(store.board('b-imp').title, 'VERIFIED_IMP')
})

test('searchBoards snippet preserves UTF-16 surrogate pairs and does not clip match start for long terms', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-snippet-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'snippet-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())

  store.saveBoard('b-emoji', {
    body: {
      agenda: { title: 'Emoji Board' },
      cards: [],
      memos: [{ id: 'm1', text: `${'😀'.repeat(100)} MATCHME ${'🎉'.repeat(100)}` }],
    },
    expectedRevision: null,
  })

  const longTerm = `START_${'a'.repeat(160)}_END`
  store.saveBoard('b-long', {
    body: {
      agenda: { title: 'Long Board' },
      cards: [],
      memos: [{ id: 'm2', text: longTerm }],
    },
    expectedRevision: null,
  })

  const emojiRes = store.searchBoards({ query: 'MATCHME' })
  assert.equal(emojiRes.boards.length, 1)
  assert.equal(emojiRes.boards[0].snippet.isWellFormed(), true, 'snippet must not split UTF-16 surrogate pairs')
  assert.ok(emojiRes.boards[0].snippet.includes('MATCHME'))

  const longRes = store.searchBoards({ query: longTerm })
  assert.equal(longRes.boards.length, 1)
  assert.ok(longRes.boards[0].snippet.startsWith('START_'), `long-term snippet clipped start of match: ${longRes.boards[0].snippet.slice(0, 30)}`)
})
