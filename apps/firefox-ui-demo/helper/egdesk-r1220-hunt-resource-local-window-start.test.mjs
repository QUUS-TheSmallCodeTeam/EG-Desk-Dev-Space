import test from 'node:test'
import assert from 'node:assert/strict'
import { extractBridgeQuotas } from './resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)

test('extractBridgeQuotas parses windowStartAt ISO string on localQuotas when windowStartMs is absent', () => {
  const startMs = NOW_MS - 2 * DAY_MS
  const resetMs = NOW_MS + DAY_MS
  const quotas = extractBridgeQuotas({
    localQuotas: [
      {
        provider: 'custom',
        window: '3d',
        remainingPct: 80,
        windowStartAt: new Date(startMs).toISOString(),
        resetsAt: new Date(resetMs).toISOString(),
        isExpiring: true,
      },
    ],
    nowMs: NOW_MS,
  })
  assert.equal(quotas.length, 1)
  assert.equal(quotas[0].windowStartMs, startMs)
  assert.equal(quotas[0].resetsAtMs, resetMs)

  // Control characters in windowStartAt are rejected safely
  const ctrl = extractBridgeQuotas({
    localQuotas: [
      {
        provider: 'custom',
        window: '3d',
        remainingPct: 80,
        windowStartAt: `${new Date(startMs).toISOString()}\x00`,
        resetsAt: new Date(resetMs).toISOString(),
        isExpiring: true,
      },
    ],
    nowMs: NOW_MS,
  })
  assert.equal(ctrl[0].windowStartMs, undefined)
})
