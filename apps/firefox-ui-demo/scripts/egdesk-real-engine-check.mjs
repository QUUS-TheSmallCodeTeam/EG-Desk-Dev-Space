#!/usr/bin/env node
// c22: the real-engine check (helper/egdesk-real-engine-check.mjs). DRY by default: it prints what would run and starts nothing.
// --run starts one Codex app-server per conversation from --codex-bin (the person's Codex login through --person-home, or a home given by
// --codex-home) and drives EG-Desk's real chat runtime with own tools on, ephemeral threads only. Exit: 0 all checks passed, 1 a check
// failed or a conversation aborted, 2 usage or preflight problem.
// c24: --persisted-with-cleanup (persisted threads, each deleted with thread/delete and verified gone; refuses to start when that cannot be guaranteed)
// and --cleanup-leftovers (removes what a killed earlier run left, from <out>/created-threads.jsonl).
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stallLine } from '../helper/egdesk-engine-stall.mjs'
import { HELP, LEDGER_FILE, cleanupLeftovers, createLedger, formatPlan, leftoverThreads, loadScripts, parseArgs, planRun, preflight, runCheck } from '../helper/egdesk-real-engine-check.mjs'

const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/
const SINGLE_VALUE_FLAGS = new Set(['--codex-bin', '--codex-home', '--out', '--model', '--effort', '--turn-timeout-ms', '--stall-watchdog', '--engine', '--claude-bin', '--max-conversations', '--usage-stop', '--usage-state'])
const REPEATABLE_VALUE_FLAGS = new Set(['--script', '--app-server-config'])

function redactSecrets(text, env = process.env) {
  let s = String(text ?? '')
  for (const name of ['EGDESK_REAL_CHECK_DECISION_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'EGDESK_GATE_HOOK_TOKEN']) {
    const val = env?.[name]
    if (typeof val === 'string' && val.length >= 6) s = s.split(val).join('[REDACTED_KEY]')
  }
  return s
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[REDACTED_TOKEN]')
    .replace(/\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|EGDESK_REAL_CHECK_DECISION_KEY|CODEX_API_KEY)\s*[=:]\s*\S+/gi, '[REDACTED_ENV]')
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

function assertSafeTargetPath(rawPath, label, { allowTrailingSlash = false, forbidSymlink = true } = {}) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath)) {
    throw new Error(`${label} must be a valid path without control characters`)
  }
  if (!allowTrailingSlash && /[\\/]+$/.test(rawPath)) {
    throw new Error(`${label} must not end with a trailing slash`)
  }
  const trimmed = rawPath.length > 1 ? rawPath.replace(/[\\/]+$/, '') : rawPath
  const resolved = path.resolve(trimmed)
  if (isLiveUserDataPath(resolved)) {
    throw new Error(`${label} must not point inside live EG-Desk or Firefox user data`)
  }
  if (!forbidSymlink) return resolved
  let cur = resolved
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) {
        throw new Error(`${label} must not be or traverse a symbolic link (${cur})`)
      }
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolved
}

export function validateRealEngineCliArgs(argv) {
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || CTRL.test(arg)) throw new Error('arguments must not contain control characters')
    if (SINGLE_VALUE_FLAGS.has(arg)) {
      if (seen.has(arg)) throw new Error(`duplicate argument ${arg}`)
      seen.add(arg)
      const val = argv[++i]
      if (typeof val !== 'string' || !val || val.startsWith('--') || CTRL.test(val)) throw new Error(`${arg} needs a valid value`)
      if (arg === '--turn-timeout-ms' && !POS_DEC.test(val)) throw new Error('--turn-timeout-ms must be a decimal integer (1000-3600000)')
    } else if (REPEATABLE_VALUE_FLAGS.has(arg)) {
      const val = argv[++i]
      if (typeof val !== 'string' || !val || val.startsWith('--') || CTRL.test(val)) throw new Error(`${arg} needs a valid value`)
    }
  }
}

