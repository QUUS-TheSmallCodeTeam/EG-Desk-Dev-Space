import { createEGDeskFileService, FileSurfaceError } from './egdesk-file-service.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { openEGDeskProjectStore, projectReconnectState, suggestProjectScripts, PROJECT_LIMITS } from './egdesk-project-store.mjs'
import { sameProjectFolder } from './egdesk-project-identity.mjs'
import { isProtectedFilePath } from './egdesk-protected-path.mjs'
import { guardBridgeRequest, sendJson } from './codex-bridge-http.mjs'
import { publicText, verifyLocalFile } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'

// git/* and search/contents are read-only. They take the opaque rootId or a
// changeId from gitChanges; the helper resolves the verified root path itself.
// 2-X (D-X1·X2·X3·X6): drafts/save-original and review/* are the only routes
// that write an original file; projects/* attach a Board folder through a
// picker selection only; resolve maps a printed path to a handle in a root.
export const EGDESK_FILE_ENDPOINTS = Object.freeze({
  openPickerChannel: '/v1/files/picker/channel',
  beginPicker: '/v1/files/picker/begin',
  completePicker: '/v1/files/picker/complete',
  registerRoot: '/v1/files/roots',
  releaseRoot: '/v1/files/roots/release',
  listDirectory: '/v1/files/list',
  search: '/v1/files/search',
  searchContents: '/v1/files/search/contents',
  readFile: '/v1/files/read',
  createDraft: '/v1/files/drafts/create',
  readDraft: '/v1/files/drafts/read',
  updateDraft: '/v1/files/drafts/update',
  saveDraft: '/v1/files/drafts/save',
  diffDraft: '/v1/files/drafts/diff',
  sourceStatus: '/v1/files/drafts/source-status',
  reconnectDraft: '/v1/files/drafts/reconnect',
  saveAs: '/v1/files/save-as',
  gitStatus: '/v1/files/git/status',
  gitChanges: '/v1/files/git/changes',
  gitFileDiff: '/v1/files/git/diff',
  resolvePath: '/v1/files/resolve',
  saveOriginal: '/v1/files/drafts/save-original',
  revertReviewed: '/v1/files/review/revert',
  deleteCreated: '/v1/files/review/delete-created',
  attachProject: '/v1/files/projects/attach',
  openProject: '/v1/files/projects/open',
  inheritRoomProject: '/v1/files/projects/inherit',
  readRoomProjectDefault: '/v1/files/projects/room-default',
  saveRoomProjectDefault: '/v1/files/projects/room-default/save',
  detachProject: '/v1/files/projects/detach',
  setProjectScripts: '/v1/files/projects/scripts',
  suggestProjectScripts: '/v1/files/projects/script-suggestions',
  // Projects given to an Agent: only with agentProjects (below), else unknown.
  entrustProject: '/v1/files/projects/entrust',
  withdrawProject: '/v1/files/projects/withdraw',
  renameProject: '/v1/files/projects/rename',
  listAgentProjects: '/v1/files/projects/agent',
  listProjects: '/v1/files/projects/list',
  bindAgentProjectRoom: '/v1/files/projects/bind-room',
})
const OPERATIONS = new Map(Object.entries(EGDESK_FILE_ENDPOINTS).map(([name, route]) => [route, name]))
const FIELDS = Object.freeze({
  openPickerChannel: [], beginPicker: ['purpose'], completePicker: ['requestId', 'absolutePath', 'cancelled', 'clientThreadId', 'attachmentId'],
  registerRoot: ['selectionId'], releaseRoot: ['rootId'], listDirectory: ['directoryId', 'limit', 'cursor', 'handles'],
  search: ['rootId', 'query', 'limit', 'maxVisits', 'maxDepth', 'includeIgnored'], readFile: ['fileId', 'unlessStamp'],
  searchContents: ['rootId', 'query', 'limit', 'caseSensitive'],
  gitStatus: ['rootId'], gitChanges: ['rootId', 'scope'], gitFileDiff: ['changeId'],
  createDraft: ['fileId', 'replaces', 'expectedHead', 'operationId', 'copyOf'], readDraft: ['draftId'],
  updateDraft: ['draftId', 'expectedHead', 'text', 'operationId', 'openedAs'],
  saveDraft: ['draftId', 'expectedHead', 'bufferRevision', 'operationId'],
  diffDraft: ['draftId'], sourceStatus: ['draftId'],
  reconnectDraft: ['draftId', 'expectedHead', 'fileId', 'operationId'],
  saveAs: ['draftId', 'expectedHead', 'directoryId', 'fileName', 'operationId'],
  resolvePath: ['rootId', 'path'],
  saveOriginal: ['draftId', 'expectedHead', 'bufferRevision', 'operationId', 'expectedSourceHash'],
  revertReviewed: ['fileId', 'expectedSha256', 'text', 'operationId'],
  deleteCreated: ['fileId', 'expectedSha256', 'operationId'],
  attachProject: ['boardId', 'roomId', 'selectionId', 'title'],
  openProject: ['boardId', 'roomId', 'expectedProjectId', 'expectedRootId'],
  inheritRoomProject: ['roomId'],
  readRoomProjectDefault: ['roomId'],
  saveRoomProjectDefault: ['roomId', 'boardId', 'expectedProjectId', 'expectedRootId'],
  detachProject: ['boardId'],
  setProjectScripts: ['projectId', 'scripts'],
  suggestProjectScripts: ['projectId'],
  entrustProject: ['agentId', 'projectId', 'selectionId', 'title'], withdrawProject: ['agentId', 'projectId'], renameProject: ['projectId', 'title'],
  listAgentProjects: ['agentId'], listProjects: [], bindAgentProjectRoom: ['agentId', 'projectId', 'roomId'],
})
// Flag EGDESK_AGENT_PROJECTS (default off). The list of conversations by Agent is where projects are given, so without that one there is nothing to give them in.
export const agentProjectsOn = (env = process.env) => env.EGDESK_AGENT_CHAT_LIST === 'on' && env.EGDESK_AGENT_PROJECTS === 'on'
// Flag EGDESK_AGENT_MULTI_SEARCH (provisional name, default off): the same words to several projects at once, and the search through all talk with an Agent. Only with the two flags above: both work on the projects given there.
export const agentMultiSearchOn = (env = process.env) => agentProjectsOn(env) && env.EGDESK_AGENT_MULTI_SEARCH === 'on'
// One place for a conversation on the right (docs/design/EGDESK_SIDE_AGENT_CHAT.md, 5). The screen only; default off, and off without the two switches before it.
export const agentSidePlaceOn = (env = process.env) => agentProjectsOn(env) && env.EGDESK_AGENT_SIDE_PLACE === 'on'
const AGENT_PROJECT_OPERATIONS = new Set(['entrustProject', 'withdrawProject', 'renameProject', 'listAgentProjects', 'listProjects', 'bindAgentProjectRoom'])
const PROJECT_OPERATIONS = new Set(['attachProject', 'openProject', 'inheritRoomProject', 'readRoomProjectDefault', 'saveRoomProjectDefault', 'detachProject', 'setProjectScripts', 'suggestProjectScripts'])
const TEXT_OPERATIONS = new Set(['updateDraft', 'revertReviewed'])
const SMALL_BODY_BYTES = 64 * 1024
const TEXT_BODY_BYTES = 18 * 1024 * 1024
const error = (code, message, status = 400) => Object.assign(new Error(message), { code, httpStatus: status })
const scopedOwner = ownerScope => {
  if (typeof ownerScope !== 'string' || !ownerScope || ownerScope.length > 512) throw error('OWNER_SCOPE_REQUIRED', 'Authenticated owner scope is required', 403)
  return ownerScope
}

function normalizePickerDirectoryPath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || raw.includes('\0') || !path.isAbsolute(raw)) return null
  if (raw === '/' || /^[A-Za-z]:[\\/]$/.test(raw)) return raw
  const stripped = raw.replace(/[\\/]+$/, '')
  return stripped || '/'
}

