import { createHash, randomBytes } from 'node:crypto'
import { constants, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hasSymlinkAncestorSync, isOwnedAndPrivate, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { assertPatchedSqliteRuntime, enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

export const MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION = 1
export const MEMORY_FRAGMENT_KINDS = Object.freeze([
  'claim',
  'decision',
  'observation',
  'lesson',
  'fact',
  'plan',
  'note',
])
export const MEMORY_FRAGMENT_EDGE_RELATIONS = Object.freeze(['supersedes'])

const APPLICATION_ID = 0x45474d46 // EGMF
const KIND_SET = new Set(MEMORY_FRAGMENT_KINDS)
const REQUIRED_TABLES = Object.freeze([
  'memory_fragment_meta',
  'memory_fragments',
  'memory_fragment_receipts',
  'memory_fragment_edges',
])

const CTRL_RE = /[\x00-\x1f\x7f\u2028\u2029]/
const SCOPE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,159}$/
const FRAGMENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,159}$/
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

const MAX_IDEMPOTENCY_KEY = 200
const MAX_TITLE_CHARS = 200
const MAX_CONTENT_CHARS = 20000
const MAX_SOURCE_REF_CHARS = 512
const MAX_CONSENT_SCOPE_CHARS = 200
const MAX_REASON_CHARS = 500
const MAX_METADATA_BYTES = 16 * 1024
const MAX_JSON_DEPTH = 32

function ledgerError(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code })
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function sha12(text) {
  return sha256(text).slice(0, 12)
}

function toIsoTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return new Date().toISOString()
  return date.toISOString()
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_RE.test(value) || Number.isNaN(Date.parse(value))) return false
  // Date.parse moves a day that does not exist (02-30) into the next month.
  const day = value.slice(0, 10)
  return new Date(day).toISOString().startsWith(day)
}

function canonicalJson(value, errorCode = 'MEMORY_FRAGMENT_INVALID_INPUT', label = 'value') {
  const ancestors = new Set()
  function normalize(item, depth) {
    if (depth > MAX_JSON_DEPTH) {
      throw ledgerError(errorCode, `${label} nesting exceeds ${MAX_JSON_DEPTH} levels`)
    }
    if (item === null || typeof item === 'boolean') return item
    if (typeof item === 'string') {
      if (!item.isWellFormed()) {
        throw ledgerError(errorCode, `${label} must contain only well-formed Unicode strings`)
      }
      return item
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Object.is(item, -0)) {
        throw ledgerError(errorCode, `${label} must contain only finite lossless JSON numbers`)
      }
      return item
    }
    if ((!Array.isArray(item) && !isPlainObject(item)) || ancestors.has(item)) {
      throw ledgerError(errorCode, `${label} must contain only lossless acyclic JSON values`)
    }
    if (Reflect.ownKeys(item).some(k => typeof k === 'symbol')) {
      throw ledgerError(errorCode, `${label} cannot contain symbol properties`)
    }
    ancestors.add(item)
    try {
      if (Array.isArray(item)) {
        if (Object.keys(item).length !== item.length) {
          throw ledgerError(errorCode, `${label} cannot contain sparse arrays`)
        }
        return item.map(child => normalize(child, depth + 1))
      }
      const sorted = Object.create(null)
      const keys = Object.keys(item).sort()
      for (const key of keys) {
        if (!key.isWellFormed()) {
          throw ledgerError(errorCode, `${label} keys must be well-formed Unicode strings`)
        }
        const desc = Object.getOwnPropertyDescriptor(item, key)
        if (!desc || !desc.enumerable || !('value' in desc)) {
          throw ledgerError(errorCode, `${label} properties must be enumerable data properties`)
        }
        if (desc.value === undefined) {
          throw ledgerError(errorCode, `${label} cannot contain undefined values`)
        }
        sorted[key] = normalize(desc.value, depth + 1)
      }
      return sorted
    } finally {
      ancestors.delete(item)
    }
  }
  return JSON.stringify(normalize(value, 0))
}

function validateScopeId(scopeId) {
  if (typeof scopeId !== 'string' || !SCOPE_ID_RE.test(scopeId)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'A valid scopeId is required')
  }
  return scopeId
}

function validateFragmentId(fragmentId, label = 'fragmentId') {
  if (typeof fragmentId !== 'string' || !FRAGMENT_ID_RE.test(fragmentId)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', `${label} must be a valid identifier`)
  }
  return fragmentId
}

function validateIdempotencyKey(key) {
  if (typeof key !== 'string') {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'idempotencyKey must be a non-empty string')
  }
  const trimmed = key.trim()
  if (!trimmed || trimmed.length > MAX_IDEMPOTENCY_KEY || CTRL_RE.test(trimmed) || !trimmed.isWellFormed()) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'idempotencyKey is invalid')
  }
  return trimmed
}

