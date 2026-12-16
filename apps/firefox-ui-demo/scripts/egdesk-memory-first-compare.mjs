#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Compares real-engine-memory-first-v1 and -v2 records: for every conversation and turn the engine seconds, whether it passed, what was settled before the engine (flag on) and the answer. Reads only.
//   node scripts/egdesk-memory-first-compare.mjs <records dir | record.json>…
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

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

const cleanCell = text => String(text ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ')

const turnFacts = (t, i) => {
  const sub = Array.isArray(t?.subTurns) ? t.subTurns.at(-1) : null
  const rec = t?.recording ?? t?.hooks?.recording ?? null
  const expectations = Array.isArray(t?.expectations) ? t.expectations : []
  const rawMs = sub?.latencyMs
  return {
    n: i + 1,
    ms: typeof rawMs === 'number' && Number.isFinite(rawMs) ? rawMs : null,
    ok: expectations.every(e => e?.ok === true),
    failed: expectations.filter(e => e?.ok !== true).map(e => e?.check ?? 'unknown'),
    settled: rec?.settled ?? null,
    answer: cleanCell(t?.posted?.at?.(-1) ?? '').slice(0, 90),
  }
}

/** compare(records) -> { lines, ok } for parsed records of the set (others are ignored). */
export function compare(all) {
  const list = Array.isArray(all) ? all : []
  const records = list.filter(r => r && typeof r === 'object' && !Array.isArray(r) && !hasForbiddenKey(r) && (r.set === 'real-engine-memory-first-v1' || r.set === 'real-engine-memory-first-v2'))
  const lines = ['| conversation | turn | ok | engine s | settled before engine | answer |', '|---|---|---|---|---|---|']
  let allTurnsOk = true
  for (const r of records) {
    const turns = Array.isArray(r.turns) ? r.turns : []
    for (const f of turns.map(turnFacts)) {
      if (!f.ok) allTurnsOk = false
      const s = f.settled
      const settled = !s ? '-' : cleanCell(`${s.inTime && s.sent ? 'yes' : 'no'} (${s.kind ?? 'none'}, ${s.ms ?? '?'} ms${s.conflict ? `, conflict ${s.conflict}` : ''}${s.contradictions?.found ? `, contradictions ${s.contradictions.found}` : ''}${s.stored ? ', page stored' : ''})`)
      lines.push(`| ${cleanCell(r.id)} | ${f.n} | ${f.ok ? 'ok' : `FAIL ${cleanCell(f.failed.join(','))}`} | ${f.ms === null ? '?' : (f.ms / 1000).toFixed(1)} | ${settled} | ${f.answer} |`)
    }
  }
  const get = (id, n) => (records.find(r => r.id === id)?.turns ?? []).map(turnFacts)[n - 1] ?? null
  const off = get('own-confirm-off', 2), on = get('own-confirm-first', 2)
  if (off?.ms != null && on?.ms != null) lines.push('', `turn 2 (the statement): engine ${(off.ms / 1000).toFixed(1)} s without the flag, ${(on.ms / 1000).toFixed(1)} s with it; the person's "응 맞아" confirms at turn ${on && get('own-confirm-first', 3)?.ok ? 3 : '?'} with the flag (turn 4 without it)`)
  return { lines, ok: records.length > 0 && allTurnsOk && records.every(r => r.ok === true && !r.aborted && Array.isArray(r.turns) && r.turns.length > 0) }
}

export function parseArgs(argv) {
  const inputs = []
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg) throw new Error('empty argument is not allowed')
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    inputs.push(arg)
  }
  if (!inputs.length) throw new Error('usage: egdesk-memory-first-compare.mjs <records dir | record.json>…')
  return { inputs }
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

export function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(error.message); return 2 }
  let records
  try { records = loadRecords(opts.inputs) } catch (error) { printError(error.message); return 1 }
  const out = compare(records)
  print(out.lines.join('\n'))
  return out.ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
