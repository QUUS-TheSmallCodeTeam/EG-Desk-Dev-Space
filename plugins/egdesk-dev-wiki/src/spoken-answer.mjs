// 사람이 편하게 한 말에서 AI가 묻는 것의 답을 글자로 찾는다. 결정 모델 없이 이 컴퓨터 안에서만 견준다.
// 나중에 한 말이 이긴다. 그 뒤에 거두거나 망설인 말이 있거나 두 가지로 읽히면 답이 없다고 본다. 놓치는 쪽으로 틀린다.
import { containsSecret } from './sanitizer.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'

const flat = text => text.normalize('NFKC').toLowerCase()
const compact = text => flat(text).replace(/[^\p{L}\p{N}]/gu, '')
const tokens = text => flat(text).match(/[\p{L}\p{N}]+(?:[._:/-][\p{L}\p{N}]+)*/gu) ?? []
const PARTICLE = /(?:으로는|으로도|으로|에서는|에서|에게|에는|에도|까지|부터|이랑|하고|이나|은|는|이|가|을|를|와|과|랑|의|에|도|만|로|요)$/u
/** 조사와 '하다'를 뗀 모양까지. '배포를'과 '배포할까요'가 같은 낱말로 견주어진다. */
const forms = word => {
  const bare = word.replace(PARTICLE, '')
  return new Set([word, bare, bare.replace(PARTICLE, ''), word.length > 2 ? word.replace(/(?<=[가-힣]{2})(?:하|할|해|했|합|한)[가-힣]*$/u, '') : ''].filter(Boolean))
}
const same = (a, b) => { const other = forms(b); return [...forms(a)].some(form => other.has(form)) }
/** '카드 색'의 '색'처럼 한 글자인 낱말은 '파란색'의 끝에 붙어 있어도 나온 것이다. */
const has = (list, word) => list.some(one => same(one, word) || (word.length === 1 && one.replace(PARTICLE, '').endsWith(word)))

const ASKS = {
  when: /언제|몇\s*시(?!간)|며칠|(?:어느|어떤|무슨)\s*(?:날|요일)/u,
  where: /어디/u,
  count: /몇\s*(?!시(?!간)|일)|얼마/u,
  which: /어느|어떤|무엇|무슨|뭘|뭐|둘\s*중/u,
}
const VALUES = {
  when: /(?:(?:오늘|내일|모레|글피|(?:이번|다음)\s*주|주말|월말|[월화수목금토일]요일|\d{1,2}월(?:\s*\d{1,2}일)?|\d{1,2}일)(?:에)?\s*)?(?:(?:오전|오후|새벽|아침|점심|저녁|밤)(?:에)?\s*)?(?:\d{1,2}\s*시(?!간)(?:\s*(?:반|\d{1,2}\s*분))?|\d{1,2}:\d{2}|정오|자정)|(?:오늘|내일|모레|글피|(?:이번|다음)\s*주|주말|월말|[월화수목금토일]요일|\d{1,2}월\s*\d{1,2}일|\d{1,2}일)(?:\s*(?:오전|오후|새벽|아침|점심|저녁|밤))?/gu,
  count: /(?:\d+(?:\.\d+)?|[한두세네]|다섯|여섯|일곱|여덟|아홉|열)\s*(?:개|명|번|시간|분|초|줄|장|배|단계|칸|쪽|퍼센트|%|픽셀|px|원|달러)/gu,
  where: /(\S+?)(?:에다가?|에)(?=\s+(?:둬|두자|놔|놓|저장|넣|적|올려|모아))/gu,
  which: /((?:[a-z0-9.]+\s+)?[^\s,]+?)(?=(?:으로|(?<!으)로)\s+(?:해|하|고쳐|고치|바꿔|바꾸|맞춰|맞추|써|쓰|가|정|둬|두|칠해|만들|부탁))/giu,
}
// 사람이 정해서 시키는 말끝. '있어', '이상해'처럼 말끝만 비슷한 것은 들지 않는다.
const VERB = '(?:해|고쳐|바꿔|맞춰|써|적어|넣어|빼|지워|만들어|그려|칠해|골라|정해|옮겨|올려|내려|보내|놔|둬|잡아|돌려|켜|꺼|키워|줄여|늘려|열어|붙여|나눠|합쳐|저장해|시작해|모아)'
const DECIDED = new RegExp(`(?:${VERB}\\s*(?:줘|주세요|줄래|놔|둬|라)(?:요)?` +
  `|(?:으로|로|게)\\s*${VERB}` +
  '|(?:으로|로|대로|걸로|게|에)\\s*(?:해|하자|하죠|하세요|할게|하면\\s*돼|가|가자|가죠|갈게|고쳐|바꿔|맞춰|써|쓰자|쓸게|둬|두자|놔|정하자|정했어|부탁해|하는\\s*걸로(?:\\s*(?:하자|해))?)(?:요)?' +
  '|(?:쓰|하|두|가|맞추|바꾸|고치|넣|빼|만들|정하|시작하|진행하|올리|저장하)(?:자|세요|면\\s*돼)(?:요)?' +
  '|\\S\\s+써(?:라|요)?|정했(?:어|다|습니다)(?:요)?|(?:이|가|게)\\s*(?:좋아|좋겠어|좋겠다|낫겠어|낫겠다)(?:요)?)$', 'u')
