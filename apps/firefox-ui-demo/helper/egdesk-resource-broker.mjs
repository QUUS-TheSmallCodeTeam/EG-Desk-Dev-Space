import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { types as utilTypes } from 'node:util';
import {
  OWNER_HOST_ID,
  VPC_FORBIDDEN_SCOPES,
  VPC_ID_PATTERN,
  VPC_MAX_LEASE_BYTES,
} from './egdesk-vpc-session.mjs';
import { isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs';
import { hasProtectedPathSegment, isHardLinkToProtected, isProtectedFileName, isProtectedSegment } from './egdesk-protected-path.mjs';
import {
  hasSymlinkAncestorSync,
  isOwnedAndPrivate,
} from './egdesk-private-files.mjs';
import {
  extractSafeFileBaseName,
  redactLocalPathsInSnippet,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

export const BROKER_ALLOWED_TOOLS = Object.freeze([
  'file_read',
  'file_list',
  'desk_inspect',
  'board_read',
  'ontology_read',
]);

export const BROKER_FORBIDDEN_SCOPES = VPC_FORBIDDEN_SCOPES;
export const BROKER_MAX_READ_BYTES = VPC_MAX_LEASE_BYTES; // 128 KiB

const ALLOWED_TOOL_SET = new Set(BROKER_ALLOWED_TOOLS);
const FORBIDDEN_SCOPE_SET = new Set(BROKER_FORBIDDEN_SCOPES);
const MAX_AUDIT_RECEIPTS = 5000;
const RECEIPT_COMPACT_LINES = 6000;
const RECEIPT_COMPACT_BYTES = 2 * 1024 * 1024;
const RECEIPT_COMPACT_TARGET_BYTES = Math.floor(RECEIPT_COMPACT_BYTES * 0.75);
const MAX_RECEIPT_LOAD_BYTES = 8 * 1024 * 1024;
const RECEIPT_BOARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_LIST_ENTRIES = 500;
const DEFAULT_LIST_ENTRIES = 200;

const FORBIDDEN_PAYLOAD_FIELD_KEYS = new Set([
  'owner_private_dm',
  'ownerprivatedm',
  'browser_cookies',
  'browsercookies',
  'cookies',
  'cookiejar',
  'credentials',
  'credential',
  'external_send',
  'authtoken',
  'accesstoken',
  'refreshtoken',
  'privatekey',
  'password',
  'passphrase',
]);

function isPlainObject(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

const EXTRA_FILE_URI_RE = /file:\/\/\/[^\s"'<>]+/gi;
const EXTRA_LOCAL_PATH_RE = /(?:\/Users\/|\/home\/|\/private\/(?:var|tmp)\/|[A-Za-z]:[\\/]Users[\\/])[^\s"'<>|]+/gi;
const IS_CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';
const CONTROL_CHAR_KEY_RE = /[\u0000-\u001f\u007f]/g;
const HAS_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function defaultSanitizeString(text) {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  if (!raw) return { text: '', redacted: false };
  let out = redactSensitiveText(raw, {
    placeholder: '[REDACTED]',
    includePrivateKeys: true,
    includeKeyValues: true,
    includePii: true,
    preserveBearerPrefix: true,
  });
  out = out.replace(EXTRA_FILE_URI_RE, '[local-file]');
  out = redactLocalPathsInSnippet(out, '[local-path]');
  out = out.replace(EXTRA_LOCAL_PATH_RE, '[local-path]');
  return { text: out, redacted: out !== raw };
}

function makeSanitizerFn(customSanitizer) {
  if (typeof customSanitizer !== 'function') return defaultSanitizeString;
  return (text) => {
    const raw = typeof text === 'string' ? text : String(text ?? '');
    const res = customSanitizer(raw);
    if (typeof res === 'string') {
      return { text: res, redacted: res !== raw };
    }
    if (res && typeof res === 'object' && typeof res.text === 'string') {
      return { text: res.text, redacted: Boolean(res.redacted) || res.text !== raw };
    }
    const fallback = defaultSanitizeString(raw);
    return fallback;
  };
}

const MAX_FILTER_VISITS = 10000;
const MAX_SANITIZE_VISITS = 10000;

function sanitizePayloadValue(
  value,
  sanitizeStr,
  depth = 0,
  seen = new WeakSet(),
  budget = { visits: 0, maxVisits: MAX_SANITIZE_VISITS, keys: new Map(), strings: new Map() },
) {
  if (depth > 48) {
    return { value: '[TRUNCATED]', redacted: true };
  }
  if (typeof value === 'string') {
    // Only the built-in pure sanitizer can reuse short strings within this read.
    const cacheable = sanitizeStr === defaultSanitizeString && value.length <= 128;
    const cached = cacheable && budget.strings.get(value);
    if (cached) return cached;
    const res = sanitizeStr(value);
    const result = { value: res.text, redacted: res.redacted };
    if (cacheable && budget.strings.size < 256) budget.strings.set(value, result);
    return result;
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return { value, redacted: false };
  }
  if (typeof value !== 'object') {
    return { value: null, redacted: false };
  }
  const special = coerceSpecialDeskValue(value);
  if (special.handled) {
    if (!special.keep) {
      return { value: null, redacted: true };
    }
    if (typeof special.value === 'string') {
      const res = sanitizeStr(special.value);
      return { value: res.text, redacted: res.redacted };
    }
    return { value: special.value, redacted: false };
  }
  if (seen.has(value)) {
    return { value: '[CYCLE]', redacted: true };
  }
  if (budget.visits >= budget.maxVisits) {
    return { value: '[TRUNCATED]', redacted: true };
  }
  budget.visits += 1;
  seen.add(value);
  let redacted = false;
  try {
    if (Array.isArray(value)) {
      const out = [];
      for (const item of value) {
        if (budget.visits >= budget.maxVisits) {
          redacted = true;
          out.push('[TRUNCATED]');
          break;
        }
        const child = sanitizePayloadValue(item, sanitizeStr, depth + 1, seen, budget);
        if (child.redacted) redacted = true;
        out.push(child.value);
      }
      return { value: out, redacted };
    }
    const out = {};
    for (const key of Object.keys(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !('value' in desc)) continue;
      const childVal = desc.value;
      const policy = payloadKeyPolicy(key, budget.keys);
      if (policy.skip) continue;
      if (shouldStripField(policy, childVal)) {
        redacted = true;
        continue;
      }
      if (budget.visits >= budget.maxVisits) {
        redacted = true;
        out[key] = '[TRUNCATED]';
        break;
      }
      const child = sanitizePayloadValue(childVal, sanitizeStr, depth + 1, seen, budget);
      if (child.redacted) redacted = true;
      out[key] = child.value;
    }
    return { value: out, redacted };
  } finally {
    seen.delete(value);
  }
}

function hasRawTraversalSegment(rawPath) {
  if (typeof rawPath !== 'string') return true;
  if (rawPath.includes('\0')) return true;
  const segments = rawPath.split(/[\\/]+/);
  return segments.some((seg) => seg === '..');
}

function isPathWithinRoot(targetPath, rootPath) {
  const rel = path.relative(rootPath, targetPath);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function normalizeLexicalSegment(segment) {
  return IS_CASE_INSENSITIVE_FS ? segment.normalize('NFC').toLowerCase() : segment;
}

function matchSingleLexicalRoot(candidatePath, rootPath) {
  const rootParsed = path.parse(rootPath);
  const candParsed = path.parse(candidatePath);
  if (normalizeLexicalSegment(candParsed.root) !== normalizeLexicalSegment(rootParsed.root)) {
    return null;
  }
  const rootParts = rootPath.slice(rootParsed.root.length).split(path.sep).filter(Boolean);
  const candParts = candidatePath.slice(candParsed.root.length).split(path.sep).filter(Boolean);
  if (candParts.length < rootParts.length) return null;
  for (let i = 0; i < rootParts.length; i += 1) {
    if (normalizeLexicalSegment(candParts[i]) !== normalizeLexicalSegment(rootParts[i])) {
      return null;
    }
  }
  return candParts.slice(rootParts.length);
}

function findLexicalRootMatch(candidatePath, canonicalRoots) {
  for (const root of canonicalRoots) {
    const direct = matchSingleLexicalRoot(candidatePath, root);
    if (direct !== null) {
      return { root, relParts: direct };
    }
    if (process.platform === 'darwin' && root.startsWith('/private/') && candidatePath.startsWith('/')) {
      const darwinPrefixed = matchSingleLexicalRoot(`/private${candidatePath}`, root);
      if (darwinPrefixed !== null) {
        return { root, relParts: darwinPrefixed };
      }
    }
  }
  return null;
}

function trimIncompleteUtf8Tail(buffer) {
  if (!buffer.length) return buffer;
  let i = buffer.length - 1;
  // Walk back over trailing continuation bytes (10xxxxxx), at most 3 bytes.
  let continuations = 0;
  while (i >= 0 && continuations < 4 && (buffer[i] & 0xc0) === 0x80) {
    i -= 1;
    continuations += 1;
  }
  if (i < 0) return buffer;
  const lead = buffer[i];
  let expectedLen = 1;
  if ((lead & 0x80) === 0x00) expectedLen = 1;
  else if ((lead & 0xe0) === 0xc0) expectedLen = 2;
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
  else return buffer.subarray(0, i);

  const actualLen = buffer.length - i;
  if (actualLen < expectedLen) {
    return buffer.subarray(0, i);
  }
  return buffer;
}

// Characters that render as nothing (zero width, bidi marks, joiners, fillers, variation selectors, tag characters).
// They must never change how a key, a scope name or a flag value is read, so the classes are Unicode properties
// rather than a hand-kept list of code points.
const INVISIBLE_CHARS_SRC = '\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Variation_Selector}';
const PRIVATE_KEY_STRIP_RE = new RegExp(`[\\u0000-\\u001f\\u007f${INVISIBLE_CHARS_SRC}]`, 'gu');
const HAS_KEY_NOISE_RE = new RegExp(`[\\u0000-\\u001f\\u007f${INVISIBLE_CHARS_SRC}\\s]`, 'u');
const HAS_NON_LOWER_ASCII_RE = /[^a-z]/;
const FORBIDDEN_SCOPE_COMPACT_SET = new Set(
  [...FORBIDDEN_SCOPE_SET].map((scope) => scope.replace(/_/g, '')),
);
const URL_HREF_GETTER = Object.getOwnPropertyDescriptor(URL.prototype, 'href')?.get ?? null;
const MAP_SIZE_GETTER = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get ?? null;
const SET_SIZE_GETTER = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get ?? null;

function unboxUrlHref(val) {
  if (!URL_HREF_GETTER || !val || typeof val !== 'object') return null;
  try {
    return URL_HREF_GETTER.call(val);
  } catch {
    return null;
  }
}

function maybeUnboxUrlHref(val) {
  if (!URL_HREF_GETTER || !val || typeof val !== 'object') return null;
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    return unboxUrlHref(val);
  }
  let hasOwnKey = false;
  for (const _ in val) {
    hasOwnKey = true;
    break;
  }
  if (!hasOwnKey || Object.hasOwn(val, 'href') || Object.getOwnPropertySymbols(val).length > 0) {
    return unboxUrlHref(val);
  }
  return null;
}

function isForbiddenScopeToken(raw) {
  if (raw && typeof raw === 'object' && utilTypes.isProxy(raw)) return true;
  const str = unboxIfStringObject(raw);
  if (str === null) return false;
  return FORBIDDEN_SCOPE_COMPACT_SET.has(normalizeKeyCompact(str));
}

function requestsForbiddenScope(tool, params) {
  if (isForbiddenScopeToken(tool)) return true;
  if (!params || typeof params !== 'object') return false;
  const candidates = [
    params.scope,
    params.resourceScope,
    params.targetScope,
    params.kind,
    params.boardId,
    ...(Array.isArray(params.scopes) ? params.scopes : []),
    ...(Array.isArray(params.boardIds) ? params.boardIds : []),
  ];
  return candidates.some(isForbiddenScopeToken);
}

const DESK_PRIVATE_FIELD_KEYS = new Set([
  'opaque',
  'authopaque',
  'privatedm',
  'isownerprivatedm',
  'ownerprivatedm',
]);

const ONTOLOGY_PROHIBITED_STATES = new Set([
  'prohibited',
  'forbidden',
  'donotremember',
  'forbid',
  'memoryforbid',
  'prohibit',
  'tombstoned',
  'tombstone',
  'prohibition',
  'never',
]);

const ONTOLOGY_STRIPPED_ROOT_KEYS = new Set([
  'membrainlog',
  'prohibitions',
  'tombstones',
  'donotremember',
  'forbidrules',
]);

function isObjectRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto === null || proto === Object.prototype) return true;
  return Object.getPrototypeOf(proto) === null && Object.prototype.toString.call(value) === '[object Object]';
}

const UNHANDLED_SPECIAL_VALUE = Object.freeze({ handled: false });

function unboxIfStringObject(val) {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object' && utilTypes.isStringObject(val)) {
    try {
      return String.prototype.valueOf.call(val);
    } catch {
      return '';
    }
  }
  return null;
}

function isOpaqueUrlCandidate(rawUrl) {
  if (rawUrl === undefined || rawUrl === null) return false;
  if (typeof rawUrl === 'object' && utilTypes.isProxy(rawUrl)) return true;
  const unboxed = unboxIfStringObject(rawUrl);
  if (unboxed !== null) return isAuthOpaqueUrl(unboxed);
  const urlHref = unboxUrlHref(rawUrl);
  if (urlHref !== null) return isAuthOpaqueUrl(urlHref);
  return isAuthOpaqueUrl(rawUrl);
}

function coerceSpecialDeskValue(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return UNHANDLED_SPECIAL_VALUE;
  }
  if (utilTypes.isProxy(value)) {
    return { handled: true, keep: false, value: undefined, stripped: true };
  }
  if (utilTypes.isStringObject(value)) {
    let strVal = '';
    try {
      strVal = String.prototype.valueOf.call(value);
    } catch {
      return { handled: true, keep: false, value: undefined, stripped: true };
    }
    if (isAuthOpaqueUrl(strVal)) {
      return { handled: true, keep: false, value: undefined, stripped: true };
    }
    return { handled: true, keep: true, value: strVal, stripped: false };
  }
  if (utilTypes.isNumberObject(value)) {
    try {
      return { handled: true, keep: true, value: Number.prototype.valueOf.call(value), stripped: false };
    } catch {
      return { handled: true, keep: false, value: undefined, stripped: true };
    }
  }
  if (utilTypes.isBooleanObject(value)) {
    try {
      return { handled: true, keep: true, value: Boolean.prototype.valueOf.call(value), stripped: false };
    } catch {
      return { handled: true, keep: false, value: undefined, stripped: true };
    }
  }
  if (utilTypes.isDate(value)) {
    const t = Date.prototype.getTime.call(value);
    return { handled: true, keep: true, value: Number.isFinite(t) ? Date.prototype.toISOString.call(value) : null, stripped: false };
  }
  if (utilTypes.isRegExp(value) || utilTypes.isAnyArrayBuffer(value) || utilTypes.isArrayBufferView(value)) {
    return { handled: true, keep: false, value: undefined, stripped: false };
  }
  const urlHref = maybeUnboxUrlHref(value);
  if (urlHref !== null) {
    if (isAuthOpaqueUrl(urlHref)) {
      return { handled: true, keep: false, value: undefined, stripped: true };
    }
    return { handled: true, keep: true, value: urlHref, stripped: false };
  }
  return UNHANDLED_SPECIAL_VALUE;
}

function isFilterableDeskObject(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && !coerceSpecialDeskValue(value).handled;
}

function normOntologyStateKey(value) {
  const str = unboxIfStringObject(value);
  return str === null ? '' : normalizeKeyCompact(str);
}

const EMPTY_BOARD_IDS = Object.freeze([]);

function readTrimmedBoardId(candidate) {
  if (candidate === undefined || candidate === null) return null;
  if (typeof candidate === 'object' && utilTypes.isProxy(candidate)) return '<invalid-proxy-board>';
  const str = unboxIfStringObject(candidate);
  if (str === null) return null;
  const trimmed = str.trim();
  return trimmed || null;
}

function collectDeclaredBoardIds(obj) {
  if (!obj || typeof obj !== 'object') return EMPTY_BOARD_IDS;
  if (obj.boardId === undefined && obj.board === undefined && obj.agenda === undefined) {
    return EMPTY_BOARD_IDS;
  }
  const ids = [];
  const add = (candidate) => {
    const clean = readTrimmedBoardId(candidate);
    if (clean) ids.push(clean);
  };
  add(obj.boardId);
  if (obj.board && typeof obj.board === 'object' && !Array.isArray(obj.board)) {
    add(obj.board.id);
    add(obj.board.boardId);
  }
  if (obj.agenda && typeof obj.agenda === 'object' && !Array.isArray(obj.agenda)) {
    add(obj.agenda.id);
    add(obj.agenda.boardId);
  }
  return ids.length < 2 ? ids : [...new Set(ids)];
}

// A flag text reads as true when, after invisible characters and padding are removed and compatibility forms
// (fullwidth letters) are folded, it spells true. Text that is still long after that is ordinary content, not a flag.
function readsAsTrueFlagText(text) {
  const stripped = text.replace(PRIVATE_KEY_STRIP_RE, '').trim();
  if (stripped.length > 16) return false;
  return stripped.normalize('NFKC').replace(PRIVATE_KEY_STRIP_RE, '').trim().toLowerCase() === 'true';
}

function isTruthyPrivateFlag(val) {
  if (val === true) return true;
  if (typeof val === 'string') return readsAsTrueFlagText(val);
  if (val && typeof val === 'object') {
    if (utilTypes.isProxy(val)) return true;
    if (utilTypes.isBooleanObject(val)) {
      try {
        return Boolean.prototype.valueOf.call(val) === true;
      } catch {
        return true;
      }
    }
    if (utilTypes.isStringObject(val)) {
      try {
        return readsAsTrueFlagText(String.prototype.valueOf.call(val));
      } catch {
        return true;
      }
    }
  }
  return false;
}

function normalizeKeyCompact(key) {
  if (!HAS_NON_LOWER_ASCII_RE.test(key)) return key;
  return key
    .normalize('NFKC')
    .replace(PRIVATE_KEY_STRIP_RE, '')
    .toLowerCase()
    // Keep letters and digits only, so any punctuation or mark used as a separator (dot, colon, semicolon, pipe, ...)
    // folds to the same compact name.
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

const MARKER_SCOPE_KEYS = new Set(['scope', 'kind', 'type', 'visibility']);
const MARKER_URL_KEYS = new Set(['url', 'uri', 'href', 'lastobservedurl', 'currenturl']);

// A private flag with no content is ordinary data even when its name is also a forbidden field.
function isEmptyPrivateFlag(value) {
  if (value && typeof value === 'object') {
    if (utilTypes.isProxy(value)) return false;
    if (utilTypes.isBooleanObject(value)) value = Boolean.prototype.valueOf.call(value);
    else if (utilTypes.isStringObject(value)) value = String.prototype.valueOf.call(value);
    else if (utilTypes.isNumberObject(value)) value = Number.prototype.valueOf.call(value);
  }
  return value === null || value === false || value === 0 || value === '';
}

// Keep the cache local to one payload. Never retain keys or data across sessions.
function payloadKeyPolicy(key, cache) {
  const cached = cache.get(key);
  if (cached) return cached;
  const clean = HAS_KEY_NOISE_RE.test(key) ? key.replace(PRIVATE_KEY_STRIP_RE, '').trim() : key;
  const norm = normalizeKeyCompact(key);
  const policy = {
    skip: clean === '__proto__' || clean === 'constructor' || clean === 'prototype',
    privateFlag: DESK_PRIVATE_FIELD_KEYS.has(norm),
    forbidden: FORBIDDEN_PAYLOAD_FIELD_KEYS.has(norm) || (clean !== norm && FORBIDDEN_PAYLOAD_FIELD_KEYS.has(clean.toLowerCase())),
  };
  if (cache.size < 256 && key.length <= 128) cache.set(key, policy);
  return policy;
}

function shouldStripField(policy, value) {
  return policy.privateFlag ? !isEmptyPrivateFlag(value) : policy.forbidden;
}

const ONTOLOGY_FLAG_KEYS = new Set(['prohibited', 'forbidden', 'forbid', 'donotremember', 'tombstoned', 'tombstone']);
const ONTOLOGY_STATE_KEYS = new Set(['status', 'snapshotstatus', 'type', 'kind', 'memorypolicy', 'policy', 'scope']);

function isMarkerEntry(target, key, ontology) {
  const norm = normalizeKeyCompact(key);
  if (ontology && ONTOLOGY_FLAG_KEYS.has(norm)) return isTrueFlag(target[key]);
  if (ontology && ONTOLOGY_STATE_KEYS.has(norm)) {
    const value = target[key];
    if (value && typeof value === 'object' && utilTypes.isProxy(value)) return true;
    const state = norm === 'scope' ? unboxIfStringObject(value) ?? value?.kind : value;
    return ONTOLOGY_PROHIBITED_STATES.has(normOntologyStateKey(state))
      || (MARKER_SCOPE_KEYS.has(norm) && isForbiddenScopeToken(state));
  }
  if (MARKER_SCOPE_KEYS.has(norm)) return isForbiddenScopeToken(target[key]);
  if (MARKER_URL_KEYS.has(norm)) return isOpaqueUrlCandidate(target[key]);
  return (norm === 'sensitive' || DESK_PRIVATE_FIELD_KEYS.has(norm)) && isTruthyPrivateFlag(target[key]);
}

function hasDirectOpaqueOrPrivateMarker(target, ontology = false) {
  if (utilTypes.isProxy(target)) return true;
  const ownKeys = Object.getOwnPropertyNames(target);
  for (const key of ownKeys) {
    if (isMarkerEntry(target, key, ontology)) return true;
  }
  let cur = Object.getPrototypeOf(target);
  if (!cur || cur === Object.prototype) return false;
  // Shadowing applies to the original spelling, not a different alias with the same compact name.
  const shadowed = new Set(ownKeys);
  while (cur && cur !== Object.prototype) {
    if (utilTypes.isProxy(cur)) return true;
    for (const key of Object.getOwnPropertyNames(cur)) {
      if (shadowed.has(key)) continue;
      shadowed.add(key);
      if (isMarkerEntry(target, key, ontology)) return true;
    }
    cur = Object.getPrototypeOf(cur);
  }
  return false;
}

function hasOpaqueOrPrivateMarker(obj, ontology = false) {
  if (!obj || typeof obj !== 'object') return false;
  try {
    return scanForOpaqueOrPrivateMarker(obj, ontology);
  } catch {
    // A marker that cannot be read cannot be shown to be absent, so only this entry is treated as marked
    // (the rest of the payload is still delivered).
    return true;
  }
}

function scanForOpaqueOrPrivateMarker(obj, ontology) {
  if (hasDirectOpaqueOrPrivateMarker(obj, ontology)) return true;
  const rs = obj.runtimeState;
  if (rs && typeof rs === 'object') {
    if (hasDirectOpaqueOrPrivateMarker(rs)) return true;
    const rsSr = rs.sourceRef;
    if (rsSr && typeof rsSr === 'object' && hasDirectOpaqueOrPrivateMarker(rsSr)) return true;
    const rsMeta = rs.meta;
    if (rsMeta && typeof rsMeta === 'object' && hasDirectOpaqueOrPrivateMarker(rsMeta)) return true;
  }
  const sr = obj.sourceRef;
  if (sr && typeof sr === 'object') {
    if (hasDirectOpaqueOrPrivateMarker(sr)) return true;
    const srRs = sr.runtimeState;
    if (srRs && typeof srRs === 'object' && hasDirectOpaqueOrPrivateMarker(srRs)) return true;
    const srMeta = sr.meta;
    if (srMeta && typeof srMeta === 'object' && hasDirectOpaqueOrPrivateMarker(srMeta)) return true;
  }
  const meta = obj.meta;
  if (meta && typeof meta === 'object' && hasDirectOpaqueOrPrivateMarker(meta)) return true;
  const extra = obj.extra;
  if (extra && typeof extra === 'object') {
    if (hasDirectOpaqueOrPrivateMarker(extra)) return true;
    const extraMeta = extra.meta;
    if (extraMeta && typeof extraMeta === 'object' && hasDirectOpaqueOrPrivateMarker(extraMeta)) return true;
  }
  return false;
}

function isForbiddenCard(card, allowBoardIdSet, inheritedBoardId = null) {
  if (!card || typeof card !== 'object') return true;
  const ownBoardId = readTrimmedBoardId(card.boardId);
  const effectiveCardBoardId = ownBoardId
    ?? (typeof inheritedBoardId === 'string' && inheritedBoardId.trim() ? inheritedBoardId.trim() : null);
  if (allowBoardIdSet.size > 0) {
    if (!effectiveCardBoardId || !allowBoardIdSet.has(effectiveCardBoardId)) {
      return true;
    }
  }
  return false;
}

// Repeated board IDs and labels need only one URL check per read, not one per card.
function isOpaqueDeskString(value, cache) {
  if (value.length > 128) return isAuthOpaqueUrl(value);
  const cached = cache.get(value);
  if (cached !== undefined) return cached;
  const opaque = isAuthOpaqueUrl(value);
  if (cache.size < 256) cache.set(value, opaque);
  return opaque;
}

function filterDeskPayload(
  raw,
  allowBoardIdSet,
  {
    inheritedBoardId = null,
    depth = 0,
    isRoot = true,
    seen = new WeakSet(),
    budget = { visits: 0, maxVisits: MAX_FILTER_VISITS, keys: new Map(), urls: new Map() },
  } = {},
) {
  if (depth > 24) {
    return { blocked: false, filtered: '[TRUNCATED]', strippedOpaqueOrPrivateCount: 1 };
  }
  if (!raw || typeof raw !== 'object') {
    return { blocked: false, filtered: Object.create(null), strippedOpaqueOrPrivateCount: 0 };
  }
  if (seen.has(raw)) {
    return { blocked: false, filtered: '[CYCLE]', strippedOpaqueOrPrivateCount: 1, cyclic: true };
  }
  if (budget.visits >= budget.maxVisits) {
    return { blocked: false, filtered: '[TRUNCATED]', strippedOpaqueOrPrivateCount: 1, truncated: true };
  }
  if (isRoot) {
    const rootSpecial = coerceSpecialDeskValue(raw);
    if (rootSpecial.handled) {
      return {
        blocked: false,
        filtered: rootSpecial.keep ? rootSpecial.value : Object.create(null),
        strippedOpaqueOrPrivateCount: rootSpecial.stripped ? 1 : 0,
        strippedWhole: !rootSpecial.keep,
      };
    }
  }

  budget.visits += 1;
  seen.add(raw);
  let strippedCount = 0;

  try {
    const filterNestedArray = (arr, parentBoardId, nextDepth) => {
      if (!Array.isArray(arr)) return [];
      if (nextDepth > 24) {
        strippedCount += 1;
        return ['[TRUNCATED]'];
      }
      if (seen.has(arr)) {
        strippedCount += 1;
        return '[CYCLE]';
      }
      if (budget.visits >= budget.maxVisits) {
        strippedCount += 1;
        return ['[TRUNCATED]'];
      }
      budget.visits += 1;
      seen.add(arr);
      try {
        const keptArr = [];
        for (const item of arr) {
          if (budget.visits >= budget.maxVisits) {
            strippedCount += 1;
            keptArr.push('[TRUNCATED]');
            break;
          }
          if (Array.isArray(item)) {
            if (seen.has(item)) {
              strippedCount += 1;
              keptArr.push('[CYCLE]');
              continue;
            }
            keptArr.push(filterNestedArray(item, parentBoardId, nextDepth + 1));
            continue;
          }
          if (item && typeof item === 'object') {
            const special = coerceSpecialDeskValue(item);
            if (special.handled) {
              if (special.keep) keptArr.push(special.value);
              else if (special.stripped) strippedCount += 1;
              continue;
            }
            if (seen.has(item)) {
              strippedCount += 1;
              keptArr.push('[CYCLE]');
              continue;
            }
            const child = filterDeskPayload(item, allowBoardIdSet, {
              inheritedBoardId: parentBoardId,
              depth: nextDepth + 1,
              isRoot: false,
              seen,
              budget,
            });
            if (child.blocked || child.strippedWhole) {
              strippedCount += Math.max(1, child.strippedOpaqueOrPrivateCount);
              continue;
            }
            strippedCount += child.strippedOpaqueOrPrivateCount;
            keptArr.push(child.filtered);
            continue;
          }
          if (typeof item === 'string' && isOpaqueDeskString(item, budget.urls)) {
            strippedCount += 1;
            continue;
          }
          if (typeof item === 'function' || typeof item === 'symbol') {
            continue;
          }
          keptArr.push(item);
        }
        return keptArr;
      } finally {
        seen.delete(arr);
      }
    };

    const filterCardList = (cards, parentBoardId, { strictCards = true } = {}) => {
      if (!Array.isArray(cards)) return [];
      if (seen.has(cards)) {
        strippedCount += 1;
        return [];
      }
      if (budget.visits >= budget.maxVisits) {
        strippedCount += 1;
        return [];
      }
      budget.visits += 1;
      seen.add(cards);
      try {
        const kept = [];
        for (const card of cards) {
          if (budget.visits >= budget.maxVisits) {
            strippedCount += 1;
            break;
          }
          if (!card || typeof card !== 'object') {
            if (strictCards) {
              strippedCount += 1;
            } else if (typeof card === 'string' && isOpaqueDeskString(card, budget.urls)) {
              strippedCount += 1;
            } else if (typeof card !== 'function' && typeof card !== 'symbol') {
              kept.push(card);
            }
            continue;
          }
          if (Array.isArray(card)) {
            if (strictCards) {
              strippedCount += 1;
            } else {
              kept.push(filterNestedArray(card, parentBoardId, depth + 1));
            }
            continue;
          }
          const special = coerceSpecialDeskValue(card);
          if (special.handled) {
            if (strictCards || !special.keep) {
              strippedCount += 1;
            } else {
              kept.push(special.value);
            }
            continue;
          }
          if (seen.has(card)) {
            strippedCount += 1;
            continue;
          }
          if (isForbiddenCard(card, allowBoardIdSet, parentBoardId)) {
            strippedCount += 1;
            continue;
          }
          const cardBoardId = readTrimmedBoardId(card.boardId) ?? parentBoardId;
          const cleaned = filterDeskPayload(card, allowBoardIdSet, {
            inheritedBoardId: cardBoardId,
            depth: depth + 1,
            isRoot: false,
            seen,
            budget,
          });
          if (cleaned.blocked || cleaned.strippedWhole || cleaned.cyclic) {
            strippedCount += Math.max(1, cleaned.strippedOpaqueOrPrivateCount);
            continue;
          }
          strippedCount += cleaned.strippedOpaqueOrPrivateCount;
          kept.push(cleaned.filtered);
        }
        return kept;
      } finally {
        seen.delete(cards);
      }
    };

    if (Array.isArray(raw)) {
      // Remove `raw` temporarily so filterCardList can register and unwind it cleanly.
      seen.delete(raw);
      return {
        blocked: false,
        filtered: filterCardList(raw, inheritedBoardId, { strictCards: true }),
        strippedOpaqueOrPrivateCount: strippedCount,
      };
    }

    const declaredBoardIds = collectDeclaredBoardIds(raw);
    if (allowBoardIdSet.size > 0 && declaredBoardIds.some((id) => !allowBoardIdSet.has(id))) {
      return {
        blocked: true,
        code: 'FORBIDDEN_BOARD_SCOPE',
        error: 'Desk or board payload targets an unleased board',
        filtered: Object.create(null),
        strippedOpaqueOrPrivateCount: 1,
      };
    }

    // If this payload object itself declares opaque / private / auth-opaque / forbidden scope, strip completely.
    if (hasOpaqueOrPrivateMarker(raw)) {
      return { blocked: false, filtered: Object.create(null), strippedOpaqueOrPrivateCount: 1, strippedWhole: true };
    }

    const effectiveBoardId = declaredBoardIds[0] ?? inheritedBoardId ?? null;

    // Fail closed when a board object (plain or class instance) exists without a leased board ID or carries opaque/private flags.
    if (isFilterableDeskObject(raw.board)) {
      if (hasOpaqueOrPrivateMarker(raw.board)) {
        return {
          blocked: true,
          code: 'FORBIDDEN_BOARD_SCOPE',
          error: 'Board is opaque or private',
          filtered: Object.create(null),
          strippedOpaqueOrPrivateCount: 1,
        };
      }
      if (allowBoardIdSet.size > 0 && (!effectiveBoardId || !allowBoardIdSet.has(effectiveBoardId))) {
        return {
          blocked: true,
          code: 'FORBIDDEN_BOARD_SCOPE',
          error: 'Active board lacks a leased board identifier',
          filtered: Object.create(null),
          strippedOpaqueOrPrivateCount: 1,
        };
      }
    }

    // Fail closed when root cards exist with no leased effectiveBoardId and no card carries a boardId.
    if (
      isRoot
      && allowBoardIdSet.size > 0
      && effectiveBoardId === null
      && Array.isArray(raw.cards)
      && raw.cards.length > 0
      && raw.cards.every((c) => !c || typeof c !== 'object' || !readTrimmedBoardId(c.boardId))
    ) {
      return {
        blocked: true,
        code: 'FORBIDDEN_BOARD_SCOPE',
        error: 'Canvas cards lack a leased board identifier',
        filtered: Object.create(null),
        strippedOpaqueOrPrivateCount: raw.cards.length,
      };
    }

    // Convert plain objects and class instances alike to null-prototype plain records so prototype hooks (e.g., toJSON) never bypass checks.
    const out = Object.create(null);
    for (const key of Object.keys(raw)) {
      // Accessors were inspected only if they could decide visibility. Never run them to copy data.
      const desc = Object.getOwnPropertyDescriptor(raw, key);
      if (!desc || !('value' in desc)) continue;
      const value = desc.value;
      const policy = payloadKeyPolicy(key, budget.keys);
      if (policy.skip) continue;
      if (shouldStripField(policy, value)) {
        if (value !== false && value !== null && value !== undefined) strippedCount += 1;
        continue;
      }
      if (budget.visits >= budget.maxVisits) {
        strippedCount += 1;
        out[key] = '[TRUNCATED]';
        break;
      }
      if (key === 'cards' && Array.isArray(value)) {
        out[key] = filterCardList(value, effectiveBoardId, { strictCards: true });
        continue;
      }
      if ((key === 'items' || key === 'windows') && Array.isArray(value)) {
        out[key] = filterCardList(value, effectiveBoardId, { strictCards: false });
        continue;
      }
      if (key === 'boards' && Array.isArray(value)) {
        const keptBoards = [];
        if (seen.has(value)) {
          strippedCount += 1;
        } else {
          seen.add(value);
          try {
            for (const board of value) {
              if (budget.visits >= budget.maxVisits) {
                strippedCount += 1;
                break;
              }
              if (!isFilterableDeskObject(board) || seen.has(board)) {
                strippedCount += 1;
                continue;
              }
              const declared = readTrimmedBoardId(board.boardId);
              const id = readTrimmedBoardId(board.id);
              if (declared && id && declared !== id) {
                strippedCount += 1;
                continue;
              }
              const bId = declared ?? id;
              if (!bId || (allowBoardIdSet.size > 0 && !allowBoardIdSet.has(bId))) {
                strippedCount += 1;
                continue;
              }
              const cleanedBoard = filterDeskPayload(board, allowBoardIdSet, {
                inheritedBoardId: bId,
                depth: depth + 1,
                isRoot: false,
                seen,
                budget,
              });
              if (cleanedBoard.blocked || cleanedBoard.strippedWhole || cleanedBoard.cyclic) {
                strippedCount += Math.max(1, cleanedBoard.strippedOpaqueOrPrivateCount);
                continue;
              }
              strippedCount += cleanedBoard.strippedOpaqueOrPrivateCount;
              keptBoards.push(cleanedBoard.filtered);
            }
          } finally {
            seen.delete(value);
          }
        }
        out[key] = keptBoards;
        continue;
      }
      if (Array.isArray(value)) {
        out[key] = seen.has(value)
          ? (strippedCount += 1, '[CYCLE]')
          : filterNestedArray(value, effectiveBoardId, depth + 1);
        continue;
      }
      if (value && typeof value === 'object') {
        const special = coerceSpecialDeskValue(value);
        if (special.handled) {
          if (special.keep) {
            out[key] = special.value;
          } else if (special.stripped) {
            strippedCount += 1;
          }
          continue;
        }
        if (seen.has(value)) {
          strippedCount += 1;
          out[key] = '[CYCLE]';
          continue;
        }
        const child = filterDeskPayload(value, allowBoardIdSet, {
          inheritedBoardId: effectiveBoardId,
          depth: depth + 1,
          isRoot: false,
          seen,
          budget,
        });
        if (child.blocked) {
          return {
            blocked: true,
            code: child.code || 'FORBIDDEN_BOARD_SCOPE',
            error: child.error || 'Nested board payload is outside leased board scope',
            filtered: Object.create(null),
            strippedOpaqueOrPrivateCount: strippedCount + child.strippedOpaqueOrPrivateCount,
          };
        }
        if (child.strippedWhole) {
          strippedCount += Math.max(1, child.strippedOpaqueOrPrivateCount);
          continue;
        }
        strippedCount += child.strippedOpaqueOrPrivateCount;
        out[key] = child.filtered;
        continue;
      }
      if (typeof value === 'string' && isOpaqueDeskString(value, budget.urls)) {
        strippedCount += 1;
        continue;
      }
      if (typeof value === 'function' || typeof value === 'symbol') {
        continue;
      }
      out[key] = value;
    }
    return { blocked: false, filtered: out, strippedOpaqueOrPrivateCount: strippedCount };
  } finally {
    seen.delete(raw);
  }
}

// A boolean flag as stored on ontology records: true, a boxed true, or a Proxy (which cannot be inspected safely).
function isTrueFlag(value) {
  if (value === true) return true;
  if (!value || typeof value !== 'object') return false;
  if (utilTypes.isProxy(value)) return true;
  if (!utilTypes.isBooleanObject(value)) return false;
  try {
    return Boolean.prototype.valueOf.call(value) === true;
  } catch {
    return true;
  }
}

function isProhibitedOntologyItem(item) {
  return hasOpaqueOrPrivateMarker(item, true);
}

function addOntologyIds(set, values) {
  for (const val of values) {
    const str = unboxIfStringObject(val);
    if (str !== null && str.trim()) {
      set.add(str.trim());
    }
  }
}

function hasAnyBlockedOntologyRef(blockedIds, values) {
  for (const val of values) {
    const str = unboxIfStringObject(val);
    if (str !== null && str.trim() && blockedIds.has(str.trim())) {
      return true;
    }
  }
  return false;
}

function isSnapshotDocNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  try {
    const nodeType = unboxIfStringObject(node.type);
    return nodeType === 'snapshot'
      || nodeType === 'composite_snapshot'
      || node.snapshotStatus !== undefined
      || unboxIfStringObject(node.rootRef) !== null;
  } catch {
    // A prohibited node with unreadable type may also identify a snapshot.
    return true;
  }
}

function filterOntologyPayload(raw, { filterEdgesInNodes = false } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { filtered: raw, strippedCount: 0 };
  }
  // A Proxy cannot be inspected safely, so nothing it holds is passed on.
  if (utilTypes.isProxy(raw)) {
    return { filtered: null, strippedCount: 1 };
  }
  if (Array.isArray(raw)) {
    const nested = filterOntologyPayload({ nodes: raw }, { filterEdgesInNodes: true });
    return {
      filtered: Array.isArray(nested.filtered?.nodes) ? nested.filtered.nodes : [],
      strippedCount: nested.strippedCount,
    };
  }

  let strippedCount = 0;
  const blockedIds = new Set();

  const harvestRuleIds = (rule) => {
    const ruleStr = unboxIfStringObject(rule);
    if (ruleStr !== null) {
      addOntologyIds(blockedIds, [ruleStr]);
    } else if (rule && typeof rule === 'object') {
      addOntologyIds(blockedIds, [
        rule.factId,
        rule.nodeId,
        rule.targetId,
        rule.entityId,
        rule.conceptId,
        rule.snapshotId,
        rule.documentId,
        rule.snapshotDocId,
        rule.rootRef,
        rule.rootConceptId,
        rule.aboutConceptId,
        rule.refId,
        rule.subjectId,
        rule.id,
      ]);
    }
  };

  // The blocked set is keyed by identity. Share a snapshot between indexing and output,
  // including when several fields point to a single array with accessor-backed slots.
  const blocked = new WeakSet();
  const collectionCache = new WeakMap();
  const arrayCache = new WeakMap();
  const nestedKeys = ['occurrences', 'referenceEdges', 'relationEdges', 'relations'];
  const rootKeys = ['nodes', 'facts', 'snapshots', 'edges', ...nestedKeys];
  const readArray = (array) => {
    const cached = arrayCache.get(array);
    if (cached) return cached;
    const snapshot = [];
    const length = array.length;
    for (let i = 0; i < length; i += 1) {
      try {
        snapshot.push(array[i]);
      } catch {
        // A slot that cannot be inspected must not discard its readable siblings.
        strippedCount += 1;
      }
    }
    arrayCache.set(array, snapshot);
    return snapshot;
  };
  const readLists = (item, root = false) => {
    const cached = collectionCache.get(item);
    if (cached) return cached;
    const lists = Object.create(null);
    for (const key of root ? rootKeys : nestedKeys) {
      let value;
      try {
        value = item[key];
      } catch (error) {
        if (root) throw error;
        // Include this container's IDs in the cascade even when a nested list is unreadable.
        blocked.add(item);
        continue;
      }
      if (utilTypes.isProxy(value)) {
        // The relations sanitizer removes a Proxy outright; never iterate one here.
        if (key === 'relations') lists[key] = value;
        else {
          strippedCount += 1;
          lists[key] = [];
        }
        continue;
      }
      lists[key] = Array.isArray(value) ? readArray(value) : value;
    }
    collectionCache.set(item, lists);
    return lists;
  };
  const rootLists = readLists(raw, true);
  const rootEntries = Object.keys(raw).map((key) => [key, Object.hasOwn(rootLists, key) ? rootLists[key] : raw[key]]);

  // 1. Collect all blocked IDs from prohibitions, tombstones, doNotRemember, forbidRules, and membrainLog forbid entries
  //    (matching normalized key names so case/separator/control-char variants are also harvested before stripping).
  for (const [key, value] of rootEntries) {
    const norm = normalizeKeyCompact(key);
    if (norm === 'prohibitions' || norm === 'tombstones' || norm === 'donotremember' || norm === 'forbidrules') {
      if (Array.isArray(value)) {
        for (const rule of value) {
          harvestRuleIds(rule);
        }
      } else if (utilTypes.isSet(value)) {
        for (const rule of Set.prototype.values.call(value)) {
          harvestRuleIds(rule);
        }
      } else if (utilTypes.isMap(value)) {
        for (const [entryKey, entryVal] of Map.prototype.entries.call(value)) {
          const keyStr = unboxIfStringObject(entryKey);
          if (keyStr !== null) addOntologyIds(blockedIds, [keyStr]);
          harvestRuleIds(entryVal);
        }
      } else if (isObjectRecord(value)) {
        for (const [entryKey, entryVal] of Object.entries(value)) {
          if (entryKey === '__proto__' || entryKey === 'constructor' || entryKey === 'prototype') continue;
          addOntologyIds(blockedIds, [entryKey]);
          harvestRuleIds(entryVal);
        }
      }
    } else if (norm === 'membrainlog') {
      const logRows = Array.isArray(value)
        ? value
        : (utilTypes.isSet(value)
          ? Array.from(Set.prototype.values.call(value))
          : (utilTypes.isMap(value)
            ? Array.from(Map.prototype.values.call(value))
            : (isObjectRecord(value) ? Object.values(value) : null)));
      if (!logRows) continue;
      for (const row of logRows) {
        if (!row || typeof row !== 'object') continue;
        const isForbidRow = isProhibitedOntologyItem(row)
          || isTrueFlag(row.provenance?.prohibited)
          || isTrueFlag(row.provenance?.forbidden);
        if (!isForbidRow) continue;
        addOntologyIds(blockedIds, [
          row.targetId,
          row.factId,
          row.nodeId,
          row.snapshotId,
          row.documentId,
          row.refId,
          row.entityId,
        ]);
        for (const entry of [
          ...(Array.isArray(row.added) ? row.added : []),
          ...(Array.isArray(row.changes) ? row.changes : []),
        ]) {
          if (!entry || typeof entry !== 'object') continue;
          addOntologyIds(blockedIds, [
            entry.key,
            entry.record?.id,
            entry.record?.factId,
            entry.record?.nodeId,
            entry.record?.snapshotId,
            entry.record?.documentId,
            entry.record?.refId,
          ]);
        }
      }
    }
  }

  const rawNodes = Array.isArray(rootLists.nodes) ? rootLists.nodes : [];
  const rawFacts = Array.isArray(rootLists.facts) ? rootLists.facts : [];
  const rawSnapshots = Array.isArray(rootLists.snapshots) ? rootLists.snapshots : [];
  const rawOccurrences = Array.isArray(rootLists.occurrences) ? rootLists.occurrences : [];
  const rawEdges = Array.isArray(rootLists.edges) ? rootLists.edges : [];
  const rawReferenceEdges = Array.isArray(rootLists.referenceEdges) ? rootLists.referenceEdges : [];
  const rawRelationEdges = Array.isArray(rootLists.relationEdges) ? rootLists.relationEdges : [];

  // 2. Index each collection before emitting any records. A Set visits newly added occurrences
  // while iterating, so shared or cyclic containers do not expand the scan indefinitely.
  const allOccurrences = new Set(rawOccurrences);
  const allEdges = new Set([...rawEdges, ...rawReferenceEdges, ...rawRelationEdges]);
  const relationObjects = new WeakSet();
  let scanned = 0;
  const collectRelationEdges = (value, depth = 0) => {
    if (depth > 48 || !value || typeof value !== 'object' || utilTypes.isProxy(value)
      || relationObjects.has(value) || utilTypes.isStringObject(value)) return;
    relationObjects.add(value);
    if (!Array.isArray(value) && ('id' in value || 'refId' in value)) allEdges.add(value);
    for (const key of Object.keys(value)) {
      if (++scanned > MAX_SANITIZE_VISITS) break;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && 'value' in desc) collectRelationEdges(desc.value, depth + 1);
    }
  };
  collectRelationEdges(rootLists.relations);
  for (const list of [rawNodes, rawFacts, rawSnapshots, allOccurrences]) {
    for (const item of list) {
      if (!item || typeof item !== 'object' || utilTypes.isProxy(item)) continue;
      const lists = readLists(item);
      if (Array.isArray(lists.occurrences)) for (const occ of lists.occurrences) allOccurrences.add(occ);
      if (Array.isArray(lists.referenceEdges)) for (const edge of lists.referenceEdges) allEdges.add(edge);
      if (Array.isArray(lists.relationEdges)) for (const edge of lists.relationEdges) allEdges.add(edge);
      collectRelationEdges(lists.relations);
    }
  }

  // 3. Reverse references let each blocked ID propagate once, even in long reverse-ordered chains.
  const nodeRefs = [
    'id', 'factId', 'nodeId', 'entityId', 'about', 'aboutConceptId',
    'partId', 'subjectId', 'targetId', 'snapshotId', 'documentId', 'snapshotDocId',
    'rootConceptId', 'conceptId', 'rootRef', 'continuesFrom', 'parentRef', 'refId',
  ];
  const snapshotRefs = [
    'snapshotId', 'id', 'documentId', 'snapshotDocId', 'subjectId', 'about',
    'aboutConceptId', 'partId', 'rootRef', 'rootConceptId', 'conceptId', 'continuesFrom',
    'nodeId', 'entityId', 'factId', 'targetId',
  ];
  const occurrenceRefs = [
    'refId', 'id', 'conceptId', 'rootConceptId', 'about', 'aboutConceptId',
    'partId', 'subjectId', 'snapshotId', 'documentId', 'snapshotDocId', 'parentRef',
    'nodeId', 'entityId', 'factId', 'targetId',
  ];
  const edgeRefs = [
    'id', 'from', 'to', 'fromRef', 'toRef', 'source',
    'target', 'sourceId', 'targetId', 'sourceRef', 'targetRef', 'declaredBy',
    'snapshotId', 'documentId', 'snapshotDocId', 'conceptId', 'subjectId', 'about',
    'aboutConceptId', 'partId', 'nodeId', 'entityId', 'factId', 'refId',
  ];
  const dependents = new Map();
  // An item can occur in multiple collections. Propagation visits it only once, so every
  // dependent reference must point to the same record containing IDs from all its roles.
  const records = new WeakMap();
  const index = (item, fields, ids) => {
    if (!item || typeof item !== 'object') return;
    let record = records.get(item);
    if (!record) {
      record = { item, ids: new Set() };
      records.set(item, record);
    }
    addOntologyIds(record.ids, ids);
    if (blocked.has(item) || isProhibitedOntologyItem(item)) {
      blocked.add(item);
      addOntologyIds(blockedIds, record.ids);
      return;
    }
    for (const field of fields) {
      const ref = unboxIfStringObject(item[field])?.trim();
      if (!ref) continue;
      const list = dependents.get(ref);
      if (list) list.push(record);
      else dependents.set(ref, [record]);
    }
  };
  const nodeFields = filterEdgesInNodes ? [...new Set([...nodeRefs, ...edgeRefs])] : nodeRefs;
  for (const node of rawNodes) {
    if (!node || typeof node !== 'object') continue;
    const ids = [node.id, node.factId, node.nodeId, node.refId];
    if (isSnapshotDocNode(node)) ids.push(node.snapshotId, node.documentId, node.rootRef);
    index(node, nodeFields, ids);
  }
  for (const fact of rawFacts) {
    if (fact) index(fact, nodeRefs, [fact.id, fact.factId, fact.nodeId, fact.refId]);
  }
  for (const snap of rawSnapshots) {
    if (snap) index(snap, snapshotRefs, [snap.snapshotId, snap.id, snap.documentId, snap.rootRef]);
  }
  for (const occ of allOccurrences) {
    if (occ) index(occ, occurrenceRefs, [occ.refId, occ.id]);
  }
  for (const edge of allEdges) {
    if (edge) index(edge, edgeRefs, [edge.id, edge.refId]);
  }
  for (const id of blockedIds) {
    for (const record of dependents.get(id) ?? []) {
      if (blocked.has(record.item)) continue;
      blocked.add(record.item);
      addOntologyIds(blockedIds, record.ids);
    }
  }

  // 4. Nested relation & container sanitizers (always cloning cleanly without mutating caller input).
  const filterNestedEdgeList = (list) => {
    const kept = [];
    for (const edge of list) {
      if (!edge || typeof edge !== 'object') {
        kept.push(edge);
        continue;
      }
      if (blocked.has(edge)) {
        strippedCount += 1;
        continue;
      }
      kept.push(edge);
    }
    return kept;
  };

  const drop = Symbol();
  let relationVisits = 0;
  const remove = () => {
    strippedCount += 1;
    return drop;
  };
  const sanitizeRelationsValue = (value, depth = 0) => {
    if (depth > 48 || ++relationVisits > MAX_SANITIZE_VISITS) return remove();
    if (value && typeof value === 'object' && utilTypes.isProxy(value)) return remove();
    const text = unboxIfStringObject(value);
    if (text !== null) return blockedIds.has(text.trim()) ? remove() : text;
    if (!value || typeof value !== 'object') return value;
    const array = Array.isArray(value);
    if (!array && (blocked.has(value) || isProhibitedOntologyItem(value)
      || (depth && hasAnyBlockedOntologyRef(blockedIds, edgeRefs.map((field) => value[field]))))) return remove();
    const result = array ? [] : {};
    let dropped = false;
    for (const key of Object.keys(value)) {
      if (relationVisits >= MAX_SANITIZE_VISITS) {
        strippedCount += 1;
        dropped = true;
        break;
      }
      if (['__proto__', 'constructor', 'prototype'].includes(key) || (!array && blockedIds.has(key.trim()))) {
        dropped = true;
        strippedCount += 1;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !('value' in desc)) continue;
      const clean = sanitizeRelationsValue(desc.value, depth + 1);
      if (clean === drop) dropped = true;
      else if (array) result.push(clean);
      else result[key] = clean;
    }
    return dropped && depth && !Object.keys(result).length ? drop : result;
  };

  let containerVisits = 0;
  const sanitizeOntologyContainer = (item, nestedDepth = 0) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    if (nestedDepth > 48 || ++containerVisits > MAX_SANITIZE_VISITS) {
      strippedCount += 1;
      return '[TRUNCATED]';
    }
    const lists = readLists(item);
    const hasNestedOccs = Array.isArray(lists.occurrences);
    const hasNestedRefs = Array.isArray(lists.referenceEdges);
    const hasNestedRels = lists.relations != null;
    const hasNestedRelEdges = Array.isArray(lists.relationEdges);
    if (!hasNestedOccs && !hasNestedRefs && !hasNestedRels && !hasNestedRelEdges) return item;

    const cloned = Object.create(null);
    for (const key of Object.keys(item)) {
      const desc = Object.getOwnPropertyDescriptor(item, key);
      if (desc && 'value' in desc) cloned[key] = desc.value;
    }
    if (hasNestedOccs) {
      const keptOccs = [];
      for (const occ of lists.occurrences) {
        if (!occ || typeof occ !== 'object') {
          keptOccs.push(occ);
          continue;
        }
        if (containerVisits >= MAX_SANITIZE_VISITS) {
          strippedCount += 1;
          break;
        }
        if (blocked.has(occ)) {
          strippedCount += 1;
          continue;
        }
        keptOccs.push(sanitizeOntologyContainer(occ, nestedDepth + 1));
      }
      cloned.occurrences = keptOccs;
    }
    if (hasNestedRefs) {
      cloned.referenceEdges = filterNestedEdgeList(lists.referenceEdges);
    }
    if (hasNestedRels) {
      const clean = sanitizeRelationsValue(lists.relations);
      if (clean === drop) delete cloned.relations;
      else cloned.relations = clean;
    }
    if (hasNestedRelEdges) {
      cloned.relationEdges = filterNestedEdgeList(lists.relationEdges);
    }
    return cloned;
  };

  // 5. Filter all top-level collections and recursively sanitize kept containers.
  const filterEntityList = (list) => {
    const kept = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') {
        kept.push(item);
        continue;
      }
      if (blocked.has(item)) {
        strippedCount += 1;
        continue;
      }
      kept.push(sanitizeOntologyContainer(item));
    }
    return kept;
  };

  const filteredNodes = Array.isArray(rootLists.nodes) ? filterEntityList(rootLists.nodes) : null;
  const filteredFacts = Array.isArray(rootLists.facts) ? filterEntityList(rootLists.facts) : null;
  const filteredSnapshots = Array.isArray(rootLists.snapshots) ? filterEntityList(rootLists.snapshots) : null;
  const filteredOccurrences = Array.isArray(rootLists.occurrences) ? filterEntityList(rootLists.occurrences) : null;
  const filteredEdges = Array.isArray(rootLists.edges) ? filterNestedEdgeList(rootLists.edges) : null;
  const filteredReferenceEdges = Array.isArray(rootLists.referenceEdges) ? filterNestedEdgeList(rootLists.referenceEdges) : null;
  const filteredRelationEdges = Array.isArray(rootLists.relationEdges) ? filterNestedEdgeList(rootLists.relationEdges) : null;

  // 6. Construct output omitting membrainLog, prohibitions, tombstones, doNotRemember, forbidRules completely,
  //    and recomputing nodeCount / edgeCount if present on root.
  const out = {};
  for (const [key, value] of rootEntries) {
    const cleanKey = HAS_KEY_NOISE_RE.test(key) ? key.replace(PRIVATE_KEY_STRIP_RE, '').trim() : key;
    if (
      key === '__proto__' || key === 'constructor' || key === 'prototype'
      || cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype'
    ) continue;
    const norm = normalizeKeyCompact(key);
    if (ONTOLOGY_STRIPPED_ROOT_KEYS.has(norm)) {
      if (
        (Array.isArray(value) && value.length > 0)
        || (utilTypes.isMap(value) && (MAP_SIZE_GETTER ? MAP_SIZE_GETTER.call(value) : value.size) > 0)
        || (utilTypes.isSet(value) && (SET_SIZE_GETTER ? SET_SIZE_GETTER.call(value) : value.size) > 0)
        || (isObjectRecord(value) && Object.keys(value).length > 0)
      ) {
        strippedCount += 1;
      }
      continue;
    }
    let nextVal = value;
    if (key === 'relations') {
      nextVal = sanitizeRelationsValue(value);
      if (nextVal === drop) continue;
    }
    if (key === 'nodes' && filteredNodes !== null) nextVal = filteredNodes;
    else if (key === 'facts' && filteredFacts !== null) nextVal = filteredFacts;
    else if (key === 'snapshots' && filteredSnapshots !== null) nextVal = filteredSnapshots;
    else if (key === 'occurrences' && filteredOccurrences !== null) nextVal = filteredOccurrences;
    else if (key === 'edges' && filteredEdges !== null) nextVal = filteredEdges;
    else if (key === 'referenceEdges' && filteredReferenceEdges !== null) nextVal = filteredReferenceEdges;
    else if (key === 'relationEdges' && filteredRelationEdges !== null) nextVal = filteredRelationEdges;
    else if (key === 'nodeCount' && typeof value === 'number' && filteredNodes !== null) nextVal = filteredNodes.length;
    else if (key === 'edgeCount' && typeof value === 'number' && filteredEdges !== null) nextVal = filteredEdges.length;
    Object.defineProperty(out, key, {
      value: nextVal,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { filtered: out, strippedCount };
}

function sanitizeReceiptTargetLabel(raw, sanitizeStr) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const base = extractSafeFileBaseName(raw, { collapseAllSlashes: true, stripTraversal: true });
  if (!base || base === '.' || base === '..') return '';
  const cleaned = sanitizeStr(base).text
    .replace(CONTROL_CHAR_KEY_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || /[\\/]/.test(cleaned)) return '';
  return cleaned.length <= 80 ? cleaned : cleaned.slice(0, 80);
}

function sanitizeReceiptBoardId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || !RECEIPT_BOARD_ID_RE.test(trimmed)) return '';
  if (FORBIDDEN_SCOPE_SET.has(trimmed.toLowerCase())) return '';
  return trimmed;
}

