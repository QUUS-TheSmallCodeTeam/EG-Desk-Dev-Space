#!/usr/bin/env node
// node scripts/egdesk-cost-model.mjs --journey <journey results.json> --rows <evidence rows.json> [--out <file>]
// Prints the per-feature cost model (helper/egdesk-cost-model.mjs). Reads two files, writes at most --out (0600), sends nothing.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCostModel } from '../helper/egdesk-cost-model.mjs'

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

function validateOutputFile(rawPath, label = '--out') {
  const resolved = assertSafePath(rawPath, label)
  const parent = path.dirname(resolved)
  const pst = fs.lstatSync(parent)
  if (pst.isSymbolicLink() || !pst.isDirectory()) throw new Error(`${label} parent must be a real directory: ${parent}`)
  try {
    const existing = fs.lstatSync(resolved)
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error(`${label} refuses symlink or non-regular target: ${rawPath}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return resolved
}

function writePrivateNoFollow(rawPath, text, label = '--out') {
  const resolved = validateOutputFile(rawPath, label)
  const fd = fs.openSync(resolved, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0), 0o600)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) throw new Error(`${label} refuses non-regular target: ${rawPath}`)
    fs.fchmodSync(fd, 0o600)
    fs.writeFileSync(fd, text, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

export function parseArgs(argv) {
  const opts = { journey: null, rows: null, out: null }
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--journey' || arg === '--rows' || arg === '--out') {
      if (seen.has(arg)) throw new Error(`duplicate option ${arg}`)
      seen.add(arg)
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a file path`)
      const val = argv[++i]
      if (!val || val.startsWith('-')) throw new Error(`${arg} requires a non-flag path, got ${val}`)
      if (arg === '--journey') opts.journey = val
      else if (arg === '--rows') opts.rows = val
      else opts.out = val
      continue
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    throw new Error(`unexpected positional argument: ${arg}`)
  }
  if (!opts.journey || !opts.rows) {
    throw new Error('usage: egdesk-cost-model.mjs --journey <journey results.json> --rows <rows.json> [--out <file>]')
  }
  return opts
}

export function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(redactSecrets(error.message)); return 2 }
  try {
    if (opts.out) validateOutputFile(opts.out, '--out')
    const journey = readJsonNoFollow(opts.journey, '--journey')
    if (!isPlainObject(journey) || !Array.isArray(journey.steps)) {
      throw new Error('--journey must be a JSON object with a steps array')
    }
    const rows = readJsonNoFollow(opts.rows, '--rows')
    if (!isPlainObject(rows) || !Array.isArray(rows.requests)) {
      throw new Error('--rows must be a JSON object with a requests array')
    }
    const model = buildCostModel({ journey, requests: rows.requests })
    const text = JSON.stringify(model, null, 1)
    if (opts.out) writePrivateNoFollow(opts.out, `${text}\n`, '--out')
    else print(text)
    return 0
  } catch (error) {
    printError(redactSecrets(error.message))
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