const ACT = new RegExp(`^(?:${VERB}(?:줘|주세요|라|요)?|(?:줘|주세요|줄래|줄래요|돼|고칠|바꿀|맞출|정할|쓸|둘|넣을|만들)|(?:쓰|하|두|가|맞추|바꾸|고치|넣|빼|만들|정하)(?:자|세요|면|고|죠))$`, 'u')
const UNSURE = /아직|미정|고민|모르|글쎄|어때|어떨|혹시|만약|만일|생각\s*(?:중|좀|해\s*보)|보류|취소|미루|미뤄|나중|없던|다시\s*(?:정|생각|얘기|이야기|말)|철회|거둘|거둬|지\s*(?:는\s*)?(?:마|말)|안\s*(?:돼|되|해|할|쓸|써)|금지/u
const TAKEN_BACK = /(?:아까|방금|앞에서?|조금\s*전)(?:에)?\s*(?:말한|한\s*말|정한|부탁한|시킨).{0,16}(?:취소|보류|말고|아니|무시|없던|틀렸|거둘|거둬|잊어)|없던\s*(?:일|걸|것)|^(?:그거|그건|그것은?|이거|이건)\s*(?:그냥\s*)?(?:취소|보류|아니|안\s|하지\s*마)/u
const ASIDE = '(?:으로|로|을|를|이|가|은|는)?\\s*(?:하지\\s*|쓰지\\s*)?(?:말고|대신에?|아니라|아니고|빼고|보다(?:는)?)'
const FILLER = new Set(`어느 어떤 무엇 무슨 뭐 뭘 언제 어디 얼마 몇 시 며칠 쪽 것 거 걸 게 가운데 중 중에 중에서 둘 하나 아니면 또는 혹은 그리고 먼저 우선 이번 지금 이제 그럼 그러면 그냥 혹시 앞으로
  방식 방법 형태 값 편 사용자 대표 대표님 님 말씀 선택 결정 확인 진행 적용 작업 설정 부분 시각 시점 때 날짜 다음 다시 어떻게 좋을 더 및 안 제가 저 이 그 저희 저는 알려 정해 골라 말해 답 답변 질문 물음 완료 준비 수정 구현`.split(/\s+/u))
const VERBISH = /(?:까요?|나요|가요|세요|습니까|니다|어요|아요|해요|하고|하며|하면|해서|하는|하려면|하려고|인지|는지|할지|을지|지만|는데|드릴|주실|주시면|알려|된|될|되는|있는|없는)$/u

