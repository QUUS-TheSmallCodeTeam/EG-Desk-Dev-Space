import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hasSymlinkAncestorSync, isOwnedAndPrivate, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

const VERSION = 5
const MAX_RECORD_BYTES = 16 * 1024 * 1024
const MAX_IMPORT_BYTES = 64 * 1024 * 1024
const TERMINAL_RUN = new Set(['completed', 'failed', 'interrupted', 'cancelled'])
const TERMINAL_MESSAGE = new Set(['complete', 'final', 'interrupted', 'error'])
export const PRIVATE_KEYS = new Set([
  'reasoning', 'rawreasoning', 'rawmodelreasoning', 'hiddenreasoning', 'reasoningcontent',
  'credential', 'credentials', 'cookie', 'cookies', 'setcookie',
  'authorization', 'authpayload', 'authtoken', 'accesstoken',
  'refreshtoken', 'sessiontoken', 'apikey', 'privatekey', 'secret',
  'password', 'passphrase', 'clientsecret', 'systemprompt',
  'privateprojectorigin', 'startcwd', 'fsidentity',
])

function fail(code, message, httpStatus = 400, cause) {
  throw Object.assign(new Error(message, cause ? { cause } : undefined), { code, httpStatus })
}
const digest = value => createHash('sha256').update(value).digest('hex')
const hash = value => digest(JSON.stringify(value))
const own = (object, key) => Object.hasOwn(object, key)
export const ROOM_MEMBER_KINDS = Object.freeze(['user', 'agent'])
export const ROOM_MEMBER_ROLES = Object.freeze(['owner', 'admin', 'member'])
export const MAX_ROOM_MEMBERS = 64
const MEMBER_LABEL_CHARS = 80
// Same rule as the profile store's Agent profile IDs (egdesk-profile-store.mjs PROFILE_ID).
const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/
const LINE_BAD = /[\u0000-\u001f\u007f\u2028\u2029]/

function shape(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    fail('INVALID_CHAT_RECORD', 'Unexpected chat storage field')
  }
}
function identifier(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || value.includes('\0')) fail('INVALID_CHAT_RECORD', `${name} must be a non-empty identifier`)
  return value
}
const optionalIdentifier = (value, name) => (value === null || value === undefined ? null : identifier(value, name))
function time(value, name = 'ts') {
  if (!Number.isSafeInteger(value) || value < 0) fail('INVALID_CHAT_RECORD', `${name} must be a millisecond timestamp`)
  return value
}
function refList(value) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 10000) fail('INVALID_CHAT_RECORD', 'References must be an array of IDs')
  return [...new Set(value.map(item => identifier(item, 'reference')))].sort()
}
function references(input = {}) {
  const sourceRefs = Array.isArray(input.sourceRefs) ? input.sourceRefs : []
  const artifacts = Array.isArray(input.artifacts) ? input.artifacts : []
  const messages = Array.isArray(input.messages) ? input.messages : []
  const activities = Array.isArray(input.activities) ? input.activities : []
  const nestedSources = [...messages, ...activities].flatMap(item => [
    ...(Array.isArray(item?.sourceRefs) ? item.sourceRefs : []),
    ...(Array.isArray(item?.detail?.sourceRefs) ? item.detail.sourceRefs : []),
  ])
  return {
    context: refList([
      ...refList(input.contextRefs), ...refList(input.contextSnapshotIds),
      ...refList(input.context?.contextSnapshotIds),
      ...[...sourceRefs, ...nestedSources].map(ref => ref?.packetId ?? ref?.snapshotId).filter(Boolean),
    ]),
    artifact: refList([...refList(input.artifactRefs), ...artifacts.map(item => item?.id).filter(Boolean)]),
    board: refList(input.boardRefs),
  }
}
function combineReferences(...values) {
  const parts = values.filter(Boolean).map(references)
  return Object.fromEntries(['context', 'artifact', 'board'].map(type => [type, [...new Set(parts.flatMap(part => part[type]))].sort()]))
}
function safeSlice(text, limit) {
  if (typeof text !== 'string') return ''
  if (limit === Infinity || limit === undefined) return text
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return ''
  if (limit >= text.length) return text
  let end = Math.trunc(limit)
  if (end > 0 && end < text.length) {
    const hi = text.charCodeAt(end - 1), lo = text.charCodeAt(end)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end--
  }
  return text.slice(0, end)
}
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function publicJson(value, name = 'public record', maxBytes = MAX_RECORD_BYTES) {
  const seen = new Set()
  function visit(part, depth) {
    if (depth > 64) fail('INVALID_CHAT_RECORD', `${name} is too deeply nested`)
    if (part === null || typeof part === 'boolean' || typeof part === 'string' || (typeof part === 'number' && Number.isFinite(part))) return
    if (typeof part !== 'object' || seen.has(part)) fail('INVALID_CHAT_RECORD', `${name} must be finite JSON data`)
    seen.add(part)
    if (Array.isArray(part)) {
      for (const item of part) visit(item, depth + 1)
    } else {
      for (const [key, child] of Object.entries(part)) {
        if (UNSAFE_KEYS.has(key)) fail('INVALID_CHAT_RECORD', `${name} contains an unsafe key: ${key}`)
        if (PRIVATE_KEYS.has(key.toLowerCase().replace(/[_-]/g, ''))) fail('PRIVATE_CHAT_PAYLOAD', `${name} contains a private field: ${key}`)
        visit(child, depth + 1)
      }
    }
    seen.delete(part)
  }
  visit(value, 0)
  const serialized = JSON.stringify(value, (_k, v) => (typeof v === 'string' && !v.isWellFormed() ? v.toWellFormed() : v))
  if (typeof serialized !== 'string') fail('INVALID_CHAT_RECORD', `${name} must be finite JSON data`)
  if (Buffer.byteLength(serialized) > maxBytes) fail('CHAT_PAYLOAD_TOO_LARGE', `${name} exceeds the storage limit; nothing was written`, 413)
  // Re-verify the serialized output so prototype/non-enumerable toJSON() or mutating getters cannot bypass PRIVATE_KEYS or depth limits.
  visit(JSON.parse(serialized), 0)
  return serialized
}
function parse(value) {
  try { return JSON.parse(value) } catch (error) { fail('STORE_CORRUPT', 'Saved chat data is unreadable; database was not reset', 500, error) }
}
function coverage(value) {
  const result = value ?? { scope: 'egdesk-local', status: 'unknown', reasons: [], nativeHistoryComplete: null }
  shape(result, ['scope', 'status', 'reasons', 'nativeHistoryComplete'])
  if (result.scope !== 'egdesk-local' || !['complete', 'partial', 'unknown'].includes(result.status) || !Array.isArray(result.reasons) || result.reasons.some(reason => typeof reason !== 'string') || ![true, false, null].includes(result.nativeHistoryComplete)) {
    fail('INVALID_CHAT_RECORD', 'Invalid local chat coverage')
  }
  publicJson(result, 'coverage')
  return result
}
// CHAT-09 session kind, read from the conversation's first native binding
// event (no schema change): stateless = started without saved native history;
// forkedFrom = the native conversation (and turn) it was branched from.
function bindingSession(row, details) {
  if (!details || details.conversationId !== row.conversation_id) return { stateless: false, forkedFrom: null }
  const from = details.forkedFrom
  const id = value => typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : null
  return {
    stateless: details.stateless === true,
    forkedFrom: from && typeof from === 'object' && !Array.isArray(from) && id(from.conversationId)
      ? { conversationId: from.conversationId, turnId: id(from.turnId), clientThreadId: id(from.clientThreadId) }
      : null,
  }
}
function thread(row, session = { stateless: false, forkedFrom: null }) {
  if (!row) return null
  return {
    localConversationId: row.local_conversation_id, clientThreadId: row.client_thread_id,
    conversationId: row.conversation_id, title: row.title, createdAt: row.created_at,
    updatedAt: row.updated_at, coverage: parse(row.coverage_json),
    // null until the first send binds the conversation to an engine.
    engineId: row.engine_id ?? null, engineProfileId: row.engine_profile_id ?? null,
    stateless: session.stateless, forkedFrom: session.forkedFrom,
    // CHAT-01: the Agent picked for this room (not the engine account slot above).
    agent: row.agent_profile_id ? { profileId: row.agent_profile_id, revision: row.agent_profile_revision ?? null, setAt: row.agent_set_at ?? null } : null,
  }
}

// ── Room members (CHAT-10): objects, never name strings or name-keyed maps ──

function memberLabel(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') fail('INVALID_CHAT_RECORD', 'Member label must be text')
  const text = value.toWellFormed().normalize('NFC').trim()
  if (!text || Array.from(text).length > MEMBER_LABEL_CHARS || LINE_BAD.test(text)) fail('INVALID_CHAT_RECORD', `Member label must be a single line of 1–${MEMBER_LABEL_CHARS} characters`)
  return text
}
/**
 * One room member, checked. kind 'user' is the person (one per room, default
 * role owner); kind 'agent' names an Agent profile by profileId (default role
 * member). An earlier name that is not linked to an Agent yet is kept as an
 * Agent member with a label only. memberKey is derived, never chosen:
 * 'user', 'agent:<profileId>' or 'legacy:<hash of label>'. addedAt stays
 * undefined when not given (the writer keeps the saved time or uses now).
 */
function normalizeMember(input) {
  shape(input, ['memberKey', 'kind', 'profileId', 'role', 'addedAt', 'label'])
  const kind = input.kind ?? (input.profileId ? 'agent' : undefined)
  if (!ROOM_MEMBER_KINDS.includes(kind)) fail('INVALID_CHAT_RECORD', 'Member kind must be user or agent')
  let profileId = null
  if (input.profileId !== undefined && input.profileId !== null) {
    if (kind === 'user') fail('INVALID_CHAT_RECORD', 'The person is not an Agent profile')
    if (typeof input.profileId !== 'string' || !PROFILE_ID.test(input.profileId)) fail('INVALID_CHAT_RECORD', 'Member profileId must be an Agent profile ID')
    profileId = input.profileId
  }
  const label = memberLabel(input.label)
  if (kind === 'agent' && !profileId && !label) fail('INVALID_CHAT_RECORD', 'An Agent member needs a profileId (or, for an earlier name, a label)')
  const role = input.role ?? (kind === 'user' ? 'owner' : 'member')
  if (!ROOM_MEMBER_ROLES.includes(role)) fail('INVALID_CHAT_RECORD', 'Member role must be owner, admin or member')
  const addedAt = input.addedAt === undefined ? undefined : time(input.addedAt, 'addedAt')
  const memberKey = kind === 'user' ? 'user' : profileId ? `agent:${profileId}` : `legacy:${digest(label).slice(0, 32)}`
  if (input.memberKey !== undefined && input.memberKey !== memberKey) fail('INVALID_CHAT_RECORD', 'memberKey does not match the member')
  return { memberKey, kind, profileId, role, addedAt, label }
}
/** The memberKey a member input would be saved under. */
export function roomMemberKey(member) {
  return normalizeMember(member).memberKey
}
/**
 * Earlier screens kept room members as names ('나', '디자인 리뷰어') with roles
 * in an object keyed by those names. This turns them into member inputs for
 * setRoomMembers: selfName becomes the person, resolveProfileId(name) links a
 * name to an Agent profile (null when it cannot), and an unlinked name stays
 * a label-only Agent member. Two names linked to one profile become one
 * member. Pure; nothing is saved and the inputs are not changed.
 */
export function roomMembersFromLegacy({ participants, participantRoles, selfName = '나', resolveProfileId = () => null, addedAt } = {}) {
  const clean = name => typeof name === 'string' ? Array.from(name.normalize('NFC').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim()).slice(0, MEMBER_LABEL_CHARS).join('').trim() : ''
  const roles = participantRoles && typeof participantRoles === 'object' && !Array.isArray(participantRoles) ? participantRoles : {}
  const normalizedRoles = new Map()
  for (const [rawKey, roleValue] of Object.entries(roles)) {
    const key = clean(rawKey)
    if (key && !normalizedRoles.has(key)) normalizedRoles.set(key, roleValue)
  }
  const members = [], keys = new Set()
  for (const raw of Array.isArray(participants) ? participants : []) {
    const name = clean(raw)
    if (!name) continue
    const given = typeof raw === 'string' && own(roles, raw) ? roles[raw] : normalizedRoles.get(name)
    const self = name === clean(selfName)
    const role = ROOM_MEMBER_ROLES.includes(given) ? given : self ? 'owner' : 'member'
    const resolved = self ? null : resolveProfileId(name)
    const member = self ? { kind: 'user', role }
      : typeof resolved === 'string' && PROFILE_ID.test(resolved) ? { kind: 'agent', profileId: resolved, role, label: name }
        : { kind: 'agent', role, label: name }
    if (addedAt !== undefined) member.addedAt = addedAt
    const key = roomMemberKey(member)
    if (keys.has(key)) continue
    keys.add(key)
    members.push(member)
  }
  return members
}
function savedEvent(row, db) {
  if (!row) return null
  const refs = { contextRefs: [], artifactRefs: [], boardRefs: [] }
  for (const ref of db.prepare('SELECT ref_type, ref_id FROM event_refs WHERE local_conversation_id=? AND seq=? ORDER BY ref_type, ref_id').all(row.local_conversation_id, row.seq)) {
    const key = `${ref.ref_type}Refs`
    if (!own(refs, key)) fail('STORE_CORRUPT', 'Saved chat data has an invalid reference type; database was not reset', 500)
    refs[key].push(ref.ref_id)
  }
  return {
    seq: row.seq, eventId: row.event_id, ts: row.ts, event: row.event,
    requestId: row.request_id, localRunId: row.local_run_id,
    localMessageId: row.local_message_id, runId: row.run_id,
    messageId: row.message_id, details: parse(row.details_json), ...refs,
  }
}
function request(row) {
  if (!row) return null
  return {
    requestId: row.request_id, fingerprint: row.fingerprint, status: row.status,
    outcome: row.outcome_json === null ? null : parse(row.outcome_json),
    localMessageId: row.local_message_id, acceptedAt: row.accepted_at,
    updatedAt: row.updated_at,
  }
}
function page(afterSeq, limit) {
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) fail('INVALID_CHAT_QUERY', 'Invalid page; limit must be 1–500')
}
function resultPage(rows, limit, property, convert = row => parse(row.public_json)) {
  const hasMore = rows.length > limit
  const selected = rows.slice(0, limit)
  return { [property]: selected.map(convert), nextCursor: hasMore ? selected.at(-1).last_seq ?? selected.at(-1).seq : null, hasMore }
}

