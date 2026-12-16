// Re-export the shared pure Visual Brief v2 schema so Node helpers, MCP, CLI,
// and Firefox overlay resources always share one single source of truth,
// with Node-side surrogate, getter-trap, and extended secret-gap hardening.
import * as BaseSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs'

export * from '../overlay/resources/EGDeskBriefSchema.sys.mjs'

const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키']
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|')
const EXTRA_SECRET_PATTERNS = [
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/g,
  /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/g,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi,
  new RegExp(
    `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:REDACTED|redacted|token|key)\\])\\S+`,
    'g',
  ),
]

function maskExtendedSecrets(text, placeholder = '[REDACTED]') {
  if (typeof text !== 'string' || !text) return ''
  let out = text.toWellFormed()
  for (const re of EXTRA_SECRET_PATTERNS) out = out.replace(re, placeholder)
  return out
}

function wellFormedDeep(value, scrubSecrets = false, depth = 0, seen = new WeakSet()) {
  if (typeof value === 'string') {
    const clean = value.toWellFormed()
    return scrubSecrets ? maskExtendedSecrets(clean) : clean
  }
  if (!value || typeof value !== 'object' || depth > 32 || seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = wellFormedDeep(value[i], scrubSecrets, depth + 1, seen)
    return value
  }
  for (const key of Object.keys(value)) {
    value[key] = wellFormedDeep(value[key], scrubSecrets, depth + 1, seen)
  }
  return value
}

export function detectApprovalReceiptJargon(text) {
  const base = BaseSchema.detectApprovalReceiptJargon(text)
  if (base) return base
  if (typeof text !== 'string' || !text.trim()) return null
  for (const re of EXTRA_SECRET_PATTERNS) {
    re.lastIndex = 0
    if (re.test(text)) return re.source
  }
  return null
}

export function validateVisualBrief(raw, options) {
  try {
    const res = BaseSchema.validateVisualBrief(raw, options)
    return wellFormedDeep(res, false)
  } catch {
    return { ok: false, errors: ['brief payload could not be read safely'] }
  }
}

export function markdownToVisualBrief(markdown, options) {
  try {
    const res = BaseSchema.markdownToVisualBrief(markdown, options)
    return wellFormedDeep(res, false)
  } catch {
    return { ok: false, errors: ['brief markdown could not be parsed safely'] }
  }
}

export function parseMarkdownToBrief(markdown, options) {
  try {
    const res = BaseSchema.parseMarkdownToBrief(markdown, options)
    return wellFormedDeep(res, false)
  } catch {
    return { ok: false, errors: ['brief markdown could not be parsed safely'] }
  }
}

export function sanitizeBriefUserNoteText(raw) {
  try {
    return BaseSchema.sanitizeBriefUserNoteText(raw).toWellFormed()
  } catch {
    return ''
  }
}

export function normalizeBriefUserNotes(raw) {
  try {
    return wellFormedDeep(BaseSchema.normalizeBriefUserNotes(raw), false)
  } catch {
    return []
  }
}

export function sanitizeCanvasContext(raw) {
  try {
    const res = BaseSchema.sanitizeCanvasContext(raw)
    return wellFormedDeep(res, true)
  } catch {
    return { ok: false, available: false, board: null, cards: [], capturedAt: null }
  }
}
