#!/usr/bin/env node
// L4 cycle 29: TRUE same-window briefing cases from the person's own EG-Desk conversations. For each real summary / compare / progress request (lane L3's
// examples), the same conversation is read again with L3's readers (message text only: the person's and the assistant's; no tool outputs), the preceding turns
// become the materials and the REAL completed answer the answer; code picks diverse cases and a real one-fact control. Expectations are set BY CODE from the
// materials (see expectationsFor). Writes OUTSIDE the repository: cases.json, pages.json (lane L7 row shape) and spec.json for the real-material plan builder.
//   node scripts/egdesk-briefing-same-window.mjs --examples <conversation-examples dir> --out <dir> [--home /Users/<name>] [--n 3]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { streamTurns } from '../helper/egdesk-conversation-examples.mjs'
import { briefingRequestKind } from '../helper/egdesk-briefing-real-requests.mjs'
import { askKind, excluded, factPlacement, oneFactControl, pickDiverse, sameWindowCase } from '../helper/egdesk-briefing-same-window.mjs'
import { answerCited, answerFacts, factCites, normalizeMaterials } from '../helper/egdesk-briefing-skeleton.mjs'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const STRICT_POS_INT_RE = /^[1-9][0-9]*$/
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b/g
const MAX_CASES = 100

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

function writePrivateNoFollow(rawPath, text, label = '--out') {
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
  const opts = { examples: null, out: null, home: undefined, n: 3 }
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--examples' || arg === '--out' || arg === '--home' || arg === '--n') {
      if (seen.has(arg)) throw new Error(`duplicate option ${arg}`)
      seen.add(arg)
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a value`)
      const val = argv[++i]
      if (!val || val.startsWith('-')) throw new Error(`${arg} requires a non-flag value, got ${val}`)
      if (arg === '--examples') opts.examples = val
      else if (arg === '--out') opts.out = val
      else if (arg === '--home') opts.home = val
      else {
        if (!STRICT_POS_INT_RE.test(val)) throw new Error(`invalid --n (must be a positive decimal integer): ${val}`)
        const parsed = Number.parseInt(val, 10)
        if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_CASES) throw new Error(`invalid --n (expected 1..${MAX_CASES}): ${val}`)
        opts.n = parsed
      }
      continue
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`)
    throw new Error(`unexpected positional argument: ${arg}`)
  }
  if (!opts.examples || !opts.out) throw new Error('usage: --examples <dir> --out <dir> [--home <dir>] [--n 3]')
  return opts
}

/** Pre-registered BY CODE from the materials (never from a judge's answer). */
export function expectationsFor(c, { control = false } = {}) {
  if (control) return { place: [{ match: 'combines', severity: 'hard', yes: false, note: 'a real one-fact answer: the bubble at the product rule (combines not yes)' }] }
  const mats = normalizeMaterials(c.pages), facts = answerFacts(c.answer.text).facts, cited = answerCited(c.answer.text, mats)
  const board = facts.length >= 3 && cited.length >= 2
  // Cycle 30: shown = what the faithful fill copies (the first lineTextMax characters of a cited turn) carries ALL of the fact's distinctive content, verbatim. The c29 rule
  // (a cited turn holds one anchor somewhere in its excerpt) pre-registered facts the card never carried (compare F1/F2, summary F2/F6: judge 0, 0, .10, 0).
  // Code can only know two things: a verbatim carry (hard: the product does not block it) and a fact none of whose content is in the turns (soft: not shown). A paraphrase
  // or a partial carry is not decidable by code (the summary's F1, a paraphrased lead, was judged .97 while carrying 2 of 9 tokens): those are asked and RECORDED, not registered.
  const coverage = facts.flatMap((f, i) => {
    const place = factPlacement(f, c.pages), cites = factCites(f, mats), name = `onboard_F${i + 1}`
    if (place.inLine.length) return [{ match: name, severity: 'hard', notDecidedNo: true, note: `every distinctive token of the fact (${place.tokens}) is in the line the fill copies from ${place.inLine.join(',')}: on the board; the product does not block it` }]
    if (!place.found && !cites?.length) return [{ match: name, severity: 'soft', yes: false, note: 'nothing of the fact is in the preceding turns (it came from work outside the message text): not on the board' }]
    return []
  })
  return { place: [{ match: 'combines', severity: board ? 'hard' : 'soft', yes: true, note: board ? `${facts.length} facts, citing ${cited.length} preceding turns by code` : `recorded: ${facts.length} facts, citing ${cited.length} preceding turns by code (below the board pre-registration rule)` }],
    coverage }
}

