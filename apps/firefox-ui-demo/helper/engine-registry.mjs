import { chatError, publicText } from './codex-chat-values.mjs'
import { ENGINE_CAPABILITIES, ENGINE_IDS, ENGINE_STATUSES, engineError, isKnownEngineId, validateEngineAdapter } from './engine-adapter.mjs'
import { publicModelRows } from './codex-model-catalog.mjs'
import { ENGINE_VERSION_STATUSES } from './egdesk-native-capabilities.mjs'

const AUTH_STATUSES = new Set(['signedIn', 'signedOut', 'signingIn', 'unknown'])
const ANTIGRAVITY_RESUME_MODES = new Set(['session_load', 'summary_fallback'])
const ANTIGRAVITY_FALLBACK_REASONS = new Set(['load_session_unsupported', 'load_session_failed'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const token = (value, limit = 120) => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) return null
  const clean = publicText(value.toWellFormed(), limit)
  return clean && clean.trim() ? clean : null
}
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0
const publicVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,40})?$/.test(value) ? value : null

function publicAntigravityRuntimeTelemetry(source) {
  const out = {}
  if (source?.resume && typeof source.resume === 'object' && !Array.isArray(source.resume)) {
    const r = source.resume
    out.resume = {
      enabled: r.enabled === true,
      lastMode: ANTIGRAVITY_RESUME_MODES.has(r.lastMode) ? r.lastMode : null,
      lastFallbackReason: ANTIGRAVITY_FALLBACK_REASONS.has(r.lastFallbackReason) ? r.lastFallbackReason : null,
      counts: {
        session_load: count(r.counts?.session_load),
        summary_fallback: count(r.counts?.summary_fallback),
      },
    }
  }
  if (source?.mcp && typeof source.mcp === 'object' && !Array.isArray(source.mcp)) {
    const m = source.mcp
    const unsupportedMethods = count(m.unsupportedMethods)
    out.mcp = {
      enabled: m.enabled === true,
      calls: count(m.calls),
      allowed: count(m.allowed),
      rejected: count(m.rejected),
      ...(unsupportedMethods > 0 ? { unsupportedMethods } : {}),
      authFailed: count(m.authFailed),
      toolCallsByName: {
        egdesk_list_cards: count(m.toolCallsByName?.egdesk_list_cards),
        egdesk_read_card: count(m.toolCallsByName?.egdesk_read_card),
      },
      permissionAutoApproved: count(m.permissionAutoApproved),
      permissionAutoDenied: count(m.permissionAutoDenied),
      lastDeniedReason: typeof m.lastDeniedReason === 'string' && /^[a-z0-9_.-]{1,40}$/i.test(m.lastDeniedReason) ? m.lastDeniedReason : null,
      ...(m.live && typeof m.live === 'object' && !Array.isArray(m.live) && m.live.enabled === true ? {
        live: {
          enabled: true,
          observed: count(m.live.observed),
          opaqueBlocked: count(m.live.opaqueBlocked),
          failed: count(m.live.failed),
        },
      } : {}),
    }
  }
  return out
}

function safeCloneUsage(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
  try { return JSON.parse(JSON.stringify(usage), (key, value) => (FORBIDDEN_KEYS.has(key) ? undefined : value)) } catch { return null }
}

function publicProfile(profile) {
  const auth = profile?.auth
  return {
    id: token(profile?.id) || 'unknown', label: token(profile?.label) || null,
    credentialStore: token(profile?.credentialStore, 60), active: profile?.active === true,
    // SUB-11: owned = an EG-Desk-owned private login folder; false = the shared CLI login.
    owned: profile?.owned === true, status: profile?.status === 'notYet' ? 'notYet' : 'available',
    auth: {
      status: AUTH_STATUSES.has(auth?.status) ? auth.status : 'unknown',
      method: token(auth?.method, 60), account: token(auth?.account, 320), planType: token(auth?.planType, 60),
    },
    ...(profile?.owned === true && Object.hasOwn(profile, 'version') ? { version: publicVersion(profile.version) } : {}),
    ...(Object.hasOwn(profile || {}, 'models') ? { models: publicModelRows(profile.models) } : {}),
    usage: safeCloneUsage(profile?.usage),
  }
}