/** 무엇을 두고 한 말인지 가려 주는 낱말. '보여 드릴까요'의 '보여'처럼 뒤의 풀이말에 딸린 말은 뺀다. */
const topicOf = text => tokens(text).flatMap((word, i, all) => {
  // '마치면 될까요', '마쳐야 할까요'처럼 뒤의 풀이말에 딸린 말.
  const bound = /^[가-힣]+[아어여해려겨워와둬써춰꿔쳐]$/u.test(word) ? VERBISH : /[가-힣](?:면|야)$/u.test(word) ? /^(?:될|되|돼|좋|괜찮|낫|나을|할|하)/u : null
  if (ACT.test(word) || bound?.test(all[i + 1] ?? '')) return []
  const noun = /[가-힣]{2,}(?:하|할|해|합)[가-힣]*(?:까요?|나요|지|요|면)$/u.test(word) ? word.replace(/(?:하|할|해|합)[가-힣]*$/u, '') : VERBISH.test(word) ? '' : word.replace(PARTICLE, '')
  return !noun || FILLER.has(noun) || FILLER.has(word) ? [] : [noun]
})
// 어느 것인지 없이 성질만 가리키는 말. 물음에 이런 말뿐이면 무엇을 두고 묻는지 알 수 없다.
const QUALITY = new Set(`이름 제목 색 색상 색깔 크기 너비 높이 폭 길이 두께 굵기 간격 여백 위치 자리 순서 차례 모양 모서리 테두리 정렬 방향 글꼴 폰트 글자 글씨 글 문구 내용 말투 톤 느낌 스타일 디자인 배경 바탕
  개수 수 횟수 번호 시간 기간 날짜 요일 버전 판 형식 포맷 종류 유형 언어 단위 범위 기준 파일 폴더 경로 주소 링크 이미지 그림 사진 안 안건 계획 단계 일 항목 대상 옵션 문제 의견 생각 이유 까닭 원인 결과 상태 이대 그대 지금처럼 이렇게 그렇게 계속 이어서 시작 처리 마무리 마음 가지 묶음 번째 퍼센트 픽셀 사이 정도 만큼 우선순위 후보 추천 제안 의향 희망 선호 취향 아래 위 여기 여기서 거기 거기서 누구 확정 최종 완성 종료
  시안 방안 초안 도안 샘플 목업 예시 설명 구성 배치 레이아웃 구조 화면 기능 모드 결과물 산출물 아이디어 접근 전략 절차 흐름 규칙 조건 데이터 자료 정보`.split(/\s+/u))
const ENGLISH = /^(?:which|what|when|where|how|who|why|one|ones|option|options|should|shall|would|could|can|do|does|did|you|your|we|us|our|i|me|my|the|a|an|is|are|be|it|its|this|that|these|those|to|for|of|on|in|at|with|and|or|use|used|like|want|prefer|choose|pick|go|going|proceed|continue|start|next|now|name|title|colou?r|size|style|format|file|folder|version|date|time|order|position|text|value|number)$/u
/** 물음이 무엇을 두고 묻는지 알려 주는 이름들. 성질의 이름과 고를 것은 뺀다. */
function targetsOf({ question, options = [] }) {
  const chosen = [...options, ...choicesIn(question, options)].flatMap(name => tokens(name))
  return topicOf(question).filter(word => word.length > 1 && ![...forms(word)].some(form => QUALITY.has(form) || FILLER.has(form)) && !ENGLISH.test(word) && !/^\d+$/u.test(word) && !chosen.some(name => same(name, word)))
}
/** 물음에 무엇을 두고 묻는지 적혀 있는지. '어느 쪽으로', '이대로', '이름은'처럼 대상이 없는 물음은 글자가 같아도 같은 것을 물었다고 볼 수 없다. */
export const namesTarget = card => targetsOf(card).length > 0
const SIDES = [/^(?:위치|자리|배치|정렬|방향)$/u, /^(?:색|색상|색깔|배경|밝기)$/u, /^(?:크기|사이즈|너비|폭|높이|길이|두께|굵기)$/u, /^(?:간격|여백)$/u, /^(?:이름|제목|문구|말투)$/u,
  /^(?:글꼴|폰트)$/u, /^(?:순서|차례)$/u, /^(?:모양|모서리|귀퉁이|테두리)$/u, /^(?:개수|수|횟수)$/u, /^(?:시간|기간|날짜|요일)$/u]
const sidesOf = text => { const words = topicOf(text); return SIDES.filter(side => words.some(word => side.test(word))) }
/** 맡은 일의 글(text)이 물음과 이어지는지. 물음의 대상을 모두 꺼냈고, 색이나 자리처럼 어느 쪽을 손볼지 적었으면 물음도 그것을 물은 것이어야 한다. */
export function belongsTo(card, text) {
  const list = tokens(text), targets = targetsOf(card), given = sidesOf(text), named = sidesOf(card.question)
  const asked = named.length || !ASKS.where.test(card.question) ? named : [SIDES[0]]
  return targets.length > 0 && targets.every(word => has(list, word)) && (!asked.length || !given.length || asked.some(side => given.includes(side)))
}
/** 글(text)이 물음의 대상을 하나라도 꺼냈는지. */
export const speaksOf = (card, text) => { const list = tokens(text); return targetsOf(card).some(word => has(list, word)) }

