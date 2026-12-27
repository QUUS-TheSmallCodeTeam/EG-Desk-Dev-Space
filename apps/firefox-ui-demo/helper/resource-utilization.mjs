// Phase R2/R3/R4/R5: Data-calibrated continuous self-regulating resource-utilization engine,
// macOS vm_stat active memory sampler, local 0600 quota window store, and loopback HTTP
// bridge adapter. No rigid fixed mode enum: computes continuous 0.0..1.0 signals and
// smoothly self-regulates execution parameters.

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { extractErrorText } from './egdesk-error-text.mjs'
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { findNearDuplicateSubjects } from './egdesk-ontology-lint.mjs'
import { OntologyStore } from './egdesk-ontology-store.mjs'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const MAX_EPOCH_MS = 8.64e15
const DEFAULT_REPLAY_NOW_MS = Date.UTC(2026, 11, 10, 2, 0, 0)

function isValidEpochMs(value) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_EPOCH_MS
}

function toSafeIsoString(ms) {
  return isValidEpochMs(ms) ? new Date(Math.round(ms)).toISOString() : null
}

export const ONTOLOGY_RESOURCE_SCHEMA = 'egdesk.ontology-resource-projection/1'
export const AUTONOMY_POLICIES = Object.freeze(['off', 'suggest', 'auto-draft'])

export const OVERCONSUMPTION_SIGNAL_KEYS = Object.freeze([
  'cpu',
  'ram_memory',
  'disk_capacity',
  'battery_lid',
  'crash',
  'worker_parallel',
  'background_foreground',
  'slow_heavy',
  'cost_credit_token',
])

export const EXPIRING_SURPLUS_SIGNAL_KEYS = Object.freeze([
  'weekly_usage',
  'quota',
  'reset_expire',
  'remaining',
  'going_to_sleep',
  'until_hour',
  'overnight',
  'leave_running',
  'keep_going',
  'spend_more',
])

const OVER_SIGNAL_SET = new Set(OVERCONSUMPTION_SIGNAL_KEYS)
const SURPLUS_SIGNAL_SET = new Set(EXPIRING_SURPLUS_SIGNAL_KEYS)

