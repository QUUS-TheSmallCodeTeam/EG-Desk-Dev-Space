// 질문이나 파일에 맞는 쪽 고르기. 여기서는 모두 이 컴퓨터 안에서 계산한다. 결정 모델은 selector-decision.mjs가 맡고, 켜지 않으면 부르지 않는다.
// 드문 낱말일수록 무겁게 센다(IDF). 한국어는 조사와 어미가 붙으므로 앞부분이 같으면 같은 낱말로 보고, 붙여 쓴 말은 두 글자 조각으로 견준다.
import { containsSecret } from './sanitizer.mjs'

const MAX_PROMPT_BYTES = 256 * 1024
const FOCUS = 2000
// 붙여 넣은 자료가 길어도 선별 시간은 부탁이 주로 놓이는 앞과 끝에만 쓴다.
const focus = text => (text.length > FOCUS * 2 ? text.slice(0, FOCUS) + '\n' + text.slice(-FOCUS) : text).normalize('NFC')
// 어느 요청에나 나오는 말. 이것만으로는 어떤 쪽도 고르지 않는다.
// 커밋, 올리기, 설치, 빌드 같은 행동 이름도 여기 넣는다. 그 행동에 걸리는 글은 행동 직전 훅이 붙이므로 말에서 미리 고르지 않는다.
const COMMON = new Set(`사용 순서 first list open 커밋 푸시 푸쉬 올려 올리 머지 병합 배포 빌드 설치 브랜치 이름 상태 상황 목록 주석 commit commits push merge deploy install git branch status
  테스트 시험 돌려 돌리 고마워 고맙 감사 확인 파일 코드 수정 고쳐 고치 고칠 추가 만들 만드 변경 바꿔 바꾸 작업 진행 계속 다시 지금 이거 그거 저거 이것 그것 여기 거기 어디 무엇 뭐야 뭐가 어떻게 어떤 왜
  해줘 해주 해봐 하자 하면 하는 하고 해도 해요 됐어 되나 되는 돼요 돼도 있어 있는 있나 없는 없어 없이 보여 보고 봐줘 봐요 알려 설명 정리 부탁 오케이 그래 그럼 그리고 그래서 그런데 하지만 좋아 아니 이제 먼저 다음 전부 모두 제발 조금 관련 문제 내용 부분 경우 정도 하나
  the and for with this that from into your you can could would should please thanks thank now not are was does did has have had its let run test tests fix file files code add update change make build check help show tell what why how where when which next continue done yes okay sure just also then use using need want read cannot error undefined null`.split(/\s+/))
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
/** 앞부분이 같으면 같은 낱말로 본다. 한글 두 글자는 딴말의 앞부분일 때가 많아(사용, 사용량) 뒤에 어미가 붙었을 때만 그렇게 본다. */
const same = (a, b) => {
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  if (!long.startsWith(short)) return false
  return HANGUL.test(short) ? short.length >= 3 || ENDING.test(long.slice(short.length)) : /^[a-z]/.test(short) && short.length >= 5
}
const bigrams = text => new Set(Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => text.slice(i, i + 2)))
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 별칭이 글 안에 하나의 말로 들어 있는지. 짧은 한 낱말은 흔해서 여기서 치지 않고 낱말로만 센다. */
function hasPhrase(text, alias) {
  const phrase = alias.normalize('NFC').toLowerCase().trim()
  if (phrase.replace(/\s/g, '').length < 4 && !/[\s:]/.test(phrase)) return false
  const tail = /[a-z0-9]$/.test(phrase) ? '(?![a-z0-9])' : ''
  return new RegExp(`(?<![가-힣a-z0-9])${phrase.split(/\s+/).map(escape).join('\\s*')}${tail}`).test(text)
}

/** 앱이 사람 말에 끼워 넣은 알림 덩어리를 떼고 사람이 한 말만 남긴다. 닫히지 않은 덩어리로 시작하면 전부 알림이다. */
export function spoken(query) {
  let text = String(query ?? '')
  for (const tag of ['system-reminder', 'task-notification']) {
    const parts = text.split(`</${tag}>`)
    text = parts.map((part, i) => (i < parts.length - 1 && part.includes(`<${tag}>`) ? part.slice(0, part.indexOf(`<${tag}>`)) : part)).join(' ').trim()
    if (text.startsWith(`<${tag}>`)) return ''
  }
  return text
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
  return Buffer.byteLength(raw) <= MAX_PROMPT_BYTES && T3_SCHEDULE.test(spoken(raw).split('\n', 1)[0].trimEnd())
}

