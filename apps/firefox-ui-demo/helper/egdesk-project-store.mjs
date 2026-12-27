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
import { normalizeFolderIdentity, projectReconnectState, sameFolderIdentity } from './egdesk-project-identity.mjs'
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

function oneLine(value, name, maximum, code = 'INVALID_PROJECT_SCRIPT') {
  if (typeof value !== 'string') fail(code, `${name} must be text`)
  const text = value.toWellFormed().normalize('NFC').trim()
  if (!text || text.length > maximum || LINE_BAD.test(text)) fail(code, `${name} must be one line of 1–${maximum} characters`)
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

// Projects given to an Agent (docs/design/EGDESK_SIDE_AGENT_CHAT.md 3.2, 6.2,
// 6.3). The table is added beside the others and user_version stays 1: an older
// EG-Desk opens nothing when it does not know the version, and every Board would
// lose its folder. It never looks at a table it does not know, but it lets go a
// project no Board or room uses. So a row keeps the project's name and folder
// itself, and the project is put back from it.
// - A name without a folder lives in its rows only (workspaceRoot, dev and ino
//   are NULL). An older EG-Desk stops at a project that has no folder.
// - withdrawnAt: taken back. The row stays, so giving it again goes on with the
//   same project.
// - permission: the place for a limit narrower than the Agent's own. Nothing
//   writes or reads it yet.
// A row is a record and no permission: a run's folder still comes from its Board
// or room, and what it may do from the Agent's own limits.
const AGENT_PROJECTS_TABLE = `CREATE TABLE IF NOT EXISTS agent_projects (agentId TEXT NOT NULL, projectId TEXT NOT NULL,
  title TEXT NOT NULL, workspaceRoot TEXT, dev TEXT, ino TEXT, permission TEXT, entrustedAt INTEGER NOT NULL, withdrawnAt INTEGER,
  PRIMARY KEY (agentId, projectId))`

/**
 * One SQLite file per local owner (projects-<sha256(owner)>.sqlite, 0600, in
 * a 0700 directory). Tables: projects(id, payload) and bindings(scope 'board'
 * | 'room', key, projectId, boardId). agentProjects: true adds agent_projects
 * (above) and the calls on it; without it that table is neither made nor read.
 */
export async function openEGDeskProjectStore(options = {}) {
  const { directory, ownerScope, now = Date.now, makeId = randomUUID, agentProjects = false } = options && typeof options === 'object' ? options : {}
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
    if (agentProjects === true) db.exec(AGENT_PROJECTS_TABLE)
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
  let given = null // the calls on agent_projects, only with agentProjects
  const ensureOpen = () => { if (closed) fail('STORE_CLOSED', 'Project store is closed', 503) }
  const safeNow = () => {
    try {
      const ts = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isSafeInteger(ts) && ts >= 0) return ts
    } catch {}
    return Date.now()
  }
  const read = id => { const row = selectProject.get(id); return row ? parseStoredRecord(row.payload) : null }
  const list = () => allProjects.all().map(row => parseStoredRecord(row.payload))
  const write = record => { upsertProject.run(record.id, JSON.stringify(checkedRecord(record))); given?.settle(record); return structuredClone(record) }
  const placed = id => countBindings.get(id).count > 0
  const dropIfUnused = id => { if (id && !placed(id) && !given?.held(id)) deleteProject.run(id) }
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
        // project and its commands, take the new identity. A name an Agent's
        // project was given is not lost to the folder's own.
        const kept = (title == null || title === '') && given?.held(previousRecord.id) ? previousRecord.title : name
        record = { ...previousRecord, identity: folder, title: kept, updatedAt: safeNow() }
      } else {
        const shared = list()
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

  function openAgentProjects() {
    const selectRows = db.prepare('SELECT agentId, projectId, title, workspaceRoot, dev, ino, entrustedAt, withdrawnAt FROM agent_projects ORDER BY entrustedAt, rowid')
    const selectOne = db.prepare('SELECT agentId, projectId, title, workspaceRoot, dev, ino, permission, entrustedAt, withdrawnAt FROM agent_projects WHERE agentId = ? AND projectId = ?')
    const countHeld = db.prepare('SELECT COUNT(*) AS count FROM agent_projects WHERE projectId = ? AND withdrawnAt IS NULL')
    const giveRow = db.prepare(`INSERT INTO agent_projects (agentId, projectId, title, workspaceRoot, dev, ino, entrustedAt) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agentId, projectId) DO UPDATE SET title = excluded.title, workspaceRoot = excluded.workspaceRoot, dev = excluded.dev, ino = excluded.ino, entrustedAt = excluded.entrustedAt, withdrawnAt = NULL`)
    const takeBack = db.prepare('UPDATE agent_projects SET withdrawnAt = ? WHERE agentId = ? AND projectId = ? AND withdrawnAt IS NULL')
    const describe = db.prepare('UPDATE agent_projects SET title = ?, workspaceRoot = ?, dev = ?, ino = ? WHERE projectId = ?')
    const stillGiven = db.prepare('UPDATE agent_projects SET withdrawnAt = NULL WHERE projectId = ? AND agentId IN (SELECT agentId FROM agent_projects WHERE projectId = ? AND withdrawnAt IS NULL)')
    const join = db.prepare('UPDATE OR IGNORE agent_projects SET projectId = ? WHERE projectId = ?')
    const forget = db.prepare('DELETE FROM agent_projects WHERE projectId = ?')
    const selectPlaces = db.prepare('SELECT scope, key, projectId FROM bindings ORDER BY scope, key')

    const rows = () => selectRows.all().map(({ dev, ino, ...row }) => ({ ...row, identity: row.workspaceRoot == null ? null : { dev, ino } }))
    const held = projectId => countHeld.get(projectId).count > 0
    const mine = (agentId, projectId) => rows().find(row => row.agentId === agentId && row.projectId === projectId && row.withdrawnAt == null)
    const sameFolder = (left, right) => left.workspaceRoot != null && left.workspaceRoot === right.workspaceRoot && sameFolderIdentity(left.identity, right.identity)
    // Every project there is: the ones with a folder in use, then what only rows still know (a name without a folder, one that was taken back).
    function known() {
      const found = new Map(list().map(project => [project.id, project]))
      for (const { projectId: id, title, workspaceRoot, identity } of rows()) if (!found.has(id)) found.set(id, { id, title, workspaceRoot, identity })
      return [...found.values()]
    }
    // An Agent that had both keeps one row, and it is given if either was.
    function moveRows(from, to) { stillGiven.run(to, from); join.run(to, from); forget.run(from) }
    // One folder is one project under one name: the rows of this project say what it says now, and rows whose own project is gone join the one that has their folder.
    function settle(project) {
      for (const row of rows()) if (row.projectId !== project.id && sameFolder(row, project) && !read(row.projectId)) moveRows(row.projectId, project.id)
      describe.run(project.title, project.workspaceRoot, project.identity?.dev ?? null, project.identity?.ino ?? null, project.id)
    }
    function putBack({ id, title, workspaceRoot, identity }) {
      const ts = safeNow()
      if (workspaceRoot != null && !read(id)) write({ id, title, workspaceRoot, identity, scripts: [], createdAt: ts, updatedAt: ts })
    }

    // The folder of a project this Agent has: the first one for a name, another place, or the same place picked again. A project has one folder, so every
    // Agent that has it goes along. A Board or room that has it does not: it keeps the folder that was picked there.
    function takeFolder(agentId, projectId, picked) {
      const row = mine(agentId, projectId)
      if (!row) fail('UNKNOWN_PROJECT', 'This Agent does not have that project', 404)
      let target = list().find(project => sameFolder(project, picked))
      if (!target) {
        const alive = read(projectId), ts = safeNow()
        const apart = alive && alive.workspaceRoot !== picked.workspaceRoot && placed(projectId)
        target = write({ id: apart ? makeId() : projectId, title: row.title, ...picked, scripts: apart ? [] : alive?.scripts ?? [], createdAt: apart ? ts : alive?.createdAt ?? ts, updatedAt: ts })
      }
      if (target.id !== projectId) { moveRows(projectId, target.id); settle(target); dropIfUnused(projectId) }
      return target.id
    }

    const api = {
      // One of: projectId (a project there is) · folder, with a title or its own name · title alone (no folder yet) · projectId and folder (that project's folder).
      // The same again is the same row. A folder that is a project already keeps its name.
      entrust(input) {
        const { agentId, projectId = null, folder = null, title = null } = obj(input)
        ensureOpen(); opaqueId(agentId, 'agentId')
        if (projectId != null) opaqueId(projectId, 'projectId')
        if (projectId == null && folder == null && title == null || projectId != null && title != null) fail('INVALID_PROJECT_REQUEST', 'A project, a folder or a name is required')
        const picked = folder == null ? null : { workspaceRoot: folder.workspaceRoot, identity: identityOf(folder.identity) }
        if (picked && (typeof picked.workspaceRoot !== 'string' || !path.isAbsolute(picked.workspaceRoot) || picked.workspaceRoot.length > 4096 || picked.workspaceRoot.includes('\0'))) fail('INVALID_PROJECT_REQUEST', 'A verified absolute folder is required')
        const name = title == null || picked && title === '' ? null : oneLine(title, 'Project title', PROJECT_LIMITS.maxTitleChars, 'INVALID_PROJECT_REQUEST')
        return transaction(() => {
          // The same place picked again for a project it has (the folder there was replaced) is that project.
          const again = picked && (projectId ?? rows().find(row => row.agentId === agentId && row.withdrawnAt == null && row.workspaceRoot === picked.workspaceRoot)?.projectId)
          if (again) return mine(agentId, takeFolder(agentId, again, picked))
          const project = known().find(item => projectId != null ? item.id === projectId : picked ? sameFolder(item, picked) : item.workspaceRoot == null && item.title === name)
            ?? (projectId != null ? fail('UNKNOWN_PROJECT', 'Project no longer exists', 404) : { id: makeId(), title: name ?? (path.basename(picked.workspaceRoot) || picked.workspaceRoot), workspaceRoot: null, identity: null, ...picked })
          if (!mine(agentId, project.id)) {
            giveRow.run(agentId, project.id, project.title, project.workspaceRoot, project.identity?.dev ?? null, project.identity?.ino ?? null, safeNow())
            putBack(project)
          }
          return mine(agentId, project.id)
        })
      },
      // What was said and the files stay; only the record that the Agent has it ends.
      withdraw(input) {
        const { agentId, projectId } = obj(input)
        ensureOpen(); opaqueId(agentId, 'agentId'); opaqueId(projectId, 'projectId')
        return transaction(() => {
          const changed = Number(takeBack.run(safeNow(), agentId, projectId).changes) > 0
          if (changed) dropIfUnused(projectId)
          return changed
        })
      },
      // One name for the Board and every Agent that has it.
      rename(input) {
        const { projectId, title } = obj(input)
        ensureOpen(); opaqueId(projectId, 'projectId')
        const name = oneLine(title, 'Project title', PROJECT_LIMITS.maxTitleChars, 'INVALID_PROJECT_REQUEST')
        return transaction(() => {
          if (!held(projectId)) fail('UNKNOWN_PROJECT', 'No Agent has that project', 404)
          const alive = read(projectId)
          if (alive) write({ ...alive, title: name, updatedAt: safeNow() })
          else settle({ ...known().find(project => project.id === projectId), title: name })
          return { projectId, title: name }
        })
      },
      forAgent(agentId) { ensureOpen(); opaqueId(agentId, 'agentId'); return rows().filter(row => row.agentId === agentId && row.withdrawnAt == null) },
      // Point lookup for one (agentId, projectId) pair: entrusted, withdrawn or unknown.
      agentProject(input) {
        const { agentId, projectId } = obj(input)
        ensureOpen(); opaqueId(agentId, 'agentId'); opaqueId(projectId, 'projectId')
        const row = selectOne.get(agentId, projectId)
        if (!row) return { status: 'unknown', agentId, projectId, title: null, hasFolder: false, workspaceRoot: null, identity: null, permission: null, entrustedAt: null, withdrawnAt: null }
        const hasFolder = row.workspaceRoot != null
        return {
          status: row.withdrawnAt == null ? 'entrusted' : 'withdrawn',
          agentId: row.agentId, projectId: row.projectId, title: row.title,
          hasFolder, workspaceRoot: row.workspaceRoot ?? null,
          identity: hasFolder ? { dev: row.dev, ino: row.ino } : null,
          permission: row.permission ?? null,
          entrustedAt: row.entrustedAt, withdrawnAt: row.withdrawnAt ?? null,
        }
      },
      // Every project with who has it: the Boards and rooms it is attached to, the Agents it is given to, and the ones it was taken back from.
      everyProject() {
        ensureOpen()
        const places = selectPlaces.all(), every = rows()
        const keys = (scope, id) => places.filter(place => place.scope === scope && place.projectId === id).map(place => place.key)
        return known().map(({ id, title, workspaceRoot }) => ({ projectId: id, title, workspaceRoot, boardIds: keys('board', id), roomIds: keys('room', id),
          agents: every.filter(row => row.projectId === id && row.withdrawnAt == null).map(({ agentId, entrustedAt }) => ({ agentId, entrustedAt })),
          withdrawn: every.filter(row => row.projectId === id && row.withdrawnAt != null).map(({ agentId, withdrawnAt }) => ({ agentId, withdrawnAt })) }))
      },
    }
    // First, what an older EG-Desk (or this one with the switch off) did meanwhile. A project record that cannot be read stays the matter of its own Board.
    given = { api, settle, held }
    try {
      transaction(() => {
        for (const project of list()) settle(project)
        for (const { projectId: id, title, workspaceRoot, identity, withdrawnAt } of rows()) if (withdrawnAt == null) putBack({ id, title, workspaceRoot, identity })
      })
    } catch (cause) { if (cause?.code !== 'INVALID_PROJECT_RECORD') throw cause }
  }
  if (agentProjects === true) {
    try { openAgentProjects() } catch (cause) { db.close(); throw cause }
  }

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
    list() { ensureOpen(); return list() },
    // A Board or room uses it. One that only an Agent was given is no place's folder.
    placed(projectId) { ensureOpen(); return placed(projectId) },
    ...given?.api,
    close() { if (!closed) { closed = true; db.close() } },
  }
}
