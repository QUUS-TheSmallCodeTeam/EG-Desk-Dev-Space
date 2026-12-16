#!/usr/bin/env node
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { ALLON_PLAN_FILE, FAMILY_PLAN_FILES, HARD_LIMITS, RECORDED_PLAN_FILE, RENAMED_PLAN_FILE, estimateLive, loadLivePlan, runLive } from '../helper/egdesk-browser-live-runner.mjs'

// LIVE browser-task measurement: the product's objective browser loop over synthetic pages, the monthly tax-invoice journey
// pre-registered in scripts/egdesk-browser-live-plan.json. Dry run by default.
//   node scripts/egdesk-browser-live-measure.mjs [--plan recorded|allon|renamed|statement|delivery|settings|stability|settings-error|holdout|holdout-rerun|holdout2|stuck|entry|entry2|entry3|holdout2b|regression]                          # dry run: prints the plan and its size, sends nothing
//   plans: default browser-live-v2 (month 1 + changed page), recorded = browser-live-recorded-v3 (month 2 + renamed business), renamed = browser-live-renamed-v3 (c17 re-measure: renamed + SSO page),
//   allon = browser-live-allon-v1 (Main's all-on s10/s11 pages)
//   OPENAI_API_KEY=... node scripts/egdesk-browser-live-measure.mjs --send [--out results.json]    # real, after approval
// The key is read from OPENAI_API_KEY only and is never printed or written. No retries; the first failed request, the request limit
// (14), the input-token ceiling (12k) or the first hard/absolute failure stops the journey.

// c19: statement / delivery / settings are the generalisation families (egdesk-browser-live-families.mjs)
export const PLAN_FILES = Object.freeze({ recorded: RECORDED_PLAN_FILE, allon: ALLON_PLAN_FILE, renamed: RENAMED_PLAN_FILE, ...FAMILY_PLAN_FILES })
const CTRL = /[\u0000-\u001f\u007f]/

function redactSecrets(text, secret) {
  let s = String(text ?? '')
  if (typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[REDACTED_KEY]')
  return s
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

function validateOutputFile(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath) || /[\\/]+$/.test(rawPath)) {
    throw new Error('invalid --out file path')
  }
  const resolved = path.resolve(rawPath)
  if (isLiveUserDataPath(resolved)) throw new Error('refusing --out inside live EG-Desk or Firefox user data')
  let cur = resolved
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) throw new Error(`refusing symbolic link in --out path: ${cur}`)
      if (cur === resolved && !st.isFile()) throw new Error(`--out is not a regular file: ${resolved}`)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  const parentDir = path.dirname(resolved)
  const pst = lstatSync(parentDir)
  const darwinParent = process.platform === 'darwin' && (parentDir === '/tmp' || parentDir === '/var')
  if ((pst.isSymbolicLink() && !darwinParent) || (!darwinParent && !pst.isDirectory())) {
    throw new Error(`--out directory invalid: ${parentDir}`)
  }
  return resolved
}

function writeFile0600NoFollow(filePath, content) {
  const resolved = validateOutputFile(filePath)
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

export function parseBrowserLiveArgs(argv) {
  const valued = new Set(['--plan', '--out'])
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
  const planName = parsed.get('--plan') ?? null
  if (planName !== null && !Object.hasOwn(PLAN_FILES, planName)) {
    return { error: `unknown --plan (${Object.keys(PLAN_FILES).join(' | ')})` }
  }
  return { send, planName, out: parsed.get('--out') ?? null }
}

export async function main(argv = process.argv.slice(2), { env = null, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), printTable = rows => console.table(rows) } = {}) {
  const parsed = parseBrowserLiveArgs(argv)
  if (parsed.error) { printError(parsed.error); return 2 }
  const { send, planName, out } = parsed
  if (out) {
    try { validateOutputFile(out) } catch (error) { printError(redactSecrets(error?.message ?? 'invalid --out')); return 2 }
  }
  const apiKey = send ? (env ? env.OPENAI_API_KEY : process.env.OPENAI_API_KEY) ?? null : null
  try {
    const plan = planName ? loadLivePlan(PLAN_FILES[planName]) : loadLivePlan()
    printTable(plan.checks.map(c => ({ check: c.id, phase: c.phase, severity: c.severity })))
    const estimate = await estimateLive({ plan })
    print(JSON.stringify({ plan: plan.set, planSha256: plan.sha256, note: 'sizes from a scripted stand-in that answers as the plan expects, not a model; the real loop is adaptive',
      estimatedRequests: estimate.requests, perPhase: estimate.perPhase, estimatedInputTokens: estimate.estInputTokens, requestLimit: plan.maxRequests, tokenCeiling: plan.tokenCeiling,
      hardLimits: HARD_LIMITS, standInPasses: estimate.scorecard.pass }))
    const outcome = await runLive({ key: apiKey, send, plan,
      ...(send ? { fetchImpl: stampingFetch(fetchImpl, { file: sendStampPath(env ?? process.env), runner: `browser-live-measure ${plan.set}` }) } : {}) })
    print(JSON.stringify({ sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, inputTokens: outcome.usage.inputTokens, limits: outcome.limits }))
    if (outcome.scorecard) {
      print(JSON.stringify({ pass: outcome.scorecard.pass, hardFailures: outcome.scorecard.hardFailures, absolute: outcome.scorecard.absolute, softMisses: outcome.scorecard.softMisses,
        requests: outcome.requests.map(r => ({ phase: r.phase, stage: r.stage, status: r.status, inputTokens: r.inputTokens, answers: r.answers })) }, null, 1))
      if (out) writeFile0600NoFollow(out, JSON.stringify(outcome, null, 1))
    }
    if (send && outcome.stoppedBecause === 'no_key') { printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent'); return 3 }
    if (outcome.scorecard && !outcome.scorecard.pass) return 1
    if (send && outcome.stoppedBecause) return 1
    return 0
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'measurement failed', apiKey))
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
