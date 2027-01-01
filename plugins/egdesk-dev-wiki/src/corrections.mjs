// 사람이 정했다는 근거를 코드로 대조한다. 모델에게 묻지 않고 글자로만 견준다.
//
// 보통 길: 사람이 새로 쓴 글에 한 번만 나오는 1~15낱말을 인용으로 받는다. 인용한 글이나 붙여 넣은 글에 있는 말은 사람이 새로 한 말이 아니다.
// 한 낱말 동의: '네'만으로는 무엇에 동의했는지 알 수 없다. 직전 답이 남길 한 줄을 적어 확인을 물었을 때만, 바로 그 줄만 통과한다.
// 사람의 말과 직전 답은 대조에만 쓰고 저장하지 않는다. 남기는 것은 인용의 해시와 위치뿐이다.
import { createHash } from 'node:crypto'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { isNoise } from './selector.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { hasAssistantCitation, hasIndirectNotice, spokenMessage } from './conversation.mjs'
import { WikiError } from './schema.mjs'

export const QUOTE_WORDS = 15
/** 이만큼 잇달아 같으면 뜻을 적은 것이 아니라 받아 적은 것이다. */
const COPIED_WORDS = 16
const APPROVALS = new Set('응 어 네 예 맞아 맞아요 맞습니다 그래 그래요 좋아 좋아요 ㅇㅇ ㅇㅋ 오케이 적어 적어줘 남겨 남겨줘 yes yep yeah ok okay sure correct right'.split(' '))
const ASKED = /위키에 (?:적을까요|남길까요)\?$/
const MARK = '[위키 기록 확인]'
// 줄인 자리에 남기는 표시다. "알림은 생략한다"처럼 정한 내용을 적은 문장은 아니다.
const OMISSIONS = [/…/, /\.{3}/, /위와 같음/, /same as above/,
  /(?:이하|이전|기존|나머지|중간)\s*(?:내용|본문|글|문장|부분|항목)[^\n.]{0,10}생략|(?:이하|나머지)\S?\s*(?:모두|전부)?\s*생략|생략\s*(?:[)\]}>.,…]|$)/m]
