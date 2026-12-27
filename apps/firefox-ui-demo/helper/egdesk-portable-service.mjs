import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, statSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { publicText } from './codex-chat-values.mjs'
import { PRIVATE_KEYS } from './egdesk-chat-store.mjs'
import { MAX_BOARDS, MAX_BOARD_BODY_BYTES, MAX_DESK_STATE_BYTES } from './egdesk-desk-store.mjs'
import { PortableBundleError, createEGDeskPortableBundle, loadEGDeskPortableDependencies } from './egdesk-portable-bundle.mjs'
import { EXTRA_KIND, collectPortableExtras, matchExtrasManifest, parseExtraEntry, summarizeExtras, validateExtrasManifest, writePortableAttachments, writePortableDrafts } from './egdesk-portable-extras.mjs'
import { MAX_PROFILES, PROFILE_TEMPLATES, normalizeProfileBody, portableProfileBody, profileHash } from './egdesk-profile-store.mjs'

// RT-03: the .egdesk portable bundle wired to the local Desk, chat and profile
// stores. Export writes one file (optionally passphrase-encrypted with the
// bundle library's Argon2id + secretstream envelope) into a helper-chosen
// folder. Inspect and import read a file from that folder or an uploaded copy;
// import always makes new copies and never overwrites what is already here.
// Imported Agent profiles arrive as drafts marked reviewRequired, never active.
//
// Bundle graph (bundle library node types are fixed):
//   root 'desk' (type board) or 'board' (type board), body = root payload
//   children 'board-N' (board), 'chat-N' (chat), 'profile-N' (artifact),
//   each with exactly one 'body' object holding a JSON payload.
export const PORTABLE_LIMITS = Object.freeze({
  // Largest .egdesk file inspect/import reads (the bundle library's encrypted ZIP ceiling).
  maxBundleBytes: 64 * 1024 * 1024,
  // Largest export content (payload bytes before the ZIP); leaves room under the ceiling.
  maxContentBytes: 48 * 1024 * 1024,
  maxChats: 200,
  maxRunsPerChat: 1000,
})
export const MIN_PASSPHRASE_CHARS = 8
export const MAX_PASSPHRASE_CHARS = 1024
export function portableExportPassphrase(passphrase) {
  if (passphrase === undefined || passphrase === null || passphrase === '') return null
  if (typeof passphrase !== 'string') fail('PORTABLE_HTTP_INPUT', 'passphrase must be text')
  if (Array.from(passphrase).length < MIN_PASSPHRASE_CHARS || passphrase.length > MAX_PASSPHRASE_CHARS) {
    fail('PORTABLE_PASSPHRASE_TOO_SHORT', `A passphrase needs ${MIN_PASSPHRASE_CHARS}–${MAX_PASSPHRASE_CHARS} characters`)
  }
  return passphrase
}
const MAX_CHAT_IMPORT_BYTES = 64 * 1024 * 1024
const MAX_CHAT_RECORD_BYTES = 16 * 1024 * 1024
const MAX_CHAT_TITLE = 1000
const MAX_LISTED_CONVERSATIONS = 10_000
const MIN_REMAP_ID = 8
const KIND = Object.freeze({ root: 'egdesk.portable.root', board: 'egdesk.portable.board', chat: 'egdesk.portable.chat', profile: 'egdesk.portable.profile' })
// Attachments and File drafts (opt-in, D-R3) travel as 'artifact' nodes too.
const CHILD_TYPE = Object.freeze({ board: 'board', chat: 'chat', profile: 'artifact', attachment: 'artifact', fileDraft: 'artifact' })
const CHILD_LABEL = Object.freeze({ board: 'Board', chat: 'Chat', profile: 'Profile', attachment: 'Attachment', fileDraft: 'File draft' })
export const REVIEW_FILE_PREFIX = 'EG-Desk-Review-'
// Match the generated lowercase UUIDv4 and any create-only collision suffix (2–99).
const REVIEW_EXPORT_FILE = /^EG-Desk-Review-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?: \((?:[2-9]|[1-9][0-9])\))?\.egdesk$/
const EXPORT_FILE = /^(?!\.)[^\\/:*?"<>|\u0000-\u001f]{1,200}\.egdesk$/u
const BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const MACHINE_PATH = /(?:^|[\s("'])(?:\/[^\s]|~\/|[A-Za-z]:[\\/]|file:\/\/|\\\\[^\s])/i

// Account identifiers never leave this machine; they become null.
const ACCOUNT_KEYS = new Set(['accountidentity', 'accountid', 'accountemail', 'accountkey', 'codexaccountkey', 'bindingaccountkey', 'retainednativebinding', 'ownerhash', 'ownerkey', 'ownerscope', 'engineprofileid', 'authidentitykey', 'identitykey', 'profilescopeid', 'browseridentitykey'])
// Native engine bindings and machine folders inside chat records; also null.
const NATIVE_KEYS = new Set(['conversationid', 'nativeconversationid', 'localconversationid', 'runid', 'messageid', 'cwd', 'cwdpublic'])
// Names of this machine's preference backups inside a Desk state.
const LOCAL_KEYS = new Set(['recoverybackupkey', 'localhistorybackupkey', 'recentpages'])
const DESK_NULLS = new Set([...ACCOUNT_KEYS, ...LOCAL_KEYS])
const CHAT_NULLS = new Set([...ACCOUNT_KEYS, ...LOCAL_KEYS, ...NATIVE_KEYS])
const keyName = key => key.toLowerCase().replace(/[_-]/g, '')
const isLocalBrowserUri = value => {
  if (typeof value !== 'string') return false
  let current = value.trim()
  while (true) {
    const wrapped = /^(?:blob|view-source|jar|filesystem):/i.exec(current)
    if (!wrapped) break
    current = current.slice(wrapped[0].length).trim()
  }
  try { return new URL(current).protocol === 'file:' } catch { return /^file:/i.test(current) }
}

function fail(code, message, httpStatus = 400, extra = {}) {
  throw Object.assign(new Error(message), { code, httpStatus }, extra)
}
const damaged = reason => fail('PORTABLE_FILE_DAMAGED', 'The file is damaged or is not an EG-Desk bundle; nothing was imported', 400, { reason })
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const define = (target, key, value) => Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
const cardCount = value => Array.isArray(value?.cards) ? value.cards.length : 0
const safeTime = value => Number.isSafeInteger(value) && value >= 0 ? value : null

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const DARWIN_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc'])
const BOARD_AGENT_SCOPES = new Set(['board', 'up', 'down', 'tree'])
const MAX_BOARD_DEPTH = 8

async function hasSymlinkAncestor(cleanDir) {
  const pathImpl = /^[A-Za-z]:[\\/]/.test(cleanDir) ? path.win32 : path.posix
  const root = pathImpl.parse(cleanDir).root
  const rel = cleanDir.slice(root.length)
  if (!rel) return false
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let current = root
  for (const part of parts) {
    current = pathImpl.join(current, part)
    let st
    try { st = await fsp.lstat(current) } catch (error) {
      if (error?.code === 'ENOENT') break
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(current) && st.uid === 0) {
        try {
          if (await fsp.realpath(current) === `/private${current}`) continue
        } catch {}
      }
      return true
    }
    if (!st.isDirectory()) return true
  }
  return false
}

function stripDanglingParent(body, validBoardIds) {
  if (!plain(body) || !plain(body.agenda)) return body
  const parent = body.agenda.parentBoardId
  if (typeof parent !== 'string' || !parent || validBoardIds.has(parent)) return body
  const agenda = {}
  for (const [k, v] of Object.entries(body.agenda)) {
    if (k === 'parentBoardId') continue
    define(agenda, k, v)
  }
  return { ...body, agenda }
}

function validateImportedBoardTree(boards) {
  const map = new Map()
  for (const item of boards) {
    const agents = item.body?.agenda?.agents
    if (agents !== undefined) {
      if (!Array.isArray(agents)) fail('INVALID_BOARD_AGENTS', 'agenda.agents must be a list')
      const seen = new Set()
      for (const entry of agents) {
        if (!plain(entry) || typeof entry.profileId !== 'string' || !entry.profileId) fail('INVALID_BOARD_AGENTS', 'Each Board Agent needs a text profileId')
        if (entry.scope !== undefined && !BOARD_AGENT_SCOPES.has(entry.scope)) fail('INVALID_BOARD_AGENTS', 'Board Agent scope must be board, up, down or tree')
        if (seen.has(entry.profileId)) fail('INVALID_BOARD_AGENTS', 'A Board lists the same Agent only once')
        seen.add(entry.profileId)
      }
    }
    const parent = typeof item.body?.agenda?.parentBoardId === 'string' && item.body.agenda.parentBoardId ? item.body.agenda.parentBoardId : null
    map.set(item.boardId, parent)
  }
  for (const [id, parent] of map) {
    if (!parent) continue
    if (parent === id) fail('BOARD_PARENT_CYCLE', 'A Board cannot be its own parent', 409)
    const seen = new Set([id])
    let depth = 1
    for (let at = parent; at; at = map.get(at) ?? null) {
      if (seen.has(at)) fail('BOARD_PARENT_CYCLE', 'A Board cannot sit under its own descendant', 409)
      seen.add(at)
      depth += 1
      if (depth > MAX_BOARD_DEPTH) fail('BOARD_DEPTH_LIMIT', `Boards can be nested at most ${MAX_BOARD_DEPTH} levels`, 409)
    }
  }
}

const sanitizeTitle = value => typeof value === 'string' ? publicText(value, 512) : value

/**
 * Copy of JSON data with private fields dropped (PRIVATE_KEYS, counted),
 * the given identifier keys set to null (counted when they held a value) and
 * credential-looking text masked with publicText when maskText is enabled.
 */
function sanitizeTree(value, { nulls, maskText }, counts, depth = 0) {
  if (depth > 100) fail('PORTABLE_CONTENT_INVALID', 'Content is too deeply nested')
  if (typeof value === 'string') {
    if (!maskText) return value
    // No length cap: a mask can be longer than what it replaces.
    const masked = publicText(value, Number.MAX_SAFE_INTEGER)
    if (masked !== value) counts.maskedTexts++
    return masked
  }
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => sanitizeTree(item, { nulls, maskText }, counts, depth + 1))
  const copy = {}
  // A portable Browser may describe an imported environment, but it cannot
  // carry this Firefox profile's authority to bind its numeric container ID.
  // Preserve the required marker even for an incomplete older record whose
  // sole identity signal is about to be redacted.
  const browserIdentityRequired = value.type === 'browser' && (
    (plain(value.runtimeState) && Object.hasOwn(value.runtimeState, 'browserIdentity')) ||
    (plain(value.sourceRef) && (value.sourceRef.browserIdentityRequired === true ||
      Object.hasOwn(value.sourceRef, 'browserIdentityKey'))))
  for (const [key, child] of Object.entries(value)) {
    if (PROTO_KEYS.has(key)) continue
    const name = keyName(key)
    if (PRIVATE_KEYS.has(name)) { counts.privateFields++; continue }
    if (nulls.has(name)) {
      if (child !== null && child !== undefined) counts.identifiers++
      define(copy, key, null)
      continue
    }
    define(copy, key, sanitizeTree(child, { nulls, maskText }, counts, depth + 1))
  }
  if (browserIdentityRequired) {
    if (!plain(copy.sourceRef)) define(copy, 'sourceRef', {})
    define(copy.sourceRef, 'browserIdentityRequired', true)
  }
  // Local Browser locations are references to the source machine, never grants
  // to navigate the recipient's filesystem. Blank both recognized navigation
  // fields rather than letting one fall back to an old local reference.
  if (value.type === 'browser' && [value.runtimeState?.uri, value.sourceRef?.uri].some(isLocalBrowserUri)) {
    if (!plain(copy.runtimeState)) define(copy, 'runtimeState', {})
    if (!plain(copy.sourceRef)) define(copy, 'sourceRef', {})
    define(copy.runtimeState, 'uri', 'about:blank')
    define(copy.sourceRef, 'uri', 'about:blank')
    counts.privateFields++
  }
  return copy
}
function hasPrivateKey(value, depth = 0) {
  if (depth > 100) fail('PORTABLE_CONTENT_INVALID', 'Content is too deeply nested')
  if (Array.isArray(value)) return value.some(item => hasPrivateKey(item, depth + 1))
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, child]) => PRIVATE_KEYS.has(keyName(key)) || hasPrivateKey(child, depth + 1))
}
/** Replace Board/thread IDs, leaving draft references for their separate ID map. */
function remapTree(value, map) {
  if (!map.size) return value
  const visit = part => {
    if (typeof part === 'string') return map.get(part) ?? part
    if (Array.isArray(part)) return part.map(visit)
    if (!part || typeof part !== 'object') return part
    const copy = {}
    for (const [key, child] of Object.entries(part)) {
      if (key === 'draftId' && typeof child === 'string') define(copy, key, child)
      else define(copy, map.get(key) ?? key, visit(child))
    }
    return copy
  }
  return visit(value)
}
/** A source draft ID must never resolve against the importing machine's own drafts. */
function remapDraftReferences(value, drafts) {
  if (Array.isArray(value)) return value.map(item => remapDraftReferences(item, drafts))
  if (!value || typeof value !== 'object') return value
  const copy = {}
  for (const [key, child] of Object.entries(value)) {
    define(copy, key, key === 'draftId' && typeof child === 'string'
      ? drafts.get(child) ?? null
      : remapDraftReferences(child, drafts))
  }
  return copy
}
function manifestTitle(text, fallback) {
  if (typeof text !== 'string') return fallback
  const cleaned = Array.from(text.normalize('NFC').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim()).slice(0, 120).join('').trim()
  return cleaned && !MACHINE_PATH.test(cleaned) ? cleaned : fallback
}
function slugOf(text) {
  if (typeof text !== 'string') return ''
  return Array.from(text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')).slice(0, 40).join('').replace(/-+$/, '')
}
export function exportFileName({ scope, title, at } = {}) {
  const candidate = (typeof at === 'number' || typeof at === 'string' || at instanceof Date) ? new Date(at) : new Date(NaN)
  const date = Number.isFinite(candidate.getTime()) ? candidate : new Date(0)
  const pad = number => String(number).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return ['EG-Desk', scope === 'desk' ? 'Desk' : 'Board', scope === 'board' ? slugOf(title) : '', stamp].filter(Boolean).join('-') + '.egdesk'
}

function normalizedExportDir(directory) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0') || !path.isAbsolute(directory)) return null
  if (directory === '/' || /^[A-Za-z]:[\\/]$/.test(directory)) return directory
  const pathImpl = /^[A-Za-z]:[\\/]/.test(directory) ? path.win32 : path.posix
  return pathImpl.resolve(directory)
}

