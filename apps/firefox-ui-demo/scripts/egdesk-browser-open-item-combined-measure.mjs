#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { OPEN_ITEM_HARD_LIMITS } from '../helper/egdesk-browser-open-item-measure.mjs'
import { COMBINED_PLAN_FILES, combinedStandIn, loadCombinedPlan, runCombined, selectCombined } from '../helper/egdesk-browser-open-item-combined.mjs'

// c42: the product's own turn-start request when a browser task is open (the resolver's referent question + the option predicates, one request) on 12 short replies after a
// hand-over and 4 controls with another open item. Pre-registered in scripts/egdesk-browser-open-item-combined-plan.json. Decisions only. Dry by default.
//   node scripts/egdesk-browser-open-item-combined-measure.mjs                                   # dry: sizes, drop order, the plan
//   --plan v1 (as sent in c62) | v2 (c43: after the summary change) | v3 (c43: a sole open item is not vetoed by the referent)
//   OPENAI_API_KEY=... node scripts/egdesk-browser-open-item-combined-measure.mjs [--plan v2] --send [--budget 16000] [--out results.json]
// The key is read from OPENAI_API_KEY only and is never printed or written. No retries; the request limit and the token ceiling (16k) stop it.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const STRICT_POS_INT_RE = /^[1-9]\d*$/
const SECRET_ENV_RE = /^(?:OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|GEMINI_|AWS_|AZURE_|GCP_|GOOGLE_API_KEY$|GOOGLE_APPLICATION_CREDENTIALS$|GITHUB_TOKEN$|GH_TOKEN$|EGDESK_QA_TOKEN$)|(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|_AUTH$|^AUTH_)/i
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b/g

function collectSecrets(env) {
  const secrets = new Set()
  if (!env || typeof env !== 'object') return []
  for (const [k, v] of Object.entries(env)) {
    if (SECRET_ENV_RE.test(k) && typeof v === 'string' && v.trim().length >= 8) secrets.add(v.trim())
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

function assertSafeOutputPath(rawPath, label = '--out') {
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
  const resolved = assertSafeOutputPath(rawPath, '--out')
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

export function parseArgs(argv) {
  const opts = { planName: 'v1', budget: null, out: null, send: false }
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--send') {
      if (seen.has('--send')) throw new Error('duplicate flag --send')
      seen.add('--send')
      opts.send = true
      continue
    }
    if (arg === '--plan' || arg === '--budget' || arg === '--out') {
      if (seen.has(arg)) throw new Error(`duplicate option ${arg}`)
      seen.add(arg)
      const val = argv[++i]
      if (typeof val !== 'string' || !val || val.startsWith('-') || /[\r\n\0]/.test(val)) {
        throw new Error(`${arg} requires a non-flag value`)
      }
      if (arg === '--plan') opts.planName = val
      else if (arg === '--budget') {
        if (!STRICT_POS_INT_RE.test(val)) throw new Error(`--budget must be a positive decimal integer, got ${val}`)
        const n = Number(val)
        if (!Number.isSafeInteger(n) || n <= 0 || n > OPEN_ITEM_HARD_LIMITS.tokenCeiling) {
          throw new Error(`--budget must be between 1 and ${OPEN_ITEM_HARD_LIMITS.tokenCeiling}`)
        }
        opts.budget = n
      } else {
        opts.out = val
      }
      continue
    }
    throw new Error(`unknown argument: ${arg}`)
  }
  if (FORBIDDEN_KEYS.has(opts.planName) || !Object.hasOwn(COMBINED_PLAN_FILES, opts.planName)) {
    throw new Error(`unknown --plan (${Object.keys(COMBINED_PLAN_FILES).join(' | ')})`)
  }
  if (opts.out !== null) opts.out = assertSafeOutputPath(opts.out, '--out')
  return opts
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), printTable = rows => console.table(rows) } = {}) {
  const secrets = collectSecrets(env)
  let opts
  try { opts = parseArgs(argv) } catch (error) { printError(scrubSecrets(error.message, secrets)); return 2 }
  try {
    const plan = loadCombinedPlan(COMBINED_PLAN_FILES[opts.planName])
    const budget = opts.budget ?? plan.tokenCeiling
    if (budget > OPEN_ITEM_HARD_LIMITS.tokenCeiling) {
      printError(`--budget is at most ${OPEN_ITEM_HARD_LIMITS.tokenCeiling}`)
      return 2
    }
    printTable(plan.replies.map(r => ({ reply: r.id, message: r.message, items: r.items.join('+'), wantItem: r.wantItem, wantOption: r.wantOption ?? '' })))
    const chosen = await selectCombined(plan, budget)
    const estimate = await runCombined({ plan, budget, scripted: combinedStandIn(plan) })
    print(scrubSecrets(JSON.stringify({
      plan: plan.set, planSha256: plan.sha256, note: 'sizes from a scripted stand-in that answers as the plan wants, not a model',
      requests: estimate.sent, estInputTokens: estimate.usage.inputTokens, requestLimit: plan.maxRequests, budget,
      kept: chosen.kept, dropped: chosen.dropped, estimatedFull: Object.values(chosen.perReply).reduce((a, b) => a + b, 0),
      hardLimits: OPEN_ITEM_HARD_LIMITS, standInPass: estimate.score.pass, perReply: estimate.requests.map(r => `${r.id}:${r.estInputTokens}`),
    }), secrets))
    let sendStamp = null
    if (opts.send) {
      sendStamp = sendStampPath(env)
      if (isLiveUserAppDataPath(path.resolve(sendStamp))) {
        printError(`refusing send stamp inside live user Firefox or EG-Desk directory: ${sendStamp}`)
        return 2
      }
    }
    const outcome = await runCombined({
      plan, budget, send: opts.send, key: opts.send ? env.OPENAI_API_KEY ?? null : null,
      ...(opts.send ? { fetchImpl: stampingFetch(fetchImpl, { file: sendStamp, runner: `browser-open-item-combined-measure ${plan.set}` }) } : {}),
    })
    print(scrubSecrets(JSON.stringify({ sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, inputTokens: outcome.usage.inputTokens, limits: outcome.limits }), secrets))
    if (outcome.score) {
      print(scrubSecrets(JSON.stringify({ score: outcome.score, rows: outcome.rows.map(r => ({ id: r.id, message: r.message, items: r.items, want: `${r.wantItem}${r.wantOption ? ':' + r.wantOption : ''}`, outcome: r.outcome, verdict: r.verdict, refs: r.refs, p: r.p })) }, null, 1), secrets))
      if (opts.out) writePrivateNoFollow(opts.out, scrubSecrets(JSON.stringify(outcome, null, 1), secrets))
    }
    if (opts.send && outcome.stoppedBecause === 'no_key') {
      printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent')
      return 3
    }
    if (!estimate?.score?.pass) return 1
    if (opts.send && (outcome.stoppedBecause || !outcome.score || !outcome.score.pass || !Array.isArray(outcome.rows) || outcome.rows.length === 0)) {
      return 1
    }
    if (outcome.score && !outcome.score.pass) return 1
    return 0
  } catch (error) {
    printError(scrubSecrets(error?.message ?? String(error), secrets))
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