function resolveReceiptsPersistencePath({ registry, receiptsPath, persistReceipts }) {
  if (persistReceipts === false) return null;
  if (receiptsPath !== null && receiptsPath !== undefined) {
    if (typeof receiptsPath !== 'string' || !receiptsPath.trim() || !path.isAbsolute(receiptsPath) || receiptsPath.includes('\0')) {
      throw Object.assign(new Error('receiptsPath must be a private absolute path'), { code: 'INVALID_STORE_SCOPE' });
    }
    const resolved = path.resolve(receiptsPath);
    const base = path.basename(resolved);
    if (!base || base === '.' || base === '..') {
      throw Object.assign(new Error('receiptsPath must specify a valid filename'), { code: 'INVALID_STORE_SCOPE' });
    }
    return resolved;
  }
  if (typeof registry?.dataDir === 'string' && path.isAbsolute(registry.dataDir) && !registry.dataDir.includes('\0')) {
    return path.join(path.resolve(registry.dataDir), 'vpc-audit', 'audit-receipts.jsonl');
  }
  if (typeof registry?.vpcDir === 'string' && path.isAbsolute(registry.vpcDir) && !registry.vpcDir.includes('\0')) {
    return path.join(path.dirname(path.resolve(registry.vpcDir)), 'vpc-audit', 'audit-receipts.jsonl');
  }
  return null;
}