// `불러오는 중…`이나 [내보내기…]처럼 화면 글자와 코드에 든 말줄임은 그 이름의 일부다.
const SPELLED = /`[^`\n]*[^`\n\s.…][^`\n]*`|\[[^\]\n]*[^\]\n\s.…]…\]/g

const DETAILS = {
  SECRET_DETECTED: '비밀값처럼 보이는 글이 있어요. 비밀값은 빼고 다시 보내 주세요',
  NO_OWN_TEXT: 'userMessage에 사람이 새로 쓴 글이 없거나, 앱이 끼워 넣은 글이나 붙여 넣은 글과 섞여 있어 누가 한 말인지 알 수 없어요. 사람이 쓴 부분만 넣어 주세요. 답을 인용해 단 댓글이면 댓글만이에요',
  QUOTE_WORD_COUNT: `evidence.quote는 1낱말에서 ${QUOTE_WORDS}낱말까지예요. 핵심 구절만 골라 주세요`,
  QUOTE_NOT_IN_OWN: 'evidence.quote가 사람이 새로 쓴 글에 그대로 있지 않아요. 인용한 글이나 붙여 넣은 글이 아니라 새로 쓴 글에서 글자 그대로 골라 주세요',
  QUOTE_AMBIGUOUS: 'evidence.quote가 사람의 말에 두 번 넘게 나와요. 한 번만 나오는 더 긴 구절을 골라 주세요',
  QUOTE_IN_NON_OWN: 'evidence.quote가 인용한 글이나 붙여 넣은 글에도 있어요. 사람이 새로 쓴 글에만 있는 구절을 골라 주세요',
  QUOTE_COPIED_TO_TEXT: '남길 글에 사람의 말이 그대로 들어 있어요. 말을 옮기지 말고 뜻을 적거나, 남길 글과 겹치지 않는 구절을 인용으로 골라 주세요',
  TRANSCRIPT_TOO_LONG: `남길 글에 사람의 말이 ${COPIED_WORDS}낱말 넘게 이어서 들어 있어요. 받아 적지 말고 뜻을 적어 주세요`,
  UNEXPLAINED_OMISSION: '새 글에 말줄임이나 생략 표시가 새로 생겼어요. 줄이지 말고 전부 적어 주세요. 화면 글자나 코드에 든 말줄임이면 백틱으로 감싸 주세요',
  APPROVAL_NOT_MATCHED: `한 낱말 동의는 직전 답의 마지막 문단이 "${MARK} <한 줄>"이나 "<한 줄>" 다음 줄의 "위키에 적을까요?"로 물었을 때만, note에 그 한 줄만 넣어(body 없이) 남길 수 있어요. previousAnswer에 직전 답을 넣어 주세요`,
}

/** 거절한 까닭을 사람이 읽는 글로. */
export const evidenceDetail = code => DETAILS[code]

const hash = text => createHash('sha256').update(text).digest('hex')
const plain = value => String(value ?? '').normalize('NFC').replace(/\r\n?/g, '\n')
const wordsOf = text => text.split(/\s+/).filter(Boolean)
/** 견줄 때 쓰는 글. 눈에 보이지 않는 글자를 빼고, 저장할 때처럼 개인 흔적을 가리고, 빈칸을 하나로 맞춘다. 읽어서 같은 말이면 같은 글이 된다. */
const seen = text => wordsOf(scrubPersonal(plain(text).replace(/\p{Default_Ignorable_Code_Point}|(?!\s)\p{Cc}/gu, ''))).join(' ')
/** 양끝의 문장부호, 따옴표, 강조 표시를 벗긴 낱말. */
const bareWords = text => wordsOf(text.toLowerCase()).map(word => word.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '')).filter(Boolean)
const unmark = line => line.replace(/^\s*(?:[-*>]\s+)?/, '').replace(/^[\s*_`"'“”‘’]+|[\s*_`"'“”‘’]+$/g, '')
const agreement = text => { const word = plain(text).trim().toLowerCase().replace(/[.!~]+$/, ''); return APPROVALS.has(word) ? word : null }
export const isAgreement = text => agreement(text) !== null

/** 글 전체가 따옴표나 백틱 한 쌍으로 묶인 인용인지. '"좁게" 말고 "넓게"'는 아니다. 뒤에 붙은 종결부호는 전각도 같은 것으로 친다. */
const quotedOnly = text => {
  const [, open, inner, close] = /^([\p{Quotation_Mark}\x60])([\s\S]+)([\p{Quotation_Mark}\x60])[.!?。．！？]*$/u.exec(seen(text)) ?? []
  return inner !== undefined && !inner.includes(open) && !inner.includes(close)
}

/**
 * 대조할 말(message)과, 그 말의 자리를 받은 글(NFC로 맞춘 글)의 유니코드 글자 자리로 옮기는 place. 온전한 T3 봉투면 그 안의 요청만, T3 인용이면 인용은 AI의 말로 두고 댓글을 대조한다.
 * 앱의 안내는 보지 않으므로 안내에만 있는 구절은 근거가 못 되고, 안내와 우연히 겹치는 사람의 말은 막히지 않는다.
 * 풀지 못한 봉투와 인용은 그대로 넘기고, 표가 남은 글은 사람의 글로 치지 않는다.
 */
function spokenIn(rawMessage) {
  const raw = plain(rawMessage)
  const { text, at } = spokenMessage(raw)
  return { message: text, place: index => [...raw.slice(0, at(index))].length }
}

/** 인용의 해시. 새 글에 그 말이 섞였는지 나중에 말 없이도 확인할 수 있게 견줄 때 쓰는 글로 만든다. */
export const quoteHashOf = quote => hash(seen(quote))
/** 해시만 남은 인용이 새 글에 그대로 들어갔는지. */
export const hasHashedQuote = (text, { quoteHash, words }) => {
  const all = wordsOf(seen(text))
  return Number.isInteger(words) && all.some((_, i) => i + words <= all.length && hash(all.slice(i, i + words).join(' ')) === quoteHash)
}

