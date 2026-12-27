// What written text looks like a value nobody should keep. The written answers of task gates (egdesk-task-sources.mjs) and the reminders (egdesk-workflow-store.mjs) are held to the same
// rule. The first of the two builds on the second, so the rule lives in this file and this file imports neither.
import { publicText } from './codex-chat-values.mjs'

const LINK_ADDRESS = /\bhttps?:\/\/[^\s?#]+/gi
const PHONE_NUMBER = /(?<![\d-])0\d{1,2}[- ]\d{3,4}[- ]\d{4}(?![\d-])/g

const SECRET_WORDS = '비밀번호|패스워드|비번|암호|인증번호|토큰|인증[ \\t]?키|api[ \\t]?키|(?<![A-Za-z])(?:password|passwd|passcode|pwd|pw|pin|otp)'
const SECRET_FIELD = `((?<![0-9](?:[kKmM]|만|천|백|억)?)(?:${SECRET_WORDS})[ \\t]{0,4}[:=][ \\t]{0,4})`
const SECRET_FIELD_VALUE = new RegExp(`${SECRET_FIELD}\\S+`, 'i')
const RESIDENT_NUMBER = /(?<![0-9])\d{6}-?[1-4]\d{6}(?![0-9])/

function passesLuhn(digits) {
  let sum = 0
  for (let index = 0; index < digits.length; index += 1) {
    let value = Number(digits[digits.length - 1 - index])
    if (index % 2 === 1) { value *= 2; if (value > 9) value -= 9 }
    sum += value
  }
  return sum % 10 === 0
}
// Luhn check for a run of 13-19 digits (spaces or dashes allowed between them).
const looksLikeCardNumber = text => [...text.matchAll(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g)].some(match => passesLuhn(match[0].replace(/[ -]/g, '')))

/**
 * True when written text looks like a password, key, token, card or resident
 * registration number. A gate answer like that is refused, never stored: the
 * same credential patterns publicText redacts, plus cloud keys, long opaque
 * tokens, card numbers (Luhn) and Korean resident registration numbers. It
 * leans toward refusing; 대표님 can rephrase without the value.
 * contacts: true (reminders): the two signs that only go by length leave ordinary contacts alone. The long id in the address of a shared document is no key (what
 * follows its ? or # still can be), and two phone numbers in a row are no card. Every other sign counts as ever.
 */
export function looksSecret(text, { contacts = false } = {}) {
  if (typeof text !== 'string' || !text) return false
  if (publicText(text, text.length + 64) !== text) return true
  const normalized = /[^\x00-\x7f]/.test(text) ? text.normalize('NFC') : text
  return /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/.test(normalized) ||
    /\bAIza[0-9A-Za-z_-]{20,}/.test(normalized) ||
    /\bya29\.[A-Za-z0-9._-]{16,}/.test(normalized) ||
    /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}/.test(normalized) ||
    /\bsk-ant-[A-Za-z0-9_-]+/.test(normalized) ||
    SECRET_FIELD_VALUE.test(normalized) ||
    RESIDENT_NUMBER.test(normalized) ||
    ((contacts ? normalized.replace(LINK_ADDRESS, '|') : normalized).match(/[A-Za-z0-9_+=-]{32,}/g) ?? []).some(run => /\d/.test(run) && /[A-Za-z]/.test(run)) ||
    looksLikeCardNumber(contacts ? normalized.replace(PHONE_NUMBER, '|') : normalized)
}

// ---- The words of a document a person put on the chat -----------------------------------------------------------------------------------
// Here nothing is refused: the value alone is covered. So the signs that go by length or by digits only are held to a narrower form, and what a quote is made of (names,
// addresses to write to, phone numbers, amounts, approval and account numbers, bar codes, links) stays as it is.

const REDACTED = '[REDACTED]'
const CARD_NUMBER = /(?<![\d-])(?:[2-69]\d{3}([ -]?)\d{4}\1\d{4}\1\d{4}(?:\1\d{1,3})?|3\d{3}([ -]?)\d{6}\2\d{4,5})(?![\d-])/g
const digitSum = (digits, weights) => weights.reduce((sum, weight, index) => sum + weight * Number(digits[index]), 0)
// A Korean bar code (880…) that is no resident number: every number given to a person before October 2020 passes its own check.
const isBarCode = digits => /^880\d{10}$/.test(digits) && digitSum(digits, [1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1]) % 10 === 0
  && (11 - digitSum(digits, [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5]) % 11) % 10 !== Number(digits[12])
// A key with no name in front of it: long, with small and big letters and digits. The long name of a page in an address is none.
const BARE_KEY = /\bhttps?:\/\/[^\s?#]+|(?<![A-Za-z0-9_+=-])[A-Za-z0-9_+=-]{32,}/gi
const isBareKey = run => !/^https?:/i.test(run) && /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run)