const COUNTED = '(?:(?:한|두|세|네|다섯|여섯)\\s+)?'
const OF_TWO = new RegExp(`(?<!\\S)(${COUNTED}[^\\s,?？]+?)(?:와|과|이랑|랑|하고|,|\\s*/)\\s*(${COUNTED}[^\\s,?？]+?)\\s*(?:가운데|중|둘\\s*중)`, 'u')
/** '흰색'은 '흰 배경'으로도 말한다. */
const spellings = name => [name, ...(/(?:은|란|간|른|흰|얀|만)색$/u.test(name) ? [name.slice(0, -1)] : [])]

const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/gu, '\\s*')
const mentions = (text, name) => spellings(name).some(one => named(text, one))
const named = (text, name) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(flat(name))}(?=$|[^\\p{L}\\p{N}]|(?:으로|로|을|를|이|가|은|는|와|과|랑|도|만|요|야|에|이요|이야)(?![\\p{L}\\p{N}]))`, 'u').test(flat(text))

/** 물음에서 고를 것. 카드의 고를 것이 없으면 'A와 B 가운데', 'A로 할까요, B로 할까요', 'A 아니면 B'에서 읽는다. */
function choicesIn(question, options) {
  const short = list => {
    const names = [...new Set(list.map(name => name.replace(/\s*[(（][^)）]*[)）]\s*$/u, '').trim()).filter(Boolean))]
    return names.length >= 2 && names.length <= 6 && names.every(name => name.length <= 20 && !/^(?:예|네|응|아니요|아니오|취소|나중에|yes|no|cancel|later|skip)$/iu.test(name)) ? names : []
  }
  if (options.length) return short(options)
  const last = name => name.trim().split(/\s+/u).at(-1).replace(/(?:으로|로|을|를)$/u, '')
  const each = question.split(/까요?\s*[,?？]\s*/u).filter(half => half.trim()).map(half => /(\S+?)(?:으로|(?<!으)로|을|를)\s+[^,?？]*$/u.exec(half)?.[1])
  const pair = OF_TWO.exec(question)
    ?? /([^,?？]+?)[,?？]?\s*(?:아니면|또는|혹은)\s+([^\s,?？]+)/u.exec(question)
    ?? (each.length === 2 && each.every(Boolean) ? [, ...each] : null)
  const whole = OF_TWO.test(question) ? name => name : last
  return pair ? short([whole(pair[1].replace(/\s*(?:할|갈|쓸|둘|맞출|바꿀|고칠)?까요?$/u, '')), whole(pair[2])]) : []
}

const clausesOf = text => text.split(/\n+|(?<=[.!?。！？…])\s+|(?<=[해춰줘봐마자요써둬돼])\s*[,，]\s*/u)
  .map(clause => clause.trim().replace(/^[-*]\s+/u, '')).filter(Boolean)
const ending = clause => clause.replace(/[.!。！…~^;ㅋㅎㅠㅜ\s]+$/u, '')

/** 성질의 이름(name)과 그 성질을 정하는 말(way). '크게'는 크기를, '둥글게'는 모서리를 정한다. 이름이 없는 것은 넣고 빼는 말이다. */
const TRAITS = [
  [/^(?:크기|사이즈)$/u, /크게|작게|키우|키워|키울|줄이|줄여|줄일/u], [/^길이$/u, /길게|짧게|늘리|늘려|늘릴|줄이|줄여|줄일/u],
  [/^(?:너비|폭|간격|여백)$/u, /넓게|좁게|넓히|넓혀|넓힐|좁히|좁혀|좁힐|띄우|띄워|띄울|줄이|줄여|줄일|늘리|늘려|늘릴/u], [/^높이$/u, /높게|낮게|높여|높일|낮추|낮춰|낮출/u],
  [/^(?:굵기|두께)$/u, /굵게|얇게|가늘게|두껍게/u], [/^(?:모서리|귀퉁이)$/u, /둥글|각\s*지게|뾰족|네모나게|동그랗게/u],
  [/^(?:색|색상|색깔|밝기|농도)$/u, /밝게|어둡게|연하게|진하게|옅게|짙게|파랗게|빨갛게|노랗게|하얗게|까맣게|푸르게|붉게/u],
  [/^$/u, /빼(?!고|면)|뺄|없애|없앨|지우|지워|지울|숨기|숨겨|숨길|넣|더하|더해|더할/u],
]
/** '고쳤습니다', '살펴봤습니다'처럼 한 일을 적은 문장. '있습니다'와 '하겠습니다'는 아니다. */
const reports = text => { const last = /([가-힣])(?:습니다|어요|다)[.!\s]*$/u.exec(text)?.[1]; return Boolean(last) && !'있겠'.includes(last) && (last.charCodeAt(0) - 0xAC00) % 28 === 20 }
/** 물음 앞에 쓴 글(before)에서 무엇을 두고 묻는지 알려 주는 낱말. '화면을 고쳤습니다'처럼 한 일만 적은 문장은 물음과 상관없으므로 보지 않는다. */
const aroundOf = before => before.split(/(?<=[.!?。！？…])\s+/u).filter(text => topicOf(text).some(word => TRAITS.some(([name]) => name.test(word))) || (!reports(text) && targetsOf({ question: text }).length)).flatMap(topicOf)
const KEEP = '(?:그대로|이대로|지금처럼)'
const KEPT = new RegExp(KEEP, 'u')
const CHANGE_OR_KEEP = new RegExp(`^(.+?까요)\\s*[,?？]?\\s*(?:아니면\\s*)?(?:지금\\s*)?${KEEP}\\s*(?:둘|놔둘|갈|할|쓸)까요`, 'u')
const HOW = /어떻게\s*(?:할|하|둘|갈|해)/u
/** '모서리는 어떻게 할까요', '글자를 키울까요, 그대로 둘까요'에 그 대상의 그 성질을 정해 시킨 말. 대상이나 성질이 하나라도 다르거나, 고쳐 달라고만 하고 어떻게인지 적지 않았으면 답이 아니다. */
function traitAnswer(question, options, before, said) {
  const change = CHANGE_OR_KEEP.exec(question)?.[1]
  const named = word => TRAITS.some(([name]) => name.test(word)), telling = word => TRAITS.some(([, way]) => way.test(word))
  const words = topicOf(change ?? question).filter(word => !telling(word)), around = aroundOf(before)
  const traits = TRAITS.filter(([name, way]) => (change ? way.test(change.split(/\s+/u).slice(-2).join(' ')) : words.some(word => name.test(word))))
  // 묻는 성질의 이름은 말에서 빠져도 된다. '글자는 크게'는 글자 크기를 정한 말이다.
  const own = word => traits.some(([name]) => name.test(word)), needed = words.filter(word => !own(word))
  if (!traits.length || !words.length) return null
  for (const [at, { text, asked }] of said.entries()) {
    if (typeof text !== 'string' || asked || containsSecret(text)) continue
    for (const clause of clausesOf(splitSpeechPieces(text).ownText).reverse()) {
      const end = ending(clause), list = tokens(end), told = topicOf(end)
      if (TAKEN_BACK.test(end)) return null
      const exact = words.every(word => has(list, word))
      if (!needed.every(word => has(list, word)) || (!exact && told.some(named))) continue
      const value = traits.map(([, way]) => way.exec(end)?.[0]).find(Boolean) ?? (exact && (KEPT.exec(end)?.[0] ?? (change ? null : [...end.matchAll(VALUES.which)].map(match => match[1]).find(one => !/(?:순|순서|차례|기준|위주)$/u.test(one) && !topicOf(one).every(named)))))
      if (!value) continue
      if (!needed.length && around.length && !told.every(word => named(word) || telling(word) || /^(?:좀|조금|약간|많이|훨씬|아주)$/u.test(word) || has(around, word))) continue
      if (UNSURE.test(end) || /[?？]$/u.test(clause) || !(/(?:게|대로)$/u.test(end) || DECIDED.test(end))) return null
      return options.length && !options.some(name => mentions(end, name)) ? null : { at, value, text: end }
    }
  }
  return null
}

const DECLINED = /^(?:나중에|취소|보류|건너뛰|아직|모르|글쎄|later|skip|cancel|not now)/iu

/**
 * AI가 묻는 것(question)에 사람이 이미 준 답. said는 나중에 한 말부터의 { text, asked }이고 asked는 그 답을 받은 카드의 물음이다.
 * before는 물음 바로 앞에 AI가 쓴 글로, 물음에 이름이 없을 때 무엇을 두고 묻는지 보는 데만 쓴다. 분명하지 않으면 null이다.
 */
export function spokenAnswer({ question, options = [], before = '' }, said) {
  if (typeof question !== 'string' || containsSecret(question)) return null
  const askedBefore = said.some(({ asked }) => asked && compact(asked) === compact(question))
  if (!askedBefore && (CHANGE_OR_KEEP.test(question) || HOW.test(question))) return traitAnswer(question, options, before, said)
  const names = choicesIn(question, options)
  const kind = Object.keys(ASKS).find(key => ASKS[key].test(question)) ?? (names.length ? 'which' : null)
  if (!kind) return null
  const named = new Set(names.flatMap(name => tokens(name)))
  const topic = topicOf(question).filter(word => ![...named].some(name => same(name, word)))
  const around = aroundOf(before)
  if (!topic.length && !names.length) return null
  // 고를 것을 뺀 나머지 낱말이 무엇을 두고 한 말인지 알려 준다.
  const about = list => topic.length ? topic.every(word => has(list, word)) : !around.length || topicOf(list.join(' ')).every(word => names.some(name => same(name, word)) || has(around, word))
  for (const [at, { text, asked }] of said.entries()) {
    if (typeof text !== 'string' || containsSecret(text)) continue
    if (asked) {
      const again = compact(asked) === compact(question)
      if (!again && !(topic.length && topicOf(asked).length === topic.length && topic.every(word => has(topicOf(asked), word)))) continue
      return again && !DECLINED.test(text.trim()) && !/이번|오늘|지금|today|this time/iu.test(question) ? { at, value: text.trim(), text: text.trim() } : null
    }
    for (const clause of clausesOf(splitSpeechPieces(text).ownText).reverse()) {
      const end = ending(clause), list = tokens(end)
      if (TAKEN_BACK.test(end)) return null
      const left = (names.length ? names.flatMap(spellings).map(escaped) : ['\\S+?']).reduce((rest, name) => rest.replace(new RegExp(name + '(?:\\s+[^\\s,]+?)?' + ASIDE + '(?=\\s)', 'giu'), ' '), end)
      const picked = names.filter(name => mentions(left, name))
      // 때와 개수는 카드의 고를 것에 없는 값으로도 답한다.
      const values = picked.length || (names.length && kind === 'which') ? picked : [...left.matchAll(VALUES[kind])].map(match => (match[1] ?? match[0]).trim())
      const near = names.some(name => spellings(name).some(one => compact(end).includes(compact(one)))) || ((!names.length || kind !== 'which') && topic.some(word => has(list, word)))
      if (!near && !(topic.length && topic.every(word => has(list, word)))) continue
      if (!values.length && !UNSURE.test(left) && !(names.length && near)) continue
      if (!about(list)) { if (topic.length && topic.some(word => has(list, word))) return null; continue }
      const alone = names.length && values.length === 1 && new RegExp(`^(?:그럼|그냥|그러면|일단)?\\s*${escaped(values[0])}(?:으로|로)?(?:요|이요)?$`, 'iu').test(left.trim())
      if (new Set(values).size !== 1 || UNSURE.test(left) || /[?？]$/u.test(end) || !(alone || DECIDED.test(left.trim()))) return null
      const value = picked.length ? values[0] : topicOf(values[0]).filter(word => !topic.some(one => same(one, word))).length || kind !== 'which' ? values[0] : ''
      return value ? { at, value, text: end } : null
    }
  }
  return null
}

const ASKING = /[?？]\s*$|(?:까요|습니까|[있없었았했였겠시하되맞]나요|[은는인던한된]가요|(?:알려|골라|정해)\s*주(?:세요|실래요))[.\s]*$/u
/** 답의 한 문단에서 사람에게 묻는 문장과 그 바로 앞의 글. '돌아가요', '끝나요'처럼 말끝만 비슷한 풀이말은 묻는 말이 아니다. */
export function questionsIn(sentences) {
  return sentences.flatMap((text, i) => (ASKING.test(text) ? [{ question: text, before: sentences.slice(Math.max(0, i - 2), i).join(' '), position: i + 1 }] : []))
}
