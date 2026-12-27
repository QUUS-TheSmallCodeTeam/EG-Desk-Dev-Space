import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildOntologyResourceNodes,
  buildResourceUtilizationBrief,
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
const BACKLOG = { activeGoals: 2, openQuestions: 1 }

test('buildResourceUtilizationBrief matches expiryPressure accurately for duplicate engineIds across all input shapes', () => {
  const orders = [
    [
      { engineId: 'codex', label: 'Codex 주간 (여유)', usedRatio: 0.1, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 20 * HOUR_MS, perishable: true },
      { engineId: 'codex', label: 'Codex 5시간 (소진)', usedRatio: 0.92, windowStartMs: NOW_MS - 4 * HOUR_MS, resetsAtMs: NOW_MS + 1 * HOUR_MS, perishable: true },
    ],
    [
      { engineId: 'codex', label: 'Codex 5시간 (소진)', usedRatio: 0.92, windowStartMs: NOW_MS - 4 * HOUR_MS, resetsAtMs: NOW_MS + 1 * HOUR_MS, perishable: true },
      { engineId: 'codex', label: 'Codex 주간 (여유)', usedRatio: 0.1, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 20 * HOUR_MS, perishable: true },
    ],
  ]

  for (const quotas of orders) {
    const evaluation = evaluateResourceUtilization({ telemetry: IDLE, quotas, backlog: BACKLOG, nowMs: NOW_MS })
    const projection = buildOntologyResourceNodes({ telemetry: IDLE, quotas, nowMs: NOW_MS })

    const briefFromNodes = buildResourceUtilizationBrief({
      evaluation,
      telemetry: IDLE,
      quotas,
      backlog: BACKLOG,
      ontologyResourceNodes: projection.nodes,
      nowMs: NOW_MS,
    })
    const briefFromQuotas = buildResourceUtilizationBrief({
      evaluation,
      telemetry: IDLE,
      quotas,
      backlog: BACKLOG,
      nowMs: NOW_MS,
    })
    const briefFromEvalOnly = buildResourceUtilizationBrief({
      evaluation,
      telemetry: IDLE,
      backlog: BACKLOG,
      nowMs: NOW_MS,
    })

    for (const [mode, brief] of [
      ['ontologyResourceNodes', briefFromNodes],
      ['rawQuotas', briefFromQuotas],
      ['evalBreakdownOnly', briefFromEvalOnly],
    ]) {
      const metrics = brief.blocks.find(b => b.type === 'metrics')
      const quotaKpi = metrics.items[2]
      assert.equal(quotaKpi.value, '90%', `${mode}: should select the generous expiring quota`)
      assert.match(quotaKpi.caption, /Codex 주간 \(여유\)/, `${mode}: wrong quota selected`)
      const timeline = brief.blocks.find(b => b.type === 'timeline')
      assert.equal(timeline.items.length, 2, `${mode}: must preserve both duplicate-engineId timeline entries`)
    }
  }
})