// '관리자비밀번호' and '비밀번호 (관리자) :' are the same name as '비밀번호'.
const SECRET_COLUMN = new RegExp(`(?:^|[\\s(/]|(?<=[가-힣])(?=비밀번호|패스워드|비번|암호))(?:${SECRET_WORDS}|(?:api|secret|access|private)[ _-]?key|secret|token|passphrase|시크릿(?:[ \\t]?키)?|(?:액세스|접근|비밀|개인)[ \\t]?키)(?:[ \\t]*\\([^)]*\\))?[ \\t]*[:：]?$`, 'i')
// A name is short. A longer cell is no name, so the patterns below never run over a long one.
const NAME_CHARS = 80
// What the head of another column says. Whole words only: anything else beside the name of a secret is taken for the secret.
const COLUMN_HEAD = new RegExp(`^(?:[가-힣 /·]*(?:비고|설명|메모|상태|정책|용도|사이트|아이디|이름|성명|부서|일자|날짜|주소|권한|구분|방법|사유|내용|주기|기간|이력|시스템|서비스|프로그램|홈페이지|계정|번호|여부|항목|종류|장소|위치|업체|회사|담당|장비|기기|비밀번호 확인| 곳|`
  + `(?:담당|작성|관리|사용|요청|소유|책임)자|(?:변경|만료|등록|발급|갱신|수정|생성|시작|종료|작성|확인|설정)일|(?:업체|회사|기관|파일|시스템|서비스|사이트|프로그램|장비|계정|고객|거래처)명|(?:사용|거래|연락|발급|접속|구입|문의)처)|값`
  + `|notes?|remarks?|comments?|memo|description|status|owner|(?:web ?)?site|service|url|link|address|id|user(?: ?(?:name|id))?|account(?: name)?|name|e-?mail|date|type|role|value|policy|purpose|location|department|team|expir(?:y|es|ation)(?: date)?|(?:last )?(?:updated|changed|modified)|created)`
  + `(?:[ \\t]*\\([^)]*\\))?$`, 'i')
// A name that stands above or under the name of a secret in a list of names and values: a few words, not a value.
const isLabel = cell => cell.length <= NAME_CHARS && (COLUMN_HEAD.test(cell) || /^(?:ip|port|host(?:name)?|server|domain|db|database|ssid|region|login|phone|tel|fax|mobile)[ \t]*:?$/i.test(cell)
  || (/[가-힣]/.test(cell) && /^[가-힣A-Za-z\d ()/·,.:&_-]+$/.test(cell) && cell.replace(/\D/g, '').length <= 2)
  || /^(?:[A-Z][a-z]{0,11}|[A-Z]{2,5})(?:[ /-](?:[A-Za-z][a-z]{0,11}|[A-Z]{2,5})){0,3}[ \t]*:?$/.test(cell))
const TABLE_RULE = /^\|(?: --- \|)+$/
const cellsOf = line => (/^\|.*\|$/.test(line) ? line.slice(1, -1).split(/(?<!\\)\|/) : null)
/**
 * In a table the name stands in the cell before the value, or at the head of its column. The first line may be either: beside a known column head it is a head, and all below it is
 * covered (columns). Beside anything else, that is the value; what stands under the name is then a list of other names (lists), where only what is no name is covered.
 * The colon after such a name goes: whoever looks for 'name: value' next would take the bar for the value and leave the value as it is.
 */
function coverTableSecrets(text) {
  if (!text.includes('|')) return text
  const lines = text.split('\n')
  let columns = null, lists = null
  for (const [at, line] of lines.entries()) {
    const cells = cellsOf(line)
    if (!cells) { columns = null; continue }
    if (TABLE_RULE.test(line)) continue
    const words = cells.map(cell => cell.trim()), names = words.map(word => word.length <= NAME_CHARS && SECRET_COLUMN.test(word)), head = columns === null && TABLE_RULE.test(lines[at + 1] ?? '')
    if (columns === null) { columns = new Set(); lists = new Set() }
    const heads = words.map(word => head && word.length <= NAME_CHARS && COLUMN_HEAD.test(word))
    if (head) for (const [index, named] of names.entries()) {
      const next = words[index + 1]
      if (named) (next === undefined || names[index + 1] || heads[index + 1] || (words.length > 2 && /^[가-힣 ]*$/.test(next)) ? columns : lists).add(index)
    }
    const secret = (word, index) => word && !names[index] && (columns.has(index) || (names[index - 1] && !heads[index]) || (lists.has(index) && !isLabel(word)))
    if (names.includes(true) || words.some(secret)) lines[at] = `|${cells.map((cell, index) => (secret(words[index], index) ? ` ${REDACTED} ` : names[index] ? ` ${words[index].replace(/[ \t]*[:：]$/, '')} ` : cell)).join('|')}|`
  }
  return lines.join('\n')
}

/** The same text with passwords, keys, tokens, private keys, resident registration numbers and card numbers covered. Line breaks stay where they are, except inside a private key. */
export function redactDocumentSecrets(text) {
  if (typeof text !== 'string' || !text) return ''
  return publicText(coverTableSecrets(text), Infinity)
    .replace(new RegExp(`${SECRET_FIELD}(?!\\[REDACTED)\\S+`, 'gi'), `$1${REDACTED}`)
    .replace(new RegExp(RESIDENT_NUMBER, 'g'), number => (isBarCode(number) ? number : REDACTED))
    .replace(CARD_NUMBER, number => (passesLuhn(number.replace(/[ -]/g, '')) ? REDACTED : number))
    .replace(BARE_KEY, run => (isBareKey(run) ? REDACTED : run))
}
