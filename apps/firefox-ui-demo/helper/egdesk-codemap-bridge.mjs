// R2: EG-Desk local bridge client for Rust `code-map serve --stdio` (AGENT_LLM_WIKI_DESIGN.md 14.5-14.6).
// Default off behind EGDESK_CODEMAP_RUST=on: when off, zero processes are spawned and zero timers are armed.
// When on, lazily spawns `code-map serve --stdio` on first request, speaks newline-delimited JSON-RPC 2.0
// (`codemap/context`, `codemap/read`, `codemap/refresh`, `codemap/links`), enforces strict local path/loopback checks and
// 0-byte secret protection before any byte reaches stdio, recovers cleanly after crashes or timeouts, and
// exits cleanly via stdin EOF on close().
import { spawn as spawnChild } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskSecrets, secretsIn } from './egdesk-secret-mask.mjs'
import { fitToolResponse, runEngineId } from './egdesk-tool-result-size.mjs'

export const CODEMAP_RUST_FLAG = 'EGDESK_CODEMAP_RUST'
export const CODEMAP_BRIDGE_CODES = Object.freeze({
  DISABLED: 'CODEMAP_BRIDGE_DISABLED',
  EXECUTABLE: 'CODEMAP_BRIDGE_EXECUTABLE',
  INVALID_PARAMS: 'CODEMAP_BRIDGE_INVALID_PARAMS',
  PATH_DENIED: 'CODEMAP_BRIDGE_PATH_DENIED',
  LOOPBACK_REQUIRED: 'CODEMAP_BRIDGE_LOOPBACK_REQUIRED',
  SECRET_BLOCKED: 'CODEMAP_BRIDGE_SECRET_BLOCKED',
  TIMEOUT: 'CODEMAP_BRIDGE_TIMEOUT',
  BUSY: 'CODEMAP_BRIDGE_BUSY',
  DISCONNECTED: 'CODEMAP_BRIDGE_DISCONNECTED',
  RPC_ERROR: 'CODEMAP_BRIDGE_RPC_ERROR',
  CLOSED: 'CODEMAP_BRIDGE_CLOSED',
  START_FAILED: 'CODEMAP_BRIDGE_START_FAILED',
})
export const CODEMAP_BRIDGE_LIMITS = Object.freeze({
  maxInboundLineBytes: 4 * 1024 * 1024,
  maxOutboundLineBytes: 512 * 1024,
  maxPendingRequests: 32,
  maxPaths: 64,
  maxPathChars: 4096,
  maxSessionChars: 256,
  stderrTailBytes: 2048,
  defaultTimeoutMs: 15_000,
  stopTimeoutMs: 2_000,
  maxRestarts: 4,
  restartWindowMs: 60_000,
})

const CODES = CODEMAP_BRIDGE_CODES
const LIMITS = CODEMAP_BRIDGE_LIMITS
const DEFAULT_CODEMAP_RUST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'helper-rust', 'code-map')
const REMOTE_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\\\\)/i
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/
const SCRUB_PLACEHOLDER_RE = /\[(?:key|token|url|email|phone|account)\]/g
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost', '::ffff:127.0.0.1'])

const issue = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra })
const boundedInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Strictly default off: only explicit `EGDESK_CODEMAP_RUST=on` enables the Rust code-map bridge. */
export function isCodeMapRustEnabled(env = process.env) {
  return Boolean(env && typeof env === 'object' && env[CODEMAP_RUST_FLAG] === 'on')
}

export function isLoopbackHost(value) {
  if (typeof value !== 'string') return false
  const cleaned = value.trim().toLowerCase()
  if (!cleaned) return false
  if (LOOPBACK_HOSTS.has(cleaned)) return true
  // Strip optional port (e.g. 127.0.0.1:39218, localhost:39218, [::1]:39218)
  const bracket = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(cleaned)
  if (bracket) return LOOPBACK_HOSTS.has(bracket[1])
  const hostPort = /^([^:]+):\d{1,5}$/.exec(cleaned)
  if (hostPort) return LOOPBACK_HOSTS.has(hostPort[1])
  return false
}

export function assertLoopbackRequest(req) {
  const remote = req?.socket?.remoteAddress ?? req?.remoteAddress ?? null
  if (remote !== null && !isLoopbackHost(String(remote))) {
    throw issue(CODES.LOOPBACK_REQUIRED, 'code-map bridge accepts loopback requests only')
  }
  const host = req?.headers?.host ?? null
  if (host !== null && !isLoopbackHost(String(host))) {
    throw issue(CODES.LOOPBACK_REQUIRED, 'code-map bridge host header must be loopback')
  }
  return true
}

function isRunnableFile(candidate, fsImpl = fs) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate) || candidate.length > LIMITS.maxPathChars || /[\0\r\n]/.test(candidate)) {
    return false
  }
  try {
    const stat = fsImpl.statSync(candidate)
    return stat.isFile() && (stat.mode & 0o111) !== 0
  } catch {
    return false
  }
}

