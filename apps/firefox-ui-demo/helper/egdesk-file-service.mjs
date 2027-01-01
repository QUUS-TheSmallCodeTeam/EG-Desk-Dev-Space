import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentMatchRanges, contentSnippet, createEGDeskGitReview, EGDESK_GIT_REVIEW_LIMITS } from './egdesk-git-review.mjs'
import { readText, writeText } from './egdesk-file-encoding.mjs'
import { projectReconnectState } from './egdesk-project-identity.mjs'
import { createDocumentCache, DOC_LIMITS, documentFormatOf, documentSourceText, extractDocument, isDocumentFile, sectionLabelAt, sliceDocument } from './egdesk-doc-extract.mjs'
import { isHardLinkToProtected, isProtectedFilePath } from './egdesk-protected-path.mjs'

const MAX_READ_BYTES = 8 * 1024 * 1024
const MAX_LIST = 200
const MAX_SEARCH = 100
const MAX_SEARCH_VISITS = 5000
const MAX_SEARCH_DEPTH = 12
const MAX_DIRECTORY_ENTRIES = 10_000
// How long a look nobody asked for waits for the disk before it is left out.
const DISK_PATIENCE_MS = 5000
const MAX_CONTENT_FILE_BYTES = 1024 * 1024
const MAX_CONTENT_FILES = 2000
// The file card gives up after 15 s; the search answers with what it has well before that.
const CONTENT_WALK_BUDGET_MS = 8000
const WALK_BATCH = 16
// Documents a search reads that it had not read before. They share the time of the walk.
const MAX_SEARCH_DOCUMENTS = 40
// Folders a name/content walk skips unless the caller asks to include them.
// Pattern from BloopAI/vibe-kanban (Apache-2.0)
// crates/services/src/services/file_search.rs:247-254 — pattern only.
export const DEFAULT_SEARCH_IGNORES = Object.freeze(['.git', 'node_modules', 'target', 'dist', 'build'])
const DEFAULT_SEARCH_IGNORES_FOLDED = new Set(DEFAULT_SEARCH_IGNORES.map(name => name.normalize('NFC').toLocaleLowerCase()))
const OPEN_NOFOLLOW_NONBLOCK = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)
const GIT_NOT_READY = new Set(['GIT_UNAVAILABLE'])
const toNative = posixPath => path.join(...posixPath.split('/'))
const toPosix = nativePath => nativePath.split(path.sep).join('/')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

export class FileSurfaceError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'FileSurfaceError'
    this.code = code
    this.details = details
  }
}

const fail = (code, message, details) => { throw new FileSurfaceError(code, message, details) }
const asObj = value => (value && typeof value === 'object' ? value : {})
const positiveLimit = (value, fallback, ceiling) => {
  if (value == null) return fallback
  if (!Number.isInteger(value) || value < 1 || value > ceiling) fail('INVALID_LIMIT', `Limit must be between 1 and ${ceiling}`)
  return value
}
const inside = (root, candidate) => {
  const rel = path.relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino
const sizeNumber = stat => Number(stat.size)
const stampFor = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
const revisionFor = (stat, digest) => `${stat.dev}:${stat.ino}:${digest}`
const documentIdentity = stat => ({ dev: stat.dev, ino: stat.ino, mtimeNs: stat.mtimeNs, size: stat.size })
const captureMime = name => name.toLowerCase().endsWith('.json') ? 'application/json'
  : name.toLowerCase().endsWith('.csv') ? 'text/csv'
    : name.toLowerCase().endsWith('.tsv') ? 'text/tab-separated-values' : 'text/plain'
const NATIVE_SAVE_ERROR_CODES = new Set(['EGDESK_NATIVE_REFUSED', 'EGDESK_NATIVE_UNAVAILABLE', 'EGDESK_NATIVE_PROTOCOL', 'EGDESK_NATIVE_READBACK_MISMATCH', 'EGDESK_NATIVE_TIMEOUT', 'EGDESK_NATIVE_OUTPUT_LIMIT'])
const SHA256_HEX = /^[0-9a-f]{64}$/
const MAX_RESOLVE_PATH = 4096

function checkedHash(value, name) {
  if (typeof value !== 'string' || !SHA256_HEX.test(value)) fail('INVALID_HASH', `${name} must be a SHA-256 hex digest`)
  return value
}

function checkedText(text) {
  if (typeof text !== 'string') fail('INVALID_TEXT', 'Draft text must be UTF-8')
  if (Buffer.byteLength(text, 'utf8') > MAX_READ_BYTES) fail('FILE_TOO_LARGE', 'Draft text must be at most 8 MiB')
  if (text.includes('\0') || !text.isWellFormed()) fail('INVALID_TEXT', 'Draft contains unsupported NUL bytes or unpaired Unicode surrogates')
  return text
}

function saveAsFailure(cause, fileName) {
  const reportedCreated = cause?.created ?? cause?.details?.created
  const created = reportedCreated === true ? true : reportedCreated === false ? false : null
  const fileMayExist = cause?.fileMayExist === true || cause?.details?.fileMayExist === true || created !== false
  const nativeCode = NATIVE_SAVE_ERROR_CODES.has(cause?.code) ? cause.code : null
  const nativeStatus = nativeCode && Number.isInteger(cause.nativeStatus) && cause.nativeStatus >= 1 && cause.nativeStatus <= 11 ? cause.nativeStatus : null
  // Only the validated leaf name and explicit outcome fields cross into HTTP.
  // Native messages, stderr, filesystem paths and device/inode are never copied.
  const targetName = typeof fileName === 'string' && !/[\\/\0]/.test(fileName)
    ? fileName.replace(/[\u0001-\u001f\u007f]/g, '\ufffd').slice(0, 255) : null
  const details = { ...(targetName ? { targetName } : {}), created, fileMayExist, originalUpdated: false,
    ...(nativeCode ? { nativeCode } : {}), ...(nativeStatus == null ? {} : { nativeStatus }) }
  if ((cause?.code === 'EEXIST' || cause?.code === 'TARGET_EXISTS' || nativeCode === 'EGDESK_NATIVE_REFUSED' && nativeStatus === 5) && created !== true && cause?.fileMayExist !== true && cause?.details?.fileMayExist !== true) {
    return new FileSurfaceError('TARGET_EXISTS', 'A file with this name already exists; choose a new name', { ...details, created: false, fileMayExist: false, targetExists: true, recovery: 'choose-new-target' })
  }
  if (nativeCode === 'EGDESK_NATIVE_UNAVAILABLE' || cause?.code === 'SAVE_AS_UNAVAILABLE') {
    return new FileSurfaceError('SAVE_AS_UNAVAILABLE', 'Create-only file storage is unavailable', { ...details, recovery: fileMayExist ? 'inspect-target-before-retry' : 'retry-when-available' })
  }
  if (fileMayExist) {
    return new FileSurfaceError(created === true ? 'SAVE_AS_INCOMPLETE' : 'SAVE_AS_UNCERTAIN',
      created === true ? 'The new file was created but its completed contents were not verified' : 'The new file outcome could not be verified',
      { ...details, recovery: 'inspect-target-before-retry' })
  }
  return new FileSurfaceError('SAVE_AS_FAILED', 'The new file could not be created', { ...details, recovery: 'reselect-location' })
}

function validLeaf(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0') || !name.isWellFormed() || path.basename(name) !== name) {
    fail('INVALID_NAME', 'A single file name is required')
  }
  return name
}

// { text, encoding }, or null for a file that is not text. Older Korean programs and Excel's "CSV" save CP949, which is text as well.
const decodedFile = bytes => bytes.includes(0) ? null : readText(bytes)
const decodedText = bytes => decodedFile(bytes)?.text ?? null
// Which way a copy's file is saved, only where it is not UTF-8. null clears it when the copy takes a file saved another way.
const keptEncoding = source => source.encoding === 'cp949' ? 'cp949' : null

async function readBounded(file, limit) {
  const chunks = []
  let total = 0
  const chunkSize = Math.min(64 * 1024, limit + 1)
  while (true) {
    const buf = Buffer.allocUnsafe(chunkSize)
    const { bytesRead } = await file.read(buf, 0, buf.length, null)
    if (bytesRead === 0) break
    total += bytesRead
    if (total > limit) return null
    chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
  }
  return total === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total)
}

function checkReadPermission(error) {
  if (error?.code === 'EACCES' || error?.code === 'EPERM') {
    // Never forward the native exception: it contains the local path.
    throw Object.assign(new FileSurfaceError(error.code, 'File could not be opened'), { httpStatus: 403 })
  }
}

// For a look nobody asked for. Only "no such folder" is an answer about the
// folder; a network folder that fails right after wake, a refused permission or
// no free handle is not, so the folder is left out this time.
const notAnswering = message => new FileSurfaceError('DISK_NOT_ANSWERING', message)
function leaveOutUnlessGone(error) {
  if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw notAnswering('The disk gave no answer about this folder')
}

async function checkPathComponents(rootPath, nativeRelative, checkError = null) {
  if (!nativeRelative) return 'ok'
  if (nativeRelative.includes('\0')) return 'escape'
  const parts = nativeRelative.split(path.sep)
  let current = rootPath
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return 'escape'
    current = path.join(current, part)
    const stat = await fs.lstat(current, { bigint: true }).catch(error => { checkError?.(error); return null })
    if (!stat) return 'missing'
    if (stat.isSymbolicLink()) return 'symlink'
  }
  return 'ok'
}

// Myers O((N+M)·D) shortest edit script over line ids (E. Myers, "An O(ND)
// Difference Algorithm and Its Variations", 1986 — the algorithm jsdiff and git
// use; written here from the paper, no code copied). Returns matched [i, j]
// pairs, or null when the edit count or time budget is exceeded.
function myersMatches(a, b, maxEdits, deadline, now) {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, maxEdits)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(offset - d, offset + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) { found = d; break }
    }
    if (found < 0 && (d & 31) === 31 && now() > deadline) return null
  }
  if (found < 0) return null
  const pairs = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const snapshot = trace[d]
    const at = k => snapshot[k + d]
    const k = x - y
    const previousK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const previousX = at(previousK)
    const previousY = previousX - previousK
    while (x > previousX && y > previousY) { pairs.push([x - 1, y - 1]); x--; y-- }
    x = previousX
    y = previousY
  }
  while (x > 0 && y > 0) { pairs.push([x - 1, y - 1]); x--; y-- }
  return pairs.reverse()
}

