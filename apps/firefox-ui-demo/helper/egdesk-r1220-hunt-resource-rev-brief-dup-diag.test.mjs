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

test('C2.1: duplicate engineId with identical reset and usedRatio matches by label regardless of order', () => {
  const evalQuotas = [
    { engineId: 'codex', label: 'Codex 주간', usedRatio: 0.2, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 4 * HOUR_MS, perishable: true },
    { engineId: 'codex', label: 'Codex 8시간', usedRatio: 0.2, windowStartMs: NOW_MS - 4 * HOUR_MS, resetsAtMs: NOW_MS + 4 * HOUR_MS, perishable: true },
  ]
  const reversedQuotas = [evalQuotas[1], evalQuotas[0]]
  const evaluation = evaluateResourceUtilization({ telemetry: IDLE, quotas: evalQuotas, backlog: BACKLOG, nowMs: NOW_MS })
  const projection = buildOntologyResourceNodes({ telemetry: IDLE, quotas: reversedQuotas, nowMs: NOW_MS })
  const brief = buildResourceUtilizationBrief({
    evaluation,
    telemetry: IDLE,
    quotas: reversedQuotas,
    ontologyResourceNodes: projection.nodes,
    backlog: BACKLOG,
    nowMs: NOW_MS,
  })
  const quotaKpi = brief.blocks.find(b => b.type === 'metrics').items[2]
  assert.equal(quotaKpi.value, '80%')
  assert.match(quotaKpi.caption, /Codex 주간/)
})

test('C2.2: non-perishable duplicate engineId never steals perishable diagnostic (baseline parity)', () => {
  const evalQuotas = [
    { engineId: 'codex', label: 'Codex 주간 (소멸)', usedRatio: 0.2, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 4 * HOUR_MS, perishable: true },
    { engineId: 'codex', label: 'Codex 비소멸', usedRatio: 0.2, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 4 * HOUR_MS, perishable: false },
    { engineId: 'other', label: 'Other 소량', usedRatio: 0.5, windowStartMs: NOW_MS - 5 * DAY_MS, resetsAtMs: NOW_MS + 2 * DAY_MS, perishable: true },
  ]
  const reversedQuotas = [evalQuotas[1], evalQuotas[0], evalQuotas[2]]
  const evaluation = evaluateResourceUtilization({ telemetry: IDLE, quotas: evalQuotas, backlog: BACKLOG, nowMs: NOW_MS })
  const projection = buildOntologyResourceNodes({ telemetry: IDLE, quotas: reversedQuotas, nowMs: NOW_MS })
  const brief = buildResourceUtilizationBrief({
    evaluation,
    telemetry: IDLE,
    quotas: reversedQuotas,
    ontologyResourceNodes: projection.nodes,
    backlog: BACKLOG,
    nowMs: NOW_MS,
  })
  const quotaKpi = brief.blocks.find(b => b.type === 'metrics').items[2]
  assert.equal(quotaKpi.value, '80%')
  assert.match(quotaKpi.caption, /Codex 주간 \(소멸\)/)
})

test('C2.3: unmatched leading duplicate engineId never steals exact diagnostic from later record (baseline parity)', () => {
  const quotas = [
    { engineId: 'codex', label: 'Codex 임시', usedRatio: 0.5, windowStartMs: NOW_MS - 5 * DAY_MS, resetsAtMs: NOW_MS + 2 * DAY_MS, perishable: true },
    { engineId: 'codex', label: 'Codex 주간', usedRatio: 0.1, windowStartMs: NOW_MS - 6 * DAY_MS, resetsAtMs: NOW_MS + 20 * HOUR_MS, perishable: true },
  ]
  const evaluation = evaluateResourceUtilization({ telemetry: IDLE, quotas: [quotas[1]], backlog: BACKLOG, nowMs: NOW_MS })
  const brief = buildResourceUtilizationBrief({
    evaluation,
    telemetry: IDLE,
    quotas,
    backlog: BACKLOG,
    nowMs: NOW_MS,
  })
  const quotaKpi = brief.blocks.find(b => b.type === 'metrics').items[2]
  assert.equal(quotaKpi.value, '90%')
  assert.match(quotaKpi.caption, /Codex 주간/)
})
