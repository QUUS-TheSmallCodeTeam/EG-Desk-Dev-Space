import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'

const consent = { granted: true, grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write' }
const entry = (key, extra = {}) => ({ scopeId: 's', idempotencyKey: key, content: key, sourceRef: 'src', consent, ...extra })
function place(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-mfl-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'ledger.sqlite')
}
// Damage from outside: the ledger itself never deletes or changes a row.
function damage(dbPath, sql) {
  const db = new DatabaseSync(dbPath)
  try { db.exec(`PRAGMA foreign_keys=OFF; ${sql}`) } finally { db.close() }
}

test('a retry does not report a fragment as recorded when the fragment or its correction link is gone', t => {
  const lost = place(t), unlinked = place(t)
  let ledger = openMemoryFragmentLedger({ dbPath: lost })
  ledger.writeFragment(entry('k1')); ledger.close()
  damage(lost, 'DROP TRIGGER memory_fragments_no_delete; DELETE FROM memory_fragments')
  ledger = openMemoryFragmentLedger({ dbPath: lost })
  try { assert.throws(() => ledger.writeFragment(entry('k1')), { code: 'MEMORY_FRAGMENT_CORRUPT' }) } finally { ledger.close() }

  ledger = openMemoryFragmentLedger({ dbPath: unlinked })
  const { fragmentId } = ledger.writeFragment(entry('k1')), fix = { ...entry('k2'), targetFragmentId: fragmentId }
  const made = ledger.correctFragment(fix)
  assert.deepEqual({ ...ledger.correctFragment(fix), replayed: false }, made, 'an undamaged retry answers as before')
  ledger.close()
  damage(unlinked, 'DROP TRIGGER memory_fragment_edges_no_delete; DELETE FROM memory_fragment_edges')
  ledger = openMemoryFragmentLedger({ dbPath: unlinked })
  try { assert.throws(() => ledger.correctFragment(fix), { code: 'MEMORY_FRAGMENT_CORRUPT' }) } finally { ledger.close() }
})
