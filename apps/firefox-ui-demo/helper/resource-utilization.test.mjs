import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AUTONOMY_POLICIES,
  ONTOLOGY_RESOURCE_SCHEMA,
  buildOntologyResourceNodes,
  classifyEmpiricalCaseSignals,
  evaluateResourceUtilization,
} from './resource-utilization.mjs'
import {
  replayEmpiricalCases,
  validateExternalInputPath,
} from '../scripts/replay-resource-utilization.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 10, 6, 0, 0)

function idleTelemetry(overrides = {}) {
  return {
    cpuPct: 10,
    memUsedRatio: 0.35,
    diskFreeGb: 80,
    batteryPct: 100,
    onAcPower: true,
    userForegroundActive: false,
    activeWorkers: 0,
    ...overrides,
  }
}

function richBacklog(overrides = {}) {
  return {
    activeGoals: 2,
    openQuestions: 2,
    unresolvedConflicts: 1,
    nearDuplicateTopics: 1,
    pendingDreamTurns: 3,
    activeProjects: 2,
    ...overrides,
  }
}

function expiringWeeklyQuota(overrides = {}) {
  return {
    engineId: 'sub-alpha',
    label: 'Weekly Plan',
    usedRatio: 0.21,
    windowStartMs: NOW_MS - 6 * DAY_MS,
    resetsAtMs: NOW_MS + DAY_MS,
    perishable: true,
    isPaidCredit: false,
    ...overrides,
  }
}

test('defaults are safe, pure (no mutation), and expose continuous signals without a rigid mode enum', () => {
  const input = {
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota()],
    backlog: richBacklog(),
    policy: { autonomy: 'suggest', maxWorkers: 4 },
    nowMs: NOW_MS,
  }
  const snapshot = JSON.stringify(input)

  const res = evaluateResourceUtilization(input)
  assert.equal(JSON.stringify(input), snapshot)
  assert.equal('mode' in res, false, 'Must not expose a rigid fixed mode enum')
  assert.equal(res.evaluatedAt, new Date(NOW_MS).toISOString())

  for (const key of ['physicalLoad', 'expiryPressure', 'depletionRisk', 'backlogValue', 'headroom', 'initiative', 'computeDepth']) {
    assert.equal(typeof res[key], 'number')
    assert.ok(res[key] >= 0 && res[key] <= 1, `${key} out of [0, 1]: ${res[key]}`)
  }

  const emptyRes = evaluateResourceUtilization()
  assert.equal(emptyRes.physicalLoad, 0)
  assert.equal(emptyRes.expiryPressure, 0)
  assert.equal(emptyRes.depletionRisk, 0)
  assert.equal(emptyRes.backlogValue, 0)
  assert.equal(emptyRes.headroom, 1)
  assert.equal(emptyRes.initiative, 0)
  assert.equal(emptyRes.shouldPauseBackground, false)
  assert.deepEqual(emptyRes.suggestedBacklogActions, [])
  assert.equal(emptyRes.recommendedConcurrency, 4)
  assert.equal(emptyRes.recommendedTestConcurrency, 2)
})

