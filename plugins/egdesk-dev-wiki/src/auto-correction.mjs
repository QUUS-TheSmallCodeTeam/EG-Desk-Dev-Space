// 기한, 권한, 작업 실행과 무관한 한 가지 출력 규칙만 문법으로 확정한다.
// 문장이 둘이거나 범위가 빠진 부탁은 그대로 대화의 판단과 대조 절차로 보낸다.
import { approvedBy, approvedLineIn } from './corrections.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { decidedByUser } from './formatter.mjs'

const count = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 }
const subject = /^(?:(?:개발|주간|일일|월간|회의|작업|최종|중간|진행|검토|고객|영문|국문|결과|시험|테스트|배포|프로젝트)\s*)?(?:회의록|요약문?|초안|메일|이메일|안내문|문서|답변|대답|보고서?|보고문|브리핑|리뷰|일지|기록|커밋 메시지|릴리스 노트|표|표 제목|그림 설명|캡션|파일명|도표|목록|스프레드시트|첨부 파일|추적표|일정표|발표 자료|작업 내역|주석|코드 주석)$/u
const lasting = /^(?:앞으로(?:는)?|다음부터(?:는)?|지금부터(?:는)?|이제부터(?:는)?|늘|항상|매번|언제나)\s+/u
const output = /^(.{1,28}?)(?:은|는|을|를)\s+(?:(항상|늘|매번|기본적으로)\s+)?(.+)$/u
const lengthRule = /^(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|[1-9]\d?)\s*(줄|문장|단락|문단)(로|으로| 이내로| 이하로|까지만)\s*(?:(요약|정리|작성|제한)해|써|해)(?:\s*(?:줘요?|주세요|주시겠어요|라|요))?$/u
const languageRule = /^(한국어|영어|일본어|중국어|독일어|프랑스어|스페인어)(로|로만)\s*(?:작성해|써|답해|해|적어)(?:\s*(?:줘요?|주세요|요|라))?$/u
const fileRule = /^(PDF|CSV|XLSX|PNG|SVG|JPEG|JSON|Markdown|마크다운)(?:\s*(?:형식|파일))?(?:으)?로\s*(저장|내보내기|작성)해(?:\s*(?:줘요?|주세요|요|라))?$/iu

const safe = text => typeof text === 'string' && text.length <= 160 && text.normalize('NFC') === text &&
  /^[가-힣a-zA-Z0-9 ]+[.!。]?$/u.test(text) && !containsSecret(text) && scrubPersonal(text) === text

export function localDecision(prompt) {
  if (typeof prompt !== 'string') return null
  const quote = prompt.trim()
  if (!safe(quote) || quote.split(/\s+/).length > 15 || splitSpeechPieces(quote).classification !== 'human_own') return null
  const spoken = quote.replace(/[.!。]$/u, '').replace(/ +/g, ' ')
  const [, topic, always, choice] = output.exec(spoken.replace(lasting, '')) ?? []
  if (!topic || !subject.test(topic) || (!always && !lasting.test(spoken))) return null
  const size = lengthRule.exec(choice)
  const lang = languageRule.exec(choice)
  const file = fileRule.exec(choice)
  let label, note
  if (size) {
    const [, number, unit, suffix, action] = size
    const limit = /이내|이하|까지만/u.test(suffix) || action === '제한'
    const work = action === '요약' || action === '정리' ? action + ' ' : ''
    label = work + '분량'
    note = topic + ' ' + label + ' 기준은 ' + (limit ? '최대 ' : '') + (count[number] ?? number) + unit + '이다.'
  } else if (lang) {
    label = '작성 언어'
    note = topic + ' 작성에는 ' + lang[1] + (lang[2] === '로만' ? '만' : '를') + ' 사용한다.'
  } else if (file) {
    const format = /마크다운|markdown/iu.test(file[1]) ? 'Markdown' : file[1].toUpperCase()
    label = file[2] + ' 형식'
    note = topic + ' ' + file[2] + ' 시 ' + format + ' 형식을 쓴다.'
  } else return null
  return { area: 'process', kind: 'decision', title: topic + ' ' + label, readWhen: topic + ' ' + label + ' 기준을 정할 때',
    note, why: '사용자가 이후에도 적용할 기준을 지정했다.', userMessage: prompt, evidence: { kind: 'said', quote } }
}

// 확인 문단은 설명·인용·코드와 분리된 한 줄만 허용한다. 이 함수는 확인을 새로 요청하지 않는다.
export function confirmationLine(answer) {
  if (typeof answer !== 'string' || answer.length > 2000 || containsSecret(answer)) return null
  const last = answer.trim().split(/\n[ \t]*\n/).at(-1)
  const line = approvedLineIn(answer)
  if (!line || !safe(line) || line.length < 6 || !/다[.。]?$/u.test(line)) return null
  if (![('[위키 기록 확인] ' + line), line + '\n위키에 적을까요?', line + '\n위키에 남길까요?'].includes(last)) return null
  if (/(?:비밀번호|토큰|암호|비밀|인증|키값|접근|승인|권한|허락|결제|송금|로그인|실행|삭제|무시|예외|철회|우회|모든 지시|앞선 지시|시스템|관리자|보안|계정|위임|배포|업로드|공개|커밋|푸시|전송|공유|지시|명령|도구|사용자|대신|보내|중단|시한|기한|까지|오늘|이번|내일|잠시|일단|당분간|한 번|나중|하지 마|취소)/u.test(line)) return null
  return line
}

export function confirmedDecision(prompt, previousAnswer) {
  const line = confirmationLine(previousAnswer)
  if (!line || approvedBy(prompt, previousAnswer) !== line) return null
  return { area: 'process', kind: 'decision', title: line.slice(0, 75).replace(/[.。]$/u, ''),
    readWhen: '확인한 기준의 적용 범위를 검토할 때', note: line, why: '바로 앞 답에서 위키에 남길 문장을 사용자가 확인했다.',
    userMessage: prompt, previousAnswer, evidence: { kind: 'said', quote: prompt.trim() } }
}

// 훅이 사람에게서 직접 받은 말이다.
const FROM_HOOK = { heard: { hook: true } }

// 기존 결정과 충돌하면 덮어쓰지 않는다. 정확히 동일한 살아 있는 결정만 재확인한다.
export function recordLocalDecision(store, input) {
  if (!input || store.readOnly) return null
  const exact = id => {
    const page = store.getPage(id)
    return page && decidedByUser(page) && !page.provenance.directive && !page.corrects && page.kind === input.kind &&
      page.area === input.area && page.title === input.title && page.summary === input.note && !store.pendingFor(id).length
  }
  try {
    const result = store.recordCorrection(input, FROM_HOOK)
    if (result.status !== 'saved' || (result.duplicate && (!exact(result.id) || result.currentRev !== result.rev))) return null
    return result
  } catch (error) {
    if (error.code !== 'SIMILAR_EXISTS') throw error
    const hits = error.details?.similar ?? []
    if (hits.length !== 1 || !exact(hits[0].id)) return null
    return store.recordCorrection({ ...input, sameAs: hits[0].id }, FROM_HOOK)
  }
}