function clamp01(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function round4(value) {
  return Math.round(clamp01(value) * 10000) / 10000
}

function smoothstep(edge0, edge1, x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 0
  if (edge0 === edge1) return x >= edge1 ? 1 : 0
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function smoothUnion(values) {
  let complement = 1
  for (const v of values) {
    complement *= 1 - clamp01(v)
  }
  return clamp01(1 - complement)
}

function nonNegNumber(value, fallback = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return value < 0 ? 0 : value
}

function sanitizeEngineId(value, index) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const slug = raw.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || `engine-${index + 1}`
}

const VALID_MEM_BASES = new Set(['macos-vm-stat-active', 'os-freemem'])

function validReading(value, max) {
  return Number.isFinite(value) && value >= 0 && value <= max
}

// Display defaults are not evidence of an idle host. Preserve this distinction
// across the bridge adapter and normalization without changing the telemetry wire shape.
function hasHostReadings(src) {
  const hasCpu = validReading(src.cpuPct, 100) || (src.cpuPct == null && validReading(src.cpuLoadRatio, 1))
  const hasDisk = (Number.isFinite(src.diskFreeGb) && src.diskFreeGb >= 0) || (src.diskFreeGb == null && validReading(src.diskUsedRatio, 1))
  return src.telemetryAvailable !== false && validReading(src.memUsedRatio, 1) && hasCpu && hasDisk
}

function normalizeTelemetry(telemetry) {
  const src = telemetry && typeof telemetry === 'object' ? telemetry : {}
  // Ratio-only callers can still report a saturated CPU or a full volume.
  // A non-full ratio alone cannot be converted to GiB without the volume size.
  const cpuPct = Math.min(100, nonNegNumber(src.cpuPct, 100 * clamp01(src.cpuLoadRatio)))
  const memUsedRatio = clamp01(src.memUsedRatio ?? 0)
  const diskFreeGb = nonNegNumber(src.diskFreeGb, src.diskUsedRatio === 1 ? 0 : 100)
  const batteryPct = Math.min(100, nonNegNumber(src.batteryPct, 100))
  const onAcPower = src.onAcPower === false ? false : true
  const userForegroundActive = src.userForegroundActive === true
  const activeWorkers = Math.floor(nonNegNumber(src.activeWorkers, 0))
  const memBasis = typeof src.memBasis === 'string' && VALID_MEM_BASES.has(src.memBasis) ? src.memBasis : null
  const normalized = {
    cpuPct,
    memUsedRatio,
    diskFreeGb,
    batteryPct,
    onAcPower,
    userForegroundActive,
    activeWorkers,
    ...(memBasis ? { memBasis } : {}),
  }
  if (!hasHostReadings(src)) Object.defineProperty(normalized, 'telemetryAvailable', { value: false })
  return normalized
}

function normalizePolicy(policy) {
  const src = policy && typeof policy === 'object' ? policy : {}
  const autonomy = AUTONOMY_POLICIES.includes(src.autonomy) ? src.autonomy : 'suggest'
  const rawMax = typeof src.maxWorkers === 'number' && Number.isFinite(src.maxWorkers) ? Math.floor(src.maxWorkers) : 4
  const maxWorkers = Math.max(1, rawMax)
  return { autonomy, maxWorkers }
}

function normalizeBacklog(backlog) {
  const src = backlog && typeof backlog === 'object' ? backlog : {}
  return {
    activeGoals: Math.floor(nonNegNumber(src.activeGoals, 0)),
    openQuestions: Math.floor(nonNegNumber(src.openQuestions, 0)),
    unresolvedConflicts: Math.floor(nonNegNumber(src.unresolvedConflicts, 0)),
    nearDuplicateTopics: Math.floor(nonNegNumber(src.nearDuplicateTopics, 0)),
    pendingDreamTurns: Math.floor(nonNegNumber(src.pendingDreamTurns, 0)),
    activeProjects: Math.floor(nonNegNumber(src.activeProjects, 0)),
  }
}

function computeDiskLoad(diskFreeGb) {
  if (diskFreeGb <= 3) return 1
  if (diskFreeGb < 10) return 0.35 + 0.65 * smoothstep(10, 3, diskFreeGb)
  if (diskFreeGb < 25) return 0.35 * smoothstep(25, 10, diskFreeGb)
  return 0
}

function computePhysicalSignals(t, maxWorkers) {
  const cpuLoad = smoothstep(15, 95, t.cpuPct)
  const memLoad = smoothstep(0.45, 0.95, t.memUsedRatio)
  const diskLoad = computeDiskLoad(t.diskFreeGb)
  const batteryLoad = t.onAcPower ? 0 : 0.18 + 0.82 * smoothstep(70, 12, t.batteryPct)
  const foregroundLoad = t.userForegroundActive ? 0.87 : 0
  const workerRatio = t.activeWorkers / Math.max(1, maxWorkers)
  const workerLoad = smoothstep(0.5, 1.5, workerRatio)
  const physicalLoad = smoothUnion([cpuLoad, memLoad, diskLoad, batteryLoad, foregroundLoad, workerLoad])
  return {
    physicalLoad,
    cpuLoad,
    memLoad,
    diskLoad,
    batteryLoad,
    foregroundLoad,
    workerLoad,
  }
}

function inferWindowMs(q, remainingMs) {
  if (isValidEpochMs(q.windowStartMs) && q.windowStartMs >= 1e11 &&
      isValidEpochMs(q.resetsAtMs) && q.resetsAtMs > q.windowStartMs) {
    return q.resetsAtMs - q.windowStartMs
  }
  if (remainingMs > DAY_MS) return Math.max(remainingMs, 7 * DAY_MS)
  if (remainingMs > 5 * HOUR_MS) return Math.max(remainingMs, DAY_MS)
  return Math.max(remainingMs, 5 * HOUR_MS)
}

// Raw inputs can use any of the four local window units. A missing or
// malformed reading is not an observation of zero consumption.
function quotaUsedRatio(q) {
  // Keep finite overages saturated: dropping them could erase a paid-credit veto.
  if (q.usedRatio != null) return Number.isFinite(q.usedRatio) && q.usedRatio >= 0 ? Math.min(q.usedRatio, 1) : null
  if (q.usedPct != null) return Number.isFinite(q.usedPct) && q.usedPct >= 0 ? Math.min(q.usedPct / 100, 1) : null
  if (q.remainingRatio != null) return validReading(q.remainingRatio, 1) ? 1 - q.remainingRatio : null
  return validReading(q.remainingPct, 100) ? 1 - q.remainingPct / 100 : null
}

function evaluateQuotas(quotas, nowMs) {
  const list = Array.isArray(quotas) ? quotas : []
  const expiryValues = []
  const depletionValues = []
  const diagnostics = []
  let hasPaidCreditPressure = false

  for (let i = 0; i < list.length; i++) {
    const q = list[i]
    if (!q || typeof q !== 'object') continue
    const engineId = sanitizeEngineId(q.engineId, i)
    const label = typeof q.label === 'string' && q.label.trim() ? q.label.trim() : engineId
    const usedRatio = quotaUsedRatio(q)
    if (usedRatio === null) continue
    const remainingRatio = clamp01(1 - usedRatio)
    const isPaidCredit = q.isPaidCredit === true
    const hasReset = isValidEpochMs(q.resetsAtMs)
    const perishable = q.perishable === true && !isPaidCredit
    const remainingMs = hasReset ? q.resetsAtMs - nowMs : null

    let qExpiry = 0
    let qDepletion = 0
    let elapsedRatio = null

    if (hasReset && remainingMs > 0) {
      const windowMs = inferWindowMs(q, remainingMs)
      elapsedRatio = clamp01((windowMs - remainingMs) / windowMs)

      if (perishable) {
        const underuseSurplus = clamp01(elapsedRatio - usedRatio)
        const surplusStrength = smoothstep(0.05, 0.75, underuseSurplus)
        const resetProximity = smoothstep(0.25, 0.95, elapsedRatio)
        const remainingWeight = smoothstep(0.05, 0.35, remainingRatio)
        qExpiry = clamp01(surplusStrength * (0.35 + 0.65 * resetProximity) * remainingWeight)
      }

      const tightRisk = smoothstep(0.35, 0.03, remainingRatio)
      const burnOvershoot = clamp01(usedRatio - elapsedRatio)
      const paceRisk = smoothstep(0.08, 0.55, burnOvershoot) * smoothstep(0.15, 0.55, usedRatio)
      qDepletion = smoothUnion([tightRisk, paceRisk])
    } else if (isPaidCredit) {
      // Paid non-perishable credits never expire (qExpiry stays strictly 0)
      // and carry smooth cost conservation sensitivity as usage rises.
      const paidSpendRisk = smoothstep(0.25, 0.9, usedRatio)
      qDepletion = smoothUnion([0.25, paidSpendRisk])
      if (qDepletion >= 0.55) hasPaidCreditPressure = true
    } else {
      qDepletion = smoothstep(0.35, 0.03, remainingRatio)
    }

    if (isPaidCredit) {
      qExpiry = 0
      const paidSpendRisk = smoothstep(0.25, 0.9, usedRatio)
      qDepletion = smoothUnion([qDepletion, 0.25, paidSpendRisk])
      if (qDepletion >= 0.55) hasPaidCreditPressure = true
    }

    expiryValues.push(qExpiry)
    depletionValues.push(qDepletion)
    diagnostics.push({
      engineId,
      label,
      usedRatio: round4(usedRatio),
      remainingRatio: round4(remainingRatio),
      elapsedRatio: elapsedRatio === null ? null : round4(elapsedRatio),
      perishable,
      isPaidCredit,
      resetsAt: hasReset ? toSafeIsoString(q.resetsAtMs) : null,
      expiryPressure: round4(qExpiry),
      depletionRisk: round4(qDepletion),
    })
  }

  return {
    expiryPressure: smoothUnion(expiryValues),
    depletionRisk: smoothUnion(depletionValues),
    hasPaidCreditPressure,
    diagnostics,
  }
}

function computeBacklogValue(b) {
  const actionableUnits =
    b.unresolvedConflicts * 1.4 +
    b.openQuestions * 1.1 +
    b.activeGoals * 1.0 +
    b.nearDuplicateTopics * 0.7 +
    b.pendingDreamTurns * 0.35
  if (actionableUnits <= 0) return 0
  const projectBoost = 1 + 0.1 * Math.min(3, b.activeProjects)
  return clamp01(1 - Math.exp((-actionableUnits * projectBoost) / 3))
}

const BACKLOG_ACTION_SPECS = Object.freeze([
  {
    backlogKey: 'unresolvedConflicts',
    kind: 'reconcile_conflicts',
    priority: 1,
    title: '충돌하는 기록 대조 초안 정리',
  },
  {
    backlogKey: 'openQuestions',
    kind: 'research_open_questions',
    priority: 2,
    title: '열린 질문 근거 조사 및 답변 초안 준비',
  },
  {
    backlogKey: 'activeGoals',
    kind: 'advance_active_goals',
    priority: 3,
    title: '진행 중 목표의 다음 실행 초안 준비',
  },
  {
    backlogKey: 'nearDuplicateTopics',
    kind: 'merge_duplicate_topics',
    priority: 4,
    title: '유사 주제 통합 제안서 작성',
  },
  {
    backlogKey: 'pendingDreamTurns',
    kind: 'consolidate_dream_turns',
    priority: 5,
    title: '밀린 기억 정리 및 요약 초안 반영 준비',
  },
])

function buildSuggestedBacklogActions(backlog, { initiative, shouldPauseBackground, autonomy }) {
  if (autonomy === 'off' || shouldPauseBackground || initiative < 0.2) return []
  const delivery = autonomy === 'auto-draft' ? 'background_draft' : 'quiet_suggestion'
  const actions = []
  for (const spec of BACKLOG_ACTION_SPECS) {
    const count = backlog[spec.backlogKey]
    if (count > 0) {
      actions.push({
        kind: spec.kind,
        backlogKey: spec.backlogKey,
        count,
        priority: spec.priority,
        nonDestructive: true,
        reversible: true,
        delivery,
        title: spec.title,
      })
    }
  }
  return actions
}

// This only holds suggestions back. Nothing in the app stops or slows work from this reading, so no sentence may say that it does.
function buildKoreanExplanation({
  telemetry,
  physicalLoad,
  expiryPressure,
  depletionRisk,
  backlogValue,
  initiative,
  shouldPauseBackground,
  hasPaidCreditPressure,
  autonomy,
}) {
  if (telemetry.telemetryAvailable === false) {
    return '기기 상태를 확인할 수 없어 배경 작업 제안을 보류합니다.'
  }
  if (telemetry.diskFreeGb < 3) {
    return '저장 공간이 거의 남아 있지 않아 배경 작업 제안을 보류합니다.'
  }
  // A person at the desk alone keeps suggestions back, however idle the machine is, so this does not speak of its load.
  if (telemetry.userForegroundActive) {
    return '지금 직접 작업 중이시라 배경 작업 제안을 보류합니다.'
  }
  if (shouldPauseBackground) {
    return '기기 부담이 매우 높아 배경 작업 제안을 보류합니다.'
  }
  if (physicalLoad >= 0.55) {
    if (!telemetry.onAcPower && telemetry.batteryPct <= 40) {
      return '배터리로 사용 중이고 기기 부담이 올라가 있습니다.'
    }
    if (telemetry.diskFreeGb < 10) {
      return '저장 공간 여유가 줄어들고 있습니다.'
    }
    return '기기 부담이 올라가 있습니다.'
  }
  if (depletionRisk >= 0.55) {
    if (hasPaidCreditPressure) {
      return '유료 크레딧의 남은 사용량이 줄어들고 있습니다.'
    }
    return '남은 사용량이 줄어들고 있습니다.'
  }
  if (initiative >= 0.2) {
    if (autonomy === 'auto-draft') {
      return '기기가 한가하고 곧 초기화되는 남은 사용량이 넉넉해, 밀린 정리 초안을 조용히 준비하고 있습니다.'
    }
    return '기기가 한가하고 곧 초기화되는 남은 사용량이 넉넉해, 해두면 좋은 정리 작업을 조용히 제안할 수 있습니다.'
  }
  if (expiryPressure >= 0.35 && backlogValue === 0) {
    return '곧 초기화되는 남은 사용량이 있지만 지금 당장 처리할 밀린 작업이 없어 조용히 대기합니다.'
  }
  if (expiryPressure >= 0.35 && autonomy === 'off') {
    return '기기와 사용량에 여유가 있지만 자동 제안이 꺼져 있어 요청하신 작업만 진행합니다.'
  }
  return '기기 여유와 사용량 균형이 안정적입니다.'
}

/**
 * Evaluates continuous resource-utilization signals and self-regulating control levers.
 * Zero side effects; never mutates input objects.
 */
export function evaluateResourceUtilization({ telemetry, quotas, backlog, policy, nowMs } = {}) {
  const effectiveNowMs = isValidEpochMs(nowMs) ? nowMs : Date.now()
  const normTelemetry = normalizeTelemetry(telemetry)
  const normPolicy = normalizePolicy(policy)
  const normBacklog = normalizeBacklog(backlog)

  const phys = computePhysicalSignals(normTelemetry, normPolicy.maxWorkers)
  const quotaEval = evaluateQuotas(quotas, effectiveNowMs)

  const physicalLoad = round4(phys.physicalLoad)
  const expiryPressure = round4(quotaEval.expiryPressure)
  const depletionRisk = round4(quotaEval.depletionRisk)
  const backlogValue = round4(computeBacklogValue(normBacklog))

  const headroomRaw = clamp01((1 - phys.physicalLoad) * (1 - quotaEval.depletionRisk))
  const headroom = round4(headroomRaw)

  const initiativeRaw =
    normPolicy.autonomy === 'off' || normTelemetry.telemetryAvailable === false
      ? 0
      : clamp01(quotaEval.expiryPressure * computeBacklogValue(normBacklog) * (1 - phys.physicalLoad))
  const initiative = round4(initiativeRaw)

  const shouldPauseBackground = phys.physicalLoad >= 0.9 || normTelemetry.diskFreeGb < 3

  const recommendedConcurrency = shouldPauseBackground
    ? 1
    : Math.max(1, Math.min(normPolicy.maxWorkers, Math.round(1 + headroomRaw * (normPolicy.maxWorkers - 1))))

  const recommendedTestConcurrency = phys.physicalLoad >= 0.45 || headroomRaw < 0.45 ? 1 : 2

  const computeDepth = round4(clamp01(0.1 + 0.7 * headroomRaw + 0.2 * initiativeRaw))

  const suggestedBacklogActions = buildSuggestedBacklogActions(normBacklog, {
    initiative: initiativeRaw,
    shouldPauseBackground,
    autonomy: normPolicy.autonomy,
  })

  const explanation = buildKoreanExplanation({
    telemetry: normTelemetry,
    physicalLoad: phys.physicalLoad,
    expiryPressure: quotaEval.expiryPressure,
    depletionRisk: quotaEval.depletionRisk,
    backlogValue,
    initiative: initiativeRaw,
    shouldPauseBackground,
    hasPaidCreditPressure: quotaEval.hasPaidCreditPressure,
    autonomy: normPolicy.autonomy,
  })

  return {
    ...(normTelemetry.telemetryAvailable === false ? { telemetryAvailable: false } : {}),
    physicalLoad,
    expiryPressure,
    depletionRisk,
    backlogValue,
    headroom,
    initiative,
    recommendedConcurrency,
    recommendedTestConcurrency,
    computeDepth,
    shouldPauseBackground,
    hasPaidCreditPressure: quotaEval.hasPaidCreditPressure === true,
    suggestedBacklogActions,
    explanation,
    breakdown: {
      physical: {
        cpuLoad: round4(phys.cpuLoad),
        memLoad: round4(phys.memLoad),
        diskLoad: round4(phys.diskLoad),
        batteryLoad: round4(phys.batteryLoad),
        foregroundLoad: round4(phys.foregroundLoad),
        workerLoad: round4(phys.workerLoad),
      },
      quotas: quotaEval.diagnostics,
      backlog: normBacklog,
      policy: normPolicy,
    },
    evaluatedAt: new Date(effectiveNowMs).toISOString(),
  }
}

/**
 * Projects physical machine state and quota capacity/expiration timelines
 * into Ontology-compatible node and fact records.
 */
export function buildOntologyResourceNodes({ telemetry, quotas, nowMs } = {}) {
  const effectiveNowMs = isValidEpochMs(nowMs) ? nowMs : Date.now()
  const observedAt = new Date(effectiveNowMs).toISOString()
  const normTelemetry = normalizeTelemetry(telemetry)
  const phys = computePhysicalSignals(normTelemetry, 4)
  const list = Array.isArray(quotas) ? quotas : []

  const machineNodeId = 'resource:local-machine'
  const nodes = [
    {
      id: machineNodeId,
      type: 'resource',
      resourceKind: 'transient_local',
      label: '로컬 컴퓨터',
      timeSlice: 'present',
      perishable: false,
      observedAt,
      metrics: {
        cpuPct: normTelemetry.cpuPct,
        memUsedRatio: round4(normTelemetry.memUsedRatio),
        diskFreeGb: normTelemetry.diskFreeGb,
        batteryPct: normTelemetry.batteryPct,
        onAcPower: normTelemetry.onAcPower,
        userForegroundActive: normTelemetry.userForegroundActive,
        activeWorkers: normTelemetry.activeWorkers,
        physicalLoad: round4(phys.physicalLoad),
      },
      timeline: [{ kind: 'observed', timeSlice: 'present', at: observedAt }],
    },
  ]

  const facts = [
    {
      id: `fact:${machineNodeId}:state`,
      subjectId: machineNodeId,
      predicate: 'has_physical_state',
      timeSlice: 'present',
      at: observedAt,
      value: {
        physicalLoad: round4(phys.physicalLoad),
        cpuPct: normTelemetry.cpuPct,
        memUsedRatio: round4(normTelemetry.memUsedRatio),
        diskFreeGb: normTelemetry.diskFreeGb,
        batteryPct: normTelemetry.batteryPct,
        onAcPower: normTelemetry.onAcPower,
        userForegroundActive: normTelemetry.userForegroundActive,
        activeWorkers: normTelemetry.activeWorkers,
      },
    },
  ]

  const seenEngineIds = new Map()
  for (let i = 0; i < list.length; i++) {
    const q = list[i]
    if (!q || typeof q !== 'object') continue
    // The visual graph also accepts remainingPercent. Keep that spelling out
    // of policy inputs and never use it to mask an invalid standard reading.
    const displayOnly = Object.hasOwn(q, 'remainingPercent') &&
      !['usedRatio', 'usedPct', 'remainingRatio', 'remainingPct'].some(key => Object.hasOwn(q, key))
    const observedUsage = quotaUsedRatio(displayOnly ? { remainingPct: q.remainingPercent } : q)
    if (observedUsage === null) continue
    const baseEngineId = sanitizeEngineId(q.engineId, i)
    const count = (seenEngineIds.get(baseEngineId) ?? 0) + 1
    seenEngineIds.set(baseEngineId, count)
    const uniqueSuffix = count === 1 ? baseEngineId : `${baseEngineId}:${count}`
    const nodeId = `resource:quota:${uniqueSuffix}`

    const label = typeof q.label === 'string' && q.label.trim() ? q.label.trim() : baseEngineId
    const usedRatio = round4(observedUsage)
    const remainingRatio = round4(1 - usedRatio)
    const isPaidCredit = q.isPaidCredit === true
    const perishable = q.perishable === true && !isPaidCredit
    const windowStartAt = toSafeIsoString(q.windowStartMs)
    const resetsAt = toSafeIsoString(q.resetsAtMs)

    const timeline = []
    if (windowStartAt) {
      timeline.push({ kind: 'window_start', timeSlice: 'past', at: windowStartAt })
    }
    timeline.push({ kind: 'observed', timeSlice: 'present', at: observedAt })
    if (resetsAt) {
      timeline.push({ kind: 'quota_reset', timeSlice: 'future', at: resetsAt, perishable })
    }

    nodes.push({
      id: nodeId,
      type: 'resource',
      resourceKind: isPaidCredit
        ? 'non_perishable_paid'
        : perishable
          ? 'perishable_resetting'
          : 'non_perishable_quota',
      engineId: baseEngineId,
      label,
      timeSlice: 'present',
      perishable,
      isPaidCredit,
      observedAt,
      capacity: {
        usedRatio,
        remainingRatio,
        windowStartAt,
        resetsAt,
      },
      timeline,
    })

    facts.push({
      id: `fact:${nodeId}:capacity`,
      subjectId: nodeId,
      predicate: 'has_quota_capacity',
      timeSlice: 'present',
      at: observedAt,
      value: {
        engineId: baseEngineId,
        usedRatio,
        remainingRatio,
        perishable,
        isPaidCredit,
      },
    })

    if (resetsAt) {
      facts.push({
        id: `fact:${nodeId}:reset`,
        subjectId: nodeId,
        predicate: 'resets_at',
        timeSlice: 'future',
        at: resetsAt,
        perishable,
        value: {
          engineId: baseEngineId,
          resetsAt,
          perishable,
        },
      })
    }
  }

  return {
    schema: ONTOLOGY_RESOURCE_SCHEMA,
    evaluatedAt: observedAt,
    nodes,
    facts,
  }
}

const PROJECTION_JARGON_RE = /\b(?:physicalLoad|expiryPressure|depletionRisk|backlogValue|headroom|initiative|concurrency|CPU|RAM|worker|workers|quota|API|DREAM)\b/gi
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function isEmailLocalChar(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
    || c === 46 || c === 95 || c === 37 || c === 43 || c === 45
}

function isEmailDomainChar(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 46 || c === 45
}

function isAsciiAlpha(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

// Strictly O(N), stateless email scanner (zero /g lastIndex state, zero quadratic backtracking).
function findEmailSpans(text, stopAtFirst = false) {
  if (typeof text !== 'string' || !text.includes('@')) return []
  const spans = []
  const n = text.length
  let floor = 0
  let pos = 0
  while (pos < n) {
    const at = text.indexOf('@', pos)
    if (at < 0) break
    let start = at
    while (start > floor && isEmailLocalChar(text.charCodeAt(start - 1))) start--
    let domEnd = at + 1
    while (domEnd < n && isEmailDomainChar(text.charCodeAt(domEnd))) domEnd++
    if (start < at && domEnd > at + 1) {
      let matchEnd = -1
      for (let d = domEnd - 3; d >= at + 2; d--) {
        if (text.charCodeAt(d) === 46 && isAsciiAlpha(text.charCodeAt(d + 1)) && isAsciiAlpha(text.charCodeAt(d + 2))) {
          let e = d + 3
          while (e < domEnd && isAsciiAlpha(text.charCodeAt(e))) e++
          matchEnd = e
          break
        }
      }
      if (matchEnd > 0) {
        spans.push([start, matchEnd])
        if (stopAtFirst) return spans
        floor = matchEnd
        pos = matchEnd
        continue
      }
    }
    floor = at + 1
    pos = at + 1
  }
  return spans
}

function containsEmailAddress(text) {
  return findEmailSpans(text, true).length > 0
}

function stripEmailAddresses(text) {
  if (typeof text !== 'string') return ''
  const spans = findEmailSpans(text, false)
  if (!spans.length) return text
  let out = ''
  let prev = 0
  for (const [s, e] of spans) {
    out += text.slice(prev, s)
    prev = e
  }
  return out + text.slice(prev)
}

function normalizeIsoTimestamp(value) {
  if (isValidEpochMs(value)) {
    return new Date(Math.round(value)).toISOString()
  }
  if (typeof value === 'string' && value.trim() && !CONTROL_CHAR_RE.test(value)) {
    const parsed = Date.parse(value)
    if (isValidEpochMs(parsed)) return new Date(parsed).toISOString()
  }
  return null
}

function formatResourceTimestampHuman(iso) {
  const normalized = normalizeIsoTimestamp(iso)
  if (!normalized) return ''
  return `${normalized.slice(0, 4)}.${normalized.slice(5, 7)}.${normalized.slice(8, 10)} ${normalized.slice(11, 16)}`
}

function sanitizeResourceProjectionLabel(raw, fallback) {
  if (typeof raw !== 'string') return fallback
  const cleaned = safeQuotaSlice(
    stripEmailAddresses(
      raw
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\u2014/g, ', ')
    )
      .replace(PROJECTION_JARGON_RE, '')
      .replace(/\s+/g, ' ')
      .trim(),
    64
  )
  return cleaned || fallback
}

function describeLocalMachineStateKorean(metrics) {
  const load = clamp01(metrics.physicalLoad ?? 0)
  const loadPhrase =
    load >= 0.85
      ? '기기 부담 매우 높음'
      : load >= 0.55
        ? '기기 부담 높음'
        : load >= 0.25
          ? '기기 상태 보통'
          : '기기 여유 넉넉함'
  const diskText = `저장 공간 여유 ${formatDiskGb(metrics.diskFreeGb)}GB`
  const powerText =
    metrics.onAcPower === false
      ? `배터리 ${Math.round(Math.min(100, nonNegNumber(metrics.batteryPct, 100)))}%`
      : '전원 연결됨'
  const parts = [loadPhrase, diskText, powerText]
  if (metrics.userForegroundActive === true) parts.push('직접 작업 중')
  return parts.join(' · ')
}

function describeQuotaCapacityKorean({ usedRatio, remainingRatio, perishable }) {
  const usedPct = safePct(usedRatio)
  const remPct = safePct(remainingRatio)
  if (perishable) {
    return `남은 사용량 ${remPct}% (사용 ${usedPct}%) · 주기 초기화 대상`
  }
  return `남은 사용량 ${remPct}% (사용 ${usedPct}%) · 만료 없음`
}

function describeQuotaResetKorean({ resetsAt, remainingRatio, perishable, isPaidCredit }) {
  const whenText = formatResourceTimestampHuman(resetsAt)
  const remPct = safePct(remainingRatio)
  if (isPaidCredit) {
    return `${whenText} 기준 갱신 예정`
  }
  if (perishable) {
    return `${whenText} 주기 초기화 예정 · 남은 사용량 ${remPct}%`
  }
  return `${whenText} 갱신 예정 · 남은 사용량 ${remPct}%`
}

function sanitizeResourceTimeline(timeline, { observedAt, windowStartAt, resetsAt, perishable } = {}) {
  const events = []
  const seen = new Set()
  const pushEvent = ev => {
    if (!ev || typeof ev !== 'object') return
    const kind = typeof ev.kind === 'string' && ev.kind.trim() ? ev.kind.trim() : null
    const timeSlice = ['past', 'present', 'future'].includes(ev.timeSlice) ? ev.timeSlice : null
    const at = normalizeIsoTimestamp(ev.at)
    if (!kind || !timeSlice || !at) return
    const key = `${kind}\0${timeSlice}\0${at}`
    if (seen.has(key)) return
    seen.add(key)
    events.push({
      kind,
      timeSlice,
      at,
      ...(typeof ev.perishable === 'boolean' ? { perishable: ev.perishable } : {}),
    })
  }
  if (Array.isArray(timeline)) {
    for (const ev of timeline) pushEvent(ev)
  }
  if (windowStartAt) pushEvent({ kind: 'window_start', timeSlice: 'past', at: windowStartAt })
  if (observedAt) pushEvent({ kind: 'observed', timeSlice: 'present', at: observedAt })
  if (resetsAt) pushEvent({ kind: 'quota_reset', timeSlice: 'future', at: resetsAt, perishable: Boolean(perishable) })
  return events
}

/**
 * Projects ephemeral physical machine and quota reset timeline nodes into an
 * Ontology graph copy without mutating rawGraph or writing to SQLite.
 * Cleanly deduplicates IDs so repeated calls never produce duplicate nodes or edges.
 */
export function projectResourceNodesIntoOntologyGraph(rawGraph, resourceNodes) {
  const base = rawGraph && typeof rawGraph === 'object' && !Array.isArray(rawGraph) ? { ...rawGraph } : {}
  const nextNodes = Array.isArray(base.nodes) ? base.nodes.slice() : []
  const nextEdges = Array.isArray(base.edges) ? base.edges.slice() : []

  const inputNodes = Array.isArray(resourceNodes)
    ? resourceNodes
    : Array.isArray(resourceNodes?.nodes)
      ? resourceNodes.nodes
      : []

  if (inputNodes.length === 0) {
    return {
      ...base,
      nodes: nextNodes,
      edges: nextEdges,
      ...(typeof base.nodeCount === 'number' ? { nodeCount: nextNodes.length } : {}),
      ...(typeof base.edgeCount === 'number' ? { edgeCount: nextEdges.length } : {}),
    }
  }

  const nodeIndexById = new Map()
  for (let i = 0; i < nextNodes.length; i++) {
    const id = nextNodes[i]?.id
    if (typeof id === 'string' && id && !nodeIndexById.has(id)) {
      nodeIndexById.set(id, i)
    }
  }

  const edgeIndexById = new Map()
  const edgeIndexBySig = new Map()
  for (let i = 0; i < nextEdges.length; i++) {
    const e = nextEdges[i]
    if (!e || typeof e !== 'object') continue
    if (typeof e.id === 'string' && e.id && !edgeIndexById.has(e.id)) {
      edgeIndexById.set(e.id, i)
    }
    if (typeof e.source === 'string' && typeof e.relation === 'string' && typeof e.target === 'string') {
      const sig = JSON.stringify([e.source, e.relation, e.target])
      if (!edgeIndexBySig.has(sig)) edgeIndexBySig.set(sig, i)
    }
  }

  const upsertProjectedNode = node => {
    if (!node || typeof node.id !== 'string' || !node.id) return false
    if (nodeIndexById.has(node.id)) {
      const idx = nodeIndexById.get(node.id)
      if (nextNodes[idx]?.ephemeralResourceProjection === true) {
        nextNodes[idx] = node
        return true
      }
      // Never overwrite a persisted user memory node with an ephemeral resource projection.
      return false
    }
    nodeIndexById.set(node.id, nextNodes.length)
    nextNodes.push(node)
    return true
  }

  const upsertProjectedEdge = edge => {
    if (!edge || typeof edge.id !== 'string' || !edge.id) return
    if (!nodeIndexById.has(edge.source) || !nodeIndexById.has(edge.target)) return
    const sig = JSON.stringify([edge.source, edge.relation, edge.target])
    if (edgeIndexById.has(edge.id)) {
      const idx = edgeIndexById.get(edge.id)
      if (nextEdges[idx]?.ephemeralResourceProjection === true) {
        nextEdges[idx] = edge
      }
      return
    }
    if (edgeIndexBySig.has(sig)) {
      const idx = edgeIndexBySig.get(sig)
      if (nextEdges[idx]?.ephemeralResourceProjection === true) {
        nextEdges[idx] = edge
        edgeIndexById.set(edge.id, idx)
      }
      return
    }
    const idx = nextEdges.length
    edgeIndexById.set(edge.id, idx)
    edgeIndexBySig.set(sig, idx)
    nextEdges.push(edge)
  }

  const seenProjectedResourceIds = new Set()

  for (let i = 0; i < inputNodes.length; i++) {
    const raw = inputNodes[i]
    if (!raw || typeof raw !== 'object') continue

    const isLocalMachine =
      raw.id === 'resource:local-machine' || raw.resourceKind === 'transient_local'
    const isQuotaNode =
      !isLocalMachine &&
      ((typeof raw.id === 'string' && raw.id.startsWith('resource:quota:')) ||
        raw.resourceKind === 'perishable_resetting' ||
        raw.resourceKind === 'non_perishable_paid' ||
        raw.resourceKind === 'non_perishable_quota')

    if (!isLocalMachine && !isQuotaNode) continue

    const observedAt =
      normalizeIsoTimestamp(raw.observedAt) ||
      normalizeIsoTimestamp(raw.at) ||
      normalizeIsoTimestamp(Array.isArray(raw.timeline) ? raw.timeline.find(e => e?.kind === 'observed')?.at : null) ||
      normalizeIsoTimestamp(resourceNodes?.evaluatedAt)
    const observedHuman = formatResourceTimestampHuman(observedAt)

    if (isLocalMachine) {
      const machineId = 'resource:local-machine'
      if (seenProjectedResourceIds.has(machineId)) continue
      seenProjectedResourceIds.add(machineId)

      const srcMetrics = raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {}
      const normTelemetry = normalizeTelemetry(srcMetrics)
      const phys = computePhysicalSignals(normTelemetry, 4)
      const physicalLoad =
        typeof srcMetrics.physicalLoad === 'number' && Number.isFinite(srcMetrics.physicalLoad)
          ? round4(srcMetrics.physicalLoad)
          : round4(phys.physicalLoad)
      const safeMetrics = {
        cpuPct: normTelemetry.cpuPct,
        memUsedRatio: round4(normTelemetry.memUsedRatio),
        diskFreeGb: normTelemetry.diskFreeGb,
        batteryPct: normTelemetry.batteryPct,
        onAcPower: normTelemetry.onAcPower,
        userForegroundActive: normTelemetry.userForegroundActive,
        activeWorkers: normTelemetry.activeWorkers,
        physicalLoad,
      }
      const machineLabel = sanitizeResourceProjectionLabel(raw.label, '로컬 컴퓨터')
      const stateText = describeLocalMachineStateKorean(safeMetrics)
      const safeTimeline = sanitizeResourceTimeline(raw.timeline, { observedAt })

      upsertProjectedNode({
        id: machineId,
        type: 'resource',
        resourceKind: 'transient_local',
        label: machineLabel,
        layer: 'physical',
        timeSlice: 'present',
        ...(observedAt ? { at: observedAt, observedAt } : {}),
        perishable: false,
        ephemeralResourceProjection: true,
        summary: stateText,
        body: stateText,
        metrics: safeMetrics,
        timeline: safeTimeline,
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      })

      const stateFactId = `fact:${machineId}:state`
      upsertProjectedNode({
        id: stateFactId,
        type: 'fact',
        subjectId: machineId,
        about: machineId,
        predicate: 'has_physical_state',
        resourceKind: 'transient_local',
        layer: 'physical',
        timeSlice: 'present',
        ...(observedAt ? { at: observedAt } : {}),
        ...(observedHuman ? { time: observedHuman } : {}),
        perishable: false,
        attribute: '현재 기기 상태',
        label: `${machineLabel} 현재 상태`,
        value: stateText,
        summary: stateText,
        body: stateText,
        displayFact: stateText,
        ephemeralResourceProjection: true,
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      })

      upsertProjectedEdge({
        id: `edge:${stateFactId}:about`,
        source: stateFactId,
        relation: 'about',
        target: machineId,
        kind: 'about',
        declaredBy: null,
        ephemeralResourceProjection: true,
      })
      continue
    }

    // Quota timeline resource node
    const rawSuffix =
      typeof raw.id === 'string' && raw.id.startsWith('resource:quota:')
        ? raw.id.slice('resource:quota:'.length)
        : raw.engineId
    const sanitizedSuffix = typeof rawSuffix === 'string'
      ? rawSuffix.trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '')
      : ''
    const engineId = sanitizeEngineId(raw.engineId || sanitizedSuffix, i)
    const nodeId = `resource:quota:${sanitizedSuffix || engineId}`
    if (seenProjectedResourceIds.has(nodeId)) continue
    seenProjectedResourceIds.add(nodeId)

    const isPaidCredit = raw.isPaidCredit === true || raw.resourceKind === 'non_perishable_paid'
    const cap = raw.capacity && typeof raw.capacity === 'object' ? raw.capacity : {}
    const usedRatio = round4(clamp01(cap.usedRatio ?? raw.usedRatio ?? 0))
    const remainingRatio = round4(
      typeof cap.remainingRatio === 'number' && Number.isFinite(cap.remainingRatio)
        ? clamp01(cap.remainingRatio)
        : 1 - usedRatio
    )
    const windowStartAt = normalizeIsoTimestamp(cap.windowStartAt ?? raw.windowStartAt ?? raw.windowStartMs)
    const resetsAt =
      normalizeIsoTimestamp(cap.resetsAt ?? raw.resetsAt ?? raw.resetsAtMs) ||
      normalizeIsoTimestamp(Array.isArray(raw.timeline) ? raw.timeline.find(e => e?.kind === 'quota_reset')?.at : null)
    const perishable = raw.perishable === true && !isPaidCredit && resetsAt !== null
    const resourceKind = isPaidCredit
      ? 'non_perishable_paid'
      : perishable
        ? 'perishable_resetting'
        : 'non_perishable_quota'

    const quotaLabel = sanitizeResourceProjectionLabel(raw.label, isPaidCredit ? '유료 크레딧' : '사용량 한도')
    const capacityText = describeQuotaCapacityKorean({ usedRatio, remainingRatio, perishable })
    const safeTimeline = sanitizeResourceTimeline(raw.timeline, {
      observedAt,
      windowStartAt,
      resetsAt,
      perishable,
    })

    upsertProjectedNode({
      id: nodeId,
      type: 'resource',
      resourceKind,
      engineId,
      label: quotaLabel,
      layer: 'virtual',
      timeSlice: 'present',
      ...(observedAt ? { at: observedAt, observedAt } : {}),
      ...(resetsAt ? { resetsAt } : {}),
      perishable,
      isPaidCredit,
      ephemeralResourceProjection: true,
      summary: capacityText,
      body: capacityText,
      capacity: {
        usedRatio,
        remainingRatio,
        windowStartAt,
        resetsAt,
      },
      timeline: safeTimeline,
      aliases: [],
      relations: {},
      relationEdges: [],
      occurrences: [],
      referenceEdges: [],
    })

    const capacityFactId = `fact:${nodeId}:capacity`
    upsertProjectedNode({
      id: capacityFactId,
      type: 'fact',
      subjectId: nodeId,
      about: nodeId,
      predicate: 'has_quota_capacity',
      resourceKind,
      layer: 'virtual',
      timeSlice: 'present',
      ...(observedAt ? { at: observedAt } : {}),
      ...(observedHuman ? { time: observedHuman } : {}),
      perishable,
      isPaidCredit,
      attribute: '현재 남은 사용량',
      label: `${quotaLabel} 현재 사용량`,
      value: capacityText,
      summary: capacityText,
      body: capacityText,
      displayFact: capacityText,
      ephemeralResourceProjection: true,
      aliases: [],
      relations: {},
      relationEdges: [],
      occurrences: [],
      referenceEdges: [],
    })

    upsertProjectedEdge({
      id: `edge:${capacityFactId}:about`,
      source: capacityFactId,
      relation: 'about',
      target: nodeId,
      kind: 'about',
      declaredBy: null,
      ephemeralResourceProjection: true,
    })

    if (resetsAt) {
      const resetFactId = `fact:${nodeId}:reset`
      const resetHuman = formatResourceTimestampHuman(resetsAt)
      const resetText = describeQuotaResetKorean({ resetsAt, remainingRatio, perishable, isPaidCredit })
      upsertProjectedNode({
        id: resetFactId,
        type: 'fact',
        subjectId: nodeId,
        about: nodeId,
        predicate: 'resets_at',
        resourceKind,
        layer: 'virtual',
        timeSlice: 'future',
        at: resetsAt,
        ...(resetHuman ? { time: resetHuman } : {}),
        perishable,
        isPaidCredit,
        attribute: isPaidCredit ? '사용량 기준일' : '다음 초기화 예정',
        label: `${quotaLabel} 초기화 예정`,
        value: resetText,
        summary: resetText,
        body: resetText,
        displayFact: resetText,
        ephemeralResourceProjection: true,
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      })

      upsertProjectedEdge({
        id: `edge:${resetFactId}:about`,
        source: resetFactId,
        relation: 'about',
        target: nodeId,
        kind: 'about',
        declaredBy: null,
        ephemeralResourceProjection: true,
      })
    }
  }

  return {
    ...base,
    nodes: nextNodes,
    edges: nextEdges,
    ...(typeof base.nodeCount === 'number' ? { nodeCount: nextNodes.length } : {}),
    ...(typeof base.edgeCount === 'number' ? { edgeCount: nextEdges.length } : {}),
  }
}

