// Lane P6c: shared pure logic for recording-synchronized timeline logging.
// Flag and module names here are temporary names (임시 이름).
//
// Zero platform dependencies: imported by Firefox chrome/content (.sys.mjs)
// and Node bridge/tests alike so redaction, causality attribution, and JSONL
// formatting are byte-consistent everywhere.

/** 임시 이름: bridge environment flag (default off). Inactive unless EGDESK_SCREEN_RECORDING is also 'on'. */
export const RECORDING_TIMELINE_FLAG = 'EGDESK_RECORDING_TIMELINE';
/** 임시 이름: Firefox chrome pref mirroring the temporary timeline flag (default off). */
export const RECORDING_TIMELINE_PREF = 'egdesk.recordingTimeline';
/** Existing screen-recording master gate (default off). */
export const SCREEN_RECORDING_FLAG = 'EGDESK_SCREEN_RECORDING';
/** 임시 이름: Firefox chrome pref mirroring EGDESK_SCREEN_RECORDING when bridge state is absent (default off). */
export const SCREEN_RECORDING_PREF = 'egdesk.screenRecording';
/** P6a contract: window CustomEvent name. */
export const RECORDING_STATE_DOM_EVENT = 'egdesk-recording-state';
/** P6a contract: bridge broadcast event type. */
export const RECORDING_STATE_BRIDGE_TYPE = 'recording';
/** 임시 이름: bridge HTTP ingest path for chrome/browser timeline events during an active recording. */
export const RECORDING_TIMELINE_INGEST_PATH = '/v1/recording/timeline/events';
/** 임시 이름: JSWindowActor name registered only while recording timeline is active. */
export const RECORDING_TIMELINE_ACTOR_NAME = 'EGDeskRecordingTimeline';

export const TIMELINE_SOURCES = Object.freeze(['browser', 'terminal', 'agent', 'file', 'desk']);
// Lane P6S-b recording state contract (shared with P6S-a): a session event carries only
// 'started' or 'stopped'. ONLY 'started' starts; every other value (recording, failed, error,
// cancelled, idle, finished, stopped, unknown, missing) is treated as stop.
export const TIMELINE_ACTIVE_STATES = Object.freeze(['started']);
/** Documentation only: known non-start values. Any value that is not 'started' stops. */
export const TIMELINE_STOP_STATES = Object.freeze(['stopped', 'recording', 'finished', 'idle', 'failed', 'error', 'cancelled']);

export const TIMELINE_LIMITS = Object.freeze({
  consoleMaxChars: 512,
  errorMaxChars: 512,
  terminalMaxChars: 512,
  urlMaxChars: 1024,
  dataStringMaxChars: 1024,
  pendingLineMaxChars: 4096,
  stackMaxFrames: 8,
  labelMaxChars: 120,
  stepIdMaxChars: 80,
  cardIdMaxChars: 120,
  asyncWindowMs: 5000,
  recordingIdPattern: /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/,
});

export const REDACTED_VALUE = '[REDACTED]';

const VALID_SOURCES = new Set(TIMELINE_SOURCES);
const ACTIVE_STATES = new Set(TIMELINE_ACTIVE_STATES);

/**
 * Gate rule: both EGDESK_SCREEN_RECORDING and the temporary timeline flag must be enabled.
 * If EGDESK_SCREEN_RECORDING is off, returns false unconditionally.
 */
export function isRecordingTimelineEnabled(env = {}) {
  if (!env || typeof env !== 'object') return false;
  return env[SCREEN_RECORDING_FLAG] === 'on' && env[RECORDING_TIMELINE_FLAG] === 'on';
}

export function isPrefFlagOn(value) {
  if (value === true || value === 1) return true;
  if (typeof value !== 'string') return false;
  const norm = value.trim().toLowerCase();
  return norm === 'on' || norm === 'true' || norm === '1';
}

export function isRecordingActiveState(state) {
  return typeof state === 'string' && ACTIVE_STATES.has(state.trim().toLowerCase());
}

/** Contract: everything that is not 'started' (including unknown or missing values) means stop. */
export function isRecordingStopState(state) {
  return !isRecordingActiveState(state);
}

export function isSafeRecordingId(id) {
  return typeof id === 'string' && TIMELINE_LIMITS.recordingIdPattern.test(id) && !id.includes('..');
}

export function isSafeAbsoluteDir(dir) {
  if (typeof dir !== 'string' || !dir || dir.includes('\0')) return false;
  return dir.startsWith('/') || /^[A-Za-z]:[\\/]/.test(dir);
}

/** Parses a finite number only from non-empty numeric values (rejects null, undefined, '', booleans). */
export function parseFiniteNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Parses a finite rounded integer, returning null for empty/null/non-numeric inputs. */
export function parseFiniteInt(value) {
  const n = parseFiniteNumber(value);
  return n === null ? null : Math.round(n);
}

/**
 * 임시 이름 (Lane TLFIX): decides whether a console/error message should be recorded and
 * returns its wallMs, or null to drop it.
 * - Live messages (listenersReady === true) are always kept.
 * - Cached messages replayed synchronously during startListening() (listenersReady === false)
 *   are kept ONLY when their epoch timeStamp falls within [startedAtMs, nowMs + 5000] (i.e. emitted
 *   after recording started during the DOMWindowCreated -> ChildReady -> Start IPC round-trip).
 *   Pre-recording cached messages (timeStamp < startedAtMs or missing) are always dropped.
 */
export function resolveConsoleMessageWallMs({ timeStamp, startedAtMs, nowMs = Date.now(), listenersReady = true } = {}) {
  const safeNow = parseFiniteInt(nowMs) ?? Date.now();
  const msgTimeMs = parseFiniteInt(timeStamp);
  const startMs = parseFiniteInt(startedAtMs);
  const isInRecordingWindow =
    msgTimeMs !== null &&
    startMs !== null &&
    msgTimeMs >= startMs &&
    msgTimeMs <= safeNow + 5000;
  if (!listenersReady) {
    return isInRecordingWindow ? msgTimeMs : null;
  }
  return isInRecordingWindow ? msgTimeMs : safeNow;
}

