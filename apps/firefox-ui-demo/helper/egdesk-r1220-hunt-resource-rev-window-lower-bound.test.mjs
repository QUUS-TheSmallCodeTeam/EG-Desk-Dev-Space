import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateResourceUtilization } from './resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)
const IDLE = {
  cpuPct: 10,
  memUsedRatio: 0.3,
  diskFreeGb: 80,
  batteryPct: 100,
  onAcPower: true,
  userForegroundActive: false,
  activeWorkers: 0,
}
const BACKLOG = { activeGoals: 2, openQuestions: 1 }

test('C1: inferWindowMs rejects negative, zero, and Unix-second windowStartMs below 1e11', () => {
  const resetsAtMs = NOW_MS + 6 * DAY_MS
  const baseline = evaluateResourceUtilization({
    telemetry: IDLE,
    quotas: [{ engineId: 'sub-a', usedRatio: 0.2, resetsAtMs, perishable: true }],
    backlog: BACKLOG,
    nowMs: NOW_MS,
  })
  for (const invalidStartMs of [-8.64e15, 0, 1797595200, 1e11 - 1]) {
    const res = evaluateResourceUtilization({
      telemetry: IDLE,
      quotas: [{ engineId: 'sub-a', usedRatio: 0.2, windowStartMs: invalidStartMs, resetsAtMs, perishable: true }],
      backlog: BACKLOG,
      nowMs: NOW_MS,
    })
    assert.equal(res.breakdown.quotas[0].elapsedRatio, baseline.breakdown.quotas[0].elapsedRatio, `ws=${invalidStartMs}`)
    assert.equal(res.breakdown.quotas[0].expiryPressure, baseline.breakdown.quotas[0].expiryPressure, `ws=${invalidStartMs}`)
  }
})
