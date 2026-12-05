// Google Antigravity behind the EngineAdapter contract (engine-adapter.mjs),
// gated by default-off flag EGDESK_ENGINE_ANTIGRAVITY.
//
// Terms boundary (Antigravity Additional Terms §6, https://antigravity.google/terms):
//   - Wraps the unmodified official `agy` CLI (>= 1.5.24) over its official
//     ACP stdio interface (`agy acp`).
//   - The agent loop runs inside `agy`; EG-Desk handles UI and session mapping.
//   - Never reads OAuth tokens or credential stores.
//   - Never used for EG-Desk internal structured-output features (DREAM world
//     building, Decision model, MemBrain text writes, draft revision).
//   - Does not pass EG-Desk dynamic tools in this phase (planned via MCP server).
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chatError } from './codex-chat-values.mjs'
import { engineError } from './engine-adapter.mjs'
import { publicModelRows } from './codex-model-catalog.mjs'
import { describeAntigravityEngine } from './engine-registry.mjs'
import {
  ANTIGRAVITY_ENGINE_ID,
  ANTIGRAVITY_ENGINE_PROFILE_ID,
  ANTIGRAVITY_MIN_VERSION,
  isAntigravityResumeEnabled,
  resolveAntigravityExecutable,
} from './antigravity-engine-auth.mjs'
import { buildAntigravityResumeSummary } from './antigravity-engine-resume.mjs'
import { createAcpClient } from './antigravity-acp-client.mjs'
import {
  ANTIGRAVITY_USER_MESSAGES,
  classifyAntigravityError,
  createAntigravityPermissionBroker,
  createAntigravityTranslator,
} from './antigravity-acp-translate.mjs'

export { ANTIGRAVITY_ENGINE_ID, ANTIGRAVITY_ENGINE_PROFILE_ID, ANTIGRAVITY_USER_MESSAGES }

// Capabilities exposed to CodexChatRuntime and the UI:
//   - No dynamicTools (MCP server is the next phase)
//   - No threadFork / ephemeralThreads / boundedQa / nativeHistory
export const ANTIGRAVITY_CAPABILITIES = Object.freeze([
  'stream', 'resume', 'interrupt', 'approvals.command', 'approvals.fileChange',
  'modelSelect.perTurn',
])

export const ANTIGRAVITY_ADAPTER_DEFAULTS = Object.freeze({
  residentLimit: 2,
  idleTimeoutMs: 300_000,
  interruptSettleMs: 15_000,
  maxSessions: 500,
})

export const ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS = Object.freeze(['engine-folders', 'antigravity-empty'])

/**
 * Prepares a dedicated empty neutral working folder for default Antigravity
 * conversations that have no explicit project folder.
 *
 * - When `dataDir` is provided (absolute path), creates and verifies
 *   `<dataDir>/engine-folders/antigravity-empty` (mode 0o700) is an empty
 *   non-symlink directory. If that folder is non-empty (e.g. from a prior
 *   approved write), falls back to a fresh empty `mkdtempSync` sibling under
 *   `<dataDir>/engine-folders/antigravity-empty-*`.
 * - When `dataDir` is omitted, creates a fresh empty folder under
 *   `env.TMPDIR` or `os.tmpdir()`.
 *
 * Returns `{ path, ephemeral }` or `null` (fail closed; never returns
 * `process.cwd()` or `os.homedir()`).
 */
export function prepareAntigravityNeutralFolder({ dataDir = null, env = process.env, fsImpl = fs } = {}) {
  const isAbs = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0') && path.isAbsolute(value)
  const verifiedEmptyDir = dir => {
    try {
      const stat = fsImpl.lstatSync(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null
      return fsImpl.readdirSync(dir).length === 0 ? dir : null
    } catch {
      return null
    }
  }
  if (dataDir !== null && dataDir !== undefined) {
    if (!isAbs(dataDir)) return null
    const parent = path.join(dataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0])
    const primary = path.join(parent, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1])
    try {
      fsImpl.mkdirSync(primary, { recursive: true, mode: 0o700 })
      const ok = verifiedEmptyDir(primary)
      if (ok) return { path: ok, ephemeral: false }
      fsImpl.mkdirSync(parent, { recursive: true, mode: 0o700 })
      const fresh = fsImpl.mkdtempSync(path.join(parent, `${ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1]}-`))
      try { fsImpl.chmodSync?.(fresh, 0o700) } catch {}
      const freshOk = verifiedEmptyDir(fresh)
      return freshOk ? { path: freshOk, ephemeral: true } : null
    } catch {
      return null
    }
  }
  const tmpEnv = typeof env?.TMPDIR === 'string' ? env.TMPDIR.trim() : ''
  const tmpBase = tmpEnv && isAbs(tmpEnv) ? tmpEnv : os.tmpdir()
  if (!isAbs(tmpBase)) return null
  try {
    fsImpl.mkdirSync(tmpBase, { recursive: true })
    const fresh = fsImpl.mkdtempSync(path.join(tmpBase, 'egdesk-antigravity-empty-'))
    try { fsImpl.chmodSync?.(fresh, 0o700) } catch {}
    const freshOk = verifiedEmptyDir(fresh)
    return freshOk ? { path: freshOk, ephemeral: true } : null
  } catch {
    return null
  }
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const RPC_ID = /^antigravity:([A-Za-z0-9][A-Za-z0-9._-]{0,127}):perm:\d{1,12}$/
const MAX_RPC_COUNTER = 999_999_999_999
const DATA_IMAGE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/
const plainObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null

/** Extracts the session/thread id from an Antigravity permission rpcId, or null. */
export function antigravityRpcThreadId(rpcId) {
  const match = typeof rpcId === 'string' ? RPC_ID.exec(rpcId) : null
  return match ? match[1] : null
}

function definite(error, engineCode = null) {
  return Object.assign(error, { definite: true, ...(engineCode ? { engineCode } : {}) })
}