/**
 * Where exports go: EGDESK_EXPORT_DIR (absolute) when set, else
 * ~/Downloads/EG-Desk when ~/Downloads exists, else <app data>/exports.
 * Reads only; the folder is created on the first export.
 */
export function portableExportLocation(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const env = opts.env && typeof opts.env === 'object' ? opts.env : (opts.env === undefined ? process.env : {})
  const home = typeof opts.home === 'string' && !opts.home.includes('\0') ? opts.home : os.homedir()
  const appDataDir = opts.appDataDir
  if (env.EGDESK_EXPORT_DIR !== undefined && env.EGDESK_EXPORT_DIR !== '') {
    const clean = normalizedExportDir(env.EGDESK_EXPORT_DIR)
    if (!clean) fail('PORTABLE_EXPORT_FOLDER_INVALID', 'EGDESK_EXPORT_DIR must be an absolute path', 500)
    return { directory: clean, folder: 'custom' }
  }
  try {
    if (statSync(path.join(home, 'Downloads')).isDirectory()) return { directory: path.join(home, 'Downloads', 'EG-Desk'), folder: 'downloads' }
  } catch { /* No Downloads folder: use app data. */ }
  const cleanAppData = normalizedExportDir(appDataDir)
  if (cleanAppData) return { directory: path.join(cleanAppData, 'exports'), folder: 'app-data' }
  fail('PORTABLE_EXPORT_FOLDER_UNAVAILABLE', 'No export folder is available', 503)
}
/** "~/Downloads/EG-Desk/x.egdesk" for a path inside home, else null (the full path is never sent). */
export function homeRelativePath(target, home = os.homedir()) {
  const relative = path.relative(home, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return `~/${relative.split(path.sep).join('/')}`
}
export async function ensureExportDirectory(directory) {
  const cleanDir = normalizedExportDir(directory)
  if (!cleanDir) fail('PORTABLE_EXPORT_FOLDER_INVALID', 'The export folder must be an absolute path', 500)
  if (await hasSymlinkAncestor(cleanDir)) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
  let existing = null
  try { existing = await fsp.lstat(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
  if (!existing) await fsp.mkdir(cleanDir, { recursive: true, mode: 0o700 })
  if (await hasSymlinkAncestor(cleanDir)) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
  const info = await fsp.lstat(cleanDir)
  if (!info.isDirectory() || info.isSymbolicLink()) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
}

/**
 * Atomic, create-only file sink for the bundle library. Bytes go to a private
 * (0600) hidden temp file beside the target; publish links it to the first
 * free name ("x (2).egdesk", ...) so an existing file is never replaced.
 * Staged bytes are exactly the output bytes (ciphertext when a passphrase was
 * given), so staging is as protected as the published file.
 */
export async function createExportSink(directory, fileName) {
  const cleanDir = normalizedExportDir(directory)
  if (!cleanDir) fail('PORTABLE_EXPORT_FOLDER_INVALID', 'The export folder must be an absolute path', 500)
  if (await hasSymlinkAncestor(cleanDir)) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
  let dirInfo
  try { dirInfo = await fsp.lstat(cleanDir) } catch { fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500) }
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
  if (typeof fileName !== 'string' || !EXPORT_FILE.test(fileName) || fileName.includes('..')) {
    fail('PORTABLE_HTTP_INPUT', 'Export file name must be a plain .egdesk file name')
  }
  const tempPath = path.join(cleanDir, `.egdesk-${randomUUID()}.part`)
  const handle = await fsp.open(tempPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW || 0), 0o600)
  let writable
  try {
    writable = handle.createWriteStream({ flush: true })
  } catch (error) {
    await handle.close().catch(() => {})
    await fsp.rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
  const closed = new Promise(resolve => writable.once('close', resolve))
  let settled = false
  let publishing = false
  let aborted = false
  let publishTask = null
  return {
    atomicPublish: true, stagingProtection: 'encrypted', writable,
    async publish() {
      if (settled || publishing || aborted) fail('PORTABLE_EXPORT_FAILED', 'Export sink is already settled', 500)
      publishing = true
      const task = (async () => {
        try {
          await closed
          if (aborted) fail('PORTABLE_EXPORT_FAILED', 'Export sink was aborted', 500)
          const published = await publishCreateOnly(tempPath, cleanDir, fileName, () => aborted)
          settled = true
          return { fileName: published }
        } catch (error) {
          settled = true
          await fsp.rm(tempPath, { force: true }).catch(() => {})
          if (typeof error?.httpStatus === 'number') throw error
          fail('PORTABLE_EXPORT_FAILED', 'Export sink could not publish', 500, { reason: typeof error?.code === 'string' ? error.code : null })
        } finally {
          publishing = false
          if (publishTask === task) publishTask = null
        }
      })()
      publishTask = task
      return task
    },
    async abort() {
      if (settled && !publishing) return
      aborted = true
      if (!writable.destroyed) writable.destroy()
      await closed
      if (publishTask) await publishTask.catch(() => {})
      settled = true
      await fsp.rm(tempPath, { force: true }).catch(() => {})
    },
  }
}
async function publishCreateOnly(tempPath, directory, fileName, isAborted = () => false) {
  const base = fileName.slice(0, -'.egdesk'.length)
  for (let index = 1; index <= 99; index++) {
    if (isAborted()) fail('PORTABLE_EXPORT_FAILED', 'Export sink was aborted', 500)
    const candidate = index === 1 ? fileName : `${base} (${index}).egdesk`
    const target = path.join(directory, candidate)
    try { await fsp.link(tempPath, target) }
    catch (error) {
      if (error.code === 'EEXIST') continue
      if (!['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(error.code)) throw error
      // Hard links are unavailable on this volume: exclusive copy, still never replacing a file.
      try { await fsp.copyFile(tempPath, target, constants.COPYFILE_EXCL) }
      catch (copyError) { if (copyError.code === 'EEXIST') continue; throw copyError }
    }
    if (isAborted()) {
      await fsp.rm(target, { force: true }).catch(() => {})
      fail('PORTABLE_EXPORT_FAILED', 'Export sink was aborted', 500)
    }
    await fsp.rm(tempPath, { force: true })
    return candidate
  }
  fail('PORTABLE_EXPORT_NAME_TAKEN', 'Too many exported files share this name', 409)
}
export async function portableSourceBytes(input, location, maxBytes) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('PORTABLE_HTTP_INPUT', 'Expected an import source object')
  const { fileRef, bundle } = input
  if (fileRef !== undefined) {
    if (!plain(fileRef)) fail('PORTABLE_HTTP_INPUT', 'fileRef must be an object with exportFile')
    return readExportFile(location().directory, fileRef.exportFile, maxBytes)
  }
  if (typeof bundle !== 'string') fail('PORTABLE_HTTP_INPUT', 'bundle must be base64 file bytes')
  if (bundle.length > Math.ceil(maxBytes / 3) * 4 || bundle.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(bundle)) {
    if (bundle.length > Math.ceil(maxBytes / 3) * 4) fail('PORTABLE_FILE_TOO_LARGE', `The file exceeds ${maxBytes} bytes`, 413)
    fail('PORTABLE_HTTP_INPUT', 'bundle must be base64 file bytes')
  }
  const bytes = Buffer.from(bundle, 'base64')
  if (!bytes.length) fail('PORTABLE_HTTP_INPUT', 'bundle is empty')
  if (bytes.length > maxBytes) fail('PORTABLE_FILE_TOO_LARGE', `The file exceeds ${maxBytes} bytes`, 413)
  return bytes
}

async function readExportFile(directory, name, maxBytes) {
  if (typeof name !== 'string' || !EXPORT_FILE.test(name) || name.includes('..')) fail('PORTABLE_HTTP_INPUT', 'fileRef.exportFile must be a .egdesk file name from the export folder')
  const cleanDir = normalizedExportDir(directory)
  if (!cleanDir) fail('PORTABLE_FILE_NOT_FOUND', 'The exported file was not found', 404)
  let handle
  try {
    if (await hasSymlinkAncestor(cleanDir)) fail('PORTABLE_FILE_NOT_FOUND', 'The exported file was not found', 404)
    const dirInfo = await fsp.lstat(cleanDir)
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) fail('PORTABLE_FILE_NOT_FOUND', 'The exported file was not found', 404)
    handle = await fsp.open(path.join(cleanDir, name), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  }
  catch (error) {
    if (['ENOENT', 'ELOOP', 'ENOTDIR', 'EISDIR'].includes(error.code)) fail('PORTABLE_FILE_NOT_FOUND', 'The exported file was not found', 404)
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) fail('PORTABLE_FILE_NOT_FOUND', 'The exported file was not found', 404)
    if (info.size > maxBytes) fail('PORTABLE_FILE_TOO_LARGE', `The file exceeds ${maxBytes} bytes`, 413)
    // Never let a concurrently growing file exceed the read budget.
    const bytes = Buffer.allocUnsafe(info.size + 1)
    let total = 0
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total)
      if (!bytesRead) break
      total += bytesRead
    }
    if (total > maxBytes) fail('PORTABLE_FILE_TOO_LARGE', `The file exceeds ${maxBytes} bytes`, 413)
    if (total !== info.size) fail('PORTABLE_FILE_DAMAGED', 'The exported file changed while it was read')
    return bytes.subarray(0, total)
  } finally { await handle.close() }
}

