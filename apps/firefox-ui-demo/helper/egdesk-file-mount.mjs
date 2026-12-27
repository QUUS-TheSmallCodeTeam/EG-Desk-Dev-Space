import { lstatSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { agentProjectsOn, createEGDeskFileHttpAdapter } from './egdesk-file-http.mjs'
import { createEGDeskNativeCreateOnlyAdapter } from './egdesk-file-native.mjs'
import { FileSurfaceError } from './egdesk-file-service.mjs'
import { PINNED_NODE_VERSION } from './egdesk-node-runtime.mjs'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'
import { assertPatchedSqliteRuntime } from './egdesk-sqlite-runtime.mjs'

export const MINIMUM_NODE_VERSION = '24.0.0'
export const INTEGRATION_NODE_VERSION = PINNED_NODE_VERSION

// Check before opening SQLite, creating a data directory, or starting Codex.
// The pinned version is the project runtime, not a claim about every newer Node.
export function requireEGDeskNodeRuntime(options = {}) {
  const { version = process.versions.node, hasSqlite = isBuiltin('node:sqlite') } = options && typeof options === 'object' ? options : {}
  const match = typeof version === 'string' && version.match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!match || Number(match[1]) < 24) {
    const label = typeof version === 'string' && version ? version : 'unknown'
    throw Object.assign(new Error(`EG-Desk requires Node.js ${MINIMUM_NODE_VERSION} or newer for managed file drafts (node:sqlite); detected ${label}. Project pin: Node.js ${INTEGRATION_NODE_VERSION}. Use a supported Node executable to start the bridge.`), { code: 'EGDESK_NODE_VERSION_REQUIRED' })
  }
  if (hasSqlite !== true) {
    throw Object.assign(new Error(`Node.js ${version} does not provide node:sqlite. EG-Desk managed file drafts require a Node.js 24+ build with this builtin; project pin: ${INTEGRATION_NODE_VERSION}.`), { code: 'EGDESK_SQLITE_REQUIRED' })
  }
  const sqliteRuntime = assertPatchedSqliteRuntime()
  return Object.freeze({ version, minimumVersion: MINIMUM_NODE_VERSION, integrationBaseline: INTEGRATION_NODE_VERSION, sqliteBuiltin: true, sqliteVersion: sqliteRuntime.sqliteVersion })
}

