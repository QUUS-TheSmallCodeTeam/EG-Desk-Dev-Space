// 비밀값은 한 글자도 저장하지 않고, 개인 흔적(홈 경로, 이메일, 전화번호, 주민등록번호)은 가려서 저장한다.
// 앞쪽 무늬는 본체 `agent-wiki-runtime.mjs`의 TECHNICAL_SECRET_PATTERNS와 같은 뜻이고(본체가 막는 것은 여기서도 막는다),
// 뒤쪽은 `EGDeskTextSanitizer.sys.mjs`가 가리는 모양 가운데 저장하면 안 되는 것이다.
import { WikiError } from './schema.mjs'
import { SPOKEN_SECRET } from './spoken-secret.mjs'

const PATTERNS = Object.freeze([
  ['개인키', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/],
  ['API 키', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['API 키', /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}/],
  ['API 키', /\bAIza[0-9A-Za-z_-]{20,}/],
  ['접근 토큰', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ['접근 토큰', /\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ['접근 토큰', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['접근 토큰', /\bnpm_[A-Za-z0-9]{20,}/],
  ['접근 토큰', /\bya29\.[A-Za-z0-9._-]{16,}/],
  ['접근 토큰', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}/],
  ['접근 토큰', /\bxox[baprs]-/i],
  ['클라우드 키', /\b(?:AKIA|ASIA)[0-9A-Z]{16}/],
  ['클라우드 키', /\baws_secret_access_key/i],
  ['로그인 토큰', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/],
  ['로그인 토큰', /\b(?:Bearer|Basic)\s+(?=[A-Za-z0-9._~+/-]*[0-9])[A-Za-z0-9._~+/-]{16,}/i],
  ['로그인 토큰', /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*(?=\s|$|["'`,;)\]}])/i],
  ['쿠키', /(?:^|[\s;"'({[,])(?:set-)?cookie[ \t]*:[ \t]*\S+/i],
  ['주소 속 비밀번호', /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]+@/i],
  ['비밀번호', /\bpass(?:word|wd)\s*[:=]\s*\S{8,}/i],
  ['비밀값', /\b[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key)["']?\s*[:=]\s*["']?(?=[^\s"']*[0-9])[A-Za-z0-9._~+/-]{16,}/i],
  ['비밀번호', /(?<![0-9](?:[kKmM]|만|천|백|억)?)(?:비밀번호|패스워드|비번|암호|인증번호|토큰|인증키|인증 키|API키|API 키|api키|api 키|(?:공인|공동|금융)인증서\s*암호)[ \t]{0,4}[:=][ \t]{0,4}\S{4,}/],
  ['비밀번호', SPOKEN_SECRET],
])
const INVISIBLE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** 걸린 종류의 이름만 돌려준다. 걸린 글자 자체는 어디에도 적지 않는다. */
export function secretKind(value, depth = 0, seen = new Set()) {
  if (typeof value === 'string') {
    const text = value.normalize('NFC')
    const forms = INVISIBLE.test(text) ? [text, text.replace(INVISIBLE, '')] : [text]
    INVISIBLE.lastIndex = 0
    for (const [kind, pattern] of PATTERNS) if (forms.some(form => pattern.test(form))) return kind
    return null
  }
  if (value === null || typeof value !== 'object' || depth > 32 || seen.has(value)) return null
  seen.add(value)
  for (const [key, item] of Object.entries(value)) {
    const found = secretKind(item, depth + 1, seen) ?? (Array.isArray(value) ? null : secretKind(key, depth + 1, seen))
      ?? (typeof item === 'string' && !Array.isArray(value) ? secretKind(`${key}=${item}`, depth + 1, seen) : null)
    if (found) return found
  }
  return null
}

export const containsSecret = value => secretKind(value) !== null

/** 비밀값으로 걸린 대목을 뺀 글. 이 컴퓨터에서 위키 글을 고를 때만 쓰고 저장하거나 내보내지 않는다. */
export const withoutSecrets = value => PATTERNS.reduce((text, [, pattern]) => text.replace(new RegExp(pattern, `${pattern.flags}g`), ' '),
  value.normalize('NFC').replace(INVISIBLE, ''))

export function assertNoSecrets(value) {
  const kind = secretKind(value)
  if (kind) throw new WikiError('SECRET_BLOCKED', `${kind}처럼 보이는 글이 있어 저장하지 않았어요. 비밀값은 빼고 다시 보내 주세요`)
}

const PERSONAL = [
  [/(?<![A-Za-z0-9])\/(?:Users|home)\/[^/\s"'`<>:]+/g, '~'],
  [/\b[A-Za-z]:\\+Users\\+[^\\\s"'`<>:]+/gi, '~'],
  [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,128}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g, '[이메일 가림]'],
  [/(?<![0-9A-Za-z_-])\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-[1-8]\d{6}(?![0-9A-Za-z_-])/g, '[주민등록번호 가림]'],
  [/(?<![0-9A-Za-z_.-])(?:\+82[ -]?0?1[016789]|01[016789])[ -]?\d{3,4}[ -]?\d{4}(?![0-9A-Za-z_-])/g, '[전화번호 가림]'],
]
// 저장한 글이 나중에 다른 AI의 문맥에 그대로 붙는다. 문맥의 틀로 읽히는 꺾쇠 표식은 글자만 남긴다.
const FRAME_TAG = /<\/?\s*(system-reminder|system|assistant|user|human|task-notification|function_calls?|function_results?|tool_use|tool_result|command-[a-z]+|untrusted[a-z-]*|egdesk-dev-wiki)\b[^>\n]*>/gi

export function scrubPersonal(text) {
  let out = String(text)
  for (const [pattern, replacement] of PERSONAL) out = out.replace(pattern, replacement)
  return out.replace(FRAME_TAG, '[$1]')
}

/** 저장할 글 한 칸을 고른다: NFC, 줄 바꿈과 탭 말고는 제어문자 없음, 개인 흔적 가림, 길이 상한(글자 짝을 가르지 않음). */
export function cleanText(value, max, { singleLine = false } = {}) {
  if (typeof value !== 'string') return ''
  let text = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(INVISIBLE, '')
  if (singleLine) text = text.replace(/\s+/g, ' ')
  return clip(scrubPersonal(text).trim(), max)
}

export function clip(text, max) {
  if (text.length <= max) return text
  const code = text.charCodeAt(max - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}