test('continuous monotonicity and zero jump discontinuities across CPU, RAM, Disk, Battery, and Worker sweeps', () => {
  // 1. CPU sweep 0..100
  let prev = null
  for (let cpu = 0; cpu <= 100; cpu += 2) {
    const r = evaluateResourceUtilization({ telemetry: idleTelemetry({ cpuPct: cpu }), nowMs: NOW_MS })
    if (prev) {
      assert.ok(r.physicalLoad >= prev.physicalLoad, `CPU ${cpu}: physicalLoad regressed`)
      assert.ok(r.physicalLoad - prev.physicalLoad < 0.08, `CPU ${cpu}: jump discontinuity detected`)
      assert.ok(r.headroom <= prev.headroom, `CPU ${cpu}: headroom increased`)
      assert.ok(r.recommendedConcurrency <= prev.recommendedConcurrency, `CPU ${cpu}: concurrency increased`)
      assert.ok(r.computeDepth <= prev.computeDepth, `CPU ${cpu}: computeDepth increased`)
    }
    prev = r
  }
  assert.equal(prev.physicalLoad, 1)

  // 2. RAM sweep 0.0..1.0
  prev = null
  for (let i = 0; i <= 50; i++) {
    const mem = i / 50
    const r = evaluateResourceUtilization({ telemetry: idleTelemetry({ memUsedRatio: mem }), nowMs: NOW_MS })
    if (prev) {
      assert.ok(r.physicalLoad >= prev.physicalLoad, `RAM ${mem}: physicalLoad regressed`)
      assert.ok(r.physicalLoad - prev.physicalLoad < 0.08, `RAM ${mem}: jump discontinuity detected`)
    }
    prev = r
  }
  assert.equal(prev.physicalLoad, 1)

  // 3. Disk free GB sweep 30 -> 0 (steep below 10GB, hard 1.0 below 3GB, smooth across boundaries)
  prev = null
  for (let gb = 30; gb >= 0; gb -= 0.5) {
    const r = evaluateResourceUtilization({ telemetry: idleTelemetry({ diskFreeGb: gb }), nowMs: NOW_MS })
    if (prev) {
      assert.ok(r.physicalLoad >= prev.physicalLoad, `Disk ${gb}GB: physicalLoad regressed`)
      assert.ok(r.physicalLoad - prev.physicalLoad < 0.16, `Disk ${gb}GB: jump discontinuity (${prev.physicalLoad} -> ${r.physicalLoad})`)
    }
    if (gb < 3) {
      assert.equal(r.physicalLoad, 1, `Disk ${gb}GB must be hard 1.0`)
      assert.equal(r.shouldPauseBackground, true, `Disk ${gb}GB must pause background`)
    }
    prev = r
  }
  const at10 = evaluateResourceUtilization({ telemetry: idleTelemetry({ diskFreeGb: 10 }), nowMs: NOW_MS })
  const at5 = evaluateResourceUtilization({ telemetry: idleTelemetry({ diskFreeGb: 5 }), nowMs: NOW_MS })
  assert.ok(at5.physicalLoad - at10.physicalLoad > 0.4, 'Disk load should rise steeply between 10GB and 5GB')

  // 4. Battery sweep 100 -> 0 while unplugged vs plugged in
  prev = null
  for (let bat = 100; bat >= 0; bat -= 2) {
    const unplugged = evaluateResourceUtilization({
      telemetry: idleTelemetry({ onAcPower: false, batteryPct: bat }),
      nowMs: NOW_MS,
    })
    const plugged = evaluateResourceUtilization({
      telemetry: idleTelemetry({ onAcPower: true, batteryPct: bat }),
      nowMs: NOW_MS,
    })
    assert.equal(plugged.breakdown.physical.batteryLoad, 0)
    assert.ok(unplugged.physicalLoad > 0)
    if (prev) {
      assert.ok(unplugged.physicalLoad >= prev.physicalLoad, `Battery ${bat}%: physicalLoad regressed`)
      assert.ok(unplugged.physicalLoad - prev.physicalLoad < 0.08, `Battery ${bat}%: jump discontinuity`)
    }
    prev = unplugged
  }

  // 5. Active worker sweep 0..8
  prev = null
  for (let w = 0; w <= 8; w++) {
    const r = evaluateResourceUtilization({
      telemetry: idleTelemetry({ activeWorkers: w }),
      policy: { autonomy: 'suggest', maxWorkers: 4 },
      nowMs: NOW_MS,
    })
    if (prev) {
      assert.ok(r.physicalLoad >= prev.physicalLoad, `Workers ${w}: physicalLoad regressed`)
    }
    prev = r
  }
  assert.equal(prev.physicalLoad, 1)
})

