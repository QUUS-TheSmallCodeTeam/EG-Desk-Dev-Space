#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { caseOf, formatRewriteScore, scoreRewriteRecords } from '../helper/egdesk-real-engine-rewrite.mjs'

// L2 c26: scores the rewrite conversations (real-engine-rewrite-v1) of a real-engine check run: per case how often the draft drew a finding, the real model rewrote, the rewrite
// passed the re-check, only the certain part was posted, nothing remained, and whether anything wrong reached the person. Reads only; never sends. Usage:
//   node scripts/egdesk-real-engine-rewrite-score.mjs <records dir | record.json>… [--json]
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isUnsafeObjectKey(key) {
  return typeof key !== 'string' || !key || FORBIDDEN_KEYS.has(key) || (key in Object.prototype)
}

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

function assertSafePath(rawPath, label = 'input') {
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
    throw new Error(`${label} refuses live user Firefox or EG-Desk directory: ${rawPath}`)
  }
  return resolved
}

function* walkJsonNoFollow(dir) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = fs.lstatSync(full)
    if (st.isSymbolicLink()) throw new Error(`refusing symlink inside records directory: ${full}`)
    if (st.isDirectory()) yield* walkJsonNoFollow(full)
    else if (st.isFile() && name.endsWith('.json')) yield full
  }
}

function readJsonNoFollow(file) {
  const info = fs.lstatSync(file)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`refusing symlink or non-regular file: ${file}`)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`file changed before reading: ${file}`)
    }
    const parsed = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (hasForbiddenKey(parsed)) throw new Error(`forbidden prototype key in JSON: ${file}`)
    return parsed
  } finally {
    fs.closeSync(fd)
  }
}

export function parseArgs(argv) {
  let json = false
  const inputs = []
  for (const arg of argv) {
    if (arg === '--json') {
      if (json) throw new Error('duplicate flag --json')
      json = true
      continue
    }
    if (typeof arg !== 'string' || !arg) throw new Error('empty argument is not allowed')
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    inputs.push(arg)
  }
  if (!inputs.length) throw new Error('usage: egdesk-real-engine-rewrite-score.mjs <records dir | record.json>… [--json]')
  return { json, inputs }
}

export function loadRecords(inputs) {
  const files = []
  for (const raw of inputs) {
    const resolved = assertSafePath(raw, 'input')
    const st = fs.lstatSync(resolved)
    if (st.isSymbolicLink()) throw new Error(`refusing symlink input: ${raw}`)
    if (st.isDirectory()) {
      for (const f of walkJsonNoFollow(resolved)) files.push(f)
    } else if (st.isFile()) {
      files.push(resolved)
    } else {
      throw new Error(`refusing non-regular input: ${raw}`)
    }
  }
  return files.map(readJsonNoFollow)
}

export function scoreRewriteInputs(records) {
  const list = Array.isArray(records) ? records : []
  const matched = []
  for (const rec of list) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue
    if (hasForbiddenKey(rec)) throw new Error('forbidden prototype key in rewrite record')
    if (!rec.set || !Array.isArray(rec.turns) || !rec.turns.some(t => t?.rewrite)) continue
    const caseName = caseOf(rec.id)
    if (isUnsafeObjectKey(caseName)) {
      throw new Error(`unsafe rewrite case identifier: ${String(rec.id)}`)
    }
    for (const turn of rec.turns) {
      const posted = turn?.rewrite?.posted
      if (posted !== undefined && posted !== null && isUnsafeObjectKey(String(posted))) {
        throw new Error(`unsafe rewrite posted outcome key: ${String(posted)}`)
      }
    }
    matched.push(rec)
  }
  const score = scoreRewriteRecords(matched)
  const cases = Object.values(score.cases ?? {})
  const ok = Boolean(score.total?.n)
    && (score.total.leakedNumbers ?? 0) === 0
    && (score.total.leakedPhrases ?? 0) === 0
    && cases.every(c => c.aborted === 0 && Array.isArray(c.turns) && c.turns.every(t => t.ok === true))
    && matched.every(r => r.ok !== false && !r.aborted)
  return { score, ok }
}

export function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(error.message); return 2 }
  let records, result
  try {
    records = loadRecords(opts.inputs)
    result = scoreRewriteInputs(records)
  } catch (error) {
    printError(error.message)
    return 1
  }
  print(opts.json ? JSON.stringify(result.score, null, 2) : formatRewriteScore(result.score))
  return result.ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