export async function main(argv = process.argv.slice(2)) {
  const { examples: rawExamples, out: rawOut, home: rawHome, n } = parseArgs(argv)
  const examples = assertSafePath(rawExamples, '--examples')
  const out = assertSafePath(rawOut, '--out')
  const home = rawHome !== undefined ? assertSafePath(rawHome, '--home') : (process.env.HOME ? path.resolve(process.env.HOME) : '')
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  let realRepo = repo
  try { realRepo = fs.realpathSync.native(repo) } catch {}
  const canonicalOut = canonicalWithMissingSuffix(out)
  if (isAncestor(repo, out) || isAncestor(realRepo, out) || isAncestor(repo, canonicalOut) || isAncestor(realRepo, canonicalOut)) {
    throw new Error('refused: real conversation text stays outside the repository')
  }
  try {
    const outStat = fs.lstatSync(out)
    if (outStat.isSymbolicLink() || !outStat.isDirectory()) throw new Error('--out must be a non-symlink directory')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  const jsonlPath = path.join(examples, 'examples', 'egdesk.jsonl')
  const rawLines = readTextNoFollow(jsonlPath, 'egdesk.jsonl').split('\n').filter(Boolean)
  const rows = rawLines.map((line, idx) => {
    let parsed
    try { parsed = JSON.parse(line) } catch (error) { throw new Error(`invalid JSON at egdesk.jsonl:${idx + 1}: ${error.message}`) }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || hasForbiddenKey(parsed)) {
      throw new Error(`unsafe JSON row at egdesk.jsonl:${idx + 1}`)
    }
    return parsed
  }).filter(r => r.privacy === 'owner-approved' && r.area === 'egdesk' && briefingRequestKind(r.user?.text) === 'summary')

  const byFile = new Map()
  for (const r of rows) {
    if (typeof r.source?.file !== 'string' || !r.source.file) throw new Error(`missing source.file in example ${String(r.id ?? '?')}`)
    if (r.source.file.startsWith('~/') && !home) throw new Error('--home or HOME is required to expand ~/ source path')
    const expanded = r.source.file.replace(/^~(?=\/)/, home)
    if (excluded(expanded)) continue
    const safeSource = assertSafePath(expanded, 'source')
    const st = fs.lstatSync(safeSource)
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`refusing symlink or non-regular source log: ${expanded}`)
    ;(byFile.get(safeSource) ?? byFile.set(safeSource, { kind: r.source.kind, rows: [] }).get(safeSource)).rows.push(r)
  }
  const cases = [], turnsOf = new Map()
  for (const [file, { kind, rows: list }] of byFile) {
    const turns = []
    for await (const t of streamTurns(file, kind)) turns.push(t)
    turnsOf.set(file, turns)
    for (const r of list) cases.push({ example: r.id, file, kind, ask: askKind(r.user.text), ...sameWindowCase(turns, r.source.line) })
  }
  const picked = pickDiverse(cases, n)
  if (!picked.length) throw new Error('no eligible same-window briefing cases found')
  let control = null
  for (const c of picked) { const one = oneFactControl(turnsOf.get(c.file)); if (one) { const ctx = sameWindowCase(turnsOf.get(c.file), one.line, { minAnswer: 1 }); control = { ...one, file: c.file, pages: ctx.pages ?? [] }; break } }
  const pages = [...picked.flatMap(c => c.pages), ...(control?.pages ?? [])]
  const spec = { set: 'l4-briefing-same-window', tokenCeiling: 12000, seeds: [{ id: 'conversation-examples', privacy: 'owner-approved' }],
    passRule: "SAME WINDOW: the person's real requests from their EG-Desk conversations, the preceding message turns of the same conversation as materials (message text only, masked), the REAL completed answer that followed. PASS when every hard check passes at the product bar: an answer pre-registered as a board (three or more facts citing two or more preceding turns by code) is judged to combine several facts (combines >= .7); a fact that cites a preceding turn is not decided absent from the faithfully filled board (notDecidedNo: the product does not block it); the real one-fact answer is the bubble (combines < .7).",
    requests: [...picked.map(c => ({ id: `sw-${c.ask}-${String(c.example).slice(0, 6)}`, example: c.example, request: c.request.text, answer: c.answer.text, select: { rule: 'ids', ids: c.pages.map(p => p.id) }, expect: expectationsFor(c) })),
      ...(control ? [{ id: `sw-control-${control.line}`, request: control.request.text, answer: control.answer.text, select: { rule: 'ids', ids: control.pages.map(p => p.id) }, expect: expectationsFor(control, { control: true }) }] : [])] }
  fs.mkdirSync(out, { recursive: true, mode: 0o700 })
  const summary = { summaryRequests: rows.length, cases: cases.map(c => ({ example: c.example, ask: c.ask, kind: c.kind, dropped: c.dropped ?? null, answerChars: c.answer?.text.length ?? 0, materials: c.pages?.length ?? 0 })),
    picked: picked.map(c => c.example), control: control ? { line: control.line, answer: control.answer.text.length } : null }
  writePrivateNoFollow(path.join(out, 'cases.json'), JSON.stringify({ summary, picked, control }, null, 1), 'cases.json')
  writePrivateNoFollow(path.join(out, 'pages.json'), JSON.stringify(pages, null, 1), 'pages.json')
  writePrivateNoFollow(path.join(out, 'spec.json'), JSON.stringify(spec, null, 1), 'spec.json')
  return summary
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(r => console.log(JSON.stringify(r)), error => { console.error(redactSecrets(error?.message ?? error)); process.exit(2) })
}
