// 위키나 문서를 읽지 말라고 맡긴 대화에는 위키 글을 붙이지 않는다.
// 처음 온 눈으로 화면을 써 볼 AI가 설계 글을 먼저 읽으면 정답을 본 사람이 된다. 사용자가 건 조건과 큰 명령 앞의 글은 그대로 전한다.
import { DatabaseSync } from 'node:sqlite'
import { isAppNotice } from './selector.mjs'
import { historyExists, t3HistoryPath } from './t3-decision-source.mjs'
import { t3Thread } from './team-connection.mjs'

/** 하위 작업자에게 넘기는 쪽 목록 자리에 대신 적는 표. */
export const FRESH = '#fresh-eyes'
// 읽지 말라고 한 것. '이 문서'나 '첨부 문서'처럼 하나를 가리킨 말, 위키백과 같은 남의 것은 우리 글이 아니다.
const PAPER = String.raw`(?<!(?:^|[\s(])(?:이|그|저|옛|예전|지난|낡은|오래된|인계|첨부|첨부한|회의|계약|견적|고객) )(?:위키(?!백과|피디아)|문서(?!화|함| ?카드)|설명서|매뉴얼|안내서|도움말|설계 ?글)`
// 그 사이에는 함께 든 이름만 온다. 다른 일을 시킨 말이 끼면 그 일에 걸린 말이다.
const LIST = String.raw`((?:(?!(?:[하보읽쓰되있키기치내두놓주]고|[해아어라와워려져]서|[으하되있보쓰]면|대로|지만|는데) )[^.!?\n]){0,40}?)`
const READ = String.raw`(?:읽|열|보|펼치|펴|뒤지|참고하|참조하|확인하|검색하|조회하|사용하|이용하|부르)`
// 바로 하는 말만 든다. '읽지 말라는', '읽지 않아도'처럼 옮기거나 풀어 주는 말은 뒤에 글자가 이어져 빠진다.
const FIRM = new RegExp(`${PAPER}${LIST}(?:${READ}지(?:는|도)? ?(?:마(?:라|세요|시오|십시오|시고)?|말(?:고|아라|아요|자|기| ?것|아(?! 달라)|아야 (?:한다|해|합니다)))|(?:읽으|보|열)면 안 ?(?:돼|된다|됩니다|돼요))(?![가-힣])|${PAPER} ?(?:읽기|열람|보기|조회|참고)(?:은|는)? ?금지(?![가-힣])`)
const RULE = new RegExp(`${PAPER}${LIST}(?:은|는|도) ?(?:절대로?|일절|아예|전혀)? ?${READ}지 ?않(?:는다|습니다|기)(?![가-힣])`)
// 처음 온 눈이라는 말이 함께 있을 때만 읽지 말라는 뜻이 되는 말.
const SOFT = new RegExp(`${PAPER}${LIST}(?:${READ}|(?<!에(?:는|도)? )쓰)지 ?않(?:는다|습니다|고|기|도록)(?![가-힣])|${PAPER}(?:은|는|을|를|도)? ?(?:(?:하나도 |전혀 )?안 (?:읽|보|봐|열)|없이(?![가-힣])|말고(?= [^.\\n]*화면만))`)
const NEWCOMER = /처음 (?:온|보는|쓰는|써 ?보는|여는|켠|켜는|접하는)|첫날|신입|새로 온|화면만/
const ENGLISH = /\b(?:do not|don['’]t|never|without) (?:\w+ ){0,2}?(?:read|open|look at|consult|check|use|search|reading|opening|looking at|consulting|checking|using)\b[^.\n]{0,60}?\b(?:wiki|docs?|documentation|manuals?)\b(?![\w/-])(?![^.\n]*\b(?:read|check|look at|open) (?:the )?(?:\w+ )?(?:code|source|diff|logs?)\b)/i

// 위키나 문서 대신 코드와 기록을 보라거나, 필요한 만큼만 보라는 말이다. 개발하는 AI이니 글이 있어야 한다.
const INSTEAD = /(?:코드|소스|구현|원문|원본|로그|커밋|차이|diff|실제)[^.\n]{0,30}(?:읽|보|봐|열|확인|찾|대조|따라|따르)|(?:필요한|걸린|관련된)[^.\n]{0,16}만|(?:요약|목록|제목|검색)(?:만|으로)/i
const PARTLY = /^(?:만|부터)|다시|통째로|한꺼번에|끝까지|일일이|하나하나|곧이곧대로/
// 일을 맡길 쪽이나 고칠 쪽에게 한 말이다. 읽지 않을 AI는 따로 있다.
const FOR_OTHERS = /(?:에이전트|작업자|대화|스레드|세션|클로드|코덱스|Claude|Codex)(?:들)?(?:에게|한테|더러|에)[^.\n]*(?:맡|시키|시켜|보내|부탁|전해)|(?:읽|보|쓰|답하|찾)게 (?:해|하|시켜|고쳐|바꿔|만들)/
const SUBJECT = /(?:AI|에이전트|작업자|모델|클로드|코덱스|Claude|Codex|대화|세션|쪽|사람|직원)들?(?:이|가|은|는) (?!되|돼|된)/
// 아래에 붙인 글을 나르거나 다듬으라는 말. 읽지 말라는 말은 그 글의 것이다.
const HANDLE = '(?:맡겨|맡기|보내|전해|전달|붙여|옮겨|번역|다듬|고쳐|고치|요약|정리|검토|줄여|바꿔|저장)'
const CARRIED = new RegExp(`(?:아래|다음|이|위|밑)(?:의)? ?(?:글|말|문구|지시문?|프롬프트|과제|내용|메시지)(?:을|를)[^.\\n]{0,40}${HANDLE}`)
const ABOUT_TEXT = new RegExp(`(?:글|문구|문장|지시문|프롬프트|초안)(?:을|를)[^.\\n]{0,20}${HANDLE}`)
// 맡기는 글의 머리에 붙는 줄: T3의 봉투, 맡은 자리, [받는 쪽]처럼 이름표를 단 줄.
const PREFACE = /^(?:\[[^\]\n]+\].*|Act as the \w+ sub-agent for this task\.)$/
const QUOTED = /```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”]*”|‘[^’]*’|「[^」]*」|"[^"\n]*"|(?<![\w가-힣])'[^'\n]*'/g

const oneLine = text => text.replace(/\s+/g, ' ').trim()

/** 한 문장이 이 글을 받은 AI에게 위키나 문서를 읽지 말라고 바로 하는 말인지. */
function shutsPapers(sentence, newcomer) {
  if (ENGLISH.test(sentence)) return true
  const found = FIRM.exec(sentence) ?? RULE.exec(sentence) ?? (newcomer ? SOFT.exec(sentence) : null)
  if (!found) return false
  const before = sentence.slice(0, found.index), after = sentence.slice(found.index + found[0].length)
  if (PARTLY.test(found[1]) || (!newcomer && /먼저/.test(found[1])) || FOR_OTHERS.test(sentence)) return false
  if (!newcomer && SUBJECT.test(before)) return false
  return /화면(?! ?(?:코드|소스|파일))/.test(after) || !INSTEAD.test(after)
}

/**
 * 맡기는 글에 위키나 문서를 읽지 말라는 말이 있는지. 어떤 말로 맡겼든 그 말 하나로 가린다.
 * 위키 대신 코드를 읽으라는 말, 그런 글을 나르거나 다듬으라는 부탁, 다른 AI가 읽지 않게 하라는 부탁은 아니다.
 */
export function asksFreshEyes(text) {
  if (typeof text !== 'string' || text.length > 40_000) return false
  const paragraphs = text.replace(/\r/g, '').replace(QUOTED, '〃').split(/\n\s*\n/)
    .map(part => part.split('\n').filter(line => line.trim() && !PREFACE.test(line.trim())).join('\n')).filter(Boolean)
  const newcomer = NEWCOMER.test(paragraphs.join('\n'))
  const embedded = ABOUT_TEXT.test(oneLine(paragraphs[0] ?? ''))
  let said = ''
  for (const [at, part] of paragraphs.entries()) {
    for (const sentence of part.split(/\n(?=\s*(?:[-*•]|\d+[.)])\s)/).flatMap(row => oneLine(row).split(/(?<=[.!?]) /))) {
      if (shutsPapers(sentence, newcomer)) return !CARRIED.test(said) && !(embedded && at)
      said += sentence + '\n'
    }
  }
  return false
}

/** 이 T3 대화가 지금 받은 말. 여는 훅에는 첫 말이 오지 않아 T3가 먼저 적어 둔 것을 읽는다. */
function t3Message(env, session) {
  if (!historyExists(env)) return ''
  let db
  try {
    db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
    const thread = db.prepare(`SELECT thread_id AS id FROM orchestration_v2_projection_provider_threads
      WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId') END = ? LIMIT 1`).get(session)?.id ?? t3Thread(env)
    return thread ? db.prepare(`SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(thread)?.text ?? '' : ''
  } catch { return '' } finally { db?.close() }
}

/** 이 대화(하위 작업자면 그 작업자)를 처음 보는 눈으로 둔다. */
export function keepFresh({ store, delivery }) {
  if (delivery.recording) store.deliver({ sessionId: delivery.sessionId, agentKey: FRESH + ':' + delivery.agentKey, items: [{ key: FRESH, rev: 1 }] })
}

/**
 * 처음 보는 눈으로 둔 대화면 표(context.fresh)를 달고 위키 글 대신 붙일 글(caution)을 준다. 보통 대화면 null이다.
 * 다른 AI가 이어서 시킨 말에는 그대로 두고, 사람이 새로 시킨 말이 오면 보통 대화로 돌아간다.
 */
export function freshEyes(context, event, caution) {
  const { store, delivery, payload, env } = context
  if (!delivery.recording) return null
  const asked = ['UserPromptSubmit', 'PreInvocation'].includes(event) && typeof payload.prompt === 'string'
  const opened = event === 'SessionStart' && (payload.source ?? 'startup') === 'startup'
  if (asked ? !context.fired && asksFreshEyes(payload.prompt) : opened && asksFreshEyes(t3Message(env, delivery.sessionId))) keepFresh(context)
  else {
    const agentKey = FRESH + ':' + delivery.agentKey
    if (!store.deliveries(delivery.sessionId, agentKey).length) return null
    if (asked && !context.fired && !isAppNotice(payload.prompt)) return store.takeDeliveries(delivery.sessionId, agentKey) && null
  }
  context.fresh = true
  return caution()
}
