import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { hasSymlinkAncestor, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

const fail = (code, message) => { throw Object.assign(new Error(message), { code }) }
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_DRAFT_DEPTH = 64

function checkDraftValue(value, depth, seen) {
  if (depth > MAX_DRAFT_DEPTH) fail('INVALID_DRAFT', 'Draft record nesting is too deep')
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return
  if (typeof value !== 'object' || seen.has(value)) fail('INVALID_DRAFT', 'Draft record must contain finite acyclic JSON data')
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) checkDraftValue(item, depth + 1, seen)
  } else {
    for (const [key, child] of Object.entries(value)) {
      if (UNSAFE_KEYS.has(key)) fail('INVALID_DRAFT', `Draft record contains unsafe key: ${key}`)
      checkDraftValue(child, depth + 1, seen)
    }
  }
  seen.delete(value)
}

const validRecord = record => {
  if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.id !== 'string' || !record.id || record.id.includes('\0') || typeof record.head !== 'string' || !record.head || record.head.includes('\0')) fail('INVALID_DRAFT', 'Draft record requires an ID and head')
  checkDraftValue(record, 0, new Set())
}

function serializeDraft(record) {
  validRecord(record)
  let json
  try {
    json = JSON.stringify(record, (_k, v) => (typeof v === 'string' && !v.isWellFormed() ? v.toWellFormed() : v))
  } catch {
    fail('INVALID_DRAFT', 'Draft record must be serializable JSON')
  }
  if (typeof json !== 'string') fail('INVALID_DRAFT', 'Draft record must be serializable JSON')
  const verified = JSON.parse(json)
  validRecord(verified)
  return { json, record: verified }
}

/**
 * One managed SQLite database per authenticated owner scope. This stores only
 * editable draft heads; the backend's source snapshot/object store remains the
 * sole owner of source snapshots. SQLite UPDATE ... WHERE head is the CAS.
 */
export async function openEGDeskManagedDraftStore(options = {}) {
  const { directory, ownerScope } = options && typeof options === 'object' ? options : {}
  if (typeof directory !== 'string' || !directory || directory.includes('\0') || !path.isAbsolute(directory) || typeof ownerScope !== 'string' || !ownerScope || ownerScope.length > 512 || ownerScope.includes('\0')) fail('INVALID_STORE_SCOPE', 'Absolute managed directory and owner scope are required')
  const cleanDir = path.resolve(directory)
  if (await hasSymlinkAncestor(cleanDir)) fail('INVALID_STORE_SCOPE', 'Managed draft directory must not be a symbolic link')
  let existingDir = null
  try { existingDir = await fs.lstat(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existingDir && (!existingDir.isDirectory() || existingDir.isSymbolicLink())) fail('INVALID_STORE_SCOPE', 'Managed draft directory must not be a symbolic link')
  if (!existingDir) {
    await fs.mkdir(cleanDir, { recursive: true, mode: 0o700 })
    if (await hasSymlinkAncestor(cleanDir)) fail('INVALID_STORE_SCOPE', 'Managed draft directory must not be a symbolic link')
  }
  const directoryStat = await fs.lstat(cleanDir)
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) fail('INVALID_STORE_SCOPE', 'Managed draft directory must not be a symbolic link')
  const canonicalDir = await fs.realpath(cleanDir)
  const fileName = `${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`
  const databasePath = path.join(canonicalDir, fileName)
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${databasePath}${suffix}`, { ephemeral: suffix !== '' })) {
      fail('INVALID_STORE_SCOPE', 'Managed draft database is not a private regular file')
    }
  }
  const created = await fs.open(databasePath, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600)
  await created.close()
  await fs.chmod(databasePath, 0o600)
  if (!isPrivateSqliteFile(databasePath)) fail('INVALID_STORE_SCOPE', 'Managed draft database is not a private regular file')
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(databasePath)
    db.exec('PRAGMA busy_timeout=5000;')
    if (enableSqliteWalMode(db) !== 'wal') fail('DRAFT_STORE_CORRUPT', 'Managed draft database is damaged; nothing was reset')
    db.exec('PRAGMA synchronous=FULL;')
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') fail('DRAFT_STORE_CORRUPT', 'Managed draft database is damaged; nothing was reset')
    db.exec('CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, head TEXT NOT NULL, payload TEXT NOT NULL);')
  } catch (cause) {
    try { db?.close() } catch { /* Keep the original failure. */ }
    if (cause?.code === 'DRAFT_STORE_CORRUPT') throw cause
    fail('DRAFT_STORE_CORRUPT', 'Managed draft database is damaged; nothing was reset')
  }
  const insert = db.prepare('INSERT OR IGNORE INTO drafts (id, head, payload) VALUES (?, ?, ?)')
  const select = db.prepare('SELECT payload FROM drafts WHERE id = ?')
  const update = db.prepare('UPDATE drafts SET head = ?, payload = ? WHERE id = ? AND head = ?')
  const listAll = db.prepare('SELECT payload FROM drafts ORDER BY id LIMIT ?')
  let closed = false
  const ensureOpen = () => { if (closed) fail('STORE_CLOSED', 'Managed draft store is closed') }
  return {
    async create(record) {
      ensureOpen()
      const { json, record: clean } = serializeDraft(record)
      const result = insert.run(clean.id, clean.head, json)
      if (result.changes !== 1) fail('DRAFT_EXISTS', 'Draft ID already exists')
      return structuredClone(clean)
    },
    async get(id) {
      ensureOpen()
      if (typeof id !== 'string' || !id || id.includes('\0')) return null
      const row = select.get(id)
      if (!row) return null
      let record
      try { record = JSON.parse(row.payload) }
      catch { fail('INVALID_DRAFT', 'Stored draft record is corrupted') }
      validRecord(record)
      return record
    },
    // RT-03 export: read-only listing, capped; a corrupt row is skipped, never repaired here.
    async list(listOptions = {}) {
      ensureOpen()
      const { limit = 1000 } = listOptions && typeof listOptions === 'object' ? listOptions : {}
      const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 10_000) : 1000
      const records = []
      for (const row of listAll.all(max)) {
        try { const record = JSON.parse(row.payload); validRecord(record); records.push(record) } catch { /* skipped */ }
      }
      return records
    },
    async compareAndSwap(id, expectedHead, next) {
      ensureOpen()
      const { json, record: clean } = serializeDraft(next)
      if (typeof id !== 'string' || !id || clean.id !== id || typeof expectedHead !== 'string' || !expectedHead || clean.head === expectedHead) fail('INVALID_DRAFT', 'Invalid draft compare-and-swap')
      const result = update.run(clean.head, json, id, expectedHead)
      if (result.changes !== 1) fail('DRAFT_CONFLICT', 'Managed draft head changed; no write was applied')
      return structuredClone(clean)
    },
    close() { if (!closed) { closed = true; db.close() } },
    ownerScopeHash: fileName.slice(0, -'.sqlite'.length),
  }
}