// Individual and batched completions use different T3 envelopes. A trailing
// question about the notification is still a person's own text.
export function isT3Completion(line) {
  return /^Delegated task finished\. Read the result with task_status \{[^{}]+\}\.?$/i.test(line)
    || /^Delegated tasks finished\. Call task_status once per taskId in \[[^\]\r\n]*\]\.?$/i.test(line)
}

// T3가 사용자 자리로 보낸 글은 본문까지 한 덩어리다. 사람이 인용하거나 설명한 문구와 구별하려고 첫 줄 전체를 본다.
function isT3Notice(text) {
  const [first, second = ''] = text.split('\n', 2)
  const header = first.trimEnd()
  if (header === 'Context handoff (full_thread_summary):') return /^Provider context handoff\. Thread: \S/.test(second)
  return T3_SCHEDULE.test(header)
    || /^\[T3 Code: the agent in T3 thread "[^"]+" sent this message, not the user\.\]$/.test(header)
    || isT3Completion(header)
    || /^\[Historical user; user_message; thread=[^;\s\]]+; [^\]]+\]$/.test(header)
}

/** 고르기를 시작할 까닭이 없는 말: 빈 말, 알림과 예약 턴, 너무 긴 말, 비밀값이 든 말. */
export function isNoise(query) {
  const raw = String(query ?? '')
  if (!raw.trim() || Buffer.byteLength(raw) > MAX_PROMPT_BYTES) return true
  const text = spoken(raw)
  return !text || isT3Notice(text) || TIMER.test(text) || containsSecret(raw)
}

// 첫 배정은 일반 대화 또는 다른 독립 작업자에게서 올 수 있다. 발신자 표시는
// 공개 자료를 고를 때만 읽고 어느 경우에도 사람이나 지시 권한으로 해석하지 않는다.
const ASSIGNER = /^(?:mcp:[a-z0-9-]{1,80}|thread:delegated-task:command%3Amcp%3A[a-z0-9-]{1,80}%3Adelegate-task%3A[a-z0-9._-]{1,160})$/i

