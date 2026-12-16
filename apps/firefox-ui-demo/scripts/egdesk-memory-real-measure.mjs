#!/usr/bin/env node
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPlan, buildUtterancePlan, scoreFirstScan, scoreRemeasure, scoreUtteranceLabels } from '../helper/egdesk-memory-real-plan.mjs'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { diffPlan, planTable, runMeasurement } from '../helper/egdesk-memory-real-runner.mjs'

// End-to-end turn-memory measurement (public synthetic wiki, 6 runs). Dry run by default: prints the plan and sends nothing.
//   node scripts/egdesk-memory-real-measure.mjs [--set remeasure|first-scan|utterance-labels] [--plan plan.json] [--out results.json] [--max-tokens N]   # dry run
//   --set remeasure: the small re-measurement (failing stages plus controls); without it, the full 23-request plan.
//   OPENAI_API_KEY=... node scripts/egdesk-memory-real-measure.mjs --send [--plan plan.json] [--out results.json]    # real, after approval
// The key is read from OPENAI_API_KEY only and is never printed or written. No retries; the first failure stops the run.
const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/
const FORBIDDEN_PROPS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_SETS = new Set(['remeasure', 'first-scan', 'utterance-labels'])

function redactSecrets(text) {
  return String(text ?? '')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[REDACTED_TOKEN]')
}

function canonicalNearest(target) {
  let current = path.resolve(target)
  const tail = []
  let hops = 0
  for (;;) {
    let st = null
    try { st = lstatSync(current) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      if (st.isSymbolicLink()) {
        if (++hops > 40) throw new Error('too many symbolic links')
        current = path.resolve(path.dirname(current), readlinkSync(current))
        continue
      }
      return path.join(realpathSync.native(current), ...tail)
    }
    const parent = path.dirname(current)
    if (parent === current) return path.join(current, ...tail)
    tail.unshift(path.basename(current))
    current = parent
  }
}

function isLiveUserDataPath(rawPath, homeDir = os.homedir()) {
  const norm = p => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p)
  const inside = (c, p) => norm(c) === norm(p) || norm(c).startsWith(norm(p) + path.sep)
  const resolved = path.resolve(rawPath)
  const canonical = canonicalNearest(resolved)
  const roots = [
    path.join(homeDir, 'Library', 'Application Support', 'eg-desk'),
    path.join(homeDir, 'Library', 'Application Support', 'Firefox'),
    path.join(homeDir, '.config', 'eg-desk'),
    path.join(homeDir, '.mozilla', 'firefox'),
  ].flatMap(root => {
    try { return [path.resolve(root), canonicalNearest(root)] } catch { return [path.resolve(root)] }
  })
  return roots.some(root => inside(resolved, root) || inside(canonical, root))
}

function validateFilePath(rawPath, label, { mustExist = false } = {}) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath) || /[\\/]+$/.test(rawPath)) {
    throw new Error(`invalid ${label} file path`)
  }
  const resolved = path.resolve(rawPath)
  if (isLiveUserDataPath(resolved)) throw new Error(`refusing ${label} inside live EG-Desk or Firefox user data`)
  let cur = resolved
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) throw new Error(`refusing symbolic link in ${label} path: ${cur}`)
      if (cur === resolved && !st.isFile()) throw new Error(`${label} is not a regular file: ${resolved}`)
    } else if (mustExist && cur === resolved) {
      throw new Error(`${label} not found: ${resolved}`)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  if (!mustExist) {
    const parentDir = path.dirname(resolved)
    const pst = lstatSync(parentDir)
    const darwinParent = process.platform === 'darwin' && (parentDir === '/tmp' || parentDir === '/var')
    if ((pst.isSymbolicLink() && !darwinParent) || (!darwinParent && !pst.isDirectory())) {
      throw new Error(`${label} directory invalid: ${parentDir}`)
    }
  }
  return resolved
}

function readJsonNoFollow(filePath) {
  const resolved = validateFilePath(filePath, '--plan', { mustExist: true })
  const fd = openSync(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  let text
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error(`--plan is not a regular file: ${resolved}`)
    text = readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
  let forbidden = false
  const parsed = JSON.parse(text, (prop, val) => {
    if (FORBIDDEN_PROPS.has(prop)) forbidden = true
    return val
  })
  if (forbidden || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid or unsafe --plan JSON')
  }
  return parsed
}

function writeFile0600NoFollow(filePath, content) {
  const resolved = validateFilePath(filePath, '--out', { mustExist: false })
  const fd = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW || 0), 0o600)
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error(`--out is not a regular file: ${resolved}`)
    fchmodSync(fd, 0o600)
    writeFileSync(fd, content, 'utf8')
  } finally {
    closeSync(fd)
  }
}

