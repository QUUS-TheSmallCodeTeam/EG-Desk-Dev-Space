// Official Agent Client Protocol (ACP) stdio JSON-RPC 2.0 client for `agy acp`.
//
// Terms boundary (Antigravity Additional Terms §6, https://antigravity.google/terms):
//   Spawns the unmodified official `agy` binary with `acp` over stdio. Never
//   reads, extracts, or injects OAuth tokens or credential files; never
//   modifies or bypasses the official harness; runs the agent loop inside `agy`.
//
// ACP methods used (https://agentclientprotocol.com):
//   Client → Agent requests:  initialize, session/new, session/load,
//                             session/set_model, session/set_config_option,
//                             session/prompt
//   Client → Agent notices:   session/cancel
//   Agent → Client notices:   session/update
//   Agent → Client requests:  session/request_permission (routed to EG-Desk
//                             approval broker); unsupported fs/* and terminal/*
//                             requests are declined with JSON-RPC -32601.
import { spawn as nodeSpawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'

export const ACP_PROTOCOL_VERSION = 1
export const ACP_CLIENT_LIMITS = Object.freeze({
  maxLineChars: 8 * 1024 * 1024,
  maxOutgoingLineChars: Infinity,
  maxStderrChars: 4000,
  maxPendingOutgoing: 64,
})
export const ACP_CLIENT_TIMEOUTS = Object.freeze({
  initializeMs: 30_000,
  controlMs: 30_000,
  promptMs: 0, // turns can run for minutes and are stopped via session/cancel
  closeGraceMs: 3000,
  closeTermMs: 2000,
  closeKillFallbackMs: 2000,
})

// Allowlisted environment variables only (OS basics, locale, proxy, TLS).
// Credentials and API keys are never read or injected by EG-Desk; `agy` uses
// its own official login under the user's HOME.
export const ACP_ENV_ALLOWLIST = Object.freeze([
  'HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'TMPDIR', 'TZ',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
])

const THOUGHT_LEVEL_SUFFIX = /-(low|medium|high|xhigh)$/

export function buildAcpChildEnv(env = process.env, extraEnv = null) {
  const out = {}
  for (const key of ACP_ENV_ALLOWLIST) {
    if (typeof env?.[key] === 'string') out[key] = env[key]
  }
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (typeof value === 'string') out[key] = value
    }
  }
  return out
}

export function splitModelAndThoughtLevel(modelId) {
  if (typeof modelId !== 'string') return { baseModel: null, thoughtLevel: null }
  const match = THOUGHT_LEVEL_SUFFIX.exec(modelId)
  if (!match) return { baseModel: modelId, thoughtLevel: null }
  return { baseModel: modelId.slice(0, match.index), thoughtLevel: match[1] }
}

const GOOGLE_SECRET_RE = /\b(?:AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{10,})\b|(?<![A-Za-z0-9_/-])1\/\/[0-9A-Za-z_-]{20,}/g
const redactAcpText = (value, limit) => publicText(String(value ?? '').replace(GOOGLE_SECRET_RE, '[REDACTED]'), limit)

function makeRpcError(error) {
  const rawMessage = extractErrorText(error) || 'ACP request failed'
  const err = new Error(redactAcpText(rawMessage, 1000) || 'ACP request failed')
  err.code = error?.code ?? 'ACP_ERROR'
  return err
}

