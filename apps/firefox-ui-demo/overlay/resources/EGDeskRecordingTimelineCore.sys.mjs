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
/** 임시 이름 (Lane TLREDACT2): opt-in debug env flag to include redacted console/js.error body text (default off). */
export const RECORDING_TIMELINE_CONSOLE_TEXT_FLAG = 'EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT';
/** 임시 이름 (Lane TLREDACT2): Firefox chrome pref mirroring EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT (default off). */
export const RECORDING_TIMELINE_CONSOLE_TEXT_PREF = 'egdesk.recordingTimelineConsoleText';
/** 임시 이름 (Lane TLREDACT2): origin marker replacing local file:// URLs (never leaks path, filename, or 'file://'). */
export const LOCAL_FILE_ORIGIN = 'local-file';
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

/**
 * 임시 이름 (Lane TLREDACT2): opt-in debug gate for redacted console/js.error body text (default off).
 * Inactive unless both EGDESK_SCREEN_RECORDING and EGDESK_RECORDING_TIMELINE are also 'on'.
 */
export function isRecordingTimelineConsoleTextEnabled(env = {}) {
  if (!isRecordingTimelineEnabled(env)) return false;
  return env[RECORDING_TIMELINE_CONSOLE_TEXT_FLAG] === 'on';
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
  try {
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
    const safeFallback = parseFiniteInt(fallbackNowMs) ?? Date.now();
    const startedAtMs = parseFiniteInt(raw.startedAtMs) ?? safeFallback;
    const userInitiated = raw.userInitiated;
    return {
      state,
      id,
      dir,
      startedAtMs,
      ...(typeof userInitiated === 'boolean' ? { userInitiated } : {}),
    };
  } catch {
    return null;
  }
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

// 임시 이름 (Lane TLPIN): token-based sensitive field classification (replaces bare substring matching
// so words like shipping/spinner/opinion/pinned/pinboard are not over-redacted, while camelCase,
// underscore, hyphen, digit, and Hangul/Latin boundaries still catch userPin, pin_code, 2faCode, etc.).
const SENSITIVE_FIELD_MAX_CHARS = 2048;

const SENSITIVE_EXACT_TOKENS = new Set([
  // Password / passphrase / passcode
  'password',
  'passwords',
  'passwd',
  'pwd',
  'passcode',
  'passcodes',
  'passphrase',
  'passphrases',
  // OTP / MFA / verification
  'otp',
  'totp',
  'hotp',
  'mfa',
  'verification',
  // PIN (including banking/i-PIN abbreviations; excludes pinned/pinboard/shipping/spinner/opinion)
  'pin',
  'ipin',
  'epin',
  'mpin',
  'tpin',
  // Secrets / tokens / keys / credentials
  'secret',
  'secrets',
  'token',
  'tokens',
  'credential',
  'credentials',
  'jwt',
  'bearer',
  'apikey',
  'apikeys',
  'accesskey',
  'accesskeys',
  'secretkey',
  'secretkeys',
  'privatekey',
  'privatekeys',
  'authkey',
  'signingkey',
  'encryptionkey',
  'masterkey',
  'recoverykey',
  'sessionkey',
  'clientkey',
  'sshkey',
  'pgpkey',
  'gpgkey',
  'licensekey',
  // Payment card security codes
  'cvv',
  'cvc',
  'csc',
  // National ID / SSN / Korean 주민번호 romanized
  'ssn',
  'rrn',
  'jumin',
]);

const SENSITIVE_TOKEN_PAIRS = new Set([
  // Password / passphrase split forms
  'pass word',
  'pass code',
  'pass phrase',
  'user pass',
  'login pass',
  'auth pass',
  'db pass',
  'admin pass',
  'new pass',
  'old pass',
  'current pass',
  'confirm pass',
  'retype pass',
  'account pass',
  'secret pass',
  'mail pass',
  'smtp pass',
  'ftp pass',
  'ssh pass',
  'wifi pass',
  'proxy pass',
  // OTP / 2FA / MFA / verification codes
  'one time',
  'two fa',
  'two factor',
  'multi factor',
  'auth code',
  'verify code',
  'verification code',
  'security code',
  'backup code',
  'recovery code',
  'access code',
  'confirmation code',
  'confirm code',
  'sms code',
  'login code',
  // Payment cards
  'credit card',
  'debit card',
  'payment card',
  'card number',
  'card num',
  'card no',
  'card exp',
  'card expiry',
  'card expiration',
  'card code',
  'card sec',
  'cc number',
  'cc num',
  'cc no',
  'cc exp',
  'cc expiry',
  'cc expiration',
  'cc csc',
  'cc cvv',
  'cc cvc',
  'cc code',
  'cc sec',
  // API / secret / auth keys
  'api key',
  'api keys',
  'api 키',
  'access key',
  'access keys',
  'secret key',
  'secret keys',
  'private key',
  'private keys',
  'auth key',
  'signing key',
  'encryption key',
  'master key',
  'recovery key',
  'session key',
  'client key',
  'ssh key',
  'pgp key',
  'gpg key',
  'license key',
  'bearer key',
  // National ID / SSN / passport
  'social security',
  'resident registration',
  'national id',
  'passport number',
  'passport num',
  'passport no',
  'jumin no',
  'jumin num',
  'jumin number',
]);

// Matches the token immediately following '2' for 2fa / 2factor / 2facode / 2fatoken without false positives like 2faq.
const TWO_FA_FOLLOW_RE = /^fa(?:ctor|code|token|input|field|pin|otp|key|secret|verify|auth|num|number)?$/;

// Matches unambiguous all-lowercase unsplit compound tokens (e.g. confirmpassword, userpin, pincode,
// apikey, clientsecret, cardnumber, cccsc, userssn) while rejecting shipping/spinner/opinion/pinned/pinboard/
// footprint/hotpot/formfactor/secretary/classname.
const SENSITIVE_COMPOUND_TOKEN_RE = /(?:password|passwd|passcode|passphrase|pwd|verification|onetime|authcode|verifycode|securitycode|backupcode|recoverycode|accesscode|confirmationcode|creditcard|debitcard|cardnumber|ccnumber|cccsc|cccvv|cccvc|ccexp|socialsecurity|residentregistration|jumin|apikey|accesskey|secretkey|privatekey|signingkey|encryptionkey|masterkey|recoverykey|sessionkey|sshkey|pgpkey|gpgkey|licensekey|authkey|clientkey|twofactor|multifactor|token)|^(?:pin(?:code|num|number|no|digit|digits|input|field|pad|entry|val|value|check|verify|confirm|reset|change|auth|login|pass|pw|pwd)|(?:user|card|atm|bank|sim|pay|payment|wallet|device|screen|lock|unlock|login|auth|security|account|member|new|old|cur|current|confirm|retype|verify|enter|input|my|secret|pass|easy|simple|transfer|withdraw|debit|credit|checkout)pin|(?:otp|totp|hotp)(?:code|num|number|no|digit|digits|input|field|val|value|check|verify|confirm|token|key|secret|pass|pin|auth|login)|(?:user|email|mail|sms|phone|mobile|login|auth|verify|confirm|enter|input|my|one|app|bank|pay|payment|card|security|mfa)(?:otp|totp|hotp)|mfa(?:code|num|number|input|field|token|key|secret|verify|confirm|auth|login|pin|otp)|(?:user|login|auth|verify|enter|input|my|account|security)mfa|(?:credit|debit|payment|pay|bank|user|my)?cardno|(?:card|cc|credit|debit|payment|pay|bank|user|my|sec|security)?(?:cvv|cvc|csc)(?:code|num|number|no|input|field|val|value)?|(?:user|my|tax|employee|applicant|member|customer|patient|spouse|primary|secondary|last)?ssn(?:num|number|no|code|id|input|field|last|digits|digit|part|prefix|suffix|confirm|verify)?|[a-z]*secrets?|secret(?:key|keys|code|codes|token|tokens|val|value|word|phrase|question|answer|input|field|id|num|number|pin|pass|pwd))$/;

// Korean sensitive field descriptors (allows optional whitespace; avoids '암호화' encryption labels and '핀 고정'/'핀보드').
const SENSITIVE_KO_FIELD_RE = /비밀\s*(?:번호|키)|패스워드|암호(?!화)|시크릿|인증\s*(?:코드|번호|토큰)|보안\s*(?:코드|번호|키)|주민\s*(?:등록\s*)?번호|외국인\s*등록\s*번호|신용\s*카드|카드\s*번호|계좌\s*번호|핀\s*(?:번호|코드)|(?:결제|간편|카드|계좌|출금|이체)\s*핀|일회용\s*(?:번호|코드|비밀\s*번호|암호|패스워드)|여권\s*번호/u;

const SENSITIVE_AUTOCOMPLETE_RE = /\b(current-password|new-password|one-time-code|password|cc-[a-z0-9-]+)\b/i;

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
  /^(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}$/i,
  /^sk-[A-Za-z0-9_-]{12,}$/,
  /^gh[pousr]_[A-Za-z0-9]{16,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^AIza[0-9A-Za-z_-]{20,}$/,
  /^ya29\.[A-Za-z0-9._-]{16,}$/,
  /^1\/\/0[A-Za-z0-9._-]{20,}$/,
  /^(?:AKIA|ASIA)[0-9A-Z]{16}$/,
  /^xox[baprs]-[A-Za-z0-9-]{10,}$/,
  /^[A-Fa-f0-9]{32,}$/,
];

const BIDI_AND_INVIS_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const KO_SECRET_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀\s*번호|패스워드|비번|암호(?!화)|시크릿(?:\s*키)?|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|비밀\s*키|보안\s*키)([ \t]*[:=][ \t]*)(?:"(?!\[REDACTED\])[^"\r\n]+"|'(?!\[REDACTED\])[^'\r\n]+'|(?!\[REDACTED\])[^\s"',;&)}\]]+)/giu;

function sliceUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const code = str.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function stripUnsafeChars(str) {
  return str
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(BIDI_AND_INVIS_RE, '')
    .replace(LONE_SURROGATE_RE, '');
}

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

function safeCoerceString(raw) {
  if (typeof raw === 'string') return raw;
  if (raw === null || raw === undefined) return '';
  try { return String(raw); } catch { return ''; }
}

/**
 * Sanitizes a URL (Lane P6S-b / TLREDACT2):
 * - http(s) and other non-file schemes: keeps ONLY origin + path with token-shaped segments masked;
 *   userinfo, query, and fragment are dropped (`queryRedacted: true` says something was dropped).
 * - file:// local files: NEVER keeps 'file://', directory path, or filename; returns only a
 *   local-file marker with optional safe extension (`[local-file:.html]` or `[local-file]`),
 *   `origin: 'local-file'`, `path: null`, `pathRedacted: true`.
 * - data: payloads are masked; length is capped.
 */
export function sanitizeUrl(rawUrl, maxChars = TIMELINE_LIMITS.urlMaxChars, _depth = 0) {
  if (typeof rawUrl !== 'string') {
    return { url: '', origin: null, path: null, queryRedacted: false };
  }
  const input = stripUnsafeChars(rawUrl).trim();
  if (!input) {
    return { url: '', origin: null, path: null, queryRedacted: false };
  }
  if (LOCAL_FILE_TOKEN_RE.test(input)) {
    return {
      url: input,
      origin: LOCAL_FILE_ORIGIN,
      path: null,
      queryRedacted: false,
      pathRedacted: true,
    };
  }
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
  const unsafeScript = /^(javascript|vbscript):/i.exec(input);
  if (unsafeScript) {
    const scheme = unsafeScript[1].toLowerCase();
    return {
      url: `${scheme}:${REDACTED_VALUE}`,
      origin: `${scheme}:`,
      path: null,
      queryRedacted: true,
    };
  }
  const wrappedScheme = _depth < 4 ? /^(blob|view-source|jar):/i.exec(input) : null;
  if (wrappedScheme) {
    const prefix = wrappedScheme[1].toLowerCase();
    const inner = sanitizeUrl(input.slice(wrappedScheme[0].length), Math.max(16, maxChars - wrappedScheme[0].length), _depth + 1);
    return {
      url: `${prefix}:${inner.url}`,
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
    if (/^file:/i.test(input)) {
      const qIdx = input.search(/[?#]/);
      const queryRedacted = qIdx !== -1;
      const stripped = (qIdx === -1 ? input : input.slice(0, qIdx)).replace(/^file:(?:\/\/)?/i, '');
      return {
        url: formatLocalFileUrl(stripped),
        origin: LOCAL_FILE_ORIGIN,
        path: null,
        queryRedacted,
        pathRedacted: true,
      };
    }
    const startsWithScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input);
    let fallback = input;
    let stripped = false;
    if (startsWithScheme) {
      fallback = fallback.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^\s/"'<>?#]+@/i, '$1');
      const qIdx = fallback.search(/[?#]/);
      if (qIdx !== -1) fallback = fallback.slice(0, qIdx);
      stripped = fallback !== input;
    }
    const { text, redacted } = sanitizeText(fallback, { maxChars, _skipUrlPattern: startsWithScheme });
    return { url: text, origin: null, path: null, queryRedacted: stripped || redacted };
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
  if (isFile) {
    return {
      url: formatLocalFileUrl(parsed.pathname || '/'),
      origin: LOCAL_FILE_ORIGIN,
      path: null,
      queryRedacted,
      pathRedacted: true,
    };
  }
  const masked = maskUrlPath(parsed.pathname || '/', { isFile: false });
  const pathRedacted = masked.redacted;
  const origin = parsed.origin && parsed.origin !== 'null' ? parsed.origin : `${parsed.protocol}//${parsed.host}`;
  const base = `${origin}${masked.path}`;
  let out = base;
  if (out.length > maxChars) {
    out = `${out.slice(0, Math.max(16, maxChars - 1))}…`;
  }
  return {
    url: out,
    origin,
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
const LOCAL_FILE_EXT_RE = /^\.(?=[A-Za-z0-9]{1,8}$)(?=.*[A-Za-z])[A-Za-z0-9]+$/;
const LOCAL_FILE_TOKEN_RE = /^\[local-file(?::\.[a-z0-9]{1,8})?\]$/;

function extractLocalFileExtension(pathname) {
  let path = typeof pathname === 'string' && pathname ? pathname : '/';
  const homeMatch = HOME_DIR_RE.exec(path) || WIN_HOME_DIR_RE.exec(path);
  if (homeMatch) {
    path = path.slice(homeMatch[0].length) || '/';
  }
  if (path.endsWith('/') || WIN_DRIVE_ONLY_RE.test(path)) return null;
  const rawParts = path.split('/').filter(Boolean);
  if (rawParts.length === 0) return null;
  let decoded = rawParts[rawParts.length - 1];
  try { decoded = decodeURIComponent(decoded); } catch {}
  if (decoded.includes('/') || decoded.includes('\\')) {
    const split = decoded.split(/[/\\]+/).filter(Boolean);
    if (decoded.endsWith('/') || decoded.endsWith('\\') || split.length === 0) return null;
    decoded = split[split.length - 1];
  }
  if (WIN_DRIVE_ONLY_RE.test(decoded)) return null;
  // Strip optional trailing :line or :line:col (e.g. from stack traces embedded in text)
  decoded = decoded.replace(/:\d+(?::\d+)?$/, '');
  const dotIdx = decoded.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const ext = decoded.slice(dotIdx);
  if (!LOCAL_FILE_EXT_RE.test(ext)) return null;
  return ext.toLowerCase();
}

/**
 * 임시 이름 (Lane TLREDACT2): formats a local file path into a privacy-safe descriptor
 * keeping only a local-file marker and optional safe extension (`[local-file:.html]` or `[local-file]`).
 */
export function formatLocalFileUrl(pathname) {
  const ext = extractLocalFileExtension(pathname);
  return ext ? `[local-file:${ext}]` : '[local-file]';
}

/**
 * Masks token-shaped path segments. For file:// URLs (isFile: true), strips all directories,
 * filenames, and scheme info, returning only the local-file marker + optional safe extension.
 * Idempotent: an already-masked segment stays `[REDACTED]` (never percent-encoded).
 */
export function maskUrlPath(pathname, { isFile = false } = {}) {
  let path = typeof pathname === 'string' && pathname ? pathname : '/';
  let redacted = false;
  if (isFile) {
    return { path: formatLocalFileUrl(path), redacted: true };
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
  const entries = [];
  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length && i < 128; i++) {
      try {
        const item = headers[i];
        if (item && typeof item === 'object') entries.push([item.name ?? item[0], item.value ?? item[1]]);
      } catch {}
    }
  } else if (typeof headers === 'object') {
    let keys = [];
    try { keys = Object.keys(headers); } catch {}
    for (let i = 0; i < keys.length && i < 128; i++) {
      const k = keys[i];
      try { entries.push([k, headers[k]]); } catch {}
    }
  }
  for (const [rawName, rawValue] of entries) {
    if (typeof rawName !== 'string' || !rawName) continue;
    const name = rawName.trim().toLowerCase();
    if (SENSITIVE_HEADER_RE.test(name)) continue;
    if (!SAFE_METADATA_HEADERS.has(name)) continue;
    const value = stripUnsafeChars(safeCoerceString(rawValue)).trim().slice(0, 160);
    if (value) out[name] = value;
  }
  return out;
}

// 임시 이름 (Lane TLOBJ3): explicit boundary scanner for embedded file:// (and blob:/view-source:/jar:file://)
// URLs inside free text. Boundary rules:
//   1) Immediately quoted/angle-bracketed ("file://...", 'file://...', <file://...>) extends to the matching
//      closing delimiter (unless interrupted by another URL scheme or newline).
//   2) Unquoted: bare file:// or file:/// stops immediately; balanced (...) inside a path/filename (e.g. a(1).txt,
//      a (1).txt) stays inside the match while unmatched ) ends it; across spaces within the same clause (stopping
//      at quotes/brackets/comma-or-semicolon before space, closer or end/unmatched )/another URL scheme), consumes subsequent path-separator (/ or \)
//      segments and, before any extension/query/fragment/:line terminator, a subsequent extension-bearing filename
//      token (at parenDepth 0). Trailing sentence punctuation stays outside [local-file...].
const EMBEDDED_FILE_PREFIX_RE = /(?:\b(?:blob|view-source|jar):)?\bfile:\/\//gi;
const EMBEDDED_ANY_SCHEME_RE = /^(?:(?:blob|view-source|jar):)?[a-z][a-z0-9+.-]*:\/\//i;
const EMBEDDED_FILE_HARD_STOP_RE = /[\s"'<>\]}]/; // R8-M1: ';' is no longer a hard stop; like ',' it stops only before whitespace/closer/end
const EMBEDDED_FILE_TRAIL_PUNCT_RE = /(?:[,.;!?]+|:(?!\d))+$/;
const EMBEDDED_FILE_MAX_LOOKAHEAD_TOKENS = 6;

function tokenEndsWithFileExt(rawToken) {
  if (!rawToken) return false;
  let s = rawToken.replace(EMBEDDED_FILE_TRAIL_PUNCT_RE, '');
  const qIdx = s.search(/[?#]/);
  if (qIdx !== -1) s = s.slice(0, qIdx);
  s = s.replace(/:\d+(?::\d+)?$/, '');
  if (!s || s.endsWith('/') || s.endsWith('\\')) return false;
  const slashIdx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  const base = slashIdx === -1 ? s : s.slice(slashIdx + 1);
  if (!base) return false;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return false;
  return LOCAL_FILE_EXT_RE.test(base.slice(dotIdx));
}

function filePathSpanLooksComplete(pathPart) {
  if (!pathPart) return false;
  if (/[?#]/.test(pathPart)) return true;
  if (/:\d+(?::\d+)?$/.test(pathPart)) return true;
  if (pathPart.endsWith('/') || pathPart.endsWith('\\')) return true;
  return tokenEndsWithFileExt(pathPart);
}

function scanEmbeddedFileToken(str, startPos, initialParenDepth) {
  let i = startPos;
  let parenDepth = initialParenDepth;
  let hitHardDelimiter = false;
  while (i < str.length) {
    const ch = str[i];
    if (EMBEDDED_FILE_HARD_STOP_RE.test(ch)) {
      if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') hitHardDelimiter = true;
      break;
    }
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) {
        parenDepth -= 1;
        i += 1;
        continue;
      }
      hitHardDelimiter = true;
      break;
    }
    if ((ch === ',' || ch === ';') && (i + 1 >= str.length || /[\s)\]}]/.test(str[i + 1]))) {
      hitHardDelimiter = true;
      break;
    }
    i += 1;
  }
  const text = str.slice(startPos, i);
  const hasSlash = (text.includes('/') || text.includes('\\')) && text !== '/' && text !== '\\';
  const hasExt = parenDepth === 0 && tokenEndsWithFileExt(text);
  const endsClause = hitHardDelimiter || /[,.;!?]$/.test(text);
  return { start: startPos, end: i, text, parenDepth, hitHardDelimiter, endsClause, hasSlash, hasExt };
}

function findQuotedEmbeddedFileEnd(str, prefixEnd, closeChar) {
  let i = prefixEnd;
  while (i < str.length) {
    const ch = str[i];
    if (ch === closeChar) return i;
    if (ch === '\r' || ch === '\n') return -1;
    if (ch === ' ' && EMBEDDED_ANY_SCHEME_RE.test(str.slice(i + 1))) return -1;
    i += 1;
  }
  return -1;
}

function redactEmbeddedFileUrls(str) {
  if (!/file:\/\//i.test(str)) return str;
  EMBEDDED_FILE_PREFIX_RE.lastIndex = 0;
  let out = '';
  let lastIndex = 0;
  let match;
  while ((match = EMBEDDED_FILE_PREFIX_RE.exec(str)) !== null) {
    const start = match.index;
    const prefixEnd = start + match[0].length;
    if (start < lastIndex) continue;

    let end = -1;
    let isQuoted = false;
    const prevChar = start > 0 ? str[start - 1] : '';
    const closeChar = prevChar === '"' ? '"' : prevChar === "'" ? "'" : prevChar === '<' ? '>' : '';
    if (closeChar) {
      const quotedEnd = findQuotedEmbeddedFileEnd(str, prefixEnd, closeChar);
      if (quotedEnd >= prefixEnd) {
        end = quotedEnd;
        isQuoted = true;
      }
    }

    if (end === -1) {
      const first = scanEmbeddedFileToken(str, prefixEnd, 0);
      end = first.end;
      let parenDepth = first.parenDepth;
      // Bare file:// or file:/// never consumes following prose across spaces.
      if (first.text && first.text !== '/') {
        let hitClauseEnd = first.endsClause;
        while (!hitClauseEnd && end < str.length && str[end] === ' ') {
          const currentPath = str.slice(prefixEnd, end);
          const alreadyComplete = filePathSpanLooksComplete(currentPath);
          const hasQueryOrLine = /[?#]/.test(currentPath) || /:\d+(?::\d+)?$/.test(currentPath);

          let cursor = end;
          let depth = parenDepth;
          const lookahead = [];
          while (lookahead.length < EMBEDDED_FILE_MAX_LOOKAHEAD_TOKENS && cursor < str.length && str[cursor] === ' ') {
            while (cursor < str.length && str[cursor] === ' ') cursor += 1;
            if (cursor >= str.length) break;
            if (EMBEDDED_ANY_SCHEME_RE.test(str.slice(cursor))) break;
            const tok = scanEmbeddedFileToken(str, cursor, depth);
            if (!tok.text) break;
            lookahead.push(tok);
            depth = tok.parenDepth;
            cursor = tok.end;
            if (tok.endsClause) break;
          }
          if (!lookahead.length) break;

          // If already terminated by an extension, only continue when the immediate next token continues a directory path.
          if (alreadyComplete) {
            if (!hasQueryOrLine && !currentPath.endsWith('/') && !currentPath.endsWith('\\') && lookahead[0].hasSlash) {
              end = lookahead[0].end;
              parenDepth = lookahead[0].parenDepth;
              hitClauseEnd = lookahead[0].endsClause;
              continue;
            }
            break;
          }

          const slashIdx = lookahead.findIndex(tok => tok.hasSlash);
          if (slashIdx !== -1) {
            end = lookahead[slashIdx].end;
            parenDepth = lookahead[slashIdx].parenDepth;
            hitClauseEnd = lookahead[slashIdx].endsClause;
            continue;
          }

          const extIdx = lookahead.findIndex(tok => tok.hasExt);
          if (extIdx !== -1) {
            end = lookahead[extIdx].end;
            parenDepth = lookahead[extIdx].parenDepth;
            break;
          }

          break;
        }
      }
    }

    const rawMatch = str.slice(start, end);
    const trailMatch = isQuoted ? null : EMBEDDED_FILE_TRAIL_PUNCT_RE.exec(rawMatch);
    const trail = trailMatch ? trailMatch[0] : '';
    const core = trail ? rawMatch.slice(0, -trail.length) : rawMatch;
    out += str.slice(lastIndex, start) + sanitizeUrl(core).url + trail;
    lastIndex = end;
    EMBEDDED_FILE_PREFIX_RE.lastIndex = end;
  }
  return lastIndex === 0 ? str : out + str.slice(lastIndex);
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
    re: /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b|(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])/g,
    replace: () => REDACTED_VALUE,
  },
  // URLs embedded inside text (http/https and DB/remote schemes): origin + masked path only,
  // so userinfo (user:password@), query, and fragment never survive.
  {
    isUrlPattern: true,
    re: /\b(?:https?|wss?|ftp|sftp|ssh|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|jdbc:[a-z0-9]+):\/\/[^\s"'<>]+/gi,
    replace: match => {
      const jdbc = /^jdbc:/i.test(match);
      const cleaned = sanitizeUrl(jdbc ? match.slice(5) : match).url;
      return jdbc ? `jdbc:${cleaned}` : cleaned;
    },
  },
  // Embedded data: URLs in free text
  {
    re: /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*,[^\s"'<>]+/gi,
    replace: match => sanitizeUrl(match).url,
  },
  // Any remaining scheme://user:password@ credentials
  {
    re: /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:"'<>]+:[^\s/@"'<>]+@/gi,
    replace: (_, scheme) => `${scheme}${REDACTED_VALUE}@`,
  },
  // DB CLI inline password flag (mysql/mariadb/mysqldump -p<secret> or -p'<secret>' / -p"<secret>")
  {
    re: /(\b(?:mysql|mariadb|mysqldump)\b[^\n]{0,200}?\s-p)(?:(["'])(?!\[REDACTED\])([^"'\r\n]+)\2|(?!\[REDACTED\])([^\s"']+))/gi,
    replace: (_, prefix, quote) => (quote ? `${prefix}${quote}${REDACTED_VALUE}${quote}` : `${prefix}${REDACTED_VALUE}`),
  },
  // CLI flags carrying secrets (--password xx, --password "xx", --token=xx)
  {
    re: /(--(?:password|passwd|pass|token|secret|api-key|apikey|auth-token|access-key|secret-key|private-key)(?:\s+|=))(?:(["'])(?!\[REDACTED\])([^"'\r\n]+)\2|(?!\[REDACTED\])([^\s"']+))/gi,
    replace: (_, prefix, quote) => (quote ? `${prefix}${quote}${REDACTED_VALUE}${quote}` : `${prefix}${REDACTED_VALUE}`),
  },
  // Compound env/config keys (DB_PASSWORD=, PGPASSWORD=, aws_secret_access_key =, MYSQL_PWD=, GITHUB_TOKEN:)
  {
    re: /((?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,64}?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_.-]{0,64}["']?[ \t]*[:=][ \t]*)(?:(["'])(?!\[REDACTED\])([^"'\r\n]{2,})\2|(["']?)(?!\[REDACTED\])([^\s"',;&)}\]]{2,})(["']?))/gi,
    replace: (_, prefix, quote, _qval, openQ, _val, closeQ) => (
      quote
        ? `${prefix}${quote}${REDACTED_VALUE}${quote}`
        : `${prefix}${openQ || ''}${REDACTED_VALUE}${closeQ || ''}`
    ),
  },
  // Sensitive key=value or "key": "value" patterns (skip already-redacted values)
  {
    re: /(\b(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token|secret|password|passwd|pwd|auth(?:orization)?|session(?:[_-]?id)?|cookie|set-cookie|otp|totp|auth[_-]?code|code|jwt|bearer|client[_-]?secret)\b["']?[ \t]*[:=][ \t]*)(?:(["'])(?!\[REDACTED\])([^"'\r\n]{3,})\2|(["']?)(?!\[REDACTED\])([^\s"',;&)}\]]{3,})(["']?))/gi,
    replace: (_, prefix, quote, _qval, openQ, _val, closeQ) => (
      quote
        ? `${prefix}${quote}${REDACTED_VALUE}${quote}`
        : `${prefix}${openQ || ''}${REDACTED_VALUE}${closeQ || ''}`
    ),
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
export function sanitizeText(raw, opts) {
  const { maxChars = TIMELINE_LIMITS.consoleMaxChars, _skipUrlPattern = false } = opts && typeof opts === 'object' ? opts : {};
  let str = safeCoerceString(raw);
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : TIMELINE_LIMITS.consoleMaxChars;
  let truncated = false;
  // Bound regex work. Anything cut here lies far beyond the output limit, so a secret split by
  // this cut is truncated away below and never shown in part.
  const workCap = Math.max(limit * 4, 4096);
  if (str.length > workCap) {
    str = sliceUtf16Safe(str, workCap);
    truncated = true;
  }
  let redacted = false;
  // Strip non-whitespace control chars, BiDi overrides, and lone surrogates BEFORE secret/PEM matching
  // so injected control chars cannot split PEM headers or tokens and get stripped afterward.
  str = stripUnsafeChars(str);
  // Multi-line blocks first (before newlines are folded).
  str = str.replace(PRIVATE_KEY_BLOCK_RE, () => {
    redacted = true;
    return REDACTED_VALUE;
  });
  // Normalize whitespace control chars so JSONL stays single-line readable
  str = str.replace(/[\r\n\t]+/g, ' ');
  // Local file:// (and blob:/view-source:/jar:file://) URLs embedded inside text, including spaces & balanced parens.
  const afterFileUrls = redactEmbeddedFileUrls(str);
  if (afterFileUrls !== str) {
    redacted = true;
    str = afterFileUrls;
  }
  for (const { re, replace, isUrlPattern } of TEXT_SECRET_PATTERNS) {
    if (_skipUrlPattern && isUrlPattern) continue;
    const next = str.replace(re, (...args) => {
      const out = replace(...args);
      if (out !== args[0]) redacted = true;
      return out;
    });
    str = next;
  }
  // Redact Korean secret key-value patterns (both NFC and macOS NFD), preserving Gate 120 token counts (e.g. 13,579토큰: PG).
  if (/[\u1100-\u11ff]/.test(str)) {
    const nfc = str.normalize('NFC');
    const koNext = nfc.replace(KO_SECRET_KV_RE, (_, label, sep) => {
      redacted = true;
      return `${label}${sep}${REDACTED_VALUE}`;
    });
    if (koNext !== nfc) str = koNext;
  } else {
    str = str.replace(KO_SECRET_KV_RE, (_, label, sep) => {
      redacted = true;
      return `${label}${sep}${REDACTED_VALUE}`;
    });
  }
  if (str.length > limit) {
    str = `${sliceUtf16Safe(str, Math.max(1, limit - 1))}…`;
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
export function createLineRedactionBuffer(opts) {
  const {
    onLine,
    maxChars = TIMELINE_LIMITS.consoleMaxChars,
    maxPendingChars = TIMELINE_LIMITS.pendingLineMaxChars,
  } = opts && typeof opts === 'object' ? opts : {};
  const safeMaxChars = Number.isFinite(maxChars) && maxChars >= 1 ? Math.floor(maxChars) : TIMELINE_LIMITS.consoleMaxChars;
  const safeMaxPending = Number.isFinite(maxPendingChars) && maxPendingChars >= 1
    ? Math.floor(maxPendingChars)
    : TIMELINE_LIMITS.pendingLineMaxChars;
  let pending = '';
  let inPrivateKey = false;
  const emit = typeof onLine === 'function' ? onLine : () => {};

  function emitLine(rawLine) {
    const line = stripUnsafeChars(safeCoerceString(rawLine));
    if (inPrivateKey) {
      if (PRIVATE_KEY_END_RE.test(line)) inPrivateKey = false;
      emit({ text: REDACTED_VALUE, redacted: true, truncated: false });
      return;
    }
    if (PRIVATE_KEY_BEGIN_RE.test(line) && !PRIVATE_KEY_END_RE.test(line)) {
      inPrivateKey = true;
      const before = line.slice(0, line.search(PRIVATE_KEY_BEGIN_RE));
      const head = before ? sanitizeText(before, { maxChars: safeMaxChars }).text : '';
      emit({ text: `${head}${REDACTED_VALUE}`, redacted: true, truncated: false });
      return;
    }
    emit(sanitizeText(line, { maxChars: safeMaxChars }));
  }

  return {
    push(chunk) {
      const text = safeCoerceString(chunk);
      if (!text) return;
      pending += text;
      let nl = pending.search(/\r?\n/);
      while (nl !== -1) {
        const line = pending.slice(0, nl);
        pending = pending.slice(pending[nl] === '\r' ? nl + 2 : nl + 1);
        emitLine(line);
        nl = pending.search(/\r?\n/);
      }
      while (pending.length > safeMaxPending) {
        const window = pending.slice(0, safeMaxPending);
        const cut = Math.max(window.lastIndexOf(' '), window.lastIndexOf('\t'));
        const at = cut > 0 ? cut + 1 : safeMaxPending;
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
 * 임시 이름 (Lane TLREDACT2): builds privacy-safe payload for a browser `console` timeline event.
 * By default (`includeConsoleText !== true`), console body text is omitted and only metadata
 * (level, textLength, truncated, sanitized filename, lineNumber, columnNumber, attribution) is kept.
 * When `includeConsoleText === true` (opt-in debug flag), redacted & truncated `text` is included.
 */
export function buildConsoleEventData({
  level = 'log',
  args = [],
  filename = '',
  lineNumber = null,
  columnNumber = null,
  attribution = null,
  includeConsoleText = false,
  maxChars = TIMELINE_LIMITS.consoleMaxChars,
} = {}) {
  const formatted = sanitizeConsoleArgs(args, { maxChars });
  const safeFile = safeCoerceString(filename);
  const fileInfo = safeFile ? sanitizeUrl(safeFile, 256) : null;
  const line = parseFiniteInt(lineNumber);
  const col = parseFiniteInt(columnNumber);
  return {
    level: (safeCoerceString(level) || 'log').slice(0, 24),
    ...(includeConsoleText === true ? { text: formatted.text, redacted: formatted.redacted } : {}),
    textLength: formatted.text.length,
    truncated: formatted.truncated,
    ...(fileInfo?.url ? { filename: fileInfo.url } : {}),
    ...(line !== null ? { lineNumber: line } : {}),
    ...(col !== null ? { columnNumber: col } : {}),
    ...(attribution ? { attribution } : {}),
  };
}

/**
 * 임시 이름 (Lane TLREDACT2): builds privacy-safe payload for a browser `js.error` timeline event.
 * By default (`includeConsoleText !== true`), error message text is omitted and only metadata
 * (level, textLength, truncated, sanitized filename, lineNumber, columnNumber, stack, attribution) is kept.
 * When `includeConsoleText === true` (opt-in debug flag), redacted & truncated `message` is included.
 */
export function buildJsErrorEventData({
  level = 'error',
  message = '',
  filename = '',
  lineNumber = null,
  columnNumber = null,
  stack = [],
  attribution = null,
  includeConsoleText = false,
  maxChars = TIMELINE_LIMITS.errorMaxChars,
} = {}) {
  const sanitized = sanitizeText(safeCoerceString(message), { maxChars });
  const safeFile = safeCoerceString(filename);
  const fileInfo = safeFile ? sanitizeUrl(safeFile, 256) : null;
  const line = parseFiniteInt(lineNumber);
  const col = parseFiniteInt(columnNumber);
  const frames = Array.isArray(stack) && stack.length
    ? normalizeStackFrames(stack, TIMELINE_LIMITS.stackMaxFrames)
    : [];
  return {
    level: (safeCoerceString(level) || 'error').slice(0, 24),
    ...(includeConsoleText === true ? { message: sanitized.text, redacted: sanitized.redacted } : {}),
    textLength: sanitized.text.length,
    truncated: sanitized.truncated,
    ...(fileInfo?.url ? { filename: fileInfo.url } : {}),
    ...(line !== null ? { lineNumber: line } : {}),
    ...(col !== null ? { columnNumber: col } : {}),
    ...(frames.length ? { stack: frames } : {}),
    ...(attribution ? { attribution } : {}),
  };
}

/**
 * 임시 이름 (Lane TLPIN): splits a DOM field identifier/label into lowercase tokens along
 * camelCase/acronym, underscore, hyphen/punctuation, digit, and ASCII/non-ASCII script boundaries.
 */
export function tokenizeFieldIdentifier(raw) {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let text = trimmed.length > SENSITIVE_FIELD_MAX_CHARS
    ? trimmed.slice(0, SENSITIVE_FIELD_MAX_CHARS)
    : trimmed;
  try {
    text = text.normalize('NFKC');
  } catch {}
  text = text
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([^\x00-\x7F])/g, '$1 $2')
    .replace(/([^\x00-\x7F])([A-Za-z0-9])/g, '$1 $2')
    .toLowerCase();
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function isSensitiveFieldText(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const bounded = trimmed.length > SENSITIVE_FIELD_MAX_CHARS
    ? trimmed.slice(0, SENSITIVE_FIELD_MAX_CHARS)
    : trimmed;
  let normalized = bounded;
  try { normalized = bounded.normalize('NFC'); } catch {}
  if (SENSITIVE_KO_FIELD_RE.test(normalized)) return true;
  const tokens = tokenizeFieldIdentifier(normalized);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (SENSITIVE_EXACT_TOKENS.has(tok)) return true;
    if (SENSITIVE_COMPOUND_TOKEN_RE.test(tok)) return true;
    if (i + 1 < tokens.length) {
      const next = tokens[i + 1];
      if (tok === '2' && TWO_FA_FOLLOW_RE.test(next)) return true;
      if (SENSITIVE_TOKEN_PAIRS.has(`${tok} ${next}`)) return true;
    }
  }
  return false;
}

/**
 * Classifies whether a DOM input/element is sensitive (password, OTP, PIN, payment card, SSN/주민번호, API key, etc.).
 */
export function isSensitiveElementInfo(info = {}) {
  if (!info || typeof info !== 'object') return false;
  try {
    const inputType = safeCoerceString(info.inputType || info.type).toLowerCase();
    if (inputType === 'password') return true;
    if (info.sensitiveAttr === true || info.privateAttr === true) return true;
    const autocomplete = safeCoerceString(info.autocomplete).toLowerCase();
    if (SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) return true;
    const fields = [
      info.autocomplete,
      info.name,
      info.id,
      info.ariaLabel,
      info['aria-label'],
      info.placeholder,
      info.label,
    ];
    for (const field of fields) {
      if (isSensitiveFieldText(field)) return true;
    }
    return false;
  } catch {
    return true; // Fail closed when inspecting element metadata throws.
  }
}

/**
 * Produces a privacy-safe descriptor of a touched DOM element.
 * Never includes input values (especially password / OTP / auth-code values).
 */
export function describeTouchedElement(rawInfo = {}, eventType = 'click') {
  const info = rawInfo && typeof rawInfo === 'object' ? rawInfo : {};
  const sensitiveField = isSensitiveElementInfo(info);
  const safeProp = (key) => {
    try { return info[key]; } catch { return undefined; }
  };
  const cleanMeta = (val, max) => {
    if (typeof val !== 'string') return null;
    const cleaned = stripUnsafeChars(val).replace(/[\r\n\t]+/g, ' ').trim();
    return cleaned ? sliceUtf16Safe(cleaned, max) : null;
  };
  const tag = (stripUnsafeChars(safeCoerceString(safeProp('tag') || safeProp('tagName'))) || 'unknown').toLowerCase().slice(0, 32);
  const id = cleanMeta(safeProp('id'), 64);
  const role = cleanMeta(safeProp('role'), 40);
  const name = cleanMeta(safeProp('name'), 64);
  const rawInputType = safeProp('inputType');
  const inputType = typeof rawInputType === 'string' && rawInputType.trim()
    ? stripUnsafeChars(rawInputType).trim().toLowerCase().slice(0, 32)
    : null;
  let label = null;
  const rawLabel = safeProp('label');
  if (!sensitiveField && typeof rawLabel === 'string' && rawLabel.trim()) {
    label = sanitizeText(rawLabel.trim(), { maxChars: TIMELINE_LIMITS.labelMaxChars }).text;
  }
  const rawKey = safeProp('key');
  const safeKey = typeof rawKey === 'string' && rawKey
    ? (sensitiveField ? '[REDACTED]' : (/^(Enter|Escape|Tab|Backspace|Delete|Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|F[1-9]|F1[0-2])$/.test(rawKey) ? rawKey : '[key]'))
    : null;
  const selectorHint = id ? `${tag}#${id}` : name ? `${tag}[name="${name}"]` : role ? `${tag}[role="${role}"]` : tag;
  return {
    eventType: (stripUnsafeChars(safeCoerceString(eventType)) || 'click').slice(0, 24),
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
export function createKeyInputCoalescer(opts) {
  const rawGap = opts && typeof opts === 'object' ? opts.burstGapMs : TYPING_BURST_GAP_MS;
  const burstGapMs = Number.isFinite(rawGap) && rawGap >= 0 ? rawGap : TYPING_BURST_GAP_MS;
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
    const rawFile = safeCoerceString(frame?.filename || frame?.source);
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
 * stays 'https://duckduckgo.com'; 'file://' normalizes to 'local-file'), while still stripping any
 * embedded credentials/path/query or redacting non-URL secret text as defense-in-depth.
 */
function sanitizeOriginValue(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    trimmed === LOCAL_FILE_ORIGIN ||
    trimmed === 'file://' ||
    /^file:/i.test(trimmed) ||
    LOCAL_FILE_TOKEN_RE.test(trimmed)
  ) {
    return LOCAL_FILE_ORIGIN;
  }
  if (trimmed === 'data:' || /^data:/i.test(trimmed)) return 'data:';
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin && parsed.origin !== 'null') {
      return parsed.origin.slice(0, TIMELINE_LIMITS.dataStringMaxChars);
    }
  } catch {}
  return sanitizeText(trimmed, { maxChars: TIMELINE_LIMITS.dataStringMaxChars }).text;
}

const URL_DATA_KEYS = new Set(['url', 'filename', 'href', 'uri', 'sourceurl', 'sourcename']);
// 임시 이름 (Lane TLOBJ3): keys stripped recursively from console / js.error payloads when includeConsoleText !== true.
const CONSOLE_BODY_DATA_KEYS = new Set(['text', 'message', 'args', 'arguments']);

function isConsoleTextKind(kind) {
  if (typeof kind !== 'string') return false;
  return kind === 'console' || kind === 'js.error' || kind.startsWith('console.') || kind.startsWith('js.error.');
}

function stripConsoleBodyValues(value, depth = 0) {
  if (depth > 6 || !value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) stripConsoleBodyValues(item, depth + 1);
    return;
  }
  for (const key of Object.keys(value)) {
    const normKey = key.replace(/[_-]/g, '').toLowerCase();
    if (CONSOLE_BODY_DATA_KEYS.has(normKey)) {
      if (depth === 0 && (normKey === 'text' || normKey === 'message') && typeof value[key] === 'string' && typeof value.textLength !== 'number') {
        value.textLength = value[key].length;
      }
      delete value[key];
      continue;
    }
    stripConsoleBodyValues(value[key], depth + 1);
  }
}

function sanitizeDataValue(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  }
  // Lane P6S-b / TLREDACT2: every string is sanitized again here, so events arriving through the bridge
  // ingest route (chrome/content collected) get the same redaction as locally built ones.
  if (typeof value === 'string') {
    if (/^(?:(?:blob|view-source|jar):)?file:/i.test(value.trim())) {
      return sanitizeUrl(value, TIMELINE_LIMITS.dataStringMaxChars).url;
    }
    return sanitizeText(value, { maxChars: TIMELINE_LIMITS.dataStringMaxChars }).text;
  }
  if (Array.isArray(value)) {
    const out = [];
    let len = 0;
    try { len = Math.min(value.length, 32); } catch { return []; }
    for (let i = 0; i < len; i++) {
      try { out.push(sanitizeDataValue(value[i], depth + 1)); } catch { out.push(null); }
    }
    return out;
  }
  if (typeof value === 'object') {
    const out = {};
    let isLocalFileObj = false;
    let count = 0;
    let keys = [];
    try { keys = Object.keys(value); } catch { return out; }
    for (let i = 0; i < keys.length; i++) {
      if (count >= 40) break;
      const k = keys[i];
      if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue;
      let v;
      try { v = value[k]; } catch { continue; }
      if (v === undefined) continue;
      const normKey = k.replace(/[_-]/g, '').toLowerCase();
      if (FORBIDDEN_DATA_KEYS.has(normKey)) continue;
      if (normKey === 'headers' || normKey === 'requestheaders' || normKey === 'responseheaders') {
        out[k] = sanitizeHeaders(v);
      } else if (normKey === 'origin' && typeof v === 'string') {
        const cleanedOrigin = sanitizeOriginValue(v);
        if (cleanedOrigin === LOCAL_FILE_ORIGIN) isLocalFileObj = true;
        out[k] = cleanedOrigin;
      } else if (URL_DATA_KEYS.has(normKey) && typeof v === 'string' && /^(?:(?:blob|view-source|jar):)?file:/i.test(v.trim())) {
        isLocalFileObj = true;
        out[k] = sanitizeUrl(v, TIMELINE_LIMITS.dataStringMaxChars).url;
      } else {
        out[k] = sanitizeDataValue(v, depth + 1);
      }
      count++;
    }
    if (isLocalFileObj && Object.hasOwn(out, 'path')) {
      out.path = null;
    }
    return out;
  }
  return safeCoerceString(value).slice(0, 120);
}

/**
 * Builds one schema-compliant timeline entry object:
 *   { tMs, wallMs, source, cardId, stepId?, kind, data }
 * When stepId is absent/empty, the `stepId` key is omitted (background event).
 * Defense-in-depth (Lane TLREDACT2 / TLOBJ3): strips top-level and nested `text` / `message` / `args`
 * from `console` and `js.error` entries unless `includeConsoleText === true` (opt-in debug flag, default off).
 */
export function buildTimelineEntry(opts) {
  const {
    startedAtMs,
    wallMs = Date.now(),
    source,
    cardId = null,
    stepId = undefined,
    kind,
    data = {},
    includeConsoleText = false,
  } = opts && typeof opts === 'object' ? opts : {};
  if (!VALID_SOURCES.has(source)) {
    throw new TypeError(`Invalid timeline source: ${safeCoerceString(source) || typeof source}`);
  }
  const safeWallMs = parseFiniteInt(wallMs) ?? Date.now();
  const safeStartMs = parseFiniteInt(startedAtMs) ?? safeWallMs;
  const cleanId = (val, max) => {
    if (typeof val !== 'string') return null;
    const s = stripUnsafeChars(val).replace(/[\r\n\t]+/g, ' ').trim();
    return s ? sliceUtf16Safe(s, max) : null;
  };
  const safeCardId = cleanId(cardId, TIMELINE_LIMITS.cardIdMaxChars);
  const safeStepId = cleanId(stepId, TIMELINE_LIMITS.stepIdMaxChars);
  const safeKind = cleanId(kind, 80) || 'event';
  const sanitizedData = sanitizeDataValue(data && typeof data === 'object' ? data : { value: data });
  if (isConsoleTextKind(safeKind) && includeConsoleText !== true && sanitizedData && typeof sanitizedData === 'object') {
    stripConsoleBodyValues(sanitizedData, 0);
  }
  const entry = {
    tMs: Math.round(safeWallMs - safeStartMs),
    wallMs: safeWallMs,
    source,
    cardId: safeCardId,
    ...(safeStepId ? { stepId: safeStepId } : {}),
    kind: safeKind,
    data: sanitizedData,
  };
  return entry;
}

export function formatTimelineJsonlLine(entry) {
  return `${JSON.stringify(entry)}\n`;
}
