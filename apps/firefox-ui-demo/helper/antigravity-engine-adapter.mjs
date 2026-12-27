// Google Antigravity behind the EngineAdapter contract (engine-adapter.mjs),
// gated by D2 default-on flag EGDESK_ENGINE_ANTIGRAVITY (opt out =off/0/false).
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
  ANTIGRAVITY_MODEL_FLAG,
  antigravityDefaultModelFromEnv,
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
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'

export { ANTIGRAVITY_ENGINE_ID, ANTIGRAVITY_ENGINE_PROFILE_ID, ANTIGRAVITY_MODEL_FLAG, ANTIGRAVITY_USER_MESSAGES }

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

function hasDotDotSegment(value) {
  return typeof value === 'string' && value.split(/[/\\]/).some(seg => seg === '..')
}

function isSameOrInside(candidate, root) {
  if (!candidate || !root) return false
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function hasSymlinkAncestorWithFs(dirPath, fsImpl) {
  if (fsImpl === fs) return hasSymlinkAncestorSync(dirPath)
  if (typeof dirPath !== 'string' || !dirPath || dirPath.includes('\0') || !path.isAbsolute(dirPath)) return true
  const pathImpl = /^[A-Za-z]:[\\/]/.test(dirPath) ? path.win32 : path.posix
  const cleanDir = pathImpl.resolve(dirPath)
  const root = pathImpl.parse(cleanDir).root
  const rel = cleanDir.slice(root.length)
  if (!rel) return false
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let cur = root
  for (const part of parts) {
    cur = pathImpl.join(cur, part)
    let st
    try { st = fsImpl.lstatSync(cur) } catch (err) {
      if (err?.code === 'ENOENT') break
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && (cur === '/tmp' || cur === '/var' || cur === '/etc') && st.uid === 0) {
        try { if (fsImpl.realpathSync(cur) === `/private${cur}`) continue } catch {}
      }
      return true
    }
    if (!st.isDirectory()) return true
  }
  return false
}

/**
 * Prepares a dedicated empty neutral working folder for default Antigravity
 * conversations that have no explicit project folder.
 *
 * - When `dataDir` is provided (absolute path, no `..`, no symlink segments),
 *   creates and verifies `<dataDir>/engine-folders/antigravity-empty` (mode
 *   0o700) is an empty non-symlink directory whose realpath stays inside
 *   `dataDir`. If that folder is non-empty, excluded (in use by another live
 *   session), or `isolated` is true, allocates a fresh empty sibling under
 *   `<dataDir>/engine-folders/antigravity-empty-*`.
 * - When `dataDir` is omitted, creates a fresh empty folder under validated
 *   `env.TMPDIR` or `os.tmpdir()` (rejecting `..`, symlinks, `process.cwd()`,
 *   and `os.homedir()`).
 *
 * Returns `{ path, ephemeral }` or `null` (fail closed; never returns
 * `process.cwd()` or `os.homedir()`).
 */
export function prepareAntigravityNeutralFolder({ dataDir = null, env = process.env, fsImpl = fs, excludePaths = null, isolated = false } = {}) {
  const isAbs = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0') && path.isAbsolute(value) && !hasDotDotSegment(value)
  const safeReal = target => { try { return typeof fsImpl.realpathSync === 'function' ? fsImpl.realpathSync(target) : null } catch { return null } }
  if (typeof fsImpl?.lstatSync !== 'function' || typeof fsImpl?.realpathSync !== 'function') return null

  const realCwd = safeReal(process.cwd())
  const realHome = safeReal(os.homedir())
  const excluded = new Set()
  if (excludePaths) {
    for (const item of excludePaths) {
      if (typeof item !== 'string' || !item) continue
      excluded.add(item)
      const r = safeReal(item)
      if (r) excluded.add(r)
    }
  }
  const isExcluded = (dir, realDir) => excluded.has(dir) || (realDir != null && excluded.has(realDir))

  const verifiedEmptyDir = (dir, expectedParentReal) => {
    try {
      const stat = fsImpl.lstatSync(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null
      const realDir = fsImpl.realpathSync(dir)
      if (expectedParentReal && path.dirname(realDir) !== expectedParentReal) return null
      if (realHome && realDir === realHome) return null
      if (realCwd && isSameOrInside(realDir, realCwd)) return null
      return fsImpl.readdirSync(dir).length === 0 ? { path: dir, realPath: realDir } : null
    } catch {
      return null
    }
  }

  if (dataDir !== null && dataDir !== undefined) {
    if (!isAbs(dataDir)) return null
    const cleanDataDir = path.resolve(dataDir)
    if (hasSymlinkAncestorWithFs(cleanDataDir, fsImpl)) return null
    try {
      let existingData = null
      try { existingData = fsImpl.lstatSync(cleanDataDir) } catch {}
      if (existingData && (!existingData.isDirectory() || existingData.isSymbolicLink())) return null
      if (!existingData) fsImpl.mkdirSync(cleanDataDir, { recursive: true, mode: 0o700 })
      if (hasSymlinkAncestorWithFs(cleanDataDir, fsImpl)) return null
      const dataStat = fsImpl.lstatSync(cleanDataDir)
      if (!dataStat.isDirectory() || dataStat.isSymbolicLink()) return null
      const realDataDir = fsImpl.realpathSync(cleanDataDir)
      if (path.parse(realDataDir).root === realDataDir) return null
      if (realHome && realDataDir === realHome) return null
      if (realCwd && realDataDir === realCwd) return null

      const parent = path.join(cleanDataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0])
      let existingParent = null
      try { existingParent = fsImpl.lstatSync(parent) } catch {}
      if (existingParent) {
        if (!existingParent.isDirectory() || existingParent.isSymbolicLink()) return null
      } else {
        fsImpl.mkdirSync(parent, { recursive: false, mode: 0o700 })
      }
      const parentStat = fsImpl.lstatSync(parent)
      if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) return null
      const realParent = fsImpl.realpathSync(parent)
      if (realParent !== path.join(realDataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0])) return null

      const primary = path.join(parent, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1])
      const expectedPrimaryReal = path.join(realParent, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1])
      let existingPrimary = null
      try { existingPrimary = fsImpl.lstatSync(primary) } catch {}
      if (existingPrimary) {
        if (!existingPrimary.isDirectory() || existingPrimary.isSymbolicLink()) return null
        if (fsImpl.realpathSync(primary) !== expectedPrimaryReal) return null
      }
      if (!isolated && !isExcluded(primary, expectedPrimaryReal)) {
        if (!existingPrimary) {
          fsImpl.mkdirSync(primary, { recursive: false, mode: 0o700 })
        }
        const ok = verifiedEmptyDir(primary, realParent)
        if (ok && !isExcluded(ok.path, ok.realPath)) return { path: ok.path, ephemeral: false }
      }

      const fresh = fsImpl.mkdtempSync(path.join(parent, `${ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1]}-`))
      try { fsImpl.chmodSync?.(fresh, 0o700) } catch {}
      const freshOk = verifiedEmptyDir(fresh, realParent)
      if (!freshOk) {
        try { fsImpl.rmdirSync?.(fresh) } catch {}
        return null
      }
      return { path: freshOk.path, ephemeral: true }
    } catch {
      return null
    }
  }

  const tmpEnv = typeof env?.TMPDIR === 'string' ? env.TMPDIR.trim() : ''
  if (tmpEnv && !isAbs(tmpEnv)) return null
  const rawTmpBase = tmpEnv || os.tmpdir()
  if (!isAbs(rawTmpBase)) return null
  const tmpBase = path.resolve(rawTmpBase)
  try {
    if (tmpEnv) {
      if (hasSymlinkAncestorWithFs(tmpBase, fsImpl)) return null
      let existingTmp = null
      try { existingTmp = fsImpl.lstatSync(tmpBase) } catch {}
      if (existingTmp && (!existingTmp.isDirectory() || existingTmp.isSymbolicLink())) return null
    }
    fsImpl.mkdirSync(tmpBase, { recursive: true })
    if (tmpEnv) {
      if (hasSymlinkAncestorWithFs(tmpBase, fsImpl)) return null
      const tmpStat = fsImpl.lstatSync(tmpBase)
      if (!tmpStat.isDirectory() || tmpStat.isSymbolicLink()) return null
    }
    const realTmpBase = fsImpl.realpathSync(tmpBase)
    if (path.parse(realTmpBase).root === realTmpBase) return null
    if (realHome && realTmpBase === realHome) return null
    if (realCwd && isSameOrInside(realTmpBase, realCwd)) return null
    const fresh = fsImpl.mkdtempSync(path.join(tmpBase, 'egdesk-antigravity-empty-'))
    try { fsImpl.chmodSync?.(fresh, 0o700) } catch {}
    const freshOk = verifiedEmptyDir(fresh, realTmpBase)
    if (!freshOk) {
      try { fsImpl.rmdirSync?.(fresh) } catch {}
      return null
    }
    return { path: freshOk.path, ephemeral: true }
  } catch {
    return null
  }
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const MODEL_ID = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const RPC_ID = /^antigravity:([A-Za-z0-9][A-Za-z0-9._-]{0,127}):perm:\d{1,12}$/
const MAX_RPC_COUNTER = 999_999_999_999
const DATA_IMAGE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/
const MI_CHARS = 1024 * 1024
// Five pictures of 2 MiB are 13.4 Mi characters of base64: they fit one line of 16 Mi beside the words, there and back.
const PICTURE_LIMITS = Object.freeze({ count: 5, chars: 3 * MI_CHARS, totalChars: 14 * MI_CHARS, lineChars: 16 * MI_CHARS })
const plainObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null

