#!/usr/bin/env node
// L6 c28: runs the planted-draft sets (scripts/egdesk-real-engine-planted-scripts.mjs) through the real-engine check, ONE conversation per check process, under a Decision-token CEILING,
// and tallies them (helper/egdesk-real-engine-planted.mjs scorePlanted). DRY by default: it prints the plan, the per-conversation estimate and the ceiling, and starts nothing.
//   node scripts/egdesk-real-engine-planted-run.mjs --codex-bin <abs path> --out <dir> [--person-home | --codex-home <dir>] [--replicas 4] [--ceiling 60000] [--cases s13,coding,number,tense] [--run]
// --run needs EGDESK_REAL_CHECK_DECISION_KEY (the check reads it; this tool never reads or prints it). The check itself is started as
//   node scripts/egdesk-real-engine-check.mjs --run --decisions --persisted-with-cleanup --codex-bin … [--person-home | --codex-home …] --script <one-conversation script> --out <out>/<case>-<n>
// Order: ROUNDS (replica 1 of every case, then replica 2 of every case, …) so that a stop leaves the cases equally measured. The ceiling is enforced BETWEEN conversations from the tokens the
// Decision responses reported (usage.input_tokens, per call, in the record): before a conversation, the run stops when spent + that case's declared estimate would pass the ceiling (reason "ceiling").
// A conversation's real cost may differ from its estimate; the overshoot is one conversation at most, and it is in the summary. A check that exits 2 (preflight) or aborts stops the run too:
// nothing is retried. The summary (<out>/planted-summary.json) and the tally (<out>/score.txt) are written after every conversation, so a stop leaves both.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CASE_IDS, DEFAULT_REPLICAS, ESTIMATE_TOKENS, MAX_REPLICAS, buildPlantedScripts, scriptText, setOf } from './egdesk-real-engine-planted-scripts.mjs'
import { formatPlantedScore, inputTokensOf, scorePlanted } from '../helper/egdesk-real-engine-planted.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const CHECK_SCRIPT = path.join(here, 'egdesk-real-engine-check.mjs')
export const DEFAULT_CEILING = 60_000, MAX_CEILING = 60_000
const USAGE = 'usage: egdesk-real-engine-planted-run.mjs --codex-bin <abs path> --out <dir> [--person-home | --codex-home <dir>] [--replicas 1-8] [--ceiling N<=60000] [--cases s13,coding,number,tense] [--run]'
const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALUED_FLAGS = new Set(['--codex-bin', '--out', '--codex-home', '--replicas', '--ceiling', '--cases'])
const CHILD_ENV_ALLOW = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'EGDESK_REAL_CHECK_DECISION_KEY', 'EGDESK_DECISION_SEND_STAMP', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS']

function redactSecrets(text, env = process.env) {
  let s = String(text ?? '')
  for (const name of ['EGDESK_REAL_CHECK_DECISION_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY']) {
    const val = env?.[name]
    if (typeof val === 'string' && val.length >= 6) s = s.split(val).join('[REDACTED_KEY]')
  }
  return s
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[REDACTED_TOKEN]')
}

function canonicalNearest(target) {
  let current = path.resolve(target)
  const tail = []
  let hops = 0
  for (;;) {
    let st = null
    try { st = fs.lstatSync(current) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      if (st.isSymbolicLink()) {
        if (++hops > 40) throw new Error('too many symbolic links')
        current = path.resolve(path.dirname(current), fs.readlinkSync(current))
        continue
      }
      return path.join(fs.realpathSync.native(current), ...tail)
    }
    const parent = path.dirname(current)
    if (parent === current) return path.join(current, ...tail)
    tail.unshift(path.basename(current))
    current = parent
  }
}

function isLiveUserDataPath(rawPath, homeDir = os.homedir()) {
  const norm = p => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p)
  const inside = (c, p) => norm(c) === norm(p) || norm(c).startsWith(norm(p) + path.sep)
  const resolved = path.resolve(rawPath)
  const canonical = canonicalNearest(resolved)
  const roots = [
    path.join(homeDir, 'Library', 'Application Support', 'eg-desk'),
    path.join(homeDir, 'Library', 'Application Support', 'Firefox'),
    path.join(homeDir, '.config', 'eg-desk'),
    path.join(homeDir, '.mozilla', 'firefox'),
  ].flatMap(root => {
    try { return [path.resolve(root), canonicalNearest(root)] } catch { return [path.resolve(root)] }
  })
  return roots.some(root => inside(resolved, root) || inside(canonical, root))
}

