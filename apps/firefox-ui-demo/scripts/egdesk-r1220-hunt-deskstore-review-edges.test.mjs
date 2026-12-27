import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'

const T0 = Date.UTC(2026, 10, 30, 9)

test('openDeskStore rejects board_search table kind mismatching store_meta.board_search with STORE_CORRUPT 500', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-bskind-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  // 1) v4 DB: store_meta says fts5-trigram, actual board_search is a plain table
  {
    const s = openDeskStore({ dataDir, ownerScope: 'fts-mismatch-v4', now: () => T0, utcOffsetMinutes: 0 })
    const file = path.join(dataDir, `desk-${s.ownerScopeHash}.sqlite`)
    s.close()
    const db = new DatabaseSync(file)
    db.exec(`
      DROP TABLE board_search;
      CREATE TABLE board_search (board_id TEXT PRIMARY KEY, title TEXT NOT NULL, cards TEXT NOT NULL, notes TEXT NOT NULL);
    `)
    db.close()

    assert.throws(
      () => openDeskStore({ dataDir, ownerScope: 'fts-mismatch-v4', now: () => T0, utcOffsetMinutes: 0 }),
      err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500,
    )
  }

  // 2) v2 DB: store_meta says fts5-trigram, actual board_search is plain -> must fail closed without backup or v4 mutation
  {
    const s = openDeskStore({ dataDir, ownerScope: 'fts-mismatch-v2', now: () => T0, utcOffsetMinutes: 0 })
    const file = path.join(dataDir, `desk-${s.ownerScopeHash}.sqlite`)
    s.close()
    const db = new DatabaseSync(file)
    db.exec(`
      DROP TABLE board_agent_ask_lifecycle;
      DROP TABLE board_agent_ask_policies;
      DROP TABLE board_search;
      CREATE TABLE board_search (board_id TEXT PRIMARY KEY, title TEXT NOT NULL, cards TEXT NOT NULL, notes TEXT NOT NULL);
      PRAGMA user_version=2;
    `)
    db.close()

    assert.throws(
      () => openDeskStore({ dataDir, ownerScope: 'fts-mismatch-v2', now: () => T0, utcOffsetMinutes: 0 }),
      err => err.code === 'STORE_CORRUPT' && err.httpStatus === 500,
    )
    assert.equal(existsSync(`${file}.v2.bak`), false)
    const check = new DatabaseSync(file, { readOnly: true })
    try { assert.equal(check.prepare('PRAGMA user_version').get().user_version, 2) }
    finally { check.close() }
  }
})

test('searchBoards snippet maps case-folding length expansion (Turkish dotted I) accurately so match stays in snippet', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-trsnip-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'tr-snippet-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())

  const memoText = `${'İ'.repeat(80)} ${'x'.repeat(20)} TARGETWORD ${'y'.repeat(120)}`
  store.saveBoard('b-tr', {
    body: {
      agenda: { title: 'Turkish Case Board' },
      cards: [],
      memos: [{ id: 'm1', text: memoText }],
    },
    expectedRevision: null,
  })

  const hit = store.searchBoards({ query: 'TARGETWORD' })
  assert.equal(hit.boards.length, 1)
  assert.ok(hit.boards[0].snippet.includes('TARGETWORD'), `snippet dropped matched word: ${hit.boards[0].snippet}`)
  assert.equal(hit.boards[0].snippet.isWellFormed(), true)
})
