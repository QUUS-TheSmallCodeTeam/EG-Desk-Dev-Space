import { randomUUID } from 'node:crypto'
import { chmodSync, constants, closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hasSymlinkAncestorSync, isOwnedAndPrivate, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { looksSecret } from './egdesk-secret-text.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

// RT-07 / CHAT-06 local workflow store: one SQLite file for the task graph
// journal, the native task ledger, Agent plans, task sources and written gate
// answers. Before this, four JSON files were each rewritten whole (and
// fsynced) on every event, so saving grew with the history.
//
// - task_events: the graph journal, append-only. Rows are never updated or
//   deleted and must arrive in seq order (triggers), the way an event log is
//   kept in vercel/workflow (Apache-2.0) packages/world/src/events.ts.
// - ledger_meta + ledger_rows: the native ledger as keyed rows written in one
//   transaction, only the rows that changed, like the checkpoint/writes tables
//   of langchain-ai/langgraphjs (MIT) libs/checkpoint-sqlite/src/index.ts.
// - records: small ordered records (plans, sources, gate answers) with a
//   bounded count that the owning module prunes oldest first.
// - store_meta: one marker per legacy JSON file imported once. The JSON file
//   itself is never changed or deleted.
// Both references were read for their pattern only; no code was copied.
// File rules match egdesk-desk-store.mjs: private non-symlink directory,
// private unlinked 0600 database, WAL + FULL, quick_check, user_version.
// A database that fails a check is reported and left as it is, never reset.
const VERSION = 1
export const WORKFLOW_STORE_FILE = 'workflow.sqlite'
export const LEGACY_PARTS = Object.freeze(['task-events', 'native-ledger', 'task-sources', 'task-plans'])
export const RECORD_KINDS = Object.freeze(['plan', 'source', 'gate-answer'])
// g (procedures): saved Browser procedures. The `records` table has a CHECK on its kinds that older databases keep, so this kind lives in its own table,
// created on first use (a database that never saves a procedure is unchanged). The API is the same as for the other kinds.
export const PROCEDURE_RECORD_KIND = 'browser_procedure'
// What a person asked an Agent to say again at a time they named (flag EGDESK_AGENT_REMINDERS, default off): a table of its own like the procedures, made with the
// first reminder that is kept, so a database without one is unchanged and VERSION and REQUIRED stay as they are. pending ends once, as one of the other three.
export const REMINDER_STATUSES = Object.freeze(['pending', 'fired', 'cancelled', 'missed_delivered'])
export const REMINDER_CANCEL_REASONS = Object.freeze(['user_cancelled', 'conversation_forgotten', 'project_withdrawn', 'agent_deleted', 'agent_archived', 'agent_disabled', 'room_missing', 'room_agent_changed'])
export const REMINDER_LIMITS = Object.freeze({ pending: 200, pendingPerAgent: 50, minLeadMs: 10_000, maxLeadMs: 366 * 86_400_000, summaryChars: 300, list: 100 })
const REMINDER_TABLE = `
  CREATE TABLE IF NOT EXISTS agent_reminders (
    reminder_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, project_id TEXT, client_thread_id TEXT NOT NULL, conversation_id TEXT,
    due_at INTEGER NOT NULL, tz_offset_min INTEGER, summary TEXT NOT NULL, source_message_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'fired', 'cancelled', 'missed_delivered')),
    delivery_key TEXT NOT NULL UNIQUE, attempts INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER, cancel_reason TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, fired_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS agent_reminders_due ON agent_reminders (status, due_at, next_try_at);
  CREATE INDEX IF NOT EXISTS agent_reminders_scope ON agent_reminders (agent_id, project_id, client_thread_id);`
// How the runs of a saved Browser procedure went (flag EGDESK_BROWSER_PROCEDURE_AUTO, default off): one row beside each procedure, in a table made with the first row that is kept.
const PROCEDURE_AUTO_TABLE = `
  CREATE TABLE IF NOT EXISTS procedure_auto_meta (procedure_id TEXT PRIMARY KEY, meta_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS procedure_auto_meta_updated ON procedure_auto_meta (updated_at);`
export const LEDGER_COLLECTIONS = Object.freeze(['graphs', 'attempts', 'approvals', 'boardFences'])
const REQUIRED = ['task_events', 'ledger_meta', 'ledger_rows', 'records', 'store_meta',
  'task_events_append_only', 'task_events_kept', 'task_events_in_order']

export function workflowStoreError(code, message, httpStatus = 500) {
  return Object.assign(new Error(message), { code, httpStatus })
}
const fail = (code, message, httpStatus = 500) => { throw workflowStoreError(code, message, httpStatus) }

const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/g
const UNSEEN = /[\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g // characters nobody sees, some of which turn the reading order around
/** The words of a reminder as they are kept: one line. A secret in them is refused, also one split by characters nobody sees; a phone number, a mail address or a link is none. */
export function reminderSummary(value) {
  if (typeof value !== 'string') fail('INVALID_REMINDER', 'A reminder needs its words', 400)
  if ([value, value.replace(CONTROL, '').replace(/\p{Cf}/gu, '')].some(words => looksSecret(words, { contacts: true }))) fail('PRIVATE_WORKFLOW_DATA', 'A reminder cannot keep a password, key or other private value', 400)
  const summary = value.toWellFormed().replace(UNSEEN, '').replace(CONTROL, ' ').replace(/ {2,}/g, ' ').trim()
  if (!summary || summary.length > REMINDER_LIMITS.summaryChars) fail('INVALID_REMINDER', `The words of a reminder are 1 to ${REMINDER_LIMITS.summaryChars} characters`, 400)
  return summary
}
function reminderInput(input) {
  const bad = name => fail('INVALID_REMINDER', `Invalid reminder ${name}`, 400)
  const id = (name, max, { required = false, pattern = null } = {}) => {
    const value = input?.[name] ?? null
    if (value === null) return required ? bad(name) : null
    if (typeof value !== 'string' || !value.trim() || value.length > max || value.replace(CONTROL, '') !== value || (pattern && !pattern.test(value))) bad(name)
    return value
  }
  const row = {
    agentId: id('agentId', 80, { required: true, pattern: /^[a-z0-9][a-z0-9-]*$/ }), // the profile store's own rule: 'direct:' and the like are no Agent
    projectId: id('projectId', 128), clientThreadId: id('clientThreadId', 512, { required: true }), conversationId: id('conversationId', 512), sourceMessageId: id('sourceMessageId', 256),
    dueAt: input.dueAt, tzOffsetMin: input.tzOffsetMin ?? null,
  }
  if (!Number.isSafeInteger(row.dueAt)) bad('dueAt')
  if (row.tzOffsetMin !== null && !(Number.isInteger(row.tzOffsetMin) && Math.abs(row.tzOffsetMin) <= 840)) bad('tzOffsetMin')
  return { ...row, summary: reminderSummary(input.summary) }
}
const reminderView = row => row ? {
  reminderId: row.reminder_id, agentId: row.agent_id, projectId: row.project_id, clientThreadId: row.client_thread_id, conversationId: row.conversation_id,
  dueAt: row.due_at, tzOffsetMin: row.tz_offset_min, summary: row.summary, sourceMessageId: row.source_message_id, status: row.status, deliveryKey: row.delivery_key,
  attempts: row.attempts, nextTryAt: row.next_try_at, cancelReason: row.cancel_reason, createdAt: row.created_at, updatedAt: row.updated_at, firedAt: row.fired_at,
} : null

function initialize(db) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
  if (enableSqliteWalMode(db) !== 'wal') fail('WORKFLOW_STORE_OPEN_FAILED', 'WAL could not be enabled')
  db.exec('PRAGMA synchronous=FULL;')
  if (db.prepare('PRAGMA synchronous').get().synchronous !== 2) fail('WORKFLOW_STORE_OPEN_FAILED', 'FULL durability could not be enabled')
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') fail('WORKFLOW_STORE_CORRUPT', 'Workflow database failed its integrity check; it was not reset')
  const requireCurrent = () => {
    const found = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','trigger')").all().map(row => row.name))
    if (REQUIRED.some(name => !found.has(name))) fail('WORKFLOW_STORE_CORRUPT', 'Workflow schema is incomplete; the database was not reset')
  }
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version === VERSION) {
    requireCurrent()
    return
  }
  if (version !== 0) {
    fail('WORKFLOW_STORE_UNSUPPORTED_VERSION', 'Existing workflow database has an unsupported schema; it was not reset')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = db.prepare('PRAGMA user_version').get().user_version
    if (current === VERSION) {
      db.exec('COMMIT')
      requireCurrent()
      return
    }
    if (current !== 0 || db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get()) {
      fail('WORKFLOW_STORE_UNSUPPORTED_VERSION', 'Existing workflow database has an unsupported schema; it was not reset')
    }
    db.exec(`
      CREATE TABLE task_events (
        seq INTEGER PRIMARY KEY CHECK (seq > 0),
        at TEXT NOT NULL, type TEXT NOT NULL, event_json TEXT NOT NULL
      );
      CREATE TRIGGER task_events_append_only BEFORE UPDATE ON task_events
        BEGIN SELECT RAISE(ABORT, 'task events are append-only'); END;
      CREATE TRIGGER task_events_kept BEFORE DELETE ON task_events
        BEGIN SELECT RAISE(ABORT, 'task events are kept'); END;
      CREATE TRIGGER task_events_in_order BEFORE INSERT ON task_events
        WHEN NEW.seq <> (SELECT COALESCE(MAX(seq), 0) + 1 FROM task_events)
        BEGIN SELECT RAISE(ABORT, 'task events are appended in seq order'); END;
      CREATE TABLE ledger_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL CHECK (revision >= 0), digest TEXT NOT NULL
      );
      CREATE TABLE ledger_rows (
        collection TEXT NOT NULL CHECK (collection IN ('graphs','attempts','approvals','boardFences')),
        pos INTEGER NOT NULL CHECK (pos >= 0), row_json TEXT NOT NULL,
        PRIMARY KEY (collection, pos)
      );
      CREATE TABLE records (
        kind TEXT NOT NULL CHECK (kind IN ('plan','source','gate-answer')),
        record_key TEXT NOT NULL, ord INTEGER NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY (kind, record_key)
      );
      CREATE INDEX records_order ON records (kind, ord);
      CREATE TABLE store_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version=${VERSION};`)
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* Keep the original failure. */ }
    throw error
  }
}

