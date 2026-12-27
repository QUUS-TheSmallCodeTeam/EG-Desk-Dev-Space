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

test('a consent or a source dated on a day that does not exist is refused', t => {
  const ledger = openMemoryFragmentLedger({ dbPath: place(t) })
  t.after(() => ledger.close())
  for (const day of ['2026-02-30', '2026-02-29', '2026-04-31', '2100-02-29']) {
    const at = `${day}T09:00:00+09:00`
    assert.throws(() => ledger.writeFragment(entry('k', { consent: { ...consent, grantedAt: at } })), { code: 'MEMORY_FRAGMENT_CONSENT_REQUIRED' }, day)
    assert.throws(() => ledger.writeFragment(entry('k', { sourceRef: { id: 'src', capturedAt: at } })), { code: 'MEMORY_FRAGMENT_INVALID_SOURCE' }, day)
  }
  assert.equal(ledger.countFragments({ scopeId: 's' }), 0)
  for (const at of ['2028-02-29T00:00:00Z', '2000-02-29T23:59:59.123456789-11:30', '2026-12-31T09:00:00+09:00', '2026-01-31T00:00:00Z']) {
    const { fragment } = ledger.writeFragment(entry(at, { consent: { ...consent, grantedAt: at }, sourceRef: { id: 'src', capturedAt: at } }))
    assert.deepEqual([fragment.consent.grantedAt, fragment.sourceRef.capturedAt], [at, at], 'kept as written')
  }
})
