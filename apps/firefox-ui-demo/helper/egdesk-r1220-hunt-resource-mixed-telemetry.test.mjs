import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createResourceUtilizationHttpHandler,
  evaluateResourceUtilization,
} from './resource-utilization.mjs'

const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)

test('telemetryOverride with single ratio field preserves telemetry availability with valid base readings', async () => {
  for (const [override, check] of [
    [{ cpuLoadRatio: 0.9 }, body => assert.equal(body.telemetry.cpuPct, 90)],
    [{ diskUsedRatio: 1 }, body => assert.equal(body.telemetry.diskFreeGb, 0)],
  ]) {
    const sent = []
    const handler = createResourceUtilizationHttpHandler({
      port: 39218,
      guard: () => true,
      send: (_res, status, payload) => sent.push({ status, payload }),
      readTelemetry: () => ({ cpuPct: 10, memUsedRatio: 0.4, diskFreeGb: 50 }),
      telemetryOverride: override,
      backlogOverride: { activeGoals: 1 },
      quotasOverride: [
        { engineId: 'sub', usedRatio: 0.1, windowStartMs: NOW_MS - 23 * 3600e3, resetsAtMs: NOW_MS + 3600e3, perishable: true },
      ],
      now: () => NOW_MS,
    })
    await handler({ method: 'GET' }, {}, new URL('http://127.0.0.1:39218/v1/resource-utilization'))
    assert.equal(sent[0].status, 200)
    check(sent[0].payload)
    assert.notEqual(sent[0].payload.evaluation.telemetryAvailable, false)
  }

  // Still rejects missing axis or invalid NaN primary reading
  assert.equal(
    evaluateResourceUtilization({ telemetry: { cpuPct: NaN, cpuLoadRatio: 0.2, memUsedRatio: 0.4, diskFreeGb: 50 }, nowMs: NOW_MS }).telemetryAvailable,
    false
  )
  assert.equal(
    evaluateResourceUtilization({ telemetry: { cpuLoadRatio: 0.2, memUsedRatio: 0.4 }, nowMs: NOW_MS }).telemetryAvailable,
    false
  )
})
