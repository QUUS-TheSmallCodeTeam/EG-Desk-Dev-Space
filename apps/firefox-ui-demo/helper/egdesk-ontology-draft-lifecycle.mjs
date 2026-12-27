import { createHash, randomBytes } from 'node:crypto'
import { constants, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hasSymlinkAncestorSync, isOwnedAndPrivate, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { assertPatchedSqliteRuntime, enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

// Isolated ONT-01 first slice (unwired from production ontology.sqlite, runtime, and UI):
// Inactive draft -> validate -> separate promote (monotonic revision) -> explicit scope activation -> rollback.

export const ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION = 1
export const ONTOLOGY_DRAFT_STATUSES = Object.freeze(['draft', 'validated', 'validation_failed', 'promoted'])
export const ONTOLOGY_DRAFT_CHANGE_KINDS = Object.freeze([
  'propose_concept',
  'update_concept',
  'add_relation',
  'update_constraint',
  'deprecate_rule',
  'note',
])
export const ONTOLOGY_VALIDATION_OUTCOMES = Object.freeze(['pass', 'fail', 'unverified'])

const APPLICATION_ID = 0x45474f44 // EGOD: isolated EG-Desk ontology draft lifecycle store
const PRODUCTION_ONTOLOGY_DB = 'ontology.sqlite'
const REQUIRED_TABLES = [
  'ontology_lifecycle_meta',
  'ontology_drafts',
  'ontology_revisions',
  'ontology_scope_activations',
  'ontology_audit_log',
]
const CHANGE_KIND_SET = new Set(ONTOLOGY_DRAFT_CHANGE_KINDS)
const STATUS_SET = new Set(ONTOLOGY_DRAFT_STATUSES)
const OUTCOME_SET = new Set(ONTOLOGY_VALIDATION_OUTCOMES)
const READ_ONLY_ROLES = new Set(['viewer', 'read_only', 'readonly', 'inspector'])
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const MAX_STATEMENT_CHARS = 4000
const MAX_REASON_CHARS = 500
const MAX_ACTOR_CHARS = 120
const MAX_EVIDENCE_REFS = 32
const MAX_EVIDENCE_REF_CHARS = 300
const MAX_JSON_BYTES = 64 * 1024

function lifecycleError(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code })
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
}

function toIsoTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

// Lossless, deterministic JSON serializer (sorted object keys) for content fingerprinting and storage.
function canonicalJson(value, label = 'payload') {
  const ancestors = new Set()
  let minBytes = 0
  const addBytes = count => {
    minBytes += count
    if (minBytes > MAX_JSON_BYTES) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} exceeds ${MAX_JSON_BYTES} bytes`)
    }
  }
  function normalize(item, depth) {
    if (depth > 32) throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} exceeds max nesting depth`)
    if (item === null) {
      addBytes(4)
      return item
    }
    if (typeof item === 'boolean') {
      addBytes(item ? 4 : 5)
      return item
    }
    if (typeof item === 'string') {
      addBytes(Buffer.byteLength(item, 'utf8') + 2)
      return item
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Object.is(item, -0)) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} must contain only finite JSON numbers`)
      }
      addBytes(String(item).length)
      return item
    }
    if (Array.isArray(item)) {
      if (ancestors.has(item)) throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} contains circular reference`)
      if (item.length > MAX_JSON_BYTES) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} exceeds ${MAX_JSON_BYTES} bytes`)
      }
      if (Reflect.ownKeys(item).some(key => typeof key === 'symbol')) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} cannot contain symbol keys`)
      }
      if (Object.keys(item).length !== item.length) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} cannot contain sparse arrays`)
      }
      addBytes(2 + Math.max(0, item.length - 1))
      ancestors.add(item)
      const out = new Array(item.length)
      for (let i = 0; i < item.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(item, i)
        if (!desc) {
          throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} cannot contain sparse arrays`)
        }
        if (!desc.enumerable || !('value' in desc)) {
          throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} must have enumerable data properties`)
        }
        out[i] = normalize(desc.value, depth + 1)
      }
      ancestors.delete(item)
      return out
    }
    if (isPlainObject(item)) {
      if (ancestors.has(item)) throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} contains circular reference`)
      if (Reflect.ownKeys(item).some(key => typeof key === 'symbol')) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} cannot contain symbol keys`)
      }
      ancestors.add(item)
      const out = Object.create(null)
      const keys = Object.keys(item).sort()
      addBytes(2 + Math.max(0, keys.length - 1))
      for (const key of keys) {
        const desc = Object.getOwnPropertyDescriptor(item, key)
        if (!desc || !desc.enumerable || !('value' in desc)) {
          throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} must have enumerable data properties`)
        }
        if (desc.value === undefined) {
          throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label}.${key} cannot be undefined`)
        }
        addBytes(Buffer.byteLength(key, 'utf8') + 3)
        out[key] = normalize(desc.value, depth + 1)
      }
      ancestors.delete(item)
      return out
    }
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} must contain only lossless JSON values`)
  }
  const serialized = JSON.stringify(normalize(value, 0))
  if (Buffer.byteLength(serialized, 'utf8') > MAX_JSON_BYTES) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} exceeds ${MAX_JSON_BYTES} bytes`)
  }
  return serialized
}

function normalizeScopeId(scopeOrOpts) {
  const raw = typeof scopeOrOpts === 'string'
    ? scopeOrOpts
    : (isPlainObject(scopeOrOpts) ? scopeOrOpts.scopeId : null)
  if (typeof raw !== 'string') {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_SCOPE', 'A non-empty scopeId string is required')
  }
  const trimmed = raw.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || !SAFE_ID_RE.test(trimmed)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_SCOPE', 'scopeId contains invalid characters or length')
  }
  return trimmed
}

function normalizeIdentifier(value, label) {
  if (typeof value !== 'string') {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} must be a non-empty string`)
  }
  const trimmed = value.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || !SAFE_ID_RE.test(trimmed)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} is invalid`)
  }
  return trimmed
}

function normalizeOptionalText(value, maxChars, label) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} must be a string`)
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.includes('\0') || trimmed.length > maxChars) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `${label} is invalid or exceeds ${maxChars} chars`)
  }
  return trimmed
}

function normalizeActor(value, fallback = 'unspecified') {
  const cleaned = normalizeOptionalText(value, MAX_ACTOR_CHARS, 'actor')
  if (cleaned && CONTROL_CHAR_RE.test(cleaned)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'actor contains control characters')
  }
  return cleaned ?? fallback
}

function assertEditRole(actorRole) {
  if (actorRole === undefined || actorRole === null) return 'editor'
  if (typeof actorRole !== 'string' || !actorRole.trim() || CONTROL_CHAR_RE.test(actorRole)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'actorRole must be a valid string')
  }
  const normalized = actorRole.trim().toLowerCase()
  if (READ_ONLY_ROLES.has(normalized)) {
    throw lifecycleError('ONTOLOGY_DRAFT_EDIT_FORBIDDEN', `Role "${normalized}" has read-only inspection access and cannot modify ontology drafts or scopes`)
  }
  return normalized
}

