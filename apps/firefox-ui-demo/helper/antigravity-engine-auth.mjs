// Google Antigravity engine status for Settings and Chat (D2 default-on
// flag EGDESK_ENGINE_ANTIGRAVITY; opt out with =off/0/false).
//
// Terms boundary (Antigravity Additional Terms §6, https://antigravity.google/terms):
//   - Permitted: wrapping the unmodified official `agy` binary (>= 1.5.24) over
//     its supported ACP stdio interface (`agy acp`) and official CLI commands
//     (`agy --version`, `agy models`, `agy acp --login`).
//   - Prohibited: reading or reusing Antigravity OAuth tokens/credentials
//     outside the official runtime, modifying/bypassing the runtime, using the
//     engine as a raw model proxy for external agent loops or internal
//     structured-output pipelines (DREAM, Decision model), or sharing
//     subscriptions.
//
// Static and read-only: EG-Desk never opens Keychain, ~/.gemini, or any token
// or credential file. Login happens only via the user's own `agy acp --login`
// in a Terminal card; model discovery reads only `agy models` public output.
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { engineVersionStatus } from './egdesk-native-capabilities.mjs'
import { publicModelRows } from './codex-model-catalog.mjs'
import { buildAcpChildEnv } from './antigravity-acp-client.mjs'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'

export const ANTIGRAVITY_ENGINE_FLAG = 'EGDESK_ENGINE_ANTIGRAVITY'
export const ANTIGRAVITY_MODEL_FLAG = 'EGDESK_ANTIGRAVITY_MODEL'
export const ANTIGRAVITY_RESUME_FLAG = 'EGDESK_ENGINE_ANTIGRAVITY_RESUME'
export const ANTIGRAVITY_MCP_FLAG = 'EGDESK_ENGINE_ANTIGRAVITY_MCP'
export const ANTIGRAVITY_MCP_LIVE_FLAG = 'EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE'
export const ANTIGRAVITY_ENGINE_ID = 'antigravity'
export const ANTIGRAVITY_ENGINE_PROFILE_ID = 'antigravity-default'
export const ANTIGRAVITY_MIN_VERSION = '1.5.24'
export const ANTIGRAVITY_VERSION_POLICY = Object.freeze({
  verified: Object.freeze(['1.5.24']),
  minimum: ANTIGRAVITY_MIN_VERSION,
})

export const ANTIGRAVITY_PROBE_TIMEOUT_MS = 10_000
export const ANTIGRAVITY_STATUS_MAX_AGE_MS = 60_000
export const ANTIGRAVITY_STATUS_MIN_INTERVAL_MS = 2000

const UNKNOWN_AUTH = Object.freeze({ status: 'unknown', method: null, label: null, account: null, planType: null })
const SIGNED_OUT = Object.freeze({ status: 'signedOut', method: null, label: null, account: null, planType: null })
const SIGNED_IN = Object.freeze({ status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null })

const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const SPINNER_PREFIX = /^[\u2800-\u28ff\s]*Fetching available models\.{0,3}/i
const AUTH_ERROR_PATTERN = /\b(?:unauthenticated|unauthorized|not (?:logged|signed) in|login required|sign in|authenticate|auth(?:entication)? (?:required|failed|expired)|oauth)\b|\b(?:http(?:\/\d(?:\.\d)?)?(?:\s+status)?|status(?:[_\s-]?code)?)\s*[:=]?\s*401\b|\b401\s+(?:unauthorized|unauthenticated)\b/i
const MODEL_LINE = /^([A-Za-z0-9][A-Za-z0-9._:/-]{0,127})(?:\t+|\s{2,})(.+)$/

// D2 default-on Stage-1 engine flag: enabled when unset or not explicitly 'off', '0', 'false', 'no', or 'disabled' (case-insensitive).
export function isAntigravityEngineEnabled(env = process.env) {
  return !['off', '0', 'false', 'no', 'disabled'].includes(String(env?.[ANTIGRAVITY_ENGINE_FLAG] ?? '').trim().toLowerCase())
}

export function isAntigravityResumeEnabled(env = process.env) {
  return isAntigravityEngineEnabled(env) && env?.[ANTIGRAVITY_RESUME_FLAG] === 'on'
}

export function isAntigravityMcpEnabled(env = process.env) {
  return isAntigravityEngineEnabled(env) && env?.[ANTIGRAVITY_MCP_FLAG] === 'on'
}

export function isAntigravityMcpLiveEnabled(env = process.env) {
  return isAntigravityMcpEnabled(env) && env?.[ANTIGRAVITY_MCP_LIVE_FLAG] === 'on'
}

