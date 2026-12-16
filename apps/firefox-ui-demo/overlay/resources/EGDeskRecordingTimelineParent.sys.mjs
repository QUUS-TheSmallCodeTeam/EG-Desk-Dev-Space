// Lane P6c: Browser Card parent-process JSWindowActor for recording-synchronized timeline events.
// Temporary module/actor name (임시 이름).
//
// Parent resolves cardId from chrome-registered browsingContext ownership (never trusts
// content-claimed cardId) and routes events only while a timeline controller is active.
import {
  REDACTED_VALUE,
  TIMELINE_LIMITS,
  parseFiniteInt,
  sanitizeHeaders,
  sanitizeText,
  sanitizeUrl,
} from './EGDeskRecordingTimelineCore.sys.mjs';

const activeControllers = new Set();

const MAX_IPC_DEPTH = 5;
const MAX_IPC_KEYS = 40;
const MAX_IPC_ARRAY = 32;
const MAX_KIND_CHARS = 80;
const MAX_SESSION_ID_CHARS = 120;
const FORBIDDEN_IPC_KEYS = new Set([
  '__proto__', 'prototype', 'constructor',
  'body', 'requestbody', 'responsebody', 'postdata', 'rawbody', 'payload',
  'cookie', 'cookies', 'setcookie', 'authorization', 'proxyauthorization', 'authheader',
  'password', 'passwd', 'pwd', 'secret', 'otp', 'authcode', 'verificationcode',
  'fieldvalue', 'inputvalue', 'typedtext', 'credential', 'credentials',
]);
const URL_IPC_KEYS = new Set(['url', 'filename', 'href', 'uri', 'sourceurl', 'sourcename']);
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const KO_EXTRA_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(토큰|인증\\s*번호|인증\\s*키)[ \\t]{0,4}([:=])[ \\t]{0,4}(?!\\[(?:REDACTED|redacted|token|key|url)\\])\\S+`,
  'gu',
);

function cleanIpcId(value, maxChars) {
  if (typeof value !== 'string') return '';
  const cleaned = value.toWellFormed()
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.slice(0, maxChars).toWellFormed().trim();
}

function sanitizeIpcString(raw, maxChars = TIMELINE_LIMITS.dataStringMaxChars) {
  if (typeof raw !== 'string') return '';
  if (/^(?:(?:blob|view-source|jar):)?file:/i.test(raw.trim())) {
    return sanitizeUrl(raw, maxChars).url;
  }
  let out = sanitizeText(raw, { maxChars }).text;
  const normalized = /[\u1100-\u11ff]/.test(out) ? out.normalize('NFC') : out;
  const masked = normalized.replace(KO_EXTRA_SECRET_RE, (_, label, sep) => `${label}${sep}${REDACTED_VALUE}`);
  if (masked !== normalized) out = masked;
  return out.length > maxChars ? `${out.slice(0, Math.max(1, maxChars - 1)).toWellFormed()}…` : out;
}

function sanitizeIpcValue(value, depth = 0, seen = new WeakSet()) {
  if (depth > MAX_IPC_DEPTH) return '[truncated]';
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return sanitizeIpcString(value);
  if (typeof value !== 'object') return null;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = [];
      let len = 0;
      try { len = Math.min(value.length, MAX_IPC_ARRAY); } catch { return []; }
      for (let i = 0; i < len; i++) {
        try { out.push(sanitizeIpcValue(value[i], depth + 1, seen)); } catch { out.push(null); }
      }
      return out;
    }
    const out = {};
    let keys = [];
    try { keys = Object.keys(value); } catch { return out; }
    let count = 0;
    for (let i = 0; i < keys.length && count < MAX_IPC_KEYS; i++) {
      const key = keys[i];
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
      const normKey = key.replace(/[_-]/g, '').toLowerCase();
      if (FORBIDDEN_IPC_KEYS.has(normKey)) continue;
      let val;
      try { val = value[key]; } catch { continue; }
      if (val === undefined) continue;
      let sanitized;
      if (normKey === 'headers' || normKey === 'requestheaders' || normKey === 'responseheaders') {
        sanitized = sanitizeHeaders(val);
      } else if (URL_IPC_KEYS.has(normKey) && typeof val === 'string') {
        sanitized = sanitizeUrl(val, TIMELINE_LIMITS.urlMaxChars).url;
      } else {
        sanitized = sanitizeIpcValue(val, depth + 1, seen);
      }
      Object.defineProperty(out, key, { value: sanitized, enumerable: true, writable: true, configurable: true });
      count++;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function sanitizeParentEventPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    const kind = cleanIpcId(raw.kind, MAX_KIND_CHARS);
    if (!kind) return null;
    const sessionId = cleanIpcId(raw.sessionId, MAX_SESSION_ID_CHARS);
    const stepId = cleanIpcId(raw.stepId, TIMELINE_LIMITS.stepIdMaxChars);
    const wallMs = parseFiniteInt(raw.wallMs);
    const rawData = raw.data;
    const data = rawData && typeof rawData === 'object' && !Array.isArray(rawData)
      ? sanitizeIpcValue(rawData, 0, new WeakSet())
      : {};
    return {
      ...(sessionId ? { sessionId } : {}),
      kind,
      source: 'browser',
      ...(stepId ? { stepId } : {}),
      ...(wallMs !== null && wallMs >= 0 ? { wallMs } : {}),
      data,
    };
  } catch {
    return null;
  }
}

export function registerTimelineParentController(controller) {
  if (controller && typeof controller === 'object') activeControllers.add(controller);
  return () => { activeControllers.delete(controller); };
}

const BaseJSWindowActorParent = globalThis.JSWindowActorParent || class {};

export class EGDeskRecordingTimelineParent extends BaseJSWindowActorParent {
  #resolveCardContext() {
    try {
      const context = this.browsingContext || this.manager?.browsingContext;
      const bcId = context?.id ?? null;
      const topBcId = context?.top?.id ?? bcId;
      const browser = context?.top?.embedderElement || context?.embedderElement || null;
      const card = browser?.closest?.('.egd-browser-card') || null;
      const cardId = typeof card?.id === 'string' && card.id ? card.id : null;
      const ownerWindow = card?.ownerGlobal || browser?.ownerGlobal || null;
      return { context, bcId, topBcId, browser, card, cardId, ownerWindow };
    } catch {
      return null;
    }
  }

  receiveMessage(message) {
    if (!activeControllers.size || !message || typeof message !== 'object') return null;
    let name;
    let rawData;
    try {
      name = message.name;
      rawData = message.data;
    } catch {
      return null;
    }
    if (name !== 'EGDeskRecordingTimeline:ChildReady' && name !== 'EGDeskRecordingTimeline:Event') return null;
    const info = this.#resolveCardContext();
    if (!info?.cardId) return null;

    const targets = [...activeControllers];
    if (name === 'EGDeskRecordingTimeline:ChildReady') {
      for (const controller of targets) {
        if (info.ownerWindow && controller.window && controller.window !== info.ownerWindow) continue;
        try {
          controller.onChildActorReady?.(this, info);
        } catch {}
      }
      return null;
    }

    const payload = sanitizeParentEventPayload(rawData);
    if (!payload) return null;
    for (const controller of targets) {
      if (info.ownerWindow && controller.window && controller.window !== info.ownerWindow) continue;
      try {
        controller.onBrowserActorEvent?.(info, payload);
      } catch {}
    }
    return null;
  }
}