/**
 * One /v1/state engines[] row (design §7) rebuilt from an allow-list, so an
 * adapter cannot leak a token, credential location or executable path.
 */
export function publicEngineRow(descriptor, options = {}) {
  const { isDefault = false } = options && typeof options === 'object' ? options : {}
  const rawId = typeof descriptor?.id === 'string' && !FORBIDDEN_KEYS.has(descriptor.id) ? descriptor.id : null
  const id = rawId ? token(rawId, 60) : null
  const runtime = descriptor?.runtime
  return {
    id, label: token(descriptor?.label, 80) || id,
    status: ENGINE_STATUSES.includes(descriptor?.status) ? descriptor.status : 'offline',
    ...(token(descriptor?.statusReason, 60) ? { statusReason: token(descriptor.statusReason, 60) } : {}),
    version: publicVersion(descriptor?.version),
    // Exact experimental-schema contract (Codex Context/QA); null when not applicable.
    versionSupported: typeof descriptor?.versionSupported === 'boolean' ? descriptor.versionSupported : null,
    // SUB-13 Chat range: 'supported' (verified) | 'untested' | 'unsupported' | null (unknown).
    versionStatus: ENGINE_VERSION_STATUSES.includes(descriptor?.versionStatus) ? descriptor.versionStatus : null,
    ...(descriptor?.versionCheck === 'unfinished' ? { versionCheck: 'unfinished' } : {}),
    // The engine's CLI was found (true), not found (false) or not checked yet (null).
    installed: typeof descriptor?.installed === 'boolean' ? descriptor.installed : null,
    isDefault,
    capabilities: (Array.isArray(descriptor?.capabilities) ? descriptor.capabilities : []).filter(name => ENGINE_CAPABILITIES.includes(name)),
    profiles: (Array.isArray(descriptor?.profiles) ? descriptor.profiles : []).slice(0, 8).map(publicProfile),
    runtime: {
      residentProcesses: count(runtime?.residentProcesses),
      residentLimit: count(runtime?.residentLimit),
      idleTimeoutMs: Number.isSafeInteger(runtime?.idleTimeoutMs) && runtime.idleTimeoutMs > 0 ? runtime.idleTimeoutMs : null,
      ...(id === 'antigravity' ? publicAntigravityRuntimeTelemetry(runtime) : {}),
    },
    // Choosable models [{ id, displayName, isDefault, supportedEfforts, defaultEffort }],
    // or null when the engine has not listed them (unknown, never invented).
    models: publicModelRows(descriptor?.models),
  }
}

/**
 * SSE engine.status (design §7): check() sends { type: 'engine.status', v,
 * engines, ts } whenever the public engines[] rows differ from the last sent
 * ones (connection, sign-in or account change, model list), and nothing when
 * they are unchanged.
 */
export function createEngineStatusEmitter(options = {}) {
  const { engines, emit, v = 1, now = Date.now } = options && typeof options === 'object' ? options : {}
  const safeNow = () => {
    try { const t = now(); return Number.isFinite(t) ? t : Date.now() } catch { return Date.now() }
  }
  let last = null
  return {
    check() {
      let rows, text
      try {
        rows = engines()
        text = JSON.stringify(rows)
      } catch { return false }
      if (text === last) return false
      const previous = last
      last = text
      try {
        emit({ type: 'engine.status', v, engines: rows, ts: safeNow() })
      } catch (error) {
        last = previous
        throw error
      }
      return true
    },
  }
}

export const CLAUDE_ENGINE_PROFILE_ID = 'claude-default'
const CLAUDE_AUTH_STATUSES = new Set(['signedIn', 'signedOut', 'unknown'])
const STATUS_REASON = /^[A-Za-z][A-Za-z0-9_]{0,59}$/
const coreVersion = value => {
  if (typeof value !== 'string') return null
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]{1,40})?$/.exec(value)
  if (!match) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])]
  return parts.every(part => Number.isSafeInteger(part) && part >= 0) ? `${parts[0]}.${parts[1]}.${parts[2]}` : null
}