/**
 * Maps an empirical extracted case's structured categories and matched signal keys
 * (never copying or retaining user text) into a replayable resource scenario profile.
 */
export function classifyEmpiricalCaseSignals(caseRecord, { nowMs = DEFAULT_REPLAY_NOW_MS } = {}) {
  const effectiveNowMs = isValidEpochMs(nowMs) ? nowMs : DEFAULT_REPLAY_NOW_MS
  const src = caseRecord && typeof caseRecord === 'object' ? caseRecord : {}
  const categories = Array.isArray(src.categories)
    ? src.categories.filter(c => typeof c === 'string')
    : typeof src.category === 'string'
      ? [src.category]
      : []

  const overSignals = new Set()
  const surplusSignals = new Set()

  if (src.matched && typeof src.matched === 'object' && !Array.isArray(src.matched)) {
    for (const key of Array.isArray(src.matched.overconsumption_or_constraint) ? src.matched.overconsumption_or_constraint : []) {
      if (typeof key === 'string') overSignals.add(key)
    }
    for (const key of Array.isArray(src.matched.expiring_surplus_or_delegation) ? src.matched.expiring_surplus_or_delegation : []) {
      if (typeof key === 'string') surplusSignals.add(key)
    }
  }
  if (Array.isArray(src.signals)) {
    for (const key of src.signals) {
      if (OVER_SIGNAL_SET.has(key)) overSignals.add(key)
      if (SURPLUS_SIGNAL_SET.has(key)) surplusSignals.add(key)
    }
  }

  const hasOverconsumption =
    categories.includes('overconsumption_or_constraint') || overSignals.size > 0
  const hasExpiringSurplus =
    categories.includes('expiring_surplus_or_delegation') || surplusSignals.size > 0

  const telemetry = {
    cpuPct: 12,
    memUsedRatio: 0.38,
    diskFreeGb: 65,
    batteryPct: 100,
    onAcPower: true,
    userForegroundActive: false,
    activeWorkers: 0,
  }
  const quotas = []
  const backlog = {
    activeGoals: 0,
    openQuestions: 0,
    unresolvedConflicts: 0,
    nearDuplicateTopics: 0,
    pendingDreamTurns: 0,
    activeProjects: 0,
  }
  const policy = { autonomy: 'suggest', maxWorkers: 4 }

  if (hasExpiringSurplus) {
    const isDelegationWindow =
      surplusSignals.has('until_hour') ||
      surplusSignals.has('overnight') ||
      surplusSignals.has('going_to_sleep') ||
      surplusSignals.has('leave_running') ||
      surplusSignals.has('keep_going')

    const isExplicitReset =
      surplusSignals.has('reset_expire') ||
      surplusSignals.has('weekly_usage') ||
      surplusSignals.has('quota') ||
      surplusSignals.has('remaining')

    quotas.push({
      engineId: 'subscription-weekly',
      label: 'Weekly Subscription Allowance',
      usedRatio: isExplicitReset ? 0.2 : 0.22,
      windowStartMs: effectiveNowMs - 6 * DAY_MS,
      resetsAtMs: effectiveNowMs + (isExplicitReset ? 16 * HOUR_MS : 20 * HOUR_MS),
      perishable: true,
      isPaidCredit: false,
    })

    backlog.activeGoals = isDelegationWindow ? 3 : 2
    backlog.openQuestions = 2
    backlog.unresolvedConflicts = 1
    backlog.nearDuplicateTopics = 1
    backlog.pendingDreamTurns = isDelegationWindow ? 4 : 2
    backlog.activeProjects = 1
  }

  if (hasOverconsumption) {
    if (overSignals.has('cpu')) telemetry.cpuPct = Math.max(telemetry.cpuPct, 88)
    if (overSignals.has('ram_memory')) telemetry.memUsedRatio = Math.max(telemetry.memUsedRatio, 0.89)
    if (overSignals.has('disk_capacity')) telemetry.diskFreeGb = Math.min(telemetry.diskFreeGb, 4.5)
    if (overSignals.has('battery_lid')) {
      telemetry.onAcPower = false
      telemetry.batteryPct = Math.min(telemetry.batteryPct, 22)
    }
    if (overSignals.has('crash')) {
      telemetry.cpuPct = Math.max(telemetry.cpuPct, 92)
      telemetry.memUsedRatio = Math.max(telemetry.memUsedRatio, 0.92)
      telemetry.activeWorkers = Math.max(telemetry.activeWorkers, 5)
    }
    if (overSignals.has('worker_parallel')) {
      telemetry.activeWorkers = Math.max(telemetry.activeWorkers, 6)
      telemetry.cpuPct = Math.max(telemetry.cpuPct, 78)
    }
    if (overSignals.has('background_foreground')) {
      telemetry.userForegroundActive = true
    }
    if (overSignals.has('slow_heavy')) {
      telemetry.cpuPct = Math.max(telemetry.cpuPct, 82)
      telemetry.memUsedRatio = Math.max(telemetry.memUsedRatio, 0.84)
    }
    if (overSignals.has('cost_credit_token')) {
      quotas.push({
        engineId: 'paid-credit',
        label: 'Paid API Credit',
        usedRatio: 0.82,
        perishable: false,
        isPaidCredit: true,
      })
    }
    // Fallback if overconsumption category was set with an unrecognized signal key
    if (overSignals.size === 0) {
      telemetry.cpuPct = Math.max(telemetry.cpuPct, 85)
      telemetry.memUsedRatio = Math.max(telemetry.memUsedRatio, 0.85)
    }
  }

  const scenarioKind =
    hasOverconsumption && hasExpiringSurplus
      ? 'physical_veto_collision'
      : hasOverconsumption
        ? 'overconsumption_or_constraint'
        : hasExpiringSurplus
          ? 'expiring_surplus_or_delegation'
          : 'neutral'

  return {
    scenarioKind,
    hasOverconsumption,
    hasExpiringSurplus,
    overSignals: [...overSignals].sort(),
    surplusSignals: [...surplusSignals].sort(),
    evaluationInput: {
      telemetry,
      quotas,
      backlog,
      policy,
      nowMs: effectiveNowMs,
    },
  }
}

const BYTES_PER_GIB = 1024 * 1024 * 1024
const MINUTE_MS = 60 * 1000
const DEFAULT_LIVE_QUOTA_MAX_AGE_MS = 15 * MINUTE_MS
const DEFAULT_DARWIN_VMSTAT_CACHE_MS = 5000
const DARWIN_VMSTAT_TIMEOUT_MS = 800
const LOCAL_QUOTA_STORE_FILE = 'resource-quotas.json'
const LOCAL_QUOTA_STORE_VERSION = 1
const MAX_LOCAL_QUOTA_WINDOWS = 32
const QUOTA_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const QUOTA_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/
const SECRET_VALUE_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY|(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/@:]{1,128}:[^\s/@]{1,256}@|\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bAIza[0-9A-Za-z_-]{20,}|\bya29\.[A-Za-z0-9._-]{16,}|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})|\bxox[abprs]-[A-Za-z0-9-]{10,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}|\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}|\b(?:api[_-]?key|access[_-]?token|token|secret|password|passwd)[ \t]{0,4}[:=][ \t]{0,4}\S+|(?:비밀번호|패스워드|비번|암호|인증번호|토큰|인증[ \t]?키|api[ \t]?키)[ \t]{0,4}[:=][ \t]{0,4}\S+/i
const QUOTA_BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi
function containsSecretValue(value) {
  if (typeof value !== 'string' || !value) return false
  const text = /[^\x00-\x7f]/.test(value) ? value.normalize('NFC') : value
  if (SECRET_VALUE_RE.test(text)) return true
  QUOTA_BASIC_AUTH_RE.lastIndex = 0
  for (let m; (m = QUOTA_BASIC_AUTH_RE.exec(text)) !== null; ) {
    const tok = m[1]
    if (/^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) || (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)))) {
      return true
    }
  }
  return false
}
function safeQuotaSlice(text, max) {
  if (text.length <= max) return text
  let end = max
  if (end > 0 && end < text.length) {
    const hi = text.charCodeAt(end - 1), lo = text.charCodeAt(end)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end--
  }
  return text.slice(0, end)
}
const FORBIDDEN_QUOTA_KEY_RE = /secret|token|apikey|api_key|password|passwd|auth|email|cookie|credential/i
const ALLOWED_LOCAL_QUOTA_KEYS = new Set([
  'id',
  'engineId',
  'provider',
  'window',
  'label',
  'remainingPct',
  'remainingRatio',
  'usedPct',
  'usedRatio',
  'resetsAt',
  'resetAt',
  'resetsAtMs',
  'windowStartAt',
  'windowStartMs',
  'windowMinutes',
  'isExpiring',
  'perishable',
  'isPaidCredit',
])

const darwinVmStatCacheByExec = new WeakMap()
const defaultDarwinVmStatCacheKey = Object.freeze({ kind: 'default-vm-stat' })

/**
 * Pure parser for macOS `vm_stat` output.
 * Computes active + wired + occupied-by-compressor pages while excluding
 * purgeable pages and inactive/speculative file cache so healthy macOS hosts
 * are not falsely pegged near 98% memory usage.
 */
