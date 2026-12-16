#!/usr/bin/env node
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXIT, main as runnerMain } from '../helper/egdesk-decision-real-runner.mjs'

// Generic real-measurement runner for one declarative Decisions plan (see helper/egdesk-decision-real-runner.mjs for the format and rules).
//   node scripts/egdesk-decision-real-measure.mjs <plan.json>                                   # dry run: validates and prints, sends nothing
//   OPENAI_API_KEY=... node scripts/egdesk-decision-real-measure.mjs <plan.json> --send --out results.json   # real, after approval
// Exit codes: 0 done, 2 the plan was refused (nothing sent), 3 no key (nothing sent), 4 the run stopped (failure or token ceiling).
// The key is read from OPENAI_API_KEY only and is never printed or written. No retries; the first failure stops the run.
const USAGE = 'usage: egdesk-decision-real-measure.mjs <plan.json> [--out results.json] [--send]   (dry run unless --send; the key is read from OPENAI_API_KEY only)'
const CTRL = /[\u0000-\u001f\u007f]/
const SAFE_ENV_KEYS = ['HOME', 'TMPDIR', 'PATH', 'LANG', 'LC_ALL', 'TZ', 'EGDESK_DECISION_SEND_STAMP', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS']

function redactSecrets(text, secret) {
  let s = String(text ?? '')
  if (typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[REDACTED_KEY]')
  return s
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[REDACTED_TOKEN]')
    .replace(/\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|CODEX_API_KEY)\s*[=:]\s*\S+/gi, '[REDACTED_ENV]')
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

function validateFilePath(rawPath, label, { mustExist = false } = {}) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath) || /[\\/]+$/.test(rawPath)) {
    throw new Error(`invalid ${label} file path`)
  }
  const resolved = path.resolve(rawPath)
  if (isLiveUserDataPath(resolved)) throw new Error(`refusing ${label} inside live EG-Desk or Firefox user data`)
  let cur = resolved
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) throw new Error(`refusing symbolic link in ${label} path: ${cur}`)
      if (cur === resolved && !st.isFile()) throw new Error(`${label} is not a regular file: ${resolved}`)
    } else if (mustExist && cur === resolved) {
      throw new Error(`${label} not found: ${resolved}`)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  if (!mustExist) {
    const parentDir = path.dirname(resolved)
    const pst = lstatSync(parentDir)
    const darwinParent = process.platform === 'darwin' && (parentDir === '/tmp' || parentDir === '/var')
    if ((pst.isSymbolicLink() && !darwinParent) || (!darwinParent && !pst.isDirectory())) {
      throw new Error(`${label} directory invalid: ${parentDir}`)
    }
  }
  return resolved
}

export function parseDecisionMeasureArgs(argv) {
  let planFile = null
  let out = null
  let send = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || !arg || CTRL.test(arg)) return null
    if (arg === '--send') {
      if (send) return null
      send = true
    } else if (arg === '--out') {
      if (out !== null) return null
      const val = argv[++i]
      if (typeof val !== 'string' || !val || val.startsWith('-') || CTRL.test(val)) return null
      out = val
    } else if (arg.startsWith('-')) {
      return null
    } else {
      if (planFile !== null) return null
      planFile = arg
    }
  }
  if (!planFile) return null
  return { planFile, out, send }
}

export function scrubMeasureEnv(env = {}, send = false) {
  const clean = {}
  if (env && typeof env === 'object') {
    for (const name of SAFE_ENV_KEYS) {
      if (typeof env[name] === 'string') clean[name] = env[name]
    }
    if (send && typeof env.OPENAI_API_KEY === 'string') clean.OPENAI_API_KEY = env.OPENAI_API_KEY
  }
  return clean
}

export async function runDecisionMeasureCli(argv, { env = process.env, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), runner = runnerMain } = {}) {
  const parsed = parseDecisionMeasureArgs(argv)
  if (!parsed) { printError(USAGE); return EXIT.usage }
  try {
    validateFilePath(parsed.planFile, 'plan', { mustExist: true })
    if (parsed.out) validateFilePath(parsed.out, '--out', { mustExist: false })
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'invalid path', env?.OPENAI_API_KEY))
    return EXIT.usage
  }
  const safeEnv = scrubMeasureEnv(env, parsed.send)
  const cleanArgv = [parsed.planFile, ...(parsed.out ? ['--out', parsed.out] : []), ...(parsed.send ? ['--send'] : [])]
  try {
    return await runner(cleanArgv, {
      env: safeEnv,
      fetchImpl,
      print,
      printError: line => printError(redactSecrets(line, env?.OPENAI_API_KEY)),
    })
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'runner failed', env?.OPENAI_API_KEY))
    return EXIT.usage
  }
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

export const main = runDecisionMeasureCli

if (isDirectEntry()) {
  process.exitCode = await main(process.argv.slice(2), { env: process.env })
}