function assertSafeNoSymlinkPath(rawPath, label, { allowTrailingSlash = true } = {}) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath)) throw new Error(`${label} is invalid`)
  if (!allowTrailingSlash && /[\\/]+$/.test(rawPath)) throw new Error(`${label} must not end with a trailing slash`)
  const trimmed = rawPath.length > 1 ? rawPath.replace(/[\\/]+$/, '') : rawPath
  const resolved = path.resolve(trimmed)
  if (resolved.split(path.sep).includes('.codex')) throw new Error(`${label} must not be inside a .codex folder`)
  if (isLiveUserDataPath(resolved)) throw new Error(`${label} must not point inside live EG-Desk or Firefox user data`)
  let cur = resolved
  for (;;) {
    let st = null
    try { st = fs.lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) throw new Error(`${label} must not be or traverse a symbolic link (${cur})`)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolved
}

function writeFile0600NoFollow(filePath, content) {
  const resolved = assertSafeNoSymlinkPath(filePath, 'output file', { allowTrailingSlash: false })
  const fd = fs.openSync(resolved, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0), 0o600)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) throw new Error(`output path is not a regular file: ${resolved}`)
    fs.fchmodSync(fd, 0o600)
    fs.writeFileSync(fd, content, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function parseSafeJson(text) {
  let forbidden = false
  const parsed = JSON.parse(text, (k, v) => {
    if (FORBIDDEN_KEYS.has(k)) forbidden = true
    return v
  })
  if (forbidden || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed
}

export function scrubPlantedChildEnv(env = process.env) {
  const clean = {}
  if (env && typeof env === 'object') {
    for (const name of CHILD_ENV_ALLOW) {
      if (typeof env[name] === 'string') clean[name] = env[name]
    }
  }
  return clean
}

/** parseRunArgs(argv) → options. Throws an Error with the usage on a bad one. */
export function parseRunArgs(argv) {
  const o = { run: false, codexBin: null, out: null, home: null, replicas: DEFAULT_REPLICAS, ceiling: DEFAULT_CEILING, cases: [...CASE_IDS] }
  const seen = new Set()
  const fail = why => { throw new Error(`${why}\n${USAGE}`) }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (typeof a !== 'string' || CTRL.test(a)) fail('invalid argument')
    if (a === '--run') { if (seen.has(a)) fail('duplicate --run'); seen.add(a); o.run = true; continue }
    if (a === '--person-home') { if (o.home) fail('give --codex-home or --person-home, not both'); o.home = { kind: 'person' }; continue }
    if (!VALUED_FLAGS.has(a)) fail(`unknown argument ${a}`)
    if (seen.has(a)) fail(`duplicate argument ${a}`)
    seen.add(a)
    const v = argv[++i]
    if (typeof v !== 'string' || !v || v.startsWith('--') || CTRL.test(v)) fail(`${a} needs a value`)
    if (a === '--codex-bin') o.codexBin = v
    else if (a === '--out') o.out = v
    else if (a === '--codex-home') {
      if (o.home) fail('give --codex-home or --person-home, not both')
      if (!path.isAbsolute(v)) fail('--codex-home <absolute dir> is required')
      o.home = { kind: 'dir', dir: v }
    } else if (a === '--replicas') {
      if (!POS_DEC.test(v)) fail(`--replicas is 1-${MAX_REPLICAS}`)
      o.replicas = Number(v)
      if (!Number.isSafeInteger(o.replicas) || o.replicas < 1 || o.replicas > MAX_REPLICAS) fail(`--replicas is 1-${MAX_REPLICAS}`)
    } else if (a === '--ceiling') {
      if (!POS_DEC.test(v)) fail(`--ceiling is 1000-${MAX_CEILING} (the declared ceiling of this measure)`)
      o.ceiling = Number(v)
      if (!Number.isSafeInteger(o.ceiling) || o.ceiling < 1000 || o.ceiling > MAX_CEILING) fail(`--ceiling is 1000-${MAX_CEILING} (the declared ceiling of this measure)`)
    } else if (a === '--cases') {
      const parts = v.split(',')
      if (!parts.length || parts.some(c => !c || !CASE_IDS.includes(c)) || new Set(parts).size !== parts.length) fail(`--cases: distinct names from ${CASE_IDS.join(',')}`)
      o.cases = parts
    }
  }
  if (!o.codexBin || !path.isAbsolute(o.codexBin)) fail('--codex-bin <absolute path> is required')
  if (!o.out || !path.isAbsolute(o.out)) fail('--out <absolute dir> is required')
  const trimmedOut = o.out.length > 1 ? o.out.replace(/[\\/]+$/, '') : o.out
  if (path.resolve(trimmedOut).split(path.sep).includes('.codex')) fail('--out must not be inside a .codex folder')
  if (isLiveUserDataPath(trimmedOut)) fail('--out must not be inside live EG-Desk or Firefox user data')
  if (o.home?.kind === 'dir' && isLiveUserDataPath(o.home.dir)) fail('--codex-home must not be inside live EG-Desk or Firefox user data')
  return o
}

/** planRounds({ cases, replicas }) → [{ case, replica, estimate }] in round order. */
export function planRounds({ cases = CASE_IDS, replicas = DEFAULT_REPLICAS } = {}) {
  if (!Array.isArray(cases) || !cases.length || cases.some(c => typeof c !== 'string' || !Object.hasOwn(ESTIMATE_TOKENS, c))) {
    throw new RangeError(`cases must be names from ${CASE_IDS.join(',')}`)
  }
  if (!Number.isSafeInteger(replicas) || replicas < 1 || replicas > MAX_REPLICAS) {
    throw new RangeError(`replicas must be 1-${MAX_REPLICAS}`)
  }
  const out = []
  for (let r = 1; r <= replicas; r++) for (const c of cases) out.push({ case: c, replica: r, estimate: ESTIMATE_TOKENS[c] })
  return out
}
export const estimateTotal = plan => plan.reduce((t, p) => t + p.estimate, 0)

/** One conversation's script (the committed set's replica n, as a script of its own). */
export function scriptFor(caseId, replica, replicas = DEFAULT_REPLICAS) {
  if (typeof caseId !== 'string' || !CASE_IDS.includes(caseId)) throw new RangeError(`unknown case ${caseId}`)
  if (!Number.isSafeInteger(replica) || replica < 1 || replica > MAX_REPLICAS) throw new RangeError(`replica must be 1-${MAX_REPLICAS}`)
  const set = buildPlantedScripts({ replicas: Math.max(replicas, replica) })[setOf(caseId)]
  return { ...set, conversations: [set.conversations[replica - 1]] }
}

/** The conversation records (<runDir>/records/<set>/<id>.json) of one check run; nothing else under the run folder is read. */
export function readRecords(runDir) {
  const dir = path.join(runDir, 'records')
  let rootSt = null
  try { rootSt = fs.lstatSync(dir) } catch (error) { if (error?.code === 'ENOENT') return []; throw error }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return []
  const found = []
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.json')) {
        let fd = null
        try {
          fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
          const st = fs.fstatSync(fd)
          if (!st.isFile()) continue
          const parsed = parseSafeJson(fs.readFileSync(fd, 'utf8'))
          if (parsed && Array.isArray(parsed.turns)) found.push(parsed)
        } catch { /* ignore unreadable/bad record */ } finally {
          if (fd !== null) fs.closeSync(fd)
        }
      }
    }
  }
  walk(dir)
  return found
}
const allRecords = out => {
  const runs = path.join(out, 'runs')
  let st = null
  try { st = fs.lstatSync(runs) } catch (error) { if (error?.code === 'ENOENT') return []; throw error }
  if (st.isSymbolicLink() || !st.isDirectory()) return []
  return fs.readdirSync(runs, { withFileTypes: true }).filter(e => !e.isSymbolicLink() && e.isDirectory()).flatMap(e => readRecords(path.join(runs, e.name)))
}

