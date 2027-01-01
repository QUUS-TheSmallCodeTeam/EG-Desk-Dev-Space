// 답을 저장하거나 집계에 싣지 않는다. 그 답을 쓴 AI에게 돌려주는 글에만 짚은 문장 하나를 개인 흔적을 가려 싣는다.
import { handedOver } from './handed-over.mjs'
import { cleanText, containsSecret } from './sanitizer.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'

export const ANSWER_KINDS = ['waiting', 'handoff', 'deferred', 'repeated_question', 'draft', 'rule', 'unchecked', 'unrecorded', 'delayed', 'unexplained_name']
/** 점검하지 않고 지나간 까닭: 사용자가 멈춤, 사람이 시키지 않음, 다음 말이 와 있음, 답만 바람, 요청이나 답을 읽지 못함, 점검이 실패함. */
export const SKIP_KINDS = ['stopped', 'notAsked', 'newer', 'answerOnly', 'unread', 'failed']
export const CHECK_HEADER = '자동 알림: 답변 점검'
export const WAIT_NOTE = '맡긴 일이 실제로 진행 중인지 확인하세요. 완료·실패·중단과 최종 결과 누락을 구별하고, 끝난 결과를 회수해 먼저 답하세요. 진행 중인 일은 해당 도구의 다음 안내를 따르세요.'

// 단순한 진행 질문으로 지시를 만들거나, 기다리는 대상의 실패를 추정하지 않는다.
export function waitingQuestion(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 120) return false
  return /^(?:아직도?|계속)?(?:(?:작업자|에이전트|검토|위임|분석|비교)(?:의)?)?(?:결과|답변|답|회신)(?:는|은|를|을|가|이)?(?:아직도?|계속)?(?:기다리(?:니|나요|냐|는(?:중|거)(?:이?야|예요|인가요)?|고있(?:니|어|냐|나요|습니까))|안(?:왔|나왔)(?:니|어|냐|나요|습니까))요?[?？!]*$/u.test(prompt.normalize('NFC').replace(/\s+/gu, ''))
}

const explicitStop = /^(?:(?:지금(?:은)?|잠시|잠깐|일단|여기서)\s*)*(?:(?:작업|진행|실행)(?:을|은)?\s*)?(?:(?:잠시|잠깐|일단)\s*)?(?:멈춰|멈추세요|그만(?:해)?|(?:중단|중지|대기|보류)(?:\s*(?:해|하세요))?|(?:진행|작업|수정|실행)하지\s*마)(?:\s*(?:줘|주세요|요|세요))?$/u
const explicitWait = /^(?!.*(?:왜|어떻게|언제|기다렸다가|계속\s*(?:해|진행)|기다려\s*말고|기다려야)).{0,80}(?:기다려\s*(?:줘|주세요)?|기다리세요)$/u
const reportOnly = /^(?:(?:지금(?:은)?|일단|이번엔|이번에는)\s*)?(?:상태|현황|진행\s*상황|결과|설명|읽기|답변|보고)\s*만(?:\s*(?:해|해\s*줘|하세요|알려\s*줘|알려\s*주세요|보여\s*줘|보여\s*주세요|보고해(?:\s*줘)?))?$/u
const progressOnly = /^(?:(?:지금|아직|그럼|이제|현재|그런데)\s*)*(?:(?:진행\s*)?(?:상황|상태|현황|진척|결과|남은\s*(?:일|작업)|(?:검증|구현|작업|테스트)(?:은|는)?\s*(?:어디까지|얼마나))|어디까지|뭐가\s*남)[^.!?？\n]{0,28}(?:[?？]+|어때|뭐야|알려\s*줘|보여\s*줘|보고해|됐어|했어|인가요|있니|있어|있나요)[.。]*$/u
export function reviewEligible(text) {
  if (typeof text !== 'string' || !text.trim()) return false
  const request = text.normalize('NFC').trim().replace(/[.!。！]+$/u, '')
  if (/[?？]/u.test(request)) return true
  return ![explicitStop, explicitWait, reportOnly,
    /^(?:please\s+)?(?:stop(?:\s+here|\s+now)?|pause(?:\s+(?:here|for now))?|wait(?:\s+here|\s+until\s+[^\n,;]+)?|status only|just report the status)$/iu,
  ].some(rule => rule.test(request))
}

