#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildMemoryFirstReplayPlan, replayTimingReport } from '../helper/egdesk-c41-replay.mjs'

// L7 c41: the Decisions-only replay of the memory-first layer. It only writes files (and reads a results file); it never sends. Main runs the plan with scripts/egdesk-decision-real-measure.mjs after approval.
//   node scripts/egdesk-c41-replay.mjs plan <dir>          writes <dir>/memory-first-replay-v1/{plan.json,requests/}
//   node scripts/egdesk-c41-replay.mjs report <results.json> [plan.json]   prints per-request and per-turn-start timing against the turn-context budgets
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b/g

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const redactSecrets = text => String(text ?? '').replace(SECRET_TOKEN_RE, '[REDACTED]')

function hasForbiddenKey(value, depth = 0) {
  if (!value || typeof value !== 'object') return false
  if (depth > 32) return true
  if (Array.isArray(value)) return value.some(item => hasForbiddenKey(item, depth + 1))
  return Object.keys(value).some(key => FORBIDDEN_KEYS.has(key) || hasForbiddenKey(value[key], depth + 1))
}

function normalizeForPlatform(p) {
  return (process.platform === 'win32' || process.platform === 'darwin') ? p.toLowerCase() : p
}

function isAncestor(candidate, target) {
  const c = normalizeForPlatform(candidate)
  const t = normalizeForPlatform(target)
  return c === t || t.startsWith(`${c}${path.sep}`)
}

function canonicalWithMissingSuffix(absPath) {
  let cur = absPath
  const suffix = []
  while (true) {
    try {
      fs.lstatSync(cur)
      const base = fs.realpathSync.native(cur)
      return suffix.length ? path.join(base, ...suffix.reverse()) : base
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const parent = path.dirname(cur)
      if (parent === cur) return absPath
      suffix.push(path.basename(cur))
      cur = parent
    }
  }
}

function isLiveUserAppDataPath(absPath) {
  const canonical = canonicalWithMissingSuffix(absPath)
  const homes = new Set()
  for (const fn of [() => os.homedir(), () => os.userInfo().homedir]) {
    try {
      const h = fn()
      if (typeof h === 'string' && path.isAbsolute(h)) {
        homes.add(path.resolve(h))
        try { homes.add(fs.realpathSync.native(h)) } catch {}
      }
    } catch {}
  }
  const rels = [
    ['Library', 'Application Support', 'eg-desk'],
    ['Library', 'Application Support', 'Firefox'],
    ['.mozilla', 'firefox'],
    ['AppData', 'Roaming', 'Mozilla', 'Firefox'],
    ['AppData', 'Roaming', 'eg-desk'],
    ['AppData', 'Local', 'eg-desk'],
  ]
  for (const home of homes) {
    for (const rel of rels) {
      const dir = path.join(home, ...rel)
      let realDir = path.resolve(dir)
      try { realDir = fs.realpathSync.native(dir) } catch {}
      if (isAncestor(path.resolve(dir), canonical) || isAncestor(realDir, canonical)) return true
    }
  }
  return false
}

function isMacOsSystemRootSymlink(prefix) {
  if (process.platform !== 'darwin') return false
  if (prefix === '/tmp') {
    try { return fs.lstatSync('/tmp').isSymbolicLink() && fs.realpathSync.native('/tmp') === '/private/tmp' } catch { return false }
  }
  if (prefix === '/var') {
    try { return fs.lstatSync('/var').isSymbolicLink() && fs.realpathSync.native('/var') === '/private/var' } catch { return false }
  }
  return false
}

function assertSafePath(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath || /[\r\n\0]/.test(rawPath)) {
    throw new Error(`${label} must be a valid non-empty path`)
  }
  if (rawPath.length > 1 && /[\\/]$/.test(rawPath)) {
    throw new Error(`${label} must not have a trailing separator: ${rawPath}`)
  }
  if (rawPath.replace(/\\/g, '/').split('/').includes('..')) {
    let cur = path.isAbsolute(rawPath) ? path.parse(rawPath).root : process.cwd()
    for (const seg of rawPath.replace(/\\/g, '/').split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') { cur = path.dirname(cur); continue }
      cur = path.join(cur, seg)
      if (isMacOsSystemRootSymlink(cur)) continue
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) throw new Error(`${label} refuses symlink ancestor: ${rawPath}`)
      } catch (error) { if (error?.code === 'ENOENT') break; throw error }
    }
  }
  const resolved = path.resolve(rawPath)
  const root = path.parse(resolved).root
  let cur = root
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part)
    if (isMacOsSystemRootSymlink(cur)) continue
    let st
    try { st = fs.lstatSync(cur) } catch (error) { if (error?.code === 'ENOENT') break; throw error }
    if (st.isSymbolicLink()) throw new Error(`${label} refuses symlink or symlink ancestor: ${rawPath}`)
  }
  if (isLiveUserAppDataPath(resolved)) {
    throw new Error(`${label} refuses live user Firefox or EG-Desk path: ${rawPath}`)
  }
  return resolved
}