/**
 * runPlanted(options, { spawn, env }) → { stopped, reason, spent, ceiling, conversations: [...], summary }. spawn(file, args, { env }) → { status } is injectable (the tests' fake check).
 * Dry (options.run false): nothing is started; the plan is returned.
 */
export function runPlanted(options, { spawn = (file, args, opts) => spawnSync(process.execPath, [file, ...args], { ...opts, stdio: 'inherit' }), env = process.env, log = console.log } = {}) {
  const plan = planRounds({ cases: options.cases, replicas: options.replicas })
  const result = { run: options.run, ceiling: options.ceiling, estimateTotal: estimateTotal(plan), plan, conversations: [], spent: 0, stopped: false, reason: null }
  if (!options.run) return result
  if (!String(env.EGDESK_REAL_CHECK_DECISION_KEY ?? '').trim()) { result.stopped = true; result.reason = 'no_key'; return result }
  const safeOut = assertSafeNoSymlinkPath(options.out, '--out', { allowTrailingSlash: true })
  const scriptsDir = path.join(safeOut, 'scripts')
  fs.mkdirSync(scriptsDir, { recursive: true, mode: 0o700 })
  assertSafeNoSymlinkPath(scriptsDir, 'scripts dir', { allowTrailingSlash: false })
  const childEnv = scrubPlantedChildEnv(env)
  const write = () => {
    const score = scorePlanted(allRecords(safeOut))
    writeFile0600NoFollow(path.join(safeOut, 'planted-summary.json'), `${JSON.stringify({ ...result, plan: undefined, score: undefined }, null, 2)}\n`)
    writeFile0600NoFollow(path.join(safeOut, 'score.txt'), `${formatPlantedScore(score, { ceiling: options.ceiling })}\n`)
    return score
  }
  for (const item of plan) {
    if (result.spent + item.estimate > options.ceiling) { result.stopped = true; result.reason = 'ceiling'; break }
    const name = `${item.case}-${item.replica}`, scriptFile = path.join(scriptsDir, `${name}.json`), runDir = path.join(safeOut, 'runs', name)
    writeFile0600NoFollow(scriptFile, scriptText(scriptFor(item.case, item.replica, options.replicas)))
    const args = ['--run', '--decisions', '--persisted-with-cleanup', '--codex-bin', options.codexBin, ...(options.home?.kind === 'person' ? ['--person-home'] : options.home?.kind === 'dir' ? ['--codex-home', options.home.dir] : []), '--script', scriptFile, '--out', runDir]
    log(`planted ${name}: spent ${result.spent} of ${options.ceiling}, estimate ${item.estimate}`)
    const done = spawn(CHECK_SCRIPT, args, { env: childEnv })
    const records = readRecords(runDir), used = records.reduce((t, r) => { const u = inputTokensOf(r); return { tokens: t.tokens + u.tokens, calls: t.calls + u.calls } }, { tokens: 0, calls: 0 })
    result.spent += used.tokens
    result.conversations.push({ name, status: done?.status ?? null, ...(done?.signal ? { signal: done.signal } : {}), tokens: used.tokens, calls: used.calls, estimate: item.estimate, aborted: records.some(r => r.aborted) })
    write()
    if (done?.error || done?.signal || (done?.status !== 0 && done?.status !== 1 && done?.status !== 2)) {
      result.stopped = true
      result.reason = done?.signal ? 'signal' : 'spawn_error'
      break
    }
    if (done?.status === 2) { result.stopped = true; result.reason = 'preflight'; break }
    if (records.some(r => r.aborted) || records.length === 0) { result.stopped = true; result.reason = 'aborted'; break }
  }
  result.overCeiling = result.spent > options.ceiling
  write()
  return result
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return fs.realpathSync.native(arg) === fs.realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

if (isDirectEntry()) {
  let options
  try { options = parseRunArgs(process.argv.slice(2)) } catch (error) { console.error(redactSecrets(error?.message)); process.exitCode = 2 }
  if (options) {
    try {
      const out = runPlanted(options)
      if (!options.run) {
        console.log(`DRY: ${out.plan.length} conversation(s) in ${options.replicas} round(s): ${options.cases.join(', ')}; declared estimate ${out.estimateTotal} Decision input tokens, ceiling ${out.ceiling}${out.estimateTotal > out.ceiling ? ` (the estimate is over the ceiling: the run stops before the conversation that would pass it)` : ''}`)
        for (const p of out.plan) console.log(`  ${p.case}-${p.replica}: estimate ${p.estimate}`)
        console.log('Add --run (with EGDESK_REAL_CHECK_DECISION_KEY set) to start.')
        process.exitCode = 0
      } else {
        console.log(`planted run: ${out.conversations.length} conversation(s), spent ${out.spent} of ceiling ${out.ceiling}${out.stopped ? `, STOPPED (${out.reason})` : ''}; score: ${path.join(options.out, 'score.txt')}`)
        process.exitCode = out.stopped && out.reason !== 'ceiling' ? 1 : 0
      }
    } catch (error) {
      console.error(redactSecrets(error?.message ?? 'planted run failed'))
      process.exitCode = 2
    }
  }
}