export function parseDarwinVmStat(text, totalBytes) {
  if (typeof text !== 'string' || !text.trim()) return null
  if (typeof totalBytes !== 'number' || !Number.isFinite(totalBytes) || totalBytes <= 0) return null

  const pageSizeMatch = /page size of\s+(\d+)\s+bytes/i.exec(text)
  if (!pageSizeMatch) return null
  const pageSize = Number(pageSizeMatch[1])
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) return null

  const counters = new Map()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const sep = line.indexOf(':')
    if (sep <= 0) continue
    const key = line.slice(0, sep).replace(/^["']|["']$/g, '').trim().toLowerCase()
    const valRaw = line.slice(sep + 1).trim().replace(/\.$/, '').trim()
    if (!/^\d+$/.test(valRaw)) continue
    const count = Number(valRaw)
    if (Number.isSafeInteger(count) && count >= 0) {
      counters.set(key, count)
    }
  }

  if (!counters.has('pages active') || !counters.has('pages wired down')) return null

  const pagesActive = counters.get('pages active')
  const pagesWired = counters.get('pages wired down')
  const pagesCompressor = counters.get('pages occupied by compressor') ?? 0
  const pagesPurgeable = counters.get('pages purgeable') ?? 0
  const pagesInactive = counters.get('pages inactive') ?? 0
  const pagesSpeculative = counters.get('pages speculative') ?? 0
  const pagesFree = counters.get('pages free') ?? 0

  // Exclude purgeable pages from active count and exclude inactive/speculative file cache.
  const activeNonPurgeablePages = Math.max(0, pagesActive - pagesPurgeable)
  const usedPages = Math.max(0, activeNonPurgeablePages + pagesWired + pagesCompressor)
  const usedBytes = Math.min(totalBytes, usedPages * pageSize)
  const memUsedRatio = round4(clamp01(usedBytes / totalBytes))

  return {
    pageSize,
    totalBytes,
    usedBytes,
    memUsedRatio,
    basis: 'macos-vm-stat-active',
    pages: {
      active: pagesActive,
      wired: pagesWired,
      occupiedByCompressor: pagesCompressor,
      purgeable: pagesPurgeable,
      inactive: pagesInactive,
      speculative: pagesSpeculative,
      free: pagesFree,
    },
  }
}

/**
 * Cached sync-safe reader for macOS active memory ratio via `/usr/bin/vm_stat`.
 * Returns null safely on non-macOS platforms or when `vm_stat` cannot be read.
 */
export function sampleDarwinActiveMemoryRatio({
  execFileSyncImpl = execFileSync,
  totalBytes = null,
  cacheMs = DEFAULT_DARWIN_VMSTAT_CACHE_MS,
  platform = process.platform,
  now = () => Date.now(),
  resetCache = false,
} = {}) {
  if (platform !== 'darwin') return null
  if (typeof execFileSyncImpl !== 'function') return null

  let effectiveTotalBytes = totalBytes
  if (typeof effectiveTotalBytes !== 'number' || !Number.isFinite(effectiveTotalBytes) || effectiveTotalBytes <= 0) {
    try { effectiveTotalBytes = os.totalmem() } catch { effectiveTotalBytes = 0 }
  }
  if (!Number.isFinite(effectiveTotalBytes) || effectiveTotalBytes <= 0) return null

  const effectiveCacheMs = typeof cacheMs === 'number' && Number.isFinite(cacheMs) && cacheMs > 0 ? cacheMs : 0
  const nowMs = (() => {
    const raw = resolveOptionValue(now)
    return Number.isFinite(raw) ? raw : Date.now()
  })()

  const cacheKey = execFileSyncImpl === execFileSync ? defaultDarwinVmStatCacheKey : execFileSyncImpl
  if (resetCache) {
    darwinVmStatCacheByExec.delete(cacheKey)
  } else if (effectiveCacheMs > 0) {
    const cachedEntry = darwinVmStatCacheByExec.get(cacheKey)
    if (
      cachedEntry &&
      cachedEntry.totalBytes === effectiveTotalBytes &&
      nowMs - cachedEntry.atMs >= 0 &&
      nowMs - cachedEntry.atMs < effectiveCacheMs
    ) {
      return {
        ...cachedEntry.value,
        pages: { ...cachedEntry.value.pages },
        cached: true,
      }
    }
  }

  let output = ''
  try {
    const raw = execFileSyncImpl('/usr/bin/vm_stat', [], {
      encoding: 'utf8',
      timeout: DARWIN_VMSTAT_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    })
    output = Buffer.isBuffer(raw) ? raw.toString('utf8') : typeof raw === 'string' ? raw : ''
  } catch {
    return null
  }

  const parsed = parseDarwinVmStat(output, effectiveTotalBytes)
  if (!parsed) return null

  if (effectiveCacheMs > 0) {
    darwinVmStatCacheByExec.set(cacheKey, {
      atMs: nowMs,
      totalBytes: effectiveTotalBytes,
      value: parsed,
    })
  } else {
    darwinVmStatCacheByExec.delete(cacheKey)
  }

  return {
    ...parsed,
    pages: { ...parsed.pages },
    cached: false,
  }
}

function canonicalQuotaWindowName(raw) {
  const key = normalizedKey(raw)
  if (!key) return 'weekly'
  if (key === '5h' || key === '5hr' || key === '5hours' || key === 'fivehour' || key === 'five_hour' || key === 'five-hour') return '5h'
  if (key === 'daily' || key === 'day' || key === '1d' || key === '24h') return 'daily'
  if (key === 'weekly' || key === 'week' || key === '7d') return 'weekly'
  if (key === 'monthly' || key === 'month' || key === '30d') return 'monthly'
  return key
}

function defaultWindowMinutesForName(windowName) {
  if (windowName === '5h') return 5 * 60
  if (windowName === 'daily') return 24 * 60
  if (windowName === 'weekly') return 7 * 24 * 60
  if (windowName === 'monthly') return 30 * 24 * 60
  return null
}

function defaultLocalQuotaLabel(provider, windowName) {
  const providerTitle =
    provider === 'claude'
      ? 'Claude'
      : provider === 'codex'
        ? 'Codex'
        : provider === 'antigravity'
          ? 'Antigravity'
          : provider === 'gemini'
            ? 'Gemini'
            : provider
  const windowLabel =
    windowName === 'weekly'
      ? '주간 한도'
      : windowName === 'daily'
        ? '일간 한도'
        : windowName === '5h'
          ? '5시간 한도'
          : windowName === 'monthly'
            ? '월간 한도'
            : `${windowName} 한도`
  return `${providerTitle} ${windowLabel}`
}

function parseEpochTimestampInput(value, fieldName) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1e11 || value > 8.64e15) {
      return { ok: false, error: `${fieldName} must be a valid epoch timestamp in milliseconds` }
    }
    return { ok: true, value: Math.round(value) }
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return { ok: true, value: null }
    if (CONTROL_CHAR_RE.test(trimmed)) {
      return { ok: false, error: `${fieldName} must not contain control characters` }
    }
    if (containsSecretValue(trimmed) || containsEmailAddress(trimmed)) {
      return { ok: false, error: `${fieldName} must not contain secrets or email addresses` }
    }
    const parsed = Date.parse(trimmed)
    if (!Number.isFinite(parsed) || parsed < 1e11 || parsed > 8.64e15) {
      return { ok: false, error: `${fieldName} must be a valid ISO-8601 date or epoch ms` }
    }
    return { ok: true, value: Math.round(parsed) }
  }
  return { ok: false, error: `${fieldName} must be an ISO-8601 string or epoch ms` }
}

function quotaValidationError(message, details = null) {
  const err = new Error(message)
  err.code = 'INVALID_QUOTA_WINDOW'
  err.httpStatus = 400
  if (details) err.details = details
  return err
}

function validateLocalQuotaWindowRecord(raw, { nowMs }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Quota window must be a JSON object' }
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_QUOTA_KEY_RE.test(key)) {
      return { ok: false, error: `Sensitive field '${key}' is not allowed in local quota windows` }
    }
    if (!ALLOWED_LOCAL_QUOTA_KEYS.has(key)) {
      return { ok: false, error: `Unknown field '${key}' in quota window` }
    }
  }

  if (typeof raw.provider !== 'string' || !raw.provider.trim()) {
    return { ok: false, error: 'provider is required (e.g. claude, antigravity, codex)' }
  }
  const provider = raw.provider.trim().toLowerCase()
  if (containsSecretValue(provider) || containsEmailAddress(provider) || !QUOTA_SLUG_RE.test(provider)) {
    return { ok: false, error: 'provider must be a safe lowercase identifier (1-32 chars: a-z, 0-9, ., _, -)' }
  }

  let windowName = 'weekly'
  if (raw.window !== undefined && raw.window !== null && raw.window !== '') {
    if (typeof raw.window !== 'string') {
      return { ok: false, error: 'window must be a string (e.g. weekly, daily, 5h)' }
    }
    windowName = canonicalQuotaWindowName(raw.window)
    if (containsSecretValue(windowName) || containsEmailAddress(windowName) || !QUOTA_SLUG_RE.test(windowName)) {
      return { ok: false, error: 'window must be a safe identifier (1-32 chars: a-z, 0-9, ., _, -)' }
    }
  }

  const rawId = raw.id ?? raw.engineId
  let id = `${provider}-${windowName}`
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    if (typeof rawId !== 'string') {
      return { ok: false, error: 'id must be a string' }
    }
    id = rawId.trim().toLowerCase()
  }
  if (containsSecretValue(id) || containsEmailAddress(id) || !QUOTA_ID_RE.test(id)) {
    return { ok: false, error: 'id must match ^[a-z0-9][a-z0-9._-]{0,63}$' }
  }

  let label = defaultLocalQuotaLabel(provider, windowName)
  if (raw.label !== undefined && raw.label !== null && raw.label !== '') {
    if (typeof raw.label !== 'string') {
      return { ok: false, error: 'label must be a string' }
    }
    if (containsSecretValue(raw.label) || containsEmailAddress(raw.label)) {
      return { ok: false, error: 'label must not contain secrets or email addresses' }
    }
    const cleaned = safeQuotaSlice(raw.label.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\u2014/g, ', ').replace(/\s+/g, ' ').trim(), 64)
    if (cleaned) label = cleaned
  }

  let usedRatio = null
  const hasRemainingPct = raw.remainingPct !== undefined && raw.remainingPct !== null
  const hasRemainingRatio = raw.remainingRatio !== undefined && raw.remainingRatio !== null
  const hasUsedPct = raw.usedPct !== undefined && raw.usedPct !== null
  const hasUsedRatio = raw.usedRatio !== undefined && raw.usedRatio !== null

  if (!hasRemainingPct && !hasRemainingRatio && !hasUsedPct && !hasUsedRatio) {
    return { ok: false, error: 'Provide remainingPct (0-100), remainingRatio (0-1), usedPct (0-100), or usedRatio (0-1)' }
  }
  if (hasRemainingPct) {
    if (typeof raw.remainingPct !== 'number' || !Number.isFinite(raw.remainingPct) || raw.remainingPct < 0 || raw.remainingPct > 100) {
      return { ok: false, error: 'remainingPct must be a number between 0 and 100' }
    }
    usedRatio = round4(clamp01(1 - raw.remainingPct / 100))
  } else if (hasRemainingRatio) {
    if (typeof raw.remainingRatio !== 'number' || !Number.isFinite(raw.remainingRatio) || raw.remainingRatio < 0 || raw.remainingRatio > 1) {
      return { ok: false, error: 'remainingRatio must be a number between 0 and 1' }
    }
    usedRatio = round4(clamp01(1 - raw.remainingRatio))
  } else if (hasUsedPct) {
    if (typeof raw.usedPct !== 'number' || !Number.isFinite(raw.usedPct) || raw.usedPct < 0 || raw.usedPct > 100) {
      return { ok: false, error: 'usedPct must be a number between 0 and 100' }
    }
    usedRatio = round4(clamp01(raw.usedPct / 100))
  } else {
    if (typeof raw.usedRatio !== 'number' || !Number.isFinite(raw.usedRatio) || raw.usedRatio < 0 || raw.usedRatio > 1) {
      return { ok: false, error: 'usedRatio must be a number between 0 and 1' }
    }
    usedRatio = round4(clamp01(raw.usedRatio))
  }
  const remainingRatio = round4(1 - usedRatio)
  const remainingPct = Math.round(remainingRatio * 1000) / 10

  const resetSource = raw.resetsAtMs ?? raw.resetsAt ?? raw.resetAt
  const parsedReset = parseEpochTimestampInput(resetSource, 'resetAt')
  if (!parsedReset.ok) return parsedReset
  const resetsAtMs = parsedReset.value

  let windowMinutes = defaultWindowMinutesForName(windowName)
  if (raw.windowMinutes !== undefined && raw.windowMinutes !== null) {
    if (!Number.isInteger(raw.windowMinutes) || raw.windowMinutes < 1 || raw.windowMinutes > 525600) {
      return { ok: false, error: 'windowMinutes must be an integer between 1 and 525600' }
    }
    windowMinutes = raw.windowMinutes
  }

  const startSource = raw.windowStartMs ?? raw.windowStartAt
  const parsedStart = parseEpochTimestampInput(startSource, 'windowStartAt')
  if (!parsedStart.ok) return parsedStart
  let windowStartMs = parsedStart.value
  if (windowStartMs !== null && resetsAtMs !== null && windowStartMs >= resetsAtMs) {
    return { ok: false, error: 'windowStartAt must be earlier than resetAt' }
  }
  if (windowStartMs === null && resetsAtMs !== null && windowMinutes !== null) {
    const derivedStart = resetsAtMs - windowMinutes * MINUTE_MS
    if (derivedStart >= 1e11) windowStartMs = derivedStart
  }

  if (raw.isPaidCredit !== undefined && typeof raw.isPaidCredit !== 'boolean') {
    return { ok: false, error: 'isPaidCredit must be a boolean' }
  }
  if (raw.isExpiring !== undefined && typeof raw.isExpiring !== 'boolean') {
    return { ok: false, error: 'isExpiring must be a boolean' }
  }
  if (raw.perishable !== undefined && typeof raw.perishable !== 'boolean') {
    return { ok: false, error: 'perishable must be a boolean' }
  }

  const isPaidCredit = raw.isPaidCredit === true
  const requestedExpiring = raw.isExpiring !== undefined ? raw.isExpiring : raw.perishable !== undefined ? raw.perishable : true
  // Zero Paid-Credit Harvest invariant: paid credits or windows without resetAt are never perishable.
  const perishable = !isPaidCredit && resetsAtMs !== null && requestedExpiring === true

  return {
    ok: true,
    record: {
      id,
      engineId: id,
      provider,
      window: windowName,
      label,
      usedRatio,
      remainingRatio,
      remainingPct,
      ...(windowStartMs !== null ? { windowStartMs } : {}),
      ...(resetsAtMs !== null ? { resetsAtMs, resetsAt: new Date(resetsAtMs).toISOString() } : { resetsAt: null }),
      ...(windowMinutes !== null ? { windowMinutes } : {}),
      isExpiring: perishable,
      perishable,
      isPaidCredit,
      source: 'local-user',
      updatedAt: toSafeIsoString(nowMs) ?? new Date().toISOString(),
    },
  }
}

function ensureSafeQuotaDir(dir, { create = false } = {}) {
  const cleanDir = path.resolve(dir)
  if (hasSymlinkAncestorSync(cleanDir)) {
    throw Object.assign(new Error('Local quota store directory must not have a symbolic link ancestor'), { code: 'INVALID_DATA_DIR' })
  }
  let existing = null
  try { existing = lstatSync(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    throw Object.assign(new Error('Local quota store directory must not be a symbolic link'), { code: 'INVALID_DATA_DIR' })
  }
  if (!existing) {
    if (!create) return null
    mkdirSync(cleanDir, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(cleanDir)) {
      throw Object.assign(new Error('Local quota store directory must not have a symbolic link ancestor'), { code: 'INVALID_DATA_DIR' })
    }
    const created = lstatSync(cleanDir)
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw Object.assign(new Error('Local quota store directory must not be a symbolic link'), { code: 'INVALID_DATA_DIR' })
    }
  }
  return cleanDir
}

function writePrivateJsonAtomic(filePath, payload) {
  const dir = ensureSafeQuotaDir(path.dirname(filePath), { create: true })
  const safeTarget = path.join(dir, path.basename(filePath))
  const tmpPath = path.join(dir, `.${path.basename(safeTarget)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`)
  const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW || 0)
  let fd = null
  try {
    fd = openSync(tmpPath, flags, 0o600)
    const body = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    let offset = 0
    while (offset < body.length) {
      offset += writeSync(fd, body, offset, body.length - offset)
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    try { chmodSync(tmpPath, 0o600) } catch {}
    renameSync(tmpPath, safeTarget)
    try { chmodSync(safeTarget, 0o600) } catch {}
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
    try { unlinkSync(tmpPath) } catch {}
    throw error
  }
}

/**
 * Local 0600 JSON store for user-configured quota reset windows (e.g. Claude /
 * Antigravity / Codex plan remaining % + resetAt + isExpiring).
 * Writes atomically via temp+rename, enforces strict schema validation, and
 * rejects secrets, keys, and email addresses.
 */