const V1_TABLES = `
    CREATE TABLE threads (
      local_conversation_id TEXT PRIMARY KEY, client_thread_id TEXT NOT NULL UNIQUE,
      conversation_id TEXT, title TEXT, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0,
      coverage_json TEXT NOT NULL
    );
    CREATE INDEX threads_recent ON threads(updated_at DESC, client_thread_id);
    CREATE TABLE events (
      local_conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, event_key TEXT NOT NULL,
      event_hash TEXT NOT NULL, event_id TEXT NOT NULL, ts INTEGER NOT NULL,
      event TEXT NOT NULL, request_id TEXT, local_run_id TEXT, local_message_id TEXT,
      run_id TEXT, message_id TEXT, details_json TEXT NOT NULL,
      run_json TEXT, message_json TEXT,
      PRIMARY KEY(local_conversation_id, seq), UNIQUE(local_conversation_id, event_key),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE TABLE event_refs (
      local_conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, ref_type TEXT NOT NULL,
      ref_id TEXT NOT NULL, PRIMARY KEY(local_conversation_id, seq, ref_type, ref_id),
      FOREIGN KEY(local_conversation_id, seq) REFERENCES events(local_conversation_id, seq)
    );
    CREATE INDEX event_ref_lookup ON event_refs(local_conversation_id, ref_type, ref_id, seq);
    CREATE TABLE messages (
      local_conversation_id TEXT NOT NULL, local_message_id TEXT NOT NULL,
      local_run_id TEXT, request_id TEXT, message_id TEXT,
      first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL, public_json TEXT NOT NULL,
      PRIMARY KEY(local_conversation_id, local_message_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE INDEX messages_recent ON messages(local_conversation_id, last_seq);
    CREATE TABLE runs (
      local_conversation_id TEXT NOT NULL, local_run_id TEXT NOT NULL,
      request_id TEXT, run_id TEXT, first_seq INTEGER NOT NULL,
      last_seq INTEGER NOT NULL, public_json TEXT NOT NULL,
      PRIMARY KEY(local_conversation_id, local_run_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE INDEX runs_recent ON runs(local_conversation_id, last_seq);
    CREATE TABLE requests (
      local_conversation_id TEXT NOT NULL, request_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL, message_hash TEXT NOT NULL, local_message_id TEXT NOT NULL,
      status TEXT NOT NULL, outcome_json TEXT, accepted_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY(local_conversation_id, request_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE TABLE native_runs (
      local_conversation_id TEXT NOT NULL, local_run_id TEXT NOT NULL, run_id TEXT NOT NULL,
      PRIMARY KEY(local_conversation_id, local_run_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE TABLE native_messages (
      local_conversation_id TEXT NOT NULL, local_message_id TEXT NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY(local_conversation_id, local_message_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE TABLE imports (
      local_conversation_id TEXT NOT NULL, import_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY(local_conversation_id, import_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
`
const REQUIRED_TABLES = ['threads', 'events', 'event_refs', 'messages', 'runs', 'requests', 'native_runs', 'native_messages', 'imports']
const V3_TABLES = [...REQUIRED_TABLES, 'room_members']
// v2 only adds engine binding columns. Every v1 conversation and run was Codex;
// a thread without a native conversation was never sent and stays unbound.
const V2_UPGRADE = `
    ALTER TABLE threads ADD COLUMN engine_id TEXT;
    ALTER TABLE threads ADD COLUMN engine_profile_id TEXT;
    ALTER TABLE threads ADD COLUMN engine_bound_at INTEGER;
    UPDATE threads SET engine_id = 'codex', engine_profile_id = 'codex-default' WHERE conversation_id IS NOT NULL;
    ALTER TABLE runs ADD COLUMN engine_id TEXT;
    ALTER TABLE runs ADD COLUMN engine_version TEXT;
    ALTER TABLE runs ADD COLUMN engine_profile_id TEXT;
    UPDATE runs SET engine_id = 'codex' WHERE engine_id IS NULL;
    CREATE INDEX threads_engine ON threads(engine_id, updated_at DESC);
`
const V2_COLUMNS = { threads: ['engine_id', 'engine_profile_id', 'engine_bound_at'], runs: ['engine_id', 'engine_version', 'engine_profile_id'] }
// v3 (CHAT-01, CHAT-10) adds the Agent picked for each room (profileId and the
// profile revision it was picked at) and room members as objects. Additive
// only: every v2 call answers as before, threads gain an agent field.
const V3_UPGRADE = `
    ALTER TABLE threads ADD COLUMN agent_profile_id TEXT;
    ALTER TABLE threads ADD COLUMN agent_profile_revision INTEGER;
    ALTER TABLE threads ADD COLUMN agent_set_at INTEGER;
    CREATE TABLE room_members (
      local_conversation_id TEXT NOT NULL, member_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('user','agent')),
      profile_id TEXT, label TEXT,
      role TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
      added_at INTEGER NOT NULL, position INTEGER NOT NULL,
      PRIMARY KEY(local_conversation_id, member_key),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
    CREATE INDEX room_members_profile ON room_members(profile_id);
`
const V3_COLUMNS = { threads: [...V2_COLUMNS.threads, 'agent_profile_id', 'agent_profile_revision', 'agent_set_at'], runs: V2_COLUMNS.runs }
// Server-only provenance. Never projected into events, runs, imports or exports.
// No project foreign key: changing/detaching a project cannot rewrite history.
const V4_UPGRADE = `
    CREATE TABLE run_project_origins (
      local_conversation_id TEXT NOT NULL, local_run_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, run_id TEXT NOT NULL, private_json TEXT NOT NULL,
      PRIMARY KEY(local_conversation_id, local_run_id),
      UNIQUE(local_conversation_id, conversation_id, run_id),
      FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
    );
`
const V4_TABLES = [...V3_TABLES, 'run_project_origins']
const V4_COLUMNS = { ...V3_COLUMNS, run_project_origins: ['local_conversation_id', 'local_run_id', 'conversation_id', 'run_id', 'private_json'] }

// Scope-only metadata; no draft, consent generation or classifier output.
const V5_UPGRADE = `
    CREATE TABLE topic_answer_guards (
      local_conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, run_id TEXT,
      PRIMARY KEY(local_conversation_id, request_id), UNIQUE(local_conversation_id, run_id),
      FOREIGN KEY(local_conversation_id, request_id) REFERENCES requests(local_conversation_id, request_id)
    );
`
const V5_TABLES = [...V4_TABLES, 'topic_answer_guards']
const V5_COLUMNS = { ...V4_COLUMNS, topic_answer_guards: ['local_conversation_id', 'request_id', 'run_id'] }

// Older builds refuse a newer file (closed, never reset), so the exact data is
// kept beside it first. VACUUM INTO writes one consistent copy, WAL included,
// into a new private file; nothing is migrated unless the copy completed.
function backupVersion(db, filename, version) {
  const target = `${filename}.v${version}.bak`
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    closeSync(openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW || 0), 0o600))
    db.prepare('VACUUM INTO ?').run(temporary)
    const info = lstatSync(temporary)
    if (!info.isFile() || info.isSymbolicLink() || !isOwnedAndPrivate(temporary, info, 0o077)) throw new Error('Backup is not private')
    renameSync(temporary, target)
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* Keep original error. */ }
    fail('STORE_MIGRATION_FAILED', 'Chat history backup failed; the database was kept unchanged', 500, error)
  }
}

// The deleted conversation's rows also go from every upgrade backup this store kept (backupVersion: <file>.v<n>.bak). The backups stay;
// only that conversation's rows go, from the tables the backup has, children first, overwritten (secure_delete), and the copy is rewritten
// without free pages (VACUUM). Owner decision, L2 c18.
const CONVERSATION_TABLES = ['event_refs', 'topic_answer_guards', 'events', 'messages', 'runs', 'run_project_origins', 'native_runs', 'native_messages', 'imports', 'room_members', 'requests', 'threads']
const BACKUP_CONVERSATION_TABLES = [...CONVERSATION_TABLES, 'room_account_segments']
const BACKUP_VERSIONS = [1, 2, 3, 4]
function scrubBackups(filename, clientThreadId, localConversationId) {
  const out = []
  for (const version of BACKUP_VERSIONS) {
    const backup = `${filename}.v${version}.bak`
    let info
    try { info = lstatSync(backup) } catch { continue }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(backup, info, 0o077)
      || !['-wal', '-shm', '-journal'].every(suffix => isPrivateSqliteFile(`${backup}${suffix}`, { ephemeral: true }))) {
      out.push({ version, scrubbed: false, reason: 'not_private' }); continue
    }
    let copy
    try {
      copy = new DatabaseSync(backup)
      copy.exec('PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;')
      copy.exec('BEGIN IMMEDIATE')
      let rows = 0
      try {
        const present = new Set(copy.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
        const row = present.has('threads') ? copy.prepare('SELECT local_conversation_id FROM threads WHERE client_thread_id=?').get(clientThreadId) : null
        // A zero-row retry still scrubs a retained backup. A known generation
        // must match both keys in this copy, under this copy's write lock.
        if (row && (localConversationId === null || row.local_conversation_id === localConversationId)) {
          for (const table of BACKUP_CONVERSATION_TABLES) if (present.has(table)) rows += Number(copy.prepare(`DELETE FROM ${table} WHERE local_conversation_id=?`).run(row.local_conversation_id).changes)
        }
        copy.exec('COMMIT')
      } catch (error) { try { copy.exec('ROLLBACK') } catch { /* keep the error */ } throw error }
      // Rewrite the copy without free pages, so nothing of the deleted rows stays in the file (schema and user_version are kept).
      if (rows) copy.exec('VACUUM')
      out.push({ version, scrubbed: true, rows })
    } catch { out.push({ version, scrubbed: false, reason: 'failed' }) }
    finally { try { copy?.close() } catch { /* ignore */ } }
  }
  return out
}

function initialize(db, filename) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
  if (enableSqliteWalMode(db) !== 'wal') fail('STORE_OPEN_FAILED', 'WAL could not be enabled', 500)
  db.exec('PRAGMA synchronous=FULL;')
  if (db.prepare('PRAGMA synchronous').get().synchronous !== 2) fail('STORE_OPEN_FAILED', 'FULL durability could not be enabled', 500)
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') fail('STORE_CORRUPT', 'Chat database failed integrity check; database was not reset', 500)
  const tablesPresent = (required = REQUIRED_TABLES) => {
    const found = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
    return required.every(name => found.has(name))
  }
  const columnsPresent = columns => Object.entries(columns).every(([table, names]) => {
    const found = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name))
    return names.every(name => found.has(name))
  })
  const requireCurrent = () => {
    if (!tablesPresent(V5_TABLES) || !columnsPresent(V5_COLUMNS)) fail('STORE_CORRUPT', 'Chat schema is incomplete; database was not reset', 500)
  }
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version === VERSION) {
    requireCurrent()
    return
  }
  if ([1, 2, 3, 4].includes(version)) {
    if (!tablesPresent(version === 4 ? V4_TABLES : version === 3 ? V3_TABLES : REQUIRED_TABLES) || (version >= 2 && !columnsPresent(version === 4 ? V4_COLUMNS : version === 3 ? V3_COLUMNS : V2_COLUMNS))) fail('STORE_CORRUPT', 'Chat schema is incomplete; database was not reset', 500)
    backupVersion(db, filename, version)
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = db.prepare('PRAGMA user_version').get().user_version
      if (current === VERSION) {
        db.exec('COMMIT')
        requireCurrent()
        return
      }
      if (![1, 2, 3, 4].includes(current)) fail('UNSUPPORTED_STORE_VERSION', 'Existing chat database has an unsupported schema; database was not reset', 500)
      db.exec(`${current === 1 ? V2_UPGRADE : ''} ${current < 3 ? V3_UPGRADE : ''} ${current < 4 ? V4_UPGRADE : ''} ${V5_UPGRADE} PRAGMA user_version=${VERSION};`)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* Preserve original failure. */ }
      if (['STORE_CORRUPT', 'UNSUPPORTED_STORE_VERSION'].includes(error.code)) throw error
      fail('STORE_MIGRATION_FAILED', `Chat history could not be upgraded; the v${version} database was kept unchanged`, 500, error)
    }
    return
  }
  if (version !== 0) fail('UNSUPPORTED_STORE_VERSION', 'Existing chat database has an unsupported schema; database was not reset', 500)
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = db.prepare('PRAGMA user_version').get().user_version
    if (current === VERSION) {
      db.exec('COMMIT')
      requireCurrent()
      return
    }
    if (current !== 0 || db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get()) {
      fail('UNSUPPORTED_STORE_VERSION', 'Existing chat database has an unsupported schema; database was not reset', 500)
    }
    db.exec(`
      ${V1_TABLES}
      ${V2_UPGRADE}
      ${V3_UPGRADE}
      ${V4_UPGRADE}
      ${V5_UPGRADE}
      PRAGMA user_version=${VERSION};`)
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* Preserve original failure. */ }
    throw error
  }
}