function ensurePrivateReceiptsDirSync(dirPath, { create = false } = {}) {
  const resolved = path.resolve(dirPath);
  if (hasSymlinkAncestorSync(resolved)) {
    throw Object.assign(new Error('Audit receipts directory must not traverse a symlink'), { code: 'INVALID_STORE_SCOPE' });
  }
  let st = null;
  try {
    st = fs.lstatSync(resolved);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error('Audit receipts directory could not be inspected', { cause: err }), { code: 'INVALID_STORE_SCOPE' });
    }
  }
  if (!st) {
    if (!create) return null;
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    if (hasSymlinkAncestorSync(resolved)) {
      throw Object.assign(new Error('Audit receipts directory must not traverse a symlink'), { code: 'INVALID_STORE_SCOPE' });
    }
    st = fs.lstatSync(resolved);
  }
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw Object.assign(new Error('Audit receipts directory must be a private directory'), { code: 'INVALID_STORE_SCOPE' });
  }
  const canonical = fs.realpathSync.native(resolved);
  if (!isOwnedAndPrivate(canonical, st, 0o077)) {
    throw Object.assign(new Error('Audit receipts directory must be owned and private (0700)'), { code: 'INVALID_STORE_SCOPE' });
  }
  return canonical;
}

function assertPrivateReceiptsFileSync(filePath) {
  let st = null;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw Object.assign(new Error('Audit receipts file could not be inspected', { cause: err }), { code: 'INVALID_STORE_SCOPE' });
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || !isOwnedAndPrivate(filePath, st, 0o077)) {
    throw Object.assign(new Error('Audit receipts file must be a private, unlinked regular file (0600)'), { code: 'INVALID_STORE_SCOPE' });
  }
  return st;
}