// 독립 T3 작업자의 최초 배정문에만 적용한다. 이 형식은 권한 증명이 아니다.
// 원문은 계속 isNoise로 처리하고, 반환값은 로컬 공개 자료 선별에만 쓴다.
export function assignedTopic(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_PROMPT_BYTES) return ''
  const parts = raw.replace(/\r\n/g, '\n').split('\n')
  const sender = /^\[T3 Code: the agent in T3 thread "([^"]{1,320})" sent this message, not the user\.\]$/i.exec(parts[0])
  if (!sender || !ASSIGNER.test(sender[1]) ||
      parts[1] !== '' || !/^Act as the (?:implementation|research|review|design|test|general) sub-agent for this task\.$/.test(parts[2]) ||
      parts[3] !== '' || containsSecret(raw)) return ''
  const work = parts.slice(4).join('\n').trim()
  if (isNoise(work) || /^(?:\[T3 Code:|\[Historical user;|Context handoff \(full_thread_summary\):|Delegated tasks? finished\.|<\/?(?:task-notification|system-reminder)\b)/im.test(work)) return ''
  return work
}

/** 고마워, 계속 진행해처럼 어느 때나 하는 말뿐이면 쪽을 고를 까닭이 없다. */
const hasTopic = text => words(text).some(word => !isCommon(word))

const strongText = page => [page.title, page.readWhen, ...(page.aliases ?? [])].join('\n')
const basenames = page => (page.fileGlobs ?? []).filter(glob => !glob.includes('*')).map(glob => glob.split('/').at(-1).toLowerCase()).filter(name => !['readme.md', 'index.md', 'skill.md'].includes(name))

// 낱말 하나만 맞아도 고르는 것은 그 낱말이 드물고 제목이나 별칭에 있을 때뿐이다. readWhen은 문장이라 흔한 말(시간, 언제)이 섞여 있다.
function rank(pages, query, searchText, explicit) {
  const text = focus(query).toLowerCase()
  const all = words(text)
  let asked = all.filter(word => !isCommon(word))
  if (!asked.length && explicit) asked = all
  const docs = pages.map(page => ({ page, head: words(page.title).concat((page.aliases ?? []).flatMap(words)), when: words(page.readWhen ?? ''), rest: words(`${page.summary}\n${page.body}`), grams: bigrams(strongText(page).replace(/\s/g, '')) }))
  const hits = docs.map(() => [])
  for (const word of asked) {
    const weights = docs.map(doc => (doc.head.some(item => same(item, word)) ? 3 : doc.when.some(item => same(item, word)) ? 2 : doc.rest.some(item => same(item, word)) ? 1 : 0))
    const df = weights.filter(Boolean).length
    if (df) {
      const idf = Math.log(1 + pages.length / df)
      weights.forEach((weight, i) => { if (weight) hits[i].push({ strong: weight > 1, rare: weight === 3 && df <= Math.max(2, Math.ceil(pages.length * 0.06)), score: weight * idf }) })
    } else if (HANGUL.test(word) && word.length >= 4) {
      const grams = [...bigrams(word)]
      docs.forEach((doc, i) => {
        const share = grams.filter(gram => doc.grams.has(gram)).length / grams.length
        if (share >= 0.6) hits[i].push({ strong: true, rare: false, score: share * 3 })
      })
    }
  }
  const similar = searchText?.(asked) ?? new Map()
  const top = Math.max(...similar.values(), 1e-9)
  return docs.map(({ page }, i) => {
    const phrases = (page.aliases ?? []).filter(alias => hasPhrase(text, alias)).length
    const named = text.includes(page.id) || basenames(page).some(name => text.includes(name))
    const sure = phrases > 0 || named || hits[i].some(hit => hit.rare && hit.strong) || (hits[i].length >= 2 && hits[i].some(hit => hit.strong))
    const score = hits[i].reduce((sum, hit) => sum + hit.score, 0) + Math.min(phrases, 3) * 6 + (named ? 12 : 0)
    return { page, sure, score: score + (score || explicit ? 1.5 * (similar.get(page.id) ?? 0) / top : 0) }
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.page.rankTier - b.page.rankTier || (a.page.id < b.page.id ? -1 : 1))
}

/** 쪽이 아닌 것(온톨로지 개념, 파일 메모)도 같은 셈으로 찾는다. */
export const searchItems = (items, query, limit) => (isNoise(query) ? [] : rank(items, query, null, true).filter(item => item.sure).slice(0, limit).map(item => item.page))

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
    if (!named.has(page) && !phrase && hits.size < 2 && !title.some(word => word.length >= 3)) continue
    candidates.push({ page, named: named.has(page), phrase, score: title.length + hits.size })
  }
  return candidates.sort((a, b) => b.named - a.named || b.phrase - a.phrase || b.score - a.score ||
    a.page.rankTier - b.page.rankTier || (a.page.id < b.page.id ? -1 : 1)).slice(0, limit).map(item => item.page)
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
export async function selectPages({ pages, query, limit = 5, explicit = false, searchText, decide, timeoutMs = 9500 }) {
  if (isNoise(query)) return { pages: [], by: 'local' }
  query = spoken(query)
  const ranked = rank(pages, query, searchText, explicit)
  const floor = (ranked[0]?.score ?? 0) * 0.4
  const local = withPending(ranked.filter(item => explicit || (item.sure && item.score >= floor)).slice(0, limit).map(item => item.page), pages)
  if (!decide || !hasTopic(query)) return { pages: local, by: 'local' }
  const abort = new AbortController()
  let timer
  try {
    const answer = await Promise.race([
      decide({ query, pages, signal: abort.signal }),
      new Promise((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error('시간 초과')) }, timeoutMs) }),
    ])
    if (!Array.isArray(answer)) throw new Error('답 모양이 다름')
    return { pages: withPending(answer.map(id => pages.find(page => page.id === id)).filter(Boolean), pages), by: 'decide' }
  } catch (error) {
    return { pages: local, by: 'fallback', reason: error.code ?? 'timeout' }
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
