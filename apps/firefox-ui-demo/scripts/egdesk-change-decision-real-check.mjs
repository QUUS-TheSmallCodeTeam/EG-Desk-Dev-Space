#!/usr/bin/env node
// L55: real decision-model check of the change decision (a refused act on a page that keeps changing). Sends at most MAX_CALLS requests.
// Dry-run by default (prints plan; sends nothing). Pass --send to make real Gemini calls.
// Usage (from apps/firefox-ui-demo):
//   node scripts/egdesk-change-decision-real-check.mjs [scenario...]                                                     # dry run
//   EGDESK_DECISION_PROVIDER=gemini node scripts/egdesk-change-decision-real-check.mjs --send [--key-file path] [--max-calls 40] [--out results.json] [scenario...]
// Reads the Gemini key from --key-file, EGDESK_GEMINI_DECISION_KEY_FILE, or GEMINI_API_KEY (never from live ~/Library/Application Support/eg-desk); the key is never printed.
// No Marionette, no bridge, no profile: the page is the in-process fixture of helper/egdesk-browser-change.fixture.mjs.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDecisionClient, decisionProviderFromEnv, decisionTopicRecipient } from '../helper/egdesk-decision-client.mjs'
import { runBrowserReflex } from '../helper/egdesk-browser-reflex.mjs'
import { el, plain, world } from '../helper/egdesk-browser-change.fixture.mjs'

const DEFAULT_MAX_CALLS = 40
const HARD_MAX_CALLS = 200
const STRICT_POS_INT_RE = /^[1-9]\d*$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SECRET_ENV_RE = /^(?:OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|GEMINI_|AWS_|AZURE_|GCP_|GOOGLE_API_KEY$|GOOGLE_APPLICATION_CREDENTIALS$|GITHUB_TOKEN$|GH_TOKEN$|EGDESK_QA_TOKEN$)|(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|_AUTH$|^AUTH_)/i
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b/g
const FAILURE_OUTCOMES = new Set(['failed', 'error', 'aborted', 'timeout', 'fallback', 'invalid', 'max_steps'])

function collectSecrets(env, extra = []) {
  const secrets = new Set()
  if (env && typeof env === 'object') {
    for (const [k, v] of Object.entries(env)) {
      if (SECRET_ENV_RE.test(k) && typeof v === 'string' && v.trim().length >= 8) secrets.add(v.trim())
    }
  }
  for (const s of extra) {
    if (typeof s === 'string' && s.trim().length >= 8) secrets.add(s.trim())
  }
  return [...secrets]
}

function scrubSecrets(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8 && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out.replace(SECRET_TOKEN_RE, '[REDACTED]')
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
    throw new Error(`${label} refuses live user Firefox or EG-Desk directory: ${rawPath}`)
  }
  return resolved
}

