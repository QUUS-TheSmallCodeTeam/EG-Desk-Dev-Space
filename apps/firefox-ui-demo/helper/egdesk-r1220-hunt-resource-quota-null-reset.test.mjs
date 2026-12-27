import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalQuotaWindowStore } from './resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)

test('createLocalQuotaWindowStore does not let null resetsAtMs or windowStartMs mask valid ISO strings', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-hunt-res-null-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const store = createLocalQuotaWindowStore({ dataDir: tmpDir, now: () => NOW_MS })
  const startIso = new Date(NOW_MS - 2 * DAY_MS).toISOString()
  const resetIso = new Date(NOW_MS + DAY_MS).toISOString()

  const saved = store.upsert({
    provider: 'codex',
    window: 'weekly',
    remainingPct: 80,
    windowStartMs: null,
    windowStartAt: startIso,
    resetsAtMs: null,
    resetsAt: resetIso,
    isExpiring: true,
  })
  const rec = saved.quotas.find(q => q.id === 'codex-weekly')
  assert.ok(rec)
  assert.equal(rec.resetsAtMs, Date.parse(resetIso))
  assert.equal(rec.resetsAt, resetIso)
  assert.equal(rec.windowStartMs, Date.parse(startIso))
  assert.equal(rec.perishable, true)
})
