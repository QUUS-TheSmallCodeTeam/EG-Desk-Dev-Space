/**
 * Pure, zero-DOM text, URL, path, and PII/secret sanitizer shared across
 * EG-Desk Surface (Drag-to-Chat), Brief Schema (canvas context allowlist),
 * and Side-Dock file label resolution.
 *
 * Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible.
 */

function safeStr(raw) {
  if (typeof raw === 'string') return raw;
  if (raw === null || raw === undefined) return '';
  try { return String(raw); } catch { return ''; }
}

const SMUGGLED_BEARER_GAP_RE =
  /\b(Bearer|Basic)[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\uD800-\uDFFF]+/giu;
const SMUGGLED_CONTROL_CHARS_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\uD800-\uDFFF]/gu;

function stripSmuggledControlChars(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(SMUGGLED_BEARER_GAP_RE, '$1 ')
    .replace(SMUGGLED_CONTROL_CHARS_RE, '');
}

export const SENSITIVE_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;

export const SENSITIVE_SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/gi;

export const SENSITIVE_JWT_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;

export const SENSITIVE_BEARER_TOKEN_RE =
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

export const SENSITIVE_URL_CREDENTIALS_RE =
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@/gi;

const COMPOUND_DELIM_PREFIX_PAT = '(?:[a-z0-9][a-z0-9._-]{0,48}[._-])?';
const COMPOUND_ANY_PREFIX_PAT = '(?:[a-z0-9][a-z0-9._-]{0,48})?';
const EXPLICIT_SECRET_KEY_PAT =
  `(?:${COMPOUND_ANY_PREFIX_PAT}(?:api[_-]?key|apikey|secret[_-]?access[_-]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|session[_-]?token|bot[_-]?token|secret[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|master[_-]?key|client[_-]?secret|webhook[_-]?secret|jwt[_-]?secret|session[_-]?secret|password|passwd|passphrase)|${COMPOUND_DELIM_PREFIX_PAT}(?:id[_-]?token|pwd))`;
const BARE_SECRET_KEY_PAT = `(?:${COMPOUND_DELIM_PREFIX_PAT}(?:secret|token|key))`;
const ALL_KV_SECRET_KEY_PAT = `(?:${EXPLICIT_SECRET_KEY_PAT}|${BARE_SECRET_KEY_PAT})`;
const ALREADY_REDACTED_GUARD_PAT = '(?!\\[(?:REDACTED|redacted)\\](?=[\\s,;}\\]&#]|$))';

function buildKvKeyGroup(keyPat) {
  return `((?:"${keyPat}"|'${keyPat}'|(?<![a-z0-9_])${keyPat}(?![a-z0-9_])))`;
}

export const SENSITIVE_URL_QUERY_SECRET_RE = new RegExp(
  `([?&](?:code|auth|${EXPLICIT_SECRET_KEY_PAT}|${BARE_SECRET_KEY_PAT})=)[^&#\\s"'<>]+`,
  'gi',
);

export const SENSITIVE_KV_SECRET_RE = new RegExp(
  `${buildKvKeyGroup(ALL_KV_SECRET_KEY_PAT)}[ \\t]*([:=])[ \\t]*${ALREADY_REDACTED_GUARD_PAT}(?:"(?:\\\\.|[^"\\\\\\r\\n])+"?|'(?:\\\\.|[^'\\\\\\r\\n])+'?|[^\\s,;}\\]]+)`,
  'gi',
);

export const SENSITIVE_EXPLICIT_KV_SECRET_RE = new RegExp(
  `${buildKvKeyGroup(EXPLICIT_SECRET_KEY_PAT)}[ \\t]*([:=])[ \\t]*${ALREADY_REDACTED_GUARD_PAT}(?:"(?:\\\\.|[^"\\\\\\r\\n])+"?|'(?:\\\\.|[^'\\\\\\r\\n])+'?|[^\\s,;}\\]]+)`,
  'gi',
);

const SENSITIVE_BARE_KV_SECRET_RE = new RegExp(
  `${buildKvKeyGroup(BARE_SECRET_KEY_PAT)}[ \\t]*([:=])[ \\t]*${ALREADY_REDACTED_GUARD_PAT}(?:"((?:\\\\.|[^"\\\\\\r\\n])+)"?|'((?:\\\\.|[^'\\\\\\r\\n])+)'?|([^\\s,;}\\]]+))`,
  'gi',
);

