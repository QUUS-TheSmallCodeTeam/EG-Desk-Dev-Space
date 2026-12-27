import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSurplusSandboxLintPlan,
  evaluateResourceUtilization,
} from './resource-utilization.mjs'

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

test('buildSurplusSandboxLintPlan respects evaluation.breakdown.policy.autonomy when policy arg is omitted', () => {
  const evaluationOff = evaluateResourceUtilization({
    telemetry: IDLE,
    quotas: [{ engineId: 'sub', usedRatio: 0.1, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 12 * HOUR_MS, perishable: true }],
    backlog: { activeGoals: 2 },
    policy: { autonomy: 'off', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  const blocked = buildSurplusSandboxLintPlan({ evaluation: evaluationOff })
  assert.equal(blocked.eligible, false)
  assert.equal(blocked.mode, 'quiet')
  assert.ok(blocked.blockedReasons.includes('autonomy-off'))
  assert.deepEqual(blocked.tasks, [])

  const evaluationAutoDraft = evaluateResourceUtilization({
    telemetry: IDLE,
    quotas: [{ engineId: 'sub', usedRatio: 0.1, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 12 * HOUR_MS, perishable: true }],
    backlog: { activeGoals: 2 },
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  const autoPlan = buildSurplusSandboxLintPlan({ evaluation: evaluationAutoDraft })
  assert.equal(autoPlan.eligible, true)
  assert.equal(autoPlan.mode, 'safe-sandbox-auto-draft')

  // Explicit policy argument continues to take precedence
  const overridden = buildSurplusSandboxLintPlan({ evaluation: evaluationAutoDraft, policy: { autonomy: 'off' } })
  assert.equal(overridden.eligible, false)
  assert.ok(overridden.blockedReasons.includes('autonomy-off'))
})