function validateNonEmptyBoundedString(value, maxLen, errorCode, label) {
  if (typeof value !== 'string') {
    throw ledgerError(errorCode, `${label} must be a non-empty string`)
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen || CTRL_RE.test(trimmed) || !trimmed.isWellFormed()) {
    throw ledgerError(errorCode, `${label} is invalid`)
  }
  return trimmed
}

const ALLOWED_SOURCE_REF_KEYS = new Set([
  'id',
  'kind',
  'revision',
  'hash',
  'range',
  'capturedAt',
  'uri',
  'speaker',
  'conversationId',
  'sequence',
])
const ALLOWED_CONSENT_KEYS = new Set([
  'granted',
  'grantedAt',
  'scope',
  'scopeId',
  'grantedBy',
  'generation',
  'purpose',
  'revoked',
  'revokedAt',
])

function validateSourceRef(raw) {
  if (typeof raw === 'string') {
    const trimmed = validateNonEmptyBoundedString(raw, MAX_SOURCE_REF_CHARS, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef')
    return {
      value: trimmed,
      json: JSON.stringify(trimmed),
      canonical: canonicalJson({ type: 'string', value: trimmed }, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef'),
    }
  }
  if (!isPlainObject(raw)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_SOURCE', 'A valid sourceRef string or object is required')
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_SOURCE_REF_KEYS.has(key)) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_SOURCE', `Unsupported sourceRef field: ${key}`)
    }
  }
  const id = validateNonEmptyBoundedString(raw.id, MAX_SOURCE_REF_CHARS, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.id')
  const normalized = { id }
  if (raw.kind !== undefined && raw.kind !== null) {
    normalized.kind = validateNonEmptyBoundedString(raw.kind, 80, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.kind')
  }
  if (raw.revision !== undefined && raw.revision !== null) {
    if (typeof raw.revision === 'number') {
      if (!Number.isSafeInteger(raw.revision) || raw.revision < 0) {
        throw ledgerError('MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.revision must be a non-negative integer or string')
      }
      normalized.revision = raw.revision
    } else {
      normalized.revision = validateNonEmptyBoundedString(raw.revision, 128, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.revision')
    }
  }
  if (raw.hash !== undefined && raw.hash !== null) {
    normalized.hash = validateNonEmptyBoundedString(raw.hash, 128, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.hash')
  }
  if (raw.range !== undefined && raw.range !== null) {
    if (typeof raw.range === 'string') {
      normalized.range = validateNonEmptyBoundedString(raw.range, 128, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.range')
    } else if (isPlainObject(raw.range) && Object.keys(raw.range).length > 0) {
      normalized.range = JSON.parse(canonicalJson(raw.range, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.range'))
    } else {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.range must be a non-empty string or object')
    }
  }
  if (raw.capturedAt !== undefined && raw.capturedAt !== null) {
    if (!isValidIsoTimestamp(raw.capturedAt)) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.capturedAt must be a valid ISO-8601 timestamp')
    }
    normalized.capturedAt = raw.capturedAt
  }
  if (raw.uri !== undefined && raw.uri !== null) {
    normalized.uri = validateNonEmptyBoundedString(raw.uri, MAX_SOURCE_REF_CHARS, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.uri')
  }
  if (raw.speaker !== undefined && raw.speaker !== null) {
    normalized.speaker = validateNonEmptyBoundedString(raw.speaker, 120, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.speaker')
  }
  if (raw.conversationId !== undefined && raw.conversationId !== null) {
    normalized.conversationId = validateNonEmptyBoundedString(raw.conversationId, 160, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.conversationId')
  }
  if (raw.sequence !== undefined && raw.sequence !== null) {
    if (!Number.isSafeInteger(raw.sequence) || raw.sequence < 0) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef.sequence must be a non-negative safe integer')
    }
    normalized.sequence = raw.sequence
  }
  const canonical = canonicalJson(normalized, 'MEMORY_FRAGMENT_INVALID_SOURCE', 'sourceRef')
  return {
    value: normalized,
    json: canonical,
    canonical,
  }
}

function validateConsent(raw, expectedScopeId) {
  if (!isPlainObject(raw)) {
    throw ledgerError('MEMORY_FRAGMENT_CONSENT_REQUIRED', 'Explicit consent object is required')
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CONSENT_KEYS.has(key)) {
      throw ledgerError('MEMORY_FRAGMENT_CONSENT_REQUIRED', `Unsupported consent field: ${key}`)
    }
  }
  if (raw.granted !== true) {
    throw ledgerError('MEMORY_FRAGMENT_CONSENT_REQUIRED', 'Explicit consent.granted === true is required')
  }
  if (![undefined, null, false].includes(raw.revoked) || (raw.revokedAt !== undefined && raw.revokedAt !== null)) {
    throw ledgerError('MEMORY_FRAGMENT_CONSENT_REQUIRED', 'Revoked consent cannot authorize a write')
  }
  if (!isValidIsoTimestamp(raw.grantedAt)) {
    throw ledgerError('MEMORY_FRAGMENT_CONSENT_REQUIRED', 'Explicit consent.grantedAt ISO-8601 timestamp is required')
  }
  const scope = validateNonEmptyBoundedString(raw.scope, MAX_CONSENT_SCOPE_CHARS, 'MEMORY_FRAGMENT_CONSENT_REQUIRED', 'consent.scope')
  const normalized = {
    granted: true,
    grantedAt: raw.grantedAt,
    scope,
  }
  if (raw.scopeId !== undefined && raw.scopeId !== null) {
    const consentScopeId = validateScopeId(raw.scopeId)
    if (consentScopeId !== expectedScopeId) {
      throw ledgerError('MEMORY_FRAGMENT_CONSENT_SCOPE_MISMATCH', 'consent.scopeId does not match target scopeId')
    }
    normalized.scopeId = consentScopeId
  }
  if (raw.grantedBy !== undefined && raw.grantedBy !== null) {
    normalized.grantedBy = validateNonEmptyBoundedString(raw.grantedBy, 120, 'MEMORY_FRAGMENT_CONSENT_REQUIRED', 'consent.grantedBy')
  }
  if (raw.generation !== undefined && raw.generation !== null) {
    if (typeof raw.generation === 'number') {
      if (!Number.isSafeInteger(raw.generation) || raw.generation < 1) {
        throw ledgerError('MEMORY_FRAGMENT_CONSENT_REQUIRED', 'consent.generation must be a positive safe integer or string')
      }
      normalized.generation = raw.generation
    } else {
      normalized.generation = validateNonEmptyBoundedString(raw.generation, 80, 'MEMORY_FRAGMENT_CONSENT_REQUIRED', 'consent.generation')
    }
  }
  if (raw.purpose !== undefined && raw.purpose !== null) {
    normalized.purpose = validateNonEmptyBoundedString(raw.purpose, 200, 'MEMORY_FRAGMENT_CONSENT_REQUIRED', 'consent.purpose')
  }
  const json = canonicalJson(normalized, 'MEMORY_FRAGMENT_CONSENT_REQUIRED', 'consent')
  return { value: normalized, json }
}

function validateMetadata(raw) {
  if (raw === undefined || raw === null) return { value: {}, json: '{}' }
  if (!isPlainObject(raw)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'metadata must be a plain object')
  }
  const json = canonicalJson(raw, 'MEMORY_FRAGMENT_INVALID_INPUT', 'metadata')
  if (Buffer.byteLength(json, 'utf8') > MAX_METADATA_BYTES) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'metadata exceeds size limit')
  }
  return { value: JSON.parse(json), json }
}

function validateCommonWriteFields(raw) {
  if (!isPlainObject(raw)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'Write input must be an object')
  }
  const scopeId = validateScopeId(raw.scopeId)
  const idempotencyKey = validateIdempotencyKey(raw.idempotencyKey)
  const sourceRef = validateSourceRef(raw.sourceRef)
  const consent = validateConsent(raw.consent, scopeId)

  const kind = raw.kind === undefined ? 'claim' : raw.kind
  if (typeof kind !== 'string' || !KIND_SET.has(kind)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'Unsupported memory fragment kind')
  }

  let title = null
  if (raw.title !== undefined && raw.title !== null) {
    title = validateNonEmptyBoundedString(raw.title, MAX_TITLE_CHARS, 'MEMORY_FRAGMENT_INVALID_INPUT', 'title')
  }

  if (typeof raw.content !== 'string') {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'content must be a non-empty string')
  }
  const content = raw.content.trim()
  if (!content || content.length > MAX_CONTENT_CHARS || content.includes('\0') || !content.isWellFormed()) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'content must be a non-empty well-formed bounded string without null bytes')
  }

  const metadata = validateMetadata(raw.metadata)

  return {
    scopeId,
    idempotencyKey,
    kind,
    title,
    content,
    sourceRef,
    consent,
    metadata,
  }
}