// ── Export: read the stores into an in-memory, pinned graph ──
/** Every string under a 'draftId' key in a Board/Desk body (File cards keep their working copy there). */
function draftIdsIn(body, found = new Set(), depth = 0) {
  if (depth > 100 || !body || typeof body !== 'object') return found
  for (const [key, child] of Object.entries(body)) {
    if (key === 'draftId' && typeof child === 'string' && child) found.add(child)
    else draftIdsIn(child, found, depth + 1)
  }
  return found
}
function chatThreadIdsIn(body) {
  const ids = new Set()
  for (const card of Array.isArray(body?.cards) ? body.cards : []) {
    const id = card?.type === 'chat' ? card.runtimeState?.activeThreadId : null
    if (typeof id === 'string' && id) ids.add(id)
  }
  return ids
}
function selectChats(chat, threadIds, limits) {
  const matches = thread => threadIds === null || threadIds.has(thread.clientThreadId)
    || [...threadIds].some(id => thread.clientThreadId.startsWith(`${id}-binding-`))
  const chosen = []
  const seenCursors = new Set()
  let omitted = 0, listed = 0, pages = 0, emptyPages = 0, cursor = null
  while (listed < MAX_LISTED_CONVERSATIONS) {
    if (++pages > MAX_LISTED_CONVERSATIONS) fail('CHAT_STORE_CORRUPT', 'Local chat cursor did not advance', 500)
    const page = chat.listConversations({ cursor, limit: 100 })
    const threads = Array.isArray(page?.threads) ? page.threads : []
    for (const thread of threads) {
      listed++
      if (!matches(thread)) continue
      if (chosen.length < limits.maxChats) chosen.push(thread)
      else omitted++
    }
    if (!page?.hasMore || !page?.nextCursor) break
    if (threads.length === 0) {
      if (++emptyPages > 16) fail('CHAT_STORE_CORRUPT', 'Local chat cursor did not advance', 500)
    } else {
      emptyPages = 0
    }
    if (page.nextCursor === cursor || seenCursors.has(page.nextCursor)) {
      fail('CHAT_STORE_CORRUPT', 'Local chat cursor did not advance', 500)
    }
    seenCursors.add(page.nextCursor)
    cursor = page.nextCursor
  }
  return { chosen, omitted }
}
function exportChat(chat, thread, limits, counts) {
  const runs = []
  let afterSeq = 0, truncated = false
  while (true) {
    const page = chat.listRuns(thread.clientThreadId, { afterSeq, limit: 500 })
    for (const run of page.runs) {
      if (runs.length >= limits.maxRunsPerChat) { truncated = true; break }
      const { firstSeq, lastSeq, clientThreadId, ...rest } = run
      runs.push(sanitizeTree(rest, { nulls: CHAT_NULLS, maskText: true }, counts))
    }
    if (truncated || !page.hasMore) break
    if (!Number.isSafeInteger(page.nextCursor) || page.nextCursor <= afterSeq) fail('CHAT_STORE_CORRUPT', 'Local chat cursor did not advance', 500)
    afterSeq = page.nextCursor
  }
  const title = typeof thread.title === 'string' ? publicText(thread.title, MAX_CHAT_TITLE) : null
  return { kind: KIND.chat, v: 1, clientThreadId: thread.clientThreadId, title, createdAt: safeTime(thread.createdAt), updatedAt: safeTime(thread.updatedAt), truncated, runs }
}
function exportProfiles(profiles) {
  const templates = new Map(PROFILE_TEMPLATES.map(item => [item.id, profileHash(item.body)]))
  const chosen = []
  for (const summary of profiles.list().profiles) {
    const view = profiles.get(summary.id)
    const record = view?.active ?? view?.head
    if (!record) continue
    // Unchanged built-in examples exist on every install; edited ones travel.
    if (view.origin === 'template' && templates.get(view.id) === record.hash) continue
    chosen.push({ kind: KIND.profile, v: 1, lifecycle: view.lifecycle === 'active' ? 'active' : 'draft', body: portableProfileBody(record.body) })
  }
  return chosen
}
// All a Desk without its chats says about them: how the chat panel was shown. Named one by one, so a field added
// to the record later (words, files or evidence of a message on its way) stays here on its own. The two keys are already null.
const CHAT_VIEW_FIELDS = ['codexAccountKey', 'localHistoryBackupKey', 'hudView', 'recentEngineId']
function exportDeskState(state, includeChats, counts) {
  const value = sanitizeTree(state, { nulls: DESK_NULLS, maskText: true }, counts)
  if (plain(value.chat)) {
    value.chat = includeChats
      ? sanitizeTree(value.chat, { nulls: CHAT_NULLS, maskText: true }, counts)
      // Conversation text stays here unless the user chose to include chats.
      : { threads: [], activeThreadId: null, threadDrafts: {}, ...Object.fromEntries(CHAT_VIEW_FIELDS.filter(key => Object.hasOwn(value.chat, key)).map(key => [key, value.chat[key]])) }
  }
  return value
}