function readJsonNoFollow(rawPath, label) {
  const resolved = assertSafePath(rawPath, label)
  const info = fs.lstatSync(resolved)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${label} must be a regular non-symlink file: ${rawPath}`)
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`${label} changed before reading: ${rawPath}`)
    }
    const parsed = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (hasForbiddenKey(parsed)) throw new Error(`forbidden prototype key in JSON: ${label}`)
    return parsed
  } finally {
    fs.closeSync(fd)
  }
}

function writeFileNoFollow(rawPath, bytes, label = 'output') {
  const resolved = assertSafePath(rawPath, label)
  const parent = path.dirname(resolved)
  fs.mkdirSync(parent, { recursive: true })
  const pst = fs.lstatSync(parent)
  if (pst.isSymbolicLink() || !pst.isDirectory()) throw new Error(`${label} parent must be a real directory: ${parent}`)
  try {
    const existing = fs.lstatSync(resolved)
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error(`${label} refuses symlink or non-regular target: ${rawPath}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const fd = fs.openSync(resolved, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0), 0o600)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) throw new Error(`${label} refuses non-regular target: ${rawPath}`)
    fs.fchmodSync(fd, 0o600)
    fs.writeFileSync(fd, bytes)
  } finally {
    fs.closeSync(fd)
  }
}

export function parseArgs(argv) {
  const usage = 'usage: egdesk-c41-replay.mjs plan <dir> | report <results.json> [plan.json]'
  if (argv.length < 2) throw new Error(usage)
  const [mode, target, planFile, ...extra] = argv
  if (extra.length > 0) throw new Error(`unexpected extra argument: ${extra[0]}`)
  if (mode === 'plan') {
    if (planFile !== undefined) throw new Error(`unexpected extra argument: ${planFile}`)
    if (!target || target.startsWith('-')) throw new Error(`plan requires a non-flag directory path, got ${target}`)
    return { mode: 'plan', target, planFile: null }
  }
  if (mode === 'report') {
    if (!target || target.startsWith('-')) throw new Error(`report requires a non-flag results path, got ${target}`)
    if (planFile !== undefined && (!planFile || planFile.startsWith('-'))) {
      throw new Error(`report optional plan path must not be a flag, got ${planFile}`)
    }
    return { mode: 'report', target, planFile: planFile ?? null }
  }
  throw new Error(usage)
}

export async function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(redactSecrets(error.message)); return 2 }

  if (opts.mode === 'plan') {
    try {
      const targetDir = assertSafePath(opts.target, 'target directory')
      const { plan, files, estInputTokens } = await buildMemoryFirstReplayPlan()
      const out = assertSafePath(path.join(targetDir, plan.set), 'plan output directory')
      const reqDir = assertSafePath(path.join(out, 'requests'), 'requests directory')
      fs.mkdirSync(reqDir, { recursive: true, mode: 0o700 })
      const reqStat = fs.lstatSync(reqDir)
      if (reqStat.isSymbolicLink() || !reqStat.isDirectory()) throw new Error('requests path must be a real directory')
      for (const { file, bytes } of files) writeFileNoFollow(path.join(out, file), bytes, file)
      writeFileNoFollow(path.join(out, 'plan.json'), `${JSON.stringify(plan, null, 1)}\n`, 'plan.json')
      print(JSON.stringify({ set: plan.set, requests: plan.requests.map(r => `${r.id}:${r.estInputTokens}`), estInputTokens, tokenCeiling: plan.tokenCeiling }))
      return 0
    } catch (error) {
      printError(redactSecrets(error.message))
      return 1
    }
  }

  try {
    const results = readJsonNoFollow(opts.target, 'results.json')
    if (!isPlainObject(results)) throw new Error('results file must contain a JSON object')
    const resMap = results.results
    if (!isPlainObject(resMap) || Object.keys(resMap).length === 0) throw new Error('results file must contain a non-empty results object')
    const plan = opts.planFile ? readJsonNoFollow(opts.planFile, 'plan.json') : null
    if (plan !== null && (!isPlainObject(plan) || !Array.isArray(plan.requests) || plan.requests.length === 0)) {
      throw new Error('plan file must contain a JSON object with a non-empty requests array')
    }
    const stoppedBecause = results.outcome?.stoppedBecause ?? null
    const failedRows = []
    for (const [id, r] of Object.entries(resMap)) {
      if (!isPlainObject(r)) throw new Error(`invalid result row for ${id}`)
      if (r.status !== 200 || !Number.isFinite(r.elapsedMs)) failedRows.push(`${id}:status=${r.status}`)
    }
    const missingPlanned = plan
      ? plan.requests.filter(r => !r?.id || !Object.hasOwn(resMap, r.id)).map(r => r?.id ?? '(unknown)')
      : []
    const report = replayTimingReport(results, plan)
    print(report.text)
    const overBudget = report.chains.filter(c => c.within === false).map(c => c.id)
    if (stoppedBecause || failedRows.length > 0 || missingPlanned.length > 0 || overBudget.length > 0 || report.rows.length === 0) {
      printError(redactSecrets(
        `replay report failed: failedRows=${failedRows.length}, missingPlanned=${missingPlanned.length}, overBudget=${overBudget.join(',') || 'none'}, stoppedBecause=${stoppedBecause ?? 'none'}`,
      ))
      return 1
    }
    return 0
  } catch (error) {
    printError(redactSecrets(error.message))
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, error => { console.error(redactSecrets(error?.message ?? error)); process.exitCode = 1 })
}