function initializeLedgerDb(db) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
  if (enableSqliteWalMode(db) !== 'wal') {
    throw ledgerError('MEMORY_FRAGMENT_OPEN_FAILED', 'WAL journal mode could not be enabled')
  }
  db.exec('PRAGMA synchronous=FULL;')
  if (db.prepare('PRAGMA synchronous').get().synchronous !== 2) {
    throw ledgerError('MEMORY_FRAGMENT_OPEN_FAILED', 'FULL durability could not be enabled')
  }
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
    throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Memory fragment ledger failed integrity check; it was not reset')
  }

  const requireCurrent = () => {
    const appId = db.prepare('PRAGMA application_id').get().application_id
    if (appId !== APPLICATION_ID) {
      throw ledgerError('MEMORY_FRAGMENT_UNSUPPORTED_VERSION', 'Database application_id does not match memory fragment ledger; it was not reset')
    }
    const found = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name))
    if (REQUIRED_TABLES.some(name => !found.has(name))) {
      throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Memory fragment ledger schema is incomplete; it was not reset')
    }
  }
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version === MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION) {
    requireCurrent()
    return
  }

  if (version !== 0) {
    throw ledgerError('MEMORY_FRAGMENT_UNSUPPORTED_VERSION', 'Existing database has an unsupported schema; it was not reset')
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    const currentVersion = db.prepare('PRAGMA user_version').get().user_version
    if (currentVersion === MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION) {
      db.exec('COMMIT')
      requireCurrent()
      return
    }
    if (currentVersion !== 0 || db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get()) {
      throw ledgerError('MEMORY_FRAGMENT_UNSUPPORTED_VERSION', 'Existing database has an unsupported schema; it was not reset')
    }
    db.exec(`
      CREATE TABLE memory_fragment_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE memory_fragments (
        scope_id TEXT NOT NULL,
        fragment_id TEXT NOT NULL,
        receipt_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('claim','decision','observation','lesson','fact','plan','note')),
        title TEXT,
        content TEXT NOT NULL,
        source_ref_json TEXT NOT NULL,
        source_ref_canonical TEXT NOT NULL,
        consent_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, fragment_id),
        UNIQUE (scope_id, receipt_id),
        UNIQUE (scope_id, idempotency_key)
      );
      CREATE TABLE memory_fragment_receipts (
        scope_id TEXT NOT NULL,
        receipt_id TEXT NOT NULL,
        fragment_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        operation TEXT NOT NULL CHECK (operation IN ('write', 'correct')),
        request_hash TEXT NOT NULL,
        target_fragment_id TEXT,
        recorded_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, idempotency_key),
        UNIQUE (scope_id, receipt_id),
        FOREIGN KEY (scope_id, fragment_id) REFERENCES memory_fragments (scope_id, fragment_id)
      );
      CREATE TABLE memory_fragment_edges (
        scope_id TEXT NOT NULL,
        edge_id TEXT NOT NULL,
        from_fragment_id TEXT NOT NULL,
        to_fragment_id TEXT NOT NULL,
        relation TEXT NOT NULL CHECK (relation = 'supersedes'),
        reason TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, edge_id),
        CHECK (from_fragment_id != to_fragment_id),
        UNIQUE (scope_id, relation, from_fragment_id),
        UNIQUE (scope_id, relation, to_fragment_id),
        FOREIGN KEY (scope_id, from_fragment_id) REFERENCES memory_fragments (scope_id, fragment_id),
        FOREIGN KEY (scope_id, to_fragment_id) REFERENCES memory_fragments (scope_id, fragment_id)
      );
      CREATE INDEX memory_fragments_scope_created ON memory_fragments (scope_id, created_at, fragment_id);
      CREATE INDEX memory_fragment_receipts_scope_fragment ON memory_fragment_receipts (scope_id, fragment_id);
      CREATE INDEX memory_fragment_edges_scope_from ON memory_fragment_edges (scope_id, from_fragment_id);
      CREATE INDEX memory_fragment_edges_scope_to ON memory_fragment_edges (scope_id, to_fragment_id);

      CREATE TRIGGER memory_fragments_no_update BEFORE UPDATE ON memory_fragments
      BEGIN SELECT RAISE(ABORT, 'memory_fragments rows are immutable'); END;
      CREATE TRIGGER memory_fragments_no_delete BEFORE DELETE ON memory_fragments
      BEGIN SELECT RAISE(ABORT, 'memory_fragments rows cannot be deleted'); END;

      CREATE TRIGGER memory_fragment_receipts_no_update BEFORE UPDATE ON memory_fragment_receipts
      BEGIN SELECT RAISE(ABORT, 'memory_fragment_receipts rows are immutable'); END;
      CREATE TRIGGER memory_fragment_receipts_no_delete BEFORE DELETE ON memory_fragment_receipts
      BEGIN SELECT RAISE(ABORT, 'memory_fragment_receipts rows cannot be deleted'); END;

      CREATE TRIGGER memory_fragment_edges_no_update BEFORE UPDATE ON memory_fragment_edges
      BEGIN SELECT RAISE(ABORT, 'memory_fragment_edges rows are immutable'); END;
      CREATE TRIGGER memory_fragment_edges_no_delete BEFORE DELETE ON memory_fragment_edges
      BEGIN SELECT RAISE(ABORT, 'memory_fragment_edges rows cannot be deleted'); END;

      INSERT INTO memory_fragment_meta (key, value) VALUES ('contract', 'memory-fragment-ledger-slice-1');
      INSERT INTO memory_fragment_meta (key, value) VALUES ('schema_version', '${MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION}');
      PRAGMA application_id=${APPLICATION_ID};
      PRAGMA user_version=${MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION};`)
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* preserve original error */ }
    throw error
  }
}