function isExportableBoard(desk, board) {
  if (!board || typeof board !== 'object' || typeof board.boardId !== 'string' || !board.boardId) return false
  if (board.lifecycle && board.lifecycle !== 'active') return false
  if (typeof desk?.boardAgentAskLifecycle === 'function') {
    try {
      const life = desk.boardAgentAskLifecycle(board.boardId, 'get')
      if (life && typeof life === 'object' && life.lifecycle && life.lifecycle !== 'active') return false
    } catch {
      return false
    }
  }
  return true
}

async function collectExport({ desk, chat, profiles, attachments, fileDrafts, scope, boardId, include, limits, now }) {
  const counts = { privateFields: 0, identifiers: 0, maskedTexts: 0 }
  const rawNow = now()
  const exportedAt = typeof rawNow === 'number' && Number.isFinite(rawNow) && rawNow >= 0 && rawNow <= Number.MAX_SAFE_INTEGER ? Math.floor(rawNow) : Date.now()
  const model = { scope, exportedAt, include, desk: null, board: null, boards: [], chats: [], profiles: [], attachments: [], fileDrafts: [], extras: null }
  let threadIds = null, rootTitle = 'Desk', bytes = 0
  const encoded = []
  const add = (type, title, payload) => {
    const json = Buffer.from(JSON.stringify(payload))
    bytes += json.length
    if (bytes > limits.maxContentBytes) fail('PORTABLE_EXPORT_TOO_LARGE', `The export exceeds ${limits.maxContentBytes} bytes; nothing was written`, 413)
    encoded.push({ type, title, json })
  }
  let exportableBoards = []
  if (scope === 'board') {
    const found = desk.board(boardId)
    if (!found || !isExportableBoard(desk, found)) fail('BOARD_NOT_FOUND', 'Board does not exist', 404)
    const safeTitle = sanitizeTitle(found.title)
    const sanitizedBody = stripDanglingParent(sanitizeTree(found.head.body, { nulls: DESK_NULLS, maskText: true }, counts), new Set([found.boardId]))
    model.board = { boardId: found.boardId, title: safeTitle, body: sanitizedBody }
    threadIds = chatThreadIdsIn(found.head.body)
    rootTitle = safeTitle
  } else {
    const current = desk.current()
    exportableBoards = desk.listBoards().boards.filter(item => isExportableBoard(desk, item))
    if (current.state === null && !exportableBoards.length) fail('PORTABLE_NOTHING_TO_EXPORT', 'There is no Desk or saved Board to export', 409)
    model.desk = current.state === null ? null : exportDeskState(current.state, include.chats, counts)
  }
  // Opt-in extras (D-R3: off unless asked). Read before the root so its
  // manifest can list what was included and what was left out.
  const boardIds = scope === 'board' ? new Set([boardId]) : new Set(exportableBoards.map(item => item.boardId))
  const extras = (include.attachments || include.fileDrafts)
    ? await collectPortableExtras({ attachments, fileDrafts, include, scope, boardIds,
      threadIds: scope === 'board' ? threadIds : null, draftIds: scope === 'board' ? draftIdsIn(model.board.body) : null })
    : { entries: [], manifest: { attachments: null, fileDrafts: null } }
  model.extras = extras.manifest
  // The root goes first in the size budget; children follow.
  const rootPayload = scope === 'board'
    ? { kind: KIND.root, v: 1, scope, exportedAt, include, extras: extras.manifest, board: model.board }
    : { kind: KIND.root, v: 1, scope, exportedAt, include, extras: extras.manifest, desk: { state: model.desk } }
  add('root', rootTitle, rootPayload)
  if (scope === 'desk') {
    for (const summary of exportableBoards) {
      const found = desk.board(summary.boardId)
      if (!found || !isExportableBoard(desk, found)) continue
      const safeTitle = sanitizeTitle(found.title)
      const sanitizedBody = stripDanglingParent(sanitizeTree(found.head.body, { nulls: DESK_NULLS, maskText: true }, counts), boardIds)
      const payload = { kind: KIND.board, v: 1, boardId: found.boardId, title: safeTitle, body: sanitizedBody }
      model.boards.push(payload)
      add('board', safeTitle, payload)
    }
  }
  let chatsOmitted = 0
  if (include.chats) {
    if (!chat) fail('PORTABLE_CHAT_STORE_UNAVAILABLE', 'Local chat storage is unavailable', 503)
    const { chosen, omitted } = selectChats(chat, threadIds, limits)
    chatsOmitted = omitted
    for (const thread of chosen) {
      const payload = exportChat(chat, thread, limits, counts)
      model.chats.push(payload)
      add('chat', payload.title, payload)
    }
  }
  if (include.profiles) {
    if (!profiles) fail('PORTABLE_PROFILE_STORE_UNAVAILABLE', 'Local profile storage is unavailable', 503)
    for (const payload of exportProfiles(profiles)) {
      model.profiles.push(payload)
      add('profile', payload.body.name, payload)
    }
  }
  for (const entry of extras.entries) {
    model[entry.type === 'attachment' ? 'attachments' : 'fileDrafts'].push(entry.payload)
    add(entry.type, entry.title, entry.payload)
  }
  return { model, encoded, counts, chatsOmitted, rootId: scope }
}
function exportGraph({ encoded, rootId }) {
  const objects = new Map()
  const nodes = new Map()
  const index = { board: 0, chat: 0, profile: 0, attachment: 0, fileDraft: 0 }
  const children = []
  let root = null
  for (const item of encoded) {
    const hash = createObjectHash(item.json)
    objects.set(hash, item.json)
    if (item.type === 'root') {
      root = { id: rootId, type: 'board', scopeRootId: rootId, title: manifestTitle(item.title, rootId === 'desk' ? 'Desk' : 'Board'), refs: [], objects: [{ sha256: hash, role: 'body' }] }
      continue
    }
    const id = `${item.type}-${++index[item.type]}`
    const fallback = `${CHILD_LABEL[item.type]} ${index[item.type]}`
    nodes.set(id, { id, type: CHILD_TYPE[item.type], scopeRootId: rootId, title: manifestTitle(item.title, fallback), refs: [], objects: [{ sha256: hash, role: 'body' }] })
    children.push(id)
  }
  root.refs = children
  nodes.set(rootId, root)
  return { nodes, objects }
}
const createObjectHash = bytes => createHash('sha256').update(bytes).digest('hex')