const DIFF_MAX_EDITS = 1000
const DIFF_BUDGET_MS = 100

// One entry per separate change, in the File view's existing hunk shape
// {baseStartLine, baseLines, currentStartLine, currentLines} (1-based, no
// context lines). Two edits far apart are two entries. Past the edit or time
// budget it falls back to the single shared-head/tail block it used before.
export function lineDiff(before, after, options = {}) {
  const { now = Date.now, maxEdits = DIFF_MAX_EDITS, budgetMs = DIFF_BUDGET_MS } = options && typeof options === 'object' ? options : {}
  if (before === after) return []
  const left = before.split('\n')
  const right = after.split('\n')
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start++
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) { leftEnd--; rightEnd-- }
  const single = [{ baseStartLine: start + 1, baseLines: left.slice(start, leftEnd), currentStartLine: start + 1, currentLines: right.slice(start, rightEnd) }]
  if (leftEnd === start || rightEnd === start) return single
  if (!Number.isInteger(maxEdits) || maxEdits < 0 || !Number.isFinite(budgetMs)) return single
  // Lines become small integers so the inner loop compares numbers; the map
  // lives only for this call and is never stored or logged.
  const ids = new Map()
  const idOf = line => { let id = ids.get(line); if (id === undefined) { id = ids.size; ids.set(line, id) } return id }
  const a = left.slice(start, leftEnd).map(idOf)
  const b = right.slice(start, rightEnd).map(idOf)
  const pairs = myersMatches(a, b, maxEdits, now() + budgetMs, now)
  if (!pairs) return single
  const hunks = []
  let i = 0
  let j = 0
  for (const [pi, pj] of [...pairs, [a.length, b.length]]) {
    if (pi > i || pj > j) hunks.push({ baseStartLine: start + i + 1, baseLines: left.slice(start + i, start + pi), currentStartLine: start + j + 1, currentLines: right.slice(start + j, start + pj) })
    i = pi + 1
    j = pj + 1
  }
  return hunks
}

/**
 * Only the trusted picker/backend calls registerRoot. Renderer requests carry
 * opaque IDs returned by list/search, never filesystem paths. `draftStore`
 * must durably implement create/get/compareAndSwap(id, expectedHead, next).
 * External files are read-only; only the managed draft head is CAS-updated.
 * Save As requires a native createOnlyAdapter with capability
 * `descriptor-relative-create-only`. Its createFile opens/verifies rootPath,
 * walks relativeDirectory through directory descriptors with no-follow, then
 * creates fileName with O_EXCL and verifies bytes through that same descriptor.
 * No path-based fallback is safe against a concurrent parent-directory swap.
 *
 * §17.D: no verified strong conditional replace backend is registered here.
 * The legacy original-save and review-mutation endpoints refuse every write;
 * checking a hash/identity before rename or unlink is not a conditional operation.
 */
