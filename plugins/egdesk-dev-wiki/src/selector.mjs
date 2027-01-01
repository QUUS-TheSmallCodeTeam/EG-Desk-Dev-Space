// 질문이나 파일에 맞는 쪽 고르기. 여기서는 모두 이 컴퓨터 안에서 계산한다. 결정 모델은 selector-decision.mjs가 맡고, 켜지 않으면 부르지 않는다.
// 드문 낱말일수록 무겁게 센다(IDF). 한국어는 조사와 어미가 붙으므로 앞부분이 같으면 같은 낱말로 보고, 붙여 쓴 말은 두 글자 조각으로 견준다.
import { decidedByUser } from './formatter.mjs'
import { isMachineText, withoutMachineBlocks } from './machine-text.mjs'
import { containsSecret } from './sanitizer.mjs'
import { noticeSource } from './team-wake.mjs'
import { DRAWING_GUIDE, SKILL_GUIDE, screenGuides } from './screen-request.mjs'
import { WRITING_GUIDE, aboutWriting, asksForWriting } from './writing-request.mjs'

const MAX_PROMPT_BYTES = 256 * 1024
const FOCUS = 2000
// 붙여 넣은 자료가 길어도 선별 시간은 부탁이 주로 놓이는 앞과 끝에만 쓴다.
const focus = text => (text.length > FOCUS * 2 ? text.slice(0, FOCUS) + '\n' + text.slice(-FOCUS) : text).normalize('NFC')
// 어느 요청에나 나오는 말. 이것만으로는 어떤 쪽도 고르지 않는다.
// 커밋, 올리기, 설치, 빌드 같은 행동 이름도 여기 넣는다. 그 행동에 걸리는 글은 행동 직전 훅이 붙이므로 말에서 미리 고르지 않는다.
const COMMON = new Set(`우리 다른 잠시 중단 사용 순서 first list open 커밋 푸시 푸쉬 올려 올리 머지 병합 배포 빌드 설치 브랜치 이름 상태 상황 목록 주석 commit commits push merge deploy install git branch status
  테스트 시험 돌려 돌리 고마워 고맙 감사 확인 점검 파일 코드 수정 고쳐 고치 고칠 추가 만들 만드 변경 바꿔 바꾸 작업 진행 계속 다시 지금 이거 그거 저거 이것 그것 여기 거기 어디 무엇 뭐야 뭐가 어떻게 어떤 왜
  해줘 해주 해봐 하자 하면 하는 하고 해도 해요 됐어 되나 되는 돼요 돼도 있어 있는 있나 없는 없어 없이 보여 보고 봐줘 봐요 알려 설명 정리 부탁 오케이 그래 그럼 그리고 그래서 그런데 하지만 좋아 아니 이제 먼저 다음 전부 모두 제발 조금 관련 문제 내용 부분 경우 정도 하나 시간
  the and for with this that from into your you can could would should please thanks thank now not are was does did has have had its let run test tests fix file files code add update change make build check help show tell what why how where when which next continue done yes okay sure just also then use using need want read cannot error undefined null`.split(/\s+/))
// 이 저장소의 어느 일에나 나오는 말. 다른 낱말이 제목이나 별칭에도 맞을 때만 거든다.
const BROAD = /^에이전트들?$/
const PARTICLE = /(?:으로부터|에서부터|이라는|이라고|에서는|에서도|에게서|으로는|으로도|까지는|까지야|까지|부터|에서|에게|한테|으로|라는|라고|처럼|보다|하고|이나|이랑|이야|이고|인데|인지|에는|에도|은|는|이|가|을|를|에|의|도|로|와|과|만|랑|야)$/
const HANGUL = /^[가-힣]+$/

const stem = word => {
  if (!HANGUL.test(word)) return word
  const cut = word.replace(PARTICLE, '')
  return cut.length >= 2 ? cut : word
}
/** 낱말로 나눈다. 영문과 한글이 붙어 있으면(css를) 갈라 놓고, 한 글자는 버린다. */
export function words(text) {
  return [...new Set((text.normalize('NFC').toLowerCase().match(/[가-힣]+|[a-z]+[0-9]*|[0-9]+/g) ?? []).map(stem))].filter(word => word.length >= 2)
}
const ENDING = /^(?:해|하|했|할|한|되|돼|된|될|줘|주|준|봐|요|려|면|는|던|야|니|게|기|지|었|았|였|습|세|합|드)/
const isCommon = word => COMMON.has(word) || (HANGUL.test(word) && [2, 3].some(size => word.length > size && word.length <= size + 4 && COMMON.has(word.slice(0, size)) && ENDING.test(word.slice(size))))
/** 앞부분이 같으면 같은 낱말로 본다. 한글 두 글자는 딴말의 앞부분일 때가 많아(사용, 사용량) 뒤에 어미가 붙었을 때만 그렇게 본다. weigher는 앞 두 글자가 같은 낱말만 여기에 넘긴다. */
const same = (a, b) => {
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  if (!long.startsWith(short)) return false
  return HANGUL.test(short) ? short.length >= 3 || ENDING.test(long.slice(short.length)) : /^[a-z]/.test(short) && short.length >= 5
}
const bigrams = text => new Set(Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => text.slice(i, i + 2)))
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 띄어쓰기까지 세 글자씩 겹쳐 자른 조각. 어미가 다르거나 붙여 쓴 말도 글자 색인에서 만난다. */
const pieces = text => [...new Set((text.match(/[가-힣]+(?: [가-힣]+)*|[a-z0-9]+/g) ?? [])
  .flatMap(run => run.length <= 3 ? [run] : Array.from({ length: run.length - 2 }, (_, i) => run.slice(i, i + 3))))]