function isLikelyBareSecretValue(rawVal) {
  const val = String(rawVal || '').trim();
  if (val.length < 12) return false;
  if (/^\d+(?:[.,_]\d+)*$/.test(val)) return false;
  if (/^[A-Za-z]+$/.test(val) && !(/[a-z]/.test(val) && /[A-Z]/.test(val))) return false;
  return /[0-9]/.test(val) || /[_./+~=-]/.test(val) || (/[a-z]/.test(val) && /[A-Z]/.test(val));
}

export const SENSITIVE_EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,128}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g;

export const SENSITIVE_KOREAN_RRN_RE =
  /(?<![0-9A-Za-z_])(?<![0-9A-Za-z]-)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-[1-8]\d{6}(?![0-9A-Za-z_])(?!-[0-9A-Za-z])/g;

export const SENSITIVE_KOREAN_PHONE_RE =
  /(?<![0-9A-Za-z_.])(?<![0-9A-Za-z]-)(?:\+82(?:[ \t\u00A0-]?0?1[016789](?:-\d{3,4}-\d{4}|[ \t\u00A0]+\d{3,4}[ \t\u00A0]+\d{4}|-\d{7,8}|\d{3,4}-\d{4}|\d{7,8})|\.0?1[016789]\.\d{3,4}\.\d{4})|01[016789](?:-\d{3,4}-\d{4}|[ \t\u00A0]+\d{3,4}[ \t\u00A0]+\d{4}|\.\d{3,4}\.\d{4}|-\d{7,8}|\d{3,4}-\d{4}|\d{7,8}))(?!\.\d)(?![0-9A-Za-z_])(?!-[0-9A-Za-z])/g;

export const SENSITIVE_CARD_NUMBER_RE =
  /(?<![0-9A-Za-z_.])(?<![0-9A-Za-z]-)(?:[34569]\d{3}|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)(?:(?:-[ \t\u00A0]*|[ \t\u00A0]+)\d{4}(?:-[ \t\u00A0]*|[ \t\u00A0]+)\d{4}(?:-[ \t\u00A0]*|[ \t\u00A0]+)\d{4}|\d{12})(?!\.\d)(?![0-9A-Za-z_])(?!-[0-9A-Za-z])/g;

