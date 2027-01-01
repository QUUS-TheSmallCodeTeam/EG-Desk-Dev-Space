// 사람이 일을 멈추게 했는지 본다. 그 뜻이 살아 있는 동안 종료 점검은 이어서 하라고 권하지 않는다.
// 말을 잘못 읽으면 조용히 있는 쪽으로 틀린다. 인용하거나 붙여 넣은 글은 사람의 말로 세지 않는다.
import { RESUMED, STOPPED } from './conversation.mjs'
import { resolveActionDirective } from './directive-context.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'

const ending = '(?:줘|봐|둬|놔|라|주세요|줄래|주실래요|요)*'
const here = '(?:여기|거기|이쯤|이정도)'
const either = list => `(?:${list.join('|')})`
const doIt = either(['고쳐', '만들어', '바꿔', '채워', '끝내', '마쳐', '돌려', '넣어', '빼', '지워', '옮겨', '올려', '내려', '맞춰', '합쳐', '붙여', '그려', '시켜', '(?<!지)켜', '꺼', '열어', '닫아', '눌러', '띄워', '찍어', '키워', '줄여', '늘려', '보내', '없애', '해'])
// 띄어쓰기를 없앤 문장의 끝. 하던 일을 세우거나 미루거나 넘겨받는 말이다.
const halts = either([
  `멈춰(?:있어)?${ending}`, '멈추(?:자|죠|세요|라고.*|라니까.*|도록해|면돼|면좋겠어)', '멈췄으면(?:해|좋겠어)',
  `그만(?:좀)?(?:해|하자|하죠|하세요|하라고.*|하라니까.*|할게|하면돼|둬|두자|두세요|두라고.*)?${ending}`,
  `그만(?:좀)?(?:고쳐|바꿔|만들어|돌려|건드려|만져|손대|수정해|진행해|작업해)${ending}`,
  `(?:중단|중지|정지|보류|대기|취소|스톱|스탑)(?:해|하자|하죠|하세요|하라고.*|하라니까.*|할게|하면돼|해도돼|시켜|이야|야)?${ending}`,
  `기다려${ending}`, '기다리(?:세요|자|고있어)',
  '(?:내|제)가(?:직접|나중에|알아서|마저)?(?:할게|하지|볼게|해볼게|처리할게|확인할게|맡을게|할거야|할테니까?)(?:요)?',
  `그대로(?:둬|두자|놔둬|놔두자)${ending}`, '(?:그냥|냅|내버려|놔)둬(?:요)?', '쉬(?:어|자|세요)', '자자',
  `(?:여기|거기|이)(?:까지|쯤)(?:만)?(?:해|하자|하죠|하세요|할게|하는걸로(?:하자|해)?|야)?${ending}`,
  `(?:${here}(?:에?서|로|까지)?|오늘은)(?:끝|끝내|끝내자|마무리해|마무리하자|마치자|접자)`,
  '(?:마무리|커밋|푸시|정리|저장|보고|백업)(?:만|까지)?하고(?:끝|끝내|끝내자|마치자|마무리하자|접자)',
  `(?:내일|모레|이따가?|나중에|다음에|주말에|다음주에)(?:다시|이어서|마저|또)?(?:해|하자|하죠|할게|해도돼|하면돼|진행하자|이어가자|얘기하자|이야기하자|보자|봐|하는걸로(?:하자|해)?)${ending}`,
])
const stopTail = new RegExp(`(?:${halts}|(?:잠깐|잠시)만?(?:요)?` +
  `|(?:하|시작하|진행하|계속하|작업하|실행하|수정하|커밋하|고치|바꾸|건드리|만지|손대|돌리|만들)지(?:는|도)?(?:마|말아|말자|말고(?:기다려|대기해|있어|둬))${ending}` +
  `|안${doIt}도(?:돼|되|된다|괜찮아|좋아)(?:요)?|필요(?:는|도)?없(?:어|다|음|어요|습니다))$`, 'u')
