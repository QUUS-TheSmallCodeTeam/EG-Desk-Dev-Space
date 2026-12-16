#!/usr/bin/env node
// u4: the turn stage table from the decision-call log. Reads only; never sends, never writes. Usage:
//   node scripts/egdesk-decision-call-table.mjs db <copy of a chat-*.sqlite> [--since <ISO>] [--until <ISO>] [--engine claude|codex] [--json]
//       the bridge's chat store: COPY it first (cp the .sqlite and its -wal/-shm into a scratch folder, delete the copy afterwards); it is opened read-only
//   node scripts/egdesk-decision-call-table.mjs route <file.json> [--json]      the JSON of GET /chat/decision-calls (calls only, no stage times)
// Exit: 0 rows found, 1 none or error, 2 usage.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { formatCallTable, summarizeCalls, turnsFromChatDb, turnsFromRouteJson } from '../helper/egdesk-decision-call-table.mjs'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ALLOWED_ENGINES = new Set(['claude', 'codex'])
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
    throw new Error(`${label} refuses live user Firefox or EG-Desk path (copy to a scratch folder first): ${rawPath}`)
  }
  return resolved
}

function assertRegularFileNoFollow(rawPath, label) {
  const resolved = assertSafePath(rawPath, label)
  const info = fs.lstatSync(resolved)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${label} must be a regular non-symlink file: ${rawPath}`)
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`${label} changed before reading: ${rawPath}`)
    }
  } finally {
    fs.closeSync(fd)
  }
  return resolved
}

function readTextNoFollow(rawPath, label) {
  const resolved = assertSafePath(rawPath, label)
  const info = fs.lstatSync(resolved)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${label} must be a regular non-symlink file: ${rawPath}`)
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`${label} changed before reading: ${rawPath}`)
    }
    return fs.readFileSync(fd, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

export function parseArgs(argv) {
  const usage = 'usage: egdesk-decision-call-table.mjs db <chat sqlite COPY> [--since ISO] [--until ISO] [--engine claude|codex] [--json] | route <file.json> [--json]'
  const args = [...argv]
  const mode = args.shift()
  if (mode !== 'db' && mode !== 'route') throw new Error(usage)
  const opts = { mode, file: null, json: false, since: 0, until: Number.MAX_SAFE_INTEGER, engine: null }
  const seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--json') {
      if (seen.has('--json')) throw new Error('duplicate flag --json')
      seen.add('--json')
      opts.json = true
      continue
    }
    if (arg === '--since' || arg === '--until' || arg === '--engine') {
      if (mode !== 'db') throw new Error(`${arg} is only supported in db mode`)
      if (seen.has(arg)) throw new Error(`duplicate option ${arg}`)
      seen.add(arg)
      if (i + 1 >= args.length) throw new Error(`${arg} requires a value`)
      const val = args[++i]
      if (!val || val.startsWith('-')) throw new Error(`${arg} requires a non-flag value, got ${val}`)
      if (arg === '--engine') {
        if (!ALLOWED_ENGINES.has(val)) throw new Error(`invalid --engine (expected claude or codex): ${val}`)
        opts.engine = val
      } else {
        const parsed = Date.parse(val)
        if (Number.isNaN(parsed)) throw new Error('--since and --until are ISO times')
        if (arg === '--since') opts.since = parsed
        else opts.until = parsed
      }
      continue
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    if (opts.file !== null) throw new Error(`unexpected extra positional argument: ${arg}`)
    opts.file = arg
  }
  if (!opts.file) throw new Error(usage)
  if (opts.since > opts.until) throw new Error('--since must not be after --until')
  return opts
}

export function main(
  argv,
  {
    print = line => console.log(line),
    printError = line => console.error(line),
    open = file => new DatabaseSync(file, { readOnly: true }),
    read = null,
  } = {},
) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(redactSecrets(error.message)); return 2 }

  let turns = []
  try {
    if (opts.mode === 'db') {
      const safeDb = assertRegularFileNoFollow(opts.file, 'db')
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${safeDb}${suffix}`
        try {
          const st = fs.lstatSync(sidecar)
          if (st.isSymbolicLink() || !st.isFile()) throw new Error(`refusing symlink or non-regular sqlite sidecar: ${sidecar}`)
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      }
      const db = open(safeDb)
      try { turns = turnsFromChatDb(db, { since: opts.since, until: opts.until, engine: opts.engine }) } finally { db.close?.() }
    } else {
      const safeRoute = assertSafePath(opts.file, 'route')
      const rawText = typeof read === 'function' ? read(safeRoute) : readTextNoFollow(safeRoute, 'route')
      const parsed = JSON.parse(rawText)
      if (!isPlainObject(parsed) || hasForbiddenKey(parsed) || !Array.isArray(parsed.turns)) {
        throw new Error('route file must be a JSON object with a turns array and no forbidden keys')
      }
      turns = turnsFromRouteJson(parsed)
    }
  } catch (error) {
    printError(redactSecrets(error?.message ?? error))
    return 1
  }

  print(opts.json ? JSON.stringify({ turns: turns.map(t => ({ ...t, summary: summarizeCalls(t.calls) })) }, null, 2) : formatCallTable(turns).join('\n'))
  return turns.length ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2))