export const SENSITIVE_LOCAL_PATH_RE =
  /(?<![A-Za-z0-9._/])(?:file:\/\/(?:localhost)?(?:\/(?=[A-Za-z]:))?)?(?:\/Users\/|\/home\/|\/private\/var\/folders\/|\/private\/tmp\/|\/tmp\/|\/var\/folders\/|[A-Za-z]:[\\/]Users[\\/])[^\s"'`<>|),;]+/gi;

const ABSOLUTE_OR_UNC_PATH_RE = /^(?:file:\/\/|\/|[A-Za-z]:[\\/]|\\\\)/i;
const HOME_OR_TEMP_PATH_RE =
  /(?:^|[\s(])(?:\/Users\/|\/home\/|\/private\/|\/tmp\/|\/var\/|[A-Za-z]:\\Users\\)/i;

/**
 * Redacts credentials, tokens, emails, and optional private keys / key-value secrets / PII.
 */
export function redactSensitiveText(raw, {
  placeholder = '[REDACTED]',
  includePrivateKeys = true,
  includeKeyValues = true,
  strictBareKeyValues = false,
  includePii = true,
  preserveBearerPrefix = true,
} = {}) {
  let text = safeStr(raw);
  if (!text) return '';
  // Defeat control-char / NUL-byte smuggling before secret/PEM/credential regexes run.
  text = stripSmuggledControlChars(text);
  if (includePrivateKeys) {
    text = text.replace(SENSITIVE_PRIVATE_KEY_RE, placeholder);
  }
  text = text
    .replace(SENSITIVE_URL_CREDENTIALS_RE, `$1${placeholder}@`)
    .replace(SENSITIVE_BEARER_TOKEN_RE, preserveBearerPrefix ? `$1 ${placeholder}` : placeholder)
    .replace(SENSITIVE_JWT_RE, placeholder)
    .replace(SENSITIVE_SECRET_TOKEN_RE, placeholder);
  if (includeKeyValues) {
    text = text.replace(SENSITIVE_URL_QUERY_SECRET_RE, `$1${placeholder}`);
    if (strictBareKeyValues) {
      text = text
        .replace(SENSITIVE_EXPLICIT_KV_SECRET_RE, `$1$2${placeholder}`)
        .replace(SENSITIVE_BARE_KV_SECRET_RE, (match, keyName, sep, dq, sq, bare) => (
          isLikelyBareSecretValue(dq ?? sq ?? bare) ? `${keyName}${sep}${placeholder}` : match
        ));
    } else {
      text = text.replace(SENSITIVE_KV_SECRET_RE, `$1$2${placeholder}`);
    }
  }
  text = text.replace(SENSITIVE_EMAIL_RE, placeholder);
  if (includePii) {
    text = text
      .replace(SENSITIVE_KOREAN_RRN_RE, placeholder)
      .replace(SENSITIVE_KOREAN_PHONE_RE, placeholder)
      .replace(SENSITIVE_CARD_NUMBER_RE, placeholder);
  }
  return text;
}

/**
 * Redacts local host filesystem paths inside arbitrary text snippets.
 */
export function redactLocalPathsInSnippet(raw, replacement = '[경로 숨김]') {
  return stripSmuggledControlChars(safeStr(raw))
    .replace(SENSITIVE_LOCAL_PATH_RE, replacement);
}

/**
 * Clips a single-line string with a trailing ellipsis when exceeding maxLen.
 */
export function clipSingleLineText(raw, maxLen = 220) {
  const clean = safeStr(raw).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : 220;
  if (clean.length <= limit) return clean;
  let cut = Math.max(1, limit - 1);
  if (cut > 0 && cut < clean.length) {
    const last = clean.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      cut = cut > 1 ? cut - 1 : 0;
    }
  }
  const head = clean.slice(0, cut).trimEnd();
  return head ? `${head}…` : '…';
}

/**
 * Sanitizes card/snippet text dropped into Chat: redacts secrets/PII, strips
 * control chars, BiDi overrides, lone surrogates, and em-dashes, collapses whitespace, and bounds length.
 */
export function sanitizeChatDropText(raw, maxLen = 220) {
  const redacted = maskExtendedSecrets(
    redactSensitiveText(raw, {
      placeholder: '[REDACTED]',
      includePrivateKeys: true,
      includeKeyValues: true,
      includePii: true,
      preserveBearerPrefix: true,
    }),
    '[REDACTED]',
  ).replace(/\u2014/g, '-');
  return clipSingleLineText(redacted, maxLen);
}

const BLOCKED_CHAT_DROP_PROTOCOLS = new Set([
  'data:',
  'javascript:',
  'vbscript:',
  'chrome:',
  'resource:',
  'about:',
  'moz-extension:',
  'view-source:',
  'jar:',
  'blob:',
  'filesystem:',
]);

/**
 * Sanitizes a browser URL for Chat drop prompts: rejects dangerous/internal/wrapper schemes,
 * strips userinfo, query, and hash, and runs chat-drop text redaction.
 */
export function sanitizeChatDropUrl(rawUrl, maxLen = 180) {
  const trimmed = safeStr(rawUrl)
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/[\uD800-\uDFFF]/gu, '')
    .trim();
  if (!trimmed || trimmed === 'about:blank') return '';
  if (/^(?:(?:view-source|blob|jar|filesystem):|(?:javascript|data|vbscript|chrome|resource|about|moz-extension):)/i.test(trimmed)) return '';
  let cleaned = '';
  try {
    const parsed = new URL(trimmed);
    if (BLOCKED_CHAT_DROP_PROTOCOLS.has(parsed.protocol)) return '';
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      cleaned = `${parsed.origin}${parsed.pathname}`;
    } else if (parsed.protocol === 'file:') {
      let decodedPath = parsed.pathname;
      try { decodedPath = decodeURIComponent(decodedPath); } catch {}
      const safeBase = extractSafeFileBaseName(decodedPath, { collapseAllSlashes: true, stripTraversal: true });
      cleaned = safeBase ? `file://${safeBase}` : 'file://local-file';
    } else {
      cleaned = parsed.href;
    }
  } catch {
    cleaned = trimmed
      .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1')
      .replace(/[?#][\s\S]*$/, '');
    if (/^file:/i.test(cleaned)) {
      const safeBase = extractSafeFileBaseName(cleaned, { collapseAllSlashes: true, stripTraversal: true });
      cleaned = safeBase ? `file://${safeBase}` : 'file://local-file';
    }
  }
  return sanitizeChatDropText(cleaned, maxLen);
}

/**
 * Extracts a safe basename from a file path or file:// URI without leaking parent directories.
 */
export function extractSafeFileBaseName(raw, {
  collapseAllSlashes = false,
  stripTraversal = true,
} = {}) {
  const value = safeStr(raw)
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/[\uD800-\uDFFF]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) return '';
  if (stripTraversal && (value === '.' || value === '..')) return '';
  if (
    ABSOLUTE_OR_UNC_PATH_RE.test(value)
    || HOME_OR_TEMP_PATH_RE.test(value)
    || (collapseAllSlashes && /[\\/]/.test(value))
  ) {
    const stripped = value.replace(/^file:\/\//i, '').replace(/[?#][\s\S]*$/, '');
    const parts = stripped.split(/[\\/]/).filter((seg) => seg && (!stripTraversal || (seg !== '.' && seg !== '..')));
    return parts.length ? parts[parts.length - 1] : '';
  }
  if (stripTraversal && value.includes('..')) {
    const parts = value.split(/[\\/]/).filter((seg) => seg && seg !== '.' && seg !== '..');
    return parts.length ? parts[parts.length - 1] : '';
  }
  return value;
}

/**
 * Sanitizes a file or folder label for Chat drop prompts so host paths and secrets never leak.
 */
export function sanitizeChatDropFileLabel(raw, maxLen = 90) {
  const cleaned = sanitizeChatDropText(raw, 240);
  if (!cleaned) return '';
  const safeBase = extractSafeFileBaseName(cleaned, { collapseAllSlashes: false, stripTraversal: true });
  return sanitizeChatDropText(safeBase, maxLen);
}

// ── Unified Hardened Canvas Context Sanitizer (Gecko + Node dual-compatible) ──

const CONTEXT_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const KO_SECRET_LABELS = [
  '비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키',
];
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap((u) => [u, u.normalize('NFD')]).join('|');

export const EXTENDED_SECRET_PATTERNS = Object.freeze([
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi,
  /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi,
  /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /(?:["'](?:set-)?cookie["']|\b(?:set-)?cookie\b)[ \t]*:[ \t]*(?:"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|[^\r\n"']+)/gi,
  new RegExp(
    `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap((w) => [w, w.normalize('NFD')]))].join('|')})["']?[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:REDACTED|redacted|token|key)\\])(?:"(?:\\\\.|[^"\\\\\\r\\n])+"?|'(?:\\\\.|[^'\\\\\\r\\n])+'?|\\S+)`,
    'g',
  ),
]);

export const SENSITIVE_HOST_RE =
  /(?:^|\.)(?:accounts\.google\.com|login\.|signin\.|auth\.|sso\.|oauth\.|vault\.)/i;

export const ALLOWED_CONTEXT_KINDS = Object.freeze([
  'browser',
  'file',
  'terminal',
  'memo',
  'ontology',
  'chat',
  'brief',
  'result',
  'card',
  'widget',
]);

export const MAX_CONTEXT_CARDS = 60;

function toWellFormedString(text) {
  if (typeof text !== 'string' || !text) return '';
  return typeof text.toWellFormed === 'function'
    ? text.toWellFormed()
    : text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

function clipWellFormedText(text, max) {
  if (typeof text !== 'string' || !text) return '';
  const wellFormed = toWellFormedString(text);
  if (!Number.isSafeInteger(max) || max <= 0 || wellFormed.length <= max) return wellFormed;
  const last = wellFormed.charCodeAt(max - 1);
  const next = wellFormed.charCodeAt(max);
  const end = (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) ? max - 1 : max;
  return toWellFormedString(wellFormed.slice(0, end));
}

function cleanContextSingleLine(value, max) {
  if (typeof value !== 'string') return '';
  return clipWellFormedText(
    value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(),
    max,
  );
}

function isPlainContextObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cleanContextToken(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return CONTEXT_TOKEN_RE.test(trimmed) ? trimmed : null;
}

function safeContextPrimitiveString(v) {
  if (typeof v === 'string') return v;
  if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') return String(v);
  return '';
}

/**
 * Masks extended secret patterns (Google API/OAuth/refresh tokens, sk/pk/rk keys,
 * Set-Cookie/Cookie headers, and NFC/NFD Korean secret labels with Gate 120 count guard).
 */
export function maskExtendedSecrets(raw, placeholder = '[REDACTED]') {
  if (typeof raw !== 'string' || !raw) return '';
  let out = toWellFormedString(stripSmuggledControlChars(raw));
  for (const re of EXTENDED_SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, placeholder);
  }
  return out;
}

function wellFormedDeep(value, scrubSecrets = false, placeholder = '[redacted]', depth = 0, seen = new WeakSet()) {
  if (typeof value === 'string') {
    return scrubSecrets ? maskExtendedSecrets(value, placeholder) : toWellFormedString(value);
  }
  if (!value || typeof value !== 'object' || depth > 32 || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = wellFormedDeep(value[i], scrubSecrets, placeholder, depth + 1, seen);
    }
    return value;
  }
  for (const key of Object.keys(value)) {
    value[key] = wellFormedDeep(value[key], scrubSecrets, placeholder, depth + 1, seen);
  }
  return value;
}

