#!/usr/bin/env node
// L1 c32: read the records of a real-engine check run of real-engine-open-items-v1 and put the turns side by side: what the resolver settled, its one Decision request's ms, the turn's seconds,
// what ran. Reads files only.   node scripts/egdesk-open-items-compare.mjs <check output dir> [--json]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

function assertSafeDir(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || /[\r\n\0]/.test(rawPath)) {
    throw new Error('check output dir must be a valid non-empty path')
  }
  if (rawPath.length > 1 && /[\\/]$/.test(rawPath)) {
    throw new Error(`check output dir must not have a trailing separator: ${rawPath}`)
  }
  if (rawPath.replace(/\\/g, '/').split('/').includes('..')) {
    let cur = path.isAbsolute(rawPath) ? path.parse(rawPath).root : process.cwd()
    for (const seg of rawPath.replace(/\\/g, '/').split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') { cur = path.dirname(cur); continue }
      cur = path.join(cur, seg)
      if (isMacOsSystemRootSymlink(cur)) continue
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) throw new Error(`refusing symlink ancestor: ${rawPath}`)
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
    if (st.isSymbolicLink()) throw new Error(`refusing symlink or symlink ancestor: ${rawPath}`)
  }
  if (isLiveUserAppDataPath(resolved)) {
    throw new Error(`refusing live user Firefox or EG-Desk directory: ${rawPath}`)
  }
  const st = fs.lstatSync(resolved)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`check output dir must be a real non-symlink directory: ${rawPath}`)
  return resolved
}

function* recordFiles(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name)
    const st = fs.lstatSync(file)
    if (st.isSymbolicLink()) throw new Error(`refusing symlink inside check output dir: ${file}`)
    if (st.isDirectory()) yield* recordFiles(file)
    else if (st.isFile() && name.endsWith('.json')) yield file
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

export function load(dir) {
  const safeDir = assertSafeDir(dir)
  return [...recordFiles(safeDir)].map(readJsonNoFollow).filter(r => r && typeof r === 'object' && !Array.isArray(r) && Array.isArray(r.turns))
}

/** rows: one per turn of every conversation whose id starts with open-. */
export function rowsOf(records) {
  const rows = []
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || typeof rec !== 'object' || !String(rec.id ?? '').startsWith('open-')) continue
    for (const turn of Array.isArray(rec.turns) ? rec.turns : []) {
      const o = turn?.openItems ?? null
      const sub = Array.isArray(turn?.subTurns) ? turn.subTurns : []
      const rawLatency = sub[0]?.latencyMs
      const seconds = typeof rawLatency === 'number' && Number.isFinite(rawLatency) ? Math.round(rawLatency / 100) / 10 : null
      rows.push({
        conversation: rec.id,
        turn: turn.index,
        say: turn.say,
        flag: o?.flag === true,
        settled: o ? (o.status === 'settled' ? o.kind : 'none') : null,
        reason: o?.reason ?? null,
        resolverMs: typeof o?.resolverMs === 'number' && Number.isFinite(o.resolverMs) ? o.resolverMs : null,
        seconds,
        commandsRan: sub.flatMap(s => (Array.isArray(s?.commandsRan) ? s.commandsRan : [])),
        approvalWaiting: o?.approvalWaiting ?? null,
        ok: turn?.ok === true && !rec.aborted,
        failed: (Array.isArray(turn?.expectations) ? turn.expectations : []).filter(e => e?.ok !== true).map(e => e?.check ?? 'unknown'),
      })
    }
  }
  return rows
}

/** pairs: the same turn of the dialogue without (open-off-*) and with (open-on-*) the flag. */
export function pairsOf(rows) {
  const out = []
  const list = Array.isArray(rows) ? rows : []
  for (const on of list.filter(r => typeof r?.conversation === 'string' && r.conversation.startsWith('open-on-'))) {
    const off = list.find(r => r.conversation === on.conversation.replace('open-on-', 'open-off-') && r.turn === on.turn && r.say === on.say)
    if (off) {
      const bothFinite = typeof off.seconds === 'number' && Number.isFinite(off.seconds) && typeof on.seconds === 'number' && Number.isFinite(on.seconds)
      out.push({
        dialogue: on.conversation.replace('open-on-', ''),
        turn: on.turn,
        say: on.say,
        offSeconds: off.seconds,
        onSeconds: on.seconds,
        addedSeconds: bothFinite ? Math.round((on.seconds - off.seconds) * 10) / 10 : null,
        offRan: off.commandsRan,
        onRan: on.commandsRan,
        sameCommands: JSON.stringify(off.commandsRan) === JSON.stringify(on.commandsRan),
      })
    }
  }
  return out
}

export function render(rows, pairs) {
  const c = v => String(v ?? '-').replace(/\|/g, '/').replace(/\s+/g, ' ')
  const lines = [
    '| 대화 | 턴 | 플래그 | 정리된 것 | 이유 | 해소기 ms | 초 | 실행된 명령 | 승인 대기 | 기대 | 말 |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map(r => `| ${c(r.conversation)} | ${r.turn} | ${r.flag ? 'on' : 'off'} | ${c(r.settled)} | ${c(r.reason)} | ${c(r.resolverMs)} | ${c(r.seconds)} | ${c(r.commandsRan.join(' ; ') || '-')} | ${c(r.approvalWaiting)} | ${r.ok ? 'ok' : `FAIL ${c(r.failed.join(','))}`} | ${c(r.say).slice(0, 40)} |`),
  ]
  if (pairs.length) {
    lines.push(
      '',
      '| 같은 대화 | 턴 | 끔 초 | 켬 초 | 더해진 초 | 끔에서 실행 | 켬에서 실행 | 같은 명령 |',
      '|---|---|---|---|---|---|---|---|',
      ...pairs.map(p => `| ${c(p.dialogue)} | ${p.turn} | ${c(p.offSeconds)} | ${c(p.onSeconds)} | ${c(p.addedSeconds)} | ${c(p.offRan.join(' ; ') || '-')} | ${c(p.onRan.join(' ; ') || '-')} | ${p.sameCommands ? 'yes' : 'NO'} |`),
    )
  }
  return lines.join('\n')
}

export function parseArgs(argv) {
  let dir = null, json = false
  for (const arg of argv) {
    if (arg === '--json') {
      if (json) throw new Error('duplicate flag --json')
      json = true
      continue
    }
    if (typeof arg !== 'string' || !arg) throw new Error('empty argument is not allowed')
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    if (dir !== null) throw new Error(`unexpected extra argument: ${arg}`)
    dir = arg
  }
  if (!dir) throw new Error('usage: node scripts/egdesk-open-items-compare.mjs <check output dir> [--json]')
  return { dir, json }
}

export function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line) } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(error.message); return 2 }
  let records
  try { records = load(opts.dir) } catch (error) { printError(error.message); return 1 }
  const matched = records.filter(r => String(r?.id ?? '').startsWith('open-'))
  const rows = rowsOf(records), pairs = pairsOf(rows)
  print(opts.json ? JSON.stringify({ rows, pairs }, null, 2) : render(rows, pairs))
  const ok = rows.length > 0 && rows.every(r => r.ok === true) && matched.every(r => !r.aborted && r.ok !== false)
  return ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