/** 별칭이 글 안에 하나의 말로 들어 있는지. 짧은 한 낱말은 흔해서 여기서 치지 않고 낱말로만 센다. */
function hasPhrase(text, alias) {
  const phrase = alias.normalize('NFC').toLowerCase().trim()
  if (phrase.replace(/\s/g, '').length < 4 && !/[\s:]/.test(phrase)) return false
  const tail = /[a-z0-9]$/.test(phrase) ? '(?![a-z0-9])' : ''
  return new RegExp(`(?<![가-힣a-z0-9])${phrase.split(/\s+/).map(escape).join('\\s*')}${tail}`).test(text)
}

// T3 Code가 말 뒤에 빈 줄을 두고 붙이는 첨부의 자리와 찍은 창의 글(앱 2026-12의 틀). 파일 이름과 폴더, 남의 창에 적힌 말은 물음이 아니다.
const T3_ATTACHED = /^\[Attached [a-z]+ ".*" is (?:saved at: .+|unavailable: .+)\]$/
const T3_CAPTURED = /^(?:Untrusted captured-window data follows as JSON\. [\s\S]*\nEnd untrusted captured-window data\.|\[Optional captured-window context was truncated .+\])$/
/** 첫 첨부 줄부터 끝까지가 모두 T3가 붙인 글일 때만 뗀다. 사람이 옮겨 적고 말을 이은 것은 그대로 둔다. */
function withoutAttachments(text) {
  if (!text.includes('[Attached ')) return text
  const parts = text.trimEnd().split('\n\n')
  const at = parts.findIndex(part => T3_ATTACHED.test(part))
  return at >= 0 && parts.slice(at).every(part => T3_ATTACHED.test(part) || T3_CAPTURED.test(part)) ? parts.slice(0, at).join('\n\n') : text
}

/** 사람이 한 말만 남긴다: 앱이 끼워 넣은 알림 덩어리와 T3가 뒤에 붙인 첨부 글을 뗀다. */
export const spoken = query => withoutAttachments(withoutNotices(query))

/** 앱이 사람 말에 끼워 넣은 알림 덩어리를 뗀다. */
function withoutNotices(query) {
  return withoutMachineBlocks(String(query ?? ''))
}
// 때가 되면 저절로 오는 말: [15분 점검 예약] ..., [정기 점검] ..., [scheduled check] ... 머리표가 점검, 알림, 예약 같은 말로 끝날 때만이다.
const TIMER = /^\[(?=[^\]\n]*(?:예약|정기|반복|\d+\s*(?:초|분|시간)|scheduled|recurring|cron))[^\]\n]{0,80}(?:점검|알림|예약|보고|check|reminder|heartbeat|run)\s*\]/i

const T3_SCHEDULE = /^\[T3 Code: scheduled task ".+" sent this prompt, not the user typing in this chat\.\]$/

export function isT3Schedule(raw) {
  if (typeof raw !== 'string') return false
  // A long report may exceed the question limit. Reading its short header
  // still permits a local pause reminder, never selection from its body.
  const index = raw.indexOf('\n')
  const first = index === -1 ? raw : raw.slice(0, index)
  if (first.length <= MAX_PROMPT_BYTES && T3_SCHEDULE.test(first.trim())) return true
  return Buffer.byteLength(raw) <= MAX_PROMPT_BYTES && T3_SCHEDULE.test(withoutNotices(raw).split('\n', 1)[0].trimEnd())
}

// 맡긴 작업이 끝났다는 알림. 한 건, 여러 건, 결과가 붙은 꼴, 결과가 길어 읽는 법만 온 꼴이 있고 제목과 대화 번호는 없을 수 있다.
// 줄 끝까지 맞을 때만이다. 알림 뒤에 이어 적은 물음은 사람의 말이다.
export function isT3Completion(line) {
  return /^Delegated task finished\. Read the result with task_status \{[^{}]+\}\.?$/i.test(line)
    || /^Delegated tasks finished\. Call task_status once per taskId in \[[^\]\r\n]*\]\.?$/i.test(line)
    || /^Delegated task \S+(?: \(.*\))?(?: in child thread \S+)?(?: \[[a-z_ ]+\]| reached a terminal state)(?::|\. Use task_status with taskId \S+ to read the result\.)$/i.test(line)
}