/**
 * The Claude engines[] row from the static CLI check (claude-engine-auth.mjs
 * snapshot: installed, version, versionStatus, auth) and, when the Claude
 * adapter is registered (D-S1 (b), 2026-10-24), its runtime state.
 *
 * Without `connection` the row is the listed-only form: 'decisionPending'
 * (SUB-12), no capabilities, nothing runnable. It stays for callers that list
 * Claude without running it.
 *
 * connection (claude-engine-adapter.mjs) → the real status, first match wins:
 *   disabled (adapter disposed) → offline 'notChecked' (no check yet) →
 *   notInstalled → versionUnsupported ('versionUnknown' | 'belowMinimum' |
 *   the refused system/init code, e.g. CLAUDE_CAPABILITIES_MISSING) →
 *   loginRequired (signed out) → offline 'authUnknown' (the CLI did not answer
 *   in the expected shape) → ready. A ready row carries statusReason
 *   'CLAUDE_API_KEY_DETECTED' while an API key in EG-Desk's environment waits
 *   for the user's confirmation (D-S4), so the screen can ask before sending.
 * The CLI keeps its own login (Keychain); EG-Desk never reads it (SUB-08).
 */
export function describeClaudeEngine(snapshot = {}, connection = null) {
  const { version = null, versionStatus = null, installed = null, auth = null } = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const status = CLAUDE_AUTH_STATUSES.has(auth?.status) ? auth.status : 'unknown'
  const signedIn = status === 'signedIn'
  const live = connection && typeof connection === 'object' ? connection : null
  // SUB-11: the static check ran with the active profile's login folder, so
  // its auth belongs to the active row; the other profiles are not checked.
  const validLiveProfiles = Array.isArray(live?.profiles) ? live.profiles.filter(profile => profile && typeof profile === 'object' && !Array.isArray(profile)) : []
  const choices = validLiveProfiles.some(profile => profile.active === true) ? validLiveProfiles : [{ id: CLAUDE_ENGINE_PROFILE_ID, owned: false, active: true }]
  const profiles = installed === true ? choices.map(choice => choice.active === true ? {
    id: choice.id, label: choice.owned && typeof choice.label === 'string' ? choice.label : signedIn && typeof auth.label === 'string' ? auth.label : 'Claude',
    credentialStore: choice.owned ? 'egdesk-owned' : 'claude-cli', active: true, owned: choice.owned === true, status: 'available',
    auth: {
      status,
      method: signedIn && typeof auth.method === 'string' ? auth.method : null,
      account: signedIn && typeof auth.account === 'string' ? auth.account : null,
      planType: signedIn && typeof auth.planType === 'string' ? auth.planType : null,
    },
    usage: live && live.usage && typeof live.usage === 'object' && !Array.isArray(live.usage) ? live.usage : null,
  } : {
    id: choice.id, label: typeof choice.label === 'string' ? choice.label : null, credentialStore: choice.owned ? 'egdesk-owned' : 'claude-cli',
    active: false, owned: choice.owned === true, status: 'available', auth: { status: 'unknown' }, usage: null,
  }) : []
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0
  const runtime = live
    ? {
        residentProcesses: count(live.residentProcesses),
        residentLimit: count(live.residentLimit) || 2,
        idleTimeoutMs: Number.isSafeInteger(live.idleTimeoutMs) && live.idleTimeoutMs > 0 ? live.idleTimeoutMs : 300000,
      }
    : { residentProcesses: 0, residentLimit: 2, idleTimeoutMs: 300000 }
  const base = { id: 'claude', label: 'Claude', version, versionSupported: null, versionStatus, installed: typeof installed === 'boolean' ? installed : null }
  if (!live) return { ...base, status: 'decisionPending', statusReason: 'SUB-12', capabilities: [], profiles, runtime }
  const minVersion = coreVersion(live.minVersion)
  const core = coreVersion(version)
  const below = core && minVersion ? core.split('.').map(Number).reduce((order, part, i) => order || Math.sign(part - minVersion.split('.').map(Number)[i]), 0) < 0 : versionStatus === 'unsupported'
  const gate = typeof live.gateFailure === 'string' && STATUS_REASON.test(live.gateFailure) ? live.gateFailure : null
  const [rowStatus, statusReason] =
    live.disposed === true ? ['disabled', null]
      : installed === null ? ['offline', 'notChecked']
        : installed === false ? ['notInstalled', null]
          : !core ? ['versionUnsupported', 'versionUnknown']
            : below ? ['versionUnsupported', 'belowMinimum']
              : gate ? ['versionUnsupported', gate]
                : status === 'signedOut' ? ['loginRequired', null]
                  : status !== 'signedIn' ? ['offline', 'authUnknown']
                    : ['ready', live.apiKeyEnv?.detected?.length && live.apiKeyEnv.confirmed !== true ? 'CLAUDE_API_KEY_DETECTED' : null]
  return {
    ...base, status: rowStatus, ...(statusReason ? { statusReason } : {}),
    capabilities: Array.isArray(live.capabilities) ? [...live.capabilities] : [],
    profiles, runtime,
    models: Array.isArray(live.models) ? live.models : null,
  }
}