test('continuous monotonicity across quota usedRatio and time-to-reset proximity sweeps', () => {
  // Sweep usedRatio from 0.0 to 1.0 with reset in 18h
  let prev = null
  for (let i = 0; i <= 40; i++) {
    const usedRatio = i / 40
    const r = evaluateResourceUtilization({
      telemetry: idleTelemetry(),
      quotas: [expiringWeeklyQuota({ usedRatio, resetsAtMs: NOW_MS + 18 * HOUR_MS })],
      backlog: richBacklog(),
      nowMs: NOW_MS,
    })
    if (prev) {
      assert.ok(r.expiryPressure <= prev.expiryPressure, `usedRatio ${usedRatio}: expiryPressure increased`)
      assert.ok(prev.expiryPressure - r.expiryPressure < 0.12, `usedRatio ${usedRatio}: expiry jump`)
      assert.ok(r.depletionRisk >= prev.depletionRisk, `usedRatio ${usedRatio}: depletionRisk decreased`)
      assert.ok(r.depletionRisk - prev.depletionRisk < 0.15, `usedRatio ${usedRatio}: depletion jump`)
    }
    prev = r
  }

  // Sweep elapsed time across 7-day window at fixed 20% usage (80% remaining)
  const windowStartMs = NOW_MS - 7 * DAY_MS
  const resetsAtMs = NOW_MS
  prev = null
  for (let hour = 2; hour <= 166; hour += 4) {
    const sampleNow = windowStartMs + hour * HOUR_MS
    const r = evaluateResourceUtilization({
      telemetry: idleTelemetry(),
      quotas: [{ engineId: 'sub-beta', usedRatio: 0.2, windowStartMs, resetsAtMs, perishable: true, isPaidCredit: false }],
      backlog: richBacklog(),
      nowMs: sampleNow,
    })
    if (prev) {
      assert.ok(r.expiryPressure >= prev.expiryPressure, `hour ${hour}: expiryPressure regressed`)
      assert.ok(r.expiryPressure - prev.expiryPressure < 0.12, `hour ${hour}: expiry jump`)
    }
    prev = r
  }
  assert.ok(prev.expiryPressure > 0.85, 'Near reset with 80% remaining should yield strong expiryPressure')
})