/** 대조할 때 적어 둔 자리에서 인용을 되찾는다. 낱말 가운데서 끝난 인용도 찾고, 말이 바뀌었으면 null이다. */
export function quoteAt(rawMessage, { start, words, quoteHash }) {
  if (!Number.isSafeInteger(start) || !Number.isInteger(words)) return null
  let quote = ''
  for (const char of [...plain(rawMessage)].slice(start, start + 500)) {
    quote += char
    if (wordsOf(quote).length > words) return null
    if (quote.trim() === quote && quoteHashOf(quote) === quoteHash) return quote
  }
  return null
}

/** 원래 글에 없던 말줄임이 새 글에 생겼는지. */
export function omits(before, after) {
  const [was, now] = [before, after].map(text => text.replace(SPELLED, name => name.includes('생략') ? name : ' '))
  return OMISSIONS.some(mark => mark.test(now) && !mark.test(was))
}

/** 직전 답의 마지막 문단(세 줄 이하)이 위키에 남길 한 줄을 적어 확인을 물었으면 그 한 줄. 어느 줄인지 하나로 정해지지 않으면 null이다. */
export function approvedLineIn(previousAnswer) {
  const answer = plain(previousAnswer)
  if (hasAssistantCitation(answer) || hasIndirectNotice(answer)) return null
  const lines = (answer.trim().split(/\n[ \t]*\n/).at(-1) ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length || lines.length > 3 || !(ASKED.test(unmark(lines.at(-1))) || lines.some(line => line.includes(MARK)))) return null
  const rest = lines.map(line => unmark(unmark(line).replace(MARK, '').trim().replace(ASKED, ''))).filter(Boolean)
  return rest.length === 1 ? rest[0] : null
}

/** 이번 말이 통째로 한 낱말 동의이고 직전 답이 확인을 물었으면 그 한 줄. */
export function approvedBy(rawMessage, previousAnswer) {
  const { message } = spokenIn(rawMessage)
  const { pieces } = splitSpeechPieces(message)
  return pieces.length === 1 && pieces[0].kind === 'own' && agreement(message) ? approvedLineIn(previousAnswer) : null
}

// 인용·붙여넣기를 뺀 글에서 근거가 끝나는 줄까지 본다. 뒤에 덧붙인 알림이
// 그 앞에서 사람이 직접 고친 말까지 무효로 만들지는 않는다.
function noticeBeforeEvidence(ownText, quote) {
  const at = ownText.lastIndexOf(quote)
  const end = at < 0 ? -1 : ownText.indexOf('\n', at + quote.length)
  return hasIndirectNotice(end < 0 ? ownText : ownText.slice(0, end))
}

// 한 쪽에 서로 독립인 제한이 여럿일 수 있다. 값이나 상한/하한은 이 식별자에
// 넣지 않는다. 무엇을 교체했는지는 검토자가 지정한 이전 쪽으로만 결정한다.
export const DIRECTIVE_KEYS = Object.freeze(['issuer', 'authority', 'subject', 'purpose', 'scope', 'constraint'])
export const sameDirective = (a, b) => Boolean(a && b && DIRECTIVE_KEYS.every(key => a[key] === b[key]))
const invalid = message => { throw new WikiError('INVALID_INPUT', message) }
export function directiveInstant(value) {
  const date = typeof value === 'string' && /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.exec(value)
  if (!date || !Number.isFinite(Date.parse(value)) || !new Date(date[1]).toISOString().startsWith(date[1])) {
    invalid('지시 시각은 날짜와 시간대를 포함한 ISO 8601 형식으로 적어 주세요')
  }
  return new Date(value).toISOString()
}