// multimodalDocs (EGDESK_MULTIMODAL_DOCS, default off): PDF, HWPX, XLSX and DOCX files are read as words and tables, in the card, in the search and for the chat.
export function createEGDeskFileService(options = {}) {
  const { draftStore, createOnlyAdapter, makeId = randomUUID, now = Date.now, onRootRegistered = null, onRootReleased = null, gitReview = createEGDeskGitReview(), diskPatienceMs = DISK_PATIENCE_MS, multimodalDocs = false } = options && typeof options === 'object' ? options : {}
  if (!draftStore || !['create', 'get', 'compareAndSwap'].every(key => typeof draftStore[key] === 'function')) {
    fail('DRAFT_STORE_REQUIRED', 'A managed compare-and-swap draft store is required')
  }
  const roots = new Map()
  const resources = new Map()
  const documents = multimodalDocs === true ? createDocumentCache() : null
  const documentNamed = filePath => documents !== null && documentFormatOf(path.basename(filePath)) !== null
  // Owner/service-local comparison only; never accepted as a resource handle.
  // A helper restart starts a new namespace even with the same draft store.
  const sourceBindingKey = randomBytes(32)
  // Opaque change handles from gitChanges. Two list generations per root stay
  // valid so a click racing an automatic refresh still resolves.
  const changes = new Map()
  const changeGeneration = new Map()
  const changeRequestSeq = new Map()
  const latestChangeSeq = new Map()
  const saveAsAvailable = createOnlyAdapter?.capability === 'descriptor-relative-create-only' && typeof createOnlyAdapter.createFile === 'function'

  async function checkedRoot(rootId, checkError = null) {
    const root = roots.get(rootId)
    if (!root) fail('UNKNOWN_ROOT', 'Root handle is not authorized')
    const unavailable = error => { checkError?.(error); fail('ROOT_UNAVAILABLE', 'Authorized root is unavailable') }
    const stat = await fs.lstat(root.path, { bigint: true }).catch(unavailable)
    if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(stat, root.identity)) fail('ROOT_CHANGED', 'Authorized root identity changed')
    const real = await fs.realpath(root.path).catch(unavailable)
    if (real !== root.path) fail('ROOT_CHANGED', 'Authorized root identity changed')
    return root
  }

  // Some looks at the disk are nobody's request: do these rows still match the
  // folder, is this still the connected folder. A disconnected volume never
  // answers, a read that has started cannot be taken back, and each one keeps
  // one of the few threads all file work shares. So these looks take turns:
  // names are read one folder at a time per connected folder, after a look at
  // that folder itself, and those go one at a time per volume. Whoever comes
  // during a look shares the next one, which starts after they came. Opening a
  // folder or a file never waits here.
  // A look that reads for too long is not waited for: everyone in its lane goes
  // on without an answer, and so does whoever comes until it has ended, after a
  // moment in which a disk that answers again can end it. What it finds after
  // all is kept, and used when the next look at that place takes too long as
  // well; a folder that is always slow is compared one look late.
  const lanes = new Map(), momentMs = diskPatienceMs / 20
  function giveUp(lane) {
    lane.stuck = true
    for (const leave of [...lane.waiting]) leave()
  }
  // `place`: keep a late answer for it. `patient`: a person may be behind this
  // look, so it is never left out; `onStuck` hears when the others are.
  function inTurn(name, key, look, { patient = false, onStuck = null, place = null } = {}) {
    if (!lanes.has(name)) lanes.set(name, { stuck: false, last: Promise.resolve(), next: new Map(), waiting: new Set(), late: new Map() })
    const lane = lanes.get(name)
    let turn = lane.next.get(key)
    if (!turn) {
      turn = { askers: 0, answer: lane.last.then(async () => {
        lane.next.delete(key)
        let timer = null
        const clock = { stop() { clearTimeout(timer) }, start() { clearTimeout(timer); timer = setTimeout(giveUp, diskPatienceMs, lane) }, giveUp() { giveUp(lane) } }
        clock.start()
        let found = null
        try { return found = await look(clock) } finally {
          clock.stop(); lane.stuck = false
          if (place !== null) { if (found && !turn.askers) lane.late.set(place, { key, found }); else lane.late.delete(place) }
        }
      }) }
      lane.next.set(key, turn)
      lane.last = turn.answer.catch(() => {})
    }
    if (patient) {
      if (onStuck) {
        const heard = () => lane.waiting.delete(onStuck)
        lane.waiting.add(onStuck); turn.answer.then(heard, heard)
        if (lane.stuck) setTimeout(() => { if (lane.stuck && lane.waiting.has(onStuck)) onStuck() }, momentMs)
      }
      return turn.answer
    }
    return new Promise((resolve, reject) => {
      const leave = () => {
        if (!lane.waiting.delete(leave)) return
        turn.askers -= 1
        const late = lane.late.get(place)
        if (late?.key !== key) { reject(notAnswering('An earlier look at this folder has not finished')); return }
        // For every card that asks around now, not for the next time they ask.
        setTimeout(() => { if (lane.late.get(place) === late) lane.late.delete(place) }, diskPatienceMs)
        resolve(late.found)
      }
      const answered = settle => value => { if (lane.waiting.delete(leave)) turn.askers -= 1; settle(value) }
      lane.waiting.add(leave); turn.askers += 1
      turn.answer.then(answered(resolve), answered(reject))
      if (lane.stuck) setTimeout(() => { if (lane.stuck) leave() }, momentMs)
    })
  }
  async function rootInTurn(rootId, options) {
    const root = roots.get(rootId)
    if (!root) fail('UNKNOWN_ROOT', 'Root handle is not authorized')
    return inTurn(`volume ${root.identity.dev}`, rootId, () => checkedRoot(rootId, leaveOutUnlessGone), options)
  }

  async function checkedResource(id, requiredKind, { lookAtRoot = checkedRoot, checkError = checkReadPermission } = {}) {
    const resource = resources.get(id)
    if (!resource) fail('UNKNOWN_RESOURCE', 'Resource handle is not authorized')
    const root = await lookAtRoot(resource.rootId)
    const target = path.join(root.path, resource.relativePath)
    if (!inside(root.path, target)) fail('ROOT_ESCAPE', 'Resource is outside its authorized root')
    const componentState = await checkPathComponents(root.path, resource.relativePath, checkError)
    if (componentState === 'escape') fail('ROOT_ESCAPE', 'Resource is outside its authorized root')
    if (componentState === 'symlink') fail('SYMLINK', 'Symbolic links are not followed')
    if (componentState === 'missing') fail('RESOURCE_UNAVAILABLE', 'Resource is missing')
    const stat = await fs.lstat(target, { bigint: true }).catch(error => { checkError(error); fail('RESOURCE_UNAVAILABLE', 'Resource is missing') })
    if (stat.isSymbolicLink()) fail('SYMLINK', 'Symbolic links are not followed')
    if (!sameIdentity(stat, resource.identity)) fail('RESOURCE_CHANGED', 'Resource identity changed; reopen it')
    if (requiredKind && resource.kind !== requiredKind) fail('WRONG_KIND', `Expected a ${requiredKind}`)
    const real = await fs.realpath(target).catch(error => { checkError(error); fail('RESOURCE_UNAVAILABLE', 'Resource is missing') })
    if (!inside(root.path, real)) fail('ROOT_ESCAPE', 'Resource resolved outside its authorized root')
    return { root, resource, target, stat }
  }

  // 임시 이름: ID_COLLISION
  function allocateUniqueId(existing = null, forbidden = null) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = makeId()
      if (typeof id !== 'string' || !id || id.includes('\0')) continue
      if (forbidden !== null && id === forbidden) continue
      if (existing && existing.has(id)) continue
      return id
    }
    fail('ID_COLLISION', 'Could not allocate a unique handle ID')
  }

  function handle(rootId, relativePath, kind, stat) {
    const id = allocateUniqueId(resources)
    resources.set(id, { rootId, relativePath, kind, identity: { dev: stat.dev, ino: stat.ino } })
    return id
  }

  // The one rule for a folder somebody picked: a real directory that is there and
  // can be reached, never a link, and still the same one after its real path was read.
  async function pickedFolder(absolutePath) {
    if (typeof absolutePath !== 'string' || !absolutePath || absolutePath.includes('\0') || !path.isAbsolute(absolutePath)) fail('INVALID_ROOT', 'Picker must provide an absolute directory path')
    // Strip trailing separators and `.` segments before lstat so POSIX `link/`
    // or `link/.` never dereferences a symlinked root directory.
    const normalized = path.resolve(absolutePath)
    const initial = await fs.lstat(normalized, { bigint: true }).catch(() => fail('ROOT_UNAVAILABLE', 'Selected root is unavailable'))
    if (!initial.isDirectory() || initial.isSymbolicLink()) fail('INVALID_ROOT', 'Root must be a real directory, not a symbolic link')
    const real = await fs.realpath(normalized).catch(() => fail('ROOT_UNAVAILABLE', 'Selected root is unavailable'))
    const stat = await fs.lstat(real, { bigint: true }).catch(() => fail('ROOT_UNAVAILABLE', 'Selected root is unavailable'))
    if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(initial, stat)) fail('ROOT_CHANGED', 'Root changed during authorization')
    return { real, stat }
  }

  // Backend-only (no HTTP route): the same look without a root handle, for a
  // folder that is only written down. Nothing can be read through the answer.
  async function describeFolder(absolutePath) {
    const { real, stat } = await pickedFolder(absolutePath)
    return { absolutePath: real, name: path.basename(real), identity: { dev: String(stat.dev), ino: String(stat.ino) } }
  }

  // Backend-only: is a folder that was written down still that folder? The state
  // of projectReconnectState. A screen asks this for a whole list, so it takes
  // its turn on its volume (see inTurn): a silent disk keeps one thread, not one
  // for each folder on it, and is told as DISK_NOT_ANSWERING.
  function writtenFolderState({ workspaceRoot, identity }) {
    return inTurn(`volume ${identity.dev}`, `folder ${workspaceRoot}`, async () => {
      const state = projectReconnectState({ identity }, await fs.lstat(workspaceRoot, { bigint: true }).catch(() => null))
      if (state !== 'connected') return state
      const found = await pickedFolder(workspaceRoot).catch(() => null)
      return found?.real === workspaceRoot && projectReconnectState({ identity }, found.stat) === 'connected' ? state : 'identity-changed'
    })
  }

  async function registerRoot(absolutePath) {
    const { real, stat } = await pickedFolder(absolutePath)
    const rootId = allocateUniqueId(roots)
    roots.set(rootId, { path: real, identity: { dev: stat.dev, ino: stat.ino } })
    let directoryId
    try { directoryId = handle(rootId, '', 'directory', stat) }
    catch (error) { roots.delete(rootId); throw error }
    // RT-06: a connected root may be watched for changes. The watcher gets the
    // verified real path backend-side; responses and events keep the opaque ID.
    connectRoot(rootId)
    return { rootId, directoryId, name: path.basename(real), displayPath: real, capability: saveAsAvailable ? 'read-and-create-only' : 'read-and-managed-copy', saveAsAvailable }
  }

  // Once per connection: connecting looks at the disk, and a caller may ask often.
  function connectRoot(rootId) {
    const root = roots.get(rootId)
    if (!root || root.released === false) return
    // Connected only when it is watched: one that was refused (all places taken) is asked for again.
    let watched = true
    if (typeof onRootRegistered === 'function') { try { watched = onRootRegistered({ rootId, absolutePath: root.path }) !== false } catch {} }
    root.released = watched ? false : null
  }

  // A folder nobody shows any more needs no watcher. Its handles stay valid, so a
  // card brought back lists the folder again and is connected before it is read.
  // left: the last card that showed it is gone. Otherwise a shown folder is kept.
  // kept: a project still names it.
  function releaseRoot(rootId, { left = false, kept = false } = {}) {
    const root = roots.get(rootId)
    if (!root) return false
    if (left) root.shown = false
    if (kept || root.shown || root.released) return false
    root.released = true
    if (typeof onRootReleased === 'function') { try { onRootReleased({ rootId, absolutePath: root.path }) } catch {} }
    return true
  }

  // `handles: false` answers with names and kinds only. A screen asks that way
  // whether its rows still match the folder; every handle issued below is kept,
  // so asking often must not leave one behind for each row.
  async function listDirectory(input) {
    const { directoryId, limit, cursor = 0, handles = true } = asObj(input)
    if (typeof handles !== 'boolean') fail('INVALID_HANDLES', 'handles must be true or false')
    const shown = roots.get(resources.get(directoryId)?.rootId)
    if (shown) { shown.shown = true; connectRoot(resources.get(directoryId).rootId) }
    if (handles) {
      // Asked of the folder itself, the answer also says where it is, as when it was picked: a card that comes back keeps no path.
      const listed = await readDirectory(input), { rootId, relativePath } = resources.get(directoryId) || {}, root = roots.get(rootId)
      return root && !relativePath ? { ...listed, displayPath: root.path } : listed
    }
    const resource = resources.get(directoryId)
    if (!resource) fail('UNKNOWN_RESOURCE', 'Resource handle is not authorized')
    return inTurn(`names ${resource.rootId}`, JSON.stringify([directoryId, cursor, limit]), clock => readDirectory(input, { checkError: leaveOutUnlessGone,
      // Waiting for the volume's turn is not reading.
      lookAtRoot: async id => {
        clock.stop()
        try { return await rootInTurn(id, { patient: true, onStuck: clock.giveUp }) } finally { clock.start() }
      } }), { place: directoryId })
  }

  async function readDirectory(input, look = {}) {
    const { directoryId, limit, cursor = 0, handles = true } = asObj(input)
    const { lookAtRoot = checkedRoot, checkError = null } = look
    const { root, resource, target, stat: dirStat } = await checkedResource(directoryId, 'directory', look)
    const nothing = error => { checkError?.(error); return null }
    const pageSize = positiveLimit(limit, 100, handles ? MAX_LIST : MAX_DIRECTORY_ENTRIES)
    if (!Number.isInteger(cursor) || cursor < 0) fail('INVALID_CURSOR', 'Cursor must be a non-negative integer')
    const names = []
    const kinds = handles ? null : new Map()
    const directory = await fs.opendir(target).catch(error => { checkError?.(error); fail('RESOURCE_UNAVAILABLE', 'Directory is unavailable') })
    for await (const entry of directory) {
      if (names.length >= MAX_DIRECTORY_ENTRIES) fail('DIRECTORY_TOO_LARGE', 'Directory exceeds the 10,000-entry listing limit')
      names.push(entry.name)
      kinds?.set(entry.name, entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'blocked')
    }
    const verifyDirectory = async () => {
      const currentRoot = await lookAtRoot(resource.rootId)
      const state = await checkPathComponents(currentRoot.path, resource.relativePath, checkError)
      if (state === 'symlink') fail('SYMLINK', 'Symbolic links are not followed')
      if (state === 'escape') fail('ROOT_ESCAPE', 'Resource is outside its authorized root')
      if (state !== 'ok') fail('RESOURCE_CHANGED', 'Directory changed during listing')
      const afterDirStat = await fs.lstat(target, { bigint: true }).catch(nothing)
      if (!afterDirStat || !afterDirStat.isDirectory() || afterDirStat.isSymbolicLink() || !sameIdentity(afterDirStat, dirStat)) {
        fail('RESOURCE_CHANGED', 'Directory changed during listing')
      }
      const afterReal = await fs.realpath(target).catch(nothing)
      if (!afterReal || !inside(currentRoot.path, afterReal)) fail('ROOT_ESCAPE', 'Resource resolved outside its authorized root')
    }
    await verifyDirectory()
    names.sort((a, b) => a.localeCompare(b))
    if (kinds) {
      // Files in a folder that may not be entered are blocked rows in the full listing too.
      const reachable = await fs.access(target, constants.X_OK).then(() => true, error => {
        if (error?.code !== 'EACCES' && error?.code !== 'EPERM') leaveOutUnlessGone(error)
        return false
      })
      return { entries: names.slice(cursor, cursor + pageSize).map(name => ({ name, kind: reachable ? kinds.get(name) : 'blocked' })),
        nextCursor: cursor + pageSize < names.length ? cursor + pageSize : null, total: names.length }
    }
    const entries = []
    const createdIds = []
    try {
      for (const name of names.slice(cursor, cursor + pageSize)) {
        const relativePath = path.join(resource.relativePath, name)
        const entryPath = path.join(root.path, relativePath)
        const parentState = await checkPathComponents(root.path, resource.relativePath)
        if (parentState === 'symlink') fail('SYMLINK', 'Symbolic links are not followed')
        if (parentState === 'escape') fail('ROOT_ESCAPE', 'Resource is outside its authorized root')
        if (parentState !== 'ok') fail('RESOURCE_CHANGED', 'Directory changed during listing')
        const stat = await fs.lstat(entryPath, { bigint: true }).catch(() => null)
        if (!stat || stat.isSymbolicLink()) { entries.push({ name, kind: 'blocked', reason: stat ? 'symlink' : 'unavailable' }); continue }
        const kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'blocked'
        if (kind === 'blocked') { entries.push({ name, kind, reason: 'special-file' }); continue }
        const entryReal = await fs.realpath(entryPath).catch(() => null)
        if (!entryReal || !inside(root.path, entryReal)) fail('ROOT_ESCAPE', 'Resource resolved outside its authorized root')
        const id = handle(resource.rootId, relativePath, kind, stat)
        createdIds.push(id)
        entries.push({ name, kind, id, size: kind === 'file' ? sizeNumber(stat) : null })
      }
      await verifyDirectory()
    } catch (error) {
      for (const id of createdIds) resources.delete(id)
      throw error
    }
    return { entries, nextCursor: cursor + pageSize < names.length ? cursor + pageSize : null, total: names.length }
  }

  // Regular, non-symlink file or directory strictly inside the root, as a new
  // opaque handle; null for anything else (missing, symlink, escaped, special).
  async function entryForRelative(root, nativeRelative, wantKind = null) {
    if (typeof nativeRelative !== 'string' || !nativeRelative || nativeRelative.includes('\0') || path.isAbsolute(nativeRelative)) return null
    if (await checkPathComponents(root.path, nativeRelative) !== 'ok') return null
    const target = path.join(root.path, nativeRelative)
    if (!inside(root.path, target) || target === root.path) return null
    const stat = await fs.lstat(target, { bigint: true }).catch(() => null)
    if (!stat || stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) return null
    const kind = stat.isDirectory() ? 'directory' : 'file'
    if (wantKind && kind !== wantKind) return null
    const real = await fs.realpath(target).catch(() => null)
    if (!real || !inside(root.path, real)) return null
    return { kind, stat }
  }
  async function handleForRelative(root, rootId, nativeRelative, wantKind = null) {
    const entry = await entryForRelative(root, nativeRelative, wantKind)
    return entry && { id: handle(rootId, nativeRelative, entry.kind, entry.stat), ...entry }
  }

  // BFS over the root that skips DEFAULT_SEARCH_IGNORES (unless includeIgnored)
  // and never follows symlinks or leaves the root. Entries are checked a batch
  // at a time (with `load`, their content too) and handed over in order. An
  // entry `wants` turns down costs no disk check; a folder is checked when it
  // is entered in any case.
  async function walkRoot(root, { visitLimit, depthLimit, includeIgnored, onEntry, shouldStop, wants = null, load = null }) {
    const queue = [{ relativePath: '', depth: 0 }]
    let visited = 0
    let stoppedInsideDirectory = false
    let depthTruncated = false
    while (queue.length && visited < visitLimit && !shouldStop()) {
      const current = queue.shift()
      if (await checkPathComponents(root.path, current.relativePath) !== 'ok') continue
      const currentPath = path.join(root.path, current.relativePath)
      const currentStat = await fs.lstat(currentPath, { bigint: true }).catch(() => null)
      if (!currentStat?.isDirectory() || currentStat.isSymbolicLink()) continue
      if (!current.relativePath && !sameIdentity(currentStat, root.identity)) continue
      const currentReal = await fs.realpath(currentPath).catch(() => null)
      if (!currentReal || !inside(root.path, currentReal)) continue
      let directory
      try { directory = await fs.opendir(currentPath) }
      catch { continue }
      const postOpenStat = await checkPathComponents(root.path, current.relativePath) === 'ok'
        ? await fs.lstat(currentPath, { bigint: true }).catch(() => null) : null
      if (!postOpenStat || postOpenStat.isSymbolicLink() || !sameIdentity(postOpenStat, currentStat)) {
        await directory.close().catch(() => {})
        continue
      }
      const checkEntry = async ({ name, relativePath, folderOnly }) => {
        if (folderOnly) return { relativePath, folder: true }
        if (await checkPathComponents(root.path, relativePath) !== 'ok') return null
        const entryPath = path.join(root.path, relativePath)
        const stat = await fs.lstat(entryPath, { bigint: true }).catch(() => null)
        if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) return null
        const entryReal = await fs.realpath(entryPath).catch(() => null)
        if (!entryReal || !inside(root.path, entryReal)) return null
        const entry = { name, relativePath, stat }
        return { relativePath, folder: stat.isDirectory(), entry, loaded: load ? await load(entry) : undefined }
      }
      let batch = []
      const handOver = async () => {
        const checked = await Promise.all(batch.map(checkEntry))
        batch = []
        for (const item of checked) {
          if (shouldStop()) { stoppedInsideDirectory = true; return }
          if (!item) continue
          if (item.entry) await onEntry(item.entry, item.loaded)
          if (!item.folder) continue
          if (current.depth < depthLimit) queue.push({ relativePath: item.relativePath, depth: current.depth + 1 })
          else depthTruncated = true
        }
      }
      for await (const dirent of directory) {
        if (visited >= visitLimit || shouldStop()) { stoppedInsideDirectory = true; break }
        const name = dirent.name
        if (!includeIgnored && DEFAULT_SEARCH_IGNORES_FOLDED.has(foldName(name))) continue
        visited++
        const relativePath = path.join(current.relativePath, name)
        const unwanted = wants && !wants(name, relativePath)
        if (unwanted && !dirent.isDirectory()) continue
        batch.push({ name, relativePath, folderOnly: unwanted })
        if (batch.length >= WALK_BATCH) await handOver()
      }
      if (batch.length) await handOver()
    }
    return { visited, incomplete: stoppedInsideDirectory || depthTruncated || queue.length > 0 || visited >= visitLimit }
  }

  // Inside a git work tree, `git ls-files -co --exclude-standard` lists exactly
  // the names a .gitignore-aware search should see (vibe-kanban TaskForm mode,
  // file_search.rs:257-266); folder names come from file ancestors as in
  // t3code withDirectoryAncestors (WorkspaceSearchIndex.ts:283-295). Pattern only.
  const foldName = value => value.normalize('NFC').toLocaleLowerCase()

  // The name holds the query as typed, or, for several words, the name holds one
  // of them and the path from the connected folder holds them all.
  function nameMatcher(query) {
    const needle = foldName(query)
    const words = needle.split(/[\s/\\]+/).filter(Boolean)
    return (name, relativePath) => {
      const folded = foldName(name)
      if (folded.includes(needle)) return true
      if (words.length < 2 || !words.some(word => folded.includes(word))) return false
      const where = foldName(relativePath)
      return words.every(word => where.includes(word))
    }
  }
  const byDepthThenName = (a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b, undefined, { numeric: true })

  async function searchGitIndex(root, rootId, matchesName, resultLimit) {
    let listed
    try { listed = await gitReview?.listFiles?.(root.path) }
    catch { return null }
    if (!listed || !Array.isArray(listed.paths)) return null
    const candidates = new Map()
    for (const filePath of listed.paths) {
      const parts = filePath.split('/')
      if (parts.some(part => !part || part === '.' || part === '..')) continue
      for (let depth = 1; depth <= parts.length; depth++) {
        const candidate = parts.slice(0, depth).join('/')
        if (!matchesName(parts[depth - 1], candidate)) continue
        if (!candidates.has(candidate)) candidates.set(candidate, { depth, kind: depth === parts.length ? 'file' : 'directory' })
      }
    }
    const ordered = [...candidates].sort((a, b) => a[1].depth - b[1].depth || a[0].localeCompare(b[0]))
    const matches = []
    let stoppedAtLimit = false
    for (const [candidate, { kind }] of ordered) {
      if (matches.length >= resultLimit) { stoppedAtLimit = true; break }
      const nativeRelative = toNative(candidate)
      const resolved = await handleForRelative(root, rootId, nativeRelative, kind)
      if (resolved) matches.push({ id: resolved.id, name: path.basename(nativeRelative), relativePath: nativeRelative, kind })
    }
    return { matches, visited: listed.paths.length, truncated: listed.truncated || stoppedAtLimit, scope: 'names', source: 'git-index' }
  }

  async function search(input) {
    const { rootId, query, limit, maxVisits = MAX_SEARCH_VISITS, maxDepth = MAX_SEARCH_DEPTH, includeIgnored = false } = asObj(input)
    const root = await checkedRoot(rootId)
    if (typeof query !== 'string' || !query.trim() || query.length > 256 || query.includes('\0')) fail('INVALID_QUERY', 'Search query must contain 1–256 characters')
    if (typeof includeIgnored !== 'boolean') fail('INVALID_OPTION', 'includeIgnored must be a boolean')
    const resultLimit = positiveLimit(limit, 50, MAX_SEARCH)
    const visitLimit = positiveLimit(maxVisits, MAX_SEARCH_VISITS, MAX_SEARCH_VISITS)
    const depthLimit = positiveLimit(maxDepth, MAX_SEARCH_DEPTH, MAX_SEARCH_DEPTH)
    const matchesName = nameMatcher(query)
    if (!includeIgnored) {
      const viaGit = await searchGitIndex(root, rootId, matchesName, resultLimit)
      if (viaGit) return viaGit
    }
    const matches = []
    const walked = await walkRoot(root, {
      visitLimit, depthLimit, includeIgnored,
      shouldStop: () => matches.length >= resultLimit,
      wants: matchesName,
      onEntry: ({ name, relativePath, stat }) => {
        const kind = stat.isDirectory() ? 'directory' : 'file'
        matches.push({ id: handle(rootId, relativePath, kind, stat), name, relativePath, kind })
      },
    })
    matches.sort((a, b) => byDepthThenName(a.relativePath, b.relativePath))
    return { matches, visited: walked.visited, truncated: walked.incomplete || matches.length >= resultLimit, scope: 'names', source: 'walk' }
  }

  async function searchedBytes(root, nativeRelative, stat, limit) {
    if (stat.size > BigInt(limit)) return null
    if (await checkPathComponents(root.path, nativeRelative) !== 'ok') return null
    const target = path.join(root.path, nativeRelative)
    let file
    try { file = await fs.open(target, OPEN_NOFOLLOW_NONBLOCK) }
    catch { return null }
    try {
      const opened = await file.stat({ bigint: true })
      if (!sameIdentity(opened, stat) || !opened.isFile() || opened.size > BigInt(limit)) return null
      const bytes = await readBounded(file, limit)
      if (bytes == null) return null
      const after = await file.stat({ bigint: true })
      if (!sameIdentity(after, opened) || after.size !== opened.size || after.mtimeNs !== opened.mtimeNs || bytes.length !== sizeNumber(after)) return null
      if (await checkPathComponents(root.path, nativeRelative) !== 'ok') return null
      const currentPathStat = await fs.lstat(target, { bigint: true }).catch(() => null)
      if (!currentPathStat || currentPathStat.isSymbolicLink() || !sameIdentity(currentPathStat, opened)) return null
      const real = await fs.realpath(target).catch(() => null)
      if (!real || !inside(root.path, real)) return null
      return { bytes, stat: after }
    } catch { return null }
    finally { await file.close().catch(() => {}) }
  }

  async function contentLines(root, nativeRelative, stat) {
    const read = await searchedBytes(root, nativeRelative, stat, MAX_CONTENT_FILE_BYTES)
    return read ? decodedText(read.bytes)?.split('\n') ?? null : null
  }

  // The lines of a file named as a document: of its words, or of the file itself when it is plain text under such a name.
  async function documentLines(root, nativeRelative, timeLeft) {
    const entry = await entryForRelative(root, nativeRelative, 'file')
    if (!entry) return null
    const name = path.basename(nativeRelative), use = { format: documentFormatOf(name), purpose: 'search' }
    let document = documents.get(documentIdentity(entry.stat), use), asked = false
    if (!document) {
      const read = await searchedBytes(root, nativeRelative, entry.stat, DOC_LIMITS.search.maxBytes)
      if (!read) return null
      const text = decodedText(read.bytes)
      if (!isDocumentFile(name, read.bytes, text)) return { lines: text !== null && read.bytes.length <= MAX_CONTENT_FILE_BYTES ? text.split('\n') : [] }
      asked = true
      document = await extractDocument(read.bytes, { name, purpose: 'search', limits: { timeoutMs: Math.max(1, Math.min(DOC_LIMITS.search.timeoutMs, timeLeft)) }, cache: documents, identity: documentIdentity(read.stat), sha256: hash(read.bytes) })
    }
    return document.ok ? { lines: document.text.split('\n'), document, asked, partly: document.truncated } : { lines: [], asked, partly: document.code === 'DOC_TIMEOUT' }
  }

  // Neither git grep nor the walk over text files sees the words in a document. One that was read before is not read again and does not count. → whether something was left out
  async function searchDocuments(root, candidates, { matching, deadline, full, addMatch }) {
    let asked = 0, partly = false
    for (let at = 0; at < candidates.length && !full();) {
      const timeLeft = deadline - now()
      if (timeLeft <= 0 || asked >= MAX_SEARCH_DOCUMENTS) return true
      // Two PDFs are read side by side, each by a program of its own. The others take their turn here.
      const pair = asked + 1 < MAX_SEARCH_DOCUMENTS && candidates.slice(at, at + 2).every(name => documentFormatOf(name) === 'pdf') ? 2 : 1, group = candidates.slice(at, at + pair)
      at += pair
      const found = await Promise.all(group.map(name => documentLines(root, name, timeLeft)))
      for (const [index, read] of found.entries()) {
        if (!read) continue
        if (read.asked) asked++
        if (read.partly) partly = true
        let perFile = 0
        for (const [line, text] of read.lines.entries()) {
          if (full()) break
          const shown = text.replace(/\r$/, '')
          if (!matching(shown)) continue
          if (perFile >= EGDESK_GIT_REVIEW_LIMITS.grepMatchesPerFile) { partly = true; break }
          await addMatch(group[index], line + 1, shown, null, sectionLabelAt(read.document, line + 1))
          perFile++
        }
      }
    }
    return partly
  }

  // Content search: `git grep` inside a work tree, otherwise a bounded walk
  // over UTF-8 text files of at most 1 MiB. Query text is never logged.
  // Result shape follows t3code's ProjectSearchContentsInput/Result (MIT,
  // packages/contracts/src/project.ts:262-293): untrimmed query ≤256,
  // {path, lineNumber, lineContent, matchRanges}, truncated; ≤100 hits per file
  // (apps/server/src/workspace/WorkspaceSearchIndex.ts:42-43). Pattern only.
  async function searchContents(input) {
    const { rootId, query, limit, caseSensitive = false } = asObj(input)
    const root = await checkedRoot(rootId)
    if (typeof query !== 'string' || !query.trim() || query.length > 256 || /[\0\r\n]/.test(query)) fail('INVALID_QUERY', 'Content search needs one line of 1–256 characters')
    if (typeof caseSensitive !== 'boolean') fail('INVALID_OPTION', 'caseSensitive must be a boolean')
    const resultLimit = positiveLimit(limit, 50, MAX_SEARCH)
    const documentDeadline = documents ? now() + CONTENT_WALK_BUDGET_MS : 0
    const matches = []
    const resolvedFiles = new Map()
    const addMatch = async (nativeRelative, lineNumber, line, knownHandle = null, sectionLabel = null) => {
      let fileHandle = knownHandle || resolvedFiles.get(nativeRelative)
      if (fileHandle === undefined) {
        fileHandle = (await handleForRelative(root, rootId, nativeRelative, 'file'))?.id || null
        resolvedFiles.set(nativeRelative, fileHandle)
      }
      if (!fileHandle) return
      const ranges = contentMatchRanges(line, query, caseSensitive)
      matches.push({ fileId: fileHandle, relativePath: toPosix(nativeRelative), lineNumber, ...(sectionLabel ? { sectionLabel } : {}), ...contentSnippet(line, ranges) })
    }
    const inDocuments = candidates => searchDocuments(root, candidates, { deadline: documentDeadline, addMatch, full: () => matches.length > resultLimit, matching: line => contentMatchRanges(line, query, caseSensitive).length > 0 })
    let grep = null
    try {
      const validGrep = result => result && typeof result === 'object' && Array.isArray(result.matches) ? result : null
      grep = validGrep(await gitReview?.grep?.(root.path, { query, caseSensitive, limit: resultLimit + 1 }))
      if (grep && grep.matches.length === 0) {
        const nfcQuery = query.normalize('NFC')
        if (nfcQuery !== query) {
          const nfcGrep = validGrep(await gitReview?.grep?.(root.path, { query: nfcQuery, caseSensitive, limit: resultLimit + 1 }))
          if (nfcGrep && nfcGrep.matches.length > 0) grep = nfcGrep
        }
      }
      if (grep && grep.matches.length === 0) {
        const nfdQuery = query.normalize('NFD')
        if (nfdQuery !== query) {
          const nfdGrep = validGrep(await gitReview?.grep?.(root.path, { query: nfdQuery, caseSensitive, limit: resultLimit + 1 }))
          if (nfdGrep && nfdGrep.matches.length > 0) grep = nfdGrep
        }
      }
    }
    catch (error) { if (!['GIT_UNAVAILABLE', 'GIT_TIMEOUT', 'GIT_FAILED'].includes(error?.code)) throw error }
    if (grep) {
      for (const match of grep.matches) {
        if (matches.length > resultLimit) break
        if (!match || typeof match.relativePath !== 'string') continue
        const parts = match.relativePath.split('/')
        if (parts.some(part => !part || part === '.' || part === '..')) continue
        if (documentNamed(match.relativePath)) continue // a line of the file's bytes, not of its words
        await addMatch(toNative(match.relativePath), match.lineNumber, match.lineContent)
      }
      let leftOut = false
      if (documents) {
        const listed = await gitReview.listFiles?.(root.path).catch(() => null)
        leftOut = !listed || listed.truncated || await inDocuments(listed.paths.filter(documentNamed).map(toNative))
      }
      return { matches: matches.slice(0, resultLimit), truncated: Boolean(grep.truncated) || leftOut || matches.length > resultLimit, scope: 'contents', source: 'git-grep' }
    }
    const deadline = now() + CONTENT_WALK_BUDGET_MS
    let files = 0
    let budgetStop = false
    let perFileTruncated = false
    const documentPaths = []
    const walked = await walkRoot(root, {
      visitLimit: MAX_SEARCH_VISITS, depthLimit: MAX_SEARCH_DEPTH, includeIgnored: false,
      shouldStop: () => matches.length > resultLimit || files >= MAX_CONTENT_FILES || (budgetStop ||= now() > deadline),
      load: ({ relativePath, stat }) => (stat.isFile() && !documentNamed(relativePath) ? contentLines(root, relativePath, stat) : null),
      onEntry: async ({ relativePath, stat }, lines) => {
        if (stat.isFile() && documentNamed(relativePath)) documentPaths.push(relativePath)
        if (!lines || matches.length > resultLimit) return
        files++ // pictures and other files without text do not use up the count
        let knownHandle = null
        let perFile = 0
        for (let index = 0; index < lines.length && matches.length <= resultLimit; index++) {
          const line = lines[index].replace(/\r$/, '')
          if (!contentMatchRanges(line, query, caseSensitive).length) continue
          if (perFile >= EGDESK_GIT_REVIEW_LIMITS.grepMatchesPerFile) { perFileTruncated = true; break }
          knownHandle ||= handle(rootId, relativePath, 'file', stat)
          await addMatch(relativePath, index + 1, line, knownHandle)
          perFile++
        }
      },
    })
    if (documentPaths.length && await inDocuments(documentPaths)) budgetStop = true
    return { matches: matches.slice(0, resultLimit), truncated: walked.incomplete || budgetStop || perFileTruncated || files >= MAX_CONTENT_FILES || matches.length > resultLimit, scope: 'contents', source: 'walk' }
  }

  const gitError = error => {
    if (error instanceof FileSurfaceError) return error
    const code = typeof error?.code === 'string' && /^(?:GIT_[A-Z_]+|INVALID_PATH|NOT_A_REPOSITORY)$/.test(error.code) ? error.code : 'GIT_FAILED'
    return new FileSurfaceError(code, code === 'GIT_TIMEOUT' ? 'git did not answer in time' : code === 'NOT_A_REPOSITORY' ? 'The connected folder is not inside a git repository' : 'git review failed')
  }
  const gitUnavailable = rootId => ({ rootId, available: false, isRepo: false, branch: null, truncated: false })

  // Tree decoration: root-relative POSIX paths with one state each. Untracked
  // folders arrive as one `directory: true` entry (status --untracked-files=normal).
  async function gitStatus(input) {
    const { rootId } = asObj(input)
    const root = await checkedRoot(rootId)
    try {
      const result = await gitReview.status(root.path, { untracked: 'normal' })
      return { rootId, available: true, isRepo: result.isRepo, branch: result.branch, truncated: result.truncated,
        entries: result.entries.filter(entry => entry.state !== 'ignored').map(({ relativePath, previousPath, state, staged, unstaged, directory }) => ({ relativePath, previousPath, state, staged, unstaged, directory })) }
    } catch (error) {
      if (GIT_NOT_READY.has(error?.code)) return { ...gitUnavailable(rootId), entries: [] }
      throw gitError(error)
    }
  }

  // '커밋 안 한 변경' list. Each file gets an opaque changeId for gitFileDiff;
  // file handles are created only when a diff is opened.
  async function gitChanges(input) {
    const { rootId, scope = 'uncommitted' } = asObj(input)
    const root = await checkedRoot(rootId)
    if (scope !== 'uncommitted') fail('UNSUPPORTED_SCOPE', 'Only uncommitted changes are available here; turn changes come from the chat runtime')
    const requestSeq = (changeRequestSeq.get(rootId) || 0) + 1
    changeRequestSeq.set(rootId, requestSeq)
    const startedGeneration = changeGeneration.get(rootId) || 0
    let result
    try { result = await gitReview.changes(root.path) }
    catch (error) {
      if (GIT_NOT_READY.has(error?.code)) return { ...gitUnavailable(rootId), scope, files: [], totals: { files: 0, additions: 0, deletions: 0 } }
      throw gitError(error)
    }
    const batchIds = new Set()
    const allocated = result.files.map(file => {
      let changeId = null
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = allocateUniqueId(changes)
        if (!batchIds.has(candidate)) { changeId = candidate; break }
      }
      if (!changeId) fail('ID_COLLISION', 'Could not allocate a unique handle ID')
      batchIds.add(changeId)
      return { changeId, file }
    })
    const latestSeq = latestChangeSeq.get(rootId) || 0
    const latestGen = changeGeneration.get(rootId) || 0
    let storedGeneration = null
    if (requestSeq > latestSeq) {
      latestChangeSeq.set(rootId, requestSeq)
      storedGeneration = latestGen + 1
      changeGeneration.set(rootId, storedGeneration)
      for (const [id, change] of changes) if (change.rootId === rootId && change.generation < storedGeneration - 1) changes.delete(id)
    } else if (latestGen - startedGeneration <= 1) {
      storedGeneration = Math.max(0, latestGen - 1)
    }
    const files = allocated.map(({ changeId, file }) => {
      if (storedGeneration !== null) {
        changes.set(changeId, { rootId, generation: storedGeneration, relativePath: file.relativePath, previousPath: file.previousPath, status: file.status })
      }
      return { changeId, ...file }
    })
    const totals = files.reduce((sum, file) => ({ files: sum.files + 1, additions: sum.additions + (file.additions || 0), deletions: sum.deletions + (file.deletions || 0) }), { files: 0, additions: 0, deletions: 0 })
    return { rootId, scope, available: true, isRepo: result.isRepo, branch: result.branch, truncated: result.truncated, countsAvailable: result.countsAvailable !== false, files, totals }
  }

  // One file's change against HEAD, in the lineDiff hunk shape plus the raw
  // unified patch (<=1 MiB). Untracked files are read through the exact-read path.
  async function gitFileDiff(input) {
    const { changeId } = asObj(input)
    const change = changes.get(changeId)
    if (!change) fail('UNKNOWN_CHANGE', 'Change list is out of date; refresh it')
    const root = await checkedRoot(change.rootId)
    const base = { changeId, relativePath: change.relativePath, previousPath: change.previousPath, status: change.status }
    const current = change.status === 'deleted' ? null : await handleForRelative(root, change.rootId, toNative(change.relativePath), 'file')
    const fileId = current?.id || null
    if (change.status === 'untracked') {
      if (!current) fail('RESOURCE_UNAVAILABLE', 'File is missing')
      if (current.stat.size > BigInt(EGDESK_GIT_REVIEW_LIMITS.patchMaxBytes)) return { ...base, fileId, binary: false, truncated: true, tooLarge: true, patch: '', hunks: [] }
      const read = await readFile({ fileId })
      if (read.size > EGDESK_GIT_REVIEW_LIMITS.patchMaxBytes) return { ...base, fileId, binary: false, truncated: true, tooLarge: true, patch: '', hunks: [] }
      if (read.kind !== 'text') return { ...base, fileId, binary: true, truncated: false, tooLarge: false, patch: '', hunks: [] }
      const generated = gitReview.newFilePatch(change.relativePath, read.text)
      if (Buffer.byteLength(generated.patch, 'utf8') > EGDESK_GIT_REVIEW_LIMITS.patchMaxBytes) return { ...base, fileId, binary: false, truncated: true, tooLarge: true, patch: '', hunks: [] }
      return { ...base, fileId, binary: false, truncated: false, tooLarge: false, ...generated }
    }
    try {
      const diff = await gitReview.fileDiff(root.path, { relativePath: change.relativePath, previousPath: change.previousPath })
      return { ...base, fileId, binary: diff.binary, truncated: diff.truncated, tooLarge: false, patch: diff.patch, hunks: diff.hunks }
    } catch (error) { throw gitError(error) }
  }

  async function readFile(input) {
    const { fileId, unlessStamp = null } = asObj(input)
    const { resource, target, stat } = await checkedResource(fileId, 'file')
    if (!stat.isFile()) fail('WRONG_KIND', 'Expected a regular file')
    // A caller that read this very state asks again without the bytes.
    if (unlessStamp && unlessStamp === stampFor(stat)) return { fileId, unchanged: true }
    const maxBytes = documentNamed(target) ? DOC_LIMITS.open.maxBytes : MAX_READ_BYTES
    const tooLarge = (size, limit = maxBytes) => fail('FILE_TOO_LARGE', `File exceeds the ${limit / 1024 / 1024} MiB exact-read limit`, { ...(size == null ? {} : { size }), limit })
    if (stat.size > BigInt(maxBytes)) tooLarge(sizeNumber(stat))
    let file
    try { file = await fs.open(target, OPEN_NOFOLLOW_NONBLOCK) }
    catch (error) {
      if (error?.code === 'ELOOP') fail('SYMLINK', 'Symbolic links are not followed')
      checkReadPermission(error)
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') fail('RESOURCE_CHANGED', 'File changed before read')
      fail('RESOURCE_UNAVAILABLE', 'File could not be opened')
    }
    try {
      const before = await file.stat({ bigint: true })
      if (!before.isFile() || !sameIdentity(before, stat)) fail('RESOURCE_CHANGED', 'File changed before read')
      if (before.size > BigInt(maxBytes)) tooLarge(sizeNumber(before))
      const bytes = await readBounded(file, maxBytes)
      if (bytes == null) tooLarge()
      const after = await file.stat({ bigint: true })
      if (!sameIdentity(after, before) || after.size !== before.size || after.mtimeNs !== before.mtimeNs || bytes.length !== sizeNumber(after)) fail('RESOURCE_CHANGED', 'File changed during read')
      const currentRoot = await checkedRoot(resource.rootId)
      const postComponent = await checkPathComponents(currentRoot.path, resource.relativePath)
      if (postComponent === 'symlink') fail('SYMLINK', 'Symbolic links are not followed')
      if (postComponent === 'escape') fail('ROOT_ESCAPE', 'Resource is outside its authorized root')
      if (postComponent !== 'ok') fail('RESOURCE_CHANGED', 'File moved during read')
      const currentPathStat = await fs.lstat(target, { bigint: true }).catch(() => fail('RESOURCE_CHANGED', 'File moved during read'))
      if (!sameIdentity(currentPathStat, before) || currentPathStat.isSymbolicLink()) fail('RESOURCE_CHANGED', 'File path changed during read')
      const real = await fs.realpath(target).catch(() => fail('RESOURCE_CHANGED', 'File moved during read'))
      if (!inside(currentRoot.path, real)) fail('ROOT_ESCAPE', 'File resolved outside its authorized root')
      const digest = hash(bytes)
      const diskRevision = revisionFor(after, digest)
      const { text = null, encoding = null } = decodedFile(bytes) || {}
      if (documents && isDocumentFile(path.basename(target), bytes, text)) {
        const name = path.basename(target), { ok, text: words = null, code, message, ...document } = await extractDocument(bytes, { name, cache: documents, identity: documentIdentity(after), sha256: digest })
        return { fileId, name, relativePath: toPosix(resource.relativePath), size: bytes.length, sha256: digest, diskRevision, stamp: stampFor(after), bytesBase64: null, text: words,
          ...(ok ? { kind: 'document', document } : { kind: 'document-error', documentError: { code, message } }) }
      }
      if (bytes.length > MAX_READ_BYTES) tooLarge(bytes.length, MAX_READ_BYTES)
      // No continuity across aliases, changes observed during the exact read,
      // or filesystems without a usable birth time to help detect inode reuse.
      const sourceBinding = text != null && real === target && after.birthtimeNs > 0n && after.ctimeNs > 0n &&
        [before, stat, currentPathStat].every(value => value.birthtimeNs === after.birthtimeNs && value.ctimeNs === after.ctimeNs)
        ? createHmac('sha256', sourceBindingKey).update(JSON.stringify([
            resource.rootId, resource.relativePath, diskRevision, String(after.birthtimeNs), String(after.ctimeNs),
          ])).digest('hex') : null
      return { fileId, name: path.basename(target), relativePath: toPosix(resource.relativePath), size: bytes.length, sha256: digest, diskRevision, stamp: stampFor(after), bytesBase64: bytes.toString('base64'), kind: text == null ? 'binary-or-invalid-utf8' : 'text', text, ...(encoding && encoding !== 'utf-8' ? { encoding } : {}), ...(sourceBinding ? { sourceBinding } : {}) }
    } catch (error) {
      checkReadPermission(error)
      throw error
    } finally { await file.close() }
  }

  async function requireDraft(draftId) {
    if (typeof draftId !== 'string' || !draftId) fail('UNKNOWN_DRAFT', 'Draft ID is required')
    const draft = await draftStore.get(draftId)
    if (!draft || draft.id !== draftId || typeof draft.head !== 'string') fail('UNKNOWN_DRAFT', 'Managed draft is unavailable')
    return draft
  }
  // Where the copied file stands in its folder, for as long as its handle is known.
  const draftPath = draft => { const resource = resources.get(draft.fileId); return resource && resource.rootId === draft.rootId ? { relativePath: toPosix(resource.relativePath) } : {} }
  const publicDraft = draft => ({ ...draft, ...draftPath(draft), mode: 'managed-working-copy', originalUpdated: false, saveAsAvailable, sourceConnection: resources.has(draft.fileId) ? 'authorized-handle' : 'reconnect-required' })

  // A copy nobody has typed in: it only repeats the file it was made from.
  const untouchedDraft = draft => typeof draft.baseText === 'string' && draft.text === draft.baseText && draft.bufferRevision === draft.savedRevision

  const sameFilePlace = (draft, other) => draft.fileId === other.fileId || (!!draftPath(draft).relativePath && draftPath(draft).relativePath === draftPath(other).relativePath)

  // With `replaces`, an untouched copy of the same file takes the new content
  // under its own id. A file that keeps changing then keeps one copy, not one
  // for every change. With `copyOf`, a second copy starts on what the first was
  // made from. That needs no file, so a lost handle keeps no text from being written.
  async function createDraft(input) {
    const { fileId, replaces = null, expectedHead = null, operationId = null, copyOf = null } = asObj(input)
    if (copyOf) {
      const { lastOperationId, ...kept } = await requireDraft(copyOf)
      if (typeof kept.baseText !== 'string') fail('INVALID_DRAFT', 'Managed working copy is invalid')
      const record = { ...kept, id: allocateUniqueId(), head: allocateUniqueId(), text: kept.baseText, bufferRevision: 0, savedRevision: 0, savedHash: kept.sourceHash, createdAt: now(), updatedAt: now() }
      await draftStore.create(record)
      return publicDraft(record)
    }
    const source = await readFile({ fileId })
    if (source.kind !== 'text') fail('UNSUPPORTED_EDIT', 'Binary or invalid UTF-8 files cannot be edited here')
    if (replaces) {
      const kept = await requireDraft(replaces), rootId = resources.get(fileId).rootId
      if (kept.rootId !== rootId || !sameFilePlace(kept, { fileId, rootId }) || !untouchedDraft(kept)) fail('DRAFT_CONFLICT', 'This working copy is not an untouched copy of that file')
      return swapDraft(kept, expectedHead, { fileId, name: source.name, baseText: source.text, text: source.text, encoding: keptEncoding(source), sourceHash: source.sha256, sourceRevision: source.diskRevision, savedHash: source.sha256 }, operationId)
    }
    // The place is kept with the copy: file handles do not outlive this process.
    const record = { id: allocateUniqueId(), fileId, rootId: resources.get(fileId).rootId, sourcePath: toPosix(resources.get(fileId).relativePath), name: source.name, head: allocateUniqueId(), baseText: source.text, text: source.text, ...(keptEncoding(source) ? { encoding: keptEncoding(source) } : {}), sourceHash: source.sha256, sourceRevision: source.diskRevision, bufferRevision: 0, savedRevision: 0, savedHash: source.sha256, createdAt: now(), updatedAt: now() }
    await draftStore.create(record)
    return publicDraft(record)
  }

  async function readDraft(input) {
    const { draftId } = asObj(input)
    return publicDraft(await requireDraft(draftId))
  }

  // Internal context-capture source. A renderer may carry this opaque reference,
  // but only the owner-bound adapter may resolve it to bytes. Never consult the
  // external original here: it may have changed, moved, or been disconnected.
  async function resolveCaptureSource(captureRef) {
    if (documents && asObj(captureRef).mode === 'document') return resolveDocumentSource(captureRef)
    const keys = ['fileId', 'draftId', 'head', 'revision']
    if (!captureRef || typeof captureRef !== 'object' || Array.isArray(captureRef) ||
      Object.keys(captureRef).some(key => !keys.includes(key)) ||
      keys.some(key => !Object.hasOwn(captureRef, key)) ||
      keys.slice(0, 3).some(key => typeof captureRef[key] !== 'string' || !captureRef[key] || captureRef[key].length > 512) ||
      !Number.isSafeInteger(captureRef.revision) || captureRef.revision < 0) {
      fail('INVALID_CAPTURE_REF', 'An exact managed working-copy reference is required')
    }
    const draft = await requireDraft(captureRef.draftId)
    if (draft.fileId !== captureRef.fileId || draft.head !== captureRef.head || draft.bufferRevision !== captureRef.revision) {
      fail('CAPTURE_STALE', 'Working copy changed; select the current revision again')
    }
    if (typeof draft.text !== 'string' || typeof draft.name !== 'string' || !draft.name ||
      draft.name === '.' || draft.name === '..' || draft.name.includes('/') || draft.name.includes('\\') ||
      path.basename(draft.name) !== draft.name || draft.name.includes('\0') ||
      draft.text.includes('\0') || !draft.text.isWellFormed()) fail('INVALID_DRAFT', 'Managed working copy is invalid')
    const bytes = Buffer.from(draft.text, 'utf8')
    if (bytes.length > MAX_READ_BYTES) fail('FILE_TOO_LARGE', 'Managed working copy exceeds the 8 MiB capture limit')
    // Tracking metadata comes only from the registered file handle, never a
    // renderer path or the draft's old rootId. A restored/disconnected draft
    // stays capturable without inventing a location or reading its original.
    const resource = resources.get(draft.fileId)
    const location = resource?.kind === 'file' ? { rootId: resource.rootId, relativePath: toPosix(resource.relativePath) } : null
    return { bytes, mime: captureMime(draft.name), name: draft.name, sha256: hash(bytes), captureRef: { ...captureRef }, ...(location ? { location } : {}) }
  }

  // A document has no working copy: what the chat gets is the file as it is on the disk now, if that is still the file the card showed.
  async function resolveDocumentSource(captureRef) {
    const { fileId, sha256, diskRevision, range = null } = captureRef, keys = ['fileId', 'mode', 'sha256', 'diskRevision', 'range']
    if (Object.keys(captureRef).some(key => !keys.includes(key)) || [fileId, sha256, diskRevision].some(value => typeof value !== 'string' || !value || value.length > 512) ||
      JSON.stringify(range).length > 4096) fail('INVALID_CAPTURE_REF', 'An exact document reference is required')
    const { target, resource } = await checkedResource(fileId, 'file')
    if (isProtectedFilePath(target) || isHardLinkToProtected(target)) fail('SOURCE_UNAVAILABLE', 'Selected local file is protected')
    const read = await readFile({ fileId })
    if (read.sha256 !== sha256 || read.diskRevision !== diskRevision) fail('CAPTURE_STALE', 'The document changed; attach it again')
    if (read.kind === 'document-error') fail(read.documentError.code, read.documentError.message)
    if (read.kind !== 'document') fail('INVALID_CAPTURE_REF', 'This file is not read as a document')
    const whole = { ...read.document, text: read.text }, document = sliceDocument(whole, range, { maxChars: DOC_LIMITS.capture.maxChars })
    if (!document) fail('INVALID_CAPTURE_REF', 'The chosen page or sheet is not in this document')
    const bytes = Buffer.from(documentSourceText(document, { name: read.name, whole }), 'utf8')
    return { bytes, mime: 'text/plain', name: read.name, sha256: hash(bytes), captureRef: { fileId, mode: 'document', sha256, diskRevision, ...(range === null ? {} : { range }) },
      document: { format: document.format, truncated: document.truncated }, location: { rootId: resource.rootId, relativePath: toPosix(resource.relativePath) } }
  }

  async function swapDraft(draft, expectedHead, next, operationId) {
    if (typeof expectedHead !== 'string' || expectedHead !== draft.head) fail('DRAFT_CONFLICT', 'Draft head changed; refresh before saving', { currentHead: draft.head })
    if (typeof operationId !== 'string' || !operationId) fail('OPERATION_ID_REQUIRED', 'Operation ID is required')
    const updated = { ...draft, ...next, head: allocateUniqueId(null, expectedHead), updatedAt: now(), lastOperationId: operationId }
    let swapped
    try { swapped = await draftStore.compareAndSwap(draft.id, expectedHead, updated) }
    catch (error) {
      if (error?.code === 'DRAFT_CONFLICT') fail('DRAFT_CONFLICT', 'Draft head changed; latest working copy remains available')
      throw error
    }
    if (!swapped || typeof swapped !== 'object' || swapped.id !== draft.id || swapped.head !== updated.head) {
      fail('INVALID_DRAFT', 'Managed draft update could not be verified')
    }
    return publicDraft(swapped)
  }

  async function updateDraft(input) {
    const { draftId, expectedHead, text, operationId, openedAs = null } = asObj(input)
    const draft = await requireDraft(draftId)
    if (!Number.isSafeInteger(draft.bufferRevision) || draft.bufferRevision < 0) fail('INVALID_DRAFT', 'Managed working copy is invalid')
    checkedText(text)
    let base = {}
    if (openedAs) {
      // Typing began on the content shown before the copy took the new one. The
      // copy goes back to that content, so the text keeps what it was typed on.
      const { baseText, sourceHash, sourceRevision, fileId } = asObj(openedAs)
      checkedText(baseText)
      if (!untouchedDraft(draft)) fail('DRAFT_CONFLICT', 'This working copy already has typed text')
      if (!sameFilePlace(draft, { fileId, rootId: draft.rootId })) fail('INVALID_DRAFT', 'The content typed on is not from this file')
      // The two contents may be saved in different ways (another program saved the file again as UTF-8): the hash says which this one was.
      const encoding = ['utf-8', 'cp949'].find(name => { const { bytes } = writeText(baseText, name); return !!bytes && hash(bytes) === sourceHash })
      if (!encoding || typeof sourceRevision !== 'string' || !sourceRevision.endsWith(`:${sourceHash}`)) fail('INVALID_DRAFT', 'The content typed on does not match its revision')
      base = { baseText, sourceHash, sourceRevision, fileId, encoding: keptEncoding({ encoding }) }
    }
    return swapDraft(draft, expectedHead, { ...base, text, bufferRevision: draft.bufferRevision + 1 }, operationId)
  }

  async function saveDraft(input) {
    const { draftId, expectedHead, bufferRevision, operationId } = asObj(input)
    const draft = await requireDraft(draftId)
    if (!Number.isSafeInteger(draft.bufferRevision) || draft.bufferRevision < 0) fail('INVALID_DRAFT', 'Managed working copy is invalid')
    if (!Number.isSafeInteger(bufferRevision) || bufferRevision !== draft.bufferRevision) fail('BUFFER_CONFLICT', 'A newer text buffer exists; it was not replaced', { currentBufferRevision: draft.bufferRevision })
    checkedText(draft.text)
    const savedHash = hash(Buffer.from(draft.text, 'utf8'))
    const saved = await swapDraft(draft, expectedHead, { savedRevision: bufferRevision, savedHash }, operationId)
    return { draft: saved, receipt: { mode: 'managed-working-copy', target: draftId, savedRevision: bufferRevision, sha256: savedHash, originalUpdated: false } }
  }

  async function diffDraft(input) {
    const { draftId } = asObj(input)
    const draft = await requireDraft(draftId)
    if (typeof draft.baseText !== 'string' || typeof draft.text !== 'string') fail('INVALID_DRAFT', 'Managed working copy is invalid')
    return { draftId, baseHash: draft.sourceHash, currentHash: hash(Buffer.from(draft.text, 'utf8')), bufferRevision: draft.bufferRevision, savedRevision: draft.savedRevision, hunks: lineDiff(draft.baseText, draft.text, { now }) }
  }

  async function sourceStatus(input) {
    const { draftId } = asObj(input)
    const draft = await requireDraft(draftId)
    try {
      const source = await readFile({ fileId: draft.fileId })
      return { status: source.diskRevision === draft.sourceRevision ? 'unchanged' : 'changed', sourceRevision: source.diskRevision, sourceHash: source.sha256 }
    } catch (error) {
      if (['UNKNOWN_RESOURCE', 'UNKNOWN_ROOT', 'RESOURCE_CHANGED', 'RESOURCE_UNAVAILABLE', 'EACCES', 'EPERM', 'ROOT_CHANGED', 'ROOT_UNAVAILABLE'].includes(error?.code)) return { status: 'unavailable', reason: error.code }
      throw error
    }
  }

  async function reconnectDraft(input) {
    const { draftId, expectedHead, fileId, operationId } = asObj(input)
    const draft = await requireDraft(draftId)
    if (expectedHead !== draft.head) fail('DRAFT_CONFLICT', 'Draft head changed; reconnect was not applied')
    const source = await readFile({ fileId })
    if (source.kind !== 'text' || source.sha256 !== draft.sourceHash) fail('SOURCE_RECONNECT_CONFLICT', 'Selected source differs from the draft baseline; working copy is preserved', { expectedSourceHash: draft.sourceHash, selectedSourceHash: source.sha256 })
    const reconnected = await swapDraft(draft, expectedHead, { fileId, rootId: resources.get(fileId).rootId, sourcePath: toPosix(resources.get(fileId).relativePath), sourceRevision: source.diskRevision, name: source.name }, operationId)
    return { draft: reconnected, source: { fileId, name: source.name, size: source.size, sha256: source.sha256, diskRevision: source.diskRevision } }
  }

  async function saveAs(input) {
    const { draftId, expectedHead, directoryId, fileName, operationId } = asObj(input)
    if (!saveAsAvailable) throw saveAsFailure({ code: 'SAVE_AS_UNAVAILABLE', created: false, fileMayExist: false }, fileName)
    const draft = await requireDraft(draftId)
    if (expectedHead !== draft.head) fail('DRAFT_CONFLICT', 'Draft head changed; create-only export was not attempted')
    if (typeof operationId !== 'string' || !operationId) fail('OPERATION_ID_REQUIRED', 'Operation ID is required')
    const { root, resource: directoryResource, stat: directoryStat } = await checkedResource(directoryId, 'directory')
    validLeaf(fileName)
    checkedText(draft.text)
    // Saved the way its file was. A letter that way does not have ('😀' in CP949) is never dropped: the new file is UTF-8 then, with the mark Excel reads it by.
    const { bytes: sameWay, missing } = writeText(draft.text, draft.encoding)
    const bytes = sameWay ?? Buffer.from(`\uFEFF${draft.text}`, 'utf8')
    try {
      const receipt = await createOnlyAdapter.createFile({
        rootPath: root.path,
        rootIdentity: { dev: String(root.identity.dev), ino: String(root.identity.ino) },
        relativeDirectory: directoryResource.relativePath,
        directoryIdentity: { dev: String(directoryStat.dev), ino: String(directoryStat.ino) },
        fileName, bytes, operationId,
      })
      if (receipt?.created !== true || receipt.sha256 !== hash(bytes) || receipt.size !== bytes.length || typeof receipt.dev !== 'string' || typeof receipt.ino !== 'string' || !/^\d+$/.test(receipt.dev) || !/^\d+$/.test(receipt.ino)) fail('READBACK_FAILED', 'Native create-only receipt did not match the draft', { created: receipt?.created === true ? true : null, fileMayExist: true })
      const identity = { dev: BigInt(receipt.dev), ino: BigInt(receipt.ino) }
      return { mode: 'create-only-save-as', targetName: fileName, resourceId: handle(directoryResource.rootId, path.join(directoryResource.relativePath, fileName), 'file', identity), sha256: receipt.sha256, size: receipt.size, originalUpdated: false, ...(sameWay ? {} : { encodingChanged: { from: draft.encoding, to: 'utf-8', missing } }) }
    } catch (error) {
      throw saveAsFailure(error, fileName)
    }
  }

  // Backend-only (no HTTP route): the verified real path and identity of a
  // registered root, for the project store and the bridge working folder.
  // `inTurn` is for a look nobody asked for: see inTurn above.
  async function describeRoot(rootId, { inTurn: takeTurn = false, patient = false } = {}) {
    const root = await (takeTurn ? rootInTurn(rootId, { patient }) : checkedRoot(rootId))
    return { rootId, absolutePath: root.path, name: path.basename(root.path), identity: { dev: String(root.identity.dev), ino: String(root.identity.ino) } }
  }

  // A path an Agent, a test runner or a file:// link printed → an opaque handle
  // inside the connected root, so the File view can open it at a line. Absolute
  // paths must lie lexically under the root's real path (nothing outside is
  // touched); relative paths may not climb with '..'. Never follows symlinks.
  async function resolvePath(input) {
    const { rootId, path: requested } = asObj(input)
    const root = await checkedRoot(rootId)
    if (typeof requested !== 'string' || !requested || requested.length > MAX_RESOLVE_PATH || requested.includes('\0')) fail('INVALID_PATH', 'A file path of at most 4096 characters is required')
    let candidate = requested
    if (/^file:/i.test(candidate)) {
      try { candidate = fileURLToPath(candidate) } catch { fail('INVALID_PATH', 'The file link could not be read') }
      if (!candidate || candidate.includes('\0')) fail('INVALID_PATH', 'The file link could not be read')
    }
    let nativeRelative
    if (path.isAbsolute(candidate)) {
      const normalizedCandidate = path.normalize(candidate)
      let relative = path.relative(root.path, normalizedCandidate)
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        const nfcRel = path.relative(root.path.normalize('NFC'), normalizedCandidate.normalize('NFC'))
        if (!nfcRel || nfcRel === '..' || nfcRel.startsWith(`..${path.sep}`) || path.isAbsolute(nfcRel)) fail('NOT_IN_ROOT', 'This file is outside the connected folder')
        relative = nfcRel
      }
      nativeRelative = relative
    } else {
      const parts = candidate.split(path.sep === '\\' ? /[\\/]/ : /\//).filter(part => part && part !== '.')
      if (!parts.length || parts.includes('..')) fail('NOT_IN_ROOT', 'This file is outside the connected folder')
      nativeRelative = path.join(...parts)
    }
    const resolved = await handleForRelative(root, rootId, nativeRelative)
    if (!resolved) fail('RESOURCE_UNAVAILABLE', 'The file is missing or cannot be opened here')
    return { id: resolved.id, kind: resolved.kind, name: path.basename(nativeRelative), relativePath: toPosix(nativeRelative) }
  }

  // Exact bytes through one O_NOFOLLOW descriptor bound to `identity`.
  function refuseSourceMutation(details = {}) {
    fail('SOURCE_MUTATION_UNAVAILABLE', 'This external file cannot be safely changed here; keep the working copy or save it as a new file', { originalUpdated: false, ...details })
  }

  // Even an explicitly reviewed hash or forced request cannot make this
  // uncoordinated external filesystem conditional. Do not touch the source.
  async function saveOriginal(input) {
    const { draftId, expectedHead, bufferRevision, operationId, expectedSourceHash } = asObj(input)
    const draft = await requireDraft(draftId)
    if (typeof expectedHead !== 'string' || expectedHead !== draft.head) fail('DRAFT_CONFLICT', 'Draft head changed; refresh before saving', { currentHead: draft.head })
    if (bufferRevision !== draft.bufferRevision) fail('BUFFER_CONFLICT', 'A newer text buffer exists; it was not saved', { currentBufferRevision: draft.bufferRevision })
    if (typeof operationId !== 'string' || !operationId) fail('OPERATION_ID_REQUIRED', 'Operation ID is required')
    if (expectedSourceHash != null) checkedHash(expectedSourceHash, 'expectedSourceHash')
    refuseSourceMutation()
  }

  // Both review revert and undo/recover use this endpoint.
  async function revertReviewed(input) {
    const { expectedSha256, text, operationId } = asObj(input)
    checkedHash(expectedSha256, 'expectedSha256')
    checkedText(text)
    if (typeof operationId !== 'string' || !operationId) fail('OPERATION_ID_REQUIRED', 'Operation ID is required')
    refuseSourceMutation()
  }

  // The same check/use race exists for deleting a reviewed, newly added file.
  async function deleteCreated(input) {
    const { expectedSha256, operationId } = asObj(input)
    checkedHash(expectedSha256, 'expectedSha256')
    if (typeof operationId !== 'string' || !operationId) fail('OPERATION_ID_REQUIRED', 'Operation ID is required')
    refuseSourceMutation({ deleted: false })
  }

  return { registerRoot, listDirectory, search, searchContents, readFile, createDraft, readDraft, resolveCaptureSource, updateDraft, saveDraft, diffDraft, sourceStatus, reconnectDraft, saveAs, gitStatus, gitChanges, gitFileDiff,
    saveOriginal, revertReviewed, deleteCreated, resolvePath, describeRoot, describeFolder, writtenFolderState, connectRoot, releaseRoot }
}