function normalizePersistedReceipt(raw, sanitizeStr) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.receiptId !== 'string' || !raw.receiptId.trim() || raw.receiptId.length > 96 || HAS_CONTROL_CHAR_RE.test(raw.receiptId)) {
    return null;
  }
  const vpcId = typeof raw.vpcId === 'string' && (VPC_ID_PATTERN.test(raw.vpcId) || raw.vpcId === '<invalid>')
    ? raw.vpcId
    : null;
  if (!vpcId) return null;
  const resourceHost = typeof raw.resourceHost === 'string' && raw.resourceHost.trim() && raw.resourceHost.length <= 96 && !HAS_CONTROL_CHAR_RE.test(raw.resourceHost)
    ? raw.resourceHost.trim()
    : null;
  if (!resourceHost) return null;
  const tool = typeof raw.tool === 'string' && raw.tool.trim() && raw.tool.length <= 64 && !HAS_CONTROL_CHAR_RE.test(raw.tool)
    ? raw.tool.trim()
    : null;
  if (!tool) return null;
  if (typeof raw.ok !== 'boolean') return null;
  const code = typeof raw.code === 'string' && raw.code.trim() && raw.code.length <= 64 && !HAS_CONTROL_CHAR_RE.test(raw.code)
    ? raw.code.trim()
    : null;
  if (!code) return null;
  if (!Number.isSafeInteger(raw.bytesFed) || raw.bytesFed < 0) return null;
  if (typeof raw.redacted !== 'boolean') return null;
  if (!Number.isSafeInteger(raw.ts) || raw.ts < 0) return null;

  const targetLabel = sanitizeReceiptTargetLabel(raw.targetLabel, sanitizeStr);
  const boardId = sanitizeReceiptBoardId(raw.boardId);
  return Object.freeze({
    receiptId: raw.receiptId.trim(),
    vpcId,
    resourceHost,
    tool,
    ok: raw.ok,
    code,
    bytesFed: raw.bytesFed,
    redacted: raw.redacted,
    ts: raw.ts,
    ...(targetLabel ? { targetLabel } : {}),
    ...(boardId ? { boardId } : {}),
  });
}

