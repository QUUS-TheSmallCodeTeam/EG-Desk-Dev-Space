// 임시 이름 (TLOBJ3 / R4-L9): 오류 값(문자열·Error·응답 error 객체·null 등)에서
// '[object Object]' 없이 표시 가능한 문구·코드를 한 규칙으로 꺼내는 공유 모듈.

const ERR_TEXT_MAX_CAUSE_DEPTH = 8;
const ERR_TEXT_MAX_AGGREGATE_SCAN = 16;

const ERR_TEXT_KO_SECRET_LABELS = [
  '비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키',
];
const ERR_TEXT_KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const ERR_TEXT_KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${ERR_TEXT_KO_COUNT_UNIT})?)(?:${[...new Set(ERR_TEXT_KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|email|phone|account|redacted|REDACTED)\\])\\S+`,
  'g',
);
const ERR_TEXT_BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi;
const _errTextIsPlausibleBasicToken = tok =>
  /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) ||
  (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)));

const ERR_TEXT_SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
  ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
  ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}(?::[^\s/"'<>?#@]{0,256})?@[^\s)"'`,]*/gi],
  ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /(?<![A-Za-z0-9])(?:(?:access|refresh|id|auth|session|csrf|xsrf|client|api|app|db|user|private|signing|webhook|master|oauth|bearer|service|account|bot|pat|x)[_-])?(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}(?!\[(?:token|key|url|email|phone|account|redacted|REDACTED)\])\S+/gi],
  ['[token]', ERR_TEXT_KO_SECRET_RE],
];

function _errTextRedactCredentials(text) {
  let out = text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]+/gi, '$1 ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/g, '');
  for (const [mark, re] of ERR_TEXT_SECRET_PATTERNS) out = out.replace(re, mark);
  out = out.replace(ERR_TEXT_BASIC_AUTH_RE, (match, tok) => (_errTextIsPlausibleBasicToken(tok) ? '[token]' : match));
  return out;
}

function cleanErrorString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === '[object Object]') return '';
  return _errTextRedactCredentials(trimmed.toWellFormed()).trim();
}

function _errTextSafeProp(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
}

function _errTextIsErrorTag(value) {
  try { return Object.prototype.toString.call(value) === '[object Error]'; } catch { return false; }
}

function _errTextExtractFromObject(value, options, depth, seen) {
  if (!value || typeof value !== 'object' || depth > ERR_TEXT_MAX_CAUSE_DEPTH || seen.has(value)) return '';
  seen.add(value);

  const message = cleanErrorString(_errTextSafeProp(value, 'message'));
  if (message) return message;

  const code = cleanErrorString(_errTextSafeProp(value, 'code'));
  if (code) {
    const ignored = _errTextSafeProp(options, 'ignoreErrorCodes');
    if (Array.isArray(ignored) && ignored.length > 0 && _errTextIsErrorTag(value) && ignored.includes(code)) {
      return '';
    }
    return code;
  }

  const errors = _errTextSafeProp(value, 'errors');
  if (Array.isArray(errors) && errors.length > 0) {
    const limit = Math.min(errors.length, ERR_TEXT_MAX_AGGREGATE_SCAN);
    for (let i = 0; i < limit; i++) {
      let item;
      try { item = errors[i]; } catch { continue; }
      const nested = typeof item === 'string'
        ? cleanErrorString(item)
        : _errTextExtractFromObject(item, options, depth + 1, seen);
      if (nested) return nested;
    }
  }

  const cause = _errTextSafeProp(value, 'cause');
  if (cause !== undefined && cause !== null) {
    if (typeof cause === 'string') return cleanErrorString(cause);
    return _errTextExtractFromObject(cause, options, depth + 1, seen);
  }

  return '';
}

/**
 * 임시 이름 (TLOBJ3 / R4-L9): 오류 값에서 표시 가능한 문자열을 꺼낸다.
 * - 문자열: trim 후 비어 있거나 '[object Object]'이면 '', 아니면 반환.
 * - 객체(Error 포함): message -> code 순서로 꺼내며, options.ignoreErrorCodes에 든 코드는
 *   Error 객체([object Error])의 code로만 붙어 있을 때 건너뛴다(예: FILE_REQUEST_FAILED).
 * - null/undefined/기타 원시값: options.coercePrimitive === true이고 null/undefined가 아니면
 *   String(value)를 정리해 반환하고, 기본은 ''.
 */
export function extractErrorText(value, options = null) {
  if (typeof value === 'string') return cleanErrorString(value);
  if (!value || typeof value !== 'object') {
    if (_errTextSafeProp(options, 'coercePrimitive') === true && value !== null && value !== undefined) {
      try { return cleanErrorString(String(value)); } catch { return ''; }
    }
    return '';
  }
  return _errTextExtractFromObject(value, options, 0, new Set());
}

/**
 * 임시 이름 (TLOBJ3 / R4-L9): 응답 패킷({ code, error })에서 오류 코드를 꺼낸다.
 */
export function extractErrorCode(packet) {
  if (!packet || typeof packet !== 'object') return '';
  const topCode = cleanErrorString(_errTextSafeProp(packet, 'code'));
  if (topCode) return topCode;
  const inner = _errTextSafeProp(packet, 'error');
  if (inner && typeof inner === 'object') {
    return cleanErrorString(_errTextSafeProp(inner, 'code'));
  }
  return '';
}