function memoryObjectProvider({ nodes, objects }, rootId, exportedAt) {
  return {
    async openExportSnapshot() {
      return {
        getNode: async id => nodes.get(id) ?? null,
        listEvents: async () => [{ id: 'exported', ownerId: rootId, kind: 'state', at: exportedAt }],
        getObjectMeta: async hash => objects.has(hash) ? { size: objects.get(hash).length, portableApproved: true, scopeRootId: rootId } : null,
        openObject: async hash => Readable.from([objects.get(hash)]),
        close: async () => {},
      }
    },
  }
}
const exportOnlyStore = {
  beginStage: async () => fail('PORTABLE_ERROR', 'Import staging is not available during export', 500),
  reopenRepresentative: async () => false,
}
const importOnlyProvider = { openExportSnapshot: async () => fail('PORTABLE_ERROR', 'Export is not available during import', 500) }

// ── Import: staged in memory, parsed, validated, then written ──
const ENVELOPE_DAMAGE = new Set(['ENVELOPE_MAGIC', 'ENVELOPE_HEADER', 'ENVELOPE_POLICY', 'ENVELOPE_SIZE', 'ENVELOPE_TAG', 'ENVELOPE_TRAILING', 'TRUNCATED_ENVELOPE'])
/** Decrypt errors become PASSWORD_REQUIRED, DECRYPT_FAILED (wrong passphrase or altered bytes) or stay as envelope damage. */
export function classifyingEnvelope(envelope) {
  return {
    ...envelope,
    decrypt(source, password, options) {
      const inner = envelope.decrypt(source, password, options)
      return Readable.from((async function* () {
        try { for await (const part of inner) yield part }
        catch (error) {
          if (error instanceof PortableBundleError && (ENVELOPE_DAMAGE.has(error.code) || ['MEMORY_BUDGET', 'CANCELLED', 'PASSWORD_REQUIRED'].includes(error.code))) throw error
          throw new PortableBundleError('DECRYPT_FAILED', 'The passphrase is wrong or the file was changed')
        }
      })())
    },
  }
}
function memoryStage(maxBytes) {
  const objects = new Map()
  let total = 0
  const stage = {
    encryptedStaging: true, // Staged bytes stay in this process's memory; nothing reaches disk before commit.
    objects,
    manifest: null,
    onCommit: null,
    async putObject({ sha256, stream }) {
      const parts = []
      let size = 0
      for await (const part of stream) {
        const bytes = Buffer.from(part)
        size += bytes.length
        total += bytes.length
        if (total > maxBytes) throw new PortableBundleError('MEMORY_BUDGET', 'Bundle content exceeds the import limit')
        parts.push(bytes)
      }
      objects.set(sha256, Buffer.concat(parts, size))
    },
    async commitCopy(payload) {
      if (typeof stage.onCommit !== 'function') fail('PORTABLE_ERROR', 'Import was not prepared', 500)
      return stage.onCommit(payload)
    },
    async abort() { objects.clear() },
  }
  return stage
}
export function mapReadError(error) {
  if (typeof error?.httpStatus === 'number') return error
  const code = error?.code
  if (code === 'DECRYPT_FAILED') return Object.assign(new Error('The passphrase is wrong or the file was changed; nothing was imported'), { code: 'PORTABLE_PASSPHRASE_INVALID', httpStatus: 400, encrypted: true })
  if (code === 'PASSWORD_REQUIRED') return Object.assign(new Error('This file is locked with a passphrase'), { code: 'PORTABLE_PASSPHRASE_REQUIRED', httpStatus: 400, encrypted: true })
  if (code === 'REVIEW_HANDOFF') return Object.assign(new Error('Open this file in Review handoff, not Board or Desk import'), { code: 'PORTABLE_REVIEW_HANDOFF', httpStatus: 400 })
  if (code === 'UNSUPPORTED_VERSION') return Object.assign(new Error('This file was made by a newer EG-Desk'), { code: 'PORTABLE_VERSION_UNSUPPORTED', httpStatus: 400 })
  if (code === 'MEMORY_BUDGET' || code === 'ARCHIVE_BUDGET') return Object.assign(new Error('The file content exceeds the import limit; nothing was imported'), { code: 'PORTABLE_FILE_TOO_LARGE', httpStatus: 413 })
  if (code === 'CRYPTO_UNAVAILABLE' || code === 'CODEC_UNAVAILABLE') return Object.assign(new Error('Portable bundle support is unavailable'), { code: 'PORTABLE_UNAVAILABLE', httpStatus: 503 })
  const reason = error instanceof PortableBundleError && typeof code === 'string' ? code : 'UNREADABLE_ARCHIVE'
  return Object.assign(new Error('The file is damaged or is not an EG-Desk bundle; nothing was imported'), { code: 'PORTABLE_FILE_DAMAGED', httpStatus: 400, reason })
}
export function mapExportError(error) {
  if (typeof error?.httpStatus === 'number') return error
  if (error?.code === 'MEMORY_BUDGET' || error?.code === 'ARCHIVE_BUDGET') return Object.assign(new Error('The export exceeds the bundle size limit; nothing was written'), { code: 'PORTABLE_EXPORT_TOO_LARGE', httpStatus: 413 })
  if (error?.code === 'CRYPTO_UNAVAILABLE' || error?.code === 'CODEC_UNAVAILABLE') return Object.assign(new Error('Portable bundle support is unavailable'), { code: 'PORTABLE_UNAVAILABLE', httpStatus: 503 })
  return Object.assign(new Error('The export could not be written; nothing was kept'), { code: 'PORTABLE_EXPORT_FAILED', httpStatus: 500, reason: typeof error?.code === 'string' ? error.code : null })
}

