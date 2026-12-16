// Board project folders (CODE-02, CODE-06; bundle 2-X).
//
// 대표님 결정 2026-10-24:
// - D-X3: a project folder is attached to a Board; its chat rooms inherit it
//   and a room may have its own. A folder is attached only through a
//   privileged picker selection (the HTTP adapter consumes the selectionId and
//   hands this store the verified real path). The real path and dev/ino are
//   kept so that after a restart the folder reconnects by itself only when
//   the folder at that path still has the same dev/ino; otherwise the screen
//   asks the user to pick it again.
// - D-X6: project commands ('테스트·빌드') are the commands the user typed.
//   package.json scripts are offered as suggestions to look at only; nothing
//   here saves or runs a suggestion.
//
// Patterns (pingdotgg/t3code, MIT, Copyright (c) 2026 T3 Tools Inc. — pattern
// only, no code copied): a thread works in its worktree path, else its
// project's workspaceRoot (apps/server/src/project/threadWorkspaceRoot.ts:9-18);
// a project script is {id, name, command, icon} (packages/contracts/src/
// project.ts:22-41) — here `kind` instead of icon.
//
// Field names stay clear of the chat/desk stores' PRIVATE_KEYS. Paths and
// commands are never logged.
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { hasSymlinkAncestor, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { normalizeFolderIdentity, projectReconnectState } from './egdesk-project-identity.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

// The dev/ino reconnect decision lives in egdesk-project-identity.mjs (pure);
// re-exported so existing callers keep one import.
export { projectReconnectState }

export const PROJECT_SCRIPT_KINDS = Object.freeze(['test', 'build', 'lint', 'typecheck', 'run'])
export const PROJECT_LIMITS = Object.freeze({
  maxScripts: 12,
  maxCommandChars: 1000,
  maxNameChars: 60,
  maxTitleChars: 120,
  maxIdChars: 512,
  maxSuggestions: 8,
  maxPackageJsonBytes: 256 * 1024,
})
const SCRIPT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const LINE_BAD = /[\u0000-\u001f\u007f\u2028\u2029]/
const PACKAGE_SCRIPT_NAME = /^[A-Za-z0-9][\w:.-]{0,59}$/

function fail(code, message, httpStatus = 400) {
  throw Object.assign(new Error(message), { code, httpStatus })
}

function opaqueId(value, name) {
  if (typeof value !== 'string' || !value || value.length > PROJECT_LIMITS.maxIdChars || value.includes('\0')) fail('INVALID_PROJECT_REQUEST', `${name} must be an identifier`)
  return value
}

function oneLine(value, name, maximum) {
  if (typeof value !== 'string') fail('INVALID_PROJECT_SCRIPT', `${name} must be text`)
  const text = value.toWellFormed().normalize('NFC').trim()
  if (!text || text.length > maximum || LINE_BAD.test(text)) fail('INVALID_PROJECT_SCRIPT', `${name} must be one line of 1–${maximum} characters`)
  return text
}

function identityOf(identity) {
  const folder = normalizeFolderIdentity(identity)
  if (!folder) fail('INVALID_PROJECT_REQUEST', 'Folder identity is required')
  return folder
}

function kindFor(value, name = '') {
  if (PROJECT_SCRIPT_KINDS.includes(value)) return value
  if (value != null) fail('INVALID_PROJECT_SCRIPT', `Script kind must be one of ${PROJECT_SCRIPT_KINDS.join(', ')}`)
  const lower = String(name).toLowerCase()
  return /test|spec/.test(lower) ? 'test' : /lint/.test(lower) ? 'lint' : /type|tsc/.test(lower) ? 'typecheck' : /build|compile/.test(lower) ? 'build' : 'run'
}

/**
 * Scripts the user typed → stored shape [{id, name, command, kind}].
 * One line each; no NUL/CR/LF (a newline would run a second command).
 */
export function normalizeProjectScripts(scripts) {
  if (!Array.isArray(scripts)) fail('INVALID_PROJECT_SCRIPT', 'Scripts must be a list')
  if (scripts.length > PROJECT_LIMITS.maxScripts) fail('INVALID_PROJECT_SCRIPT', `At most ${PROJECT_LIMITS.maxScripts} commands`)
  const used = new Set()
  return scripts.map((script, index) => {
    if (!script || typeof script !== 'object' || Array.isArray(script) || Object.keys(script).some(key => !['id', 'name', 'command', 'kind'].includes(key))) fail('INVALID_PROJECT_SCRIPT', 'Unexpected script field')
    const name = oneLine(script.name, 'Script name', PROJECT_LIMITS.maxNameChars)
    const command = oneLine(script.command, 'Command', PROJECT_LIMITS.maxCommandChars)
    let id = script.id == null ? `script-${index + 1}` : script.id
    if (typeof id !== 'string' || !SCRIPT_ID.test(id)) fail('INVALID_PROJECT_SCRIPT', 'Script id must be lowercase letters, digits and dashes')
    const base = id.slice(0, 34)
    for (let suffix = index + 1; used.has(id); suffix++) id = `${base}-${suffix}`
    used.add(id)
    return { id, name, command, kind: kindFor(script.kind, name) }
  })
}

/**
 * package.json text → display-only candidates [{name, command, kind, suggested}].
 * Only test/build/lint/typecheck/check-like names; the runner follows the
 * `packageManager` field (npm when absent). Never saved or run from here.
 */
export function suggestProjectScripts(packageJsonText) {
  if (typeof packageJsonText !== 'string' || packageJsonText.length > PROJECT_LIMITS.maxPackageJsonBytes) return []
  let parsed
  try { parsed = JSON.parse(packageJsonText) } catch { return [] }
  const scripts = parsed && typeof parsed === 'object' && parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts) ? parsed.scripts : null
  if (!scripts) return []
  const manager = typeof parsed.packageManager === 'string' ? (/^(pnpm|yarn|bun)@/.exec(parsed.packageManager)?.[1] || 'npm') : 'npm'
  const runner = name => manager === 'yarn' ? `yarn ${name}` : `${manager} run ${name}`
  const wanted = /^(test|tests|check|lint|build|typecheck|type-check|tsc|ci)(:[\w.-]+)?$/i
  const out = []
  for (const name of Object.keys(scripts)) {
    if (out.length >= PROJECT_LIMITS.maxSuggestions) break
    if (!PACKAGE_SCRIPT_NAME.test(name) || !wanted.test(name) || typeof scripts[name] !== 'string') continue
    out.push({ name, command: runner(name), kind: kindFor(null, name), suggested: true })
  }
  return out
}