const ANTIGRAVITY_MODEL_ID = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

/** Bounded default model pin from EGDESK_ANTIGRAVITY_MODEL (e.g. gemini-4-neon-high), or null. */
export function antigravityDefaultModelFromEnv(env = process.env) {
  const raw = typeof env?.[ANTIGRAVITY_MODEL_FLAG] === 'string' ? env[ANTIGRAVITY_MODEL_FLAG].trim() : ''
  return raw && ANTIGRAVITY_MODEL_ID.test(raw) ? raw : null
}

export function parseAntigravityVersion(stdout) {
  if (typeof stdout !== 'string' || stdout.length > 4096) return null
  const line = stdout.replace(ANSI_ESCAPE, '').trim().split(/\r?\n/, 1)[0] ?? ''
  return /^(?:agy\s+)?v?(\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,40})?)$/.exec(line)?.[1] ?? null
}

/**
 * Parses `agy models` stdout into public model catalog rows:
 *   [{ id, displayName, isDefault, supportedEfforts: [], defaultEffort: null }]
 * Strips ANSI escapes and spinner carriage-return frames. Returns null when no
 * valid models are present.
 */
export function parseAntigravityModels(stdout) {
  if (typeof stdout !== 'string' || stdout.length > 262_144) return null
  const cleaned = stdout.replace(ANSI_ESCAPE, '')
  const rows = []
  for (const rawLine of cleaned.split('\n')) {
    // Spinner updates use `\r` without `\n`; take the final non-empty frame.
    const segments = rawLine.split('\r').map(part => part.trim()).filter(Boolean)
    const candidate = segments.length ? segments[segments.length - 1] : ''
    if (!candidate || SPINNER_PREFIX.test(candidate)) continue
    const match = MODEL_LINE.exec(candidate)
    if (!match) continue
    const id = match[1].trim()
    const displayName = match[2].trim().slice(0, 80)
    if (!id || !displayName) continue
    rows.push({ id, displayName, isDefault: rows.length === 0, supportedEfforts: [], defaultEffort: null })
  }
  return publicModelRows(rows)
}

function defaultIsExecutable(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false
    accessSync(candidate, constants.X_OK)
    return true
  } catch { return false }
}

/**
 * Resolves the unmodified `agy` executable: EGDESK_AGY_BIN (absolute), else
 * PATH, else ~/.local/bin/agy and Homebrew/usr-local paths. The resolved path
 * stays inside the helper and is never sent to /v1/state.
 */
export function resolveAntigravityExecutable(env = process.env, { platform = process.platform, home = os.homedir(), isExecutable = defaultIsExecutable, realpath = realpathSync } = {}) {
  const name = platform === 'win32' ? 'agy.exe' : 'agy'
  const pick = candidate => { try { return isExecutable(candidate) ? realpath(candidate) : null } catch { return null } }
  const override = typeof env?.EGDESK_AGY_BIN === 'string' ? env.EGDESK_AGY_BIN.trim() : ''
  if (override) return path.isAbsolute(override) ? pick(override) : null
  const searchPath = env?.PATH || env?.Path || env?.path || ''
  const candidates = searchPath.split(platform === 'win32' ? ';' : path.delimiter).filter(Boolean).map(dir => path.join(dir, name))
  if (typeof home === 'string' && home) candidates.push(path.join(home, '.local', 'bin', name))
  if (platform !== 'win32') candidates.push('/opt/homebrew/bin/agy', '/usr/local/bin/agy')
  for (const candidate of candidates) {
    const found = pick(candidate)
    if (found) return found
  }
  return null
}

function hasDotDotSegment(value) {
  return typeof value === 'string' && value.split(/[/\\]/).some(seg => seg === '..')
}