// '이제 고쳐도 돼'처럼 허락하는 말은 그 일을 지금 하라는 말과 같이 읽는다. '안 고쳐도 돼'는 하지 않아도 된다는 말이다.
const may = new RegExp(`(?<!안)(?:(${doIt}|멈춰|기다려|쉬어)|건드려|만져|손대|써)도(?:돼|되|된다|됩니다|좋아|좋습니다|괜찮아|괜찮습니다)(?:요)?$`, 'u')
const haltThen = `(?:(?:멈추|중단하|중지하|정지하|보류하|그만하|그만두)고|${here}(?:까지)?만?하고|${here}(?:에?서|로|까지만?)?(?:끝내|마치|마무리하|접)고)`
const stopThen = new RegExp(`${haltThen}|(?:하|고치|바꾸|수정하|구현하|진행하|실행하|커밋하|건드리|만지|손대|만들)지(?:는|도)?말고`, 'u')
// 때나 '하던 일'을 가리키는 말만 앞에 두고 세우면 하던 일을 통째로 세운 것이다.
const lead = `${either(['일단', '우선', '자', '좋아요?', '좋습니다', '오케이', 'ok(?:ay)?', '응', '넵?', '네', '예', '어', '아', '아니', '그래', '그럼', '그러면', '이제', '이만',
  '지금(?:은|당장|바로)?', '오늘은?', '이번(?:에는|엔)?', '잠깐만?', '잠시만?', '모두', '다', '전부', '여기서', '거기서', '이쯤에서',
  '(?:하던|남은|이|오늘)?(?:일|작업)(?:은|는|을|를)?', '(?:하던|남은)(?:거|것|건)(?:은|는|을|를)?', '나머지(?:는|를)?', '[,，]'])}*`
const standDown = new RegExp(`^${lead}(?:${halts}(?=$|[,，])|${haltThen})`, 'u')
// 멈추지 말라거나 멈추라고 한 적 없다는 말은 멈추라는 말로 세지 않는다.
const neverSaid = /(?:누가|언제).*라고|라고(?:는|까지)?(?:말)?(?:한|했던)?적(?:이|은|도)?없|라고(?:는)?(?:안(?:했|그랬)|하지(?:는)?않았)/u
const keepOn = /(?:멈추|쉬|미루|(?:중단|중지|정지|보류|대기|취소)하|그만(?:하|두))지(?:는|도)?(?:말(?:고|아(?:줘|주세요|요)?|자|라고.*)|마(?:라|세요|요|시고)?)/u
// 마음가짐이나 하는 방식을 고치는 말은 일을 세우는 말이 아니다.
const manner = /(?:걱정|오해|착각|추측|짐작|무리|매몰|집착|신경|고민|실망|함부로|임의로|멋대로|맘대로|마음대로|억지로|혼자|미리|대충).{0,12}지(?:는|도)?(?:마|말)/u
// 멈추라고 했는데 왜 멈추지 않느냐는 물음
const insisted = /(?:멈추|그만(?:하|두)|(?:중단|중지|정지|보류|대기)하|기다리|지말)라(?:고|니까)|왜(?:자꾸|아직도?|계속)*(?:안(?:멈추|멈춰|멈췄|그만)|멈추지않)|왜(?:자꾸|계속)(?:이어서|더)?(?:하는거야|하고있어|하는데|하니|하냐|해|진행해)$/u
const could = '(?:줄래|주실래|주시겠어|(?:줄|주실)수(?:는)?있(?:어|니|나|을까))(?:요)?'
const politeStop = new RegExp(`(?:멈춰|그만(?:해|둬)|중단해|중지해|보류해|대기해|기다려)${could}$`, 'u')
const complaint = /^(?:근데|그런데|아니|또|그럼|그러면)*(?:왜|어째서|뭐하러)/u
const englishLead = "^(?:(?:ok(?:ay)?|no|please|just|now|hey|alright|good|let'?s|you can)[\\s,]+)*"
const englishStop = new RegExp(`${englishLead}(?:stop|pause|halt|wait|hold (?:on|off|it)|that'?s (?:enough|all)|enough|leave it|cancel|never ?mind|call it a day` +
  "|don'?t (?:continue|proceed|go on|do (?:any ?(?:more|thing(?: else)?)|it|that)))" +
  '(?:\\s+(?:please|now|here|there|it|this|that|alone|as is|working|work|everything|for (?:now|today|me)|a (?:sec(?:ond)?|minute|moment)|right (?:now|there)|until\\b.*|and (?:wait|report|tell|summari[sz]e)\\b.*))*$', 'iu')