export function createLocalQuotaWindowStore({ dataDir, now = () => Date.now() } = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim() || dataDir.includes('\0')) {
    throw new TypeError('dataDir is required for createLocalQuotaWindowStore')
  }
  const cleanDataDir = path.resolve(dataDir)
  ensureSafeQuotaDir(cleanDataDir, { create: false })
  const filePath = path.join(cleanDataDir, LOCAL_QUOTA_STORE_FILE)

  function currentNowMs() {
    const raw = resolveOptionValue(now)
    return isValidEpochMs(raw) ? raw : Date.now()
  }

  function loadFromDisk() {
    let rawText
    try {
      if (!ensureSafeQuotaDir(cleanDataDir, { create: false })) return []
      const stat = lstatSync(filePath)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 256 * 1024) return []
      rawText = readFileSync(filePath, 'utf8')
    } catch {
      return []
    }
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return []
    }
    const items = Array.isArray(parsed?.quotas) ? parsed.quotas : Array.isArray(parsed) ? parsed : []
    const validated = []
    const seenIds = new Set()
    const seenKeys = new Set()
    const nowMs = currentNowMs()
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const stripped = {}
      const hasCanonicalUsedRatio =
        Object.hasOwn(item, 'usedRatio') &&
        typeof item.usedRatio === 'number' &&
        Number.isFinite(item.usedRatio) &&
        item.usedRatio >= 0 &&
        item.usedRatio <= 1
      for (const key of ALLOWED_LOCAL_QUOTA_KEYS) {
        if (!Object.hasOwn(item, key)) continue
        // Preserve full 4-decimal usedRatio precision instead of re-deriving from 1-decimal remainingPct.
        if (hasCanonicalUsedRatio && (key === 'remainingPct' || key === 'remainingRatio' || key === 'usedPct')) continue
        stripped[key] = item[key]
      }
      const checked = validateLocalQuotaWindowRecord(stripped, { nowMs })
      if (!checked.ok) continue
      const parsedUpdatedAt = normalizeIsoTimestamp(item.updatedAt)
      const rec = {
        ...checked.record,
        ...(parsedUpdatedAt ? { updatedAt: parsedUpdatedAt } : {}),
      }
      const keySig = `${rec.provider}:${rec.window}`
      if (seenIds.has(rec.id) || seenKeys.has(keySig)) continue
      seenIds.add(rec.id)
      seenKeys.add(keySig)
      validated.push(rec)
      if (validated.length >= MAX_LOCAL_QUOTA_WINDOWS) break
    }
    return validated
  }

  function saveToDisk(records, nowMs) {
    writePrivateJsonAtomic(filePath, {
      version: LOCAL_QUOTA_STORE_VERSION,
      updatedAt: new Date(nowMs).toISOString(),
      quotas: records,
    })
  }

  function list() {
    return loadFromDisk().map(item => ({ ...item }))
  }

  function upsert(input, { replace = false } = {}) {
    const nowMs = currentNowMs()
    let rawList = null
    let effectiveReplace = replace === true

    if (Array.isArray(input)) {
      rawList = input
    } else if (input && typeof input === 'object') {
      if (Object.hasOwn(input, 'quotas')) {
        if (!Array.isArray(input.quotas)) {
          throw quotaValidationError('quotas must be an array of quota window objects')
        }
        for (const key of Object.keys(input)) {
          if (key !== 'quotas' && key !== 'replace') {
            throw quotaValidationError(`Unknown envelope field '${key}'`)
          }
        }
        if (input.replace !== undefined && typeof input.replace !== 'boolean') {
          throw quotaValidationError('replace must be a boolean')
        }
        rawList = input.quotas
        effectiveReplace = effectiveReplace || input.replace === true
      } else if (Object.hasOwn(input, 'quota')) {
        for (const key of Object.keys(input)) {
          if (key !== 'quota') {
            throw quotaValidationError(`Unknown envelope field '${key}'`)
          }
        }
        rawList = [input.quota]
      } else {
        rawList = [input]
      }
    } else {
      throw quotaValidationError('Expected a quota window object or { quotas: [...] }')
    }

    if (rawList.length > MAX_LOCAL_QUOTA_WINDOWS) {
      throw quotaValidationError(`At most ${MAX_LOCAL_QUOTA_WINDOWS} local quota windows are allowed`)
    }
    if (!effectiveReplace && rawList.length === 0) {
      throw quotaValidationError('At least one quota window is required unless replace: true')
    }

    const errors = []
    const incoming = []
    for (let i = 0; i < rawList.length; i++) {
      const checked = validateLocalQuotaWindowRecord(rawList[i], { nowMs })
      if (!checked.ok) {
        errors.push(`quotas[${i}]: ${checked.error}`)
      } else {
        incoming.push(checked.record)
      }
    }
    if (errors.length > 0) {
      throw quotaValidationError(errors[0], errors)
    }

    const existing = effectiveReplace ? [] : loadFromDisk()
    const next = existing.map(item => ({ ...item }))
    const upsertedIds = []

    for (const rec of incoming) {
      const keySig = `${rec.provider}:${rec.window}`
      const matchIndices = []
      for (let idx = 0; idx < next.length; idx++) {
        if (next[idx].id === rec.id || `${next[idx].provider}:${next[idx].window}` === keySig) {
          matchIndices.push(idx)
        }
      }
      if (matchIndices.length > 0) {
        next[matchIndices[0]] = rec
        for (let k = matchIndices.length - 1; k >= 1; k--) {
          next.splice(matchIndices[k], 1)
        }
      } else {
        next.push(rec)
      }
      upsertedIds.push(rec.id)
    }

    if (next.length > MAX_LOCAL_QUOTA_WINDOWS) {
      throw quotaValidationError(`Total stored quota windows would exceed limit (${MAX_LOCAL_QUOTA_WINDOWS})`)
    }

    saveToDisk(next, nowMs)
    return {
      ok: true,
      quotas: next.map(item => ({ ...item })),
      upsertedIds,
    }
  }

  function remove(rawId) {
    const id = typeof rawId === 'string' ? rawId.trim().toLowerCase() : ''
    if (!QUOTA_ID_RE.test(id)) {
      const err = new Error('Invalid quota window id')
      err.code = 'INVALID_QUOTA_ID'
      err.httpStatus = 400
      throw err
    }
    const existing = loadFromDisk()
    const next = existing.filter(item => item.id !== id)
    const deleted = next.length !== existing.length
    if (deleted) {
      saveToDisk(next, currentNowMs())
    }
    return {
      ok: true,
      id,
      deleted,
      quotas: next.map(item => ({ ...item })),
    }
  }

  function clear() {
    saveToDisk([], currentNowMs())
    return { ok: true, quotas: [] }
  }

  return {
    filePath,
    list,
    upsert,
    remove,
    clear,
  }
}
const PAID_AUTH_MODES = new Set(['apikey', 'api_key', 'api-key', 'console'])
const CREDIT_DEPLETED_TYPES = new Set([
  'workspace_owner_credits_depleted',
  'workspace_member_credits_depleted',
])
const PROHIBITED_ONTOLOGY_STATES = new Set(['prohibited', 'forbidden', 'do_not_remember'])
const INACTIVE_ONTOLOGY_STATUSES = new Set([
  'completed',
  'cancelled',
  'canceled',
  'retracted',
  'superseded',
  'done',
  'resolved',
  'closed',
  'archived',
  'trashed',
  'deleted',
])

function resolveOptionValue(option) {
  if (typeof option === 'function') {
    try { return option() } catch { return null }
  }
  return option
}

function normalizedKey(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : ''
}

function isProhibitedOntologyItem(item) {
  return Boolean(
    item &&
      typeof item === 'object' &&
      (item.prohibited === true ||
        item.forbidden === true ||
        item.doNotRemember === true ||
        PROHIBITED_ONTOLOGY_STATES.has(normalizedKey(item.status)) ||
        PROHIBITED_ONTOLOGY_STATES.has(normalizedKey(item.memoryPolicy)) ||
        PROHIBITED_ONTOLOGY_STATES.has(normalizedKey(item.type)) ||
        PROHIBITED_ONTOLOGY_STATES.has(normalizedKey(item.kind)))
  )
}

function isInactiveOntologyNode(node) {
  if (!node || typeof node !== 'object') return true
  if (typeof node.supersededBy === 'string' && node.supersededBy.trim()) return true
  if (node.trashed === true || node.archived === true || node.resolved === true) return true
  const status = normalizedKey(node.status)
  if (status && INACTIVE_ONTOLOGY_STATUSES.has(status)) return true
  return false
}

function codexWindowDescriptor(position, windowMinutes) {
  if (windowMinutes === 7 * 24 * 60) return { id: 'codex-weekly', provider: 'codex', window: 'weekly', label: 'Codex 주간 한도' }
  if (windowMinutes === 5 * 60) return { id: 'codex-5h', provider: 'codex', window: '5h', label: 'Codex 5시간 한도' }
  if (windowMinutes === 24 * 60) return { id: 'codex-daily', provider: 'codex', window: 'daily', label: 'Codex 일간 한도' }
  if (windowMinutes === 30 * 24 * 60) return { id: 'codex-monthly', provider: 'codex', window: 'monthly', label: 'Codex 월간 한도' }
  return {
    id: position === 'secondary' ? 'codex-secondary' : 'codex-primary',
    provider: 'codex',
    window: position === 'secondary' ? 'secondary' : 'primary',
    label: position === 'secondary' ? 'Codex 보조 한도' : 'Codex 기본 한도',
  }
}

function claudeWindowDescriptor(windowName, windowMinutes, index) {
  const key = canonicalQuotaWindowName(windowName)
  if (key === 'weekly' || windowMinutes === 7 * 24 * 60) return { id: 'claude-weekly', provider: 'claude', window: 'weekly', label: 'Claude 주간 한도' }
  if (key === '5h' || windowMinutes === 5 * 60) return { id: 'claude-5h', provider: 'claude', window: '5h', label: 'Claude 5시간 한도' }
  if (key === 'daily' || windowMinutes === 24 * 60) return { id: 'claude-daily', provider: 'claude', window: 'daily', label: 'Claude 일간 한도' }
  const suffix = sanitizeEngineId(key || `window-${index + 1}`, index)
  return { id: `claude-${suffix}`, provider: 'claude', window: suffix, label: 'Claude 한도' }
}

function quotaProviderWindowKey(entry) {
  if (!entry || typeof entry !== 'object') return null
  const provider = typeof entry.provider === 'string' && entry.provider.trim() ? entry.provider.trim().toLowerCase() : null
  const win = typeof entry.window === 'string' && entry.window.trim() ? canonicalQuotaWindowName(entry.window) : null
  if (provider && win) return `${provider}:${win}`
  if (typeof entry.engineId === 'string' && entry.engineId.includes('-')) {
    const idx = entry.engineId.indexOf('-')
    const p = entry.engineId.slice(0, idx).trim().toLowerCase()
    const w = canonicalQuotaWindowName(entry.engineId.slice(idx + 1))
    if (p && w) return `${p}:${w}`
  }
  return null
}

function isLiveQuotaFresh(observedAt, { nowMs, liveMaxAgeMs, stale = false }) {
  if (stale === true) return false
  if (observedAt == null || observedAt === '') return true
  let observedMs = null
  if (typeof observedAt === 'number') {
    if (!isValidEpochMs(observedAt)) return false
    observedMs = observedAt
  } else if (typeof observedAt === 'string') {
    const trimmed = observedAt.trim()
    if (!trimmed) return true
    if (!CONTROL_CHAR_RE.test(trimmed)) {
      const parsed = Date.parse(trimmed)
      if (isValidEpochMs(parsed)) observedMs = parsed
    }
  }
  if (observedMs === null) return false
  if (!Number.isFinite(nowMs)) return true
  const ageMs = nowMs - observedMs
  return ageMs <= liveMaxAgeMs
}

function sanitizeQuotaEntry(entry, index) {
  if (!entry || typeof entry !== 'object') return null
  const usedRatio = quotaUsedRatio(entry)
  if (usedRatio === null) return null
  const isPaidCredit = entry.isPaidCredit === true
  const resetsAtMs = isValidEpochMs(entry.resetsAtMs) ? Math.round(entry.resetsAtMs) : null
  const windowStartMs = isValidEpochMs(entry.windowStartMs) ? Math.round(entry.windowStartMs) : null
  const perishable = entry.perishable === true && !isPaidCredit && resetsAtMs !== null
  const engineId = sanitizeEngineId(entry.engineId ?? entry.id, index)
  const rawLabel = typeof entry.label === 'string'
    ? safeQuotaSlice(stripEmailAddresses(entry.label.replace(/[\r\n\0]+/g, ' ')).replace(/\s+/g, ' ').trim(), 80)
    : ''
  const provider = typeof entry.provider === 'string' && entry.provider.trim() ? entry.provider.trim().toLowerCase() : null
  const windowName = typeof entry.window === 'string' && entry.window.trim() ? canonicalQuotaWindowName(entry.window) : null
  const source = entry.source === 'live' || entry.source === 'local-user' ? entry.source : null
  return {
    engineId,
    label: rawLabel || engineId,
    usedRatio: round4(usedRatio),
    ...(windowStartMs !== null ? { windowStartMs } : {}),
    ...(resetsAtMs !== null ? { resetsAtMs } : {}),
    perishable,
    isPaidCredit,
    ...(provider ? { provider } : {}),
    ...(windowName ? { window: windowName } : {}),
    ...(source ? { source } : {}),
  }
}

/**
 * Adapts a live systemResourceMonitor sample and bridge runtime activity into
 * the normalized telemetry input expected by evaluateResourceUtilization.
 * When `darwinMemory` (from `sampleDarwinActiveMemoryRatio`) is provided, uses
 * accurate macOS active+wired+compressed memory pressure and tags `memBasis: 'macos-vm-stat-active'`.
 */
export function extractBridgeTelemetry({
  sample,
  activeWorkers = 0,
  userForegroundActive = false,
  powerState = null,
  darwinMemory = null,
} = {}) {
  const src = sample && typeof sample === 'object' ? sample : {}
  const cpuPct =
    src.cpu?.status === 'ok' && typeof src.cpu.percent === 'number' && Number.isFinite(src.cpu.percent)
      ? src.cpu.percent
      : null

  let memUsedRatio = null
  let memBasis = null
  if (
    darwinMemory &&
    typeof darwinMemory === 'object' &&
    validReading(darwinMemory.memUsedRatio, 1)
  ) {
    memUsedRatio = round4(clamp01(darwinMemory.memUsedRatio))
    memBasis = 'macos-vm-stat-active'
  } else if (src.memory?.status === 'ok') {
    if (
      Number.isFinite(src.memory.totalBytes) && src.memory.totalBytes > 0 &&
      validReading(src.memory.usedBytes, src.memory.totalBytes)
    ) {
      memUsedRatio = round4(clamp01(src.memory.usedBytes / src.memory.totalBytes))
    } else if (validReading(src.memory.percent, 100)) {
      memUsedRatio = round4(clamp01(src.memory.percent / 100))
    }
    if (memUsedRatio !== null) {
      memBasis = src.memory.basis === 'macos-vm-stat-active' ? 'macos-vm-stat-active' : 'os-freemem'
    }
  }

  let diskFreeGb = null
  if (
    src.disk?.status === 'ok' &&
    Number.isFinite(src.disk.totalBytes) && src.disk.totalBytes > 0 &&
    validReading(src.disk.usedBytes, src.disk.totalBytes)
  ) {
    const freeBytes = Math.max(0, src.disk.totalBytes - src.disk.usedBytes)
    diskFreeGb = Math.round((freeBytes / BYTES_PER_GIB) * 100) / 100
  }

  const power = powerState && typeof powerState === 'object' ? powerState : {}
  const batteryPct = Math.min(100, nonNegNumber(power.batteryPct, 100))
  const onAcPower = power.onAcPower === false ? false : true

  return normalizeTelemetry({
    cpuPct,
    memUsedRatio,
    diskFreeGb,
    batteryPct,
    onAcPower,
    userForegroundActive: userForegroundActive === true,
    activeWorkers: Math.floor(nonNegNumber(activeWorkers, 0)),
    ...(memBasis ? { memBasis } : {}),
  })
}

/**
 * Extracts sanitized quota entries from live bridge engine usage snapshots and
 * merges persisted user-configured local quota windows (deduplicating by
 * provider+window key, with fresh live rateLimits taking precedence over local
 * entries). Never copies account emails, account IDs, or credential fields.
 */
