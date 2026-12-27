import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildOntologyResourceNodes,
  evaluateResourceUtilization,
  extractBridgeQuotas,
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

test('C5: localQuotas rejects epoch-zero/sub-1e11 and reversed windowStartAt/windowStartMs', () => {
  const resetIso = new Date(NOW_MS + DAY_MS).toISOString()

  const epoch0 = extractBridgeQuotas({
    localQuotas: [{
      provider: 'custom',
      window: 'weekly',
      remainingPct: 80,
      windowStartAt: '1970-01-01T00:00:00.000Z',
      resetsAt: resetIso,
      isExpiring: true,
    }],
    nowMs: NOW_MS,
  })
  assert.equal(epoch0[0].windowStartMs, undefined)
  const evalEpoch0 = evaluateResourceUtilization({ telemetry: IDLE, quotas: epoch0, backlog: { activeGoals: 1 }, nowMs: NOW_MS })
  assert.equal(evalEpoch0.breakdown.quotas[0].elapsedRatio, 0)
  assert.equal(evalEpoch0.breakdown.quotas[0].expiryPressure, 0)

  const reversed = extractBridgeQuotas({
    localQuotas: [{
      provider: 'custom',
      window: 'weekly',
      remainingPct: 80,
      windowStartAt: new Date(NOW_MS + 2 * DAY_MS).toISOString(),
      resetsAt: resetIso,
      isExpiring: true,
    }],
    nowMs: NOW_MS,
  })
  assert.equal(reversed[0].windowStartMs, undefined)
  const proj = buildOntologyResourceNodes({ telemetry: IDLE, quotas: reversed, nowMs: NOW_MS })
  assert.equal(proj.nodes[1].timeline.some(e => e.kind === 'window_start'), false)
})