// What a picked chat file is, read here and not taken from the caller: the
// regular file itself (never a link to one, nor a file with a second name,
// which may be a protected one kept elsewhere), its dev/ino and its bytes. A
// file over the capture limit has no hash; the capture refuses it by its size.
// This tells which file was named over the picker channel. It cannot tell that
// a person named it: any local program that opens that channel can do the same.
const PICKED_FILE_MS = 60 * 60_000
const PICKED_FILE_HASH_BYTES = 32 * 1024 * 1024
async function pickedFileIdentity(raw) {
  const canonical = await verifyLocalFile(raw)
  if (!canonical) return null
  try { return (await fs.lstat(raw)).isFile() ? await contentIdentity(canonical, { oneName: true }) : null } catch { return null }
}
// oneName: a file with a second name is none. null: it cannot be opened.
async function contentIdentity(canonical, { oneName = false } = {}) {
  let handle
  try {
    handle = await fs.open(canonical, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_NONBLOCK || 0))
    const info = await handle.stat({ bigint: true })
    if (!info.isFile() || (oneName && info.nlink > 1n)) return null
    const sha256 = info.size > BigInt(PICKED_FILE_HASH_BYTES) ? null : createHash('sha256').update(await handle.readFile()).digest('hex')
    return Object.freeze({ path: canonical, dev: String(info.dev), ino: String(info.ino), sha256 })
  } catch { return null }
  finally { await handle?.close().catch(() => {}) }
}

function responseError(cause) {
  const code = typeof cause?.code === 'string' && cause.code ? cause.code : 'FILE_SERVICE_ERROR'
  const explicitStatus = Number.isInteger(cause?.httpStatus) && cause.httpStatus >= 400 && cause.httpStatus <= 599 ? cause.httpStatus : null
  const conflicts = new Set(['DRAFT_CONFLICT', 'BUFFER_CONFLICT', 'TARGET_EXISTS', 'ROOT_CHANGED', 'RESOURCE_CHANGED', 'DRAFT_EXISTS', 'SOURCE_RECONNECT_CONFLICT', 'SOURCE_CHANGED', 'SOURCE_RECONNECT_REQUIRED', 'ORIGINAL_HARD_LINKED', 'PROJECT_RECONNECT_REQUIRED', 'PROJECT_WITHDRAWN', 'ROOM_PROJECT_CONFLICT'])
  const missing = new Set(['UNKNOWN_ROOT', 'UNKNOWN_RESOURCE', 'UNKNOWN_DRAFT', 'UNKNOWN_CHANGE', 'RESOURCE_UNAVAILABLE', 'ROOT_UNAVAILABLE', 'UNKNOWN_PROJECT'])
  const unavailable = new Set(['SAVE_AS_UNAVAILABLE', 'SOURCE_MUTATION_UNAVAILABLE', 'DISK_NOT_ANSWERING'])
  const large = new Set(['FILE_TOO_LARGE', 'DIRECTORY_TOO_LARGE', 'BODY_TOO_LARGE'])
  const saveFailures = new Set(['SAVE_AS_INCOMPLETE', 'SAVE_AS_UNCERTAIN', 'SAVE_AS_FAILED', 'SAVE_UNCERTAIN', 'SAVE_FAILED'])
  const gitFailures = { GIT_UNAVAILABLE: 503, GIT_TIMEOUT: 504, GIT_FAILED: 500 }
  const known = cause instanceof FileSurfaceError || explicitStatus !== null || conflicts.has(code) || missing.has(code) || large.has(code)
  const status = explicitStatus || (conflicts.has(code) ? 409 : missing.has(code) ? 404 : large.has(code) ? 413 : unavailable.has(code) ? 503 : saveFailures.has(code) ? 500 : code === 'UNSUPPORTED_EDIT' ? 415 : Object.hasOwn(gitFailures, code) && cause instanceof FileSurfaceError ? gitFailures[code] : cause instanceof FileSurfaceError ? 400 : 500)
  const publicMessage = known ? (publicText(extractErrorText(cause), 2000) || 'The file operation could not be completed') : 'The file operation could not be completed'
  return { status, body: { ok: false, code: known ? code : 'FILE_SERVICE_ERROR', error: publicMessage, ...(cause instanceof FileSurfaceError ? { details: cause.details } : {}) } }
}

/** Route-specific bounded JSON reader; invoke this before the bridge's 64 KiB reader. */
export async function readEGDeskFileBody(req, operation) {
  const maximum = TEXT_OPERATIONS.has(operation) ? TEXT_BODY_BYTES : SMALL_BODY_BYTES
  const declaredLength = req?.headers?.['content-length']
  if (typeof declaredLength === 'string' && /^\d+$/.test(declaredLength.trim())) {
    const parsedLength = Number(declaredLength.trim())
    if (!Number.isSafeInteger(parsedLength) || parsedLength > maximum) {
      throw error('BODY_TOO_LARGE', 'File request exceeds its bounded size limit', 413)
    }
  }
  const rawContentType = req?.headers?.['content-type']
  const isJsonContentType = typeof rawContentType === 'string' && /^application\/json(?:\s*;|$)/i.test(rawContentType)
  const chunks = []
  let size = 0
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part)
    size += chunk.length
    if (size > maximum) throw error('BODY_TOO_LARGE', 'File request exceeds its bounded size limit', 413)
    if (size > 0 && !isJsonContentType) throw error('CONTENT_TYPE', 'Expected application/json', 415)
    chunks.push(chunk)
  }
  if (!size) return {}
  if (!isJsonContentType) throw error('CONTENT_TYPE', 'Expected application/json', 415)
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))) }
  catch { throw error('INVALID_JSON', 'Expected a JSON object') }
}

function checkedBody(operation, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || ![Object.prototype, null].includes(Object.getPrototypeOf(body))) throw error('INVALID_JSON', 'Expected a JSON object')
  const allowed = new Set(FIELDS[operation])
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw error('UNEXPECTED_FIELD', `Field is not allowed: ${key}`)
  if (Buffer.byteLength(JSON.stringify(body)) > (TEXT_OPERATIONS.has(operation) ? TEXT_BODY_BYTES : SMALL_BODY_BYTES)) throw error('BODY_TOO_LARGE', 'File request exceeds its bounded size limit', 413)
  for (const key of ['requestId', 'selectionId', 'rootId', 'directoryId', 'fileId', 'draftId', 'expectedHead', 'operationId', 'changeId', 'boardId', 'roomId', 'agentId', 'projectId', 'expectedSha256', 'expectedSourceHash', 'clientThreadId', 'attachmentId']) {
    if (Object.hasOwn(body, key) && (typeof body[key] !== 'string' || !body[key] || body[key].length > 512 || body[key].includes('\0'))) throw error('INVALID_ID', `Invalid ${key}`)
  }
  if (Object.hasOwn(body, 'path') && (typeof body.path !== 'string' || !body.path || body.path.length > 4096 || body.path.includes('\0'))) throw error('INVALID_PATH', 'Invalid path')
  if (Object.hasOwn(body, 'title') && body.title != null && (typeof body.title !== 'string' || body.title.length > PROJECT_LIMITS.maxTitleChars)) throw error('INVALID_PROJECT_REQUEST', 'Invalid project title')
  if (Object.hasOwn(body, 'scripts') && (!Array.isArray(body.scripts) || body.scripts.length > PROJECT_LIMITS.maxScripts)) throw error('INVALID_PROJECT_SCRIPT', 'Invalid project commands')
  if (operation === 'readRoomProjectDefault' || operation === 'saveRoomProjectDefault') {
    for (const key of FIELDS[operation]) if (typeof body[key] !== 'string' || !body[key].trim() || body[key].length > 512 || body[key].includes('\0')) throw error('INVALID_PROJECT_REQUEST', `${key} is required`)
  }
  return body
}

/**
 * Bridge hookup: create once with the stable EG-Desk local owner/data directory,
 * then await adapter.handle(req,res,{url}). No Codex/AI account auth is required.
 * An optional ownerScope argument must match the constructor's localOwnerScope;
 * a subscription/account switch cannot silently reassign local file authority.
 * resolveRootSelection({selectionId,ownerScope,context}) consumes a privileged
 * picker grant and returns its absolute directory path, or null for cancellation.
 * dispatch is the transport-free form returning {status,body}, or null for a
 * route outside /v1/files. Picker routes require the actual request in
 * dispatch({request}). A native channel is bootstrapped only when Origin and
 * Sec-Fetch-Site are both absent (the existing privileged chrome/local CLI
 * boundary), then bound to a short-lived in-memory nonce. Web-origin requests
 * cannot bootstrap or use this channel. Both forms share scoped services.
 * Board projects (D-X3) live in projects-<owner hash>.sqlite under
 * projectDirectory (default: draftDirectory); projectStoreForOwner(owner)
 * may supply the store instead. resolveProjectWorkspace() is the backend-only
 * hook the bridge uses for an Agent's working folder (wired by bundle 2-E).
 * agentProjects: true adds the routes that write down which projects an Agent
 * was given. They answer with names and places, never with a root handle, and
 * resolveProjectWorkspace does not read them. onAgentProjectWithdrawn({agentId,
 * projectId}) is told once a project was taken back (backend only).
 */