/** Synchronous local-only event store. The caller admits public records before writing. */
export function openChatStore(options = {}) {
  const { dataDir, ownerScope } = options && typeof options === 'object' ? options : {}
  if (typeof dataDir !== 'string' || !dataDir || !path.isAbsolute(dataDir) || dataDir.includes('\0') || typeof ownerScope !== 'string' || !ownerScope.trim() || ownerScope.length > 512 || ownerScope.includes('\0')) fail('INVALID_STORE_SCOPE', 'Absolute dataDir and local desktop/profile ownerScope are required')
  const targetDir = path.resolve(dataDir)
  if (hasSymlinkAncestorSync(targetDir)) fail('INVALID_STORE_SCOPE', 'Chat directory must be private and not a symlink')
  let existing = null
  try { existing = lstatSync(targetDir) } catch (error) { if (error?.code !== 'ENOENT') fail('INVALID_STORE_SCOPE', 'Chat directory must be private and not a symlink') }
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) fail('INVALID_STORE_SCOPE', 'Chat directory must be private and not a symlink')
  if (!existing) {
    mkdirSync(targetDir, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(targetDir)) fail('INVALID_STORE_SCOPE', 'Chat directory must be private and not a symlink')
  }
  const stat = lstatSync(targetDir)
  // Resolve parent aliases (for example macOS /var) but reject a linked store itself.
  const canonical = realpathSync.native(targetDir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || !isOwnedAndPrivate(canonical, stat, 0o077)) fail('INVALID_STORE_SCOPE', 'Chat directory must be private and not a symlink')
  const filename = path.join(canonical, `chat-${digest(ownerScope)}.sqlite`)
  const privateDatabase = info => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && isOwnedAndPrivate(filename, info, 0o077)
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${filename}${suffix}`, { ephemeral: suffix !== '' })) {
      fail('INVALID_STORE_SCOPE', 'Chat database must be a private, unlinked regular file')
    }
  }
  const descriptor = openSync(filename, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600)
  closeSync(descriptor)
  // Windows ignores POSIX modes; inherited DACLs must actually be private.
  // Reject an unsafe existing file rather than changing its permissions in place.
  if (!privateDatabase(lstatSync(filename))) fail('INVALID_STORE_SCOPE', 'Chat database must be a private, unlinked regular file')
  let db
  try { db = new DatabaseSync(filename); initialize(db, filename) }
  catch (error) {
    try { db?.close() } catch { /* Keep original error. */ }
    if (['STORE_CORRUPT', 'UNSUPPORTED_STORE_VERSION', 'STORE_OPEN_FAILED', 'STORE_MIGRATION_FAILED'].includes(error.code)) throw error
    fail('STORE_OPEN_FAILED', 'Chat database could not be opened; database was not reset', 500, error)
  }

  const q = {
    thread: db.prepare('SELECT * FROM threads WHERE client_thread_id=?'),
    event: db.prepare('SELECT * FROM events WHERE local_conversation_id=? AND event_key=?'),
    eventSeq: db.prepare('SELECT * FROM events WHERE local_conversation_id=? AND seq=?'),
    message: db.prepare('SELECT * FROM messages WHERE local_conversation_id=? AND local_message_id=?'),
    run: db.prepare('SELECT * FROM runs WHERE local_conversation_id=? AND local_run_id=?'),
    request: db.prepare('SELECT * FROM requests WHERE local_conversation_id=? AND request_id=?'),
    // The binding is among a conversation's first events; seq order stops there.
    // the binding of the room's CURRENT native thread (a room continued on another account has an earlier one: L1 c21)
    binding: db.prepare("SELECT details_json FROM events WHERE local_conversation_id=? AND event='native.thread.bound' AND json_extract(details_json, '$.conversationId')=? ORDER BY seq LIMIT 1"),
    native: db.prepare('SELECT * FROM threads WHERE conversation_id=? LIMIT 2'),
  }
  const publicThread = row => {
    if (!row) return null
    const binding = row.conversation_id ? q.binding.get(row.local_conversation_id, row.conversation_id) : null
    return thread(row, bindingSession(row, binding ? parse(binding.details_json) : null))
  }
  let closed = false
  const ensureOpen = () => { if (closed) fail('STORE_CLOSED', 'Chat store is closed', 500) }
  const requireThread = clientThreadId => {
    const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
    if (!row) fail('CONVERSATION_NOT_FOUND', 'Local conversation does not exist', 404)
    return row
  }
  const tx = action => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = action(); db.exec('COMMIT'); return result }
    catch (error) { try { db.exec('ROLLBACK') } catch { /* Preserve original failure. */ } throw error }
  }
  const insertRefs = (localId, seq, refs) => {
    const stmt = db.prepare('INSERT INTO event_refs VALUES (?, ?, ?, ?)')
    for (const [type, values] of Object.entries(refs)) for (const refId of values) stmt.run(localId, seq, type, refId)
  }
  const normalizedMessage = (message, localMessageId, localRunId, requestId, seq) => {
    const raw = publicJson(message, 'public message')
    const parsed = parse(raw)
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !['user', 'assistant'].includes(parsed.role) || typeof parsed.text !== 'string') fail('INVALID_CHAT_RECORD', 'A public user/assistant message with exact text is required')
    if (own(parsed, 'localMessageId') && parsed.localMessageId !== localMessageId) fail('MESSAGE_CONFLICT', 'Public message local ID disagrees with storage ID', 409)
    return { ...parsed, localMessageId, localRunId, requestId, seq }
  }
  const priorEventTs = (localId, seq) => q.eventSeq.get(localId, seq)?.ts ?? -1
  const projectMessage = (localId, seq, localMessageId, localRunId, requestId, message) => {
    const existing = q.message.get(localId, localMessageId)
    const projected = normalizedMessage(message, localMessageId, localRunId, requestId, seq)
    if (existing?.local_run_id && localRunId && existing.local_run_id !== localRunId) fail('MESSAGE_CONFLICT', 'Local message moved to a different run', 409)
    if (existing) {
      const prior = parse(existing.public_json)
      if (priorEventTs(localId, existing.last_seq) > priorEventTs(localId, seq) ||
          (TERMINAL_MESSAGE.has(prior.status) && !TERMINAL_MESSAGE.has(projected.status)) ||
          (prior.completionConfirmed === true && projected.completionConfirmed !== true && projected.role === 'assistant')) return prior
    }
    // Public message.id/messageId may be a pre-dispatch UI ID. Only an explicit
    // bindNative call establishes the native mapping.
    const bound = db.prepare('SELECT message_id FROM native_messages WHERE local_conversation_id=? AND local_message_id=?').get(localId, localMessageId)
    const messageId = bound?.message_id ?? null
    const payload = publicJson(projected, 'saved message')
    if (existing) db.prepare('UPDATE messages SET local_run_id=?, request_id=?, message_id=?, last_seq=?, public_json=? WHERE local_conversation_id=? AND local_message_id=?').run(localRunId ?? existing.local_run_id, requestId ?? existing.request_id, messageId ?? existing.message_id, seq, payload, localId, localMessageId)
    else db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(localId, localMessageId, localRunId, requestId, messageId, seq, seq, payload)
    return projected
  }
  const projectRun = (localId, seq, localRunId, requestId, run) => {
    const parsed = parse(publicJson(run, 'public v2 run'))
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !Array.isArray(parsed.messages)) fail('INVALID_CHAT_RECORD', 'Run checkpoint requires the full public v2 run including messages')
    if (own(parsed, 'localRunId') && parsed.localRunId !== localRunId) fail('RUN_CONFLICT', 'Public run local ID disagrees with storage ID', 409)
    const existing = q.run.get(localId, localRunId)
    const runId = typeof parsed.runId === 'string' ? parsed.runId : null
    if (existing && existing.run_id && runId && existing.run_id !== runId) fail('RUN_CONFLICT', 'Local run identity changed', 409)
    if (existing) {
      const prior = parse(existing.public_json)
      if (priorEventTs(localId, existing.last_seq) > priorEventTs(localId, seq) ||
          (TERMINAL_RUN.has(prior.status) && !TERMINAL_RUN.has(parsed.status))) return null
    }
    const projected = { ...parsed, localRunId, requestId: requestId ?? parsed.requestId ?? existing?.request_id ?? null, firstSeq: existing?.first_seq ?? seq, lastSeq: seq }
    const payload = publicJson(projected, 'saved run')
    // run.engine stays canonical in public_json; columns are an index copy.
    const engineText = (value, limit) => typeof value === 'string' && value && value.length <= limit ? value : null
    const engine = [engineText(parsed.engine?.id, 64), engineText(parsed.engine?.version, 64), engineText(parsed.engine?.engineProfileId, 512)]
    if (existing) db.prepare('UPDATE runs SET request_id=?, run_id=?, last_seq=?, public_json=?, engine_id=COALESCE(?, engine_id), engine_version=COALESCE(?, engine_version), engine_profile_id=COALESCE(?, engine_profile_id) WHERE local_conversation_id=? AND local_run_id=?').run(projected.requestId, runId ?? existing.run_id, seq, payload, ...engine, localId, localRunId)
    else db.prepare('INSERT INTO runs (local_conversation_id, local_run_id, request_id, run_id, first_seq, last_seq, public_json, engine_id, engine_version, engine_profile_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(localId, localRunId, projected.requestId, runId, seq, seq, payload, ...engine)
    return projected
  }
  function appendCore(row, value) {
    const { eventKey, ts, event, requestId = null, localRunId = null, localMessageId = null, runId = null, messageId = null, details = {}, runCheckpoint = null, message = null, refs = references(), project = true } = value
    const localId = row.local_conversation_id
    const publicDetails = message !== null ? { ...details, message } : runCheckpoint !== null ? { ...details, run: runCheckpoint } : details
    const canonical = { eventKey, ts, event, requestId, localRunId, localMessageId, runId, messageId, details: publicDetails, runCheckpoint, message, refs }
    const eventHash = hash(canonical)
    const prior = q.event.get(localId, eventKey)
    if (prior) {
      if (prior.event_hash !== eventHash) fail('EVENT_CONFLICT', 'Event key was replayed with different payload', 409)
      return { record: savedEvent(prior, db), inserted: false, checkpointProjected: false }
    }
    const seq = db.prepare('SELECT last_seq FROM threads WHERE local_conversation_id=?').get(localId).last_seq + 1
    const eventId = `evt-${digest(`${localId}\0${eventKey}`).slice(0, 32)}`
    db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      localId, seq, eventKey, eventHash, eventId, ts, event, requestId,
      localRunId, localMessageId, runId, messageId, publicJson(publicDetails, 'public event details'),
      runCheckpoint === null ? null : publicJson(runCheckpoint, 'public run checkpoint'),
      message === null ? null : publicJson(message, 'public message'),
    )
    insertRefs(localId, seq, refs)
    const checkpointProjected = runCheckpoint !== null && project ? projectRun(localId, seq, localRunId, requestId, runCheckpoint) !== null : false
    if (message !== null && project) projectMessage(localId, seq, localMessageId, localRunId, requestId, message)
    db.prepare('UPDATE threads SET last_seq=?, updated_at=MAX(updated_at, ?) WHERE local_conversation_id=?').run(seq, ts, localId)
    return { record: savedEvent(q.eventSeq.get(localId, seq), db), inserted: true, checkpointProjected }
  }
  function checkpointMessages(row, eventKey, ts, localRunId, requestId, runCheckpoint, project = true) {
    const messages = runCheckpoint.messages
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      if (!message || typeof message !== 'object' || Array.isArray(message)) fail('INVALID_CHAT_RECORD', 'Checkpoint message must be a public object')
      const nativeKey = typeof message.id === 'string' ? message.id : typeof message.messageId === 'string' ? message.messageId : String(index)
      const localMessageId = message.localMessageId === undefined || message.localMessageId === null
        ? `lm-${digest(`${localRunId}\0${nativeKey}`).slice(0, 32)}`
        : identifier(message.localMessageId, 'localMessageId')
      const messageId = typeof message.messageId === 'string' && message.messageId.trim() && message.messageId.length <= 512 && !message.messageId.includes('\0') ? message.messageId : null
      appendCore(row, { eventKey: `${eventKey}:message:${index}`, ts, event: 'message.checkpoint', requestId, localRunId, localMessageId, runId: optionalIdentifier(runCheckpoint.runId, 'runId'), messageId, details: {}, message, refs: references(message), project })
    }
  }
  function create(input) {
    shape(input, ['clientThreadId', 'localConversationId', 'title', 'createdAt', 'coverage'])
    const clientThreadId = identifier(input.clientThreadId, 'clientThreadId')
    const existing = q.thread.get(clientThreadId)
    if (existing) {
      if ((input.localConversationId !== undefined && input.localConversationId !== existing.local_conversation_id) || (input.title !== undefined && input.title !== existing.title) || (input.createdAt !== undefined && input.createdAt !== existing.created_at) || (input.coverage !== undefined && publicJson(coverage(input.coverage)) !== existing.coverage_json)) fail('CONVERSATION_CONFLICT', 'Conversation identity was replayed with different content', 409)
      return publicThread(existing)
    }
    const localConversationId = identifier(input.localConversationId ?? randomUUID(), 'localConversationId')
    if (db.prepare('SELECT 1 FROM threads WHERE local_conversation_id=?').get(localConversationId)) fail('CONVERSATION_CONFLICT', 'localConversationId already belongs to another conversation', 409)
    const createdAt = time(input.createdAt ?? Date.now(), 'createdAt')
    const title = input.title === undefined ? null : input.title
    if (title !== null && (typeof title !== 'string' || title.length > 1000)) fail('INVALID_CHAT_RECORD', 'Invalid conversation title')
    db.prepare('INSERT INTO threads (local_conversation_id, client_thread_id, conversation_id, title, created_at, updated_at, last_seq, coverage_json) VALUES (?, ?, NULL, ?, ?, ?, 0, ?)').run(localConversationId, clientThreadId, title, createdAt, createdAt, publicJson(coverage(input.coverage)))
    return publicThread(q.thread.get(clientThreadId))
  }
  function bind(row, input) {
    const localId = row.local_conversation_id
    // A conversation is locked to the engine (and engine account slot) of its
    // first send; another engine continues only in a new conversation.
    if (input.engineId !== undefined || input.engineProfileId !== undefined) {
      const engineId = identifier(input.engineId, 'engineId')
      const engineProfileId = input.engineProfileId === undefined ? null : identifier(input.engineProfileId, 'engineProfileId')
      if ((row.engine_id && row.engine_id !== engineId) || (engineProfileId && row.engine_profile_id && row.engine_profile_id !== engineProfileId)) fail('ENGINE_MAPPING_CONFLICT', 'Local conversation is bound to a different engine', 409)
      if (!row.engine_id) db.prepare('UPDATE threads SET engine_id=?, engine_profile_id=?, engine_bound_at=? WHERE local_conversation_id=?').run(engineId, engineProfileId, Date.now(), localId)
      else if (!row.engine_profile_id && engineProfileId) db.prepare('UPDATE threads SET engine_profile_id=? WHERE local_conversation_id=?').run(engineProfileId, localId)
    }
    if (input.conversationId !== undefined) {
      const nativeId = identifier(input.conversationId, 'conversationId')
      if (row.conversation_id && row.conversation_id !== nativeId) fail('NATIVE_MAPPING_CONFLICT', 'Local conversation already has a different native thread', 409)
      if (q.native.all(nativeId).some(owner => owner.local_conversation_id !== localId)) {
        fail('NATIVE_MAPPING_CONFLICT', 'Native thread already belongs to another local conversation', 409)
      }
      db.prepare('UPDATE threads SET conversation_id=? WHERE local_conversation_id=?').run(nativeId, localId)
    }
    for (const [localKey, nativeKey, table] of [['localRunId', 'runId', 'native_runs'], ['localMessageId', 'messageId', 'native_messages']]) {
      if (input[localKey] === undefined && input[nativeKey] === undefined) continue
      const localValue = identifier(input[localKey], localKey)
      const nativeValue = identifier(input[nativeKey], nativeKey)
      const existing = db.prepare(`SELECT ${nativeKey === 'runId' ? 'run_id' : 'message_id'} AS native_id FROM ${table} WHERE local_conversation_id=? AND ${nativeKey === 'runId' ? 'local_run_id' : 'local_message_id'}=?`).get(localId, localValue)
      if (existing && existing.native_id !== nativeValue) fail('NATIVE_MAPPING_CONFLICT', 'Local item already has a different native ID', 409)
      if (!existing) db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?)`).run(localId, localValue, nativeValue)
      const projected = nativeKey === 'runId' ? q.run.get(localId, localValue) : q.message.get(localId, localValue)
      if (projected && projected[nativeKey === 'runId' ? 'run_id' : 'message_id'] && projected[nativeKey === 'runId' ? 'run_id' : 'message_id'] !== nativeValue) fail('NATIVE_MAPPING_CONFLICT', 'Projected native ID disagrees with binding', 409)
      db.prepare(`UPDATE ${nativeKey === 'runId' ? 'runs' : 'messages'} SET ${nativeKey === 'runId' ? 'run_id' : 'message_id'}=? WHERE local_conversation_id=? AND ${nativeKey === 'runId' ? 'local_run_id' : 'local_message_id'}=?`).run(nativeValue, localId, localValue)
    }
    return { clientThreadId: row.client_thread_id, ...(input.conversationId !== undefined || row.conversation_id ? { conversationId: input.conversationId ?? row.conversation_id } : {}), ...(input.engineId !== undefined ? { engineId: input.engineId } : {}), ...(input.engineProfileId !== undefined ? { engineProfileId: input.engineProfileId } : {}), ...(input.localRunId !== undefined ? { localRunId: input.localRunId, runId: input.runId } : {}), ...(input.localMessageId !== undefined ? { localMessageId: input.localMessageId, messageId: input.messageId } : {}) }
  }
  function resolveLocalRunId(row, givenLocalRunId, nativeRunId, requestId, hasCheckpoint) {
    if (givenLocalRunId !== undefined) return identifier(givenLocalRunId, 'localRunId')
    if (!hasCheckpoint) return null
    const localId = row.local_conversation_id
    const matches = new Set()
    if (nativeRunId) {
      for (const found of db.prepare('SELECT local_run_id FROM native_runs WHERE local_conversation_id=? AND run_id=?').all(localId, nativeRunId)) matches.add(found.local_run_id)
      for (const found of db.prepare('SELECT local_run_id FROM runs WHERE local_conversation_id=? AND run_id=?').all(localId, nativeRunId)) matches.add(found.local_run_id)
    }
    if (requestId) for (const found of db.prepare('SELECT local_run_id FROM runs WHERE local_conversation_id=? AND request_id=?').all(localId, requestId)) matches.add(found.local_run_id)
    if (matches.size > 1) fail('LOCAL_RUN_ID_REQUIRED', 'Multiple local runs match; provide localRunId')
    if (matches.size === 1) return [...matches][0]
    if (nativeRunId) return `lr-${digest(`${localId}\0native:${nativeRunId}`).slice(0, 32)}`
    if (requestId) return `lr-${digest(`${localId}\0request:${requestId}`).slice(0, 32)}`
    fail('LOCAL_RUN_ID_REQUIRED', 'Checkpoint requires localRunId, native runId, or requestId')
  }

  function verifiedUtterance(store, args, maxChars, board = null) {
    ensureOpen()
    if (!args || typeof args !== 'object' || Array.isArray(args)) return null
    const { clientThreadId, conversationId, agentId, ownerHash, localMessageId, role, seq = null } = args
    const row = requireThread(clientThreadId), id = row.local_conversation_id
    // Round k (L87): a Board Thread speaker's thread is not a one-Agent DM; board = { roomClientThreadId, boardId } swaps the DM check for a per-run one below.
    if (!conversationId || typeof conversationId !== 'string' || row.conversation_id !== conversationId || (!board && row.agent_profile_id !== agentId) || !ownerHash ||
        !['user','assistant'].includes(role) || typeof localMessageId !== 'string' || !localMessageId || (!board && store.getNativeAudience(conversationId) !== agentId)) return null
    let claudeRun = false // Round m (L168): a Claude run's answer carries no phase (its one text item is the final answer)
    const message = q.message.get(id, localMessageId)
    if (!message?.request_id) return null
    const req = q.request.get(id, message.request_id), outcome = req && parse(req.outcome_json)
    if (!req || !outcome?.accepted || outcome.dispatchStatus !== 'confirmed' || outcome.conversationId !== conversationId ||
        outcome.accountIdentity?.ownerHash !== ownerHash || outcome.accountIdentity?.status !== 'verified' || !outcome.runId || !outcome.localRunId) return null
    const native = db.prepare('SELECT run_id FROM native_runs WHERE local_conversation_id=? AND local_run_id=?').get(id, outcome.localRunId)
    if (native?.run_id !== outcome.runId) return null
    if (board) {
      // The run that took this request must be this Agent's own run for this room (reason lead|mentioned), completed or running, never a stateless or forked one.
      const r = q.run.get(id, outcome.localRunId), run = r && parse(r.public_json)
      if (!run || run.runId !== outcome.runId || run.stateless || run.forkedFrom || run.board?.roomClientThreadId !== board.roomClientThreadId || run.board?.profileId !== agentId ||
          run.profileBinding?.profileId !== agentId || store.getRoomBoard(board.roomClientThreadId) !== board.boardId) return null
      claudeRun = board.claude === true && run.engine?.id === 'claude'
    }
    const m = parse(message.public_json)
    if (m.role !== role || typeof m.text !== 'string' || !m.text.trim() || m.text.length > maxChars || !m.text.isWellFormed()) return null
    let event, original
    if (role === 'user') {
      if (req.local_message_id !== localMessageId) return null
      event = q.event.get(id, 'request:' + message.request_id + ':accepted')
      if (event?.event !== 'message.accepted' || event.local_message_id !== localMessageId || event.ts !== req.accepted_at) return null
      original = parse(event.message_json)
    } else {
      if (message.local_run_id !== outcome.localRunId || (m.phase !== 'final_answer' && !(claudeRun && m.phase == null)) || m.status !== 'complete' || m.completionConfirmed !== true || m.projectionTruncated) return null
      if (!Number.isSafeInteger(seq) || seq <= 0) return null
      event = q.eventSeq.get(id, seq)
      if (!event || event.event !== 'message.completed' || event.local_run_id !== outcome.localRunId || event.run_id !== outcome.runId ||
          event.request_id !== req.request_id || event.local_message_id !== localMessageId) return null
      original = parse(event.details_json)
      if ((original.phase !== 'final_answer' && !(claudeRun && original.phase == null)) || original.status !== 'complete' || original.completionConfirmed !== true || original.projectionTruncated) return null
    }
    if ((seq !== null && seq !== event.seq) || original?.role !== role || original.text !== m.text || !Number.isSafeInteger(event.ts) || event.ts < 0) return null
    return { role, quote: original.text, seq: event.seq, spokenAt: event.ts, requestId: req.request_id, localRunId: outcome.localRunId, runId: outcome.runId }
  }

  // ── Room Agent and members (v3) ──
  const memberOf = row => ({ memberKey: row.member_key, kind: row.kind, profileId: row.profile_id, role: row.role, addedAt: row.added_at, label: row.label })
  const membersOf = localId => db.prepare('SELECT * FROM room_members WHERE local_conversation_id=? ORDER BY position, member_key').all(localId).map(memberOf)
  const roomAnswer = row => ({ clientThreadId: row.client_thread_id, members: membersOf(row.local_conversation_id) })
  const stamp = value => value === undefined ? Date.now() : time(value, 'ts')
  function checkedMembers(list) {
    if (!Array.isArray(list) || list.length > MAX_ROOM_MEMBERS) fail('INVALID_CHAT_RECORD', `members must be a list of at most ${MAX_ROOM_MEMBERS}`)
    const members = list.map(normalizeMember)
    if (new Set(members.map(member => member.memberKey)).size !== members.length) fail('INVALID_CHAT_RECORD', 'A member appears twice in one room')
    return members
  }
  // Replaces the room's member list in order; a member already in the room
  // keeps its saved addedAt unless a new one is given.
  const emptyRosterKey = 'board-roster:explicit-empty'
  function markEmptyRoster(row, ts) {
    if (!q.event.get(row.local_conversation_id, emptyRosterKey)) appendCore(row, { eventKey: emptyRosterKey, ts, event: 'board.roster_empty' })
  }
  function writeMembers(localId, members, ts) {
    const saved = new Map(db.prepare('SELECT member_key, added_at FROM room_members WHERE local_conversation_id=?').all(localId).map(row => [row.member_key, row.added_at]))
    db.prepare('DELETE FROM room_members WHERE local_conversation_id=?').run(localId)
    const insert = db.prepare('INSERT INTO room_members (local_conversation_id, member_key, kind, profile_id, label, role, added_at, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    members.forEach((member, index) => insert.run(localId, member.memberKey, member.kind, member.profileId, member.label, member.role, member.addedAt ?? saved.get(member.memberKey) ?? ts, index))
  }
  const hasRoomAccountSegments = () => Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='room_account_segments'").get())
  function recordTalkReceipt(row, eventKeyPrefix, event, details, rawTs) {
    const ts = stamp(rawTs)
    const eventKey = `${eventKeyPrefix}:${details.runId}`
    return tx(() => {
      const prior = q.event.get(row.local_conversation_id, eventKey)
      if (prior) return { ...parse(prior.details_json), inserted: false }
      appendCore(row, { eventKey, ts, event, details })
      return { ...details, inserted: true }
    })
  }
  function recordNativeTalkReceipt(input, keys, eventKeyPrefix, event, extraDetails = null) {
    ensureOpen(); shape(input, keys)
    const rows = q.native.all(identifier(input.conversationId, 'conversationId'))
    if (rows.length !== 1) return null
    const details = {
      runId: identifier(input.runId, 'runId'),
      answerId: optionalIdentifier(input.answerId, 'answerId'),
      ...(extraDetails ? extraDetails(input) : null),
      text: identifier(input.text, 'text'),
    }
    return recordTalkReceipt(rows[0], eventKeyPrefix, event, details, input.ts)
  }
  function recordThreadTalkReceipt(input, keys, actions, eventKeyPrefix, event, extraDetails) {
    ensureOpen(); shape(input, keys)
    const row = requireThread(input.clientThreadId)
    if (!actions.includes(input.action)) fail('INVALID_CHAT_RECORD', `action must be ${actions.slice(0, -1).join(', ')} or ${actions.at(-1)}`)
    const details = { runId: identifier(input.runId, 'runId'), answerId: optionalIdentifier(input.answerId, 'answerId'), action: input.action, ...extraDetails(input), text: identifier(input.text, 'text') }
    return recordTalkReceipt(row, eventKeyPrefix, event, details, input.ts)
  }
  function listNativeTalkReceipts(conversationId, event) {
    ensureOpen()
    const rows = q.native.all(identifier(conversationId, 'conversationId'))
    if (rows.length !== 1) return []
    return db.prepare('SELECT details_json FROM events WHERE local_conversation_id=? AND event=? ORDER BY seq DESC LIMIT 200')
      .all(rows[0].local_conversation_id, event)
      .map(r => parse(r.details_json))
      .filter(d => d && typeof d.runId === 'string' && typeof d.text === 'string').reverse()
  }
  function listThreadTalkReceipts(clientThreadId, event, extraFilter = null) {
    ensureOpen()
    const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
    if (!row) return []
    const later = db.prepare("SELECT COUNT(*) AS n FROM events WHERE local_conversation_id=? AND event='message.accepted' AND seq>?")
    return db.prepare('SELECT seq, details_json FROM events WHERE local_conversation_id=? AND event=? ORDER BY seq DESC LIMIT 200')
      .all(row.local_conversation_id, event)
      .map(r => ({ ...parse(r.details_json), turnsSince: Number(later.get(row.local_conversation_id, r.seq).n) }))
      .filter(d => typeof d.runId === 'string' && typeof d.text === 'string' && (!extraFilter || extraFilter(d))).reverse()
  }

  return {
    createConversation(input) { ensureOpen(); return tx(() => create(input)) },
    // Every local message id of one conversation (memory refers to them as chat-message:<id>); [] when it does not exist.
    localMessageIds(clientThreadId) {
      ensureOpen()
      const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
      return row ? db.prepare('SELECT local_message_id FROM messages WHERE local_conversation_id=? ORDER BY first_seq').all(row.local_conversation_id).map(r => r.local_message_id) : []
    },
    // The person deleted this conversation (surface "완전히 삭제"): every row of it goes, in one transaction, children first. Deleted pages
    // are overwritten (secure_delete) and the WAL is checkpointed and truncated, so the words do not stay in the database files.
    // Unknown conversation: { deleted: false }. Upgrade backups lose this conversation's rows too (scrubBackups); the backups themselves stay.
    deleteConversation(clientThreadId, expectedLocalConversationId) {
      ensureOpen()
      const key = identifier(clientThreadId, 'clientThreadId')
      const previous = db.prepare('PRAGMA secure_delete').get().secure_delete
      db.exec('PRAGMA secure_delete=ON')
      try {
        const { id, rows } = tx(() => {
          // undefined: direct deletion; null: the caller verified absence.
          const id = q.thread.get(key)?.local_conversation_id ?? null
          if (expectedLocalConversationId !== undefined && id !== expectedLocalConversationId) fail('CONVERSATION_CONFLICT', 'Conversation identity changed', 409)
          if (id === null) return { id, rows: 0 }
          const n = CONVERSATION_TABLES.reduce((count, table) => count + Number(db.prepare(`DELETE FROM ${table} WHERE local_conversation_id=?`).run(id).changes), 0)
          // L1 c22: the room's account segments go with it (the table exists only after a switch)
          return { id, rows: n + (hasRoomAccountSegments() ? Number(db.prepare('DELETE FROM room_account_segments WHERE local_conversation_id=?').run(id).changes) : 0) }
        })
        if (id === null) return { deleted: false, rows, backups: scrubBackups(filename, key, null) }
        try { db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() } catch { /* a reader holds the WAL: it is truncated at the next checkpoint */ }
        return { deleted: true, rows, backups: scrubBackups(filename, key, id) }
      } finally { db.exec(`PRAGMA secure_delete=${previous ? 'ON' : 'OFF'}`) }
    },
    getConversation(clientThreadId) { ensureOpen(); return publicThread(q.thread.get(identifier(clientThreadId, 'clientThreadId'))) },
    // The local conversation bound to one native conversation, or null.
    getConversationByNative(conversationId) {
      ensureOpen()
      const rows = q.native.all(identifier(conversationId, 'conversationId'))
      if (rows.length > 1) fail('NATIVE_MAPPING_CONFLICT', 'More than one local conversation claims this native thread', 409)
      return publicThread(rows[0] ?? null)
    },
    // Internal point lookup, independent of the mutable selected Agent. One local chat
    // binds exactly one native history. The event records no source, handle or text.
    getNativeAudience(conversationId) {
      ensureOpen()
      const rows = q.native.all(identifier(conversationId, 'conversationId'))
      if (rows.length > 1) fail('NATIVE_MAPPING_CONFLICT', 'Ambiguous native audience', 409)
      const row = rows[0] && q.event.get(rows[0].local_conversation_id, 'native-dm-audience')
      if (!row) return null
      const profileId = parse(row.details_json)?.profileId
      if (row.event !== 'native.audience.reserved' || typeof profileId !== 'string' || !PROFILE_ID.test(profileId)) fail('INVALID_CHAT_RECORD', 'Unverified native audience')
      return profileId
    },
    // Round l (L106): the audience pin with its room, when it is a Board member's (room, Agent) pin; room is null for a DM pin.
    getNativeAudienceScope(conversationId) {
      ensureOpen()
      const profileId = this.getNativeAudience(conversationId)
      if (profileId === null) return null
      const rows = q.native.all(identifier(conversationId, 'conversationId'))
      const room = parse(q.event.get(rows[0].local_conversation_id, 'native-dm-audience')?.details_json)?.roomClientThreadId
      return { profileId, room: typeof room === 'string' && room ? room : null }
    },
    listConversations({ cursor = null, limit = 100 } = {}) {
      ensureOpen(); page(0, limit)
      let boundary = null
      if (cursor !== null) {
        if (typeof cursor !== 'string' || cursor.length > 4096) fail('INVALID_CHAT_QUERY', 'Invalid conversation cursor')
        try { boundary = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) } catch { fail('INVALID_CHAT_QUERY', 'Invalid conversation cursor') }
        if (!Array.isArray(boundary) || boundary.length !== 2 || !Number.isSafeInteger(boundary[0]) || typeof boundary[1] !== 'string') fail('INVALID_CHAT_QUERY', 'Invalid conversation cursor')
      }
      const rows = boundary
        ? db.prepare('SELECT * FROM threads WHERE updated_at < ? OR (updated_at = ? AND client_thread_id > ?) ORDER BY updated_at DESC, client_thread_id LIMIT ?').all(boundary[0], boundary[0], boundary[1], limit + 1)
        : db.prepare('SELECT * FROM threads ORDER BY updated_at DESC, client_thread_id LIMIT ?').all(limit + 1)
      const hasMore = rows.length > limit
      const selected = rows.slice(0, limit)
      return { threads: selected.map(publicThread), nextCursor: hasMore ? Buffer.from(JSON.stringify([selected.at(-1).updated_at, selected.at(-1).client_thread_id])).toString('base64url') : null, hasMore }
    },
    acceptRequest(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'requestId', 'fingerprint', 'ts', 'localMessageId', 'message'])
      const row = requireThread(input.clientThreadId)
      const requestId = identifier(input.requestId, 'requestId')
      const fingerprint = identifier(input.fingerprint, 'fingerprint')
      const localMessageId = identifier(input.localMessageId, 'localMessageId')
      const ts = time(input.ts)
      const message = parse(publicJson(input.message, 'accepted user message'))
      if (!message || typeof message !== 'object' || Array.isArray(message) || message.role !== 'user' || typeof message.text !== 'string') fail('INVALID_CHAT_RECORD', 'Accepted request requires exact public user message')
      const messageHash = hash(message)
      return tx(() => {
        const prior = q.request.get(row.local_conversation_id, requestId)
        if (prior) {
          if (prior.fingerprint !== fingerprint || prior.message_hash !== messageHash || prior.local_message_id !== localMessageId) fail('REQUEST_CONFLICT', 'requestId was reused with different content', 409)
          return { accepted: false, message: parse(q.message.get(row.local_conversation_id, localMessageId).public_json), request: request(prior) }
        }
        if (q.message.get(row.local_conversation_id, localMessageId)) fail('MESSAGE_CONFLICT', 'Accepted user message ID already belongs to another request', 409)
        const result = appendCore(row, { eventKey: `request:${requestId}:accepted`, ts, event: 'message.accepted', requestId, localMessageId, message, details: {}, refs: references(message) })
        if (!result.inserted) fail('REQUEST_CONFLICT', 'Accepted request event already exists without request record', 409)
        db.prepare('INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)').run(row.local_conversation_id, requestId, fingerprint, messageHash, localMessageId, 'accepted', ts, ts)
        return { accepted: true, message: parse(q.message.get(row.local_conversation_id, localMessageId).public_json), request: request(q.request.get(row.local_conversation_id, requestId)) }
      })
    },
    getRequest(input) {
      ensureOpen()
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_CHAT_RECORD', 'Request lookup requires clientThreadId and requestId')
      const row = requireThread(input.clientThreadId)
      return request(q.request.get(row.local_conversation_id, identifier(input.requestId, 'requestId')))
    },
    // Called only by the runtime after an accepted native turn and its durable
    // request/native binding. UI history imports cannot create this record.
    bindRunProjectOrigin(input) {
      ensureOpen()
      shape(input, ['clientThreadId', 'localRunId', 'requestId', 'conversationId', 'runId', 'accountOwnerHash', 'engineId', 'engineProfileId', 'project', 'ts'])
      const row = requireThread(input.clientThreadId)
      for (const key of ['localRunId', 'requestId', 'conversationId', 'runId', 'accountOwnerHash', 'engineId', 'engineProfileId']) identifier(input[key], key)
      const p = input.project
      shape(p, ['fileOwnerScope', 'projectId', 'source', 'boardId', 'roomId', 'startCwd', 'fsIdentity'])
      for (const key of ['fileOwnerScope', 'projectId']) identifier(p[key], key)
      for (const key of ['boardId', 'roomId']) if (p[key] != null) identifier(p[key], key)
      if (!['request', 'room', 'board'].includes(p.source) || typeof p.startCwd !== 'string' || !path.isAbsolute(p.startCwd) || p.startCwd.length > 4096 || p.startCwd.includes('\0')) fail('INVALID_PROJECT_ORIGIN', 'Verified start folder is required')
      shape(p.fsIdentity, ['dev', 'ino'])
      if (!['dev', 'ino'].every(key => typeof p.fsIdentity[key] === 'string' && /^\d+$/.test(p.fsIdentity[key]))) fail('INVALID_PROJECT_ORIGIN', 'Verified folder identity is required')
      const record = {
        ownerScope, clientThreadId: input.clientThreadId, localConversationId: row.local_conversation_id,
        localRunId: input.localRunId, requestId: input.requestId, conversationId: input.conversationId, runId: input.runId,
        accountOwnerHash: input.accountOwnerHash, engineId: input.engineId, engineProfileId: input.engineProfileId,
        project: { fileOwnerScope: p.fileOwnerScope, projectId: p.projectId, source: p.source, boardId: p.boardId ?? null, roomId: p.roomId ?? null,
          startCwd: p.startCwd, fsIdentity: { dev: p.fsIdentity.dev, ino: p.fsIdentity.ino } }, recordedAt: time(input.ts),
      }
      return tx(() => {
        const native = db.prepare('SELECT run_id FROM native_runs WHERE local_conversation_id=? AND local_run_id=?').get(row.local_conversation_id, input.localRunId)
        const outcome = request(q.request.get(row.local_conversation_id, input.requestId))?.outcome
        if (row.conversation_id !== input.conversationId || row.engine_id !== input.engineId || row.engine_profile_id !== input.engineProfileId || native?.run_id !== input.runId ||
            outcome?.accepted !== true || outcome.conversationId !== input.conversationId || outcome.runId !== input.runId || outcome.localRunId !== input.localRunId || outcome.accountIdentity?.ownerHash !== input.accountOwnerHash) {
          fail('PROJECT_ORIGIN_UNBOUND', 'Origin requires the exact accepted engine, account, request and run', 409)
        }
        const prior = db.prepare('SELECT private_json FROM run_project_origins WHERE local_conversation_id=? AND local_run_id=?').get(row.local_conversation_id, input.localRunId)
        if (prior) {
          const saved = parse(prior.private_json)
          if (JSON.stringify({ ...saved, recordedAt: record.recordedAt }) !== JSON.stringify(record)) fail('PROJECT_ORIGIN_CONFLICT', 'A run origin cannot be changed', 409)
          return saved
        }
        db.prepare('INSERT INTO run_project_origins VALUES (?, ?, ?, ?, ?)').run(row.local_conversation_id, input.localRunId, input.conversationId, input.runId, JSON.stringify(record))
        return record
      })
    },
    getRunProjectOrigin(input) {
      ensureOpen()
      shape(input, ['clientThreadId', 'conversationId', 'runId', 'accountOwnerHash', 'engineId', 'engineProfileId'])
      const row = requireThread(input.clientThreadId)
      for (const key of ['conversationId', 'runId', 'accountOwnerHash', 'engineId', 'engineProfileId']) identifier(input[key], key)
      const found = db.prepare('SELECT private_json FROM run_project_origins WHERE local_conversation_id=? AND conversation_id=? AND run_id=?').get(row.local_conversation_id, input.conversationId, input.runId)
      if (!found) return null
      const record = parse(found.private_json)
      if (record.ownerScope !== ownerScope || record.clientThreadId !== input.clientThreadId || record.localConversationId !== row.local_conversation_id ||
          ['conversationId', 'runId', 'accountOwnerHash', 'engineId', 'engineProfileId'].some(key => record[key] !== input[key]) ||
          row.conversation_id !== input.conversationId || row.engine_id !== input.engineId || row.engine_profile_id !== input.engineProfileId) fail('PROJECT_ORIGIN_SCOPE_MISMATCH', 'Run origin belongs to another engine, account or conversation', 403)
      return record
    },
    recordRequestOutcome(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'requestId', 'ts', 'outcome'])
      const row = requireThread(input.clientThreadId)
      const requestId = identifier(input.requestId, 'requestId')
      const ts = time(input.ts)
      const outcomeJson = publicJson(input.outcome, 'public request outcome')
      if (!input.outcome || Array.isArray(input.outcome) || typeof input.outcome !== 'object') fail('INVALID_CHAT_RECORD', 'Request outcome must be a public object')
      return tx(() => {
        const prior = q.request.get(row.local_conversation_id, requestId)
        if (!prior) fail('REQUEST_NOT_FOUND', 'Accepted request does not exist', 404)
        if (prior.outcome_json === outcomeJson) return request(prior)
        appendCore(row, { eventKey: `request:${requestId}:outcome:${digest(outcomeJson)}`, ts, event: 'request.outcome', requestId, details: parse(outcomeJson) })
        db.prepare('UPDATE requests SET status=?, outcome_json=?, updated_at=? WHERE local_conversation_id=? AND request_id=?').run(typeof input.outcome.status === 'string' ? input.outcome.status : 'settled', outcomeJson, ts, row.local_conversation_id, requestId)
        return request(q.request.get(row.local_conversation_id, requestId))
      })
    },
    appendMessage(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'eventKey', 'ts', 'localMessageId', 'localRunId', 'requestId', 'message', 'contextRefs', 'artifactRefs', 'boardRefs'])
      const row = requireThread(input.clientThreadId)
      const eventKey = identifier(input.eventKey, 'eventKey')
      const localMessageId = identifier(input.localMessageId, 'localMessageId')
      const localRunId = input.localRunId === undefined ? null : identifier(input.localRunId, 'localRunId')
      const requestId = input.requestId === undefined ? null : identifier(input.requestId, 'requestId')
      const message = parse(publicJson(input.message, 'public message'))
      if (!message || typeof message !== 'object' || Array.isArray(message)) fail('INVALID_CHAT_RECORD', 'A public user/assistant message object is required')
      const messageId = typeof message.messageId === 'string' && message.messageId.trim() && message.messageId.length <= 512 && !message.messageId.includes('\0') ? message.messageId : null
      return tx(() => {
        appendCore(row, { eventKey, ts: time(input.ts), event: 'message.updated', requestId, localRunId, localMessageId, messageId, details: {}, message, refs: combineReferences(input, message) })
        return parse(q.message.get(row.local_conversation_id, localMessageId).public_json)
      })
    },
    appendEvent(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'eventKey', 'ts', 'event', 'details', 'requestId', 'localRunId', 'localMessageId', 'runId', 'messageId', 'contextRefs', 'artifactRefs', 'boardRefs', 'runCheckpoint'])
      const row = requireThread(input.clientThreadId)
      const eventKey = identifier(input.eventKey, 'eventKey')
      const event = identifier(input.event, 'event')
      const ts = time(input.ts)
      const checkpoint = input.runCheckpoint === undefined ? null : parse(publicJson(input.runCheckpoint, 'public v2 run'))
      if (input.runCheckpoint !== undefined && (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint) || !Array.isArray(checkpoint.messages))) {
        fail('INVALID_CHAT_RECORD', 'Checkpoint must be a full public run matching the native runId')
      }
      const requestId = input.requestId === undefined ? optionalIdentifier(checkpoint?.requestId, 'requestId') : identifier(input.requestId, 'requestId')
      const runId = input.runId === undefined ? optionalIdentifier(checkpoint?.runId, 'runId') : identifier(input.runId, 'runId')
      const localMessageId = optionalIdentifier(input.localMessageId, 'localMessageId')
      const messageId = optionalIdentifier(input.messageId, 'messageId')
      if (checkpoint && checkpoint.runId != null && runId && checkpoint.runId !== runId) fail('INVALID_CHAT_RECORD', 'Checkpoint must be a full public run matching the native runId')
      const details = input.details === undefined ? {} : parse(publicJson(input.details, 'public event details'))
      if (!details || Array.isArray(details) || typeof details !== 'object') fail('INVALID_CHAT_RECORD', 'Event details must be a public object')
      return tx(() => {
        const localRunId = resolveLocalRunId(row, input.localRunId, runId, requestId, checkpoint !== null)
        const result = appendCore(row, { eventKey, ts, event, details, requestId, localRunId, localMessageId, runId, messageId, runCheckpoint: checkpoint, refs: combineReferences(input, details, checkpoint) })
        if (checkpoint && result.inserted) checkpointMessages(row, eventKey, ts, localRunId, requestId, checkpoint, result.checkpointProjected)
        return result.record
      })
    },
    // Persist eligibility before calling the engine. Only a definite refusal
    // may remove an unbound marker. An ambiguous reply needs exact correlation.
    reserveTopicAnswer(clientThreadId, requestId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      db.prepare('INSERT INTO topic_answer_guards(local_conversation_id, request_id) VALUES (?, ?)').run(row.local_conversation_id, identifier(requestId, 'requestId'))
    },
    bindTopicAnswer(clientThreadId, requestId, runId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      const id = identifier(runId, 'runId')
      const reqId = identifier(requestId, 'requestId')
      const conflict = db.prepare('SELECT request_id FROM topic_answer_guards WHERE local_conversation_id=? AND run_id=?').get(row.local_conversation_id, id)
      if (conflict && conflict.request_id !== reqId) fail('TOPIC_ANSWER_BINDING', 'Scoped answer binding is unavailable', 409)
      const changed = db.prepare('UPDATE topic_answer_guards SET run_id=? WHERE local_conversation_id=? AND request_id=? AND (run_id IS NULL OR run_id=?)').run(id, row.local_conversation_id, reqId, id)
      if (changed.changes !== 1) fail('TOPIC_ANSWER_BINDING', 'Scoped answer binding is unavailable', 409)
    },
    cancelTopicAnswer(clientThreadId, requestId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      db.prepare('DELETE FROM topic_answer_guards WHERE local_conversation_id=? AND request_id=? AND run_id IS NULL').run(row.local_conversation_id, identifier(requestId, 'requestId'))
    },
    pendingTopicAnswer(clientThreadId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      return db.prepare('SELECT request_id FROM topic_answer_guards WHERE local_conversation_id=? AND run_id IS NULL LIMIT 1').get(row.local_conversation_id)?.request_id ?? null
    },
    guardedTopicAnswer(clientThreadId, runId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      return !!db.prepare('SELECT 1 FROM topic_answer_guards WHERE local_conversation_id=? AND run_id=?').get(row.local_conversation_id, identifier(runId, 'runId'))
    },
    getNativeRunCheckpoint(clientThreadId, runId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      const match = db.prepare('SELECT public_json FROM runs WHERE local_conversation_id=? AND run_id=? LIMIT 1').get(row.local_conversation_id, identifier(runId, 'runId'))
      return match ? parse(match.public_json) : null
    },
    // L1 c21 (the runtime calls this only with its roomAccount flag on): the room continues on another account of the same engine. Its
    // native thread so far is recorded as an earlier segment (with the account its EG-Desk memory was written under), and the room is
    // re-pinned to the new account with no native thread yet: the next send starts one there. The table is created on first use.
    switchRoomAccount(input) {
      ensureOpen()
      shape(input, ['clientThreadId', 'engineProfileId', 'memoryOwnerKey'])
      const { clientThreadId, engineProfileId, memoryOwnerKey = null } = input
      return tx(() => {
        const row = requireThread(clientThreadId), slot = identifier(engineProfileId, 'engineProfileId')
        db.exec('CREATE TABLE IF NOT EXISTS room_account_segments (local_conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, conversation_id TEXT, engine_id TEXT, engine_profile_id TEXT, memory_owner_key TEXT, switched_at INTEGER NOT NULL, PRIMARY KEY (local_conversation_id, seq))')
        const n = db.prepare('SELECT COUNT(*) AS n FROM room_account_segments WHERE local_conversation_id=?').get(row.local_conversation_id).n
        const first = n ? db.prepare('SELECT memory_owner_key FROM room_account_segments WHERE local_conversation_id=? ORDER BY seq LIMIT 1').get(row.local_conversation_id).memory_owner_key : null
        const owner = first ?? (typeof memoryOwnerKey === 'string' && memoryOwnerKey ? safeSlice(memoryOwnerKey, 512) : null)
        db.prepare('INSERT INTO room_account_segments VALUES (?, ?, ?, ?, ?, ?, ?)').run(row.local_conversation_id, n + 1, row.conversation_id ?? null, row.engine_id ?? null, row.engine_profile_id ?? null, owner, Date.now())
        db.prepare('UPDATE threads SET conversation_id=NULL, engine_profile_id=? WHERE local_conversation_id=?').run(slot, row.local_conversation_id)
        return { clientThreadId: row.client_thread_id, engineProfileId: slot, previous: { conversationId: row.conversation_id ?? null, engineProfileId: row.engine_profile_id ?? null } }
      })
    },
    /** L1 c22: the native threads a room LEFT when it changed accounts, with the engine and account each ran on: [{ conversationId, engineId, engineProfileId }]. */
    roomSegments(clientThreadId) {
      ensureOpen()
      const row = requireThread(clientThreadId)
      if (!hasRoomAccountSegments()) return []
      return db.prepare('SELECT conversation_id, engine_id, engine_profile_id FROM room_account_segments WHERE local_conversation_id=? AND conversation_id IS NOT NULL ORDER BY seq').all(row.local_conversation_id)
        .map(r => ({ conversationId: r.conversation_id, engineId: r.engine_id ?? null, engineProfileId: r.engine_profile_id ?? null }))
    },
    /** L1 c22: a native thread some room left for another account -> { clientThreadId, engineId, engineProfileId } (the account it ran on), else null. */
    segmentOf(conversationId) {
      ensureOpen()
      const id = identifier(conversationId, 'conversationId')
      if (!hasRoomAccountSegments()) return null
      const r = db.prepare('SELECT s.engine_id, s.engine_profile_id, t.client_thread_id FROM room_account_segments s JOIN threads t ON t.local_conversation_id=s.local_conversation_id WHERE s.conversation_id=? ORDER BY s.seq LIMIT 1').get(id)
      return r ? { clientThreadId: r.client_thread_id, engineId: r.engine_id ?? null, engineProfileId: r.engine_profile_id ?? null } : null
    },
    /** The account a room's EG-Desk memory was written under, when the room changed accounts; else null (the current one applies). */
    roomMemoryOwnerKey(clientThreadId) {
      ensureOpen()
      const row = requireThread(clientThreadId)
      if (!hasRoomAccountSegments()) return null
      return db.prepare('SELECT memory_owner_key FROM room_account_segments WHERE local_conversation_id=? ORDER BY seq LIMIT 1').get(row.local_conversation_id)?.memory_owner_key ?? null
    },
    bindNative(input) { ensureOpen(); shape(input, ['clientThreadId', 'conversationId', 'engineId', 'engineProfileId', 'localRunId', 'runId', 'localMessageId', 'messageId']); return tx(() => bind(requireThread(input.clientThreadId), input)) },
    /**
     * CHAT-01: remember the Agent picked for this room (profileId and the
     * profile revision it was picked at; revision null = follow the active
     * revision). profileId null clears it. Answers {clientThreadId, agent}.
     * The thread's engine binding is separate and unchanged.
     */
    setRoomAgent(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'profileId', 'revision', 'ts'])
      const row = requireThread(input.clientThreadId)
      if (input.profileId === undefined) fail('INVALID_CHAT_RECORD', 'profileId is required (null clears the room Agent)')
      if (input.profileId !== null && (typeof input.profileId !== 'string' || !PROFILE_ID.test(input.profileId))) fail('INVALID_CHAT_RECORD', 'profileId must be an Agent profile ID')
      const revision = input.revision === undefined || input.revision === null ? null : input.revision
      if (revision !== null && (!Number.isSafeInteger(revision) || revision < 1)) fail('INVALID_CHAT_RECORD', 'revision must be a positive integer')
      if (input.profileId === null && revision !== null) fail('INVALID_CHAT_RECORD', 'A cleared room Agent has no revision')
      const ts = stamp(input.ts)
      return tx(() => {
        const current = q.thread.get(row.client_thread_id)
        const same = current.agent_profile_id === input.profileId && (current.agent_profile_revision ?? null) === revision
        if (!same || current.agent_set_at == null) db.prepare('UPDATE threads SET agent_profile_id=?, agent_profile_revision=?, agent_set_at=? WHERE local_conversation_id=?').run(input.profileId, revision, ts, row.local_conversation_id)
        return { clientThreadId: row.client_thread_id, agent: thread(q.thread.get(row.client_thread_id)).agent }
      })
    },
    getRoomAgentObservation(clientThreadId) {
      ensureOpen()
      const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
      return row?.agent_set_at == null ? null : { profileId: row.agent_profile_id ?? null }
    },
    hasExplicitEmptyRoster(clientThreadId) {
      ensureOpen()
      const row = requireThread(clientThreadId)
      return !!q.event.get(row.local_conversation_id, emptyRosterKey)
    },
    /**
     * Round k (L77, flag EGDESK_BOARD_THREAD_BIND, default off in the callers): the Board a Board Thread is bound to.
     * Kept as 'board.bound' events (details.boardId, null = unbound) in the room's own history, newest wins; no new table or column.
     */
    getRoomBoard(clientThreadId) {
      ensureOpen()
      const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
      if (!row) return null
      const found = db.prepare("SELECT details_json FROM events WHERE local_conversation_id=? AND event='board.bound' ORDER BY seq DESC LIMIT 1").get(row.local_conversation_id)
      const boardId = found ? parse(found.details_json)?.boardId : null
      return typeof boardId === 'string' && boardId ? boardId : null
    },
    setRoomBoard(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'boardId', 'ts'])
      const row = requireThread(input.clientThreadId)
      const boardId = optionalIdentifier(input.boardId, 'boardId')
      const ts = stamp(input.ts)
      return tx(() => {
        const found = db.prepare("SELECT details_json FROM events WHERE local_conversation_id=? AND event='board.bound' ORDER BY seq DESC LIMIT 1").get(row.local_conversation_id)
        const current = found ? parse(found.details_json)?.boardId ?? null : null
        if (current === boardId) return { clientThreadId: row.client_thread_id, boardId, changed: false }
        appendCore(row, { eventKey: `board-bind:${randomUUID()}`, ts, event: 'board.bound', details: { boardId } })
        return { clientThreadId: row.client_thread_id, boardId, changed: true }
      })
    },
    /**
     * Round m (flag EGDESK_CHAT_SETTINGS_BY_TALK, default off in the callers): the receipt of an effort change made by talk, kept as 'chat.settings.talk' events
     * in the room's own history (one per run, answerId + effort + receipt text); no new table or column. A repeat of the same run returns the first record.
     */
    recordSettingsTalk(input) {
      return recordNativeTalkReceipt(input, ['conversationId', 'runId', 'answerId', 'effort', 'text', 'ts'], 'settings-talk', 'chat.settings.talk', i => ({ effort: identifier(i.effort, 'effort') }))
    },
    listSettingsTalk(conversationId) {
      return listNativeTalkReceipts(conversationId, 'chat.settings.talk')
    },
    /**
     * Flag EGDESK_BOARD_BIND_BY_TALK (default off in the callers): the receipt of a Board change made by talk, kept as 'chat.board.talk' events in the
     * room's own history (one per run: answerId, action, the Board after and before, receipt text); no new table or column. A repeat of the same run
     * returns the first record. Listed oldest first with turnsSince: how many human messages the room accepted after the record.
     */
    recordBoardBindTalk(input) {
      return recordThreadTalkReceipt(input, ['clientThreadId', 'runId', 'answerId', 'action', 'boardId', 'prevBoardId', 'text', 'ts'], ['bind', 'clear', 'undo'], 'board-talk', 'chat.board.talk', i => ({ boardId: optionalIdentifier(i.boardId, 'boardId'), prevBoardId: optionalIdentifier(i.prevBoardId, 'prevBoardId') }))
    },
    listBoardBindTalk(clientThreadId) {
      return listThreadTalkReceipts(clientThreadId, 'chat.board.talk')
    },
    /**
     * Flag EGDESK_RUN_PROJECT_BY_TALK (default off in the callers): the receipt of a request whose run project was changed by talk, kept as 'chat.project.talk'
     * events in the room's own history (one per run, answerId + receipt text); no new table or column. A repeat of the same run returns the first record.
     */
    recordRunProjectTalk(input) {
      return recordNativeTalkReceipt(input, ['conversationId', 'runId', 'answerId', 'text', 'ts'], 'project-talk', 'chat.project.talk')
    },
    listRunProjectTalk(conversationId) {
      return listNativeTalkReceipts(conversationId, 'chat.project.talk')
    },
    /**
     * Flag EGDESK_PROCEDURE_BY_TALK (default off in the callers): the receipt of a procedure change made by talk, kept as 'chat.procedure.talk' events in the room's
     * own history (one per run: answerId + receipt text, never a value); no new table or column. A repeat of the same run returns the first record.
     */
    recordProcedureTalk(input) {
      return recordNativeTalkReceipt(input, ['conversationId', 'runId', 'answerId', 'text', 'ts'], 'procedure-talk', 'chat.procedure.talk')
    },
    listProcedureTalk(conversationId) {
      return listNativeTalkReceipts(conversationId, 'chat.procedure.talk')
    },
    /**
     * Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK (default off in the callers): the receipt of a card's Board change made by talk, kept as 'chat.card.board.talk'
     * events in the conversation's own history (one per run: answerId, action, the card, its Board after and before, the card's name then, receipt text);
     * no new table or column. A repeat of the same run returns the first record. Listed oldest first with turnsSince: how many human messages the
     * conversation accepted after the record.
     */
    recordCardBoardTalk(input) {
      return recordThreadTalkReceipt(input, ['clientThreadId', 'runId', 'answerId', 'action', 'cardId', 'boardId', 'prevBoardId', 'cardTitle', 'text', 'ts'], ['add', 'remove', 'undo'], 'card-board-talk', 'chat.card.board.talk', i => ({ cardId: identifier(i.cardId, 'cardId'), boardId: optionalIdentifier(i.boardId, 'boardId'), prevBoardId: optionalIdentifier(i.prevBoardId, 'prevBoardId'), cardTitle: identifier(i.cardTitle, 'cardTitle') }))
    },
    listCardBoardTalk(clientThreadId) {
      return listThreadTalkReceipts(clientThreadId, 'chat.card.board.talk', d => typeof d.cardId === 'string')
    },
    /**
     * Flag EGDESK_MEMO_BY_TALK (default off in the callers, round p lane MEMOBYTALK): the receipt of a memo made or taken back by talk, kept as 'chat.memo.talk'
     * events in the conversation's own history (one per run: answerId, action create|undo, the memo's id, receipt text); never the memo's text; no new table or column.
     * A repeat of the same run returns the first record. Listed oldest first with turnsSince: how many human messages the conversation accepted after the record.
     */
    recordMemoTalk(input) {
      return recordThreadTalkReceipt(input, ['clientThreadId', 'runId', 'answerId', 'action', 'memoId', 'text', 'ts'], ['create', 'undo'], 'memo-talk', 'chat.memo.talk', i => ({ memoId: identifier(i.memoId, 'memoId') }))
    },
    listMemoTalk(clientThreadId) {
      return listThreadTalkReceipts(clientThreadId, 'chat.memo.talk', d => typeof d.memoId === 'string')
    },
    /**
     * Flag EGDESK_TALK_RESULTS_TO_ENGINE (default off in the callers): the talk receipts of the conversation's last `turns` human messages, read only.
     * The window opens at the oldest of the last `turns` human messages before the request `requestId` (before now when that request is not accepted here).
     * → { fromTs, rows: [{ kind, seq, ts, runId, action, text }] } oldest first; kind is the stored event name. Nothing is written.
     */
    listTalkReceiptWindow(clientThreadId, { turns = 3, requestId = null } = {}) {
      ensureOpen()
      const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
      if (!row) return { fromTs: null, rows: [] }
      const count = Number.isInteger(turns) && turns >= 1 && turns <= 20 ? turns : 3
      const id = row.local_conversation_id
      const own = typeof requestId === 'string' && requestId ? q.event.get(id, `request:${requestId}:accepted`) : null
      const upper = own ? own.seq : Number.MAX_SAFE_INTEGER
      const marks = db.prepare("SELECT seq, ts FROM events WHERE local_conversation_id=? AND event='message.accepted' AND seq<? ORDER BY seq DESC LIMIT ?").all(id, upper, count)
      const from = marks.length === count ? marks[count - 1] : { seq: 0, ts: 0 }
      const rows = db.prepare("SELECT seq, ts, event, details_json FROM events WHERE local_conversation_id=? AND seq>? AND seq<? AND event IN ('chat.card.board.talk','chat.board.talk','chat.procedure.talk','chat.settings.talk','chat.memo.talk') ORDER BY seq ASC LIMIT 200").all(id, from.seq, upper)
        .map(r => { const d = parse(r.details_json); return d && typeof d.runId === 'string' && typeof d.text === 'string' ? { kind: r.event, seq: r.seq, ts: r.ts, runId: d.runId, action: typeof d.action === 'string' ? d.action : null, text: d.text } : null }).filter(Boolean)
      return { fromTs: from.ts, rows }
    },
    /** CHAT-10: the room's members in order: [{memberKey, kind, profileId, role, addedAt, label}]. */
    listRoomMembers(clientThreadId) { ensureOpen(); return roomAnswer(requireThread(clientThreadId)) },
    /**
     * Replace the room's members (in this order) in one write. At most one
     * person (kind user) and MAX_ROOM_MEMBERS members; a member already in
     * the room keeps its addedAt unless one is given. roomMembersFromLegacy
     * makes this list from an earlier screen's names.
     */
    setRoomMembers(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'members', 'ts'])
      const row = requireThread(input.clientThreadId)
      const members = checkedMembers(input.members)
      if (members.filter(member => member.kind === 'user').length > 1) fail('INVALID_CHAT_RECORD', 'A room has one person')
      const ts = stamp(input.ts)
      return tx(() => {
        writeMembers(row.local_conversation_id, members, ts)
        if (!members.length) markEmptyRoster(row, ts)
        return roomAnswer(row)
      })
    },
    /** Add a member at the end, or change the role/label of one already there (addedAt and place kept). */
    addRoomMember(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'member', 'ts'])
      const row = requireThread(input.clientThreadId)
      const member = normalizeMember(input.member)
      const ts = stamp(input.ts)
      return tx(() => {
        const current = membersOf(row.local_conversation_id).map(normalizeMember)
        const at = current.findIndex(item => item.memberKey === member.memberKey)
        if (at === -1 && current.length >= MAX_ROOM_MEMBERS) fail('ROOM_MEMBER_LIMIT', `A room holds at most ${MAX_ROOM_MEMBERS} members`, 409)
        const next = at === -1 ? [...current, member] : current.map((item, index) => index === at ? { ...member, addedAt: member.addedAt ?? item.addedAt } : item)
        writeMembers(row.local_conversation_id, next, ts)
        return { ...roomAnswer(row), added: at === -1 }
      })
    },
    /** Remove one member by memberKey; removing someone not in the room changes nothing (removed: false). */
    removeRoomMember(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'memberKey'])
      const row = requireThread(input.clientThreadId)
      const memberKey = identifier(input.memberKey, 'memberKey')
      return tx(() => {
        const removed = db.prepare('DELETE FROM room_members WHERE local_conversation_id=? AND member_key=?').run(row.local_conversation_id, memberKey).changes > 0
        const answer = roomAnswer(row)
        if (removed && !answer.members.length) markEmptyRoster(row, row.updated_at)
        return { ...answer, removed }
      })
    },
    listEvents(clientThreadId, { afterSeq = 0, limit = 100, refType, refId } = {}) {
      ensureOpen(); page(afterSeq, limit)
      const row = requireThread(clientThreadId)
      let rows
      if (refType !== undefined || refId !== undefined) {
        if (!['context', 'artifact', 'board'].includes(refType)) fail('INVALID_CHAT_QUERY', 'Invalid reference type')
        identifier(refId, 'refId')
        rows = db.prepare('SELECT e.* FROM events e JOIN event_refs r ON r.local_conversation_id=e.local_conversation_id AND r.seq=e.seq WHERE e.local_conversation_id=? AND e.seq>? AND r.ref_type=? AND r.ref_id=? ORDER BY e.seq LIMIT ?').all(row.local_conversation_id, afterSeq, refType, refId, limit + 1)
      } else rows = db.prepare('SELECT * FROM events WHERE local_conversation_id=? AND seq>? ORDER BY seq LIMIT ?').all(row.local_conversation_id, afterSeq, limit + 1)
      return resultPage(rows, limit, 'events', eventRow => savedEvent(eventRow, db))
    },
    // Internal point reads. No native call and no whole source history in a share.
    getMessage(clientThreadId, localMessageId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      const found = q.message.get(row.local_conversation_id, identifier(localMessageId, 'localMessageId'))
      return found ? parse(found.public_json) : null
    },
    // Private point read for an already-consented DM. Public projections/imports are not speech receipts.
    // Return the original event time and exact delivered text, never the current projection or a work note.
    speechSource(args) {
      const rec = verifiedUtterance(this, args, 2048)
      if (!rec) return null
      const { role, quote, seq, spokenAt } = rec; return { role, quote, seq, spokenAt }
    },
    /**
     * Round k (L87, flag EGDESK_BOARD_CONSENT, default off in the callers): the same exact-quote check as speechSource, for a Board Thread.
     * The thread is the speaking Agent's own thread (the room for the Lead, a board-member thread otherwise); the run that took the request must be
     * that Agent's run in this room, and the room must still be bound to boardId. Another Agent's line, a person's line addressed to someone else,
     * or a line of another Board fails here, so it can never be stored or reused as this Agent's.
     */
    boardSpeechSource(args) {
      ensureOpen()
      if (!args || typeof args !== 'object' || Array.isArray(args)) return null
      const { clientThreadId, roomClientThreadId, boardId, agentId, ownerHash, localMessageId, role, seq = null } = args
      if (typeof boardId !== 'string' || !boardId || typeof roomClientThreadId !== 'string' || !roomClientThreadId || typeof agentId !== 'string' || !agentId) return null
      const row = q.thread.get(identifier(clientThreadId, 'clientThreadId'))
      if (!row?.conversation_id) return null
      const rec = verifiedUtterance(this, { clientThreadId, conversationId: row.conversation_id, agentId, ownerHash, localMessageId, role, seq }, 2048, { roomClientThreadId, boardId })
      if (!rec) return null
      const { role: r, quote, seq: s, spokenAt } = rec; return { role: r, quote, seq: s, spokenAt }
    },
    topicBoundary(clientThreadId) { ensureOpen(); return requireThread(clientThreadId).last_seq },
    // Round l (L126): the seq just before one accepted message, so a topic record that starts at that message still sees it as the next turn. null when unknown.
    topicBoundaryBefore(clientThreadId, localMessageId) {
      ensureOpen(); const row = requireThread(clientThreadId), found = q.message.get(row.local_conversation_id, identifier(localMessageId, 'localMessageId'))
      return found && Number.isSafeInteger(found.first_seq) && found.first_seq > 0 ? found.first_seq - 1 : null
    },
    topicHistoryAdjacent(clientThreadId, afterSeq, beforeUserId) {
      ensureOpen(); const room = requireThread(clientThreadId), id = room.local_conversation_id
      const current = beforeUserId === null ? { first_seq: room.last_seq + 1 } : (typeof beforeUserId === 'string' && beforeUserId ? q.message.get(id, beforeUserId) : null)
      if (!current || !Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq >= current.first_seq) return false
      // A lost reply may leave only the accepted event and a dispatching/unknown request,
      // but no projected run. Neither a missing run nor a resume can prove a complete slice.
      // Only a definite pre-start refusal or a durably failed/interrupted run is skippable.
      const gap = db.prepare(`SELECT 1 FROM events e LEFT JOIN requests q ON q.local_conversation_id=e.local_conversation_id AND q.request_id=e.request_id
        WHERE e.local_conversation_id=? AND e.event='message.accepted' AND e.seq>? AND e.seq<? AND NOT (
          (COALESCE(json_extract(q.outcome_json,'$.dispatchStatus'),'')='rejected' AND json_extract(q.outcome_json,'$.accepted') IS 0) OR
          (COALESCE(json_extract(q.outcome_json,'$.dispatchStatus'),'')='confirmed' AND EXISTS (SELECT 1 FROM events t WHERE t.local_conversation_id=e.local_conversation_id
            AND t.request_id=e.request_id AND t.run_id=json_extract(q.outcome_json,'$.runId') AND t.local_run_id=json_extract(q.outcome_json,'$.localRunId')
            AND t.event='run.completed' AND t.seq>e.seq AND t.seq<? AND json_extract(t.details_json,'$.status') IN ('failed','interrupted')))) LIMIT 1`)
        .get(id, afterSeq, current.first_seq, current.first_seq)
      return !gap && !db.prepare(`SELECT 1 FROM runs r WHERE r.local_conversation_id=? AND r.first_seq>? AND r.first_seq<?
        AND COALESCE(json_extract(r.public_json,'$.status'),'unknown') NOT IN ('failed','interrupted','cancelled') AND NOT EXISTS(
          SELECT 1 FROM events e WHERE e.local_conversation_id=r.local_conversation_id AND e.event='message.accepted' AND e.request_id=r.request_id AND e.seq<=?) LIMIT 1`)
        .get(id, afterSeq, current.first_seq, afterSeq)
    },
    // A pair is one accepted request and its ONE live, confirmed final in a durably
    // completed native run. A terminal snapshot, imported row or commentary alone is not proof.
    // Round l (L126, flag EGDESK_BOARD_TOPIC, default off in the callers): board = { roomClientThreadId, boardId } asks for the pair of one Agent's own
    // Board Thread (the same per-run check as boardSpeechSource, 20000 characters, one requestId and runId). Without board, a Board run is still refused.
    topicPairSource(args) {
      ensureOpen()
      if (!args || typeof args !== 'object' || Array.isArray(args)) return null
      const { clientThreadId, conversationId, agentId, ownerHash, user, assistant, board = null } = args
      const scope = { clientThreadId, conversationId, agentId, ownerHash }
      if (board && (typeof board.boardId !== 'string' || !board.boardId || typeof board.roomClientThreadId !== 'string' || !board.roomClientThreadId)) return null
      if (!user || typeof user.localMessageId !== 'string' || !user.localMessageId || !assistant || typeof assistant.localMessageId !== 'string' || !assistant.localMessageId || !Number.isSafeInteger(assistant.seq)) return null
      const u = verifiedUtterance(this, { ...scope, localMessageId: user.localMessageId, role: 'user', seq: user.seq ?? null }, 20000, board)
      const a = u && verifiedUtterance(this, { ...scope, localMessageId: assistant.localMessageId, role: 'assistant', seq: assistant.seq }, 20000, board)
      if (!a || a.requestId !== u.requestId || a.localRunId !== u.localRunId || a.runId !== u.runId || a.seq <= u.seq) return null
      const id = requireThread(clientThreadId).local_conversation_id, r = q.run.get(id, a.localRunId), run = r && parse(r.public_json)
      if (!run || run.status !== 'completed' || !(run.engine?.id === 'codex' || (board?.claude === true && run.engine?.id === 'claude')) || run.runId !== a.runId || run.requestId !== u.requestId ||
          run.conversationId !== conversationId || run.profileBinding?.profileId !== agentId || (board ? (run.board?.roomClientThreadId !== board.roomClientThreadId || run.board?.profileId !== agentId) : run.board) || run.stateless || run.truncated || run.error) return null
      const claude = run.engine?.id === 'claude'
      const finals = run.messages?.filter(m => m.role === 'assistant' && (claude ? m.phase == null || m.phase === 'final_answer' : m.phase === 'final_answer'))
      if (finals?.length !== 1 || finals[0].localMessageId !== assistant.localMessageId || finals[0].completionConfirmed !== true || finals[0].text !== a.quote) return null
      const terminal = db.prepare("SELECT seq,json_extract(details_json,'$.status') AS status FROM events WHERE local_conversation_id=? AND event='run.completed' AND local_run_id=? AND run_id=? AND request_id=? ORDER BY seq DESC LIMIT 1").get(id, u.localRunId, a.runId, u.requestId)
      return terminal?.status === 'completed' && terminal.seq > a.seq ? { user: u, assistant: a } : null
    },
    // Exact predecessor of the accepted request, not the last assistant row anywhere in the room.
    // No fallback across a user message, interrupted reply or unresolved import.
    previousPublicAnswerRun(clientThreadId, beforeMessageId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      let beforeSeq = Number.MAX_SAFE_INTEGER
      if (beforeMessageId !== null) {
        if (typeof beforeMessageId !== 'string' || !beforeMessageId) return null
        const current = q.message.get(row.local_conversation_id, beforeMessageId)
        if (!current || parse(current.public_json)?.role !== 'user') return null
        beforeSeq = current.last_seq
      }
      const prev = db.prepare('SELECT local_run_id, public_json FROM messages WHERE local_conversation_id=? AND last_seq<? ORDER BY last_seq DESC LIMIT 1').get(row.local_conversation_id, beforeSeq)
      if (!prev) return null
      const m = parse(prev.public_json)
      return m.role === 'assistant' && m.phase === 'final_answer' && ['complete','completed','final'].includes(m.status) ? prev.local_run_id : null
    },
    getAcceptedText(clientThreadId, requestId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      const accepted = q.event.get(row.local_conversation_id, 'request:' + identifier(requestId, 'requestId') + ':accepted')
      const m = accepted?.event === 'message.accepted' && parse(accepted.details_json)?.message
      return m?.role === 'user' && typeof m.text === 'string' ? m.text : null
    },
    listMessages(clientThreadId, { afterSeq = 0, limit = 100 } = {}) {
      ensureOpen(); page(afterSeq, limit)
      const row = requireThread(clientThreadId)
      return resultPage(db.prepare('SELECT * FROM messages WHERE local_conversation_id=? AND last_seq>? ORDER BY last_seq LIMIT ?').all(row.local_conversation_id, afterSeq, limit + 1), limit, 'messages')
    },
    listRuns(clientThreadId, { afterSeq = 0, limit = 100 } = {}) {
      ensureOpen(); page(afterSeq, limit)
      const row = requireThread(clientThreadId)
      return resultPage(db.prepare('SELECT * FROM runs WHERE local_conversation_id=? AND last_seq>? ORDER BY last_seq LIMIT ?').all(row.local_conversation_id, afterSeq, limit + 1), limit, 'runs')
    },
    getLatestRun(clientThreadId) {
      ensureOpen(); const row = requireThread(clientThreadId)
      const run = db.prepare('SELECT public_json FROM runs WHERE local_conversation_id=? ORDER BY last_seq DESC LIMIT 1').get(row.local_conversation_id)
      return run ? parse(run.public_json) : null
    },
    importSnapshot(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'importId', 'snapshot'])
      const prepared = prepareImport(input)
      return tx(() => applyImport(prepared))
    },
    /**
     * RT-03 portable import as a new conversation: create it (title, createdAt)
     * and import its public v2 runs in one transaction. A clientThreadId that
     * already exists is CONVERSATION_EXISTS (409) and nothing is written.
     */
    importConversationCopy(input) {
      ensureOpen(); shape(input, ['clientThreadId', 'importId', 'snapshot', 'title', 'createdAt'])
      const prepared = prepareImport({ clientThreadId: input.clientThreadId, importId: input.importId, snapshot: input.snapshot })
      return tx(() => {
        if (q.thread.get(prepared.clientThreadId)) fail('CONVERSATION_EXISTS', 'A conversation with this ID already exists; nothing was imported', 409)
        create({ clientThreadId: prepared.clientThreadId, title: input.title ?? null, createdAt: input.createdAt ?? Date.now() })
        return applyImport(prepared)
      })
    },
    close() { if (!closed) { db.close(); closed = true } },
  }

  function prepareImport(input) {
    const clientThreadId = identifier(input.clientThreadId, 'clientThreadId')
    const importId = identifier(input.importId, 'importId')
    const snapshotJson = publicJson(input.snapshot, 'public v2 snapshot', MAX_IMPORT_BYTES)
    const snapshot = parse(snapshotJson)
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || snapshot.protocolVersion !== 2 || !Array.isArray(snapshot.runs) || typeof snapshot.truncated !== 'boolean' || typeof snapshot.historyComplete !== 'boolean') fail('INVALID_CHAT_RECORD', 'Import requires an existing public v2 chat snapshot')
    if (snapshot.runs.some(run => !run || typeof run !== 'object' || Array.isArray(run) || !Array.isArray(run.messages) || (run.conversationId && snapshot.conversationId && run.conversationId !== snapshot.conversationId) || (run.clientThreadId && run.clientThreadId !== clientThreadId))) fail('INVALID_CHAT_RECORD', 'Snapshot runs must belong to the selected thread')
    for (const run of snapshot.runs) {
      optionalIdentifier(run.requestId, 'requestId')
      optionalIdentifier(run.runId, 'runId')
    }
    const payloadHash = digest(snapshotJson)
    const reasons = [
      snapshot.truncated || snapshot.runs.some(run => run.truncated) ? 'snapshot-truncated' : null,
      !snapshot.historyComplete || snapshot.runs.some(run => run.historyComplete === false) ? 'native-history-incomplete' : null,
    ].filter(Boolean)
    const importedCoverage = coverage({ scope: 'egdesk-local', status: reasons.length ? 'partial' : 'complete', reasons, nativeHistoryComplete: snapshot.historyComplete })
    return { clientThreadId, importId, snapshot, payloadHash, importedCoverage }
  }

  // Runs inside the caller's transaction.
  function applyImport({ clientThreadId, importId, snapshot, payloadHash, importedCoverage }) {
    const saved = create({ clientThreadId })
    const row = q.thread.get(clientThreadId)
    const prior = db.prepare('SELECT payload_hash, state FROM imports WHERE local_conversation_id=? AND import_id=?').get(row.local_conversation_id, importId)
    if (prior) {
      if (prior.payload_hash !== payloadHash) fail('IMPORT_CONFLICT', 'Import ID was reused with different content', 409)
      return { imported: false, alreadyImported: prior.state === 'imported', clientThreadId, localConversationId: saved.localConversationId, coverage: thread(q.thread.get(clientThreadId)).coverage, ...(prior.state === 'skipped' ? { skippedReason: 'canonical-history-present' } : {}) }
    }
    if (row.last_seq > 0 || thread(row).coverage.status !== 'unknown') {
      db.prepare('INSERT INTO imports VALUES (?, ?, ?, ?)').run(row.local_conversation_id, importId, payloadHash, 'skipped')
      return { imported: false, alreadyImported: false, clientThreadId, localConversationId: saved.localConversationId, coverage: thread(row).coverage, skippedReason: 'canonical-history-present' }
    }
    if (typeof snapshot.conversationId === 'string' && snapshot.conversationId) bind(row, { conversationId: snapshot.conversationId })
    const ts = Date.now()
    appendCore(row, { eventKey: `import:${importId}`, ts, event: 'history.imported', details: { importId, runCount: snapshot.runs.length, truncated: snapshot.truncated, historyComplete: snapshot.historyComplete } })
    for (let index = 0; index < snapshot.runs.length; index++) {
      const run = snapshot.runs[index]
      const nativeRunId = optionalIdentifier(run.runId, 'runId')
      const runRequestId = optionalIdentifier(run.requestId, 'requestId')
      const mapped = nativeRunId ? db.prepare('SELECT local_run_id FROM native_runs WHERE local_conversation_id=? AND run_id=?').get(row.local_conversation_id, nativeRunId) : null
      const suppliedLocalRunId = run.localRunId == null ? null : identifier(run.localRunId, 'localRunId')
      if (mapped && suppliedLocalRunId && mapped.local_run_id !== suppliedLocalRunId) fail('NATIVE_MAPPING_CONFLICT', 'Imported local run ID disagrees with existing native mapping', 409)
      const localRunId = suppliedLocalRunId ?? mapped?.local_run_id ?? `lr-${digest(`${row.local_conversation_id}\0${nativeRunId ?? `${importId}:${index}`}`).slice(0, 32)}`
      if (q.run.get(row.local_conversation_id, localRunId)) continue // Preserve canonical captured run.
      const eventKey = `import:${importId}:run:${index}`
      appendCore(row, { eventKey, ts, event: 'run.imported', requestId: runRequestId, localRunId, runId: nativeRunId, details: {}, runCheckpoint: run, refs: references(run) })
      checkpointMessages(row, eventKey, ts, localRunId, runRequestId, run)
      if (nativeRunId) bind(row, { localRunId, runId: nativeRunId })
    }
    db.prepare('INSERT INTO imports VALUES (?, ?, ?, ?)').run(row.local_conversation_id, importId, payloadHash, 'imported')
    db.prepare('UPDATE threads SET coverage_json=? WHERE local_conversation_id=?').run(publicJson(importedCoverage), row.local_conversation_id)
    return { imported: true, alreadyImported: false, clientThreadId, localConversationId: saved.localConversationId, coverage: importedCoverage }
  }
}
