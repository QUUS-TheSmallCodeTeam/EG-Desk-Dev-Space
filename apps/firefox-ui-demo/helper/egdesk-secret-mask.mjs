// Secret masking for material that leaves the person's machine in a Decision request (conversation examples; any future scenario source).
// Always applied: credentials, tokens, API keys, email addresses, phone numbers, account ids, URLs with a query string. Names stay.
// (Moved out of the docs-based seed extractor, which was dropped in L3 c20: the owner re-scoped the scenarios to conversation behaviour.)
const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키']
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|')
const KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|email|phone|account)\\])\\S+`,
  'gi',
)
const BASIC_AUTH_RE = /\bBasic[ \t]{1,8}([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi
const isPlausibleBasicToken = tok =>
  /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) ||
  (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)))

const SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/gi],
  ['[key]', /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/gi],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/gi],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/gi],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/gi],
  ['[key]', /\bAIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
  ['[url]', /\bhttps?:\/\/[^\s)"'`,]*\?[^\s)"'`,]*/gi],
  ['[token]', /\bya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
  ['[email]', /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,128}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g],
  ['[phone]', /(?<![\d.-])(?:\+?82[-\s]?)?0\d{1,2}[-\s]\d{3,4}[-\s]\d{4}(?![\d-])/g],
  ['[account]', /\b(?:acct|account|acc)[_-]?(?:id)?\s*[:=#]\s*[A-Za-z0-9-]{4,}/gi],
]
/** maskSecrets(text) → text with credentials, tokens, API keys, emails, phone numbers, account ids and query-string URLs masked. */
export function maskSecrets(text) {
  let out = String(text)
  for (const [mark, pattern] of SECRET_PATTERNS) out = out.replace(pattern, mark)
  out = out.replace(BASIC_AUTH_RE, (match, tok) => (isPlausibleBasicToken(tok) ? '[token]' : match))
  return out
}
/** secretsIn(text) → the kinds of secret still present (empty when maskSecrets has nothing left to do). */
export function secretsIn(text) {
  const input = String(text)
  const found = new Set()
  for (const [mark, pattern] of SECRET_PATTERNS) {
    pattern.lastIndex = 0
    if (pattern.test(input)) found.add(mark)
  }
  BASIC_AUTH_RE.lastIndex = 0
  for (let m; (m = BASIC_AUTH_RE.exec(input)) !== null; ) {
    if (isPlausibleBasicToken(m[1])) { found.add('[token]'); break }
  }
  return [...found]
}
