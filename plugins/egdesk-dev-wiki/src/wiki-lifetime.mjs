import { TOLD } from './corrections.mjs'
import { readWikiGit } from './wiki-upkeep.mjs'
import { spokenMessage } from './conversation.mjs'
import { deadlineTime } from './directive-context.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { WikiError } from './schema.mjs'

const DAY = 86_400_000
const KST = 9 * 3600_000
const HASH = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/

/** 쪽의 기한. by가 'ai'면 기록한 AI가 적은 때이고, 사람의 말에서는 찾지 못했다. */
export function wikiUntil(value) {
  if (value?.kind === 'date' && typeof value.at === 'string'
      && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(value.at) && Number.isFinite(Date.parse(value.at))) {
    return { kind: 'date', at: new Date(value.at).toISOString(), ...(value.by === 'ai' && { by: 'ai' }) }
  }
  if (value?.kind === 'commit' && HASH.test(value.commit)) return { kind: 'commit', commit: value.commit }
  if (value?.kind === 'pr' && Number.isSafeInteger(value.number) && value.number > 0) return { kind: 'pr', number: value.number }
  return null
}

const DATE = /(\d{4}-\d{2}-\d{2})(?:[ T](\d\d:\d\d)(?::(\d\d)(?:\.\d{1,3})?)?(?:\s*(KST|Z|[+-]\d\d:\d\d))?)?\s*까지/u
const RELATIVE = /(?:^|\s)(오늘|내일|이번\s*주|다음\s*주)\s*까지/u
const WEEKDAY = /(?:(이번|다음)\s*주\s*)?([월화수목금토일])요일\s*까지/u
const MONTH_DAY = /(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*까지/u
const MERGED = /(?:PR\s*#?(\d+)|(?:커밋|commit)\s+([a-f0-9]{40}(?:[a-f0-9]{24})?))[^\n.]{0,80}\bmain\b[^\n.]{0,24}(?:까지|while pending)|PR\s*#?(\d+)\s*[번이가을를]*\s*(?:합[치칠쳐]|머지|병합|merge)[^\n.]{0,12}까지/iu
// 길이로 말한 때: "2주", "30분", "두 시간 반", "이 주". "한 일만", "이 일만", "이 분만", "확인한 시간만"은 길이가 아니다.
const LENGTH = String.raw`(?:\d{1,4}\s*(?:년|개월|달|주일?|일|시간|분)|(?<![가-힣])(?:(?:한두|두세|서너|두어|네댓|너댓|대여섯|예닐곱|석|넉|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(?:시간|주일?|달|해)|(?:일이|이삼|삼사|사오|오륙|육칠|칠팔|팔구)\s*(?:주일?|일|개월|년|분)|[이삼사오육칠팔구십]\s*(?:주일?|개월)|[삼사오육칠팔구십]\s*(?:일|년|분)|일\s*(?:년|개월))|반나절|하루|이틀|사흘|사나흘|나흘|닷새|열흘|보름|일주일)(?:\s*반)?`
const ROUGH = String.raw`(?:며칠|몇\s*(?:일|주일?|달|개월|시간|분))`
// "목록에는 3개월만 보여 줘"의 3개월은 보여 주거나 세거나 남겨 두는 양이다. "안내를 2주 동안 보여 줘"는 그때까지다.
const SHOWN = String.raw`(?:\S*에(?:는|서|서는|만)?\s+)?(?:보여|보이[게는도]|표시|나타[나내낸]|나오게|나열|띄[우워]|그려|세어|세\s*(?:줘|주세요|봐)|집계|합산|합계|계산|조회|검색|찾아|불러|가져|뽑|추[려리]|훑|담아|모아|남[겨기]|보관)`
const AMOUNT = String.raw`(?!(?:\d{1,2}\s*월\s*(?:한\s*달)?|${LENGTH}|${ROUGH})\s*(?:정도|쯤|가량)?(?:(?:만|까지)\s+${SHOWN}|(?<=에(?:는|서는|만|도)?\s+\S{1,6}(?:\s\S{1,3})?\s*(?:정도|쯤|가량)?)\s+${SHOWN}|\s*(?:동안|간)\s+(?:남[겨기]|보관)))`
// "1월 한 달은"처럼 달의 이름으로 말한 때. 지난 달의 일이나 해마다 하는 일은 아니다.
const NAMED_MONTH = String.raw`(?<!(?:작년|지난해|매년|해마다|지난|최근)\s*|\d)(?:(\d{4})\s*년\s*|(올해|내년)\s*)?(\d{1,2})\s*월`
const MONTH = new RegExp(`${NAMED_MONTH}\\s*한\\s*달(?:\\s*(?:동안|내내|간)(?:까지)?|까지|(?=[은는만]))(?=[은는만]?(?:\\s(?!${SHOWN})|[.,!?。]|$))`, 'u')
const LIMITS = new RegExp([DATE, RELATIVE, WEEKDAY, MONTH_DAY, MONTH, MERGED].map(item => item.source).join('|'), 'giu')
// 코드가 시각으로 읽지 못해도 끝나는 때를 말한 대목. "내일 오후 6시까지", "이번 달만", "2주 동안"은 달력으로 정해지고 "배포할 때까지"는 일이 정한다.
const WHEN = String.raw`(?:${LENGTH}|오늘|내일|모레|글피|[월화수목금토일]요일|주말|월말|연말|올해|내년|자정|정오|오전|오후|아침|점심|저녁|밤|새벽|(?:이번|다음|(?<![가-힣])이)\s*(?:주|달|분기|스프린트)|\d{1,4}\s*(?:년|월|일|시)|\d{1,4}(?:[-./:]\d{1,2})+)`
// "이번 주는 코덱스만 써", "오늘은 배포하지 마", "앞으로 일주일은 쓰지 마"도 그때 끝난다. "밤에는"처럼 되풀이되는 때는 아니다.
const THIS = String.raw`(?:오늘(?:\s*하루)?|내일|모레|올해|(?:이번|다음|(?<![가-힣])이)\s*(?:주말?|달|분기|스프린트)(?:\s*한\s*달)?(?:\s*정도)?|(?<!(?:작년|지난해|매년|해마다|지난|최근)\s*|\d)\d{1,2}\s*월(?:\s*한\s*달)?|앞으로\s*(?:${LENGTH})(?:\s*(?:정도|쯤))?)(?=에?[는은]\s)`
// "2주 정도", "일주일쯤"은 만이나 동안이 없어도 그때까지다. 앞뒤의 한 때(2주 전), 되풀이(일주일에 한 번), 걸리는 시간, 크기와 이미 써 본 동안은 아니다.
const AWAY = String.raw`(?:(?:전|뒤|후)(?=에|엔|부터|의|\s|[.,!?。]|$)|이내|안에|만에|내[에로]|간격|주기|단위|마다|씩|분량|치(?=[를는의만]|\s)|짜리|(?:\d{1,3}|한두|두세|두어|서너|[한두세네])\s*(?:번|회|차례)|걸[리려렸린릴립림]|소요|필요|예상|지[나났난날남]|[된됐될]|되[는어었]|넘|남[았은는습음겨기]|보관|기다|밀[린렸려]|쌓[인였]|묵[은었]|일찍|빨리|늦|미[루뤄뤘]|앞당|당겨|(?:쓸|쓰는|읽을|읽는|볼|보는|할|하는|있는|있을|드는|돌[릴리]\S*)\s+(?!걸|거|것|게))`
const TRIED = String.raw`(?:(?!자(?:\s|[.,!?。]|$)|줘|봐(?!서)|[.,!?。\n]).){0,24}?(?:보니|더니|(?:봤|보았|썼|(?<!기로\s?)했|왔|었|았|졌)(?!으면)|(?:써|해|지켜)\s*본(?!\s*(?:뒤|다음|후)))`
const WHEN_SO = String.raw`(?:\s+(?:(?!\S*보고)\S+\s+)?(?!\S*(?:보|[했썼었았봤]으)면|[화장측전지도서표]면)\S*면(?=\s|[.,!?。]|$)|\s+(?:안\s+)?(?:쓴|본|연|간|온|만든|고친|손댄|건드린|바뀐|묵은|쌓인|열린|닫힌|멈춘|한\s+(?=일|작업|것|거|말))\s*)`
// "매일 10분 정도"는 되풀이하는 일의 길이이고, "1월 13일쯤"은 날짜다.
const EACH = String.raw`(?<!\d월\s?|\d|전\s|(?:매[일주달번]|마다|(?:하루|일주일|한\s?[주달번])에)\s(?:한\s|약\s)?)`
const NOT_END = String.raw`(?!(?:은|는|만)?\s*${AWAY})(?!${TRIED})(?!${WHEN_SO})`
const ABOUT = String.raw`${EACH}(?:(?:${LENGTH}|${ROUGH})\s*(?:정도|쯤|가량|남짓|(?:안팎|내외)(?:으?로)?)|${ROUGH}\s*(?:동안|간|(?=만)))(?=(?:은|는|만)?(?:이?야|이?요|이?예요|이에요)?(?:\s|[.,!?。]|$))${NOT_END}`
// "2주 이렇게 써 보자"는 길이만 말하고 써 보자고 했다. "하루 두 줄"은 하루마다이고, "일주일 계획은"은 계획의 크기다.
const BARE = String.raw`${EACH}(?!하루|일이\s)(?:${LENGTH}|${ROUGH})(?=[은는]?\s)(?!\s+(?:\S*(?:은|는|이|가|을|를|의|도)\s|반\s|정도|쯤|가량|남짓))${NOT_END}`
const TRIAL = String.raw`(?=(?:(?!하자|쓰자|줘|[.,!?。\n]).){0,24}?(?:보자|보죠|봅시다|볼게|보고\s*(?:나서\s*)?(?:다시|정하|결정|괜찮|좋으면|바꾸|고치|판단)))`
const CALENDAR = new RegExp(`${AMOUNT}(?:${ABOUT}|${BARE}${TRIAL}|(?:${WHEN}\\s*)+(?:말|(?<=[월달년해]\\s*)(?:초|중순)|안|중|뒤|후|정도|쯤)?\\s*(?:까지|동안|내내|(?=에?만(?:\\s(?!\\s*해도)|[.,!?。]|$)))|(?:${LENGTH})\\s*간(?=[은는만]?(?:\\s|[.,!?。]|$))|${THIS})`, 'gu')
const EVENT = /\S{1,20}\s*(?:때|전|날)\s*까지|다음\s*\S{1,12}까지(?=[만는은])|(?<!\S)(?:(?:잠깐|잠시)\s*(?:동안|간|(?=만))|당분간|한동안|임시로)(?=[은는만]?(?:\s|$))/gu
// 위키가 때로 읽지 못해도 끝을 말했다고 볼 낱말. 이때의 시각은 기록하는 AI가 적어 준 것을 받는다.
const ORDER = String.raw`(?=[^.!?。\n]{0,40}?(?:줘|줘요|세요|[가-힣]자|[해써둬놔마]|말아|[가-힣]라)\s*(?:[.!,。]|$))`
// 길이에 붙은 까지와 동안은 위에서 이미 보았다. 거기서 끝이 아니라고 본 것은 여기서도 아니다.
const LONG = String.raw`(?:${LENGTH}|${ROUGH})\s*(?:정도|쯤|가량)?\s*`
const SOME_END = new RegExp(`(?<!\\S)(?<!${LONG})(?!${LONG}(?:까지|동안))\\S*(?:까지|동안)|${AMOUNT}${BARE}${ORDER}`, 'gu')
// 기한만 따로 적은 앞뒤 문장. "이번 주까지만.", "내일까지는 그렇게 해 줘."는 이 결정에 이어지는 말이라 코드가 스스로 읽는다(SURE).
// "오늘까지.", "한 2주쯤."은 함께 시킨 일의 마감일 수도 있어 되묻기만 한다(ONLY). "내일까지 부탁해."는 일의 마감이다.
const LEAD = String.raw`^(?:단|딱|일단|우선|이건|그건)?,?\s*(?:한|약|대략)?\s*\|`
const BE = String.raw`이?야|이?요|이?예요|이에요|입니다|(?:써|해|가|지켜)\s*(?:보자|보죠|봅시다|봐|봐요|볼게|볼게요|보고\s[^.!?。]{0,20})`
const SURE = new RegExp(`${LEAD}(?:만|은|는|\\s*(?:그렇게|이렇게|그대로|이대로))+\\s*(?:하자|해|(?:적용|유지)?해?\\s*(?:줘|줘요|주세요)|부탁해|${BE})?\\s*[.!。]*$`, 'u')
const ONLY = new RegExp(`${SURE.source}|${LEAD}\\s*(?:${BE})?\\s*[.!。]*$`, 'u')
const LATER = /앞으로|이제부터|다음부터/u
// 다른 일로 넘어가는 이음말. 보고, 참고 같은 이름씨는 아니다.
const JOINED = /(?:(?<![보광재경사창참원로최회신])고|해서|면서|지만|는데|니까)(?:,|\s|$)/u
const flat = value => value.normalize('NFC').replace(/\s+/gu, ' ').trim()

// 한 말에 여러 일이 들어 있으면 인용한 결정이 든 문장의 기한만 그 결정의 것이다.
// "내일까지 초안을 만들어 줘. 앞으로 커밋은 한국어로 써"의 내일은 초안의 마감이다.
function limitOf(text, quote, limits = LIMITS) {
  const sentences = text.split(/(?<=[.!?。！？])\s+|\n+|(?<=줘|줘요|주세요|하자)\s+/u).map(flat).filter(Boolean)
  const wanted = flat(quote)
  const at = sentences.findIndex(item => item.includes(wanted))
  if (at < 0) return ''
  const line = sentences[at], start = line.indexOf(wanted), end = start + wanted.length
  let own = line
  for (const { 0: limit, index } of line.matchAll(limits)) {
    const until = index + limit.length, tail = line.slice(until)
    const between = until <= start ? line.slice(until, start) : index >= end ? line.slice(end, index) : ''
    const other = /^(?:의|\s*(?:한(?!\s*(?:줄|문장|단어|마디|가지|장|쪽|칸|개|번|화면|눈))|된|했던|받은|만든|쓴|나온|올린|모은)\s)/u.test(tail) || /(?:지난|최근)\s*$/u.test(line.slice(0, index)) // 오늘까지 한 일, 지난 2주 동안
      || (until <= start && (LATER.test(between + wanted) || (!/^에?[만는은]/u.test(tail) && JOINED.test(between))))
      || (index >= end && (LATER.test(wanted + between) || JOINED.test(wanted.slice(-3) + between)))
    if (!other) return own
    own = own.slice(0, index) + ' '.repeat(limit.length) + own.slice(until)
  }
  const alone = (item, form) => item && form.test(item.replace(limits, '|')) ? item : ''
  return alone(sentences[at + 1], limits === LIMITS ? SURE : ONLY) || (LATER.test(line) ? '' : alone(sentences[at - 1], SURE))
}

const ownSpeech = text => splitSpeechPieces(spokenMessage(text).text).ownText.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/gu, '')
// "이번 주만 써 줄래?"는 부탁이지 묻는 말이 아니다.
const supposed = text => /만약|예를 들어|가령/u.test(text) || (/[?？]/u.test(text) && !TOLD.test(text.trim()))

/** 인용한 결정에 사람이 끝나는 때를 말한 대목. 달력으로 정해지는 때면 calendar가 true다. 없으면 null. */
export function spokenEnd(text, quote) {
  const spoken = ownSpeech(text)
  for (const limits of [CALENDAR, EVENT]) {
    const own = limitOf(spoken, quote, limits)
    const found = !supposed(own) && own.match(limits)
    if (found) return { words: found[0].trim(), calendar: limits === CALENDAR }
  }
  return null
}

/**
 * 코드가 읽지 못한 끝나는 때를, 기록하는 AI가 읽어 적은 시각으로 채운다. 사람의 말에서 그 결정이 끝나는 때를 찾지 못했으면 받되 by를 'ai'로 두어 사람이 정한 때와 가른다.
 * 달력으로 정해지는 때를 말했는데 비어 있으면 계속 지킬 결정으로 남지 않게 되돌려 묻는다. 다른 일의 마감이나 걸리는 시간이면 none을 받는다.
 */
export function lifetimeGiven(value, text, saidAt, quote, { unread = false } = {}) {
  const end = spokenEnd(text, quote)
  if (value === 'none') return null
  if (value === undefined) {
    if (!end?.calendar) return null
    const heard = new Date(Date.parse(saidAt) + KST).toISOString().slice(0, 16) + '+09:00'
    throw new WikiError('UNTIL_REQUIRED', `사람의 말에 끝나는 때("${end.words}")가 있어요. 이 결정의 기한이면 말한 때(${heard})부터 헤아린 시각을 until에("2주쯤", "며칠"처럼 어림한 길이는 넉넉히 잡아요), 다른 일의 마감이나 걸리는 시간이면 until에 none을 넣어 다시 보내 주세요`)
  }
  const until = wikiUntil({ kind: 'date', at: value })
  if (!until || Date.parse(until.at) <= Date.parse(saidAt)) throw new WikiError('INVALID_INPUT', 'until은 2026-01-02T18:00:00+09:00처럼 시간대까지 적고, 사람이 말한 때보다 뒤여야 해요')
  if (end || limitOf(ownSpeech(text), quote, SOME_END)) return until
  // unread는 맞는지 보라는 알림을 읽을 AI가 없는 정리 담당이다. "앞으로"라고 한 결정이 알림 없이 사라지지 않게 그 때는 적지 않는다.
  return unread && LATER.test(ownSpeech(text)) ? null : { ...until, by: 'ai' }
}

// 달력 표현은 발언 시각의 한국 날짜로 읽는다. 시각이 없는 날짜는 그날 끝까지다. quote를 주면 그 결정에 걸린 기한만 읽는다.
export function lifetimeFromSpeech(text, saidAt, quote) {
  const spoken = ownSpeech(text)
  const clear = /(?:이|그)\s*(?:쪽|기준|규칙)의?\s*(?:기한|기간)(?:은|을)?\s*(?:없애|없도록|없음|해제)/u.test(spoken)
  const own = quote === undefined || clear ? spoken : limitOf(spoken, quote)
  if (supposed(own)) return null
  if (clear) return { kind: 'permanent' }
  const date = DATE.exec(own)
  const said = Date.parse(saidAt)
  if (date) {
    const stamp = Date.parse(date[1] + 'T00:00:00Z')
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== date[1]) return null
    const at = date[2] ? Date.parse(`${date[1]}T${date[2]}:${date[3] || '00'}${!date[4] || date[4] === 'KST' ? '+09:00' : date[4]}`) : stamp + DAY - KST
    return Number.isFinite(at) && at > said ? { kind: 'date', at: new Date(at).toISOString() } : null
  }
  const relative = RELATIVE.exec(own), named = WEEKDAY.exec(own), monthDay = MONTH_DAY.exec(own), monthly = MONTH.exec(own)
  if ((relative || named || monthDay || monthly) && Number.isFinite(said)) {
    const day = Math.floor((said + KST) / DAY) * DAY
    if (monthly && !relative && !named && !monthDay) {
      // 해를 말하지 않았으면 가장 가까운 그 달이다. 그 달이 이미 지났으면 다음 해로 짐작하지 않고 되묻게 둔다.
      const [, year, which, month] = monthly, thisYear = new Date(day).getUTCFullYear(), thisMonth = thisYear * 12 + new Date(day).getUTCMonth()
      const spoken = (year ? Number(year) : which === '내년' ? thisYear + 1 : thisYear) * 12 + Number(month) - 1
      const at = !year && !which && spoken < thisMonth - 6 ? spoken + 12 : spoken
      return month >= 1 && month <= 12 && at >= thisMonth ? { kind: 'date', at: new Date(Date.UTC(Math.floor((at + 1) / 12), (at + 1) % 12) - KST).toISOString() } : null
    }
    const weekday = (new Date(day).getUTCDay() + 6) % 7
    const endOf = days => ({ kind: 'date', at: new Date(day - KST + days * DAY).toISOString() })
    if (relative) return endOf({ 오늘: 1, 내일: 2, 이번주: 7 - weekday, 다음주: 14 - weekday }[relative[1].replace(/\s/g, '')])
    if (named) {
      const gap = '월화수목금토일'.indexOf(named[2]) - weekday
      // 금요일에 말한 "금요일까지"는 오늘인지 다음 주인지 알 수 없고, 이번 주의 지난 요일은 기한이 아니다.
      const ahead = named[1] === '다음' ? gap + 7 : named[1] ? gap : (gap + 7) % 7 || -1
      return ahead < 0 ? null : endOf(ahead + 1)
    }
    const [, year, month, date] = monthDay.map(value => value && Number(value))
    const stamp = [year ?? new Date(day).getUTCFullYear(), year ? null : new Date(day).getUTCFullYear() + 1].filter(Boolean)
      .map(value => Date.UTC(value, month - 1, date)).find(value => value >= day)
    return stamp !== undefined && new Date(stamp).getUTCDate() === date && new Date(stamp).getUTCMonth() === month - 1 ? endOf((stamp - day) / DAY + 1) : null
  }
  const merged = MERGED.exec(own)
  const pr = merged?.[1] ?? merged?.[3]
  return merged ? wikiUntil(pr ? { kind: 'pr', number: Number(pr) } : { kind: 'commit', commit: merged[2] }) : null
}

