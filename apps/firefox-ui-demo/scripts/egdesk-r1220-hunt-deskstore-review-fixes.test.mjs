import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'

const T0 = Date.UTC(2026, 10, 30, 9)
const boardBody = title => ({ version: 1, savedAt: T0, agenda: { id: 'a1', title }, cards: [], shapes: [] })

test('recordPlaceTopics rejects archived boards with BOARD_NOT_ACTIVE 409', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-arch-pt-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'archived-topics-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())
  const file = path.join(dataDir, `desk-${store.ownerScopeHash}.sqlite`)

  store.saveBoard('b1', { body: boardBody('B1'), expectedRevision: null })
  const db = new DatabaseSync(file)
  db.exec("UPDATE boards SET lifecycle='archived' WHERE board_id='b1'")
  db.close()

  assert.throws(
    () => store.recordPlaceTopics('b1', [{ kind: 'concept', id: 'ontology:alpha', title: 'Alpha' }], { turnId: 't1', at: T0 }),
    err => err.code === 'BOARD_NOT_ACTIVE' && err.httpStatus === 409,
  )
  assert.deepEqual(store.placeTopics('b1'), [])
})

test('boardAgentAskLifecycle reuses existing BOARD_AGENT_ASK_INPUT 400 error code for invalid actions', t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-life-code-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const store = openDeskStore({ dataDir, ownerScope: 'life-code-v1', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => store.close())

  store.saveBoard('b1', { body: boardBody('B1'), expectedRevision: null })
  for (const badAction of ['active', 'delete', '', null, undefined, 123]) {
    assert.throws(
      () => store.boardAgentAskLifecycle('b1', badAction, null),
      err => err.code === 'BOARD_AGENT_ASK_INPUT' && err.httpStatus === 400,
      `badAction=${String(badAction)}`,
    )
  }
})
