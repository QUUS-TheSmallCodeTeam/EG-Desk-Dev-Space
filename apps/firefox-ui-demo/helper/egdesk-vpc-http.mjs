/**
 * egdesk-vpc-http.mjs
 *
 * Loopback-guarded Virtual PC (VPC) session lifecycle, Owner Resource Broker feed,
 * unidirectional ontology proposal, P15 honest source resolution, read-only VPC
 * thread inspection, and safe legacy QA migration HTTP routes under `/v1/vpc/`.
 *
 * Routes:
 *   GET  /v1/vpc/sessions
 *   POST /v1/vpc/sessions
 *   GET  /v1/vpc/sessions/:id
 *   POST /v1/vpc/sessions/:id/lease
 *   POST /v1/vpc/sessions/:id/revoke
 *   POST /v1/vpc/sessions/:id/archive
 *   POST /v1/vpc/sessions/:id/purge
 *   POST /v1/vpc/sessions/:id/feed
 *   POST /v1/vpc/sessions/:id/ontology/propose
 *   POST /v1/vpc/sessions/:id/ontology/proposals
 *   GET  /v1/vpc/proposals
 *   POST /v1/vpc/proposals/:proposalId/approve
 *   POST /v1/vpc/proposals/:proposalId/reject
 *   POST /v1/vpc/source-resolve
 *   GET  /v1/vpc/sessions/:id/source
 *   GET  /v1/vpc/sessions/:id/threads
 *   GET  /v1/vpc/sessions/:id/threads/:threadId/history
 *   POST /v1/vpc/sessions/:id/chat/messages
 *   POST /v1/vpc/sessions/:id/chat/feed-turn
 *   GET  /v1/vpc/receipts
 *   GET  /v1/vpc/sessions/:id/receipts
 *   POST /v1/vpc/migrate-legacy-qa
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { extractErrorText } from './egdesk-error-text.mjs'
import {
  hasSymlinkAncestorSync,
  isOwnedAndPrivate,
  isPrivateSqliteFile,
} from './egdesk-private-files.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  validateVpcId,
} from './egdesk-vpc-session.mjs'
import { createLocalLoopbackBrokerTransport } from './egdesk-resource-broker.mjs'
import {
  migrateLegacyQaThreadsToVpc,
  openVpcOntologyProposalStore,
  prepareOntologyProposalFromVpc,
  proposeOntologyFactFromVpc,
  resolveVpcOntologySource,
} from './egdesk-vpc-ontology-bridge.mjs'
import {
  redactLocalPathsInSnippet,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

export const VPC_HTTP_PREFIX = '/v1/vpc/'
const MAX_BODY_BYTES = 128 * 1024
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const FORBIDDEN_MIGRATION_FILTER_KEYS = new Set(['predicate', 'code', 'eval', 'script', 'sql', 'fn', 'where', 'expression'])
const DEFAULT_LEGACY_QA_VPC_ID = 'vpc:legacy-qa-202611'
const MAX_THREADS_LIMIT = 500
const DEFAULT_THREADS_LIMIT = 100
const MAX_THREADS_OFFSET = 100000
const MAX_RECEIPTS_LIMIT = 500
const DEFAULT_RECEIPTS_LIMIT = 50
const MAX_HISTORY_LIMIT = 200
const DEFAULT_HISTORY_LIMIT = 100
const MAX_PROPOSALS_LIMIT = 500
const DEFAULT_PROPOSALS_LIMIT = 100
const MAX_SEARCH_QUERY_CHARS = 200
const MAX_FEED_TURN_PROMPT_CHARS = 4000
const MAX_FEED_TURN_EXCERPT_CHARS = 1200
const MAX_VPC_CHAT_TEXT_BYTES = 32 * 1024
const MAX_VPC_CHAT_TITLE_CHARS = 240
const MAX_PROPOSAL_REASON_CHARS = 240
const SAFE_THREAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,159}$/
const SAFE_PROPOSAL_ID_RE = /^prop-[A-Za-z0-9_-]{8,96}$/
const ALLOWED_CHAT_ROLES = new Set(['user', 'assistant'])
const MAX_MIGRATION_THREAD_IDS = 500

const EXTRA_HOST_PATH_RE = /(?:file:\/\/(?:localhost)?\/[^\s"'`<>|),;]+|(?<![A-Za-z0-9._:/-])\/(?:private\/(?:tmp|var)|Users|home|tmp|var|etc|opt|Library)\/[^\s"'`<>|),;]+|(?<![A-Za-z0-9._:/-])[A-Za-z]:\\[^\s"'`<>|),;]+)/gi

function isPlainObject(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
}

function clampHttpStatus(raw, fallback = 400) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return fallback
  const n = typeof raw === 'number' ? raw : (raw.trim() ? Number(raw.trim()) : NaN)
  if (Number.isInteger(n) && n >= 400 && n <= 599) return n
  return fallback
}

function stripDangerousKeysDeep(val, depth = 0, maxDepth = 16) {
  if (depth > maxDepth) return null
  if (Array.isArray(val)) {
    return val.map(item => stripDangerousKeysDeep(item, depth + 1, maxDepth))
  }
  if (isPlainObject(val)) {
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      if (UNSAFE_KEYS.has(k)) continue
      const clean = stripDangerousKeysDeep(v, depth + 1, maxDepth)
      if (clean !== undefined) out[k] = clean
    }
    return out
  }
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean' || val === null) {
    return val
  }
  return undefined
}

function hasUnsafeKeysDeep(val, depth = 0, maxDepth = 16, seen = new WeakSet()) {
  if (depth > maxDepth || !val || typeof val !== 'object') return false
  if (seen.has(val)) return false
  seen.add(val)
  try {
    if (Array.isArray(val)) {
      return val.some(item => hasUnsafeKeysDeep(item, depth + 1, maxDepth, seen))
    }
    for (const k of Object.keys(val)) {
      if (UNSAFE_KEYS.has(k)) return true
      if (hasUnsafeKeysDeep(val[k], depth + 1, maxDepth, seen)) return true
    }
    return false
  } finally {
    seen.delete(val)
  }
}

function clampQueryLimit(raw, defaultVal, maxVal) {
  if (raw === null || raw === undefined || raw === '') return defaultVal
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed)) return defaultVal
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed)) return defaultVal
  return Math.max(1, Math.min(maxVal, parsed))
}

function clampQueryOffset(raw, defaultVal = 0, maxVal = MAX_THREADS_OFFSET) {
  if (raw === null || raw === undefined || raw === '') return defaultVal
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed)) return defaultVal
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed)) return defaultVal
  return Math.max(0, Math.min(maxVal, parsed))
}

function sanitizeSearchQuery(raw) {
  if (typeof raw !== 'string') return ''
  return raw.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_SEARCH_QUERY_CHARS)
}

function parseOptionalBeforeSeq(raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null }
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, code: 'INVALID_HISTORY_QUERY', error: 'beforeSeq must be a non-negative integer' }
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { ok: false, code: 'INVALID_HISTORY_QUERY', error: 'beforeSeq must be a non-negative integer' }
  }
  return { ok: true, value: parsed }
}

function decodeAndValidateProposalId(rawSegment) {
  if (typeof rawSegment !== 'string' || !rawSegment) {
    return { ok: false, code: 'INVALID_PROPOSAL_ID', error: 'Proposal identifier is required' }
  }
  let decoded
  try {
    decoded = decodeURIComponent(rawSegment)
  } catch {
    return { ok: false, code: 'INVALID_PROPOSAL_ID', error: 'Malformed proposal identifier encoding' }
  }
  const clean = decoded.trim()
  if (!clean || !SAFE_PROPOSAL_ID_RE.test(clean)) {
    return { ok: false, code: 'INVALID_PROPOSAL_ID', error: 'Invalid proposal identifier' }
  }
  return { ok: true, proposalId: clean }
}

function clipTextSafe(text, maxLen) {
  const s = typeof text === 'string' ? text.toWellFormed() : ''
  if (s.length <= maxLen) return s
  let cut = maxLen
  if (cut > 0 && cut < s.length) {
    const prev = s.charCodeAt(cut - 1)
    const next = s.charCodeAt(cut)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      cut -= 1
    }
  }
  return `${s.slice(0, Math.max(0, cut - 1)).trimEnd()}…`
}

function validateThreadIdValue(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 160 || trimmed.includes('..') || !SAFE_THREAD_ID_RE.test(trimmed)) {
    return null
  }
  return trimmed
}

function decodeAndValidateThreadId(rawSegment) {
  if (typeof rawSegment !== 'string' || !rawSegment) {
    return { ok: false, code: 'INVALID_THREAD_ID', error: 'Thread identifier is required' }
  }
  let decoded
  try {
    decoded = decodeURIComponent(rawSegment)
  } catch {
    return { ok: false, code: 'INVALID_THREAD_ID', error: 'Malformed thread identifier encoding' }
  }
  const clean = validateThreadIdValue(decoded)
  if (!clean) {
    return { ok: false, code: 'INVALID_THREAD_ID', error: 'Invalid thread identifier' }
  }
  return { ok: true, threadId: clean }
}

export function sanitizeVpcErrorText(raw, maxLen = 300) {
  const base = typeof raw === 'string' ? raw : extractErrorText(raw)
  if (!base) return 'Virtual PC request failed'
  let s = base
  try {
    s = redactLocalPathsInSnippet(s, '[local-path]')
    const redacted = redactSensitiveText(s, {
      placeholder: '[REDACTED]',
      includePrivateKeys: true,
      includeKeyValues: true,
      includePii: true,
      preserveBearerPrefix: true,
    })
    s = typeof redacted === 'string' ? redacted : (typeof redacted?.text === 'string' ? redacted.text : s)
  } catch {}
  s = s.toWellFormed()
    .replace(EXTRA_HOST_PATH_RE, '[local-path]')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return 'Virtual PC request failed'
  return s.length <= maxLen ? s : `${s.slice(0, maxLen - 1).trimEnd()}…`
}

function sanitizeSnippetString(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  let s = raw
  try {
    s = redactLocalPathsInSnippet(s, '[local-path]')
    const redacted = redactSensitiveText(s, {
      placeholder: '[REDACTED]',
      includePrivateKeys: true,
      includeKeyValues: true,
      includePii: true,
      preserveBearerPrefix: true,
    })
    s = typeof redacted === 'string' ? redacted : (typeof redacted?.text === 'string' ? redacted.text : s)
  } catch {}
  return s.toWellFormed().replace(EXTRA_HOST_PATH_RE, '[local-path]')
}

function sanitizeDeepStrings(val, depth = 0, maxDepth = 12) {
  if (depth > maxDepth) return null
  if (typeof val === 'string') return sanitizeSnippetString(val)
  if (Array.isArray(val)) return val.map(item => sanitizeDeepStrings(item, depth + 1, maxDepth))
  if (isPlainObject(val)) {
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      if (UNSAFE_KEYS.has(k) || v === undefined) continue
      out[k] = sanitizeDeepStrings(v, depth + 1, maxDepth)
    }
    return out
  }
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return val
  return null
}

function sanitizeFeedDataDeep(val, depth = 0, maxDepth = 12) {
  if (depth > maxDepth) return null
  if (typeof val === 'string') {
    let s = val.toWellFormed()
    try {
      s = redactLocalPathsInSnippet(s, '[local-path]')
    } catch {}
    return s.replace(EXTRA_HOST_PATH_RE, '[local-path]')
  }
  if (Array.isArray(val)) return val.map(item => sanitizeFeedDataDeep(item, depth + 1, maxDepth))
  if (isPlainObject(val)) {
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      if (UNSAFE_KEYS.has(k) || v === undefined) continue
      out[k] = sanitizeFeedDataDeep(v, depth + 1, maxDepth)
    }
    return out
  }
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return val
  return null
}

function safeBasename(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return ''
  return path.basename(rawPath.trim())
}

function sanitizeLeaseForHttp(lease) {
  if (!isPlainObject(lease)) return null
  const allowPaths = Array.isArray(lease.allowPaths) ? lease.allowPaths : []
  return {
    id: typeof lease.id === 'string' ? sanitizeSnippetString(lease.id) : (lease.id ?? null),
    allowTools: Array.isArray(lease.allowTools) ? [...lease.allowTools] : [],
    allowBoardIds: Array.isArray(lease.allowBoardIds) ? [...lease.allowBoardIds] : [],
    allowPathCount: allowPaths.length,
    allowPathLabels: allowPaths.map(p => sanitizeSnippetString(safeBasename(String(p)))).filter(Boolean),
    maxBytes: lease.maxBytes ?? null,
    issuedAt: lease.issuedAt ?? null,
    expiresAt: lease.expiresAt ?? null,
    revokedAt: lease.revokedAt ?? null,
    revokedReason: lease.revokedReason ? sanitizeVpcErrorText(lease.revokedReason, 240) : null,
    ...(lease.notes ? { notes: sanitizeSnippetString(lease.notes) } : {}),
  }
}

function sanitizeSessionForHttp(session) {
  if (!isPlainObject(session)) return null
  const transcriptFilename = sanitizeSnippetString(
    safeBasename(session.transcriptStorePath || session.transcriptSink?.path || ''),
  )
  return {
    vpcId: session.vpcId,
    slug: session.slug,
    label: sanitizeSnippetString(session.label || ''),
    status: session.status,
    resourceHost: typeof session.resourceHost === 'string'
      ? sanitizeSnippetString(session.resourceHost)
      : session.resourceHost,
    agentHost: session.agentHost,
    agentProfileId: typeof session.agentProfileId === 'string'
      ? sanitizeSnippetString(session.agentProfileId)
      : session.agentProfileId,
    computeAccount: sanitizeDeepStrings(session.computeAccount),
    transcriptSink: {
      kind: session.transcriptSink?.kind || 'sqlite',
      isolatedFromOwner: session.transcriptSink?.isolatedFromOwner !== false,
      filename: transcriptFilename,
    },
    transcriptFilename,
    ontologySink: typeof session.ontologySink === 'string'
      ? sanitizeSnippetString(session.ontologySink)
      : session.ontologySink,
    isolationNotice: session.isolationNotice || VPC_ISOLATION_NOTICE,
    lease: sanitizeLeaseForHttp(session.lease),
    leaseRevision: session.leaseRevision,
    revokedAt: session.revokedAt ?? null,
    archivedAt: session.archivedAt ?? null,
    transcriptsPurgedAt: session.transcriptsPurgedAt ?? null,
    transcriptsPurgedReason: session.transcriptsPurgedReason ? sanitizeVpcErrorText(session.transcriptsPurgedReason, 240) : null,
    createdAt: session.createdAt ?? null,
    updatedAt: session.updatedAt ?? null,
  }
}

function sanitizeLeaseCheckForHttp(leaseCheck) {
  if (!isPlainObject(leaseCheck)) {
    return { active: false, code: 'UNKNOWN', reason: null, vpcId: null, leaseRevision: null }
  }
  return {
    active: Boolean(leaseCheck.active),
    code: leaseCheck.code || (leaseCheck.active ? 'LEASE_ACTIVE' : 'UNKNOWN'),
    reason: leaseCheck.reason ? sanitizeVpcErrorText(leaseCheck.reason, 240) : null,
    vpcId: leaseCheck.vpcId ?? null,
    leaseRevision: leaseCheck.leaseRevision ?? null,
    ...(leaseCheck.archived !== undefined ? { archived: Boolean(leaseCheck.archived) } : {}),
    ...(leaseCheck.purged !== undefined ? { purged: Boolean(leaseCheck.purged) } : {}),
  }
}

function sanitizeSourceResolutionForHttp(source) {
  if (!isPlainObject(source)) return null
  const out = { ...source }
  if ('transcriptStorePath' in out) {
    if (typeof out.transcriptStorePath === 'string' && out.transcriptStorePath) {
      out.transcriptFilename = safeBasename(out.transcriptStorePath)
    }
    delete out.transcriptStorePath
  }
  return sanitizeDeepStrings(out)
}

function parseBoolParam(raw, fallback = false) {
  if (raw === null || raw === undefined || raw === '') return fallback
  const lower = String(raw).trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(lower)) return true
  if (['0', 'false', 'no', 'off'].includes(lower)) return false
  return fallback
}

function decodeAndValidateVpcId(rawSegment) {
  if (typeof rawSegment !== 'string' || !rawSegment) {
    return { ok: false, code: 'INVALID_VPC_ID', error: 'Virtual PC identifier is required' }
  }
  let decoded
  try {
    decoded = decodeURIComponent(rawSegment)
  } catch {
    return { ok: false, code: 'INVALID_VPC_ID', error: 'Malformed Virtual PC identifier encoding' }
  }
  try {
    return { ok: true, vpcId: validateVpcId(decoded) }
  } catch (err) {
    return {
      ok: false,
      code: err?.code || 'INVALID_VPC_ID',
      error: sanitizeVpcErrorText(err?.message || 'Invalid Virtual PC identifier'),
    }
  }
}

function statusForFeedErrorCode(code) {
  switch (code) {
    case 'VPC_NOT_FOUND':
    case 'PATH_NOT_FOUND':
      return 404
    case 'INVALID_VPC_ID':
    case 'INVALID_PATH':
    case 'BOARD_ID_REQUIRED':
    case 'NOT_A_REGULAR_FILE':
    case 'NOT_A_DIRECTORY':
      return 400
    case 'PAYLOAD_TOO_LARGE':
      return 413
    case 'BROKER_DEPENDENCY_UNAVAILABLE':
      return 503
    case 'LEASE_REVOKED':
    case 'LEASE_REVOKED_MID_FLIGHT':
    case 'LEASE_EXPIRED':
    case 'LEASE_REVISION_MISMATCH':
    case 'TOOL_NOT_PERMITTED':
    case 'FORBIDDEN_LEASE_SCOPE':
    case 'PATH_TRAVERSAL_BLOCKED':
    case 'SYMLINK_ESCAPE_BLOCKED':
    case 'SENSITIVE_PATH_BLOCKED':
    case 'PATH_NOT_PERMITTED':
    case 'BOARD_NOT_PERMITTED':
    case 'FORBIDDEN_BOARD_SCOPE':
      return 403
    default:
      return 400
  }
}

function statusForOntologyErrorCode(code, explicitHttpStatus = null) {
  if (Number.isInteger(explicitHttpStatus) && explicitHttpStatus >= 400 && explicitHttpStatus <= 599) {
    return explicitHttpStatus
  }
  switch (code) {
    case 'VPC_NOT_FOUND':
    case 'PROPOSAL_NOT_FOUND':
      return 404
    case 'HUMAN_FACT_OVERWRITE_BLOCKED':
    case 'MEMORY_PROHIBITED':
    case 'ONTOLOGY_CHANGE_REFUSED':
    case 'PROPOSAL_ALREADY_DECIDED':
    case 'VPC_PURGED':
      return 409
    case 'LEASE_REVOKED':
    case 'LEASE_REVOKED_MID_FLIGHT':
    case 'LEASE_EXPIRED':
    case 'LEASE_REVISION_MISMATCH':
    case 'TOOL_NOT_PERMITTED':
    case 'FORBIDDEN_LEASE_SCOPE':
      return 403
    case 'INVALID_ONTOLOGY_STORE':
      return 503
    default:
      return 400
  }
}

export function buildLegacyMigrationPredicate(rawBody) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, code: 'INVALID_MIGRATION_OPTIONS', error: 'Migration request body must be a JSON object' }
  }
  for (const forbidden of FORBIDDEN_MIGRATION_FILTER_KEYS) {
    if (Object.hasOwn(rawBody, forbidden) || (isPlainObject(rawBody.filter) && Object.hasOwn(rawBody.filter, forbidden))) {
      return {
        ok: false,
        code: 'UNSAFE_MIGRATION_FILTER',
        error: `Executable or raw query field "${forbidden}" is not allowed; use beforeIso, beforeMs, or threadIds.`,
      }
    }
  }
  if (rawBody.filter !== undefined && !isPlainObject(rawBody.filter)) {
    return { ok: false, code: 'INVALID_MIGRATION_FILTER', error: 'filter must be a plain object' }
  }
  const src = isPlainObject(rawBody.filter) ? rawBody.filter : rawBody

  let beforeIsoMs = null
  if (src.beforeIso !== undefined && src.beforeIso !== null) {
    if (typeof src.beforeIso !== 'string' || !src.beforeIso.trim()) {
      return { ok: false, code: 'INVALID_MIGRATION_FILTER', error: 'beforeIso must be a valid ISO-8601 date string' }
    }
    const parsed = Date.parse(src.beforeIso.trim())
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { ok: false, code: 'INVALID_MIGRATION_FILTER', error: 'beforeIso must be a valid ISO-8601 date string' }
    }
    beforeIsoMs = parsed
  }

  let beforeMs = null
  if (src.beforeMs !== undefined && src.beforeMs !== null) {
    if (!Number.isSafeInteger(src.beforeMs) || src.beforeMs < 0) {
      return { ok: false, code: 'INVALID_MIGRATION_FILTER', error: 'beforeMs must be a non-negative integer timestamp' }
    }
    beforeMs = src.beforeMs
  }

  let threadIdSet = null
  if (src.threadIds !== undefined && src.threadIds !== null) {
    if (!Array.isArray(src.threadIds) || src.threadIds.length === 0 || src.threadIds.length > MAX_MIGRATION_THREAD_IDS) {
      return {
        ok: false,
        code: 'INVALID_MIGRATION_FILTER',
        error: `threadIds must be a non-empty array of at most ${MAX_MIGRATION_THREAD_IDS} identifiers`,
      }
    }
    const cleanSet = new Set()
    for (const item of src.threadIds) {
      if (typeof item !== 'string' || !item.trim() || item.includes('\0') || item.length > 512) {
        return { ok: false, code: 'INVALID_MIGRATION_FILTER', error: 'Each threadId must be a valid non-empty string' }
      }
      cleanSet.add(item.trim())
    }
    threadIdSet = cleanSet
  }

  if (beforeIsoMs === null && beforeMs === null && threadIdSet === null) {
    return {
      ok: false,
      code: 'MIGRATION_FILTER_REQUIRED',
      error: 'At least one declarative filter (beforeIso, beforeMs, or threadIds) is required.',
    }
  }

  const effectiveBeforeMs = beforeIsoMs !== null && beforeMs !== null
    ? Math.min(beforeIsoMs, beforeMs)
    : (beforeIsoMs ?? beforeMs)

  const predicate = (thread) => {
    if (effectiveBeforeMs !== null) {
      const createdAt = Number(thread?.createdAt)
      if (!Number.isFinite(createdAt) || createdAt >= effectiveBeforeMs) return false
    }
    if (threadIdSet !== null) {
      const matchClient = typeof thread?.clientThreadId === 'string' && threadIdSet.has(thread.clientThreadId)
      const matchLocal = typeof thread?.localConversationId === 'string' && threadIdSet.has(thread.localConversationId)
      if (!matchClient && !matchLocal) return false
    }
    return true
  }

  return { ok: true, predicate }
}

function sanitizeThreadIdField(raw) {
  if (typeof raw !== 'string') return raw ?? null
  if (!raw) return ''
  return sanitizeSnippetString(raw).replace(/[\t\r\n]+/g, ' ').trim()
}

function sanitizeThreadRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    localConversationId: sanitizeThreadIdField(row.local_conversation_id),
    clientThreadId: sanitizeThreadIdField(row.client_thread_id),
    conversationId: sanitizeThreadIdField(row.conversation_id),
    title: typeof row.title === 'string' ? sanitizeSnippetString(row.title) : null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    lastSeq: row.last_seq ?? 0,
    engineId: sanitizeThreadIdField(row.engine_id),
    engineProfileId: sanitizeThreadIdField(row.engine_profile_id),
    agentProfileId: typeof row.agent_profile_id === 'string' ? sanitizeSnippetString(row.agent_profile_id) : null,
    boardId: sanitizeThreadIdField(row.board_id),
  }
}

function verifyExistingVpcChatDbPath(dbPath, registry = null, ownerDbPath = null) {
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0')) {
    return { ok: false, status: 403, code: 'INVALID_STORE_SCOPE', error: 'Invalid VPC transcript path' }
  }
  const resolved = path.resolve(dbPath)
  const parentDir = path.dirname(resolved)
  if (hasSymlinkAncestorSync(parentDir)) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_STORE_SCOPE',
      error: 'VPC transcript directory must not traverse a symlink',
    }
  }
  let parentStat
  let canonicalParent
  try {
    parentStat = fs.lstatSync(parentDir)
    canonicalParent = fs.realpathSync.native(parentDir)
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { ok: true, missing: true, canonicalPath: null }
    }
    return {
      ok: false,
      status: 500,
      code: 'VPC_TRANSCRIPT_READ_FAILED',
      error: 'Could not inspect VPC transcript directory',
    }
  }
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || !isOwnedAndPrivate(canonicalParent, parentStat, 0o077)) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_STORE_SCOPE',
      error: 'VPC transcript directory must be owned and private (0700)',
    }
  }
  if (typeof registry?.chatDir === 'string' && registry.chatDir.trim()) {
    if (hasSymlinkAncestorSync(registry.chatDir)) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_STORE_SCOPE',
        error: 'VPC chat directory must not traverse a symlink',
      }
    }
    let canonicalChatDir
    try {
      canonicalChatDir = fs.realpathSync.native(registry.chatDir)
    } catch {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_STORE_SCOPE',
        error: 'VPC chat directory could not be verified',
      }
    }
    if (canonicalParent !== canonicalChatDir) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_STORE_SCOPE',
        error: 'VPC transcript path escaped isolated chat directory',
      }
    }
  }
  const canonicalPath = path.join(canonicalParent, path.basename(resolved))
  if (typeof ownerDbPath === 'string' && ownerDbPath.trim()) {
    try {
      if (fs.existsSync(ownerDbPath) && fs.realpathSync.native(ownerDbPath) === canonicalPath) {
        return {
          ok: false,
          status: 403,
          code: 'INVALID_STORE_SCOPE',
          error: 'VPC chat path must never overlap owner chat database',
        }
      }
    } catch {
      // Ignore realpath failures on missing owner DB; lexical equality check still runs below.
    }
    if (path.resolve(ownerDbPath) === canonicalPath) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_STORE_SCOPE',
        error: 'VPC chat path must never overlap owner chat database',
      }
    }
  }
  let stat
  try {
    stat = fs.lstatSync(canonicalPath)
  } catch (err) {
    if (err?.code === 'ENOENT') {
      for (const suffix of ['-wal', '-shm', '-journal']) {
        try {
          if (!isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: true })) {
            return {
              ok: false,
              status: 403,
              code: 'INVALID_STORE_SCOPE',
              error: 'VPC transcript sidecar must be a private, unlinked regular file (0600)',
            }
          }
        } catch {
          return {
            ok: false,
            status: 403,
            code: 'INVALID_STORE_SCOPE',
            error: 'VPC transcript sidecar could not be verified',
          }
        }
      }
      return { ok: true, missing: true, canonicalPath }
    }
    return {
      ok: false,
      status: 500,
      code: 'VPC_TRANSCRIPT_READ_FAILED',
      error: 'Could not inspect VPC transcript store',
    }
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !isOwnedAndPrivate(canonicalPath, stat, 0o077)) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_STORE_SCOPE',
      error: 'VPC transcript database must be a private, unlinked regular file (0600)',
    }
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      if (!isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: suffix !== '' })) {
        return {
          ok: false,
          status: 403,
          code: 'INVALID_STORE_SCOPE',
          error: 'VPC transcript database and sidecars must be private, unlinked regular files (0600)',
        }
      }
    } catch {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_STORE_SCOPE',
        error: 'VPC transcript database could not be verified',
      }
    }
  }
  return { ok: true, missing: false, canonicalPath }
}

function isSqliteReadOnlyRecoveryError(err) {
  if (!err || typeof err !== 'object') return false
  const code = err.errcode
  if (code === 8 || code === 264) return true
  const text = `${err.errstr || ''} ${err.message || ''}`
  return /SQLITE_READONLY(?:_RECOVERY)?|attempt to write a readonly database/i.test(text)
}

function assertPrivateExistingSqliteAndSidecars(canonicalPath) {
  let fd = null
  try {
    fd = fs.openSync(canonicalPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    const fstat = fs.fstatSync(fd)
    if (!fstat.isFile() || fstat.nlink !== 1 || !isOwnedAndPrivate(canonicalPath, fstat, 0o077)) {
      throw Object.assign(
        new Error('VPC transcript database must be a private, unlinked regular file (0600)'),
        { code: 'INVALID_STORE_SCOPE', httpStatus: 403 },
      )
    }
  } catch (err) {
    if (err?.code === 'INVALID_STORE_SCOPE') throw err
    if (err?.code === 'ELOOP') {
      throw Object.assign(
        new Error('VPC transcript database must not be a symlink'),
        { code: 'INVALID_STORE_SCOPE', httpStatus: 403 },
      )
    }
    throw err
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    let ok = false
    try {
      ok = isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: true })
    } catch {
      ok = false
    }
    if (!ok) {
      throw Object.assign(
        new Error('VPC transcript sidecar must be a private, unlinked regular file (0600)'),
        { code: 'INVALID_STORE_SCOPE', httpStatus: 403 },
      )
    }
  }
}

function hasPendingSqliteRecoverySidecar(canonicalPath) {
  for (const suffix of ['-wal', '-journal']) {
    const sidecarPath = `${canonicalPath}${suffix}`
    let st
    try {
      st = fs.lstatSync(sidecarPath)
    } catch (err) {
      if (err?.code === 'ENOENT') continue
      throw Object.assign(
        new Error('VPC transcript sidecar could not be verified'),
        { code: 'INVALID_STORE_SCOPE', httpStatus: 403 },
      )
    }
    if (!st.isFile() || st.isSymbolicLink() || st.nlink > 1) {
      throw Object.assign(
        new Error('VPC transcript sidecar must be a private, unlinked regular file (0600)'),
        { code: 'INVALID_STORE_SCOPE', httpStatus: 403 },
      )
    }
    if (st.size > 0) return true
  }
  return false
}

function recoverVpcSqliteWalSync(canonicalPath) {
  assertPrivateExistingSqliteAndSidecars(canonicalPath)
  const recDb = new DatabaseSync(canonicalPath)
  try {
    recDb.exec('PRAGMA busy_timeout = 5000;')
    // Force SQLite WAL index / hot rollback-journal recovery before truncating WAL.
    recDb.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()
    try {
      recDb.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // If a concurrent live writer holds a checkpoint lock, the read handle still reads committed frames.
    }
  } finally {
    try { recDb.close() } catch {}
  }
}

function openVpcSqliteReadOnly(canonicalPath) {
  if (hasPendingSqliteRecoverySidecar(canonicalPath)) {
    try {
      recoverVpcSqliteWalSync(canonicalPath)
    } catch (err) {
      if (err?.code === 'INVALID_STORE_SCOPE') throw err
      // If the verified DB file is intentionally read-only (e.g. 0400), still attempt readOnly open below.
    }
  }

  let db = null
  try {
    db = new DatabaseSync(canonicalPath, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 5000;')
    db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()
    return db
  } catch (err) {
    if (db) {
      try { db.close() } catch {}
      db = null
    }
    if (!isSqliteReadOnlyRecoveryError(err)) {
      throw err
    }
    recoverVpcSqliteWalSync(canonicalPath)
    let retryDb = null
    try {
      retryDb = new DatabaseSync(canonicalPath, { readOnly: true })
      retryDb.exec('PRAGMA busy_timeout = 5000;')
      retryDb.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()
      return retryDb
    } catch (retryErr) {
      if (retryDb) {
        try { retryDb.close() } catch {}
        retryDb = null
      }
      if (!isSqliteReadOnlyRecoveryError(retryErr)) {
        throw retryErr
      }
      assertPrivateExistingSqliteAndSidecars(canonicalPath)
      const qDb = new DatabaseSync(canonicalPath)
      try {
        qDb.exec('PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;')
        return qDb
      } catch (qErr) {
        try { qDb.close() } catch {}
        throw qErr
      }
    }
  }
}

function queryMessageCountsByConversationId(db, tableSet, localIds) {
  const counts = new Map()
  const uniqueIds = [...new Set(localIds.filter(id => typeof id === 'string' && id.length > 0))]
  if (!uniqueIds.length) return counts

  let hasMsgConv = false
  let hasMsgLocalId = false
  if (tableSet.has('messages')) {
    const msgCols = new Set(db.prepare('PRAGMA table_info("messages")').all().map(c => c.name))
    hasMsgConv = msgCols.has('local_conversation_id')
    hasMsgLocalId = hasMsgConv && msgCols.has('local_message_id')
  }

  let hasNmConv = false
  let hasNmLocalId = false
  if (tableSet.has('native_messages')) {
    const nmCols = new Set(db.prepare('PRAGMA table_info("native_messages")').all().map(c => c.name))
    hasNmConv = nmCols.has('local_conversation_id')
    hasNmLocalId = hasNmConv && nmCols.has('local_message_id')
  }

  if (!hasMsgConv && !hasNmConv) return counts

  const CHUNK_SIZE = 200
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE)
    const placeholders = chunk.map(() => '?').join(', ')
    let rows = []
    if (hasMsgLocalId && hasNmLocalId) {
      rows = db.prepare(`
        SELECT "local_conversation_id" AS cid, COUNT(*) AS cnt FROM (
          SELECT "local_conversation_id", "local_message_id" FROM "messages" WHERE "local_conversation_id" IN (${placeholders})
          UNION
          SELECT "local_conversation_id", "local_message_id" FROM "native_messages" WHERE "local_conversation_id" IN (${placeholders})
        ) GROUP BY "local_conversation_id"
      `).all(...chunk, ...chunk)
    } else if (hasMsgConv) {
      rows = db.prepare(`
        SELECT "local_conversation_id" AS cid, COUNT(*) AS cnt
        FROM "messages"
        WHERE "local_conversation_id" IN (${placeholders})
        GROUP BY "local_conversation_id"
      `).all(...chunk)
    } else if (hasNmConv) {
      rows = db.prepare(`
        SELECT "local_conversation_id" AS cid, COUNT(*) AS cnt
        FROM "native_messages"
        WHERE "local_conversation_id" IN (${placeholders})
        GROUP BY "local_conversation_id"
      `).all(...chunk)
    }
    for (const row of rows) {
      if (typeof row?.cid === 'string') {
        counts.set(row.cid, Number(row.cnt) || 0)
      }
    }
  }
  return counts
}

function readVpcThreadsReadOnly(dbPath, limit, { registry = null, ownerDbPath = null, offset = 0, q = '' } = {}) {
  const verified = verifyExistingVpcChatDbPath(dbPath, registry, ownerDbPath)
  if (!verified.ok) {
    return verified
  }
  if (verified.missing) {
    return { ok: true, missing: true, total: 0, matchedTotal: 0, threads: [] }
  }

  const db = openVpcSqliteReadOnly(verified.canonicalPath)
  try {
    const tableSet = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name),
    )
    if (!tableSet.has('threads')) {
      return { ok: true, missing: false, total: 0, matchedTotal: 0, threads: [] }
    }
    const cols = new Set(
      db.prepare('PRAGMA table_info("threads")').all().map(c => c.name),
    )
    const selectCols = [
      'local_conversation_id',
      'client_thread_id',
      'conversation_id',
      'title',
      'created_at',
      'updated_at',
      'last_seq',
      'engine_id',
      'engine_profile_id',
      'agent_profile_id',
      'board_id',
    ].filter(c => cols.has(c))

    if (!selectCols.length) {
      return { ok: true, missing: false, total: 0, matchedTotal: 0, threads: [] }
    }
    const total = Number(db.prepare('SELECT COUNT(*) AS cnt FROM "threads"').get()?.cnt) || 0
    let hasRowid = true
    try {
      db.prepare('SELECT rowid FROM "threads" LIMIT 0')
    } catch {
      hasRowid = false
    }
    const rowidSuffix = hasRowid ? ', rowid DESC' : ''
    const tieBreakCol = cols.has('local_conversation_id')
      ? `"local_conversation_id" DESC${rowidSuffix}`
      : (cols.has('client_thread_id')
        ? `"client_thread_id" DESC${rowidSuffix}`
        : (hasRowid ? 'rowid DESC' : `"${selectCols[0]}" DESC`))
    const orderCol = cols.has('updated_at')
      ? (cols.has('created_at')
        ? `"updated_at" DESC, "created_at" DESC, ${tieBreakCol}`
        : `"updated_at" DESC, ${tieBreakCol}`)
      : (cols.has('created_at') ? `"created_at" DESC, ${tieBreakCol}` : (hasRowid ? 'rowid DESC' : tieBreakCol))
    const quoted = selectCols.map(c => `"${c}"`).join(', ')
    const qLower = typeof q === 'string' ? q.trim().toLowerCase() : ''

    let pageThreads = []
    let matchedTotal = total
    let pageLocalIds = []

    if (qLower) {
      const allRows = db
        .prepare(`SELECT ${quoted} FROM "threads" ORDER BY ${orderCol} LIMIT 10000`)
        .all()
      const matchedPairs = []
      for (const row of allRows) {
        const sanitized = sanitizeThreadRow(row)
        const haystack = [
          sanitized.title,
          sanitized.clientThreadId,
          sanitized.localConversationId,
          sanitized.conversationId,
        ].filter(v => typeof v === 'string' && v).join(' ').toLowerCase()
        if (haystack.includes(qLower)) {
          matchedPairs.push({ rawLocalId: row.local_conversation_id, sanitized })
        }
      }
      matchedTotal = matchedPairs.length
      const sliced = matchedPairs.slice(offset, offset + limit)
      pageLocalIds = sliced.map(p => p.rawLocalId)
      pageThreads = sliced.map(p => p.sanitized)
    } else {
      const rows = db
        .prepare(`SELECT ${quoted} FROM "threads" ORDER BY ${orderCol} LIMIT ? OFFSET ?`)
        .all(limit, offset)
      pageLocalIds = rows.map(r => r.local_conversation_id)
      pageThreads = rows.map(sanitizeThreadRow)
    }

    const msgCounts = queryMessageCountsByConversationId(db, tableSet, pageLocalIds)
    const threads = pageThreads.map((item, idx) => ({
      ...item,
      messageCount: msgCounts.get(pageLocalIds[idx]) ?? 0,
    }))
    return { ok: true, missing: false, total, matchedTotal, threads }
  } finally {
    try { db.close() } catch {}
  }
}

function safeJsonParseObject(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function readVpcThreadHistoryReadOnly(
  dbPath,
  threadId,
  limit,
  { registry = null, ownerDbPath = null, beforeSeq = null, q = '' } = {},
) {
  const verified = verifyExistingVpcChatDbPath(dbPath, registry, ownerDbPath)
  if (!verified.ok) {
    return verified
  }
  if (verified.missing) {
    return { ok: false, status: 404, code: 'THREAD_NOT_FOUND', error: `Thread not found: ${threadId}` }
  }

  const db = openVpcSqliteReadOnly(verified.canonicalPath)
  try {
    const tableSet = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name),
    )
    if (!tableSet.has('threads')) {
      return { ok: false, status: 404, code: 'THREAD_NOT_FOUND', error: `Thread not found: ${threadId}` }
    }
    const threadCols = new Set(db.prepare('PRAGMA table_info("threads")').all().map(c => c.name))
    const matchCols = ['client_thread_id', 'local_conversation_id', 'conversation_id'].filter(c => threadCols.has(c))
    if (!matchCols.length) {
      return { ok: false, status: 404, code: 'THREAD_NOT_FOUND', error: `Thread not found: ${threadId}` }
    }
    const selectCols = [
      'local_conversation_id',
      'client_thread_id',
      'conversation_id',
      'title',
      'created_at',
      'updated_at',
      'last_seq',
      'engine_id',
      'engine_profile_id',
      'agent_profile_id',
      'board_id',
    ].filter(c => threadCols.has(c))
    const whereClause = matchCols.map(c => `"${c}" = ?`).join(' OR ')
    const threadRow = db
      .prepare(`SELECT ${selectCols.map(c => `"${c}"`).join(', ')} FROM "threads" WHERE ${whereClause} LIMIT 1`)
      .get(...matchCols.map(() => threadId))
    if (!threadRow) {
      return { ok: false, status: 404, code: 'THREAD_NOT_FOUND', error: `Thread not found: ${threadId}` }
    }

    const localId = threadRow.local_conversation_id ?? threadRow.client_thread_id
    const eventTsBySeq = new Map()
    const eventTsByMsgId = new Map()
    if (tableSet.has('events') && localId) {
      const evCols = new Set(db.prepare('PRAGMA table_info("events")').all().map(c => c.name))
      if (evCols.has('local_conversation_id') && evCols.has('seq') && evCols.has('ts')) {
        const selectEv = evCols.has('local_message_id')
          ? 'SELECT * FROM (SELECT "seq", "ts", "local_message_id" FROM "events" WHERE "local_conversation_id" = ? ORDER BY "seq" DESC LIMIT 2000) ORDER BY "seq" ASC'
          : 'SELECT * FROM (SELECT "seq", "ts" FROM "events" WHERE "local_conversation_id" = ? ORDER BY "seq" DESC LIMIT 2000) ORDER BY "seq" ASC'
        for (const ev of db.prepare(selectEv).all(localId)) {
          if (Number.isSafeInteger(ev.seq) && Number.isSafeInteger(ev.ts)) {
            eventTsBySeq.set(ev.seq, ev.ts)
          }
          if (typeof ev.local_message_id === 'string' && ev.local_message_id && Number.isSafeInteger(ev.ts)) {
            if (!eventTsByMsgId.has(ev.local_message_id)) eventTsByMsgId.set(ev.local_message_id, ev.ts)
          }
        }
      }
    }

    const nativeMsgIdByLocalId = new Map()
    if (tableSet.has('native_messages') && localId) {
      const nmCols = new Set(db.prepare('PRAGMA table_info("native_messages")').all().map(c => c.name))
      if (nmCols.has('local_conversation_id') && nmCols.has('local_message_id') && nmCols.has('message_id')) {
        for (const nm of db.prepare('SELECT "local_message_id", "message_id" FROM "native_messages" WHERE "local_conversation_id" = ? ORDER BY rowid DESC LIMIT 2000').all(localId)) {
          if (typeof nm.local_message_id === 'string' && typeof nm.message_id === 'string' && nm.message_id) {
            if (!nativeMsgIdByLocalId.has(nm.local_message_id)) {
              nativeMsgIdByLocalId.set(nm.local_message_id, nm.message_id)
            }
          }
        }
      }
    }

    const qLower = typeof q === 'string' ? q.trim().toLowerCase() : ''
    const hasBeforeSeq = Number.isSafeInteger(beforeSeq) && beforeSeq >= 0
    const mapMessageRow = (row) => {
      const parsed = typeof row.public_json === 'string' ? safeJsonParseObject(row.public_json) : null
      const localMessageId = row.local_message_id ?? parsed?.localMessageId ?? row.id ?? null
      const messageId = row.message_id
        ?? (localMessageId ? nativeMsgIdByLocalId.get(localMessageId) : null)
        ?? parsed?.messageId
        ?? localMessageId
      const rawRole = parsed?.role ?? row.role ?? 'user'
      const role = typeof rawRole === 'string' && rawRole.trim() ? sanitizeSnippetString(rawRole.trim()) : 'user'
      const rawText = typeof parsed?.text === 'string'
        ? parsed.text
        : (typeof parsed?.content === 'string'
          ? parsed.content
          : (typeof row.text === 'string' ? row.text : (typeof row.content === 'string' ? row.content : '')))
      const seq = row.last_seq ?? row.first_seq ?? parsed?.seq ?? row.seq ?? null
      const ts = (Number.isSafeInteger(parsed?.ts) ? parsed.ts : null)
        ?? (Number.isSafeInteger(parsed?.createdAt) ? parsed.createdAt : null)
        ?? (Number.isSafeInteger(row.ts) ? row.ts : null)
        ?? (Number.isSafeInteger(row.created_at) ? row.created_at : null)
        ?? (row.first_seq != null ? eventTsBySeq.get(row.first_seq) ?? null : null)
        ?? (localMessageId ? eventTsByMsgId.get(localMessageId) ?? null : null)
      return {
        localMessageId: localMessageId ? sanitizeSnippetString(String(localMessageId)) : null,
        messageId: messageId ? sanitizeSnippetString(String(messageId)) : null,
        role,
        text: sanitizeSnippetString(rawText),
        seq,
        ...(row.first_seq !== undefined ? { firstSeq: row.first_seq } : {}),
        ...(row.last_seq !== undefined ? { lastSeq: row.last_seq } : {}),
        ts,
        status: typeof parsed?.status === 'string' ? sanitizeSnippetString(parsed.status) : null,
        phase: typeof parsed?.phase === 'string' ? sanitizeSnippetString(parsed.phase) : null,
      }
    }

    let messages = []
    let total = 0
    let hasMore = false
    let rawMessagesTableCount = 0

    if (tableSet.has('messages') && localId) {
      const msgCols = new Set(db.prepare('PRAGMA table_info("messages")').all().map(c => c.name))
      if (msgCols.has('local_conversation_id')) {
        rawMessagesTableCount = Number(
          db.prepare('SELECT COUNT(*) AS cnt FROM "messages" WHERE "local_conversation_id" = ?').get(localId)?.cnt,
        ) || 0

        let ascOrderExpr
        let descOrderExpr
        const innerSelect = '*, rowid AS "_egdesk_rowid"'
        if (msgCols.has('first_seq') && msgCols.has('last_seq')) {
          ascOrderExpr = '"first_seq" ASC, "last_seq" ASC, "_egdesk_rowid" ASC'
          descOrderExpr = '"first_seq" DESC, "last_seq" DESC, "_egdesk_rowid" DESC'
        } else if (msgCols.has('last_seq')) {
          ascOrderExpr = '"last_seq" ASC, "_egdesk_rowid" ASC'
          descOrderExpr = '"last_seq" DESC, "_egdesk_rowid" DESC'
        } else if (msgCols.has('seq')) {
          ascOrderExpr = '"seq" ASC, "_egdesk_rowid" ASC'
          descOrderExpr = '"seq" DESC, "_egdesk_rowid" DESC'
        } else if (msgCols.has('created_at')) {
          ascOrderExpr = '"created_at" ASC, "_egdesk_rowid" ASC'
          descOrderExpr = '"created_at" DESC, "_egdesk_rowid" DESC'
        } else {
          ascOrderExpr = '"_egdesk_rowid" ASC'
          descOrderExpr = '"_egdesk_rowid" DESC'
        }
        const seqFilterCol = msgCols.has('last_seq')
          ? 'last_seq'
          : (msgCols.has('first_seq') ? 'first_seq' : (msgCols.has('seq') ? 'seq' : null))

        if (!qLower && (!hasBeforeSeq || seqFilterCol)) {
          total = rawMessagesTableCount
          let matchingCount = rawMessagesTableCount
          let msgRows
          if (hasBeforeSeq && seqFilterCol) {
            matchingCount = Number(
              db.prepare(`SELECT COUNT(*) AS cnt FROM "messages" WHERE "local_conversation_id" = ? AND "${seqFilterCol}" < ?`)
                .get(localId, beforeSeq)?.cnt,
            ) || 0
            msgRows = db
              .prepare(`SELECT * FROM (SELECT ${innerSelect} FROM "messages" WHERE "local_conversation_id" = ? AND "${seqFilterCol}" < ? ORDER BY ${descOrderExpr} LIMIT ?) ORDER BY ${ascOrderExpr}`)
              .all(localId, beforeSeq, limit)
          } else {
            msgRows = db
              .prepare(`SELECT * FROM (SELECT ${innerSelect} FROM "messages" WHERE "local_conversation_id" = ? ORDER BY ${descOrderExpr} LIMIT ?) ORDER BY ${ascOrderExpr}`)
              .all(localId, limit)
          }
          messages = msgRows.map(mapMessageRow)
          hasMore = matchingCount > messages.length
        } else if (rawMessagesTableCount > 0) {
          const allMsgRows = db
            .prepare(`SELECT * FROM (SELECT ${innerSelect} FROM "messages" WHERE "local_conversation_id" = ? ORDER BY ${descOrderExpr} LIMIT 5000) ORDER BY ${ascOrderExpr}`)
            .all(localId)
          const mappedAll = allMsgRows.map(mapMessageRow)
          const matchedQ = qLower
            ? mappedAll.filter(item => typeof item.text === 'string' && item.text.toLowerCase().includes(qLower))
            : mappedAll
          total = matchedQ.length
          const matchedBefore = hasBeforeSeq
            ? matchedQ.filter(item => Number.isSafeInteger(item.seq) && item.seq < beforeSeq)
            : matchedQ
          hasMore = matchedBefore.length > limit
          messages = matchedBefore.length > limit ? matchedBefore.slice(-limit) : matchedBefore
        }
      }
    }

    // Fallback: extract turns from `events` table ONLY when `messages` table is absent or empty for this thread.
    if (rawMessagesTableCount === 0 && tableSet.has('events') && localId) {
      const evCols = new Set(db.prepare('PRAGMA table_info("events")').all().map(c => c.name))
      if (evCols.has('local_conversation_id') && evCols.has('event') && evCols.has('seq')) {
        const evRows = db
          .prepare(`SELECT * FROM (SELECT * FROM "events" WHERE "local_conversation_id" = ? AND "event" IN ('message.accepted', 'message.completed', 'message.updated', 'message.checkpoint') ORDER BY "seq" DESC LIMIT ?) ORDER BY "seq" ASC`)
          .all(localId, Math.max(Math.min(limit * 4, 2000), qLower || hasBeforeSeq ? 2000 : 0))
        const byMsgKey = new Map()
        for (const ev of evRows) {
          const msgObj = safeJsonParseObject(ev.message_json)
          const detailsObj = safeJsonParseObject(ev.details_json)
          const candidate = msgObj || (detailsObj && isPlainObject(detailsObj.message) ? detailsObj.message : detailsObj)
          if (!candidate || typeof candidate.text !== 'string') continue
          const role = typeof candidate.role === 'string' && candidate.role.trim()
            ? sanitizeSnippetString(candidate.role.trim())
            : (ev.event === 'message.accepted' ? 'user' : 'assistant')
          const localMessageId = ev.local_message_id ?? candidate.localMessageId ?? `ev-${ev.seq}`
          const messageId = ev.message_id
            ?? nativeMsgIdByLocalId.get(localMessageId)
            ?? candidate.messageId
            ?? localMessageId
          byMsgKey.set(localMessageId, {
            localMessageId: sanitizeSnippetString(String(localMessageId)),
            messageId: sanitizeSnippetString(String(messageId)),
            role,
            text: sanitizeSnippetString(candidate.text),
            seq: ev.seq ?? null,
            ts: Number.isSafeInteger(ev.ts) ? ev.ts : (Number.isSafeInteger(candidate.ts) ? candidate.ts : null),
            status: typeof candidate.status === 'string' ? sanitizeSnippetString(candidate.status) : null,
            phase: typeof candidate.phase === 'string' ? sanitizeSnippetString(candidate.phase) : null,
          })
        }
        const allEventMsgs = Array.from(byMsgKey.values())
        const matchedQ = qLower
          ? allEventMsgs.filter(item => typeof item.text === 'string' && item.text.toLowerCase().includes(qLower))
          : allEventMsgs
        total = matchedQ.length
        const matchedBefore = hasBeforeSeq
          ? matchedQ.filter(item => Number.isSafeInteger(item.seq) && item.seq < beforeSeq)
          : matchedQ
        hasMore = matchedBefore.length > limit
        messages = matchedBefore.length > limit ? matchedBefore.slice(-limit) : matchedBefore
      }
    }

    return {
      ok: true,
      thread: sanitizeThreadRow(threadRow),
      messages,
      total,
      hasMore,
    }
  } finally {
    try { db.close() } catch {}
  }
}

function prepareWritableVpcChatDbPath(dbPath, registry, ownerDbPath) {
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0')) {
    throw Object.assign(new Error('Invalid VPC transcript path'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
  }
  const resolved = path.resolve(dbPath)
  const parentDir = path.dirname(resolved)
  if (hasSymlinkAncestorSync(parentDir)) {
    throw Object.assign(new Error('VPC transcript directory must not traverse a symlink'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
  }
  const parentStat = fs.lstatSync(parentDir)
  const canonicalParent = fs.realpathSync.native(parentDir)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || !isOwnedAndPrivate(canonicalParent, parentStat, 0o077)) {
    throw Object.assign(new Error('VPC transcript directory must be owned and private (0700)'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
  }
  if (typeof registry.chatDir === 'string' && canonicalParent !== fs.realpathSync.native(registry.chatDir)) {
    throw Object.assign(new Error('VPC transcript path escaped isolated chat directory'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
  }
  const canonicalPath = path.join(canonicalParent, path.basename(resolved))
  if (typeof ownerDbPath === 'string' && ownerDbPath.trim()) {
    try {
      if (fs.existsSync(ownerDbPath) && fs.realpathSync.native(ownerDbPath) === canonicalPath) {
        throw Object.assign(new Error('VPC chat path must never overlap owner chat database'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
      }
    } catch (err) {
      if (err?.code === 'INVALID_STORE_SCOPE') throw err
    }
    if (path.resolve(ownerDbPath) === canonicalPath) {
      throw Object.assign(new Error('VPC chat path must never overlap owner chat database'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
    }
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${canonicalPath}${suffix}`, { ephemeral: suffix !== '' })) {
      throw Object.assign(new Error('VPC transcript database must be a private, unlinked regular file (0600)'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
    }
  }
  const fd = fs.openSync(
    canonicalPath,
    fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0),
    0o600,
  )
  try {
    if (process.platform !== 'win32') {
      const fstat = fs.fstatSync(fd)
      if ((fstat.mode & 0o077) !== 0) fs.fchmodSync(fd, 0o600)
    }
  } finally {
    fs.closeSync(fd)
  }
  const info = fs.lstatSync(canonicalPath)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(canonicalPath, info, 0o077)) {
    throw Object.assign(new Error('VPC transcript database must be a private, unlinked regular file (0600)'), { code: 'INVALID_STORE_SCOPE', httpStatus: 403 })
  }
  return canonicalPath
}

function appendVpcChatMessagesBatch({
  dbPath,
  registry,
  ownerDbPath = null,
  session,
  threadId = null,
  title = null,
  entries,
}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw Object.assign(new Error('At least one chat message entry is required'), { code: 'INVALID_CHAT_MESSAGE', httpStatus: 400 })
  }
  const canonicalPath = prepareWritableVpcChatDbPath(dbPath, registry, ownerDbPath)
  const db = new DatabaseSync(canonicalPath)
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
    enableSqliteWalMode(db)
    db.exec(`
      CREATE TABLE IF NOT EXISTS threads (
        local_conversation_id TEXT PRIMARY KEY,
        client_thread_id TEXT NOT NULL UNIQUE,
        conversation_id TEXT,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        coverage_json TEXT NOT NULL,
        engine_id TEXT,
        engine_profile_id TEXT,
        engine_bound_at INTEGER,
        agent_profile_id TEXT,
        agent_profile_revision INTEGER,
        agent_set_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS threads_recent ON threads(updated_at DESC, client_thread_id);
      CREATE TABLE IF NOT EXISTS messages (
        local_conversation_id TEXT NOT NULL,
        local_message_id TEXT NOT NULL,
        local_run_id TEXT,
        request_id TEXT,
        message_id TEXT,
        first_seq INTEGER NOT NULL,
        last_seq INTEGER NOT NULL,
        public_json TEXT NOT NULL,
        PRIMARY KEY(local_conversation_id, local_message_id),
        FOREIGN KEY(local_conversation_id) REFERENCES threads(local_conversation_id)
      );
      CREATE INDEX IF NOT EXISTS messages_recent ON messages(local_conversation_id, last_seq);
    `)

    const now = Date.now()
    const effectiveThreadId = threadId || `vpc-${session.slug}-${crypto.randomUUID().slice(0, 12)}`
    const firstText = String(entries[0]?.text || '')
    const derivedTitle = title || firstText.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60)

    const threadCols = new Set(db.prepare('PRAGMA table_info("threads")').all().map(c => c.name))
    const coverageJson = JSON.stringify({
      scope: 'egdesk-local',
      status: 'complete',
      reasons: [],
      nativeHistoryComplete: null,
    })

    let localConversationId
    let clientThreadId
    let updatedThreadRow
    const savedMessages = []

    db.exec('BEGIN IMMEDIATE')
    try {
      const existing = db
        .prepare('SELECT * FROM "threads" WHERE "client_thread_id" = ? OR "local_conversation_id" = ? LIMIT 1')
        .get(effectiveThreadId, effectiveThreadId)

      let startSeq
      if (existing) {
        localConversationId = existing.local_conversation_id
        clientThreadId = existing.client_thread_id
        startSeq = (Number.isSafeInteger(existing.last_seq) ? existing.last_seq : 0) + 1
        const finalSeq = startSeq + entries.length - 1
        if (title && (!existing.title || !String(existing.title).trim())) {
          db.prepare('UPDATE "threads" SET "last_seq" = ?, "updated_at" = MAX("updated_at", ?), "title" = ? WHERE "local_conversation_id" = ?')
            .run(finalSeq, now + entries.length - 1, title, localConversationId)
        } else {
          db.prepare('UPDATE "threads" SET "last_seq" = ?, "updated_at" = MAX("updated_at", ?) WHERE "local_conversation_id" = ?')
            .run(finalSeq, now + entries.length - 1, localConversationId)
        }
      } else {
        localConversationId = `lconv-${crypto.randomUUID()}`
        clientThreadId = effectiveThreadId
        startSeq = 1
        const finalSeq = entries.length
        const colValues = [
          ['local_conversation_id', localConversationId],
          ['client_thread_id', clientThreadId],
          ['conversation_id', null],
          ['title', derivedTitle],
          ['created_at', now],
          ['updated_at', now + entries.length - 1],
          ['last_seq', finalSeq],
          ['coverage_json', coverageJson],
          ['agent_profile_id', session.agentProfileId ?? null],
        ].filter(([col]) => threadCols.has(col))
        const colNames = colValues.map(([col]) => `"${col}"`).join(', ')
        const placeholders = colValues.map(() => '?').join(', ')
        db.prepare(`INSERT INTO "threads" (${colNames}) VALUES (${placeholders})`)
          .run(...colValues.map(([, val]) => val))
      }

      const insertStmt = db.prepare(`
        INSERT INTO "messages" (
          "local_conversation_id",
          "local_message_id",
          "local_run_id",
          "request_id",
          "message_id",
          "first_seq",
          "last_seq",
          "public_json"
        ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)
      `)

      for (let idx = 0; idx < entries.length; idx += 1) {
        const entry = entries[idx]
        const seq = startSeq + idx
        const msgTs = now + idx
        const messageId = `msg-${crypto.randomUUID()}`
        const publicMsg = {
          localMessageId: messageId,
          messageId,
          role: entry.role,
          text: entry.text,
          status: 'complete',
          seq,
          ts: msgTs,
        }
        insertStmt.run(
          localConversationId,
          messageId,
          messageId,
          seq,
          seq,
          JSON.stringify(publicMsg),
        )
        savedMessages.push({
          messageId,
          localMessageId: messageId,
          role: entry.role,
          text: sanitizeSnippetString(entry.text),
          seq,
          ts: msgTs,
          status: 'complete',
        })
      }

      updatedThreadRow = db
        .prepare('SELECT * FROM "threads" WHERE "local_conversation_id" = ? LIMIT 1')
        .get(localConversationId)
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }

    return {
      threadId: clientThreadId,
      thread: sanitizeThreadRow(updatedThreadRow),
      messages: savedMessages,
      isolatedStoreFilename: safeBasename(canonicalPath),
    }
  } finally {
    try { db.exec('PRAGMA wal_checkpoint(PASSIVE);') } catch {}
    try { db.close() } catch {}
  }
}

function appendVpcChatMessage({
  dbPath,
  registry,
  ownerDbPath = null,
  session,
  threadId = null,
  title = null,
  role,
  text,
}) {
  const batch = appendVpcChatMessagesBatch({
    dbPath,
    registry,
    ownerDbPath,
    session,
    threadId,
    title,
    entries: [{ role, text }],
  })
  const msg = batch.messages[0]
  return {
    threadId: batch.threadId,
    messageId: msg.messageId,
    thread: batch.thread,
    message: msg,
    isolatedStoreFilename: batch.isolatedStoreFilename,
  }
}

function buildFeedExcerpt(tool, sanitizedData, maxChars = MAX_FEED_TURN_EXCERPT_CHARS) {
  if (sanitizedData === null || sanitizedData === undefined) {
    return '(전달된 내용 없음)'
  }
  if (tool === 'file_read' && isPlainObject(sanitizedData)) {
    const content = sanitizeSnippetString(typeof sanitizedData.content === 'string' ? sanitizedData.content : '').trim()
    const clipped = clipTextSafe(content || '(빈 파일)', maxChars)
    return sanitizedData.truncated ? `${clipped}\n(최대 전달 크기 제한으로 일부 잘림)` : clipped
  }
  if (tool === 'file_list' && isPlainObject(sanitizedData) && Array.isArray(sanitizedData.entries)) {
    const lines = sanitizedData.entries.slice(0, 20).map((item) => {
      const name = sanitizeSnippetString(String(item?.name || ''))
      const kind = item?.kind === 'directory' ? '폴더' : '파일'
      const sizeStr = Number.isSafeInteger(item?.size) ? `, ${item.size}B` : ''
      return `- ${name} (${kind}${sizeStr})`
    })
    if (sanitizedData.entries.length > 20 || sanitizedData.truncated) {
      lines.push(`... (총 ${sanitizedData.entries.length}개 항목${sanitizedData.truncated ? ', 일부 생략' : ''})`)
    }
    return clipTextSafe(lines.join('\n') || '(비어 있는 디렉터리)', maxChars)
  }
  if ((tool === 'board_read' || tool === 'desk_inspect') && isPlainObject(sanitizedData)) {
    const lines = []
    if (typeof sanitizedData.boardId === 'string' && sanitizedData.boardId) {
      lines.push(`보드: ${sanitizeSnippetString(sanitizedData.boardId)}`)
    }
    if (typeof sanitizedData.title === 'string' && sanitizedData.title) {
      lines.push(`제목: ${sanitizeSnippetString(sanitizedData.title)}`)
    }
    const cards = Array.isArray(sanitizedData.cards) ? sanitizedData.cards : []
    lines.push(`카드 수: ${cards.length}개`)
    for (const card of cards.slice(0, 12)) {
      const title = sanitizeSnippetString(String(card?.title || card?.label || card?.cardId || card?.id || '카드'))
      lines.push(`- ${title}`)
    }
    return clipTextSafe(lines.join('\n'), maxChars)
  }
  if (tool === 'ontology_read' && isPlainObject(sanitizedData)) {
    const nodes = Array.isArray(sanitizedData.nodes) ? sanitizedData.nodes : []
    const facts = Array.isArray(sanitizedData.facts) ? sanitizedData.facts : []
    const lines = [`온톨로지 요약: 개념/노드 ${nodes.length}개${facts.length ? `, 사실 ${facts.length}개` : ''}`]
    for (const item of [...facts, ...nodes].slice(0, 12)) {
      const label = sanitizeSnippetString(String(item?.label || item?.title || item?.id || ''))
      const val = sanitizeSnippetString(String(item?.displayFact || item?.value || ''))
      if (label && val) lines.push(`- ${label}: ${clipTextSafe(val, 120)}`)
      else if (label) lines.push(`- ${label}`)
    }
    return clipTextSafe(lines.join('\n'), maxChars)
  }
  try {
    return clipTextSafe(sanitizeSnippetString(JSON.stringify(sanitizedData)), maxChars)
  } catch {
    return '(구조화 피드 요약 불가)'
  }
}

function buildFeedTurnAssistantText({ prompt, tool, sanitizedData, receipt, bytesFed, redacted }) {
  const receiptId = sanitizeSnippetString(String(receipt?.receiptId || 'rcpt-unknown'))
  const targetText = sanitizeSnippetString(
    String(receipt?.targetLabel || receipt?.boardId || sanitizedData?.relativePath || tool),
  ) || tool
  const promptPreview = clipTextSafe(sanitizeSnippetString(prompt).replace(/[\r\n\t]+/g, ' ').trim(), 160)
  const excerpt = buildFeedExcerpt(tool, sanitizedData, MAX_FEED_TURN_EXCERPT_CHARS)
  const text = [
    `[브로커 피드 영수증 ${receiptId}]`,
    `도구: ${tool} · 대상: ${targetText} · 전달량: ${bytesFed}B · 민감정보 마스킹: ${redacted ? '적용됨' : '없음'}`,
    '',
    `요청: ${promptPreview}`,
    '',
    '피드 발췌:',
    excerpt,
  ].join('\n')
  return { text: sanitizeSnippetString(text), excerpt }
}

function parseReceiptsQueryParams(url) {
  const rawOk = url.searchParams.get('ok')
  let filterOk = null
  if (rawOk !== null && rawOk !== '') {
    const lower = rawOk.trim().toLowerCase()
    if (lower === 'true' || lower === '1') filterOk = true
    else if (lower === 'false' || lower === '0') filterOk = false
    else {
      return { ok: false, code: 'INVALID_RECEIPT_FILTER', error: 'ok filter must be true or false' }
    }
  }

  const rawTool = url.searchParams.get('tool')
  let filterTool = null
  if (rawTool !== null && rawTool !== '') {
    const clean = rawTool.trim()
    if (!clean || clean.length > 64 || /[\u0000-\u001f\u007f]/.test(clean)) {
      return { ok: false, code: 'INVALID_RECEIPT_FILTER', error: 'Invalid tool filter' }
    }
    filterTool = clean
  }

  const rawOrder = url.searchParams.get('order')
  let order = 'asc'
  if (rawOrder !== null && rawOrder !== '') {
    const lower = rawOrder.trim().toLowerCase()
    if (lower === 'asc' || lower === 'desc') order = lower
    else {
      return { ok: false, code: 'INVALID_RECEIPT_FILTER', error: 'order must be asc or desc' }
    }
  }

  const limit = clampQueryLimit(url.searchParams.get('limit'), DEFAULT_RECEIPTS_LIMIT, MAX_RECEIPTS_LIMIT)
  return { ok: true, filterOk, filterTool, order, limit }
}

function queryReceiptsWithSummary(brokerTransport, { vpcId = null, filterOk = null, filterTool = null, order = 'asc', limit = DEFAULT_RECEIPTS_LIMIT }) {
  const allMatching = brokerTransport.getAuditReceipts({ vpcId, limit: 5000 })
  const filtered = allMatching.filter((item) => {
    if (filterOk !== null && Boolean(item?.ok) !== filterOk) return false
    if (filterTool !== null && item?.tool !== filterTool) return false
    return true
  })
  const summary = {
    allowed: 0,
    denied: 0,
    redacted: 0,
    totalBytesFed: 0,
  }
  for (const item of filtered) {
    if (item?.ok) summary.allowed += 1
    else summary.denied += 1
    if (item?.redacted) summary.redacted += 1
    if (Number.isSafeInteger(item?.bytesFed) && item.bytesFed > 0) {
      summary.totalBytesFed += item.bytesFed
    }
  }
  const sliced = filtered.slice(-limit)
  const ordered = order === 'desc' ? [...sliced].reverse() : sliced
  const sanitized = sanitizeDeepStrings(ordered)
  return {
    receipts: Array.isArray(sanitized) ? sanitized : [],
    total: filtered.length,
    summary,
  }
}

function prepareMigrationBackupDir(baseDataDir, { create = true } = {}) {
  if (typeof baseDataDir !== 'string' || !baseDataDir.trim() || !path.isAbsolute(baseDataDir) || baseDataDir.includes('\0')) {
    throw Object.assign(new Error('Invalid data directory for migration backup'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }
  const resolvedBase = path.resolve(baseDataDir)
  if (hasSymlinkAncestorSync(resolvedBase)) {
    throw Object.assign(new Error('Migration data directory must not traverse a symlink'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }
  let baseStat
  let canonicalBase
  try {
    baseStat = fs.lstatSync(resolvedBase)
    canonicalBase = fs.realpathSync.native(resolvedBase)
  } catch (err) {
    throw Object.assign(new Error('Could not inspect migration data directory'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
      cause: err,
    })
  }
  if (!baseStat.isDirectory() || baseStat.isSymbolicLink() || !isOwnedAndPrivate(canonicalBase, baseStat, 0o077)) {
    throw Object.assign(new Error('Migration data directory must be owned and private (0700)'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }

  const backupsRoot = path.join(canonicalBase, 'backups')
  if (hasSymlinkAncestorSync(backupsRoot)) {
    throw Object.assign(new Error('Migration backups root must not traverse a symlink'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }
  let rootStat = null
  try {
    rootStat = fs.lstatSync(backupsRoot)
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error('Could not inspect migration backups directory'), {
        code: 'INVALID_STORE_SCOPE',
        httpStatus: 403,
        cause: err,
      })
    }
  }
  if (rootStat) {
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw Object.assign(new Error('Migration backups root must be a private non-symlink directory'), {
        code: 'INVALID_STORE_SCOPE',
        httpStatus: 403,
      })
    }
    const canonicalRoot = fs.realpathSync.native(backupsRoot)
    if (!isOwnedAndPrivate(canonicalRoot, rootStat, 0o077)) {
      throw Object.assign(new Error('Migration backups root must be owned and private (0700)'), {
        code: 'INVALID_STORE_SCOPE',
        httpStatus: 403,
      })
    }
  }
  if (!create) {
    return null
  }
  if (!rootStat) {
    fs.mkdirSync(backupsRoot, { mode: 0o700 })
    if (hasSymlinkAncestorSync(backupsRoot)) {
      throw Object.assign(new Error('Migration backups root must not traverse a symlink'), {
        code: 'INVALID_STORE_SCOPE',
        httpStatus: 403,
      })
    }
    const createdRootStat = fs.lstatSync(backupsRoot)
    const canonicalRoot = fs.realpathSync.native(backupsRoot)
    if (!createdRootStat.isDirectory() || createdRootStat.isSymbolicLink() || !isOwnedAndPrivate(canonicalRoot, createdRootStat, 0o077)) {
      throw Object.assign(new Error('Migration backups root must be owned and private (0700)'), {
        code: 'INVALID_STORE_SCOPE',
        httpStatus: 403,
      })
    }
  }
  const canonicalRoot = fs.realpathSync.native(backupsRoot)
  const backupDir = path.join(canonicalRoot, `vpc-migration-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`)
  if (hasSymlinkAncestorSync(backupDir)) {
    throw Object.assign(new Error('Migration backup directory must not traverse a symlink'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }
  let existingBackupStat = null
  try {
    existingBackupStat = fs.lstatSync(backupDir)
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error('Could not inspect migration backup directory'), {
        code: 'INVALID_STORE_SCOPE',
        httpStatus: 403,
        cause: err,
      })
    }
  }
  if (existingBackupStat) {
    throw Object.assign(new Error('Migration backup directory already exists or is a symlink'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }
  fs.mkdirSync(backupDir, { mode: 0o700 })
  const finalStat = fs.lstatSync(backupDir)
  const canonicalBackupDir = fs.realpathSync.native(backupDir)
  if (!finalStat.isDirectory() || finalStat.isSymbolicLink() || !isOwnedAndPrivate(canonicalBackupDir, finalStat, 0o077)) {
    throw Object.assign(new Error('Migration backup directory must be owned and private (0700)'), {
      code: 'INVALID_STORE_SCOPE',
      httpStatus: 403,
    })
  }
  return canonicalBackupDir
}

export function createVpcHttpHandler({
  enabled = () => true,
  port = null,
  guard = null,
  send,
  readBody,
  registry = null,
  broker = null,
  brokerTransport: injectedBrokerTransport = null,
  getOntologyStore = () => null,
  getOwnerChatDbPath = () => null,
  dataDir = null,
} = {}) {
  const brokerTransport = injectedBrokerTransport || (broker ? createLocalLoopbackBrokerTransport(broker) : null)
  let cachedProposalStore = null

  function resolveProposalStore() {
    if (cachedProposalStore) return cachedProposalStore
    const effectiveDataDir = (typeof dataDir === 'string' && dataDir.trim())
      ? dataDir
      : (typeof registry?.dataDir === 'string' && registry.dataDir.trim() ? registry.dataDir : null)
    if (!effectiveDataDir) return null
    cachedProposalStore = openVpcOntologyProposalStore({ dataDir: effectiveDataDir })
    return cachedProposalStore
  }

  function safeOntologyTargetLabel(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return ''
    return sanitizeSnippetString(raw).replace(/[\\/]+/g, '-').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  }

  function recordOntologyAuditReceipt({
    vpcId,
    resourceHost = OWNER_HOST_ID,
    tool = 'ontology_propose',
    ok,
    code,
    bytesFed = 0,
    redacted = false,
    targetLabel = '',
  }) {
    if (!brokerTransport || typeof brokerTransport.recordExternalAuditReceipt !== 'function') return null
    try {
      return brokerTransport.recordExternalAuditReceipt({
        vpcId,
        resourceHost: resourceHost || OWNER_HOST_ID,
        tool,
        ok: Boolean(ok),
        code,
        bytesFed: Number.isSafeInteger(bytesFed) && bytesFed >= 0 ? bytesFed : 0,
        redacted: Boolean(redacted),
        targetLabel: safeOntologyTargetLabel(targetLabel),
      })
    } catch {
      return null
    }
  }

  async function parseBody(req, res) {
    try {
      const raw = await readBody(req, { maxBytes: MAX_BODY_BYTES })
      if (!isPlainObject(raw)) {
        send(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Expected a JSON object body' })
        return null
      }
      return stripDangerousKeysDeep(raw) || {}
    } catch (err) {
      send(res, clampHttpStatus(err?.httpStatus, 400), {
        ok: false,
        code: err?.code || 'INVALID_JSON',
        error: sanitizeVpcErrorText(err?.message || 'Invalid JSON body'),
      })
      return null
    }
  }

  function sendCaughtError(res, err, fallbackCode = 'VPC_REQUEST_FAILED', fallbackStatus = 400) {
    send(res, clampHttpStatus(err?.httpStatus, fallbackStatus), {
      ok: false,
      code: typeof err?.code === 'string' && err.code ? err.code : fallbackCode,
      error: sanitizeVpcErrorText(err?.message || 'Virtual PC operation failed'),
    })
  }

  return async function handleVpcHttp(req, res, url) {
    const route = url.pathname
    if (!route.startsWith(VPC_HTTP_PREFIX)) return false

    if (typeof guard === 'function' && !guard(req, port)) {
      send(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Loopback origin required' })
      return true
    }

    if (typeof enabled === 'function' && !enabled()) {
      send(res, 404, { ok: false, code: 'VPC_DISABLED', error: 'Virtual PC API disabled' })
      return true
    }

    if (!registry) {
      send(res, 503, { ok: false, code: 'VPC_UNAVAILABLE', error: 'Virtual PC registry is unavailable' })
      return true
    }

    // 1 & 2. GET / POST /v1/vpc/sessions
    if (route === '/v1/vpc/sessions') {
      if (req.method === 'GET') {
        try {
          const includeArchived = parseBoolParam(url.searchParams.get('includeArchived'), false)
          const includePurged = parseBoolParam(url.searchParams.get('includePurged'), true)
          let list = registry.listSessions({ includeArchived, includePurged })
          if (!includePurged) {
            list = list.filter(item => item?.transcriptsPurgedAt === null || item?.transcriptsPurgedAt === undefined)
          }
          send(res, 200, {
            ok: true,
            ownerHost: OWNER_HOST_ID,
            isolationNotice: VPC_ISOLATION_NOTICE,
            sessions: list.map(sanitizeSessionForHttp),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_LIST_FAILED', 500)
        }
        return true
      }
      if (req.method === 'POST') {
        const body = await parseBody(req, res)
        if (!body) return true
        try {
          const session = registry.createSession({
            vpcId: body.vpcId,
            label: body.label,
            agentProfileId: body.agentProfileId,
            computeAccount: body.computeAccount,
            ...(body.resourceHost !== undefined ? { resourceHost: body.resourceHost } : {}),
            ...(body.ontologySink !== undefined ? { ontologySink: body.ontologySink } : {}),
            ...(body.lease !== undefined ? { lease: body.lease } : {}),
          })
          send(res, 201, {
            ok: true,
            session: sanitizeSessionForHttp(session),
            isolationNotice: VPC_ISOLATION_NOTICE,
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_CREATE_FAILED', 400)
        }
        return true
      }
      send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
      return true
    }

    // 13. GET /v1/vpc/receipts
    if (route === '/v1/vpc/receipts') {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
        return true
      }
      if (!brokerTransport) {
        send(res, 503, { ok: false, code: 'VPC_BROKER_UNAVAILABLE', error: 'Owner resource broker is unavailable' })
        return true
      }
      try {
        const rawVpcId = url.searchParams.get('vpcId')
        let filterVpcId = null
        if (rawVpcId !== null && rawVpcId !== '') {
          try {
            filterVpcId = validateVpcId(rawVpcId.trim())
          } catch (err) {
            sendCaughtError(res, err, 'INVALID_VPC_ID', 400)
            return true
          }
        }
        const parsedQuery = parseReceiptsQueryParams(url)
        if (!parsedQuery.ok) {
          send(res, 400, { ok: false, code: parsedQuery.code, error: parsedQuery.error })
          return true
        }
        const result = queryReceiptsWithSummary(brokerTransport, {
          vpcId: filterVpcId,
          filterOk: parsedQuery.filterOk,
          filterTool: parsedQuery.filterTool,
          order: parsedQuery.order,
          limit: parsedQuery.limit,
        })
        send(res, 200, {
          ok: true,
          receipts: result.receipts,
          total: result.total,
          summary: result.summary,
        })
      } catch (err) {
        sendCaughtError(res, err, 'VPC_RECEIPTS_READ_FAILED', 500)
      }
      return true
    }

    // 15. GET /v1/vpc/proposals
    if (route === '/v1/vpc/proposals') {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
        return true
      }
      try {
        const proposalStore = resolveProposalStore()
        if (!proposalStore) {
          send(res, 503, { ok: false, code: 'PROPOSAL_STORE_UNAVAILABLE', error: 'Proposal store is unavailable' })
          return true
        }
        const statusParam = url.searchParams.get('status') || 'all'
        const rawVpcId = url.searchParams.get('vpcId')
        let filterVpcId = null
        if (rawVpcId !== null && rawVpcId !== '') {
          try {
            filterVpcId = validateVpcId(rawVpcId.trim())
          } catch (err) {
            sendCaughtError(res, err, 'INVALID_VPC_ID', 400)
            return true
          }
        }
        const limit = clampQueryLimit(url.searchParams.get('limit'), DEFAULT_PROPOSALS_LIMIT, MAX_PROPOSALS_LIMIT)
        const listed = proposalStore.listProposals({
          status: statusParam,
          vpcId: filterVpcId,
          limit,
        })
        send(res, 200, {
          ok: true,
          proposals: sanitizeDeepStrings(listed.proposals) || [],
          pendingCount: listed.pendingCount,
          counts: listed.counts,
          total: listed.total,
        })
      } catch (err) {
        sendCaughtError(res, err, 'VPC_PROPOSALS_LIST_FAILED', 500)
      }
      return true
    }

    // 10a. POST /v1/vpc/source-resolve
    if (route === '/v1/vpc/source-resolve') {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
        return true
      }
      const body = await parseBody(req, res)
      if (!body) return true
      try {
        const prov = isPlainObject(body.provenance) ? body.provenance : body
        const originHost = typeof prov.originHost === 'string' && prov.originHost.trim()
          ? prov.originHost.trim()
          : (typeof prov.vpcId === 'string' && prov.vpcId.trim() ? prov.vpcId.trim() : null)
        const transcriptRef = prov.transcriptRef !== undefined ? prov.transcriptRef : (body.transcriptRef ?? null)
        const resolved = resolveVpcOntologySource({ registry, originHost, transcriptRef })
        send(res, 200, {
          ok: true,
          source: sanitizeSourceResolutionForHttp(resolved),
        })
      } catch (err) {
        sendCaughtError(res, err, 'VPC_SOURCE_RESOLVE_FAILED', 400)
      }
      return true
    }

    // 12. POST /v1/vpc/migrate-legacy-qa
    if (route === '/v1/vpc/migrate-legacy-qa') {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
        return true
      }
      const body = await parseBody(req, res)
      if (!body) return true

      if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
        send(res, 400, { ok: false, code: 'INVALID_MIGRATION_OPTIONS', error: 'dryRun must be a boolean' })
        return true
      }
      const dryRun = body.dryRun === undefined ? true : body.dryRun

      if (dryRun === false && body.confirmApply !== true) {
        send(res, 400, {
          ok: false,
          code: 'CONFIRM_APPLY_REQUIRED',
          error: 'Applying legacy QA migration requires confirmApply: true after dryRun review.',
        })
        return true
      }

      const targetVpcId = body.vpcId === undefined ? DEFAULT_LEGACY_QA_VPC_ID : body.vpcId
      try {
        validateVpcId(targetVpcId)
      } catch (err) {
        sendCaughtError(res, err, 'INVALID_VPC_ID', 400)
        return true
      }

      const builtFilter = buildLegacyMigrationPredicate(body)
      if (!builtFilter.ok) {
        send(res, 400, { ok: false, code: builtFilter.code, error: builtFilter.error })
        return true
      }

      const ownerDbPath = typeof getOwnerChatDbPath === 'function' ? getOwnerChatDbPath() : null
      if (typeof ownerDbPath !== 'string' || !ownerDbPath.trim()) {
        send(res, 503, {
          ok: false,
          code: 'OWNER_CHAT_DB_UNAVAILABLE',
          error: 'Owner chat database path is unavailable',
        })
        return true
      }

      let backupDir = null
      if (dryRun === false) {
        const baseDataDir = typeof dataDir === 'string' && dataDir.trim() ? dataDir : registry.dataDir
        if (typeof baseDataDir !== 'string' || !baseDataDir.trim()) {
          send(res, 503, {
            ok: false,
            code: 'BACKUP_DIR_UNAVAILABLE',
            error: 'Data directory is unavailable for migration backup',
          })
          return true
        }
        try {
          // Validate backupsRoot (no symlink ancestors / non-symlink / 0700) BEFORE any mkdirSync.
          prepareMigrationBackupDir(baseDataDir, { create: false })
        } catch (err) {
          sendCaughtError(res, err, 'BACKUP_DIR_CREATE_FAILED', 500)
          return true
        }
        // Fail closed 409 before creating a backup directory if target session is purged or active.
        let existingTarget = null
        try {
          existingTarget = typeof registry.getSession === 'function' ? registry.getSession(targetVpcId) : null
        } catch (err) {
          sendCaughtError(res, err, 'VPC_MIGRATION_FAILED', 500)
          return true
        }
        if (existingTarget) {
          if (existingTarget.transcriptsPurgedAt != null || existingTarget.status === 'purged') {
            send(res, 409, {
              ok: false,
              code: 'MIGRATION_TARGET_PURGED',
              error: `Cannot migrate legacy QA threads into purged Virtual PC session: ${targetVpcId}`,
            })
            return true
          }
          if (existingTarget.status === 'active') {
            send(res, 409, {
              ok: false,
              code: 'MIGRATION_TARGET_ACTIVE',
              error: `Cannot migrate legacy QA threads into active Virtual PC session: ${targetVpcId}`,
            })
            return true
          }
        }
        try {
          backupDir = prepareMigrationBackupDir(baseDataDir, { create: true })
        } catch (err) {
          sendCaughtError(res, err, 'BACKUP_DIR_CREATE_FAILED', 500)
          return true
        }
      }

      try {
        const result = migrateLegacyQaThreadsToVpc({
          ownerDbPath,
          registry,
          vpcId: targetVpcId,
          predicate: builtFilter.predicate,
          dryRun,
          ...(dryRun ? {} : { backupDir }),
        })
        send(res, 200, {
          ok: true,
          dryRun: Boolean(result.dryRun),
          migrated: Boolean(result.migrated),
          vpcId: result.vpcId,
          ownerDbFile: safeBasename(result.ownerDbPath),
          vpcDbFile: safeBasename(result.vpcDbPath),
          matchedThreadCount: result.matchedThreadCount,
          matchedThreadIds: Array.isArray(result.matchedThreadIds) ? result.matchedThreadIds : [],
          matchedLocalConversationIds: Array.isArray(result.matchedLocalConversationIds) ? result.matchedLocalConversationIds : [],
          tableCounts: result.tableCounts || {},
          ...(result.deletedCounts ? { deletedCounts: result.deletedCounts } : {}),
          ...(result.totalRowsMatched !== undefined ? { totalRowsMatched: result.totalRowsMatched } : {}),
          ...(result.totalRowsMigrated !== undefined ? { totalRowsMigrated: result.totalRowsMigrated } : {}),
          backup: result.backup
            ? {
              backupId: safeBasename(result.backup.dir),
              fileCount: Array.isArray(result.backup.files) ? result.backup.files.length : 0,
              files: (result.backup.files || []).map(f => ({
                name: f.name,
                bytes: f.bytes,
                sha256: f.sha256,
              })),
            }
            : null,
          ...(result.vpcSession ? { vpcSession: sanitizeSessionForHttp(result.vpcSession) } : {}),
        })
      } catch (err) {
        sendCaughtError(res, err, 'VPC_MIGRATION_FAILED', 400)
      }
      return true
    }

    // Proposal-scoped routes: /v1/vpc/proposals/:proposalId/(approve|reject)
    const rest = route.slice(VPC_HTTP_PREFIX.length)
    const segments = rest.split('/')
    if (segments[0] === 'proposals' && segments.length === 3 && (segments[2] === 'approve' || segments[2] === 'reject')) {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
        return true
      }
      const checkedProp = decodeAndValidateProposalId(segments[1])
      if (!checkedProp.ok) {
        send(res, 400, { ok: false, code: checkedProp.code, error: checkedProp.error })
        return true
      }
      const proposalId = checkedProp.proposalId
      const action = segments[2]
      const body = await parseBody(req, res)
      if (!body) return true

      if (body.reason !== undefined && body.reason !== null) {
        if (typeof body.reason !== 'string' || body.reason.includes('\0')) {
          send(res, 400, { ok: false, code: 'INVALID_PROPOSAL_ACTION', error: 'reason must be a valid string' })
          return true
        }
      }
      if (body.note !== undefined && body.note !== null) {
        if (typeof body.note !== 'string' || body.note.includes('\0')) {
          send(res, 400, { ok: false, code: 'INVALID_PROPOSAL_ACTION', error: 'note must be a valid string' })
          return true
        }
      }
      const chosenReason = typeof body.reason === 'string' && body.reason.trim()
        ? body.reason
        : (typeof body.note === 'string' ? body.note : '')
      // Bound raw string length before passing to proposalStore (which redacts secrets & clamps to MAX_PROPOSAL_REASON_CHARS = 240)
      const reason = chosenReason.length > MAX_PROPOSAL_REASON_CHARS * 16
        ? chosenReason.slice(0, MAX_PROPOSAL_REASON_CHARS * 16).toWellFormed()
        : chosenReason

      let proposalStore
      try {
        proposalStore = resolveProposalStore()
      } catch (err) {
        sendCaughtError(res, err, 'PROPOSAL_STORE_FAILED', 500)
        return true
      }
      if (!proposalStore) {
        send(res, 503, { ok: false, code: 'PROPOSAL_STORE_UNAVAILABLE', error: 'Proposal store is unavailable' })
        return true
      }

      if (action === 'approve') {
        const ontologyStore = typeof getOntologyStore === 'function' ? getOntologyStore() : null
        if (!ontologyStore) {
          send(res, 503, { ok: false, code: 'ONTOLOGY_UNAVAILABLE', error: 'Ontology store is unavailable' })
          return true
        }
        try {
          const outcome = proposalStore.approveProposal(proposalId, {
            reason,
            applyFn: (pendingProp) => proposeOntologyFactFromVpc({
              registry,
              vpcId: pendingProp.vpcId,
              leaseRevision: pendingProp.leaseRevision,
              ontologyStore,
              fact: pendingProp.fact,
              transcriptRef: pendingProp.transcriptRef ?? null,
              bypassActiveLeaseCheck: true,
            }),
          })
          if (!outcome.ok) {
            const applied = outcome.applied || {}
            const prop = outcome.proposal || null
            if (prop?.vpcId) {
              const sess = registry.getSession(prop.vpcId)
              recordOntologyAuditReceipt({
                vpcId: prop.vpcId,
                resourceHost: sess?.resourceHost || OWNER_HOST_ID,
                tool: 'ontology_propose_approve',
                ok: false,
                code: applied.code || 'ONTOLOGY_PROPOSAL_FAILED',
                targetLabel: prop.fact?.label || proposalId,
              })
            }
            send(res, statusForOntologyErrorCode(applied.code, applied.httpStatus), {
              ok: false,
              code: applied.code || 'ONTOLOGY_PROPOSAL_FAILED',
              error: sanitizeVpcErrorText(applied.error || 'Could not approve ontology proposal'),
              ...(Array.isArray(applied.protectedFactIds) ? { protectedFactIds: applied.protectedFactIds } : {}),
            })
            return true
          }
          const approvedProp = outcome.proposal
          const applied = outcome.applied
          const sess = registry.getSession(approvedProp.vpcId)
          recordOntologyAuditReceipt({
            vpcId: approvedProp.vpcId,
            resourceHost: sess?.resourceHost || OWNER_HOST_ID,
            tool: 'ontology_propose_approve',
            ok: true,
            code: 'APPROVED',
            bytesFed: Buffer.byteLength(String(approvedProp.fact?.text || ''), 'utf8'),
            redacted: Boolean(applied?.redacted || approvedProp.redacted),
            targetLabel: approvedProp.fact?.label || proposalId,
          })
          send(res, 200, {
            ok: true,
            proposal: sanitizeDeepStrings(approvedProp),
            applied: sanitizeDeepStrings(applied),
          })
        } catch (err) {
          if (err?.vpcId) {
            recordOntologyAuditReceipt({
              vpcId: err.vpcId,
              tool: 'ontology_propose_approve',
              ok: false,
              code: err?.code || 'PROPOSAL_APPROVE_FAILED',
              targetLabel: err.targetLabel || proposalId,
            })
          }
          sendCaughtError(res, err, 'PROPOSAL_APPROVE_FAILED', statusForOntologyErrorCode(err?.code, err?.httpStatus))
        }
        return true
      }

      // action === 'reject'
      try {
        const outcome = proposalStore.rejectProposal(proposalId, { reason })
        const rejectedProp = outcome.proposal
        const sess = registry.getSession(rejectedProp.vpcId)
        recordOntologyAuditReceipt({
          vpcId: rejectedProp.vpcId,
          resourceHost: sess?.resourceHost || OWNER_HOST_ID,
          tool: 'ontology_propose_reject',
          ok: true,
          code: 'REJECTED',
          bytesFed: 0,
          redacted: false,
          targetLabel: rejectedProp.fact?.label || proposalId,
        })
        send(res, 200, {
          ok: true,
          proposal: sanitizeDeepStrings(rejectedProp),
        })
      } catch (err) {
        if (err?.vpcId) {
          recordOntologyAuditReceipt({
            vpcId: err.vpcId,
            tool: 'ontology_propose_reject',
            ok: false,
            code: err?.code || 'PROPOSAL_REJECT_FAILED',
            targetLabel: err.targetLabel || proposalId,
          })
        }
        sendCaughtError(res, err, 'PROPOSAL_REJECT_FAILED', statusForOntologyErrorCode(err?.code, err?.httpStatus))
      }
      return true
    }

    // Session-scoped routes: /v1/vpc/sessions/:id[/action...]
    if (segments[0] === 'sessions' && segments.length >= 2) {
      const checkedId = decodeAndValidateVpcId(segments[1])
      if (!checkedId.ok) {
        send(res, 400, { ok: false, code: checkedId.code, error: checkedId.error })
        return true
      }
      const vpcId = checkedId.vpcId

      // 3. GET /v1/vpc/sessions/:id
      if (segments.length === 2) {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        try {
          const session = registry.getSession(vpcId)
          if (!session) {
            send(res, 404, { ok: false, code: 'VPC_NOT_FOUND', error: `Virtual PC session not found: ${vpcId}` })
            return true
          }
          send(res, 200, {
            ok: true,
            session: sanitizeSessionForHttp(session),
            leaseActive: sanitizeLeaseCheckForHttp(registry.isLeaseActive(vpcId)),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_GET_FAILED', 500)
        }
        return true
      }

      // 4. POST /v1/vpc/sessions/:id/lease
      if (segments.length === 3 && segments[2] === 'lease') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const body = await parseBody(req, res)
        if (!body) return true
        try {
          const patch = isPlainObject(body.lease) ? body.lease : body
          const session = registry.updateLease(vpcId, patch)
          send(res, 200, {
            ok: true,
            session: sanitizeSessionForHttp(session),
            leaseActive: sanitizeLeaseCheckForHttp(registry.isLeaseActive(vpcId)),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_LEASE_UPDATE_FAILED', 400)
        }
        return true
      }

      // 5. POST /v1/vpc/sessions/:id/revoke
      if (segments.length === 3 && segments[2] === 'revoke') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const body = await parseBody(req, res)
        if (!body) return true
        try {
          const opts = typeof body.reason === 'string' && body.reason.trim() ? { reason: body.reason } : {}
          const session = registry.revokeLease(vpcId, opts)
          send(res, 200, {
            ok: true,
            session: sanitizeSessionForHttp(session),
            leaseActive: sanitizeLeaseCheckForHttp(registry.isLeaseActive(vpcId)),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_REVOKE_FAILED', 400)
        }
        return true
      }

      // 6. POST /v1/vpc/sessions/:id/archive
      if (segments.length === 3 && segments[2] === 'archive') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const body = await parseBody(req, res)
        if (!body) return true
        try {
          const opts = typeof body.reason === 'string' && body.reason.trim() ? { reason: body.reason } : {}
          const session = registry.archiveSession(vpcId, opts)
          send(res, 200, {
            ok: true,
            session: sanitizeSessionForHttp(session),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_ARCHIVE_FAILED', 400)
        }
        return true
      }

      // 7. POST /v1/vpc/sessions/:id/purge
      if (segments.length === 3 && segments[2] === 'purge') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const body = await parseBody(req, res)
        if (!body) return true
        try {
          const opts = typeof body.reason === 'string' && body.reason.trim() ? { reason: body.reason } : {}
          const purged = registry.purgeTranscripts(vpcId, opts)
          send(res, 200, {
            ok: true,
            purged: Boolean(purged.purged),
            vpcId: purged.vpcId,
            deletedCount: Array.isArray(purged.deletedFiles) ? purged.deletedFiles.length : 0,
            deletedFiles: Array.isArray(purged.deletedFiles) ? purged.deletedFiles.map(f => sanitizeSnippetString(safeBasename(String(f)))) : [],
            notice: purged.notice || VPC_PURGED_SOURCE_NOTICE,
            session: sanitizeSessionForHttp(purged.session),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_PURGE_FAILED', 400)
        }
        return true
      }

      // 8. POST /v1/vpc/sessions/:id/feed
      if (segments.length === 3 && segments[2] === 'feed') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        if (!brokerTransport) {
          send(res, 503, { ok: false, code: 'VPC_BROKER_UNAVAILABLE', error: 'Owner resource broker is unavailable' })
          return true
        }
        const body = await parseBody(req, res)
        if (!body) return true

        const tool = typeof body.tool === 'string' ? body.tool.trim() : ''
        if (!tool) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_REQUEST', error: 'tool is required' })
          return true
        }
        const rawParams = body.params !== undefined ? body.params : body.args
        if (rawParams !== undefined && !isPlainObject(rawParams)) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_REQUEST', error: 'params/args must be a plain object' })
          return true
        }

        let leaseRevision
        if (body.leaseRevision !== undefined && body.leaseRevision !== null) {
          if (!Number.isSafeInteger(body.leaseRevision)) {
            send(res, 400, { ok: false, code: 'INVALID_FEED_REQUEST', error: 'leaseRevision must be an integer' })
            return true
          }
          leaseRevision = body.leaseRevision
        } else {
          try {
            leaseRevision = registry.getSession(vpcId)?.leaseRevision ?? -1
          } catch (err) {
            sendCaughtError(res, err, 'VPC_FEED_FAILED', 500)
            return true
          }
        }

        try {
          const feed = await brokerTransport.invokeFeed({
            vpcId,
            leaseRevision,
            tool,
            params: rawParams || {},
          })
          if (!feed.ok) {
            send(res, statusForFeedErrorCode(feed.code), {
              ok: false,
              code: feed.code || 'FEED_DENIED',
              error: sanitizeVpcErrorText(feed.error || 'Resource feed denied'),
              ...(feed.midFlight ? { midFlight: true } : {}),
              receipt: feed.receipt ? sanitizeDeepStrings(feed.receipt) : null,
            })
            return true
          }
          send(res, 200, {
            ok: true,
            feed: {
              ok: true,
              code: feed.code || 'OK',
              vpcId: feed.vpcId,
              resourceHost: feed.resourceHost,
              tool: feed.tool,
              data: sanitizeFeedDataDeep(feed.data),
              bytesFed: feed.bytesFed,
              redacted: Boolean(feed.redacted),
              receipt: feed.receipt ? sanitizeDeepStrings(feed.receipt) : null,
            },
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_FEED_FAILED', 500)
        }
        return true
      }

      // 9. POST /v1/vpc/sessions/:id/ontology/propose (and queue alias /ontology/proposals)
      if (segments.length === 4 && segments[2] === 'ontology' && (segments[3] === 'propose' || segments[3] === 'proposals')) {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const body = await parseBody(req, res)
        if (!body) return true

        if (body.reviewMode !== undefined && body.reviewMode !== null && typeof body.reviewMode !== 'string') {
          send(res, 400, { ok: false, code: 'INVALID_ONTOLOGY_REQUEST', error: 'reviewMode must be a string' })
          return true
        }
        const reviewMode = typeof body.reviewMode === 'string' ? body.reviewMode.trim().toLowerCase() : ''
        const isQueueMode = segments[3] === 'proposals' || reviewMode === 'queue'
        const rawTargetLabel = isPlainObject(body.fact)
          ? (typeof body.fact.label === 'string' ? body.fact.label : (typeof body.fact.aboutConceptId === 'string' ? body.fact.aboutConceptId : ''))
          : ''

        if (body.allowOverwriteHuman === true || (isPlainObject(body.fact) && body.fact.allowOverwriteHuman === true)) {
          recordOntologyAuditReceipt({
            vpcId,
            tool: 'ontology_propose',
            ok: false,
            code: 'HUMAN_FACT_OVERWRITE_BLOCKED',
            targetLabel: rawTargetLabel,
          })
          send(res, 403, {
            ok: false,
            code: 'HUMAN_FACT_OVERWRITE_BLOCKED',
            error: 'Virtual PC sessions are never permitted to overwrite human-authored facts.',
          })
          return true
        }

        let leaseRevision
        let leaseCheck
        try {
          if (body.leaseRevision !== undefined && body.leaseRevision !== null) {
            if (!Number.isSafeInteger(body.leaseRevision)) {
              send(res, 400, { ok: false, code: 'INVALID_ONTOLOGY_REQUEST', error: 'leaseRevision must be an integer' })
              return true
            }
            leaseRevision = body.leaseRevision
          } else {
            leaseRevision = registry.getSession(vpcId)?.leaseRevision ?? -1
          }

          // Fail closed on missing/revoked/archived/purged/expired leases BEFORE checking ontology availability.
          leaseCheck = registry.isLeaseActive(vpcId, { expectedRevision: leaseRevision })
        } catch (err) {
          sendCaughtError(res, err, 'ONTOLOGY_PROPOSAL_FAILED', 500)
          return true
        }
        if (!leaseCheck.active) {
          recordOntologyAuditReceipt({
            vpcId,
            resourceHost: leaseCheck.session?.resourceHost || OWNER_HOST_ID,
            tool: 'ontology_propose',
            ok: false,
            code: leaseCheck.code || 'LEASE_REVOKED',
            targetLabel: rawTargetLabel,
          })
          send(res, statusForOntologyErrorCode(leaseCheck.code), {
            ok: false,
            code: leaseCheck.code || 'LEASE_REVOKED',
            error: sanitizeVpcErrorText(leaseCheck.reason || 'Virtual PC lease is not active'),
          })
          return true
        }

        const sessionResourceHost = leaseCheck.session?.resourceHost || OWNER_HOST_ID
        const ontologyStore = typeof getOntologyStore === 'function' ? getOntologyStore() : null
        if (!ontologyStore) {
          recordOntologyAuditReceipt({
            vpcId,
            resourceHost: sessionResourceHost,
            tool: 'ontology_propose',
            ok: false,
            code: 'ONTOLOGY_UNAVAILABLE',
            targetLabel: rawTargetLabel,
          })
          send(res, 503, {
            ok: false,
            code: 'ONTOLOGY_UNAVAILABLE',
            error: 'Ontology store is unavailable',
          })
          return true
        }

        if (!isPlainObject(body.fact)) {
          recordOntologyAuditReceipt({
            vpcId,
            resourceHost: sessionResourceHost,
            tool: 'ontology_propose',
            ok: false,
            code: 'INVALID_FACT',
            targetLabel: rawTargetLabel,
          })
          send(res, 400, { ok: false, code: 'INVALID_FACT', error: 'fact object is required' })
          return true
        }

        if (isQueueMode) {
          let proposalStore
          try {
            proposalStore = resolveProposalStore()
          } catch (err) {
            sendCaughtError(res, err, 'PROPOSAL_STORE_FAILED', 500)
            return true
          }
          if (!proposalStore) {
            send(res, 503, { ok: false, code: 'PROPOSAL_STORE_UNAVAILABLE', error: 'Proposal store is unavailable' })
            return true
          }
          try {
            const prepared = prepareOntologyProposalFromVpc({
              registry,
              vpcId,
              leaseRevision,
              ontologyStore,
              fact: body.fact,
              transcriptRef: body.transcriptRef ?? null,
            })
            if (!prepared.ok) {
              recordOntologyAuditReceipt({
                vpcId,
                resourceHost: sessionResourceHost,
                tool: 'ontology_propose',
                ok: false,
                code: prepared.code || 'ONTOLOGY_PROPOSAL_FAILED',
                targetLabel: rawTargetLabel,
              })
              send(res, statusForOntologyErrorCode(prepared.code, prepared.httpStatus), {
                ok: false,
                code: prepared.code || 'ONTOLOGY_PROPOSAL_FAILED',
                error: sanitizeVpcErrorText(prepared.error || 'Ontology proposal denied'),
                ...(Array.isArray(prepared.protectedFactIds) ? { protectedFactIds: prepared.protectedFactIds } : {}),
              })
              return true
            }
            const stored = proposalStore.enqueueProposal({
              vpcId,
              vpcLabel: prepared.session.label || '',
              leaseRevision: prepared.leaseRevision,
              candidateOnly: prepared.candidateOnly,
              linkedHumanFactIds: prepared.linkedHumanFactIds,
              redacted: prepared.redacted,
              fact: prepared.sanitizedFact,
              transcriptRef: prepared.cleanTranscriptRef,
            })
            const receipt = recordOntologyAuditReceipt({
              vpcId,
              resourceHost: sessionResourceHost,
              tool: 'ontology_propose',
              ok: true,
              code: 'QUEUED',
              bytesFed: Buffer.byteLength(String(stored.fact?.text || ''), 'utf8'),
              redacted: Boolean(stored.redacted),
              targetLabel: stored.fact?.label || rawTargetLabel,
            })
            send(res, 202, {
              ok: true,
              queued: true,
              proposal: sanitizeDeepStrings(stored),
              ...(receipt ? { receipt: sanitizeDeepStrings(receipt) } : {}),
            })
          } catch (err) {
            sendCaughtError(res, err, 'ONTOLOGY_PROPOSAL_FAILED', 500)
          }
          return true
        }

        try {
          const proposal = proposeOntologyFactFromVpc({
            registry,
            vpcId,
            leaseRevision,
            ontologyStore,
            fact: body.fact,
            transcriptRef: body.transcriptRef ?? null,
          })
          if (!proposal.ok) {
            recordOntologyAuditReceipt({
              vpcId,
              resourceHost: sessionResourceHost,
              tool: 'ontology_propose',
              ok: false,
              code: proposal.code || 'ONTOLOGY_PROPOSAL_FAILED',
              targetLabel: rawTargetLabel,
            })
            send(res, statusForOntologyErrorCode(proposal.code, proposal.httpStatus), {
              ok: false,
              code: proposal.code || 'ONTOLOGY_PROPOSAL_FAILED',
              error: sanitizeVpcErrorText(proposal.error || 'Ontology proposal denied'),
              ...(Array.isArray(proposal.protectedFactIds) ? { protectedFactIds: proposal.protectedFactIds } : {}),
            })
            return true
          }
          recordOntologyAuditReceipt({
            vpcId,
            resourceHost: sessionResourceHost,
            tool: 'ontology_propose',
            ok: true,
            code: 'OK',
            bytesFed: Buffer.byteLength(String(body.fact?.text || ''), 'utf8'),
            redacted: Boolean(proposal.redacted),
            targetLabel: rawTargetLabel,
          })
          send(res, 200, sanitizeDeepStrings(proposal))
        } catch (err) {
          sendCaughtError(res, err, 'ONTOLOGY_PROPOSAL_FAILED', 500)
        }
        return true
      }

      // 10b. GET /v1/vpc/sessions/:id/source
      if (segments.length === 3 && segments[2] === 'source') {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        try {
          const transcriptRef = url.searchParams.get('transcriptRef') || null
          const resolved = resolveVpcOntologySource({ registry, originHost: vpcId, transcriptRef })
          send(res, 200, {
            ok: true,
            source: sanitizeSourceResolutionForHttp(resolved),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_SOURCE_RESOLVE_FAILED', 400)
        }
        return true
      }

      // 11b. GET /v1/vpc/sessions/:id/threads/:threadId/history
      if (segments.length === 5 && segments[2] === 'threads' && segments[4] === 'history') {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const checkedThread = decodeAndValidateThreadId(segments[3])
        if (!checkedThread.ok) {
          send(res, 400, { ok: false, code: checkedThread.code, error: checkedThread.error })
          return true
        }
        const threadId = checkedThread.threadId
        const parsedBefore = parseOptionalBeforeSeq(url.searchParams.get('beforeSeq'))
        if (!parsedBefore.ok) {
          send(res, 400, { ok: false, code: parsedBefore.code, error: parsedBefore.error })
          return true
        }
        const searchQ = sanitizeSearchQuery(url.searchParams.get('q'))
        try {
          const session = registry.getSession(vpcId)
          if (!session) {
            send(res, 404, { ok: false, code: 'VPC_NOT_FOUND', error: `Virtual PC session not found: ${vpcId}` })
            return true
          }
          if (session.transcriptsPurgedAt !== null || session.status === 'purged') {
            send(res, 200, {
              ok: true,
              vpcId,
              threadId,
              purged: true,
              status: 'purged',
              readOnly: true,
              leaseExpired: false,
              total: 0,
              hasMore: false,
              notice: VPC_PURGED_SOURCE_NOTICE,
              isolationNotice: VPC_ISOLATION_NOTICE,
              thread: null,
              messages: [],
            })
            return true
          }
          const limit = clampQueryLimit(url.searchParams.get('limit'), DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT)
          const dbPath = registry.resolveTranscriptPath(vpcId)
          const ownerDbPath = typeof getOwnerChatDbPath === 'function' ? getOwnerChatDbPath() : null
          const readRes = readVpcThreadHistoryReadOnly(dbPath, threadId, limit, {
            registry,
            ownerDbPath,
            beforeSeq: parsedBefore.value,
            q: searchQ,
          })
          if (!readRes.ok) {
            send(res, readRes.status || 500, {
              ok: false,
              code: readRes.code,
              error: sanitizeVpcErrorText(readRes.error),
            })
            return true
          }
          const leaseCheck = registry.isLeaseActive(vpcId)
          const leaseExpired = !leaseCheck.active && leaseCheck.code === 'LEASE_EXPIRED'
          const isReadOnly = session.status !== 'active' || !leaseCheck.active
          send(res, 200, {
            ok: true,
            vpcId,
            status: session.status,
            readOnly: isReadOnly,
            leaseExpired,
            total: readRes.total,
            hasMore: Boolean(readRes.hasMore),
            thread: readRes.thread,
            messages: readRes.messages,
            isolationNotice: VPC_ISOLATION_NOTICE,
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_THREAD_HISTORY_READ_FAILED', 500)
        }
        return true
      }

      // 11c. POST /v1/vpc/sessions/:id/chat/messages
      if (segments.length === 4 && segments[2] === 'chat' && segments[3] === 'messages') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        const assertChatWritable = () => {
          const current = registry.getSession(vpcId)
          if (!current) {
            return {
              ok: false,
              status: 404,
              code: 'VPC_NOT_FOUND',
              error: `Virtual PC session not found: ${vpcId}`,
            }
          }
          if (current.transcriptsPurgedAt !== null) {
            return {
              ok: false,
              status: 403,
              code: 'VPC_SESSION_NOT_ACTIVE',
              error: 'Purged Virtual PC session cannot accept new chat messages.',
            }
          }
          if (current.status !== 'active') {
            return {
              ok: false,
              status: 403,
              code: 'VPC_SESSION_READ_ONLY',
              error: 'Archived Virtual PC session is read-only and cannot accept new chat messages.',
            }
          }
          const activeCheck = registry.isLeaseActive(vpcId)
          if (!activeCheck.active) {
            return {
              ok: false,
              status: 403,
              code: 'VPC_SESSION_NOT_ACTIVE',
              error: sanitizeVpcErrorText(activeCheck.reason || 'Virtual PC session is not active'),
            }
          }
          return { ok: true, session: current }
        }

        let preCheck
        try {
          preCheck = assertChatWritable()
        } catch (err) {
          sendCaughtError(res, err, 'VPC_CHAT_SEND_FAILED', 500)
          return true
        }
        if (!preCheck.ok) {
          send(res, preCheck.status, {
            ok: false,
            code: preCheck.code,
            error: preCheck.error,
          })
          return true
        }

        let rawBody
        try {
          rawBody = await readBody(req, { maxBytes: MAX_BODY_BYTES })
        } catch (err) {
          send(res, clampHttpStatus(err?.httpStatus, 400), {
            ok: false,
            code: err?.code || 'INVALID_JSON',
            error: sanitizeVpcErrorText(err?.message || 'Invalid JSON body'),
          })
          return true
        }

        // Re-assert session state & active lease AFTER awaiting readBody() to close
        // TOCTOU races with concurrent purge / revoke / archive / lease expiry.
        let postReadCheck
        try {
          postReadCheck = assertChatWritable()
        } catch (err) {
          sendCaughtError(res, err, 'VPC_CHAT_SEND_FAILED', 500)
          return true
        }
        if (!postReadCheck.ok) {
          send(res, postReadCheck.status, {
            ok: false,
            code: postReadCheck.code,
            error: postReadCheck.error,
          })
          return true
        }
        const session = postReadCheck.session
        if (!isPlainObject(rawBody)) {
          send(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Expected a JSON object body' })
          return true
        }
        if (hasUnsafeKeysDeep(rawBody)) {
          send(res, 400, { ok: false, code: 'INVALID_CHAT_MESSAGE', error: 'Unsafe prototype keys are not permitted' })
          return true
        }

        const role = typeof rawBody.role === 'string' ? rawBody.role.trim() : ''
        if (!ALLOWED_CHAT_ROLES.has(role)) {
          send(res, 400, { ok: false, code: 'INVALID_CHAT_MESSAGE', error: 'role must be "user" or "assistant"' })
          return true
        }
        if (typeof rawBody.text !== 'string' || rawBody.text.includes('\0')) {
          send(res, 400, { ok: false, code: 'INVALID_CHAT_MESSAGE', error: 'text must be a non-empty string' })
          return true
        }
        const cleanText = rawBody.text.toWellFormed().trim()
        if (!cleanText) {
          send(res, 400, { ok: false, code: 'INVALID_CHAT_MESSAGE', error: 'text must not be empty' })
          return true
        }
        if (Buffer.byteLength(cleanText, 'utf8') > MAX_VPC_CHAT_TEXT_BYTES) {
          send(res, 413, { ok: false, code: 'CHAT_MESSAGE_TOO_LARGE', error: 'Chat message exceeds 32KB limit' })
          return true
        }

        let threadId = null
        if (rawBody.threadId !== undefined && rawBody.threadId !== null) {
          threadId = validateThreadIdValue(rawBody.threadId)
          if (!threadId) {
            send(res, 400, { ok: false, code: 'INVALID_THREAD_ID', error: 'Invalid threadId format' })
            return true
          }
        }

        let title = null
        if (rawBody.title !== undefined && rawBody.title !== null) {
          if (typeof rawBody.title !== 'string' || rawBody.title.includes('\0')) {
            send(res, 400, { ok: false, code: 'INVALID_CHAT_MESSAGE', error: 'title must be a valid string' })
            return true
          }
          const cleanTitle = rawBody.title
            .toWellFormed()
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (cleanTitle.length > MAX_VPC_CHAT_TITLE_CHARS) {
            send(res, 400, { ok: false, code: 'INVALID_CHAT_MESSAGE', error: `title must be at most ${MAX_VPC_CHAT_TITLE_CHARS} characters` })
            return true
          }
          title = cleanTitle || null
        }

        try {
          const dbPath = registry.resolveTranscriptPath(vpcId)
          const ownerDbPath = typeof getOwnerChatDbPath === 'function' ? getOwnerChatDbPath() : null
          const appended = appendVpcChatMessage({
            dbPath,
            registry,
            ownerDbPath,
            session,
            threadId,
            title,
            role,
            text: cleanText,
          })
          send(res, 201, {
            ok: true,
            vpcId,
            threadId: appended.threadId,
            messageId: appended.messageId,
            thread: appended.thread,
            message: appended.message,
            isolatedStoreFilename: appended.isolatedStoreFilename,
            isolationNotice: VPC_ISOLATION_NOTICE,
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_CHAT_APPEND_FAILED', 500)
        }
        return true
      }

      // 11d. POST /v1/vpc/sessions/:id/chat/feed-turn
      if (segments.length === 4 && segments[2] === 'chat' && segments[3] === 'feed-turn') {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        if (!brokerTransport) {
          send(res, 503, { ok: false, code: 'VPC_BROKER_UNAVAILABLE', error: 'Owner resource broker is unavailable' })
          return true
        }
        const assertFeedTurnWritable = () => {
          const current = registry.getSession(vpcId)
          if (!current) {
            return {
              ok: false,
              status: 404,
              code: 'VPC_NOT_FOUND',
              error: `Virtual PC session not found: ${vpcId}`,
            }
          }
          if (current.transcriptsPurgedAt !== null || current.status === 'purged') {
            return {
              ok: false,
              status: 403,
              code: 'VPC_SESSION_NOT_ACTIVE',
              error: 'Purged Virtual PC session cannot run broker-fed Q&A turns.',
            }
          }
          if (current.status !== 'active') {
            return {
              ok: false,
              status: 403,
              code: 'VPC_SESSION_READ_ONLY',
              error: 'Archived Virtual PC session is read-only and cannot run broker-fed Q&A turns.',
            }
          }
          const activeCheck = registry.isLeaseActive(vpcId)
          if (!activeCheck.active) {
            return {
              ok: false,
              status: 403,
              code: 'VPC_SESSION_NOT_ACTIVE',
              error: sanitizeVpcErrorText(activeCheck.reason || 'Virtual PC session is not active'),
            }
          }
          return { ok: true, session: current }
        }

        let preCheck
        try {
          preCheck = assertFeedTurnWritable()
        } catch (err) {
          sendCaughtError(res, err, 'VPC_FEED_TURN_FAILED', 500)
          return true
        }
        if (!preCheck.ok) {
          send(res, preCheck.status, { ok: false, code: preCheck.code, error: preCheck.error })
          return true
        }

        let rawBody
        try {
          rawBody = await readBody(req, { maxBytes: MAX_BODY_BYTES })
        } catch (err) {
          send(res, clampHttpStatus(err?.httpStatus, 400), {
            ok: false,
            code: err?.code || 'INVALID_JSON',
            error: sanitizeVpcErrorText(err?.message || 'Invalid JSON body'),
          })
          return true
        }

        let postReadCheck
        try {
          postReadCheck = assertFeedTurnWritable()
        } catch (err) {
          sendCaughtError(res, err, 'VPC_FEED_TURN_FAILED', 500)
          return true
        }
        if (!postReadCheck.ok) {
          send(res, postReadCheck.status, { ok: false, code: postReadCheck.code, error: postReadCheck.error })
          return true
        }
        const session = postReadCheck.session
        if (!isPlainObject(rawBody)) {
          send(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Expected a JSON object body' })
          return true
        }
        if (hasUnsafeKeysDeep(rawBody)) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'Unsafe prototype keys are not permitted' })
          return true
        }

        if (typeof rawBody.prompt !== 'string' || rawBody.prompt.includes('\0')) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'prompt must be a non-empty string' })
          return true
        }
        const trimmedPrompt = rawBody.prompt.toWellFormed().trim()
        if (!trimmedPrompt) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'prompt must not be empty' })
          return true
        }
        if (trimmedPrompt.length > MAX_FEED_TURN_PROMPT_CHARS) {
          send(res, 400, {
            ok: false,
            code: 'INVALID_FEED_TURN',
            error: `prompt must be at most ${MAX_FEED_TURN_PROMPT_CHARS} characters`,
          })
          return true
        }
        const cleanPrompt = sanitizeSnippetString(trimmedPrompt)
        if (!cleanPrompt) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'prompt must not be empty' })
          return true
        }
        if (cleanPrompt.length > MAX_FEED_TURN_PROMPT_CHARS) {
          send(res, 400, {
            ok: false,
            code: 'INVALID_FEED_TURN',
            error: `prompt must be at most ${MAX_FEED_TURN_PROMPT_CHARS} characters`,
          })
          return true
        }

        const tool = typeof rawBody.tool === 'string' ? rawBody.tool.trim() : ''
        if (!tool) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'tool is required' })
          return true
        }
        const rawParams = rawBody.params !== undefined ? rawBody.params : rawBody.args
        if (rawParams !== undefined && !isPlainObject(rawParams)) {
          send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'params must be a plain object' })
          return true
        }

        let leaseRevision
        if (rawBody.leaseRevision !== undefined && rawBody.leaseRevision !== null) {
          if (!Number.isSafeInteger(rawBody.leaseRevision)) {
            send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'leaseRevision must be an integer' })
            return true
          }
          leaseRevision = rawBody.leaseRevision
        } else {
          leaseRevision = session.leaseRevision
        }

        let threadId = null
        if (rawBody.threadId !== undefined && rawBody.threadId !== null) {
          threadId = validateThreadIdValue(rawBody.threadId)
          if (!threadId) {
            send(res, 400, { ok: false, code: 'INVALID_THREAD_ID', error: 'Invalid threadId format' })
            return true
          }
        }

        let title = null
        if (rawBody.title !== undefined && rawBody.title !== null) {
          if (typeof rawBody.title !== 'string' || rawBody.title.includes('\0')) {
            send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: 'title must be a valid string' })
            return true
          }
          const rawCleanTitle = rawBody.title
            .toWellFormed()
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (rawCleanTitle.length > MAX_VPC_CHAT_TITLE_CHARS) {
            send(res, 400, { ok: false, code: 'INVALID_FEED_TURN', error: `title must be at most ${MAX_VPC_CHAT_TITLE_CHARS} characters` })
            return true
          }
          const sanitizedTitle = rawCleanTitle
            ? sanitizeSnippetString(rawCleanTitle)
                .replace(/[\u0000-\u001f\u007f]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, MAX_VPC_CHAT_TITLE_CHARS)
                .toWellFormed()
            : ''
          title = sanitizedTitle || null
        }

        try {
          const feed = await brokerTransport.invokeFeed({
            vpcId,
            leaseRevision,
            tool,
            params: rawParams || {},
          })
          if (!feed.ok) {
            send(res, statusForFeedErrorCode(feed.code), {
              ok: false,
              code: feed.code || 'FEED_DENIED',
              error: sanitizeVpcErrorText(feed.error || 'Resource feed denied'),
              ...(feed.midFlight ? { midFlight: true } : {}),
              receipt: feed.receipt ? sanitizeDeepStrings(feed.receipt) : null,
            })
            return true
          }

          // Re-verify session is still writable AFTER broker feed resolves (closes TOCTOU race).
          const postFeedCheck = assertFeedTurnWritable()
          if (!postFeedCheck.ok) {
            send(res, postFeedCheck.status, {
              ok: false,
              code: postFeedCheck.code,
              error: postFeedCheck.error,
              receipt: feed.receipt ? sanitizeDeepStrings(feed.receipt) : null,
            })
            return true
          }

          const sanitizedData = sanitizeFeedDataDeep(feed.data)
          const sanitizedReceipt = feed.receipt ? sanitizeDeepStrings(feed.receipt) : null
          const bytesFed = Number.isSafeInteger(feed.bytesFed) ? feed.bytesFed : 0
          const redacted = Boolean(feed.redacted)
          const { text: assistantText, excerpt } = buildFeedTurnAssistantText({
            prompt: cleanPrompt,
            tool: feed.tool || tool,
            sanitizedData,
            receipt: sanitizedReceipt,
            bytesFed,
            redacted,
          })

          const dbPath = registry.resolveTranscriptPath(vpcId)
          const ownerDbPath = typeof getOwnerChatDbPath === 'function' ? getOwnerChatDbPath() : null
          const appended = appendVpcChatMessagesBatch({
            dbPath,
            registry,
            ownerDbPath,
            session: postFeedCheck.session,
            threadId,
            title,
            entries: [
              { role: 'user', text: cleanPrompt },
              { role: 'assistant', text: assistantText },
            ],
          })

          const feedSummary = {
            tool: feed.tool || tool,
            resourceHost: feed.resourceHost || OWNER_HOST_ID,
            targetLabel: sanitizedReceipt?.targetLabel || null,
            boardId: sanitizedReceipt?.boardId || null,
            bytesFed,
            redacted,
            truncated: Boolean(sanitizedData?.truncated),
            excerpt,
          }

          send(res, 201, {
            ok: true,
            vpcId,
            threadId: appended.threadId,
            thread: appended.thread,
            userMessage: appended.messages[0],
            assistantMessage: appended.messages[1],
            receipt: sanitizedReceipt,
            feedSummary,
            isolatedStoreFilename: appended.isolatedStoreFilename,
            isolationNotice: VPC_ISOLATION_NOTICE,
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_FEED_TURN_FAILED', 500)
        }
        return true
      }

      // 14. GET /v1/vpc/sessions/:id/receipts
      if (segments.length === 3 && segments[2] === 'receipts') {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        try {
          const session = registry.getSession(vpcId)
          if (!session) {
            send(res, 404, { ok: false, code: 'VPC_NOT_FOUND', error: `Virtual PC session not found: ${vpcId}` })
            return true
          }
          if (!brokerTransport) {
            send(res, 503, { ok: false, code: 'VPC_BROKER_UNAVAILABLE', error: 'Owner resource broker is unavailable' })
            return true
          }
          const parsedQuery = parseReceiptsQueryParams(url)
          if (!parsedQuery.ok) {
            send(res, 400, { ok: false, code: parsedQuery.code, error: parsedQuery.error })
            return true
          }
          const result = queryReceiptsWithSummary(brokerTransport, {
            vpcId,
            filterOk: parsedQuery.filterOk,
            filterTool: parsedQuery.filterTool,
            order: parsedQuery.order,
            limit: parsedQuery.limit,
          })
          send(res, 200, {
            ok: true,
            vpcId,
            receipts: result.receipts,
            total: result.total,
            summary: result.summary,
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_RECEIPTS_READ_FAILED', 500)
        }
        return true
      }

      // 11. GET /v1/vpc/sessions/:id/threads
      if (segments.length === 3 && segments[2] === 'threads') {
        if (req.method !== 'GET') {
          send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' })
          return true
        }
        try {
          const session = registry.getSession(vpcId)
          if (!session) {
            send(res, 404, { ok: false, code: 'VPC_NOT_FOUND', error: `Virtual PC session not found: ${vpcId}` })
            return true
          }
          const limit = clampQueryLimit(url.searchParams.get('limit'), DEFAULT_THREADS_LIMIT, MAX_THREADS_LIMIT)
          const offset = clampQueryOffset(url.searchParams.get('offset'), 0, MAX_THREADS_OFFSET)
          const searchQ = sanitizeSearchQuery(url.searchParams.get('q'))
          if (session.transcriptsPurgedAt !== null || session.status === 'purged') {
            send(res, 200, {
              ok: true,
              vpcId,
              status: 'purged',
              readOnly: true,
              leaseExpired: false,
              total: 0,
              matchedTotal: 0,
              offset,
              limit,
              hasMore: false,
              threads: [],
              notice: VPC_PURGED_SOURCE_NOTICE,
            })
            return true
          }
          const dbPath = registry.resolveTranscriptPath(vpcId)
          const ownerDbPath = typeof getOwnerChatDbPath === 'function' ? getOwnerChatDbPath() : null
          const readRes = readVpcThreadsReadOnly(dbPath, limit, {
            registry,
            ownerDbPath,
            offset,
            q: searchQ,
          })
          if (!readRes.ok) {
            send(res, readRes.status || 500, {
              ok: false,
              code: readRes.code,
              error: sanitizeVpcErrorText(readRes.error),
            })
            return true
          }
          const leaseCheck = registry.isLeaseActive(vpcId)
          const leaseExpired = !leaseCheck.active && leaseCheck.code === 'LEASE_EXPIRED'
          const isReadOnly = session.status !== 'active' || !leaseCheck.active
          const total = Number.isSafeInteger(readRes.total) ? readRes.total : readRes.threads.length
          const matchedTotal = Number.isSafeInteger(readRes.matchedTotal) ? readRes.matchedTotal : readRes.threads.length
          send(res, 200, {
            ok: true,
            vpcId,
            status: session.status,
            readOnly: isReadOnly,
            leaseExpired,
            total,
            matchedTotal,
            offset,
            limit,
            hasMore: offset + readRes.threads.length < matchedTotal,
            threads: readRes.threads,
            ...(readRes.missing ? { notice: '저장된 가상 PC 대화가 아직 없습니다.' } : {}),
          })
        } catch (err) {
          sendCaughtError(res, err, 'VPC_THREADS_READ_FAILED', 500)
        }
        return true
      }
    }

    send(res, 404, { ok: false, code: 'VPC_ROUTE_NOT_FOUND', error: 'Unknown Virtual PC route' })
    return true
  }
}