function isSameOrInside(candidate, root) {
  if (!candidate || !root) return false
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function createProbeEmptyDir(env = process.env) {
  const isSafeAbs = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0') && path.isAbsolute(value) && !hasDotDotSegment(value)
  const tmpEnv = typeof env?.TMPDIR === 'string' ? env.TMPDIR.trim() : ''
  const rawInput = tmpEnv ? tmpEnv : os.tmpdir()
  if (!isSafeAbs(rawInput)) return null
  const rawBase = path.resolve(rawInput)
  const safeReal = target => { try { return realpathSync(target) } catch { return null } }
  const realCwd = safeReal(process.cwd())
  const realHome = safeReal(os.homedir())
  try {
    if (tmpEnv) {
      if (hasSymlinkAncestorSync(rawBase)) return null
      let existing = null
      try { existing = lstatSync(rawBase) } catch {}
      if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) return null
    }
    mkdirSync(rawBase, { recursive: true })
    if (tmpEnv) {
      if (hasSymlinkAncestorSync(rawBase)) return null
      const stat = lstatSync(rawBase)
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    }
    const realBase = realpathSync(rawBase)
    if (path.parse(realBase).root === realBase) return null
    if (realHome && realBase === realHome) return null
    if (realCwd && isSameOrInside(realBase, realCwd)) return null
    const fresh = mkdtempSync(path.join(rawBase, 'egdesk-agy-probe-'))
    try { chmodSync(fresh, 0o700) } catch {}
    const freshStat = lstatSync(fresh)
    if (!freshStat.isDirectory() || freshStat.isSymbolicLink()) {
      try { rmSync(fresh, { recursive: true, force: true }) } catch {}
      return null
    }
    const realFresh = realpathSync(fresh)
    if (path.dirname(realFresh) !== realBase || readdirSync(fresh).length !== 0) {
      try { rmSync(fresh, { recursive: true, force: true }) } catch {}
      return null
    }
    return fresh
  } catch {
    return null
  }
}

/**
 * Runs one read-only CLI command without a shell, stdin closed, bounded output.
 * Resolves { status, stdout, stderr, timedOut } and never rejects.
 */
