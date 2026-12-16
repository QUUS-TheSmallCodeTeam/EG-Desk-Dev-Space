#!/usr/bin/env node
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { LIVE_LIMITS, LIVE_RUNS, estimateLive, runLive } from '../helper/egdesk-memory-live-runner.mjs'

// LIVE turn-memory measurement: the real adaptive loop against the public synthetic wiki, 3 scenarios x first/mid. Dry run by default.
//   node scripts/egdesk-memory-live-measure.mjs [--max-tokens N]                                   # dry run: prints the plan, sends nothing
//   OPENAI_API_KEY=... node scripts/egdesk-memory-live-measure.mjs --send [--out results.json]      # real, after approval
//   node scripts/egdesk-memory-live-measure.mjs --set v2 [--send --out results.json]               # v2: the journey (see egdesk-memory-journey.mjs)
// The key is read from OPENAI_API_KEY only and is never printed or written. No retries; a request limit and an input-token ceiling stop the run.
const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/

function redactSecrets(text) {
  return String(text ?? '')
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

export function parseMemoryLiveArgs(argv) {
  const valued = new Set(['--set', '--max-tokens', '--out'])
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
  const set = parsed.get('--set') ?? null
  if (set !== null && set !== 'v2') return { error: `unknown --set ${set} (v2)` }
  let maxTokens = null
  if (parsed.has('--max-tokens')) {
    const raw = parsed.get('--max-tokens')
    if (!POS_DEC.test(raw)) return { error: '--max-tokens must be a positive integer' }
    const n = Number(raw)
    if (!Number.isSafeInteger(n) || n <= 0) return { error: '--max-tokens must be a positive integer' }
    maxTokens = n
  }
  return { send, set, maxTokens, out: parsed.get('--out') ?? null }
}

export async function main(argv = process.argv.slice(2), { fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), printTable = rows => console.table(rows) } = {}) {
  const parsed = parseMemoryLiveArgs(argv)
  if (parsed.error) { printError(parsed.error); return 2 }
  const { send, set, out } = parsed
  if (out) {
    try { validateOutputFile(out) } catch (error) { printError(redactSecrets(error?.message ?? 'invalid --out')); return 2 }
  }
  const flag = name => name === '--send' && send
  // The one place the key is read; both measurements get it only through this object.
  const sending = { key: flag('--send') ? process.env.OPENAI_API_KEY ?? null : null, send: flag('--send'),
    ...(flag('--send') ? { fetchImpl: stampingFetch(fetchImpl, { file: sendStampPath(), runner: 'memory-live-measure' }) } : {}) }
  try {
    // --set v2: the journey (real runtime; 'about' + one packet + confirmation; six turns in two sessions; ceiling 30k). Same safety rules.
    if (set === 'v2') {
      const { JOURNEY_LIMITS, JOURNEY_PASS_RULE, JOURNEY_TURNS, estimateJourney, runJourneyLive } = await import('../helper/egdesk-memory-journey.mjs')
      const ceiling = parsed.maxTokens ?? JOURNEY_LIMITS.tokenCeiling
      if (ceiling > JOURNEY_LIMITS.hardTokenMax) { printError(`--max-tokens is at most ${JOURNEY_LIMITS.hardTokenMax}`); return 2 }
      printTable(JOURNEY_TURNS.map(t => ({ turn: t.id, session: t.session, message: t.message })))
      const estimate = await estimateJourney()
      print(JSON.stringify({ note: 'sizes from a lexical stand-in, not a model; the real loop is adaptive', estimatedRequests: estimate.requests, estimatedInputTokens: estimate.estInputTokens, perTurn: estimate.turns,
        requestLimit: JOURNEY_LIMITS.maxRequests, tokenCeiling: Math.min(ceiling, JOURNEY_LIMITS.hardTokenMax), passRule: JOURNEY_PASS_RULE }))
      const outcome = await runJourneyLive({ ...sending, tokenCeiling: ceiling })
      print(JSON.stringify({ sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, inputTokens: outcome.usage.inputTokens, ceiling: outcome.ceiling }))
      if (outcome.scorecard) {
        print(JSON.stringify({ turnsPassed: outcome.scorecard.turnsPassed, pass: outcome.scorecard.pass, absolute: outcome.scorecard.absolute,
          turns: outcome.scorecard.scored.map(s => ({ id: s.id, pass: s.pass, hardFailures: s.hardFailures, softMisses: s.softMisses, ...(s.failureClass ? { class: s.failureClass } : {}) })) }, null, 1))
        if (out) writeFile0600NoFollow(out, JSON.stringify({ set: 'v2', outcome: { sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, usage: outcome.usage, ceiling: outcome.ceiling }, turns: outcome.turns, requests: outcome.requests,
          scorecard: outcome.scorecard.scored.map(s => ({ id: s.id, pass: s.pass, failureClass: s.failureClass ?? null, checks: s.checks })) }, null, 1))
      }
      if (flag('--send') && outcome.stoppedBecause === 'no_key') { printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent'); return 3 }
      if (outcome.scorecard && !outcome.scorecard.pass) return 1
      if (flag('--send') && outcome.stoppedBecause) return 1
      return 0
    }
    const maxTokens = parsed.maxTokens ?? LIVE_LIMITS.tokenCeiling
    if (maxTokens > LIVE_LIMITS.hardTokenMax) { printError(`--max-tokens is at most ${LIVE_LIMITS.hardTokenMax}`); return 2 }
    printTable(LIVE_RUNS.map(r => ({ turn: r.id, position: r.position, held: r.held.length, required: r.required.join(' '), write: r.write ? `${r.write.pageId} -> ${r.write.status}` : 'none' })))
    const estimate = await estimateLive()
    print(JSON.stringify({ note: 'sizes from a lexical stand-in, not a model; the real loop is adaptive', estimatedRequests: estimate.requests, estimatedInputTokens: estimate.estInputTokens,
      requestLimit: LIVE_LIMITS.maxRequests, tokenCeiling: Math.min(maxTokens, LIVE_LIMITS.hardTokenMax), caps: LIVE_LIMITS.caps }))
    const outcome = await runLive({ ...sending, tokenCeiling: maxTokens })
    print(JSON.stringify({ sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, inputTokens: outcome.usage.inputTokens, ceiling: outcome.ceiling }))
    if (outcome.scorecard) {
      print(JSON.stringify({ turnsPassed: outcome.scorecard.turnsPassed, pass: outcome.scorecard.pass, absolute: outcome.scorecard.absolute,
        turns: outcome.scorecard.scored.map(s => ({ id: s.id, pass: s.pass, class: s.failureClass, hardFailures: s.hardFailures, softMisses: s.softMisses })),
        latency: outcome.turns.map(t => ({ id: t.id, packetMs: t.packetMs, capMs: t.capMs, totalMs: t.totalMs, partial: t.partial })) }, null, 1))
      if (out) writeFile0600NoFollow(out, JSON.stringify({ outcome: { sent: outcome.sent, stoppedBecause: outcome.stoppedBecause, usage: outcome.usage, ceiling: outcome.ceiling }, turns: outcome.turns, requests: outcome.requests,
        scorecard: outcome.scorecard.scored.map(s => ({ id: s.id, pass: s.pass, failureClass: s.failureClass, checks: s.checks })) }, null, 1))
    }
    if (flag('--send') && outcome.stoppedBecause === 'no_key') { printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent'); return 3 }
    if (outcome.scorecard && !outcome.scorecard.pass) return 1
    if (flag('--send') && outcome.stoppedBecause) return 1
    return 0
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'measurement failed'))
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