function hydrateFragmentRow(row) {
  if (!row) return null
  let sourceRef
  let consent
  let metadata
  try {
    sourceRef = JSON.parse(row.source_ref_json)
    consent = JSON.parse(row.consent_json)
    metadata = JSON.parse(row.metadata_json)
  } catch (error) {
    throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Stored memory fragment payload is corrupted; database was not reset', error)
  }
  return {
    scopeId: row.scope_id,
    fragmentId: row.fragment_id,
    receiptId: row.receipt_id,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    title: row.title ?? null,
    content: row.content,
    sourceRef,
    consent,
    metadata,
    supersedesFragmentId: row.supersedes_fragment_id ?? null,
    supersededByFragmentId: row.superseded_by_fragment_id ?? null,
    isActive: (row.superseded_by_fragment_id ?? null) === null,
    createdAt: row.created_at,
  }
}

function hydrateReceiptRow(row) {
  if (!row) return null
  return {
    scopeId: row.scope_id,
    receiptId: row.receipt_id,
    fragmentId: row.fragment_id,
    idempotencyKey: row.idempotency_key,
    operation: row.operation,
    status: 'recorded',
    requestHash: row.request_hash,
    targetFragmentId: row.target_fragment_id ?? null,
    recordedAt: row.recorded_at,
  }
}

