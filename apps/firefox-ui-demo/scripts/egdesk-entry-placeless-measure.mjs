#!/usr/bin/env node
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { ENTRY_PLACELESS_HARD, entryStandIn, loadEntryPlacelessPlan, runEntryPlacelessPlan, selectEntry } from '../helper/egdesk-entry-placeless-measure.mjs'

// c43: does a message that names no place but matches the open page count as a page task? The product's own entry request, three levels of evidence about the open card, placeless
// messages and unrelated controls. Pre-registered in scripts/egdesk-entry-placeless-plan.json. Decisions only. Dry by default.
//   node scripts/egdesk-entry-placeless-measure.mjs                                   # dry: sizes, the plan
//   OPENAI_API_KEY=... node scripts/egdesk-entry-placeless-measure.mjs --send [--budget 8000] [--out results.json]
// The key is read from OPENAI_API_KEY only and is never printed or written. No retries; the request limit (13) and the token ceiling (8k) stop it.
const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/

function redactSecrets(text, secret) {
  let s = String(text ?? '')
  if (typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[REDACTED_KEY]')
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
    try { st = lstatSync(current) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      if (st.isSymbolicLink()) {
        if (++hops > 40) throw new Error('too many symbolic links')
        current = path.resolve(path.dirname(current), readlinkSync(current))
        continue
      }
      return path.join(realpathSync.native(current), ...tail)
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

function validateOutputFile(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath) || /[\\/]+$/.test(rawPath)) {
    throw new Error('invalid --out file path')
  }
  const resolved = path.resolve(rawPath)
  if (isLiveUserDataPath(resolved)) throw new Error('refusing --out inside live EG-Desk or Firefox user data')
  let cur = resolved
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) throw new Error(`refusing symbolic link in --out path: ${cur}`)
      if (cur === resolved && !st.isFile()) throw new Error(`--out is not a regular file: ${resolved}`)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  const parentDir = path.dirname(resolved)
  const pst = lstatSync(parentDir)
  const darwinParent = process.platform === 'darwin' && (parentDir === '/tmp' || parentDir === '/var')
  if ((pst.isSymbolicLink() && !darwinParent) || (!darwinParent && !pst.isDirectory())) {
    throw new Error(`--out directory invalid: ${parentDir}`)
  }
  return resolved
}

function writeFile0600NoFollow(filePath, content) {
  const resolved = validateOutputFile(filePath)
  const fd = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW || 0), 0o600)
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error(`--out is not a regular file: ${resolved}`)
    fchmodSync(fd, 0o600)
    writeFileSync(fd, content, 'utf8')
  } finally {
    closeSync(fd)
  }
}

export function parseEntryPlacelessArgs(argv) {
  const valued = new Set(['--budget', '--out'])
  const parsed = new Map()
  let send = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || CTRL.test(arg)) return { error: 'invalid argument' }
    if (arg === '--send') { if (send) return { error: 'duplicate --send' }; send = true; continue }
    if (!valued.has(arg)) return { error: `unknown argument ${arg}` }
    if (parsed.has(arg)) return { error: `duplicate ${arg}` }
    const val = argv[++i]
    if (typeof val !== 'string' || !val || val.startsWith('--') || CTRL.test(val)) return { error: `${arg} needs a value` }
    parsed.set(arg, val)
  }
  let budget = null
  if (parsed.has('--budget')) {
    const raw = parsed.get('--budget')
    if (!POS_DEC.test(raw)) return { error: `--budget must be a positive integer <= ${ENTRY_PLACELESS_HARD.tokenCeiling}` }
    const n = Number(raw)
    if (!Number.isSafeInteger(n) || n <= 0) return { error: `--budget must be a positive integer <= ${ENTRY_PLACELESS_HARD.tokenCeiling}` }
    if (n > ENTRY_PLACELESS_HARD.tokenCeiling) return { error: `--budget is at most ${ENTRY_PLACELESS_HARD.tokenCeiling}` }
    budget = n
  }
  return { send, budget, out: parsed.get('--out') ?? null }
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), printTable = rows => console.table(rows) } = {}) {
  const parsed = parseEntryPlacelessArgs(argv)
  if (parsed.error) { printError(parsed.error); return 2 }
  const { send, out } = parsed
  if (out) {
    try { validateOutputFile(out) } catch (error) { printError(redactSecrets(error?.message ?? 'invalid --out')); return 2 }
  }
  const apiKey = send ? env?.OPENAI_API_KEY ?? null : null
  try {
    const plan = loadEntryPlacelessPlan()
    const budget = parsed.budget ?? plan.tokenCeiling
    if (budget > ENTRY_PLACELESS_HARD.tokenCeiling) { printError(`--budget is at most ${ENTRY_PLACELESS_HARD.tokenCeiling}`); return 2 }
    printTable(plan.replies.map(r => ({ reply: r.id, message: r.message, evidence: r.evidence, want: r.want })))
    const chosen = await selectEntry(plan, budget)
    const estimate = await runEntryPlacelessPlan({ plan, budget, scripted: entryStandIn(plan) })
    print(JSON.stringify({ plan: plan.set, planSha256: plan.sha256, note: 'sizes from a scripted stand-in that answers as the plan wants, not a model', requests: estimate.sent, estInputTokens: estimate.usage.inputTokens, requestLimit: plan.maxRequests, budget,
      kept: chosen.kept, dropped: chosen.dropped, estimatedFull: Object.values(chosen.perReply).reduce((a, b) => a + b, 0), hardLimits: ENTRY_PLACELESS_HARD, standInPass: estimate.score.pass, perReply: estimate.requests.map(r => `${r.id}:${r.estInputTokens}`) }))
    const outcome = await runEntryPlacelessPlan({ plan, budget, send, key: apiKey,
      ...(send ? { fetchImpl: stampingFetch(fetchImpl, { file: sendStampPath(env), runner: `entry-placeless-measure ${plan.set}` }) } : {}) })
    print(JSON.stringify({ sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, inputTokens: outcome.usage.inputTokens, limits: outcome.limits }))
    if (outcome.score) {
      print(JSON.stringify({ score: outcome.score, rows: outcome.rows.map(r => ({ id: r.id, message: r.message, evidence: r.evidence, want: r.want, outcome: r.outcome, kind: r.kind, verdict: r.verdict, web: r.web, answerP: r.answerP, cardsP: r.cardsP })) }, null, 1))
      if (out) writeFile0600NoFollow(out, JSON.stringify(outcome, null, 1))
    }
    if (send && outcome.stoppedBecause === 'no_key') { printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent'); return 3 }
    if (outcome.score && !outcome.score.pass) return 1
    if (send && outcome.stoppedBecause) return 1
    return 0
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'measurement failed', apiKey))
    return 2
  }
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

if (isDirectEntry()) {
  process.exitCode = await main(process.argv.slice(2))
}