/**
 * Bytes of a legacy JSON file, or null when it does not exist. Read only: the
 * file is never changed, renamed or deleted, so an older helper still finds it.
 */
export function readLegacyFile(directory, fileName) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) return null
  if (directory.includes('\0')) throw new TypeError('Legacy workflow directory must not contain NUL bytes')
  if (typeof fileName !== 'string' || !fileName || fileName.includes('\0') || fileName.includes('/') || fileName.includes('\\') || fileName === '.' || fileName === '..') {
    throw new TypeError('Legacy workflow filename must be a single path segment')
  }
  if (hasSymlinkAncestorSync(directory)) {
    throw new TypeError('Legacy workflow directory must not be a symbolic link')
  }
  const filePath = path.join(directory, fileName)
  let stat
  try { stat = lstatSync(filePath) }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new TypeError('Legacy workflow file must be a regular file')
  }
  let fd
  try {
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    return readFileSync(fd, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    if (error.code === 'ELOOP') throw new TypeError('Legacy workflow file must not be a symbolic link')
    throw error
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
  }
}

/**
 * openWorkflowStore({ directory }) -> store (synchronous, local only)
 *   store.events   count(), rows() -> [{ seq, json }], append(expectedCount, events)
 *   store.ledger   read() -> null | { revision, digest, rows: { graphs: [json], ... } },
 *                  write({ expectedDigest, revision, digest, changes: [{ collection, pos, json|null }] })
 *   store.records  list(kind) -> [{ key, json }] oldest first, insert(kind, key, json),
 *                  replace(kind, key, json) (keeps its place), remove(kind, key), count(kind)
 *   store.reminders create(input, now) -> { reminder, created }, get(id), list({ agentId, projectId, clientThreadId, status }), next(), due(now, limit),
 *                  and the steps out of pending, each only while it is pending: settle(id, status, now), cancel(id, reason, now), cancelBy*; defer/hasten move the next try
 *   store.legacy   marker(part), importOnce(part, fn) -> { imported, marker }
 *   store.transaction(fn), store.close(), store.closed
 * A conflicting writer gets WORKFLOW_STORE_CONFLICT; nothing is written then.
 */