function assertNotSymlinkIfPresent(target, label) {
  if (path.isAbsolute(target) && hasSymlinkAncestorSync(target)) throw new TypeError(`${label} must be a non-symlink directory`)
  let stat
  try { stat = lstatSync(target) } catch (error) {
    if (error?.code === 'ENOENT') return
    if (error?.code === 'ENOTDIR') throw new TypeError(`${label} must be a non-symlink directory`)
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new TypeError(`${label} must be a non-symlink directory`)
}

// Product-local file authority is intentionally not derived from Codex auth,
// HTTP body fields, or the subscription account. The adapter owns body bounds.
export function createEGDeskFileMount(options = {}) {
  const { dataDir, port = 39218, nativeExecutable, nodeRuntime = {}, platform = process.platform, createHttpAdapter = createEGDeskFileHttpAdapter, createNativeAdapter = createEGDeskNativeCreateOnlyAdapter, onRootRegistered = null, onRootReleased = null, onAgentProjectWithdrawn = null } = options && typeof options === 'object' ? options : {}
  const runtime = requireEGDeskNodeRuntime(nodeRuntime)
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  const hasAbs = typeof dataDir === 'string' && !dataDir.includes('\0') && (path.isAbsolute(dataDir) || pathImpl.isAbsolute(dataDir))
  const cleanDataDir = hasAbs ? pathImpl.resolve(dataDir) : ''
  if (!hasAbs || !cleanDataDir || cleanDataDir === pathImpl.parse(cleanDataDir).root || (!path.isAbsolute(cleanDataDir) && !pathImpl.isAbsolute(cleanDataDir))) {
    throw new TypeError('File dataDir must be an absolute app-owned path')
  }
  const draftDirectory = path.join(cleanDataDir, 'file-drafts')
  assertNotSymlinkIfPresent(cleanDataDir, 'File dataDir')
  assertNotSymlinkIfPresent(draftDirectory, 'File draftDirectory')
  // The descriptor-relative helper currently implements POSIX only. Keep
  // managed drafts/reading available on Windows without advertising Save As.
  const native = platform === 'win32' && createNativeAdapter === createEGDeskNativeCreateOnlyAdapter
    ? { capability: 'unavailable', async createFile() {
      throw Object.assign(new Error('Descriptor-relative native Save As is unavailable on Windows'),
        { code: 'EGDESK_NATIVE_UNAVAILABLE', created: false, fileMayExist: false })
    } }
    : createNativeAdapter(nativeExecutable === undefined ? {} : { executable: nativeExecutable })
  const createOnlyAdapter = {
    capability: native.capability,
    async createFile(args) {
      try { return await native.createFile(args) }
      catch (cause) {
        if (cause?.code === 'EGDESK_NATIVE_REFUSED' && cause.nativeStatus === 5 && cause.created === false && cause.fileMayExist !== true) {
          throw new FileSurfaceError('TARGET_EXISTS', 'Save As never overwrites an existing file', { created: false, fileMayExist: false })
        }
        if (typeof cause?.code !== 'string' || !/^EGDESK_NATIVE_[A-Z_]+$/.test(cause.code)) throw cause
        const failure = new FileSurfaceError(cause.code, typeof cause.message === 'string' && cause.message ? cause.message : 'Native Save As failed', {
          created: cause.created ?? null, fileMayExist: cause.fileMayExist !== false,
          ...(Number.isInteger(cause.nativeStatus) ? { nativeStatus: cause.nativeStatus } : {}),
        })
        failure.httpStatus = cause.code === 'EGDESK_NATIVE_UNAVAILABLE' ? 503 : cause.code === 'EGDESK_NATIVE_TIMEOUT' ? 504 : 500
        throw failure
      }
    },
  }
  // onRootRegistered({rootId, absolutePath}) lets the bridge watch a connected
  // root (RT-06); it is backend-only and never sees a renderer-supplied path.
  const adapter = createHttpAdapter({ draftDirectory, localOwnerScope: 'egdesk-local', createOnlyAdapter, port, ...(onRootRegistered ? { onRootRegistered } : {}), ...(onRootReleased ? { onRootReleased } : {}), ...(agentProjectsOn() ? { agentProjects: true, ...(onAgentProjectWithdrawn ? { onAgentProjectWithdrawn } : {}) } : {}), ...(process.env.EGDESK_MULTIMODAL_DOCS === 'on' ? { multimodalDocs: true } : {}) })
  // Backend-only bridge from local file authority into immutable context.
  // Renderer bodies provide opaque references, never bytes, paths or an owner.
  const managedFileView = Object.freeze({
    ownerScope: 'egdesk-local',
    resolveCaptureSource: args => {
      const { captureRef, assertActive } = args && typeof args === 'object' ? args : {}
      return adapter.resolveCaptureSource({ ownerScope: 'egdesk-local', captureRef, assertActive })
    },
    resolvePickedFile: ({ selectionId, clientThreadId, attachmentId, path: file } = {}) =>
      adapter.resolvePickedFile?.({ ownerScope: 'egdesk-local', selectionId, clientThreadId, attachmentId, path: file }) ?? null,
  })
  return {
    runtime,
    managedFileView,
    // Server-only chat hook. IDs select existing associations; neither a UI
    // path nor an AI account can change this mount's local file authority.
    resolveProjectWorkspace: args => {
      const { boardId = null, roomId = null, projectTarget, expectedRoomProject } = args && typeof args === 'object' ? args : {}
      return adapter.resolveProjectWorkspace({ ownerScope: 'egdesk-local', boardId, roomId,
        ...(projectTarget !== undefined ? { projectTarget } : {}), ...(expectedRoomProject !== undefined ? { expectedRoomProject } : {}) })
    },
    resolveRunProjectOrigin: args => {
      const { origin, assertActive } = args && typeof args === 'object' ? args : {}
      return adapter.resolveRunProjectOrigin({ ownerScope: 'egdesk-local', origin, assertActive })
    },
    inspectAgentProject: args => {
      const { agentId, projectId } = args && typeof args === 'object' ? args : {}
      return adapter.inspectAgentProject?.({ ownerScope: 'egdesk-local', agentId, projectId }) ?? null
    },
    openAgentProjectReader: async () => (await adapter.openAgentProjectReader?.({ ownerScope: 'egdesk-local' })) ?? null,
    // roots: the folders the app itself may read (EGDESK_CONTEXT_ROOTS), from the bridge and never from a request.
    inspectFileProjectAccess: args => {
      const { clientThreadId, attachmentId, path: file, pickedFileId, captureRef, roots } = args && typeof args === 'object' ? args : {}
      return adapter.inspectFileProjectAccess({ ownerScope: 'egdesk-local', clientThreadId, attachmentId, path: file, pickedFileId, captureRef, roots })
    },
    bindAgentProjectRoom: args => {
      const { agentId, projectId, roomId } = args && typeof args === 'object' ? args : {}
      return adapter.bindAgentProjectRoom({ ownerScope: 'egdesk-local', agentId, projectId, roomId })
    },
    unbindAgentProjectRoom: args => {
      const { roomId } = args && typeof args === 'object' ? args : {}
      return adapter.unbindAgentProjectRoom?.({ ownerScope: 'egdesk-local', roomId }) ?? false
    },
    handle: (req, res, url) => adapter.handle(req, res, { url }),
    close: () => adapter.close(),
  }
}