/** Converts EG-Desk turn input items to ACP `session/prompt` content blocks. */
export function antigravityPromptBlocks({ input, additionalContext = null } = {}) {
  const blocks = []
  for (const [key, entry] of Object.entries(plainObject(additionalContext) || {})) {
    const value = typeof entry === 'string' ? entry : typeof entry?.value === 'string' ? entry.value : null
    if (value && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) {
      blocks.push({ type: 'text', text: `[EG-Desk context: ${key}]\n${value}` })
    }
  }
  let userItems = 0
  for (const item of Array.isArray(input) ? input : []) {
    if (item?.type === 'text' && typeof item.text === 'string') {
      if (item.text.trim()) { blocks.push({ type: 'text', text: item.text }); userItems++ }
    } else if (item?.type === 'image' && typeof item.url === 'string') {
      const match = DATA_IMAGE.exec(item.url)
      if (!match) throw definite(chatError('UNSUPPORTED_INPUT', 'Antigravity accepts only inline PNG, JPEG, GIF or WebP images here', 400))
      blocks.push({ type: 'image', mimeType: match[1], data: match[2] })
      userItems++
    } else if (item != null) {
      throw definite(chatError('UNSUPPORTED_INPUT', 'This message part cannot be sent to Antigravity', 400))
    }
  }
  if (!userItems) throw definite(chatError('EMPTY_MESSAGE', 'Message is required', 400))
  return blocks
}

function modelsFromSessionResult(result) {
  const available = result?.models?.availableModels
  if (!Array.isArray(available) || !available.length) return null
  const current = typeof result.models.currentModelId === 'string' ? result.models.currentModelId : null
  return publicModelRows(available.map((entry, idx) => ({
    id: entry?.modelId || entry?.id,
    displayName: entry?.name || entry?.displayName || entry?.modelId || entry?.id,
    isDefault: current ? (entry?.modelId === current || entry?.id === current) : idx === 0,
    supportedEfforts: [],
    defaultEffort: null,
  })))
}