export function extractBridgeQuotas({
  codexAuth = null,
  claudeEngine = null,
  localQuotas = null,
  extraQuotas = null,
  nowMs = null,
  liveMaxAgeMs = DEFAULT_LIVE_QUOTA_MAX_AGE_MS,
} = {}) {
  const effectiveNowMs = isValidEpochMs(nowMs) ? nowMs : Date.now()
  const effectiveMaxAgeMs =
    typeof liveMaxAgeMs === 'number' && Number.isFinite(liveMaxAgeMs) && liveMaxAgeMs >= 0
      ? liveMaxAgeMs
      : DEFAULT_LIVE_QUOTA_MAX_AGE_MS

  const quotas = []
  const keyMeta = new Map() // key -> { index, fresh }

  const pushLive = (entry, fresh) => {
    const sanitized = sanitizeQuotaEntry({ ...entry, source: 'live' }, quotas.length)
    if (!sanitized) return
    const key = quotaProviderWindowKey(sanitized)
    if (key && keyMeta.has(key)) {
      const prev = keyMeta.get(key)
      if (!prev.fresh && fresh) {
        quotas[prev.index] = sanitized
        keyMeta.set(key, { index: prev.index, fresh })
      }
      return
    }
    const idx = quotas.length
    quotas.push(sanitized)
    if (key) keyMeta.set(key, { index: idx, fresh })
  }

  if (codexAuth && typeof codexAuth === 'object' && codexAuth.isLoggedIn === true && codexAuth.rateLimits && typeof codexAuth.rateLimits === 'object') {
    const limits = codexAuth.rateLimits
    const isFresh = isLiveQuotaFresh(limits.observedAt, {
      nowMs: effectiveNowMs,
      liveMaxAgeMs: effectiveMaxAgeMs,
      stale: limits.stale === true,
    })
    const isPaidCredit =
      PAID_AUTH_MODES.has(normalizedKey(codexAuth.authMode)) ||
      CREDIT_DEPLETED_TYPES.has(normalizedKey(limits.reachedType))

    for (const position of ['primary', 'secondary']) {
      const win = limits[position]
      if (!win || typeof win !== 'object' || !Number.isFinite(win.usedPercent) || win.usedPercent < 0) continue
      const resetsAtMs = isValidEpochMs(win.resetsAt) ? Math.round(win.resetsAt) : null
      const windowMinutes = Number.isInteger(win.windowMinutes) && win.windowMinutes > 0 ? win.windowMinutes : null
      const windowStartMs = resetsAtMs !== null && windowMinutes !== null && isValidEpochMs(resetsAtMs - windowMinutes * MINUTE_MS)
        ? resetsAtMs - windowMinutes * MINUTE_MS
        : null
      const desc = codexWindowDescriptor(position, windowMinutes)
      pushLive(
        {
          engineId: desc.id,
          provider: desc.provider,
          window: desc.window,
          label: desc.label,
          usedRatio: clamp01(win.usedPercent / 100),
          windowStartMs,
          resetsAtMs,
          perishable: !isPaidCredit && resetsAtMs !== null,
          isPaidCredit,
        },
        isFresh
      )
    }
  }

  if (claudeEngine && typeof claudeEngine === 'object' && claudeEngine.usage && typeof claudeEngine.usage === 'object') {
    const usage = claudeEngine.usage
    const isFresh = isLiveQuotaFresh(usage.observedAt, {
      nowMs: effectiveNowMs,
      liveMaxAgeMs: effectiveMaxAgeMs,
      stale: usage.stale === true,
    })
    const billingKind = normalizedKey(usage.billing?.type ?? usage.billing?.kind ?? usage.billing)
    const isPaidCredit =
      usage.creditsRequired === true ||
      PAID_AUTH_MODES.has(normalizedKey(claudeEngine.auth?.authMethod)) ||
      billingKind === 'api' ||
      billingKind === 'credits'

    const windows = Array.isArray(usage.windows) ? usage.windows : []
    for (let i = 0; i < windows.length; i++) {
      const win = windows[i]
      if (!win || typeof win !== 'object' || !Number.isFinite(win.usedPercent) || win.usedPercent < 0) continue
      const resetsAtMs = isValidEpochMs(win.resetsAt) ? Math.round(win.resetsAt) : null
      const windowMinutes = Number.isInteger(win.windowMinutes) && win.windowMinutes > 0 ? win.windowMinutes : null
      const windowStartMs = resetsAtMs !== null && windowMinutes !== null && isValidEpochMs(resetsAtMs - windowMinutes * MINUTE_MS)
        ? resetsAtMs - windowMinutes * MINUTE_MS
        : null
      const desc = claudeWindowDescriptor(win.window, windowMinutes, i)
      pushLive(
        {
          engineId: desc.id,
          provider: desc.provider,
          window: desc.window,
          label: desc.label,
          usedRatio: clamp01(win.usedPercent / 100),
          windowStartMs,
          resetsAtMs,
          perishable: !isPaidCredit && resetsAtMs !== null,
          isPaidCredit,
        },
        isFresh
      )
    }
  }

  if (Array.isArray(localQuotas)) {
    for (let i = 0; i < localQuotas.length; i++) {
      const item = localQuotas[i]
      if (!item || typeof item !== 'object') continue
      const resetIsoSource = typeof item.resetsAt === 'string' ? item.resetsAt : (typeof item.resetAt === 'string' ? item.resetAt : null)
      const parsedReset = resetIsoSource && !CONTROL_CHAR_RE.test(resetIsoSource) ? Date.parse(resetIsoSource) : NaN
      const resetsAtMs = isValidEpochMs(item.resetsAtMs)
        ? Math.round(item.resetsAtMs)
        : isValidEpochMs(parsedReset)
          ? Math.round(parsedReset)
          : null
      const startIsoSource = typeof item.windowStartAt === 'string' ? item.windowStartAt : null
      const parsedStart = startIsoSource && !CONTROL_CHAR_RE.test(startIsoSource) ? Date.parse(startIsoSource) : NaN
      const rawWindowStartMs = isValidEpochMs(item.windowStartMs) && item.windowStartMs >= 1e11
        ? Math.round(item.windowStartMs)
        : isValidEpochMs(parsedStart) && parsedStart >= 1e11
          ? Math.round(parsedStart)
          : null
      const windowStartMs = rawWindowStartMs !== null && (resetsAtMs === null || rawWindowStartMs < resetsAtMs)
        ? rawWindowStartMs
        : null
      const usedRatio = quotaUsedRatio(item)
      const isPaidCredit = item.isPaidCredit === true
      const perishable = (item.perishable ?? item.isExpiring ?? true) === true && !isPaidCredit && resetsAtMs !== null
      const sanitized = sanitizeQuotaEntry(
        {
          engineId: item.engineId ?? item.id ?? `${item.provider || 'local'}-${item.window || i + 1}`,
          provider: item.provider,
          window: item.window,
          label: item.label,
          usedRatio,
          windowStartMs,
          resetsAtMs,
          perishable,
          isPaidCredit,
          source: 'local-user',
        },
        quotas.length
      )
      if (!sanitized) continue
      const key = quotaProviderWindowKey(sanitized)
      if (key && keyMeta.has(key)) {
        const existing = keyMeta.get(key)
        // Fresh live authState.rateLimits takes precedence over persisted local window;
        // stale live rateLimits yields to the user's configured local window.
        if (existing.fresh) continue
        quotas[existing.index] = sanitized
        keyMeta.set(key, { index: existing.index, fresh: false })
        continue
      }
      const idx = quotas.length
      quotas.push(sanitized)
      if (key) keyMeta.set(key, { index: idx, fresh: false })
    }
  }

  if (Array.isArray(extraQuotas)) {
    for (let i = 0; i < extraQuotas.length; i++) {
      const sanitized = sanitizeQuotaEntry(extraQuotas[i], quotas.length)
      if (sanitized) quotas.push(sanitized)
    }
  }

  return quotas
}

/**
 * Counts actionable backlog items from an Ontology graph (read-only, fail-safe).
 * Returns plain non-negative integers only; never retains or emits raw text.
 */
export function extractOntologyBacklog({ graph = null, nearDuplicateSubjects = null, extraPendingDreamTurns = 0 } = {}) {
  const extraPending = Math.floor(nonNegNumber(extraPendingDreamTurns, 0))
  if (!graph || typeof graph !== 'object') {
    return {
      activeGoals: 0,
      openQuestions: 0,
      unresolvedConflicts: 0,
      nearDuplicateTopics: 0,
      pendingDreamTurns: extraPending,
      activeProjects: 0,
    }
  }

  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes.filter(n => n && typeof n === 'object' && typeof n.id === 'string' && n.id) : []
  const blockedIds = new Set(rawNodes.filter(isProhibitedOntologyItem).map(n => n.id))
  if (Array.isArray(graph.prohibitions)) {
    for (const rule of graph.prohibitions) {
      const id = typeof rule === 'string' ? rule : rule?.factId ?? rule?.nodeId ?? rule?.targetId ?? rule?.id
      if (typeof id === 'string' && id) blockedIds.add(id)
    }
  }

  const activeNodeIds = new Set()
  let activeGoals = 0
  let openQuestionNodes = 0
  let activeProjects = 0

  for (const node of rawNodes) {
    if (blockedIds.has(node.id) || blockedIds.has(node.about) || blockedIds.has(node.subjectId)) continue
    if (isInactiveOntologyNode(node)) continue
    if (activeNodeIds.has(node.id)) continue
    activeNodeIds.add(node.id)
    const type = normalizedKey(node.type)
    if (type === 'goal') activeGoals += 1
    else if (type === 'open_question') openQuestionNodes += 1
    else if (type === 'project' || type === 'place') activeProjects += 1
  }

  const conflictPairs = new Set()
  if (Array.isArray(graph.edges)) {
    for (const edge of graph.edges) {
      if (!edge || typeof edge !== 'object' || isProhibitedOntologyItem(edge)) continue
      if (edge.relation !== 'contradicts') continue
      const source = typeof edge.source === 'string' ? edge.source : ''
      const target = typeof edge.target === 'string' ? edge.target : ''
      if (!source || !target || source === target) continue
      if (!activeNodeIds.has(source) || !activeNodeIds.has(target)) continue
      const pairKey = source < target ? `${source}\0${target}` : `${target}\0${source}`
      conflictPairs.add(pairKey)
    }
  }

  const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : []
  const resolvedQuestionIds = new Set()
  for (const row of log) {
    if (!row || typeof row !== 'object' || row.revertedAt) continue
    if (typeof row.resolvesQuestion === 'string' && row.resolvesQuestion) {
      resolvedQuestionIds.add(row.resolvesQuestion)
    }
    if (typeof row.provenance?.resolvesQuestion === 'string' && row.provenance.resolvesQuestion) {
      resolvedQuestionIds.add(row.provenance.resolvesQuestion)
    }
  }

  let unresolvedDreamQuestions = 0
  let dreamHoldCount = 0
  const seenDreamQuestionIds = new Set()
  const seenDreamHoldIds = new Set()
  for (const row of log) {
    if (!row || typeof row !== 'object' || row.revertedAt) continue
    if (row.kind === 'dream_question') {
      if (typeof row.changeId === 'string' && row.changeId) {
        if (resolvedQuestionIds.has(row.changeId) || seenDreamQuestionIds.has(row.changeId)) continue
        seenDreamQuestionIds.add(row.changeId)
      }
      unresolvedDreamQuestions += 1
    } else if (row.kind === 'dream_hold') {
      if (typeof row.changeId === 'string' && row.changeId) {
        if (seenDreamHoldIds.has(row.changeId)) continue
        seenDreamHoldIds.add(row.changeId)
      }
      dreamHoldCount += 1
    }
  }

  let nearDuplicateTopics = 0
  if (typeof nearDuplicateSubjects === 'number' && Number.isFinite(nearDuplicateSubjects)) {
    nearDuplicateTopics = Math.floor(nonNegNumber(nearDuplicateSubjects, 0))
  } else if (nearDuplicateSubjects && typeof nearDuplicateSubjects === 'object') {
    const counted = nearDuplicateSubjects.counts?.near_duplicate_subject
    if (typeof counted === 'number' && Number.isFinite(counted)) {
      nearDuplicateTopics = Math.floor(nonNegNumber(counted, 0))
    } else if (Array.isArray(nearDuplicateSubjects.findings)) {
      nearDuplicateTopics = nearDuplicateSubjects.findings.filter(f => f && typeof f === 'object' && f.kind === 'near_duplicate_subject').length
    }
  } else {
    try {
      nearDuplicateTopics = Math.floor(nonNegNumber(findNearDuplicateSubjects(graph)?.counts?.near_duplicate_subject, 0))
    } catch {
      nearDuplicateTopics = 0
    }
  }

  return normalizeBacklog({
    activeGoals,
    openQuestions: openQuestionNodes + unresolvedDreamQuestions,
    unresolvedConflicts: conflictPairs.size,
    nearDuplicateTopics,
    pendingDreamTurns: dreamHoldCount + extraPending,
    activeProjects,
  })
}

const BACKLOG_LABEL_SHORT = Object.freeze({
  unresolvedConflicts: '충돌',
  openQuestions: '열린 질문',
  activeGoals: '진행 목표',
  nearDuplicateTopics: '유사 주제',
  pendingDreamTurns: '기억 정리',
})

function safePct(ratio) {
  return Math.max(0, Math.min(100, Math.round(clamp01(ratio) * 100)))
}

function formatDiskGb(diskFreeGb) {
  const val = nonNegNumber(diskFreeGb, 0)
  if (val >= 10) return String(Math.round(val))
  return String(Math.round(val * 10) / 10)
}

function formatRelativeReset(resetsAtMs, nowMs) {
  if (!Number.isFinite(resetsAtMs)) return '초기화 일정 없음'
  const diffMs = resetsAtMs - nowMs
  if (diffMs <= 0) return '초기화 완료'
  const totalMinutes = Math.max(1, Math.round(diffMs / MINUTE_MS))
  if (totalMinutes < 60) return `약 ${totalMinutes}분 후 초기화`
  const totalHours = Math.round(diffMs / HOUR_MS)
  if (totalHours < 48) return `약 ${totalHours}시간 후 초기화`
  const days = Math.floor(totalHours / 24)
  const remHours = totalHours % 24
  return remHours > 0 ? `약 ${days}일 ${remHours}시간 후 초기화` : `약 ${days}일 후 초기화`
}

function formatUtcTimestampShort(ms) {
  const iso = toSafeIsoString(ms)
  if (!iso) return ''
  return `${iso.slice(5, 10)} ${iso.slice(11, 16)} UTC`
}

function sanitizeBriefText(raw, maxLen = 140) {
  if (typeof raw !== 'string') return ''
  return safeQuotaSlice(
    stripEmailAddresses(
      raw
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\u2014/g, ', ')
    )
      .replace(/\s+/g, ' ')
      .trim(),
    maxLen
  )
}

function normalizeBriefQuotaRecords({ ontologyResourceNodes, quotas, evaluation, nowMs }) {
  const records = []
  const seen = new Set()

  const pushRecord = entry => {
    if (!entry || typeof entry !== 'object') return
    const key = entry.id || entry.engineId || `quota-${records.length + 1}`
    const usedRatio = quotaUsedRatio(entry)
    if (usedRatio === null || seen.has(key)) return
    seen.add(key)
    const remainingRatio = clamp01(
      typeof entry.remainingRatio === 'number' && Number.isFinite(entry.remainingRatio)
        ? entry.remainingRatio
        : 1 - usedRatio
    )
    const isPaidCredit = entry.isPaidCredit === true
    const resetsAtMs = isValidEpochMs(entry.resetsAtMs) ? entry.resetsAtMs : null
    const perishable = entry.perishable === true && !isPaidCredit && resetsAtMs !== null
    const label = sanitizeBriefText(entry.label || entry.engineId || `할당량 ${records.length + 1}`, 64) || `할당량 ${records.length + 1}`
    records.push({
      id: key,
      engineId: sanitizeEngineId(entry.engineId || key, records.length),
      label,
      usedRatio,
      remainingRatio,
      isPaidCredit,
      perishable,
      resetsAtMs,
      expiryPressure: clamp01(entry.expiryPressure ?? 0),
    })
  }

  // 1. Prefer Ontology resource quota nodes when provided
  if (Array.isArray(ontologyResourceNodes)) {
    for (const node of ontologyResourceNodes) {
      if (!node || typeof node !== 'object') continue
      if (node.resourceKind === 'transient_local' || node.id === 'resource:local-machine') continue
      const isQuotaNode =
        (typeof node.id === 'string' && node.id.startsWith('resource:quota:')) ||
        node.resourceKind === 'perishable_resetting' ||
        node.resourceKind === 'non_perishable_paid' ||
        node.resourceKind === 'non_perishable_quota'
      if (!isQuotaNode) continue
      const resetsIso =
        node.capacity?.resetsAt ||
        (Array.isArray(node.timeline) ? node.timeline.find(e => e?.kind === 'quota_reset')?.at : null)
      const parsedReset = typeof resetsIso === 'string' && !CONTROL_CHAR_RE.test(resetsIso) ? Date.parse(resetsIso) : NaN
      const nodeIdStr = typeof node.id === 'string' ? node.id : ''
      pushRecord({
        id: nodeIdStr || undefined,
        engineId: node.engineId || (nodeIdStr ? nodeIdStr.replace(/^resource:quota:/, '') : undefined),
        label: node.label,
        usedRatio: node.capacity?.usedRatio,
        remainingRatio: node.capacity?.remainingRatio,
        isPaidCredit: node.isPaidCredit === true || node.resourceKind === 'non_perishable_paid',
        perishable: node.perishable === true && node.isPaidCredit !== true,
        resetsAtMs: isValidEpochMs(parsedReset) ? parsedReset : null,
      })
    }
  }

  // 2. Merge raw quotas if ontologyResourceNodes did not cover them
  if (records.length === 0 && Array.isArray(quotas)) {
    for (let i = 0; i < quotas.length; i++) {
      const q = quotas[i]
      if (!q || typeof q !== 'object') continue
      const engineId = sanitizeEngineId(q.engineId, i)
      pushRecord({
        id: `resource:quota:${engineId}:${i}`,
        engineId,
        label: q.label || engineId,
        usedRatio: quotaUsedRatio(q),
        isPaidCredit: q.isPaidCredit === true,
        perishable: q.perishable === true && q.isPaidCredit !== true,
        resetsAtMs: Number.isFinite(q.resetsAtMs) ? q.resetsAtMs : null,
      })
    }
  }

  // 3. Fallback to evaluation.breakdown.quotas when neither nodes nor quotas were passed
  if (records.length === 0 && Array.isArray(evaluation?.breakdown?.quotas)) {
    for (let i = 0; i < evaluation.breakdown.quotas.length; i++) {
      const d = evaluation.breakdown.quotas[i]
      if (!d || typeof d !== 'object') continue
      const parsedReset = typeof d.resetsAt === 'string' ? Date.parse(d.resetsAt) : NaN
      pushRecord({
        id: `resource:quota:${d.engineId || i}:${i}`,
        engineId: d.engineId,
        label: d.label || d.engineId,
        usedRatio: d.usedRatio,
        remainingRatio: d.remainingRatio,
        isPaidCredit: d.isPaidCredit === true,
        perishable: d.perishable === true && d.isPaidCredit !== true,
        resetsAtMs: Number.isFinite(parsedReset) ? parsedReset : null,
        expiryPressure: d.expiryPressure ?? 0,
      })
    }
  }

  // Enrich expiryPressure from evaluation diagnostics when available without
  // collapsing duplicate engineIds or stealing exact matches from later records.
  const diags = Array.isArray(evaluation?.breakdown?.quotas)
    ? evaluation.breakdown.quotas.filter(d => d && typeof d === 'object' && typeof d.engineId === 'string')
    : []
  const usedDiagIndices = new Set()
  const matchedDiagByRecIdx = new Array(records.length).fill(null)
  const runDiagPass = predicate => {
    for (let r = 0; r < records.length; r++) {
      if (matchedDiagByRecIdx[r] !== null) continue
      const rec = records[r]
      const recResetIso = toSafeIsoString(rec.resetsAtMs)
      for (let i = 0; i < diags.length; i++) {
        if (usedDiagIndices.has(i) || diags[i].engineId !== rec.engineId) continue
        if (predicate(rec, recResetIso, diags[i])) {
          usedDiagIndices.add(i)
          matchedDiagByRecIdx[r] = diags[i]
          break
        }
      }
    }
  }
  const sameFlags = (rec, d) =>
    (d.perishable === true) === rec.perishable && (d.isPaidCredit === true) === rec.isPaidCredit
  const sameRatio = (rec, d) =>
    typeof d.usedRatio === 'number' && Math.abs(d.usedRatio - rec.usedRatio) < 1e-4
  const sameLabel = (rec, d) =>
    sanitizeBriefText(d.label || d.engineId, 64) === rec.label

  runDiagPass((rec, iso, d) => (d.resetsAt ?? null) === iso && sameRatio(rec, d) && sameFlags(rec, d) && sameLabel(rec, d))
  runDiagPass((rec, iso, d) => (d.resetsAt ?? null) === iso && sameRatio(rec, d) && sameFlags(rec, d))
  runDiagPass((rec, iso, d) => (d.resetsAt ?? null) === iso && sameFlags(rec, d) && sameLabel(rec, d))
  runDiagPass((rec, iso, d) => (d.resetsAt ?? null) === iso && sameFlags(rec, d))
  runDiagPass((rec, _iso, d) => sameFlags(rec, d) && sameLabel(rec, d))
  runDiagPass((rec, _iso, d) => sameFlags(rec, d))
  runDiagPass(() => true)

  for (let r = 0; r < records.length; r++) {
    const rec = records[r]
    const diag = matchedDiagByRecIdx[r]
    if (diag && typeof diag.expiryPressure === 'number' && Number.isFinite(diag.expiryPressure)) {
      rec.expiryPressure = clamp01(diag.expiryPressure)
    }
    if (rec.perishable && Number.isFinite(rec.resetsAtMs) && rec.resetsAtMs > nowMs) {
      rec.remainingMs = rec.resetsAtMs - nowMs
    } else {
      rec.remainingMs = null
    }
  }

  return records
}

