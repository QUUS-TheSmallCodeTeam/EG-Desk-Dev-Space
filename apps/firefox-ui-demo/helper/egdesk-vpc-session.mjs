import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  hasSymlinkAncestorSync,
  isOwnedAndPrivate,
  withPrivateFileLockSync,
} from './egdesk-private-files.mjs';

export const OWNER_HOST_ID = 'pc:owner';
export const VPC_ID_PATTERN = /^vpc:[a-z0-9][a-z0-9_-]{1,47}$/;
export const VPC_ISOLATION_NOTICE = '논리적 가상 PC 세션(같은 기기 내 데이터·대화·권한 분리; OS VM 격리 아님)';
export const VPC_PURGED_SOURCE_NOTICE = '출처 가상 PC 기록이 정리됨';

export const VPC_FORBIDDEN_SCOPES = Object.freeze([
  'owner_private_dm',
  'browser_cookies',
  'credentials',
  'external_send',
]);

export const VPC_MAX_LEASE_BYTES = 128 * 1024;
const REGISTRY_SCHEMA_VERSION = 1;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f\u2028\u2029]/;
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LEASE_PATCH_KEYS = new Set([
  'allowTools',
  'allowPaths',
  'allowBoardIds',
  'maxBytes',
  'expiresAt',
  'notes',
]);
const TRANSCRIPT_FILENAME_RE = /^vpc-[a-z0-9][a-z0-9_-]{1,47}\.sqlite$/;
const SQLITE_SIDECAR_SUFFIXES = Object.freeze(['', '-wal', '-shm', '-journal']);

function fail(code, message, httpStatus = 400, cause) {
  throw Object.assign(
    new Error(message, cause ? { cause } : undefined),
    { code, httpStatus },
  );
}

function isPlainObject(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function validateSafeJsonValue(value, name, depth = 0, seen = new Set()) {
  if (depth > 32) fail('INVALID_VPC_SESSION', `${name} is too deeply nested`);
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    if (typeof value === 'string' && value.includes('\0')) {
      fail('INVALID_VPC_SESSION', `${name} must not contain NUL bytes`);
    }
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('INVALID_VPC_SESSION', `${name} must contain finite numbers`);
    return;
  }
  if (typeof value !== 'object' || seen.has(value)) {
    fail('INVALID_VPC_SESSION', `${name} must be finite JSON data`);
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) validateSafeJsonValue(item, name, depth + 1, seen);
  } else {
    if (!isPlainObject(value)) fail('INVALID_VPC_SESSION', `${name} must be a plain object`);
    for (const [key, child] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) fail('INVALID_VPC_SESSION', `${name} contains unsafe key: ${key}`);
      validateSafeJsonValue(child, `${name}.${key}`, depth + 1, seen);
    }
  }
  seen.delete(value);
}

function isUnsafeJsonKey(key) {
  if (typeof key !== 'string' || !key) return false;
  return UNSAFE_OBJECT_KEYS.has(key) || UNSAFE_OBJECT_KEYS.has(key.toLowerCase());
}

