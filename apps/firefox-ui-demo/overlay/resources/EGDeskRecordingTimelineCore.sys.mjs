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
export const TIMELINE_ACTIVE_STATES = Object.freeze(['recording', 'started']);
export const TIMELINE_STOP_STATES = Object.freeze(['stopped', 'finished', 'idle', 'failed', 'error', 'cancelled']);

export const TIMELINE_LIMITS = Object.freeze({
  consoleMaxChars: 512,
  errorMaxChars: 512,
  terminalMaxChars: 512,
  urlMaxChars: 1024,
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
const STOP_STATES = new Set(TIMELINE_STOP_STATES);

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

export function isRecordingStopState(state) {
  return typeof state === 'string' && STOP_STATES.has(state.trim().toLowerCase());
}

export function isSafeRecordingId(id) {
  return typeof id === 'string' && TIMELINE_LIMITS.recordingIdPattern.test(id) && !id.includes('..');
}

export function isSafeAbsoluteDir(dir) {
  if (typeof dir !== 'string' || !dir || dir.includes('\0')) return false;
  return dir.startsWith('/') || /^[A-Za-z]:[\\/]/.test(dir);
}

/**
 * Normalizes a P6a recording session event payload from either:
 *   - window CustomEvent('egdesk-recording-state', { detail: { state, id, startedAtMs, dir } })
 *   - bridge broadcast { type: 'recording', state, id, startedAtMs, dir }
 */
export function normalizeRecordingSessionEvent(raw, fallbackNowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const state = typeof raw.state === 'string' ? raw.state.trim().toLowerCase() : '';
  if (!state) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const dir = typeof raw.dir === 'string' ? raw.dir.trim() : '';
  const startedAtMs = Number.isFinite(Number(raw.startedAtMs))
    ? Math.round(Number(raw.startedAtMs))
    : Math.round(fallbackNowMs);
  return { state, id, dir, startedAtMs };
}

// ── Privacy & Redaction ────────────────────────────────────────────────────

const SENSITIVE_QUERY_KEY_RE = /(?:^|[_.-])(token|key|code|session|auth|secret|pass(?:word)?|pwd|jwt|bearer|cookie|sid|ssid|sig(?:nature)?|cred(?:ential)?|oauth|nonce|otp|totp|pin|csrf|xsrf|ticket|hmac|pat)(?:$|[_.-])|token|secret|apikey|api_key|passwd|password|auth|session|bearer|jwt|credential|cookie/i;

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

function sanitizeParamSegment(rawSegment) {
  let redacted = false;
  if (!rawSegment) return { value: '', redacted: false };
  const parts = rawSegment.split('&').map(part => {
    const eq = part.indexOf('=');
    if (eq === -1) {
      let decoded = part;
      try { decoded = decodeURIComponent(part); } catch {}
      if (looksLikeSecretValue(decoded)) {
        redacted = true;
        return REDACTED_VALUE;
      }
      return part;
    }
    const rawKey = part.slice(0, eq);
    const rawVal = part.slice(eq + 1);
    let key = rawKey;
    let val = rawVal;
    try { key = decodeURIComponent(rawKey); } catch {}
    try { val = decodeURIComponent(rawVal); } catch {}
    if (SENSITIVE_QUERY_KEY_RE.test(key) || looksLikeSecretValue(val)) {
      redacted = true;
      return `${rawKey}=${REDACTED_VALUE}`;
    }
    return part;
  });
  return { value: parts.join('&'), redacted };
}

/**
 * Sanitizes a URL: strips userinfo credentials, redacts sensitive query/hash params
 * (token, key, code, session, auth, etc.) and token-shaped values, masks data: payloads,
 * and caps length.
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

  const rawSearch = parsed.search ? parsed.search.slice(1) : '';
  let cleanSearch = '';
  if (rawSearch) {
    const s = sanitizeParamSegment(rawSearch);
    cleanSearch = `?${s.value}`;
    if (s.redacted) queryRedacted = true;
  }

  const rawHash = parsed.hash ? parsed.hash.slice(1) : '';
  let cleanHash = '';
  if (rawHash) {
    if (rawHash.includes('=')) {
      const h = sanitizeParamSegment(rawHash);
      cleanHash = `#${h.value}`;
      if (h.redacted) queryRedacted = true;
    } else if (looksLikeSecretValue(rawHash)) {
      cleanHash = `#${REDACTED_VALUE}`;
      queryRedacted = true;
    } else {
      cleanHash = `#${rawHash}`;
    }
  }

  const origin = parsed.origin && parsed.origin !== 'null' ? parsed.origin : `${parsed.protocol}//${parsed.host}`;
  const base = parsed.protocol === 'file:' ? `${parsed.protocol}//${parsed.pathname}` : `${origin}${parsed.pathname}`;
  let out = `${base}${cleanSearch}${cleanHash}`;
  if (out.length > maxChars) {
    out = `${out.slice(0, Math.max(16, maxChars - 1))}…`;
  }
  return {
    url: out,
    origin: parsed.protocol === 'file:' ? 'file://' : origin,
    path: parsed.pathname || '/',
    queryRedacted,
  };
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
    re: /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replace: () => REDACTED_VALUE,
  },
  // URLs with query strings embedded inside console/terminal text
  {
    re: /\bhttps?:\/\/[^\s"'<>]+/gi,
    replace: match => sanitizeUrl(match).url,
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
];

/**
 * Redacts token/secret patterns and enforces a strict character limit.
 * Never returns raw credentials or unbounded text.
 */
export function sanitizeText(raw, { maxChars = TIMELINE_LIMITS.consoleMaxChars } = {}) {
  let str = typeof raw === 'string' ? raw : String(raw ?? '');
  // Normalize control chars (except single space) so JSONL stays single-line readable
  str = str.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  let redacted = false;
  for (const { re, replace } of TEXT_SECRET_PATTERNS) {
    const next = str.replace(re, (...args) => {
      const out = replace(...args);
      if (out !== args[0]) redacted = true;
      return out;
    });
    str = next;
  }
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : TIMELINE_LIMITS.consoleMaxChars;
  let truncated = false;
  if (str.length > limit) {
    str = `${str.slice(0, Math.max(1, limit - 1))}…`;
    truncated = true;
  }
  return { text: str, truncated, redacted };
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
  const lineNumber = Number.isFinite(Number(frame.lineNumber)) ? Math.round(Number(frame.lineNumber)) : null;
  const columnNumber = Number.isFinite(Number(frame.columnNumber)) ? Math.round(Number(frame.columnNumber)) : null;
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

function sanitizeDataValue(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  }
  if (typeof value === 'string') return value;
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
  const safeWallMs = Number.isFinite(Number(wallMs)) ? Math.round(Number(wallMs)) : Date.now();
  const safeStartMs = Number.isFinite(Number(startedAtMs)) ? Math.round(Number(startedAtMs)) : safeWallMs;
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