/**
 * Phase R4: Builds a schema-valid Visual Brief v2.5 payload (`displayMode: 'spatial-canvas'`)
 * presenting live local resource headroom, measured CPU/RAM/disk summary, quota reset vs
 * non-perishable protection milestones, and actionable non-destructive backlog checklist
 * (or a calm callout when no background action is needed).
 * Pure function: zero side effects, zero input mutation, zero PII or raw text.
 */
export function buildResourceUtilizationBrief({
  evaluation = null,
  telemetry = null,
  quotas = null,
  backlog = null,
  ontologyResourceNodes = null,
  surplusSandboxPlan = null,
  nowMs = null,
} = {}) {
  const parsedEvalAt = typeof evaluation?.evaluatedAt === 'string' && !CONTROL_CHAR_RE.test(evaluation.evaluatedAt)
    ? Date.parse(evaluation.evaluatedAt)
    : NaN
  const effectiveNowMs =
    isValidEpochMs(nowMs)
      ? Math.round(nowMs)
      : isValidEpochMs(parsedEvalAt)
        ? Math.round(parsedEvalAt)
        : Date.now()

  const normTelemetry = normalizeTelemetry(telemetry)
  const normBacklog = normalizeBacklog(backlog ?? evaluation?.breakdown?.backlog)
  const effectiveEval =
    evaluation && typeof evaluation === 'object' && typeof evaluation.explanation === 'string'
      ? evaluation
      : evaluateResourceUtilization({
          telemetry: normTelemetry,
          quotas: Array.isArray(quotas) ? quotas : [],
          backlog: normBacklog,
          nowMs: effectiveNowMs,
        })

  const explanation =
    sanitizeBriefText(effectiveEval.explanation, 280) ||
    '기기 여유와 사용량 균형이 안정적입니다.'

  const headroomPct = safePct(effectiveEval.headroom)
  const cpuPct = Math.round(Math.min(100, nonNegNumber(normTelemetry.cpuPct, 0)))
  const memPct = safePct(normTelemetry.memUsedRatio)
  const diskFreeText = formatDiskGb(normTelemetry.diskFreeGb)
  const powerSuffix = normTelemetry.onAcPower
    ? '전원 연결됨'
    : `배터리 ${Math.round(normTelemetry.batteryPct)}%`

  const quotaRecords = normalizeBriefQuotaRecords({
    ontologyResourceNodes,
    quotas,
    evaluation: effectiveEval,
    nowMs: effectiveNowMs,
  })
  const perishableActive = quotaRecords
    .filter(q => q.perishable && Number.isFinite(q.resetsAtMs) && q.resetsAtMs > effectiveNowMs)
    .sort((a, b) => (b.expiryPressure - a.expiryPressure) || ((a.resetsAtMs ?? Infinity) - (b.resetsAtMs ?? Infinity)))

  const totalActionableBacklog =
    normBacklog.unresolvedConflicts +
    normBacklog.openQuestions +
    normBacklog.activeGoals +
    normBacklog.nearDuplicateTopics +
    normBacklog.pendingDreamTurns

  const missingTelemetry = effectiveEval.telemetryAvailable === false
  const rawWiki = surplusSandboxPlan?.wikiSummary && typeof surplusSandboxPlan.wikiSummary === 'object'
    ? surplusSandboxPlan.wikiSummary
    : null
  const wiki = rawWiki
    ? {
        expiredCount: Math.floor(nonNegNumber(rawWiki.expiredCount, 0)),
        staleRefsCount: Math.floor(nonNegNumber(rawWiki.staleRefsCount, 0)),
      }
    : null
  const wikiCount = wiki ? wiki.expiredCount + wiki.staleRefsCount : 0
  const wikiOnly = totalActionableBacklog === 0 && wikiCount > 0
  const contextNote = missingTelemetry || wikiOnly ? explanation : null
  const backlogParts = []
  for (const [key, shortLabel] of Object.entries(BACKLOG_LABEL_SHORT)) {
    if (normBacklog[key] > 0) backlogParts.push(`${shortLabel} ${normBacklog[key]}`)
  }
  const backlogCaption =
    backlogParts.length > 0
      ? sanitizeBriefText(backlogParts.join(' · '), 120)
      : '지금 처리할 밀린 정리 항목이 없습니다'

  const actions = Array.isArray(effectiveEval.suggestedBacklogActions)
    ? effectiveEval.suggestedBacklogActions.filter(a => a && typeof a === 'object' && typeof a.title === 'string' && a.title.trim())
    : []

  const heroTone =
    normTelemetry.diskFreeGb < 3
      ? 'danger'
      : effectiveEval.shouldPauseBackground || effectiveEval.physicalLoad >= 0.65 || effectiveEval.depletionRisk >= 0.65
        ? 'warning'
        : effectiveEval.headroom >= 0.6 && actions.length > 0
          ? 'success'
          : 'primary'

  const suggestionCount = actions.length || (wikiOnly && surplusSandboxPlan?.eligible && Array.isArray(surplusSandboxPlan.tasks) ? surplusSandboxPlan.tasks.length : 0)
  const heroBadges = missingTelemetry ? ['관측 대기'] : [
    `로컬 여유 ${headroomPct}%`,
    `동시 작업 권장 ${effectiveEval.recommendedConcurrency}개`,
    effectiveEval.shouldPauseBackground
      ? '배경 작업 제안 보류'
      : suggestionCount > 0
        ? `정리 제안 ${suggestionCount}건`
        : '안정 운행 중',
  ]

  // KPI 3: the quota that resets soonest, else what is left of the first one
  let quotaKpi
  if (perishableActive.length > 0) {
    const primaryQuota = perishableActive[0]
    const remPct = safePct(primaryQuota.remainingRatio)
    quotaKpi = {
      label: '곧 초기화되는 남은 사용량',
      value: `${remPct}%`,
      tone: effectiveEval.expiryPressure >= 0.5 ? 'info' : effectiveEval.depletionRisk >= 0.6 ? 'warning' : 'success',
      caption: sanitizeBriefText(`${primaryQuota.label} · ${formatRelativeReset(primaryQuota.resetsAtMs, effectiveNowMs)}`, 120),
    }
  } else if (quotaRecords.length > 0) {
    const first = quotaRecords[0]
    quotaKpi = {
      label: '할당량 잔여율',
      value: `${safePct(first.remainingRatio)}%`,
      tone: 'neutral',
      caption: sanitizeBriefText(`${first.label} · 만료 압력 없음`, 120),
    }
  } else {
    quotaKpi = {
      label: '할당량 상태',
      value: '관측 대기',
      tone: 'neutral',
      caption: '연결된 주기 초기화 할당량이 없습니다',
    }
  }

  const metricItems = [
    {
      label: '로컬 여유도',
      value: `${headroomPct}%`,
      tone: headroomPct >= 65 ? 'success' : headroomPct >= 35 ? 'info' : 'warning',
      caption: effectiveEval.shouldPauseBackground
        ? '배경 작업 제안을 보류합니다'
        : `동시 작업 권장 ${effectiveEval.recommendedConcurrency}개`,
    },
    {
      label: '기기 상태 요약',
      value: `CPU ${cpuPct}% · RAM ${memPct}%`,
      tone: effectiveEval.physicalLoad >= 0.75 ? 'danger' : effectiveEval.physicalLoad >= 0.45 ? 'warning' : 'neutral',
      caption: `디스크 여유 ${diskFreeText}GB · ${powerSuffix}`,
    },
    quotaKpi,
    {
      label: '밀린 정리 항목',
      value: `${wikiOnly ? wikiCount : totalActionableBacklog}건`,
      tone: totalActionableBacklog > 0 && actions.length > 0 ? 'primary' : totalActionableBacklog > 0 ? 'info' : 'neutral',
      caption: wikiOnly ? wikiMaintenanceSummary(wiki) : backlogCaption,
    },
  ]

  if (missingTelemetry) {
    for (const item of metricItems.slice(0, 2)) {
      Object.assign(item, { value: '관측 대기', tone: 'neutral', caption: explanation })
    }
  }

  // Timeline milestones from real quota nodes / quotas
  const timelineItems = []
  for (let i = 0; i < quotaRecords.length && timelineItems.length < 8; i++) {
    const q = quotaRecords[i]
    const usedPct = safePct(q.usedRatio)
    const remPct = safePct(q.remainingRatio)
    if (q.isPaidCredit) {
      timelineItems.push({
        id: `tl-quota-${i + 1}`,
        title: sanitizeBriefText(q.label, 120),
        status: usedPct >= 80 ? 'warn' : 'done',
        time: '만료 없음',
        detail: `현재 사용 ${usedPct}% · 잔여 ${remPct}%`,
      })
    } else if (q.perishable && Number.isFinite(q.resetsAtMs)) {
      const expired = q.resetsAtMs <= effectiveNowMs
      const soon = !expired && q.resetsAtMs - effectiveNowMs <= 36 * HOUR_MS
      const status = expired ? 'done' : usedPct >= 85 ? 'warn' : soon && remPct >= 40 ? 'active' : 'upcoming'
      const resetStamp = formatUtcTimestampShort(q.resetsAtMs)
      timelineItems.push({
        id: `tl-quota-${i + 1}`,
        title: sanitizeBriefText(`${q.label} 주기 초기화`, 120),
        status,
        time: formatRelativeReset(q.resetsAtMs, effectiveNowMs),
        badge: '주기 초기화',
        detail: `잔여 ${remPct}% (사용 ${usedPct}%)${resetStamp ? ` · 예정 ${resetStamp}` : ''}. 초기화 전 여유 시점에 정리 초안을 도울 수 있습니다.`,
      })
    } else {
      timelineItems.push({
        id: `tl-quota-${i + 1}`,
        title: sanitizeBriefText(q.label, 120),
        status: usedPct >= 85 ? 'warn' : 'upcoming',
        time: '초기화 일정 없음',
        badge: '일반 한도',
        detail: `현재 잔여 ${remPct}% (사용 ${usedPct}%). 소멸 기한이 없어 서두르지 않고 안정적으로 사용합니다.`,
      })
    }
  }
  if (timelineItems.length === 0) {
    timelineItems.push({
      id: 'tl-local-now',
      title: '로컬 컴퓨터 상태 관측',
      status: effectiveEval.shouldPauseBackground ? 'warn' : 'active',
      time: '현재 기준',
      badge: missingTelemetry ? '관측 대기' : '실시간',
      detail: missingTelemetry ? explanation : `디스크 여유 ${diskFreeText}GB (${powerSuffix}). 연결된 외부 할당량 일정이 없어 로컬 기기 여유도를 기준으로 조절합니다.`,
    })
  }

  // Actionable checklist ONLY when suggestedBacklogActions.length > 0; otherwise calm callout.
  const actionBlock =
    actions.length > 0
      ? {
          id: 'checklist-backlog',
          type: 'checklist',
          variant: 'checklist',
          title: '원하는 정리 작업 선택',
          items: actions.slice(0, 12).map((act, idx) => ({
            id: `chk-backlog-${idx + 1}`,
            label: sanitizeBriefText(`${act.title} (${act.count}건)`, 180),
            status: 'todo',
            detail:
              act.delivery === 'background_draft'
                ? '비파괴 초안으로 조용히 준비되며 원치 않으면 언제든 되돌릴 수 있습니다.'
                : '체크하신 항목만 비파괴 초안으로 안전하게 정리해 드립니다.',
            owner: act.delivery === 'background_draft' ? '초안 준비' : '선택 실행',
          })),
        }
      : {
          id: 'callout-calm',
          type: 'callout',
          title: '배경 작업 안내',
          tone: effectiveEval.shouldPauseBackground ? 'warning' : 'info',
          body: contextNote ?? (effectiveEval.shouldPauseBackground
            ? '지금은 배경 작업 제안을 보류합니다.'
            : totalActionableBacklog === 0
              ? '지금 당장 처리할 밀린 정리 항목이 없어 배경 작업이 필요하지 않습니다. 현재 작업에 편안히 집중하세요.'
              : '지금은 기기와 할당량이 안정적으로 유지되고 있어 별도의 배경 작업이 필요하지 않습니다.'),
          bullets: [
            '모든 정리 제안은 되돌릴 수 있는 비파괴 초안 원칙을 지킵니다.',
          ],
        }

  const followUpActionsBlock =
    totalActionableBacklog > 0
      ? {
          id: 'resource-actions',
          type: 'actions',
          title: '바로 이어서 하기',
          items: [
            {
              label: '기억 지도 열기',
              type: 'spotlight-card',
              cardType: 'ontology',
              titleMatch: '기억 지도',
            },
            {
              label: '미정리 기억 요약 요청',
              type: 'ask-chat',
              prompt: '기억 지도에서 정리가 필요한 항목과 충돌을 먼저 요약해줘.',
            },
          ],
        }
      : null

  const blocks = [
    {
      id: 'hero-resource',
      type: 'hero',
      eyebrow: '실시간 자원 안내',
      headline: '현재 자원 · 할당량 현황',
      lead: explanation,
      tone: heroTone,
      badges: heroBadges,
    },
    {
      id: 'metrics-resource',
      type: 'metrics',
      title: '핵심 자원 지표',
      items: metricItems,
    },
    {
      id: 'timeline-quotas',
      type: 'timeline',
      title: '할당량 초기화 일정',
      items: timelineItems,
    },
    actionBlock,
    ...(followUpActionsBlock ? [followUpActionsBlock] : []),
  ]

  const steps = [
    {
      id: 'step-overview',
      title: '전체 자원 요약',
      caption: explanation,
      level: 'desk',
      zoomHint: 0.58,
      blockIds: ['hero-resource', 'metrics-resource'],
    },
    {
      id: 'step-timeline',
      title: '할당량 일정 확인',
      caption:
        perishableActive.length > 0
          ? `소멸 임박 할당량 ${perishableActive.length}건을 시간순으로 확인합니다.`
          : '현재 로컬 기기 관측 기준과 할당량 일정을 확인합니다.',
      level: 'card',
      parentRef: '현재 자원 · 할당량 현황',
      zoomHint: 0.9,
      blockIds: ['timeline-quotas'],
    },
    {
      id: 'step-actions',
      title: actions.length > 0 ? '정리 작업 선택' : '배경 작업 안내',
      caption:
        actions.length > 0
          ? `밀린 기억에서 추린 비파괴 정리 항목 ${actions.length}건을 원하는 것만 골라 진행할 수 있습니다.`
          : contextNote ?? '지금은 별도의 배경 작업이 필요하지 않아 조용히 대기 중입니다.',
      level: 'card',
      parentRef: '현재 자원 · 할당량 현황',
      zoomHint: 0.92,
      blockIds: followUpActionsBlock ? [actionBlock.id, followUpActionsBlock.id] : [actionBlock.id],
    },
  ]

  return {
    id: `brief-resource-${effectiveNowMs.toString(36)}`,
    version: 2,
    title: '현재 자원 · 할당량 현황',
    subtitle: explanation,
    source: { agent: 'egdesk', label: '자원 현황' },
    layout: 'story',
    accent: heroTone,
    displayMode: 'spatial-canvas',
    tags: [
      '자원현황',
      '할당량',
      ...(perishableActive.length > 0 ? ['초기화예정'] : []),
      ...(suggestionCount > 0 ? ['정리제안'] : missingTelemetry ? [] : ['안정대기']),
    ].slice(0, 6),
    steps,
    blocks,
    createdAt: effectiveNowMs,
    updatedAt: effectiveNowMs,
  }
}

