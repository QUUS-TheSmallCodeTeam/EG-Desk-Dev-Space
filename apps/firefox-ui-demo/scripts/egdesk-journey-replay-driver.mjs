#!/usr/bin/env node
// Replays an all-on journey results file against the code of ONE checkout (the old or the new int SHA of scripts/egdesk-journey-diff.mjs) and
// writes the request bodies that code builds. Analysis only: nothing is sent (the replay answers from the recorded answers), and the checkout is a
// throwaway extraction of an immutable commit.
//
//   node scripts/egdesk-journey-replay-driver.mjs --checkout <dir that holds apps/firefox-ui-demo> --results <journey results.json> --out <file>
//
// A results file keeps only each request's sha256, byte count and question names, not its body. The journey harness (scripts/egdesk-all-on-live-measure.mjs)
// builds the bodies with the product's own Decision client; this driver runs that harness from the checkout with the recorded answers
// (replayAnswers) and one instrumentation line that records each body next to its sha256. The line is added to a COPY of the harness inside
// the checkout (BODY_ANCHOR is the line it follows); a checkout that does not have the anchor is refused. A body counts as reproduced when its
// sha256 is the one the results file recorded; the rest is reported, never hidden.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const BODY_ANCHOR = "row.sha256 = sha256(Buffer.from(body, 'utf8')); row.estInputTokens = est"
export const BODY_HOOK = " globalThis.__egdeskJourneyBodies?.push({ step: row.step, family: row.feature, names: wire.questions.map(q => q.name), body, sha256: row.sha256 })"
export const instrument = text => (typeof text === 'string' && text.split(BODY_ANCHOR).length === 2 ? text.replace(BODY_ANCHOR, BODY_ANCHOR + ';' + BODY_HOOK) : null)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const CTRL = /[\u0000-\u001f\u007f]/
const SHA256_RE = /^[0-9a-f]{64}$/i
const USAGE = 'usage: egdesk-journey-replay-driver.mjs --checkout <dir> --results <results.json> --out <file>'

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

function assertNoSymlinkChain(rawPath, { allowDir = false, mustExist = true } = {}) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath)) throw new Error('invalid path')
  if (!allowDir && /[\\/]+$/.test(rawPath)) throw new Error('trailing slash is not allowed for file paths')
  const trimmed = rawPath.length > 1 ? rawPath.replace(/[\\/]+$/, '') : rawPath
  const resolved = path.resolve(trimmed)
  if (isLiveUserDataPath(resolved)) throw new Error('refusing live EG-Desk or Firefox user data path')
  let cur = resolved
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) throw new Error(`refusing symbolic link: ${cur}`)
    } else if (mustExist && cur === resolved) {
      throw new Error(`path not found: ${resolved}`)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolved
}

function readRegularNoFollow(filePath) {
  const resolved = assertNoSymlinkChain(filePath, { allowDir: false, mustExist: true })
  const fd = openSync(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error(`expected regular file: ${resolved}`)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

function writeFile0600NoFollow(filePath, text) {
  const resolved = assertNoSymlinkChain(filePath, { allowDir: false, mustExist: false })
  const parent = path.dirname(resolved)
  const pst = lstatSync(parent)
  const darwinRootLink = process.platform === 'darwin' && (parent === '/tmp' || parent === '/var')
  if ((pst.isSymbolicLink() && !darwinRootLink) || (!darwinRootLink && !pst.isDirectory())) {
    throw new Error(`output directory invalid: ${parent}`)
  }
  const fd = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW || 0), 0o600)
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error(`output path is not a regular file: ${resolved}`)
    fchmodSync(fd, 0o600)
    writeFileSync(fd, text, 'utf8')
  } finally {
    closeSync(fd)
  }
}

function parseSafeJson(text) {
  let forbidden = false
  const parsed = JSON.parse(text, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) forbidden = true
    return value
  })
  if (forbidden || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid or unsafe JSON object')
  }
  return parsed
}

/** The plan file of the checkout whose sha256 is the one the results file names (the results file's own plan name is the unversioned file). */
export function findPlanFile(scriptsDir, wantedSha) {
  if (typeof wantedSha !== 'string' || !SHA256_RE.test(wantedSha)) return null
  const dir = assertNoSymlinkChain(scriptsDir, { allowDir: true, mustExist: true })
  const want = wantedSha.toLowerCase()
  for (const name of readdirSync(dir).filter(n => /^egdesk-all-on-live-measure\.plan.*\.json$/.test(n)).sort()) {
    const candidate = path.join(dir, name)
    let st
    try { st = lstatSync(candidate) } catch { continue }
    if (st.isSymbolicLink() || !st.isFile()) continue
    if (sha256(readRegularNoFollow(candidate)) === want) return candidate
  }
  return null
}