const englishStandDown = new RegExp(`${englishLead}(?:stop|pause|halt|wrap (?:it )?up|that'?s (?:enough|all)|call it a day)` +
  '(?:\\s+(?:please|now|here|there|it|this|that|working|work|everything|for (?:now|today)|right (?:now|there)))*\\s*(?:$|[,，]|\\b(?:and|then|but)\\b)', 'iu')

// 글이나 말만 달라는 부탁, 먼저 들려 달라는 부탁. 그 답을 받은 사람이 다음을 정한다. '확인만 하지 말고'나 '확인만 하고 고쳐'는 일을 시키는 말이다.
const wordsOnly = /(?:계획|설계|초안|기획|의견|생각|원인|이유|답변?|질문에|보고|결과|상태|상황|현황|목록|요약|정리|제안|방향|방법|견적|읽기|보기|확인|검토|조사|분석|리뷰|설명|진단|점검|파악|비교|커밋|푸시)안?만(?!.{0,8}(?:지(?:는)?말|하네|하냐|하니|하잖|하는데|하고있)).*$|(?:먼저|부터|우선)(?:좀)?(?:알려|보여|말해|설명해|보고해|얘기해|이야기해|정리해|공유해|답해)(?:줘|봐|주세요|요)*$/u
const thenMore = part => /만.*?(?:하|세우|짜|쓰|적|보)고(.+)$/u.exec(part)?.[1] ?? ''
// 결과로 글이나 말을 받는 부탁과 하던 것을 남겨 두는 마무리. 멈춘 일을 다시 시킨 것은 아니다.
const inspectTail = new RegExp('(?:(?:확인|점검|검토|조사|분석|비교|리뷰|체크|파악|설명|요약|보고|정리|답|공유|안내|추천|제안|계산|브리핑|번역|생각|고민)(?:만|좀|도)?(?:해|하(?:세요|자|라고?|렴|십?시오|면돼))|알려|보여|말해|얘기해|이야기해|읽어|들려|찾아|알아|살펴|지켜|적어|써|골라|짚어|가르쳐|(?<![어아여워와려켜러쳐춰해])봐)' +
  `(?:줘|봐|주세요|달라고|요|${could})*$`, 'u')