/**
 * Normalizes a P6a recording session event payload from either:
 *   - window CustomEvent('egdesk-recording-state', { detail: { state, id, startedAtMs, dir } })
 *   - bridge broadcast { type: 'recording', state, id, startedAtMs, dir }
 */
export function normalizeRecordingSessionEvent(raw, fallbackNowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  // Shared P6S-a/P6S-b contract names the field `status` ('started' | 'stopped').
  // Prefer `status` whenever present; fall back to legacy `state` only when `status` is absent.
  const hasStatus = Object.hasOwn(raw, 'status') && raw.status !== undefined;
  const rawState = hasStatus
    ? (typeof raw.status === 'string' ? raw.status : '')
    : (typeof raw.state === 'string' ? raw.state : '');
  // Missing or unknown values normalize to a stop value (contract: only 'started' starts).
  const state = rawState.trim().toLowerCase() || 'unknown';
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const dir = typeof raw.dir === 'string' ? raw.dir.trim() : '';
  const startedAtMs = parseFiniteInt(raw.startedAtMs) ?? Math.round(fallbackNowMs);
  return {
    state,
    id,
    dir,
    startedAtMs,
    ...(typeof raw.userInitiated === 'boolean' ? { userInitiated: raw.userInitiated } : {}),
  };
}

// ── Privacy & Redaction ────────────────────────────────────────────────────


const SENSITIVE_HEADER_RE = /^(?:cookie|cookie2|set-cookie|authorization|proxy-authorization|www-authenticate|proxy-authenticate)$|(?:auth|token|secret|key|session|cookie|csrf|xsrf|signature|credential|pass)/i;

const SAFE_METADATA_HEADERS = new Set([
  'content-type',
  'content-length',
  'cache-control',
  'content-encoding',
  'age',
  'etag',
]);

const SENSITIVE_FIELD_RE = /password|passwd|pwd|one[-_ ]?time|otp|totp|auth[-_ ]?code|verify[-_ ]?code|verification|passcode|2fa|mfa|pin|secret|token|credit[-_ ]?card|cvv|cvc|card[-_ ]?number|인증\s*코드|인증\s*번호|비밀번호|보안\s*코드/i;

const SENSITIVE_AUTOCOMPLETE_RE = /\b(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)\b/i;

const FORBIDDEN_DATA_KEYS = new Set([
  'body',
  'requestbody',
  'responsebody',
  'postdata',
  'rawbody',
  'payload',
  'cookies',
  'cookie',
  'setcookie',
  'authorization',
  'proxyauthorization',
  'authheader',
  'password',
  'passwd',
  'pwd',
  'secret',
  'otp',
  'authcode',
  'verificationcode',
  'fieldvalue',
  'inputvalue',
  'typedtext',
  'credential',
  'credentials',
]);

const TOKEN_VALUE_PATTERNS = [
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$/,
  /^(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]{10,}$/i,
  /^sk-[A-Za-z0-9_-]{12,}$/,
  /^gh[pousr]_[A-Za-z0-9]{16,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^AIza[0-9A-Za-z_-]{20,}$/,
  /^AKIA[0-9A-Z]{16}$/,
  /^xox[baprs]-[A-Za-z0-9-]{10,}$/,
  /^[A-Fa-f0-9]{32,}$/,
];

function looksLikeSecretValue(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 12) return false;
  for (const re of TOKEN_VALUE_PATTERNS) {
    if (re.test(trimmed)) return true;
  }
  // Long mixed-character opaque token (>= 28 chars, no spaces, mixed alpha+digit)
  if (trimmed.length >= 28 && !/\s/.test(trimmed) && /[A-Za-z]/.test(trimmed) && /\d/.test(trimmed) && /^[A-Za-z0-9+/_=-]+$/.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Sanitizes a URL (Lane P6S-b): keeps ONLY the origin plus the path with token-shaped
 * segments masked. Userinfo, query, and fragment are dropped entirely (`queryRedacted: true`
 * says something was dropped). file:// URLs mask the user's home directory as `~`.
 * data: payloads are masked; length is capped.
 */
export function sanitizeUrl(rawUrl, maxChars = TIMELINE_LIMITS.urlMaxChars) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { url: '', origin: null, path: null, queryRedacted: false };
  }
  const input = rawUrl.trim();
  if (/^data:/i.test(input)) {
    const comma = input.indexOf(',');
    const meta = comma === -1 ? input.slice(0, 64) : input.slice(0, Math.min(comma, 64));
    return {
      url: `${meta},${REDACTED_VALUE}`,
      origin: 'data:',
      path: null,
      queryRedacted: true,
    };
  }
  if (/^blob:/i.test(input)) {
    const inner = sanitizeUrl(input.slice(5), Math.max(16, maxChars - 5));
    return {
      url: `blob:${inner.url}`,
      origin: inner.origin,
      path: inner.path,
      queryRedacted: inner.queryRedacted,
      ...(inner.pathRedacted ? { pathRedacted: true } : {}),
    };
  }
  let parsed = null;
  try {
    parsed = new URL(input);
  } catch {
    const { text, redacted } = sanitizeText(input, { maxChars });
    return { url: text, origin: null, path: null, queryRedacted: redacted };
  }

  let queryRedacted = false;
  if (parsed.username || parsed.password) {
    parsed.username = '';
    parsed.password = '';
    queryRedacted = true;
  }

  // Lane P6S-b: query and fragment are never kept (not even their keys); only a flag says one was dropped.
  if (parsed.search || parsed.hash) queryRedacted = true;

  const isFile = parsed.protocol === 'file:';
  const masked = maskUrlPath(parsed.pathname || '/', { isFile });
  const pathRedacted = masked.redacted || (isFile && Boolean(parsed.host));
  const origin = parsed.origin && parsed.origin !== 'null' ? parsed.origin : `${parsed.protocol}//${parsed.host}`;
  const base = isFile ? `file://${masked.path}` : `${origin}${masked.path}`;
  let out = base;
  if (out.length > maxChars) {
    out = `${out.slice(0, Math.max(16, maxChars - 1))}…`;
  }
  return {
    url: out,
    origin: isFile ? 'file://' : origin,
    path: masked.path,
    queryRedacted,
    ...(pathRedacted ? { pathRedacted: true } : {}),
  };
}