function loadPersistedReceiptsSync(targetPath, sanitizeStr) {
  const canonicalDir = ensurePrivateReceiptsDirSync(path.dirname(targetPath), { create: false });
  if (!canonicalDir) {
    return { canonicalPath: null, loaded: [], lineCount: 0, byteSize: 0 };
  }
  const canonicalPath = path.join(canonicalDir, path.basename(targetPath));
  const st = assertPrivateReceiptsFileSync(canonicalPath);
  if (!st) {
    return { canonicalPath, loaded: [], lineCount: 0, byteSize: 0 };
  }

  let rawText = '';
  let fd = null;
  try {
    fd = fs.openSync(canonicalPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      throw Object.assign(new Error('Audit receipts file must be a regular file'), { code: 'INVALID_STORE_SCOPE' });
    }
    const readSize = Math.min(fstat.size, MAX_RECEIPT_LOAD_BYTES);
    const startOffset = Math.max(0, fstat.size - readSize);
    const buf = Buffer.allocUnsafe(readSize);
    let offset = 0;
    while (offset < readSize) {
      const n = fs.readSync(fd, buf, offset, readSize - offset, startOffset + offset);
      if (n <= 0) break;
      offset += n;
    }
    rawText = buf.subarray(0, offset).toString('utf8');
    if (startOffset > 0) {
      const firstNl = rawText.indexOf('\n');
      rawText = firstNl >= 0 ? rawText.slice(firstNl + 1) : '';
    }
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  const lines = rawText.split(/\r?\n/);
  const loaded = [];
  let lineCount = 0;
  let corruptLineCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    lineCount += 1;
    try {
      const parsed = JSON.parse(trimmed);
      const normalized = normalizePersistedReceipt(parsed, sanitizeStr);
      if (normalized) loaded.push(normalized);
      else corruptLineCount += 1;
    } catch {
      // Gracefully skip partial/corrupt JSONL lines and flag the file for atomic repair.
      corruptLineCount += 1;
    }
  }
  const missingTrailingNewline = st.size > 0 && !rawText.endsWith('\n');
  const needsRepair = missingTrailingNewline || corruptLineCount > 0;
  const bounded = loaded.length > MAX_AUDIT_RECEIPTS ? loaded.slice(-MAX_AUDIT_RECEIPTS) : loaded;
  return { canonicalPath, loaded: bounded, lineCount, byteSize: st.size, corruptLineCount, needsRepair };
}