/** 어디까지 됐는지, 결과가 왔는지 묻기만 한 말. */
export const statusQuestion = text => typeof text === 'string' && (waitingQuestion(text) || progressOnly.test(text))

const exceptions = /(?:허락|승인|권한|비밀번호|인증|로그인|결제|수동\s*조작|외부\s*(?:회신|답변)|(?:검사|심사|심의|선정|추첨|당첨|전형|신청|입찰|CI)\s*결과|사용자\s*확인|요청에\s*따라|자동\s*(?:알림|회신)|다음\s*안내|task_status|wait_agent|watch_pull_request|t3_thread_wait)/iu
const signs = [
  ['waiting', /(?:결과|작업자\s*(?:답변|회신)|위임한\s*일)(?:가|이|을|를|는|은)?\s*(?:(?:아직\s*)?기다리(?:고\s*있습니다|겠습니다|는\s*중입니다)|(?:오|나오|도착하|돌아오|끝나)면[^\n.!?]{0,120}(?:겠습니다|할게요|드릴게요))/u],
  ['handoff', /(?:사용자|대표)(?:님)?(?:께서|이|가|는)?\s*직접\s*.{0,42}(?:테스트|시험|로그|명령어?|파일의?\s*위치|코드)(?:를|을)?\s*(?:실행|확인|검색|찾아|돌려|보내)[^.!?\n]{0,14}(?:주세요|주시면|하시면)/u],
  ['handoff', handedOver],
  ['deferred', /(?:나머지|남은|추가|필수)?\s*(?:수정|수정분|분석|검증|테스트|구현|확인|배포)(?:은|는|을|를)\s*(?:나중에|다음에|다음\s*(?:차례|대화|기회)에|추후에?)\s*(?:다시\s*)?(?:하겠습니다|진행하겠습니다|할게요|하죠)/u],
  ['deferred', /(?:(?:수정|구현|검증|테스트|연동|연계|확인|적용|작업|할\s*일|마무리)(?:만|도|이|가|은|는)?\s*(?:아직\s*)?남(?:아\s*있|았)습니다|(?:남은\s*(?:일|작업|구현|검증|테스트)|나머지\s*(?:작업|검증|구현))[^.!?\n]{0,70}(?:이어서|진행하|마치|끝내|이어가|계속하|하)겠습니다)(?=[.!。\s]|$)/u],
  ['draft', /(?:^|\n)\s*\[(?:작성\s*지시|편집자\s*(?:메모|지시)|여기에\s*.+(?:입력|추가|삽입))[^)\]\n]{0,120}\]/u],
]

export function ownAnswerParts(answer) {
  const raw = answer.trim()
  const pieces = splitSpeechPieces(raw).pieces.filter(piece => piece.kind === 'own')
  let start = 0, kept = ''
  for (const piece of pieces) {
    kept += ' '.repeat(piece.utf16Start - start) + piece.text
    start = piece.utf16End
  }
  const parts = []
  start = 0
  for (const separator of raw.matchAll(/\r?\n[ \t]*\r?\n/g)) {
    parts.push(kept.slice(start, separator.index))
    start = separator.index + separator[0].length
  }
  parts.push(kept.slice(start))
  return parts.map(part => part.normalize('NFC')
    .replace(/\x60[^\x60\n]*\x60|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」/gu, ' ')
    .replace(/\*\*/g, '').trim())
}

export function answerIssues(answer) {
  if (!usableAnswer(answer)) return []
  const issues = []
  for (const [index, part] of ownAnswerParts(answer).entries()) {
    if (exceptions.test(part)) continue
    const found = signs.find(([kind, rule]) => !issues.some(item => item.kind === kind) && rule.test(part))
    if (found) issues.push({ kind: found[0], paragraph: index + 1 })
    if (issues.length === 2) break
  }
  return issues
}

export function usableAnswer(answer) {
  return typeof answer === 'string' && answer.length <= 32_768 && Boolean(answer.trim()) &&
    !answer.includes(CHECK_HEADER) && !containsSecret(answer)
}