// T3가 사람 자리에 스스로 넣는 글. T3 Code 앱(2026-12)에 적힌 틀이고, 앞의 것은 첫 줄 뒤에 본문이 따라온다.
const T3_HEADS = [
  T3_SCHEDULE,
  /^\[T3 Code: the agent in T3 thread "[^"]+"(?: on linked environment "[^"]+")? sent this message, not the user\.\]$/,
  /^\[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat\.\]$/,
  /^\[Historical user; user_message; thread=[^;\s\]]+; [^\]]+\]$/,
  /^Update on pull request #\d+ \(\S+\), which T3 Code is watching for you:$/,
  /^Pull request #\d+ \(\S+\) was (?:merged into|closed without merging).*, so T3 Code stopped watching it\./,
  /^Your steer to thread \S+ may not have been delivered: Stop ended its turn before the agent confirmed reading it/,
]
// 글 전체가 한 줄인 것. T3가 이어 가라고 넣거나 엔진이 도구를 불러왔거나 멈췄다고 남긴 글이다.
const APP_LINE = /^(?:Continue (?:from )?where you left off\.(?: Your last turn was cut short, so .+)?|Handoff succeeded\. You're in the new worktree\. .+|Tool loaded\.|\[Request interrupted by user(?: for tool use)?\])$/
// 앞 대화를 넘겨받은 기록. 뒤에 이어진 사람의 말은 unwrapT3Prompt가 먼저 떼어 내므로, 여기까지 온 것은 기록뿐이다.
const T3_HANDOFF = /^Context handoff \([a-z_ /,]{1,120}\)(?::$|\. \d+ handoff records; detailed coverage references omitted\.)/
const T3_COVERAGE = /^(?:Provider context handoff\. Thread: \S|From thread \S+, runs \d|Historical material is context, )/

// 사람이 인용하거나 설명한 문구와 구별하려고 첫 줄 전체를 본다.
function isT3Notice(text) {
  const [first, second = ''] = text.split('\n', 2)
  const header = first.trimEnd()
  if (T3_HANDOFF.test(header)) return !header.endsWith(':') || T3_COVERAGE.test(second)
  return header === noticeSource || isT3Completion(header) || T3_HEADS.some(pattern => pattern.test(header)) || APP_LINE.test(text.trim()) || isMachineText(text)
}

/** 사람이 한 말이 아니라 앱이 넣은 차례인지: 완료 알림, 예약, 다른 대화의 글, 넘겨받은 기록, 저절로 이어 가라는 글. 본문은 판정에만 쓴다. */
export function isAppNotice(query) {
  const raw = String(query ?? '')
  if (!raw.trim() || Buffer.byteLength(raw) > MAX_PROMPT_BYTES) return false
  const text = withoutNotices(raw) // 그림만 보낸 것도 사람이 보낸 것이다.
  return !text || isT3Notice(text) || TIMER.test(text)
}

/** 고르기를 시작할 까닭이 없는 말: 빈 말, 앱이 넣은 차례, 너무 긴 말, 비밀값이 든 말. */
export function isNoise(query) {
  const raw = String(query ?? '')
  return !raw.trim() || Buffer.byteLength(raw) > MAX_PROMPT_BYTES || isAppNotice(raw) || containsSecret(raw)
}

/** 비밀값처럼 보이는 글이 든 말. 지시로 읽거나 저장하거나 바깥 모델에 보내지 않고, 이 컴퓨터에서 고른 글만 붙인다. */
export const holdsSecret = raw => typeof raw === 'string' && Buffer.byteLength(raw) <= MAX_PROMPT_BYTES && containsSecret(raw) && !isAppNotice(raw)

// 첫 배정은 일반 대화 또는 다른 독립 작업자에게서 올 수 있다. 발신자 표시는
// 맡은 일과 이어지는 글을 고를 때만 읽고 어느 경우에도 사람이나 지시 권한으로 해석하지 않는다.
const ASSIGNER = /^(?:mcp:[a-z0-9-]{1,80}|thread:delegated-task:command%3Amcp%3A[a-z0-9-]{1,80}%3Adelegate-task%3A[a-z0-9._-]{1,160})$/i

// 독립 T3 작업자의 최초 배정문에만 적용한다. 이 형식은 권한 증명이 아니다.
// 원문은 계속 isNoise로 처리하고, 반환값은 맡은 일과 이어지는 글을 고르는 데만 쓴다.
export function assignedTopic(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_PROMPT_BYTES) return ''
  const parts = raw.replace(/\r\n/g, '\n').split('\n')
  const sender = /^\[T3 Code: the agent in T3 thread "([^"]{1,320})" sent this message, not the user\.\]$/i.exec(parts[0])
  if (!sender || !ASSIGNER.test(sender[1]) ||
      parts[1] !== '' || !/^Act as the (?:implementation|research|review|design|test|general) sub-agent for this task\.$/.test(parts[2]) ||
      parts[3] !== '' || containsSecret(raw)) return ''
  const work = parts.slice(4).join('\n').trim()
  if (isNoise(work) || /^(?:\[T3 Code:|\[Historical user;|Context handoff \(|Delegated tasks? finished\.|<\/?(?:task-notification|system-reminder)\b)/im.test(work)) return ''
  return work
}

/** 고마워, 계속 진행해처럼 어느 때나 하는 말뿐이면 쪽을 고를 까닭이 없다. */
const hasTopic = text => words(text).some(word => !isCommon(word))

const strongText = page => [page.title, page.readWhen, ...(page.aliases ?? [])].join('\n')
const basenames = page => (page.fileGlobs ?? []).filter(glob => !glob.includes('*')).map(glob => glob.split('/').at(-1).toLowerCase()).filter(name => !['readme.md', 'index.md', 'skill.md'].includes(name))

/** 제목에서 조사가 붙은 말. "미니맵의 자리"의 미니맵처럼 무엇에 관한 글인지 부르는 이름이고, "남은"이나 "말고" 같은 말은 들지 않는다. */
const namesIn = title => (title.normalize('NFC').match(/[가-힣]+/g) ?? []).filter(word => stem(word) !== word).map(stem).filter(word => !isCommon(word))

// 오래 떠 있는 MCP 서버가 물음마다 수백 쪽을 다시 나누지 않게, 글이 같은 쪽의 낱말은 다시 쓴다.
const split = new Map()
function wordsOf(page) {
  const key = JSON.stringify([page.title, page.readWhen, page.aliases, page.summary, page.body])
  if (!split.has(key)) {
    if (split.size >= 4000) split.clear()
    const alias = (page.aliases ?? []).flatMap(words)
    split.set(key, { alias, names: namesIn(page.title), head: words(page.title).concat(alias), when: words(page.readWhen ?? ''), rest: words(`${page.summary}\n${page.body}`), grams: bigrams(strongText(page).replace(/\s/g, '')) })
  }
  return split.get(key)
}

// 말에 저절로 붙일 때 낱말 하나만 맞아도 고르는 것은 그 낱말이 드물고 별칭에 있을 때뿐이다. 쪽이 수백 개면 제목에도 흔한 말이 섞이고,
// 쪽 수에 견준 비율로만 드묾을 재면 수십 쪽에 나오는 말까지 드문 말이 된다. 별칭이 없는 쪽과 직접 찾을 때(개념, 파일 메모)는 제목으로도 본다.
// 사람이 정한 것은 제목이 짧고 별칭이 없어 대상의 이름(미니맵) 하나만 겹치는 일이 많다. 그 이름이 나오는 쪽이 6% 안이면 고른다.
const RARE_PAGES = 4
// 붙여 넣은 로그의 시각이나 표의 줄 번호. 낱말로 세면 CU-01 같은 번호를 단 쪽들이 자리를 다 차지한다. 그 번호를 그대로 적은 것은 남긴다.
const LOOSE_NUMBER = /(?<![a-z\d]|[a-z]-)\d{1,3}(?!\d)/g
// 까닭을 물을 때 읽을 쪽은 기능의 이름이 두루 나와, 그 기능을 고쳐 달라는 부탁에도 걸린다. 까닭이나 잰 값을 묻거나, 그 기능을 없애거나 바꾸자는 말에만 붙인다.
const FOR_REASON = /까닭을 물을 때$/, REJECTED = /^버린 방법을 다시 꺼낼 때/
const ASKS_REASON = /왜|까닭|이유|어째서|어쩌다|뭐\s*하러|뭐\s*때문|때문에 만든|무슨 일|무슨 소용|쓸모|버렸|버린 (?:거|건|게|것|방법|안|이유|까닭)|얼마나|몇 건|몇 프로|퍼센트|정확도|비율|한계|믿|꼭|굳이|필요|없애|없앨|없으면|없이|안 쓰면|빼|뺄|꺼도|끄면|끄자|지우자|줄이자|(?:면|야|도)\s*안\s*(?:돼|되)|말고|대신|차라리|아깝|낭비|공짜|틀릴|틀린 적|헛짚|근거(?:가|는|도)?\s*(?:있|없|뭐)|진짜\s*되|어떤 때|글(?:은|을)?\s*언제\s*(?:고르|골라)|어떻게 막|효과(?:는|가)?\s*있|그만 (?:띄|붙)|지\s*않(?:아|나)(?:요)?\?/
// '않을까', '거 아니', '면 되잖아/되지'는 일반 수정 부탁에도 흔하다. 없애거나 단순하게 바꾸자는 낱말이 함께 있고 수정 부탁이 이어지지 않을 때만 까닭 물음으로 본다.
const RHETORICAL_REASON = /않을까|거 아니|면 되(?:잖아|지)/
const SIMPLIFY_CUE = /그냥|안\s*(?:쓰|돌|붙|띄|부르|깨우)|따로|하나로|하나에|몰아|통째로|키워드|주석|치우|바꾸|바꿔/
const EDIT_REQUEST = /(?:고쳐|해|옮겨|올려|내려|붙여|넣어|수정해)\s*(?:줘|줘요|주세요)/
const asksReason = text => ASKS_REASON.test(text) || (RHETORICAL_REASON.test(text) && SIMPLIFY_CUE.test(text) && !EDIT_REQUEST.test(text))
const forThis = (page, text) => !FOR_REASON.test(page.readWhen ?? '') || asksReason(text)
/** 기능마다의 까닭이나 버린 방법을 한 쪽에 모은 것. 제목에는 물은 기능의 이름이 없고, 답은 본문의 한 줄에 있다. */
export const gathersReasons = page => FOR_REASON.test(page.readWhen ?? '') || REJECTED.test(page.readWhen ?? '')
/** 그 가운데 이 말에 답이 될 수 있는 쪽. 버린 방법은 까닭을 묻지 않고 그렇게 하자고만 해도 답이 된다. */
export const reasonPages = (pages, text) => pages.filter(page => gathersReasons(page) && forThis(page, text))
/**
 * 낱말이 쪽마다 어디에 있는지: 제목과 별칭 3, 읽을 때 2, 요약과 본문 1, 없으면 0. 같은 낱말은 앞 두 글자가 같으므로 그 묶음만 견준다.
 * 긴 부탁은 낱말이 수백 개다. 모든 쪽의 모든 낱말과 견주면 바쁜 맥에서 몇 초가 걸려, 결정 모델에 묻기도 전에 훅의 시간이 끝난다.
 */
function weigher(docs) {
  const groups = new Map()
  docs.forEach((doc, at) => [doc.rest, doc.when, doc.head].forEach((list, i) => {
    for (const item of list) {
      const start = item.slice(0, 2)
      if (!groups.has(start)) groups.set(start, new Map())
      const places = groups.get(start)
      if (!places.has(item)) places.set(item, [])
      places.get(item).push([at, i + 1])
    }
  }))
  return word => {
    const weights = docs.map(() => 0)
    for (const [item, places] of groups.get(word.slice(0, 2)) ?? []) {
      if (same(item, word)) for (const [at, weight] of places) weights[at] = Math.max(weights[at], weight)
    }
    return weights
  }
}

function rank(given, query, searchText, explicit) {
  const text = focus(query).toLowerCase()
  const pages = explicit ? given : given.filter(page => forThis(page, text))
  const all = words(explicit ? text : text.replace(LOOSE_NUMBER, ' '))
  let asked = all.filter(word => !isCommon(word))
  if (!asked.length && explicit) asked = all
  // 까닭을 모은 쪽의 별칭은 사람이 묻는 구절이다. 그 안의 낱말(GitHub, 새벽에) 하나만 맞은 것으로는 붙이지 않고, 묻는 말투(없애, 꺼도)는 낱말로 세지 않는다.
  const docs = pages.map(page => {
    const seen = wordsOf(page)
    return explicit || !gathersReasons(page) ? { page, ...seen } : { page, ...seen, head: words(page.title).concat(seen.alias.filter(word => !ASKS_REASON.test(word))), alias: [page.id] }
  })
  const hits = docs.map(() => [])
  const weigh = weigher(docs)
  for (const word of asked) {
    const weights = weigh(word)
    const df = weights.filter(Boolean).length
    if (df) {
      const idf = Math.log(1 + pages.length / df)
      const rare = df <= Math.min(explicit ? Infinity : RARE_PAGES, Math.max(2, Math.ceil(pages.length * 0.06)))
      const own = doc => explicit || !doc.alias.length || doc.alias.some(item => same(item, word))
      const alone = !explicit && BROAD.test(word)
      const known = !explicit && df <= Math.max(2, Math.ceil(pages.length * 0.06))
      weights.forEach((weight, i) => { if (weight) hits[i].push({ strong: weight > 1 && !alone, rare: weight === 3 && !alone && ((rare && own(docs[i])) || (known && decidedByUser(docs[i].page) && docs[i].names.some(item => same(item, word)))), score: weight * idf }) })
    } else if (HANGUL.test(word) && word.length >= 4) {
      const grams = [...bigrams(word)]
      docs.forEach((doc, i) => {
        const share = grams.filter(gram => doc.grams.has(gram)).length / grams.length
        if (share >= 0.6) hits[i].push({ strong: true, rare: false, score: share * 3 })
      })
    }
  }
  const similar = searchText?.(explicit ? pieces(text) : asked) ?? new Map()
  const top = Math.max(...similar.values(), 1e-9)
  const ranked = docs.map(({ page }, i) => {
    const phrases = (page.aliases ?? []).filter(alias => hasPhrase(text, alias)).length
    const named = text.includes(page.id) || basenames(page).some(name => text.includes(name))
    // 그리기 전 안내와 디자인 스킬은 읽을 때 줄의 "화면", "보기 좋게", "흐름"이 일반 코드 일에도 겹쳐, 말마디나 말의 꼴(screen-request.mjs)이 맞아야 붙인다.
    // 까닭을 모은 쪽에는 기능의 이름이 두루 나온다. 까닭을 묻는 말이 아니면 별칭이 통째로 맞아야 한다(메모 하나 적어 줘).
    const loose = explicit || (![DRAWING_GUIDE, SKILL_GUIDE].includes(page.id) && (!gathersReasons(page) || asksReason(text)))
    const sure = phrases > 0 || named || (loose && (hits[i].some(hit => hit.rare && hit.strong) || (hits[i].length >= 2 && hits[i].some(hit => hit.strong))))
    const score = hits[i].reduce((sum, hit) => sum + hit.score, 0) + Math.min(phrases, 3) * 6 + (named ? 12 : 0)
    return { page, sure, score, near: (similar.get(page.id) ?? 0) / top }
  })
  // 저절로 붙일 때는 글자 색인이 차례만 거든다. 직접 찾을 때는 쪽이 수백 개라 낱말만으로는 밀리므로 낱말 점수와 비슷한 몫을 준다.
  const share = explicit ? Math.max(1.5, 0.85 * Math.max(...ranked.map(item => item.score), 0)) : 1.5
  return ranked.map(({ near, ...item }) => ({ ...item, score: item.score + (item.score || explicit ? share * near : 0) }))
    .filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.page.rankTier - b.page.rankTier || (a.page.id < b.page.id ? -1 : 1))
}

/**
 * 본문에서 물음과 가장 잘 맞는 대목. 찾은 쪽의 요약만 보고는 답을 알 수 없어 쪽을 한 번 더 열게 되는 일을 던다.
 * 줄 하나를 고르고, 긴 줄이면 맞는 문장부터 이웃 문장을 max까지 잇는다. 요약에 이미 있는 글이거나, 이 줄만의 맞는 말이 없거나, 물은 낱말이 least개보다 적게 들었으면 ''.
 */
export function passageFor({ body = '', summary = '' }, query, { max = 420, least = 0 } = {}) {
  const text = focus(query).toLowerCase(), asked = words(text).filter(word => !isCommon(word)), cuts = pieces(text)
  // 물은 낱말이 3점, 글자 조각이 1점이고 여러 줄에 나오는 것은 그만큼 나눈다. 어느 줄에나 있는 말로는 줄을 고를 수 없다.
  const best = parts => {
    const seen = parts.map(part => { const low = part.toLowerCase(), have = words(low)
      return [...asked.map(word => (have.some(item => same(item, word)) ? 3 : 0)), ...cuts.map(cut => (low.includes(cut) ? 1 : 0))] })
    const shared = seen[0].map((_, i) => seen.filter(row => row[i]).length)
    return seen.map((row, at) => ({ at, met: row.slice(0, asked.length).filter(Boolean).length, score: row.reduce((sum, value, i) => sum + (value && value / shared[i]), 0) })).sort((a, b) => b.score - a.score || a.at - b.at)[0]
  }
  const lines = body.split('\n').map(line => line.trim()).filter(line => /[가-힣a-z]/i.test(line) && !line.startsWith('#') && !summary.includes(line.replace(/^[-*] /, '')))
  const found = lines.length && (asked.length || cuts.length) ? best(lines) : null
  if (!(found?.score >= 1.5) || found.met < least) return ''
  const line = lines[found.at]
  if (line.length <= max) return line
  const sentences = line.split(/(?<=[.!?]) /)
  let from = best(sentences).at, to = from, piece = sentences[from]
  for (let grown = true; grown;) {
    grown = false
    for (const next of [to + 1, from - 1]) {
      if (!sentences[next] || piece.length + sentences[next].length + 1 > max) continue
      piece = next > to ? `${piece} ${sentences[next]}` : `${sentences[next]} ${piece}`
      if (next > to) to = next
      else from = next
      grown = true
    }
  }
  return `${from > 0 ? '… ' : ''}${piece.length > max ? piece.slice(0, max).trimEnd() : piece}${to < sentences.length - 1 || piece.length > max ? ' …' : ''}`
}

/** 쪽이 아닌 것(온톨로지 개념, 파일 메모)도 같은 셈으로 찾는다. */
export const searchItems = (items, query, limit) => (isNoise(query) ? [] : rank(items, query, null, true).filter(item => item.sure).slice(0, limit).map(item => item.page))

/** 두 글에 함께 나오는 낱말. 영문 뒤에 떨어져 나온 조사(T3에서의 에서)는 세지 않는다. */
const shared = (a, b) => { const there = words(b); return words(a).filter(word => word.replace(PARTICLE, '') && there.some(item => same(item, word))) }

/**
 * 새로 정한 것과 견주어 볼 앞 결정. 같은 화면이나 작업을 가리키기만 해도 읽을 때는 겹치므로, 무엇을 정했는지까지 본다.
 * 제목과 요지에서 낱말이 둘 이상, 읽을 때까지 셋 이상 겹치거나 제목끼리 드문 낱말이 겹칠 때만 준다. 드묾은 모든 쪽(pages)의 제목으로 잰다.
 */
export function similarDecisions(decided, { title, readWhen, note }, pages, limit) {
  const rare = word => !isCommon(word) && pages.filter(page => words(page.title).some(item => same(item, word))).length <= RARE_PAGES
  return searchItems(decided, `${title}\n${readWhen}`, limit).filter(page => {
    const mine = `${title}\n${note}`, other = `${page.title}\n${page.summary}`
    return shared(mine, other).length >= 2 || shared(`${mine}\n${readWhen}`, `${other}\n${page.readWhen}`).length >= 3 || shared(title, page.title).some(rare)
  })
}

/** 문서나 커밋에서 옮겨 온 쪽(4층)과 나머지. 대기 정정이 달린 쪽은 사람이 바로잡은 것이라 나머지에 둔다. 차례는 받은 그대로다. */
export function splitImported(pages) {
  const corrected = new Set(pages.filter(page => page.correctionState === 'pending').map(page => page.corrects))
  const isImported = page => page.rankTier >= 4 && ['repo_doc', 'commit_reference'].includes(page.provenance?.kind) && !corrected.has(page.id)
  return { always: pages.filter(page => !isImported(page)), imported: pages.filter(isImported) }
}

/**
 * 결정 모델에 보낼 쪽. 옮겨 온 쪽은 수백 개라 한 줄을 다 적어 보내면 물음마다 비용이 그만큼 든다.
 * 그 쪽들은 글(asked: [글, 쪽 수][])과 가까운 것만 남기고, 사람이 정한 것과 늘 쓰는 기준은 모두 남긴다.
 * 늘 보내는 쪽이 먼저고 그때그때 고른 쪽이 끝이다. 물음이 달라도 앞부분이 같아야 공급자가 앞부분을 다시 읽은 값을 깎아 줄 때 받을 수 있다.
 */
export function nearPages(pages, asked, searchText) {
  const { always, imported } = splitImported(pages)
  if (imported.length <= Math.max(...asked.map(([, limit]) => limit))) return [...always, ...imported]
  const near = new Set(asked.flatMap(([text, limit]) => (text?.trim() ? rank(imported, text, searchText, true).slice(0, limit).map(({ page }) => page) : [])))
  return [...always, ...imported.filter(page => near.has(page))]
}

// 명시한 경로와 쪽 이름은 한 번만 쓴다. 경로 조각이 다른 쪽의 별칭이나 사용 조건과 겹칠 수 있다.
function assignmentReferences(pages, raw) {
  const token = /[\w./-]+/g
  const clean = ref => ref.replace(/^\.\//, '').replace(/\.$/, '')
  const refs = [...new Set((raw.match(token) ?? []).map(clean))]
  const paths = refs.filter(ref => ref.includes('/') && ref.length <= 512 && !ref.includes('//') &&
    !ref.split('/').includes('..')).slice(0, 32).map(path => ({ path, known: !path.startsWith('/') }))
  const matches = matchFiles(pages, paths)
  const named = new Set(matches.flatMap(match => match.pages))
  const used = new Set(matches.map(match => match.path.toLowerCase()))
  const names = new Set(refs.map(ref => ref.toLowerCase()))
  for (const page of pages) {
    for (const name of [page.id, ...basenames(page)]) if (names.has(name)) {
      named.add(page)
      used.add(name)
    }
  }
  const text = raw.toLowerCase().replace(token, ref => used.has(clean(ref)) ? ' ' : ref)
  return { named, text }
}

/** 독립 배정은 공개로 거른 쪽 중에서만 고른다. 본문에 흩어진 말로 작업 주제를 추측하지 않는다. */
export function selectAssignmentPages(pages, topic, limit = 3) {
  if (limit <= 0 || isNoise(topic)) return []
  const { named, text } = assignmentReferences(pages, focus(spoken(topic)))
  // 제품명을 eg와 desk 두 단서로 세지 않는다. 파일명과 별칭은 원래 표기로 대조한다.
  const asked = new Set(words(text.replace(/\beg[ -]?desk\b/g, ' ')).filter(word => !isCommon(word)))
  const candidates = []
  for (const page of pages) {
    const phrase = hasPhrase(text, page.title) || (page.aliases ?? []).some(alias => asked.has(alias.toLowerCase()) || hasPhrase(text, alias))
    const title = words(page.title).filter(word => asked.has(word))
    const hits = new Set([...title, ...words(page.readWhen ?? '').filter(word => asked.has(word))])
    // 같은 낱말이 제목과 사용 조건 양쪽에 있어도 근거는 하나다.
    if (!named.has(page) && !phrase && ([DRAWING_GUIDE, SKILL_GUIDE].includes(page.id) || (hits.size < 2 && !title.some(word => word.length >= 3)))) continue
    candidates.push({ page, named: named.has(page), phrase, score: title.length + hits.size })
  }
  return candidates.sort((a, b) => b.named - a.named || b.phrase - a.phrase || b.score - a.score ||
    a.page.rankTier - b.page.rankTier || (a.page.id < b.page.id ? -1 : 1)).slice(0, limit).map(item => item.page)
}

/**
 * 결정 모델이 답하지 못할 때 맡은 일에 붙일 쪽. 낱말의 무게로 고른 앞 네 쪽 가운데 제목이나 읽을 때까지 맡은 일과 맞는 것만 남긴다.
 * 어느 한쪽으로만 고르면 긴 글의 흔한 말에 다른 일의 쪽이 걸린다. 일마다 제목과 읽을 때가 가장 잘 맞는 한 쪽은 글 전체에 걸리면 함께 둔다.
 */
export async function localAssignmentPages(pages, work, tasks, searchText) {
  const { pages: near } = await selectPages({ pages, query: work, limit: 16, searchText })
  const each = [...tasks, work].flatMap(task => selectAssignmentPages(pages, task, 1)).filter(page => near.includes(page))
  const fits = selectAssignmentPages(pages, work, 40)
  return [...new Set([...each, ...near.slice(0, 4).filter(page => fits.includes(page))])]
}

/** 고른 쪽에 걸린 대기 정정을 그 쪽 바로 앞에 끼운다. 요지와 바로잡음은 늘 함께 읽혀야 한다. */
export function withPending(chosen, pages) {
  const out = []
  for (const page of chosen) {
    for (const item of [...pages.filter(other => other.corrects === page.id && other.correctionState === 'pending'), page]) if (!out.includes(item)) out.push(item)
  }
  return out
}

/**
 * 질문에 맞는 쪽을 고른다. explicit은 사람이나 AI가 직접 찾을 때이고, 문턱 없이 관련 차례로 준다.
 * decide를 주면 그 답을 쓴다: decide({ query, pages, signal }) => Promise<id[]>. 실패하거나 늦으면 로컬 결과를 그대로 쓴다.
 */
export async function selectPages({ pages, query, limit = 5, explicit = false, assigned = false, searchText, decide, timeoutMs = 9500 }) {
  if (isNoise(query)) return { pages: [], by: 'local' }
  query = spoken(query)
  // 글을 써 달라거나 써 보라거나 새 화면을 그려 달라는 말에는 그 안내를 앞에 하나 더 놓는다. 고른 쪽의 자리를 빼앗지 않게 limit에는 세지 않는다.
  const shapes = explicit ? [] : [...(asksForWriting(focus(query)) ? [WRITING_GUIDE] : []), ...screenGuides(focus(query), { assigned })]
  const guides = shapes.map(id => pages.find(page => page.id === id)).filter(Boolean)
  const settle = chosen => withPending([...new Set([...guides, ...chosen])], pages)
  // 이 컴퓨터에서 고른 것. 긴 글이면 오래 걸려, 결정 모델에 먼저 묻고 답이 없거나 함께 볼 때만 고른다.
  let own
  const local = () => own ??= (() => {
    // 앞에 붙인 안내가 본문 검색에도 잡혀서 다른 쪽의 문턱을 높이거나
    // 자리를 하나 더 차지하지 않게, 나머지 쪽끼리 순위를 매긴다.
    const candidates = guides.length ? pages.filter(page => !guides.includes(page)) : pages
    const ranked = rank(candidates, query, searchText, explicit).filter(item => explicit || item.page.id !== WRITING_GUIDE || aboutWriting(focus(query)))
    const floor = (ranked[0]?.score ?? 0) * 0.4
    return settle(ranked.filter(item => explicit || (item.sure && item.score >= floor)).slice(0, limit).map(item => item.page))
  })()
  if (!decide || !hasTopic(query)) return { pages: local(), by: 'local' }
  const abort = new AbortController()
  let timer
  try {
    const answer = await Promise.race([
      decide({ query, pages, get localPages() { return local() }, signal: abort.signal }),
      new Promise((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error('시간 초과')) }, timeoutMs) }),
    ])
    if (!Array.isArray(answer)) throw new Error('답 모양이 다름')
    return { pages: settle(answer.map(id => pages.find(page => page.id === id)).filter(Boolean)), by: 'decide' }
  } catch (error) {
    return { pages: local(), by: 'fallback', reason: error.code ?? 'timeout' }
  } finally { clearTimeout(timer) }
}