function writeAllSync(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = fs.writeSync(fd, buffer, offset, buffer.length - offset);
    if (written <= 0) {
      throw Object.assign(new Error('Short write while persisting audit receipts'), {
        code: 'AUDIT_RECEIPT_WRITE_FAILED',
      });
    }
    offset += written;
  }
}

function compactReceiptsAtomicallySync(targetPath, receiptList) {
  const canonicalDir = ensurePrivateReceiptsDirSync(path.dirname(targetPath), { create: true });
  const canonicalPath = path.join(canonicalDir, path.basename(targetPath));
  assertPrivateReceiptsFileSync(canonicalPath);

  const countBounded = receiptList.length > MAX_AUDIT_RECEIPTS
    ? receiptList.slice(-MAX_AUDIT_RECEIPTS)
    : receiptList;
  const keptLines = [];
  let totalBytes = 0;
  for (let i = countBounded.length - 1; i >= 0; i -= 1) {
    const line = `${JSON.stringify(countBounded[i])}\n`;
    const lineBytes = Buffer.byteLength(line, 'utf8');
    if (keptLines.length > 0 && totalBytes + lineBytes > RECEIPT_COMPACT_TARGET_BYTES) {
      break;
    }
    if (keptLines.length === 0 && lineBytes > RECEIPT_COMPACT_TARGET_BYTES) {
      break;
    }
    keptLines.push(line);
    totalBytes += lineBytes;
  }
  keptLines.reverse();
  const payload = Buffer.from(keptLines.join(''), 'utf8');
  const tmpPath = path.join(canonicalDir, `.${path.basename(canonicalPath)}.${process.pid}.${randomUUID()}.tmp`);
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
    writeAllSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    assertPrivateReceiptsFileSync(tmpPath);
    assertPrivateReceiptsFileSync(canonicalPath);
    fs.renameSync(tmpPath, canonicalPath);
    assertPrivateReceiptsFileSync(canonicalPath);
    return { canonicalPath, lineCount: keptLines.length, byteSize: payload.length };
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

export function createOwnerResourceBroker({
  registry,
  allowedRootResolver = null,
  deskInspector = null,
  ontologyReader = null,
  sanitizer = null,
  clock = () => Date.now(),
  receiptsPath = null,
  persistReceipts = undefined,
} = {}) {
  if (!registry || typeof registry.isLeaseActive !== 'function') {
    throw Object.assign(new Error('registry with isLeaseActive() is required'), { code: 'INVALID_BROKER_CONFIG' });
  }
  if (typeof clock !== 'function') {
    throw Object.assign(new Error('clock must be a function'), { code: 'INVALID_BROKER_CONFIG' });
  }

  const sanitizeStr = makeSanitizerFn(sanitizer);
  const receipts = [];
  const resolvedReceiptsPath = resolveReceiptsPersistencePath({
    registry,
    receiptsPath,
    persistReceipts,
  });
  let persistedLineCount = 0;
  let persistedByteSize = 0;
  let receiptsFileNeedsRepair = false;

  if (resolvedReceiptsPath) {
    const initial = loadPersistedReceiptsSync(resolvedReceiptsPath, sanitizeStr);
    if (initial.loaded.length) receipts.push(...initial.loaded);
    persistedLineCount = initial.lineCount;
    persistedByteSize = initial.byteSize;
    if (initial.needsRepair) {
      try {
        const repaired = compactReceiptsAtomicallySync(resolvedReceiptsPath, receipts);
        if (receipts.length > repaired.lineCount) {
          receipts.splice(0, receipts.length - repaired.lineCount);
        }
        persistedLineCount = repaired.lineCount;
        persistedByteSize = repaired.byteSize;
        receiptsFileNeedsRepair = false;
      } catch {
        receiptsFileNeedsRepair = true;
      }
    }
  }

  function persistReceiptRecord(receipt) {
    if (!resolvedReceiptsPath) {
      receipts.push(receipt);
      if (receipts.length > MAX_AUDIT_RECEIPTS) {
        receipts.splice(0, receipts.length - MAX_AUDIT_RECEIPTS);
      }
      return;
    }
    const lineBuf = Buffer.from(`${JSON.stringify(receipt)}\n`, 'utf8');
    if (
      receiptsFileNeedsRepair
      || persistedLineCount + 1 >= RECEIPT_COMPACT_LINES
      || persistedByteSize + lineBuf.length >= RECEIPT_COMPACT_BYTES
    ) {
      const candidate = receipts.length >= MAX_AUDIT_RECEIPTS
        ? [...receipts.slice(-(MAX_AUDIT_RECEIPTS - 1)), receipt]
        : [...receipts, receipt];
      const compacted = compactReceiptsAtomicallySync(resolvedReceiptsPath, candidate);
      const retained = compacted.lineCount > 0
        ? (candidate.length > compacted.lineCount ? candidate.slice(-compacted.lineCount) : candidate)
        : [];
      receipts.splice(0, receipts.length, ...retained);
      persistedLineCount = compacted.lineCount;
      persistedByteSize = compacted.byteSize;
      receiptsFileNeedsRepair = false;
      return;
    }

    const canonicalDir = ensurePrivateReceiptsDirSync(path.dirname(resolvedReceiptsPath), { create: true });
    const canonicalPath = path.join(canonicalDir, path.basename(resolvedReceiptsPath));
    assertPrivateReceiptsFileSync(canonicalPath);
    let fd = null;
    try {
      fd = fs.openSync(
        canonicalPath,
        fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
        0o600,
      );
      const st = fs.fstatSync(fd);
      if (!st.isFile()) {
        throw Object.assign(new Error('Audit receipts target is not a regular file'), { code: 'INVALID_STORE_SCOPE' });
      }
      if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
        fs.fchmodSync(fd, 0o600);
      }
      writeAllSync(fd, lineBuf);
      persistedLineCount += 1;
      persistedByteSize += lineBuf.length;
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
    receipts.push(receipt);
    if (receipts.length > MAX_AUDIT_RECEIPTS) {
      receipts.splice(0, receipts.length - MAX_AUDIT_RECEIPTS);
    }
  }

  function recordReceipt({
    vpcId,
    resourceHost,
    tool,
    ok,
    code,
    bytesFed = 0,
    redacted = false,
    targetLabel = '',
    boardId = '',
  }) {
    const safeVpcId = typeof vpcId === 'string' && VPC_ID_PATTERN.test(vpcId) ? vpcId : '<invalid>';
    const cleanTool = typeof tool === 'string'
      ? tool.replace(CONTROL_CHAR_KEY_RE, '').trim().slice(0, 64)
      : '';
    const safeTool = cleanTool || '<invalid>';
    const rawCode = typeof code === 'string'
      ? code
      : (code !== undefined && code !== null ? String(code) : '');
    const cleanCode = rawCode.replace(CONTROL_CHAR_KEY_RE, '').trim().slice(0, 64);
    const safeCode = cleanCode || (ok ? 'OK' : 'UNKNOWN_ERROR');
    const cleanResourceHost = typeof resourceHost === 'string'
      ? resourceHost.replace(CONTROL_CHAR_KEY_RE, '').trim().slice(0, 96)
      : '';
    const safeResourceHost = cleanResourceHost || OWNER_HOST_ID;
    const safeTargetLabel = sanitizeReceiptTargetLabel(targetLabel, sanitizeStr);
    const safeBoardId = sanitizeReceiptBoardId(boardId);
    const rawTs = clock();
    const flooredTs = typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs >= 0
      ? Math.floor(rawTs)
      : Number.NaN;
    const safeTs = Number.isSafeInteger(rawTs) && rawTs >= 0
      ? (rawTs === 0 ? 0 : rawTs)
      : (Number.isSafeInteger(flooredTs) && flooredTs >= 0
        ? (flooredTs === 0 ? 0 : flooredTs)
        : Math.max(0, Math.floor(Date.now())));
    const receipt = Object.freeze({
      receiptId: `rcpt-${randomUUID()}`,
      vpcId: safeVpcId,
      resourceHost: safeResourceHost,
      tool: safeTool,
      ok: Boolean(ok),
      code: safeCode,
      bytesFed: Number.isSafeInteger(bytesFed) && bytesFed >= 0 ? bytesFed : 0,
      redacted: Boolean(redacted),
      ts: safeTs,
      ...(safeTargetLabel ? { targetLabel: safeTargetLabel } : {}),
      ...(safeBoardId ? { boardId: safeBoardId } : {}),
    });
    persistReceiptRecord(receipt);
    return receipt;
  }

  function isRequestedPathWithinSessionRoots(session, requestedPath) {
    if (!session || typeof requestedPath !== 'string' || !requestedPath.trim() || requestedPath.includes('\0')) {
      return false;
    }
    if (hasRawTraversalSegment(requestedPath) || hasProtectedPathSegment(requestedPath)) {
      return false;
    }
    const rawRoots = Array.isArray(session.lease?.allowPaths) ? session.lease.allowPaths : [];
    if (!rawRoots.length) return false;
    if (!path.isAbsolute(requestedPath)) {
      return rawRoots.length === 1;
    }
    const candidate = path.resolve(requestedPath);
    const roots = [];
    for (const root of rawRoots) {
      if (typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0')) continue;
      const resolvedRoot = path.resolve(root);
      if (resolvedRoot !== path.parse(resolvedRoot).root && !roots.includes(resolvedRoot)) {
        roots.push(resolvedRoot);
      }
      try {
        const realRoot = fs.realpathSync.native(root);
        if (realRoot !== path.parse(realRoot).root && !roots.includes(realRoot)) {
          roots.push(realRoot);
        }
      } catch {}
    }
    return Boolean(findLexicalRootMatch(candidate, roots));
  }

  function deriveDeniedReceiptTarget({ tool, params, session = null, code = '', result = null }) {
    const safeParams = isPlainObject(params) ? params : {};
    const rawBoardId = typeof safeParams.boardId === 'string' ? safeParams.boardId.trim() : '';
    const boardId = sanitizeReceiptBoardId(rawBoardId);

    if (typeof result?.targetLabel === 'string' && result.targetLabel.trim()) {
      return { targetLabel: result.targetLabel.trim(), boardId };
    }
    if (
      result?.ok
      && (tool === 'file_read' || tool === 'file_list')
      && typeof result.data?.relativePath === 'string'
      && result.data.relativePath !== '.'
    ) {
      return { targetLabel: result.data.relativePath, boardId };
    }

    if (code === 'PATH_TRAVERSAL_BLOCKED') {
      return { targetLabel: '[path-traversal]', boardId };
    }
    if (code === 'SENSITIVE_PATH_BLOCKED') {
      return { targetLabel: '[sensitive-path]', boardId };
    }
    if (code === 'SYMLINK_ESCAPE_BLOCKED') {
      return { targetLabel: '[symlink-escape]', boardId };
    }
    if (code === 'PATH_NOT_PERMITTED') {
      return { targetLabel: '[outside-lease]', boardId };
    }
    if (requestsForbiddenScope(tool, safeParams)) {
      return { targetLabel: '[forbidden-scope]', boardId };
    }
    if (typeof safeParams.path === 'string' && safeParams.path.trim()) {
      if (hasRawTraversalSegment(safeParams.path)) {
        return { targetLabel: '[path-traversal]', boardId };
      }
      if (hasProtectedPathSegment(safeParams.path)) {
        return { targetLabel: '[sensitive-path]', boardId };
      }
      if (isRequestedPathWithinSessionRoots(session, safeParams.path)) {
        return { targetLabel: safeParams.path, boardId };
      }
      return { targetLabel: '[outside-lease]', boardId };
    }
    if (rawBoardId && !boardId) {
      return { targetLabel: '[forbidden-scope]', boardId: '' };
    }
    if (tool === 'ontology_read') {
      const conceptId = typeof safeParams.conceptId === 'string' ? safeParams.conceptId.trim() : '';
      return { targetLabel: conceptId || 'ontology', boardId };
    }
    return { targetLabel: '', boardId };
  }

  function failFeed({
    vpcId,
    resourceHost,
    tool,
    code,
    error,
    midFlight = false,
    targetLabel = '',
    boardId = '',
  }) {
    const receipt = recordReceipt({
      vpcId,
      resourceHost,
      tool,
      ok: false,
      code,
      bytesFed: 0,
      redacted: false,
      targetLabel,
      boardId,
    });
    return {
      ok: false,
      code,
      error,
      ...(midFlight ? { midFlight: true } : {}),
      data: null,
      bytesFed: 0,
      redacted: false,
      receipt,
    };
  }

  async function resolveAllowedRootsAndTarget(session, requestedPath) {
    if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
      return { ok: false, code: 'INVALID_PATH', error: 'params.path must be a non-empty string' };
    }
    if (requestedPath.includes('\0')) {
      return { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', error: 'Path contains NUL byte' };
    }
    if (hasRawTraversalSegment(requestedPath)) {
      return { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', error: 'Path traversal (..) is blocked' };
    }
    if (hasProtectedPathSegment(requestedPath)) {
      return { ok: false, code: 'SENSITIVE_PATH_BLOCKED', error: 'Access to sensitive file or dotfile is blocked' };
    }

    let rawRoots = Array.isArray(session.lease?.allowPaths) ? session.lease.allowPaths : [];
    let resolvedTargetOverride = null;
    if (typeof allowedRootResolver === 'function') {
      const custom = await allowedRootResolver({
        vpcId: session.vpcId,
        session,
        lease: session.lease,
        path: requestedPath,
      });
      if (Array.isArray(custom)) {
        rawRoots = custom;
      } else if (isPlainObject(custom) && Array.isArray(custom.allowedRoots)) {
        rawRoots = custom.allowedRoots;
        if (typeof custom.targetPath === 'string') resolvedTargetOverride = custom.targetPath;
      } else {
        rawRoots = [];
      }
    }

    const canonicalRoots = [];
    for (const root of rawRoots) {
      if (typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0')) continue;
      try {
        const realRoot = fs.realpathSync.native(root);
        // Never permit filesystem root '/' as a blanket allowPath.
        if (realRoot === path.parse(realRoot).root) continue;
        if (!canonicalRoots.includes(realRoot)) canonicalRoots.push(realRoot);
      } catch {
        // Non-existent root cannot authorize access.
      }
    }
    if (!canonicalRoots.length) {
      return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'No valid allowed roots in lease' };
    }

    const targetInput = resolvedTargetOverride ?? requestedPath;
    if (typeof targetInput !== 'string' || !targetInput.trim()) {
      return { ok: false, code: 'INVALID_PATH', error: 'params.path must be a non-empty string' };
    }
    if (targetInput.includes('\0') || hasRawTraversalSegment(targetInput)) {
      return { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', error: 'Path traversal (..) is blocked' };
    }
    if (hasProtectedPathSegment(targetInput)) {
      return { ok: false, code: 'SENSITIVE_PATH_BLOCKED', error: 'Access to sensitive file or dotfile is blocked' };
    }
    let candidatePath;
    if (path.isAbsolute(targetInput)) {
      candidatePath = path.resolve(targetInput);
    } else if (canonicalRoots.length === 1) {
      candidatePath = path.resolve(canonicalRoots[0], targetInput);
    } else {
      return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'Absolute path required when multiple roots are leased' };
    }

    // Check whether the lexical candidate appeared inside an allowed root before realpath resolution.
    // On case-insensitive platforms (darwin/win32), compare NFC-normalized lowercase segments so
    // `/private/tmp/.../leasedir/esc/sym` matches its leased root and walks ancestors cleanly.
    const lexicalMatch = findLexicalRootMatch(candidatePath, canonicalRoots);
    const candidateLexicallyInRoot = Boolean(lexicalMatch);

    // Walk every ancestor inside the lexical root BEFORE checking leaf existence so
    // an escaping directory symlink cannot be used as an existence oracle outside the lease!
    if (lexicalMatch) {
      let cursor = lexicalMatch.root;
      for (const part of lexicalMatch.relParts) {
        cursor = path.join(cursor, part);
        let segStat;
        try {
          segStat = fs.lstatSync(cursor);
        } catch (err) {
          if (err?.code === 'ENOENT') break;
          return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'Requested path cannot be inspected' };
        }
        if (segStat.isSymbolicLink()) {
          let segReal;
          try {
            segReal = fs.realpathSync.native(cursor);
          } catch {
            return { ok: false, code: 'SYMLINK_ESCAPE_BLOCKED', error: 'Symlink escapes leased allowed paths' };
          }
          if (!canonicalRoots.some((root) => isPathWithinRoot(segReal, root))) {
            return { ok: false, code: 'SYMLINK_ESCAPE_BLOCKED', error: 'Symlink escapes leased allowed paths' };
          }
          if (hasProtectedPathSegment(segReal)) {
            return { ok: false, code: 'SENSITIVE_PATH_BLOCKED', error: 'Symlink targets sensitive file or dotfile' };
          }
        }
      }
    }

    try {
      fs.lstatSync(candidatePath);
    } catch (err) {
      if (!candidateLexicallyInRoot) {
        return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'Path is outside leased allowed paths' };
      }
      if (err?.code === 'ENOENT') {
        const leafBase = path.basename(candidatePath);
        const safeMissingLabel = leafBase && !isProtectedSegment(leafBase) ? leafBase : '';
        return {
          ok: false,
          code: 'PATH_NOT_FOUND',
          error: 'Requested path does not exist',
          ...(safeMissingLabel ? { targetLabel: safeMissingLabel } : {}),
        };
      }
      return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'Requested path cannot be inspected' };
    }

    let realTarget;
    try {
      realTarget = fs.realpathSync.native(candidatePath);
    } catch {
      if (!candidateLexicallyInRoot) {
        return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'Path is outside leased allowed paths' };
      }
      return { ok: false, code: 'SYMLINK_ESCAPE_BLOCKED', error: 'Symlink escapes leased allowed paths' };
    }

    const matchingRoot = canonicalRoots.find((root) => isPathWithinRoot(realTarget, root));
    if (!matchingRoot) {
      if (candidateLexicallyInRoot) {
        return { ok: false, code: 'SYMLINK_ESCAPE_BLOCKED', error: 'Symlink escapes leased allowed paths' };
      }
      return { ok: false, code: 'PATH_NOT_PERMITTED', error: 'Path is outside leased allowed paths' };
    }

    // Re-check sensitive segment rules against the resolved realTarget (blocks symlink -> .env).
    if (hasProtectedPathSegment(realTarget)) {
      return { ok: false, code: 'SENSITIVE_PATH_BLOCKED', error: 'Resolved path targets sensitive file or dotfile' };
    }

    const relativePath = path.relative(matchingRoot, realTarget) || '.';
    return {
      ok: true,
      realTarget,
      matchingRoot,
      canonicalRoots,
      relativePath,
    };
  }

  async function runFileRead(session, params, effectiveMaxBytes) {
    const resolved = await resolveAllowedRootsAndTarget(session, params.path);
    if (!resolved.ok) return resolved;

    let fd = null;
    try {
      fd = fs.openSync(
        resolved.realTarget,
        fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0),
      );
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        return {
          ok: false,
          code: 'NOT_A_REGULAR_FILE',
          error: 'file_read requires a regular file',
          ...(resolved.relativePath !== '.' ? { targetLabel: resolved.relativePath } : {}),
        };
      }
      if (isProtectedFileName(path.basename(resolved.realTarget)) || isHardLinkToProtected(resolved.realTarget)) {
        return { ok: false, code: 'SENSITIVE_PATH_BLOCKED', error: 'Access to sensitive file or dotfile is blocked' };
      }
      const toRead = Math.min(stat.size, effectiveMaxBytes);
      const buffer = Buffer.allocUnsafe(toRead);
      let offset = 0;
      while (offset < toRead) {
        const n = fs.readSync(fd, buffer, offset, toRead - offset, offset);
        if (n <= 0) break;
        offset += n;
      }
      const rawSlice = buffer.subarray(0, offset);
      let truncated = stat.size > effectiveMaxBytes;
      const safeSlice = truncated ? trimIncompleteUtf8Tail(rawSlice) : rawSlice;
      const rawText = safeSlice.toString('utf8');
      const sanitizedRes = sanitizeStr(rawText);
      let content = sanitizedRes.text;
      const safeRelativePathRes = sanitizeStr(resolved.relativePath);
      const redacted = sanitizedRes.redacted || safeRelativePathRes.redacted;
      if (Buffer.byteLength(content, 'utf8') > effectiveMaxBytes) {
        const contentBuf = Buffer.from(content, 'utf8');
        content = trimIncompleteUtf8Tail(contentBuf.subarray(0, effectiveMaxBytes)).toString('utf8');
        truncated = true;
      }
      const safeRelativePath = safeRelativePathRes.text;
      return {
        ok: true,
        redacted,
        data: {
          relativePath: safeRelativePath,
          content,
          bytesRead: Buffer.byteLength(content, 'utf8'),
          totalBytes: stat.size,
          maxBytes: effectiveMaxBytes,
          truncated,
        },
      };
    } catch (err) {
      if (err?.code === 'ELOOP') {
        return { ok: false, code: 'SYMLINK_ESCAPE_BLOCKED', error: 'Symlink refused on file open' };
      }
      return {
        ok: false,
        code: 'FILE_READ_FAILED',
        error: 'File could not be read',
        ...(resolved.relativePath !== '.' ? { targetLabel: resolved.relativePath } : {}),
      };
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }

  async function runFileList(session, params, effectiveMaxBytes) {
    const resolved = await resolveAllowedRootsAndTarget(session, params.path);
    if (!resolved.ok) return resolved;

    let dirStat;
    try {
      dirStat = fs.statSync(resolved.realTarget);
    } catch {
      return {
        ok: false,
        code: 'PATH_NOT_FOUND',
        error: 'Directory could not be accessed',
        ...(resolved.relativePath !== '.' ? { targetLabel: resolved.relativePath } : {}),
      };
    }
    if (!dirStat.isDirectory()) {
      return {
        ok: false,
        code: 'NOT_A_DIRECTORY',
        error: 'file_list requires a directory',
        ...(resolved.relativePath !== '.' ? { targetLabel: resolved.relativePath } : {}),
      };
    }

    const rawLimit = params.maxEntries;
    const maxEntries = Number.isSafeInteger(rawLimit) && rawLimit >= 1
      ? Math.min(rawLimit, MAX_LIST_ENTRIES)
      : DEFAULT_LIST_ENTRIES;

    const dirents = fs.readdirSync(resolved.realTarget, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    const safeRel = sanitizeStr(resolved.relativePath);
    const entries = [];
    let truncated = false;
    let redacted = safeRel.redacted;
    let usedBytes = Buffer.byteLength(JSON.stringify({
      relativePath: safeRel.text,
      entries: [],
      truncated: false,
      maxBytes: effectiveMaxBytes,
    }), 'utf8');
    for (const dirent of dirents) {
      if (isProtectedSegment(dirent.name)) {
        // Silently omit sensitive files so their existence is not leaked.
        continue;
      }
      const entryFullPath = path.join(resolved.realTarget, dirent.name);
      let entryReal;
      try {
        entryReal = fs.realpathSync.native(entryFullPath);
      } catch {
        continue;
      }
      if (!resolved.canonicalRoots.some((root) => isPathWithinRoot(entryReal, root))) {
        continue;
      }
      if (hasProtectedPathSegment(entryReal)) {
        continue;
      }
      let entryStat;
      try {
        entryStat = fs.statSync(entryReal);
      } catch {
        continue;
      }
      if (!entryStat.isFile() && !entryStat.isDirectory()) continue;
      if (entryStat.isFile() && (isProtectedFileName(dirent.name) || isProtectedFileName(path.basename(entryReal)))) continue;
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      const safeName = sanitizeStr(dirent.name);
      const item = {
        name: safeName.text,
        kind: entryStat.isDirectory() ? 'directory' : 'file',
        size: entryStat.isFile() ? entryStat.size : null,
      };
      const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + (entries.length > 0 ? 1 : 0);
      if (usedBytes + itemBytes > effectiveMaxBytes) {
        truncated = true;
        break;
      }
      if (safeName.redacted) redacted = true;
      usedBytes += itemBytes;
      entries.push(item);
    }

    const data = {
      relativePath: safeRel.text,
      entries,
      truncated,
      maxBytes: effectiveMaxBytes,
    };
    return { ok: true, redacted, data };
  }

  async function runDeskOrBoardRead(session, tool, params) {
    const allowBoardIds = Array.isArray(session.lease?.allowBoardIds) ? session.lease.allowBoardIds : [];
    const allowBoardIdSet = new Set(allowBoardIds);
    if (!allowBoardIdSet.size) {
      return { ok: false, code: 'BOARD_NOT_PERMITTED', error: 'Lease permits no board IDs' };
    }
    if (params.boardId !== undefined && params.boardId !== null && typeof params.boardId !== 'string') {
      return { ok: false, code: 'BOARD_NOT_PERMITTED', error: 'params.boardId must be a string' };
    }
    const requestedBoardId = typeof params.boardId === 'string' ? params.boardId.trim() : null;
    if (tool === 'board_read' && !requestedBoardId) {
      return { ok: false, code: 'BOARD_ID_REQUIRED', error: 'board_read requires params.boardId' };
    }
    if (requestedBoardId) {
      if (FORBIDDEN_SCOPE_SET.has(requestedBoardId.toLowerCase()) || !allowBoardIdSet.has(requestedBoardId)) {
        return { ok: false, code: 'BOARD_NOT_PERMITTED', error: `Board is outside leased allowBoardIds: ${requestedBoardId}` };
      }
    }
    if (typeof deskInspector !== 'function') {
      return { ok: false, code: 'BROKER_DEPENDENCY_UNAVAILABLE', error: 'deskInspector is not configured' };
    }
    const raw = await deskInspector({
      vpcId: session.vpcId,
      tool,
      boardId: requestedBoardId,
      allowBoardIds: [...allowBoardIdSet],
      params,
    });
    const effectiveAllowBoardIds = requestedBoardId ? new Set([requestedBoardId]) : allowBoardIdSet;
    const {
      blocked,
      code: blockCode,
      error: blockError,
      filtered,
      strippedOpaqueOrPrivateCount,
    } = filterDeskPayload(raw, effectiveAllowBoardIds);
    if (blocked) {
      return {
        ok: false,
        code: blockCode || 'FORBIDDEN_BOARD_SCOPE',
        error: blockError || 'Desk or board payload is outside leased board scope',
      };
    }
    const sanitized = sanitizePayloadValue(filtered, sanitizeStr);
    return {
      ok: true,
      redacted: sanitized.redacted || strippedOpaqueOrPrivateCount > 0,
      data: sanitized.value,
    };
  }

  async function runOntologyRead(session, params) {
    if (typeof ontologyReader !== 'function') {
      return { ok: false, code: 'BROKER_DEPENDENCY_UNAVAILABLE', error: 'ontologyReader is not configured' };
    }
    const raw = await ontologyReader({
      vpcId: session.vpcId,
      session,
      lease: session.lease,
      params,
    });
    const { filtered, strippedCount } = filterOntologyPayload(raw);
    const sanitized = sanitizePayloadValue(filtered, sanitizeStr);
    return {
      ok: true,
      redacted: sanitized.redacted || strippedCount > 0,
      data: sanitized.value,
    };
  }

  return {
    async executeFeed({ vpcId, leaseRevision, tool, params = {} } = {}) {
      const safeParams = isPlainObject(params) ? params : {};

      // 1. Validate vpcId & active lease BEFORE execution.
      if (typeof vpcId !== 'string' || !VPC_ID_PATTERN.test(vpcId)) {
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          code: 'INVALID_VPC_ID',
        });
        return failFeed({
          vpcId,
          resourceHost: OWNER_HOST_ID,
          tool,
          code: 'INVALID_VPC_ID',
          error: 'Invalid Virtual PC identifier',
          ...deniedTarget,
        });
      }

      const preRevision = Number.isSafeInteger(leaseRevision) ? leaseRevision : -1;
      const preLease = registry.isLeaseActive(vpcId, {
        now: clock(),
        expectedRevision: preRevision,
      });
      if (!preLease.active) {
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          session: preLease.session,
          code: preLease.code,
        });
        return failFeed({
          vpcId,
          resourceHost: preLease.session?.resourceHost || OWNER_HOST_ID,
          tool,
          code: preLease.code,
          error: preLease.reason || 'Lease is not active',
          ...deniedTarget,
        });
      }

      const session = preLease.session;
      const resourceHost = session.resourceHost || OWNER_HOST_ID;

      // 2. Check tool is permitted by broker allowlist, lease allowTools, and NEVER in BROKER_FORBIDDEN_SCOPES.
      if (
        typeof tool !== 'string'
        || !tool.trim()
        || requestsForbiddenScope(tool, safeParams)
        || !ALLOWED_TOOL_SET.has(tool)
        || !Array.isArray(session.lease?.allowTools)
        || !session.lease.allowTools.includes(tool)
      ) {
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          session,
          code: 'TOOL_NOT_PERMITTED',
        });
        return failFeed({
          vpcId,
          resourceHost,
          tool,
          code: 'TOOL_NOT_PERMITTED',
          error: `Tool or scope is not permitted by lease: ${String(tool)}`,
          ...deniedTarget,
        });
      }

      const requestedMaxBytes = Number.isSafeInteger(safeParams.maxBytes) && safeParams.maxBytes > 0
        ? safeParams.maxBytes
        : BROKER_MAX_READ_BYTES;
      const leaseMaxBytes = Number.isSafeInteger(session.lease?.maxBytes) && session.lease.maxBytes > 0
        ? session.lease.maxBytes
        : BROKER_MAX_READ_BYTES;
      const effectiveMaxBytes = Math.min(BROKER_MAX_READ_BYTES, leaseMaxBytes, requestedMaxBytes);

      // 3-5. Execute tool locally on pc:owner and sanitize payload.
      let result;
      try {
        if (tool === 'file_read') {
          result = await runFileRead(session, safeParams, effectiveMaxBytes);
        } else if (tool === 'file_list') {
          result = await runFileList(session, safeParams, effectiveMaxBytes);
        } else if (tool === 'desk_inspect' || tool === 'board_read') {
          result = await runDeskOrBoardRead(session, tool, safeParams);
        } else if (tool === 'ontology_read') {
          result = await runOntologyRead(session, safeParams);
        } else {
          result = { ok: false, code: 'TOOL_NOT_PERMITTED', error: `Unsupported tool: ${tool}` };
        }
      } catch (err) {
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          session,
          code: err?.code || 'BROKER_EXECUTION_FAILED',
        });
        return failFeed({
          vpcId,
          resourceHost,
          tool,
          code: err?.code || 'BROKER_EXECUTION_FAILED',
          error: 'Resource execution failed',
          ...deniedTarget,
        });
      }

      // 6. RE-VALIDATE lease AFTER execution and BEFORE returning feed!
      // Drops response cleanly with ZERO payload if revoked/expired/mutated mid-flight.
      const postLease = registry.isLeaseActive(vpcId, {
        now: clock(),
        expectedRevision: preRevision,
      });
      if (!postLease.active) {
        const midFlightCode = (postLease.code === 'LEASE_REVOKED' || postLease.code === 'VPC_NOT_FOUND' || postLease.code === 'VPC_ARCHIVED')
          ? 'LEASE_REVOKED_MID_FLIGHT'
          : postLease.code;
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          session,
          code: midFlightCode,
          result,
        });
        return failFeed({
          vpcId,
          resourceHost,
          tool,
          code: midFlightCode,
          error: 'Lease invalidated mid-flight; payload dropped',
          midFlight: true,
          ...deniedTarget,
        });
      }

      if (!result.ok) {
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          session,
          code: result.code,
          result,
        });
        return failFeed({
          vpcId,
          resourceHost,
          tool,
          code: result.code,
          error: result.error,
          ...deniedTarget,
        });
      }

      const serialized = JSON.stringify(result.data);
      const bytesFed = Buffer.byteLength(serialized, 'utf8');
      // Enforce overall payload size ceiling on non-file_read structured feeds too.
      if (tool !== 'file_read' && bytesFed > effectiveMaxBytes) {
        const deniedTarget = deriveDeniedReceiptTarget({
          tool,
          params: safeParams,
          session,
          code: 'PAYLOAD_TOO_LARGE',
          result,
        });
        return failFeed({
          vpcId,
          resourceHost,
          tool,
          code: 'PAYLOAD_TOO_LARGE',
          error: `Feed exceeds maxBytes cap (${effectiveMaxBytes})`,
          ...deniedTarget,
        });
      }

      // 7. Record content-free audit receipt and return sanitized feed.
      const safeTargetLabel = (tool === 'file_read' || tool === 'file_list')
        && typeof result.data?.relativePath === 'string'
        && result.data.relativePath !== '.'
        ? result.data.relativePath
        : '';
      const safeBoardId = (tool === 'board_read' || tool === 'desk_inspect')
        && typeof safeParams.boardId === 'string'
        ? safeParams.boardId
        : '';
      const receipt = recordReceipt({
        vpcId,
        resourceHost,
        tool,
        ok: true,
        code: 'OK',
        bytesFed,
        redacted: Boolean(result.redacted),
        targetLabel: safeTargetLabel,
        boardId: safeBoardId,
      });

      return {
        ok: true,
        code: 'OK',
        vpcId,
        resourceHost,
        tool,
        data: result.data,
        bytesFed,
        redacted: Boolean(result.redacted),
        receipt,
      };
    },

    receiptsPath: resolvedReceiptsPath,

    recordExternalAuditReceipt({
      vpcId,
      resourceHost = OWNER_HOST_ID,
      tool,
      ok,
      code,
      bytesFed = 0,
      redacted = false,
      targetLabel = null,
      boardId = null,
    } = {}) {
      return recordReceipt({
        vpcId,
        resourceHost,
        tool,
        ok,
        code,
        bytesFed,
        redacted,
        targetLabel: targetLabel ?? '',
        boardId: boardId ?? '',
      });
    },

    getAuditReceipts({ vpcId = null, limit = 200 } = {}) {
      const cap = Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, MAX_AUDIT_RECEIPTS) : 200;
      const filtered = vpcId
        ? receipts.filter((entry) => entry.vpcId === vpcId)
        : receipts;
      return filtered.slice(-cap).map((entry) => ({ ...entry }));
    },
  };
}

export function createLocalLoopbackBrokerTransport(broker) {
  if (!broker || typeof broker.executeFeed !== 'function') {
    throw Object.assign(new Error('broker with executeFeed() is required'), { code: 'INVALID_BROKER_TRANSPORT' });
  }
  return Object.freeze({
    transportKind: 'local-loopback',
    async invokeFeed(req) {
      return broker.executeFeed(req);
    },
    getAuditReceipts(opts) {
      return typeof broker.getAuditReceipts === 'function'
        ? broker.getAuditReceipts(opts)
        : [];
    },
    recordExternalAuditReceipt(entry) {
      return typeof broker.recordExternalAuditReceipt === 'function'
        ? broker.recordExternalAuditReceipt(entry)
        : null;
    },
  });
}