// 임시 이름 (Lane P6S-b): path segment shapes that are treated as tokens/ids and masked.
const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shannonEntropyBits(str) {
  if (!str) return 0;
  const counts = new Map();
  for (const ch of str) counts.set(ch, (counts.get(ch) || 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / str.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** True for path segments that look like secrets, ids, reset/webhook tokens, or emails. */
export function looksLikeTokenSegment(segment) {
  if (typeof segment !== 'string') return false;
  const seg = segment.trim();
  if (!seg || seg === REDACTED_VALUE) return false;
  if (seg.includes('@')) return true; // email-shaped
  if (looksLikeSecretValue(seg)) return true;
  if (UUID_SEGMENT_RE.test(seg)) return true;
  if (/^\d{6,}$/.test(seg)) return true; // numeric codes / long ids
  if (/^[A-Fa-f0-9]{16,}$/.test(seg)) return true;
  const letters = (seg.match(/[A-Za-z]/g) || []).length;
  const digits = (seg.match(/\d/g) || []).length;
  // Upper+digit ids such as webhook workspace/channel ids (T024BE7LD)
  if (/^[A-Z0-9]{8,}$/.test(seg) && letters >= 2 && digits >= 2) return true;
  // Joined letters+digits with no word separators (reset/invite tokens)
  if (/^[A-Za-z0-9_]{12,}$/.test(seg) && letters >= 3 && digits >= 3) return true;
  // Mixed-case + digit opaque tokens
  if (seg.length >= 16 && /^[A-Za-z0-9._~+=-]+$/.test(seg) && /[A-Z]/.test(seg) && /[a-z]/.test(seg) && /\d/.test(seg)) return true;
  // High-entropy opaque strings
  if (seg.length >= 20 && /^[A-Za-z0-9._~+=-]+$/.test(seg) && shannonEntropyBits(seg) >= 4) return true;
  return false;
}

const HOME_DIR_RE = /^\/(Users|home)\/[^/]+(?=\/|$)/;
const WIN_HOME_DIR_RE = /^\/([A-Za-z]:)\/(Users|Documents and Settings)\/[^/]+(?=\/|$)/i;
const WIN_DRIVE_ONLY_RE = /^\/?[A-Za-z]:\/?$/;

/**
 * Masks token-shaped path segments. For file:// URLs, strips all directories (both home
 * directories and non-home absolute paths like /private/tmp/..., /var/..., /Volumes/...,
 * or Windows drive paths), keeping only the sanitized basename (or `/` if directory-only).
 * Idempotent: an already-masked segment stays `[REDACTED]` (never percent-encoded).
 */
export function maskUrlPath(pathname, { isFile = false } = {}) {
  let path = typeof pathname === 'string' && pathname ? pathname : '/';
  let redacted = false;
  if (isFile) {
    // Strip home directory prefix first so /Users/<user> alone never leaks the username as a filename.
    const homeMatch = HOME_DIR_RE.exec(path) || WIN_HOME_DIR_RE.exec(path);
    if (homeMatch) {
      path = path.slice(homeMatch[0].length) || '/';
      redacted = true;
    }
    if (path.endsWith('/') || WIN_DRIVE_ONLY_RE.test(path)) {
      if (path !== '/') redacted = true;
      return { path: '/', redacted };
    }
    const rawParts = path.split('/').filter(Boolean);
    if (rawParts.length === 0) {
      return { path: '/', redacted };
    }
    if (rawParts.length > 1) {
      redacted = true;
    }
    let lastRaw = rawParts[rawParts.length - 1];
    let decoded = lastRaw;
    try { decoded = decodeURIComponent(lastRaw); } catch {}
    // Also guard against percent-encoded directory separators (%2F / %5C) inside the last segment.
    if (decoded.includes('/') || decoded.includes('\\')) {
      redacted = true;
      const split = decoded.split(/[/\\]+/).filter(Boolean);
      if (decoded.endsWith('/') || decoded.endsWith('\\') || split.length === 0) {
        return { path: '/', redacted };
      }
      decoded = split[split.length - 1];
      lastRaw = encodeURIComponent(decoded);
    }
    if (WIN_DRIVE_ONLY_RE.test(decoded)) {
      return { path: '/', redacted: true };
    }
    if (decoded === REDACTED_VALUE) {
      return { path: `/${REDACTED_VALUE}`, redacted };
    }
    if (looksLikeTokenSegment(decoded)) {
      return { path: `/${REDACTED_VALUE}`, redacted: true };
    }
    return { path: `/${lastRaw}`, redacted };
  }
  const segments = path.split('/').map(raw => {
    if (!raw) return raw;
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch {}
    if (decoded === REDACTED_VALUE) return REDACTED_VALUE;
    if (looksLikeTokenSegment(decoded)) {
      redacted = true;
      return REDACTED_VALUE;
    }
    return raw;
  });
  const joined = segments.join('/');
  return { path: joined || '/', redacted };
}

/**
 * Keeps ONLY safe metadata headers; drops Cookie, Set-Cookie, Authorization,
 * and any auth/token/session/secret header unconditionally.
 */
export function sanitizeHeaders(headers) {
  const out = {};
  if (!headers) return out;
  const entries = Array.isArray(headers)
    ? headers.map(item => (item && typeof item === 'object' ? [item.name ?? item[0], item.value ?? item[1]] : []))
    : typeof headers === 'object'
      ? Object.entries(headers)
      : [];
  for (const [rawName, rawValue] of entries) {
    if (typeof rawName !== 'string' || !rawName) continue;
    const name = rawName.trim().toLowerCase();
    if (SENSITIVE_HEADER_RE.test(name)) continue;
    if (!SAFE_METADATA_HEADERS.has(name)) continue;
    const value = String(rawValue ?? '').trim().slice(0, 160);
    if (value) out[name] = value;
  }
  return out;
}

const TEXT_SECRET_PATTERNS = [
  // Authorization / Bearer / Basic headers or tokens
  {
    re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: (_, scheme) => `${scheme} ${REDACTED_VALUE}`,
  },
  // JWTs
  {
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    replace: () => REDACTED_VALUE,
  },
  // Known API/provider key prefixes
  {
    re: /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replace: () => REDACTED_VALUE,
  },
  // URLs embedded inside text (http/https, file://, and DB/remote schemes): origin + masked path only,
  // so userinfo (user:password@), file:// home dir, query, and fragment never survive.
  {
    re: /\b(?:https?|file|wss?|ftp|sftp|ssh|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|jdbc:[a-z0-9]+):\/\/[^\s"'<>]+/gi,
    replace: match => {
      const jdbc = /^jdbc:/i.test(match);
      const cleaned = sanitizeUrl(jdbc ? match.slice(5) : match).url;
      return jdbc ? `jdbc:${cleaned}` : cleaned;
    },
  },
  // Any remaining scheme://user:password@ credentials
  {
    re: /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:"'<>]+:[^\s/@"'<>]+@/gi,
    replace: (_, scheme) => `${scheme}${REDACTED_VALUE}@`,
  },
  // DB CLI inline password flag (mysql/mariadb/mysqldump -p<secret> with no space)
  {
    re: /(\b(?:mysql|mariadb|mysqldump)\b[^\n]*?\s-p)(?!\[REDACTED\])([^\s"']+)/gi,
    replace: (_, prefix) => `${prefix}${REDACTED_VALUE}`,
  },
  // CLI flags carrying secrets (--password xx, --token=xx)
  {
    re: /(--(?:password|passwd|pass|token|secret|api-key|apikey|auth-token|access-key|secret-key|private-key)(?:\s+|=))(?!\[REDACTED\])([^\s"']+)/gi,
    replace: (_, prefix) => `${prefix}${REDACTED_VALUE}`,
  },
  // Compound env/config keys (DB_PASSWORD=, PGPASSWORD=, aws_secret_access_key =, MYSQL_PWD=, GITHUB_TOKEN:)
  {
    re: /(\b[A-Za-z0-9_.-]*?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_.-]*\s*["']?\s*[:=]\s*["']?)(?!\[REDACTED\])([^\s"',;&)}\]]{2,})(["']?)/gi,
    replace: (_, prefix, _val, suffix) => `${prefix}${REDACTED_VALUE}${suffix}`,
  },
  // Sensitive key=value or "key": "value" patterns (skip already-redacted values)
  {
    re: /(\b(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token|secret|password|passwd|pwd|auth(?:orization)?|session(?:[_-]?id)?|cookie|set-cookie|otp|totp|auth[_-]?code|code|jwt|bearer|client[_-]?secret)\b\s*["']?\s*[:=]\s*["']?)(?!\[REDACTED\])([^\s"',;&)}\]]{3,})(["']?)/gi,
    replace: (_, prefix, _val, suffix) => `${prefix}${REDACTED_VALUE}${suffix}`,
  },
  // Long hex secrets (32+ hex chars)
  {
    re: /\b[A-Fa-f0-9]{32,}\b/g,
    replace: () => REDACTED_VALUE,
  },
  // High-entropy opaque tokens (AWS secret access keys, random API keys, base64 secrets)
  {
    re: /[A-Za-z0-9+/=_-]{20,}/g,
    replace: match => redactHighEntropyRun(match),
  },
];

// PEM / PGP private key blocks, complete or cut off at the end of the text.
const PRIVATE_KEY_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const PRIVATE_KEY_BEGIN_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----/;
const PRIVATE_KEY_END_RE = /-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----/;

/** True for an opaque token that is very likely a secret (not a word, path, or slug). */
export function looksLikeHighEntropyToken(token) {
  if (typeof token !== 'string') return false;
  const t = token.replace(/^[-_=]+|[-_]+$/g, '');
  if (t.length < 20) return false;
  // Hyphen/underscore separated words (Q3-Revenue-Report-2026-Final) are not tokens.
  const words = t.split(/[-_]+/).filter(Boolean);
  if (words.length >= 3 && words.every(w => w.length <= 10)) return false;
  if (/[A-Z]/.test(t) && /[a-z]/.test(t) && /\d/.test(t)) return true;
  if (t.length >= 32 && shannonEntropyBits(t) >= 4) return true;
  return false;
}

const COMMON_PATH_ROOT_RE = /^\/(?:Users|home|var|tmp|etc|usr|opt|private|Applications|Library|System|api|v\d+)\//i;

function redactHighEntropyRun(run) {
  if (!run.includes('/') || !/^[/~.]/.test(run)) {
    return looksLikeHighEntropyToken(run) ? REDACTED_VALUE : run;
  }
  // Base64 / AWS secret access key (40 chars) that happens to begin with '/': redact whole token.
  if (
    run.length === 40 &&
    /^[A-Za-z0-9+/]{40}$/.test(run) &&
    !COMMON_PATH_ROOT_RE.test(run) &&
    looksLikeHighEntropyToken(run)
  ) {
    return REDACTED_VALUE;
  }
  // Path-like run (/Users/x/...): judge each segment on its own.
  return run.split('/').map(seg => (looksLikeHighEntropyToken(seg) ? REDACTED_VALUE : seg)).join('/');
}

/**
 * Redacts token/secret patterns and enforces a strict character limit.
 * Never returns raw credentials or unbounded text.
 */
export function sanitizeText(raw, { maxChars = TIMELINE_LIMITS.consoleMaxChars } = {}) {
  let str = typeof raw === 'string' ? raw : String(raw ?? '');
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : TIMELINE_LIMITS.consoleMaxChars;
  let truncated = false;
  // Bound regex work. Anything cut here lies far beyond the output limit, so a secret split by
  // this cut is truncated away below and never shown in part.
  const workCap = Math.max(limit * 4, 4096);
  if (str.length > workCap) {
    str = str.slice(0, workCap);
    truncated = true;
  }
  let redacted = false;
  // Multi-line blocks first (before newlines are folded).
  str = str.replace(PRIVATE_KEY_BLOCK_RE, () => {
    redacted = true;
    return REDACTED_VALUE;
  });
  // Normalize control chars (except single space) so JSONL stays single-line readable
  str = str.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  for (const { re, replace } of TEXT_SECRET_PATTERNS) {
    const next = str.replace(re, (...args) => {
      const out = replace(...args);
      if (out !== args[0]) redacted = true;
      return out;
    });
    str = next;
  }
  if (str.length > limit) {
    str = `${str.slice(0, Math.max(1, limit - 1))}…`;
    truncated = true;
  }
  return { text: str, truncated, redacted };
}

/**
 * Lane P6S-b (임시 이름): collects streamed text chunks into whole lines before redacting,
 * so a secret split across chunk boundaries is still caught. Multi-line private key blocks
 * are tracked across lines. `onLine({ text, redacted, truncated })` receives only sanitized text.
 * A line longer than `maxPendingChars` without a newline is cut at its last whitespace.
 * Nothing in this round writes terminal text to disk; this is the redaction primitive for
 * text sources that arrive in pieces.
 */
export function createLineRedactionBuffer({
  onLine,
  maxChars = TIMELINE_LIMITS.consoleMaxChars,
  maxPendingChars = TIMELINE_LIMITS.pendingLineMaxChars,
} = {}) {
  let pending = '';
  let inPrivateKey = false;
  const emit = typeof onLine === 'function' ? onLine : () => {};

  function emitLine(line) {
    if (inPrivateKey) {
      if (PRIVATE_KEY_END_RE.test(line)) inPrivateKey = false;
      emit({ text: REDACTED_VALUE, redacted: true, truncated: false });
      return;
    }
    if (PRIVATE_KEY_BEGIN_RE.test(line) && !PRIVATE_KEY_END_RE.test(line)) {
      inPrivateKey = true;
      const before = line.slice(0, line.search(PRIVATE_KEY_BEGIN_RE));
      const head = before ? sanitizeText(before, { maxChars }).text : '';
      emit({ text: `${head}${REDACTED_VALUE}`, redacted: true, truncated: false });
      return;
    }
    emit(sanitizeText(line, { maxChars }));
  }

  return {
    push(chunk) {
      const text = typeof chunk === 'string' ? chunk : String(chunk ?? '');
      if (!text) return;
      pending += text;
      let nl = pending.search(/\r?\n/);
      while (nl !== -1) {
        const line = pending.slice(0, nl);
        pending = pending.slice(pending[nl] === '\r' ? nl + 2 : nl + 1);
        emitLine(line);
        nl = pending.search(/\r?\n/);
      }
      while (pending.length > maxPendingChars) {
        const window = pending.slice(0, maxPendingChars);
        const cut = Math.max(window.lastIndexOf(' '), window.lastIndexOf('\t'));
        const at = cut > 0 ? cut + 1 : maxPendingChars;
        emitLine(pending.slice(0, at));
        pending = pending.slice(at);
      }
    },
    flush() {
      if (pending) emitLine(pending);
      pending = '';
      inPrivateKey = false;
    },
    pendingChars: () => pending.length,
  };
}

/**
 * Formats console API argument summaries safely and runs sanitizeText.
 */
export function sanitizeConsoleArgs(args, { maxChars = TIMELINE_LIMITS.consoleMaxChars } = {}) {
  const parts = [];
  const list = Array.isArray(args) ? args.slice(0, 12) : [args];
  for (const item of list) {
    if (item === null) parts.push('null');
    else if (item === undefined) parts.push('undefined');
    else if (typeof item === 'string') parts.push(item);
    else if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'bigint') parts.push(String(item));
    else if (typeof item === 'object') {
      try {
        if (typeof item.message === 'string' && typeof item.name === 'string') {
          parts.push(`${item.name}: ${item.message}`);
        } else {
          const json = JSON.stringify(item);
          parts.push(typeof json === 'string' ? json.slice(0, maxChars) : '[object]');
        }
      } catch {
        parts.push('[object]');
      }
    } else {
      parts.push(`[${typeof item}]`);
    }
  }
  return sanitizeText(parts.join(' '), { maxChars });
}

/**
 * Classifies whether a DOM input/element is sensitive (password, OTP, auth code, etc.).
 */
export function isSensitiveElementInfo(info = {}) {
  if (!info || typeof info !== 'object') return false;
  const inputType = String(info.inputType || info.type || '').toLowerCase();
  if (inputType === 'password') return true;
  if (info.sensitiveAttr === true || info.privateAttr === true) return true;
  const autocomplete = String(info.autocomplete || '').toLowerCase();
  if (SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) return true;
  const combined = [info.name, info.id, info.ariaLabel, info.placeholder, info.label].filter(Boolean).join(' ');
  return SENSITIVE_FIELD_RE.test(combined);
}

/**
 * Produces a privacy-safe descriptor of a touched DOM element.
 * Never includes input values (especially password / OTP / auth-code values).
 */
export function describeTouchedElement(info = {}, eventType = 'click') {
  const sensitiveField = isSensitiveElementInfo(info);
  const tag = String(info.tag || info.tagName || 'unknown').toLowerCase().slice(0, 32);
  const id = typeof info.id === 'string' && info.id.trim() ? info.id.trim().slice(0, 64) : null;
  const role = typeof info.role === 'string' && info.role.trim() ? info.role.trim().slice(0, 40) : null;
  const name = typeof info.name === 'string' && info.name.trim() ? info.name.trim().slice(0, 64) : null;
  const inputType = typeof info.inputType === 'string' && info.inputType.trim()
    ? info.inputType.trim().toLowerCase().slice(0, 32)
    : null;
  let label = null;
  if (!sensitiveField && typeof info.label === 'string' && info.label.trim()) {
    label = sanitizeText(info.label.trim(), { maxChars: TIMELINE_LIMITS.labelMaxChars }).text;
  }
  const safeKey = typeof info.key === 'string' && info.key
    ? (sensitiveField ? '[REDACTED]' : (/^(Enter|Escape|Tab|Backspace|Delete|Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|F[1-9]|F1[0-2])$/.test(info.key) ? info.key : '[key]'))
    : null;
  const selectorHint = id ? `${tag}#${id}` : name ? `${tag}[name="${name}"]` : role ? `${tag}[role="${role}"]` : tag;
  return {
    eventType: String(eventType || 'click').slice(0, 24),
    tag,
    ...(id ? { id } : {}),
    ...(role ? { role } : {}),
    ...(name ? { name } : {}),
    ...(inputType ? { inputType } : {}),
    ...(label ? { label } : {}),
    ...(safeKey ? { key: safeKey } : {}),
    sensitiveField,
    selectorHint,
  };
}

// ── Key Input Coalescing & Sensitive Field Suppression (Lane TLFIX) ────────

/** 임시 이름 (Lane TLFIX): idle gap (ms) that splits two consecutive typing bursts on the same element. */
export const TYPING_BURST_GAP_MS = 1500;

const BOUNDARY_KEY_RE = /^(?:Enter|Escape|Tab)$/;
const MODIFIER_ONLY_KEY_RE = /^(?:Shift|Control|Alt|Meta|AltGraph|CapsLock|NumLock|ScrollLock)$/;

/**
 * Returns true when a keydown is an explicit boundary key (Enter, Escape, Tab, or a
 * Ctrl/Meta/Alt shortcut with a non-modifier key) that ends an active typing burst.
 */
export function isTypingBoundaryKey(key, { ctrlKey = false, metaKey = false, altKey = false } = {}) {
  const k = typeof key === 'string' ? key : '';
  if (BOUNDARY_KEY_RE.test(k)) return true;
  if ((ctrlKey || metaKey || altKey) && k && !MODIFIER_ONLY_KEY_RE.test(k)) return true;
  return false;
}

function wrapWeakTarget(targetRef) {
  if (!targetRef || typeof targetRef !== 'object') return null;
  if (typeof WeakRef === 'function') {
    try { return new WeakRef(targetRef); } catch {}
  }
  return { deref: () => targetRef };
}

function matchesTarget(state, targetRef, targetKey) {
  if (!state) return false;
  if (targetRef && state.targetWeak) {
    const prev = state.targetWeak.deref?.() ?? null;
    if (prev !== null) return prev === targetRef;
  }
  return Boolean(targetKey) && state.targetKey === targetKey;
}

/**
 * 임시 이름 (Lane TLFIX): shared keydown coalescer for chrome desk and browser content.
 *
 * Rules:
 *   1) Sensitive fields (password, OTP, PIN, data-sensitive, etc.):
 *      - Never emit per-keystroke events, character counts, or keystroke timestamps.
 *      - Entering via pointerdown/click marks the sensitive element active (0 keydown lines).
 *      - Entering directly via keyboard emits at most 1 entry event ('sensitive-input');
 *        all subsequent keydowns on that same sensitive element are suppressed until change/submit/target switch.
 *   2) Non-sensitive fields:
 *      - Consecutive typing keys on the same element within `burstGapMs` collapse into 1 step ('typing').
 *      - Boundary rules that split a burst:
 *          a) target element changes,
 *          b) boundary key (Enter, Escape, Tab, or Ctrl/Meta/Alt shortcut),
 *          c) pointer/click/submit/change event occurs,
 *          d) idle gap exceeds `burstGapMs` (default 1500ms).
 */
export function createKeyInputCoalescer({ burstGapMs = TYPING_BURST_GAP_MS } = {}) {
  let sensitiveTarget = null; // { targetWeak, targetKey, stepId }
  let typingBurst = null; // { targetWeak, targetKey, stepId, lastAtMs }

  return {
    notePointerOrFormEvent({
      eventType = 'pointerdown',
      targetRef = null,
      targetKey = '',
      sensitiveField = false,
      stepId = null,
    } = {}) {
      typingBurst = null;
      if (eventType === 'change' || eventType === 'submit') {
        sensitiveTarget = null;
        return;
      }
      if (sensitiveField) {
        sensitiveTarget = {
          targetWeak: wrapWeakTarget(targetRef),
          targetKey: String(targetKey || ''),
          stepId: stepId || null,
        };
      } else {
        sensitiveTarget = null;
      }
    },

    handleKeydown({
      targetRef = null,
      targetKey = '',
      sensitiveField = false,
      key = '',
      ctrlKey = false,
      metaKey = false,
      altKey = false,
      nowMs = Date.now(),
      allocStepId = () => null,
    } = {}) {
      const keyStr = String(targetKey || '');
      if (sensitiveField) {
        typingBurst = null;
        if (sensitiveTarget && matchesTarget(sensitiveTarget, targetRef, keyStr)) {
          return {
            emit: false,
            suppressed: true,
            reason: 'sensitive-repeat',
            stepId: sensitiveTarget.stepId,
          };
        }
        const stepId = allocStepId();
        sensitiveTarget = {
          targetWeak: wrapWeakTarget(targetRef),
          targetKey: keyStr,
          stepId,
        };
        return {
          emit: true,
          suppressed: false,
          reason: 'sensitive-entry',
          stepId,
          trigger: 'sensitive-input',
        };
      }

      sensitiveTarget = null;
      if (isTypingBoundaryKey(key, { ctrlKey, metaKey, altKey })) {
        typingBurst = null;
        const stepId = allocStepId();
        return {
          emit: true,
          suppressed: false,
          reason: 'boundary-key',
          stepId,
          trigger: 'key',
        };
      }

      if (
        typingBurst &&
        matchesTarget(typingBurst, targetRef, keyStr) &&
        nowMs >= typingBurst.lastAtMs &&
        (nowMs - typingBurst.lastAtMs) <= burstGapMs
      ) {
        typingBurst.lastAtMs = nowMs;
        return {
          emit: false,
          suppressed: true,
          reason: 'typing-burst-continue',
          stepId: typingBurst.stepId,
        };
      }

      const stepId = allocStepId();
      typingBurst = {
        targetWeak: wrapWeakTarget(targetRef),
        targetKey: keyStr,
        stepId,
        lastAtMs: nowMs,
      };
      return {
        emit: true,
        suppressed: false,
        reason: 'typing-burst-start',
        stepId,
        trigger: 'typing',
      };
    },

    reset() {
      sensitiveTarget = null;
      typingBurst = null;
    },
  };
}

// ── Browser Causality Attribution ──────────────────────────────────────────

const INTERVAL_CAUSE_RE = /setInterval/i;
const CAUSAL_ASYNC_CAUSE_RE = /promise|async|await|setTimeout|requestAnimationFrame|EventListener|click|input|submit|keydown|pointer/i;
const HANDLER_FRAME_NAME_RE = /^(?:on(?:click|submit|keydown|keyup|pointerdown|mousedown|change|input)|handle[A-Z]|dispatch)/;

function compactStackFrame(frame) {
  if (!frame || typeof frame !== 'object') return null;
  const rawFile = typeof frame.filename === 'string' ? frame.filename : typeof frame.source === 'string' ? frame.source : '';
  const filename = rawFile ? sanitizeUrl(rawFile, 256).url : '';
  const functionName = typeof frame.functionName === 'string'
    ? frame.functionName.slice(0, 80)
    : typeof frame.name === 'string'
      ? frame.name.slice(0, 80)
      : '';
  const lineNumber = parseFiniteInt(frame.lineNumber);
  const columnNumber = parseFiniteInt(frame.columnNumber);
  const asyncCause = typeof frame.asyncCause === 'string' && frame.asyncCause ? frame.asyncCause.slice(0, 64) : null;
  if (!filename && !functionName && !asyncCause) return null;
  return {
    ...(filename ? { filename } : {}),
    ...(functionName ? { functionName } : {}),
    ...(lineNumber !== null ? { lineNumber } : {}),
    ...(columnNumber !== null ? { columnNumber } : {}),
    ...(asyncCause ? { asyncCause } : {}),
  };
}

export function normalizeStackFrames(frames, maxFrames = TIMELINE_LIMITS.stackMaxFrames) {
  if (!Array.isArray(frames)) return [];
  const out = [];
  for (const frame of frames) {
    const rawFile = String(frame?.filename || frame?.source || '');
    // Filter Firefox internal chrome/resource/moz-src/actor frames so only page frames remain
    if (/^(?:chrome|resource|moz-extension|moz-src):\/\//i.test(rawFile)) continue;
    const compact = compactStackFrame(frame);
    if (compact) out.push(compact);
    if (out.length >= maxFrames) break;
  }
  return out;
}

/**
 * Attributes a browser network request / console call / JS error to a step.
 *
 * Rules:
 * 1) `setInterval` anywhere in stack asyncCause -> background (no stepId), even if
 *    transient user activation happens to be true.
 * 2) Inside synchronous dispatch of a step (`activeSyncStep`) -> exact attribution
 *    (`confidence: 'exact'`, `method: 'sync-handler'`).
 * 3) Async after a recent step (`lastStep` within `asyncWindowMs`):
 *    - `hasValidUserGestureActivation` + causal async stack -> `confidence: 'high'` (`'async-gesture+stack'`)
 *    - `hasValidUserGestureActivation` alone -> `confidence: 'medium'` (`'async-gesture'`)
 *    - causal async stack alone (not bare top-level timer) -> `confidence: 'low'` (`'async-stack'`)
 * 4) Otherwise -> background (omit `stepId`, `confidence: 'none'`).
 */
export function attributeBrowserEvent({
  activeSyncStep = null,
  lastStep = null,
  nowMs = Date.now(),
  hasValidUserGestureActivation = false,
  stackFrames = [],
  asyncWindowMs = TIMELINE_LIMITS.asyncWindowMs,
} = {}) {
  const frames = normalizeStackFrames(stackFrames);
  const topFrame = frames[0] || null;
  const hasUserGesture = hasValidUserGestureActivation === true;

  const hasIntervalCause = frames.some(f => f.asyncCause && INTERVAL_CAUSE_RE.test(f.asyncCause));
  if (hasIntervalCause) {
    return {
      stepId: undefined,
      attribution: {
        confidence: 'none',
        method: 'background-interval',
        hasUserGesture,
        ...(topFrame ? { topFrame } : {}),
      },
    };
  }

  if (activeSyncStep && typeof activeSyncStep.stepId === 'string' && activeSyncStep.stepId) {
    return {
      stepId: activeSyncStep.stepId,
      attribution: {
        confidence: 'exact',
        method: 'sync-handler',
        hasUserGesture,
        ...(topFrame ? { topFrame } : {}),
      },
    };
  }

  const withinWindow = Boolean(
    lastStep &&
    typeof lastStep.stepId === 'string' &&
    lastStep.stepId &&
    Number.isFinite(lastStep.startedAtMs) &&
    nowMs >= lastStep.startedAtMs &&
    (nowMs - lastStep.startedAtMs) <= asyncWindowMs
  );

  if (!withinWindow) {
    return {
      stepId: undefined,
      attribution: {
        confidence: 'none',
        method: 'background',
        hasUserGesture,
        ...(topFrame ? { topFrame } : {}),
      },
    };
  }

  const asyncCauses = frames.map(f => f.asyncCause).filter(Boolean);
  const hasPromiseOrEventCause = asyncCauses.some(c => /promise|async|await|EventListener|click|input|submit|keydown|pointer/i.test(c));
  const hasTimeoutCause = asyncCauses.some(c => /setTimeout|requestAnimationFrame/i.test(c));
  const hasHandlerAncestor = frames.some(f => f.functionName && HANDLER_FRAME_NAME_RE.test(f.functionName));
  const hasChainedOrigin = frames.length >= 2 && (hasPromiseOrEventCause || hasHandlerAncestor);
  const hasCausalAsyncStack = hasPromiseOrEventCause || (hasTimeoutCause && (hasHandlerAncestor || hasUserGesture || hasChainedOrigin)) || (hasHandlerAncestor && asyncCauses.some(c => CAUSAL_ASYNC_CAUSE_RE.test(c)));

  if (hasUserGesture && hasCausalAsyncStack) {
    return {
      stepId: lastStep.stepId,
      attribution: {
        confidence: 'high',
        method: 'async-gesture+stack',
        hasUserGesture: true,
        ...(topFrame ? { topFrame } : {}),
      },
    };
  }
  if (hasUserGesture) {
    return {
      stepId: lastStep.stepId,
      attribution: {
        confidence: 'medium',
        method: 'async-gesture',
        hasUserGesture: true,
        ...(topFrame ? { topFrame } : {}),
      },
    };
  }
  if (hasCausalAsyncStack) {
    return {
      stepId: lastStep.stepId,
      attribution: {
        confidence: 'low',
        method: 'async-stack',
        hasUserGesture: false,
        ...(topFrame ? { topFrame } : {}),
      },
    };
  }

  return {
    stepId: undefined,
    attribution: {
      confidence: 'none',
      method: 'background',
      hasUserGesture: false,
      ...(topFrame ? { topFrame } : {}),
    },
  };
}

// ── Defense-in-depth Data Sanitizer & JSONL Line Builder ───────────────────

/**
 * Sanitizes an origin field without appending a trailing slash (e.g. 'https://duckduckgo.com'
 * stays 'https://duckduckgo.com', 'file://' stays 'file://'), while still stripping any
 * embedded credentials/path/query or redacting non-URL secret text as defense-in-depth.
 */
function sanitizeOriginValue(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === 'file://' || /^file:/i.test(trimmed)) return 'file://';
  if (trimmed === 'data:' || /^data:/i.test(trimmed)) return 'data:';
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin && parsed.origin !== 'null') {
      return parsed.origin.slice(0, TIMELINE_LIMITS.dataStringMaxChars);
    }
  } catch {}
  return sanitizeText(trimmed, { maxChars: TIMELINE_LIMITS.dataStringMaxChars }).text;
}

function sanitizeDataValue(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  }
  // Lane P6S-b: every string is sanitized again here, so events arriving through the bridge
  // ingest route (chrome/content collected) get the same redaction as locally built ones.
  if (typeof value === 'string') return sanitizeText(value, { maxChars: TIMELINE_LIMITS.dataStringMaxChars }).text;
  if (Array.isArray(value)) {
    return value.slice(0, 32).map(item => sanitizeDataValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(value)) {
      if (count >= 40) break;
      if (v === undefined) continue;
      const normKey = k.replace(/[_-]/g, '').toLowerCase();
      if (FORBIDDEN_DATA_KEYS.has(normKey)) continue;
      if (normKey === 'headers' || normKey === 'requestheaders' || normKey === 'responseheaders') {
        out[k] = sanitizeHeaders(v);
      } else if (normKey === 'origin' && typeof v === 'string') {
        out[k] = sanitizeOriginValue(v);
      } else {
        out[k] = sanitizeDataValue(v, depth + 1);
      }
      count++;
    }
    return out;
  }
  return String(value).slice(0, 120);
}

/**
 * Builds one schema-compliant timeline entry object:
 *   { tMs, wallMs, source, cardId, stepId?, kind, data }
 * When stepId is absent/empty, the `stepId` key is omitted (background event).
 */
export function buildTimelineEntry({
  startedAtMs,
  wallMs = Date.now(),
  source,
  cardId = null,
  stepId = undefined,
  kind,
  data = {},
} = {}) {
  if (!VALID_SOURCES.has(source)) {
    throw new TypeError(`Invalid timeline source: ${String(source)}`);
  }
  const safeWallMs = parseFiniteInt(wallMs) ?? Date.now();
  const safeStartMs = parseFiniteInt(startedAtMs) ?? safeWallMs;
  const safeCardId = typeof cardId === 'string' && cardId.trim()
    ? cardId.trim().slice(0, TIMELINE_LIMITS.cardIdMaxChars)
    : null;
  const safeStepId = typeof stepId === 'string' && stepId.trim()
    ? stepId.trim().slice(0, TIMELINE_LIMITS.stepIdMaxChars)
    : null;
  const safeKind = typeof kind === 'string' && kind.trim() ? kind.trim().slice(0, 80) : 'event';
  const entry = {
    tMs: Math.round(safeWallMs - safeStartMs),
    wallMs: safeWallMs,
    source,
    cardId: safeCardId,
    ...(safeStepId ? { stepId: safeStepId } : {}),
    kind: safeKind,
    data: sanitizeDataValue(data && typeof data === 'object' ? data : { value: data }),
  };
  return entry;
}

export function formatTimelineJsonlLine(entry) {
  return `${JSON.stringify(entry)}\n`;
}
