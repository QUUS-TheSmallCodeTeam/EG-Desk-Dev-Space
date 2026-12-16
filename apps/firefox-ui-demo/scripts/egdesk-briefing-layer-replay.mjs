#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LAYER_REPLAY_DIR, buildLayerReplayPlan, replayLayers } from '../helper/egdesk-briefing-layer-replay.mjs'

// The Decisions-only replay of the briefing's layers on recorded real inputs (lane L4 c46). Sends nothing, reads no key, starts no engine.
//   node scripts/egdesk-briefing-layer-replay.mjs                      # rebuild the plan and compare with the committed files
//   node scripts/egdesk-briefing-layer-replay.mjs --write              # write plan.json and requests/<id>.json
//   node scripts/egdesk-briefing-layer-replay.mjs --results <file>     # feed the runner's results back through the product flow: layers, code-built checks, timings (exit 1 on a hard failure)
// Main sends the plan with the runner: node scripts/egdesk-decision-real-measure.mjs proofs/decision-real-measure/briefing-layer-replay/plan.json --send --out <results.json>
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
  const opts = { write: false, results: null }
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--write') {
      if (seen.has('--write')) throw new Error('duplicate flag --write')
      seen.add('--write')
      opts.write = true
      continue
    }
    if (arg === '--results') {
      if (seen.has('--results')) throw new Error('duplicate option --results')
      seen.add('--results')
      if (i + 1 >= argv.length) throw new Error('--results requires a file path')
      const val = argv[++i]
      if (!val || val.startsWith('-')) throw new Error(`--results requires a non-flag path, got ${val}`)
      opts.results = val
      continue
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    throw new Error(`unexpected positional argument: ${arg}`)
  }
  if (opts.write && opts.results) throw new Error('--write cannot be combined with --results')
  return opts
}

export async function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(redactSecrets(error.message)); return 2 }
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', LAYER_REPLAY_DIR)

  if (opts.results) {
    try {
      const file = readJsonNoFollow(opts.results, '--results')
      if (!isPlainObject(file)) throw new Error('--results file must contain a JSON object')
      const rows = file.results !== undefined ? file.results : file
      if (!isPlainObject(rows) || Object.keys(rows).length === 0) throw new Error('--results must contain a non-empty results object')
      const failedRequests = []
      for (const [id, r] of Object.entries(rows)) {
        if (!isPlainObject(r)) throw new Error(`invalid result entry for ${id}`)
        if (r.status !== undefined && r.status !== 200) failedRequests.push(`${id}:status=${r.status}`)
      }
      const stoppedBecause = file.outcome?.stoppedBecause ?? null
      const report = await replayLayers({ results: file })
      print(JSON.stringify({ layers: report.layers, checks: report.checks.map(c => ({ name: c.name, severity: c.severity, pass: c.pass, observed: c.observed })) }, null, 1))
      print('== timings (ms): replay request / what check-29br\'s own flow measured for that stage')
      for (const t of report.table) print(`${t.id.padEnd(20)} ${String(t.ms).padStart(6)} / ${t.recordedMs}`)
      print(`total ${report.totalMs} ms over ${report.timings.length} requests, ${report.inputTokens} input tokens; hard failures: ${report.hardFailures.length ? report.hardFailures.join('; ') : 'none'}${failedRequests.length ? `; failed requests: ${failedRequests.join(', ')}` : ''}${stoppedBecause ? `; stoppedBecause: ${stoppedBecause}` : ''}`)
      return (report.hardFailures.length === 0 && failedRequests.length === 0 && !stoppedBecause) ? 0 : 1
    } catch (error) {
      printError(redactSecrets(error.message))
      return 1
    }
  }

  try {
    const built = await buildLayerReplayPlan()
    let differs = 0
    for (const [name, bytes] of [['plan.json', built.planBytes], ...built.files.map(f => [f.file, f.bytes])]) {
      const target = path.join(dir, name)
      if (opts.write) {
        writeFileNoFollow(target, bytes, name)
      } else {
        let same = false
        try { same = readFileNoFollow(target, name).equals(bytes) } catch { same = false }
        if (!same) { differs++; print(`differs: ${LAYER_REPLAY_DIR}/${name}`) }
      }
    }
    print(`== layer replay (${LAYER_REPLAY_DIR})`)
    for (const r of built.requests) print(`${r.id.padEnd(20)} est=${String(r.estInputTokens).padStart(5)}  sha256=${r.sha256.slice(0, 12)}  ${r.recordOnly ? 'record-only' : `${r.expect.length} checks (${r.expect.filter(e => e.severity === 'hard').length} hard)`}`)
    print(`${opts.write ? 'written' : differs ? 'DIFFERS' : 'matches'}: ${built.files.length + 1} files, ${built.totals.requests} requests, ${built.totals.questions} questions, ${built.totals.bytes} bytes, est input tokens ${built.totals.estInputTokens} of ceiling ${built.plan.tokenCeiling}`)
    print(`offline flows: ${JSON.stringify(built.flows)}`)
    return differs && !opts.write ? 1 : 0
  } catch (error) {
    printError(redactSecrets(error.message))
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, error => { console.error(redactSecrets(error?.message ?? error)); process.exitCode = 1 })
}
