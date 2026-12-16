import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { hasSymlinkAncestor } from './egdesk-private-files.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

const fail = (code, message) => { throw Object.assign(new Error(message), { code }) }
const validRecord = record => {
  if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.id !== 'string' || !record.id || typeof record.head !== 'string' || !record.head) fail('INVALID_DRAFT', 'Draft record requires an ID and head')
}

/**
 * One managed SQLite database per authenticated owner scope. This stores only
 * editable draft heads; the backend's source snapshot/object store remains the
 * sole owner of source snapshots. SQLite UPDATE ... WHERE head is the CAS.
 */
export async function openEGDeskManagedDraftStore({ directory, ownerScope } = {}) {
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
    const candidate = `${databasePath}${suffix}`
    const existing = await fs.lstat(candidate).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error))
    const badLinks = existing && (suffix === '' ? existing.nlink !== 1 : existing.nlink > 1)
    if (existing && (!existing.isFile() || existing.isSymbolicLink() || badLinks)) fail('INVALID_STORE_SCOPE', 'Managed draft database is not a regular file')
  }
  const created = await fs.open(databasePath, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600)
  await created.close()
  await fs.chmod(databasePath, 0o600)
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
      ensureOpen(); validRecord(record)
      const result = insert.run(record.id, record.head, JSON.stringify(record))
      if (result.changes !== 1) fail('DRAFT_EXISTS', 'Draft ID already exists')
      return structuredClone(record)
    },
    async get(id) {
      ensureOpen()
      if (typeof id !== 'string' || !id) return null
      const row = select.get(id)
      if (!row) return null
      let record
      try { record = JSON.parse(row.payload) }
      catch { fail('INVALID_DRAFT', 'Stored draft record is corrupted') }
      validRecord(record)
      return record
    },
    // RT-03 export: read-only listing, capped; a corrupt row is skipped, never repaired here.
    async list({ limit = 1000 } = {}) {
      ensureOpen()
      const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 10_000) : 1000
      const records = []
      for (const row of listAll.all(max)) {
        try { const record = JSON.parse(row.payload); validRecord(record); records.push(record) } catch { /* skipped */ }
      }
      return records
    },
    async compareAndSwap(id, expectedHead, next) {
      ensureOpen(); validRecord(next)
      if (typeof id !== 'string' || !id || next.id !== id || typeof expectedHead !== 'string' || !expectedHead || next.head === expectedHead) fail('INVALID_DRAFT', 'Invalid draft compare-and-swap')
      const result = update.run(next.head, JSON.stringify(next), id, expectedHead)
      if (result.changes !== 1) fail('DRAFT_CONFLICT', 'Managed draft head changed; no write was applied')
      return structuredClone(next)
    },
    close() { if (!closed) { closed = true; db.close() } },
    ownerScopeHash: fileName.slice(0, -'.sqlite'.length),
  }
}