/** Extracts the session/thread id from an Antigravity permission rpcId, or null. */
export function antigravityRpcThreadId(rpcId) {
  const match = typeof rpcId === 'string' ? RPC_ID.exec(rpcId) : null
  return match ? match[1] : null
}

function definite(error, engineCode = null) {
  return Object.assign(error, { definite: true, ...(engineCode ? { engineCode } : {}) })
}

/** Converts EG-Desk turn input items to ACP `session/prompt` content blocks. pictures: hold them to PICTURE_LIMITS (antigravityPictures). */
export function antigravityPromptBlocks({ input, additionalContext = null } = {}, { pictures = false } = {}) {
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
  if (pictures) {
    const sizes = blocks.filter(block => block.type === 'image').map(block => block.data.length)
    if (sizes.length > PICTURE_LIMITS.count || sizes.some(size => size > PICTURE_LIMITS.chars) || sizes.reduce((sum, size) => sum + size, 0) > PICTURE_LIMITS.totalChars) {
      throw definite(chatError('CHAT_PICTURE_LIMIT', `At most ${PICTURE_LIMITS.count} pictures of 2 MiB go with one message`, 409))
    }
  }
  return blocks
}

const AGENT_LABEL = '[EG-Desk context: agent_instructions]'
/** ACP has no place for an Agent's instructions, so they go in front of the message that first needs them. */
const agentInstructionsText = instructions => instructions
  ? `${AGENT_LABEL}\nThe person chose an Agent for this conversation. These are its instructions: follow them from this message on, in place of any Agent instructions given earlier.\n\n${instructions}`
  : `${AGENT_LABEL}\nNo Agent is chosen for this conversation now. Agent instructions given earlier no longer apply.`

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
    defaultModel = antigravityDefaultModelFromEnv(env),
    resumeFallbackEnabled = isAntigravityResumeEnabled(env),
    readPriorMessages = null,
    mcpServer = null,
    mcpPreferHttp = null,
    mcpLiveStats = null,
    antigravityPictures = false,
    log = null,
    randomUUID = nodeRandomUUID,
    now: rawNow = Date.now,
    setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer },
    clearTimer = timer => clearTimeout(timer),
  } = options
  const picturesOn = antigravityPictures === true
  const now = () => {
    try {
      const t = typeof rawNow === 'function' ? Number(rawNow()) : Date.now()
      if (Number.isFinite(t)) return t
    } catch {}
    return Date.now()
  }

  const limits = { ...ANTIGRAVITY_ADAPTER_DEFAULTS }
  for (const key of Object.keys(limits)) {
    if (Number.isSafeInteger(options[key]) && options[key] > 0) limits[key] = options[key]
  }
  const isAbsolute = value => typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && !hasDotDotSegment(value)
    && (platform === 'win32' ? path.win32.isAbsolute(value) : path.posix.isAbsolute(value))
  if (defaultCwd != null && !isAbsolute(defaultCwd)) throw new TypeError('createAntigravityEngineAdapter requires an absolute defaultCwd')
  if (dataDir != null && !isAbsolute(dataDir)) throw new TypeError('createAntigravityEngineAdapter requires an absolute dataDir')

  const createdEphemeralNeutrals = new Set()
  const sinks = new Set()
  const sessions = new Map() // sessionId → session record
  const inFlightProcs = new Set() // { proc, cwd, threadId, aborted }
  // A released flight no longer references its client, but dispose must still
  // join the close until the transport has actually stopped.
  const pendingCloses = new Set()
  const resumeInFlight = new Map() // threadId → Promise
  const resumePendingCount = new Map() // threadId → active + queued resumeThread count
  const releaseEpochs = new Map() // threadId → latest releaseSeq while resumeThread is pending
  const startTurnResuming = new Set() // threadId currently invoking resumeThread from startTurn
  let releaseSeq = 0

  const safeReal = target => { try { return fs.realpathSync(target) } catch { return null } }

  function activeNeutralCwds(exceptThreadId = null) {
    const used = new Set()
    const add = dir => {
      if (typeof dir !== 'string' || !dir) return
      used.add(dir)
      const real = safeReal(dir)
      if (real) used.add(real)
    }
    for (const session of sessions.values()) {
      if (exceptThreadId && session.threadId === exceptThreadId) continue
      if (session.proc && !session.proc.exited) add(session.spec?.cwd)
    }
    for (const flight of inFlightProcs) {
      if (exceptThreadId && flight.threadId === exceptThreadId) continue
      if (flight.cwd) add(flight.cwd)
    }
    return used
  }

  function isManagedNeutralPath(dir) {
    if (!isAbsolute(dir)) return false
    if (createdEphemeralNeutrals.has(dir)) return true
    const base = path.basename(dir)
    if (/^egdesk-antigravity-empty-/.test(base)) return true
    if (dataDir != null) {
      const expectedParent = path.join(dataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0])
      if (path.dirname(dir) === expectedParent && (base === ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1] || base.startsWith(`${ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1]}-`))) {
        return true
      }
    }
    if (path.basename(path.dirname(dir)) === ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0] &&
        (base === ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1] || base.startsWith(`${ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[1]}-`))) {
      return true
    }
    return false
  }

  // Which conversation worked last in each of these folders. A folder that has files in it is opened again for that conversation only: two conversations may have begun
  // in the same empty folder, one after the other. It is kept beside the folders (never inside one), so it still holds after EG-Desk was closed and opened again.
  const ownersFile = dataDir != null ? path.join(path.resolve(dataDir), ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0], 'antigravity-folders.json') : null
  let folderOwners = null // folder → threadId
  function ownersOfFolders() {
    if (folderOwners) return folderOwners
    folderOwners = new Map()
    try {
      const info = ownersFile ? fs.lstatSync(ownersFile) : null
      if (info?.isFile() && info.size <= 1024 * 1024) {
        for (const [name, owner] of Object.entries(plainObject(JSON.parse(fs.readFileSync(ownersFile, 'utf8'))) || {})) {
          if (path.basename(name) === name && typeof owner === 'string' && SESSION_ID.test(owner)) folderOwners.set(path.join(path.dirname(ownersFile), name), owner)
        }
      }
    } catch {} // nothing known: a folder with files is opened for nobody
    return folderOwners
  }

  function rememberFolderOwner(dir, threadId) {
    if (!isManagedNeutralPath(dir)) return
    const folder = path.resolve(dir)
    const owners = ownersOfFolders()
    if (owners.get(folder) === threadId) return
    owners.set(folder, threadId)
    if (!ownersFile || path.dirname(folder) !== path.dirname(ownersFile)) return
    const saved = {}
    for (const [known, owner] of owners) {
      if (path.dirname(known) === path.dirname(ownersFile) && fs.existsSync(known)) saved[path.basename(known)] = owner
    }
    const written = `${ownersFile}.${process.pid}.tmp`
    try {
      fs.rmSync(written, { force: true })
      fs.writeFileSync(written, `${JSON.stringify(saved)}\n`, { mode: 0o600, flag: 'wx' })
      fs.renameSync(written, ownersFile)
    } catch { try { fs.rmSync(written, { force: true }) } catch {} } // it still holds until EG-Desk is closed
  }

  function validateResumeCwd(recordedCwd, { threadId = null } = {}) {
    if (!isAbsolute(recordedCwd)) return false
    const cleanRecordedCwd = path.resolve(recordedCwd)
    try {
      const stat = fs.lstatSync(cleanRecordedCwd)
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false
      const realRecorded = fs.realpathSync(cleanRecordedCwd)
      const realCwd = safeReal(process.cwd())
      const realHome = safeReal(os.homedir())
      if (realCwd && realRecorded === realCwd) return false
      if (realHome && realRecorded === realHome) return false
      if (isManagedNeutralPath(cleanRecordedCwd)) {
        const used = activeNeutralCwds(threadId)
        if (used.has(recordedCwd) || used.has(cleanRecordedCwd) || used.has(realRecorded)) return false
        if (dataDir != null) {
          const cleanDataDir = path.resolve(dataDir)
          const parent = path.join(cleanDataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0])
          if (path.dirname(cleanRecordedCwd) === parent) {
            const dataStat = fs.lstatSync(cleanDataDir)
            const parentStat = fs.lstatSync(parent)
            if (!dataStat.isDirectory() || dataStat.isSymbolicLink() || !parentStat.isDirectory() || parentStat.isSymbolicLink()) return false
            const realData = fs.realpathSync(cleanDataDir)
            const realParent = fs.realpathSync(parent)
            if (realParent !== path.join(realData, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0])) return false
            if (path.dirname(realRecorded) !== realParent) return false
          }
        }
        return fs.readdirSync(cleanRecordedCwd).length === 0 || (threadId != null && ownersOfFolders().get(cleanRecordedCwd) === threadId)
      }
      return true
    } catch {
      return false
    }
  }

  function resolvePreparedNeutralFolder({ exceptThreadId = null } = {}) {
    const excludePaths = activeNeutralCwds(exceptThreadId)
    const prepared = prepareAntigravityNeutralFolder({ dataDir, env, excludePaths })
    if (!prepared || !isAbsolute(prepared.path)) return null
    if (prepared.ephemeral) {
      createdEphemeralNeutrals.add(prepared.path)
    }
    return prepared.path
  }

  function neutralFolder({ exceptThreadId = null } = {}) {
    if (typeof resolveDefaultCwd === 'function') {
      const resolved = resolveDefaultCwd()
      return isAbsolute(resolved) ? resolved : null
    }
    if (defaultCwd != null) return null
    return resolvePreparedNeutralFolder({ exceptThreadId })
  }

  function resolveDefaultSessionCwd({ exceptThreadId = null } = {}) {
    if (typeof resolveDefaultCwd === 'function') {
      const resolved = resolveDefaultCwd()
      if (isAbsolute(resolved)) return resolved
      throw definite(chatError('ANTIGRAVITY_CWD_UNAVAILABLE', 'Antigravity neutral working folder is unavailable', 503))
    }
    if (defaultCwd != null) return defaultCwd
    const prepared = resolvePreparedNeutralFolder({ exceptThreadId })
    if (isAbsolute(prepared)) return prepared
    throw definite(chatError('ANTIGRAVITY_CWD_UNAVAILABLE', 'Antigravity neutral working folder is unavailable', 503))
  }
  let rpcCounter = 0
  let disposed = false
  let disposePromise = null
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
      enabled: Boolean(mcpServer && mcpServer.cardToolsEnabled !== false),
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
  /** The end of a turn. What EG-Desk refused by itself in it is told first, unless the turn's whole answer is that very fact (fallbackMessage, said only where Antigravity said nothing). */
  function endTurn(session, turn, ending) {
    const answerSaysIt = ending.status === 'completed' && ending.fallbackMessage === ANTIGRAVITY_USER_MESSAGES.permissionAutoDenied && !session.translator.hasSaid()
    if (turn.refused.length && !answerSaysIt) {
      deliver('notification', { method: 'egdesk/engine/refused', params: { threadId: session.threadId, turnId: turn.turnId, engineId: ANTIGRAVITY_ENGINE_ID, count: turn.refused.length, names: turn.refused.slice(0, 3) } })
    }
    for (const event of session.translator.finishTurn(ending)) deliver('notification', event)
  }
  const status = () => { try { return snapshot() || {} } catch { return {} } }
  function liveCount() {
    const live = new Set()
    for (const session of sessions.values()) {
      if (session.proc && !session.proc.exited) live.add(session.proc)
    }
    for (const flight of inFlightProcs) {
      live.add(flight.proc || flight)
    }
    return live.size
  }
  const configuredDefaultModel = typeof defaultModel === 'string' && MODEL_ID.test(defaultModel.trim())
    ? defaultModel.trim()
    : null
  const effectiveModels = () => {
    const raw = status().models || discoveredModels || null
    if (!Array.isArray(raw) || !raw.length || !configuredDefaultModel) return raw
    if (!raw.some(row => row?.id === configuredDefaultModel)) return raw
    return raw.map(row => ({ ...row, isDefault: row?.id === configuredDefaultModel }))
  }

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
    if (!session.proc || session.activeTurn || session.turnStarting || resumeInFlight.has(session.threadId) || session.proc.broker.size() > 0) return
    session.idleTimer = setTimer(() => {
      session.idleTimer = null
      if (session.proc && !session.activeTurn && !session.turnStarting && !resumeInFlight.has(session.threadId) && session.proc.broker.size() === 0) void closeProcess(session)
    }, limits.idleTimeoutMs)
  }

  const isProcUsable = proc => Boolean(
    proc && !proc.exited && (typeof proc.client?.state !== 'function' || proc.client.state() === 'ready')
  )

  // A process keeps the Board it was opened with for as long as it is open. Once it has closed, the next one is opened for the Board the request names (none: no Board).
  const isOpen = session => Boolean(session && !session.evicting && !session.closingPromise && isProcUsable(session.proc))

  // loaded is a committed subscription, independent of process liveness.
  // While loading only the flight owns its client. A crash or idle close
  // detaches without unsubscribing. Release consumes the subscription once,
  // before close callbacks or awaits can re-enter the adapter.
  function transitionThread(session, event, proc = null, flight = null) {
    switch (event) {
      case 'loading':
        assertStillUsable(flight)
        flight.proc = proc
        return
      case 'commit':
        assertStillUsable(flight)
        if (!isProcUsable(proc) || (flight ? flight.proc !== proc : session.proc !== proc)) {
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process is not available'))
        }
        if (flight) {
          flight.proc = null
          inFlightProcs.delete(flight)
        }
        session.proc = proc
        session.loaded = true
        return
      case 'detach':
        if (!proc || session.proc !== proc) return false
        session.proc = null
        return true
      case 'release': {
        const loaded = Boolean(session?.loaded)
        if (session) session.loaded = false
        return loaded ? 'unsubscribed' : 'notLoaded'
      }
      case 'turn':
        if (!session?.loaded || (!session.turnStarting && resumeInFlight.has(session.threadId))) {
          throw definite(chatError('THREAD_NOT_LOADED', 'Resume this Antigravity conversation first', 409))
        }
        if (proc && (session.proc !== proc || !isProcUsable(proc))) {
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process is not available'))
        }
        return session.proc
      default:
        throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process is not available'))
    }
  }

  async function closeProcess(session, closeOptions) {
    clearIdle(session)
    clearSettle(session)
    const proc = session.proc
    if (!transitionThread(session, 'detach', proc)) return session.closingPromise
    await closeClientOnce(proc, closeOptions, session)
  }

  // Publish the wait handle before synchronous close callbacks can re-enter.
  // Startup failure, release and finally must join, never repeat, this close.
  async function closeClientOnce(proc, closeOptions, session = null) {
    if (!proc) return
    if (proc.closingPromise) {
      releaseProcMcp(proc) // registration may have finished after the abort
      return proc.closingPromise
    }
    let finish
    const closing = new Promise(resolve => { finish = resolve })
    proc.closingPromise = closing
    pendingCloses.add(closing)
    if (session) session.closingPromise = closing
    releaseProcMcp(proc)
    try {
      await proc.client.close(closeOptions)
    } catch {} finally {
      if (session?.closingPromise === closing) session.closingPromise = null
      pendingCloses.delete(closing)
      finish()
      if (session) statusChanged()
    }
  }

  function abortProc(proc) {
    return closeClientOnce(proc, { graceMs: 0 })
  }

  function abortFlight(flight) {
    flight.aborted = true
    const proc = flight.proc
    flight.proc = null
    return abortProc(proc)
  }

  function assertStillUsable(flight = null) {
    if (disposed || flight?.aborted || !isReady()) {
      assertUsable()
      throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity became unavailable while starting'))
    }
  }

  async function claimRoom(flight, exceptSession = null) {
    const inFlightProcRefs = new Set()
    for (const entry of inFlightProcs) {
      if (entry.proc) inFlightProcRefs.add(entry.proc)
    }
    const active = [...sessions.values()].filter(entry =>
      entry !== exceptSession && entry.proc && !entry.proc.exited && !entry.evicting && !inFlightProcRefs.has(entry.proc))
    const idle = active.filter(entry => !entry.activeTurn && !entry.turnStarting && !resumeInFlight.has(entry.threadId) && entry.proc.broker.size() === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    const busyCount = (active.length - idle.length) + inFlightProcs.size
    if (busyCount >= limits.residentLimit) {
      throw definite(engineError('ENGINE_BUSY', `${limits.residentLimit} Antigravity conversations are already working; wait for one to finish`))
    }
    inFlightProcs.add(flight)
    const overflow = active.length + inFlightProcs.size - limits.residentLimit
    if (overflow <= 0) return
    const toEvict = idle.slice(0, overflow)
    for (const entry of toEvict) entry.evicting = true
    try {
      await Promise.all(toEvict.map(entry => closeProcess(entry, { graceMs: 1000 })))
    } finally {
      for (const entry of toEvict) entry.evicting = false
    }
  }

  function onProcessExit(session, proc, exitInfo) {
    proc.exited = true
    if (proc.mcpNonce) {
      try { mcpServer?.unregisterSession?.(proc.mcpNonce) } catch {}
      proc.mcpNonce = null
    }
    if (proc.broker) {
      for (const notification of proc.broker.abortAll()) deliver('notification', notification)
    }
    const isCurrentProc = transitionThread(session, 'detach', proc)
    const isTurnProc = session.activeTurn?.proc === proc
    if (isCurrentProc || !session.proc) clearIdle(session)
    if (isCurrentProc || isTurnProc) clearSettle(session)
    const turn = isTurnProc ? session.activeTurn : null
    if (turn) {
      session.activeTurn = null
      const interrupted = turn.interruptRequested === true
      const classified = interrupted ? null : classifyAntigravityError({
        ...exitInfo,
        code: exitInfo?.errorCode || 'ACP_PROCESS_EXITED',
        ...(exitInfo?.errorMessage ? { message: exitInfo.errorMessage } : {}),
      })
      if (classified?.kind === 'auth') markAuthRequired()
      endTurn(session, turn, { status: interrupted ? 'interrupted' : 'failed', error: classified })
    }
    statusChanged()
  }

  function attachHandlers(session, proc, flight = null) {
    proc.onNotification = message => {
      if (proc.exited || session.proc !== proc) return
      if (message?.method !== 'session/update') return
      if (session.replaying) return // suppress historical replay during session/load
      const activeAcpId = session.acpSessionId || session.threadId
      if (message.params?.sessionId !== undefined && message.params.sessionId !== activeAcpId) return
      for (const event of session.translator.translateUpdate(message.params)) {
        deliver('notification', event)
      }
    }
    proc.onRequest = message => {
      const method = message?.method
      const replaying = session.replaying && flight?.proc === proc
      if (proc.exited || (session.proc !== proc && !replaying)) {
        if (!proc.exited) {
          if (method === 'session/request_permission') {
            try { proc.client.respond(message.id, { outcome: { outcome: 'cancelled' } }) } catch {}
          } else {
            try { proc.client.respond(message.id, null, { code: -32601, message: `Unsupported client method: ${String(method || 'unknown')}` }) } catch {}
          }
        }
        return
      }
      if (method === 'session/request_permission') {
        const activeAcpId = session.acpSessionId || session.threadId
        if (session.replaying || (message.params?.sessionId !== undefined && message.params.sessionId !== activeAcpId)) {
          const reason = session.replaying ? 'replaying' : 'session_mismatch'
          permissionTelemetry.autoDenied++
          permissionTelemetry.lastDeniedReason = reason
          emitLog(`[egdesk-codex-bridge] antigravity permission outcome=auto_denied reason=${reason}`)
          statusChanged()
          try { proc.client.respond(message.id, { outcome: { outcome: 'cancelled' } }) } catch {}
          return
        }
        const routed = proc.broker.request(message.id, message.params, {
          turnId: session.activeTurn?.turnId ?? null,
          cwd: session.spec.cwd,
          noted: session.translator.toolInput?.(message.params?.toolCall?.toolCallId) ?? null,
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
            if (session.activeTurn) {
              const call = message.params?.toolCall
              const name = typeof call?.title === 'string' && call.title.trim() ? call.title.trim() : session.translator.toolName(call?.toolCallId)
              session.activeTurn.permissionDenialKind = 'autoDenied'
              session.activeTurn.refused.push(name ? String(name).slice(0, 200) : null)
            }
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

  async function spawnConnectedClient(cwd, sessionRef, flight = null) {
    assertStillUsable(flight)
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
      ...(picturesOn ? { limits: { ...clientOptions.limits, maxLineChars: PICTURE_LIMITS.lineChars, maxOutgoingLineChars: PICTURE_LIMITS.lineChars } } : {}),
      executablePath,
      cwd,
      env,
      onNotification: message => proc.onNotification(message),
      onRequest: message => proc.onRequest(message),
      onExit: exitInfo => {
        proc.exited = true
        releaseProcMcp(proc)
        if (sessionRef.current) onProcessExit(sessionRef.current, proc, exitInfo)
      },
    })
    try {
      if (flight) transitionThread(null, 'loading', proc, flight)
      await proc.client.start()
      assertStillUsable(flight)
    } catch (error) {
      if (flight && flight.proc === proc) flight.proc = null
      await abortProc(proc)
      if (disposed || flight?.aborted) {
        assertUsable()
        throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity became unavailable while starting'))
      }
      const classified = classifyAntigravityError(error)
      if (classified.kind === 'auth') markAuthRequired()
      throw definite(engineError(classified.kind === 'auth' ? 'ENGINE_LOGIN_REQUIRED' : 'ENGINE_UNAVAILABLE', classified.message), classified.code)
    }
    return proc
  }

  const scopeBoardId = value => (typeof value === 'string' && value.trim() ? value.trim() : null)
  const scopeRoom = value => (plainObject(value) || (typeof value === 'string' && value.trim()) ? value : null)
  const claimedScopeBoards = (params) => {
    const out = new Set()
    const direct = scopeBoardId(params?.boardId)
    if (direct) out.add(direct)
    const rs = params?.roomScope
    if (typeof rs === 'string' && rs.trim() && rs.trim() !== 'active') out.add(rs.trim())
    else if (plainObject(rs)) {
      for (const candidate of [rs.boardId, rs.board, rs.boardIds, rs.allowedBoardIds, rs.boards]) {
        if (typeof candidate === 'string' && candidate.trim()) out.add(candidate.trim())
        else if (Array.isArray(candidate) || candidate instanceof Set) {
          for (const item of candidate) if (typeof item === 'string' && item.trim()) out.add(item.trim())
        }
      }
    }
    return out
  }
  const resolveLockedSessionScope = (session, params) => {
    if (!mcpServer || mcpServer.cardToolsEnabled === false) {
      return { boardId: session?.boardId ?? null, roomScope: session?.roomScope ?? null }
    }
    const lockedBoardId = scopeBoardId(session?.boardId)
    const claimed = claimedScopeBoards(params)
    const hasUntrustedRoomScope = params?.roomScope !== undefined && params?.roomScope !== null
    if (lockedBoardId) {
      for (const candidate of claimed) {
        if (candidate !== lockedBoardId) {
          throw definite(chatError('BOARD_SCOPE_MISMATCH', 'Antigravity session is already bound to a different Board', 403))
        }
      }
      if (hasUntrustedRoomScope && !session?.roomScope) {
        throw definite(chatError('BOARD_SCOPE_MISMATCH', 'Untrusted roomScope override is not permitted on a Board-bound session', 403))
      }
      return { boardId: lockedBoardId, roomScope: session?.roomScope ?? null }
    }
    if (claimed.size > 1) {
      throw definite(chatError('BOARD_SCOPE_MISMATCH', 'Conflicting boardId values in session request', 403))
    }
    const nextBoardId = claimed.size === 1 ? [...claimed][0] : null
    const nextRoomScope = hasUntrustedRoomScope && !nextBoardId ? scopeRoom(params.roomScope) : (session?.roomScope ?? null)
    return { boardId: nextBoardId, roomScope: nextRoomScope }
  }

  const mcpBrokerOptions = () => {
    if (!mcpServer) return {}
    const opts = {}
    if (mcpServer.cardToolsEnabled !== false) opts.allowReadOnlyMcpTools = true
    if (mcpServer.singleToolMode === true) opts.allowSingleToolReadOnlyMcp = true // 임시 이름
    if (typeof mcpServer.turnOntologyEnabled === 'function') {
      opts.allowTurnOntologyRead = () => mcpServer.turnOntologyEnabled() === true
    }
    return opts
  }

  async function prepareMcpServers(proc, { threadId = null, clientThreadId = null, boardId = null, roomScope = null } = {}) {
    if (!mcpServer) return []
    await mcpServer.ensureStarted()
    // Startup may outlast this client. Never register after its last cleanup.
    if (proc.closingPromise || proc.exited || disposed) return []
    const nonce = mcpServer.registerSession({ threadId, clientThreadId, boardId, roomScope })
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
    return buildAntigravityResumeSummary(raw, picturesOn ? { pictures: true } : {})
  }

  /** The Agent as it is chosen for this message; a caller that says nothing about it changes nothing. */
  function takeInstructions(session, params) {
    if (typeof params?.developerInstructions === 'string') session.instructions = params.developerInstructions
    if (typeof params?.agentBefore === 'function') session.agentBefore = params.agentBefore
  }

  /** What has to be said about the Agent before the next message, or null: its instructions while this conversation does not have them, or that they no longer apply. */
  function agentTextDue(session) {
    if (session.instructions == null || session.instructions === session.told) return null
    if (session.instructions === '' && session.told === null && typeof session.agentBefore === 'function' && session.agentBefore() !== true) return null
    return agentInstructionsText(session.instructions)
  }

  function rememberSession(session) {
    if (sessions.size >= limits.maxSessions && !sessions.has(session.threadId)) {
      const oldest = [...sessions.values()].filter(entry => !entry.proc && !entry.starting && !entry.activeTurn && !entry.turnStarting && !resumeInFlight.has(entry.threadId))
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

  function resolveModelRequest(explicitModel, { allowDefault = false, catalog = null } = {}) {
    if (explicitModel) return { modelId: explicitModel, explicit: true }
    if (!allowDefault || !configuredDefaultModel) return { modelId: null, explicit: false }
    const rows = Array.isArray(catalog) && catalog.length > 0 ? catalog : effectiveModels()
    if (Array.isArray(rows) && rows.length > 0 && !rows.some((row) => row?.id === configuredDefaultModel)) {
      return { modelId: null, explicit: false }
    }
    return { modelId: configuredDefaultModel, explicit: false }
  }

  async function applyModelSelection({ client, sessionId, configOptions, modelId, explicit, currentModelId, flight = null, session = null, assertNotReleased = null }) {
    if (!modelId || modelId === currentModelId) return currentModelId
    try {
      await client.setModel({ sessionId, modelId, configOptions })
      if (flight) assertStillUsable(flight)
      else assertStillUsable()
      return modelId
    } catch (error) {
      assertNotReleased?.()
      if (explicit) {
        handleSetModelError(error, { flight, session })
      }
      if (disposed || flight?.aborted || !isReady()) {
        assertStillUsable(flight)
      }
      if (session) {
        session.lastUsedAt = now()
        scheduleIdle(session)
      }
      const classified = classifyAntigravityError(error)
      if (classified.kind === 'auth') {
        markAuthRequired()
        throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
      }
      if (classified.code === 'RUNTIME_LOST' || (typeof client?.state === 'function' && client.state() !== 'ready')) {
        throw definite(engineError('ENGINE_UNAVAILABLE', classified.message), classified.code)
      }
      emitLog(`[egdesk-codex-bridge] antigravity default model fallback code=${classified.code || 'MODEL_UNAVAILABLE'}`)
      return currentModelId
    }
  }

  function handleSetModelError(error, { flight = null, session = null } = {}) {
    if (disposed || flight?.aborted || !isReady()) {
      assertStillUsable(flight)
    }
    if (session) {
      session.lastUsedAt = now()
      scheduleIdle(session)
    }
    const classified = classifyAntigravityError(error)
    if (classified.kind === 'auth') {
      markAuthRequired()
      throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
    }
    throw definite(chatError(classified.kind === 'model' ? 'MODEL_UNAVAILABLE' : 'INVALID_ENGINE_OPTION', classified.message, 400), classified.code)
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
      for (const flight of [...inFlightProcs]) void abortFlight(flight)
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
      let refreshed = null
      try { refreshed = await refreshStatus({ force: true }) } catch {}
      if (runtimeAuthRequired && refreshed && typeof refreshed === 'object'
          && refreshed.auth?.status === 'signedIn'
          && refreshed.checkedAt != null && refreshed.checkedAt !== runtimeAuthCheckedAt) {
        runtimeAuthRequired = false
        runtimeAuthCheckedAt = null
      }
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
      let cwd = params?.cwd != null ? params.cwd : resolveDefaultSessionCwd()
      if (!isAbsolute(cwd)) throw definite(chatError('INVALID_CWD', 'The working folder must be an absolute path', 400))
      if (params?.cwd != null && isManagedNeutralPath(cwd)) {
        const used = activeNeutralCwds()
        const realCwd = safeReal(cwd)
        if (used.has(cwd) || (realCwd && used.has(realCwd))) {
          cwd = resolveDefaultSessionCwd()
        }
      }
      const explicitModel = checkedModel(params?.model)
      const flight = { proc: null, cwd, threadId: null, aborted: false }
      let committed = false

      try {
        await claimRoom(flight)
        assertStillUsable(flight)

        const sessionRef = { current: null }
        const proc = await spawnConnectedClient(cwd, sessionRef, flight)
        const clientThreadId = typeof params?.clientThreadId === 'string' && params.clientThreadId ? params.clientThreadId : null
        const { boardId, roomScope } = resolveLockedSessionScope(null, params)
        let mcpServers = []
        let created
        try {
          mcpServers = await prepareMcpServers(proc, { clientThreadId, boardId, roomScope })
          assertStillUsable(flight)
          created = await proc.client.newSession({ cwd, mcpServers })
          assertStillUsable(flight)
        } catch (error) {
          if (disposed || flight.aborted || !isReady()) {
            assertStillUsable(flight)
          }
          const classified = classifyAntigravityError(error)
          if (classified.kind === 'auth') markAuthRequired()
          throw definite(engineError(classified.kind === 'auth' ? 'ENGINE_LOGIN_REQUIRED' : 'ENGINE_UNAVAILABLE', classified.message), classified.code)
        }
        const sessionId = typeof created?.sessionId === 'string' && SESSION_ID.test(created.sessionId) ? created.sessionId : null
        if (!sessionId) {
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity did not return a valid sessionId'), 'ACP_INVALID_SESSION')
        }
        if (sessions.has(sessionId) || resumeInFlight.has(sessionId)) {
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity returned a duplicate sessionId'), 'ACP_SESSION_ID_COLLISION')
        }
        if (proc.mcpNonce) mcpServer?.bindSessionThread?.(proc.mcpNonce, sessionId)
        const sessionModels = modelsFromSessionResult(created)
        if (sessionModels) { discoveredModels = sessionModels; statusChanged() }
        let currentModelId = typeof created?.models?.currentModelId === 'string' ? created.models.currentModelId : null
        const configOptions = Array.isArray(created?.configOptions) ? created.configOptions : null
        const modelReq = resolveModelRequest(explicitModel, { allowDefault: true, catalog: sessionModels })
        currentModelId = await applyModelSelection({
          client: proc.client,
          sessionId,
          configOptions,
          modelId: modelReq.modelId,
          explicit: modelReq.explicit,
          currentModelId,
          flight,
        })

        assertStillUsable(flight)
        if (!isProcUsable(proc)) {
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process exited before session was ready'), 'ACP_PROCESS_EXITED')
        }
        if (sessions.has(sessionId) || resumeInFlight.has(sessionId)) {
          throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity returned a duplicate sessionId'), 'ACP_SESSION_ID_COLLISION')
        }
        proc.broker = createAntigravityPermissionBroker({
          threadId: sessionId,
          nextRpcId: () => nextRpcId(sessionId),
          now,
          ...mcpBrokerOptions(),
        })
        const session = {
          threadId: sessionId,
          acpSessionId: sessionId,
          clientThreadId,
          boardId,
          roomScope,
          spec: { cwd, model: currentModelId },
          currentModelId,
          configOptions,
          instructions: typeof params?.developerInstructions === 'string' ? params.developerInstructions : '', // the Agent's, as chosen now ('': no Agent)
          told: '', // the ones this Antigravity conversation has been given (null: EG-Desk does not know)
          loaded: false,
          replaying: false,
          evicting: false,
          closingPromise: null,
          resumeMode: 'new',
          fallbackReason: null,
          pendingResumeSummary: null,
          proc: null,
          starting: null,
          activeTurn: null,
          turnStarting: false,
          lastUsedAt: now(),
          idleTimer: null,
          settleTimer: null,
          translator: createAntigravityTranslator({ threadId: sessionId, cwd }),
        }
        transitionThread(session, 'commit', proc, flight)
        committed = true
        sessionRef.current = session
        attachHandlers(session, proc)
        rememberSession(session)
        rememberFolderOwner(cwd, sessionId)
        scheduleIdle(session)
        statusChanged()
        return { thread: { id: sessionId, cwd }, cwd, model: currentModelId }
      } finally {
        if (!committed) {
          inFlightProcs.delete(flight)
          const leaked = flight.proc
          flight.proc = null
          await abortProc(leaked)
          if (disposed && createdEphemeralNeutrals.has(cwd)) {
            try { fs.rmdirSync(cwd) } catch {}
          }
        }
      }
    },

    async resumeThread(params = {}) {
      const threadIdRaw = typeof params?.threadId === 'string' ? params.threadId.trim() : ''
      const fromStartTurn = threadIdRaw ? startTurnResuming.delete(threadIdRaw) : false
      assertUsable()
      const threadId = threadIdRaw
      if (!SESSION_ID.test(threadId)) throw definite(chatError('THREAD_NOT_FOUND', 'Invalid Antigravity session id', 404))
      const explicitModel = checkedModel(params?.model)
      const startReleaseEpoch = releaseSeq
      const assertNotReleased = () => {
        if ((releaseEpochs.get(threadId) || 0) > startReleaseEpoch) {
          throw definite(chatError('THREAD_NOT_LOADED', 'This conversation was released while resuming', 409))
        }
      }
      resumePendingCount.set(threadId, (resumePendingCount.get(threadId) || 0) + 1)

      try {
        while (resumeInFlight.has(threadId)) {
          await resumeInFlight.get(threadId).catch(() => {})
          assertNotReleased()
        }
        assertUsable()

        const runResume = async () => {
          let session = sessions.get(threadId)
          while (session?.closingPromise) {
            await session.closingPromise.catch(() => {})
            session = sessions.get(threadId)
          }
          assertStillUsable()
          assertNotReleased()
          if (session?.activeTurn || (!fromStartTurn && session?.turnStarting)) {
            throw definite(chatError('RUN_IN_PROGRESS', 'This conversation already has an active turn', 409))
          }

        let cwd = params?.cwd != null ? params.cwd : (session?.spec.cwd ?? resolveDefaultSessionCwd({ exceptThreadId: threadId }))
        if (!isAbsolute(cwd)) throw definite(chatError('INVALID_CWD', 'The working folder must be an absolute path', 400))
        if (isManagedNeutralPath(cwd) && !isProcUsable(session?.proc)) {
          if (!validateResumeCwd(cwd, { threadId })) {
            cwd = resolveDefaultSessionCwd({ exceptThreadId: threadId })
          }
        }

        const clientThreadId = typeof params?.clientThreadId === 'string' && params.clientThreadId
          ? params.clientThreadId
          : (session?.clientThreadId ?? null)
        const { boardId, roomScope } = resolveLockedSessionScope(isOpen(session) ? session : null, params)

        const allowEnvDefaultOnResume = !session?.spec?.model
        if (isOpen(session)) {
          if (clientThreadId && !session.clientThreadId) session.clientThreadId = clientThreadId
          if (boardId && !session.boardId) session.boardId = boardId
          if (roomScope && !session.roomScope) session.roomScope = roomScope
          if (session.proc.mcpNonce && (session.boardId || session.roomScope || clientThreadId)) {
            mcpServer?.bindSessionScope?.(session.proc.mcpNonce, {
              ...(session.boardId ? { boardId: session.boardId } : {}),
              ...(session.roomScope ? { roomScope: session.roomScope } : {}),
              ...(clientThreadId ? { clientThreadId } : {}),
            })
          }
          clearIdle(session)
          const modelReq = resolveModelRequest(explicitModel, { allowDefault: allowEnvDefaultOnResume })
          const nextModelId = await applyModelSelection({
            client: session.proc.client,
            sessionId: session.acpSessionId || threadId,
            configOptions: session.configOptions,
            modelId: modelReq.modelId,
            explicit: modelReq.explicit,
            currentModelId: session.currentModelId,
            session,
            assertNotReleased,
          })
          assertNotReleased()
          if (!isProcUsable(session.proc)) {
            throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process exited during session resume'), 'ACP_PROCESS_EXITED')
          }
          if (nextModelId !== session.currentModelId) {
            session.currentModelId = nextModelId
            session.spec.model = nextModelId
          }
          transitionThread(session, 'commit', session.proc)
          takeInstructions(session, params)
          session.lastUsedAt = now()
          return { thread: { id: threadId, turns: [], cwd: session.spec.cwd }, cwd: session.spec.cwd, model: session.currentModelId }
        }

        // Process was idle-closed or EG-Desk restarted: attempt official ACP
        // session/load when advertised; if EGDESK_ENGINE_ANTIGRAVITY_RESUME=on
        // and loadSession is unsupported or fails, fall back to a fresh ACP
        // session seeded with a bounded summary of prior messages on turn 1.
        const prevSessionState = session ? {
          acpSessionId: session.acpSessionId,
          clientThreadId: session.clientThreadId,
          boardId: session.boardId ?? null,
          roomScope: session.roomScope ?? null,
          cwd: session.spec.cwd,
          model: session.spec.model,
          currentModelId: session.currentModelId,
          configOptions: session.configOptions,
          instructions: session.instructions,
          told: session.told,
          resumeMode: session.resumeMode,
          fallbackReason: session.fallbackReason,
          pendingResumeSummary: session.pendingResumeSummary,
        } : null
        const flight = { proc: null, cwd, threadId, aborted: false }
        let committed = false
        let proc = null

        try {
          await claimRoom(flight, session || null)
          assertStillUsable(flight)

          const sessionRef = { current: null }
          proc = await spawnConnectedClient(cwd, sessionRef, flight)
          const targetAcpSessionId = session?.acpSessionId || threadId
          const supportsLoad = Boolean(proc.client.info()?.supportsLoadSession)

          if (!supportsLoad && !resumeFallbackEnabled) {
            emitLog('[egdesk-codex-bridge] antigravity resume mode=unavailable fallbackReason=load_session_unsupported')
            throw definite(chatError('THREAD_RESUME_UNAVAILABLE', 'This Antigravity server does not support session/load; start a new conversation', 409))
          }

          const ensureSessionRecord = (liveProc, acpSessionId, replaying) => {
            liveProc.broker = createAntigravityPermissionBroker({
              threadId,
              nextRpcId: () => nextRpcId(threadId),
              now,
              ...mcpBrokerOptions(),
            })
            if (!session) {
              session = {
                threadId,
                acpSessionId,
                clientThreadId,
                boardId,
                roomScope,
                spec: { cwd, model: explicitModel },
                currentModelId: explicitModel,
                configOptions: null,
                instructions: null,
                told: null,
                loaded: false,
                replaying,
                evicting: false,
                closingPromise: null,
                resumeMode: 'session_load',
                fallbackReason: null,
                pendingResumeSummary: null,
                proc: null,
                starting: null,
                activeTurn: null,
                turnStarting: false,
                lastUsedAt: now(),
                idleTimer: null,
                settleTimer: null,
                translator: createAntigravityTranslator({ threadId, cwd }),
              }
            } else {
              session.acpSessionId = acpSessionId
              if (clientThreadId && !session.clientThreadId) session.clientThreadId = clientThreadId
              session.boardId = boardId
              session.roomScope = roomScope
              session.replaying = replaying
              session.spec.cwd = cwd
            }
            sessionRef.current = session
            attachHandlers(session, liveProc, flight)
          }

          let mcpServers = []
          try {
            mcpServers = await prepareMcpServers(proc, { threadId, clientThreadId, boardId, roomScope })
            assertStillUsable(flight)
          } catch (error) {
            if (disposed || flight.aborted || !isReady()) {
              assertStillUsable(flight)
            }
            throw definite(engineError('ENGINE_UNAVAILABLE', 'Failed to start local EG-Desk card MCP server'), 'ANTIGRAVITY_MCP_START_FAILED')
          }

          let fallbackReason = supportsLoad ? null : 'load_session_unsupported'
          let loadSucceeded = false
          if (supportsLoad) {
            ensureSessionRecord(proc, targetAcpSessionId, true)
            try {
              const loaded = await proc.client.loadSession({ sessionId: targetAcpSessionId, cwd, mcpServers })
              assertStillUsable(flight)
              const sessionModels = modelsFromSessionResult(loaded)
              if (sessionModels) { discoveredModels = sessionModels; statusChanged() }
              if (typeof loaded?.models?.currentModelId === 'string') session.currentModelId = loaded.models.currentModelId
              if (Array.isArray(loaded?.configOptions)) session.configOptions = loaded.configOptions
              loadSucceeded = true
            } catch (error) {
              session.replaying = false
              if (disposed || flight.aborted || !isReady()) {
                assertStillUsable(flight)
              }
              const classified = classifyAntigravityError(error)
              if (classified.kind === 'auth') {
                markAuthRequired()
                throw definite(engineError('ENGINE_LOGIN_REQUIRED', classified.message), classified.code)
              }
              if (!resumeFallbackEnabled) {
                emitLog('[egdesk-codex-bridge] antigravity resume mode=unavailable fallbackReason=load_session_failed')
                throw definite(chatError('THREAD_RESUME_UNAVAILABLE', 'Antigravity 세션을 다시 불러올 수 없습니다. 새 대화에서 이어가 주세요.', 409), classified.code)
              }
              fallbackReason = 'load_session_failed'
            } finally {
              if (session) session.replaying = false
            }
            if (loadSucceeded) {
              const modelReq = resolveModelRequest(explicitModel, { allowDefault: allowEnvDefaultOnResume })
              session.currentModelId = await applyModelSelection({
                client: proc.client,
                sessionId: targetAcpSessionId,
                configOptions: session.configOptions,
                modelId: modelReq.modelId,
                explicit: modelReq.explicit,
                currentModelId: session.currentModelId,
                flight,
              })
              session.spec.model = session.currentModelId
              session.resumeMode = 'session_load'
              session.fallbackReason = null
              session.pendingResumeSummary = null
            }
          }

          if (fallbackReason) {
            if (proc.exited || proc.client.state() !== 'ready') {
              flight.proc = null
              await abortProc(proc)
              assertStillUsable(flight)
              proc = await spawnConnectedClient(cwd, sessionRef, flight)
              try {
                mcpServers = await prepareMcpServers(proc, { threadId, clientThreadId, boardId, roomScope })
                assertStillUsable(flight)
              } catch (error) {
                if (disposed || flight.aborted || !isReady()) {
                  assertStillUsable(flight)
                }
                throw definite(engineError('ENGINE_UNAVAILABLE', 'Failed to start local EG-Desk card MCP server'), 'ANTIGRAVITY_MCP_START_FAILED')
              }
            }
            let created
            try {
              created = await proc.client.newSession({ cwd, mcpServers })
              assertStillUsable(flight)
            } catch (error) {
              if (disposed || flight.aborted || !isReady()) {
                assertStillUsable(flight)
              }
              const classified = classifyAntigravityError(error)
              if (classified.kind === 'auth') markAuthRequired()
              throw definite(engineError(classified.kind === 'auth' ? 'ENGINE_LOGIN_REQUIRED' : 'ENGINE_UNAVAILABLE', classified.message), classified.code)
            }
            const newSessionId = typeof created?.sessionId === 'string' && SESSION_ID.test(created.sessionId) ? created.sessionId : null
            if (!newSessionId) {
              throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity did not return a valid sessionId'), 'ACP_INVALID_SESSION')
            }
            ensureSessionRecord(proc, newSessionId, false)
            if (proc.mcpNonce) mcpServer?.bindSessionThread?.(proc.mcpNonce, threadId)
            const sessionModels = modelsFromSessionResult(created)
            if (sessionModels) { discoveredModels = sessionModels; statusChanged() }
            session.currentModelId = typeof created?.models?.currentModelId === 'string' ? created.models.currentModelId : session.currentModelId
            session.configOptions = Array.isArray(created?.configOptions) ? created.configOptions : null
            const modelReq = resolveModelRequest(explicitModel, { allowDefault: allowEnvDefaultOnResume, catalog: sessionModels })
            session.currentModelId = await applyModelSelection({
              client: proc.client,
              sessionId: newSessionId,
              configOptions: session.configOptions,
              modelId: modelReq.modelId,
              explicit: modelReq.explicit,
              currentModelId: session.currentModelId,
              flight,
            })
            session.spec.model = session.currentModelId
            session.told = '' // begun anew: nothing has been given to it yet
            session.resumeMode = 'summary_fallback'
            session.fallbackReason = fallbackReason
            session.pendingResumeSummary = await resolvePriorSummary(params, session)
            assertStillUsable(flight)
          }

          assertStillUsable(flight)
          assertNotReleased()
          if (!isProcUsable(proc)) {
            throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process exited before session was ready'), 'ACP_PROCESS_EXITED')
          }
          transitionThread(session, 'commit', proc, flight)
          committed = true
          takeInstructions(session, params)
          rememberSession(session)
          rememberFolderOwner(session.spec.cwd, threadId)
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
        } finally {
          if (!committed) {
            inFlightProcs.delete(flight)
            const leaked = flight.proc || proc
            flight.proc = null
            if (session && prevSessionState) {
              session.acpSessionId = prevSessionState.acpSessionId
              session.clientThreadId = prevSessionState.clientThreadId
              session.boardId = prevSessionState.boardId
              session.roomScope = prevSessionState.roomScope
              session.replaying = false
              session.spec.cwd = prevSessionState.cwd
              session.spec.model = prevSessionState.model
              session.currentModelId = prevSessionState.currentModelId
              session.configOptions = prevSessionState.configOptions
              session.instructions = prevSessionState.instructions
              session.told = prevSessionState.told
              session.resumeMode = prevSessionState.resumeMode
              session.fallbackReason = prevSessionState.fallbackReason
              session.pendingResumeSummary = prevSessionState.pendingResumeSummary
            }
            await abortProc(leaked)
            if (disposed && createdEphemeralNeutrals.has(cwd)) {
              try { fs.rmdirSync(cwd) } catch {}
            }
          }
        }
      }

        const promise = runResume()
        resumeInFlight.set(threadId, promise)
        try {
          return await promise
        } finally {
          if (resumeInFlight.get(threadId) === promise) {
            resumeInFlight.delete(threadId)
          }
          const s = sessions.get(threadId)
          if (
            s
            && (releaseEpochs.get(threadId) || 0) <= startReleaseEpoch
            && isProcUsable(s.proc)
            && !s.activeTurn
            && !s.turnStarting
            && !s.idleTimer
            && !disposed
            && isReady()
          ) {
            scheduleIdle(s)
          }
        }
      } finally {
        const remaining = (resumePendingCount.get(threadId) || 1) - 1
        if (remaining <= 0) {
          resumePendingCount.delete(threadId)
          releaseEpochs.delete(threadId)
        } else {
          resumePendingCount.set(threadId, remaining)
        }
      }
    },

    async releaseThread(threadId) {
      if (typeof threadId !== 'string' || !threadId) return { status: 'notLoaded' }
      const session = sessions.get(threadId)
      const status = transitionThread(session, 'release')
      // Capture the old generation before invoking any close callbacks. Never
      // read back a replacement session or wait on a post-release resume.
      const pending = resumeInFlight.get(threadId)
      const flights = [...inFlightProcs].filter(flight => flight.threadId === threadId)
      if (resumePendingCount.has(threadId)) releaseEpochs.set(threadId, ++releaseSeq)
      await Promise.all([
        session && closeProcess(session),
        ...flights.map(abortFlight),
        pending?.catch(() => {}),
      ])
      return { status }
    },

    async startTurn(params = {}) {
      assertUsable()
      const threadId = typeof params?.threadId === 'string' ? params.threadId : ''
      const session = sessions.get(threadId)
      transitionThread(session, 'turn')
      if (session.activeTurn || session.turnStarting) throw definite(chatError('RUN_IN_PROGRESS', 'This conversation already has an active turn', 409))
      const basePrompt = antigravityPromptBlocks(params, { pictures: picturesOn })
      const withPictures = picturesOn && basePrompt.some(block => block.type === 'image')
      const requestedModel = checkedModel(params?.model)
      const clientThreadId = typeof params?.clientThreadId === 'string' && params.clientThreadId
        ? params.clientThreadId
        : session.clientThreadId
      const excludeLocalMessageId = typeof params?.excludeLocalMessageId === 'string' && params.excludeLocalMessageId
        ? params.excludeLocalMessageId
        : null
      const open = isOpen(session)
      const { boardId, roomScope } = resolveLockedSessionScope(open ? session : null, params)
      if (clientThreadId && !session.clientThreadId) session.clientThreadId = clientThreadId
      if (open && boardId && !session.boardId) session.boardId = boardId
      if (open && roomScope && !session.roomScope) session.roomScope = roomScope

      session.turnStarting = true
      try {
        if (!open) {
          if (session.closingPromise) await session.closingPromise.catch(() => {})
          assertStillUsable()
          transitionThread(session, 'turn')
          startTurnResuming.add(threadId)
          try {
            await this.resumeThread({
              threadId,
              cwd: params?.cwd ?? session.spec.cwd,
              model: requestedModel ?? session.spec.model,
              ...(clientThreadId ? { clientThreadId } : {}),
              ...(excludeLocalMessageId ? { excludeLocalMessageId } : {}),
              ...(boardId ? { boardId } : {}),
              ...(roomScope ? { roomScope } : {}),
            })
          } finally {
            startTurnResuming.delete(threadId)
          }
          assertStillUsable()
        }
        const proc = transitionThread(session, 'turn')
        if (!isProcUsable(proc)) throw definite(engineError('ENGINE_UNAVAILABLE', 'Antigravity process is not available'))
        // Before anything of this message is sent: the runtime then gives the message and its pictures back, and counts none of them.
        if (withPictures && proc.client.info?.()?.supportsPromptImage !== true) throw definite(chatError('CHAT_PICTURE_ENGINE', 'This Antigravity connection does not take pictures', 409))
        if (proc.mcpNonce && (session.boardId || session.roomScope || clientThreadId)) {
          mcpServer?.bindSessionScope?.(proc.mcpNonce, {
            ...(session.boardId ? { boardId: session.boardId } : {}),
            ...(session.roomScope ? { roomScope: session.roomScope } : {}),
            ...(clientThreadId ? { clientThreadId } : {}),
          })
        }
        const acpSessionId = session.acpSessionId || threadId

        clearIdle(session)
        if (requestedModel && requestedModel !== session.currentModelId) {
          try {
            await proc.client.setModel({ sessionId: acpSessionId, modelId: requestedModel, configOptions: session.configOptions })
            assertStillUsable()
          } catch (error) {
            session.turnStarting = false
            handleSetModelError(error, { session })
          }
        }
        transitionThread(session, 'turn', proc)
        if (requestedModel && requestedModel !== session.currentModelId) {
          session.currentModelId = requestedModel
          session.spec.model = requestedModel
        }

        const agentText = agentTextDue(session)
        const prompt = [...[agentText, session.pendingResumeSummary].filter(Boolean).map(text => ({ type: 'text', text })), ...basePrompt]
        session.pendingResumeSummary = null
        if (session.instructions != null) session.told = session.instructions

        const turnId = String(randomUUID()).toLowerCase()
        const turn = { turnId, proc, interruptRequested: false, permissionDenialKind: null, refused: [] }
        session.activeTurn = turn
        session.lastUsedAt = now()
        if (proc.mcpNonce) mcpServer?.bindSessionTurn?.(proc.mcpNonce, turnId)

        const started = session.translator.beginTurn(turnId)
        for (const event of started) deliver('notification', event)

        // Fire `session/prompt` asynchronously while streaming `session/update`.
        let promptPromise
        try {
          // Notification sinks can release synchronously from turn/started.
          transitionThread(session, 'turn', proc)
          promptPromise = Promise.resolve(proc.client.prompt({ sessionId: acpSessionId, prompt }))
        } catch (syncError) {
          promptPromise = Promise.reject(syncError)
        }
        void promptPromise.then(result => {
          if (session.activeTurn !== turn) return
          session.activeTurn = null
          if (proc.mcpNonce) mcpServer?.clearSessionTurn?.(proc.mcpNonce, turn.turnId)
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
          endTurn(session, turn, { status: cancelled ? 'interrupted' : 'completed', fallbackMessage })
          scheduleIdle(session)
        }, error => {
          if (agentText) session.told = null // it may not have been taken in: said again with the next message
          if (session.activeTurn !== turn) return
          session.activeTurn = null
          if (proc.mcpNonce) mcpServer?.clearSessionTurn?.(proc.mcpNonce, turn.turnId)
          session.lastUsedAt = now()
          clearSettle(session)
          if (proc.broker.size() > 0) {
            for (const notification of proc.broker.abortAll()) deliver('notification', notification)
          }
          if (turn.interruptRequested) {
            endTurn(session, turn, { status: 'interrupted' })
            scheduleIdle(session)
            return
          }
          const classified = classifyAntigravityError(error, { pictures: withPictures })
          if (classified.kind === 'auth') markAuthRequired()
          endTurn(session, turn, { status: 'failed', error: classified })
          scheduleIdle(session)
        })

        return { turn: { id: turnId, status: 'inProgress', items: [] } }
      } finally {
        session.turnStarting = false
        if (!session.activeTurn && !session.idleTimer && isProcUsable(session.proc) && !disposed && isReady()) {
          scheduleIdle(session)
        }
      }
    },

    async interruptTurn(threadId, turnId) {
      const session = typeof threadId === 'string' ? sessions.get(threadId) : null
      const turn = session?.activeTurn
      if (!turn || (turnId != null && turn.turnId !== turnId)) return {}
      turn.interruptRequested = true
      const proc = session.proc
      if (proc?.mcpNonce) mcpServer?.clearSessionTurn?.(proc.mcpNonce, turn.turnId)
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
      } catch {
        if (answer.resolvedNotification) deliver('notification', answer.resolvedNotification)
        if (!session.activeTurn) scheduleIdle(session)
        statusChanged()
        return false
      }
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

    dispose() {
      if (disposePromise) return disposePromise
      disposed = true
      disposePromise = (async () => {
        await Promise.all([
          ...[...sessions.values()].map(session => closeProcess(session, { graceMs: 0 })),
          ...[...inFlightProcs].map(abortFlight),
          ...pendingCloses,
        ])
        if (lastReady) deliver('connection', { ready: false })
        lastReady = false
        for (const dir of createdEphemeralNeutrals) {
          try { fs.rmdirSync(dir) } catch {}
        }
        createdEphemeralNeutrals.clear()
        sinks.clear()
        statusChanged()
      })()
      return disposePromise
    },

    neutralFolder,
    validateResumeCwd,
    /** The Board an open process reads cards for; null when none is open or it was opened for no Board. */
    openBoardId: threadId => { const session = sessions.get(threadId); return isOpen(session) ? session.boardId ?? null : null },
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
