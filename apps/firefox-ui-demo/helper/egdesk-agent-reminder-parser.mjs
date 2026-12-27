// Flag EGDESK_AGENT_REMINDERS (default off): what time a person asked an Agent to say something again at. Rules only: no model is asked and nothing is written.
// It answers with a proposal the person still has to confirm, with a notice (the time is unclear, has passed, repeats, or the words hold a private value), or with neither.
// A time alone is no request ("30일이 마감이에요"), a request alone has no time, and a time that belongs to the thing asked about ("내일 날씨 알려 줘") is asked now, not then.
// What the rules do not know (weekdays, next week, two times in one sentence) is a notice, never a guess: the wrong day would be worse than asking again.
import { REMINDER_LIMITS, reminderSummary, workflowStoreError } from './egdesk-workflow-store.mjs'

export const REMINDER_PROMPT = '아직 잡지는 않았어요. 그날로 잡을까요?'
export const REMINDER_NOTICES = Object.freeze({
  TIME_UNCLEAR: '언제 말씀드릴지 분명하지 않아 약속을 잡지 않았어요. "30일 오전 9시에 다시 말해 줘"처럼 날짜와 시각을 적어 주세요.',
  TIME_PASSED: '이미 지난 때라 약속을 잡지 않았어요. 앞으로 올 날짜와 시각을 적어 주세요.',
  TIME_TOO_FAR: '1년 안의 약속만 받을 수 있어 잡지 않았어요.',
  REPEATING: '되풀이하는 약속은 아직 받지 못해요. 한 번 말씀드릴 날짜와 시각을 적어 주세요.',
  PRIVATE: '비밀번호, 인증키, 주민번호, 카드번호처럼 남기지 않는 값이 들어 있어 약속을 잡지 않았어요. 그 값을 빼고 다시 적어 주세요.',
})
const NOTHING_NAMED = '이 대화에서 나눈 이야기'
const MAX_TEXT = 16_000
const DEFAULT_HOUR = 9
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR

// ---- the clock where the person is ----

/** tzOffsetMin as Date.prototype.getTimezoneOffset() gives it (Seoul: -540); null: the clock of this computer. */
function clockAt(tzOffsetMin) {
  if (tzOffsetMin === null) return {
    parts: ms => { const d = new Date(ms); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), min: d.getMinutes() } },
    ms: ({ y, m, d, h = 0, min = 0 }) => new Date(y, m - 1, d, h, min).getTime(),
    offset: ms => new Date(ms).getTimezoneOffset(),
  }
  return {
    parts: ms => { const d = new Date(ms - tzOffsetMin * MINUTE); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes() } },
    ms: ({ y, m, d, h = 0, min = 0 }) => Date.UTC(y, m - 1, d, h, min) + tzOffsetMin * MINUTE,
    offset: () => tzOffsetMin,
  }
}
const two = value => String(value).padStart(2, '0')
/** '12월 30일 09:00', where the person was when it was agreed. */
export function reminderClockText(ms, tzOffsetMin = null) {
  const { m, d, h, min } = clockAt(tzOffsetMin).parts(ms)
  return `${m}월 ${d}일 ${two(h)}:${two(min)}`
}
function dueLabel(clock, ms, now) {
  const { y, m, d, h, min } = clock.parts(ms)
  return `${y === clock.parts(now).y ? '' : `${y}년 `}${m}월 ${d}일 ${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${two(min)}`
}

// ---- what the words can hold ----