const HOW_MANY = { 한: 1, 두: 2, 세: 3, 석: 3, 네: 4, 넉: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 한두: 2, 두어: 2, 두세: 3, 서너: 4,
  하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 열흘: 10, 보름: 15 }
const HOW_LONG = { 분: 60_000, 시간: 3600_000, 일: DAY, 주: 7 * DAY, 주일: 7 * DAY }
const SPAN = String.raw`(?:(?<count>\d{1,3})\s*(?<unit>분|시간|일|주일?)|(?<word>한두|두어|두세|서너|다섯|여섯|일곱|여덟|아홉|열|[한두세석네넉])\s*(?<wordUnit>시간|주일?)|(?<days>(?<!오늘\s*)하루|이틀|사흘|나흘|닷새|열흘|보름)|(?<week>일주일))(?<half>\s*반)?\s*(?:정도|쯤)?\s*`
// "두 시간은 걸려"는 걸리는 시간이고 "5일은"은 날짜라서, "은"만 붙은 길이로 보지 않는다.
const FOR = String.raw`${SPAN}(?:만(?!에)|간(?:만|은)?(?![가-힣])|동안|안에|(?:이)?내로|(?<!일\s*)[은는](?!\s*(?:더\s*)?(?:걸[리려릴린렸]|필요|넘|지[나났]|남[았은])))`
// 때의 이름마다 비롯하는 시와 끝나는 시. 기상청 예보 용어의 나눔을 따른다.
const PARTS = { 새벽: [0, 6], 아침: [6, 9], 오전: [NaN, 12], 오후: [12, NaN], 저녁: [18, 21], 밤: [21, 24] }
const HOURS = { ...HOW_MANY, 열한: 11, 열두: 12 }
// 날이 없는 시각은 오늘이고, "점심 전까지"와 "정오까지"는 낮 12시다. "금요일 오후 6시"처럼 읽지 못한 날이 앞에 있으면 오늘로 보지 않는다.
const CLOCK = String.raw`(?:(?<day>오늘|내일|모레|(?:\d{4}\s*년\s*)?\d{1,2}\s*월\s*\d{1,2}\s*일)\s*|(?<!(?:요일|\d\s*일|글피|다음\s*[주달날])\s*(?:새벽|아침|오전|낮|오후|저녁|밤)?\s*))(?:(?<noon>점심|정오|자정)(?:\s*(?:시간|먹기))?|(?<period>새벽|아침|오전|낮|오후|저녁|밤)?\s*(?<clock>(?:(?<!\d)\d{1,2}|열[한두]?|다섯|여섯|일곱|여덟|아홉|[한두세네])\s*시(?!간)(?:\s*\d{1,2}\s*분|\s*반)?|(?<!\d)\d{1,2}:\d{2})|(?<part>새벽|아침|오전|오후|저녁|밤)(?:\s*먹기)?)`
const UNTIL = String.raw`(?<before>\s*(?:이)?전)?\s*까[지진]`
const SINCE = String.raw`\s*(?:부터는?|부턴|이후(?:엔|에는?|로는?)?|에는|엔|(?:이|가)?\s*(?:되면|지나면|넘으면))`
const PAST = '[았었했됐렸쳤졌봤썼났갔왔겼줬]'
const DOING = String.raw`(?:하던|하고\s*있던|하다\s*만|멈춘|멈췄던|중단한|중단했던|맡긴|맡았던|미룬|(?:미뤄|놔|멈춰|세워)\s*(?:둔|뒀던))\s*`
const EARLIER = String.raw`(?:(?:원래|본래|아까|앞선|예전|이전|기존)\s*(?:그\s*)?(?:${DOING})?|(?<!(?:시간|분|일|주|달|년)\s*)전에\s*${DOING})`
const WORK = '(?:일|작업|지시|업무|계획|것|거|걸|건|곳|데)'
const BACK = String.raw`돌아(?:가|와|오)(?![지는게고니]|면(?!\s*[돼된됩좋])|서[^.!?\n]{0,16}게(?:요|[\s.!~]|$))` // "돌아와서 볼게", "돌아오면 알려 줘"는 사람이 스스로 돌아온다는 말이다.
const END = String.raw`(?=\s*(?:줘|주세요|[.!~]|$))`
const MINE = String.raw`(?![^.!?\n]{0,6}(?:게요?(?:[\s.!~]|$)|할래|하려|하겠|거야))` // "이어서 할게"는 사람이 스스로 한다는 말이다.
const KEEP = String.raw`(?:[^.!?\n]{0,12}(?:(?:(?<=[\s을를은는])이어서|이어\s*가|마저|재개)${MINE}|계속\s*(?:해(?!도|야|\s*(?:왔|온\s|오던|봤|본|놨|놓))|하자|하세요|진행)|계속${END})|(?:[을를은는]|부터)?\s*해${END})`
const PLAN = String.raw`(?:지시|계획|일정|순서|로드맵)\s*대로(?=\s*(?:다시\s*)?(?:해|하|진행|가|이어|움직|따라|[.!~]|$))`
const RETURN = String.raw`(?:${EARLIER}|${DOING})(?:(?:${WORK}|대로)[^.!?\n]{0,16}(?:${BACK}|복귀)|${WORK}으?로\s*(?:다시\s*)?넘어(?:가|와))|${EARLIER}${WORK}${KEEP}|${EARLIER}${PLAN}`
// 끝을 정해 다른 일을 시킨 다음이라면 "하던 거 계속해", "하던 거 다시 해", "하던 일로", "원래대로 해"도 돌아가라는 말이다. 그 말만 있으면 지금 하는 일을 이어 가라는 말일 수 있다.
const DO = String.raw`(?:해${END}|하자|하세요|하면\s*[돼된됩]|하고(?=\s*(?:[,.!~]|$)))`
const AGAIN = String.raw`(?:${KEEP}|[^.!?\n]{0,6}다시\s*(?:시작|진행|이어|잡아)${MINE}|(?:[을를은는]|부터)?\s*(?:(?:다시|계속)\s*)?${DO}|(?=\s*(?:[.!~\n]|$))|으?로\s*(?:다시\s*)?(?:${BACK}|돌아가고(?=\s*(?:[,.!~]|$))|복귀|(?:가자|가)${END}|(?=[.!~\n]|$)))`
const NAMED = String.raw`(?:(?!대화|세션|스레드)[가-힣A-Za-z0-9]{1,8}\s+){0,2}` // "하던 화면 작업"처럼 무슨 일인지 함께 말한 것
// "하던 개발 이어서 해"처럼 "하던"이 붙으면 무슨 일이든 받고, "원래"만 붙으면 "원래 색으로 돌려"와 갈리게 일을 뜻하는 말일 때만 받는다.
const RESUME = String.raw`(?:(?:다시|바로|그냥|그만|이제|방금|이어서|네가|너는)\s*)*(?:${RETURN}|(?:(?:${EARLIER}|${DOING})${NAMED}${WORK}|본업)${AGAIN}|(?:${EARLIER})?${DOING}[^.!?\n]{1,16}?(?:(?<=[\s을를은는])이어서|이어\s*가|마저|재개|계속\s*(?:${DO}|진행|[가-힣]{1,3}\s*줘)|다시\s*(?:시작|진행)|으?로\s*(?:다시\s*)?(?:${BACK}|복귀))${MINE}|(?:원래|본래|하던)\s*대로|되?${BACK})`
const AFTER = String.raw`(?:에는?|엔|은|로는?|론|부터는?|부턴)?`
// 잠깐 시킨 일을 먼저 말한 다음에만 돌아가라는 말이다. "내일은 계획대로 진행해", "오후 3시에는 복귀해"는 아니다.
// '원위치'와 '원래 자리로'는 오류 신고("놓으면 원래 자리로 돌아가", "원래 자리로 가 버려")와 갈리게, 앞이 고/다음/뒤/쉼표이고 '가'가 문장 끝일 때만 받는다.
const ANYWAY_TAIL = String.raw`(?=\s*(?:해|하자|하고|하면|진행|가(?:자)?(?=\s*(?:줘|주세요|[.!~\n]|$))|[.!~\n]|$))`
const ANYWAY = String.raw`(?:${RESUME}|(?:계획\s*대로|복귀|그\s*(?:일|작업)[을를]?\s*(?:다시\s*)?(?:재개|이어서|마저))${ANYWAY_TAIL})`
const SPOT_THEN = String.raw`(?:[가-힣]고|(?:다음|뒤|후)${AFTER}|(?<!면|도|야|[예에]요|입니다|이다),)`
const SPOT_BACK = String.raw`(?:원위치|원래\s*자리)로?(?:\s*(?:다시\s*)?(?:복귀${ANYWAY_TAIL}|돌아가(?:자|(?=\s*(?:줘|주세요|[.!~\n]|$))))|${ANYWAY_TAIL})`
// 쉼표나 마침표만으로 이은 말도 받되, "7시까지 회의야. 하던 거 계속해"처럼 사정을 말한 문장 다음은 아니다.
const THEN = String.raw`(?:[가-힣]고|(?:다음|뒤|후)${AFTER}|(?:시간|때|내일|모레|다음\s*[날주]|아침|오전|오후|저녁|밤)(?:에는?|엔|은|부터는?|부턴)|부터는|부턴|나서|(?:[가-힣](?<![화표측정전]))면|다가|[아어여해돼져쳐켜겨려내워와봐]도|(?<!야|[예에]요|입니다|이다)[,.!\n])`
const GO_BACK = new RegExp(String.raw`${RETURN}|(?:[가-힣]고|(?:다음|뒤|후)에?|나서|나면)\s*(?:다시\s*)?되?${BACK}`, 'u')
const RESUMED = new RegExp(String.raw`${THEN}\s*${ANYWAY}|${SPOT_THEN}\s*${SPOT_BACK}`, 'u')
// "두 시간만 자고 올게"는 사람이 자리를 비우는 동안이지 잠깐 시킨 일이 아니다.
const ASKED = String.raw`(?![^.!?\n]{0,80}(?:${PAST}(?:는데|지만|으니|더니|어(?!도)|다|네|습)|(?<!하)게요?\s*(?:[.!~\n]|$)))`
const again = source => source.replace(/\?<(?=[a-z])/gu, '?<_') // 한 식에서 같은 이름의 묶음을 두 번 쓸 수 없다.
const DETOUR = new RegExp([
  String.raw`(?:${FOR}|${CLOCK}${UNTIL}|(?<today>오늘\s*(?:하루|만)))${ASKED}[\s\S]{0,600}?(?:${THEN}(?:\s*${ANYWAY}|[^.!?\n]{0,40}?(?:${RETURN}))|${SPOT_THEN}\s*${SPOT_BACK})`,
  String.raw`${again(SPAN)}(?:(?!전|넘|이상|걸|마다|간격|짜리|만에|[^.!?\n]{0,30}${PAST})(?:[가-힣]{1,6}\s+){0,3}[가-힣]{0,6}(?:고(?:\s*나서)?|다가?)|한\s*(?:다음|뒤|후)에?|(?:뒤|후)${AFTER}|지나면)[\s,]*(?:[가-힣\s]{1,6}면\s*)?${RESUME}`,
  String.raw`(?:${again(CLOCK)}(?<since>${SINCE})|(?<from>내일|모레|다음\s*주)\s*(?:부터는?|부턴|은|에는|엔))[\s,]*${RESUME}`,
].join('|'), 'u')
/** 오전, 오후를 말하지 않은 시각이 다음에 오는 때. "오늘"을 말했으면 오늘 안에서만 찾고, 없으면 null이다. */
function nextClock(hour, minute, said, today) {
  if (minute > 59) return null
  const midnight = Math.floor((said + KST) / DAY) * DAY - KST
  const at = [0, 12, 24].map(half => midnight + ((hour % 12 + half) * 60 + minute) * 60_000).find(time => time > said)
  return today && at > midnight + DAY ? null : new Date(at).toISOString()
}
/** 말한 날과 때를 시각으로 바꾼다. 지났거나, 내일부터의 시각인데 오전인지 오후인지 모르면 null이다. */
function clockEnd({ day: named, noon, period, clock: spoken, part, start }, said) {
  const day = named ?? '오늘'
  const clock = spoken?.replace(/^[가-힣]+/u, word => HOURS[word])
  const read = time => deadlineTime((day + time).replace(/\s/gu, ''), said)
  if (noon === '자정') return day === '오늘' ? clockEnd({ period: '밤', clock: '12시' }, said) : null
  if (noon) return read('12:00')
  // "6시까지"는 다음에 오는 6시다. 낮 두 시에 한 말이면 저녁 6시, 밤 열 시에 한 말이면 아침 6시다.
  const bare = !part && !period && day === '오늘' && /^(?!0)(\d|1[0-2])\s*[시:]\s*(\d+|반)?/u.exec(clock)
  if (bare) return nextClock(Number(bare[1]), bare[2] === '반' ? 30 : Number(bare[2] ?? 0), said, named)
  if (!part && !/^(?:새벽|아침|낮|저녁|밤)$/u.test(period ?? '')) return read((period ?? '') + clock)
  const [, hour, minute] = part ? [0, PARTS[part][start ? 0 : 1], 0] : /(\d+)\s*[시:]?\s*(\d+|반)?/u.exec(clock)
  let h = Number(hour)
  if (h > 24 || Number(minute) > 59) return null
  if (!part && h < 13) h = period === '밤' ? (h < 6 ? h + 24 : h === 12 ? 24 : h + 12) : period === '저녁' || (period === '낮' && h < 7) ? h + 12 : h
  const midnight = Date.parse(read('23:59')) + 60_000
  const at = midnight + ((h - 24) * 60 + (minute === '반' ? 30 : Number(minute ?? 0))) * 60_000
  // 밤에 말한 "새벽 2시까지", "아침까지"는 다가오는 새벽과 아침이다.
  const end = at <= said && day === '오늘' && /새벽|아침/u.test(period ?? part) ? at + DAY : at
  return end > said ? new Date(end).toISOString() : null
}
/**
 * "두 시간만 이것부터 하고 돌아가"처럼 끝을 정해 잠깐 다른 일을 시킨 말이면 그 끝을 준다.
 * 끝 없이 원래 일로 돌아가라는 말이면 null이고, 돌아가라는 말이 없으면 undefined다. 읽지 못한 끝은 지어내지 않는다.
 */