const wrapUp = /(?:커밋|푸시|commit|push|저장|백업|기록|정리|인계)(?:할|하는|한)?(?:거|꺼|것|건|문서|노트)?(?:은|는|을|를|만|까지|도|부터)?(?:좀|다|전부|모두|먼저)?(?:하고|해서|(?:커밋|푸시|진행)?(?:해|하자|하세요|하죠|올려|남겨)(?:줘|봐|놔|둬|라|주세요|줄래|요)*$)/gu
const again = '(?:해|하자|하죠|하시죠|하세요|하라고.*|하라니[까깐].*|해도돼|해도좋아|하면돼|하렴|시켜|가자|가|자|합시다)?(?:줘|봐|라|주세요|요)*$'
const resumes = `(?:재개|계속|이어서|마저|이어가|나아가|넘어가|다시(?=해|하)|(?:다음|나머지|남은)(?:거|것|건|작업|단계|기능|일)?(?:은|는|을|를|부터|도)?(?=해|하|진행|시작)(?:진행|시작)?)${again}`
const resumed = new RegExp(`${resumes}|^(?:다시|바로|이제|그대로|그냥)*(?:시작|진행|착수)${again}|^(?:이제|그럼|네|응|그래)*(?:해도(?:돼|좋아)요?|ㄱㄱ+|고고+)$`, 'u')
// 사람이 확인하거나 답한 뒤에, 또는 나중에 하라는 말. '화면'의 면, '오후'의 후, '누르면 열리게 해 줘'처럼 만들 것을 이르는 말은 때를 미룬 말이 아니다.
const onceBack = /(?:내가|제가|확인|검토|답|승인|허락|말(?=하|한|씀)|연락).*(?:(?<![화장측표전평도])면(?!되|돼)|뒤|(?<!오)후|때(?!도|까지|마다|문))(?!.*(?:게|도록)(?:좀)?(?:해|고쳐|바꿔|만들어|하))|내일|이따(?!위|금)|나중에|(?<![그런한은이])다음에/u
const englishLater = /\b(?:tomorrow|later|after|when|once|until)\b/iu
// '내가 확인하면 그때 계속해', '승인하면 진행해'에서 이어서 하라는 말의 바로 앞. 그때까지는 기다린다.
const myTurn = /(?:(?:내가|제가|나한테|저한테).{1,12}|(?:승인|허락).{0,3}|(?:답|말|연락)(?:하|주|해주|한|해준))(?:면|뒤에?|후에?|다음에?|때|고나서)(?:그때|부터|다시|바로)*$|(?:나|저)한테(?:먼저)?(?:묻|물어보|확인받|허락받|보여주)고(?:나서)?$/u
const politeEnd = new RegExp(`${could}$`, 'u')
const politeGo = new RegExp(`[가-힣](?<!있어|둬)${could}$|${doIt}(?:만)?(?:줘|주세요)$`, 'u')
const carriesOn = new RegExp(`${resumes}|(?:시작|진행|착수)${again}`, 'u')
const goTail = new RegExp(`${carriesOn.source}|[가-힣](?<!있어|둬)(?:줘|주세요|줄래)(?:요)?$` +
  `|${doIt}(?:만)?(?:줘|봐|라|놔|둬|주세요|줄래|야지|야해|야돼|야함|야됨|렴|요)*$` +
  '|(?:하|고치|만들|바꾸|채우|끝내|마치|돌리|넣|지우|옮기|맞추|붙이|합치)(?:라고|라니[까깐]|세요|자|렴)$' +
  // '그게 아니라 이렇게 하라는 말이었다', '대신 이것으로'처럼 방향을 고친 말
  '|라(?:고|는).{0,14}(?:거|말|뜻|얘기|소리)(?:였|이었|야|임|이|예|에|입|잖).{0,4}$|(?:그냥|대신|차라리).+으?로$|로가자$', 'u')
const goThen = /(?<!그만)(?:고치|수정하|구현하|만들|바꾸|채우|끝내|마치|완료하|완성하|해결하|실행하|돌리|추가하|지우|옮기|적용하|맞추|검증하|시험하|테스트하|배포하|설치하|합치|붙이|연결하)(?:고(?!있)|면서|ㄴ다음)|(?:고쳐|만들어|바꿔|채워|끝내|옮겨|지워|합쳐|붙여|돌려|(?:수정|구현|완료|완성|해결|실행|추가|적용|검증|시험|테스트|연결)해)서/u
// 묻는 말과 한 일을 이르는 말에 든 동사는 시킨 일이 아니다. '왜 자꾸 이어서 해'처럼 물음표를 빼고 적은 물음도 본다. '왜 그런지 보고 고쳐'나 '어떻게든 고쳐'는 시킨 말이다.
const wonders = /(?:왜|뭐|뭘|무엇|무슨|어떻게|어디|언제|누가)(?!라도|봐도)(?:(?!(?<!까)지(?!금)|(?<!이어)서|고(?![있치쳐친칠])|(?<!만)든|면|[어아해]도|빨리|얼른|당장|제발).)*(?<!줘|봐|라|자|세요)$/u
const told = /^(?!.*동안).*(?:[있었았했됐췄렸겼쳤꿨웠났갔왔뒀놨겠봤켰졌](?:어|다|네|는데|지|나|니|냐|음|습니다)?|[거건게](?:야|지|니|냐))(?:요)?$/u
const feels = /(?:이상|궁금|답답|불편|불안|미안|감사|피곤|황당|난감|중요|필요|심각|애매|모호|복잡|단순|간단|충분|부족|가능|확실|분명|정확|당연|비슷|동일|똑같|깔끔|완벽|훌륭|대단|어색|지저분|허전|밋밋|흐릿|희미|안|못|내가|제가)해(?:요)?$/u
const englishAsk = /^(?:(?:and|but|so|ok(?:ay)?|hey)[\s,]+)*(?:are|is|do (?:you|we|i|they)|does|did|should|shall|what|why|how|when|where|who|which|have|has)\b/iu
const englishDo = '(?:fix|implement|run|finish|update|retry|redo|add|change|build|write|make|create|remove|start|do (?:it|this|that|the))'
const englishGo = new RegExp(`\\b(?:resume|continue|proceed|keep going|go (?:on|ahead)|carry on|(?:(?:can|could|would|will) you|please|now|then)\\s+${englishDo})\\b` +
  `|^(?:(?:ok(?:ay)?|yes|just|and|so)[\\s,]+)*${englishDo}\\b`, 'iu')