function wikiMaintenanceSummary({ expiredCount, staleRefsCount }) {
  return `만료 기억 ${expiredCount}건 · 오래된 참조 ${staleRefsCount}건 격리 점검`
}

/**
 * Loopback-authenticated HTTP route handler for:
 *   GET    /v1/resource-utilization
 *   GET    /v1/resource-utilization/brief
 *   GET    /v1/resource-utilization/quotas
 *   POST   /v1/resource-utilization/quotas
 *   DELETE /v1/resource-utilization/quotas/:id
 *
 * Integrates live host telemetry (incl. macOS vm_stat active memory when supplied),
 * engine quota snapshots merged with user-configured local quota windows, and
 * read-only Ontology backlog counts. Never trusts HTTP query params to spoof
 * paid-credit harvest, telemetry, quotas, backlog, or autonomy policy.
 */
/**
 * Philosophy #8 (Expiring Surplus Quota Autonomous Safe-Sandbox Lint):
 * Computes read-only / isolated-sandbox background maintenance candidates when
 * perishable quota is nearing expiry and host physical load has headroom.
 * Never authorizes production writes or live branch merges.
 */
export function buildSurplusSandboxLintPlan({
  evaluation = null,
  wikiHealth = null,
  policy = null,
} = {}) {
  const ev = evaluation && typeof evaluation === 'object' ? evaluation : {}
  const physicalLoad = clamp01(ev.physicalLoad ?? 1)
  const expiryPressure = clamp01(ev.expiryPressure ?? 0)
  const depletionRisk = clamp01(ev.depletionRisk ?? 0)
  const hasPaidCreditPressure = ev.hasPaidCreditPressure === true
  const shouldPause = ev.shouldPauseBackground === true
  const autonomy = AUTONOMY_POLICIES.includes(policy?.autonomy)
    ? policy.autonomy
    : (AUTONOMY_POLICIES.includes(ev.breakdown?.policy?.autonomy) ? ev.breakdown.policy.autonomy : 'suggest')

  const wh = wikiHealth && typeof wikiHealth === 'object' ? wikiHealth : null
  const expiredCount = Math.floor(nonNegNumber(wh?.health?.expired?.count ?? wh?.expired?.count))
  const rawStaleRefs = Array.isArray(wh?.health?.superseded?.staleReferences)
    ? wh.health.superseded.staleReferences
    : (Array.isArray(wh?.health?.staleReferences)
        ? wh.health.staleReferences
        : (Array.isArray(wh?.staleReferences) ? wh.staleReferences : []))
  const staleRefsCount = rawStaleRefs.filter(ref => {
    const id = ref?.fromId ?? ref?.sourceId ?? ref?.pageId ?? ref?.from ?? ref?.id
    return typeof id === 'string' && id.trim()
  }).length
  const quarantinedCount = Math.floor(nonNegNumber(wh?.quarantinedCount, 0))
  const rawAclEpoch = Number(wh?.aclEpoch)
  const wikiSummary = wh
    ? {
        aclEpoch: Number.isSafeInteger(rawAclEpoch) && rawAclEpoch >= 1 ? rawAclEpoch : 1,
        expiredCount,
        staleRefsCount,
        quarantinedCount,
      }
    : null

  const blockedReasons = []
  if (autonomy === 'off') blockedReasons.push('autonomy-off')
  if (ev.telemetryAvailable === false || !Number.isFinite(ev.physicalLoad)) blockedReasons.push('telemetry-unavailable')
  if (clamp01(ev.backlogValue) === 0 && expiredCount === 0 && staleRefsCount === 0) blockedReasons.push('no-actionable-backlog')
  if (shouldPause) blockedReasons.push('host-busy-or-foreground')
  if (physicalLoad > 0.65) blockedReasons.push('physical-load-high')
  if (hasPaidCreditPressure || depletionRisk >= 0.6) blockedReasons.push('conservation-required')
  if (expiryPressure < 0.35) blockedReasons.push('no-expiring-surplus')

  if (blockedReasons.length > 0) {
    return {
      eligible: false,
      mode: 'quiet',
      writeGuard: 'sandbox-only-no-prod-merge',
      blockedReasons,
      tasks: [],
      wikiSummary,
    }
  }

  const tasks = [
    {
      id: 'agent-wiki-lint',
      kind: 'memory-lint',
      sandboxOnly: true,
      priority: expiredCount > 0 || staleRefsCount > 0 ? 'high' : 'normal',
      summary: expiredCount > 0 || staleRefsCount > 0
        ? wikiMaintenanceSummary(wikiSummary)
        : '에이전트 기억 위키 일관성·고아 참조 점검',
    },
    {
      id: 'headless-sim-qa',
      kind: 'simulation-qa',
      sandboxOnly: true,
      priority: 'normal',
      summary: '격리 프로필 헤드리스 시뮬레이션 회귀 점검',
    },
    {
      id: 'sandbox-doc-draft',
      kind: 'draft-only',
      sandboxOnly: true,
      priority: 'low',
      summary: '격리 브랜치 문서·코드 초안 정리 (실제 머지 보류)',
    },
  ]

  return {
    eligible: true,
    mode: autonomy === 'auto-draft' ? 'safe-sandbox-auto-draft' : 'safe-sandbox-suggest',
    writeGuard: 'sandbox-only-no-prod-merge',
    blockedReasons: [],
    tasks,
    wikiSummary,
  }
}

export function createResourceUtilizationHttpHandler({
  port,
  guard = guardBridgeRequest,
  send = sendJson,
  readTelemetry = null,
  sampleSystemResources = null,
  sampleDarwinMemory = null,
  getActiveWorkers = () => 0,
  getUserForegroundActive = () => false,
  getPowerState = () => null,
  getCodexAuth = () => null,
  getClaudeEngine = () => null,
  quotaStore = null,
  getLocalQuotas = null,
  getOntologyStore = () => null,
  getWikiHealth = null,
  getPendingDreamTurns = () => 0,
  getPolicy = () => ({ autonomy: 'suggest', maxWorkers: 4 }),
  now = () => Date.now(),
  // Safe server-side injection hooks (for deterministic tests only; never fed from HTTP requests).
  telemetryOverride = null,
  quotasOverride = null,
  backlogOverride = null,
  policyOverride = null,
} = {}) {
  function readConfiguredLocalQuotas() {
    if (quotaStore && typeof quotaStore.list === 'function') {
      try {
        const list = quotaStore.list()
        if (Array.isArray(list)) return list
      } catch {}
    }
    if (typeof getLocalQuotas === 'function') {
      try {
        const list = getLocalQuotas()
        if (Array.isArray(list)) return list
      } catch {}
    }
    return []
  }

  async function evaluateSnapshot() {
    const rawNow = resolveOptionValue(now)
    const effectiveNowMs = isValidEpochMs(rawNow) ? rawNow : Date.now()

    let baseTelemetry
    if (typeof readTelemetry === 'function') {
      let liveTelemetry = null
      try { liveTelemetry = await readTelemetry() } catch { liveTelemetry = null }
      baseTelemetry = normalizeTelemetry(liveTelemetry)
    } else {
      let sample = null
      if (typeof sampleSystemResources === 'function') {
        try { sample = await sampleSystemResources() } catch { sample = null }
      }
      let darwinMemory = null
      if (typeof sampleDarwinMemory === 'function') {
        try { darwinMemory = await sampleDarwinMemory(sample) } catch { darwinMemory = null }
      }
      const activeWorkers = resolveOptionValue(getActiveWorkers)
      const userForegroundActive = resolveOptionValue(getUserForegroundActive) === true
      const powerState = resolveOptionValue(getPowerState)
      baseTelemetry = extractBridgeTelemetry({ sample, darwinMemory, activeWorkers, userForegroundActive, powerState })
    }

    const injectedTelemetry = resolveOptionValue(telemetryOverride)
    let telemetry = baseTelemetry
    if (injectedTelemetry && typeof injectedTelemetry === 'object' && !Array.isArray(injectedTelemetry)) {
      const merged = { ...baseTelemetry, ...injectedTelemetry }
      // Do not let display defaults mask an explicit reading in different units.
      if ('cpuLoadRatio' in injectedTelemetry && !('cpuPct' in injectedTelemetry)) delete merged.cpuPct
      if ('diskUsedRatio' in injectedTelemetry && !('diskFreeGb' in injectedTelemetry)) delete merged.diskFreeGb
      merged.telemetryAvailable = injectedTelemetry.telemetryAvailable !== false &&
        (baseTelemetry.telemetryAvailable !== false || hasHostReadings(injectedTelemetry))
      telemetry = normalizeTelemetry(merged)
    }

    const localQuotas = readConfiguredLocalQuotas()
    const injectedQuotas = resolveOptionValue(quotasOverride)
    let quotas
    if (Array.isArray(injectedQuotas)) {
      quotas = extractBridgeQuotas({ extraQuotas: injectedQuotas, nowMs: effectiveNowMs })
    } else {
      const codexAuth = resolveOptionValue(getCodexAuth)
      const claudeEngine = resolveOptionValue(getClaudeEngine)
      quotas = extractBridgeQuotas({ codexAuth, claudeEngine, localQuotas, nowMs: effectiveNowMs })
    }

    const injectedBacklog = resolveOptionValue(backlogOverride)
    let backlog
    if (injectedBacklog && typeof injectedBacklog === 'object' && !Array.isArray(injectedBacklog)) {
      backlog = normalizeBacklog(injectedBacklog)
    } else {
      const extraPendingDreamTurns = resolveOptionValue(getPendingDreamTurns)
      let graph = null
      let nearDuplicateSubjects = null
      try {
        const store = resolveOptionValue(getOntologyStore)
        if (store && typeof store.readGraph === 'function') {
          graph = await store.readGraph()
          // The built-in method re-reads SQLite just to lint the graph. Let
          // extractOntologyBacklog lint this snapshot; keep custom reports authoritative.
          const report = graph && store.findNearDuplicateSubjects
          if (typeof report === 'function' && report !== OntologyStore.prototype.findNearDuplicateSubjects) {
            try { nearDuplicateSubjects = await report.call(store) } catch { nearDuplicateSubjects = null }
          }
        }
      } catch {
        graph = null
        nearDuplicateSubjects = null
      }
      backlog = extractOntologyBacklog({ graph, nearDuplicateSubjects, extraPendingDreamTurns })
    }

    const injectedPolicy = resolveOptionValue(policyOverride)
    const rawPolicy =
      injectedPolicy && typeof injectedPolicy === 'object' && !Array.isArray(injectedPolicy)
        ? injectedPolicy
        : resolveOptionValue(getPolicy)
    const policy = normalizePolicy(rawPolicy)

    const evaluation = evaluateResourceUtilization({ telemetry, quotas, backlog, policy, nowMs: effectiveNowMs })
    const projection = buildOntologyResourceNodes({ telemetry, quotas, nowMs: effectiveNowMs })
    const wikiHealth = typeof getWikiHealth === 'function'
      ? await Promise.resolve().then(() => getWikiHealth()).catch(() => null)
      : null
    const surplusSandboxPlan = buildSurplusSandboxLintPlan({ evaluation, wikiHealth, policy })
    // Wiki work is measured separately; do not inflate ontology counts or authorize tasks.
    const wiki = surplusSandboxPlan.wikiSummary
    if (evaluation.telemetryAvailable !== false && evaluation.backlogValue === 0 && (wiki?.expiredCount || wiki?.staleRefsCount)) {
      evaluation.explanation = surplusSandboxPlan.eligible
        ? `${wikiMaintenanceSummary(wiki)}을 제안할 수 있습니다.`
        : `${wikiMaintenanceSummary(wiki)} 대상이 있지만 지금은 배경 작업을 제안하지 않습니다.`
    }
    const sampledAt = new Date(effectiveNowMs).toISOString()

    return { effectiveNowMs, sampledAt, telemetry, localQuotas, quotas, backlog, policy, evaluation, projection, surplusSandboxPlan }
  }

  const sendMethodNotAllowed = (res, message, allow = 'GET') => {
    if (res && !res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader?.('Allow', allow)
    send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: message })
    return true
  }

  const sendQuotaStoreUnavailable = res => {
    send(res, 503, { ok: false, code: 'QUOTA_STORE_UNAVAILABLE', error: 'Local quota window store is unavailable' })
    return true
  }

  const sendQuotaMutationError = (res, error, { defaultCode, clientFallback, serverFallback, includeDetails = false }) => {
    const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : 500
    const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : defaultCode
    const safeDetails = includeDetails && Array.isArray(error?.details)
      ? error.details.slice(0, 16).map(item => publicText(String(item ?? ''), 500))
      : null
    send(res, status, {
      ok: false,
      code,
      error: status < 500 ? (publicText(extractErrorText(error), 500) || clientFallback) : serverFallback,
      ...(safeDetails ? { details: safeDetails } : {}),
    })
    return true
  }

  return async function handleResourceUtilizationHttp(req, res, url) {
    const pathname = url?.pathname || ''
    const isMainRoute = pathname === '/v1/resource-utilization'
    const isBriefRoute = pathname === '/v1/resource-utilization/brief'
    const isQuotasCollection = pathname === '/v1/resource-utilization/quotas'
    const quotaItemMatch = /^\/v1\/resource-utilization\/quotas\/([^/]+)$/.exec(pathname)

    if (!isMainRoute && !isBriefRoute && !isQuotasCollection && !quotaItemMatch) return false

    const activePort = typeof port === 'function' ? port() : port
    if (!guard(req, activePort)) {
      send(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Loopback origin required' })
      return true
    }

    if (isQuotasCollection) {
      if (req.method === 'GET') {
        const snap = await evaluateSnapshot()
        send(res, 200, {
          ok: true,
          quotas: snap.localQuotas,
          mergedQuotas: snap.quotas,
          evaluation: snap.evaluation,
          sampledAt: snap.sampledAt,
        })
        return true
      }
      if (req.method === 'POST') {
        if (!quotaStore || typeof quotaStore.upsert !== 'function') return sendQuotaStoreUnavailable(res)
        try {
          const body = await readJsonBody(req, { maxBytes: 32 * 1024 })
          const result = quotaStore.upsert(body)
          const snap = await evaluateSnapshot()
          send(res, 200, {
            ok: true,
            quotas: result.quotas,
            upsertedIds: result.upsertedIds,
            mergedQuotas: snap.quotas,
            evaluation: snap.evaluation,
            sampledAt: snap.sampledAt,
          })
        } catch (error) {
          sendQuotaMutationError(res, error, {
            defaultCode: 'QUOTA_WRITE_FAILED',
            clientFallback: 'Invalid quota window request',
            serverFallback: 'Failed to save local quota windows',
            includeDetails: true,
          })
        }
        return true
      }
      return sendMethodNotAllowed(res, 'Use GET or POST /v1/resource-utilization/quotas', 'GET, POST')
    }

    if (quotaItemMatch) {
      if (req.method !== 'DELETE') return sendMethodNotAllowed(res, 'Use DELETE /v1/resource-utilization/quotas/:id', 'DELETE')
      if (!quotaStore || typeof quotaStore.remove !== 'function') return sendQuotaStoreUnavailable(res)
      let decodedId = ''
      try { decodedId = decodeURIComponent(quotaItemMatch[1]) } catch { decodedId = '' }
      try {
        const result = quotaStore.remove(decodedId)
        if (!result.deleted) {
          const rawTrimmed = decodedId.trim()
          const redactedRaw = publicText(rawTrimmed, 120)
          const safeId = redactedRaw !== rawTrimmed.slice(0, 120)
            ? redactedRaw
            : publicText(String(result.id ?? ''), 120)
          send(res, 404, {
            ok: false,
            code: 'QUOTA_WINDOW_NOT_FOUND',
            error: `Quota window '${safeId}' not found`,
          })
          return true
        }
        const snap = await evaluateSnapshot()
        send(res, 200, {
          ok: true,
          id: result.id,
          deleted: true,
          quotas: result.quotas,
          mergedQuotas: snap.quotas,
          evaluation: snap.evaluation,
          sampledAt: snap.sampledAt,
        })
      } catch (error) {
        sendQuotaMutationError(res, error, {
          defaultCode: 'QUOTA_DELETE_FAILED',
          clientFallback: 'Invalid quota window id',
          serverFallback: 'Failed to delete local quota window',
        })
      }
      return true
    }

    if (req.method !== 'GET') {
      return sendMethodNotAllowed(res, isBriefRoute ? 'Use GET /v1/resource-utilization/brief' : 'Use GET /v1/resource-utilization', 'GET')
    }

    const snap = await evaluateSnapshot()

    if (isBriefRoute) {
      const brief = buildResourceUtilizationBrief({
        evaluation: snap.evaluation,
        telemetry: snap.telemetry,
        quotas: snap.quotas,
        backlog: snap.backlog,
        ontologyResourceNodes: snap.projection.nodes,
        surplusSandboxPlan: snap.surplusSandboxPlan,
        nowMs: snap.effectiveNowMs,
      })
      send(res, 200, {
        ok: true,
        brief,
        evaluation: snap.evaluation,
        sampledAt: snap.sampledAt,
      })
      return true
    }

    send(res, 200, {
      ok: true,
      sampledAt: snap.sampledAt,
      telemetry: snap.telemetry,
      backlog: snap.backlog,
      evaluation: snap.evaluation,
      surplusSandboxPlan: snap.surplusSandboxPlan,
      ontologyResourceNodes: snap.projection.nodes,
      ontologyResourceFacts: snap.projection.facts,
      ontologyResourceSchema: snap.projection.schema,
    })
    return true
  }
}