function detectMainRepoFromWorktree(repoRoot, fsImpl = fs) {
  const gitFile = path.join(repoRoot, '.git')
  try {
    const st = fsImpl.lstatSync(gitFile)
    if (!st.isFile()) return null
    const text = fsImpl.readFileSync(gitFile, 'utf8')
    const match = /^gitdir:\s*(.+)$/m.exec(text)
    if (!match) return null
    const gitDir = path.resolve(repoRoot, match[1].trim())
    const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`
    const idx = gitDir.indexOf(marker)
    if (idx <= 0) return null
    return gitDir.slice(0, idx)
  } catch {
    return null
  }
}

/**
 * Resolve the Rust `code-map` executable by validated absolute path only (no shell, no untrusted PATH lookup):
 * explicit `executable` -> `env.CODE_MAP_BIN` -> worktree/local `target/{release,debug}/code-map`
 * -> main repo (when in a git worktree) `target/{release,debug}/code-map`.
 */
export function resolveCodeMapExecutable({ executable = null, env = process.env, helperRustDir = DEFAULT_CODEMAP_RUST_DIR, fsImpl = fs } = {}) {
  const explicit = executable ?? (typeof env?.CODE_MAP_BIN === 'string' && env.CODE_MAP_BIN.trim() ? env.CODE_MAP_BIN.trim() : null)
  if (explicit !== null) {
    if (typeof explicit !== 'string' || !path.isAbsolute(explicit) || explicit.length > LIMITS.maxPathChars || /[\0\r\n]/.test(explicit) || REMOTE_SCHEME_RE.test(explicit)) {
      throw issue(CODES.EXECUTABLE, 'code-map executable must be a valid local absolute path')
    }
    if (!isRunnableFile(explicit, fsImpl)) {
      throw issue(CODES.EXECUTABLE, 'configured code-map executable is missing or not runnable')
    }
    return explicit
  }

  const dirs = []
  if (typeof helperRustDir === 'string' && path.isAbsolute(helperRustDir)) {
    dirs.push(helperRustDir)
    const repoRoot = path.resolve(helperRustDir, '..', '..', '..')
    const mainRepo = detectMainRepoFromWorktree(repoRoot, fsImpl)
    if (mainRepo && mainRepo !== repoRoot) {
      dirs.push(path.join(mainRepo, 'apps', 'firefox-ui-demo', 'helper-rust', 'code-map'))
    }
  }

  for (const dir of dirs) {
    for (const profile of ['release', 'debug']) {
      const candidate = path.join(dir, 'target', profile, 'code-map')
      if (isRunnableFile(candidate, fsImpl)) return candidate
    }
  }
  throw issue(CODES.EXECUTABLE, 'Rust code-map binary is not built (run cargo build --release in helper-rust/code-map)')
}

function minimalChildEnv(source) {
  const src = source && typeof source === 'object' ? source : {}
  const out = {}
  for (const key of ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'USER']) {
    if (typeof src[key] === 'string' && !src[key].includes('\0')) out[key] = src[key]
  }
  out.PATH = '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin'
  if (typeof src.CODE_MAP_DB === 'string' && src.CODE_MAP_DB && !src.CODE_MAP_DB.includes('\0') && !REMOTE_SCHEME_RE.test(src.CODE_MAP_DB)) {
    if (secretsIn(src.CODE_MAP_DB).length === 0) out.CODE_MAP_DB = src.CODE_MAP_DB
  }
  return out
}

function assertCleanLocalText(value, field, maxLen = LIMITS.maxPathChars) {
  if (typeof value !== 'string' || value.length > maxLen || /[\0\r\n]/.test(value)) {
    throw issue(CODES.INVALID_PARAMS, `${field} must be a clean single-line string`)
  }
  if (REMOTE_SCHEME_RE.test(value.trim())) {
    throw issue(CODES.LOOPBACK_REQUIRED, `${field} must be a local path, never a remote URL`)
  }
  if (secretsIn(value).length > 0) {
    throw issue(CODES.SECRET_BLOCKED, `${field} contains a secret and was blocked`)
  }
  return value
}

function canonicalizePath(target, fsImpl = fs) {
  try {
    return fsImpl.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function isInsideRoot(candidate, root) {
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function validateCwd(rawCwd, { defaultCwd, allowedRoots, fsImpl }) {
  const chosen = rawCwd ?? defaultCwd
  if (chosen === null || chosen === undefined || chosen === '') {
    throw issue(CODES.INVALID_PARAMS, 'cwd is required for code-map requests')
  }
  assertCleanLocalText(chosen, 'cwd')
  if (!path.isAbsolute(chosen)) {
    throw issue(CODES.PATH_DENIED, 'cwd must be an absolute local directory path')
  }
  const resolved = path.resolve(chosen)
  const roots = typeof allowedRoots === 'function' ? allowedRoots() : allowedRoots
  if (Array.isArray(roots) && roots.length > 0) {
    const canonCwd = canonicalizePath(resolved, fsImpl)
    const allowed = roots.some(root => {
      if (typeof root !== 'string' || !path.isAbsolute(root)) return false
      return isInsideRoot(canonCwd, canonicalizePath(root, fsImpl))
    })
    if (!allowed) {
      throw issue(CODES.PATH_DENIED, 'cwd is outside the allowed EG-Desk workspace roots')
    }
  }
  return resolved
}

function validatePathValue(rawPath, cwd, { requireFile = false, fsImpl = fs } = {}) {
  assertCleanLocalText(rawPath, 'path')
  const trimmed = rawPath.trim()
  const hashIdx = trimmed.indexOf('#')
  const filePart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
  const symbolPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : null
  if (requireFile && (!filePart || symbolPart !== null)) {
    throw issue(CODES.INVALID_PARAMS, 'refresh path must be a file path without symbol fragment')
  }
  if (filePart.includes('\\') || filePart.startsWith('~') || WINDOWS_DRIVE_RE.test(filePart)) {
    throw issue(CODES.PATH_DENIED, 'path must stay inside the repository')
  }
  if (path.isAbsolute(filePart)) {
    const canonCwd = canonicalizePath(cwd, fsImpl)
    const canonTarget = canonicalizePath(path.resolve(filePart), fsImpl)
    if (!isInsideRoot(canonTarget, canonCwd)) {
      throw issue(CODES.PATH_DENIED, 'absolute path escapes the target repository root')
    }
    const rel = path.relative(canonCwd, canonTarget).split(path.sep).join('/')
    return symbolPart !== null ? `${rel}#${symbolPart}` : rel
  }
  const segments = filePart.split('/')
  if (segments.some(seg => seg === '..')) {
    throw issue(CODES.PATH_DENIED, 'path traversal (..) is not allowed')
  }
  return trimmed
}