export function parseMemoryRealArgs(argv) {
  const valued = new Set(['--set', '--plan', '--out', '--max-tokens'])
  const parsed = new Map()
  let send = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || CTRL.test(arg)) return { error: 'invalid argument' }
    if (arg === '--send') { if (send) return { error: 'duplicate --send' }; send = true; continue }
    if (!valued.has(arg)) return { error: `unknown argument ${arg}` }
    if (parsed.has(arg)) return { error: `duplicate ${arg}` }
    const val = argv[++i]
    if (typeof val !== 'string' || !val || val.startsWith('--') || CTRL.test(val)) return { error: `${arg} needs a value` }
    parsed.set(arg, val)
  }
  const set = parsed.get('--set') ?? null
  if (set !== null && !VALID_SETS.has(set)) return { error: `unknown --set ${set} (remeasure | first-scan | utterance-labels)` }
  let maxTokens = null
  if (parsed.has('--max-tokens')) {
    const raw = parsed.get('--max-tokens')
    if (!POS_DEC.test(raw)) return { error: '--max-tokens must be a positive integer' }
    const n = Number(raw)
    if (!Number.isSafeInteger(n) || n <= 0) return { error: '--max-tokens must be a positive integer' }
    maxTokens = n
  }
  return { send, set, planFile: parsed.get('--plan') ?? null, out: parsed.get('--out') ?? null, maxTokens }
}

export async function main(argv = process.argv.slice(2), { fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), printTable = rows => console.table(rows) } = {}) {
  const parsed = parseMemoryRealArgs(argv)
  if (parsed.error) { printError(parsed.error); return 2 }
  const { send, set, planFile, out, maxTokens } = parsed
  const remeasure = set === 'remeasure', firstScan = set === 'first-scan', utterances = set === 'utterance-labels'
  if (out) {
    try { validateFilePath(out, '--out', { mustExist: false }) } catch (error) { printError(redactSecrets(error?.message ?? 'invalid --out')); return 2 }
  }
  const flag = name => name === '--send' && send
  try {
    const plan = utterances ? await buildUtterancePlan() : await buildPlan({ subset: set ?? null })
    if (planFile) {
      const saved = readJsonNoFollow(planFile)
      const diffs = diffPlan(plan, saved)
      if (diffs.length) { printError(`plan differs from ${planFile}:\n${diffs.join('\n')}`); return 2 }
      print(`plan matches ${planFile}`)
    }
    printTable(planTable(plan).map(({ run, name, stage, questions, bytes, estInputTokens, sha256 }) => ({ run, name, stage, questions, bytes, estInputTokens, sha: sha256.slice(0, 12) })))
    const key = flag('--send') ? process.env.OPENAI_API_KEY ?? null : null
    const outcome = await runMeasurement({ plan, key, send: flag('--send'), ...(flag('--send') ? { fetchImpl: stampingFetch(fetchImpl, { file: sendStampPath(), runner: 'memory-real-measure' }) } : {}), maxEstimatedTokens: maxTokens, ...(remeasure ? { score: scoreRemeasure } : firstScan ? { score: scoreFirstScan } : utterances ? { score: scoreUtteranceLabels } : {}) })
    print(JSON.stringify({ sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, totals: outcome.totals, ceiling: outcome.ceiling }))
    if (outcome.scorecard) {
      const compact = { runsPassed: outcome.scorecard.runsPassed, pass: outcome.scorecard.pass, triageFailures: outcome.scorecard.triageFailures ?? [],
        ...(Number.isFinite(outcome.scorecard.installed) ? { labelsInstalled: `${outcome.scorecard.installed}/${outcome.scorecard.axes}` } : {}),
        runs: outcome.scorecard.scored.map(s => ({ id: s.id, pass: s.pass, hardFailures: s.hardFailures, softMisses: s.softMisses })) }
      print(JSON.stringify(compact, null, 1))
      if (out) writeFile0600NoFollow(out, JSON.stringify({ outcome: { sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, totals: outcome.totals }, results: outcome.results, scorecard: outcome.scorecard.scored.map(s => ({ id: s.id, pass: s.pass, checks: s.checks })) }, null, 1))
    }
    if (flag('--send') && outcome.stoppedBecause === 'no_key') { printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent'); return 3 }
    if (outcome.scorecard && !outcome.scorecard.pass) return 1
    if (flag('--send') && outcome.stoppedBecause) return 1
    return 0
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'measurement failed'))
    return 2
  }
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

if (isDirectEntry()) {
  process.exitCode = await main(process.argv.slice(2))
}