export function createAntigravityEngineAdapter(options = {}) {
  const {
    snapshot = () => ({ installed: null, version: null, versionStatus: null, auth: null, models: null }),
    refreshStatus = async () => snapshot(),
    env = process.env,
    platform = process.platform,
    defaultCwd = null,
    dataDir = null,
    resolveDefaultCwd = null,
    minVersion = ANTIGRAVITY_MIN_VERSION,
    onStatusChange = () => {},
    resolveExecutable = resolveAntigravityExecutable,
    createClient = createAcpClient,
    clientOptions = {},
    resumeFallbackEnabled = isAntigravityResumeEnabled(env),
    readPriorMessages = null,
    mcpServer = null,
    mcpPreferHttp = null,
    mcpLiveStats = null,
    log = null,
    randomUUID = nodeRandomUUID,
    now = Date.now,
    setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer },
    clearTimer = timer => clearTimeout(timer),
  } = options

  const limits = { ...ANTIGRAVITY_ADAPTER_DEFAULTS }
  for (const key of Object.keys(limits)) {
    if (Number.isSafeInteger(options[key]) && options[key] > 0) limits[key] = options[key]
  }
  const isAbsolute = value => typeof value === 'string' && value.length <= 4096 && !value.includes('\0')
    && (platform === 'win32' ? path.win32.isAbsolute(value) : path.posix.isAbsolute(value))
  if (defaultCwd != null && !isAbsolute(defaultCwd)) throw new TypeError('createAntigravityEngineAdapter requires an absolute defaultCwd')
  if (dataDir != null && !isAbsolute(dataDir)) throw new TypeError('createAntigravityEngineAdapter requires an absolute dataDir')

  const createdEphemeralNeutrals = new Set()
  let cachedEphemeralNeutral = null

  function isEmptyNeutralDir(dir) {
    if (!isAbsolute(dir)) return false
    try {
      const stat = fs.lstatSync(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false
      return fs.readdirSync(dir).length === 0
    } catch {
      return false
    }
  }

  function resolvePreparedNeutralFolder() {
    if (cachedEphemeralNeutral && isEmptyNeutralDir(cachedEphemeralNeutral)) {
      return cachedEphemeralNeutral
    }
    const prepared = prepareAntigravityNeutralFolder({ dataDir, env })
    if (!prepared || !isAbsolute(prepared.path)) return null
    if (prepared.ephemeral) {
      cachedEphemeralNeutral = prepared.path
      createdEphemeralNeutrals.add(prepared.path)
    }
    return prepared.path
  }

  function neutralFolder() {
    if (typeof resolveDefaultCwd === 'function') {
      const resolved = resolveDefaultCwd()
      return isAbsolute(resolved) ? resolved : null
    }
    if (defaultCwd != null) return null
    return resolvePreparedNeutralFolder()
  }

  function resolveDefaultSessionCwd() {
    if (typeof resolveDefaultCwd === 'function') {
      const resolved = resolveDefaultCwd()
      if (isAbsolute(resolved)) return resolved
      throw definite(chatError('ANTIGRAVITY_CWD_UNAVAILABLE', 'Antigravity neutral working folder is unavailable', 503))
    }
    if (defaultCwd != null) return defaultCwd
    const prepared = resolvePreparedNeutralFolder()
    if (isAbsolute(prepared)) return prepared
    throw definite(chatError('ANTIGRAVITY_CWD_UNAVAILABLE', 'Antigravity neutral working folder is unavailable', 503))
  }

  const sinks = new Set()
  const sessions = new Map() // sessionId → session record
  let rpcCounter = 0
  let disposed = false
  let lastReady = false
  let discoveredModels = null
  let runtimeAuthRequired = false
  let runtimeAuthCheckedAt = null
  const resumeTelemetry = {
    lastMode: null,
    lastFallbackReason: null,
    counts: { session_load: 0, summary_fallback: 0 },
  }
  const permissionTelemetry = {
    routed: 0,
    approved: 0,
    declined: 0,
    cancelled: 0,
    autoApprovedReadOnlyMcp: 0,
    autoDenied: 0,
    lastDeniedReason: null,
  }

  const emitLog = line => {
    if (typeof log !== 'function' || typeof line !== 'string' || !line) return
    try { log(line) } catch {}
  }
  const safeReasonToken = value => typeof value === 'string' && /^[a-z0-9_.-]{1,40}$/i.test(value) ? value : 'unknown'
  const recordResumeOutcome = (mode, fallbackReason = null) => {
    if (mode === 'session_load' || mode === 'summary_fallback') {
      resumeTelemetry.lastMode = mode
      resumeTelemetry.lastFallbackReason = fallbackReason || null
      resumeTelemetry.counts[mode]++
    }
    emitLog(`[egdesk-codex-bridge] antigravity resume mode=${safeReasonToken(mode)} fallbackReason=${fallbackReason ? safeReasonToken(fallbackReason) : 'none'}`)
  }
  const runtimeResumeSnapshot = () => ({
    enabled: resumeFallbackEnabled === true,
    lastMode: resumeTelemetry.lastMode,
    lastFallbackReason: resumeTelemetry.lastFallbackReason,
    counts: {
      session_load: resumeTelemetry.counts.session_load,
      summary_fallback: resumeTelemetry.counts.summary_fallback,
    },
  })
  const runtimeMcpSnapshot = () => {
    const s = typeof mcpServer?.stats === 'function' ? mcpServer.stats() : null
    const live = typeof mcpLiveStats === 'function' ? mcpLiveStats() : null
    return {
      enabled: Boolean(mcpServer),
      calls: s?.toolsCall ?? 0,
      allowed: s?.allowed ?? 0,
      rejected: s?.rejected ?? 0,
      ...(s?.unsupportedMethods > 0 ? { unsupportedMethods: s.unsupportedMethods } : {}),
      authFailed: s?.authFailed ?? 0,
      toolCallsByName: {
        egdesk_list_cards: s?.toolCallsByName?.egdesk_list_cards ?? 0,
        egdesk_read_card: s?.toolCallsByName?.egdesk_read_card ?? 0,
      },
      permissionAutoApproved: permissionTelemetry.autoApprovedReadOnlyMcp,
      permissionAutoDenied: permissionTelemetry.autoDenied,
      lastDeniedReason: permissionTelemetry.lastDeniedReason,
      ...(live?.enabled === true ? {
        live: {
          enabled: true,
          observed: live.observed ?? 0,
          opaqueBlocked: live.opaqueBlocked ?? 0,
          failed: live.failed ?? 0,
        },
      } : {}),
    }
  }

  const deliver = (kind, value) => { for (const sink of [...sinks]) { try { sink[kind]?.(ANTIGRAVITY_ENGINE_ID, value) } catch {} } }
  const statusChanged = () => { try { onStatusChange() } catch {} }
  const status = () => { try { return snapshot() || {} } catch { return {} } }
  const liveCount = () => [...sessions.values()].filter(session => session.proc || session.starting).length
  const effectiveModels = () => status().models || discoveredModels || null

  function nextRpcId(threadId) {
    if (rpcCounter >= MAX_RPC_COUNTER) throw new RangeError('Antigravity RPC id space exhausted')
    return `antigravity:${threadId}:perm:${++rpcCounter}`
  }

  function describe() {
    const check = status()
    const auth = runtimeAuthRequired && check.auth?.status !== 'signedOut'
      ? { status: 'signedOut', method: null, label: null, account: null, planType: null }
      : check.auth
    return describeAntigravityEngine({ ...check, auth }, {
      minVersion,
      capabilities: [...ANTIGRAVITY_CAPABILITIES],
      residentProcesses: liveCount(),
      residentLimit: limits.residentLimit,
      idleTimeoutMs: limits.idleTimeoutMs,
      models: effectiveModels(),
      resume: runtimeResumeSnapshot(),
      mcp: runtimeMcpSnapshot(),
      disposed,
    })
  }

  const isReady = () => describe().status === 'ready'
  const ownerKey = () => {
    const row = describe()
    if (row.status !== 'ready') return null
    return `antigravity:local:${ANTIGRAVITY_ENGINE_PROFILE_ID}`
  }

  function assertUsable() {
    if (disposed) throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity has been stopped in this EG-Desk session'))
    const row = describe()
    if (row.status === 'ready') return
    if (row.status === 'notInstalled') throw definite(engineError('ENGINE_NOT_INSTALLED', 'Antigravity CLI (agy) is not installed'))
    if (row.status === 'versionUnsupported') throw definite(engineError('ENGINE_VERSION_UNSUPPORTED', `Antigravity ${minVersion} or newer is required`), row.statusReason || null)
    if (row.status === 'loginRequired') throw definite(engineError('ENGINE_LOGIN_REQUIRED', 'Sign in to Antigravity first (agy acp --login)'))
    throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity is not ready yet'), row.statusReason || null)
  }

  function checkedModel(model) {
    if (model == null) return null
    if (typeof model !== 'string' || !MODEL_ID.test(model)) throw definite(chatError('INVALID_MODEL', 'Invalid Antigravity model id', 400))
    return model
  }

  const clearIdle = session => { if (session.idleTimer) { clearTimer(session.idleTimer); session.idleTimer = null } }
  const clearSettle = session => { if (session.settleTimer) { clearTimer(session.settleTimer); session.settleTimer = null } }

  function scheduleIdle(session) {
    clearIdle(session)
    if (!session.proc || session.activeTurn || session.proc.broker.size() > 0) return
    session.idleTimer = setTimer(() => {
      session.idleTimer = null
      if (session.proc && !session.activeTurn && session.proc.broker.size() === 0) void closeProcess(session)
    }, limits.idleTimeoutMs)
  }

  async function closeProcess(session, closeOptions) {
    clearIdle(session)
    clearSettle(session)
    const proc = session.proc
    if (!proc) return
    if (proc.mcpNonce) {
      try { mcpServer?.unregisterSession?.(proc.mcpNonce) } catch {}
      proc.mcpNonce = null
    }
    await proc.client.close(closeOptions).catch(() => {})
    if (session.proc === proc) session.proc = null
    statusChanged()
  }

  async function makeRoom(exceptSession = null) {
    const live = [...sessions.values()].filter(entry => entry !== exceptSession && (entry.proc || entry.starting))
    if (live.length < limits.residentLimit) return
    const idle = live.filter(entry => entry.proc && !entry.starting && !entry.activeTurn && entry.proc.broker.size() === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    if (live.length - idle.length >= limits.residentLimit) {
      throw definite(engineError('ENGINE_BUSY', `${limits.residentLimit} Antigravity conversations are already working; wait for one to finish`))
    }
    for (const entry of idle.slice(0, live.length - limits.residentLimit + 1)) {
      await closeProcess(entry, { graceMs: 1000 })
    }
  }

  function onProcessExit(session, proc, exitInfo) {
    proc.exited = true
    if (proc.mcpNonce) {
      try { mcpServer?.unregisterSession?.(proc.mcpNonce) } catch {}
      proc.mcpNonce = null
    }
    for (const notification of proc.broker.abortAll()) deliver('notification', notification)
    if (session.proc === proc) session.proc = null
    clearIdle(session)
    clearSettle(session)
    const turn = session.activeTurn
    if (turn) {
      session.activeTurn = null
      const interrupted = turn.interruptRequested === true
      const classified = interrupted ? null : classifyAntigravityError({ ...exitInfo, code: 'ACP_PROCESS_EXITED' })
      for (const event of session.translator.finishTurn({
        status: interrupted ? 'interrupted' : 'failed',
        error: classified,
      })) deliver('notification', event)
    }
    statusChanged()
  }

  function attachHandlers(session, proc) {
    proc.onNotification = message => {
      if (message?.method !== 'session/update') return
      if (session.replaying) return // suppress historical replay during session/load
      const activeAcpId = session.acpSessionId || session.threadId
      if (message.params?.sessionId && message.params.sessionId !== activeAcpId) return
      for (const event of session.translator.translateUpdate(message.params)) {
        deliver('notification', event)
      }
    }
    proc.onRequest = message => {
      const method = message?.method
      if (method === 'session/request_permission') {
        const routed = proc.broker.request(message.id, message.params, {
          turnId: session.activeTurn?.turnId ?? null,
          cwd: session.spec.cwd,
        })
        if (routed.response) {
          if (routed.autoApproved) {
            permissionTelemetry.autoApprovedReadOnlyMcp++
            emitLog('[egdesk-codex-bridge] antigravity mcp permission outcome=auto_approved')
            statusChanged()
          } else if (routed.denied) {
            const reason = safeReasonToken(routed.reason)
            permissionTelemetry.autoDenied++
            permissionTelemetry.lastDeniedReason = reason
            if (session.activeTurn) session.activeTurn.permissionDenialKind = 'autoDenied'
            emitLog(`[egdesk-codex-bridge] antigravity permission outcome=auto_denied reason=${reason}`)
            statusChanged()
          }
          try { proc.client.respond(message.id, routed.response) } catch {}
          return
        }
        if (routed.serverRequest) {
          permissionTelemetry.routed++
          clearIdle(session)
          deliver('serverRequest', routed.serverRequest)
        }
        return
      }
      // Client fs/* and terminal/* capabilities are declared false; safely reject
      // any unexpected agent→client request so the agent never stalls.
      try {
        proc.client.respond(message.id, null, { code: -32601, message: `Unsupported client method: ${String(method || 'unknown')}` })
      } catch {}
    }
  }

  async function spawnConnectedClient(cwd, sessionRef) {
    let executablePath = null
    try { executablePath = resolveExecutable(env, { platform }) } catch {}
    if (!executablePath) throw definite(engineError('ENGINE_NOT_INSTALLED', 'Antigravity CLI (agy) is not installed'), 'ANTIGRAVITY_NOT_FOUND')
    const proc = {
      client: null,
      broker: null,
      mcpNonce: null,
      exited: false,
      onNotification: () => {},
      onRequest: () => {},
    }
    proc.client = createClient({
      ...clientOptions,
      executablePath,
      cwd,
      env,
      onNotification: message => proc.onNotification(message),
      onRequest: message => proc.onRequest(message),
      onExit: exitInfo => {
        if (sessionRef.current) onProcessExit(sessionRef.current, proc, exitInfo)
      },
    })
    try {
      await proc.client.start()
    } catch (error) {
      await proc.client.close({ graceMs: 0 }).catch(() => {})
      const classified = classifyAntigravityError(error)
      if (classified.kind === 'auth') markAuthRequired()
      throw definite(engineError(classified.kind === 'auth' ? 'ENGINE_LOGIN_REQUIRED' : 'ENGINE_UNAVAILABLE', classified.message), classified.code)
    }
    return proc
  }

  async function prepareMcpServers(proc, { threadId = null, clientThreadId = null } = {}) {
    if (!mcpServer) return []
    await mcpServer.ensureStarted()
    const nonce = mcpServer.registerSession({ threadId, clientThreadId })
    proc.mcpNonce = nonce
    const preferHttp = typeof mcpPreferHttp === 'boolean'
      ? mcpPreferHttp
      : proc.client.info()?.mcpCapabilities?.http === true
    return [mcpServer.acpServerSpec(nonce, { preferHttp })]
  }

  function releaseProcMcp(proc) {
    if (!proc?.mcpNonce) return
    try { mcpServer?.unregisterSession?.(proc.mcpNonce) } catch {}
    proc.mcpNonce = null
  }

  async function resolvePriorSummary(params, session) {
    let raw = null
    if (typeof params?.priorMessages === 'function') {
      try { raw = await params.priorMessages() } catch { raw = null }
    } else if (Array.isArray(params?.priorMessages) || plainObject(params?.priorMessages)) {
      raw = params.priorMessages
    } else if (typeof readPriorMessages === 'function') {
      const cid = typeof params?.clientThreadId === 'string' && params.clientThreadId
        ? params.clientThreadId
        : session?.clientThreadId || null
      if (cid) {
        try { raw = await readPriorMessages(cid, { excludeLocalMessageId: params?.excludeLocalMessageId ?? null }) } catch { raw = null }
      }
    }
    return buildAntigravityResumeSummary(raw)
  }

  function rememberSession(session) {
    if (sessions.size >= limits.maxSessions && !sessions.has(session.threadId)) {
      const oldest = [...sessions.values()].filter(entry => !entry.proc && !entry.starting && !entry.activeTurn)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
      if (oldest) sessions.delete(oldest.threadId)
    }
    sessions.set(session.threadId, session)
  }

  function markAuthRequired() {
    runtimeAuthRequired = true
    runtimeAuthCheckedAt = status().checkedAt ?? null
    syncStatus()
  }

  function syncStatus() {
    const check = status()
    if (runtimeAuthRequired && check.auth?.status === 'signedIn' && check.checkedAt != null && check.checkedAt !== runtimeAuthCheckedAt) {
      runtimeAuthRequired = false
      runtimeAuthCheckedAt = null
    }
    const ready = isReady()
    if (!ready) {
      for (const session of sessions.values()) void closeProcess(session, { graceMs: 0 })
    }
    if (ready !== lastReady) {
      lastReady = ready
      deliver('connection', { ready })
    }
    statusChanged()
    return ready
  }

  return {
    id: ANTIGRAVITY_ENGINE_ID,
    describe,
    async refresh() {
      runtimeAuthRequired = false
      runtimeAuthCheckedAt = null
      try { await refreshStatus({ force: true }) } catch {}
      syncStatus()
      return describe()
    },
    capabilities: () => new Set(ANTIGRAVITY_CAPABILITIES),
    ownerKey,
    isReady,
    models: () => effectiveModels(),

    async startThread(params = {}) {
      assertUsable()
      if (params?.ephemeral === true) {
        throw definite(chatError('STATELESS_UNSUPPORTED', 'Antigravity does not support ephemeral threads here', 409))
      }
      const cwd = params?.cwd != null ? params.cwd : resolveDefaultSessionCwd()
      if (!isAbsolute(cwd)) throw definite(chatError('INVALID_CWD', 'The working folder must be an absolute path', 400))
      const requestedModel = checkedModel(params?.model)
      await makeRoom()

      const sessionRef = { current: null }
      const proc = await spawnConnectedClient(cwd, sessionRef)
      const clientThreadId = typeof params?.clientThreadId === 'string' && params.clientThreadId ? params.clientThreadId : null
      let mcpServers = []
      let created
      try {
        mcpServers = await prepareMcpServers(proc, { clientThreadId })
        created = await proc.client.newSession({ cwd, mcpServers })
      } catch (error) {
        releaseProcMcp(proc)
        await proc.client.close({ graceMs: 0 }).catch(() => {})
        const classified = classifyAntigravityError(error)
        if (classified.kind === 'auth') markAuthRequired()
        throw definite(engineError(classified.kind === 'auth' ? 'ENGINE_LOGIN_REQUIRED' : 'ENGINE_UNAVAILABLE', classified.message), classified.code)
      }
      const sessionId = typeof created?.sessionId === 'string' && SESSION_ID.test(created.sessionId) ? created.sessionId : null
      if (!sessionId) {
        releaseProcMcp(proc)
        await proc.client.close({ graceMs: 0 }).catch(() => {})
        throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity did not return a valid sessionId'), 'ACP_INVALID_SESSION')
      }
      if (proc.mcpNonce) mcpServer?.bindSessionThread?.(proc.mcpNonce, sessionId)
      const sessionModels = modelsFromSessionResult(created)
      if (sessionModels) { discoveredModels = sessionModels; statusChanged() }
      let currentModelId = typeof created?.models?.currentModelId === 'string' ? created.models.currentModelId : null
      const configOptions = Array.isArray(created?.configOptions) ? created.configOptions : null
      if (requestedModel && requestedModel !== currentModelId) {
        try {
          await proc.client.setModel({ sessionId, modelId: requestedModel, configOptions })
          currentModelId = requestedModel
        } catch (error) {
          releaseProcMcp(proc)
          await proc.client.close({ graceMs: 0 }).catch(() => {})
          const classified = classifyAntigravityError(error)
          throw definite(chatError(classified.kind === 'model' ? 'MODEL_UNAVAILABLE' : 'INVALID_ENGINE_OPTION', classified.message, 400), classified.code)
        }
      }

      proc.broker = createAntigravityPermissionBroker({
        threadId: sessionId,
        nextRpcId: () => nextRpcId(sessionId),
        now,
        ...(mcpServer ? { allowReadOnlyMcpTools: true } : {}),
      })
      const session = {
        threadId: sessionId,
        acpSessionId: sessionId,
        clientThreadId,
        spec: { cwd, model: currentModelId },
        currentModelId,
        configOptions,
        loaded: true,
        replaying: false,
        resumeMode: 'new',
        fallbackReason: null,
        pendingResumeSummary: null,
        proc,
        starting: null,
        activeTurn: null,
        lastUsedAt: now(),
        idleTimer: null,
        settleTimer: null,
        translator: createAntigravityTranslator({ threadId: sessionId, cwd }),
      }
      sessionRef.current = session
      attachHandlers(session, proc)
      rememberSession(session)
      scheduleIdle(session)
      statusChanged()
      return { thread: { id: sessionId, cwd }, cwd, model: currentModelId }
    },

    async resumeThread(params = {}) {
      assertUsable()
      const threadId = typeof params?.threadId === 'string' ? params.threadId.trim() : ''
      if (!SESSION_ID.test(threadId)) throw definite(chatError('THREAD_NOT_FOUND', 'Invalid Antigravity session id', 404))
      const requestedModel = checkedModel(params?.model)
      let session = sessions.get(threadId)
      if (session?.activeTurn) throw definite(chatError('RUN_IN_PROGRESS', 'This conversation already has an active turn', 409))

      const cwd = params?.cwd != null ? params.cwd : (session?.spec.cwd ?? resolveDefaultSessionCwd())
      if (!isAbsolute(cwd)) throw definite(chatError('INVALID_CWD', 'The working folder must be an absolute path', 400))

      const clientThreadId = typeof params?.clientThreadId === 'string' && params.clientThreadId
        ? params.clientThreadId
        : (session?.clientThreadId ?? null)

      if (session?.proc && !session.proc.exited) {
        if (clientThreadId && !session.clientThreadId) session.clientThreadId = clientThreadId
        if (requestedModel && requestedModel !== session.currentModelId) {
          try {
            await session.proc.client.setModel({ sessionId: session.acpSessionId || threadId, modelId: requestedModel, configOptions: session.configOptions })
            session.currentModelId = requestedModel
            session.spec.model = requestedModel
          } catch (error) {
            session.lastUsedAt = now()
            scheduleIdle(session)
            const classified = classifyAntigravityError(error)
            if (classified.kind === 'auth') {
              markAuthRequired()
              throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
            }
            throw definite(chatError(classified.kind === 'model' ? 'MODEL_UNAVAILABLE' : 'INVALID_ENGINE_OPTION', classified.message, 400), classified.code)
          }
        }
        session.loaded = true
        session.lastUsedAt = now()
        scheduleIdle(session)
        return { thread: { id: threadId, turns: [], cwd: session.spec.cwd }, cwd: session.spec.cwd, model: session.currentModelId }
      }

      // Process was idle-closed or EG-Desk restarted: attempt official ACP
      // session/load when advertised; if EGDESK_ENGINE_ANTIGRAVITY_RESUME=on
      // and loadSession is unsupported or fails, fall back to a fresh ACP
      // session seeded with a bounded summary of prior messages on turn 1.
      await makeRoom(session || null)
      const sessionRef = { current: null }
      let proc = await spawnConnectedClient(cwd, sessionRef)
      const targetAcpSessionId = session?.acpSessionId || threadId
      const supportsLoad = Boolean(proc.client.info()?.supportsLoadSession)

      if (!supportsLoad && !resumeFallbackEnabled) {
        emitLog('[egdesk-codex-bridge] antigravity resume mode=unavailable fallbackReason=load_session_unsupported')
        await proc.client.close({ graceMs: 0 }).catch(() => {})
        throw definite(chatError('THREAD_RESUME_UNAVAILABLE', 'This Antigravity server does not support session/load; start a new conversation', 409))
      }

      const ensureSessionRecord = (liveProc, acpSessionId, replaying) => {
        liveProc.broker = createAntigravityPermissionBroker({
          threadId,
          nextRpcId: () => nextRpcId(threadId),
          now,
          ...(mcpServer ? { allowReadOnlyMcpTools: true } : {}),
        })
        if (!session) {
          session = {
            threadId,
            acpSessionId,
            clientThreadId,
            spec: { cwd, model: requestedModel },
            currentModelId: requestedModel,
            configOptions: null,
            loaded: true,
            replaying,
            resumeMode: 'session_load',
            fallbackReason: null,
            pendingResumeSummary: null,
            proc: liveProc,
            starting: null,
            activeTurn: null,
            lastUsedAt: now(),
            idleTimer: null,
            settleTimer: null,
            translator: createAntigravityTranslator({ threadId, cwd }),
          }
        } else {
          session.proc = liveProc
          session.acpSessionId = acpSessionId
          if (clientThreadId) session.clientThreadId = clientThreadId
          session.loaded = true
          session.replaying = replaying
          session.spec.cwd = cwd
        }
        sessionRef.current = session
        attachHandlers(session, liveProc)
      }

      let mcpServers = []
      try {
        mcpServers = await prepareMcpServers(proc, { threadId, clientThreadId })
      } catch (error) {
        releaseProcMcp(proc)
        await proc.client.close({ graceMs: 0 }).catch(() => {})
        throw definite(engineError('ENGINE_UNAVAILABLE', 'Failed to start local EG-Desk card MCP server'), 'ANTIGRAVITY_MCP_START_FAILED')
      }

      let fallbackReason = supportsLoad ? null : 'load_session_unsupported'
      let loadSucceeded = false
      if (supportsLoad) {
        ensureSessionRecord(proc, targetAcpSessionId, true)
        try {
          const loaded = await proc.client.loadSession({ sessionId: targetAcpSessionId, cwd, mcpServers })
          const sessionModels = modelsFromSessionResult(loaded)
          if (sessionModels) { discoveredModels = sessionModels; statusChanged() }
          if (typeof loaded?.models?.currentModelId === 'string') session.currentModelId = loaded.models.currentModelId
          if (Array.isArray(loaded?.configOptions)) session.configOptions = loaded.configOptions
          loadSucceeded = true
        } catch (error) {
          session.replaying = false
          const classified = classifyAntigravityError(error)
          if (classified.kind === 'auth') {
            session.proc = null
            releaseProcMcp(proc)
            await proc.client.close({ graceMs: 0 }).catch(() => {})
            markAuthRequired()
            throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
          }
          if (!resumeFallbackEnabled) {
            emitLog('[egdesk-codex-bridge] antigravity resume mode=unavailable fallbackReason=load_session_failed')
            session.proc = null
            releaseProcMcp(proc)
            await proc.client.close({ graceMs: 0 }).catch(() => {})
            throw definite(chatError('THREAD_RESUME_UNAVAILABLE', 'Antigravity 세션을 다시 불러올 수 없습니다. 새 대화에서 이어가 주세요.', 409), classified.code)
          }
          fallbackReason = 'load_session_failed'
        } finally {
          session.replaying = false
        }
        if (loadSucceeded) {
          if (requestedModel && requestedModel !== session.currentModelId) {
            try {
              await proc.client.setModel({ sessionId: targetAcpSessionId, modelId: requestedModel, configOptions: session.configOptions })
              session.currentModelId = requestedModel
            } catch (error) {
              session.proc = null
              releaseProcMcp(proc)
              await proc.client.close({ graceMs: 0 }).catch(() => {})
              const classified = classifyAntigravityError(error)
              if (classified.kind === 'auth') {
                markAuthRequired()
                throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
              }
              throw definite(chatError(classified.kind === 'model' ? 'MODEL_UNAVAILABLE' : 'INVALID_ENGINE_OPTION', classified.message, 400), classified.code)
            }
          }
          session.spec.model = session.currentModelId
          session.resumeMode = 'session_load'
          session.fallbackReason = null
          session.pendingResumeSummary = null
        }
      }

      if (fallbackReason) {
        if (proc.exited || proc.client.state() !== 'ready') {
          releaseProcMcp(proc)
          await proc.client.close({ graceMs: 0 }).catch(() => {})
          proc = await spawnConnectedClient(cwd, sessionRef)
          mcpServers = await prepareMcpServers(proc, { threadId, clientThreadId })
        }
        let created
        try {
          created = await proc.client.newSession({ cwd, mcpServers })
        } catch (error) {
          if (session) session.proc = null
          releaseProcMcp(proc)
          await proc.client.close({ graceMs: 0 }).catch(() => {})
          const classified = classifyAntigravityError(error)
          if (classified.kind === 'auth') markAuthRequired()
          throw definite(engineError(classified.kind === 'auth' ? 'ENGINE_LOGIN_REQUIRED' : 'ENGINE_UNAVAILABLE', classified.message), classified.code)
        }
        const newSessionId = typeof created?.sessionId === 'string' && SESSION_ID.test(created.sessionId) ? created.sessionId : null
        if (!newSessionId) {
          if (session) session.proc = null
          releaseProcMcp(proc)
          await proc.client.close({ graceMs: 0 }).catch(() => {})
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity did not return a valid sessionId'), 'ACP_INVALID_SESSION')
        }
        ensureSessionRecord(proc, newSessionId, false)
        if (proc.mcpNonce) mcpServer?.bindSessionThread?.(proc.mcpNonce, threadId)
        const sessionModels = modelsFromSessionResult(created)
        if (sessionModels) { discoveredModels = sessionModels; statusChanged() }
        session.currentModelId = typeof created?.models?.currentModelId === 'string' ? created.models.currentModelId : session.currentModelId
        session.configOptions = Array.isArray(created?.configOptions) ? created.configOptions : null
        if (requestedModel && requestedModel !== session.currentModelId) {
          try {
            await proc.client.setModel({ sessionId: newSessionId, modelId: requestedModel, configOptions: session.configOptions })
            session.currentModelId = requestedModel
          } catch (error) {
            session.proc = null
            releaseProcMcp(proc)
            await proc.client.close({ graceMs: 0 }).catch(() => {})
            const classified = classifyAntigravityError(error)
            throw definite(chatError(classified.kind === 'model' ? 'MODEL_UNAVAILABLE' : 'INVALID_ENGINE_OPTION', classified.message, 400), classified.code)
          }
        }
        session.spec.model = session.currentModelId
        session.resumeMode = 'summary_fallback'
        session.fallbackReason = fallbackReason
        session.pendingResumeSummary = await resolvePriorSummary(params, session)
      }

      rememberSession(session)
      session.lastUsedAt = now()
      recordResumeOutcome(session.resumeMode, session.fallbackReason)
      scheduleIdle(session)
      statusChanged()
      return {
        thread: { id: threadId, turns: [], cwd: session.spec.cwd },
        cwd: session.spec.cwd,
        model: session.currentModelId,
        ...(resumeFallbackEnabled ? { resumeMode: session.resumeMode, ...(session.fallbackReason ? { fallbackReason: session.fallbackReason } : {}) } : {}),
      }
    },

    async releaseThread(threadId) {
      const session = typeof threadId === 'string' ? sessions.get(threadId) : null
      if (!session || !session.loaded) return { status: 'notLoaded' }
      session.loaded = false
      await closeProcess(session)
      return { status: 'unsubscribed' }
    },

    async startTurn(params = {}) {
      assertUsable()
      const threadId = typeof params?.threadId === 'string' ? params.threadId : ''
      const session = sessions.get(threadId)
      if (!session || !session.loaded) throw definite(chatError('THREAD_NOT_LOADED', 'Resume this Antigravity conversation first', 409))
      if (session.activeTurn) throw definite(chatError('RUN_IN_PROGRESS', 'This conversation already has an active turn', 409))
      const basePrompt = antigravityPromptBlocks(params)
      const requestedModel = checkedModel(params?.model)

      if (!session.proc || session.proc.exited) {
        await this.resumeThread({ threadId, cwd: session.spec.cwd, model: requestedModel ?? session.spec.model, clientThreadId: session.clientThreadId })
      }
      const proc = session.proc
      if (!proc || proc.exited) throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process is not available'))
      const acpSessionId = session.acpSessionId || threadId

      clearIdle(session)
      if (requestedModel && requestedModel !== session.currentModelId) {
        try {
          await proc.client.setModel({ sessionId: acpSessionId, modelId: requestedModel, configOptions: session.configOptions })
          session.currentModelId = requestedModel
          session.spec.model = requestedModel
        } catch (error) {
          session.lastUsedAt = now()
          scheduleIdle(session)
          const classified = classifyAntigravityError(error)
          if (classified.kind === 'auth') {
            markAuthRequired()
            throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
          }
          throw definite(chatError(classified.kind === 'model' ? 'MODEL_UNAVAILABLE' : 'INVALID_ENGINE_OPTION', classified.message, 400), classified.code)
        }
      }

      const prompt = session.pendingResumeSummary
        ? [{ type: 'text', text: session.pendingResumeSummary }, ...basePrompt]
        : basePrompt
      session.pendingResumeSummary = null

      const turnId = String(randomUUID()).toLowerCase()
      const turn = { turnId, interruptRequested: false, permissionDenialKind: null }
      session.activeTurn = turn
      session.lastUsedAt = now()

      const started = session.translator.beginTurn(turnId)
      for (const event of started) deliver('notification', event)

      // Fire `session/prompt` asynchronously while streaming `session/update`.
      void proc.client.prompt({ sessionId: acpSessionId, prompt }).then(result => {
        if (session.activeTurn !== turn) return
        session.activeTurn = null
        session.lastUsedAt = now()
        clearSettle(session)
        if (proc.broker.size() > 0) {
          for (const notification of proc.broker.abortAll()) deliver('notification', notification)
        }
        const cancelled = turn.interruptRequested || result?.stopReason === 'cancelled'
        const fallbackMessage = !cancelled && turn.permissionDenialKind
          ? (turn.permissionDenialKind === 'autoDenied'
            ? ANTIGRAVITY_USER_MESSAGES.permissionAutoDenied
            : ANTIGRAVITY_USER_MESSAGES.permissionDeclined)
          : null
        for (const event of session.translator.finishTurn({
          status: cancelled ? 'interrupted' : 'completed',
          fallbackMessage,
        })) deliver('notification', event)
        scheduleIdle(session)
      }, error => {
        if (session.activeTurn !== turn) return
        session.activeTurn = null
        session.lastUsedAt = now()
        clearSettle(session)
        if (proc.broker.size() > 0) {
          for (const notification of proc.broker.abortAll()) deliver('notification', notification)
        }
        if (turn.interruptRequested) {
          for (const event of session.translator.finishTurn({ status: 'interrupted' })) deliver('notification', event)
          scheduleIdle(session)
          return
        }
        const classified = classifyAntigravityError(error)
        if (classified.kind === 'auth') markAuthRequired()
        for (const event of session.translator.finishTurn({ status: 'failed', error: classified })) {
          deliver('notification', event)
        }
        scheduleIdle(session)
      })

      return { turn: { id: turnId, status: 'inProgress', items: [] } }
    },

    async interruptTurn(threadId, turnId) {
      const session = typeof threadId === 'string' ? sessions.get(threadId) : null
      const turn = session?.activeTurn
      if (!turn || (turnId != null && turn.turnId !== turnId)) return {}
      turn.interruptRequested = true
      const proc = session.proc
      if (!proc || proc.exited) return {}
      clearSettle(session)
      session.settleTimer = setTimer(() => {
        session.settleTimer = null
        if (session.activeTurn === turn) void closeProcess(session, { graceMs: 0 })
      }, limits.interruptSettleMs)
      try {
        proc.client.cancel({ sessionId: session.acpSessionId || threadId })
      } catch {
        if (session.activeTurn === turn) await closeProcess(session, { graceMs: 0 })
      }
      return {}
    },

    respond(rpcId, result, error) {
      const threadId = antigravityRpcThreadId(rpcId)
      const session = threadId ? sessions.get(threadId) : null
      const proc = session?.proc
      if (!proc || proc.exited) return false
      const answer = proc.broker.respond(rpcId, result, error)
      if (!answer) return false
      try {
        proc.client.respond(answer.acpReqId, answer.response)
      } catch { return false }
      if (answer.decision === 'accept') permissionTelemetry.approved++
      else if (answer.decision === 'decline') permissionTelemetry.declined++
      else permissionTelemetry.cancelled++
      if (answer.decision !== 'accept' && session.activeTurn && (!answer.turnId || session.activeTurn.turnId === answer.turnId)) {
        session.activeTurn.permissionDenialKind = 'declined'
      }
      emitLog(`[egdesk-codex-bridge] antigravity permission outcome=${safeReasonToken(answer.decision)}`)
      if (answer.resolvedNotification) deliver('notification', answer.resolvedNotification)
      if (!session.activeTurn) scheduleIdle(session)
      statusChanged()
      return true
    },

    owns(rpcId) {
      const threadId = antigravityRpcThreadId(rpcId)
      const proc = threadId ? sessions.get(threadId)?.proc : null
      return Boolean(proc && !proc.exited && proc.broker.owns(rpcId))
    },

    subscribe(sink) {
      sinks.add(sink)
      return () => { sinks.delete(sink) }
    },

    async dispose() {
      if (disposed) return
      disposed = true
      await Promise.all([...sessions.values()].map(session => closeProcess(session, { graceMs: 0 })))
      if (lastReady) deliver('connection', { ready: false })
      lastReady = false
      for (const dir of createdEphemeralNeutrals) {
        try { fs.rmdirSync(dir) } catch {}
      }
      createdEphemeralNeutrals.clear()
      cachedEphemeralNeutral = null
      sinks.clear()
      statusChanged()
    },

    neutralFolder,
    syncStatus,
    stats: () => ({
      sessions: sessions.size,
      residentProcesses: liveCount(),
      activeTurns: [...sessions.values()].filter(session => session.activeTurn).length,
      deniedPermissions: [...sessions.values()].flatMap(session => session.proc?.broker.deniedLog() || []),
      resume: runtimeResumeSnapshot(),
      mcp: runtimeMcpSnapshot(),
    }),
  }
}