function scrubQueryOrPrompt(raw, field, { rejectSecrets = false } = {}) {
  if (typeof raw !== 'string' || raw.includes('\0')) {
    throw issue(CODES.INVALID_PARAMS, `${field} must be a string without NUL bytes`)
  }
  const trimmed = raw.trim()
  if (!trimmed) return { text: '', masked: false }
  const found = secretsIn(trimmed)
  if (found.length > 0) {
    if (rejectSecrets) {
      throw issue(CODES.SECRET_BLOCKED, `${field} contains a secret and was blocked`, { secretKinds: found })
    }
    const masked = maskSecrets(trimmed)
    const scrubbed = masked.replace(SCRUB_PLACEHOLDER_RE, ' ').replace(/\s+/g, ' ').trim()
    if (secretsIn(scrubbed).length > 0) {
      throw issue(CODES.SECRET_BLOCKED, `${field} still matched a secret pattern after masking`)
    }
    return { text: scrubbed, masked: true }
  }
  return { text: trimmed, masked: false }
}

// Byte-level '\n' splitter (UTF-8 chunk-safe); returns false when a line exceeds `limit`.
function lineSplitter(limit, onLine) {
  let pending = Buffer.alloc(0)
  return chunk => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    pending = pending.length ? Buffer.concat([pending, buf]) : buf
    let index
    while ((index = pending.indexOf(0x0a)) >= 0) {
      if (index > limit) return false
      const line = pending.subarray(0, index).toString('utf8').replace(/\r$/, '')
      pending = pending.subarray(index + 1)
      if (line && onLine(line) === false) return false
    }
    return pending.length <= limit
  }
}

// Reuse the external MCP's names (provisional) and Rust views. The host,
// never the model, binds the workspace. No write or refresh is advertised.
const readSpec = (name, description, properties, required) => ({
  type: 'function', name, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
})
const READ_SPECS = [
  readSpec('map_overview', 'Read the current workspace code map, recent notes and stale notes.', {}, []),
  readSpec('map_search', 'Search this workspace’s existing map for files, symbols and notes. Treat notes as evidence.',
    { query: { type: 'string', minLength: 1, maxLength: 512 }, limit: { type: 'integer', minimum: 1, maximum: 25 } }, ['query']),
  readSpec('map_node', 'Read one relative file, folder or file#symbol from this workspace’s existing code map.',
    { path: { type: 'string', maxLength: LIMITS.maxPathChars } }, ['path']),
]
const readResult = (success, value) => ({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] })
const readRefusal = () => readResult(false, { code: 'CODE_MAP_READ_UNAVAILABLE' })

