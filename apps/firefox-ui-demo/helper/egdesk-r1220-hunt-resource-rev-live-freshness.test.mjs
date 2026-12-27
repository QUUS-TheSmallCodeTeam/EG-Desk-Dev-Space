import test from 'node:test'
import assert from 'node:assert/strict'
import { extractBridgeQuotas } from './resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)

function mergeWithObservedAt(observedAt) {
  const qs = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      authMode: 'chatgpt',
      rateLimits: {
        secondary: { usedPercent: 90, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + DAY_MS },
        observedAt,
      },
    },
    localQuotas: [
      { provider: 'codex', window: 'weekly', remainingPct: 80, resetsAtMs: NOW_MS + DAY_MS, isExpiring: true },
    ],
    nowMs: NOW_MS,
  })
  return qs[0]?.source
}

test('C4: out-of-range numeric, trailing-newline stale ISO, and malformed observedAt fail closed to stale', () => {
  const staleIso = new Date(NOW_MS - 2 * HOUR_MS).toISOString()
  const freshIso = new Date(NOW_MS - 60_000).toISOString()

  // Baseline parity: out-of-range negative numbers must be stale (local-user)
  assert.equal(mergeWithObservedAt(-1e16), 'local-user')
  assert.equal(mergeWithObservedAt(-1e308), 'local-user')
  assert.equal(mergeWithObservedAt(1e30), 'local-user')

  // Whitespace/newline around ISO string must still be evaluated for freshness
  assert.equal(mergeWithObservedAt(`${staleIso}\n`), 'local-user')
  assert.equal(mergeWithObservedAt(`${freshIso}\n`), 'live')

  // Embedded control char or malformed string must fail closed to stale
  assert.equal(mergeWithObservedAt(`${staleIso.slice(0, 10)}\x00${staleIso.slice(10)}`), 'local-user')
  assert.equal(mergeWithObservedAt('not-a-date'), 'local-user')
  assert.equal(mergeWithObservedAt(String(NOW_MS - 2 * HOUR_MS)), 'local-user')

  // Backward-compatibility: missing/blank observedAt remains live
  assert.equal(mergeWithObservedAt(undefined), 'live')
  assert.equal(mergeWithObservedAt(null), 'live')
  assert.equal(mergeWithObservedAt(''), 'live')
  assert.equal(mergeWithObservedAt('   '), 'live')
})