function exactFields(value, keys) {
  return plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
function readPayload(node, objects, budget = null) {
  if (!Array.isArray(node.objects) || node.objects.length !== 1 || node.objects[0].role !== 'body') damaged('UNSUPPORTED_CONTENT')
  const bytes = objects.get(node.objects[0].sha256)
  if (!bytes) damaged('MISSING_OBJECT')
  if (budget) {
    budget.total += bytes.length
    if (budget.total > budget.maxBytes) fail('PORTABLE_FILE_TOO_LARGE', 'The file content exceeds the import limit; nothing was imported', 413)
  }
  let value
  try { value = JSON.parse(UTF8_FATAL.decode(bytes)) } catch { damaged('INVALID_CONTENT') }
  if (!plain(value) || value.v !== 1) damaged('UNSUPPORTED_CONTENT')
  return value
}
const isTitle = value => value === null || typeof value === 'string'
/** The validated content model of a staged bundle, or PORTABLE_FILE_DAMAGED. */
function parseBundleContent(manifest, objects, maxBytes = PORTABLE_LIMITS.maxBundleBytes) {
  if (!Array.isArray(manifest?.roots) || manifest.roots.length !== 1) damaged('UNSUPPORTED_CONTENT')
  const byId = new Map(manifest.nodes.map(node => [node.id, node]))
  const root = byId.get(manifest.roots[0])
  if (!root || root.type !== 'board') damaged('UNSUPPORTED_CONTENT')
  const budget = { total: 0, maxBytes }
  const top = readPayload(root, objects, budget)
  if (top.kind !== KIND.root || !['desk', 'board'].includes(top.scope)) damaged('UNSUPPORTED_CONTENT')
  // Files from before the opt-in extras have no 'extras' and a two-key include.
  const legacy = !Object.hasOwn(top, 'extras')
  const includeKeys = legacy ? ['chats', 'profiles'] : ['chats', 'profiles', 'attachments', 'fileDrafts']
  if (!exactFields(top, ['kind', 'v', 'scope', 'exportedAt', 'include', ...(legacy ? [] : ['extras']), top.scope]) || safeTime(top.exportedAt) === null
      || !exactFields(top.include, includeKeys) || includeKeys.some(key => typeof top.include[key] !== 'boolean')) damaged('INVALID_CONTENT')
  const include = { attachments: false, fileDrafts: false, ...top.include }
  const extras = legacy ? { attachments: null, fileDrafts: null } : top.extras
  validateExtrasManifest(extras, include, damaged)
  const model = { scope: top.scope, exportedAt: top.exportedAt, include, desk: null, board: null, boards: [], chats: [], profiles: [], attachments: [], fileDrafts: [], extras }
  const boardPayload = value => {
    if (!exactFields(value, ['boardId', 'title', 'body']) && !exactFields(value, ['kind', 'v', 'boardId', 'title', 'body'])) damaged('INVALID_CONTENT')
    if (typeof value.boardId !== 'string' || !isTitle(value.title) || !plain(value.body)) damaged('INVALID_CONTENT')
    return { boardId: value.boardId, title: value.title, body: value.body }
  }
  if (top.scope === 'board') model.board = boardPayload(top.board)
  else {
    if (!exactFields(top.desk, ['state']) || (top.desk.state !== null && !plain(top.desk.state))) damaged('INVALID_CONTENT')
    model.desk = top.desk.state
  }
  if (manifest.nodes.length !== root.refs.length + 1) damaged('UNSUPPORTED_CONTENT')
  const seenBoardIds = new Set()
  const seenThreadIds = new Set()
  for (const id of root.refs) {
    const node = byId.get(id)
    if (!node || node.id === root.id || node.refs.length) damaged('UNSUPPORTED_CONTENT')
    const value = readPayload(node, objects, budget)
    if (node.type === 'board' && value.kind === KIND.board && top.scope === 'desk') {
      const board = boardPayload(value)
      if (seenBoardIds.has(board.boardId)) damaged('DUPLICATE_ID')
      seenBoardIds.add(board.boardId)
      model.boards.push(board)
    } else if (node.type === 'chat' && value.kind === KIND.chat) {
      if (!exactFields(value, ['kind', 'v', 'clientThreadId', 'title', 'createdAt', 'updatedAt', 'truncated', 'runs'])
          || typeof value.clientThreadId !== 'string' || !value.clientThreadId.trim() || value.clientThreadId.length > 512 || value.clientThreadId.includes('\0')
          || !isTitle(value.title) || typeof value.truncated !== 'boolean' || !Array.isArray(value.runs) || !value.runs.every(plain)
          || ![value.createdAt, value.updatedAt].every(time => time === null || safeTime(time) !== null)) damaged('INVALID_CONTENT')
      if (seenThreadIds.has(value.clientThreadId)) damaged('DUPLICATE_ID')
      seenThreadIds.add(value.clientThreadId)
      model.chats.push(value)
    } else if (node.type === 'artifact' && value.kind === KIND.profile) {
      if (!exactFields(value, ['kind', 'v', 'lifecycle', 'body']) || !['active', 'draft'].includes(value.lifecycle) || !plain(value.body)) damaged('INVALID_CONTENT')
      model.profiles.push(value)
    } else if (node.type === 'artifact' && (value.kind === EXTRA_KIND.attachment || value.kind === EXTRA_KIND.fileDraft)) {
      const entry = parseExtraEntry(value, damaged)
      if (!include[entry.type === 'attachment' ? 'attachments' : 'fileDrafts']) damaged('MANIFEST_MISMATCH')
      model[entry.type === 'attachment' ? 'attachments' : 'fileDrafts'].push(entry)
    } else damaged('UNSUPPORTED_CONTENT')
  }
  if (top.scope === 'desk' && model.desk === null && !model.boards.length) damaged('INVALID_CONTENT')
  matchExtrasManifest(extras, model.attachments, model.fileDrafts, damaged)
  if (hasPrivateKey(model.desk) || hasPrivateKey(model.board?.body) || model.boards.some(item => hasPrivateKey(item.body)) || model.chats.some(item => hasPrivateKey(item.runs)) || model.profiles.some(item => hasPrivateKey(item.body))) {
    fail('PORTABLE_PRIVATE_FIELD', 'The file contains a private field (password, token, key); nothing was imported')
  }
  return model
}
export function summarizeContent(model) {
  const boards = model.scope === 'board' ? [model.board] : model.boards
  const deskCards = cardCount(model.desk)
  const boardCards = boards.reduce((sum, item) => sum + cardCount(item.body), 0)
  return {
    scope: model.scope, exportedAt: model.exportedAt,
    title: model.scope === 'board' ? model.board.title : null,
    desk: model.scope === 'desk' && model.desk !== null,
    boards: boards.length, cards: deskCards + boardCards, deskCards,
    chats: model.chats.length, profiles: model.profiles.length,
    ...summarizeExtras(model),
  }
}

function freshBoardId(taken) {
  for (;;) {
    const id = `agenda-import-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    if (!taken.has(id)) return id
  }
}
function freshThreadId(isTaken) {
  for (;;) {
    const id = `thread-import-${randomBytes(6).toString('hex')}`
    if (!isTaken(id)) return id
  }
}
function jsonBytes(value, max, code, name) {
  const size = Buffer.byteLength(JSON.stringify(value))
  if (size > max) fail(code, `${name} exceeds ${max} bytes; nothing was imported`, 413)
}
/** Choose IDs, rewrite references and validate everything. Writes nothing. */
function planImport(model, { desk, chat, profiles, attachments, fileDrafts }) {
  if (!desk) fail('PORTABLE_STORE_UNAVAILABLE', 'Local Desk storage is unavailable', 503)
  if (model.attachments.length && typeof attachments?.importCopy !== 'function') fail('PORTABLE_ATTACHMENT_STORE_UNAVAILABLE', 'Attachment storage is unavailable; nothing was imported', 503)
  if (model.fileDrafts.length && typeof fileDrafts?.importDraft !== 'function') fail('PORTABLE_DRAFT_STORE_UNAVAILABLE', 'File draft storage is unavailable; nothing was imported', 503)
  if (model.chats.length && !chat) fail('PORTABLE_CHAT_STORE_UNAVAILABLE', 'Local chat storage is unavailable', 503)
  if (model.profiles.length && !profiles) fail('PORTABLE_PROFILE_STORE_UNAVAILABLE', 'Local profile storage is unavailable', 503)
  const counts = { privateFields: 0, identifiers: 0, maskedTexts: 0 }
  const usedBoards = desk.boardIds()
  const sourceBoards = model.scope === 'board' ? [model.board] : model.boards
  if (usedBoards.size + sourceBoards.length > MAX_BOARDS) fail('PORTABLE_LIMIT', `At most ${MAX_BOARDS} Boards can be kept; nothing was imported`, 409)
  const idMap = new Map()
  const boardIdMap = new Map()
  const takenBoards = new Set(usedBoards)
  const boards = sourceBoards.map(item => {
    let boardId = BOARD_ID.test(item.boardId) && !takenBoards.has(item.boardId) ? item.boardId : freshBoardId(takenBoards)
    takenBoards.add(boardId)
    boardIdMap.set(item.boardId, boardId)
    if (boardId !== item.boardId && item.boardId.length >= MIN_REMAP_ID) idMap.set(item.boardId, boardId)
    return { sourceBoardId: item.boardId, boardId, title: item.title, body: item.body }
  })
  const takenThreads = new Set()
  const threadTaken = id => takenThreads.has(id) || chat.getConversation(id) !== null
  const chats = model.chats.map(item => {
    const clientThreadId = threadTaken(item.clientThreadId) ? freshThreadId(threadTaken) : item.clientThreadId
    takenThreads.add(clientThreadId)
    if (clientThreadId !== item.clientThreadId && item.clientThreadId.length >= MIN_REMAP_ID) idMap.set(item.clientThreadId, clientThreadId)
    return { source: item, clientThreadId }
  })
  const deskRules = { nulls: DESK_NULLS, maskText: true }
  const state = model.desk === null ? null : (() => {
    const value = remapTree(sanitizeTree(model.desk, deskRules, counts), idMap)
    if (plain(value.chat)) value.chat = sanitizeTree(value.chat, { nulls: CHAT_NULLS, maskText: true }, counts)
    jsonBytes(value, MAX_DESK_STATE_BYTES, 'PORTABLE_FILE_TOO_LARGE', 'The Desk state')
    return value
  })()
  const importedBoardIds = new Set(boards.map(item => item.boardId))
  for (const item of boards) {
    const rawParent = plain(item.body?.agenda) && typeof item.body.agenda.parentBoardId === 'string' && item.body.agenda.parentBoardId
      ? item.body.agenda.parentBoardId
      : null
    const body = remapTree(sanitizeTree(item.body, deskRules, counts), idMap)
    if (plain(body.agenda)) {
      const remappedParent = rawParent && boardIdMap.has(rawParent) ? boardIdMap.get(rawParent) : body.agenda.parentBoardId
      body.agenda = { ...body.agenda, id: item.boardId, ...(remappedParent !== undefined ? { parentBoardId: remappedParent } : {}) }
    }
    const cleanBody = stripDanglingParent(body, importedBoardIds)
    jsonBytes(cleanBody, MAX_BOARD_BODY_BYTES, 'PORTABLE_FILE_TOO_LARGE', 'A Board')
    item.title = sanitizeTitle(item.title)
    item.body = cleanBody
  }
  validateImportedBoardTree(boards)
  const validChatId = value => typeof value === 'string' && Boolean(value.trim()) && value.length <= 512 && !value.includes('\0')
  const validOptionalChatId = value => value == null || validChatId(value)
  const validRefList = value => value === undefined || (Array.isArray(value) && value.length <= 10000 && value.every(validChatId))
  const validChatRefs = input => {
    const sourceRefs = Array.isArray(input.sourceRefs) ? input.sourceRefs : []
    const artifacts = Array.isArray(input.artifacts) ? input.artifacts : []
    const messages = Array.isArray(input.messages) ? input.messages : []
    const activities = Array.isArray(input.activities) ? input.activities : []
    const nestedSources = [...messages, ...activities].flatMap(item => [
      ...(Array.isArray(item?.sourceRefs) ? item.sourceRefs : []),
      ...(Array.isArray(item?.detail?.sourceRefs) ? item.detail.sourceRefs : []),
    ])
    if (!validRefList(input.contextRefs) || !validRefList(input.contextSnapshotIds) || !validRefList(input.context?.contextSnapshotIds)
        || !validRefList(input.artifactRefs) || !validRefList(input.boardRefs)) return false
    const packetIds = [...sourceRefs, ...nestedSources].map(ref => ref?.packetId ?? ref?.snapshotId).filter(Boolean)
    const artifactIds = artifacts.map(item => item?.id).filter(Boolean)
    const combinedContext = [...(input.contextRefs ?? []), ...(input.contextSnapshotIds ?? []), ...(input.context?.contextSnapshotIds ?? []), ...packetIds]
    const combinedArtifact = [...(input.artifactRefs ?? []), ...artifactIds]
    return combinedContext.length <= 10000 && combinedContext.every(validChatId)
      && combinedArtifact.length <= 10000 && combinedArtifact.every(validChatId)
  }
  const fitsDepth = (value, maxDepth, depth = 0) => {
    if (depth > maxDepth) return false
    if (!value || typeof value !== 'object') return true
    if (Array.isArray(value)) return value.every(item => fitsDepth(item, maxDepth, depth + 1))
    return Object.values(value).every(child => fitsDepth(child, maxDepth, depth + 1))
  }
  const chatPlans = chats.map(({ source, clientThreadId }) => {
    const seenRunIds = new Set()
    const seenMessages = new Map()
    const runs = source.runs.map((run, runIndex) => {
      const clean = sanitizeTree(run, { nulls: CHAT_NULLS, maskText: true }, counts)
      delete clean.clientThreadId
      delete clean.firstSeq
      delete clean.lastSeq
      if (!Array.isArray(clean.messages) || !validOptionalChatId(clean.requestId) || !validOptionalChatId(clean.localRunId)
          || !validChatRefs(clean) || !fitsDepth(clean, 62)) {
        damaged('INVALID_CHAT_CONTENT')
      }
      const duplicateRun = clean.localRunId != null && seenRunIds.has(clean.localRunId)
      if (clean.localRunId != null) seenRunIds.add(clean.localRunId)
      const runSlot = clean.localRunId != null ? `explicit:${clean.localRunId}` : `auto:${runIndex}`
      const effectiveLocalRunId = clean.localRunId ?? `lr-${'0'.repeat(32)}`
      for (let msgIndex = 0; msgIndex < clean.messages.length; msgIndex++) {
        const message = clean.messages[msgIndex]
        if (!plain(message) || !['user', 'assistant'].includes(message.role) || typeof message.text !== 'string'
            || !validOptionalChatId(message.localMessageId) || !validChatRefs(message)) {
          damaged('INVALID_CHAT_CONTENT')
        }
        if (!duplicateRun) {
          if (message.localMessageId != null) {
            const key = `explicit:${message.localMessageId}`
            const prior = seenMessages.get(key)
            if (prior && (prior.runSlot !== runSlot || prior.role !== message.role)) damaged('INVALID_CHAT_CONTENT')
            seenMessages.set(key, { runSlot, role: message.role })
          } else {
            const nativeKey = typeof message.id === 'string' ? message.id : typeof message.messageId === 'string' ? message.messageId : String(msgIndex)
            const key = `derived:${runSlot}\0${nativeKey}`
            const prior = seenMessages.get(key)
            if (prior && prior.role !== message.role) damaged('INVALID_CHAT_CONTENT')
            seenMessages.set(key, { runSlot, role: message.role })
          }
        }
        const effectiveLocalMsgId = message.localMessageId ?? `lm-${'0'.repeat(32)}`
        jsonBytes({ ...message, localMessageId: effectiveLocalMsgId, localRunId: effectiveLocalRunId, requestId: clean.requestId ?? null, seq: 0 }, MAX_CHAT_RECORD_BYTES, 'PORTABLE_FILE_TOO_LARGE', 'A chat message')
      }
      jsonBytes({ ...clean, localRunId: effectiveLocalRunId, requestId: clean.requestId ?? null, firstSeq: 0, lastSeq: 0 }, MAX_CHAT_RECORD_BYTES, 'PORTABLE_FILE_TOO_LARGE', 'A chat run')
      return clean
    })
    const snapshot = { protocolVersion: 2, conversationId: null, truncated: source.truncated, historyComplete: true, runs }
    jsonBytes(snapshot, MAX_CHAT_IMPORT_BYTES, 'PORTABLE_FILE_TOO_LARGE', 'A conversation')
    const title = typeof source.title === 'string' ? publicText(source.title, MAX_CHAT_TITLE) : null
    return { sourceThreadId: source.clientThreadId, clientThreadId, title, createdAt: source.createdAt, snapshot }
  })
  let profilePlans = []
  if (model.profiles.length) {
    const existing = new Set()
    const listed = profiles.list({ includeArchived: true }).profiles
    for (const summary of listed) {
      const view = profiles.get(summary.id)
      for (const record of [view?.active, view?.head]) if (record?.hash) existing.add(record.hash)
    }
    const seen = new Set()
    profilePlans = model.profiles.map(item => {
      let body
      try { body = portableProfileBody(normalizeProfileBody(item.body)) } catch { damaged('INVALID_PROFILE_CONTENT') }
      const hash = profileHash(body)
      const duplicate = existing.has(hash) || seen.has(hash)
      seen.add(hash)
      return { body, lifecycle: item.lifecycle, duplicate }
    })
    const added = profilePlans.filter(item => !item.duplicate).length
    if (listed.filter(item => item.lifecycle !== 'deleted').length + added > MAX_PROFILES) fail('PORTABLE_LIMIT', `At most ${MAX_PROFILES} profiles can be kept; nothing was imported`, 409)
  }
  return { scope: model.scope, state, boards, chats: chatPlans, profiles: profilePlans, attachments: model.attachments, fileDrafts: model.fileDrafts, counts }
}
/** Drafts → Desk (one transaction) → conversations → profiles → attachments. A later failure reports what was written. */
async function writeImport(plan, { desk, chat, profiles, attachments, fileDrafts }) {
  const written = { desk: null, boards: [], chats: [], profiles: [], attachments: [], fileDrafts: [] }
  const partial = error => {
    if (!written.desk && !written.boards.length && !written.chats.length && !written.profiles.length && !written.attachments.length && !written.fileDrafts.length) return error
    return Object.assign(new Error('The import stopped part way; the items listed in written were added'), { code: 'PORTABLE_IMPORT_PARTIAL', httpStatus: 500, written, reason: typeof error?.code === 'string' ? error.code : null })
  }
  try {
    // Drafts first: File cards in the imported Desk/Boards then point at the new draft IDs.
    const draftMap = await writePortableDrafts(plan, { fileDrafts }, written)
    const state = remapDraftReferences(plan.state, draftMap)
    const result = desk.importPortable({ state, boards: plan.boards.map(({ boardId, title, body }) => ({ boardId, title, body: remapDraftReferences(body, draftMap) })) })
    written.desk = result.desk ? { generation: result.desk.generation, unchanged: result.desk.unchanged } : null
    written.boards = result.boards.map((saved, index) => ({ boardId: saved.boardId, title: saved.title, sourceBoardId: plan.boards[index].sourceBoardId, idChanged: saved.boardId !== plan.boards[index].sourceBoardId }))
    for (const item of plan.chats) {
      chat.importConversationCopy({ clientThreadId: item.clientThreadId, title: item.title, createdAt: item.createdAt ?? Date.now(), importId: `portable-${randomUUID()}`, snapshot: item.snapshot })
      written.chats.push({ clientThreadId: item.clientThreadId, title: item.title, sourceThreadId: item.sourceThreadId, idChanged: item.clientThreadId !== item.sourceThreadId, runs: item.snapshot.runs.length })
    }
    for (const item of plan.profiles) {
      if (item.duplicate) { written.profiles.push({ profileId: null, name: item.body.name, status: 'duplicate', active: false, reviewRequired: false }); continue }
      // An Agent from a file is never turned on here, even if it was in use where
      // it was exported: it waits as a draft until the user reads its
      // instructions and activates it (reviewRequired on the profile).
      const created = profiles.importDraft(item.body, { format: 'egdesk' })
      written.profiles.push({ profileId: created.id, name: item.body.name, status: 'imported', active: false, reviewRequired: true })
    }
    await writePortableAttachments(plan, { attachments }, written)
  } catch (error) { throw partial(error) }
  return written
}
function verifyWritten(written, { desk, chat }) {
  if (!written) return false
  if (written.boards.some(item => !desk.board(item.boardId))) return false
  if (written.desk && desk.current().generation < written.desk.generation) return false
  if (written.chats.some(item => !chat?.getConversation(item.clientThreadId))) return false
  return true
}

/**
 * createPortableService({desk, chat, profiles, location, dependencies?, limits?, now?, home?})
 * desk/chat/profiles: store or () => store (null = unavailable).
 * location: () => {directory, folder} (default portableExportLocation()).
 */
export function createPortableService({ desk, chat, profiles, attachments = null, fileDrafts = null, location = () => portableExportLocation(), dependencies, limits: limitOverrides = {}, now = Date.now, home = os.homedir() } = {}) {
  const limits = Object.freeze({ ...PORTABLE_LIMITS, ...limitOverrides })
  const resolve = value => typeof value === 'function' ? value() : value ?? null
  let loading = null
  const loadDependencies = () => {
    if (dependencies) return Promise.resolve(dependencies)
    loading ??= loadEGDeskPortableDependencies().catch(() => {
      loading = null
      fail('PORTABLE_UNAVAILABLE', 'Portable bundle support is unavailable', 503)
    })
    return loading
  }
  let busy = false
  const exclusive = async action => {
    if (busy) fail('PORTABLE_BUSY', 'Another export or import is running', 409)
    busy = true
    try { return await action() } finally { busy = false }
  }
  const stores = () => ({ desk: resolve(desk), chat: resolve(chat), profiles: resolve(profiles), attachments: resolve(attachments), fileDrafts: resolve(fileDrafts) })

  async function openBundle(input, { apply }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('PORTABLE_HTTP_INPUT', 'Expected an import request object')
    if (input.passphrase !== undefined && input.passphrase !== null && (typeof input.passphrase !== 'string' || input.passphrase.length > MAX_PASSPHRASE_CHARS)) {
      fail('PORTABLE_HTTP_INPUT', `passphrase must be text of at most ${MAX_PASSPHRASE_CHARS} characters`)
    }
    const source = await portableSourceBytes(input, location, limits.maxBundleBytes)
    const deps = await loadDependencies()
    const encrypted = deps.envelope.isEncryptedPrefix(source)
    const passphrase = typeof input.passphrase === 'string' && input.passphrase ? input.passphrase : null
    if (encrypted && !passphrase) {
      if (!apply) return { encrypted: true, locked: true, bytes: source.length }
      fail('PORTABLE_PASSPHRASE_REQUIRED', 'This file is locked with a passphrase', 400, { encrypted: true })
    }
    let stage = null
    let written = null
    const context = stores()
    const service = createEGDeskPortableBundle({
      objectProvider: importOnlyProvider,
      importStore: {
        beginStage: async ({ manifest }) => { stage = memoryStage(limits.maxBundleBytes); stage.manifest = manifest; return stage },
        reopenRepresentative: async () => verifyWritten(written, context),
      },
      codec: deps.codec, envelope: classifyingEnvelope(deps.envelope),
    })
    let preview
    try { preview = await service.inspectImport({ source, ...(encrypted ? { password: passphrase } : {}) }) }
    catch (error) { throw mapReadError(error) }
    let model, plan
    try {
      model = parseBundleContent(stage.manifest, stage.objects, limits.maxBundleBytes)
      if (apply) plan = planImport(model, context)
    } catch (error) { await service.cancelImport({ importId: preview.importId }).catch(() => {}); throw error }
    const summary = summarizeContent(model)
    if (!apply) {
      await service.cancelImport({ importId: preview.importId })
      return { encrypted, locked: false, bytes: source.length, formatVersion: `${stage.manifest.version.major}.${stage.manifest.version.minor}`, ...summary }
    }
    stage.onCommit = async () => (written = await writeImport(plan, context))
    const applied = await service.applyNewCopy({ importId: preview.importId })
    return { mode: 'asNew', encrypted, verified: applied.status === 'imported-and-reopened', contents: summary, ...applied.receipt, redacted: plan.counts }
  }

  return {
    limits,
    async exportBundle(input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('PORTABLE_HTTP_INPUT', 'Expected an export request object')
      const { scope, boardId, include = {}, passphrase } = input
      if (scope !== 'desk' && scope !== 'board') fail('PORTABLE_HTTP_INPUT', 'scope must be desk or board')
      if (scope === 'board' && (typeof boardId !== 'string' || !boardId)) fail('PORTABLE_HTTP_INPUT', 'boardId is required for a Board export')
      if (!include || typeof include !== 'object' || Array.isArray(include)) fail('PORTABLE_HTTP_INPUT', 'include must be an object')
      // D-R3: attachments and File drafts stay out unless explicitly true.
      const chosen = { chats: include.chats === true, profiles: include.profiles === true, attachments: include.attachments === true, fileDrafts: include.fileDrafts === true }
      const secret = portableExportPassphrase(passphrase)
      return exclusive(async () => {
        const context = stores()
        if (!context.desk) fail('PORTABLE_STORE_UNAVAILABLE', 'Local Desk storage is unavailable', 503)
        const collected = await collectExport({ ...context, scope, boardId, include: chosen, limits, now })
        const graph = exportGraph(collected)
        const deps = await loadDependencies()
        const where = location()
        await ensureExportDirectory(where.directory)
        const service = createEGDeskPortableBundle({ objectProvider: memoryObjectProvider(graph, collected.rootId, collected.model.exportedAt), importStore: exportOnlyStore, codec: deps.codec, envelope: deps.envelope })
        let receipt, sink = null
        try {
          const plan = await service.planExport({ rootIds: [collected.rootId] })
          sink = await createExportSink(where.directory, exportFileName({ scope, title: collected.model.board?.title, at: collected.model.exportedAt }))
          receipt = await service.exportPlan({ planId: plan.planId, sink, ...(secret !== null ? { password: secret } : {}) })
        } catch (error) {
          await sink?.abort().catch(() => {})
          throw mapExportError(error)
        }
        return {
          fileName: receipt.fileName, bytes: receipt.size, encrypted: receipt.encrypted,
          contents: { ...summarizeContent(collected.model), chatsOmitted: collected.chatsOmitted },
          omitted: { attachments: collected.model.extras.attachments?.omitted ?? [], fileDrafts: collected.model.extras.fileDrafts?.omitted ?? [] },
          folder: where.folder, displayPath: homeRelativePath(path.join(where.directory, receipt.fileName), home),
          fileRef: { exportFile: receipt.fileName }, redacted: collected.counts,
        }
      })
    },
    inspectBundle(input) { return exclusive(() => openBundle(input, { apply: false })) },
    importBundle(input) { return exclusive(() => openBundle(input, { apply: true })) },
    async listExports() {
      const where = location()
      const cleanDir = normalizedExportDir(where.directory)
      if (!cleanDir) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
      if (await hasSymlinkAncestor(cleanDir)) fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
      let dirInfo = null
      try { dirInfo = await fsp.lstat(cleanDir) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (dirInfo && (!dirInfo.isDirectory() || dirInfo.isSymbolicLink())) {
        fail('PORTABLE_EXPORT_FOLDER_UNSAFE', 'The export folder is not a plain folder', 500)
      }
      let entries = []
      if (dirInfo) {
        try { entries = await fsp.readdir(cleanDir, { withFileTypes: true }) }
        catch (error) { if (error.code !== 'ENOENT') throw error }
      }
      const files = []
      for (const entry of entries) {
        if (!entry.isFile() || !EXPORT_FILE.test(entry.name) || entry.name.includes('..') || REVIEW_EXPORT_FILE.test(entry.name)) continue
        const info = await fsp.lstat(path.join(cleanDir, entry.name)).catch(() => null)
        if (!info?.isFile()) continue
        files.push({ fileName: entry.name, bytes: info.size, modifiedAt: Math.floor(info.mtimeMs), fileRef: { exportFile: entry.name } })
      }
      files.sort((a, b) => b.modifiedAt - a.modifiedAt || a.fileName.localeCompare(b.fileName))
      return { folder: where.folder, displayPath: homeRelativePath(cleanDir, home), files: files.slice(0, 100) }
    },
  }
}
