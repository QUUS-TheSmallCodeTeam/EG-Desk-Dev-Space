// 임시 이름 (HELPERERR): helper/ 모듈이 오류 값(문자열·Error·외부 JSON error 객체·null 등)에서
// '[object Object]' 나 빈 문구 없이 표시 가능한 문구·코드를 한 규칙으로 꺼내는 공유 모듈.
// 규칙은 overlay/resources/EGDeskErrorText.sys.mjs 와 동일(문자열만, trim, '[object Object]' 거름, message 다음 code).

const MAX_CAUSE_DEPTH = 8
const MAX_AGGREGATE_SCAN = 16

const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키']
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|')
const KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|email|phone|account|redacted|REDACTED)\\])\\S+`,
  'g',
)
const BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi
const isPlausibleBasicToken = tok =>
  /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) ||
  (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)))

const ERROR_SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
  ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/g],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
  ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/g],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
  ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/g],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
]

function redactErrorCredentials(text) {
  let out = text
  for (const [mark, re] of ERROR_SECRET_PATTERNS) out = out.replace(re, mark)
  out = out.replace(BASIC_AUTH_RE, (match, tok) => (isPlausibleBasicToken(tok) ? '[token]' : match))
  return out
}

function cleanErrorString(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed === '[object Object]') return ''
  return redactErrorCredentials(trimmed.toWellFormed())
}

function safeProp(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined
  try { return obj[key] } catch { return undefined }
}

function isErrorTag(value) {
  try { return Object.prototype.toString.call(value) === '[object Error]' } catch { return false }
}

function extractFromObject(value, options, depth, seen) {
  if (!value || typeof value !== 'object' || depth > MAX_CAUSE_DEPTH || seen.has(value)) return ''
  seen.add(value)

  const message = cleanErrorString(safeProp(value, 'message'))
  if (message) return message

  const code = cleanErrorString(safeProp(value, 'code'))
  if (code) {
    const ignored = safeProp(options, 'ignoreErrorCodes')
    if (Array.isArray(ignored) && ignored.length > 0 && isErrorTag(value) && ignored.includes(code)) {
      return ''
    }
    return code
  }

  const errors = safeProp(value, 'errors')
  if (Array.isArray(errors) && errors.length > 0) {
    const limit = Math.min(errors.length, MAX_AGGREGATE_SCAN)
    for (let i = 0; i < limit; i++) {
      let item
      try { item = errors[i] } catch { continue }
      const nested = typeof item === 'string'
        ? cleanErrorString(item)
        : extractFromObject(item, options, depth + 1, seen)
      if (nested) return nested
    }
  }

  const cause = safeProp(value, 'cause')
  if (cause !== undefined && cause !== null) {
    if (typeof cause === 'string') return cleanErrorString(cause)
    return extractFromObject(cause, options, depth + 1, seen)
  }

  return ''
}

/**
 * 임시 이름 (HELPERERR): 오류 값에서 표시 가능한 문자열을 꺼낸다.
 * - 문자열: trim 후 비어 있거나 '[object Object]'이면 '', 아니면 반환.
 * - 객체(Error 포함): message -> code 순서로 문자열만 꺼내며, options.ignoreErrorCodes에 든 코드는
 *   Error 객체([object Error])의 code로만 붙어 있을 때 건너뛴다.
 * - null/undefined/기타 원시값: options.coercePrimitive === true이고 null/undefined가 아니면
 *   String(value)를 정리해 반환하고, 기본은 ''.
 */
export function extractErrorText(value, options = null) {
  if (typeof value === 'string') return cleanErrorString(value)
  if (!value || typeof value !== 'object') {
    if (safeProp(options, 'coercePrimitive') === true && value !== null && value !== undefined) {
      try { return cleanErrorString(String(value)) } catch { return '' }
    }
    return ''
  }
  return extractFromObject(value, options, 0, new Set())
}

/**
 * 임시 이름 (HELPERERR): 응답 패킷({ code, error })에서 오류 코드를 꺼낸다.
 */
export function extractErrorCode(packet) {
  if (!packet || typeof packet !== 'object') return ''
  const topCode = cleanErrorString(safeProp(packet, 'code'))
  if (topCode) return topCode
  const inner = safeProp(packet, 'error')
  if (inner && typeof inner === 'object') {
    return cleanErrorString(safeProp(inner, 'code'))
  }
  return ''
}