export function detourEnd(text, saidAt) {
  // "원래 일로 돌아가기 전에 두 시간만 이거 해"는 "두 시간만 이거 하고 원래 일로 돌아가"와 같은 말이다.
  const own = ownSpeech(text)
  const spoken = (own.length > 4000 ? own.slice(0, 2000) + '\n' + own.slice(-2000) : own) // 긴 글을 붙인 말에서도 부탁은 처음이나 끝에 있다.
    .replace(/([^.!?\n]*돌아가)기\s*전에([^.!?\n]*)/u, '$2 하고 $1')
  if (supposed(spoken)) return undefined
  const found = DETOUR.exec(spoken)?.groups
  if (!found) {
    const back = GO_BACK.test(spoken)
    const dated = (back || RESUMED.test(spoken)) && lifetimeFromSpeech(text, saidAt)
    return dated?.kind === 'date' ? dated.at : back ? null : undefined
  }
  const part = name => found[name] ?? found['_' + name]
  const said = Date.parse(saidAt)
  if (found.today) return clockEnd({ part: '밤' }, said)
  // "내일부터는 하던 거 다시 해"는 오늘까지, "다음 주부터는"은 이번 주까지라는 말이다.
  if (found.from) return lifetimeFromSpeech(({ 내일: '오늘', 모레: '내일' }[found.from] ?? '이번 주') + '까지', saidAt).at
  if (part('noon') || part('clock') || part('part')) return clockEnd({ day: part('day'), noon: part('noon'), period: part('period'), clock: part('clock'), part: part('part'), start: found.before || found.since }, said)
  const each = part('week') ? 7 * DAY : part('days') ? DAY : HOW_LONG[part('unit') ?? part('wordUnit')]
  return new Date(said + (part('week') ? 1 : Number(part('count') ?? HOW_MANY[part('word') ?? part('days')])) * each + (part('half') ? each / 2 : 0)).toISOString()
}