function hydrateEdgeRow(row) {
  if (!row) return null
  return {
    edgeId: row.edge_id,
    scopeId: row.scope_id,
    relation: row.relation,
    fromFragmentId: row.from_fragment_id,
    toFragmentId: row.to_fragment_id,
    reason: row.reason ?? null,
    createdAt: row.created_at,
  }
}

/**
 * Isolated first slice for the general memory fragment ledger (not wired into
 * production DB, runtime, UI, flags, or user-facing strings).
 *
 * Enforces:
 * 1. Valid sourceRef + explicit consent (granted === true, grantedAt, scope)
 * 2. Idempotent receipts keyed by (scopeId, idempotencyKey) with conflict rejection
 * 3. Append-only supersedes correction graph separating active fragments vs full chain
 * 4. Persistent private SQLite storage with strict scopeId isolation
 */
export function openMemoryFragmentLedger(options = {}) {
  const { dbPath, now = Date.now } = options && typeof options === 'object' ? options : {}
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0') || /[\\/]$/.test(dbPath)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'An explicit absolute SQLite dbPath is required')
  }
  const cleanDbPath = path.resolve(dbPath)
  const baseName = path.basename(cleanDbPath)
  const parentDir = path.dirname(cleanDbPath)
  if (!baseName || baseName === '.' || baseName === '..' || parentDir === path.parse(cleanDbPath).root) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'A dedicated private SQLite file path is required')
  }

  assertPatchedSqliteRuntime()

  if (hasSymlinkAncestorSync(parentDir)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger directory must be a real, private (0700) directory owned by this user')
  }
  let existingParent = null
  try { existingParent = lstatSync(parentDir) } catch (error) { if (error?.code !== 'ENOENT') throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger directory must be a real, private (0700) directory owned by this user', error) }
  if (existingParent && (!existingParent.isDirectory() || existingParent.isSymbolicLink())) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger directory must be a real, private (0700) directory owned by this user')
  }
  if (!existingParent) {
    mkdirSync(parentDir, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(parentDir)) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger directory must be a real, private (0700) directory owned by this user')
    }
  }
  const dirStat = lstatSync(parentDir)
  const canonicalDir = dirStat.isDirectory() && !dirStat.isSymbolicLink() ? realpathSync.native(parentDir) : null
  if (!canonicalDir || !isOwnedAndPrivate(canonicalDir, dirStat, 0o077)) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger directory must be a real, private (0700) directory owned by this user')
  }
  const filename = path.join(canonicalDir, baseName)
  const isPrivateFile = info => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && isOwnedAndPrivate(filename, info, 0o077)
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${filename}${suffix}`, { ephemeral: suffix !== '' })) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger database must be a private, unlinked regular file')
    }
  }
  closeSync(openSync(filename, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600))
  if (!isPrivateFile(lstatSync(filename))) {
    throw ledgerError('MEMORY_FRAGMENT_INVALID_PATH', 'Ledger database must be a private, unlinked regular file')
  }

  let db
  try {
    db = new DatabaseSync(filename)
    initializeLedgerDb(db)
  } catch (error) {
    try { db?.close() } catch { /* preserve original error */ }
    if (typeof error?.code === 'string' && error.code.startsWith('MEMORY_FRAGMENT_')) throw error
    throw ledgerError('MEMORY_FRAGMENT_OPEN_FAILED', 'Memory fragment ledger could not be opened; it was not reset', error)
  }

  const fragmentSelect = `
    SELECT f.*,
      e_out.to_fragment_id AS supersedes_fragment_id,
      e_in.from_fragment_id AS superseded_by_fragment_id
    FROM memory_fragments f
    LEFT JOIN memory_fragment_edges e_out
      ON e_out.scope_id = f.scope_id AND e_out.relation = 'supersedes' AND e_out.from_fragment_id = f.fragment_id
    LEFT JOIN memory_fragment_edges e_in
      ON e_in.scope_id = f.scope_id AND e_in.relation = 'supersedes' AND e_in.to_fragment_id = f.fragment_id`

  // A table that lacks a column shows only here: say so as for any other damage, and let go of the file.
  const prepare = sql => {
    try { return db.prepare(sql) } catch (error) {
      try { db.close() } catch { /* preserve original error */ }
      throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Memory fragment ledger schema is incomplete; it was not reset', error)
    }
  }
  const q = {
    getFragment: prepare(`${fragmentSelect} WHERE f.scope_id = ? AND f.fragment_id = ?`),
    listActive: prepare(`${fragmentSelect} WHERE f.scope_id = ? AND e_in.edge_id IS NULL ORDER BY f.created_at ASC, f.rowid ASC`),
    listActiveByKind: prepare(`${fragmentSelect} WHERE f.scope_id = ? AND f.kind = ? AND e_in.edge_id IS NULL ORDER BY f.created_at ASC, f.rowid ASC`),
    listAll: prepare(`${fragmentSelect} WHERE f.scope_id = ? ORDER BY f.created_at ASC, f.rowid ASC`),
    countAll: prepare('SELECT COUNT(*) AS n FROM memory_fragments WHERE scope_id = ?'),
    countActive: prepare(`SELECT COUNT(*) AS n FROM memory_fragments f
      LEFT JOIN memory_fragment_edges e_in
        ON e_in.scope_id = f.scope_id AND e_in.relation = 'supersedes' AND e_in.to_fragment_id = f.fragment_id
      WHERE f.scope_id = ? AND e_in.edge_id IS NULL`),
    countReceipts: prepare('SELECT COUNT(*) AS n FROM memory_fragment_receipts WHERE scope_id = ?'),
    countEdges: prepare('SELECT COUNT(*) AS n FROM memory_fragment_edges WHERE scope_id = ?'),
    receiptByKey: prepare('SELECT * FROM memory_fragment_receipts WHERE scope_id = ? AND idempotency_key = ?'),
    receiptById: prepare('SELECT * FROM memory_fragment_receipts WHERE scope_id = ? AND receipt_id = ?'),
    edgeFrom: prepare("SELECT * FROM memory_fragment_edges WHERE scope_id = ? AND relation = 'supersedes' AND from_fragment_id = ?"),
    edgeTo: prepare("SELECT * FROM memory_fragment_edges WHERE scope_id = ? AND relation = 'supersedes' AND to_fragment_id = ?"),
    insertFragment: prepare(`INSERT INTO memory_fragments
      (scope_id, fragment_id, receipt_id, idempotency_key, kind, title, content, source_ref_json, source_ref_canonical, consent_json, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insertReceipt: prepare(`INSERT INTO memory_fragment_receipts
      (scope_id, receipt_id, fragment_id, idempotency_key, operation, request_hash, target_fragment_id, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    insertEdge: prepare(`INSERT INTO memory_fragment_edges
      (scope_id, edge_id, from_fragment_id, to_fragment_id, relation, reason, created_at)
      VALUES (?, ?, ?, ?, 'supersedes', ?, ?)`),
  }

  let closed = false
  let txDepth = 0
  const ensureOpen = () => {
    if (closed) throw ledgerError('MEMORY_FRAGMENT_LEDGER_CLOSED', 'Memory fragment ledger is closed')
  }
  const nowIso = () => {
    try {
      return toIsoTimestamp(typeof now === 'function' ? now() : Date.now())
    } catch {
      return new Date().toISOString()
    }
  }

  function transaction(action) {
    ensureOpen()
    if (txDepth > 0) return action()
    db.exec('BEGIN IMMEDIATE')
    txDepth += 1
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* preserve original error */ }
      throw error
    } finally {
      txDepth -= 1
    }
  }

  function buildWriteResult(receiptRow, fragmentRow, edgeRow, replayed) {
    const receipt = hydrateReceiptRow(receiptRow)
    const fragment = hydrateFragmentRow(fragmentRow)
    const edge = hydrateEdgeRow(edgeRow)
    return {
      receiptId: receipt.receiptId,
      fragmentId: receipt.fragmentId,
      scopeId: receipt.scopeId,
      idempotencyKey: receipt.idempotencyKey,
      operation: receipt.operation,
      status: receipt.status,
      requestHash: receipt.requestHash,
      recordedAt: receipt.recordedAt,
      replayed,
      receipt,
      fragment,
      ...(edge ? { edge } : {}),
    }
  }

  function writeFragment(raw) {
    ensureOpen()
    const clean = validateCommonWriteFields(raw)
    const requestHash = sha256(canonicalJson({
      operation: 'write',
      scopeId: clean.scopeId,
      kind: clean.kind,
      title: clean.title,
      content: clean.content,
      sourceRef: clean.sourceRef.value,
      consent: clean.consent.value,
      metadata: clean.metadata.value,
    }))

    return transaction(() => {
      const existingReceipt = q.receiptByKey.get(clean.scopeId, clean.idempotencyKey)
      if (existingReceipt) {
        if (existingReceipt.request_hash !== requestHash) {
          throw ledgerError(
            'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used with a different payload in this scope',
          )
        }
        const existingFragment = q.getFragment.get(clean.scopeId, existingReceipt.fragment_id)
        if (!existingFragment) throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'The recorded fragment is missing; database was not reset')
        return buildWriteResult(existingReceipt, existingFragment, null, true)
      }

      const ts = nowIso()
      const fragmentId = `frag_${sha12(`${clean.scopeId}\0${clean.idempotencyKey}`)}_${randomBytes(6).toString('hex')}`
      const receiptId = `rcpt_${sha12(`${clean.scopeId}\0${clean.idempotencyKey}\0${requestHash}`)}_${randomBytes(6).toString('hex')}`

      q.insertFragment.run(
        clean.scopeId,
        fragmentId,
        receiptId,
        clean.idempotencyKey,
        clean.kind,
        clean.title,
        clean.content,
        clean.sourceRef.json,
        clean.sourceRef.canonical,
        clean.consent.json,
        clean.metadata.json,
        ts,
      )
      q.insertReceipt.run(
        clean.scopeId,
        receiptId,
        fragmentId,
        clean.idempotencyKey,
        'write',
        requestHash,
        null,
        ts,
      )

      const insertedReceipt = q.receiptByKey.get(clean.scopeId, clean.idempotencyKey)
      const insertedFragment = q.getFragment.get(clean.scopeId, fragmentId)
      return buildWriteResult(insertedReceipt, insertedFragment, null, false)
    })
  }

  function correctFragment(raw) {
    ensureOpen()
    const clean = validateCommonWriteFields(raw)
    if (
      raw.targetFragmentId !== undefined
      && raw.supersedesFragmentId !== undefined
      && raw.targetFragmentId !== raw.supersedesFragmentId
    ) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'targetFragmentId and supersedesFragmentId must match when both are provided')
    }
    const targetFragmentId = validateFragmentId(
      raw.targetFragmentId !== undefined ? raw.targetFragmentId : raw.supersedesFragmentId,
      'targetFragmentId',
    )
    let reason = null
    if (raw.reason !== undefined && raw.reason !== null) {
      reason = validateNonEmptyBoundedString(raw.reason, MAX_REASON_CHARS, 'MEMORY_FRAGMENT_INVALID_INPUT', 'reason')
    }

    const requestHash = sha256(canonicalJson({
      operation: 'correct',
      scopeId: clean.scopeId,
      targetFragmentId,
      kind: clean.kind,
      title: clean.title,
      content: clean.content,
      sourceRef: clean.sourceRef.value,
      consent: clean.consent.value,
      metadata: clean.metadata.value,
      reason,
    }))

    return transaction(() => {
      const existingReceipt = q.receiptByKey.get(clean.scopeId, clean.idempotencyKey)
      if (existingReceipt) {
        if (existingReceipt.request_hash !== requestHash) {
          throw ledgerError(
            'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used with a different payload in this scope',
          )
        }
        const existingFragment = q.getFragment.get(clean.scopeId, existingReceipt.fragment_id)
        const existingEdge = q.edgeFrom.get(clean.scopeId, existingReceipt.fragment_id)
        if (!existingFragment || existingEdge?.to_fragment_id !== targetFragmentId) {
          throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'The recorded fragment or its correction link is missing; database was not reset')
        }
        return buildWriteResult(existingReceipt, existingFragment, existingEdge, true)
      }

      const targetRow = q.getFragment.get(clean.scopeId, targetFragmentId)
      if (!targetRow) {
        throw ledgerError('MEMORY_FRAGMENT_NOT_FOUND', 'Target fragment does not exist in this scope')
      }
      if (q.edgeTo.get(clean.scopeId, targetFragmentId)) {
        throw ledgerError('MEMORY_FRAGMENT_ALREADY_SUPERSEDED', 'Target fragment has already been superseded; correct the current active head instead')
      }

      const ts = nowIso()
      const fragmentId = `frag_${sha12(`${clean.scopeId}\0${clean.idempotencyKey}`)}_${randomBytes(6).toString('hex')}`
      const receiptId = `rcpt_${sha12(`${clean.scopeId}\0${clean.idempotencyKey}\0${requestHash}`)}_${randomBytes(6).toString('hex')}`
      const edgeId = `edge_${sha12(`${clean.scopeId}\0${fragmentId}\0${targetFragmentId}`)}_${randomBytes(6).toString('hex')}`

      q.insertFragment.run(
        clean.scopeId,
        fragmentId,
        receiptId,
        clean.idempotencyKey,
        clean.kind,
        clean.title,
        clean.content,
        clean.sourceRef.json,
        clean.sourceRef.canonical,
        clean.consent.json,
        clean.metadata.json,
        ts,
      )
      q.insertEdge.run(
        clean.scopeId,
        edgeId,
        fragmentId,
        targetFragmentId,
        reason,
        ts,
      )
      q.insertReceipt.run(
        clean.scopeId,
        receiptId,
        fragmentId,
        clean.idempotencyKey,
        'correct',
        requestHash,
        targetFragmentId,
        ts,
      )

      const insertedReceipt = q.receiptByKey.get(clean.scopeId, clean.idempotencyKey)
      const insertedFragment = q.getFragment.get(clean.scopeId, fragmentId)
      const insertedEdge = q.edgeFrom.get(clean.scopeId, fragmentId)
      return buildWriteResult(insertedReceipt, insertedFragment, insertedEdge, false)
    })
  }

  function getFragment({ scopeId, fragmentId } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    const cleanFragmentId = validateFragmentId(fragmentId)
    return hydrateFragmentRow(q.getFragment.get(cleanScope, cleanFragmentId))
  }

  function getReceipt({ scopeId, receiptId = null, idempotencyKey = null } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    if (receiptId === null && idempotencyKey === null) {
      throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'receiptId or idempotencyKey is required')
    }
    let row = null
    if (receiptId !== null) {
      const cleanReceiptId = validateFragmentId(receiptId, 'receiptId')
      row = q.receiptById.get(cleanScope, cleanReceiptId)
      if (row && idempotencyKey !== null && row.idempotency_key !== validateIdempotencyKey(idempotencyKey)) {
        return null
      }
    } else {
      row = q.receiptByKey.get(cleanScope, validateIdempotencyKey(idempotencyKey))
    }
    return hydrateReceiptRow(row)
  }

  function listActiveFragments({ scopeId, kind = null } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    if (kind !== null) {
      if (typeof kind !== 'string' || !KIND_SET.has(kind)) {
        throw ledgerError('MEMORY_FRAGMENT_INVALID_INPUT', 'Unsupported memory fragment kind')
      }
      return q.listActiveByKind.all(cleanScope, kind).map(hydrateFragmentRow)
    }
    return q.listActive.all(cleanScope).map(hydrateFragmentRow)
  }

  function listAllFragments({ scopeId } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    return q.listAll.all(cleanScope).map(hydrateFragmentRow)
  }

  function getCorrectionChain({ scopeId, fragmentId } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    const cleanFragmentId = validateFragmentId(fragmentId)
    const startRow = q.getFragment.get(cleanScope, cleanFragmentId)
    if (!startRow) return null

    // Walk backward along supersedes edges to find the original root fragment.
    let rootId = cleanFragmentId
    const visitedBack = new Set([rootId])
    while (true) {
      const outEdge = q.edgeFrom.get(cleanScope, rootId)
      if (!outEdge) break
      if (visitedBack.has(outEdge.to_fragment_id)) {
        throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Cycle detected in correction chain')
      }
      visitedBack.add(outEdge.to_fragment_id)
      rootId = outEdge.to_fragment_id
    }

    // Walk forward from root along incoming supersedes edges to collect ordered fragments and edges.
    const fragments = []
    const edges = []
    const visitedForward = new Set()
    let currentId = rootId
    while (currentId) {
      if (visitedForward.has(currentId)) {
        throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Cycle detected in correction chain')
      }
      visitedForward.add(currentId)
      const row = q.getFragment.get(cleanScope, currentId)
      if (!row) {
        throw ledgerError('MEMORY_FRAGMENT_CORRUPT', 'Broken correction chain reference')
      }
      fragments.push(hydrateFragmentRow(row))
      const inEdge = q.edgeTo.get(cleanScope, currentId)
      if (!inEdge) break
      edges.push(hydrateEdgeRow(inEdge))
      currentId = inEdge.from_fragment_id
    }

    return {
      scopeId: cleanScope,
      queriedFragmentId: cleanFragmentId,
      rootFragmentId: fragments[0].fragmentId,
      activeFragmentId: fragments[fragments.length - 1].fragmentId,
      fragments,
      edges,
    }
  }

  function countFragments({ scopeId, activeOnly = false } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    const row = activeOnly ? q.countActive.get(cleanScope) : q.countAll.get(cleanScope)
    return Number(row.n)
  }

  function countReceipts({ scopeId } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    return Number(q.countReceipts.get(cleanScope).n)
  }

  function countEdges({ scopeId } = {}) {
    ensureOpen()
    const cleanScope = validateScopeId(scopeId)
    return Number(q.countEdges.get(cleanScope).n)
  }

  function close() {
    if (closed) return
    closed = true
    db.close()
  }

  return Object.freeze({
    dbPath: filename,
    schemaVersion: MEMORY_FRAGMENT_LEDGER_SCHEMA_VERSION,
    writeFragment,
    correctFragment,
    getFragment,
    getReceipt,
    listActiveFragments,
    listAllFragments,
    getCorrectionChain,
    countFragments,
    countReceipts,
    countEdges,
    close,
    isClosed: () => closed,
  })
}