export async function main(argv, { env = process.env, print = line => console.log(line), printError = line => console.error(line), deps = {} } = {}) {
  const api = {
    parseArgs: deps.parseArgs ?? parseArgs,
    loadScripts: deps.loadScripts ?? loadScripts,
    preflight: deps.preflight ?? preflight,
    planRun: deps.planRun ?? planRun,
    runCheck: deps.runCheck ?? runCheck,
    createLedger: deps.createLedger ?? createLedger,
    leftoverThreads: deps.leftoverThreads ?? leftoverThreads,
    cleanupLeftovers: deps.cleanupLeftovers ?? cleanupLeftovers,
    formatPlan: deps.formatPlan ?? formatPlan,
  }
  let options
  try {
    validateRealEngineCliArgs(argv)
    options = api.parseArgs(argv, env)
    if (!options.help) {
      assertSafeTargetPath(options.out, '--out', { allowTrailingSlash: true, forbidSymlink: true })
      for (const s of options.scripts ?? []) assertSafeTargetPath(s, '--script', { allowTrailingSlash: false, forbidSymlink: true })
      if (options.home?.kind === 'dir' && options.home.dir) assertSafeTargetPath(options.home.dir, '--codex-home', { allowTrailingSlash: true, forbidSymlink: true })
      if (options.usageState) assertSafeTargetPath(options.usageState, '--usage-state', { allowTrailingSlash: false, forbidSymlink: true })
      if (options.codexBin) assertSafeTargetPath(options.codexBin, '--codex-bin', { allowTrailingSlash: false, forbidSymlink: false })
      if (options.claudeBin) assertSafeTargetPath(options.claudeBin, '--claude-bin', { allowTrailingSlash: false, forbidSymlink: false })
    }
  } catch (error) { printError(`${redactSecrets(error?.message ?? 'usage error', env)}\n\n${HELP}`); return 2 }
  if (options.help) { print(HELP); return 0 }
  if (options.cleanupLeftovers) {
    try {
      const ledger = api.createLedger(options.out), left = api.leftoverThreads(ledger.read())
      if (options.mode !== 'run') { print(`DRY: ${left.length} persisted thread(s) in ${ledger.file} are not verified gone${left.length ? `: ${left.join(', ')}` : ''}. Add --run to delete them.`); return 0 }
      const result = await api.cleanupLeftovers(options)
      const failures = Array.isArray(result.failures) ? result.failures : []
      print(options.json ? JSON.stringify(result, null, 2) : `leftovers ${result.leftovers}: deleted ${result.deleted}, already gone ${result.alreadyGone ?? 0}, verified gone ${result.verifiedGone}${failures.length ? `, FAILED ${failures.map(f => `${f.id} (${f.step}: ${redactSecrets(f.error, env)})`).join('; ')}` : ''}`)
      const stillLeft = api.leftoverThreads(api.createLedger(options.out).read())
      return failures.length || stillLeft.length || (Number.isFinite(result.leftovers) && Number.isFinite(result.verifiedGone) && result.verifiedGone < result.leftovers) ? 1 : 0
    } catch (error) {
      printError(`cleanup failed: ${redactSecrets(error?.message ?? 'error', env)}`)
      return 1
    }
  }
  let scripts
  try { scripts = api.loadScripts(options.scripts) } catch (error) { printError(redactSecrets(error?.message ?? 'failed to load scripts', env)); return 2 }
  const problems = api.preflight(options, scripts)
  const plan = api.planRun(options, scripts)
  if (options.mode === 'dry') {
    print(options.json ? JSON.stringify({ plan, warnings: problems }, null, 2) : api.formatPlan(plan, problems))
    return 0
  }
  if (problems.length) { printError(`not started:\n  ${problems.map(p => redactSecrets(p, env)).join('\n  ')}`); return 2 }
  if (!options.json) print(api.formatPlan(plan))
  let result
  try { result = await api.runCheck(options, scripts) } catch (error) {
    if (error?.code === 'cleanup_not_guaranteed' || error?.code === 'agent_room_needs_persisted') { printError(`not started: ${redactSecrets(error.message, env)}`); return 2 }
    printError(`check failed: ${redactSecrets(error?.message ?? 'error', env)}`)
    return 1
  }
  const lines = result.summary.conversations.map(c => `${c.ok ? 'ok  ' : 'FAIL'} ${c.set}/${c.id}  turns=${c.turns}  ${c.aborted ? `aborted=${c.aborted}  ` : ''}${c.failedChecks.length ? `failed=${c.failedChecks.join(',')}  ` : ''}${c.cleanup ? `cleanup=${c.cleanup.verifiedGone}/${c.cleanup.persisted} gone${c.cleanup.failures ? ` (${c.cleanup.failures} FAILED)` : ''}  ` : ''}${c.totalMs} ms`)
  if (options.engine === 'claude' && !options.json) {
    const sm = result.summary
    if (sm.notApplicable?.length) lines.push(`not applicable (skipped, not failed): ${sm.notApplicable.map(n => `${n.set}/${n.id} (${n.features.join('; ')})`).join(', ')}`)
    lines.push(sm.stoppedBy ? `STOPPED: ${sm.stoppedBy.reason}${sm.stoppedBy.before ? ` before ${sm.stoppedBy.before}` : sm.stoppedBy.inside ? ` inside ${sm.stoppedBy.inside}` : ''} (conversations run: ${sm.usageGuard.ran})` : `conversations run: ${sm.usageGuard.ran}, guard stop at ${sm.usageGuard.stopAtPercent}%: not reached`)
  }
  const dirty = options.engine === 'claude' ? [] : api.leftoverThreads(api.createLedger(options.out).read())
  print(options.json ? JSON.stringify(result.summary, null, 2) : [`records: ${options.out}/records`, ...lines, ...(options.stallWatchdogMs || result.summary.stalls?.stalls ? [stallLine(result.summary.stalls)] : [])].join('\n'))
  if (options.persisted && dirty.length) printError(`CLEANUP FAILED: ${dirty.length} persisted thread(s) are not verified gone (${dirty.join(', ')}); listed in ${options.out}/${LEDGER_FILE}. Run again with --cleanup-leftovers --run before anything else.`)
  return result.ok && !(options.persisted && dirty.length) ? 0 : 1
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
