import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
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

test('a ledger file whose tables lack a column is refused by name, left as it was, and not kept open', t => {
  const dbPath = place(t)
  const ledger = openMemoryFragmentLedger({ dbPath })
  ledger.writeFragment(entry('k1')); ledger.close()
  damage(dbPath, 'ALTER TABLE memory_fragments DROP COLUMN metadata_json')
  assert.throws(() => openMemoryFragmentLedger({ dbPath }), { code: 'MEMORY_FRAGMENT_CORRUPT' })
  // The last connection to close removes the -wal and -shm files, so they stay when one was left open.
  assert.deepEqual(readdirSync(path.dirname(dbPath)), ['ledger.sqlite'])
  const db = new DatabaseSync(dbPath)
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_fragments').get().n, 1) } finally { db.close() }
})
