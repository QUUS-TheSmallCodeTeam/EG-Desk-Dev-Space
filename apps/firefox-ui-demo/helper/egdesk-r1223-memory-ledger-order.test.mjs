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

test('fragments written in the same millisecond are listed in the order they were written, also after reopening', t => {
  const dbPath = place(t), keys = Array.from({ length: 12 }, (_, i) => `k${i}`)
  let at = 2000
  let ledger = openMemoryFragmentLedger({ dbPath, now: () => at })
  t.after(() => ledger.close())
  const written = keys.map(key => ledger.writeFragment(entry(key, { kind: 'note' })))
  const list = rows => rows.map(row => row.content)
  const check = () => {
    assert.deepEqual(list(ledger.listAllFragments({ scopeId: 's' })), keys)
    assert.deepEqual(list(ledger.listActiveFragments({ scopeId: 's' })), keys)
    assert.deepEqual(list(ledger.listActiveFragments({ scopeId: 's', kind: 'note' })), keys)
  }
  check()
  ledger.close(); ledger = openMemoryFragmentLedger({ dbPath, now: () => at })
  check()
  // A correction made in the same millisecond comes after what it corrects, and the recorded time still comes first.
  ledger.correctFragment({ ...entry('fixed', { kind: 'note' }), targetFragmentId: written[3].fragmentId })
  assert.deepEqual(list(ledger.listAllFragments({ scopeId: 's' })), [...keys, 'fixed'])
  at = 1000; ledger.writeFragment(entry('earlier'))
  assert.equal(ledger.listAllFragments({ scopeId: 's' })[0].content, 'earlier')
})
