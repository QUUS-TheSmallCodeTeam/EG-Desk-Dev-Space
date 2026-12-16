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

function stripSmuggledControlChars(text) {
  return text
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/gi, '$1 ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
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

export const SENSITIVE_URL_QUERY_SECRET_RE =
  /([?&](?:code|token|access_token|refresh_token|id_token|api_key|apikey|secret|password|passwd|auth|key)=)[^&#\s"'<>]+/gi;

export const SENSITIVE_KV_SECRET_RE =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd|secret|token|key)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;

export const SENSITIVE_EXPLICIT_KV_SECRET_RE =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;

const SENSITIVE_BARE_KV_SECRET_RE =
  /\b(secret|token|key)\s*([:=])\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s,;]+))/gi;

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
  /\b\d{6}-[1-4]\d{6}\b/g;

export const SENSITIVE_KOREAN_PHONE_RE =
  /\b01[016789]-?\d{3,4}-?\d{4}\b/g;

export const SENSITIVE_CARD_NUMBER_RE =
  /\b(?:\d{4}[-\s]?){3}\d{4}\b/g;

export const SENSITIVE_LOCAL_PATH_RE =
  /(?:file:\/\/)?(?:\/Users\/|\/home\/|\/private\/var\/folders\/|[A-Za-z]:[\\/]Users[\\/])[^\s"'`<>|),;]+/gi;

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
  const redacted = redactSensitiveText(raw, {
    placeholder: '[REDACTED]',
    includePrivateKeys: true,
    includeKeyValues: true,
    includePii: true,
    preserveBearerPrefix: true,
  })
    .replace(/\u2014/g, '-')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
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
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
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
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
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