export function openWorkflowStore({ directory } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0')) {
    throw new TypeError('A dedicated absolute workflow-store directory is required')
  }
  const cleanDir = path.resolve(directory)
  if (cleanDir === path.parse(cleanDir).root) {
    throw new TypeError('A dedicated absolute workflow-store directory is required')
  }
  if (hasSymlinkAncestorSync(cleanDir)) {
    throw new TypeError('Workflow-store directory must be a real directory, owned by this user and private (0700)')
  }
  let existing = null
  try { existing = lstatSync(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
    throw new TypeError('Workflow-store directory must be a real directory, owned by this user and private (0700)')
  }
  if (!existing) {
    mkdirSync(cleanDir, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(cleanDir)) {
      throw new TypeError('Workflow-store directory must be a real directory, owned by this user and private (0700)')
    }
  }
  const stat = lstatSync(cleanDir)
  const canonicalDir = stat.isDirectory() && !stat.isSymbolicLink() ? realpathSync.native(cleanDir) : null
  if (!canonicalDir || !isOwnedAndPrivate(canonicalDir, stat, 0o077)) {
    throw new TypeError('Workflow-store directory must be a real directory, owned by this user and private (0700)')
  }
  const filename = path.join(canonicalDir, WORKFLOW_STORE_FILE)
  const privateDatabase = info => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && isOwnedAndPrivate(filename, info, 0o077)
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${filename}${suffix}`, { ephemeral: suffix !== '' })) {
      throw new TypeError('Workflow database must be a private, unlinked regular file')
    }
  }
  closeSync(openSync(filename, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600))
  if (!privateDatabase(lstatSync(filename))) throw new TypeError('Workflow database must be a private, unlinked regular file')
  let db
  try {
    db = new DatabaseSync(filename)
    initialize(db)
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = `${filename}${suffix}`
      try {
        const st = lstatSync(sidecar)
        if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1 && (st.mode & 0o077) !== 0) {
          chmodSync(sidecar, 0o600)
        }
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err
      }
      if (!isPrivateSqliteFile(sidecar, { ephemeral: true })) {
        fail('WORKFLOW_STORE_OPEN_FAILED', 'Workflow database sidecar must be a private, unlinked regular file')
      }
    }
  }
  catch (error) {
    try { db?.close() } catch { /* Keep the original error. */ }
    if (['WORKFLOW_STORE_CORRUPT', 'WORKFLOW_STORE_UNSUPPORTED_VERSION', 'WORKFLOW_STORE_OPEN_FAILED'].includes(error.code)) throw error
    fail('WORKFLOW_STORE_OPEN_FAILED', 'Workflow database could not be opened; it was not reset')
  }

  const q = {
    lastSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM task_events'),
    events: db.prepare('SELECT seq, event_json FROM task_events ORDER BY seq'),
    insertEvent: db.prepare('INSERT INTO task_events (seq, at, type, event_json) VALUES (?, ?, ?, ?)'),
    ledgerMeta: db.prepare('SELECT revision, digest FROM ledger_meta WHERE id = 1'),
    ledgerRows: db.prepare('SELECT collection, pos, row_json FROM ledger_rows ORDER BY collection, pos'),
    putLedgerMeta: db.prepare('INSERT INTO ledger_meta (id, revision, digest) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, digest = excluded.digest'),
    putLedgerRow: db.prepare('INSERT INTO ledger_rows (collection, pos, row_json) VALUES (?, ?, ?) ON CONFLICT(collection, pos) DO UPDATE SET row_json = excluded.row_json'),
    deleteLedgerRow: db.prepare('DELETE FROM ledger_rows WHERE collection = ? AND pos = ?'),
    records: db.prepare('SELECT record_key, record_json FROM records WHERE kind = ? ORDER BY ord'),
    recordCount: db.prepare('SELECT COUNT(*) AS n FROM records WHERE kind = ?'),
    insertRecord: db.prepare('INSERT INTO records (kind, record_key, ord, record_json) VALUES (?, ?, (SELECT COALESCE(MAX(ord), 0) + 1 FROM records WHERE kind = ?), ?)'),
    replaceRecord: db.prepare('UPDATE records SET record_json = ? WHERE kind = ? AND record_key = ?'),
    removeRecord: db.prepare('DELETE FROM records WHERE kind = ? AND record_key = ?'),
    meta: db.prepare('SELECT value FROM store_meta WHERE name = ?'),
    putMeta: db.prepare('INSERT INTO store_meta (name, value) VALUES (?, ?)'),
    table: db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"),
  }
  let closed = false
  let depth = 0
  let procedureQ = null
  let reminderQ = null
  let procedureAutoQ = null
  const ensureOpen = () => { if (closed) fail('WORKFLOW_STORE_CLOSED', 'Workflow store is closed') }
  function transaction(action) {
    ensureOpen()
    if (depth > 0) return action()
    db.exec('BEGIN IMMEDIATE')
    depth += 1
    try {
      const result = action()
      if (result && typeof result.then === 'function') {
        throw new TypeError('Workflow store transaction must be synchronous')
      }
      db.exec('COMMIT')
      return result
    } catch (error) {
      procedureQ = null
      reminderQ = null
      procedureAutoQ = null
      try { db.exec('ROLLBACK') } catch { /* Keep the original failure. */ }
      throw error
    } finally { depth -= 1 }
  }
  const kindOf = kind => { if (!RECORD_KINDS.includes(kind)) throw new TypeError('Unknown workflow record kind'); return kind }
  const text = (value, name) => { if (typeof value !== 'string' || !value) throw new TypeError(`${name} must be nonempty text`); return value }

  const events = {
    count() { ensureOpen(); return q.lastSeq.get().n },
    rows() { ensureOpen(); return q.events.all().map(row => ({ seq: row.seq, json: row.event_json })) },
    /** Appends whole events after exactly expectedCount stored ones, in one transaction. */
    append(expectedCount, list) {
      if (!Number.isSafeInteger(expectedCount) || expectedCount < 0 || !Array.isArray(list)) throw new TypeError('append(expectedCount, events) needs a count and a list')
      return transaction(() => {
        if (q.lastSeq.get().n !== expectedCount) fail('WORKFLOW_STORE_CONFLICT', 'Task journal changed outside this writer', 409)
        for (const event of list) {
          if (!Number.isSafeInteger(event?.seq) || typeof event.at !== 'string' || typeof event.type !== 'string') throw new TypeError('Each task event needs seq, at and type')
          q.insertEvent.run(event.seq, event.at, event.type, JSON.stringify(event))
        }
        return expectedCount + list.length
      })
    },
  }

  const ledger = {
    read() {
      ensureOpen()
      const readAll = () => {
        const meta = q.ledgerMeta.get()
        const rows = Object.fromEntries(LEDGER_COLLECTIONS.map(name => [name, []]))
        for (const row of q.ledgerRows.all()) {
          const list = Object.hasOwn(rows, row.collection) ? rows[row.collection] : null
          if (!list || row.pos !== list.length) fail('WORKFLOW_STORE_CORRUPT', 'Native ledger rows are not contiguous')
          list.push(row.row_json)
        }
        if (!meta) {
          if (LEDGER_COLLECTIONS.some(name => rows[name].length)) fail('WORKFLOW_STORE_CORRUPT', 'Native ledger rows exist without a revision')
          return null
        }
        return { revision: meta.revision, digest: meta.digest, rows }
      }
      if (depth > 0) return readAll()
      db.exec('BEGIN DEFERRED')
      depth += 1
      try { const result = readAll(); db.exec('COMMIT'); return result }
      catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
      finally { depth -= 1 }
    },
    /** Writes only the changed rows and the new revision when the stored digest is still expectedDigest (null = empty). */
    write({ expectedDigest = null, revision, digest, changes = [] } = {}) {
      if (!Number.isSafeInteger(revision) || revision < 0) throw new TypeError('revision must be a non-negative integer')
      text(digest, 'digest')
      if (!Array.isArray(changes)) throw new TypeError('changes must be a list')
      return transaction(() => {
        if ((q.ledgerMeta.get()?.digest ?? null) !== expectedDigest) fail('WORKFLOW_STORE_CONFLICT', 'Native ledger changed outside this writer', 409)
        for (const change of changes) {
          if (!LEDGER_COLLECTIONS.includes(change?.collection) || !Number.isSafeInteger(change.pos) || change.pos < 0) throw new TypeError('Invalid ledger row change')
          if (change.json === null) q.deleteLedgerRow.run(change.collection, change.pos)
          else q.putLedgerRow.run(change.collection, change.pos, text(change.json, 'row json'))
        }
        q.putLedgerMeta.run(revision, digest)
      })
    },
  }

  const procedureTable = () => {
    db.exec('CREATE TABLE IF NOT EXISTS procedure_records (record_key TEXT PRIMARY KEY, ord INTEGER NOT NULL, record_json TEXT NOT NULL)')
    db.exec('CREATE INDEX IF NOT EXISTS procedure_records_order ON procedure_records (ord)')
  }
  const proc = () => {
    if (!procedureQ) {
      procedureTable()
      procedureQ = {
        list: db.prepare('SELECT record_key, record_json FROM procedure_records ORDER BY ord'),
        count: db.prepare('SELECT COUNT(*) AS n FROM procedure_records'),
        insert: db.prepare('INSERT INTO procedure_records (record_key, ord, record_json) VALUES (?, (SELECT COALESCE(MAX(ord), 0) + 1 FROM procedure_records), ?)'),
        replace: db.prepare('UPDATE procedure_records SET record_json = ? WHERE record_key = ?'),
        remove: db.prepare('DELETE FROM procedure_records WHERE record_key = ?'),
      }
    }
    return procedureQ
  }
  const isProc = kind => kind === PROCEDURE_RECORD_KIND
  const records = {
    list(kind) { ensureOpen(); return isProc(kind) ? proc().list.all().map(row => ({ key: row.record_key, json: row.record_json })) : q.records.all(kindOf(kind)).map(row => ({ key: row.record_key, json: row.record_json })) },
    count(kind) { ensureOpen(); return isProc(kind) ? proc().count.get().n : q.recordCount.get(kindOf(kind)).n },
    insert(kind, key, json) { ensureOpen(); if (isProc(kind)) proc().insert.run(text(key, 'key'), text(json, 'json')); else q.insertRecord.run(kindOf(kind), text(key, 'key'), kind, text(json, 'json')) },
    replace(kind, key, json) {
      ensureOpen()
      const changes = isProc(kind) ? proc().replace.run(text(json, 'json'), text(key, 'key')).changes : q.replaceRecord.run(text(json, 'json'), kindOf(kind), text(key, 'key')).changes
      if (changes !== 1) fail('WORKFLOW_STORE_CONFLICT', 'Workflow record is missing', 409)
    },
    remove(kind, key) { ensureOpen(); return (isProc(kind) ? proc().remove.run(text(key, 'key')) : q.removeRecord.run(kindOf(kind), text(key, 'key'))).changes === 1 },
  }

  // Null while no reminder was ever kept: asking and cleaning up make no table.
  const rem = ({ make = false } = {}) => {
    ensureOpen()
    if (!reminderQ) {
      if (!make && !q.table.get('agent_reminders')) return null
      db.exec(REMINDER_TABLE)
      const step = (set, where) => db.prepare(`UPDATE agent_reminders SET ${set} WHERE status='pending' AND ${where} RETURNING *`)
      const cancelled = "status='cancelled', cancel_reason=?1, next_try_at=NULL, updated_at=?2"
      const inConversation = (room, natives) => `(client_thread_id=${room} OR conversation_id IN (SELECT value FROM json_each(${natives})))`
      reminderQ = {
        get: db.prepare('SELECT * FROM agent_reminders WHERE reminder_id=?'),
        same: db.prepare("SELECT * FROM agent_reminders WHERE status='pending' AND client_thread_id=? AND source_message_id=? AND due_at=?"),
        waiting: db.prepare("SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE agent_id=?) AS own FROM agent_reminders WHERE status='pending'"),
        insert: db.prepare(`INSERT INTO agent_reminders (reminder_id, agent_id, project_id, client_thread_id, conversation_id, due_at, tz_offset_min, summary, source_message_id, status, delivery_key, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?) RETURNING *`),
        list: db.prepare(`SELECT * FROM agent_reminders WHERE status=?1 AND (?2 IS NULL OR agent_id=?2) AND (?3 IS NULL OR project_id=?3) AND (?4 IS NULL OR client_thread_id=?4)
          ORDER BY due_at, created_at, rowid LIMIT ${REMINDER_LIMITS.list}`),
        next: db.prepare("SELECT * FROM agent_reminders WHERE status='pending' ORDER BY COALESCE(next_try_at, due_at), due_at, rowid LIMIT 1"),
        due: db.prepare("SELECT * FROM agent_reminders WHERE status='pending' AND due_at<=?1 AND COALESCE(next_try_at, due_at)<=?1 ORDER BY due_at, created_at, rowid LIMIT ?2"),
        settle: step('status=?1, fired_at=?2, next_try_at=NULL, updated_at=?2', 'reminder_id=?3'),
        defer: step('attempts=attempts+1, next_try_at=?1, updated_at=?2', 'reminder_id=?3'),
        hasten: step('next_try_at=?1, updated_at=?2', 'due_at<=?2 AND next_try_at>?1 AND (client_thread_id=?3 OR conversation_id=?4)'),
        dropRetries: step('next_try_at=NULL, updated_at=?1', 'next_try_at IS NOT NULL'),
        cancel: step(cancelled, 'reminder_id=?3'),
        cancelByConversation: step(cancelled, inConversation('?3', '?4')),
        forgetWords: db.prepare(`UPDATE agent_reminders SET summary='', source_message_id=NULL, updated_at=?1 WHERE summary<>'' AND ${inConversation('?2', '?3')}`),
        cancelByAgentProject: step(cancelled, 'agent_id=?3 AND project_id=?4'),
        cancelByAgent: step(cancelled, 'agent_id=?3'),
      }
    }
    return reminderQ
  }
  const cancelReason = reason => { if (!REMINDER_CANCEL_REASONS.includes(reason)) throw new TypeError('Unknown reason to cancel a reminder'); return reason }
  const reminders = {
    /** Keeps one reminder, or gives the one that waits already when the same message is confirmed twice for the same time. A refused one writes nothing. */
    create(input, now) {
      ensureOpen()
      const row = reminderInput(input)
      return transaction(() => {
        const same = row.sourceMessageId === null ? null : rem()?.same.get(row.clientThreadId, row.sourceMessageId, row.dueAt)
        if (same) return { reminder: reminderView(same), created: false }
        if (row.dueAt <= now) fail('REMINDER_DUE_IN_PAST', 'That time has already passed', 400)
        if (row.dueAt < now + REMINDER_LIMITS.minLeadMs) fail('REMINDER_DUE_TOO_SOON', 'A reminder needs at least 10 seconds', 400)
        if (row.dueAt > now + REMINDER_LIMITS.maxLeadMs) fail('REMINDER_DUE_TOO_FAR', 'A reminder can be at most a year ahead', 400)
        const waiting = rem()?.waiting.get(row.agentId)
        if (waiting && (waiting.n >= REMINDER_LIMITS.pending || waiting.own >= REMINDER_LIMITS.pendingPerAgent)) fail('REMINDER_LIMIT_REACHED', 'Too many reminders are waiting', 409)
        const reminderId = `rem-${randomUUID()}`
        return { reminder: reminderView(rem({ make: true }).insert.get(reminderId, row.agentId, row.projectId, row.clientThreadId, row.conversationId, row.dueAt, row.tzOffsetMin, row.summary, row.sourceMessageId, `reminder:${reminderId}`, now, now)), created: true }
      })
    },
    get(id) { return reminderView(rem()?.get.get(text(id, 'reminder id'))) },
    list({ agentId = null, projectId = null, clientThreadId = null, status = 'pending' } = {}) {
      if (!REMINDER_STATUSES.includes(status)) fail('INVALID_REMINDER', 'Unknown reminder status', 400)
      return (rem()?.list.all(status, agentId, projectId, clientThreadId) ?? []).map(reminderView)
    },
    /** The one whose turn comes first, or null when none waits. */
    next() { return reminderView(rem()?.next.get()) },
    due(now, limit = REMINDER_LIMITS.pending) { return (rem()?.due.all(now, limit) ?? []).map(reminderView) },
    settle(id, status, now) {
      if (status !== 'fired' && status !== 'missed_delivered') throw new TypeError('A reminder is settled as fired or missed_delivered')
      return reminderView(rem()?.settle.all(status, now, text(id, 'reminder id'))[0])
    },
    defer(id, { at }, now) { return reminderView(rem()?.defer.all(at, now, text(id, 'reminder id'))[0]) },
    /** The room got free: what waited there because of it is tried at `at` instead of later. */
    hasten({ clientThreadId = null, conversationId = null }, { at }, now) { return rem()?.hasten.all(at, now, clientThreadId, conversationId).length ?? 0 },
    /** Nothing works in any room after a start: every postponed one may be tried at once. */
    dropRetries(now) { return rem()?.dropRetries.all(now).length ?? 0 },
    cancel(id, reason, now) { return reminderView(rem()?.cancel.all(cancelReason(reason), now, text(id, 'reminder id'))[0]) },
    /** The conversation is gone. Its words go too, also from reminders that were already said or cancelled. */
    cancelByConversation({ clientThreadId, conversationIds = [] }, now, reason = 'conversation_forgotten') {
      const r = rem()
      if (!r) return []
      const native = JSON.stringify(conversationIds)
      return transaction(() => {
        const gone = r.cancelByConversation.all(cancelReason(reason), now, clientThreadId, native).map(reminderView)
        r.forgetWords.run(now, clientThreadId, native)
        return gone
      })
    },
    cancelByAgentProject({ agentId, projectId }, now) { return (rem()?.cancelByAgentProject.all('project_withdrawn', now, agentId, projectId) ?? []).map(reminderView) },
    cancelByAgent(agentId, reason, now) { return (rem()?.cancelByAgent.all(cancelReason(reason), now, agentId) ?? []).map(reminderView) },
  }

  // Null while no row was ever kept: asking and cleaning up make no table.
  const auto = ({ make = false } = {}) => {
    ensureOpen()
    if (!procedureAutoQ) {
      if (!make && !q.table.get('procedure_auto_meta')) return null
      db.exec(PROCEDURE_AUTO_TABLE)
      const row = 'procedure_id AS procedureId, meta_json AS json, updated_at AS updatedAt'
      procedureAutoQ = {
        get: db.prepare(`SELECT ${row} FROM procedure_auto_meta WHERE procedure_id=?`),
        list: db.prepare(`SELECT ${row} FROM procedure_auto_meta ORDER BY updated_at DESC, procedure_id`),
        upsert: db.prepare('INSERT INTO procedure_auto_meta (procedure_id, meta_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(procedure_id) DO UPDATE SET meta_json=excluded.meta_json, updated_at=excluded.updated_at'),
        remove: db.prepare('DELETE FROM procedure_auto_meta WHERE procedure_id=?'),
      }
    }
    return procedureAutoQ
  }
  const procedureAuto = {
    get(id) { const row = auto()?.get.get(text(id, 'procedure id')); return row ? { ...row } : null },
    list() { return (auto()?.list.all() ?? []).map(row => ({ ...row })) },
    upsert(id, json, updatedAt) {
      text(id, 'procedure id'); text(json, 'json')
      if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new TypeError('updatedAt must be a time in ms')
      auto({ make: true }).upsert.run(id, json, updatedAt)
    },
    remove(id) { return (auto()?.remove.run(text(id, 'procedure id')).changes ?? 0) === 1 },
  }

  const markerName = part => {
    if (!LEGACY_PARTS.includes(part)) throw new TypeError('Unknown legacy part')
    return `legacy:${part}`
  }
  const legacy = {
    marker(part) {
      ensureOpen()
      const row = q.meta.get(markerName(part))
      if (!row) return null
      try { return JSON.parse(row.value) } catch { fail('WORKFLOW_STORE_CORRUPT', 'Legacy import marker is unreadable') }
    },
    /**
     * Runs fn once per part, in one transaction with its marker. fn returns a
     * small JSON fact ({ source, ... }); if fn throws, nothing is written and
     * the next open tries again.
     */
    importOnce(part, fn) {
      const name = markerName(part)
      return transaction(() => {
        const existing = q.meta.get(name)
        if (existing) {
          let marker
          try { marker = JSON.parse(existing.value) } catch { fail('WORKFLOW_STORE_CORRUPT', 'Legacy import marker is unreadable') }
          return { imported: false, marker }
        }
        const fact = fn()
        const marker = { ...(fact && typeof fact === 'object' && !Array.isArray(fact) ? fact : {}), at: new Date().toISOString() }
        q.putMeta.run(name, JSON.stringify(marker))
        return { imported: true, marker }
      })
    },
  }

  return {
    directory: canonicalDir,
    filename,
    events, ledger, records, reminders, procedureAuto, legacy, transaction,
    get closed() { return closed },
    close() { if (!closed) { closed = true; db.close() } },
  }
}