function normalizeEvidenceRefs(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'evidenceRefs must be an array of strings')
  }
  if (raw.length > MAX_EVIDENCE_REFS) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `evidenceRefs cannot exceed ${MAX_EVIDENCE_REFS} items`)
  }
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'Each evidenceRef must be a string')
    }
    const trimmed = item.trim()
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || trimmed.length > MAX_EVIDENCE_REF_CHARS) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'Each evidenceRef must be a valid non-empty string')
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

function computeDraftContentHash({ baseRevision, targetId, statement, changeKind, changesJson, evidenceRefsJson }) {
  return sha256(JSON.stringify([baseRevision, targetId, statement, changeKind, changesJson, evidenceRefsJson]))
}

function validateAndPrepareDbPath(dbPath, readOnly) {
  if (dbPath === ':memory:') {
    if (readOnly) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Cannot open a new :memory: database in readOnly mode')
    }
    return { filename: ':memory:' }
  }
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0') || /[\\/]$/.test(dbPath)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'An explicit absolute SQLite dbPath is required')
  }
  const cleanDbPath = path.resolve(dbPath)
  const baseName = path.basename(cleanDbPath)
  const parentDir = path.dirname(cleanDbPath)
  if (!baseName || baseName === '.' || baseName === '..' || parentDir === path.parse(cleanDbPath).root) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'A dedicated private SQLite file path is required')
  }
  if (baseName.toLowerCase() === PRODUCTION_ONTOLOGY_DB) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Isolated ONT-01 draft lifecycle store must not open production ontology.sqlite')
  }
  if (hasSymlinkAncestorSync(parentDir)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Store directory must be a real private (0700) directory owned by this user')
  }

  let existingParent = null
  try {
    existingParent = lstatSync(parentDir)
  } catch (cause) {
    if (cause?.code !== 'ENOENT') {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Parent directory does not exist', cause)
    }
  }
  if (existingParent && (!existingParent.isDirectory() || existingParent.isSymbolicLink())) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Store directory must be a real private (0700) directory owned by this user')
  }
  if (!readOnly && !existingParent) {
    mkdirSync(parentDir, { recursive: true, mode: 0o700 })
  }
  let dirStat
  try {
    dirStat = lstatSync(parentDir)
  } catch (cause) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Parent directory does not exist', cause)
  }
  const canonicalDir = dirStat.isDirectory() && !dirStat.isSymbolicLink() ? realpathSync.native(parentDir) : null
  if (!canonicalDir || !isOwnedAndPrivate(canonicalDir, dirStat, 0o077)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Store directory must be a real private (0700) directory owned by this user')
  }

  const filename = path.join(canonicalDir, baseName)
  const checkPrivateFile = target => {
    try {
      const info = lstatSync(target)
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(target, info, 0o077)) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Store files must be private, unlinked regular files')
      }
      return info
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${filename}${suffix}`, { ephemeral: suffix !== '' })) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Store files must be private, unlinked regular files')
    }
  }

  if (readOnly) {
    const info = checkPrivateFile(filename)
    if (!info || info.size === 0) {
      throw lifecycleError('ONTOLOGY_DRAFT_NOT_FOUND', 'Existing initialized draft lifecycle database is required for readOnly open')
    }
  } else {
    closeSync(openSync(filename, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600))
    if (!isPrivateSqliteFile(filename)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_PATH', 'Store files must be private, unlinked regular files')
    }
  }

  return { filename }
}

const SCHEMA_DDL = `
  CREATE TABLE ontology_lifecycle_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    schema_version INTEGER NOT NULL,
    latest_revision INTEGER NOT NULL DEFAULT 0 CHECK (latest_revision >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE ontology_drafts (
    draft_id TEXT PRIMARY KEY,
    base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
    target_id TEXT NOT NULL,
    statement TEXT NOT NULL,
    change_kind TEXT NOT NULL CHECK (change_kind IN ('propose_concept','update_concept','add_relation','update_constraint','deprecate_rule','note')),
    changes_json TEXT NOT NULL,
    evidence_refs_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    content_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','validation_failed','promoted')),
    author TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    reason TEXT,
    validation_json TEXT,
    validated_hash TEXT,
    validated_revision INTEGER,
    validated_at TEXT,
    promoted_revision INTEGER,
    promoted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX ontology_drafts_status_idx ON ontology_drafts (status, created_at, draft_id);
  CREATE INDEX ontology_drafts_target_idx ON ontology_drafts (target_id, created_at, draft_id);

  CREATE TABLE ontology_revisions (
    revision INTEGER PRIMARY KEY CHECK (revision >= 1),
    draft_id TEXT NOT NULL UNIQUE REFERENCES ontology_drafts(draft_id),
    base_revision INTEGER NOT NULL CHECK (base_revision >= 0 AND base_revision < revision),
    target_id TEXT NOT NULL,
    statement TEXT NOT NULL,
    change_kind TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    evidence_refs_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    content_hash TEXT NOT NULL,
    promoted_by TEXT NOT NULL,
    reason TEXT,
    promoted_at TEXT NOT NULL
  );

  CREATE TRIGGER ontology_revisions_no_update
  BEFORE UPDATE ON ontology_revisions
  BEGIN
    SELECT RAISE(ABORT, 'ontology_revisions is immutable');
  END;

  CREATE TRIGGER ontology_revisions_no_delete
  BEFORE DELETE ON ontology_revisions
  BEGIN
    SELECT RAISE(ABORT, 'ontology_revisions is immutable');
  END;

  CREATE TABLE ontology_scope_activations (
    scope_id TEXT PRIMARY KEY,
    active_revision INTEGER NOT NULL REFERENCES ontology_revisions(revision),
    previous_revision INTEGER REFERENCES ontology_revisions(revision),
    revision_stack_json TEXT NOT NULL,
    last_action TEXT NOT NULL CHECK (last_action IN ('activate','rollback')),
    updated_by TEXT NOT NULL,
    reason TEXT,
    updated_at TEXT NOT NULL,
    activation_seq INTEGER NOT NULL DEFAULT 1 CHECK (activation_seq >= 1)
  );

  CREATE TABLE ontology_audit_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL CHECK (action IN ('draft_created','draft_updated','draft_validated','draft_validation_failed','draft_promoted','scope_activated','scope_rolled_back')),
    scope_id TEXT,
    draft_id TEXT,
    from_revision INTEGER,
    to_revision INTEGER,
    actor TEXT NOT NULL,
    reason TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX ontology_audit_log_scope_idx ON ontology_audit_log (scope_id, seq);
  CREATE INDEX ontology_audit_log_draft_idx ON ontology_audit_log (draft_id, seq);

  CREATE TRIGGER ontology_audit_log_no_update
  BEFORE UPDATE ON ontology_audit_log
  BEGIN
    SELECT RAISE(ABORT, 'ontology_audit_log is append-only');
  END;

  CREATE TRIGGER ontology_audit_log_no_delete
  BEFORE DELETE ON ontology_audit_log
  BEGIN
    SELECT RAISE(ABORT, 'ontology_audit_log is append-only');
  END;
`

function verifySchema(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version
  const appId = db.prepare('PRAGMA application_id').get().application_id
  if (version !== ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION || appId !== APPLICATION_ID) {
    throw lifecycleError('ONTOLOGY_DRAFT_CORRUPT_DB', 'Database schema version or application_id does not match ONT-01 draft lifecycle store')
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
  for (const name of REQUIRED_TABLES) {
    if (!tables.has(name)) {
      throw lifecycleError('ONTOLOGY_DRAFT_CORRUPT_DB', `Missing required table ${name}`)
    }
  }
  const meta = db.prepare('SELECT schema_version, latest_revision FROM ontology_lifecycle_meta WHERE id = 1').get()
  if (!meta || meta.schema_version !== ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION || !Number.isSafeInteger(meta.latest_revision) || meta.latest_revision < 0) {
    throw lifecycleError('ONTOLOGY_DRAFT_CORRUPT_DB', 'Corrupt lifecycle metadata row')
  }
}

function initializeDb(db, filename, readOnly, nowIso) {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  if (readOnly) {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw lifecycleError('ONTOLOGY_DRAFT_CORRUPT_DB', 'Database failed quick_check')
    }
    verifySchema(db)
    return
  }

  if (filename !== ':memory:') {
    if (enableSqliteWalMode(db) !== 'wal') {
      throw lifecycleError('ONTOLOGY_DRAFT_OPEN_FAILED', 'WAL journal mode could not be enabled')
    }
  }
  db.exec('PRAGMA synchronous = FULL;')
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
    throw lifecycleError('ONTOLOGY_DRAFT_CORRUPT_DB', 'Database failed quick_check')
  }

  const version = db.prepare('PRAGMA user_version').get().user_version
  const appId = db.prepare('PRAGMA application_id').get().application_id

  if (version === ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION && appId === APPLICATION_ID) {
    verifySchema(db)
    return
  }
  // These reads are not one snapshot: another opener can commit between them. The refusal is decided below, under the write lock.

  let alreadyInitialized = false
  const ts = nowIso()
  db.exec('BEGIN IMMEDIATE;')
  try {
    const txVersion = db.prepare('PRAGMA user_version').get().user_version
    const txAppId = db.prepare('PRAGMA application_id').get().application_id
    const txHasAnyTable = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get())
    if (txVersion === ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION && txAppId === APPLICATION_ID) {
      alreadyInitialized = true
    } else if (txVersion !== 0 || txAppId !== 0 || txHasAnyTable) {
      throw lifecycleError('ONTOLOGY_DRAFT_CORRUPT_DB', 'Refusing to overwrite an incompatible or unrecognized database')
    } else {
      db.exec(`${SCHEMA_DDL}
        PRAGMA user_version = ${ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION};
        PRAGMA application_id = ${APPLICATION_ID};`)
      db.prepare(`INSERT INTO ontology_lifecycle_meta (id, schema_version, latest_revision, created_at, updated_at)
        VALUES (1, ?, 0, ?, ?)`).run(ONTOLOGY_DRAFT_LIFECYCLE_SCHEMA_VERSION, ts, ts)
    }
    db.exec('COMMIT;')
  } catch (error) {
    try { db.exec('ROLLBACK;') } catch { /* preserve original failure */ }
    throw error
  }
  if (alreadyInitialized) {
    verifySchema(db)
  }
}

function hydrateDraft(row) {
  if (!row) return null
  return {
    draftId: row.draft_id,
    baseRevision: row.base_revision,
    targetId: row.target_id,
    statement: row.statement,
    changeKind: row.change_kind,
    changes: JSON.parse(row.changes_json),
    evidenceRefs: JSON.parse(row.evidence_refs_json),
    metadata: JSON.parse(row.metadata_json),
    contentHash: row.content_hash,
    status: row.status,
    active: false,
    author: row.author,
    actorRole: row.actor_role,
    reason: row.reason ?? null,
    validation: row.validation_json ? JSON.parse(row.validation_json) : null,
    validatedHash: row.validated_hash ?? null,
    validatedRevision: row.validated_revision ?? null,
    validatedAt: row.validated_at ?? null,
    promotedRevision: row.promoted_revision ?? null,
    promotedAt: row.promoted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function hydrateRevision(row) {
  if (!row) return null
  return {
    revision: row.revision,
    draftId: row.draft_id,
    baseRevision: row.base_revision,
    targetId: row.target_id,
    statement: row.statement,
    changeKind: row.change_kind,
    changes: JSON.parse(row.changes_json),
    evidenceRefs: JSON.parse(row.evidence_refs_json),
    metadata: JSON.parse(row.metadata_json),
    contentHash: row.content_hash,
    promotedBy: row.promoted_by,
    reason: row.reason ?? null,
    promotedAt: row.promoted_at,
  }
}

function hydrateActiveScope(row) {
  if (!row) return null
  return {
    scopeId: row.scope_id,
    revision: row.revision,
    draftId: row.draft_id,
    baseRevision: row.base_revision,
    targetId: row.target_id,
    statement: row.statement,
    changeKind: row.change_kind,
    changes: JSON.parse(row.changes_json),
    evidenceRefs: JSON.parse(row.evidence_refs_json),
    metadata: JSON.parse(row.metadata_json),
    contentHash: row.content_hash,
    promotedBy: row.promoted_by,
    promotedAt: row.promoted_at,
    activatedBy: row.updated_by,
    activatedAt: row.updated_at,
    previousRevision: row.previous_revision ?? null,
    lastAction: row.last_action,
    activationSeq: row.activation_seq,
    readOnly: true,
  }
}

function hydrateAuditRow(row) {
  return {
    seq: row.seq,
    action: row.action,
    scopeId: row.scope_id ?? null,
    draftId: row.draft_id ?? null,
    fromRevision: row.from_revision ?? null,
    toRevision: row.to_revision ?? null,
    actor: row.actor,
    reason: row.reason ?? null,
    details: JSON.parse(row.details_json),
    createdAt: row.created_at,
  }
}

/**
 * Isolated ONT-01 first-slice lifecycle store backed by a dedicated temporary/private SQLite DB.
 * Not wired to production ontology.sqlite, bridge runtime, or UI surfaces.
 */
export function openOntologyDraftLifecycleStore(options = {}) {
  if (!isPlainObject(options)) {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'openOntologyDraftLifecycleStore options must be an object')
  }
  const { dbPath, readOnly = false, now = Date.now } = options
  if (typeof readOnly !== 'boolean') {
    throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'readOnly must be a boolean')
  }
  assertPatchedSqliteRuntime()
  const { filename } = validateAndPrepareDbPath(dbPath, readOnly)
  let readOnlyCallbackDepth = 0
  const nowIso = () => {
    readOnlyCallbackDepth += 1
    try {
      return toIsoTimestamp(typeof now === 'function' ? now() : Date.now())
    } finally {
      readOnlyCallbackDepth -= 1
    }
  }

  let db
  try {
    db = readOnly
      ? new DatabaseSync(filename, { readOnly: true })
      : new DatabaseSync(filename)
    initializeDb(db, filename, readOnly, nowIso)
  } catch (error) {
    try { db?.close() } catch { /* preserve original failure */ }
    if (typeof error?.code === 'string' && error.code.startsWith('ONTOLOGY_')) throw error
    throw lifecycleError('ONTOLOGY_DRAFT_OPEN_FAILED', 'Ontology draft lifecycle database could not be opened', error)
  }

  let closed = false
  let txDepth = 0

  const ensureOpen = () => {
    if (closed) throw lifecycleError('ONTOLOGY_DRAFT_STORE_CLOSED', 'Ontology draft lifecycle store is closed')
  }

  const ensureWritable = () => {
    ensureOpen()
    if (readOnly) {
      throw lifecycleError('ONTOLOGY_DRAFT_READ_ONLY', 'Store opened in readOnly mode; opening or reading does not grant edit permission')
    }
    if (readOnlyCallbackDepth > 0) {
      throw lifecycleError('ONTOLOGY_DRAFT_READ_ONLY', 'User callback has read-only access and cannot mutate the store')
    }
  }

  const transaction = action => {
    ensureWritable()
    if (txDepth > 0) return action()
    db.exec('BEGIN IMMEDIATE')
    txDepth += 1
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* preserve original failure */ }
      throw error
    } finally {
      txDepth -= 1
    }
  }

  const q = {
    getLatestRevision: db.prepare('SELECT latest_revision FROM ontology_lifecycle_meta WHERE id = 1'),
    setLatestRevision: db.prepare('UPDATE ontology_lifecycle_meta SET latest_revision = ?, updated_at = ? WHERE id = 1'),
    getDraft: db.prepare('SELECT * FROM ontology_drafts WHERE draft_id = ?'),
    listDraftsAll: db.prepare('SELECT * FROM ontology_drafts ORDER BY created_at ASC, draft_id ASC'),
    listDraftsByStatus: db.prepare('SELECT * FROM ontology_drafts WHERE status = ? ORDER BY created_at ASC, draft_id ASC'),
    listDraftsByTarget: db.prepare('SELECT * FROM ontology_drafts WHERE target_id = ? ORDER BY created_at ASC, draft_id ASC'),
    listDraftsByStatusTarget: db.prepare('SELECT * FROM ontology_drafts WHERE status = ? AND target_id = ? ORDER BY created_at ASC, draft_id ASC'),
    insertDraft: db.prepare(`INSERT INTO ontology_drafts
      (draft_id, base_revision, target_id, statement, change_kind, changes_json, evidence_refs_json, metadata_json, content_hash, status, author, actor_role, reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`),
    updateDraft: db.prepare(`UPDATE ontology_drafts
      SET base_revision = ?, target_id = ?, statement = ?, change_kind = ?, changes_json = ?, evidence_refs_json = ?, metadata_json = ?,
          content_hash = ?, status = 'draft', author = ?, actor_role = ?, reason = ?,
          validation_json = NULL, validated_hash = NULL, validated_revision = NULL, validated_at = NULL, updated_at = ?
      WHERE draft_id = ? AND status != 'promoted'`),
    setValidation: db.prepare(`UPDATE ontology_drafts
      SET status = ?, validation_json = ?, validated_hash = ?, validated_revision = ?, validated_at = ?, updated_at = ?
      WHERE draft_id = ? AND status != 'promoted'`),
    markPromoted: db.prepare(`UPDATE ontology_drafts
      SET status = 'promoted', promoted_revision = ?, promoted_at = ?, updated_at = ?
      WHERE draft_id = ? AND status = 'validated'`),
    getRevision: db.prepare('SELECT * FROM ontology_revisions WHERE revision = ?'),
    listRevisions: db.prepare('SELECT * FROM ontology_revisions WHERE revision > ? ORDER BY revision ASC LIMIT ?'),
    insertRevision: db.prepare(`INSERT INTO ontology_revisions
      (revision, draft_id, base_revision, target_id, statement, change_kind, changes_json, evidence_refs_json, metadata_json, content_hash, promoted_by, reason, promoted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    getScopeRow: db.prepare('SELECT * FROM ontology_scope_activations WHERE scope_id = ?'),
    getActiveScope: db.prepare(`SELECT
        s.scope_id, s.previous_revision, s.last_action, s.updated_by, s.updated_at, s.activation_seq,
        r.revision, r.draft_id, r.base_revision, r.target_id, r.statement, r.change_kind,
        r.changes_json, r.evidence_refs_json, r.metadata_json, r.content_hash, r.promoted_by, r.promoted_at
      FROM ontology_scope_activations s
      JOIN ontology_revisions r ON r.revision = s.active_revision
      WHERE s.scope_id = ?`),
    listScopes: db.prepare('SELECT scope_id, active_revision, previous_revision, last_action, updated_by, reason, updated_at, activation_seq FROM ontology_scope_activations ORDER BY scope_id ASC'),
    upsertScope: db.prepare(`INSERT INTO ontology_scope_activations
      (scope_id, active_revision, previous_revision, revision_stack_json, last_action, updated_by, reason, updated_at, activation_seq)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(scope_id) DO UPDATE SET
        active_revision = excluded.active_revision,
        previous_revision = excluded.previous_revision,
        revision_stack_json = excluded.revision_stack_json,
        last_action = excluded.last_action,
        updated_by = excluded.updated_by,
        reason = excluded.reason,
        updated_at = excluded.updated_at,
        activation_seq = ontology_scope_activations.activation_seq + 1`),
    hasScopeRevisionInAudit: db.prepare(`SELECT 1 AS ok FROM ontology_audit_log
      WHERE scope_id = ? AND action IN ('scope_activated', 'scope_rolled_back') AND to_revision = ? LIMIT 1`),
    insertAudit: db.prepare(`INSERT INTO ontology_audit_log
      (action, scope_id, draft_id, from_revision, to_revision, actor, reason, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  }

  function appendAudit({ action, scopeId = null, draftId = null, fromRevision = null, toRevision = null, actor, reason = null, details = {}, createdAt }) {
    q.insertAudit.run(
      action,
      scopeId,
      draftId,
      fromRevision,
      toRevision,
      actor,
      reason,
      canonicalJson(details, 'audit details'),
      createdAt,
    )
  }

  // ---- Read-only queries (never mutate state, never expose inactive drafts) ----

  function getLatestRevision() {
    ensureOpen()
    return q.getLatestRevision.get().latest_revision
  }

  function readActiveRevision(scopeOrOpts) {
    ensureOpen()
    const scopeId = normalizeScopeId(scopeOrOpts)
    return hydrateActiveScope(q.getActiveScope.get(scopeId))
  }

  function getRevision(revision) {
    ensureOpen()
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'revision must be a positive integer')
    }
    return hydrateRevision(q.getRevision.get(revision))
  }

  function listRevisions(options = {}) {
    ensureOpen()
    if (!isPlainObject(options)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'listRevisions options must be an object')
    }
    const { afterRevision = 0, limit = 1000 } = options
    if (!Number.isSafeInteger(afterRevision) || afterRevision < 0) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'afterRevision must be a non-negative integer')
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'limit must be between 1 and 10000')
    }
    return q.listRevisions.all(afterRevision, limit).map(hydrateRevision)
  }

  function getDraft(draftId) {
    ensureOpen()
    const id = normalizeIdentifier(draftId, 'draftId')
    return hydrateDraft(q.getDraft.get(id))
  }

  function listDrafts(options = {}) {
    ensureOpen()
    if (!isPlainObject(options)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'listDrafts options must be an object')
    }
    const { status, targetId } = options
    if (status !== undefined && !STATUS_SET.has(status)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'Unsupported draft status filter')
    }
    const target = targetId === undefined ? undefined : normalizeIdentifier(targetId, 'targetId')
    let rows
    if (status !== undefined && target !== undefined) {
      rows = q.listDraftsByStatusTarget.all(status, target)
    } else if (status !== undefined) {
      rows = q.listDraftsByStatus.all(status)
    } else if (target !== undefined) {
      rows = q.listDraftsByTarget.all(target)
    } else {
      rows = q.listDraftsAll.all()
    }
    return rows.map(hydrateDraft)
  }

  function listScopes() {
    ensureOpen()
    return q.listScopes.all().map(row => ({
      scopeId: row.scope_id,
      activeRevision: row.active_revision,
      previousRevision: row.previous_revision ?? null,
      lastAction: row.last_action,
      updatedBy: row.updated_by,
      reason: row.reason ?? null,
      updatedAt: row.updated_at,
      activationSeq: row.activation_seq,
    }))
  }

  function listAuditLog(options = {}) {
    ensureOpen()
    if (!isPlainObject(options)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'listAuditLog options must be an object')
    }
    const { scopeId, draftId, action, limit = 1000 } = options
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'limit must be between 1 and 10000')
    }
    const clauses = []
    const params = []
    if (scopeId !== undefined) {
      clauses.push('scope_id = ?')
      params.push(normalizeScopeId(scopeId))
    }
    if (draftId !== undefined) {
      clauses.push('draft_id = ?')
      params.push(normalizeIdentifier(draftId, 'draftId'))
    }
    if (action !== undefined) {
      if (typeof action !== 'string' || !action.trim()) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'action filter must be a non-empty string')
      }
      clauses.push('action = ?')
      params.push(action.trim())
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(limit)
    return db.prepare(`SELECT * FROM ontology_audit_log ${where} ORDER BY seq ASC LIMIT ?`).all(...params).map(hydrateAuditRow)
  }

  // ---- Governed write transitions ----

  function createDraft(input = {}) {
    ensureWritable()
    if (!isPlainObject(input)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'createDraft input must be an object')
    }
    if (input.promote === true || input.autoPromote === true || input.activate === true || input.autoActivate === true || input.activateScope !== undefined) {
      throw lifecycleError(
        'ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED',
        'Draft creation only saves an inactive draft; validation, promotion, and scope activation must be invoked separately',
      )
    }
    const role = assertEditRole(input.actorRole)
    const author = normalizeActor(input.author, 'editor')
    const draftId = input.draftId === undefined
      ? `draft:${randomBytes(8).toString('hex')}`
      : normalizeIdentifier(input.draftId, 'draftId')
    if (input.targetId !== undefined && typeof input.targetId !== 'string') {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'targetId must be a string')
    }
    const targetId = input.targetId === undefined ? '' : input.targetId.trim()
    if (targetId.includes('\0') || targetId.length > 120) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'targetId is invalid')
    }
    if (input.statement !== undefined && typeof input.statement !== 'string') {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'statement must be a string')
    }
    const statement = input.statement === undefined ? '' : input.statement.trim()
    if (statement.includes('\0') || statement.length > MAX_STATEMENT_CHARS) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `statement must be a string up to ${MAX_STATEMENT_CHARS} chars`)
    }
    const changeKind = input.changeKind === undefined ? 'update_concept' : input.changeKind
    if (!CHANGE_KIND_SET.has(changeKind)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `Unsupported changeKind: ${String(changeKind)}`)
    }
    const changesJson = canonicalJson(input.changes === undefined ? {} : input.changes, 'changes')
    const evidenceRefs = normalizeEvidenceRefs(input.evidenceRefs)
    const evidenceRefsJson = canonicalJson(evidenceRefs, 'evidenceRefs')
    const metadataJson = canonicalJson(input.metadata === undefined ? {} : input.metadata, 'metadata')
    const reason = normalizeOptionalText(input.reason, MAX_REASON_CHARS, 'reason')

    return transaction(() => {
      const latestRevision = q.getLatestRevision.get().latest_revision
      const baseRevision = input.baseRevision === undefined ? latestRevision : input.baseRevision
      if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 || baseRevision > latestRevision) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `baseRevision must be an integer between 0 and ${latestRevision}`)
      }
      if (q.getDraft.get(draftId)) {
        throw lifecycleError('ONTOLOGY_DRAFT_ALREADY_EXISTS', `Draft ${draftId} already exists`)
      }
      const contentHash = computeDraftContentHash({
        baseRevision,
        targetId,
        statement,
        changeKind,
        changesJson,
        evidenceRefsJson,
      })
      const ts = nowIso()
      q.insertDraft.run(
        draftId,
        baseRevision,
        targetId,
        statement,
        changeKind,
        changesJson,
        evidenceRefsJson,
        metadataJson,
        contentHash,
        author,
        role,
        reason,
        ts,
        ts,
      )
      appendAudit({
        action: 'draft_created',
        draftId,
        fromRevision: baseRevision,
        toRevision: null,
        actor: author,
        reason,
        details: { targetId, changeKind, contentHash },
        createdAt: ts,
      })
      return hydrateDraft(q.getDraft.get(draftId))
    })
  }

  function updateDraft(input = {}) {
    ensureWritable()
    if (!isPlainObject(input)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'updateDraft input must be an object')
    }
    if (input.promote === true || input.autoPromote === true || input.activate === true || input.autoActivate === true || input.activateScope !== undefined) {
      throw lifecycleError('ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED', 'Draft update cannot implicitly promote or activate')
    }
    const draftId = normalizeIdentifier(input.draftId, 'draftId')
    const role = assertEditRole(input.actorRole)

    return transaction(() => {
      const existing = q.getDraft.get(draftId)
      if (!existing) throw lifecycleError('ONTOLOGY_DRAFT_NOT_FOUND', `Draft ${draftId} not found`)
      if (existing.status === 'promoted') {
        throw lifecycleError('ONTOLOGY_DRAFT_ALREADY_PROMOTED', `Draft ${draftId} was already promoted and cannot be edited`)
      }

      const latestRevision = q.getLatestRevision.get().latest_revision
      const baseRevision = input.baseRevision === undefined ? existing.base_revision : input.baseRevision
      if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 || baseRevision > latestRevision) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `baseRevision must be an integer between 0 and ${latestRevision}`)
      }
      if (input.targetId !== undefined && typeof input.targetId !== 'string') {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'targetId must be a string')
      }
      const targetId = input.targetId === undefined
        ? existing.target_id
        : input.targetId.trim()
      if (targetId.includes('\0') || targetId.length > 120) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'targetId is invalid')
      }
      if (input.statement !== undefined && typeof input.statement !== 'string') {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'statement must be a string')
      }
      const statement = input.statement === undefined
        ? existing.statement
        : input.statement.trim()
      if (statement.includes('\0') || statement.length > MAX_STATEMENT_CHARS) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `statement must be a string up to ${MAX_STATEMENT_CHARS} chars`)
      }
      const changeKind = input.changeKind === undefined ? existing.change_kind : input.changeKind
      if (!CHANGE_KIND_SET.has(changeKind)) {
        throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', `Unsupported changeKind: ${String(changeKind)}`)
      }
      const changesJson = input.changes === undefined ? existing.changes_json : canonicalJson(input.changes, 'changes')
      const evidenceRefsJson = input.evidenceRefs === undefined
        ? existing.evidence_refs_json
        : canonicalJson(normalizeEvidenceRefs(input.evidenceRefs), 'evidenceRefs')
      const metadataJson = input.metadata === undefined ? existing.metadata_json : canonicalJson(input.metadata, 'metadata')
      const author = input.author === undefined ? existing.author : normalizeActor(input.author, existing.author)
      const reason = input.reason === undefined ? existing.reason : normalizeOptionalText(input.reason, MAX_REASON_CHARS, 'reason')

      const contentHash = computeDraftContentHash({
        baseRevision,
        targetId,
        statement,
        changeKind,
        changesJson,
        evidenceRefsJson,
      })
      const ts = nowIso()
      q.updateDraft.run(
        baseRevision,
        targetId,
        statement,
        changeKind,
        changesJson,
        evidenceRefsJson,
        metadataJson,
        contentHash,
        author,
        role,
        reason,
        ts,
        draftId,
      )
      appendAudit({
        action: 'draft_updated',
        draftId,
        fromRevision: existing.base_revision,
        toRevision: baseRevision,
        actor: author,
        reason,
        details: { previousStatus: existing.status, contentHash },
        createdAt: ts,
      })
      return hydrateDraft(q.getDraft.get(draftId))
    })
  }

  function validateDraft(input = {}) {
    ensureWritable()
    if (!isPlainObject(input)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'validateDraft input must be an object')
    }
    if (input.promote === true || input.autoPromote === true || input.activate === true || input.autoActivate === true || input.activateScope !== undefined) {
      throw lifecycleError('ONTOLOGY_DRAFT_SEPARATE_PROMOTION_REQUIRED', 'Validation cannot implicitly promote or activate a draft')
    }
    const draftId = normalizeIdentifier(input.draftId, 'draftId')
    const actor = normalizeActor(input.actor, 'validator')
    const role = assertEditRole(input.actorRole)
    if (input.validator !== undefined && typeof input.validator !== 'function') {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'validator must be a function when provided')
    }
    if (input.expectedBaseRevision !== undefined && (!Number.isSafeInteger(input.expectedBaseRevision) || input.expectedBaseRevision < 0)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'expectedBaseRevision must be a non-negative integer')
    }

    return transaction(() => {
      const row = q.getDraft.get(draftId)
      if (!row) throw lifecycleError('ONTOLOGY_DRAFT_NOT_FOUND', `Draft ${draftId} not found`)
      if (row.status === 'promoted') {
        throw lifecycleError('ONTOLOGY_DRAFT_ALREADY_PROMOTED', `Draft ${draftId} is already promoted`)
      }

      const draft = hydrateDraft(row)
      const latestRevision = q.getLatestRevision.get().latest_revision
      const issues = []

      // 1. Structure check
      let structure = 'pass'
      if (!draft.targetId || !SAFE_ID_RE.test(draft.targetId)) {
        structure = 'fail'
        issues.push({ check: 'structure', field: 'targetId', code: 'INVALID_TARGET_ID', message: 'Draft targetId must be a valid non-empty identifier' })
      }
      if (!draft.statement || draft.statement.length > MAX_STATEMENT_CHARS) {
        structure = 'fail'
        issues.push({ check: 'structure', field: 'statement', code: 'MISSING_STATEMENT', message: 'Draft statement must be non-empty' })
      }
      if (!CHANGE_KIND_SET.has(draft.changeKind)) {
        structure = 'fail'
        issues.push({ check: 'structure', field: 'changeKind', code: 'INVALID_CHANGE_KIND', message: 'Unsupported changeKind' })
      }

      // 2. Provenance / evidence reference check
      let provenance = 'pass'
      if (!Array.isArray(draft.evidenceRefs) || draft.evidenceRefs.length === 0) {
        provenance = 'fail'
        issues.push({ check: 'provenance', field: 'evidenceRefs', code: 'MISSING_EVIDENCE_REFS', message: 'At least one evidenceRef is required for ontology draft promotion' })
      }

      // 3. Revision continuity check
      let revision = 'pass'
      if (draft.baseRevision !== latestRevision) {
        revision = 'fail'
        issues.push({
          check: 'revision',
          field: 'baseRevision',
          code: 'STALE_BASE_REVISION',
          message: `Draft baseRevision (${draft.baseRevision}) does not match latest revision (${latestRevision})`,
        })
      }
      if (input.expectedBaseRevision !== undefined && draft.baseRevision !== input.expectedBaseRevision) {
        revision = 'fail'
        issues.push({
          check: 'revision',
          field: 'baseRevision',
          code: 'EXPECTED_BASE_REVISION_MISMATCH',
          message: `Draft baseRevision (${draft.baseRevision}) does not match expectedBaseRevision (${input.expectedBaseRevision})`,
        })
      }

      // 4. Permission check
      let permission = 'pass'
      if (!draft.author || READ_ONLY_ROLES.has(String(draft.actorRole || '').toLowerCase()) || READ_ONLY_ROLES.has(role)) {
        permission = 'fail'
        issues.push({ check: 'permission', field: 'actorRole', code: 'EDIT_PERMISSION_REQUIRED', message: 'Edit permission is required to validate a draft' })
      }

      // 5. Semantic & impact checks remain 'unverified' unless explicitly analyzed by an injected validator
      let semantic = 'unverified'
      let impact = 'unverified'
      if (input.validator) {
        readOnlyCallbackDepth += 1
        try {
          const custom = input.validator(Object.freeze({ ...draft }), Object.freeze({ latestRevision }))
          if (!isPlainObject(custom)) {
            throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'Custom validator must return a plain object')
          }
          const rawSemantic = custom.semantic
          if (rawSemantic !== undefined) {
            if (!OUTCOME_SET.has(rawSemantic)) {
              throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'Invalid semantic outcome from validator')
            }
            semantic = rawSemantic
          }
          const rawImpact = custom.impact
          if (rawImpact !== undefined) {
            if (!OUTCOME_SET.has(rawImpact)) {
              throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'Invalid impact outcome from validator')
            }
            impact = rawImpact
          }
          const rawIssues = custom.issues
          if (Array.isArray(rawIssues)) {
            for (const item of rawIssues) {
              if (!isPlainObject(item)) continue
              const rawMessage = item.message
              if (typeof rawMessage !== 'string') continue
              const trimmedMessage = rawMessage.trim()
              if (!trimmedMessage) continue
              const rawCheck = item.check
              const rawField = item.field
              const rawCode = item.code
              issues.push({
                check: typeof rawCheck === 'string' ? rawCheck : 'semantic',
                field: typeof rawField === 'string' ? rawField : 'statement',
                code: typeof rawCode === 'string' ? rawCode : 'CUSTOM_VALIDATION_ISSUE',
                message: trimmedMessage,
              })
            }
          }
        } finally {
          readOnlyCallbackDepth -= 1
        }
      }

      const checks = { structure, provenance, revision, permission, semantic, impact }
      const requiredPassed = structure === 'pass' && provenance === 'pass' && revision === 'pass' && permission === 'pass'
      const anyFailed = Object.values(checks).includes('fail')
      const ok = requiredPassed && !anyFailed
      const nextStatus = ok ? 'validated' : 'validation_failed'
      const ts = nowIso()
      const report = {
        ok,
        status: nextStatus,
        checkedAt: ts,
        latestRevision,
        contentHash: draft.contentHash,
        checks,
        issues,
      }

      const updated = q.setValidation.run(
        nextStatus,
        canonicalJson(report, 'validation report'),
        ok ? draft.contentHash : null,
        ok ? latestRevision : null,
        ts,
        ts,
        draftId,
      )
      if (updated.changes !== 1) {
        throw lifecycleError('ONTOLOGY_DRAFT_ALREADY_PROMOTED', `Draft ${draftId} could not record validation state`)
      }
      appendAudit({
        action: ok ? 'draft_validated' : 'draft_validation_failed',
        draftId,
        fromRevision: draft.baseRevision,
        toRevision: null,
        actor,
        reason: ok ? null : `${issues.length} validation issue(s)`,
        details: { checks, issueCount: issues.length, contentHash: draft.contentHash },
        createdAt: ts,
      })

      return {
        ok,
        status: nextStatus,
        draft: hydrateDraft(q.getDraft.get(draftId)),
        report,
      }
    })
  }

  function promoteDraft(input = {}) {
    ensureWritable()
    if (!isPlainObject(input)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'promoteDraft input must be an object')
    }
    if (input.activate === true || input.autoActivate === true || input.scopeId !== undefined || input.activateScope !== undefined) {
      throw lifecycleError(
        'ONTOLOGY_DRAFT_SEPARATE_ACTIVATION_REQUIRED',
        'Promotion creates an immutable revision only; scope activation must be invoked separately via activateScope',
      )
    }
    const draftId = normalizeIdentifier(input.draftId, 'draftId')
    assertEditRole(input.actorRole)
    const promotedBy = normalizeActor(input.promotedBy, 'approver')
    const reason = normalizeOptionalText(input.reason, MAX_REASON_CHARS, 'reason')

    return transaction(() => {
      const row = q.getDraft.get(draftId)
      if (!row) throw lifecycleError('ONTOLOGY_DRAFT_NOT_FOUND', `Draft ${draftId} not found`)
      if (row.status === 'promoted') {
        throw lifecycleError('ONTOLOGY_DRAFT_ALREADY_PROMOTED', `Draft ${draftId} has already been promoted to revision ${row.promoted_revision}`)
      }
      if (row.status === 'validation_failed') {
        throw lifecycleError('ONTOLOGY_DRAFT_VALIDATION_FAILED', `Draft ${draftId} failed validation and cannot be promoted`)
      }
      if (row.status !== 'validated') {
        throw lifecycleError('ONTOLOGY_DRAFT_NOT_VALIDATED', `Draft ${draftId} must pass validateDraft before promotion`)
      }
      if (row.validated_hash !== row.content_hash) {
        throw lifecycleError('ONTOLOGY_DRAFT_VALIDATION_STALE', `Draft ${draftId} changed after validation and must be re-validated`)
      }
      const latestRevision = q.getLatestRevision.get().latest_revision
      if (row.base_revision !== latestRevision || row.validated_revision !== latestRevision) {
        throw lifecycleError(
          'ONTOLOGY_DRAFT_STALE_BASE_REVISION',
          `Draft ${draftId} is based on revision ${row.base_revision}, but latest revision is ${latestRevision}; rebase and re-validate first`,
        )
      }

      const nextRevision = latestRevision + 1
      const ts = nowIso()

      q.insertRevision.run(
        nextRevision,
        draftId,
        row.base_revision,
        row.target_id,
        row.statement,
        row.change_kind,
        row.changes_json,
        row.evidence_refs_json,
        row.metadata_json,
        row.content_hash,
        promotedBy,
        reason,
        ts,
      )
      q.setLatestRevision.run(nextRevision, ts)
      const updated = q.markPromoted.run(nextRevision, ts, ts, draftId)
      if (updated.changes !== 1) {
        throw lifecycleError('ONTOLOGY_DRAFT_NOT_VALIDATED', `Draft ${draftId} could not transition to promoted`)
      }
      appendAudit({
        action: 'draft_promoted',
        draftId,
        fromRevision: row.base_revision,
        toRevision: nextRevision,
        actor: promotedBy,
        reason,
        details: { targetId: row.target_id, contentHash: row.content_hash },
        createdAt: ts,
      })

      return {
        revision: nextRevision,
        draft: hydrateDraft(q.getDraft.get(draftId)),
        snapshot: hydrateRevision(q.getRevision.get(nextRevision)),
      }
    })
  }

  function activateScope(input = {}) {
    ensureWritable()
    if (!isPlainObject(input)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'activateScope input must be an object')
    }
    if (input.draftId !== undefined) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'activateScope requires a promoted revision number, not a draftId')
    }
    const scopeId = normalizeScopeId(input.scopeId)
    if (!Number.isSafeInteger(input.revision) || input.revision < 1) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'revision must be a positive integer')
    }
    assertEditRole(input.actorRole)
    const activatedBy = normalizeActor(input.activatedBy, 'operator')
    const reason = normalizeOptionalText(input.reason, MAX_REASON_CHARS, 'reason')

    return transaction(() => {
      const revRow = q.getRevision.get(input.revision)
      if (!revRow) {
        throw lifecycleError('ONTOLOGY_REVISION_NOT_FOUND', `Promoted revision ${input.revision} does not exist`)
      }
      const current = q.getScopeRow.get(scopeId)
      if (current && current.active_revision === input.revision) {
        return {
          changed: false,
          scopeId,
          previousRevision: current.previous_revision ?? null,
          activeRevision: input.revision,
          snapshot: hydrateActiveScope(q.getActiveScope.get(scopeId)),
        }
      }

      const previousRevision = current ? current.active_revision : null
      const stack = current ? JSON.parse(current.revision_stack_json) : []
      const nextStack = [...stack, input.revision]
      const ts = nowIso()

      q.upsertScope.run(
        scopeId,
        input.revision,
        previousRevision,
        JSON.stringify(nextStack),
        'activate',
        activatedBy,
        reason,
        ts,
      )
      appendAudit({
        action: 'scope_activated',
        scopeId,
        draftId: revRow.draft_id,
        fromRevision: previousRevision,
        toRevision: input.revision,
        actor: activatedBy,
        reason,
        details: { targetId: revRow.target_id, contentHash: revRow.content_hash },
        createdAt: ts,
      })

      return {
        changed: true,
        scopeId,
        previousRevision,
        activeRevision: input.revision,
        snapshot: hydrateActiveScope(q.getActiveScope.get(scopeId)),
      }
    })
  }

  function rollbackScope(input = {}) {
    ensureWritable()
    if (!isPlainObject(input)) {
      throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'rollbackScope input must be an object')
    }
    const scopeId = normalizeScopeId(input.scopeId)
    assertEditRole(input.actorRole)
    const rolledBackBy = normalizeActor(input.rolledBackBy, 'operator')
    const reason = normalizeOptionalText(input.reason, MAX_REASON_CHARS, 'reason')

    return transaction(() => {
      const current = q.getScopeRow.get(scopeId)
      if (!current) {
        throw lifecycleError('ONTOLOGY_SCOPE_NOT_ACTIVE', `Scope ${scopeId} has no active revision to roll back`)
      }
      const stack = JSON.parse(current.revision_stack_json)
      let targetRevision
      let nextStack

      if (input.targetRevision === undefined) {
        if (!Array.isArray(stack) || stack.length < 2) {
          throw lifecycleError('ONTOLOGY_ROLLBACK_NO_PREVIOUS_REVISION', `Scope ${scopeId} has no previous active revision to restore`)
        }
        nextStack = stack.slice(0, -1)
        targetRevision = nextStack[nextStack.length - 1]
      } else {
        if (!Number.isSafeInteger(input.targetRevision) || input.targetRevision < 1) {
          throw lifecycleError('ONTOLOGY_DRAFT_INVALID_INPUT', 'targetRevision must be a positive integer')
        }
        if (input.targetRevision === current.active_revision) {
          throw lifecycleError('ONTOLOGY_ROLLBACK_SAME_REVISION', `Scope ${scopeId} is already active at revision ${input.targetRevision}`)
        }
        if (!q.getRevision.get(input.targetRevision)) {
          throw lifecycleError('ONTOLOGY_REVISION_NOT_FOUND', `Revision ${input.targetRevision} does not exist`)
        }
        const stackIndex = stack.lastIndexOf(input.targetRevision)
        const seenInScope = stackIndex !== -1 || Boolean(q.hasScopeRevisionInAudit.get(scopeId, input.targetRevision))
        if (!seenInScope) {
          throw lifecycleError(
            'ONTOLOGY_ROLLBACK_TARGET_NOT_IN_SCOPE_HISTORY',
            `Revision ${input.targetRevision} was never active in scope ${scopeId}`,
          )
        }
        targetRevision = input.targetRevision
        nextStack = stackIndex !== -1 ? stack.slice(0, stackIndex + 1) : [targetRevision]
      }

      const targetRevRow = q.getRevision.get(targetRevision)
      if (!targetRevRow) {
        throw lifecycleError('ONTOLOGY_REVISION_NOT_FOUND', `Revision ${targetRevision} does not exist`)
      }
      const nextPreviousRevision = nextStack.length >= 2 ? nextStack[nextStack.length - 2] : null
      const ts = nowIso()

      q.upsertScope.run(
        scopeId,
        targetRevision,
        nextPreviousRevision,
        JSON.stringify(nextStack),
        'rollback',
        rolledBackBy,
        reason,
        ts,
      )
      appendAudit({
        action: 'scope_rolled_back',
        scopeId,
        draftId: targetRevRow.draft_id,
        fromRevision: current.active_revision,
        toRevision: targetRevision,
        actor: rolledBackBy,
        reason,
        details: { targetId: targetRevRow.target_id, contentHash: targetRevRow.content_hash },
        createdAt: ts,
      })

      return {
        scopeId,
        rolledBackFrom: current.active_revision,
        activeRevision: targetRevision,
        previousRevision: nextPreviousRevision,
        snapshot: hydrateActiveScope(q.getActiveScope.get(scopeId)),
      }
    })
  }

  function openReadOnlyView() {
    ensureOpen()
    return Object.freeze({
      isReadOnly: true,
      dbPath: filename,
      readActiveRevision,
      getRevision,
      listRevisions,
      getDraft,
      listDrafts,
      listScopes,
      listAuditLog,
      getLatestRevision,
    })
  }

  function close() {
    if (readOnlyCallbackDepth > 0) {
      throw lifecycleError('ONTOLOGY_DRAFT_READ_ONLY', 'User callback cannot close the store during an active operation')
    }
    if (closed) return
    closed = true
    if (!readOnly && filename !== ':memory:') {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* ignore on close */ }
    }
    db.close()
  }

  return Object.freeze({
    dbPath: filename,
    isReadOnly: readOnly,
    readActiveRevision,
    getRevision,
    listRevisions,
    getDraft,
    listDrafts,
    listScopes,
    listAuditLog,
    getLatestRevision,
    openReadOnlyView,
    createDraft,
    updateDraft,
    validateDraft,
    promoteDraft,
    activateScope,
    rollbackScope,
    close,
  })
}