function checkedRecord(record) {
  const keys = ['id', 'title', 'workspaceRoot', 'identity', 'scripts', 'createdAt', 'updatedAt']
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).some(key => !keys.includes(key)) ||
      typeof record.id !== 'string' || !record.id || record.id.includes('\0') ||
      typeof record.workspaceRoot !== 'string' || !record.workspaceRoot || record.workspaceRoot.includes('\0') || !path.isAbsolute(record.workspaceRoot) ||
      (Object.hasOwn(record, 'scripts') && !Array.isArray(record.scripts))) {
    fail('INVALID_PROJECT_RECORD', 'Stored project is invalid', 500)
  }
  identityOf(record.identity)
  return record
}

function parseStoredRecord(payload) {
  let parsed
  try { parsed = JSON.parse(payload) }
  catch { fail('INVALID_PROJECT_RECORD', 'Stored project is invalid', 500) }
  return checkedRecord(parsed)
}

function initializeProjects(db) {
  db.exec('PRAGMA busy_timeout=5000;')
  if (enableSqliteWalMode(db) !== 'wal') fail('PROJECT_STORE_CORRUPT', 'Project store is damaged; nothing was reset', 500)
  db.exec('PRAGMA synchronous=FULL;')
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') fail('PROJECT_STORE_CORRUPT', 'Project store is damaged; nothing was reset', 500)
  const columns = (table, expected) => {
    const actual = db.prepare(`PRAGMA table_info(${table})`).all()
    return actual.length === expected.length && expected.every(([name, type, pk], index) => actual[index].name === name && actual[index].type === type && actual[index].pk === pk)
  }
  const baseValid = () => columns('projects', [['id', 'TEXT', 1], ['payload', 'TEXT', 0]]) && columns('bindings', [['scope', 'TEXT', 1], ['key', 'TEXT', 2], ['projectId', 'TEXT', 0], ['boardId', 'TEXT', 0]])
  const requireV1 = () => {
    if (!baseValid() || !columns('room_project_inheritance', [['roomId', 'TEXT', 1], ['boardId', 'TEXT', 0]])) fail('PROJECT_STORE_CORRUPT', 'Project schema is incomplete; nothing was reset', 500)
  }
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version === 1) {
    requireV1()
    return
  }
  if (version !== 0) fail('UNSUPPORTED_PROJECT_STORE_VERSION', 'Project schema is unsupported; nothing was reset', 500)
  db.exec('BEGIN IMMEDIATE')
  try {
    const currentVersion = db.prepare('PRAGMA user_version').get().user_version
    if (currentVersion === 1) {
      db.exec('COMMIT')
      requireV1()
      return
    }
    if (currentVersion !== 0) fail('UNSUPPORTED_PROJECT_STORE_VERSION', 'Project schema is unsupported; nothing was reset', 500)
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
    // Version 0 is either a new database or the original exact two-table store.
    if (tables.size && (tables.size !== 2 || !tables.has('projects') || !tables.has('bindings') || !baseValid())) fail('PROJECT_STORE_CORRUPT', 'Project schema is incomplete; nothing was reset', 500)
    if (!tables.size) db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, payload TEXT NOT NULL); CREATE TABLE bindings (scope TEXT NOT NULL CHECK (scope IN ('board','room')), key TEXT NOT NULL, projectId TEXT NOT NULL, boardId TEXT, PRIMARY KEY (scope, key));")
    db.exec('CREATE TABLE room_project_inheritance (roomId TEXT PRIMARY KEY, boardId TEXT NOT NULL); PRAGMA user_version=1;')
    db.exec('COMMIT')
  } catch (cause) { try { db.exec('ROLLBACK') } catch {} throw cause }
}