test('Physical-First Veto crushes initiative when CPU, foreground, or disk is constrained despite 79% quota resetting tomorrow', () => {
  const quota = expiringWeeklyQuota({ usedRatio: 0.21, resetsAtMs: NOW_MS + DAY_MS })
  const backlog = richBacklog()

  const baseline = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [quota],
    backlog,
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.ok(baseline.expiryPressure >= 0.85, `expected strong expiryPressure, got ${baseline.expiryPressure}`)
  assert.ok(baseline.initiative >= 0.75, `expected strong initiative on idle machine, got ${baseline.initiative}`)
  assert.equal(baseline.shouldPauseBackground, false)
  assert.ok(baseline.suggestedBacklogActions.length >= 4)

  const highCpu = evaluateResourceUtilization({
    telemetry: idleTelemetry({ cpuPct: 90 }),
    quotas: [quota],
    backlog,
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.ok(highCpu.physicalLoad >= 0.95)
  assert.ok(highCpu.initiative <= 0.05, `expected crushed initiative under high CPU, got ${highCpu.initiative}`)
  assert.equal(highCpu.shouldPauseBackground, true)
  assert.equal(highCpu.recommendedConcurrency, 1)
  assert.equal(highCpu.recommendedTestConcurrency, 1)
  assert.deepEqual(highCpu.suggestedBacklogActions, [])

  const foreground = evaluateResourceUtilization({
    telemetry: idleTelemetry({ userForegroundActive: true }),
    quotas: [quota],
    backlog,
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.ok(foreground.physicalLoad >= 0.85)
  assert.ok(foreground.initiative <= 0.12, `expected crushed initiative on foreground active, got ${foreground.initiative}`)
  assert.equal(foreground.recommendedConcurrency, 1)
  assert.equal(foreground.recommendedTestConcurrency, 1)
  assert.deepEqual(foreground.suggestedBacklogActions, [])

  const lowDisk = evaluateResourceUtilization({
    telemetry: idleTelemetry({ diskFreeGb: 2.2 }),
    quotas: [quota],
    backlog,
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.equal(lowDisk.physicalLoad, 1)
  assert.equal(lowDisk.initiative, 0)
  assert.equal(lowDisk.shouldPauseBackground, true)
  assert.deepEqual(lowDisk.suggestedBacklogActions, [])
})

test('Zero Paid-Credit Harvest guarantees non-perishable and paid quotas never raise expiryPressure or initiative', () => {
  const paidEvenIfFlaggedPerishable = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [
      {
        engineId: 'paid-meter',
        label: 'Pay-as-you-go API',
        usedRatio: 0.1,
        windowStartMs: NOW_MS - 6 * DAY_MS,
        resetsAtMs: NOW_MS + 6 * HOUR_MS,
        perishable: true,
        isPaidCredit: true,
      },
    ],
    backlog: richBacklog(),
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.equal(paidEvenIfFlaggedPerishable.expiryPressure, 0)
  assert.equal(paidEvenIfFlaggedPerishable.initiative, 0)
  assert.deepEqual(paidEvenIfFlaggedPerishable.suggestedBacklogActions, [])

  const nonPerishable = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota({ perishable: false, isPaidCredit: false })],
    backlog: richBacklog(),
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.equal(nonPerishable.expiryPressure, 0)
  assert.equal(nonPerishable.initiative, 0)

  const noReset = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota({ resetsAtMs: null })],
    backlog: richBacklog(),
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.equal(noReset.expiryPressure, 0)
  assert.equal(noReset.initiative, 0)

  const alreadyExpired = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota({ resetsAtMs: NOW_MS - 1000 })],
    backlog: richBacklog(),
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.equal(alreadyExpired.expiryPressure, 0)
  assert.equal(alreadyExpired.initiative, 0)
})

test('No Busywork Rule enforces backlogValue === 0 -> initiative === 0 and draws suggestions strictly from non-zero categories', () => {
  const zeroActionable = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota()],
    backlog: {
      activeGoals: 0,
      openQuestions: 0,
      unresolvedConflicts: 0,
      nearDuplicateTopics: 0,
      pendingDreamTurns: 0,
      activeProjects: 4,
    },
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.equal(zeroActionable.backlogValue, 0)
  assert.equal(zeroActionable.initiative, 0)
  assert.deepEqual(zeroActionable.suggestedBacklogActions, [])

  const partialBacklog = evaluateResourceUtilization({
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota()],
    backlog: {
      activeGoals: 0,
      openQuestions: 2,
      unresolvedConflicts: 0,
      nearDuplicateTopics: 3,
      pendingDreamTurns: 0,
      activeProjects: 1,
    },
    policy: { autonomy: 'suggest', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  assert.ok(partialBacklog.backlogValue > 0)
  assert.ok(partialBacklog.initiative > 0.2)
  assert.deepEqual(
    partialBacklog.suggestedBacklogActions.map(a => a.backlogKey),
    ['openQuestions', 'nearDuplicateTopics']
  )
  for (const action of partialBacklog.suggestedBacklogActions) {
    assert.equal(action.nonDestructive, true)
    assert.equal(action.reversible, true)
    assert.equal(action.delivery, 'quiet_suggestion')
  }
})

test('autonomy policy off, suggest, and auto-draft behave distinctly and safely', () => {
  assert.deepEqual(AUTONOMY_POLICIES, ['off', 'suggest', 'auto-draft'])
  const common = {
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota()],
    backlog: richBacklog(),
    nowMs: NOW_MS,
  }

  const off = evaluateResourceUtilization({ ...common, policy: { autonomy: 'off', maxWorkers: 4 } })
  const suggest = evaluateResourceUtilization({ ...common, policy: { autonomy: 'suggest', maxWorkers: 4 } })
  const draft = evaluateResourceUtilization({ ...common, policy: { autonomy: 'auto-draft', maxWorkers: 4 } })

  assert.equal(off.initiative, 0)
  assert.deepEqual(off.suggestedBacklogActions, [])

  assert.ok(suggest.initiative > 0.7)
  assert.equal(suggest.initiative, draft.initiative)
  assert.ok(suggest.suggestedBacklogActions.every(a => a.delivery === 'quiet_suggestion'))
  assert.ok(draft.suggestedBacklogActions.every(a => a.delivery === 'background_draft'))
})

test('Korean 1-line explanation contains zero dev jargon and zero em-dashes across scenarios', () => {
  const jargonRe = /physicalLoad|expiryPressure|depletionRisk|backlogValue|headroom|initiative|concurrency|CPU|RAM|worker|quota|API|DREAM|\u2014/i
  const scenarios = [
    { telemetry: idleTelemetry({ diskFreeGb: 2 }), nowMs: NOW_MS },
    { telemetry: idleTelemetry({ cpuPct: 95 }), nowMs: NOW_MS },
    { telemetry: idleTelemetry({ cpuPct: 95, userForegroundActive: true }), nowMs: NOW_MS },
    { telemetry: idleTelemetry({ userForegroundActive: true }), nowMs: NOW_MS },
    { telemetry: idleTelemetry({ onAcPower: false, batteryPct: 25 }), nowMs: NOW_MS },
    { telemetry: idleTelemetry({ diskFreeGb: 6 }), nowMs: NOW_MS },
    { telemetry: idleTelemetry({ memUsedRatio: 0.8 }), nowMs: NOW_MS },
    { telemetry: idleTelemetry(), quotas: [{ engineId: 'paid', usedRatio: 0.85, isPaidCredit: true, perishable: false }], nowMs: NOW_MS },
    { telemetry: idleTelemetry(), quotas: [expiringWeeklyQuota({ usedRatio: 0.92 })], nowMs: NOW_MS },
    { telemetry: idleTelemetry(), quotas: [expiringWeeklyQuota()], backlog: richBacklog(), policy: { autonomy: 'auto-draft' }, nowMs: NOW_MS },
    { telemetry: idleTelemetry(), quotas: [expiringWeeklyQuota()], backlog: richBacklog(), policy: { autonomy: 'suggest' }, nowMs: NOW_MS },
    { telemetry: idleTelemetry(), quotas: [expiringWeeklyQuota()], backlog: {}, policy: { autonomy: 'suggest' }, nowMs: NOW_MS },
    { telemetry: idleTelemetry(), quotas: [expiringWeeklyQuota()], backlog: richBacklog(), policy: { autonomy: 'off' }, nowMs: NOW_MS },
    { telemetry: idleTelemetry(), nowMs: NOW_MS },
  ]

  for (const input of scenarios) {
    const { explanation } = evaluateResourceUtilization(input)
    assert.equal(typeof explanation, 'string')
    assert.ok(explanation.length >= 10, `explanation too short: ${explanation}`)
    assert.equal(explanation.includes('\n'), false, `explanation must be 1 line: ${explanation}`)
    assert.equal(jargonRe.test(explanation), false, `explanation leaked dev jargon or em-dash: ${explanation}`)
  }
})

test('buildOntologyResourceNodes projects local machine and quota expiration timelines cleanly', () => {
  const resetsAtMs = NOW_MS + 18 * HOUR_MS
  const windowStartMs = NOW_MS - 6 * DAY_MS
  const projection = buildOntologyResourceNodes({
    telemetry: idleTelemetry({ cpuPct: 35, memUsedRatio: 0.52, diskFreeGb: 42 }),
    quotas: [
      {
        engineId: 'codex',
        label: 'Codex Weekly',
        usedRatio: 0.25,
        windowStartMs,
        resetsAtMs,
        perishable: true,
        isPaidCredit: false,
      },
      {
        engineId: 'codex',
        label: 'Codex 5h',
        usedRatio: 0.1,
        windowStartMs: NOW_MS - 2 * HOUR_MS,
        resetsAtMs: NOW_MS + 3 * HOUR_MS,
        perishable: true,
        isPaidCredit: false,
      },
      {
        engineId: 'paid-cloud',
        label: 'Paid Meter',
        usedRatio: 0.4,
        perishable: true,
        isPaidCredit: true,
      },
    ],
    nowMs: NOW_MS,
  })

  assert.equal(projection.schema, ONTOLOGY_RESOURCE_SCHEMA)
  assert.equal(projection.evaluatedAt, new Date(NOW_MS).toISOString())
  assert.equal(projection.nodes.length, 4)

  const machine = projection.nodes.find(n => n.id === 'resource:local-machine')
  assert.ok(machine)
  assert.equal(machine.type, 'resource')
  assert.equal(machine.resourceKind, 'transient_local')
  assert.equal(machine.timeSlice, 'present')
  assert.equal(machine.perishable, false)
  assert.equal(machine.metrics.diskFreeGb, 42)

  const codexPrimary = projection.nodes.find(n => n.id === 'resource:quota:codex')
  assert.ok(codexPrimary)
  assert.equal(codexPrimary.timeSlice, 'present')
  assert.equal(codexPrimary.perishable, true)
  assert.equal(codexPrimary.capacity.resetsAt, new Date(resetsAtMs).toISOString())
  const futureResetEvent = codexPrimary.timeline.find(e => e.kind === 'quota_reset')
  assert.deepEqual(futureResetEvent, {
    kind: 'quota_reset',
    timeSlice: 'future',
    at: new Date(resetsAtMs).toISOString(),
    perishable: true,
  })

  const codexSecondary = projection.nodes.find(n => n.id === 'resource:quota:codex:2')
  assert.ok(codexSecondary, 'Duplicate engineId should get deterministic suffix')

  const paid = projection.nodes.find(n => n.id === 'resource:quota:paid-cloud')
  assert.ok(paid)
  assert.equal(paid.perishable, false, 'Paid credit must never be marked perishable')
  assert.equal(paid.resourceKind, 'non_perishable_paid')

  const resetFact = projection.facts.find(f => f.subjectId === 'resource:quota:codex' && f.predicate === 'resets_at')
  assert.ok(resetFact)
  assert.equal(resetFact.timeSlice, 'future')
  assert.equal(resetFact.at, new Date(resetsAtMs).toISOString())
  assert.equal(resetFact.perishable, true)
})

test('classifyEmpiricalCaseSignals and replayEmpiricalCases verify synthetic cases without leaking text', () => {
  const syntheticCases = [
    {
      categories: ['overconsumption_or_constraint'],
      matched: { overconsumption_or_constraint: ['disk_capacity', 'ram_memory'] },
      source: { kind: 'codex' },
      user: { text: 'SYNTHETIC_SECRET_DO_NOT_ECHO' },
    },
    {
      categories: ['overconsumption_or_constraint'],
      matched: { overconsumption_or_constraint: ['worker_parallel'] },
      source: { kind: 'antigravity' },
    },
    {
      categories: ['overconsumption_or_constraint'],
      matched: { overconsumption_or_constraint: ['background_foreground'] },
      source: { kind: 'claude' },
    },
    {
      categories: ['overconsumption_or_constraint'],
      matched: { overconsumption_or_constraint: ['battery_lid'] },
      source: { kind: 'codex' },
    },
    {
      categories: ['overconsumption_or_constraint'],
      matched: { overconsumption_or_constraint: ['cost_credit_token'] },
      source: { kind: 'claude' },
    },
    {
      categories: ['overconsumption_or_constraint', 'expiring_surplus_or_delegation'],
      matched: {
        overconsumption_or_constraint: ['cpu', 'disk_capacity', 'ram_memory'],
        expiring_surplus_or_delegation: ['remaining', 'reset_expire', 'weekly_usage'],
      },
      source: { kind: 'codex' },
    },
    {
      categories: ['expiring_surplus_or_delegation'],
      matched: { expiring_surplus_or_delegation: ['until_hour'] },
      source: { kind: 'antigravity' },
    },
    {
      categories: ['expiring_surplus_or_delegation'],
      matched: { expiring_surplus_or_delegation: ['reset_expire', 'remaining'] },
      source: { kind: 'codex' },
    },
  ]

  const profile0 = classifyEmpiricalCaseSignals(syntheticCases[0])
  assert.equal(JSON.stringify(profile0).includes('SYNTHETIC_SECRET_DO_NOT_ECHO'), false)
  assert.equal(profile0.scenarioKind, 'overconsumption_or_constraint')

  const collisionProfile = classifyEmpiricalCaseSignals(syntheticCases[5])
  assert.equal(collisionProfile.scenarioKind, 'physical_veto_collision')
  const collisionEval = evaluateResourceUtilization(collisionProfile.evaluationInput)
  assert.ok(collisionEval.initiative <= 0.05)
  assert.equal(collisionEval.shouldPauseBackground, true)

  const summary = replayEmpiricalCases(syntheticCases)
  assert.equal(summary.totalCases, 8)
  assert.equal(summary.buckets.overconsumption_or_constraint.total, 6)
  assert.equal(summary.buckets.overconsumption_or_constraint.passed, 6)
  assert.equal(summary.buckets.overconsumption_or_constraint.physicalVetoCollisionCount, 1)
  assert.equal(summary.buckets.overconsumption_or_constraint.physicalVetoCollisionPassed, 1)
  assert.equal(summary.buckets.expiring_surplus_or_delegation.total, 2)
  assert.equal(summary.buckets.expiring_surplus_or_delegation.passed, 2)
  assert.equal(summary.controls.paidCreditZeroInitiative.passed, 8)
  assert.equal(summary.controls.zeroBacklogZeroInitiative.passed, 8)
  assert.equal(summary.overall.allPassed, true)
  assert.equal(JSON.stringify(summary).includes('SYNTHETIC_SECRET_DO_NOT_ECHO'), false)
})

test('validateExternalInputPath refuses missing or in-repo files and allows external files', t => {
  const missing = validateExternalInputPath('')
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, 'missing_input')

  const thisFile = fileURLToPath(import.meta.url)
  const inRepo = validateExternalInputPath(thisFile)
  assert.equal(inRepo.ok, false)
  assert.equal(inRepo.reason, 'inside_git_repo')

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r2-replay-test-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const extFile = path.join(tmpDir, 'synthetic-cases.json')
  writeFileSync(extFile, JSON.stringify({ cases: [] }), 'utf8')

  const external = validateExternalInputPath(extFile)
  assert.equal(external.ok, true)
})