// ---- 파일로 고르기 ----

const compiled = new Map()
function patternOf(glob) {
  if (!compiled.has(glob)) {
    const body = glob.split(/(\*\*\/?|\*)/).map(part => (part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : escape(part))).join('')
    compiled.set(glob, { exact: new RegExp(`^${body}$`), tail: glob.split('/').length >= 3 ? new RegExp(`(?:^|/)${body}$`) : null })
  }
  return compiled.get(glob)
}

/**
 * 파일마다 걸리는 쪽. 파일은 저장소 상대 경로이거나 locateFile의 결과다.
 * 저장소를 알면 정확히 견주고, 모르면(지운 worktree 등) 세 조각 이상인 규칙만 경로 끝부분으로 견준다.
 */
export function matchFiles(pages, files) {
  return files.map(file => {
    const { path, known } = typeof file === 'string' ? { path: file, known: true } : file
    const matched = pages.filter(page => (page.fileGlobs ?? []).some(glob => { const pattern = patternOf(glob); return (known ? pattern.exact : pattern.tail)?.test(path) }))
    return { path, pages: matched }
  }).filter(match => match.pages.length)
}

/** 글이 걸린 파일이 둘 이상이면 쪽마다 어느 파일 때문인지 단다(openedBy). 하나면 받은 쪽 그대로 준다. */
export function nameFiles(pages, matches) {
  const files = [...new Set(matches.map(match => match.path))]
  if (files.length < 2) return pages
  // 파일 이름만으로 갈리지 않으면 갈릴 때까지 위 폴더를 붙인다.
  const short = file => {
    const parts = file.split('/')
    const tail = at => parts.slice(-at).join('/')
    let at = 1
    while (at < parts.length && files.some(other => other !== file && ('/' + other).endsWith('/' + tail(at)))) at++
    return tail(at)
  }
  return pages.map(page => {
    const hit = files.filter(file => matches.some(match => match.path === file && match.pages.some(({ id }) => id === page.id || id === page.corrects)))
    return hit.length ? { ...page, openedBy: hit.slice(0, 3).map(short).join(', ') + (hit.length > 3 ? ` 등 ${hit.length}개` : '') } : page
  })
}