export function lifetimeState(until, root, now, memo = new Map()) {
  if (until?.kind === 'date') return Date.parse(until.at) <= now ? 'expired' : 'current'
  if (!root || !until || !['pr', 'commit'].includes(until.kind)) return 'uncertain'
  const key = JSON.stringify(until)
  if (memo.has(key)) return memo.get(key)
  const git = (...args) => readWikiGit(root, ...args)
  const ref = name => git('rev-parse', '--verify', name + '^{commit}')?.trim()
  const main = memo.get('main') ?? [ref('refs/heads/main'), ref('refs/remotes/origin/main')].filter(Boolean)
  memo.set('main', main)
  const reachable = head => main.some(base => git('merge-base', head, base)?.trim() === head)
  let state = 'uncertain'
  if (main.length && until.kind === 'commit') {
    if (ref(until.commit) === until.commit) {
      if (reachable(until.commit)) state = 'expired'
      else if (main.every(base => git('merge-base', until.commit, base) !== null)) state = 'current'
    }
  }
  if (main.length && until.kind === 'pr') {
    const refs = [`refs/remotes/origin/pull/${until.number}/head`, `refs/remotes/origin/pr/${until.number}`].map(ref).filter(Boolean)
    const log = memo.has('log') ? memo.get('log') : git('log', '--first-parent', '--format=%s', '-n', '4000', ...main)
    memo.set('log', log)
    const merged = new RegExp(`^Merge pull request #${until.number}(?:\\s|$)| \\(#${until.number}\\)$`, 'm')
    if (refs.some(reachable) || (log && merged.test(log))) state = 'expired'
    // 기본 설정의 사본은 PR의 머리를 받지 않는다. 그때는 main의 병합 기록에 없으면 아직 들어오지 않은 것으로 본다.
    else if (log !== null && (refs.length ? refs.every(head => main.every(base => git('merge-base', head, base) !== null))
      : git('for-each-ref', '--count=1', 'refs/remotes/origin/pull', 'refs/remotes/origin/pr') === '')) state = 'current'
  }
  memo.set(key, state)
  return state
}
