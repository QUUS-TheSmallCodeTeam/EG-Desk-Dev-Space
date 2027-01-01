// A password said in a sentence ("비밀번호는 …야"): right after the name comes a word that is shaped like a value, and the sentence ends there or a particle follows.
// The development wiki plugin holds the same pattern (plugins/egdesk-dev-wiki/src/spoken-secret.mjs), because it can be installed without this app. A test there compares the two.
const KO_NAME = '(?:비밀번호|패스워드|비번|암호|인증번호|핀번호)'
const EN_NAME = '(?<![A-Za-z0-9_-])(?:password|passwd|passcode|pw|pin)'
const KEY_NAME = '(?:토큰|인증 ?키|api ?키|시크릿 ?키)'
const OF = '(?:은|는|이|가|을|를|도)'
const GAP = '[ \\t]{1,4}(?:(?:아마|그냥|지금|일단|현재|임시로|이제|원래|다|전부|모두)[ \\t]{1,2})?["\'“‘`]?'
// A way of storing (sha256), an environment variable, a file name and a numbered name (step-2) are no values.
const NOT_VALUE = '(?!(?:aes|sha|md|rsa|hs|rs|es|ed|x|p|utf|base|oauth|http|tls|ssl|bcrypt|scrypt|argon|pbkdf|totp|v)[-_]?\\d[\\d._-]*(?![A-Za-z\\d!@#$%^&*])' +
  '|[A-Z][A-Z\\d]*_[A-Z\\d_]+(?![A-Za-z\\d])|[\\w.-]+\\.(?:md|m?js|ts|json|py|rs|env|css|txt|html|ya?ml|toml|sqlite|db)(?![A-Za-z\\d])' +
  '|[A-Za-z]+(?:[-_.][A-Za-z]+)*[-_.]\\d{1,2}(?![A-Za-z\\d!@#$%^&*]))'
const IS = '(?:이?야|이?에요|예요|이?거든요?|입니다|이?다|이?고요?|이?며|임|이?라고|이?래요?|이?니까|이었어요?|였어요?|일)'
const TO = '(?:으?로|을|를|이|가|은|는|랑|이랑|하고)'
const END = '(?:[\\s.,!?~)\\]]|$)'
const QUOTE = '["\'”’`]?'
const STOP = `(?=${QUOTE}(?:${IS}|${TO})?${QUOTE}${END})`
const CHARS = `(?=[!-~]*[A-Za-z])[A-Za-z\\d!@#$%^&*?+=_.~-]{6,64}${STOP}`
const MIXED = `(?=[!-~]*[\\d!@#$%^&*])${CHARS}`
const CLEAR = `(?=[!-~]*(?:\\d[!-~]*\\d|[!@#$%^&*]))${CHARS}` // With no particle in between, only a clearer value counts.
const DIGITS = `\\d{4,12}(?=${QUOTE}(?:${IS}|${TO})${END}|${QUOTE}[ \\t]*(?:[.,!?~)\\]\\n]|$))`
// A value without a digit counts only when the sentence ends with it. Words that describe a field or a way of storing are left out.
const WORD = '(?!(?:null|undefined|required|optional|string|hidden|password|secret|masked|hashed|encrypted|keychain|vault|plaintext|readonly|disabled|enabled|missing|invalid|unknown|random|input|bcrypt|scrypt|argon)(?![A-Za-z]))' +
  `[A-Za-z]{6,64}(?=${QUOTE}(?:이?야|이?에요|예요|입니다|임|이?고|이?거든요?)${END})`

export const SPOKEN_SECRET = new RegExp(`(?:${KO_NAME}${OF}|${EN_NAME}(?:${OF}|[ \\t]+is))${GAP}${NOT_VALUE}(?:${MIXED}|${DIGITS}|${WORD})` +
  `|${KO_NAME}${GAP}${NOT_VALUE}(?:${CLEAR}|${DIGITS})` +
  `|${KEY_NAME}${OF}${GAP}(?=[A-Za-z\\d]*\\d[A-Za-z\\d]*\\d)(?=[A-Za-z\\d]*[A-Za-z])[A-Za-z\\d]{20,}${STOP}`, 'i')