// 화를 내거나 부탁할 때는 시키는 말도 물음처럼 끝난다. "빼라니까", "없애 줄래?"는 답을 묻는 말이 아니다.
export const TOLD = /(?:[라다자]니[까깐]|(?:줄래|주실래|주겠어|주시겠어|주겠니|(?:줄|주실)\s*수\s*있(?:어|나|니|을까)|주(?:시)?면\s*안\s*(?:돼|되나|될까)))요?[?!~.。]*$|주시겠습니까[?.。]*$/u

// 인용 대조는 발언의 위치만 확인한다. 지시 여부는 호출자가 명시하며, 자동 턴,
// 위임 봉투, 따옴표 속 발언, 질문과 제안은 지시로 제출해도 거절한다.
function directStatement(rawMessage, quote) {
  const visible = text => plain(text).normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
  // 봉투는 받은 글자 그대로일 때만 푼다. 모양을 맞춘 뒤에 풀면 전각으로 흉내 낸 봉투도 풀린다.
  const message = visible(spokenIn(rawMessage).message)
  if (hasAssistantCitation(message)) return false
  if (isNoise(message) || /(?:^|\n)\s*(?:\[(?:T3 Code\b|자동\s*예약|위임|automation\b|subagent\b)|# AGENTS\.md\b|<\/?(?:task-notification|system-reminder|subagent_notification)\b)/i.test(message)) return false
  const wanted = visible(quote).trim()
  const { classification, ownText } = splitSpeechPieces(message)
  if (classification !== 'human_own' || hasIndirectNotice(ownText)) return false
  const at = ownText.indexOf(wanted)
  if (at < 0 || ownText.lastIndexOf(wanted) !== at) return false
  const before = ownText.slice(0, at).split(/[.!?。\n]/).at(-1)
  const after = ownText.slice(at + wanted.length).match(/^[^.!?。\n]*[.!?。]?/)[0]
  const sentence = (before + wanted + after).trim()
  const quoted = /[\p{Quotation_Mark}\x60]/u
  const question = /\?|(?:어때|까|까요|인가요|나요|는가|냐)[.!。]*$/u
  const proposal = /(?:^|\s)제안|\b(?:suggest(?:ion)?|propos(?:e|al)|maybe|perhaps|what if|how about|should we|could we)\b/iu
  return !quoted.test(sentence) && (TOLD.test(sentence) || !question.test(sentence)) && !proposal.test(sentence)
}

/** decision은 previousId가 식별자 없이 말로 정한 결정인지다. 그런 결정을 거둘 때는 식별자와 발언 시각을 묻지 않는다. */
export function normalizeDirective(input, { userMessage, quote, verified, saidAt, decision = false }) {
  const unsaid = message => { throw new WikiError('EVIDENCE_REQUIRED', message) }
  if (input?.source !== 'user' || verified !== 'said') {
    unsaid('지시는 사람이 직접 한 말로만 남기거나 거둬요. 그 말 전체를 userMessage에, 그 말의 한 구절을 evidence.quote에 넣어 주세요. "네"처럼 동의만 한 말로는 하지 못해요')
  }
  if (!directStatement(userMessage, quote)) {
    unsaid('인용한 문장이 물음이나 제안, 옮긴 말로 보여요. 사람이 시킨 문장 안에서만 구절을 골라 evidence.quote에 다시 넣어 주세요. 시킨 문장이 없으면 지시가 아니에요')
  }
  const start = decision && saidAt === undefined ? null : directiveInstant(saidAt)
  const { action, previousId, until } = input
  const directive = { source: 'user', action }
  for (const key of decision ? [] : DIRECTIVE_KEYS) {
    const id = input[key]
    if (typeof id !== 'string' || !/^[a-z][a-z0-9._:-]{0,63}$/.test(id)) invalid(`directive.${key}에 개인 정보가 없는 짧은 식별자를 적어 주세요`)
    directive[key] = id
  }
  if (!['set', 'replace', 'withdraw'].includes(action)) invalid('지시의 동작을 확인해 주세요')
  if (action === 'set' ? previousId !== undefined : typeof previousId !== 'string' || !/^(?:fix|note)\/[a-f0-9]{12}$/.test(previousId)) {
    invalid('교체하거나 철회할 때만 directive.previousId에 앞선 지시의 쪽 id를 적어 주세요')
  }
  if (previousId) directive.previousId = previousId
  if (until !== undefined) {
    directive.until = directiveInstant(until)
    if (action === 'withdraw' || directive.until <= start) invalid('철회에는 기한이 없고 지시의 기한은 발언보다 뒤여야 해요')
  }
  return directive
}

/**
 * 근거를 대조한다. 통과하면 { ok: true, mode, start, words, quoteHash, approvedLineHash? }, 아니면 { ok: false, code, detail }.
 * start는 받은 글 전체(rawMessage를 NFC로 맞춘 글)에서 인용이 시작하는 유니코드 글자 자리다. T3 봉투째 받았으면 봉투의 첫 글자부터 세고,
 * 안내에 같은 구절이 있어도 요청 안의 자리를, T3 인용이면 댓글 안의 자리를 가리킨다. 어느 쪽에도 사람의 말은 들어 있지 않다.
 */
export function verifyCorrectionEvidence({ rawMessage, previousAnswer = null, quote, fieldsToWrite, prevBody = null }) {
  const refuse = code => ({ ok: false, code, detail: DETAILS[code] })
  const { message, place } = spokenIn(rawMessage)
  const wanted = plain(quote).trim()
  const fields = Object.fromEntries(Object.entries(fieldsToWrite).filter(([, value]) => value).map(([name, value]) => [name, plain(value)]))
  if (containsSecret(wanted) || containsSecret(fields)) return refuse('SECRET_DETECTED')
  if (hasAssistantCitation(message) || Object.values(fields).some(hasAssistantCitation)) return refuse('NO_OWN_TEXT')
  if (prevBody !== null && omits(plain(prevBody), fields.body ?? '')) return refuse('UNEXPLAINED_OMISSION')

  if (agreement(wanted)) {
    const line = approvedBy(message, previousAnswer)
    if (line === null || agreement(wanted) !== agreement(message) || seen(unmark(fields.note ?? '')) !== seen(line) || fields.body) return refuse('APPROVAL_NOT_MATCHED')
    return { ok: true, mode: 'approval_exception', start: place(message.search(/\S/)), words: 1, quoteHash: quoteHashOf(wanted), approvedLineHash: hash(line) }
  }

  const { classification, pieces, ownText } = splitSpeechPieces(message)
  if (classification !== 'human_own' || quotedOnly(ownText) || noticeBeforeEvidence(ownText, wanted)) return refuse('NO_OWN_TEXT')
  const copied = seen(wanted)
  const words = wordsOf(copied).length
  if (words < 1 || words > QUOTE_WORDS) return refuse('QUOTE_WORD_COUNT')
  const found = []
  for (const piece of pieces) for (let at = piece.text.indexOf(wanted); at >= 0; at = piece.text.indexOf(wanted, at + 1)) found.push({ piece, at })
  const own = found.filter(({ piece }) => piece.kind === 'own')
  if (!own.length) return refuse('QUOTE_NOT_IN_OWN')
  if (own.length > 1) return refuse('QUOTE_AMBIGUOUS')
  if (found.length > 1) return refuse('QUOTE_IN_NON_OWN')

  const written = Object.values(fields).map(seen)
  if (written.some(text => text.includes(copied))) return refuse('QUOTE_COPIED_TO_TEXT')
  const runs = list => list.slice(COPIED_WORDS - 1).map((_, i) => list.slice(i, i + COPIED_WORDS).join(' '))
  const spoken = new Set(runs(bareWords(seen(ownText))))
  if (runs(bareWords(written.join('\n'))).some(run => spoken.has(run))) return refuse('TRANSCRIPT_TOO_LONG')
  const [{ piece, at }] = own
  return { ok: true, mode: 'said', start: place(piece.utf16Start + at), words, quoteHash: quoteHashOf(wanted) }
}
