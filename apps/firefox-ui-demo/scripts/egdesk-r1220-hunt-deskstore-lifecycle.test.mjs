import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'

const T0 = Date.UTC(2026, 10, 30, 9)
const boardBody = title => ({ version: 1, savedAt: T0, agenda: { id: 'a1', title }, cards: [], shapes: [] })

test('boardAgentAskLifecycle validates action and refuses action="active" bypass on archived trashed boards', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-life-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'lifecycle-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())
  const file = path.join(dataDir, `desk-${store.ownerScopeHash}.sqlite`)

  store.saveBoard('b1', { body: boardBody('B1'), expectedRevision: null })
  const trashed = store.boardAgentAskLifecycle('b1', 'trash', null)

  // Archive the board directly as the Board lifecycle supports 'archived'.
  const db = new DatabaseSync(file)
  db.exec("UPDATE boards SET lifecycle='archived' WHERE board_id='b1'")
  db.close()

  // restore on archived board is already rejected with BOARD_NOT_ACTIVE.
  assert.throws(
    () => store.boardAgentAskLifecycle('b1', 'restore', trashed.version),
    err => err.code === 'BOARD_NOT_ACTIVE' && err.httpStatus === 409,
  )

  // action='active' and any other unknown action must fail with existing coded 400 error BOARD_AGENT_ASK_INPUT, never bypass or hit SQLite CHECK.
  for (const badAction of ['active', 'delete', '', null, undefined, 123]) {
    assert.throws(
      () => store.boardAgentAskLifecycle('b1', badAction, trashed.version),
      err => err.code === 'BOARD_AGENT_ASK_INPUT' && err.httpStatus === 400,
      `badAction=${String(badAction)}`,
    )
  }
  assert.equal(store.boardAgentAskLifecycle('b1', 'get').lifecycle, 'trash')
})

test('recordPlaceTopics rejects permanently purged boards instead of resurrecting deleted topics', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-purge-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'purge-topics-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())

  store.saveBoard('b1', { body: boardBody('B1'), expectedRevision: null })
  store.recordPlaceTopics('b1', [{ kind: 'concept', id: 'ontology:alpha', title: 'Alpha' }], { turnId: 't1', at: T0 })
  assert.equal(store.placeTopics('b1').length, 1)

  const trashed = store.boardAgentAskLifecycle('b1', 'trash', null)
  store.boardAgentAskLifecycle('b1', 'purge', trashed.version)
  assert.deepEqual(store.placeTopics('b1'), [])

  assert.throws(
    () => store.recordPlaceTopics('b1', [{ kind: 'concept', id: 'ontology:beta', title: 'Beta' }], { turnId: 't2', at: T0 + 100 }),
    err => err.code === 'BOARD_NOT_ACTIVE' && err.httpStatus === 409,
  )
  assert.deepEqual(store.placeTopics('b1'), [], 'purged board topics must remain empty')
})
