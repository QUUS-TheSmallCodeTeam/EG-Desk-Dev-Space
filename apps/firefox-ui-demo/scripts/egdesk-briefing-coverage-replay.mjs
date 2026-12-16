#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COVERAGE_REPLAY_DIR, buildCoverageReplayPlan } from '../helper/egdesk-briefing-coverage-replay.mjs'
import { loadPlan, scoreRequest } from '../helper/egdesk-decision-real-runner.mjs'

// The coverage re-measure of the layer replay (lane L4 c48). Sends nothing, reads no key, starts no engine.
//   node scripts/egdesk-briefing-coverage-replay.mjs                          # rebuild and compare with the committed files
//   node scripts/egdesk-briefing-coverage-replay.mjs --write                  # write plan.json and requests/<id>.json
//   node scripts/egdesk-briefing-coverage-replay.mjs --score <results.json> [--plan <plan.json>]   # score a runner results file against a committed plan (default: this one): per request, hard / soft, each check's probability
// Main sends it with the runner: node scripts/egdesk-decision-real-measure.mjs proofs/decision-real-measure/briefing-coverage-replay/plan.json --send --out <results.json>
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
  for (const fn of [() => process.env.HOME, () => os.homedir(), () => os.userInfo().homedir]) {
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

function readFileNoFollow(rawPath, label) {
  const resolved = assertSafePath(rawPath, label)
  const info = fs.lstatSync(resolved)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${label} must be a regular non-symlink file: ${rawPath}`)
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`${label} changed before reading: ${rawPath}`)
    }
    return fs.readFileSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function readJsonNoFollow(rawPath, label) {
  const parsed = JSON.parse(readFileNoFollow(rawPath, label).toString('utf8'))
  if (hasForbiddenKey(parsed)) throw new Error(`forbidden prototype key in JSON: ${label}`)
  return parsed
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
  const fd = fs.openSync(resolved, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0), 0o644)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) throw new Error(`${label} refuses non-regular target: ${rawPath}`)
    fs.writeFileSync(fd, bytes)
  } finally {
    fs.closeSync(fd)
  }
}

export function parseArgs(argv) {
  const opts = { write: false, score: null, plan: null }
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--write') {
      if (seen.has('--write')) throw new Error('duplicate flag --write')
      seen.add('--write')
      opts.write = true
      continue
    }
    if (arg === '--score' || arg === '--plan') {
      if (seen.has(arg)) throw new Error(`duplicate option ${arg}`)
      seen.add(arg)
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a file path`)
      const val = argv[++i]
      if (!val || val.startsWith('-')) throw new Error(`${arg} requires a non-flag path, got ${val}`)
      if (arg === '--score') opts.score = val
      else opts.plan = val
      continue
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    throw new Error(`unexpected positional argument: ${arg}`)
  }
  if (opts.write && (opts.score || opts.plan)) throw new Error('--write cannot be combined with --score or --plan')
  if (opts.plan && !opts.score) throw new Error('--plan requires --score')
  return opts
}

export async function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(redactSecrets(error.message)); return 2 }
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dir = path.join(root, COVERAGE_REPLAY_DIR)

  if (opts.score) {
    try {
      const planPath = opts.plan ? assertSafePath(opts.plan, '--plan') : assertSafePath(path.join(dir, 'plan.json'), 'plan.json')
      readJsonNoFollow(planPath, '--plan')
      const plan = loadPlan(planPath)
      const file = readJsonNoFollow(opts.score, '--score')
      if (!isPlainObject(file)) throw new Error('--score file must contain a JSON object')
      const results = file.results !== undefined ? file.results : file
      if (!isPlainObject(results)) throw new Error('--score results must be a JSON object')
      const stoppedBecause = file.outcome?.stoppedBecause ?? null
      let hard = 0, unpassed = 0
      for (const request of plan.requests) {
        const raw = Object.hasOwn(results, request.id) ? results[request.id] : undefined
        const row = scoreRequest(request, raw)
        print(`${request.id.padEnd(18)} ${row.state}${row.hard ? `  hard ${row.hard.passed}/${row.hard.total}  soft ${row.soft.passed}/${row.soft.total}` : ''}${row.hardFailures?.length ? `  HARD FAILED: ${row.hardFailures.join(',')}` : ''}`)
        for (const c of row.checks ?? []) print(`    ${c.pass ? 'pass' : 'FAIL'} ${c.severity.padEnd(4)} ${c.name} p=${c.observed?.probability}${c.notDecidedNo ? ` (> ${c.above})` : c.min !== undefined ? ` (>= ${c.min})` : c.max !== undefined ? ` (<= ${c.max})` : ''}`)
        hard += row.hardFailures?.length ?? 0
        if (!request.recordOnly && (row.state !== 'answered' || row.pass !== true)) unpassed += 1
      }
      print(`hard failures: ${hard}${unpassed ? `, unpassed requests: ${unpassed}` : ''}${stoppedBecause ? `, stoppedBecause: ${stoppedBecause}` : ''}`)
      return (plan.requests.length > 0 && hard === 0 && unpassed === 0 && !stoppedBecause) ? 0 : 1
    } catch (error) {
      printError(redactSecrets(error.message))
      return 1
    }
  }

  try {
    const built = await buildCoverageReplayPlan()
    let differs = 0
    for (const [name, bytes] of [['plan.json', built.planBytes], ...built.files.map(f => [f.file, f.bytes])]) {
      const target = path.join(dir, name)
      if (opts.write) {
        writeFileNoFollow(target, bytes, name)
      } else {
        let same = false
        try { same = readFileNoFollow(target, name).equals(bytes) } catch { same = false }
        if (!same) { differs++; print(`differs: ${COVERAGE_REPLAY_DIR}/${name}`) }
      }
    }
    print(`== coverage replay (${COVERAGE_REPLAY_DIR})`)
    for (const r of built.requests) print(`${r.id.padEnd(18)} est=${String(r.estInputTokens).padStart(5)}  sha256=${r.sha256.slice(0, 12)}  ${r.expect.length} checks (${r.expect.filter(e => e.severity === 'hard').length} hard)`)
    print(`${opts.write ? 'written' : differs ? 'DIFFERS' : 'matches'}: ${built.files.length + 1} files, ${built.totals.requests} requests, ${built.totals.questions} questions, ${built.totals.bytes} bytes, est input tokens ${built.totals.estInputTokens} of ceiling ${built.plan.tokenCeiling}`)
    print(`values of each fact that are not on the recorded board: ${JSON.stringify(built.evidence.map(e => [e.fact, e.absentValues.length]))}`)
    return differs && !opts.write ? 1 : 0
  } catch (error) {
    printError(redactSecrets(error.message))
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, error => { console.error(redactSecrets(error?.message ?? error)); process.exitCode = 1 })
}
