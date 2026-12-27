import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AUTONOMY_POLICIES,
  ONTOLOGY_RESOURCE_SCHEMA,
  buildOntologyResourceNodes,
  buildSurplusSandboxLintPlan,
  buildResourceUtilizationBrief,
  classifyEmpiricalCaseSignals,
  createLocalQuotaWindowStore,
  evaluateResourceUtilization,
  extractBridgeQuotas,
  extractBridgeTelemetry,
  parseDarwinVmStat,
  projectResourceNodesIntoOntologyGraph,
  sampleDarwinActiveMemoryRatio,
} from './resource-utilization.mjs'
import { lintOntologyGraph } from './egdesk-ontology-lint.mjs'
import { buildOntologyVisualGraphModel, buildOntologyWorldLoopModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { validateVisualBrief } from '../overlay/resources/EGDeskBriefSchema.sys.mjs'
import { projectBriefToSpatialPlan } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs'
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

test('surplus sandbox distinguishes unknown usage from zero across raw quota formats', () => {
  const window = { perishable: true, windowStartMs: NOW_MS - 23 * HOUR_MS, resetsAtMs: NOW_MS + HOUR_MS }
  for (const [usage, expected] of [
    [{}, null], [{ usedRatio: null }, null], [{ usedRatio: '' }, null], [{ usedRatio: NaN }, null],
    [{ usedPct: -1 }, null], [{ remainingPct: 101 }, null], [{ remainingRatio: 1.2 }, null],
    [{ usedRatio: 0 }, 0], [{ usedPct: 0 }, 0], [{ remainingPct: 100 }, 0], [{ remainingRatio: 1 }, 0],
    [{ usedRatio: 0.99 }, 0.99], [{ usedPct: 99 }, 0.99], [{ remainingPct: 1 }, 0.99], [{ remainingRatio: 0.01 }, 0.99],
  ]) {
    const quotas = [{ ...window, ...usage }]
    const input = { telemetry: idleTelemetry(), backlog: { activeGoals: 1 }, nowMs: NOW_MS }
    for (const records of [quotas, extractBridgeQuotas({ extraQuotas: quotas }), extractBridgeQuotas({ localQuotas: quotas })]) {
      const evaluation = evaluateResourceUtilization({ ...input, quotas: records })
      assert.equal(evaluation.breakdown.quotas[0]?.usedRatio ?? null, expected)
      assert.equal(buildSurplusSandboxLintPlan({ evaluation }).eligible, expected === 0)
      const projection = buildOntologyResourceNodes({ ...input, quotas: records })
      assert.equal(projection.nodes[1]?.capacity.usedRatio ?? null, expected)
    }
  }
})

test('surplus sandbox preserves the paid-credit veto alongside an expiring free window', () => {
  const free = expiringWeeklyQuota({ usedRatio: 0 })
  const paid = expiringWeeklyQuota({ engineId: 'meter', isPaidCredit: true, usedRatio: 1.2 })
  for (const quotas of [
    [free, paid],
    extractBridgeQuotas({ extraQuotas: [free, paid] }),
    extractBridgeQuotas({ localQuotas: [free, paid] }),
    extractBridgeQuotas({ extraQuotas: [free], claudeEngine: { usage: { creditsRequired: true, windows: [{ usedPercent: 120 }] } } }),
  ]) {
    const evaluation = evaluateResourceUtilization({ telemetry: idleTelemetry(), quotas, backlog: richBacklog(), nowMs: NOW_MS })
    assert.ok(evaluation.expiryPressure > 0)
    assert.equal(evaluation.hasPaidCreditPressure, true)
    assert.equal(buildSurplusSandboxLintPlan({ evaluation }).eligible, false)
  }
})

test('surplus sandbox needs actionable work, not just quota, projects or ACL counts', () => {
  const plan = ({ telemetry = idleTelemetry(), backlog, wikiHealth, quotas = [expiringWeeklyQuota()], autonomy = 'suggest' } = {}) => {
    const policy = { autonomy }
    const evaluation = evaluateResourceUtilization({ telemetry, quotas, backlog, policy, nowMs: NOW_MS })
    return buildSurplusSandboxLintPlan({ evaluation, wikiHealth, policy })
  }
  const backlog = { activeGoals: 1 }
  const wikiHealth = { health: { superseded: { staleReferences: [{ id: 'synthetic' }] } } }
  for (const options of [
    {},
    { backlog: { activeProjects: 2 }, wikiHealth: { aclEpoch: 3, quarantinedCount: 1, revokedRuleCount: 4 } },
    { backlog, telemetry: null },
    { backlog, telemetry: idleTelemetry({ userForegroundActive: true }) },
    { backlog, telemetry: { cpuLoadRatio: 0.99, memUsedRatio: 0.25, diskUsedRatio: 0.2 } },
    { backlog, telemetry: { cpuLoadRatio: 0.10, memUsedRatio: 0.25, diskUsedRatio: 1 } },
    { backlog, autonomy: 'off' },
    { backlog, wikiHealth, quotas: [expiringWeeklyQuota({ isPaidCredit: true })] },
    { backlog, wikiHealth, quotas: [expiringWeeklyQuota(), expiringWeeklyQuota({ isPaidCredit: true, usedRatio: 0.9 })] },
  ]) {
    const blocked = plan(options)
    assert.equal(blocked.eligible, false)
    assert.equal(blocked.mode, 'quiet')
    assert.deepEqual(blocked.tasks, [])
    assert.ok(blocked.blockedReasons.length > 0)
  }
  for (const options of [{ backlog }, { wikiHealth }, { wikiHealth: { health: { expired: { count: 1 } } } }]) {
    const open = plan(options)
    assert.equal(open.eligible, true)
    assert.equal(open.mode, 'safe-sandbox-suggest')
    assert.equal(open.writeGuard, 'sandbox-only-no-prod-merge')
    assert.ok(open.tasks.some(task => task.id === 'agent-wiki-lint'))
    assert.ok(open.tasks.every(task => task.sandboxOnly))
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

test('no sentence claims that work was stopped or slowed, because nothing here stops or slows it', () => {
  const said = [
    { cpuPct: 97 }, { diskFreeGb: 2 }, { diskFreeGb: 6, cpuPct: 60 }, { cpuPct: 70 }, { onAcPower: false, batteryPct: 25 },
    { userForegroundActive: true }, { userForegroundActive: true, cpuPct: 97 },
  ].map(over => {
    const telemetry = idleTelemetry(over)
    const evaluation = evaluateResourceUtilization({ telemetry, nowMs: NOW_MS })
    return [evaluation.explanation, JSON.stringify(buildResourceUtilizationBrief({ evaluation, telemetry, nowMs: NOW_MS }))]
  }).flat()
  for (const quota of [{ usedRatio: 0.95, isPaidCredit: true }, { usedRatio: 0.98 }]) {
    said.push(evaluateResourceUtilization({ telemetry: idleTelemetry(), quotas: [{ engineId: 'a', label: 'A', ...quota }], nowMs: NOW_MS }).explanation)
    assert.match(said.at(-1), /남은 사용량이 줄어들고 있습니다\.$/)
  }
  for (const text of said) assert.doesNotMatch(text, /멈추|멈춥|멈춰|멈춤|낮추|낮춰|줄여 진행|아끼|꼭 필요한 범위|빠르게/)
  // An idle machine with someone at it is not a machine under load.
  const idle = evaluateResourceUtilization({ telemetry: idleTelemetry({ cpuPct: 0, memUsedRatio: 0.7, userForegroundActive: true }), nowMs: NOW_MS })
  assert.equal(idle.shouldPauseBackground, true)
  assert.doesNotMatch(idle.explanation, /부담/)
  assert.deepEqual(idle.suggestedBacklogActions, [])
})

test('buildOntologyResourceNodes reads remainingPercent only for display, never as policy evidence', () => {
  const project = (...quotas) => buildOntologyResourceNodes({ nowMs: NOW_MS, quotas })
  const graph = { nodes: [], edges: [] }
  const projection = project({ label: 'Codex 일간', remainingPercent: 60 }, { label: 'Claude 주간', remainingPercent: 42 })
  const resourceGraph = projectResourceNodesIntoOntologyGraph(graph, projection)
  const model = buildOntologyVisualGraphModel(graph, { resourceGraph, nowMs: NOW_MS })
  const labels = model.nodes.filter(n => n.kind === 'resource-quota').map(n => n.subLabel)
  assert.deepEqual(labels, ['남은 사용량 60%', '남은 사용량 42%'])
  for (const remainingPercent of [0, 1, 100]) {
    assert.equal(project({ remainingPercent }).nodes[1].capacity.remainingRatio, remainingPercent / 100)
  }
  for (const remainingPercent of [undefined, null, '', '60', NaN, -1, 101]) {
    assert.equal(project({ remainingPercent }).nodes.length, 1)
  }
  assert.equal(project({ usedRatio: 0.9, remainingPercent: 60 }).nodes[1].capacity.remainingRatio, 0.1)
  assert.equal(project({ usedRatio: '', remainingPercent: 60 }).nodes.length, 1)

  const q = { remainingPercent: 90, perishable: true, windowStartMs: NOW_MS - 23 * HOUR_MS, resetsAtMs: NOW_MS + HOUR_MS }
  assert.equal(project({ ...q, isPaidCredit: true }).nodes[1].resourceKind, 'non_perishable_paid')
  assert.deepEqual(extractBridgeQuotas({ extraQuotas: [q], localQuotas: [q] }), [])
  const evaluation = evaluateResourceUtilization({ telemetry: idleTelemetry(), quotas: [q], backlog: richBacklog(), nowMs: NOW_MS })
  assert.equal(evaluation.expiryPressure, 0)
  assert.equal(buildSurplusSandboxLintPlan({ evaluation }).eligible, false)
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

function assertNoOverlappingSpatialNodes(plan) {
  assert.ok(Array.isArray(plan.nodes) && plan.nodes.length >= 4, `expected >= 4 spatial nodes, got ${plan.nodes?.length}`)
  for (let i = 0; i < plan.nodes.length; i++) {
    for (let j = i + 1; j < plan.nodes.length; j++) {
      const a = plan.nodes[i]
      const b = plan.nodes[j]
      const overlapX = a.x < b.x + b.width && a.x + a.width > b.x
      const overlapY = a.y < b.y + b.height && a.y + a.height > b.y
      assert.equal(overlapX && overlapY, false, `spatial nodes overlapped: ${a.nodeId} vs ${b.nodeId}`)
    }
  }
}

function assertCleanBriefStrings(brief) {
  const serialized = JSON.stringify(brief)
  assert.equal(serialized.includes('[object Object]'), false, 'brief must never contain [object Object]')
  assert.equal(serialized.includes('\u2014'), false, 'brief must never contain em-dashes')
  assert.equal(serialized.includes('NaN'), false, 'brief must never contain NaN')
  for (const step of brief.steps || []) {
    assert.ok(typeof step.caption === 'string' && step.caption.trim().length > 0, `empty step caption on ${step.id}`)
  }
  const metricsBlock = brief.blocks.find(b => b.type === 'metrics')
  assert.ok(metricsBlock)
  assert.equal(metricsBlock.items.length, 4)
  for (const item of metricsBlock.items) {
    assert.ok(typeof item.caption === 'string' && item.caption.trim().length > 0, `empty metric caption on ${item.label}`)
  }
}

test('R4-01: buildResourceUtilizationBrief emits schema-valid spatial-canvas brief with hero, 4 KPIs, quota timeline, actionable checklist, and 0 spatial overlaps', () => {
  const telemetry = idleTelemetry({ cpuPct: 14, memUsedRatio: 0.42, diskFreeGb: 78 })
  const quotas = [
    expiringWeeklyQuota({ engineId: 'codex-weekly', label: 'Codex 주간 한도', usedRatio: 0.22, resetsAtMs: NOW_MS + 18 * HOUR_MS }),
    { engineId: 'paid-meter', label: '유료 API 크레딧', usedRatio: 0.35, perishable: false, isPaidCredit: true },
  ]
  const backlog = richBacklog()
  const evaluation = evaluateResourceUtilization({
    telemetry,
    quotas,
    backlog,
    policy: { autonomy: 'suggest', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  const projection = buildOntologyResourceNodes({ telemetry, quotas, nowMs: NOW_MS })
  const inputSnapshot = JSON.stringify({ evaluation, telemetry, quotas, backlog, nodes: projection.nodes })

  const brief = buildResourceUtilizationBrief({
    evaluation,
    telemetry,
    quotas,
    backlog,
    ontologyResourceNodes: projection.nodes,
    nowMs: NOW_MS,
  })

  // Pure: zero mutation of inputs
  assert.equal(JSON.stringify({ evaluation, telemetry, quotas, backlog, nodes: projection.nodes }), inputSnapshot)

  // Strict Visual Brief v2.5 schema validation
  const checked = validateVisualBrief(brief, { now: NOW_MS })
  assert.equal(checked.ok, true, `schema errors: ${JSON.stringify(checked.errors)}`)
  assert.deepEqual(checked.warnings, [])
  assert.equal(checked.brief.displayMode, 'spatial-canvas')
  assertCleanBriefStrings(checked.brief)

  const hero = checked.brief.blocks.find(b => b.type === 'hero')
  assert.ok(hero)
  assert.equal(hero.headline, '현재 자원 · 할당량 현황')
  assert.equal(hero.lead, evaluation.explanation)
  const heroJargonRe = /physicalLoad|expiryPressure|depletionRisk|backlogValue|headroom|initiative|concurrency|mode|CPU|RAM|worker|quota|API|DREAM|\u2014/i
  assert.equal(heroJargonRe.test(hero.headline), false)
  assert.equal(heroJargonRe.test(hero.lead), false)

  const metrics = checked.brief.blocks.find(b => b.type === 'metrics')
  assert.equal(metrics.items.length, 4)
  assert.equal(metrics.items[0].label, '로컬 여유도')
  assert.match(metrics.items[0].value, /^\d+%$/)
  assert.equal(metrics.items[1].label, '기기 상태 요약')
  assert.match(metrics.items[1].value, /CPU \d+% · RAM \d+%/)
  assert.match(metrics.items[1].caption, /디스크 여유 78GB/)
  assert.equal(metrics.items[2].label, '곧 초기화되는 남은 사용량')
  assert.equal(metrics.items[2].value, '78%')
  assert.equal(metrics.items[3].label, '밀린 정리 항목')
  assert.equal(metrics.items[3].value, '9건')

  const timeline = checked.brief.blocks.find(b => b.type === 'timeline')
  assert.ok(timeline && timeline.items.length === 2)
  assert.ok(timeline.items.some(i => i.badge === '주기 초기화'))
  assert.ok(timeline.items.some(i => i.time === '만료 없음'))
  assert.doesNotMatch(JSON.stringify(checked.brief), /보호/, 'nothing holds paid credit back, so the brief does not say so')

  const checklist = checked.brief.blocks.find(b => b.type === 'checklist')
  const callout = checked.brief.blocks.find(b => b.type === 'callout')
  assert.ok(checklist, 'expected actionable checklist when suggestedBacklogActions.length > 0')
  assert.equal(callout, undefined, 'must not emit calm callout when checklist is active')
  assert.equal(checklist.items.length, evaluation.suggestedBacklogActions.length)
  assert.ok(checklist.items.every(i => i.status === 'todo'))

  // Actionable 1-click links block included when backlog >= 1 real item
  const actionsBlock = checked.brief.blocks.find(b => b.type === 'actions')
  assert.ok(actionsBlock, 'expected resource-actions block when backlog has >= 1 real item')
  assert.equal(actionsBlock.id, 'resource-actions')
  assert.equal(actionsBlock.title, '바로 이어서 하기')
  assert.equal(actionsBlock.items.length, 2)
  assert.equal(actionsBlock.items[0].label, '기억 지도 열기')
  assert.equal(actionsBlock.items[0].type, 'spotlight-card')
  assert.equal(actionsBlock.items[0].target.cardType, 'ontology')
  assert.equal(actionsBlock.items[0].target.titleMatch, '기억 지도')
  assert.equal(actionsBlock.items[1].label, '미정리 기억 요약 요청')
  assert.equal(actionsBlock.items[1].type, 'ask-chat')
  assert.equal(actionsBlock.items[1].prompt, '기억 지도에서 정리가 필요한 항목과 충돌을 먼저 요약해줘.')

  // Spatial canvas projection: zero overlaps and crisp card-ref arrow to live Ontology Map card
  const liveOntologyCard = {
    id: 'card-ontology-live',
    type: 'ontology',
    title: '기억 지도',
    geometry: { x: 1480, y: 120, width: 520, height: 380 },
  }
  const plan = projectBriefToSpatialPlan(checked.brief, {
    originX: 100,
    originY: 100,
    openCanvasCards: [liveOntologyCard],
  })
  assertNoOverlappingSpatialNodes(plan)
  assert.equal(plan.nodes.length, 5)
  assert.ok(plan.frame && plan.frame.width > 0 && plan.frame.height > 0)
  const actionsNode = plan.nodes.find(n => n.blockId === 'resource-actions')
  assert.ok(actionsNode, 'expected spatial node for resource-actions block')
  const cardRefEdges = plan.edges.filter(e => e.kind === 'card-ref')
  assert.equal(cardRefEdges.length, 1, 'expected 1 live card-ref arrow to open 기억 지도 card')
  assert.equal(cardRefEdges[0].fromNodeId, actionsNode.nodeId)
  assert.equal(cardRefEdges[0].targetCardId, 'card-ontology-live')
  assert.equal(cardRefEdges[0].style, 'dashed')
  assert.ok(typeof cardRefEdges[0].d === 'string' && cardRefEdges[0].d.startsWith('M'))
})

test('R4-02: buildResourceUtilizationBrief emits calm callout (no checklist) under paid-credit protection, zero backlog, or high local load veto', () => {
  // Case A: Non-perishable paid credit only
  const paidQuotas = [{ engineId: 'paid-only', label: '유료 API 크레딧', usedRatio: 0.4, perishable: false, isPaidCredit: true }]
  const paidTelemetry = idleTelemetry({ cpuPct: 12, memUsedRatio: 0.36, diskFreeGb: 90 })
  const paidEval = evaluateResourceUtilization({
    telemetry: paidTelemetry,
    quotas: paidQuotas,
    backlog: richBacklog(),
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  const paidProj = buildOntologyResourceNodes({ telemetry: paidTelemetry, quotas: paidQuotas, nowMs: NOW_MS })
  const paidBrief = buildResourceUtilizationBrief({
    evaluation: paidEval,
    telemetry: paidTelemetry,
    quotas: paidQuotas,
    backlog: richBacklog(),
    ontologyResourceNodes: paidProj.nodes,
    nowMs: NOW_MS,
  })
  const paidChecked = validateVisualBrief(paidBrief, { now: NOW_MS })
  assert.equal(paidChecked.ok, true, `schema errors: ${JSON.stringify(paidChecked.errors)}`)
  assert.deepEqual(paidChecked.warnings, [])
  assertCleanBriefStrings(paidChecked.brief)
  assert.equal(paidChecked.brief.blocks.find(b => b.type === 'checklist'), undefined)
  const paidCallout = paidChecked.brief.blocks.find(b => b.type === 'callout')
  assert.ok(paidCallout && paidCallout.body.includes('필요하지 않습니다'))
  const paidMetrics = paidChecked.brief.blocks.find(b => b.type === 'metrics')
  assert.equal(paidMetrics.items[2].label, '할당량 잔여율')
  assert.match(paidMetrics.items[2].value, /^\d+%$/)
  const paidTimeline = paidChecked.brief.blocks.find(b => b.type === 'timeline')
  assert.equal(paidTimeline.items[0].time, '만료 없음')
  assert.doesNotMatch(JSON.stringify(paidChecked.brief), /보호/)
  assertNoOverlappingSpatialNodes(projectBriefToSpatialPlan(paidChecked.brief))

  // Case B: High CPU load veto -> calm warning callout, zero checklist
  const hotTelemetry = idleTelemetry({ cpuPct: 94, memUsedRatio: 0.9, diskFreeGb: 50 })
  const hotEval = evaluateResourceUtilization({
    telemetry: hotTelemetry,
    quotas: [expiringWeeklyQuota()],
    backlog: richBacklog(),
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs: NOW_MS,
  })
  const hotBrief = buildResourceUtilizationBrief({
    evaluation: hotEval,
    telemetry: hotTelemetry,
    quotas: [expiringWeeklyQuota()],
    backlog: richBacklog(),
    nowMs: NOW_MS,
  })
  const hotChecked = validateVisualBrief(hotBrief, { now: NOW_MS })
  assert.equal(hotChecked.ok, true)
  assertCleanBriefStrings(hotChecked.brief)
  assert.equal(hotChecked.brief.blocks.find(b => b.type === 'checklist'), undefined)
  const hotCallout = hotChecked.brief.blocks.find(b => b.type === 'callout')
  assert.ok(hotCallout && hotCallout.tone === 'warning')
  assertNoOverlappingSpatialNodes(projectBriefToSpatialPlan(hotChecked.brief))

  // Case C: Empty minimal invocation (0 backlog -> omits actions block cleanly, keeping calm 4-card brief)
  const minBrief = buildResourceUtilizationBrief({ nowMs: NOW_MS })
  const minChecked = validateVisualBrief(minBrief, { now: NOW_MS })
  assert.equal(minChecked.ok, true)
  assert.deepEqual(minChecked.warnings, [])
  assertCleanBriefStrings(minChecked.brief)
  assert.equal(minChecked.brief.blocks.length, 4)
  assert.equal(minChecked.brief.blocks.find(b => b.type === 'actions'), undefined, 'zero backlog must omit actions block (No Busywork)')
  assert.equal(minChecked.brief.blocks.find(b => b.type === 'timeline').items.length, 1)
  assert.ok(minChecked.brief.blocks.find(b => b.type === 'callout'))
  const minPlan = projectBriefToSpatialPlan(minChecked.brief)
  assertNoOverlappingSpatialNodes(minPlan)
  assert.equal(minPlan.nodes.length, 4)

  // Case D: Zero actionable backlog even with activeProjects > 0 still omits actions block cleanly
  const zeroActionableBrief = buildResourceUtilizationBrief({
    telemetry: idleTelemetry(),
    quotas: [expiringWeeklyQuota()],
    backlog: {
      activeGoals: 0,
      openQuestions: 0,
      unresolvedConflicts: 0,
      nearDuplicateTopics: 0,
      pendingDreamTurns: 0,
      activeProjects: 3,
    },
    nowMs: NOW_MS,
  })
  const zeroActionableChecked = validateVisualBrief(zeroActionableBrief, { now: NOW_MS })
  assert.equal(zeroActionableChecked.ok, true)
  assert.deepEqual(zeroActionableChecked.warnings, [])
  assertCleanBriefStrings(zeroActionableChecked.brief)
  assert.equal(zeroActionableChecked.brief.blocks.length, 4)
  assert.equal(zeroActionableChecked.brief.blocks.find(b => b.type === 'actions'), undefined)
  assertNoOverlappingSpatialNodes(projectBriefToSpatialPlan(zeroActionableChecked.brief))

  // Case E: Single unresolved backlog item (e.g. pendingDreamTurns: 1) includes resource-actions block cleanly
  const singleBacklogBrief = buildResourceUtilizationBrief({
    telemetry: idleTelemetry(),
    quotas: [],
    backlog: {
      activeGoals: 0,
      openQuestions: 0,
      unresolvedConflicts: 0,
      nearDuplicateTopics: 0,
      pendingDreamTurns: 1,
      activeProjects: 0,
    },
    nowMs: NOW_MS,
  })
  const singleBacklogChecked = validateVisualBrief(singleBacklogBrief, { now: NOW_MS })
  assert.equal(singleBacklogChecked.ok, true)
  assert.deepEqual(singleBacklogChecked.warnings, [])
  assertCleanBriefStrings(singleBacklogChecked.brief)
  const singleActions = singleBacklogChecked.brief.blocks.find(b => b.id === 'resource-actions' && b.type === 'actions')
  assert.ok(singleActions && singleActions.items.length === 2)
  assertNoOverlappingSpatialNodes(projectBriefToSpatialPlan(singleBacklogChecked.brief))
})

test('projectResourceNodesIntoOntologyGraph is pure, deduplicated, jargon-free, PII-free, lint-clean, and renders future reset timeline in buildOntologyWorldLoopModel', () => {
  const resetsAtMs = NOW_MS + 18 * HOUR_MS
  const resetsAtIso = new Date(resetsAtMs).toISOString()
  const windowStartMs = NOW_MS - 6 * DAY_MS

  const rawGraph = {
    schemaVersion: 3,
    sourceRoot: 'ontology',
    sourceHash: 'proj-test-hash',
    nodeCount: 2,
    edgeCount: 1,
    nodes: [
      {
        id: 'topic:work-plan',
        label: '프로젝트 계획',
        type: 'world_subject',
        layer: 'virtual',
        summary: '진행 중인 작업',
        body: '진행 중인 작업',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'fact:work-plan:status',
        label: '프로젝트 현재 상태',
        type: 'fact',
        subjectId: 'topic:work-plan',
        about: 'topic:work-plan',
        timeSlice: 'present',
        attribute: '진행 단계',
        value: '설계 검토 중',
        summary: '설계 검토 중',
        body: '설계 검토 중',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
    ],
    edges: [
      {
        id: 'edge:work-plan:status',
        source: 'fact:work-plan:status',
        relation: 'about',
        target: 'topic:work-plan',
        kind: 'about',
        declaredBy: null,
      },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  }

  const built = buildOntologyResourceNodes({
    telemetry: idleTelemetry({ cpuPct: 18, memUsedRatio: 0.44, diskFreeGb: 72 }),
    quotas: [
      {
        engineId: 'codex-weekly',
        label: 'Codex 주간 한도',
        usedRatio: 0.22,
        windowStartMs,
        resetsAtMs,
        perishable: true,
        isPaidCredit: false,
      },
      {
        engineId: 'paid-meter',
        label: '유료 API 크레딧',
        usedRatio: 0.35,
        perishable: false,
        isPaidCredit: true,
      },
    ],
    nowMs: NOW_MS,
  })

  // Inject poisoned PII fields onto a copy to confirm strict allowlist projection drops them
  const resourceNodes = built.nodes.map(n => ({
    ...n,
    accountEmail: 'synthetic-owner@example.test',
    secretToken: 'should-never-appear-in-graph',
  }))

  const rawGraphBefore = JSON.stringify(rawGraph)
  const resourceNodesBefore = JSON.stringify(resourceNodes)

  const projected = projectResourceNodesIntoOntologyGraph(rawGraph, resourceNodes)

  // 1. Strictly pure & non-mutating
  assert.equal(JSON.stringify(rawGraph), rawGraphBefore)
  assert.equal(JSON.stringify(resourceNodes), resourceNodesBefore)
  assert.notEqual(projected, rawGraph)
  assert.notEqual(projected.nodes, rawGraph.nodes)
  assert.notEqual(projected.edges, rawGraph.edges)
  assert.equal(rawGraph.nodes.length, 2)
  assert.equal(rawGraph.edges.length, 1)

  // 2. Concept + fact nodes projected cleanly with expected ontology metadata
  const machineNode = projected.nodes.find(n => n.id === 'resource:local-machine')
  const machineFact = projected.nodes.find(n => n.id === 'fact:resource:local-machine:state')
  const codexNode = projected.nodes.find(n => n.id === 'resource:quota:codex-weekly')
  const codexCapFact = projected.nodes.find(n => n.id === 'fact:resource:quota:codex-weekly:capacity')
  const codexResetFact = projected.nodes.find(n => n.id === 'fact:resource:quota:codex-weekly:reset')
  const paidNode = projected.nodes.find(n => n.id === 'resource:quota:paid-meter')
  const paidCapFact = projected.nodes.find(n => n.id === 'fact:resource:quota:paid-meter:capacity')

  assert.ok(machineNode && machineFact && codexNode && codexCapFact && codexResetFact && paidNode && paidCapFact)
  assert.equal(machineNode.type, 'resource')
  assert.equal(machineNode.timeSlice, 'present')
  assert.equal(machineNode.layer, 'physical')
  assert.equal(machineNode.ephemeralResourceProjection, true)

  assert.equal(machineFact.type, 'fact')
  assert.equal(machineFact.subjectId, 'resource:local-machine')
  assert.equal(machineFact.timeSlice, 'present')
  assert.equal(machineFact.ephemeralResourceProjection, true)

  assert.equal(codexNode.type, 'resource')
  assert.equal(codexNode.timeSlice, 'present')
  assert.equal(codexNode.perishable, true)
  assert.equal(codexNode.ephemeralResourceProjection, true)

  assert.equal(codexCapFact.type, 'fact')
  assert.equal(codexCapFact.subjectId, 'resource:quota:codex-weekly')
  assert.equal(codexCapFact.timeSlice, 'present')
  assert.equal(codexCapFact.ephemeralResourceProjection, true)

  assert.equal(codexResetFact.type, 'fact')
  assert.equal(codexResetFact.subjectId, 'resource:quota:codex-weekly')
  assert.equal(codexResetFact.timeSlice, 'future')
  assert.equal(codexResetFact.at, resetsAtIso)
  assert.equal(codexResetFact.perishable, true)
  assert.equal(codexResetFact.ephemeralResourceProjection, true)

  assert.equal(paidNode.type, 'resource')
  assert.equal(paidNode.isPaidCredit, true)
  assert.equal(paidNode.perishable, false)
  assert.equal(projected.nodes.find(n => n.id === 'fact:resource:quota:paid-meter:reset'), undefined)

  // 3. Zero PII, zero dev jargon, zero em-dashes in user-facing projected text
  const projectedJson = JSON.stringify(projected)
  assert.equal(projectedJson.includes('synthetic-owner@example.test'), false)
  assert.equal(projectedJson.includes('should-never-appear-in-graph'), false)
  assert.equal(projectedJson.includes('\u2014'), false)

  const jargonRe = /\b(?:physicalLoad|expiryPressure|depletionRisk|backlogValue|headroom|initiative|concurrency|CPU|RAM|worker|quota|API|DREAM)\b|\u2014/i
  for (const node of projected.nodes.filter(n => n.ephemeralResourceProjection === true)) {
    for (const field of ['label', 'attribute', 'value', 'summary', 'body', 'displayFact']) {
      if (typeof node[field] === 'string') {
        assert.equal(jargonRe.test(node[field]), false, `jargon leaked in ${node.id}.${field}: ${node[field]}`)
      }
    }
  }

  // 4. Clean deduplication across repeated calls & duplicate input entries
  const projectedTwice = projectResourceNodesIntoOntologyGraph(projected, [...resourceNodes, ...resourceNodes])
  assert.equal(projectedTwice.nodes.length, projected.nodes.length)
  assert.equal(projectedTwice.edges.length, projected.edges.length)
  assert.equal(new Set(projectedTwice.nodes.map(n => n.id)).size, projectedTwice.nodes.length)
  assert.equal(new Set(projectedTwice.edges.map(e => e.id)).size, projectedTwice.edges.length)

  // Also works when given the full buildOntologyResourceNodes() projection object
  const projectedFromObj = projectResourceNodesIntoOntologyGraph(rawGraph, built)
  assert.equal(projectedFromObj.nodes.length, projected.nodes.length)

  // 5. Zero new lint findings on projected graph
  const baseLint = lintOntologyGraph(rawGraph)
  const projLint = lintOntologyGraph(projected)
  assert.equal(projLint.findings.length, baseLint.findings.length, `unexpected lint findings: ${JSON.stringify(projLint.findings)}`)

  // 6. Feeds cleanly into buildOntologyWorldLoopModel and exposes present + future reset timeline
  const quotaLoopModel = buildOntologyWorldLoopModel(projected, {
    subjectId: 'resource:quota:codex-weekly',
    nowMs: NOW_MS,
  })
  assert.ok(quotaLoopModel.topics.some(t => t.id === 'resource:local-machine'))
  assert.ok(quotaLoopModel.topics.some(t => t.id === 'resource:quota:codex-weekly'))
  assert.ok(quotaLoopModel.topics.some(t => t.id === 'topic:work-plan'))
  assert.equal(quotaLoopModel.focusedTopic?.id, 'resource:quota:codex-weekly')
  assert.ok(quotaLoopModel.focusedTopic?.availableSlices.includes('present'))
  assert.ok(quotaLoopModel.focusedTopic?.availableSlices.includes('future'))

  const presentSlice = quotaLoopModel.focusedTopic.slices.find(s => s.slice === 'present')
  const futureSlice = quotaLoopModel.focusedTopic.slices.find(s => s.slice === 'future')
  assert.ok(presentSlice && presentSlice.entries.some(e => e.factId === 'fact:resource:quota:codex-weekly:capacity'))
  assert.ok(futureSlice && futureSlice.entries.some(e => e.factId === 'fact:resource:quota:codex-weekly:reset'))
  const futureEntry = futureSlice.entries.find(e => e.factId === 'fact:resource:quota:codex-weekly:reset')
  assert.match(futureEntry.title, /초기화 예정/)
  assert.match(futureEntry.asOfLine, /2026\.12\.11 00:00/)

  const machineLoopModel = buildOntologyWorldLoopModel(projected, {
    subjectId: 'resource:local-machine',
    nowMs: NOW_MS,
  })
  assert.equal(machineLoopModel.focusedTopic?.id, 'resource:local-machine')
  const machinePresent = machineLoopModel.focusedTopic.slices.find(s => s.slice === 'present')
  assert.ok(machinePresent && machinePresent.entries.some(e => e.factId === 'fact:resource:local-machine:state'))
})

test('Phase R5: parseDarwinVmStat excludes inactive/purgeable file cache and sampleDarwinActiveMemoryRatio caches cleanly', () => {
  const totalBytes = 16 * 1024 * 1024 * 1024 // 16 GiB = 1,048,576 pages of 16384 bytes
  const sampleVmStat = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                                     12000.',
    'Pages active:                                  220000.',
    'Pages inactive:                                420000.',
    'Pages speculative:                              15000.',
    'Pages throttled:                                    0.',
    'Pages wired down:                              140000.',
    'Pages purgeable:                                20000.',
    'Pages occupied by compressor:                  160000.',
  ].join('\n')

  // os.freemem() on this host would falsely report (1048576 - 12000) / 1048576 = 0.9886!
  // parseDarwinVmStat computes (220000 - 20000) + 140000 + 160000 = 500,000 pages = 0.4768.
  const parsed = parseDarwinVmStat(sampleVmStat, totalBytes)
  assert.ok(parsed)
  assert.equal(parsed.basis, 'macos-vm-stat-active')
  assert.equal(parsed.pageSize, 16384)
  assert.equal(parsed.usedBytes, 500000 * 16384)
  assert.equal(parsed.memUsedRatio, 0.4768)
  assert.equal(parsed.pages.inactive, 420000)
  assert.equal(parsed.pages.purgeable, 20000)

  // Evaluating telemetry with this active memory ratio keeps healthy MacBook unpegged
  const evalHealthy = evaluateResourceUtilization({
    telemetry: extractBridgeTelemetry({
      sample: {
        cpu: { status: 'ok', percent: 15 },
        memory: { status: 'ok', usedBytes: Math.round(totalBytes * 0.9886), totalBytes },
        disk: { status: 'ok', usedBytes: 80e9, totalBytes: 200e9 },
      },
      darwinMemory: parsed,
    }),
    nowMs: NOW_MS,
  })
  assert.ok(evalHealthy.physicalLoad < 0.25, `expected low physicalLoad with vm_stat active memory, got ${evalHealthy.physicalLoad}`)
  assert.equal(evalHealthy.shouldPauseBackground, false)

  // Edge cases: malformed, missing required counters, invalid totalBytes, purgeable > active
  assert.equal(parseDarwinVmStat('', totalBytes), null)
  assert.equal(parseDarwinVmStat(null, totalBytes), null)
  assert.equal(parseDarwinVmStat(sampleVmStat, 0), null)
  assert.equal(parseDarwinVmStat('Pages active: 100.\nPages wired down: 50.', totalBytes), null)
  assert.equal(parseDarwinVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.', totalBytes), null)

  const hugePurgeable = parseDarwinVmStat(
    [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages active: 50000.',
      'Pages wired down: 100000.',
      'Pages purgeable: 80000.',
      'Pages occupied by compressor: 50000.',
    ].join('\n'),
    totalBytes
  )
  // activeNonPurgeable clamped at 0 -> wired(100000) + compressor(50000) = 150000 pages
  assert.equal(hugePurgeable.usedBytes, 150000 * 16384)

  // Cached sync-safe reader behavior
  let calls = 0
  let clock = 10000
  const mockExec = () => {
    calls += 1
    return sampleVmStat
  }
  const r1 = sampleDarwinActiveMemoryRatio({
    execFileSyncImpl: mockExec,
    totalBytes,
    cacheMs: 5000,
    platform: 'darwin',
    now: () => clock,
  })
  assert.equal(r1.memUsedRatio, 0.4768)
  assert.equal(r1.cached, false)
  assert.equal(calls, 1)

  clock += 2000
  const r2 = sampleDarwinActiveMemoryRatio({
    execFileSyncImpl: mockExec,
    totalBytes,
    cacheMs: 5000,
    platform: 'darwin',
    now: () => clock,
  })
  assert.equal(r2.memUsedRatio, 0.4768)
  assert.equal(r2.cached, true)
  assert.equal(calls, 1)

  clock += 3500
  const r3 = sampleDarwinActiveMemoryRatio({
    execFileSyncImpl: mockExec,
    totalBytes,
    cacheMs: 5000,
    platform: 'darwin',
    now: () => clock,
  })
  assert.equal(r3.cached, false)
  assert.equal(calls, 2)

  // Non-darwin and failing exec fall back to null cleanly
  assert.equal(sampleDarwinActiveMemoryRatio({ execFileSyncImpl: mockExec, totalBytes, platform: 'linux' }), null)
  assert.equal(calls, 2)
  assert.equal(
    sampleDarwinActiveMemoryRatio({
      execFileSyncImpl: () => { throw new Error('EGUARD') },
      totalBytes,
      platform: 'darwin',
    }),
    null
  )

  // Live macOS smoke check (skips gracefully if EGUARD blocks subprocesses or non-darwin)
  if (process.platform === 'darwin') {
    const live = sampleDarwinActiveMemoryRatio({ cacheMs: 0 })
    if (live) {
      assert.equal(live.basis, 'macos-vm-stat-active')
      assert.ok(live.memUsedRatio > 0 && live.memUsedRatio < 0.96, `expected realistic live macOS memUsedRatio, got ${live.memUsedRatio}`)
      assert.ok(live.pageSize >= 4096)
    }
  }
})

test('Phase R5: createLocalQuotaWindowStore writes 0600 JSON atomically, validates strictly, and merges with live rateLimits', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r5-quotas-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const store = createLocalQuotaWindowStore({ dataDir: tmpDir, now: () => NOW_MS })
  assert.equal(store.filePath, path.join(tmpDir, 'resource-quotas.json'))
  assert.deepEqual(store.list(), [])

  const resetIso = new Date(NOW_MS + 14 * HOUR_MS).toISOString()
  const res = store.upsert({
    quotas: [
      {
        provider: 'claude',
        window: 'weekly',
        label: 'Claude Pro 주간 한도',
        remainingPct: 78,
        resetAt: resetIso,
        isExpiring: true,
      },
      {
        provider: 'antigravity',
        window: 'daily',
        remainingPct: 65,
        resetAt: NOW_MS + 6 * HOUR_MS,
        isExpiring: true,
      },
      {
        provider: 'openai',
        window: 'monthly',
        label: 'Paid API Credits',
        remainingPct: 90,
        resetAt: resetIso,
        isExpiring: true,
        isPaidCredit: true,
      },
    ],
  })
  assert.equal(res.ok, true)
  assert.equal(res.quotas.length, 3)

  // Verify 0600 file permissions and reload persistence
  const mode = statSync(store.filePath).mode & 0o777
  assert.equal(mode, 0o600, `expected 0600 permissions, got ${mode.toString(8)}`)
  const reloaded = createLocalQuotaWindowStore({ dataDir: tmpDir, now: () => NOW_MS }).list()
  assert.equal(reloaded.length, 3)
  const claudeEntry = reloaded.find(q => q.id === 'claude-weekly')
  assert.ok(claudeEntry)
  assert.equal(claudeEntry.remainingPct, 78)
  assert.equal(claudeEntry.usedRatio, 0.22)
  assert.equal(claudeEntry.perishable, true)
  // Zero Paid-Credit Harvest: paid credit forced non-perishable even when isExpiring:true was sent
  const paidEntry = reloaded.find(q => q.id === 'openai-monthly')
  assert.equal(paidEntry.isPaidCredit, true)
  assert.equal(paidEntry.perishable, false)
  assert.equal(paidEntry.isExpiring, false)

  // Strict schema & zero-secrets validation
  const fakeSecret = 'sk-' + '1234567890abcdef12345678'
  assert.throws(() => store.upsert({ provider: 'claude', remainingPct: 50, apiKey: fakeSecret }), /Sensitive field/)
  assert.throws(() => store.upsert({ provider: 'claude', label: fakeSecret, remainingPct: 50 }), /secrets/)
  assert.throws(() => store.upsert({ provider: 'claude', label: 'owner@example.test', remainingPct: 50 }), /email/)
  assert.throws(() => store.upsert({ provider: 'claude', remainingPct: 120 }), /between 0 and 100/)
  assert.throws(() => store.upsert({ provider: 'claude', remainingPct: 50, extraField: 1 }), /Unknown field/)

  // Deduplication and precedence in extractBridgeQuotas
  store.upsert({
    provider: 'codex',
    window: 'weekly',
    label: 'User Codex 주간 한도',
    remainingPct: 85,
    resetAt: NOW_MS + 12 * HOUR_MS,
    isExpiring: true,
  })
  const freshMerged = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      authMode: 'chatgpt',
      rateLimits: {
        secondary: { usedPercent: 40, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 18 * HOUR_MS },
        observedAt: NOW_MS - 60_000,
      },
    },
    localQuotas: store.list(),
    nowMs: NOW_MS,
  })
  const codexFresh = freshMerged.filter(q => q.provider === 'codex' && q.window === 'weekly')
  assert.equal(codexFresh.length, 1, 'provider+window must deduplicate')
  assert.equal(codexFresh[0].source, 'live')
  assert.equal(codexFresh[0].usedRatio, 0.4)
  assert.ok(freshMerged.some(q => q.engineId === 'claude-weekly' && q.source === 'local-user'))
  assert.ok(freshMerged.some(q => q.engineId === 'antigravity-daily' && q.source === 'local-user'))

  // When live rateLimits is stale, local user window takes precedence
  const staleMerged = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      authMode: 'chatgpt',
      rateLimits: {
        secondary: { usedPercent: 40, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 18 * HOUR_MS },
        observedAt: NOW_MS - 2 * HOUR_MS,
      },
    },
    localQuotas: store.list(),
    nowMs: NOW_MS,
  })
  const codexStale = staleMerged.filter(q => q.provider === 'codex' && q.window === 'weekly')
  assert.equal(codexStale.length, 1)
  assert.equal(codexStale[0].source, 'local-user')
  assert.equal(codexStale[0].usedRatio, 0.15)

  // Delete and corrupt-file recovery
  const removed = store.remove('antigravity-daily')
  assert.equal(removed.deleted, true)
  assert.equal(store.remove('antigravity-daily').deleted, false)

  writeFileSync(store.filePath, '{corrupt json', 'utf8')
  assert.deepEqual(store.list(), [])
})
