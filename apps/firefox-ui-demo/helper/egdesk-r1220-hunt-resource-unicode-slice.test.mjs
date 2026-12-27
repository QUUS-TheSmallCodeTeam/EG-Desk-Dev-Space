import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildResourceUtilizationBrief,
  extractBridgeQuotas,
  projectResourceNodesIntoOntologyGraph,
} from './resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0)
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

test('label sanitizers never truncate inside a UTF-16 surrogate pair', () => {
  const label64 = `${'a'.repeat(63)}🚀tail`
  const label80 = `${'a'.repeat(79)}🚀tail`

  const projected = projectResourceNodesIntoOntologyGraph(
    { nodes: [], edges: [] },
    [{ id: 'resource:quota:emoji', engineId: 'emoji', label: label64, capacity: { usedRatio: 0.2, remainingRatio: 0.8 } }]
  )
  assert.equal(LONE_SURROGATE_RE.test(projected.nodes[0].label), false)

  const extracted = extractBridgeQuotas({
    extraQuotas: [{ engineId: 'emoji', label: label80, usedRatio: 0.2 }],
    nowMs: NOW_MS,
  })
  assert.equal(LONE_SURROGATE_RE.test(extracted[0].label), false)

  const brief = buildResourceUtilizationBrief({
    telemetry: { cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 80, batteryPct: 100, onAcPower: true },
    quotas: [{ engineId: 'emoji', label: label64, usedRatio: 0.2, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 10 * HOUR_MS, perishable: true }],
    nowMs: NOW_MS,
  })
  assert.equal(LONE_SURROGATE_RE.test(JSON.stringify(brief)), false)
})