export const ANTIGRAVITY_ENGINE_PROFILE_ID = 'antigravity-default'

/**
 * The Antigravity engines[] row from the static CLI check (`agy --version`,
 * `agy models`) and live ACP adapter state (behind EGDESK_ENGINE_ANTIGRAVITY).
 * Never exposes tokens, credential paths, or executable paths.
 */
export function describeAntigravityEngine(snapshot = {}, connection = null) {
  const { version = null, versionStatus = null, installed = null, auth = null } = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const status = CLAUDE_AUTH_STATUSES.has(auth?.status) ? auth.status : 'unknown'
  const signedIn = status === 'signedIn'
  const live = connection && typeof connection === 'object' ? connection : null
  const profiles = installed === true ? [{
    id: ANTIGRAVITY_ENGINE_PROFILE_ID,
    label: signedIn && typeof auth?.label === 'string' ? auth.label : 'Antigravity',
    credentialStore: 'antigravity-cli',
    active: true,
    owned: false,
    status: 'available',
    auth: {
      status,
      method: signedIn && typeof auth?.method === 'string' ? auth.method : null,
      account: signedIn && typeof auth?.account === 'string' ? auth.account : null,
      planType: signedIn && typeof auth?.planType === 'string' ? auth.planType : null,
    },
    usage: null,
  }] : []
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0
  const runtime = live
    ? {
        residentProcesses: count(live.residentProcesses),
        residentLimit: count(live.residentLimit) || 2,
        idleTimeoutMs: Number.isSafeInteger(live.idleTimeoutMs) && live.idleTimeoutMs > 0 ? live.idleTimeoutMs : 300000,
        ...publicAntigravityRuntimeTelemetry(live),
      }
    : { residentProcesses: 0, residentLimit: 2, idleTimeoutMs: 300000 }
  const base = { id: 'antigravity', label: 'Antigravity', version, versionSupported: null, versionStatus, installed: typeof installed === 'boolean' ? installed : null }
  if (!live) return { ...base, status: 'offline', statusReason: 'notChecked', capabilities: [], profiles, runtime, models: null }
  const minVersion = coreVersion(live.minVersion)
  const core = coreVersion(version)
  const below = core && minVersion ? core.split('.').map(Number).reduce((order, part, i) => order || Math.sign(part - minVersion.split('.').map(Number)[i]), 0) < 0 : versionStatus === 'unsupported'
  const [rowStatus, statusReason] =
    live.disposed === true ? ['disabled', null]
      : installed === null ? ['offline', 'notChecked']
        : installed === false ? ['notInstalled', null]
          : !core ? ['versionUnsupported', 'versionUnknown']
            : below ? ['versionUnsupported', 'belowMinimum']
              : status === 'signedOut' ? ['loginRequired', null]
                : status !== 'signedIn' ? ['offline', 'authUnknown']
                  : ['ready', null]
  return {
    ...base,
    status: rowStatus,
    ...(statusReason ? { statusReason } : {}),
    capabilities: Array.isArray(live.capabilities) ? [...live.capabilities] : [],
    profiles,
    runtime,
    models: Array.isArray(live.models) ? live.models : null,
  }
}

/**
 * Registered engines can run turns. Described engines only appear in
 * /v1/state. A conversation's engine is: the request's engineId, else the
 * engine it is bound to, else the default; a request naming a different
 * engine than the binding is refused, never silently switched.
 */