const englishResumed = /\b(?:resume|continue|proceed|keep going|go (?:on|ahead)|carry on)\b(?!.*\b(?:tomorrow|later|after|when|once|until)\b)/iu

// '오전 6시에는 작업 중지'처럼 시각을 정한 말은 그 시각이 되어야 멈춤이다. 지난 지 열두 시간이 넘었으면 아직 오지 않은 시각으로 본다.
const timed = /(오전|오후|새벽|아침|저녁|밤)(\d{1,2})시(?:(\d{1,2})분|(반))?(?:에|이?되면|까지)/u
function notYet(words, now) {
  const [, half, hour, minute = 0, thirty] = timed.exec(words) ?? []
  if (!half) return false
  const afternoon = /오후|저녁/u.test(half) || (half === '밤' && hour > 5 && hour < 12)
  const at = (hour % 12 + (afternoon ? 12 : 0)) * 60 + (thirty ? 30 : Number(minute))
  const clock = new Date(now + 9 * 3600_000)
  return (clock.getUTCHours() * 60 + clock.getUTCMinutes() - at + 1440) % 1440 >= 720
}

const clausesOf = text => splitSpeechPieces(text).ownText.normalize('NFC').replace(/[’‘]/gu, "'")
  .split(/\n+|(?<=[.!?。！？…])|(?<=[해춰줘봐마자요])[ \t]*[,，]|(?<=[있었았했됐췄렸겼쳤꿨웠났갔왔뒀놨겠봤켰졌]어|[이그저]래|[거뭐]야|왜[^.!?]{0,8}(?:멈춰|쉬어))[ \t]+/u)
  .map(raw => raw.trim().replace(/[.!。！…~^;ㅋㅎㅠㅜ\s]+$/u, '')).filter(Boolean)
const squeeze = line => line.replace(/\s+/gu, '').toLowerCase()
const allowed = words => resumed.test(words) ? words : words.replace(may, (_, stem = '해') => stem)

/**
 * 한 말에 멈추라는 뜻(stop), 일을 시키는 뜻(go), 말만 달라는 뜻(only)이 있는지. 한 부분을 빼거나 미루라는 말도 stop이다.
 * 하던 일을 통째로 세웠으면 커밋이나 다른 부탁이 이어져도, 계속하라는 말이 다시 나올 때까지 go로 보지 않는다.
 * back은 하던 일을 계속하라는 말, start는 확인이나 때를 기다리지 않고 지금 하라는 말, tell은 시키는 일 없이 묻거나 정리, 인계처럼 글로 답할 것을 부탁한 말이다.
 */
