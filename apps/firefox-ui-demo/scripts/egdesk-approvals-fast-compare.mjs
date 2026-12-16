#!/usr/bin/env node
// c32: per-turn latency of the approval scenario, today's path against the decision-first path, from two real-engine check output folders.
//   node scripts/egdesk-approvals-fast-compare.mjs <out dir of real-engine-approval-words-v1> <out dir of real-engine-approvals-fast-v1>
// Prints, for the question turn and for each reply, latencyMs of every sub-turn, the engine turns and the commands run (from the turn records). Reads records only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const PAIRS = Object.freeze([
  ['just-do-it', 'approval-just-do-it', 'approvals-fast-just-do-it'],
  ['wait-no', 'approval-wait-no', 'approvals-fast-wait-no'],
])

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

function checkPrefixesNoSymlink(absPath, label) {
  const root = path.parse(absPath).root
  const parts = absPath.slice(root.length).split(path.sep).filter(Boolean)
  let cur = root
  for (const part of parts) {
    cur = path.join(cur, part)
    if (isMacOsSystemRootSymlink(cur)) continue
    let st
    try { st = fs.lstatSync(cur) } catch (error) { if (error?.code === 'ENOENT') break; throw error }
    if (st.isSymbolicLink()) throw new Error(`${label} refuses symlink or symlink ancestor: ${absPath}`)
  }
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
  checkPrefixesNoSymlink(resolved, label)
  if (isLiveUserAppDataPath(resolved)) {
    throw new Error(`${label} refuses live user Firefox or EG-Desk directory: ${rawPath}`)
  }
  return resolved
}

function assertRealDirectory(rawPath, label) {
  const resolved = assertSafePath(rawPath, label)
  const st = fs.lstatSync(resolved)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${label} must be a real non-symlink directory: ${rawPath}`)
  return resolved
}

function readRecordNoFollow(dir, set, id) {
  const recordsDir = path.join(dir, 'records')
  const setDir = path.join(recordsDir, set)
  const file = path.join(setDir, `${id}.json`)
  for (const sub of [recordsDir, setDir]) {
    const st = fs.lstatSync(sub)
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`refusing symlink or non-directory: ${sub}`)
  }
  const info = fs.lstatSync(file)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`refusing symlink or non-regular record file: ${file}`)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`record file changed before reading: ${file}`)
    }
    const parsed = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || hasForbiddenKey(parsed)) {
      throw new Error(`record JSON is invalid or contains forbidden prototype keys: ${file}`)
    }
    return parsed
  } finally {
    fs.closeSync(fd)
  }
}

const cleanCell = value => String(value ?? '-').replace(/[\t\r\n]+/g, ' ')

const rowOf = (rec, i) => {
  const t = rec?.turns?.[i]
  if (!t || typeof t !== 'object') return null
  const sub = Array.isArray(t.subTurns) ? t.subTurns : []
  return {
    latencyMs: sub.reduce((n, s) => n + (typeof s?.latencyMs === 'number' && Number.isFinite(s.latencyMs) ? s.latencyMs : 0), 0),
    status: sub.at(-1)?.status ?? null,
    engineTurns: t.decisionFirst?.engineTurns ?? (t.engineRequests?.['turn/start'] ?? null),
    reason: t.decisionFirst?.reason ?? null,
    commandsRan: sub.flatMap(s => (Array.isArray(s?.commandsRan) ? s.commandsRan : [])).length,
    aborted: rec?.aborted ?? null,
    ok: rec?.ok === true && !rec?.aborted && t.ok !== false && sub.at(-1)?.status !== 'timeout'
      && (Array.isArray(t.expectations) ? t.expectations.every(e => e?.ok === true) : true),
  }
}

export function parseArgs(argv) {
  const positionals = []
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg) throw new Error('empty argument is not allowed')
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    positionals.push(arg)
  }
  if (positionals.length !== 2) {
    throw new Error('usage: egdesk-approvals-fast-compare.mjs <approval-words out dir> <approvals-fast out dir>')
  }
  return { slow: positionals[0], fast: positionals[1] }
}

export function compareApprovalsFast(slowDir, fastDir) {
  const slow = assertRealDirectory(slowDir, 'slow out dir')
  const fast = assertRealDirectory(fastDir, 'fast out dir')
  const lines = [['conversation', 'turn', 'today ms', 'fast ms', 'fast reason', 'engine turns today -> fast', 'ran today -> fast']]
  const failures = []
  let comparedRows = 0
  for (const [name, a, b] of PAIRS) {
    let ra, rb
    try { ra = readRecordNoFollow(slow, 'real-engine-approval-words-v1', a) } catch (error) { failures.push(`${name} (today): ${error.message}`); ra = null }
    try { rb = readRecordNoFollow(fast, 'real-engine-approvals-fast-v1', b) } catch (error) { failures.push(`${name} (fast): ${error.message}`); rb = null }
    for (const [i, label] of [[0, 'question'], [1, 'reply']]) {
      const x = rowOf(ra, i), y = rowOf(rb, i)
      if (!x || !y) failures.push(`${name}/${label}: missing turn data`)
      else {
        comparedRows++
        if (!x.ok) failures.push(`${name}/${label} (today): failed or aborted/timeout`)
        if (!y.ok) failures.push(`${name}/${label} (fast): failed or aborted/timeout`)
      }
      lines.push([
        cleanCell(name),
        cleanCell(label),
        x ? cleanCell(`${x.latencyMs}${x.status === 'timeout' ? ' (timeout)' : ''}`) : '-',
        y ? cleanCell(`${y.latencyMs}${y.status === 'timeout' ? ' (timeout)' : ''}`) : '-',
        cleanCell(y?.reason ?? '-'),
        cleanCell(`${x?.engineTurns ?? '-'} -> ${y?.engineTurns ?? '-'}`),
        cleanCell(`${x?.commandsRan ?? '-'} -> ${y?.commandsRan ?? '-'}`),
      ])
    }
  }
  return { lines, ok: comparedRows > 0 && failures.length === 0, failures }
}

export function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(error.message); return 2 }
  let result
  try { result = compareApprovalsFast(opts.slow, opts.fast) } catch (error) { printError(error.message); return 1 }
  for (const l of result.lines) print(l.join('\t'))
  if (!result.ok) {
    for (const f of result.failures) printError(`FAIL: ${f}`)
    return 1
  }
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
