import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'

const consent = { granted: true, grantedAt: '2026-12-06T12:00:00.000Z', scope: 'memory_fragment:write' }
const entry = (key, extra = {}) => ({ scopeId: 's', idempotencyKey: key, content: key, sourceRef: 'src', consent, ...extra })
function place(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-mfl-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'ledger.sqlite')
}

test('a consent marked as revoked in any form never authorizes a write', t => {
  const ledger = openMemoryFragmentLedger({ dbPath: place(t) })
  t.after(() => ledger.close())
  const first = ledger.writeFragment(entry('first', { consent: { ...consent, revoked: false } }))
  for (const revoked of [true, 'true', 'yes', 1, {}, [], 0, '']) {
    const bad = { consent: { ...consent, revoked } }
    assert.throws(() => ledger.writeFragment(entry('second', bad)), { code: 'MEMORY_FRAGMENT_CONSENT_REQUIRED' }, JSON.stringify(revoked))
    assert.throws(() => ledger.correctFragment({ ...entry('second', bad), targetFragmentId: first.fragmentId }), { code: 'MEMORY_FRAGMENT_CONSENT_REQUIRED' })
  }
  assert.equal(ledger.countFragments({ scopeId: 's' }), 1)
  assert.equal(ledger.writeFragment(entry('second', { consent: { ...consent, revoked: null } })).status, 'recorded')
})
