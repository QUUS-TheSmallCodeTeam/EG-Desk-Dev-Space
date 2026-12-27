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

test('C3: invalid or whitespace autonomy strings cannot bypass evaluation policy off', () => {
  const evaluationOff = evaluateResourceUtilization({
    telemetry: IDLE,
    quotas: [{ engineId: 'sub', usedRatio: 0.1, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 12 * HOUR_MS, perishable: true }],
    backlog: { activeGoals: 2 },
    policy: { autonomy: 'off', maxWorkers: 4 },
    nowMs: NOW_MS,
  })

  for (const policy of [undefined, {}, { autonomy: null }, { autonomy: '' }, { autonomy: 'invalid' }, { autonomy: ' off ' }]) {
    const plan = buildSurplusSandboxLintPlan({ evaluation: evaluationOff, policy })
    assert.equal(plan.eligible, false, `policy=${JSON.stringify(policy)}`)
    assert.equal(plan.mode, 'quiet', `policy=${JSON.stringify(policy)}`)
    assert.ok(plan.blockedReasons.includes('autonomy-off'), `policy=${JSON.stringify(policy)}`)
    assert.deepEqual(plan.tasks, [])
  }

  // Valid explicit policy still overrides
  const overridden = buildSurplusSandboxLintPlan({ evaluation: evaluationOff, policy: { autonomy: 'auto-draft' } })
  assert.equal(overridden.eligible, true)
  assert.equal(overridden.mode, 'safe-sandbox-auto-draft')
})
