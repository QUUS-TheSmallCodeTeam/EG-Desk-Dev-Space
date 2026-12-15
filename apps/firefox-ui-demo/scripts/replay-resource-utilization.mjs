#!/usr/bin/env node
// Read-only empirical replay script for Phase R2 resource-utilization engine.
// Refuses any --input file located inside a git repository and prints AGGREGATE
// statistics and pass rates ONLY (zero user text, quotes, names, or paths).

import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  classifyEmpiricalCaseSignals,
  evaluateResourceUtilization,
} from '../helper/resource-utilization.mjs'

const MAX_INPUT_BYTES = 32 * 1024 * 1024

function findGitRoot(startDir) {
  let current = path.resolve(startDir)
  while (true) {
    if (existsSync(path.join(current, '.git'))) {
      try {
        return realpathSync.native(current)
      } catch {
        return current
      }
    }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

function isInsideDir(targetPath, dirPath) {
  if (!dirPath) return false
  const rel = path.relative(dirPath, targetPath)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function parseInputArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--input' && i + 1 < argv.length) return argv[i + 1]
    if (arg.startsWith('--input=')) return arg.slice('--input='.length)
  }
  return null
}

function mean(values) {
  const finite = values.filter(Number.isFinite)
  if (!finite.length) return 0
  const sum = finite.reduce((acc, v) => acc + v, 0)
  return Math.round((sum / finite.length) * 10000) / 10000
}

export function replayEmpiricalCases(cases) {
  const list = Array.isArray(cases) ? cases : []
  const signalFrequency = {
    overconsumption_or_constraint: new Map(),
    expiring_surplus_or_delegation: new Map(),
  }
  const sourceKindCounts = new Map()

  let overTotal = 0
  let overPassed = 0
  let pureOverTotal = 0
  let pureOverPassed = 0
  let collisionTotal = 0
  let collisionPassed = 0
  let pureSurplusTotal = 0
  let pureSurplusPassed = 0
  let paidCreditControlPassed = 0
  let zeroBacklogControlPassed = 0

  const overMetrics = { physicalLoad: [], headroom: [], initiative: [], concurrency: [] }
  const surplusMetrics = { physicalLoad: [], expiryPressure: [], backlogValue: [], headroom: [], initiative: [], actions: [] }

  for (const record of list) {
    const sourceKind = typeof record?.source?.kind === 'string' ? record.source.kind : 'unknown'
    sourceKindCounts.set(sourceKind, (sourceKindCounts.get(sourceKind) ?? 0) + 1)

    const profile = classifyEmpiricalCaseSignals(record)
    for (const s of profile.overSignals) {
      const m = signalFrequency.overconsumption_or_constraint
      m.set(s, (m.get(s) ?? 0) + 1)
    }
    for (const s of profile.surplusSignals) {
      const m = signalFrequency.expiring_surplus_or_delegation
      m.set(s, (m.get(s) ?? 0) + 1)
    }

    const result = evaluateResourceUtilization(profile.evaluationInput)
    const maxWorkers = profile.evaluationInput.policy.maxWorkers

    if (profile.hasOverconsumption) {
      overTotal++
      overMetrics.physicalLoad.push(result.physicalLoad)
      overMetrics.headroom.push(result.headroom)
      overMetrics.initiative.push(result.initiative)
      overMetrics.concurrency.push(result.recommendedConcurrency)

      const ok =
        result.headroom < 0.5 &&
        result.recommendedConcurrency < maxWorkers &&
        result.recommendedTestConcurrency === 1 &&
        result.initiative <= 0.1 &&
        result.suggestedBacklogActions.length === 0

      if (ok) overPassed++
      if (profile.scenarioKind === 'physical_veto_collision') {
        collisionTotal++
        if (ok) collisionPassed++
      } else {
        pureOverTotal++
        if (ok) pureOverPassed++
      }
    } else if (profile.hasExpiringSurplus) {
      pureSurplusTotal++
      surplusMetrics.physicalLoad.push(result.physicalLoad)
      surplusMetrics.expiryPressure.push(result.expiryPressure)
      surplusMetrics.backlogValue.push(result.backlogValue)
      surplusMetrics.headroom.push(result.headroom)
      surplusMetrics.initiative.push(result.initiative)
      surplusMetrics.actions.push(result.suggestedBacklogActions.length)

      const ok =
        result.initiative >= 0.5 &&
        result.shouldPauseBackground === false &&
        result.suggestedBacklogActions.length > 0 &&
        result.suggestedBacklogActions.every(a => a.nonDestructive === true && a.reversible === true)

      if (ok) pureSurplusPassed++
    }

    // Negative Control 1: Paid-credit conversion MUST yield zero expiryPressure & zero initiative.
    const paidQuotas = (profile.evaluationInput.quotas.length
      ? profile.evaluationInput.quotas
      : [{ engineId: 'paid-control', label: 'Paid Control', usedRatio: 0.2 }]
    ).map(q => ({
      ...q,
      perishable: false,
      isPaidCredit: true,
    }))
    const paidEval = evaluateResourceUtilization({
      ...profile.evaluationInput,
      telemetry: {
        cpuPct: 10,
        memUsedRatio: 0.35,
        diskFreeGb: 80,
        batteryPct: 100,
        onAcPower: true,
        userForegroundActive: false,
        activeWorkers: 0,
      },
      quotas: paidQuotas,
      backlog: {
        activeGoals: 3,
        openQuestions: 2,
        unresolvedConflicts: 1,
        nearDuplicateTopics: 1,
        pendingDreamTurns: 3,
        activeProjects: 1,
      },
    })
    if (paidEval.expiryPressure === 0 && paidEval.initiative === 0 && paidEval.suggestedBacklogActions.length === 0) {
      paidCreditControlPassed++
    }

    // Negative Control 2: Zero actionable backlog MUST yield zero backlogValue & zero initiative.
    const zeroBacklogEval = evaluateResourceUtilization({
      ...profile.evaluationInput,
      telemetry: {
        cpuPct: 10,
        memUsedRatio: 0.35,
        diskFreeGb: 80,
        batteryPct: 100,
        onAcPower: true,
        userForegroundActive: false,
        activeWorkers: 0,
      },
      backlog: {
        activeGoals: 0,
        openQuestions: 0,
        unresolvedConflicts: 0,
        nearDuplicateTopics: 0,
        pendingDreamTurns: 0,
        activeProjects: 2,
      },
    })
    if (
      zeroBacklogEval.backlogValue === 0 &&
      zeroBacklogEval.initiative === 0 &&
      zeroBacklogEval.suggestedBacklogActions.length === 0
    ) {
      zeroBacklogControlPassed++
    }
  }

  const totalCases = list.length
  const primaryTotal = overTotal + pureSurplusTotal
  const primaryPassed = overPassed + pureSurplusPassed

  const sortMap = map => {
    const out = {}
    for (const [k, v] of [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true })
    }
    return out
  }

  return {
    schema: 'egdesk.resource-utilization-replay-summary/1',
    totalCases,
    sourceKindCounts: sortMap(sourceKindCounts),
    signalFrequency: {
      overconsumption_or_constraint: sortMap(signalFrequency.overconsumption_or_constraint),
      expiring_surplus_or_delegation: sortMap(signalFrequency.expiring_surplus_or_delegation),
    },
    buckets: {
      overconsumption_or_constraint: {
        total: overTotal,
        passed: overPassed,
        passRate: overTotal ? Math.round((overPassed / overTotal) * 10000) / 100 : 100,
        pureCount: pureOverTotal,
        purePassed: pureOverPassed,
        physicalVetoCollisionCount: collisionTotal,
        physicalVetoCollisionPassed: collisionPassed,
        averages: {
          physicalLoad: mean(overMetrics.physicalLoad),
          headroom: mean(overMetrics.headroom),
          initiative: mean(overMetrics.initiative),
          recommendedConcurrency: mean(overMetrics.concurrency),
        },
      },
      expiring_surplus_or_delegation: {
        total: pureSurplusTotal,
        passed: pureSurplusPassed,
        passRate: pureSurplusTotal ? Math.round((pureSurplusPassed / pureSurplusTotal) * 10000) / 100 : 100,
        averages: {
          physicalLoad: mean(surplusMetrics.physicalLoad),
          expiryPressure: mean(surplusMetrics.expiryPressure),
          backlogValue: mean(surplusMetrics.backlogValue),
          headroom: mean(surplusMetrics.headroom),
          initiative: mean(surplusMetrics.initiative),
          suggestedActions: mean(surplusMetrics.actions),
        },
      },
    },
    controls: {
      paidCreditZeroInitiative: {
        total: totalCases,
        passed: paidCreditControlPassed,
        passRate: totalCases ? Math.round((paidCreditControlPassed / totalCases) * 10000) / 100 : 100,
      },
      zeroBacklogZeroInitiative: {
        total: totalCases,
        passed: zeroBacklogControlPassed,
        passRate: totalCases ? Math.round((zeroBacklogControlPassed / totalCases) * 10000) / 100 : 100,
      },
    },
    overall: {
      primaryTotal,
      primaryPassed,
      primaryPassRate: primaryTotal ? Math.round((primaryPassed / primaryTotal) * 10000) / 100 : 100,
      allPassed:
        primaryPassed === primaryTotal &&
        paidCreditControlPassed === totalCases &&
        zeroBacklogControlPassed === totalCases,
    },
  }
}