/**
 * Sanitizes a canvas board/card title for allowlisted context snapshots.
 */
export function sanitizeContextTitle(raw, maxLen = 120) {
  if (typeof raw !== 'string') return '';
  const bounded = clipWellFormedText(stripSmuggledControlChars(raw), 4096);
  const redacted = redactSensitiveText(bounded, {
    placeholder: '[redacted]',
    includePrivateKeys: true,
    includeKeyValues: true,
    strictBareKeyValues: true,
    includePii: false,
    preserveBearerPrefix: false,
  });
  return cleanContextSingleLine(maskExtendedSecrets(redacted, '[redacted]'), maxLen);
}

/**
 * Extracts a safe public hostname from a URL or host string, rejecting auth-opaque,
 * sensitive, credential-bearing, or non-http(s) scheme inputs.
 */
export function safePublicHost(rawUrlOrHost) {
  if (typeof rawUrlOrHost !== 'string') return '';
  if (/[\u0000-\u001f\u007f]/.test(rawUrlOrHost)) return '';
  const trimmed = rawUrlOrHost.trim();
  if (!trimmed) return '';
  let hostname = '';
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      hostname = parsed.hostname.toLowerCase();
    } catch {
      return '';
    }
  } else {
    const authority = trimmed.split(/[/?#]/)[0].trim();
    if (!authority || authority.includes('@')) return '';
    if (authority.includes(':')) {
      const parts = authority.split(':');
      if (parts.length !== 2 || !/^\d{1,5}$/.test(parts[1])) return '';
      const portNum = Number(parts[1]);
      if (!(portNum >= 1 && portNum <= 65535)) return '';
      hostname = parts[0].toLowerCase().trim();
    } else {
      hostname = authority.toLowerCase();
    }
  }
  if (!hostname || hostname.length > 120 || !/^[a-z0-9.-]+$/.test(hostname)) return '';
  if (SENSITIVE_HOST_RE.test(hostname)) return '';
  return hostname;
}

/**
 * Pure allowlist sanitizer for GET /v1/brief/context and offline desk inspection.
 * Keeps ONLY active board title/id and open card metadata (cardId, kind, title, public host, pinned).
 * Never returns private file bodies, URL paths/queries, cookies, emails, or secrets.
 * Hardened against lone/split surrogates, extended Korean/OAuth/Cookie secrets, and getter traps.
 */
export function sanitizeCanvasContext(raw, { maxCards = MAX_CONTEXT_CARDS } = {}) {
  try {
    if (!isPlainContextObj(raw)) {
      return { ok: true, available: false, board: null, cards: [], capturedAt: null };
    }
    const cardCap = Number.isSafeInteger(maxCards) && maxCards > 0
      ? Math.min(maxCards, MAX_CONTEXT_CARDS)
      : MAX_CONTEXT_CARDS;
    let board = null;
    if (isPlainContextObj(raw.board)) {
      const title = sanitizeContextTitle(raw.board.title ?? raw.board.name, 120);
      const id = cleanContextToken(raw.board.id);
      if (title || id) {
        board = { ...(id ? { id } : {}), title: title || id };
      }
    } else if (typeof raw.boardTitle === 'string' && raw.boardTitle.trim()) {
      const title = sanitizeContextTitle(raw.boardTitle, 120);
      if (title) board = { title };
    }

    const cards = [];
    const seen = new Set();
    for (const item of (Array.isArray(raw.cards) ? raw.cards : []).slice(0, cardCap)) {
      if (!isPlainContextObj(item)) continue;
      const cardId = cleanContextToken(item.cardId ?? item.id);
      if (!cardId || seen.has(cardId)) continue;
      seen.add(cardId);
      const rawKind = safeContextPrimitiveString(item.kind ?? item.type ?? 'card').toLowerCase().trim();
      const kind = ALLOWED_CONTEXT_KINDS.includes(rawKind) ? rawKind : 'card';
      const title = sanitizeContextTitle(item.title ?? item.label, 120) || cardId;
      const host = safePublicHost(item.host ?? item.url ?? '');
      const entry = {
        cardId,
        kind,
        title,
        ...(host ? { host } : {}),
        ...(item.pinned === true ? { pinned: true } : {}),
      };
      cards.push(entry);
    }

    const capturedAt = Number.isSafeInteger(raw.capturedAt) && raw.capturedAt > 0 ? raw.capturedAt : null;
    const available = raw.available !== false && (board !== null || cards.length > 0 || capturedAt !== null);
    return wellFormedDeep({ ok: true, available, board, cards, capturedAt }, true, '[redacted]');
  } catch {
    return { ok: false, available: false, board: null, cards: [], capturedAt: null };
  }
}