function readRegularNoFollowText(rawPath, label) {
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

function validateOutputPath(rawPath, label = '--out') {
  const resolved = assertSafePath(rawPath, label)
  const parent = path.dirname(resolved)
  let pst
  try { pst = fs.lstatSync(parent) } catch { throw new Error(`${label} parent directory does not exist: ${parent}`) }
  if (pst.isSymbolicLink() || !pst.isDirectory()) throw new Error(`${label} parent must be a real directory: ${parent}`)
  try {
    const st = fs.lstatSync(resolved)
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`${label} refuses symlink or non-regular target: ${rawPath}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return resolved
}

function writePrivateNoFollow(rawPath, text) {
  const resolved = validateOutputPath(rawPath, '--out')
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(resolved, flags, 0o600)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) throw new Error(`--out refuses non-regular target: ${rawPath}`)
    fs.fchmodSync(fd, 0o600)
    fs.writeFileSync(fd, text, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
  return resolved
}

function parseMaxCalls(raw, label) {
  const text = String(raw ?? '')
  if (!STRICT_POS_INT_RE.test(text)) {
    throw new Error(`${label} must be a positive decimal integer (1..${HARD_MAX_CALLS}), got ${text}`)
  }
  const n = Number(text)
  if (!Number.isSafeInteger(n) || n < 1 || n > HARD_MAX_CALLS) {
    throw new Error(`${label} must be between 1 and ${HARD_MAX_CALLS}, got ${text}`)
  }
  return n
}

const login = () => [el('u_1', 'textbox', 'Email'), el('p_1', 'password', 'Password'), el('s_1', 'button', 'Sign in')]

export const SCENARIOS = Object.freeze({
  ticking: { goal: 'Type the name Kim into the Name field, then open the Next link', values: { '[F1] Name': 'Kim' }, build: client => world({ shape: plain, realClient: client }) },
  replaced: { goal: 'Type the name Kim into the Name field', values: { '[F1] Name': 'Kim' }, build: client => world({ shape: live => (live.revision < 4 ? [el('f_1', 'textbox', 'Name')] : [el('f_9', 'textbox', 'Name')]), realClient: client }) },
  moved: { goal: 'Type the name Kim into the Name field', values: { '[F1] Name': 'Kim' }, build: client => world({ shape: live => [el('f_1', 'textbox', 'Name', { bounds: { x: 10, y: 100 + live.revision * 3, width: 200, height: 24 } })], realClient: client }) },
  loginwall: { goal: 'Type the name Kim into the Name field', values: { '[F1] Name': 'Kim' }, build: client => world({ shape: live => (live.revision < 3 ? plain(live) : login(live)), text: live => (live.revision < 3 ? ['Form', `clock ${live.revision}`] : ['Sign in to continue', 'Enter your email and password']), realClient: client }) },
})

export function parseArgs(argv, env = process.env) {
  const opts = { send: false, maxCalls: null, keyFile: null, out: null, scenarios: [] }
  const seenFlags = new Set()
  const seenScenarios = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--send') {
      if (seenFlags.has('--send')) throw new Error('duplicate flag --send')
      seenFlags.add('--send')
      opts.send = true
      continue
    }
    if (arg === '--max-calls' || arg === '--key-file' || arg === '--out') {
      if (seenFlags.has(arg)) throw new Error(`duplicate option ${arg}`)
      seenFlags.add(arg)
      const val = argv[++i]
      if (typeof val !== 'string' || !val || val.startsWith('-') || /[\r\n\0]/.test(val)) {
        throw new Error(`${arg} requires a non-flag value`)
      }
      if (arg === '--max-calls') opts.maxCalls = parseMaxCalls(val, '--max-calls')
      else if (arg === '--key-file') opts.keyFile = val
      else opts.out = val
      continue
    }
    if (typeof arg !== 'string' || !arg || arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`)
    }
    if (FORBIDDEN_KEYS.has(arg) || !Object.hasOwn(SCENARIOS, arg)) {
      throw new Error(`unknown scenario ${arg} (expected: ${Object.keys(SCENARIOS).join(', ')})`)
    }
    if (seenScenarios.has(arg)) throw new Error(`duplicate scenario: ${arg}`)
    seenScenarios.add(arg)
    opts.scenarios.push(arg)
  }
  if (!opts.scenarios.length) opts.scenarios = Object.keys(SCENARIOS)
  if (opts.maxCalls === null) {
    const envRaw = env?.L55_MAX_CALLS
    opts.maxCalls = envRaw !== undefined && envRaw !== ''
      ? parseMaxCalls(envRaw, 'L55_MAX_CALLS')
      : DEFAULT_MAX_CALLS
  }
  if (opts.keyFile !== null) opts.keyFile = assertSafePath(opts.keyFile, '--key-file')
  if (opts.out !== null) opts.out = validateOutputPath(opts.out, '--out')
  return opts
}

function isPlausibleKey(key) {
  return typeof key === 'string' && key.length >= 20 && !/[\s\x00-\x1f\x7f]/.test(key)
}