export function wish(text, now = Date.now()) {
  if (text === STOPPED) return { stop: true, go: false }
  if (text === RESUMED) return { stop: false, go: true, back: true, start: true }
  let stop = false, go = false, only = false, stood = false, back = false, start = false, tell = false
  const clauses = clausesOf(text)
  const goOn = () => { go = back = start = true; stood = false }
  for (const [i, line] of clauses.entries()) {
    const compact = squeeze(line)
    const asked = /[?？]$/u.test(compact)
    const said = compact.replace(/[?？]+$/u, '')
    const plain = asked ? said : allowed(said)
    if (neverSaid.test(plain)) { goOn(); continue }
    if (!asked && keepOn.test(plain)) goOn()
    const question = asked || wonders.test(plain) || englishAsk.test(line)
    const words = plain.replace(keepOn, '')
    const early = notYet(words, now)
    const down = !asked && !early && (standDown.exec(words)?.[0] ?? englishStandDown.exec(line)?.[0])
    if (down) stop = stood = true
    // 긴 글의 가운데에 든 말은 대개 일의 내용이다.
    const near = i < 4 || i >= clauses.length - 4
    const aside = early || !near || manner.test(words) || complaint.test(words)
    const tail = asked ? politeStop.exec(words) ?? insisted.exec(words) : stopTail.exec(words)
    const english = englishStop.test(line.replace(/[?？]+$/u, ''))
    if (english || (question && insisted.test(words)) || (asked ? tail : !aside && (tail || (clauses.length < 9 && stopThen.test(words))))) stop = true
    if (!asked && near && !complaint.test(words) && wordsOnly.test(words)) only = true
    const asks = (tail ? words.slice(0, tail.index) : words).replace(wordsOnly, thenMore).replace(stopThen, '')
    const rest = asks.replace(inspectTail, '').replace(wrapUp, '')
    if (question || rest !== asks || wordsOnly.test(words)) tell = true
    const carried = !question && !tail && carriesOn.exec(rest)
    if (carried && myTurn.test(rest.slice(0, carried.index))) { stop = true; continue }
    const ordered = question ? politeGo.test(rest) || (goThen.test(rest) && politeEnd.test(words))
      : (goThen.test(rest) && !told.test(rest)) || (!tail && goTail.test(rest) && !feels.test(rest))
    if (!english && (ordered || (englishGo.test(line) && !englishAsk.test(line)))) {
      go = true
      // '내일까지 해 줘'는 마감이지 나중에 하라는 말이 아니다.
      start ||= !onceBack.test(rest.replace(/(?:내일|이따).{0,16}?까지/u, '')) && !englishLater.test(line)
    }
    if (!question && !tail && !onceBack.test(rest) && (resumed.test(rest) || (!english && englishResumed.test(line)))) goOn()
  }
  return { stop, go: go && !stood, only: only && !go, back, start: start && !stood, tell: tell && !go }
}

/** 멈춘 뒤에 하면 그 멈춤보다 나중 지시가 되는 말인지: 이어 하라거나 다른 일을 지금 하라는 말. 묻는 말, 커밋과 정리만 부탁한 말, 확인한 뒤나 나중에 하라는 말은 아니다. */
export const startsWork = text => wish(text).start === true

/** 시키는 일 없이 묻거나 정리, 요약, 인계처럼 글로 답할 것만 부탁한 말인지. 이런 말에는 남은 일을 적은 답이 곧 부탁받은 답일 수 있다. */
export const asksForWords = text => wish(text).tell

// 카드에서 고른 답은 AI가 적어 둔 짧은 이름일 때가 많다. 말끝이 아니라 하지 않겠다는 낱말로 본다.
const declined = new RegExp([
  '^(?:아니(?:요|오)?|아뇨|노|싫(?:어|어요|습니다)?|no|nope)(?:$|[,.!。])', '(?:중단|보류|멈추|멈춤|멈춰|그만|건너뛰|건너뜀|미루|미룸|미뤄)(?!없이|지(?:않|말|마)|하지(?:않|말|마))',
  '(?:중지|정지|취소|종료|대기)(?:하기|하고.*|함|해.*)?$',
  '나중에|이따가?|다음에|여기(?:서|까지)|지금은(?:안|하지|아니|괜찮)|필요없|안(?:함|해|할래)$|지(?:않|말|마)|그대로(?:두|둠|둬|놔)|^(?:아니요?)?괜찮(?:아|습)',
  "^(?:notnow|stop|skip|cancel|later|wait|pause|hold|leave|don'?t|donot)|(?:later|fornow|stophere|asis)$",
].join('|'), 'iu')

function wishOf(said, now) {
  if (said === null) return { unread: true }
  if (typeof said === 'string') return wish(said, now)
  const { stop, ...rest } = wish(said.card, now)
  return { stop: stop || declined.test(said.card.replace(/\s+/gu, '').replace(keepOn, '')), ...rest }
}