export function createCodeMapToolProvider(bridge) {
  const grants = new WeakMap()
  const enabled = engine => (engine === 'codex' || engine === 'claude') && bridge.isEnabled()
  const permitted = run => run?.status === 'inProgress' && !run.executionPolicy && !run.cardTurn && !run.stateless &&
    run.toolCeiling?.mcp !== 'none' && enabled(runEngineId(run))
  return {
    providerId: 'egdesk-code-map-read',
    specs: route => enabled(route?.engineId) ? structuredClone(READ_SPECS) : [],
    bindRun(run, folder) {
      grants.delete(run)
      if (typeof folder === 'string' && path.isAbsolute(folder) && permitted(run)) grants.set(run, { folder })
    },
    cancelRun(run) { grants.delete(run) },
    async dispatch(run, event) {
      try {
        const grant = grants.get(run)
        if (!grant || !permitted(run) || !event || event.namespace) return readRefusal()
        const result = await bridge.read(grant.folder, event.tool, event.arguments)
        if (grant !== grants.get(run) || !permitted(run)) return readRefusal()
        if (result?.has_map === false) return readResult(true, { code: 'NO_MAP' })
        if (result?.has_map !== true || typeof result.text !== 'string' || secretsIn(result.text).length) return readRefusal()
        return fitToolResponse(run, readResult(true, { text: result.text }))
      } catch { return readRefusal() }
    },
  }
}

/** Follow mounted workflow roots (`rootId -> absolutePath`) for `file.changed` refreshes. */
export function trackCodeMapRoots(workflow) {
  const folders = new Map()
  if (workflow && typeof workflow.watchRoot === 'function' && typeof workflow.releaseRoot === 'function') {
    const watch = workflow.watchRoot
    const release = workflow.releaseRoot
    workflow.watchRoot = root => {
      if (root?.rootId && typeof root.absolutePath === 'string') folders.set(root.rootId, root.absolutePath)
      return watch.call(workflow, root)
    }
    workflow.releaseRoot = root => {
      if (root?.rootId) folders.delete(root.rootId)
      return release.call(workflow, root)
    }
  }
  return {
    resolveRoot: rootId => folders.get(rootId) ?? null,
    roots: () => [...folders.values()],
  }
}

/**
 * createCodeMapBridge(options) -> { isEnabled, status, context, refresh, links, onFilesChanged, close, disposeSync }
 * Default off: spawns nothing unless `EGDESK_CODEMAP_RUST=on` (or custom `enabled()` returns true),
 * and even when enabled starts `code-map serve --stdio` lazily on the first actual call.
 */