function stripUnsafeJsonKeysDeep(val, depth = 0) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (depth > 32) return null;
  if (Array.isArray(val)) {
    return val.map((item) => stripUnsafeJsonKeysDeep(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (isUnsafeJsonKey(k)) continue;
    Object.defineProperty(out, k, {
      value: stripUnsafeJsonKeysDeep(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function cloneJson(value) {
  return value === undefined
    ? undefined
    : stripUnsafeJsonKeysDeep(JSON.parse(JSON.stringify(value), (key, v) => (isUnsafeJsonKey(key) ? undefined : v)));
}

export function validateVpcId(vpcId) {
  if (typeof vpcId !== 'string' || !VPC_ID_PATTERN.test(vpcId)) {
    fail('INVALID_VPC_ID', `vpcId must match ${VPC_ID_PATTERN}`);
  }
  return vpcId;
}

export function vpcSlugFromId(vpcId) {
  validateVpcId(vpcId);
  return vpcId.slice('vpc:'.length);
}

function normalizeSingleLine(value, name, maxLen = 120, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return null;
    fail('INVALID_VPC_SESSION', `${name} is required`);
  }
  if (typeof value !== 'string') fail('INVALID_VPC_SESSION', `${name} must be a string`);
  const clean = value.normalize('NFC').trim();
  if (!clean) {
    if (optional) return null;
    fail('INVALID_VPC_SESSION', `${name} must be non-empty`);
  }
  if (clean.length > maxLen || CONTROL_CHAR_RE.test(clean)) {
    fail('INVALID_VPC_SESSION', `${name} must be a single line of 1..${maxLen} characters`);
  }
  return clean;
}

function normalizeHostId(value, name, fallback = OWNER_HOST_ID) {
  const candidate = value === undefined ? fallback : value;
  const clean = normalizeSingleLine(candidate, name, 96);
  if (/\s/.test(clean) || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
    fail('INVALID_VPC_SESSION', `${name} must be a valid host identifier`);
  }
  return clean;
}

function normalizeComputeAccount(value) {
  if (typeof value === 'string') {
    return normalizeSingleLine(value, 'computeAccount', 160);
  }
  if (isPlainObject(value)) {
    validateSafeJsonValue(value, 'computeAccount');
    const keys = Object.keys(value);
    if (!keys.length) fail('INVALID_VPC_SESSION', 'computeAccount must not be empty');
    return cloneJson(value);
  }
  fail('INVALID_VPC_SESSION', 'computeAccount must be a non-empty string or plain object');
}

function assertNoForbiddenScope(entries, fieldName) {
  const forbiddenSet = new Set(VPC_FORBIDDEN_SCOPES);
  for (const item of entries) {
    if (forbiddenSet.has(item)) {
      fail('FORBIDDEN_LEASE_SCOPE', `${fieldName} cannot include forbidden scope: ${item}`, 403);
    }
  }
}

function normalizeStringArray(raw, name, { maxItems = 256, maxLen = 512, requireAbsolutePaths = false } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > maxItems) {
    fail('INVALID_VPC_LEASE', `${name} must be an array of at most ${maxItems} entries`);
  }
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0') || entry.length > maxLen) {
      fail('INVALID_VPC_LEASE', `${name} entries must be non-empty strings`);
    }
    const clean = requireAbsolutePaths ? path.resolve(entry) : entry.trim();
    if (requireAbsolutePaths && !path.isAbsolute(entry)) {
      fail('INVALID_VPC_LEASE', `${name} entries must be absolute paths`);
    }
    if (requireAbsolutePaths) {
      if (entry.split(/[\\/]+/).some((seg) => seg === '..')) {
        fail('INVALID_VPC_LEASE', `${name} entries must not contain traversal segments`);
      }
      if (clean === path.parse(clean).root) {
        fail('INVALID_VPC_LEASE', `${name} entries cannot grant filesystem root`);
      }
    }
    if (!requireAbsolutePaths && CONTROL_CHAR_RE.test(clean)) {
      fail('INVALID_VPC_LEASE', `${name} entries must not contain control characters`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function normalizeMaxBytes(raw, fallback = VPC_MAX_LEASE_BYTES) {
  if (raw === undefined || raw === null) return fallback;
  if (!Number.isSafeInteger(raw) || raw < 1 || raw > VPC_MAX_LEASE_BYTES) {
    fail('INVALID_VPC_LEASE', `maxBytes must be an integer between 1 and ${VPC_MAX_LEASE_BYTES}`);
  }
  return raw;
}

function normalizeTimestamp(raw, name, { allowNull = false } = {}) {
  if (raw === null || raw === undefined) {
    if (allowNull) return null;
    fail('INVALID_VPC_LEASE', `${name} must be a millisecond timestamp`);
  }
  if (!Number.isSafeInteger(raw) || raw < 0) {
    fail('INVALID_VPC_LEASE', `${name} must be a non-negative integer timestamp`);
  }
  return raw;
}

function normalizeLeaseInput(rawLease, nowMs) {
  if (rawLease !== undefined && !isPlainObject(rawLease)) {
    fail('INVALID_VPC_LEASE', 'lease must be a plain object');
  }
  const input = rawLease || {};
  validateSafeJsonValue(input, 'lease');
  if (input.revokedAt !== undefined && input.revokedAt !== null) {
    fail('INVALID_VPC_LEASE', 'New lease cannot be created pre-revoked');
  }
  if (input.allowScopes !== undefined) {
    const scopes = normalizeStringArray(input.allowScopes, 'lease.allowScopes');
    assertNoForbiddenScope(scopes, 'lease.allowScopes');
  }
  const allowTools = normalizeStringArray(input.allowTools, 'lease.allowTools', { maxItems: 64, maxLen: 80 });
  assertNoForbiddenScope(allowTools, 'lease.allowTools');
  const allowPaths = normalizeStringArray(input.allowPaths, 'lease.allowPaths', {
    maxItems: 128,
    maxLen: 2048,
    requireAbsolutePaths: true,
  });
  const allowBoardIds = normalizeStringArray(input.allowBoardIds, 'lease.allowBoardIds', {
    maxItems: 128,
    maxLen: 160,
  });
  assertNoForbiddenScope(allowBoardIds, 'lease.allowBoardIds');
  const id = input.id !== undefined
    ? normalizeSingleLine(input.id, 'lease.id', 128)
    : `lease-${randomUUID()}`;
  const issuedAt = input.issuedAt !== undefined ? normalizeTimestamp(input.issuedAt, 'lease.issuedAt') : nowMs;
  const expiresAt = input.expiresAt !== undefined
    ? normalizeTimestamp(input.expiresAt, 'lease.expiresAt', { allowNull: true })
    : null;
  const maxBytes = normalizeMaxBytes(input.maxBytes, VPC_MAX_LEASE_BYTES);
  const notes = normalizeSingleLine(input.notes, 'lease.notes', 240, { optional: true });
  return {
    id,
    allowTools,
    allowPaths,
    allowBoardIds,
    maxBytes,
    issuedAt,
    expiresAt,
    revokedAt: null,
    revokedReason: null,
    ...(notes ? { notes } : {}),
  };
}

function ensurePrivateDir(dirPath, label) {
  if (typeof dirPath !== 'string' || !dirPath || !path.isAbsolute(dirPath) || dirPath.includes('\0')) {
    fail('INVALID_STORE_SCOPE', `${label} must be an absolute path`);
  }
  const resolved = path.resolve(dirPath);
  if (hasSymlinkAncestorSync(resolved)) {
    fail('INVALID_STORE_SCOPE', `${label} must not traverse a symlink`);
  }
  let stat = null;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      fail('INVALID_STORE_SCOPE', `${label} could not be inspected`, 400, err);
    }
  }
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    fail('INVALID_STORE_SCOPE', `${label} must be a private directory, not a symlink`);
  }
  if (!stat) {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    if (hasSymlinkAncestorSync(resolved)) {
      fail('INVALID_STORE_SCOPE', `${label} must not traverse a symlink`);
    }
  }
  const finalStat = fs.lstatSync(resolved);
  const canonical = fs.realpathSync.native(resolved);
  if (!finalStat.isDirectory() || finalStat.isSymbolicLink() || !isOwnedAndPrivate(canonical, finalStat, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} must be owned by current user with private 0700 permissions`);
  }
  return canonical;
}

function assertPrivateExistingFile(filePath, label) {
  let info;
  try {
    info = fs.lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    fail('INVALID_STORE_SCOPE', `${label} could not be inspected`, 400, err);
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(filePath, info, 0o077)) {
    fail('INVALID_STORE_SCOPE', `${label} must be a private, unlinked regular file (0600)`, 403);
  }
  return info;
}

function atomicWritePrivateJsonSync(targetPath, data) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`);
  const payload = Buffer.from(JSON.stringify(data, null, 2) + '\n', 'utf8');
  let fd = null;
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
      0o600,
    );
    if (process.platform !== 'win32') {
      const st = fs.fstatSync(fd);
      if ((st.mode & 0o077) !== 0) fs.fchmodSync(fd, 0o600);
    }
    let offset = 0;
    while (offset < payload.length) {
      const written = fs.writeSync(fd, payload, offset, payload.length - offset);
      if (written <= 0) {
        fail('VPC_REGISTRY_WRITE_FAILED', 'Short write while persisting VPC registry', 500);
      }
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    assertPrivateExistingFile(tmpPath, 'VPC registry temp file');
    assertPrivateExistingFile(targetPath, 'VPC registry file');
    fs.renameSync(tmpPath, targetPath);
    assertPrivateExistingFile(targetPath, 'VPC registry file');
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

export function openVpcSessionRegistry({ dataDir, clock = () => Date.now() } = {}) {
  if (typeof clock !== 'function') {
    fail('INVALID_STORE_SCOPE', 'clock must be a function');
  }
  const canonicalDataDir = ensurePrivateDir(dataDir, 'dataDir');
  const vpcDir = ensurePrivateDir(path.join(canonicalDataDir, 'vpc'), 'vpcDir');
  const chatDir = ensurePrivateDir(path.join(canonicalDataDir, 'chat'), 'chatDir');
  const registryPath = path.join(vpcDir, 'registry.json');
  const lockPath = path.join(vpcDir, 'registry.lock');

  // Verify existing registry file up front if present.
  assertPrivateExistingFile(registryPath, 'VPC registry file');

  function resolveTranscriptPath(vpcId) {
    const slug = vpcSlugFromId(vpcId);
    const filename = `vpc-${slug}.sqlite`;
    if (!TRANSCRIPT_FILENAME_RE.test(filename)) {
      fail('INVALID_VPC_ID', 'Invalid VPC transcript filename');
    }
    const resolved = path.resolve(chatDir, filename);
    if (path.dirname(resolved) !== chatDir || path.basename(resolved) !== filename) {
      fail('INVALID_STORE_SCOPE', 'VPC transcript path escaped isolated chat directory');
    }
    // Reject if a symlink already occupies the target transcript path.
    try {
      const st = fs.lstatSync(resolved);
      if (st.isSymbolicLink() || !st.isFile()) {
        fail('INVALID_STORE_SCOPE', 'VPC transcript path cannot be a symlink or non-file');
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return resolved;
  }

  function readStateUnlocked() {
    const info = assertPrivateExistingFile(registryPath, 'VPC registry file');
    if (!info) {
      return { schemaVersion: REGISTRY_SCHEMA_VERSION, sessions: {} };
    }
    let raw;
    let fd = null;
    try {
      fd = fs.openSync(registryPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const fstat = fs.fstatSync(fd);
      if (!fstat.isFile() || fstat.nlink !== 1 || !isOwnedAndPrivate(registryPath, fstat, 0o077)) {
        fail('INVALID_STORE_SCOPE', 'VPC registry file must be a private, unlinked regular file (0600)', 403);
      }
      raw = fs.readFileSync(fd, 'utf8');
    } catch (err) {
      if (err?.code === 'INVALID_STORE_SCOPE') throw err;
      if (err?.code === 'ELOOP') {
        fail('INVALID_STORE_SCOPE', 'VPC registry file must not be a symlink', 403, err);
      }
      fail('VPC_REGISTRY_CORRUPT', 'Could not read VPC registry file', 500, err);
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
    let parsed;
    try {
      parsed = JSON.parse(raw, (key, value) => (isUnsafeJsonKey(key) ? undefined : value));
    } catch (err) {
      fail('VPC_REGISTRY_CORRUPT', 'VPC registry JSON is corrupt; registry was not reset', 500, err);
    }
    if (!isPlainObject(parsed) || parsed.schemaVersion !== REGISTRY_SCHEMA_VERSION || !isPlainObject(parsed.sessions)) {
      fail('VPC_REGISTRY_CORRUPT', 'VPC registry schema is invalid; registry was not reset', 500);
    }
    return stripUnsafeJsonKeysDeep(parsed);
  }

  function withWriteLock(fn) {
    // Re-verify directories inside lock to guard against runtime tampering.
    ensurePrivateDir(vpcDir, 'vpcDir');
    ensurePrivateDir(chatDir, 'chatDir');
    return withPrivateFileLockSync(lockPath, () => {
      const state = readStateUnlocked();
      const result = fn(state);
      atomicWritePrivateJsonSync(registryPath, state);
      return result;
    });
  }

  function getNow() {
    const t = clock();
    if (!Number.isSafeInteger(t) || t < 0) {
      fail('INVALID_CLOCK', 'clock() must return a non-negative millisecond timestamp');
    }
    return t;
  }

  return {
    dataDir: canonicalDataDir,
    vpcDir,
    chatDir,
    registryPath,
    resolveTranscriptPath,

    createSession({
      vpcId,
      label,
      agentProfileId,
      computeAccount,
      resourceHost = OWNER_HOST_ID,
      ontologySink = OWNER_HOST_ID,
      lease = {},
    } = {}) {
      validateVpcId(vpcId);
      const slug = vpcSlugFromId(vpcId);
      const cleanLabel = normalizeSingleLine(label, 'label', 120);
      const cleanAgentProfileId = normalizeSingleLine(agentProfileId, 'agentProfileId', 128);
      const cleanComputeAccount = normalizeComputeAccount(computeAccount);
      const cleanResourceHost = normalizeHostId(resourceHost, 'resourceHost', OWNER_HOST_ID);
      const cleanOntologySink = normalizeHostId(ontologySink, 'ontologySink', OWNER_HOST_ID);
      const transcriptStorePath = resolveTranscriptPath(vpcId);
      const now = getNow();
      const normalizedLease = normalizeLeaseInput(lease, now);

      return withWriteLock((state) => {
        if (Object.hasOwn(state.sessions, vpcId)) {
          fail('VPC_ALREADY_EXISTS', `Virtual PC session already exists: ${vpcId}`, 409);
        }
        const session = {
          vpcId,
          slug,
          label: cleanLabel,
          status: 'active',
          // 5 orthogonal axes:
          resourceHost: cleanResourceHost,
          agentHost: vpcId,
          agentProfileId: cleanAgentProfileId,
          computeAccount: cleanComputeAccount,
          transcriptSink: {
            kind: 'sqlite',
            path: transcriptStorePath,
            isolatedFromOwner: true,
          },
          transcriptStorePath,
          ontologySink: cleanOntologySink,
          isolationNotice: VPC_ISOLATION_NOTICE,
          lease: normalizedLease,
          leaseRevision: 1,
          revokedAt: null,
          archivedAt: null,
          transcriptsPurgedAt: null,
          transcriptsPurgedReason: null,
          createdAt: now,
          updatedAt: now,
        };
        state.sessions[vpcId] = session;
        return cloneJson(session);
      });
    },

    getSession(vpcId) {
      if (typeof vpcId !== 'string' || !VPC_ID_PATTERN.test(vpcId)) return null;
      const state = readStateUnlocked();
      const found = Object.hasOwn(state.sessions, vpcId) ? state.sessions[vpcId] : null;
      return found ? cloneJson(found) : null;
    },

    listSessions({ includeArchived = false } = {}) {
      const state = readStateUnlocked();
      const list = Object.values(state.sessions)
        .filter((item) => includeArchived || item.status !== 'archived')
        .sort((a, b) => (b.createdAt - a.createdAt) || a.vpcId.localeCompare(b.vpcId));
      return cloneJson(list);
    },

    updateLease(vpcId, leasePatch) {
      validateVpcId(vpcId);
      if (!isPlainObject(leasePatch)) {
        fail('INVALID_VPC_LEASE', 'leasePatch must be a plain object');
      }
      validateSafeJsonValue(leasePatch, 'leasePatch');
      for (const key of Object.keys(leasePatch)) {
        if (!LEASE_PATCH_KEYS.has(key)) {
          fail('INVALID_VPC_LEASE', `Unsupported leasePatch field: ${key}`);
        }
      }

      const now = getNow();
      return withWriteLock((state) => {
        const session = Object.hasOwn(state.sessions, vpcId) ? state.sessions[vpcId] : null;
        if (!session) fail('VPC_NOT_FOUND', `Virtual PC session not found: ${vpcId}`, 404);
        if (session.status === 'archived') {
          fail('VPC_ARCHIVED', `Archived Virtual PC session cannot update lease: ${vpcId}`, 409);
        }
        if (session.lease.revokedAt !== null || session.revokedAt !== null || session.transcriptsPurgedAt !== null) {
          fail('LEASE_REVOKED', `Revoked or purged lease cannot be patched in place: ${vpcId}`, 409);
        }

        const nextLease = { ...session.lease };
        if (Object.hasOwn(leasePatch, 'allowTools')) {
          const allowTools = normalizeStringArray(leasePatch.allowTools, 'leasePatch.allowTools', {
            maxItems: 64,
            maxLen: 80,
          });
          assertNoForbiddenScope(allowTools, 'leasePatch.allowTools');
          nextLease.allowTools = allowTools;
        }
        if (Object.hasOwn(leasePatch, 'allowPaths')) {
          nextLease.allowPaths = normalizeStringArray(leasePatch.allowPaths, 'leasePatch.allowPaths', {
            maxItems: 128,
            maxLen: 2048,
            requireAbsolutePaths: true,
          });
        }
        if (Object.hasOwn(leasePatch, 'allowBoardIds')) {
          const allowBoardIds = normalizeStringArray(leasePatch.allowBoardIds, 'leasePatch.allowBoardIds', {
            maxItems: 128,
            maxLen: 160,
          });
          assertNoForbiddenScope(allowBoardIds, 'leasePatch.allowBoardIds');
          nextLease.allowBoardIds = allowBoardIds;
        }
        if (Object.hasOwn(leasePatch, 'maxBytes')) {
          nextLease.maxBytes = normalizeMaxBytes(leasePatch.maxBytes, nextLease.maxBytes);
        }
        if (Object.hasOwn(leasePatch, 'expiresAt')) {
          nextLease.expiresAt = normalizeTimestamp(leasePatch.expiresAt, 'leasePatch.expiresAt', {
            allowNull: true,
          });
        }
        if (Object.hasOwn(leasePatch, 'notes')) {
          const notes = normalizeSingleLine(leasePatch.notes, 'leasePatch.notes', 240, { optional: true });
          if (notes) nextLease.notes = notes;
          else delete nextLease.notes;
        }

        session.lease = nextLease;
        session.leaseRevision += 1;
        session.updatedAt = now;
        return cloneJson(session);
      });
    },

    revokeLease(vpcId, { reason = 'revoked_by_owner' } = {}) {
      validateVpcId(vpcId);
      const cleanReason = normalizeSingleLine(reason, 'reason', 240, { optional: true }) || 'revoked_by_owner';
      const now = getNow();
      return withWriteLock((state) => {
        const session = Object.hasOwn(state.sessions, vpcId) ? state.sessions[vpcId] : null;
        if (!session) fail('VPC_NOT_FOUND', `Virtual PC session not found: ${vpcId}`, 404);
        session.lease.revokedAt = now;
        session.lease.revokedReason = cleanReason;
        session.revokedAt = now;
        session.leaseRevision += 1;
        session.updatedAt = now;
        return cloneJson(session);
      });
    },

    archiveSession(vpcId, { reason = 'session_archived' } = {}) {
      validateVpcId(vpcId);
      const cleanReason = normalizeSingleLine(reason, 'reason', 240, { optional: true }) || 'session_archived';
      const now = getNow();
      return withWriteLock((state) => {
        const session = Object.hasOwn(state.sessions, vpcId) ? state.sessions[vpcId] : null;
        if (!session) fail('VPC_NOT_FOUND', `Virtual PC session not found: ${vpcId}`, 404);
        session.status = 'archived';
        if (session.archivedAt === null) session.archivedAt = now;
        // Archiving also revokes any still-active lease so archived VPCs cannot feed resources.
        if (session.lease.revokedAt === null) {
          session.lease.revokedAt = now;
          session.lease.revokedReason = cleanReason;
          session.revokedAt = now;
          session.leaseRevision += 1;
        }
        session.updatedAt = now;
        return cloneJson(session);
      });
    },

    purgeTranscripts(vpcId, { reason = 'purged_by_owner' } = {}) {
      validateVpcId(vpcId);
      const cleanReason = normalizeSingleLine(reason, 'reason', 240, { optional: true }) || 'purged_by_owner';
      const expectedPath = resolveTranscriptPath(vpcId);
      const now = getNow();

      return withWriteLock((state) => {
        const session = Object.hasOwn(state.sessions, vpcId) ? state.sessions[vpcId] : null;
        if (!session) fail('VPC_NOT_FOUND', `Virtual PC session not found: ${vpcId}`, 404);
        if (session.transcriptStorePath !== expectedPath) {
          fail('INVALID_STORE_SCOPE', 'Stored transcript path does not match isolated VPC path');
        }
        const deletedFiles = [];
        for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
          const target = `${expectedPath}${suffix}`;
          const base = path.basename(target);
          if (path.dirname(target) !== chatDir || !base.startsWith(`vpc-${session.slug}.sqlite`)) {
            fail('INVALID_STORE_SCOPE', 'Refusing to delete file outside isolated VPC transcript scope');
          }
          let info = null;
          try {
            info = fs.lstatSync(target);
          } catch (err) {
            if (err?.code === 'ENOENT') continue;
            throw err;
          }
          if (info.isSymbolicLink() || !info.isFile()) {
            fail('INVALID_STORE_SCOPE', 'Refusing to purge symlink or non-regular file');
          }
          fs.unlinkSync(target);
          deletedFiles.push(target);
        }
        session.transcriptsPurgedAt = session.transcriptsPurgedAt ?? now;
        session.transcriptsPurgedReason = cleanReason;
        // Purging transcripts also revokes any still-active lease so purged VPCs
        // cannot continue feeding resources or mutating owner ontology.
        if (session.lease.revokedAt === null) {
          session.lease.revokedAt = now;
          session.lease.revokedReason = cleanReason;
          session.revokedAt = now;
          session.leaseRevision += 1;
        }
        session.updatedAt = now;
        // Keep session provenance stub in registry.json so P15 source lookup
        // honestly reports VPC_PURGED_SOURCE_NOTICE instead of breaking or lying.
        return {
          purged: true,
          vpcId,
          deletedFiles,
          notice: VPC_PURGED_SOURCE_NOTICE,
          session: cloneJson(session),
        };
      });
    },

    isLeaseActive(vpcId, { now = getNow(), expectedRevision = null } = {}) {
      if (typeof vpcId !== 'string' || !VPC_ID_PATTERN.test(vpcId)) {
        return {
          active: false,
          code: 'INVALID_VPC_ID',
          reason: 'Invalid Virtual PC identifier',
          vpcId: typeof vpcId === 'string' ? vpcId : null,
          leaseRevision: null,
          session: null,
        };
      }
      const checkNow = normalizeTimestamp(now, 'now');
      const state = readStateUnlocked();
      const session = Object.hasOwn(state.sessions, vpcId) ? state.sessions[vpcId] : null;
      if (!session) {
        return {
          active: false,
          code: 'VPC_NOT_FOUND',
          reason: `Virtual PC session not found: ${vpcId}`,
          vpcId,
          leaseRevision: null,
          session: null,
        };
      }
      // Check revocation/archive/purge BEFORE revision mismatch so revoking, archiving,
      // or purging an active lease always reports LEASE_REVOKED (even when caller passes pre-revocation revision).
      if (
        session.lease.revokedAt !== null
        || session.revokedAt !== null
        || session.status === 'archived'
        || session.transcriptsPurgedAt !== null
      ) {
        return {
          active: false,
          code: 'LEASE_REVOKED',
          reason: session.lease.revokedReason
            || (session.transcriptsPurgedAt !== null ? (session.transcriptsPurgedReason || 'transcripts_purged') : null)
            || (session.status === 'archived' ? 'session_archived' : 'revoked'),
          vpcId,
          leaseRevision: session.leaseRevision,
          archived: session.status === 'archived',
          ...(session.transcriptsPurgedAt !== null ? { purged: true } : {}),
          session: cloneJson(session),
        };
      }
      if (session.lease.expiresAt !== null && checkNow >= session.lease.expiresAt) {
        return {
          active: false,
          code: 'LEASE_EXPIRED',
          reason: 'Lease expired',
          vpcId,
          leaseRevision: session.leaseRevision,
          session: cloneJson(session),
        };
      }
      if (expectedRevision !== null && expectedRevision !== undefined) {
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== session.leaseRevision) {
          return {
            active: false,
            code: 'LEASE_REVISION_MISMATCH',
            reason: `Expected lease revision ${session.leaseRevision}, got ${expectedRevision}`,
            vpcId,
            leaseRevision: session.leaseRevision,
            session: cloneJson(session),
          };
        }
      }
      return {
        active: true,
        code: 'LEASE_ACTIVE',
        reason: null,
        vpcId,
        leaseRevision: session.leaseRevision,
        session: cloneJson(session),
      };
    },
  };
}