const COUNT = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열한: 11, 열두: 12, 열: 10 }
const DAYS = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 열흘: 10, 일주일: 7 }
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const N = `(\\d{1,4}|${Object.keys(COUNT).join('|')})`
const count = word => COUNT[word] ?? Number(word)
const LATER = '(?: ?(?:쯤|정도))? ?(?:뒤|후|있다가|이따가)'
const PART = '(오전|오후|아침|새벽|낮|점심|저녁|밤)'
const MONTH = `(${MONTHS.map(name => `${name.slice(0, 3)}(?:${name.slice(3)})?`).join('|')})\\b\\.?`
const monthOf = name => MONTHS.findIndex(month => month.startsWith(name.slice(0, 3))) + 1
// Each token: what it is and what it says. The first that matches at a place wins, so the longer ones come first.
const TOKENS = [
  ['repeat', /(?<![가-힣])(?:매일|매주|매달|매월|매년|매시간?|매분기?|격[일주월])|(?:날|주|달|해|아침|점심|저녁|밤|새벽|주말|평일|휴일|월말|월초|분기|[월화수목금토일]요일) ?마다/],
  ['repeat', new RegExp(`(?:${PART} ?)?${N} ?시 ?마다|(?:매 ?)?${N} ?(?:분|시간|일|주일?|개월|달|년) ?마다|(?<![가-힣])매 ?${N} ?(?:분|시간|일|주일?|개월|달|년)|(?:${Object.keys(DAYS).join('|')}) ?마다`)],
  ['repeat', new RegExp(`(?:하루|이틀|사흘|일주일|${N} ?(?:시간|주일?|개월|달|년)) ?에 ?${N} ?(?:번|회)씩?`)], // not "30일에 한 번": that is a date
  ['repeat', /\bevery ?(?:(?:\d{1,3}|other|second|two|three|four|six) )?(?:minute|hour|day|week|month|year|morning|afternoon|evening|night|\w+day)s?\b|\beach (?:hour|day|week|month|year|morning|evening|night|\w+day)\b/],
  ['repeat', /\b(?:hourly|daily|weekly|biweekly|monthly|yearly)\b(?= ?(?:$|[.,!?]|(?:at|on|to|about|that|from|until)\b))/], // "the weekly report" repeats nothing
  ['later', new RegExp(`${N} ?시간(?: ?(\\d{1,2}) ?분| ?(반))?${LATER}`), ([, h, m, half]) => ({ ms: count(h) * HOUR + (half ? 30 : Number(m ?? 0)) * MINUTE })],
  ['later', new RegExp(`(\\d{1,4}) ?분${LATER}`), ([, m]) => ({ ms: Number(m) * MINUTE })],
  ['later', /\bin (\d{1,4}|an?) (minute|min|hour|hr)s?\b/, ([, n, unit]) => ({ ms: (n.startsWith('a') ? 1 : Number(n)) * (unit.startsWith('m') ? MINUTE : HOUR) })],
  ['after', new RegExp(`(\\d{1,4}) ?일${LATER}`), ([, n]) => ({ days: Number(n) })],
  ['after', new RegExp(`(${Object.keys(DAYS).join('|')})${LATER}`), ([, word]) => ({ days: DAYS[word] })],
  ['after', new RegExp(`${N} ?주(?:일)?${LATER}`), ([, n]) => ({ days: count(n) * 7 })],
  ['after', /\bin (\d{1,4}|an?) (day|week)s?\b/, ([, n, unit]) => ({ days: (n.startsWith('a') ? 1 : Number(n)) * (unit === 'week' ? 7 : 1) })],
  ['unknown', new RegExp(`(?:\\d{1,4}|${Object.keys(COUNT).join('|')}) ?(?:개월|달|년)${LATER}`)],
  ['unknown', /(?:다음|이번|다다음|지난) ?(?:주|달|해)(?: ?[월화수목금토일]요일| ?\d{1,2} ?일)?|[월화수목금토일]요일|주말|월말|월초|연말|연초|말일|글피|내년/],
  ['unknown', /\b(?:next|this|last) (?:week|month|year|\w+day)\b|\b(?:on )?(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\btonight\b|\bthis (?:morning|afternoon|evening)\b/],
  ['date', /(\d{4}) ?년 ?(\d{1,2}) ?월 ?(\d{1,2}) ?일/, ([, y, m, d]) => ({ y: Number(y), m: Number(m), d: Number(d) })],
  ['date', /(?:\bon )?(?<![\w-])(\d{4})[-./] ?(\d{1,2})[-./] ?(\d{1,2})(?!\d)/, ([, y, m, d]) => ({ y: Number(y), m: Number(m), d: Number(d) })],
  ['date', /(\d{1,2}) ?월 ?(\d{1,2}) ?일/, ([, m, d]) => ({ m: Number(m), d: Number(d) })],
  ['date', /(?:\bon )?(\d{1,2})\/(\d{1,2})(?![\d/분]| ?분기)/, ([, m, d]) => ({ m: Number(m), d: Number(d) })],
  ['date', new RegExp(`(?:\\bon )?\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (\\d{4})\\b)?`), ([, name, d, y]) => ({ ...(y ? { y: Number(y) } : {}), m: monthOf(name), d: Number(d) })],
  ['date', new RegExp(`(?:\\bon )?(?:\\bthe )?\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONTH}(?:,? (\\d{4})\\b)?`), ([, d, name, y]) => ({ ...(y ? { y: Number(y) } : {}), m: monthOf(name), d: Number(d) })],
  ['date', /(?:\bon )?(?:\bthe )?\b(\d{1,2})(?:st|nd|rd|th)\b/, ([, d]) => ({ d: Number(d) })],
  ['unknown', /\d{1,2} ?월(?! ?\d)/],
  ['date', /(\d{1,2}) ?일(?:날(?=[에 ,]))?(?! ?(?:동안|간|째|치|이내|안에|내내|마다))/, ([, d]) => ({ d: Number(d) })],
  ['date', /그저께|그제|어제|오늘|내일모레|낼모레|모레|내일|\bthe day after tomorrow\b|\btomorrow\b|\btoday\b|\byesterday\b/, ([word]) => ({ in: { 그저께: -2, 그제: -2, 어제: -1, yesterday: -1, 오늘: 0, today: 0, 내일: 1, tomorrow: 1 }[word] ?? 2 })],
  ['time', new RegExp(`(?:${PART} ?)?(\\d{1,2}):(\\d{2})(?!\\d)`), ([, part, h, min]) => ({ part, h: Number(h), min: Number(min), whole: h.length === 2 && h[0] === '0' })],
  ['time', new RegExp(`(?:${PART} ?)?${N} ?시(?!간)(?: ?(\\d{1,2}) ?분| ?(반)(?=에|쯤|경|[^가-힣]|$))?`), ([, part, h, min, half]) => ({ part, h: count(h), min: half ? 30 : Number(min ?? 0) })],
  ['time', /(?:\bat )?\b(\d{1,2})(?::(\d{2}))? ?([ap])\.?m\b\.?/, ([, h, min, half]) => ({ part: half === 'a' ? '오전' : '오후', h: Number(h), min: Number(min ?? 0) })],
  ['time', /\bat (\d{1,2})(?::(\d{2}))?\b/, ([, h, min]) => ({ h: Number(h), min: Number(min ?? 0) })],
  ['time', /정오|(?:\bat )?\bnoon\b/, () => ({ part: '낮', h: 12, min: 0 })],
  ['vague', /자정|(?:\bat )?\bmidnight\b|\b(?:in the |at )?(?:morning|afternoon|evening|night)\b|나중|이따가?|조만간|잠시|조금|오전|오후|아침|새벽|점심|저녁|밤/],
].map(([kind, pattern, say]) => ({ kind, say, pattern: new RegExp(pattern.source, 'y') }))
const STARTS = /[\d가-힣a-z]/

// The request. `always`: words that ask for nothing but being told later, so the time in the sentence is theirs whatever stands between.
const GIVE = '(?:줘(?!서|야|도|라고)|주세요|주십시오|주실래요|주시겠어요|줄래|주라(?!고)|줄 수 있(?:어(?!서)|나|니|을까|겠)[가-힣]{0,3}|주면 (?:좋겠|고맙|감사)[가-힣]{0,4})'
const AGAIN = '(?:(?:다시|꼭|좀|한 ?번|더) )*', REMINDER = '(?:리마인드|리마인더)(?: ?(?:하나|알림))?(?:를|을|로)? ?'
const ASKS = [
  // The word alone asks for nothing: "리마인더 취소해 줘", "리마인드 하지 마" and "리마인더 있어?" are no request for one.
  { always: true, pattern: new RegExp(`${AGAIN}(?:(?:챙겨|상기시켜) ?${GIVE}|${REMINDER}${AGAIN}(?:(?:(?:설정|등록|예약|추가) ?)?해|걸어|보내|맞춰|잡아|만들어|넣어) ?${GIVE}|${REMINDER}부탁(?:해요?|드려요|드립니다|드릴게요|합니다)(?=[ .!~]*$)|약속(?:을|으로)? ?(?:잡아|해) ?${GIVE})요?`, 'g') },
  { always: false, pattern: new RegExp(`${AGAIN}(?:알려|말해|말씀해|얘기해|이야기해|일러) ?${GIVE}요?|(?:리마인드|리마인더)(?=[ .!~]*$)`, 'g') },
  { always: true, unless: true, pattern: /(?:\b(?:(?:can|could|would|will) you|(?:do not|don['’]?t|never) (?:forget|fail) to) )?(?:\bplease )?\b(?:remind (?:me|us)|set (?:me |us )?a reminder(?: for)?|tell me again|let me know again)\b(?! (?:what|who|whom|whose|where|when|why|how|which|if|whether)\b)/g },
]
// What stands right before the English request and turns it into a refusal or a question: "you don't have to ...", "why did you ...", "what time will you ...".
const UNASKED = /(?:(?:\b(?:not|never|cannot|no need|stop|dont|didnt)|n['’]t)(?: (?:ever|have|need|want|like|you|to|please|again|even|always|for|bother))*|\b(?:did|does)(?: (?:you|it|they|he|she))?(?: ever)?|\b(?:when|why|what|which|how|who|if)(?: (?:will|would|can|could|should|did|do|does|you|i|it|to|time|day|often))*) $/
const QUOTED = /(?:라고|다고|자고|도록|(?:[가-힣]할|[가-힣]{2}는) (?:거|것))(?:를|을)? ?$/ // "...하라고 알려 줘": what is to be said stands before the request

// "30일에 제출할 계약서 알려 줘" asks about something of that day, now. The word that ties the time to the thing is a verb before a noun; nouns that only end alike ("메일", "매출", "기한", "할인") tie nothing.
const TO_COME = '(?:[가-힣]*(?<!역|분|관)할|[가-힣]*될|(?:들어|나|올라|내려|돌아|찾아|다녀|가져|데려)?(?:갈|올)|[가-힣]*(?:만날|보낼|끝낼|떠날|끝날|열릴|잡힐|걸릴|넘길|맡길|옮길|바꿀|치를|부칠|모실|드릴|건넬|올릴|내릴|돌릴|빌릴|나눌|만들|받을|있을|없을|찾을|넣을|갚을|닫을|맡을|묵을)|낼|볼|쓸|줄|살|팔|뵐)'
const OF_IT = '(?:[가-힣]*(?:하|되)는|(?:들어|나|올라|내려|돌아|찾아|다녀|가져)?(?:가|오)는|(?:있|없|열리|잡히|걸리|끝나|만나|떠나|보내|내|받|주|쓰|보|쉬|맡|넘기|치르)는|[가-힣]+일인|(?:마감|만기|납기|만료|휴무)인|예정(?:된|인)?|필요한|(?:대|관)(?:한|해|해서))'
const DONE = '(?:[가-힣]+(?<!기|제|권|북|무|상|하|시|신|또|급|중요|간단|특별|가능|최소|최대)한|한(?! (?:번|건|개|시간|달|주|분|명|곳|가지|장) )|[가-힣]*(?:된|던)|보낸|받은|온|나온|나간|들어온|들어간|돌아온|다녀온|잡은|잡힌|열린|만난|끝난|맡은|맡긴|넘긴|올린|끝낸|낸|쓴)'
const TIED = new RegExp(`^ ?${AGAIN}(?:${TO_COME}|${OF_IT}) `)
const TIED_BEFORE = new RegExp(`^ ?${AGAIN}${DONE} `)
const TIED_FARTHER = new RegExp(`^ ?(?:[^ ]{1,20}(?:에서|에게|한테|께|에|으로|로|와|과|랑|하고|을|를|이|가) ){1,3}(?:${TO_COME}|${OF_IT}) `) // "30일에 하늘테크에 보낼 견적 알려 줘"
const ITSELF = /^ ?(?:(?:[^ ]{3,}|[^ ][^ 는]) (?:거|것)[을를]?|[^ ]+ (?:때|시간|차례|날)[가이]? ?(?:(?:됐|되었)다고|라고)) ?$/ // "30일에 결제할 거", "30일에 정산할 때 됐다고 알려 줘": what is to be said, though "할 거" and "하는 거" ask what there is
/** Does the time belong to the thing asked about? between: what stands between it and the request. Nothing of a day to come is done yet: "내일 오전 9시에 받은 계약서 다시 말해 줘" is said tomorrow. */
function tiedToNoun(between, { tokens }, plain) {
  const ahead = tokens.some(token => ['later', 'after'].includes(token.kind) || token.in > 0)
  return (TIED.test(between) && !ITSELF.test(between)) || (!ahead && TIED_BEFORE.test(between)) || (plain && TIED_FARTHER.test(between))
}

const ADDRESS = /https?:\/\/[\x21-\x7e]+|www\.[\x21-\x7e]+|[\w.+-]{1,64}@[\w-]{1,64}(?:\.[\w-]{1,64})+/y // the numbers in it are no time
/** The tokens of a sentence, joined into phrases where nothing but a space or comma stands between them. */
function phrasesOf(sentence) {
  const phrases = []
  for (let at = 0; at < sentence.length;) {
    ADDRESS.lastIndex = at
    const address = ADDRESS.exec(sentence)
    if (address) { at += address[0].length; continue }
    let hit = null
    if (STARTS.test(sentence[at])) for (const { kind, pattern, say } of TOKENS) {
      pattern.lastIndex = at
      const match = pattern.exec(sentence)
      if (match) { hit = { kind, start: at, end: at + match[0].length, ...(say?.(match) ?? {}) }; break }
    }
    if (hit) {
      const last = phrases.at(-1)
      if (last && /^[ ,]*$/.test(sentence.slice(last.end, hit.start))) { last.tokens.push(hit); last.end = hit.end }
      else phrases.push({ start: hit.start, end: hit.end, tokens: [hit] })
      at = hit.end
    } else {
      // On to the next place a token may start: a number is never read from its middle, nor a word from inside another one.
      const run = /^(?:\d+|[a-z]+|[가-힣]|.)/su.exec(sentence.slice(at, at + 64))[0]
      at += run.length
    }
  }
  return phrases
}
const AT = /^(?:쯤|경)?(?:에(?:는|도)?|으?로)(?=[ ,.]|$)/
const AFTER_SOMETHING = /(?:[되하오가나내]|으)면[ ,]*$/ // "끝나면 30분 뒤에": counted from something nobody knows the time of
const DEADLINE = /^ ?(?:까지|부터|이후|이전|전에?)/ // "30일까지 보내라고": the time of the thing
const OR = /^(?:이나|나)? ?(?:또는|혹은|아니면|or)?[ ,]*$/ // "내일이나 모레": which one?
/** Does this time say when to tell, and up to where does it reach with its particle? reach: null when it does not; tied: because it belongs to the thing asked about. */
function markOf(sentence, phrase, ask, plain) {
  const rest = sentence.slice(phrase.end), at = AT.exec(rest), next = phrase.end + (at?.[0].length ?? 0)
  if (phrase.start < ask.start && /^[ ,]*(?:쯤)?[ ,]*$/.test(sentence.slice(next, ask.start))) return { reach: next, tied: false }
  if (!at && !(['later', 'after'].includes(phrase.tokens.at(-1).kind) && /^(?:[ ,]|$)/.test(rest))) return { reach: null, tied: false }
  const tied = next < ask.start && tiedToNoun(sentence.slice(next, ask.start), phrase, plain)
  return { reach: tied ? null : next, tied }
}

/** The hours a time of day can mean: none when it makes no sense, two when nobody said morning or afternoon. */
function hoursOf({ part, h, min, whole }) {
  if (!(h <= 23 && min <= 59)) return []
  if (!part) return h === 0 || h > 12 || whole ? [h] : [h % 12, h % 12 + 12]
  if (h > 12) return ['오후', '저녁', '밤'].includes(part) ? [h] : []
  const within = (from, to) => h >= from && h <= to
  if (part === '오전') return [h % 12]
  if (part === '오후') return [h % 12 + 12]
  if (part === '새벽') return h === 12 || within(1, 6) ? [h % 12] : []
  if (part === '아침') return within(5, 11) ? [h] : []
  if (part === '낮' || part === '점심') return within(10, 11) ? [h] : h === 12 || within(1, 5) ? [h % 12 + 12] : []
  return within(part === '밤' ? 7 : 5, 11) ? [h + 12] : [] // 저녁, 밤: midnight belongs to one day or the next, so it is asked
}

/** { dueAt, assumed } or the code of a notice. */
function whenOf(tokens, now, clock) {
  if (tokens.some(token => token.kind === 'repeat')) return 'REPEATING'
  if (tokens.some(token => ['unknown', 'vague'].includes(token.kind))) return 'TIME_UNCLEAR'
  const of = kind => tokens.filter(token => token.kind === kind)
  const [later] = of('later'), [after] = of('after'), [date] = of('date'), [time] = of('time')
  if (of('time').length > 1 || of('date').length + of('after').length + of('later').length > 1 || (later && time)) return 'TIME_UNCLEAR'
  if (later) return later.ms > 0 ? { dueAt: now + later.ms, assumed: false } : 'TIME_UNCLEAR'
  const today = clock.parts(now), day = ({ y, m, d }) => Date.UTC(y, m - 1, d)
  const real = ({ y, m, d }) => { const there = new Date(Date.UTC(y, m - 1, d)); return there.getUTCMonth() === m - 1 && there.getUTCDate() === d }
  const onward = days => { const d = new Date(day(today) + days * DAY); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() } }
  let on = today
  if (after) {
    if (!(after.days > 0)) return 'TIME_UNCLEAR'
    if (after.days > 3660) return 'TIME_TOO_FAR'
    on = onward(after.days)
  } else if (date && Object.hasOwn(date, 'in')) on = onward(date.in)
  else if (date) {
    const { y, m, d } = date
    if (!(d >= 1 && d <= 31) || (m !== undefined && !(m >= 1 && m <= 12))) return 'TIME_UNCLEAR'
    if (y !== undefined) on = { y, m, d }
    else if (m !== undefined) {
      on = { y: today.y, m, d }
      // Without a year the nearer one is meant: 5 January said in December is ahead, 3 December said on the 26th has passed.
      if (day(on) < day(today)) { const next = { y: today.y + 1, m, d }; if (day(next) - day(today) <= day(today) - day(on)) on = next }
    } else {
      on = { y: today.y, m: today.m, d }
      for (let i = 0; i < 3 && (day(on) < day(today) || !real(on)); i++) on = on.m === 12 ? { y: on.y + 1, m: 1, d } : { y: on.y, m: on.m + 1, d }
    }
    if (!real(on)) return 'TIME_UNCLEAR'
  }
  if (!time) {
    if (after) { const dueAt = clock.ms({ ...on, h: today.h, min: today.min }) + now % MINUTE; return { dueAt, assumed: false } } // three days from now is this time of day
    if (day(on) < day(today)) return 'TIME_PASSED'
    if (day(on) === day(today)) return 'TIME_UNCLEAR' // today, but when?
    return { dueAt: clock.ms({ ...on, h: DEFAULT_HOUR }), assumed: true }
  }
  const hours = hoursOf(time)
  if (!hours.length) return 'TIME_UNCLEAR'
  const at = where => hours.map(h => clock.ms({ ...where, h, min: time.min }))
  const ahead = at(on).filter(ms => ms > now)
  if (ahead.length === 1) return { dueAt: ahead[0], assumed: false }
  if (ahead.length > 1) return 'TIME_UNCLEAR'
  if (date || after) return 'TIME_PASSED'
  return hours.length === 1 ? { dueAt: at(onward(1))[0], assumed: false } : 'TIME_UNCLEAR' // nine in the morning, said at ten: tomorrow's
}

// ---- what is to be said ----

const hasFinal = syllable => (syllable.charCodeAt(0) - 0xac00) % 28 > 0
function wordsLeft(sentence, cuts) {
  let left = sentence
  for (const [start, end] of [...cuts].sort((a, b) => b[0] - a[0])) left = `${left.slice(0, start)} ${left.slice(end)}`
  left = left.replace(/ {2,}/g, ' ').trim().replace(/^[가-힣]{1,8}(?:아|야|님|씨) ?, ?/, '').replace(/^[ ,.!?]+|[ ,.!?]+$/g, '')
  left = left.replace(/^(?:please|to|that|about)\b ?/i, '')
  left = left.replace(/ ?(?:하라고|하자고|해야 한다고|해야 된다고|하는 거|하는 것|할 거|할 것|이라고)(?:를|을)?$/, '').trim()
  if (/^(?:이|그|저) ?(?:거|것|얘기|이야기|말|일|건)?(?:를|을)?$/.test(left)) return '' // "that one": the words before say which
  const particle = /([가-힣])([을를])$/.exec(left)
  return particle && hasFinal(particle[1]) === (particle[2] === '을') ? left.slice(0, -1) : left
}
function clip(words) {
  if (words.length <= REMINDER_LIMITS.summaryChars) return words
  return `${words.slice(0, REMINDER_LIMITS.summaryChars - 1).replace(/[\ud800-\udbff]$/, '')}…`
}

/** proposeReminder({ text, now, tzOffsetMin }) -> { proposal: null | { dueAt, dueLabel, summary, timeAssumed, tzOffsetMin, promptText }, notice: null | { code, text } } */
export function proposeReminder({ text, now, tzOffsetMin = null } = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw workflowStoreError('INVALID_REMINDER', 'now must be a time in milliseconds', 400)
  if (tzOffsetMin !== null && !(Number.isInteger(tzOffsetMin) && Math.abs(tzOffsetMin) <= 840)) throw workflowStoreError('INVALID_REMINDER', 'Invalid reminder tzOffsetMin', 400)
  const nothing = { proposal: null, notice: null }, tell = code => ({ proposal: null, notice: { code, text: REMINDER_NOTICES[code] } })
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) return nothing
  const sentences = text.normalize('NFC').split(/(?<=[.!?])\s+|[\r\n]+/).map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean)
  // The last sentence that asks: what comes before it is what it is about.
  let index = -1, ask = null
  for (let i = sentences.length - 1; i >= 0 && !ask; i--) {
    const lower = sentences[i].toLowerCase()
    if (lower.length !== sentences[i].length) continue // places in the two must be the same
    for (const { always, unless, pattern } of ASKS) for (const match of lower.matchAll(pattern)) {
      if ((ask && match.index <= ask.start) || (unless && UNASKED.test(lower.slice(Math.max(0, match.index - 80), match.index)))) continue
      ask = { start: match.index, end: match.index + match[0].length, always, again: /다시|꼭|더 /.test(match[0]) }
    }
    index = i
  }
  if (!ask) return nothing
  const sentence = sentences[index], lower = sentence.toLowerCase(), phrases = phrasesOf(lower)
  const quoted = QUOTED.test(lower.slice(0, ask.start)), marked = phrases.map(phrase => ({ ...phrase, ...markOf(lower, phrase, ask, !ask.always && !quoted && !ask.again) }))
  let meant = marked.filter(phrase => phrase.reach !== null)
  // Something is to be said, but the only time in the sentence is that of the thing: when, then?
  if (!meant.length && (ask.always || quoted || ask.again) && marked.some(phrase => phrase.tied)) return tell('TIME_UNCLEAR')
  if (!meant.length && (ask.always || quoted)) meant = phrases.filter(phrase => phrase.tokens.some(token => token.kind !== 'vague')).map(phrase => ({ ...phrase, reach: phrase.end }))
  if (meant.some(phrase => DEADLINE.test(lower.slice(phrase.end)) || AFTER_SOMETHING.test(lower.slice(0, phrase.start)))) return tell('TIME_UNCLEAR')
  if (!meant.length) return nothing
  if (meant.length > 1) return tell(meant.some(phrase => phrase.tokens.some(token => token.kind === 'repeat')) ? 'REPEATING' : 'TIME_UNCLEAR')
  const before = phrases.filter(phrase => phrase.end <= meant[0].start).at(-1), between = before && lower.slice(before.end, meant[0].start)
  if (before && between.trim() && OR.test(between)) return tell('TIME_UNCLEAR')
  const [phrase] = meant, dated = part => part.tokens.some(token => ['date', 'after', 'later', 'unknown', 'repeat'].includes(token.kind))
  if (!dated(phrase) && phrases.some(other => other.start !== phrase.start && dated(other))) return tell('TIME_UNCLEAR') // the day stands elsewhere in the sentence: is it this one's?
  const clock = clockAt(tzOffsetMin), when = whenOf(phrase.tokens, now, clock)
  if (typeof when === 'string') return tell(when)
  if (!Number.isSafeInteger(when.dueAt)) return tell('TIME_UNCLEAR')
  if (when.dueAt < now + REMINDER_LIMITS.minLeadMs) return tell('TIME_PASSED')
  if (when.dueAt > now + REMINDER_LIMITS.maxLeadMs) return tell('TIME_TOO_FAR')
  const words = wordsLeft(sentence, [[phrase.start, phrase.reach], [ask.start, ask.end]]) || sentences[index - 1] || NOTHING_NAMED
  let summary
  try { summary = reminderSummary(clip(words)) }
  catch (error) { if (error.code === 'PRIVATE_WORKFLOW_DATA') return tell('PRIVATE'); throw error }
  return { proposal: { dueAt: when.dueAt, dueLabel: dueLabel(clock, when.dueAt, now), summary, timeAssumed: when.assumed, tzOffsetMin: clock.offset(when.dueAt), promptText: REMINDER_PROMPT }, notice: null }
}
