import test from 'node:test'
import assert from 'node:assert/strict'
import { extractBridgeQuotas } from './resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)

test('extractBridgeQuotas treats stale ISO-string observedAt as stale so fresh local quota takes precedence', () => {
  const staleIso = new Date(NOW_MS - 2 * HOUR_MS).toISOString()
  const freshIso = new Date(NOW_MS - 60_000).toISOString()

  const staleMerged = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      authMode: 'chatgpt',
      rateLimits: {
        secondary: { usedPercent: 90, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + DAY_MS },
        observedAt: staleIso,
      },
    },
    localQuotas: [
      { provider: 'codex', window: 'weekly', remainingPct: 80, resetsAtMs: NOW_MS + DAY_MS, isExpiring: true },
    ],
    nowMs: NOW_MS,
  })
  assert.equal(staleMerged.length, 1)
  assert.equal(staleMerged[0].source, 'local-user')
  assert.equal(staleMerged[0].usedRatio, 0.2)

  const freshMerged = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      authMode: 'chatgpt',
      rateLimits: {
        secondary: { usedPercent: 45, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + DAY_MS },
        observedAt: freshIso,
      },
    },
    localQuotas: [
      { provider: 'codex', window: 'weekly', remainingPct: 80, resetsAtMs: NOW_MS + DAY_MS, isExpiring: true },
    ],
    nowMs: NOW_MS,
  })
  assert.equal(freshMerged.length, 1)
  assert.equal(freshMerged[0].source, 'live')
  assert.equal(freshMerged[0].usedRatio, 0.45)

  // Missing observedAt remains backward-compatible (treated as live)
  const missingObserved = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      authMode: 'chatgpt',
      rateLimits: {
        secondary: { usedPercent: 35, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + DAY_MS },
      },
    },
    localQuotas: [
      { provider: 'codex', window: 'weekly', remainingPct: 80, resetsAtMs: NOW_MS + DAY_MS, isExpiring: true },
    ],
    nowMs: NOW_MS,
  })
  assert.equal(missingObserved[0].source, 'live')
  assert.equal(missingObserved[0].usedRatio, 0.35)
})