export function createAcpClient({
  executablePath,
  args = ['acp'],
  cwd,
  env = process.env,
  extraEnv = null,
  spawnImpl = nodeSpawn,
  clientInfo = { name: 'egdesk-firefox-bridge', version: '0.2.0' },
  timeouts = {},
  limits = {},
  onNotification = () => {},
  onRequest = () => {},
  onExit = () => {},
} = {}) {
  if (typeof executablePath !== 'string' || !executablePath) throw new TypeError('createAcpClient requires executablePath')
  if (typeof cwd !== 'string' || !cwd) throw new TypeError('createAcpClient requires cwd')
  const T = { ...ACP_CLIENT_TIMEOUTS, ...timeouts }
  const L = { ...ACP_CLIENT_LIMITS, ...limits }

  let child = null
  let state = 'idle' // idle | starting | ready | closing | exited
  let nextId = 1
  let stdoutBuffer = ''
  let stdoutDecoder = null
  let stderrTail = ''
  let stderrDecoder = null
  let serverInfo = null
  let exitInfo = null
  let closingPromise = null
  const closeWaiters = new Set()
  const pending = new Map() // id → { resolve, reject, timer, method }

  function rejectAllPending(error) {
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
  }

  function writeJson(payload) {
    if (!child || !child.stdin || child.stdin.destroyed || state === 'exited') {
      throw Object.assign(new Error('ACP process is not running'), { code: 'ACP_NOT_RUNNING' })
    }
    const line = `${JSON.stringify(payload)}\n`
    if (line.length > L.maxOutgoingLineChars) {
      throw Object.assign(new Error(`Antigravity ACP message exceeded ${L.maxOutgoingLineChars} characters`), { code: 'ACP_WRITE_TOO_LARGE' })
    }
    child.stdin.write(line, 'utf8')
  }

  function sendNotification(method, params) {
    writeJson({ jsonrpc: '2.0', method, params })
  }

  function respond(id, result, error) {
    if (error !== undefined && error !== null) {
      writeJson({ jsonrpc: '2.0', id, error: { code: Number.isInteger(error.code) ? error.code : -32000, message: publicText(extractErrorText(error), 500) || 'error' } })
    } else {
      writeJson({ jsonrpc: '2.0', id, result })
    }
  }

  function request(method, params, { timeoutMs = T.controlMs, allowStarting = false } = {}) {
    if (state === 'exited' || state === 'closing' || (!allowStarting && state !== 'ready')) {
      return Promise.reject(Object.assign(new Error('ACP client is not connected'), { code: 'ACP_NOT_CONNECTED' }))
    }
    if (pending.size >= L.maxPendingOutgoing) {
      return Promise.reject(Object.assign(new Error('Too many pending ACP requests'), { code: 'ACP_BUSY' }))
    }
    return new Promise((resolve, reject) => {
      const id = nextId++
      let timer = null
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          pending.delete(id)
          reject(Object.assign(new Error(`ACP ${method} timed out`), { code: 'RPC_TIMEOUT' }))
        }, timeoutMs)
        timer.unref?.()
      }
      pending.set(id, { resolve, reject, timer, method })
      try {
        writeJson({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        if (timer) clearTimeout(timer)
        pending.delete(id)
        reject(error)
      }
    })
  }

  function failOversizedFrame() {
    stdoutBuffer = ''
    const err = Object.assign(new Error(`Antigravity ACP stdout frame exceeded ${L.maxLineChars} characters`), {
      code: 'ACP_FRAME_TOO_LARGE',
    })
    settleExit(null, null, null, err)
    try { child?.kill?.('SIGKILL') } catch {}
  }

  function handleLine(line) {
    if (!line) return
    if (line.length > L.maxLineChars) {
      failOversizedFrame()
      return
    }
    let message
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    if (typeof message.method === 'string') {
      if (Object.hasOwn(message, 'id') && message.id !== undefined && message.id !== null) {
        try { onRequest(message) } catch {}
      } else {
        try { onNotification(message) } catch {}
      }
      return
    }
    if (!Object.hasOwn(message, 'id')) return
    const entry = pending.get(message.id)
    if (!entry) return
    if (!Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error')) return
    pending.delete(message.id)
    if (entry.timer) clearTimeout(entry.timer)
    if (message.error) entry.reject(makeRpcError(message.error))
    else entry.resolve(message.result)
  }

  function settleExit(code, signal, spawnError = null, fatalError = null) {
    if (state === 'exited') return
    state = 'exited'
    exitInfo = {
      code: Number.isInteger(code) ? code : null,
      signal: typeof signal === 'string' ? signal : null,
      stderrTail: redactAcpText(stderrTail.trim(), 1000) || null,
      ...(fatalError?.code ? { errorCode: fatalError.code, errorMessage: redactAcpText(fatalError.message, 500) } : {}),
    }
    const reason = fatalError
      ? Object.assign(new Error(redactAcpText(extractErrorText(fatalError), 500) || 'Antigravity ACP frame error'), { ...exitInfo, code: fatalError.code || 'ACP_ERROR' })
      : spawnError
        ? Object.assign(new Error(redactAcpText(extractErrorText(spawnError), 500) || 'Failed to spawn agy acp'), { code: spawnError.code || 'ACP_SPAWN_FAILED' })
        : Object.assign(new Error(`Antigravity ACP process exited${exitInfo.code !== null ? ` (code ${exitInfo.code})` : exitInfo.signal ? ` (${exitInfo.signal})` : ''}`), { ...exitInfo, code: 'ACP_PROCESS_EXITED' })
    for (const waiter of [...closeWaiters]) {
      try { waiter() } catch {}
    }
    closeWaiters.clear()
    rejectAllPending(reason)
    try { onExit(exitInfo) } catch {}
  }

  async function start() {
    if (state !== 'idle') throw Object.assign(new Error('ACP client already started'), { code: 'ACP_ALREADY_STARTED' })
    state = 'starting'
    try {
      child = spawnImpl(executablePath, args, {
        cwd,
        env: buildAcpChildEnv(env, extraEnv),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      settleExit(null, null, error)
      throw error
    }
    child.stdin?.on('error', () => {})
    child.stdout?.on('error', () => {})
    child.stderr?.on('error', () => {})
    stdoutDecoder = new StringDecoder('utf8')
    stderrDecoder = new StringDecoder('utf8')
    child.stdout?.setEncoding?.('utf8')
    child.stdout?.on('data', chunk => {
      if (state === 'exited') return
      const piece = typeof chunk === 'string' ? chunk
        : (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? stdoutDecoder.write(chunk) : String(chunk))
      stdoutBuffer += piece
      let newline
      while ((newline = stdoutBuffer.indexOf('\n')) !== -1) {
        if (newline > L.maxLineChars) {
          failOversizedFrame()
          return
        }
        const line = stdoutBuffer.slice(0, newline).replace(/\r$/, '').trim()
        stdoutBuffer = stdoutBuffer.slice(newline + 1)
        if (line.length > L.maxLineChars) {
          failOversizedFrame()
          return
        }
        if (line) handleLine(line)
        if (state === 'exited') return
      }
      if (stdoutBuffer.length > L.maxLineChars) {
        failOversizedFrame()
        return
      }
    })
    child.stderr?.setEncoding?.('utf8')
    child.stderr?.on('data', chunk => {
      const piece = typeof chunk === 'string' ? chunk
        : (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? stderrDecoder.write(chunk) : String(chunk))
      stderrTail = (stderrTail + piece).slice(-L.maxStderrChars)
    })
    child.on('error', error => settleExit(null, null, error))
    child.on('close', (code, signal) => settleExit(code, signal))

    let initResult
    try {
      initResult = await request('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo,
      }, { timeoutMs: T.initializeMs, allowStarting: true })
    } catch (error) {
      if (state !== 'exited') await close({ graceMs: 0 }).catch(() => {})
      throw error
    }

    if (state !== 'starting') {
      if (state !== 'exited') await close({ graceMs: 0 }).catch(() => {})
      throw Object.assign(new Error('ACP closed during initialize'), { code: 'ACP_PROCESS_EXITED' })
    }
    const caps = initResult?.agentCapabilities && typeof initResult.agentCapabilities === 'object' ? initResult.agentCapabilities : {}
    const sessionCaps = caps.sessionCapabilities || caps.session_capabilities || {}
    const mcpCaps = caps.mcpCapabilities || caps.mcp_capabilities || {}
    const promptCaps = caps.promptCapabilities || caps.prompt_capabilities || {}
    serverInfo = Object.freeze({
      protocolVersion: initResult?.protocolVersion ?? ACP_PROTOCOL_VERSION,
      agentInfo: initResult?.agentInfo && typeof initResult.agentInfo === 'object' ? { ...initResult.agentInfo } : null,
      agentCapabilities: caps,
      supportsLoadSession: caps.loadSession === true || caps.load_session === true || Boolean(sessionCaps?.load),
      mcpCapabilities: Object.freeze({
        http: mcpCaps?.http === true,
        sse: mcpCaps?.sse === true,
      }),
      promptCapabilities: Object.freeze({ image: promptCaps?.image === true }),
      supportsPromptImage: promptCaps?.image === true,
      authMethods: Array.isArray(initResult?.authMethods) ? initResult.authMethods.map(m => ({ id: m?.id ?? null, name: m?.name ?? null })) : [],
    })
    state = 'ready'
    return serverInfo
  }

  async function close({ graceMs = T.closeGraceMs } = {}) {
    if (state === 'exited') return exitInfo
    if (closingPromise) return closingPromise
    state = 'closing'
    closingPromise = new Promise(resolve => {
      let settled = false
      let termTimer = null
      let killTimer = null
      let fallbackTimer = null
      const clearTimers = () => {
        if (termTimer) { clearTimeout(termTimer); termTimer = null }
        if (killTimer) { clearTimeout(killTimer); killTimer = null }
        if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null }
      }
      const done = () => {
        if (settled) return
        settled = true
        clearTimers()
        closeWaiters.delete(done)
        resolve(exitInfo)
      }
      if (!child || state === 'exited') {
        settleExit(null, null)
        done()
        return
      }
      closeWaiters.add(done)
      try { child.stdin?.end() } catch {}
      if (state === 'exited' || settled) { done(); return }
      const sendKill = () => {
        if (state === 'exited' || settled) return
        try { child.kill('SIGKILL') } catch {}
        if (state === 'exited' || settled) return
        const fallbackMs = Number.isFinite(T.closeKillFallbackMs) && T.closeKillFallbackMs >= 0 ? T.closeKillFallbackMs : 2000
        fallbackTimer = setTimeout(() => {
          fallbackTimer = null
          if (state !== 'exited') settleExit(null, 'SIGKILL')
          done()
        }, fallbackMs)
        fallbackTimer.unref?.()
      }
      const sendTerm = () => {
        if (state === 'exited' || settled) return
        try { child.kill('SIGTERM') } catch {}
        if (state === 'exited' || settled) return
        if (!(Number.isFinite(T.closeTermMs) && T.closeTermMs > 0)) {
          sendKill()
          return
        }
        killTimer = setTimeout(sendKill, T.closeTermMs)
        killTimer.unref?.()
      }
      if (graceMs <= 0) sendTerm()
      else {
        termTimer = setTimeout(sendTerm, graceMs)
        termTimer.unref?.()
      }
    })
    return closingPromise
  }

  return {
    state: () => state,
    info: () => serverInfo,
    start,
    request,
    respond,
    close,
    newSession: ({ cwd: sessionCwd = cwd, mcpServers = [] } = {}) =>
      request('session/new', { cwd: sessionCwd, mcpServers }, { timeoutMs: T.controlMs }),
    loadSession: ({ sessionId, cwd: sessionCwd = cwd, mcpServers = [] } = {}) =>
      request('session/load', { sessionId, cwd: sessionCwd, mcpServers }, { timeoutMs: T.controlMs }),
    async setModel({ sessionId, modelId, configOptions = null } = {}) {
      try {
        return await request('session/set_model', { sessionId, modelId }, { timeoutMs: T.controlMs })
      } catch (error) {
        if (error?.code !== -32601) throw error
        // Fallback for ACP servers exposing model/thought_level via configOptions.
        const { baseModel, thoughtLevel } = splitModelAndThoughtLevel(modelId)
        const hasBase = Array.isArray(configOptions) && configOptions.some(opt => opt?.id === 'model' && Array.isArray(opt.options) && opt.options.some(o => o?.value === baseModel))
        const targetModel = hasBase ? baseModel : modelId
        const res = await request('session/set_config_option', { sessionId, configId: 'model', value: targetModel }, { timeoutMs: T.controlMs })
        if (hasBase && thoughtLevel && configOptions.some(opt => opt?.id === 'thought_level')) {
          try { await request('session/set_config_option', { sessionId, configId: 'thought_level', value: thoughtLevel }, { timeoutMs: T.controlMs }) } catch {}
        }
        return res
      }
    },
    prompt: ({ sessionId, prompt }) =>
      request('session/prompt', { sessionId, prompt }, { timeoutMs: T.promptMs }),
    cancel: ({ sessionId }) => {
      if (state === 'ready') sendNotification('session/cancel', { sessionId })
    },
  }
}