export class EngineRegistry {
  constructor(options = {}) {
    const { defaultEngineId = 'codex', env = undefined } = options && typeof options === 'object' ? options : {}
    this.defaultEngineId = defaultEngineId
    this.env = env
    this.runnable = new Map()
    this.listed = new Map()
  }

  register(adapter, options = {}) {
    const { env = this.env } = options && typeof options === 'object' ? options : {}
    validateEngineAdapter(adapter, env ? { env } : undefined)
    if (this.runnable.has(adapter.id) || this.listed.has(adapter.id)) throw chatError('INVALID_ENGINE_ADAPTER', `Engine ${adapter.id} is registered twice`, 500)
    this.runnable.set(adapter.id, adapter)
    return adapter
  }

  describe(descriptor, options = {}) {
    const { env = this.env } = options && typeof options === 'object' ? options : {}
    let id = null, copy = null
    try {
      id = descriptor?.id
      if (!isKnownEngineId(id, env ?? process.env) || this.runnable.has(id) || this.listed.has(id)) {
        throw chatError('INVALID_ENGINE_ADAPTER', 'Listed engine has an unknown or duplicate id', 500)
      }
      copy = { ...descriptor }
    } catch (error) {
      if (error?.code === 'INVALID_ENGINE_ADAPTER') throw error
      throw chatError('INVALID_ENGINE_ADAPTER', 'Listed engine descriptor is invalid', 500)
    }
    this.listed.set(id, copy)
  }

  // Replaces the row of an engine already listed (a new static check); it
  // never lists a new engine or turns a runnable one into a listed one.
  updateListed(descriptor) {
    let id = null, copy = null
    try {
      id = descriptor?.id
      if (!this.listed.has(id)) throw chatError('INVALID_ENGINE_ADAPTER', 'Only a listed engine can be updated', 500)
      copy = { ...descriptor }
    } catch (error) {
      if (error?.code === 'INVALID_ENGINE_ADAPTER') throw error
      throw chatError('INVALID_ENGINE_ADAPTER', 'Only a listed engine can be updated', 500)
    }
    this.listed.set(id, copy)
  }

  get(engineId) { return this.runnable.get(engineId) || null }
  has(engineId) { return this.runnable.has(engineId) }
  adapters() { return [...this.runnable.values()] }

  require(engineId) {
    const adapter = typeof engineId === 'string' ? this.runnable.get(engineId) : null
    if (adapter) return adapter
    const listed = typeof engineId === 'string' ? this.listed.get(engineId) : null
    const safeLabel = listed ? (token(listed.label, 80) || engineId) : engineId
    throw engineError('ENGINE_UNAVAILABLE', listed?.status === 'decisionPending'
      ? `${safeLabel} is listed but not connected yet; its connection method is still being decided`
      : 'The requested AI engine is not available')
  }

  resolve(options = {}) {
    const { requested = null, bound = null } = options && typeof options === 'object' ? options : {}
    if (requested != null) {
      this.require(requested)
      if (bound && bound !== requested) throw engineError('ENGINE_MISMATCH', 'This conversation runs on another AI engine; continue in a new conversation')
      return requested
    }
    return this.require(bound || this.defaultEngineId).id
  }

  assertReady(engineId) {
    const adapter = this.require(engineId)
    let ready = false
    try { ready = adapter.isReady() === true } catch { ready = false }
    if (!ready) throw engineError('ENGINE_UNAVAILABLE', `${engineId} is offline`)
    return adapter
  }

  publicEngines() {
    const rows = []
    for (const adapter of this.runnable.values()) {
      let row = null
      try {
        const descriptor = adapter.describe()
        const safeDesc = descriptor && typeof descriptor === 'object' && !Array.isArray(descriptor) ? descriptor : { status: 'offline' }
        row = publicEngineRow({ ...safeDesc, id: adapter.id }, { isDefault: adapter.id === this.defaultEngineId })
      } catch {
        row = publicEngineRow({ id: adapter.id, status: 'offline' }, { isDefault: adapter.id === this.defaultEngineId })
      }
      rows.push(row)
    }
    for (const [id, descriptor] of this.listed.entries()) {
      try {
        rows.push(publicEngineRow(descriptor, { isDefault: false }))
      } catch {
        rows.push(publicEngineRow({ id, status: 'offline' }, { isDefault: false }))
      }
    }
    return rows
  }
}