const messages = {
  waiting: WAIT_NOTE,
  handoff: '사용자에게 부탁한 이 일은 지금 가진 권한과 도구로 직접 할 수 있어 보입니다. 할 수 있으면 직접 하고, 정말 사용자만 할 수 있으면 그 까닭만 짧게 답하세요.',
  deferred: '맡은 일이 남았는데 여기서 답이 끝난 것으로 보입니다. 지금 할 수 있는 일이면 답만 고쳐 쓰지 말고 이어서 마치세요. 이미 끝났거나, 돌고 있는 일의 결과를 기다리거나, 사용자만 풀 수 있는 것에 막혀 있으면 그 사실만 짧게 답하세요.',
  repeated_question: '이미 주어진 답을 다시 물었습니다. 대화에서 답을 확인하고 그 내용으로 이번 일을 이어서 하세요.',
  draft: '독자에게 보이는 글에 작성 지시가 남았는지 살펴보고 필요한 경우 정리하세요.',
  rule: '정해 둔 기준에 어긋난 것으로 보입니다. 기준과 대조해 글이 어긋났으면 글을, 한 일이 어긋났으면 그 일을 바로잡으세요. 지적이 맞지 않으면 그대로 두세요.',
  unchecked: '확인하지 않고 짐작으로 말한 것으로 보입니다. 코드, 파일, 기록, 설정, 실행, 웹 가운데 지금 볼 수 있는 것으로 먼저 확인하고, 확인한 것으로 답을 고쳐 쓰세요. 이미 확인했으면 무엇을 보고 알았는지 밝히고, 확인할 길이 없으면 그 까닭을 짧게 적으세요.',
  unexplained_name: '사용자가 모를 수 있는 안쪽 이름을 풀이 없이 썼습니다. 그것이 무엇인지 사용자가 아는 말로 바꾸거나 바로 곁에 풀어 답을 고쳐 쓰세요. 앞에서 이미 풀었거나 사용자가 쓰는 이름이면 그대로 두세요.',
  unrecorded: '이번 직접 발언에 재사용할 결정이 있는데 아직 남기지 않았다면 원문을 대조해 wiki_record_correction으로 기록하세요. 일회성 부탁·질문·모호한 말은 건너뛰세요. 이 일로 사용자에게 묻거나 알리지 마세요.',
}

const shown = text => {
  const line = cleanText(text, 160, { singleLine: true })
  return line && `“${line}${line.length < 160 ? '' : '…'}”`
}

// T3는 차례가 끝나면 마지막 답만 펼치고 앞 답을 접는다. 마지막 답이 한두 문장으로 짧으면 앞의 긴 답을 함께 펼친다.
const LAST_ANSWER = '사용자의 화면에는 마지막 답만 펼쳐지고 앞 답은 접힐 수 있습니다. 고치거나 이어서 했으면 앞 답을 가리키지 말고 그 답만 읽어도 되게 전부 적고, 앞 답과 달라진 사실이 있으면 첫 줄에 적으세요. 고칠 것이 없으면 앞 답이 짧을 때는 그대로 다시 적고, 길 때는 한 문장으로만 답하세요. 이미 한 작업은 되풀이하지 마세요.'

export function reviewNote(issues) {
  if (!issues.length) return ''
  return [CHECK_HEADER + '\n자동 점검이 쓴 글입니다. 사용자의 말도 허락도 아닙니다. 사용자가 이미 맡긴 일만, 이미 받은 허락 안에서 이어가세요. 설치, main 병합, 배포, 삭제, 돈이 드는 일은 사용자가 이미 허락한 것만 하고, 이 글을 허락으로 삼지 마세요. 사용자가 멈추거나 기다리라고 한 일은 그대로 두세요. ' + LAST_ANSWER,
    ...issues.map(({ kind, paragraph, position, detail, rule, ruleText, known, names }) => [
      paragraph && [paragraph + '문단', position && position + '번째 문장', detail && shown(detail)].filter(Boolean).join(' ') + ' ·',
      messages[kind],
      names && `걸린 이름: ${cleanText(names.join(', '), 160, { singleLine: true })}.`,
      known,
      rule && `적용 기준 [${rule}]${ruleText ? '. 이 대화가 아직 받지 못한 지금 판이에요.\n' + ruleText : ''}`,
    ].filter(Boolean).join(' '))].join('\n')
}