/**
 * One SQLite file per local owner (projects-<sha256(owner)>.sqlite, 0600, in
 * a 0700 directory). Tables: projects(id, payload) and bindings(scope 'board'
 * | 'room', key, projectId, boardId).
 */
export async function openEGDeskProjectStore(options = {}) {
  const { directory, ownerScope, now = Date.now, makeId = randomUUID } = options && typeof options === 'object' ? options : {}
  if (typeof directory !== 'string' || directory.includes('\0') || !path.isAbsolute(directory) ||
      typeof ownerScope !== 'string' || !ownerScope || ownerScope.length > 512 || ownerScope.includes('\0')) {
    fail('INVALID_STORE_SCOPE', 'Absolute project directory and owner scope are required', 500)
  }
  const cleanDir = path.resolve(directory)
  if (await hasSymlinkAncestor(cleanDir)) fail('INVALID_STORE_SCOPE', 'Project directory must not be a symbolic link', 500)
  let existingDir = null
  try { existingDir = await fs.lstat(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existingDir && (!existingDir.isDirectory() || existingDir.isSymbolicLink())) fail('INVALID_STORE_SCOPE', 'Project directory must not be a symbolic link', 500)
  if (!existingDir) {
    await fs.mkdir(cleanDir, { recursive: true, mode: 0o700 })
    if (await hasSymlinkAncestor(cleanDir)) fail('INVALID_STORE_SCOPE', 'Project directory must not be a symbolic link', 500)
  }
  const directoryStat = await fs.lstat(cleanDir)
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) fail('INVALID_STORE_SCOPE', 'Project directory must not be a symbolic link', 500)
  const canonicalDir = await fs.realpath(cleanDir)
  const databasePath = path.join(canonicalDir, `projects-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`)
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${databasePath}${suffix}`, { ephemeral: suffix !== '' })) {
      fail('INVALID_STORE_SCOPE', 'Project database is not a private regular file', 500)
    }
  }
  const created = await fs.open(databasePath, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600)
  await created.close()
  await fs.chmod(databasePath, 0o600)
  if (!isPrivateSqliteFile(databasePath)) fail('INVALID_STORE_SCOPE', 'Project database is not a private regular file', 500)
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(databasePath)
    initializeProjects(db)
  } catch (cause) {
    try { db?.close() } catch { /* Keep the original failure. */ }
    if (['PROJECT_STORE_CORRUPT', 'UNSUPPORTED_PROJECT_STORE_VERSION', 'INVALID_STORE_SCOPE'].includes(cause?.code)) throw cause
    fail('PROJECT_STORE_CORRUPT', 'Project store is damaged; nothing was reset', 500)
  }
  const selectProject = db.prepare('SELECT payload FROM projects WHERE id = ?')
  const allProjects = db.prepare('SELECT payload FROM projects ORDER BY id')
  const upsertProject = db.prepare('INSERT INTO projects (id, payload) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
  const deleteProject = db.prepare('DELETE FROM projects WHERE id = ?')
  const selectBinding = db.prepare('SELECT projectId, boardId FROM bindings WHERE scope = ? AND key = ?')
  const upsertBinding = db.prepare('INSERT INTO bindings (scope, key, projectId, boardId) VALUES (?, ?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET projectId = excluded.projectId, boardId = excluded.boardId')
  const deleteBinding = db.prepare('DELETE FROM bindings WHERE scope = ? AND key = ?')
  const countBindings = db.prepare('SELECT COUNT(*) AS count FROM bindings WHERE projectId = ?')
  const selectInheritance = db.prepare('SELECT boardId FROM room_project_inheritance WHERE roomId = ?')
  let closed = false
  const ensureOpen = () => { if (closed) fail('STORE_CLOSED', 'Project store is closed', 503) }
  const safeNow = () => {
    try {
      const ts = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isSafeInteger(ts) && ts >= 0) return ts
    } catch {}
    return Date.now()
  }
  const read = id => { const row = selectProject.get(id); return row ? parseStoredRecord(row.payload) : null }
  const write = record => { upsertProject.run(record.id, JSON.stringify(checkedRecord(record))); return structuredClone(record) }
  const dropIfUnused = id => { if (id && countBindings.get(id).count === 0) deleteProject.run(id) }
  const transaction = work => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = work(); db.exec('COMMIT'); return result }
    catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
  }

  function bind(scope, key, boardId, { workspaceRoot, identity, title }) {
    ensureOpen()
    opaqueId(key, scope === 'board' ? 'boardId' : 'roomId')
    if (boardId != null) opaqueId(boardId, 'boardId')
    if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot) || workspaceRoot.length > 4096 || workspaceRoot.includes('\0')) fail('INVALID_PROJECT_REQUEST', 'A verified absolute folder is required')
    const folder = identityOf(identity)
    const name = title == null || title === '' ? path.basename(workspaceRoot) || workspaceRoot : oneLine(title, 'Project title', PROJECT_LIMITS.maxTitleChars)
    return transaction(() => {
      const previous = selectBinding.get(scope, key)
      const previousRecord = previous ? read(previous.projectId) : null
      let record
      if (previousRecord && previousRecord.workspaceRoot === workspaceRoot) {
        // Same folder picked again (e.g. after reconnect-required): keep the
        // project and its commands, take the new identity.
        record = { ...previousRecord, identity: folder, title: name, updatedAt: safeNow() }
      } else {
        const shared = allProjects.all().map(row => parseStoredRecord(row.payload))
          .find(item => item.workspaceRoot === workspaceRoot && item.identity.dev === folder.dev && item.identity.ino === folder.ino)
        const ts = safeNow()
        record = shared ? { ...shared, updatedAt: ts } : { id: makeId(), title: name, workspaceRoot, identity: folder, scripts: [], createdAt: ts, updatedAt: ts }
      }
      write(record)
      upsertBinding.run(scope, key, record.id, boardId ?? null)
      if (previousRecord && previousRecord.id !== record.id) dropIfUnused(previousRecord.id)
      return structuredClone(record)
    })
  }

  function unbind(scope, key) {
    ensureOpen()
    opaqueId(key, scope === 'board' ? 'boardId' : 'roomId')
    return transaction(() => {
      const previous = selectBinding.get(scope, key)
      if (!previous) return false
      deleteBinding.run(scope, key)
      dropIfUnused(previous.projectId)
      return true
    })
  }

  function forScope(scope, key) {
    ensureOpen()
    if (key == null) return null
    opaqueId(key, scope === 'board' ? 'boardId' : 'roomId')
    const binding = selectBinding.get(scope, key)
    const record = binding ? read(binding.projectId) : null
    if (binding && !record) fail('PROJECT_ASSOCIATION_BROKEN', 'Configured project no longer exists; select its folder again', 409)
    return record
  }

  function inheritanceForRoom(roomId) {
    ensureOpen(); opaqueId(roomId, 'roomId')
    const row = selectInheritance.get(roomId)
    if (row) opaqueId(row.boardId, 'boardId')
    return row ? { boardId: row.boardId } : null
  }

  const obj = value => (value && typeof value === 'object' ? value : {})
  return {
    attachToBoard: input => { const { boardId, ...folder } = obj(input); return bind('board', boardId, null, folder) },
    attachToRoom: input => { const { roomId, boardId = null, ...folder } = obj(input); return bind('room', roomId, boardId, folder) },
    detachBoard: input => unbind('board', obj(input).boardId),
    inheritRoom: input => unbind('room', obj(input).roomId),
    inheritanceForRoom,
    // Only the HTTP adapter supplies expectedProject, after verifying the
    // selected root handle and filesystem identity. The final association
    // comparison and both writes are one synchronous transaction.
    saveRoomInheritance(input) {
      const { roomId, boardId, expectedProject } = obj(input)
      ensureOpen(); opaqueId(roomId, 'roomId'); opaqueId(boardId, 'boardId')
      checkedRecord(expectedProject)
      return transaction(() => {
        const current = forScope('board', boardId)
        if (!current || current.id !== expectedProject.id || current.workspaceRoot !== expectedProject.workspaceRoot ||
            current.identity.dev !== expectedProject.identity.dev || current.identity.ino !== expectedProject.identity.ino) fail('PROJECT_TARGET_CHANGED', 'The selected Board project changed; review it and Save again', 409)
        db.prepare('INSERT INTO room_project_inheritance VALUES (?, ?) ON CONFLICT(roomId) DO UPDATE SET boardId=excluded.boardId').run(roomId, boardId)
        const previous = selectBinding.get('room', roomId)
        deleteBinding.run('room', roomId)
        if (previous) dropIfUnused(previous.projectId)
        return { roomId, boardId }
      })
    },
    get(projectId) { ensureOpen(); opaqueId(projectId, 'projectId'); return read(projectId) },
    forBoard: boardId => forScope('board', boardId),
    forRoom: roomId => forScope('room', roomId),
    // A room's own project wins; otherwise the Board's (t3code
    // threadWorkspaceRoot order: worktree, then project root).
    effective(input = {}) {
      const { boardId = null, roomId = null } = obj(input)
      const room = roomId == null ? null : forScope('room', roomId)
      if (room) return { project: room, source: 'room' }
      const inherited = roomId == null ? null : inheritanceForRoom(roomId)
      const selectedBoard = inherited?.boardId ?? boardId
      const board = selectedBoard == null ? null : forScope('board', selectedBoard)
      if (inherited && !board) fail('PROJECT_INHERITANCE_UNAVAILABLE', 'The saved Board has no project; choose a default project before sending', 409)
      return board ? { project: board, source: 'board', ...(inherited ? { boardId: selectedBoard } : {}) } : { project: null, source: null }
    },
    setScripts(input) {
      const { projectId, scripts } = obj(input)
      ensureOpen(); opaqueId(projectId, 'projectId')
      const normalized = normalizeProjectScripts(scripts)
      return transaction(() => {
        const record = read(projectId)
        if (!record) fail('UNKNOWN_PROJECT', 'Project is not attached', 404)
        return write({ ...record, scripts: normalized, updatedAt: safeNow() })
      })
    },
    list() { ensureOpen(); return allProjects.all().map(row => parseStoredRecord(row.payload)) },
    close() { if (!closed) { closed = true; db.close() } },
  }
}