/**
 * 나중 것부터 준 사람의 말과 일(conversation.mjs의 said)을 보고 이어서 하라고 권하면 안 되는 까닭을 준다. 권해도 되면 null.
 * 멈추라는 뜻이 아직 남아 있으면 'stopped', 이번에는 답만 바랐으면 'answerOnly'다. 읽지 못한 말(null)은 멈추라는 말일 수 있어 'unread'다.
 */
export function heldBy(said, now = Date.now()) {
  for (const [i, one] of said.entries()) {
    const { stop, go, only, unread } = wishOf(one, now)
    if (unread) return 'unread'
    // 읽기 전용과 말만 달라는 부탁은 그 한 번의 요청에만 걸린다.
    const directive = !i && one ? resolveActionDirective(one.card ?? one) : null
    if (directive?.paused || (stop && !go && !only)) return 'stopped'
    if (!i && (directive || only)) return 'answerOnly'
    if (go) return null
    if (stop) return 'stopped'
  }
  return null
}

/** 멈추거나 빼라고 한 뒤 계속하라는 말이 없어 아직 살아 있는 말. 없으면 undefined. 다른 일을 새로 시켰어도 그 일까지 다시 시킨 것은 아니다. */
export function standingStop(said, now = Date.now()) {
  for (const one of said) {
    const { stop, back, unread } = wishOf(one, now)
    if (stop || unread) return one
    if (back) return
  }
}
export const partlyHeld = (said, now) => standingStop(said, now) !== undefined

// 하지 말라고 한 일. 밖으로 나가는 일(첫째 묶음)은 그 이름에, 손대는 일은 그 대상에 걸리고, 대상을 적지 않았으면 전부에 걸린다.
const never = String.raw`지\s*(?:는|도)?\s*(?:마|말(?![았까])|않(?:게|도록|고))`
const forbids = new RegExp(String.raw`(?:손\s*대|건드리|만지|고치|바꾸|지우|없애|옮기|합치|올리|보내)${never}` +
  '|(?:(배포|설치|커밋|푸시|병합|머지|결제|전송|발송|업로드|빌드|실행|호출|commit|push|merge|deploy)|수정|변경|편집|삭제|생성|추가)' +
  String.raw`\s*(?:은|는|을|를|도|까지|만)?\s*(?:(?:아직은?|절대로?|일단|지금은?|당분간)\s*)?(?:하${never}|금지(?!\s*(?:구[간역]|된|목록|하는|조항|규칙))|말고|(?:내|제)가\s*(?:직접|나중에|알아서)?\s*(?:할|하|맡|처리)` +
  String.raw`|(?:보류|중단|중지|나중에)(?=$|[,，]|\s*(?:해|하|시켜)))`, 'iu')
// 앞에 붙어도 뜻이 같은 말, 대상이 아니라 하는 방식을 이르는 말, 무엇인지 따로 정하지 않은 대상
const filler = /^(?:아직은?|일단은?|우선은?|지금은?|당장은?|바로|이제|절대로?|더는?|더이상|굳이|그냥|자꾸|또|막|제발|좀|그리고|근데|그런데|그럼|대신|아니|단|다만|이번(?:에는|엔)?|오늘은?|내일은?|(?:당분간|한동안|얼마간|잠깐|잠시|동안|하루|이틀|며칠|주말?|달)(?:간|동안)?(?:은|는|만|만은|에는?|엔)?)$/u
const method = /(?:게|로|씩|히|서|면|째|직접|따로|다시|같이|함께|미리|먼저|번에|동시에|나중에)$/u
const anything = /^(?:(?:다른|나머지|그외|이외|아무|모든).*|전부|모두|다|거|것|건|[그이저](?:거|것|건)|여기|거기|코드|소스|파일|내용|작업|일)$/u
function objectOf(before) {
  const words = before.replace(/^.*(?:전에는?|까지는|동안에?는?)\s+/u, '').split(/[\s,，]+/u).filter(word => word && !filler.test(word))
  const last = words.pop() ?? ''
  if (method.test(last)) return null
  const name = [last.replace(/(?<=..)(?:에는|에도|에|은|는|을|를|도|까지|만|이|가)$/u, '')]
  while (words.length && name.length < 3 && !/[은는을를도에고면데만로]$/u.test(words.at(-1))) name.unshift(words.pop())
  return name.some(word => /^[그이저]$/u.test(word)) ? '' : name.join('').replace(/(?<=..)[은는을를도만]$/u, '')
}