export function runBoundedAgy(file, args, { env = process.env, cwd = null, timeoutMs = ANTIGRAVITY_PROBE_TIMEOUT_MS, maxBytes = 131_072, spawnImpl = spawn } = {}) {
  const childEnv = buildAcpChildEnv(env)
  let ephemeralDir = null
  let effectiveCwd = cwd
  if (effectiveCwd === null || effectiveCwd === undefined) {
    ephemeralDir = createProbeEmptyDir(env)
    if (!ephemeralDir) return Promise.resolve({ status: null, stdout: '', stderr: '', timedOut: false })
    effectiveCwd = ephemeralDir
  }
  return new Promise(resolve => {
    let child = null, timer = null, stdout = '', stderr = '', size = 0, settled = false, timedOut = false
    const cleanupDir = () => {
      if (!ephemeralDir) return
      const dir = ephemeralDir
      ephemeralDir = null
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    }
    const finish = status => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      cleanupDir()
      resolve({ status, stdout: status === null ? '' : stdout, stderr: status === null ? '' : stderr, timedOut })
    }
    const stop = () => { try { child?.kill('SIGKILL') } catch {} }
    try { child = spawnImpl(file, args, { env: childEnv, cwd: effectiveCwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch { finish(null); return }
    timer = setTimeout(() => { timedOut = true; stop(); finish(null) }, timeoutMs)
    timer.unref?.()
    const append = (chunk, target) => {
      if (settled) return
      const text = String(chunk)
      size += Buffer.byteLength(text)
      if (size > maxBytes) { stop(); finish(null); return }
      if (target === 'stdout') stdout += text
      else stderr += text
    }
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', chunk => append(chunk, 'stdout'))
    child.stderr?.on('data', chunk => append(chunk, 'stderr'))
    child.stdout?.on('error', () => { stop(); finish(null) })
    child.stderr?.on('error', () => { stop(); finish(null) })
    child.on('error', () => finish(null))
    child.on('close', code => finish(Number.isInteger(code) ? code : null))
  })
}

/**
 * Static probe: checks `agy --version` and `agy models`. Never touches any
 * credential store or token file.
 */
export async function probeAntigravityEngine({ env = process.env, cwd = null, platform = process.platform, home = os.homedir(), resolve = resolveAntigravityExecutable, run = runBoundedAgy, now = Date.now, timeoutMs = ANTIGRAVITY_PROBE_TIMEOUT_MS } = {}) {
  const safeNow = () => {
    try {
      const t = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isFinite(t)) return t
    } catch {}
    return Date.now()
  }
  let executable = null
  try { executable = resolve(env, { platform, home }) } catch { executable = null }
  if (typeof executable !== 'string' || !executable) {
    return { installed: false, version: null, versionStatus: null, auth: null, models: null, checkedAt: safeNow() }
  }
  const childEnv = buildAcpChildEnv(env)
  let ephemeralDir = null
  let probeCwd = cwd
  if (probeCwd === null || probeCwd === undefined) {
    ephemeralDir = createProbeEmptyDir(env)
    if (!ephemeralDir) {
      return {
        installed: true,
        version: null,
        versionStatus: engineVersionStatus(null, ANTIGRAVITY_VERSION_POLICY),
        auth: { ...UNKNOWN_AUTH },
        models: null,
        checkedAt: safeNow(),
      }
    }
    probeCwd = ephemeralDir
  }
  const launch = { env: childEnv, cwd: probeCwd, timeoutMs }
  let version = null
  let models = null
  let auth = { ...UNKNOWN_AUTH }
  try {
    const readVersion = async () => {
      try {
        const answer = await run(executable, ['--version'], { ...launch, timeoutMs: Math.min(timeoutMs, 5000), maxBytes: 4096 })
        return answer?.status === 0 ? parseAntigravityVersion(answer.stdout) : null
      } catch { return null }
    }
    const readModels = async () => {
      try {
        const answer = await run(executable, ['models'], { ...launch, maxBytes: 131_072 })
        if (answer?.status === 0) {
          const parsed = parseAntigravityModels(answer.stdout)
          return { models: parsed, auth: parsed?.length ? { ...SIGNED_IN } : { ...UNKNOWN_AUTH } }
        }
        if (answer && AUTH_ERROR_PATTERN.test(`${answer.stderr || ''}\n${answer.stdout || ''}`)) {
          return { models: null, auth: { ...SIGNED_OUT } }
        }
      } catch {}
      return { models: null, auth: { ...UNKNOWN_AUTH } }
    }
    if (env?.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on') { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
      const [versionResult, modelsResult] = await Promise.all([readVersion(), readModels()])
      version = versionResult
      models = modelsResult.models
      auth = modelsResult.auth
    } else {
      version = await readVersion()
      const modelsResult = await readModels()
      models = modelsResult.models
      auth = modelsResult.auth
    }
  } finally {
    if (ephemeralDir) {
      try { rmSync(ephemeralDir, { recursive: true, force: true }) } catch {}
    }
  }

  return {
    installed: true,
    version,
    versionStatus: engineVersionStatus(version, ANTIGRAVITY_VERSION_POLICY),
    auth,
    models,
    checkedAt: safeNow(),
  }
}

/**
 * Official interactive login line typed into an EG-Desk Terminal card
 * (`agy acp --login`). Credentials remain inside the official `agy` runtime;
 * EG-Desk never reads, copies, or stores them.
 */
export function antigravityLoginTerminalCommand() {
  const argv = ['agy', 'acp', '--login']
  return {
    method: 'google',
    argv,
    line: argv.join(' '),
    credentialStore: 'antigravity-cli',
    afterward: { method: 'POST', route: '/engines/antigravity/refresh' },
  }
}

const NOT_CHECKED = Object.freeze({ installed: null, version: null, versionStatus: null, auth: null, models: null, checkedAt: null })

/**
 * Coalesced cached status probe for Antigravity (same lifecycle contract as
 * createClaudeEngineStatus).
 */
export function createAntigravityEngineStatus({ probe = () => probeAntigravityEngine(), onChange = () => {}, now = Date.now, minIntervalMs = ANTIGRAVITY_STATUS_MIN_INTERVAL_MS } = {}) {
  const safeNow = () => {
    try {
      const t = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isFinite(t)) return t
    } catch {}
    return Date.now()
  }
  let current = { ...NOT_CHECKED }
  let running = null
  const snapshot = () => ({
    ...current,
    auth: current.auth ? { ...current.auth } : null,
    models: Array.isArray(current.models) ? current.models.map(row => ({ ...row, supportedEfforts: [...row.supportedEfforts] })) : null,
  })
  const publicPart = snap => JSON.stringify({ installed: snap.installed, version: snap.version, versionStatus: snap.versionStatus, auth: snap.auth, models: snap.models })
  return {
    snapshot,
    refresh({ force = false, maxAgeMs = ANTIGRAVITY_STATUS_MAX_AGE_MS } = {}) {
      if (running) return running
      const age = current.checkedAt === null ? Infinity : safeNow() - current.checkedAt
      if (age < (force ? minIntervalMs : maxAgeMs)) return Promise.resolve(snapshot())
      running = (async () => {
        let next
        try { next = await probe() } catch { next = { ...NOT_CHECKED, checkedAt: safeNow() } }
        const merged = { ...NOT_CHECKED, ...next, checkedAt: Number.isFinite(next?.checkedAt) ? next.checkedAt : safeNow() }
        const changed = publicPart(merged) !== publicPart(current)
        current = merged
        if (changed) { try { onChange(snapshot()) } catch {} }
        return snapshot()
      })().finally(() => { running = null })
      return running
    },
  }
}