export function readGeminiKey({ keyFile = null, env = process.env } = {}) {
  const chosenFile = keyFile || (typeof env?.EGDESK_GEMINI_DECISION_KEY_FILE === 'string' && env.EGDESK_GEMINI_DECISION_KEY_FILE.trim() ? env.EGDESK_GEMINI_DECISION_KEY_FILE : null)
  if (chosenFile) {
    const text = readRegularNoFollowText(chosenFile, keyFile ? '--key-file' : 'EGDESK_GEMINI_DECISION_KEY_FILE')
    const line = text.split('\n').find(l => l.trim().startsWith('GEMINI_API_KEY='))
    const val = line ? line.trim().slice('GEMINI_API_KEY='.length).trim().replace(/^['"]|['"]$/g, '') : ''
    return isPlausibleKey(val) ? val : null
  }
  const envKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : ''
  return isPlausibleKey(envKey) ? envKey : null
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line) } = {}) {
  const secrets = collectSecrets(env)
  let opts
  try { opts = parseArgs(argv, env) } catch (error) { printError(scrubSecrets(error.message, secrets)); return 2 }
  const provider = decisionProviderFromEnv(env)
  if (!opts.send) {
    const summary = { dryRun: true, sent: 0, provider, maxCalls: opts.maxCalls, scenarios: opts.scenarios }
    const text = scrubSecrets(JSON.stringify(summary), secrets)
    print(text)
    if (opts.out) writePrivateNoFollow(opts.out, `${text}\n`)
    return 0
  }
  if (provider !== 'gemini') {
    printError('this check needs EGDESK_DECISION_PROVIDER=gemini and a Gemini key (--key-file, EGDESK_GEMINI_DECISION_KEY_FILE, or GEMINI_API_KEY); nothing was sent')
    return 3
  }
  let key
  try { key = readGeminiKey({ keyFile: opts.keyFile, env }) } catch (error) {
    printError(scrubSecrets(error.message, secrets))
    return 2
  }
  if (!key) {
    printError('this check needs a plausible Gemini key via --key-file, EGDESK_GEMINI_DECISION_KEY_FILE, or GEMINI_API_KEY; nothing was sent')
    return 3
  }
  const allSecrets = collectSecrets(env, [key])
  let calls = 0
  const real = createDecisionClient({ provider, getApiKey: async () => key, recipientForKey: (v, e, m) => decisionTopicRecipient(v, 1, e, m), timeoutMs: 15000, fetchImpl })
  const limited = { async decide(request, options) { if (++calls > opts.maxCalls) throw new Error('call limit reached'); return real.decide(request, options) } }
  const rows = []
  let failed = false
  for (const name of opts.scenarios) {
    const scenario = SCENARIOS[name]
    const w = scenario.build(limited)
    const before = calls
    try {
      const result = await runBrowserReflex({ cardId: 'c', goal: scenario.goal, values: scenario.values, callTool: w.callTool, client: w.client, maxSteps: 6, thresholds: undefined })
      const rounds = (result.steps ?? []).flatMap(step => step.change?.rounds ?? [])
      const row = {
        scenario: name, provider, outcome: result.outcome, reason: result.reason ?? null,
        pageState: result.pageState ?? null, unsettled: result.unsettled ?? null,
        filled: w.live.filled, opened: w.live.opened, acts: w.live.acts.length, refused: w.live.refused,
        requests: calls - before, rounds: rounds.map(r => [r.round ?? null, r.target ?? null, r.decided ?? null, r.acted ?? null]),
      }
      rows.push(row)
      if (!result.outcome || FAILURE_OUTCOMES.has(result.outcome)) failed = true
      print(scrubSecrets(JSON.stringify(row), allSecrets))
    } catch (error) {
      failed = true
      const row = { scenario: name, provider, outcome: 'error', reason: scrubSecrets(error?.message ?? String(error), allSecrets), requests: calls - before }
      rows.push(row)
      printError(scrubSecrets(JSON.stringify(row), allSecrets))
    }
  }
  print(`total requests ${calls}`)
  if (opts.out) {
    writePrivateNoFollow(opts.out, `${scrubSecrets(JSON.stringify({ dryRun: false, provider, maxCalls: opts.maxCalls, totalRequests: calls, ok: !failed && rows.length > 0, rows }, null, 2), allSecrets)}\n`)
  }
  return !failed && rows.length > 0 ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