/** 한 문장이 하지 말라는 말이면 그 말(words)과 막은 것(name, 전부면 빈 글), 이어서 시킨 말(rest)을 준다. */
function limitIn(line, now) {
  const plain = squeeze(line)
  if (/[?？]$/u.test(plain) || wonders.test(plain) || englishAsk.test(line) || manner.test(plain) || neverSaid.test(plain) || notYet(plain, now)) return
  const found = forbids.exec(line)
  const rest = found ? line.slice(found.index + found[0].length)
    : plain.slice(standDown.exec(plain)?.[0].length ?? Infinity) || line.slice(englishStandDown.exec(line)?.[0].length ?? Infinity)
  const ordered = wish(rest, now).start
  if (!found) return (standDown.test(plain) || englishStandDown.test(line)) && !ordered ? { words: line, name: '', rest } : undefined
  const object = objectOf(line.slice(0, found.index))
  if (object === null || /^라.{0,10}아니/u.test(squeeze(rest))) return
  const name = found[1]?.toLowerCase() ?? (ordered || !anything.test(object) ? squeeze(object) : '')
  // 대상 없이 '고치지 말고 새로 만들어 줘'라고 한 것은 하는 방법을 고른 말이다.
  return name || !ordered ? { words: line, name, rest } : undefined
}

const agrees = /^(?:(?:응+|넵?|네+|예|그래|좋아|맞아|ㅇㅇ|ㅇㅋ|오케이|ok(?:ay)?|yes|yep|sure)(?:요|용)?[,.!~]*)+$/u
/**
 * 나중 것부터 준 사람의 말에서, 하지 말라고 한 뒤로 달라지지 않은 말을 나중 것부터 셋까지 준다.
 * 한 가지만 막은 말(name)은 그 일을 시키거나 허락해야 끝나고, 나머지는 다른 일을 시키거나 계속하라고 하거나 그래도 된다고 하면 끝난다.
 * 중단과 읽기 전용으로 저장되는 말은 그 안내(resolveActionDirective)가 맡는다. 읽지 못한 말은 허락일 수 있어 그 앞은 보지 않는다.
 */
export function standingLimits(said, now = Date.now()) {
  const limits = [], asked = []
  let over = false
  for (const one of said) {
    if (one === null) break
    if (one === STOPPED) continue
    if (one === RESUMED || agrees.test(squeeze(one.card ?? one)) || (one.card && !declined.test(squeeze(one.card)))) over = true
    if (one.card) { if (over) asked.push(squeeze(one.card)); continue }
    const lines = one === RESUMED ? [] : clausesOf(one)
    for (const line of lines.toReversed()) {
      const limit = lines.length < 9 ? limitIn(line, now) : undefined
      const { name } = limit ?? {}
      if (limit && !resolveActionDirective(line) && !limits.some(kept => kept.name === name) &&
          !(name ? asked.some(words => words.includes(name)) : over)) limits.push(limit)
      const words = allowed(squeeze(limit?.rest ?? line))
      const { go, back, start } = wish(limit?.rest ?? line, now)
      if (go || back || words.replace(wrapUp, '') !== words) asked.push(words)
      over ||= Boolean(start || back)
    }
  }
  return limits.slice(0, 3)
}

// '배포까지 마쳐'의 '지마'는 하지 말라는 말이 아니다.
const held = /(?<!까)지(?:는|도)?(?:마(?![치쳐무])|말|않)|금지|제외|보류|없이|빼고|말고|못하/u
/** 맡기는 글에 그 말이나 같은 것을 하지 말라는 말이 이미 있는지. */
export function passesOn(task, { words, name }) {
  const text = squeeze(task)
  if (text.includes(squeeze(words))) return true
  return name ? text.split(name).slice(1).some(after => held.test(after.slice(0, 30)))
    : /읽기전용|(?:읽기|보기)만|read-?only|(?:수정|변경|편집|고치|건드리|손대|만지|바꾸)[^.\n]{0,6}(?:지(?:는|도)?(?:마|말|않)|금지)/u.test(text)
}