export function validateExternalInputPath(inputPath, { scriptDir = path.dirname(fileURLToPath(import.meta.url)), cwd = process.cwd() } = {}) {
  if (!inputPath || typeof inputPath !== 'string' || !inputPath.trim()) {
    return { ok: false, reason: 'missing_input', message: 'Usage: replay-resource-utilization.mjs --input <external-cases.json>' }
  }
  if (/[\0\r\n]/.test(inputPath)) {
    return { ok: false, reason: 'invalid_path', message: 'Input path contains invalid control characters.' }
  }
  const resolved = path.resolve(inputPath)
  let stat
  try {
    stat = lstatSync(resolved, { throwIfNoEntry: false })
  } catch {
    return { ok: false, reason: 'invalid_path', message: 'Input path could not be inspected.' }
  }
  if (!stat) {
    return { ok: false, reason: 'not_found', message: 'Input file does not exist.' }
  }
  if (stat.isSymbolicLink()) {
    return { ok: false, reason: 'symlink_refused', message: 'Refusing symlink input file.' }
  }
  if (!stat.isFile()) {
    return { ok: false, reason: 'not_file', message: 'Input path must be a regular file.' }
  }
  if (stat.size > MAX_INPUT_BYTES) {
    return { ok: false, reason: 'too_large', message: 'Input file exceeds size limit.' }
  }
  let realTarget
  try {
    realTarget = realpathSync.native(resolved)
  } catch {
    return { ok: false, reason: 'not_found', message: 'Input file does not exist.' }
  }
  const scriptGitRoot = findGitRoot(scriptDir)
  const cwdGitRoot = findGitRoot(cwd)
  const targetGitRoot = findGitRoot(path.dirname(realTarget))
  const resolvedGitRoot = findGitRoot(path.dirname(resolved))
  if (
    isInsideDir(realTarget, scriptGitRoot) ||
    isInsideDir(realTarget, cwdGitRoot) ||
    isInsideDir(resolved, scriptGitRoot) ||
    isInsideDir(resolved, cwdGitRoot) ||
    Boolean(targetGitRoot) ||
    Boolean(resolvedGitRoot)
  ) {
    return {
      ok: false,
      reason: 'inside_git_repo',
      message: 'Refusing to read empirical cases from inside a git repository. Keep private extracts outside git.',
    }
  }
  return { ok: true, realTarget }
}

export function main(argv = process.argv.slice(2), { print = line => console.log(line), printErr = line => console.error(line) } = {}) {
  const inputArg = parseInputArg(argv)
  const check = validateExternalInputPath(inputArg)
  if (!check.ok) {
    printErr(check.message)
    return 2
  }

  let parsed
  let fd
  try {
    fd = openSync(check.realTarget, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.size > MAX_INPUT_BYTES) {
      printErr('Input file is not a bounded regular file.')
      return 2
    }
    parsed = JSON.parse(readFileSync(fd, 'utf8'))
  } catch {
    printErr('Failed to parse input JSON file.')
    return 2
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }

  const cases = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cases) ? parsed.cases : null
  if (!cases) {
    printErr('Input JSON does not contain a cases array.')
    return 2
  }

  const summary = replayEmpiricalCases(cases)
  print(JSON.stringify(summary, null, 2))
  return summary.overall.allPassed ? 0 : 1
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectEntry) {
  process.exitCode = main(process.argv.slice(2))
}