export function createEGDeskFileHttpAdapter({ draftDirectory, projectDirectory, localOwnerScope = 'egdesk-local', resolveRootSelection, createOnlyAdapter, storeForOwner, projectStoreForOwner, port = 39218, now = Date.now, onRootRegistered = null, onRootReleased = null, gitReview, agentProjects = false, onAgentProjectWithdrawn = null, diskPatienceMs, multimodalDocs = false } = {}) {
  const localOwner = scopedOwner(localOwnerScope)
  const boundOwner = requested => {
    if (requested != null && requested !== localOwner) throw error('OWNER_SCOPE_MISMATCH', 'File operations belong to the configured local EG-Desk owner', 403)
    return localOwner
  }
  const owners = new Map()
  const pickerRequests = new Map()
  const pickerSelections = new Map()
  const pickerChannels = new Map()
  const pickedFiles = new Map()
  let closed = false
  const prunePickers = () => {
    for (const map of [pickerRequests, pickerSelections, pickerChannels, pickedFiles]) for (const [id, grant] of map) if (grant.expiresAt <= now()) map.delete(id)
  }
  const requireNativeTransport = request => {
    if (!request || !guardBridgeRequest(request, port) || Object.hasOwn(request.headers || {}, 'origin') || Object.hasOwn(request.headers || {}, 'sec-fetch-site')) throw error('NATIVE_PICKER_CHANNEL_REQUIRED', 'Native picker handoff requires the privileged local channel', 403)
  }
  const requirePickerChannel = (request, owner) => {
    requireNativeTransport(request)
    const token = request.headers?.['x-egdesk-picker-channel']
    const channel = typeof token === 'string' ? pickerChannels.get(token) : null
    if (!channel || channel.owner !== owner || channel.expiresAt <= now()) throw error('PICKER_CHANNEL_EXPIRED', 'Native picker channel is unavailable or expired', 403)
    return token
  }
  async function entryForOwner(ownerScope) {
    scopedOwner(ownerScope)
    if (closed) throw error('ADAPTER_CLOSED', 'File adapter is closed', 503)
    if (!owners.has(ownerScope)) {
      const pending = (async () => {
        const store = storeForOwner ? await storeForOwner(ownerScope) : await openEGDeskManagedDraftStore({ directory: draftDirectory, ownerScope })
        return { store, service: createEGDeskFileService({ draftStore: store, createOnlyAdapter, onRootRegistered, onRootReleased, ...(gitReview ? { gitReview } : {}), ...(diskPatienceMs ? { diskPatienceMs } : {}), ...(multimodalDocs === true ? { multimodalDocs: true } : {}) }) }
      })()
      owners.set(ownerScope, pending)
      pending.catch(() => { if (owners.get(ownerScope) === pending) owners.delete(ownerScope) })
    }
    return owners.get(ownerScope)
  }

  const projectStores = new Map()
  async function projectsForOwner(ownerScope) {
    if (closed) throw error('ADAPTER_CLOSED', 'File adapter is closed', 503)
    if (!projectStores.has(ownerScope)) {
      const directory = projectDirectory || draftDirectory
      if (!projectStoreForOwner && !directory) throw error('PROJECTS_UNAVAILABLE', 'Project folders are not configured', 503)
      const pending = (async () => {
        const store = projectStoreForOwner ? await projectStoreForOwner(ownerScope) : await openEGDeskProjectStore({ directory, ownerScope, now, ...(agentProjects === true ? { agentProjects: true } : {}) })
        return { store, roots: new Map() }
      })()
      projectStores.set(ownerScope, pending)
      pending.catch(() => { if (projectStores.get(ownerScope) === pending) projectStores.delete(ownerScope) })
    }
    return projectStores.get(ownerScope)
  }

  // A privileged picker selection → verified absolute folder (or null when the
  // user cancelled). Shared by registerRoot and attachProject.
  async function consumeSelection(selectionId, owner, request, context) {
    if (!selectionId) throw error('SELECTION_REQUIRED', 'A privileged selection ID is required')
    const grant = pickerSelections.get(selectionId)
    if (grant?.owner === owner) {
      if (requirePickerChannel(request, owner) !== grant.channel) throw error('PICKER_CHANNEL_EXPIRED', 'Native selection belongs to another channel', 403)
      pickerSelections.delete(selectionId)
      return grant.absolutePath
    }
    if (typeof resolveRootSelection === 'function') return resolveRootSelection({ selectionId, ownerScope: owner, context })
    throw error('PICKER_GRANT_EXPIRED', 'Native selection is expired or already consumed', 409)
  }

  // Same real path and same dev/ino (egdesk-project-identity.mjs); a path match alone never reconnects.
  const sameFolder = sameProjectFolder

  // A stored project → a live root handle. Reuses a cached root while it
  // still checks out; otherwise reconnects only when the folder at the stored
  // path has the stored dev/ino (D-X3).
  async function connectProject(service, projects, project) {
    const cached = projects.roots.get(project.id)
    if (cached) {
      const described = await service.describeRoot(cached.rootId).catch(() => null)
      if (described && sameFolder(described, project)) { service.connectRoot(cached.rootId); return { status: 'connected', root: cached } }
      projects.roots.delete(project.id)
      service.releaseRoot(cached.rootId)
    }
    const stat = await fs.lstat(project.workspaceRoot, { bigint: true }).catch(() => null)
    const state = projectReconnectState(project, stat)
    if (state !== 'connected') return { status: 'reconnect-required', reason: state }
    const root = await service.registerRoot(project.workspaceRoot).catch(() => null)
    const described = root ? await service.describeRoot(root.rootId).catch(() => null) : null
    if (!described || !sameFolder(described, project)) return { status: 'reconnect-required', reason: 'identity-changed' }
    setProjectRoot(service, projects, project, root)
    return { status: 'connected', root }
  }

  // A Board or room gave its folder up, or took another: what no project names any more is let go.
  function setProjectRoot(service, projects, project, root) {
    const before = projects.roots.get(project.id)
    projects.roots.set(project.id, root)
    if (before && before.rootId !== root.rootId) service.releaseRoot(before.rootId)
  }
  // A project that is only written down as an Agent's holds no folder open.
  const unplaced = (store, projectId) => store.placed?.(projectId) === false
  function releaseUnusedRoots(service, projects) {
    for (const [projectId, root] of [...projects.roots]) if (!projects.store.get(projectId) || unplaced(projects.store, projectId)) {
      projects.roots.delete(projectId)
      service.releaseRoot(root.rootId)
    }
  }

  const projectView = (project, source, connection) => ({
    projectId: project.id, title: project.title, name: path.basename(project.workspaceRoot) || project.title, source,
    scripts: project.scripts.map(script => ({ ...script })), status: connection.status,
    ...(connection.status === 'connected'
      ? { rootId: connection.root.rootId, directoryId: connection.root.directoryId, displayPath: connection.root.displayPath, saveAsAvailable: connection.root.saveAsAvailable, capability: connection.root.capability }
      : { reason: connection.reason }),
  })

  async function roomDefaultView(roomId, service, projects) {
    const inheritance = projects.store.inheritanceForRoom(roomId)
    const override = projects.store.forRoom(roomId)
    let selected
    try { selected = projects.store.effective({ roomId }) }
    catch (cause) {
      if (cause?.code !== 'PROJECT_INHERITANCE_UNAVAILABLE') throw cause
      return { roomId, inheritance, override: null, project: null, source: 'board', status: 'unavailable', reason: cause.code }
    }
    const connection = selected.project ? await connectProject(service, projects, selected.project) : null
    // Connecting a folder yields. Do not publish an observation combining an
    // old selection with a new connection or inheritance choice.
    const latest = projects.store.effective({ roomId })
    if (latest.project?.id !== selected.project?.id || latest.source !== selected.source || latest.boardId !== selected.boardId ||
        (latest.project && !sameFolder({ absolutePath: selected.project.workspaceRoot, identity: selected.project.identity }, latest.project)) ||
        projects.store.inheritanceForRoom(roomId)?.boardId !== inheritance?.boardId || projects.store.forRoom(roomId)?.id !== override?.id ||
        (connection?.status === 'connected' && projects.roots.get(selected.project.id)?.rootId !== connection.root.rootId)) {
      throw error('PROJECT_WORKSPACE_CHANGED', 'Room project changed during verification; read the current default again', 409)
    }
    return { roomId, inheritance, override: override ? { projectId: override.id } : null,
      project: selected.project ? projectView(selected.project, selected.source, connection) : null,
      source: selected.source, status: connection?.status ?? 'none', ...(connection?.reason ? { reason: connection.reason } : {}) }
  }

  // What the screen shows of a project an Agent has. Its folder is looked at by
  // the rule of connectProject but not connected: no handle is made or answered.
  async function agentProjectView(service, { projectId, title, workspaceRoot, identity, entrustedAt }) {
    const row = { projectId, title, entrustedAt }
    if (workspaceRoot == null) return { ...row, status: 'no-folder' }
    const state = await service.writtenFolderState({ workspaceRoot, identity }).catch(cause => { if (cause?.code !== 'DISK_NOT_ANSWERING') throw cause; return null })
    return { ...row, name: path.basename(workspaceRoot), displayPath: workspaceRoot,
      ...(state === 'connected' ? { status: state } : state ? { status: 'reconnect-required', reason: state } : { status: 'unknown', reason: 'disk-not-answering' }) }
  }

  // Attach an Agent's entrusted project folder to one room after verifying
  // folder state (writtenFolderState + registerRoot + dev/ino + TOCTOU check).
  // Name-only projects stay out of the projects/bindings tables (no-folder).
  async function bindAgentProjectRoomImpl({ owner, agentId, projectId, roomId }) {
    if (agentId == null || projectId == null || roomId == null) throw error('INVALID_PROJECT_REQUEST', 'agentId, projectId and roomId are required')
    const { service } = await entryForOwner(owner)
    const projects = await projectsForOwner(owner)
    const { store } = projects
    const row = store.agentProject({ agentId, projectId })
    if (row.status === 'withdrawn') throw error('PROJECT_WITHDRAWN', 'This project was withdrawn from this Agent', 409)
    if (row.status !== 'entrusted') throw error('UNKNOWN_PROJECT', 'This Agent does not have that project', 404)
    const existingRoom = store.forRoom(roomId)
    if (!row.hasFolder) {
      if (existingRoom) throw error('ROOM_PROJECT_CONFLICT', 'This room is already attached to a project folder', 409)
      return { roomId, agentId, projectId: row.projectId, title: row.title, status: 'no-folder' }
    }
    if (existingRoom && existingRoom.id !== row.projectId &&
        !sameFolder({ absolutePath: existingRoom.workspaceRoot, identity: existingRoom.identity }, row)) {
      throw error('ROOM_PROJECT_CONFLICT', 'This room is already attached to another project folder', 409)
    }
    const state = await service.writtenFolderState({ workspaceRoot: row.workspaceRoot, identity: row.identity })
    if (state !== 'connected') {
      throw Object.assign(new FileSurfaceError('PROJECT_RECONNECT_REQUIRED', 'Pick the entrusted project folder again before opening this room', { reason: state }), { httpStatus: 409 })
    }
    const root = await service.registerRoot(row.workspaceRoot).catch(cause => {
      if (cause?.code === 'DISK_NOT_ANSWERING') throw cause
      throw Object.assign(new FileSurfaceError('PROJECT_RECONNECT_REQUIRED', 'Entrusted project folder is unavailable', { reason: 'missing' }), { httpStatus: 409 })
    })
    const described = await service.describeRoot(root.rootId).catch(() => null)
    if (!described || !sameFolder(described, row)) {
      service.releaseRoot(root.rootId)
      throw Object.assign(new FileSurfaceError('PROJECT_RECONNECT_REQUIRED', 'Entrusted project folder identity changed', { reason: 'identity-changed' }), { httpStatus: 409 })
    }
    const latest = store.agentProject({ agentId, projectId })
    if (latest.status === 'withdrawn') {
      service.releaseRoot(root.rootId)
      throw error('PROJECT_WITHDRAWN', 'This project was withdrawn from this Agent', 409)
    }
    if (latest.status !== 'entrusted' || !latest.hasFolder || !sameFolder(described, latest)) {
      service.releaseRoot(root.rootId)
      throw error('PROJECT_WORKSPACE_CHANGED', 'Entrusted project changed during verification; try again', 409)
    }
    const latestRoom = store.forRoom(roomId)
    if (latestRoom && latestRoom.id !== latest.projectId &&
        !sameFolder({ absolutePath: latestRoom.workspaceRoot, identity: latestRoom.identity }, latest)) {
      service.releaseRoot(root.rootId)
      throw error('ROOM_PROJECT_CONFLICT', 'This room is already attached to another project folder', 409)
    }
    const project = store.attachToRoom({ roomId, workspaceRoot: described.absolutePath, identity: described.identity, title: latest.title })
    setProjectRoot(service, projects, project, root)
    releaseUnusedRoots(service, projects)
    return {
      roomId, agentId, projectId: project.id, title: project.title, status: 'connected',
      project: projectView(project, 'room', { status: 'connected', root }),
    }
  }

  async function agentProjectOperation(operation, body, { owner, request, context }) {
    const { service } = await entryForOwner(owner)
    const { store } = await projectsForOwner(owner)
    const { agentId, projectId, title, roomId } = body
    if (operation === 'bindAgentProjectRoom') return bindAgentProjectRoomImpl({ owner, agentId, projectId, roomId })
    if (operation === 'entrustProject') {
      if (agentId == null) throw error('INVALID_PROJECT_REQUEST', 'An agentId is required')
      let folder = null
      if (Object.hasOwn(body, 'selectionId')) {
        const selected = await consumeSelection(body.selectionId, owner, request, context)
        if (selected == null) return { cancelled: true }
        const described = await service.describeFolder(selected)
        folder = { workspaceRoot: described.absolutePath, identity: described.identity }
      }
      return agentProjectView(service, store.entrust({ agentId, projectId, title, folder }))
    }
    if (operation === 'withdrawProject') {
      const withdrawn = store.withdraw({ agentId, projectId })
      try { onAgentProjectWithdrawn?.({ agentId, projectId }) } catch { /* the project is taken back either way */ }
      return { agentId, projectId, withdrawn }
    }
    if (operation === 'renameProject') return store.rename({ projectId, title })
    if (operation === 'listAgentProjects') return { agentId, projects: await Promise.all(store.forAgent(agentId).map(row => agentProjectView(service, row))) }
    // listProjects: names for the whole list at once, without a look at any disk.
    return { projects: store.everyProject().map(({ workspaceRoot, ...project }) => ({ ...project, ...(workspaceRoot == null ? {} : { name: path.basename(workspaceRoot), displayPath: workspaceRoot }) })) }
  }

  async function projectOperation(operation, body, { owner, request, context }) {
    const { service } = await entryForOwner(owner)
    const projects = await projectsForOwner(owner)
    const { store } = projects
    if (operation === 'readRoomProjectDefault') return roomDefaultView(body.roomId, service, projects)
    if (operation === 'saveRoomProjectDefault') {
      const project = store.forBoard(body.boardId)
      if (!project || project.id !== body.expectedProjectId) throw error('PROJECT_TARGET_CHANGED', 'The selected Board project changed; review it and Save again', 409)
      const connection = await connectProject(service, projects, project)
      if (connection.status !== 'connected') throw error('PROJECT_RECONNECT_REQUIRED', 'Reconnect the selected project folder before saving', 409)
      if (connection.root.rootId !== body.expectedRootId) throw error('PROJECT_TARGET_CHANGED', 'The selected folder connection changed; review it and Save again', 409)
      const described = await service.describeRoot(body.expectedRootId)
      if (!sameFolder(described, project)) throw error('PROJECT_RECONNECT_REQUIRED', 'The selected folder identity changed', 409)
      store.saveRoomInheritance({ roomId: body.roomId, boardId: body.boardId, expectedProject: project })
      releaseUnusedRoots(service, projects)
      return roomDefaultView(body.roomId, service, projects)
    }
    if (operation === 'attachProject') {
      if (body.boardId == null && body.roomId == null) throw error('INVALID_PROJECT_REQUEST', 'A boardId or roomId is required')
      const selected = await consumeSelection(body.selectionId, owner, request, context)
      if (selected == null) return { cancelled: true }
      const root = await service.registerRoot(selected)
      const described = await service.describeRoot(root.rootId)
      const folder = { workspaceRoot: described.absolutePath, identity: described.identity, title: body.title }
      const project = body.roomId != null
        ? await store.attachToRoom({ roomId: body.roomId, boardId: body.boardId ?? null, ...folder })
        : await store.attachToBoard({ boardId: body.boardId, ...folder })
      setProjectRoot(service, projects, project, root)
      releaseUnusedRoots(service, projects)
      return projectView(project, body.roomId != null ? 'room' : 'board', { status: 'connected', root })
    }
    if (operation === 'openProject') {
      const expected = Object.hasOwn(body, 'expectedProjectId') || Object.hasOwn(body, 'expectedRootId')
      const validId = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value)
      const validOpaque = value => validId(value) && !/[\\/]/.test(value)
      if (expected && (!validId(body.boardId) || body.roomId != null || !validOpaque(body.expectedProjectId) || !validOpaque(body.expectedRootId))) {
        throw error('INVALID_PROJECT_TARGET', 'A Board and both expected opaque project/root IDs are required', 400)
      }
      const { project, source } = await store.effective({ boardId: body.boardId ?? null, roomId: body.roomId ?? null })
      if (!project) {
        if (expected) throw error('PROJECT_WORKSPACE_CHANGED', 'Board project is no longer attached', 409)
        return { project: null, source: null }
      }
      if (expected && (source !== 'board' || project.id !== body.expectedProjectId)) {
        throw error('PROJECT_WORKSPACE_CHANGED', 'Board project changed before verification', 409)
      }
      let connection
      if (expected) {
        // Event-time validation cannot reconnect a stored path or authorize a
        // replacement root. It may inspect only the exact already-live root.
        const cached = projects.roots.get(project.id)
        if (!cached || cached.rootId !== body.expectedRootId) throw error('PROJECT_WORKSPACE_CHANGED', 'Board root is no longer connected', 409)
        // Asked again at every look at a File card: never one more read while an
        // earlier one waits, and a disk that is silent has not changed the folder.
        let reason = 'identity-changed'
        const described = await service.describeRoot(cached.rootId, { inTurn: true }).catch(cause => {
          if (cause?.code === 'DISK_NOT_ANSWERING') throw cause
          if (cause?.code === 'ROOT_UNAVAILABLE') reason = 'missing'
          return null
        })
        if (!described || !sameFolder(described, project)) {
          throw Object.assign(new FileSurfaceError('PROJECT_WORKSPACE_CHANGED', 'Board root changed', { reason }), { httpStatus: 409 })
        }
        connection = { status: 'connected', root: cached }
      } else connection = await connectProject(service, projects, project)
      // A Board/room may be rebound while filesystem verification yields.
      // Never return the old folder as the canonical current association.
      const latest = store.effective({ boardId: body.boardId ?? null, roomId: body.roomId ?? null })
      if (latest.project?.id !== project.id || latest.source !== source ||
          !sameFolder({ absolutePath: project.workspaceRoot, identity: project.identity }, latest.project) ||
          (connection.status === 'connected' && projects.roots.get(project.id)?.rootId !== connection.root.rootId)) {
        throw error('PROJECT_WORKSPACE_CHANGED', 'Project binding changed during verification; read it again', 409)
      }
      return { project: projectView(project, source, connection), source }
    }
    if (operation === 'inheritRoomProject' || operation === 'detachProject') {
      const removed = operation === 'detachProject' ? await store.detachBoard({ boardId: body.boardId }) : await store.inheritRoom({ roomId: body.roomId })
      releaseUnusedRoots(service, projects)
      return operation === 'detachProject' ? { boardId: body.boardId, removed } : { roomId: body.roomId, inherited: true, removed }
    }
    if (operation === 'setProjectScripts') {
      const project = await store.setScripts({ projectId: body.projectId, scripts: body.scripts })
      return { projectId: project.id, scripts: project.scripts }
    }
    // suggestProjectScripts: package.json at the project folder, shown only.
    const project = await store.get(body.projectId)
    if (!project || store.placed?.(body.projectId) === false) throw error('UNKNOWN_PROJECT', 'Project is not attached', 404)
    const connection = await connectProject(service, projects, project)
    if (connection.status !== 'connected') throw error('PROJECT_RECONNECT_REQUIRED', 'Pick the project folder again', 409)
    let suggestions = []
    try {
      const found = await service.resolvePath({ rootId: connection.root.rootId, path: 'package.json' })
      const read = found.kind === 'file' ? await service.readFile({ fileId: found.id }) : null
      if (read?.kind === 'text' && read.size <= PROJECT_LIMITS.maxPackageJsonBytes) suggestions = suggestProjectScripts(read.text)
    } catch (cause) { if (!['RESOURCE_UNAVAILABLE', 'EACCES', 'EPERM', 'FILE_TOO_LARGE'].includes(cause?.code)) throw cause }
    return { projectId: project.id, suggestions }
  }

  async function dispatch({ method, pathname, body = {}, ownerScope, context, request } = {}) {
    if (typeof pathname !== 'string' || !(pathname === '/v1/files' || pathname.startsWith('/v1/files/'))) return null
    try {
      const owner = boundOwner(ownerScope)
      if (closed) throw error('ADAPTER_CLOSED', 'File adapter is closed', 503)
      const operation = OPERATIONS.get(pathname)
      if (!operation || agentProjects !== true && AGENT_PROJECT_OPERATIONS.has(operation)) throw error('NOT_FOUND', 'Unknown file operation', 404)
      if (method !== 'POST') throw error('METHOD_NOT_ALLOWED', 'File operations require POST', 405)
      checkedBody(operation, body)
      prunePickers()
      if (operation === 'openPickerChannel') {
        requireNativeTransport(request)
        if (pickerChannels.size >= 16) throw error('PICKER_LIMIT', 'Too many native picker channels', 429)
        const token = randomBytes(32).toString('base64url')
        const expiresAt = now() + 60 * 60_000
        pickerChannels.set(token, { owner, expiresAt })
        return { status: 200, body: { ok: true, result: { token, expiresAt } } }
      }
      if (operation === 'beginPicker' || operation === 'completePicker') {
        const channel = requirePickerChannel(request, owner)
        if (operation === 'beginPicker') {
          const purpose = body.purpose === undefined ? 'folder' : body.purpose
          if (!['folder', 'save-as-directory', 'chat-file'].includes(purpose)) throw error('INVALID_PICKER_PURPOSE', 'Unsupported native picker purpose')
          if (pickerRequests.size + pickerSelections.size >= 64) throw error('PICKER_LIMIT', 'Too many pending native selections', 429)
          const requestId = randomUUID()
          const expiresAt = now() + 120_000
          pickerRequests.set(requestId, { owner, channel, expiresAt, purpose })
          return { status: 200, body: { ok: true, result: { requestId, expiresAt } } }
        }
        const grant = pickerRequests.get(body.requestId)
        if (!grant || grant.owner !== owner || grant.channel !== channel) throw error('PICKER_GRANT_EXPIRED', 'Native picker request is expired or already consumed', 409)
        pickerRequests.delete(body.requestId)
        if (body.cancelled === true) return { status: 200, body: { ok: true, result: { cancelled: true } } }
        if (grant.purpose === 'chat-file') {
          // One picked file for one attachment of one conversation. It is kept
          // apart from folder selections, so it can never register a root.
          if (!body.clientThreadId || !body.attachmentId) throw error('INVALID_ID', 'A picked chat file needs its conversation and attachment')
          const identity = await pickedFileIdentity(body.absolutePath)
          if (!identity) throw error('INVALID_PICKER_PATH', 'Native picker must return one regular file')
          if (closed) throw error('ADAPTER_CLOSED', 'File adapter is closed', 503)
          while (pickedFiles.size >= 64) pickedFiles.delete(pickedFiles.keys().next().value)
          const selectionId = randomUUID(), expiresAt = now() + PICKED_FILE_MS
          pickedFiles.set(selectionId, { owner, clientThreadId: body.clientThreadId, attachmentId: body.attachmentId, expiresAt, identity })
          return { status: 200, body: { ok: true, result: { selectionId, expiresAt } } }
        }
        const cleanPath = normalizePickerDirectoryPath(body.absolutePath)
        if (!cleanPath) throw error('INVALID_PICKER_PATH', 'Native picker must return an absolute directory path')
        const selectionId = randomUUID()
        pickerSelections.set(selectionId, { ...grant, absolutePath: cleanPath })
        return { status: 200, body: { ok: true, result: { selectionId, expiresAt: grant.expiresAt } } }
      }
      if (AGENT_PROJECT_OPERATIONS.has(operation)) return { status: 200, body: { ok: true, result: await agentProjectOperation(operation, body, { owner, request, context }) } }
      if (PROJECT_OPERATIONS.has(operation)) return { status: 200, body: { ok: true, result: await projectOperation(operation, body, { owner, request, context }) } }
      const { service } = await entryForOwner(owner)
      let result
      if (operation === 'registerRoot') {
        const selectedPath = await consumeSelection(body.selectionId, owner, request, context)
        result = selectedPath == null ? { cancelled: true } : await service.registerRoot(selectedPath)
      } else if (operation === 'releaseRoot') {
        const projects = await projectStores.get(owner)
        const kept = [...(projects?.roots.values() ?? [])].some(root => root.rootId === body.rootId)
        result = { released: service.releaseRoot(body.rootId, { left: true, kept }) }
      } else result = await service[operation](body)
      return { status: 200, body: { ok: true, result } }
    } catch (cause) { return responseError(cause) }
  }

  async function handle(req, res, { ownerScope, url, body, context } = {}) {
    let pathname
    try { pathname = url?.pathname || new URL(req.url, `http://127.0.0.1:${port}`).pathname }
    catch { return false }
    if (!(pathname === '/v1/files' || pathname.startsWith('/v1/files/'))) return false
    if (!guardBridgeRequest(req, port)) { sendJson(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Trusted loopback origin is required' }); return true }
    let response
    try {
      boundOwner(ownerScope)
      const operation = OPERATIONS.get(pathname)
      const parsed = body === undefined && operation && req.method === 'POST' ? await readEGDeskFileBody(req, operation) : (body === undefined ? {} : body)
      response = await dispatch({ method: req.method, pathname, body: parsed, ownerScope, context, request: req })
    } catch (cause) { response = responseError(cause) }
    sendJson(res, response.status, response.body)
    return true
  }

  async function registerAuthorizedRoot({ ownerScope, absolutePath }) {
    // Backend-only convenience for a native picker callback. Never pass an
    // unverified renderer body path to this method.
    const cleanPath = normalizePickerDirectoryPath(absolutePath)
    if (!cleanPath) throw error('INVALID_PICKER_PATH', 'Native picker must return an absolute directory path')
    const { service } = await entryForOwner(boundOwner(ownerScope))
    return service.registerRoot(cleanPath)
  }

  async function resolveCaptureSource({ ownerScope, captureRef, assertActive = () => {} } = {}) {
    // Backend-only byte handoff for /context/captures. The local file owner is
    // stable across AI account changes; the caller separately guards its
    // account/epoch through assertActive before and after the async lookup.
    if (ownerScope !== localOwner) throw error('OWNER_SCOPE_MISMATCH', 'Capture requires the configured local EG-Desk owner', 403)
    const owner = boundOwner(ownerScope)
    if (typeof assertActive !== 'function') throw error('INVALID_CAPTURE_REF', 'Capture guard must be a function')
    assertActive()
    const { service } = await entryForOwner(owner)
    assertActive()
    const source = await service.resolveCaptureSource(captureRef)
    assertActive()
    return source
  }

  // Backend-only: what was picked for exactly this attachment, or null. The
  // same bytes may be captured again (a send that failed), nothing else may.
  // A room it was lent to for one capture (inspectFileProjectAccess below) counts as the room it was picked in.
  function resolvePickedFile({ ownerScope, selectionId, clientThreadId, attachmentId, path: canonical } = {}) {
    if (closed || ownerScope !== localOwner || typeof selectionId !== 'string') return null
    prunePickers()
    const grant = pickedFiles.get(selectionId)
    if (!grant || grant.owner !== localOwner || (grant.clientThreadId !== clientThreadId && !grant.lent?.has(clientThreadId)) || grant.attachmentId !== attachmentId || grant.identity.path !== canonical) return null
    return grant.identity
  }

  // Backend-only (2-E wires it into the Agent's working folder and allowed
  // roots): the effective project folder for a Board/room, verified by dev/ino.
  // Only null means no association; disconnected folders retain their status.
  // expectedRoomProject compares the observed identity, not a revision/CAS.
  async function resolveProjectWorkspace({ ownerScope, boardId = null, roomId = null, projectTarget = null, expectedRoomProject } = {}) {
    const owner = boundOwner(ownerScope)
    const identifier = value => typeof value === 'string' && value.trim() && value.length <= 512 && !value.includes('\0')
    if ([boardId, roomId].some(value => value !== null && !identifier(value))) throw error('INVALID_PROJECT_SCOPE', 'Only opaque Board and room IDs are accepted')
    if (projectTarget !== null) {
      if (!projectTarget || typeof projectTarget !== 'object' || Array.isArray(projectTarget) || Object.keys(projectTarget).length !== 3 ||
          !['boardId', 'projectId', 'rootId'].every(key => Object.hasOwn(projectTarget, key) && identifier(projectTarget[key])) || (boardId !== null && boardId !== projectTarget.boardId)) throw error('INVALID_PROJECT_TARGET', 'Only matching opaque target IDs are accepted')
      projectTarget = Object.freeze({ boardId: projectTarget.boardId, projectId: projectTarget.projectId, rootId: projectTarget.rootId })
    }
    if (expectedRoomProject !== undefined) {
      const value = expectedRoomProject
      const keys = ['roomId', 'status', 'source', 'boardId', 'projectId', 'rootId']
      if (projectTarget || !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length ||
          !keys.every(key => Object.hasOwn(value, key)) || !identifier(value.roomId) ||
          !(value.status === 'none'
            ? ['source', 'boardId', 'projectId', 'rootId'].every(key => value[key] === null)
            : value.status === 'connected' && identifier(value.projectId) && identifier(value.rootId) &&
              (value.source === 'board' ? identifier(value.boardId) : value.source === 'room' && value.boardId === null))) {
        throw error('INVALID_EXPECTED_ROOM_PROJECT', 'expectedRoomProject requires an exact connected or none identity and cannot accompany projectTarget')
      }
      // A comparison precondition, never a selection, override or grant.
      // Snapshot before even the first store-opening await.
      expectedRoomProject = Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])))
      if (expectedRoomProject.roomId !== roomId) throw error('PROJECT_WORKSPACE_CHANGED', 'The observed project belongs to another room; review the current room before sending', 409)
    }
    const assertExpectedSelection = (selected, rootId) => {
      if (!expectedRoomProject) return
      const project = selected.project
      if (expectedRoomProject.status !== (project ? 'connected' : 'none') ||
          expectedRoomProject.source !== (selected.source ?? null) || expectedRoomProject.projectId !== (project?.id ?? null) ||
          expectedRoomProject.boardId !== (project && selected.source === 'board' ? selected.boardId ?? boardId : null) ||
          (rootId !== undefined && expectedRoomProject.rootId !== rootId)) {
        throw error('PROJECT_WORKSPACE_CHANGED', 'The observed room project changed; review the current default before sending', 409)
      }
    }
    const { service } = await entryForOwner(owner)
    const projects = await projectsForOwner(owner)
    let selected
    if (projectTarget !== null) {
      const project = projects.store.forBoard(projectTarget.boardId)
      if (!project || project.id !== projectTarget.projectId) throw error('PROJECT_TARGET_CHANGED', 'The selected project changed; select it and Apply again', 409)
      selected = { project, source: 'request', boardId: projectTarget.boardId }
    } else selected = projects.store.effective({ boardId, roomId })
    assertExpectedSelection(selected)
    const { project, source } = selected
    if (!project) return null
    const connection = await connectProject(service, projects, project)
    if (connection.status !== 'connected') return { projectId: project.id, source, status: connection.status, reason: connection.reason }
    if (projectTarget && connection.root.rootId !== projectTarget.rootId) throw error('PROJECT_TARGET_CHANGED', 'The selected folder connection changed; select it and Apply again', 409)
    assertExpectedSelection(selected, connection.root.rootId)
    const described = await service.describeRoot(connection.root.rootId)
    if (!sameFolder(described, project)) throw error('PROJECT_RECONNECT_REQUIRED', 'Project folder identity changed', 409)
    const latest = projectTarget
      ? { project: projects.store.forBoard(projectTarget.boardId), source: 'request', boardId: projectTarget.boardId }
      : projects.store.effective({ boardId, roomId })
    assertExpectedSelection(latest, connection.root.rootId)
    if (!latest.project || latest.project.id !== project.id || latest.source !== source || latest.boardId !== selected.boardId ||
        !sameFolder(described, latest.project) || projects.roots.get(project.id)?.rootId !== connection.root.rootId) {
      throw error(projectTarget ? 'PROJECT_TARGET_CHANGED' : 'PROJECT_WORKSPACE_CHANGED', 'Project selection changed during verification; review it before sending', 409)
    }
    return { projectId: project.id, source, status: 'connected', rootId: connection.root.rootId, absolutePath: described.absolutePath,
      fileOwnerScope: owner, identity: { ...described.identity }, boardId: selected.boardId ?? (source === 'board' ? boardId : null), roomId }
  }

  // Read-only: an origin is evidence, never a grant to register its saved path.
  // After restart, an ordinary authorized project open must establish a live
  // connection first. Its handle may differ, but the original dev/ino may not.
  async function resolveRunProjectOrigin({ ownerScope, origin, assertActive = () => {} } = {}) {
    const owner = boundOwner(ownerScope)
    if (typeof assertActive !== 'function') throw error('INVALID_ORIGIN_GUARD', 'Origin guard must be a function')
    assertActive()
    const p = origin?.project
    if (!p || p.fileOwnerScope !== owner) throw error('PROJECT_ORIGIN_SCOPE_MISMATCH', 'Run origin belongs to another local file owner', 403)
    const { service } = await entryForOwner(owner)
    const projects = await projectsForOwner(owner)
    assertActive()
    // A different Board may still hold the same project/root after the run's
    // own Board or room changes. Its grant cannot substitute for this origin.
    // Missing scope is unknown, never a reason to infer it from a saved path.
    const validScope = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
    const sameScope = candidate => {
      try {
        let selected
        if (p.source === 'request' || p.source === 'board') {
          if (!validScope(p.boardId) || p.roomId != null && !validScope(p.roomId)) return false
          // Room defaults select a new run, not the authority of an already
          // accepted run. Check the original Board's own binding directly.
          selected = projects.store.forBoard(p.boardId)
        } else if (p.source === 'room') {
          if (!validScope(p.roomId) || p.boardId != null && !validScope(p.boardId)) return false
          selected = projects.store.forRoom(p.roomId)
        } else return false
        return selected?.id === candidate?.id && selected.workspaceRoot === p.startCwd &&
          selected.identity?.dev === p.fsIdentity?.dev && selected.identity?.ino === p.fsIdentity?.ino
      } catch { return false }
    }
    const candidates = projects.store.list().filter(project => project.workspaceRoot === p.startCwd && projects.store.placed?.(project.id) !== false)
    let changed = false
    for (const project of candidates) {
      if (project.identity.dev !== p.fsIdentity?.dev || project.identity.ino !== p.fsIdentity?.ino) { changed = true; continue }
      if (!sameScope(project)) continue
      const connection = projects.roots.get(project.id)
      if (!connection) continue
      // Snapshot only public fields from this already-authorized live handle.
      // Neither saved provenance nor describeRoot's private fields are DTOs.
      const publicRoot = { rootId: connection.rootId, directoryId: connection.directoryId, displayPath: connection.displayPath }
      const validId = value => typeof value === 'string' && value.trim() && value.length <= 300 && !value.includes('\0')
      if (!validId(publicRoot.rootId) || !validId(publicRoot.directoryId) || typeof publicRoot.displayPath !== 'string' ||
          !path.isAbsolute(publicRoot.displayPath) || publicRoot.displayPath.length > 4096 || publicRoot.displayPath.includes('\0')) continue
      // A File card asks this at every look, and a person who opens a file of the run too.
      const described = await service.describeRoot(publicRoot.rootId, { inTurn: true, patient: true }).catch(() => null)
      assertActive()
      if (!described || !sameFolder(described, project)) { changed = true; continue }
      // Check authorization again after the filesystem await. A detached or
      // rebound project must not release an old cached handle.
      const current = projects.store.get(project.id)
      const currentConnection = projects.roots.get(project.id)
      if (!current || !sameScope(current) || !sameFolder(described, current) || currentConnection !== connection ||
          Object.keys(publicRoot).some(key => currentConnection[key] !== publicRoot[key]) || publicRoot.displayPath !== described.absolutePath) continue
      return { status: 'verified', verified: true, projectId: p.projectId, source: p.source,
        rootId: publicRoot.rootId, directoryId: publicRoot.directoryId, displayPath: publicRoot.displayPath }
    }
    return { status: changed ? 'reconnect-required' : 'unavailable', verified: false, reason: changed ? 'identity-changed' : 'connection-required' }
  }

  async function close() {
    closed = true
    const settled = await Promise.allSettled(owners.values())
    for (const result of settled) if (result.status === 'fulfilled') await result.value.store.close?.()
    owners.clear()
    for (const result of await Promise.allSettled(projectStores.values())) if (result.status === 'fulfilled') await result.value.store.close?.()
    projectStores.clear()
    pickerRequests.clear(); pickerSelections.clear(); pickerChannels.clear(); pickedFiles.clear()
  }

  // Backend-only (only with agentProjects: true): fast store lookup of an Agent's project
  // state (entrusted / withdrawn / unknown, and whether it has a folder) without touching disk.
  async function inspectAgentProject({ ownerScope, agentId, projectId } = {}) {
    if (agentProjects !== true) return null
    const owner = boundOwner(ownerScope)
    const { store } = await projectsForOwner(owner)
    return store.agentProject({ agentId, projectId })
  }

  // Backend-only (only with agentProjects: true): opens the project records once, then answers at once, so that a check right before sending can ask again.
  // null: Agents have no projects here; it throws when the records cannot be opened just now.
  // holders: the Agents that have the project of this folder now, if the folder there still is the one that was given (a look at the disk, so a promise).
  // projectIn: the project this Agent has, or had, that this folder is in; one taken back is told too. state: entrusted, withdrawn or unknown.
  async function openAgentProjectReader({ ownerScope } = {}) {
    if (agentProjects !== true) return null
    const owner = boundOwner(ownerScope)
    const { service } = await entryForOwner(owner)
    const { store } = await projectsForOwner(owner)
    return Object.freeze({
      async holders(folder) {
        const given = store.everyProject().filter(project => project.workspaceRoot != null && project.workspaceRoot === folder)
          .flatMap(({ projectId, agents }) => agents.map(({ agentId }) => store.agentProject({ agentId, projectId })))
        const found = []
        for (const row of given) if (row.status === 'entrusted' && row.workspaceRoot === folder && await service.writtenFolderState(row).catch(() => null) === 'connected') found.push({ agentId: row.agentId, projectId: row.projectId })
        return found
      },
      projectIn(agentId, folder) {
        const has = rows => rows.some(row => row.agentId === agentId)
        return store.everyProject().filter(({ workspaceRoot, agents, withdrawn }) => workspaceRoot != null && (has(agents) || has(withdrawn)) && (folder === workspaceRoot || folder.startsWith(`${workspaceRoot}${path.sep}`)))
          .sort((a, b) => b.workspaceRoot.length - a.workspaceRoot.length || has(b.agents) - has(a.agents))[0]?.projectId ?? null
      },
      state: (agentId, projectId) => store.agentProject({ agentId, projectId }),
      // The same words as inspectFileProjectAccess, for a project that is known by its ID: entrusted, withdrawn, held (another Agent's) or open. Here too a
      // project nobody has any more leaves it to the folder around it.
      access(agentId, projectId) {
        const every = store.everyProject(), named = every.find(project => project.projectId === projectId)
        const say = projects => {
          const mine = projects.map(project => store.agentProject({ agentId, projectId: project.projectId }).status)
          return ['entrusted', 'withdrawn'].find(status => mine.includes(status)) ?? (projects.some(({ agents }) => agents.length) ? 'held' : null)
        }
        let found = named ? say([named]) : null
        for (let folder = named?.workspaceRoot ?? null; !found && folder; folder = path.dirname(folder) === folder ? null : path.dirname(folder)) found = say(every.filter(({ workspaceRoot }) => workspaceRoot === folder))
        return found ?? 'open'
      },
    })
  }

  // Backend-only: one file of a message that goes to several Agents. Which file it is and whose project it is in are read here and never taken from the
  // caller: from the working copy's own record (captureRef), or from the file named over the picker channel for this room and attachment (a path inside
  // `roots`, the folders this app may read anyway, needs no picking). Flag EGDESK_MULTIMODAL_DOCS: who names a pick is held to that very pick there too, and to
  // the file itself and no link to it, as in a capture (ImmutableContextStore.capture).
  // access(agentId): entrusted, withdrawn, held (the project is another Agent's) or open. The records are read anew at every call and it answers at once, so
  // that a check right before sending can ask again. The nearest project folder above the file counts; it is known by its place, or by dev/ino if it was moved.
  // One that nobody has any more, and that was not taken back from this Agent, says nothing: the next folder above decides.
  // lend(room): the picked file may be captured for a member's own conversation until the returned function is called. read(): the bytes, or a refusal.
  // unchanged(sha256): are these the bytes the file had when it was looked at here? (A working copy is held to its own head and revision instead.)
  // document: of a document open in a File Card, whose bytes are its words already: { format, truncated }.
  async function inspectFileProjectAccess({ ownerScope, clientThreadId, attachmentId, path: requested, pickedFileId, captureRef, roots = [] } = {}) {
    const owner = boundOwner(ownerScope)
    const refuseProtected = (...names) => { if (names.some(name => name && isProtectedFilePath(name))) throw error('SOURCE_UNAVAILABLE', 'This file is protected and is never shown to an Agent', 403) }
    let name, place = null, grant = null, identity = null, document = null, read, unchanged = () => true
    if (captureRef !== undefined) {
      const { service } = await entryForOwner(owner)
      const source = await service.resolveCaptureSource(captureRef)
      name = source.name
      document = source.document ?? null
      // The place is not known after a restart, until its folder is open again.
      const folder = source.location ? await service.describeRoot(source.location.rootId).then(root => root.absolutePath, () => null) : null
      if (folder !== null) place = path.join(folder, source.location.relativePath)
      refuseProtected(name, source.location?.relativePath, place)
      read = async () => source.bytes
    } else {
      place = await verifyLocalFile(requested)
      if (!place) throw error('SOURCE_UNAVAILABLE', 'Selected local file is protected, missing or cannot be opened', 403)
      refuseProtected(requested, place)
      const named = multimodalDocs === true && pickedFileId !== undefined
      if (!named || await fs.lstat(requested).then(info => info.isFile(), () => false)) identity = resolvePickedFile({ ownerScope: owner, selectionId: pickedFileId, clientThreadId, attachmentId, path: place })
      if (identity) grant = pickedFiles.get(pickedFileId)
      else {
        const open = named ? [] : await Promise.all(roots.map(root => fs.realpath(root).catch(() => null)))
        if (!open.some(root => root !== null && place.startsWith(`${root}${path.sep}`))) throw error('SOURCE_OUTSIDE_ROOT', 'Pick this file in this conversation again', 403)
        identity = await contentIdentity(place)
        if (!identity) throw error('SOURCE_UNAVAILABLE', 'Selected local file cannot be opened', 403)
      }
      name = path.basename(place)
      unchanged = sha256 => identity.sha256 !== null && sha256 === identity.sha256
      read = async () => {
        const handle = await fs.open(place, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_NONBLOCK || 0))
        try {
          const info = await handle.stat({ bigint: true })
          if (!info.isFile() || String(info.dev) !== identity.dev || String(info.ino) !== identity.ino || (grant && info.nlink > 1n)) throw error('SOURCE_CHANGED', 'The file was replaced; pick it again', 409)
          if (info.size > BigInt(PICKED_FILE_HASH_BYTES)) throw error('FILE_TOO_LARGE', 'This file is too large to be read here', 413)
          const bytes = await handle.readFile()
          if (!unchanged(createHash('sha256').update(bytes).digest('hex'))) throw error('SOURCE_CHANGED', 'The file was changed; pick it again', 409)
          return bytes
        } finally { await handle.close() }
      }
    }
    // The folders above it, nearest first, as they are now: a slow disk is waited for here and never in access().
    const above = []
    for (let folder = place && path.dirname(place); folder; folder = path.dirname(folder) === folder ? null : path.dirname(folder)) {
      const info = await fs.lstat(folder, { bigint: true }).catch(() => null)
      above.push({ folder, dev: info && String(info.dev), ino: info && String(info.ino) })
    }
    const store = agentProjects === true ? (await projectsForOwner(owner)).store : null
    const isAt = (at, row) => row?.workspaceRoot === at.folder || Boolean(at.ino && row?.identity?.ino === at.ino && row.identity.dev === at.dev)
    function access(agentId) {
      if (!store) return 'open'
      const projects = store.everyProject().map(({ projectId, workspaceRoot, agents, withdrawn }) => {
        const rowOf = row => store.agentProject({ agentId: row.agentId, projectId })
        return { own: store.agentProject({ agentId, projectId }), folders: [{ workspaceRoot }, store.get(projectId)], holders: agents.map(rowOf), former: withdrawn.map(rowOf) }
      })
      if (place === null) return projects.every(({ own, holders }) => own.status === 'entrusted' || (own.status === 'unknown' && !holders.length)) ? 'open' : 'held'
      for (const at of above) {
        const there = rows => rows.some(row => isAt(at, row))
        const here = projects.filter(({ folders, holders, former }) => there([...folders, ...holders, ...former]))
        if (here.some(({ own }) => own.status === 'entrusted' && own.identity?.dev === at.dev && own.identity?.ino === at.ino)) return 'entrusted'
        if (here.some(({ own }) => own.status === 'withdrawn')) return 'withdrawn'
        if (here.some(({ folders, holders }) => holders.length && there([...folders, ...holders]))) return 'held'
      }
      return 'open'
    }
    function lend(room) {
      if (!grant) return () => {}
      grant.lent ??= new Map()
      grant.lent.set(room, (grant.lent.get(room) ?? 0) + 1)
      return () => { const left = grant.lent.get(room) - 1; if (left > 0) grant.lent.set(room, left); else grant.lent.delete(room) }
    }
    return Object.freeze({ name, access, lend, read, unchanged, ...(document ? { document } : {}) })
  }

  async function bindAgentProjectRoom({ ownerScope, agentId, projectId, roomId } = {}) {
    if (agentProjects !== true) throw error('NOT_FOUND', 'Unknown file operation', 404)
    const owner = boundOwner(ownerScope)
    return bindAgentProjectRoomImpl({ owner, agentId, projectId, roomId })
  }

  async function unbindAgentProjectRoom({ ownerScope, roomId } = {}) {
    if (agentProjects !== true) return false
    const owner = boundOwner(ownerScope)
    const { service } = await entryForOwner(owner)
    const projects = await projectsForOwner(owner)
    const removed = projects.store.inheritRoom({ roomId })
    releaseUnusedRoots(service, projects)
    return removed
  }

  return { dispatch, handle, registerAuthorizedRoot, resolveCaptureSource, resolvePickedFile, resolveProjectWorkspace, resolveRunProjectOrigin, inspectAgentProject, openAgentProjectReader, inspectFileProjectAccess, bindAgentProjectRoom, unbindAgentProjectRoom, close, endpoints: EGDESK_FILE_ENDPOINTS }
}

export async function handleEGDeskFiles(req, res, { adapter, ...context } = {}) {
  if (!adapter?.handle) throw new TypeError('File HTTP adapter is required')
  return adapter.handle(req, res, context)
}