export async function replay({ checkout, results }) {
  if (!results || typeof results !== 'object' || Array.isArray(results)) {
    return { error: 'invalid_results', message: 'results must be an object' }
  }
  const checkoutDir = assertNoSymlinkChain(checkout, { allowDir: true, mustExist: true })
  const app = assertNoSymlinkChain(path.join(checkoutDir, 'apps', 'firefox-ui-demo'), { allowDir: true, mustExist: true })
  const scripts = assertNoSymlinkChain(path.join(app, 'scripts'), { allowDir: true, mustExist: true })
  const source = path.join(scripts, 'egdesk-all-on-live-measure.mjs')
  const patched = instrument(readRegularNoFollow(source).toString('utf8'))
  if (!patched) return { error: 'anchor_missing', message: `the journey harness of this checkout has no "${BODY_ANCHOR}" line: the body capture needs updating (scripts/egdesk-journey-replay-driver.mjs BODY_ANCHOR)` }
  const planFile = findPlanFile(scripts, results?.plan?.sha256)
  if (!planFile) return { error: 'plan_missing', message: `no plan file of this checkout has the sha256 ${String(results?.plan?.sha256).slice(0, 16)} the results file names` }
  // a copy next to the harness (its relative imports must resolve), dot-named and unique, removed at the end
  const copy = path.join(scripts, `.egdesk-journey-replay-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}.mjs`)
  const fd = openSync(copy, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
  try {
    fchmodSync(fd, 0o600)
    writeFileSync(fd, patched, 'utf8')
  } finally {
    closeSync(fd)
  }
  const hadPrior = Object.hasOwn(globalThis, '__egdeskJourneyBodies')
  const priorVal = globalThis.__egdeskJourneyBodies
  let mod, plan, outcome, bodies
  try {
    globalThis.__egdeskJourneyBodies = []
    mod = await import(pathToFileURL(copy).href)
    plan = mod.loadJourneyPlan(planFile)
    outcome = await mod.runJourney({ plan, replay: mod.replayAnswers(results), switches: Array.isArray(results?.world?.switchesOn) ? results.world.switchesOn : [] })
    bodies = Array.isArray(globalThis.__egdeskJourneyBodies) ? [...globalThis.__egdeskJourneyBodies] : []
  } finally {
    rmSync(copy, { force: true })
    if (hadPrior) globalThis.__egdeskJourneyBodies = priorVal
    else delete globalThis.__egdeskJourneyBodies
  }
  const recorded = new Map()
  let recordedTotal = 0
  for (const step of Array.isArray(results.steps) ? results.steps : []) {
    for (const row of Array.isArray(step?.requests) ? step.requests : []) {
      if (typeof row?.sha256 === 'string' && row.sha256.length > 0) {
        recorded.set(row.sha256, (recorded.get(row.sha256) ?? 0) + 1)
        recordedTotal++
      }
    }
  }
  const rows = (outcome.steps ?? []).map(step => ({ id: step.id, requests: (step.requests ?? []).map(r => ({ family: r.family, sha256: r.sha256, replay: r.replay ?? null, questions: r.questions })) }))
  const remaining = new Map(recorded)
  let reproduced = 0
  for (const b of bodies) {
    if (typeof b?.sha256 !== 'string' || !b.sha256) continue
    const left = remaining.get(b.sha256) ?? 0
    if (left > 0) {
      reproduced++
      remaining.set(b.sha256, left - 1)
    }
  }
  return { plan: path.basename(planFile), bodies, rows, reproduced, built: bodies.length, recorded: recordedTotal, stopped: outcome.ledger?.stopped ?? null }
}

export function parseReplayArgs(argv) {
  const valued = new Set(['--checkout', '--results', '--out'])
  const parsed = new Map()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || !valued.has(arg) || parsed.has(arg)) return null
    const val = argv[++i]
    if (typeof val !== 'string' || !val || val.startsWith('--') || CTRL.test(val)) return null
    parsed.set(arg, val)
  }
  if (parsed.size !== 3) return null
  return { checkout: parsed.get('--checkout'), resultsFile: parsed.get('--results'), out: parsed.get('--out') }
}

export async function runReplayCli(argv, { print = line => console.log(line), printError = line => console.error(line), replayFn = replay } = {}) {
  const opts = parseReplayArgs(argv)
  if (!opts) { printError(USAGE); return 2 }
  let results
  try {
    assertNoSymlinkChain(opts.out, { allowDir: false, mustExist: false })
    const raw = readRegularNoFollow(opts.resultsFile).toString('utf8')
    results = parseSafeJson(raw)
    if (!Array.isArray(results.steps)) throw new Error('results file missing steps array')
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'invalid input or output path'))
    return 2
  }
  let outcome
  try {
    outcome = await replayFn({ checkout: opts.checkout, results })
    writeFile0600NoFollow(opts.out, JSON.stringify(outcome))
  } catch (error) {
    printError(redactSecrets(error?.message ?? 'replay failed'))
    return 2
  }
  if (outcome.error) { printError(redactSecrets(outcome.message)); return outcome.error === 'anchor_missing' ? 3 : 4 }
  print(JSON.stringify({ built: outcome.built, reproduced: outcome.reproduced, recorded: outcome.recorded, stopped: outcome.stopped }))
  return 0
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

if (isDirectEntry()) {
  process.exitCode = await runReplayCli(process.argv.slice(2))
}