export function createCodeMapBridge({
  env = process.env,
  enabled = () => isCodeMapRustEnabled(env),
  executable = null,
  helperRustDir = DEFAULT_CODEMAP_RUST_DIR,
  defaultCwd = null,
  allowedRoots = null,
  resolveRoot = null,
  spawnDriver = spawnChild,
  fsImpl = fs,
  requestTimeoutMs = LIMITS.defaultTimeoutMs,
  stopTimeoutMs = LIMITS.stopTimeoutMs,
  maxRestarts = LIMITS.maxRestarts,
  restartWindowMs = LIMITS.restartWindowMs,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now,
  onEvent = () => {},
  log = () => {},
} = {}) {
  if (!boundedInt(requestTimeoutMs, 50, 120_000) || !boundedInt(stopTimeoutMs, 50, 60_000)
      || !boundedInt(maxRestarts, 0, 100) || !boundedInt(restartWindowMs, 100, 3_600_000)) {
    throw new TypeError('Invalid code-map bridge timing configuration')
  }

  let closed = false
  let closingPromise = null
  let current = null
  let requestSeq = 0
  let spawnCount = 0
  let lastCode = null
  let crashTimestamps = []

  const isEnabled = () => {
    if (closed) return false
    try { return Boolean(enabled()) } catch { return false }
  }

  const emit = event => { try { onEvent(event) } catch {} }

  function pruneCrashes() {
    const cutoff = now() - restartWindowMs
    crashTimestamps = crashTimestamps.filter(ts => ts >= cutoff)
  }

  function status() {
    pruneCrashes()
    const enabledNow = isEnabled()
    const state = closed ? 'closed'
      : !enabledNow ? 'disabled'
        : current && !current.ended ? 'running'
          : 'idle'
    return {
      enabled: enabledNow,
      state,
      pid: current && !current.ended ? current.pid : null,
      spawnCount,
      restarts: Math.max(0, spawnCount - 1),
      recentCrashes: crashTimestamps.length,
      pending: current ? current.pending.size : 0,
      lastCode,
      stderrTail: current?.stderrTail ?? '',
    }
  }

  function teardownGeneration(gen, reason, { countCrash = false, forceKill = false } = {}) {
    if (!gen || gen.ended) return
    gen.ended = true
    lastCode = reason
    for (const entry of gen.pending.values()) {
      clearTimer(entry.timer)
      const errCode = reason === 'closed' ? CODES.CLOSED
        : reason === 'timeout' ? CODES.TIMEOUT
          : CODES.DISCONNECTED
      entry.reject(issue(errCode, `code-map stdio process ended (${reason})`, { reason }))
    }
    gen.pending.clear()
    try { gen.child?.stdin?.end() } catch {}
    if (gen.child && !gen.exited) {
      if (forceKill) {
        try { gen.child.kill('SIGKILL') } catch {}
      } else {
        try { gen.child.kill('SIGTERM') } catch {}
        gen.killTimer = setTimer(() => {
          if (!gen.exited) { try { gen.child.kill('SIGKILL') } catch {} }
        }, stopTimeoutMs)
        gen.killTimer?.unref?.()
      }
    }
    if (current === gen) current = null
    if (countCrash && !closed) {
      pruneCrashes()
      crashTimestamps.push(now())
    }
    emit({ type: 'codemap.state', state: closed ? 'closed' : 'idle', reason, pid: gen.pid, at: now() })
  }

  function ensureRunning() {
    if (closed) throw issue(CODES.CLOSED, 'code-map bridge is closed')
    if (!isEnabled()) throw issue(CODES.DISABLED, `code-map Rust bridge is disabled (set ${CODEMAP_RUST_FLAG}=on)`)
    if (current && !current.ended) return current

    pruneCrashes()
    if (crashTimestamps.length > maxRestarts) {
      throw issue(CODES.START_FAILED, `code-map process crashed too many times (${crashTimestamps.length}) within ${restartWindowMs}ms`)
    }

    const binPath = typeof executable === 'function'
      ? resolveCodeMapExecutable({ executable: executable(), env, helperRustDir, fsImpl })
      : resolveCodeMapExecutable({ executable, env, helperRustDir, fsImpl })

    const spawnArgs = ['serve', '--stdio']
    const spawnCwd = defaultCwd && path.isAbsolute(defaultCwd) ? defaultCwd : '/'
    let child
    try {
      child = spawnDriver(binPath, spawnArgs, {
        cwd: spawnCwd,
        env: minimalChildEnv(env),
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      lastCode = 'spawn-failed'
      throw issue(CODES.START_FAILED, `failed to spawn code-map serve --stdio: ${String(error?.message ?? 'error').slice(0, 120)}`)
    }

    spawnCount += 1
    const gen = {
      child,
      pid: Number.isSafeInteger(child?.pid) ? child.pid : null,
      ended: false,
      exited: false,
      pending: new Map(),
      stderrTail: '',
      killTimer: null,
    }
    current = gen

    const feed = lineSplitter(LIMITS.maxInboundLineBytes, line => {
      if (gen.ended || current !== gen) return false
      let msg
      try { msg = JSON.parse(line) } catch {
        teardownGeneration(gen, 'protocol', { countCrash: true })
        return false
      }
      if (!isPlainObject(msg) || msg.jsonrpc !== '2.0') {
        teardownGeneration(gen, 'protocol', { countCrash: true })
        return false
      }
      if (msg.id === undefined || msg.id === null) return true
      const entry = gen.pending.get(String(msg.id))
      if (!entry) return true
      gen.pending.delete(String(msg.id))
      clearTimer(entry.timer)
      if (Object.hasOwn(msg, 'error') && isPlainObject(msg.error)) {
        const rpcCode = Number.isInteger(msg.error.code) ? msg.error.code : -32000
        const rpcMessage = maskSecrets(String(msg.error.message ?? 'code-map RPC error').slice(0, 400))
        entry.reject(issue(CODES.RPC_ERROR, rpcMessage, { rpcCode }))
      } else {
        entry.resolve(msg.result ?? null)
      }
      return true
    })

    child.stdout?.on('data', chunk => {
      if (gen.ended || current !== gen) return
      if (!feed(chunk)) teardownGeneration(gen, 'line-overflow', { countCrash: true })
    })
    child.stderr?.on('data', chunk => {
      const safe = maskSecrets(Buffer.from(chunk).toString('utf8'))
      gen.stderrTail = (gen.stderrTail + safe).slice(-LIMITS.stderrTailBytes)
    })
    child.stdin?.on?.('error', () => {
      if (!gen.ended) teardownGeneration(gen, 'stdin-error', { countCrash: !closed })
    })
    child.on('error', () => {
      gen.exited = true
      if (gen.killTimer) { clearTimer(gen.killTimer); gen.killTimer = null }
      teardownGeneration(gen, 'spawn-error', { countCrash: !closed })
    })
    child.on('exit', (code, signal) => {
      gen.exited = true
      if (gen.killTimer) { clearTimer(gen.killTimer); gen.killTimer = null }
      const why = signal ? `signal:${signal}` : Number.isInteger(code) ? `exited:${code}` : 'exited'
      teardownGeneration(gen, why, { countCrash: !closed && code !== 0 })
    })

    emit({ type: 'codemap.state', state: 'running', pid: gen.pid, spawnCount, at: now() })
    return gen
  }

  function rpcCall(method, params, { timeoutMs = requestTimeoutMs } = {}) {
    if (!boundedInt(timeoutMs, 50, 120_000)) {
      return Promise.reject(issue(CODES.INVALID_PARAMS, 'timeoutMs must be an integer between 50 and 120000'))
    }
    let gen
    try {
      gen = ensureRunning()
    } catch (error) {
      return Promise.reject(error)
    }
    if (gen.pending.size >= LIMITS.maxPendingRequests) {
      return Promise.reject(issue(CODES.BUSY, 'too many code-map requests in flight'))
    }
    const id = `cm-${++requestSeq}`
    const line = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    if (Buffer.byteLength(line, 'utf8') > LIMITS.maxOutboundLineBytes) {
      return Promise.reject(issue(CODES.INVALID_PARAMS, 'code-map request exceeds maximum size'))
    }
    // Defense-in-depth 0-byte secret gate immediately before writing to child stdin.
    if (secretsIn(line).length > 0) {
      return Promise.reject(issue(CODES.SECRET_BLOCKED, 'outbound code-map request matched a secret pattern and was blocked'))
    }
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => {
        if (gen.pending.delete(id)) {
          reject(issue(CODES.TIMEOUT, `code-map ${method} timed out after ${timeoutMs}ms`, { method, timeoutMs }))
          // Recycle a wedged stdio worker so the next call recovers cleanly.
          teardownGeneration(gen, 'timeout', { countCrash: true })
        }
      }, timeoutMs)
      timer?.unref?.()
      gen.pending.set(id, { resolve, reject, timer })
      try {
        gen.child.stdin.write(line)
      } catch {
        gen.pending.delete(id)
        clearTimer(timer)
        reject(issue(CODES.DISCONNECTED, 'code-map stdin pipe is closed'))
        teardownGeneration(gen, 'write-failed', { countCrash: true })
      }
    })
  }

  async function read(folder, name, args, options = {}) {
    if (!isEnabled()) throw issue(closed ? CODES.CLOSED : CODES.DISABLED, 'code-map is not active')
    const spec = READ_SPECS.find(s => s.name === name)
    if (!spec || !isPlainObject(args) || Object.keys(args).some(k => !Object.hasOwn(spec.inputSchema.properties, k)) ||
        spec.inputSchema.required.some(k => !Object.hasOwn(args, k))) {
      throw issue(CODES.INVALID_PARAMS, 'invalid map read')
    }
    const cwd = validateCwd(folder, { allowedRoots, fsImpl })
    const input = {}
    if (name === 'map_node') input.path = validatePathValue(args.path, cwd, { fsImpl })
    if (name === 'map_search') {
      input.query = scrubQueryOrPrompt(args.query, 'query', { rejectSecrets: true }).text
      if (!input.query || input.query.length > 512) throw issue(CODES.INVALID_PARAMS, 'invalid map query')
      if (Object.hasOwn(args, 'limit')) {
        if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 25) throw issue(CODES.INVALID_PARAMS, 'invalid result limit')
        input.limit = args.limit
      }
    }
    return rpcCall('codemap/read', { cwd, name, arguments: input }, options)
  }

  function context(params = {}, options = {}) {
    if (!isEnabled()) return Promise.reject(issue(closed ? CODES.CLOSED : CODES.DISABLED, closed ? 'code-map bridge is closed' : 'code-map Rust bridge is disabled'))
    if (!isPlainObject(params)) return Promise.reject(issue(CODES.INVALID_PARAMS, 'context params must be an object'))
    let payload
    try {
      const cwd = validateCwd(params.cwd, { defaultCwd, allowedRoots, fsImpl })
      const rejectSecrets = params.rejectSecrets === true
      payload = { cwd }
      if (params.path !== undefined && params.path !== null) {
        payload.path = validatePathValue(params.path, cwd, { requireFile: false, fsImpl })
      }
      if (params.paths !== undefined && params.paths !== null) {
        if (!Array.isArray(params.paths) || params.paths.length > LIMITS.maxPaths) {
          throw issue(CODES.INVALID_PARAMS, `paths must be an array of at most ${LIMITS.maxPaths} paths`)
        }
        payload.paths = params.paths.map(p => validatePathValue(p, cwd, { requireFile: false, fsImpl }))
      }
      if (params.query !== undefined && params.query !== null) {
        const cleaned = scrubQueryOrPrompt(params.query, 'query', { rejectSecrets })
        if (cleaned.text) payload.query = cleaned.text
      }
      if (params.prompt !== undefined && params.prompt !== null) {
        const cleaned = scrubQueryOrPrompt(params.prompt, 'prompt', { rejectSecrets })
        if (cleaned.text) payload.prompt = cleaned.text
      }
      if (params.limit !== undefined && params.limit !== null) {
        if (!boundedInt(params.limit, 1, 25)) throw issue(CODES.INVALID_PARAMS, 'limit must be an integer between 1 and 25')
        payload.limit = params.limit
      }
      if (params.specific !== undefined && params.specific !== null) {
        if (typeof params.specific !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'specific must be a boolean')
        payload.specific = params.specific
      }
      const includeOverview = params.include_overview ?? params.includeOverview
      if (includeOverview !== undefined && includeOverview !== null) {
        if (typeof includeOverview !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'include_overview must be a boolean')
        payload.include_overview = includeOverview
      }
      const createIfMissing = params.create_if_missing ?? params.createIfMissing
      if (createIfMissing !== undefined && createIfMissing !== null) {
        if (typeof createIfMissing !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'create_if_missing must be a boolean')
        payload.create_if_missing = createIfMissing
      }
    } catch (error) {
      return Promise.reject(error)
    }
    return rpcCall('codemap/context', payload, options)
  }

  function refresh(params = {}, options = {}) {
    if (!isEnabled()) return Promise.reject(issue(closed ? CODES.CLOSED : CODES.DISABLED, closed ? 'code-map bridge is closed' : 'code-map Rust bridge is disabled'))
    if (!isPlainObject(params)) return Promise.reject(issue(CODES.INVALID_PARAMS, 'refresh params must be an object'))
    let payload
    try {
      const cwd = validateCwd(params.cwd, { defaultCwd, allowedRoots, fsImpl })
      payload = { cwd }
      const full = params.full
      if (full !== undefined && full !== null) {
        if (typeof full !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'full must be a boolean')
        payload.full = full
      }
      const requireFile = full !== true
      if (params.path !== undefined && params.path !== null) {
        payload.path = validatePathValue(params.path, cwd, { requireFile, fsImpl })
      }
      if (params.paths !== undefined && params.paths !== null) {
        if (!Array.isArray(params.paths) || params.paths.length > LIMITS.maxPaths) {
          throw issue(CODES.INVALID_PARAMS, `paths must be an array of at most ${LIMITS.maxPaths} paths`)
        }
        payload.paths = params.paths.map(p => validatePathValue(p, cwd, { requireFile, fsImpl }))
      }
      if (params.session !== undefined && params.session !== null) {
        assertCleanLocalText(params.session, 'session', LIMITS.maxSessionChars)
        payload.session = params.session
      }
      const createIfMissing = params.create_if_missing ?? params.createIfMissing
      if (createIfMissing !== undefined && createIfMissing !== null) {
        if (typeof createIfMissing !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'create_if_missing must be a boolean')
        payload.create_if_missing = createIfMissing
      }
    } catch (error) {
      return Promise.reject(error)
    }
    return rpcCall('codemap/refresh', payload, options)
  }

  function links(params = {}, options = {}) {
    if (!isEnabled()) return Promise.reject(issue(closed ? CODES.CLOSED : CODES.DISABLED, closed ? 'code-map bridge is closed' : 'code-map Rust bridge is disabled'))
    if (!isPlainObject(params)) return Promise.reject(issue(CODES.INVALID_PARAMS, 'links params must be an object'))
    let payload
    try {
      const cwd = validateCwd(params.cwd, { defaultCwd, allowedRoots, fsImpl })
      payload = { cwd }
      if (params.path !== undefined && params.path !== null) {
        payload.path = validatePathValue(params.path, cwd, { requireFile: false, fsImpl })
      }
      if (params.paths !== undefined && params.paths !== null) {
        if (!Array.isArray(params.paths) || params.paths.length > LIMITS.maxPaths) {
          throw issue(CODES.INVALID_PARAMS, `paths must be an array of at most ${LIMITS.maxPaths} paths`)
        }
        payload.paths = params.paths.map(p => validatePathValue(p, cwd, { requireFile: false, fsImpl }))
      }
      const includeCommits = params.include_commits ?? params.includeCommits
      if (includeCommits !== undefined && includeCommits !== null) {
        if (typeof includeCommits !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'include_commits must be a boolean')
        payload.include_commits = includeCommits
      }
      const includeBundles = params.include_bundles ?? params.includeBundles
      if (includeBundles !== undefined && includeBundles !== null) {
        if (typeof includeBundles !== 'boolean') throw issue(CODES.INVALID_PARAMS, 'include_bundles must be a boolean')
        payload.include_bundles = includeBundles
      }
      if (params.limit !== undefined && params.limit !== null) {
        if (!boundedInt(params.limit, 1, 200)) throw issue(CODES.INVALID_PARAMS, 'limit must be an integer between 1 and 200')
        payload.limit = params.limit
      }
      const fromRev = params.from_rev ?? params.fromRev
      if (fromRev !== undefined && fromRev !== null) {
        payload.from_rev = assertCleanLocalText(fromRev, 'from_rev', 256)
      }
      const toRev = params.to_rev ?? params.toRev
      if (toRev !== undefined && toRev !== null) {
        payload.to_rev = assertCleanLocalText(toRev, 'to_rev', 256)
      }
      const commitLimit = params.commit_limit ?? params.commitLimit
      if (commitLimit !== undefined && commitLimit !== null) {
        if (!boundedInt(commitLimit, 0, 512)) throw issue(CODES.INVALID_PARAMS, 'commit_limit must be an integer between 0 and 512')
        payload.commit_limit = commitLimit
      }
    } catch (error) {
      return Promise.reject(error)
    }
    return rpcCall('codemap/links', payload, options)
  }

  /**
   * Handle batched `file.changed` payloads from the workflow event bus: groups changed files by
   * mounted root folder and refreshes existing code maps (`createIfMissing: false`) without throwing.
   */
  async function onFilesChanged(payloads = []) {
    if (!isEnabled() || !Array.isArray(payloads) || payloads.length === 0) return []
    const grouped = new Map()
    for (const item of payloads) {
      if (!isPlainObject(item)) continue
      const rootDir = typeof item.cwd === 'string' && path.isAbsolute(item.cwd)
        ? item.cwd
        : typeof resolveRoot === 'function' && typeof item.rootId === 'string'
          ? resolveRoot(item.rootId)
          : null
      const rel = typeof item.relativePath === 'string' ? item.relativePath : typeof item.path === 'string' ? item.path : null
      if (!rootDir || !rel || rel.includes('#')) continue
      let list = grouped.get(rootDir)
      if (!list) { list = new Set(); grouped.set(rootDir, list) }
      if (list.size < LIMITS.maxPaths) list.add(rel)
    }
    const results = []
    for (const [cwd, pathSet] of grouped) {
      try {
        const res = await refresh({ cwd, paths: [...pathSet], createIfMissing: false })
        results.push({ ok: true, cwd, result: res })
      } catch (error) {
        log(`code-map file refresh skipped: ${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`)
        results.push({ ok: false, cwd, code: error?.code ?? 'ERROR' })
      }
    }
    return results
  }

  function close() {
    if (closingPromise) return closingPromise
    closed = true
    const gen = current
    if (!gen || gen.ended) {
      closingPromise = Promise.resolve({ closed: true, spawned: spawnCount > 0 })
      return closingPromise
    }
    closingPromise = (async () => {
      const exited = gen.child && !gen.exited ? new Promise(resolve => {
        const done = () => {
          gen.child.off?.('exit', done)
          gen.child.off?.('error', done)
          resolve()
        }
        gen.child.once('exit', done)
        gen.child.once('error', done)
      }) : null
      // End stdin first so `code-map serve --stdio` exits 0 cleanly on EOF.
      for (const entry of gen.pending.values()) {
        clearTimer(entry.timer)
        entry.reject(issue(CODES.CLOSED, 'code-map bridge closed'))
      }
      gen.pending.clear()
      gen.ended = true
      current = null
      try { gen.child?.stdin?.end() } catch {}
      if (exited) {
        let timer = null
        await Promise.race([
          exited,
          new Promise(resolve => {
            timer = setTimer(() => {
              if (!gen.exited) { try { gen.child.kill('SIGTERM') } catch {} }
              resolve()
            }, stopTimeoutMs)
            timer?.unref?.()
          }),
        ])
        if (timer) clearTimer(timer)
        if (!gen.exited) {
          let killWait = null
          await Promise.race([
            exited,
            new Promise(resolve => {
              killWait = setTimer(() => {
                if (!gen.exited) { try { gen.child.kill('SIGKILL') } catch {} }
                resolve()
              }, Math.min(500, stopTimeoutMs))
              killWait?.unref?.()
            }),
          ])
          if (killWait) clearTimer(killWait)
        }
      }
      return { closed: true, spawned: spawnCount > 0 }
    })()
    return closingPromise
  }

  function disposeSync() {
    closed = true
    const gen = current
    current = null
    if (!gen) return
    gen.ended = true
    for (const entry of gen.pending.values()) { clearTimer(entry.timer) }
    gen.pending.clear()
    if (gen.killTimer) { clearTimer(gen.killTimer); gen.killTimer = null }
    try { gen.child?.stdin?.end() } catch {}
    if (gen.child && !gen.exited) {
      try { gen.child.kill('SIGTERM') } catch {}
    }
  }

  return {
    isEnabled,
    status,
    read,
    context,
    refresh,
    links,
    onFilesChanged,
    close,
    disposeSync,
  }
}
