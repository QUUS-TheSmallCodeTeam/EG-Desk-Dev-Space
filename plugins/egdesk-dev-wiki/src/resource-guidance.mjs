// protocol/resource-use §4.3. 실제 작업과 권한의 판단은 모델이 맡는다.
// 시점과 사안에 맞는 짧은 문구만 돌려준다. 원문·추정 사용량은 출력하지 않는다.
import { isNoise, spoken } from './selector.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'

export const workingPrinciple = '최신 지시에서 바뀐 조건만 갱신하세요. 관측과 가정, 예고와 적용을 구분하세요. 조사·구현·검증 중 무엇이 사용자가 원하는 결과와 현재 상태의 차이를 가장 줄일까요? 품질 향상, 사용자의 기다림과 재작업, 미뤄질 일, 서버·기기 여력과 비용, API 사용료와 구독 주기별 잔량을 견주세요. 오판의 손실이 크면 근거를 더 모으고, 되돌릴 수 있으면 작게 실행해 결과를 확인하세요. 새 근거가 없으면 접근을 바꾸고, 목표와 필수 검증을 충족하면 남은 자원만으로 일을 늘리지 마세요.'

const reconcile = '같은 대상·시점에 유효한 명시적 합의와 이번 말이 충돌할 때만 실행 전에 사용자에게 두 조건을 짚어 주세요. 명확한 변경은 그 부분만 반영하고, 모호하면 먼저 사용자와 확정하세요.'
const deadline = '각 발화 시점과 사용자 시간대를 기준으로 상대 날짜를 절대 날짜로 풀어 확정된 날짜·시각과 대조하세요. 계획을 되묻는 말로 기한을 바꾸지 마세요. ' + reconcile
const transition = '전환 전후에 유효한 지시를 구분하세요. 현재 계정의 잔량·한도를 실측해 조건 충족을 확인한 뒤에만 전환하세요. 유료 크레딧·API의 외부 비용, 전환 지원 여부와 지출 승인 범위도 먼저 확인하세요. ' + reconcile
const renewal = '발표·정기 일정과 현재 계정의 실측을 구분하세요. 한도별 잔량과 다음 초기화 시각, 시간대와 관측 시점을 확인하세요. 예정 시각만으로 실제 초기화 여부를 단정하지 마세요.'
const renewalNotice = '공식 공지의 적용 대상·날짜·시간대를 확인하세요. 공지 시한과 정기 주기의 다음 초기화 시각을 구분하고, 어느 쪽도 계정에 실제로 적용된 시각으로 단정하지 마세요.'
const renewalReceipt = '같은 계정·같은 한도의 전후 실측에서 잔량과 다음 초기화 시각을 대조하세요. 정기 갱신과 구분해 두 관측 시점 사이의 구간까지만 좁히고, 공지 시한이나 단일 관측만으로 수령을 단정하지 마세요.'
const extraRenewal = '정기 주기의 다음 초기화를 추가 초기화로 세지 마세요. 별도 공지와 계정의 추가 적용 근거를 각각 확인하고, 근거가 없는 쪽은 미확인으로 남기세요.'
const revise = '같은 대상에 사용자가 직접 내린 최신 지시와 인용·예시를 구분하세요. 바뀐 조건만 교체하고 남은 범위와 중지 조건을 지키세요. 하한과 상한을 따로 보세요.'
const refocus = '최신 지시를 기준으로 실제 장애물을 찾으세요. 검토를 더 해도 판단이 같다면 허용된 범위에서 작게 구현하고 사용자가 보는 결과를 직접 확인하세요.'
const incompleteWork = '일부 구현만으로 완료를 단정하지 마세요. 사용자가 기대한 동작과 직접 확인한 동작을 대조해 미완료 동작과 실제 장애물을 특정하세요. 필수 검증은 지키고, 추가 시험은 결과가 수정 방향을 바꿀 때만 하세요.'
const broaden = '앞선 해석이 한 사례에 갇혔는지 살피세요. 사용자가 넓힌 범위에서 공통으로 적용할 행동 원칙을 세우고, 상황에 따라 다음 판단과 행동이 어떻게 달라지는지 보여 주세요.'
const precedence = '지시의 출처·권한·적용 범위·시점과 유효 기간을 먼저 대조하세요. 같은 권한과 범위에서는 사용자가 직접 바꾼 조건만 최신 지시로 교체하고 나머지는 유지하세요. 질문만으로 철회를 단정하지 말고 우선할 지시가 모호하면 실행 전에 사용자에게 충돌을 알리세요.'
const accounts = '기기마다 같은 계정을 쓴다는 가정을 거두세요. 대상 기기별로 사용자가 알려 준 설정과 실제로 확인한 계정·세션을 구분하세요. 이 말만으로 다른 기기에 접속하거나 계정을 전환하지 마세요.'
const reconsider = '구현을 더하기 전에 관측과 어긋난 가정부터 재검토하세요. 원인을 가릴 작은 검증을 고르고, 그 결과로 수정 범위를 정하세요.'
const evidence = '관측과 가정을 나누세요. 예고·계획, 구현, 실제 적용, 직접 확인한 동작 중 어디까지 근거가 있나요? 사용자 결과를 좌우할 미확인 지점부터 검증하세요.'
const capacity = '서버·기기가 빠듯하면 중복부터 줄이세요. 앞당길 일의 가치와 API 비용, 구독 잔량·소진 속도·초기화까지 남은 시간을 견주되 모르는 여력은 가정하지 마세요. 유료 크레딧은 남는 할당량에서 빼세요.'
const allocation = '발화 시점과 사용자 시간대를 기준으로 상대 기한을 계산하세요. 잔여율은 사용자의 당시 진술입니다. 공급자별 현재 잔량과 다음 리셋 시각을 실측하세요. 리셋 적용이나 유료 크레딧 사용 승인을 가정하지 마세요. 남은 시간·기기 여력·비용을 따져 필수 검증 시간을 확보하고 목표 달성을 앞당기며 재작업을 줄일 일부터 자원을 배분하세요.'
const parallel = '독립된 일을 나눠 줄일 대기·재작업이 조율·충돌 비용보다 큰가요? 최신 지시가 병렬화를 허용할 때만 확인된 서버·기기 여력과 API 비용, 구독 잔량에 맞춰 규모를 조절하세요.'
const tradeoff = '무엇을 더 알면 다음 결정이 달라질까요? 품질이 크게 좋아지거나 재작업을 줄일 곳에 더 쓰고, 그동안 사용자가 기다릴 시간과 미뤄질 일도 따져 보세요.'

// 질문에 붙이는 안내와 달리, 대화에 남길 조건은 대상과 지시가 모두 맞아야 한다.
const resourceLead = /^(?:이제(?:부터)?는?|앞으로는?|지금부터는?),?/
const withdrawResource = /^(?:제한|조건|규칙|지시|원칙)?(?:은|는|을|를)?(?:이제는?)?(?:(?:철회|해제|취소)(?:해|할게|한다|하세요)?|풀어|없애)(?:줘|주세요|요)?$/
const independentWork = /^(?:서로)?독립(?:된|적인)?(?:작업|일)(?:들)?(?:은|는|을|를)?(?:동시에|병렬로)(?:(?:진행|실행|처리)?(?:하고|해|하되)|돌리고|돌리되)?,?(?:단|다만|그리고)?,?/
const oneAtATime = /^(?:(?:한번에|동시에)(?:하나|한개|한건|1개|1건)(?:씩)?|(?:하나|한개|한건|1개|1건)씩|직렬(?:로|화)?|순차(?:적으로|로)?)(?:만)?/

function heavyInstruction(text) {
  // 일반 작업자 수나 독립 작업의 병렬 허용은 이 조건을 바꾸지 않는다.
  const target = text.replace(independentWork, '')
  const scope = /^무거운(?:작업|시험|테스트)(?:은|는|을|를|도|의|만)?/.exec(target)
  if (!scope) return null
  const order = target.slice(scope[0].length).replace(resourceLead, '')
  const serial = oneAtATime.exec(order)
  if (serial) {
    const tail = order.slice(serial[0].length)
    if (!tail || /^(?:(?:진행|처리|실행|수행)?(?:해|한다|하세요|하자)|돌려|돌린다|돌리자)(?:줘|주세요|요)?$/.test(tail)) return true
    // 실행 한 건을 취소하는 말로 직렬 제한까지 해제하지 않는다.
    const rule = tail.replace(/^(?:(?:진행|처리|실행)?하라는|돌리라는|실행(?=제한|규칙|조건))/, '')
    if ((/^(?:직렬|순차)/.test(serial[0]) || /^(?:제한|조건|규칙|지시|원칙)/.test(rule)) && withdrawResource.test(rule)) return false
  }
  const parallelOrder = /^(?:동시에|병렬로)(?:진행|실행|처리)?/.exec(order)
  if (parallelOrder) {
    const tail = order.slice(parallelOrder[0].length)
    if (/^(?:하|돌리)지(?:마|마세요|말아줘)$/.test(tail)) return true
    if (/^(?:해도|돌려도)(?:좋아|됩니다)$/.test(tail)) return false
  }
  return null
}

// 구독분, 소진 시점, 이미 가진 크레딧, 전환 후 모드를 순서대로 확인한다.
// 소유를 밝히는 말 속의 물음표만 허용한다. 잔량이나 결제 권한을 판정하지 않는다.
const subscriptionFast = /^(?:남은|남아있는)?(?:구독(?:분|량|한도|잔량|사용량)?|사용량|할당량|정액분)(?:은|는|을|를|이|가|으로|로)?(?:다쓸때까지|소진(?:되기)?전까지|소진될때까지|남아있을때|(?:남아)?있는동안)?(?:는|엔)?(?:fast|패스트)(?:모드)?(?:로|으로)?(?:돌리고|쓰고|사용하고|진행하고|돌리다가|쓰다가)?,?/
const exhausted = /^(?:(?:구독(?:분|량|한도)?|사용량|할당량|정액분)(?:이|가|을|를)?)?(?:다쓰면|다쓴(?:뒤|후|다음)|소진(?:되면|하면|된뒤|된후|뒤|후|시))(?:에는?|엔|는|부터)?,?/
const heldCredit = /^(?:이미)?(?:보유(?:한|중인|하고있는)?|기존|남은|내|제|(?:내가|제가)?(?:가진|가지고있는|갖고있는))크레딧(?:으로|을|은)?/
const statedCredit = /^(?:나는?|내가|저는?|제가)크레딧(?:이|을)?(?:가지고|갖고)?(?:있거든[?？]?|있으니까|있잖아),?(?:그걸로|그크레딧으로)(?:돌리는데|쓰는데)?,?(?:근데|그런데)?(?:그때는|그땐)?/
const creditStandard = /^(?:standard|스탠다드)(?:모드)?(?:로|으로)?(?:(?:돌리고|돌려|써|사용해|진행해|전환해|바꿔)(?:줘|주세요|요)?)?$/

// "소진돼도"는 금지에만 적용한다. 금지의 철회나 재확인은 새 전환 지시가 아니다.
const evenIfExhausted = /^(?:(?:구독(?:분|량|한도)?|사용량|할당량|정액분)(?:이|가|을|를)?)?(?:다써도|소진(?:돼도|되어도|해도|(?:된)?(?:뒤|후)에도)),?/
const prohibitCredit = /^(?:보유(?:한)?|내|제)?크레딧(?:은|는|을|를|(?:으)?로는?)?(?:쓰|사용하|돌리|전환하|바꾸|넘어가)지(?:마|마세요|말아줘)$/
const releaseCreditHold = /^(?:보유(?:한)?|내|제)?크레딧사용금지(?:를|는)?(?:이제는?)?(?:(?:철회|해제|취소)(?:해|할게|한다|하세요)|풀어|없애)(?:줘|주세요|요)?$/

function entitlementInstruction(text) {
  const condition = evenIfExhausted.exec(text) ?? exhausted.exec(text)
  if (prohibitCredit.test(condition ? text.slice(condition[0].length) : text)) return { entitlement: false, creditHold: true }
  // 금지 철회로 이전 전환 조건을 복원하거나 지출을 승인하지 않는다.
  if (releaseCreditHold.test(text)) return { creditHold: false }
  const transition = transitionInstruction(text)
  return transition === null ? null : { entitlement: transition }
}

function transitionInstruction(text) {
  if (/^(?:fast|패스트)(?:모드)?(?:은|는|을|를|로|으로)?(?:쓰|사용하|돌리|전환하)지(?:마|마세요|말아줘)$/.test(text)) return false
  if (/^(?:standard|스탠다드|fast|패스트)(?:모드)?(?:로만|만)(?:써|사용해|돌려|진행해)(?:줘|주세요|요)?$/.test(text)) return false
  const switchRule = /^(?:(?:구독(?:분|량)?소진(?:후|뒤|시))?(?:보유(?:한)?)?크레딧(?:으로)?|fast에서standard로)전환/.exec(text)
  if (switchRule && withdrawResource.test(text.slice(switchRule[0].length))) return false
  const first = subscriptionFast.exec(text)
  if (!first) return null
  const rest = text.slice(first[0].length)
  const when = exhausted.exec(rest)
  if (!when) return null
  const after = rest.slice(when[0].length)
  const credit = heldCredit.exec(after) ?? statedCredit.exec(after)
  return credit && creditStandard.test(after.slice(credit[0].length)) ? true : null
}

const pauseCommand = /^(?:(?:일단|잠깐|잠시|우선),?)?(?:작업(?:은|을)?)?(?:멈춰|중단해|중지해|정지해)(?:줘|주세요|요)?$/
const parallelCommand = /^(?:전체|코덱스|codex)?(?:동시)?(?:에이전트|작업자|워커)(?:은|는|을|를)?(최소한?|적어도)?(?:[1-9]\d{0,3}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)(?:명|개)(이상)?(?:으로|로|을|를)?병렬로(?:돌려|써|진행해|실행해)(?:줘|주세요|요)?$/

// 두 문장이 모두 독립된 직접 명령일 때만 나눈다. 재개, 금지 철회나
// 비용 전환은 이 경로로 꺼내지 않는다. 인원과 중단은 기존 판정기가 다시 읽는다.
export function splitResourceClauses(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 1024 || isNoise(prompt)) return null
  const raw = prompt.normalize('NFC').replace(/\r\n/g, '\n')
  if (/^(?: {4}| *\t)|\p{Default_Ignorable_Code_Point}|[a-z]\s+[a-z]/imu.test(raw)) return null
  const text = raw.trim().toLowerCase().replace(/[ \t]+/g, '').replace(/[,，]\n*/g, ',').replace(/[.!。！]$/, '')
  const parts = text.split(/[.!。！]\n*|\n+/u)
  if (parts.length > 2) return null
  const resources = parts.map((part, i) => (i ? part.replace(/^그리고,?/, '') : part).replace(resourceLead, ''))
  if (parts.length === 2 && raw.length <= 512 && !/\d\s+\d/.test(raw)) {
    for (const [command, rule] of [resources, [resources[1], resources[0]]]) {
      if (pauseCommand.test(command) && prohibitCredit.test(rule)) return { pause: command, resources: [rule] }
      const order = parallelCommand.exec(command)
      if ((order?.[1] || order?.[2]) && rule.startsWith('무거운') &&
          /(?:해|하세요|돌려|마|마세요)(?:줘|주세요|요)?$/.test(rule) && heavyInstruction(rule) === true) {
        return { worker: command, resources: [rule] }
      }
    }
  }
  return { resources }
}

// 속도만 바꾸는 직접 지시에서는 구독 전환 조건이나 지출 승인을 추론하지 않는다.
// Codex와 영문 속도명 사이의 공백은 허용하되 갈라진 영단어를 이어 붙이지 않는다.
const codexTarget = /^(?:(?:이제(?:부터)?는?|앞으로는?|지금부터는?)[,，]? ?)?(?:코덱스|codex(?![a-z]))(?: ?[는를])? ?/
const codexSpeed = /^(?:속도[는를]?)?(standard|스탠다드|fast|패스트)(?:속도|모드)?(?:으)?로(?:이제(?:부터)?는?)?(?:돌려|바꿔|전환해|변경해|설정해|진행해|써|사용해|해)(?:줘|주세요|요)?$/
const withdrawSpeed = /^속도(?:변경)?지시[는를]?(?:철회|취소|해제)(?:해|하세요|할게)(?:줘|주세요|요)?$/

function codexTierInstruction(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 256 || /^(?: {4}| *\t)|[\r\n]|\p{Default_Ignorable_Code_Point}/u.test(prompt)) return null
  const text = prompt.normalize('NFC').trim().toLowerCase().replace(/[ \t]+/g, ' ').replace(/[.!。！]$/, '')
  const target = codexTarget.exec(text)
  if (!target) return null
  const tail = text.slice(target[0].length)
  if (/[a-z] [a-z]/.test(tail)) return null
  const order = tail.replaceAll(' ', '').replace(resourceLead, '')
  if (withdrawSpeed.test(order)) return { codexTier: null }
  const mode = codexSpeed.exec(order)?.[1]
  if (!mode) return null
  return { codexTier: mode === 'fast' || mode === '패스트' ? 'fast' : 'standard' }
}

// 발신자는 훅에서 확인한다. 인용·예시·부가 조건을 잘라내지 않고 발화 전체를 대조한다.
export function resourceInstruction(prompt, options = {}) {
  if (options?.includeCodexTier === true) {
    const tier = codexTierInstruction(prompt)
    if (tier) return isNoise(prompt) ? null : tier
  }
  const clauses = splitResourceClauses(prompt)
  if (!clauses) return null
  const result = {}
  for (const clause of clauses.resources) {
    const heavy = heavyInstruction(clause)
    if (heavy !== null) {
      if (Object.hasOwn(result, 'serialHeavy')) return null
      result.serialHeavy = heavy
      continue
    }
    const change = entitlementInstruction(clause)
    if (!change) return null
    // 두 절이 모두 직접 금지일 때만 합친다. 모드 교체도 entitlement가 false일 수 있다.
    if (change.creditHold === true && result.creditHold === true) continue
    if (Object.hasOwn(result, 'entitlement') || Object.hasOwn(result, 'creditHold')) return null
    Object.assign(result, change)
  }
  if (options?.includeCreditHold !== true) {
    if (result.creditHold === false) return null
    delete result.creditHold
  }
  return result
}

// 숫자를 추출하거나 이전 지시를 추정하지 않는다. 하한과 상한을 서로 다른 문구로
// 짚어, 연속된 두 지시의 방향이 바뀌었을 때 중복 안내로 생략되지 않게 한다.
const count = String.raw`(?:(?<!\d)\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(?:개|명|팀|건)`
const lower = new RegExp(String.raw`(?:적어도|최소(?:한)?)\s*${count}|${count}\s*이상`)
const upper = new RegExp(String.raw`(?:많아야|최대)\s*${count}|${count}\s*(?:까지만|이하)`)
const shortLimit = new RegExp(String.raw`^(?:(?:아니|이제(?:부터)?)[,\s]*)?(?:(?:적어도|최소(?:한)?|많아야|최대)\s*)?${count}(?:\s*(?:까지만|이상|이하))?(?:으로|로|은|는)?(?:\s*(?:해줘|해|써|하자|이야|야|바꿔))?[.!]*$`)
const workerCount = new RegExp(String.raw`(?:에이전트|작업자|워커).{0,16}(?:몇|늘리|줄이|나눠|분담|동시에|${count})|${count}의?\s*(?:에이전트|작업자|워커)`)

function limitGuidance(text, parallelWork, correction) {
  const changed = /(?:제한|상한|하한|지시|(?:이전|기존|아까)\s*(?:조건|범위)).{0,12}(?:바꿔|바꿨|바꾼|변경|수정|풀어|해제|없애|철회)/.test(text)
  const min = lower.test(text)
  const max = upper.test(text)
  if (!min && !max) return changed ? revise : ''
  const revision = changed || correction || (min && max && /(?:말고|아니라|바꿔|바꿨|바꾼|이제)/.test(text))
  if (!revision && !parallelWork && !shortLimit.test(text)) return ''
  if ((min && max) || /(?:인용|예시|과거|예전|전에|이전(?!트)|아까|철회|해제)/.test(text)) return revise
  return min
    ? '최신 지시가 하한을 정했다면 그 수를 상한으로 삼지 마세요. 사용자가 바꾼 조건만 교체하세요.'
    : '최신 지시가 상한만 정했다면 그 안에서 고르세요. 상한까지 채울 의무는 없습니다.'
}

function asksForEvidence(text) {
  if (/(?:관측|실측|확인한 사실)/.test(text) && /(?:가정|추정|추측)/.test(text)) return true
  if (/예고/.test(text) && /(?:적용|반영|실행)/.test(text)) return true
  if (/(?:적용|반영)(?:했어|됐어|된\s*거|한\s*거)|실제(?:로)?\s*(?:적용|반영|확인|실행|동작|작동|쓰|되)|\bactually (?:applied|verified|works?)\b/i.test(text)) return true
  return /(?:(?:구현|완료|됨|됐|끝|작동).{0,20}100\s*[%％]|100\s*[%％]\s*(?:구현|완료|됨|됐|끝|작동)|완료됐|제대로\s*(?:되|작동)|잘\s*(?:작동|동작)하)/i.test(text)
}

const relativeDay = /(?:어제|오늘|내일|모레|다음\s*날|(?:이번|다음)\s*주)/
const quotaSubject = /(?:할당량|쿼[터타]|구독|정액분|사용량|한도|\bquota\b)/i
const serviceSubject = /(?:코덱스|클로드|제미나이|챗지피티|\b(?:codex|claude|gemini|chatgpt)\b)/i
const resetEvent = /(?:리셋|초기화)/
const resetQuestion = /[?？]$|(?:언제야?|몇\s*시야?|맞[아지나]|되나|있나|됐나|받았(?:었)?(?:지|나요?|죠)|확인해|알려)(?:\s*줘)?[.!]*$/

// 기한은 잔여율 앞이나 뒤, 또는 목표 바로 앞에 올 수 있다. 수치는 안내에 옮기지 않는다.
const workDay = String.raw`(?:오늘|내일|모레|(?:이번|다음)주(?:[월화수목금토일]요일)?|[월화수목금토일]요일|(?:\d{4}년)?\d{1,2}월\d{1,2}일)`
const workTime = String.raw`(?:[01]?\d|2[0-3])(?:시(?:[0-5]?\d분|반)?|:[0-5]\d)`
const workBy = `(?!까지)${workDay}?(?:새벽|아침|오전|오후|저녁|밤)?(?:${workTime})?까지,?`
const share = String.raw`(?:100|[1-9]\d?(?:\.\d+)?|0\.0*[1-9]\d*)(?:[%％]|퍼센트)(?:를|을)?`
const remainingShare = `(?:(?:남은|남아있는|잔여)(?:구독[분량]?|사용량|할당량|한도|자원|리소스)?|(?:구독|할당량)?(?:잔량|잔여량|잔여율))${share}`
const spendShare = '(?:다|모두|전부|남김없이)?(?:써서|쓰고|(?:소진|사용|활용)(?:해서|하고|하여|해(?!도|야))),?'
const allocationLead = new RegExp(`^(?:${workBy}${remainingShare}${spendShare}|${remainingShare}(?:${workBy}${spendShare}|${spendShare}${workBy}))`)

// 인용이나 부정이 떨어져 나간 조각을 독립된 명령으로 해석하지 않는다.
function requestsAllocation(prompt) {
  if (prompt.length > 512 || /^(?: {4}| *\t)|[\r\n?？]|\d\s+\d/u.test(prompt)) return false
  const text = prompt.normalize('NFC').replace(/[ \t]/g, '').replace(/，/g, ',').replace(/^(?:그럼|그러면|그렇다면),?/, '')
  const lead = allocationLead.exec(text)
  if (!lead) return false
  const goal = text.slice(lead[0].length)
  if (/(?:모의|시뮬레이션|가정|역할극|예를들|라고|라는|지[는도]?(?:마(?!무리)|말|않)|금지|말고|아니라)/.test(goal)) return false
  return /^[가-힣a-z0-9][가-힣a-z0-9·_+-]{0,79}(?:(?:완성|완료|마무리|구현|개선|수정|해결|검증|정리)(?:해|하세요|하자)|끝내|마쳐|만들어|고쳐)(?:봐|줘|주세요|봐줘|보세요|요)?[.!。！]*$/i.test(goal)
}

// 수령의 목적어가 알림이나 다른 물건이면 제외한다. 시간과 대상 표현만 허용한다.
function asksAboutReceipt(tail) {
  const words = tail.replace(/\s+/gu, '')
  const verb = /(?:받았(?:었)?(?:지|어|어요|나요?|죠)|받은(?:거야|거지|건가요?|거맞[아지나])|(?:적용|반영)?됐(?:어|지|나요?|죠))(?:(?:우리|저희|나)도)?[?？.!]*$/.exec(words)
  if (!verb) return false
  return /^(?:이|가|을|를|은|는|도)?(?:오늘|어제|방금|아까|오전|오후|실제로|(?:우리|저희|내|나|계정)(?:도|에|에도|은|는)?|\d+(?:시|분|:\d\d)에?)*$/.test(words.slice(0, verb.index))
}

// 같은 발화에서 초기화 소식을 바로 잇는 짧은 수령 질문만 연결한다.
// 별도 턴이나 다른 물건을 받았다는 말에서 초기화 대상을 추정하지 않는다.
function renewalGuidance(text) {
  if (!resetEvent.test(text)) return ''
  const lines = text.split('\n').map(line => line.trim())
  for (const [index, line] of lines.entries()) {
    if (!resetEvent.test(line) || !(quotaSubject.test(line) || serviceSubject.test(line))) continue
    if (/(?:설정|프로필|비밀번호|대화|세션|캐시|공장|게임|기기|서버)/.test(line)) continue
    if (/(?:리셋|초기화)(?:이|가)?\s*(?:전|후|되기\s*전|된\s*후|되면)/.test(line)) continue
    const news = /(?:발표|공지|소식)/.test(line)
    const next = lines[index + 1] ?? ''
    if (news && resetQuestion.test(next) && asksAboutReceipt(next)) return renewalReceipt
    if (!resetQuestion.test(line)) continue
    if (/(?:추가(?:로)?|한\s*번\s*더|또)\s*(?:리셋|초기화)|(?:리셋|초기화)(?:\s*(?:공지|소식))?(?:이|가|을|를)?\s*(?:또|한\s*번\s*더|추가(?:로)?|더)\s*(?:있|되|돼|주|받|해|예정)/.test(line)) return extraRenewal
    if (asksAboutReceipt(line.split(resetEvent).at(-1))) return renewalReceipt
    if (!/(?:언제|몇\s*시|맞[아지나]|확인|알려|실제|되나|돼|시한|기한|(?:까지|시)(?:야|인가)|(?:리셋|초기화|공지|소식|주기)(?:이|가|은|는)?\s*(?:있[어나]|[?？]))/.test(line)) continue
    const regular = /(?:주기|정기|주간|일간|매일|매주|매월)/.test(line)
    if (!regular && (news || /(?:시한|기한|\d+\s*(?:시|:\d\d))/.test(line))) return renewalNotice
    if (regular || relativeDay.test(line) || /(?:언제|몇\s*시|시각|시간)/.test(line)) return renewal
  }
  return ''
}

// 한 발화로 과거의 합의나 계정 상태를 판정할 수 없다. 대조할 근거만 짚는다.
function timingGuidance(text) {
  if (/(?:번역|영작|맞춤법|문장\s*교정)/.test(text)) return ''
  const reset = renewalGuidance(text)
  if (relativeDay.test(text) && /(?:까지|마감|기한|종료)/.test(text)) {
    const recap = /(?:뭘|뭐|무엇을?|어떻게|어디까지|일을|작업을?|진행|마무리)\s*(?:한다고|하기로|하랬|한댔|할\s*거라|했지)/.test(text)
    const work = reset ? text.split('\n').filter(line => !resetEvent.test(line)).join('\n') : text
    const schedule = /(?:계획|일정|마감|기한|종료)/.test(work) && /(?:였지|이었지|정했|확정|합의|맞[아지나]|연장|미뤄|당겨)/.test(work)
    if (recap || schedule) return deadline
  }

  if (quotaSubject.test(text) && /(?:다\s*쓰(?:고\s*나)?면|다\s*쓴\s*(?:뒤|후|다음)|(?:소진|고갈|도달|초과|바닥|떨어지).{0,5}(?:면|때(?!까지)|후|뒤|시(?![간각])))/.test(text)
    && /(?:크레딧|유료|종량제|모델|모드|속도|\bAPI\b)/i.test(text)
    && /(?:바꾸|바꿔|전환|돌리|돌려|계속|이어|넘어|낮춰|쓰자|써)/.test(text)) return transition

  if (reset) return reset

  if (/(?:기존|이전|앞서|아까|전에|당초).{0,12}(?:합의|확정|약속|정해\s*둔|하기로\s*했)/.test(text)
    && /(?:충돌|상충|어긋|모순|다르|달라|바꿔|변경)/.test(text)) return reconcile
  return ''
}

// 인용이나 지난 논의의 설명에서 이번 질문의 조건을 끌어오지 않는다.
function currentQuestion(prompt) {
  const { classification, ownText } = splitSpeechPieces(spoken(prompt).normalize('NFC'))
  if (classification !== 'human_own' || /^\[(?:자동\s*(?:알림|예약)|알림\]|T3 Code\b|automation\b|subagent\b)/i.test(ownText)) return ''
  return ownText
    .replace(/^[ \t]*(?:인용|예시|quote|(?:과거|이전|지난)\s*(?:논의|대화))\s*[:：].*$/gim, ' ')
    .replace(/[\p{Quotation_Mark}\x60][^\p{Quotation_Mark}\x60]*[\p{Quotation_Mark}\x60]/gu, '\n')
    .split(/(?<=[.!?。！？])\s*|\n+/u)
    .filter(line => !/(?:과거|예전|지난번|이전에|아까|어제).{0,80}(?:논의|얘기|이야기|언급|대화|말|라고)\s*(?:를\s*)?했(?:었)?(?:어|지|다|네|잖아|습니다)[.!?。！？]*$/u.test(line))
    .join('\n').trim()
}

// 어순과 무관하게 행동 원칙과 좁은 적용 대상, 제한을 부정하는 서술이 모두 필요하다.
const principle = '(?:(?:llm|ai|언어모델|모델|에이전트)의?)?행동(?:제어)?의?(?:철학|원칙|마인드셋)(?:(?:또는|이나|혹은)마인드셋)?'
const domain = '(?:(?:그|이)(?:런)?(?:거|것|사례|경우)|(?:자원|리소스|비용|시간|할당량|구독|api비용)(?:사용|활용|배분|관리|절약|잔량|한도|문제)?|(?:작업자|에이전트|워커)수|병렬화)'
const restrict = '(?:에|으로|로)만?(?:국한|한정|제한)'
const restrictedTo = '(?:된|되는|한|하는)(?:게|것이|건|것은)'
const notLimited = '(?:되지(?:는)?않(?:아요?|는다|습니다|잖아|고)|하지(?:는)?(?:마(?:라|세요)?|말아줘|말고)|' + restrictedTo + '(?:아니(?:야|다|에요|잖아)|아냐))'
const principleFirst = new RegExp('^' + principle + '[은는이가을를도]?' + domain + restrict + notLimited + '$', 'i')
const domainFirst = new RegExp('^' + domain + '(?:' + restrict + '(?:' + restrictedTo + '(?:아닌|아니라|아니고)|(?:되|하)지않는)|만(?:이아니라|말고)),?' + principle + '$', 'i')

const feedbackNotes = { refocus, reconsider, precedence, broaden }
const repeatedAction = /^(?:너는|지금)?왜(?:계속|자꾸|또)?(?:같은)?(?:(?:시각|화면)?테스트|검사|검증|검토|확인|분석|(?<edit>구현|수정|코딩))만(?:반복)?하(?:고있(?:어|니|는거야|는거지|나요|죠)|니|는거야|는거지|나요|죠)[?？]*$/
const unmetGoal = /^(?:코덱스|codex|클로드|claude)?(?:훅|기능|메시지|알림)?(?:자동)?(?:수신|전달|연결|동작|작동|적용|저장)(?:이|가)?안(?:되|돼)면(?:실제로)?(?:되게|동작하게|작동하게)(?:해야지|만들어야지)[,，]?/i
const requestResult = /[?？.!。！,，]+(?:실제로|제대로)?(?:되게|동작하게|작동하게)(?:만들어|해)(?:줘|주세요)?$/
const partialWork = /^(?:아직)?(?:일부|조금|부분적으로)(?:만)?(?:구현|수정)했는데[,，]?(?:무슨|왜)(?:일|작업)(?:을)?안하고있어[.!?。！？…]+(?:시각|화면|기능)?(?:테스트|검증|확인)만(?:하고|하네|하잖아)$/

function compactFeedback(text) {
  // 긴 본문 일부만 잘라 교정으로 해석하지 않는다.
  if (text.length > 1024) return ''
  return text.replace(/[^\S\n]+/gu, '').replace(/(?<=[.!?。！？…])\n+/gu, '')
    .replace(/^(?:아니|그게아니라)[,，]?/, '').replace(/[.!。！…]+$/u, '')
}

// 한 문장이나 방향이 분명한 두 절만 받는다. 단독으로는 "테스트만 하고"가 부탁일 수도 있다.
function directCue(s) {
  if (principleFirst.test(s) || domainFirst.test(s.replace(/^꼭/, '').replace(/그런(?:거|것)$/, ''))) return 'broaden'
  if (partialWork.test(s)) return 'refocus'
  const complaint = s.replace(unmetGoal, '').replace(requestResult, '')
  const why = repeatedAction.exec(complaint)
  if (why) {
    if (!why.groups.edit) return 'refocus'
    return complaint === s ? 'reconsider' : null
  }
  if (/^(?:구현|수정|코딩)만(?:계속)?하지말고[,，]?(?:(?:가정|전제|원인)(?:을|부터)?(?:다시봐|재검토해|다시검토해)|(?:검증|테스트)(?:부터)?해)(?:줘|주세요)?$/.test(s)) return 'reconsider'
  // "우선이 아니야"라는 부정을 우선순위를 되묻는 말로 뒤집지 않는다.
  const latest = /^(?:내|제)가?(?:나중에?|마지막에?|방금|최근에?|최신)(?:내린|한|준)?(?:지시|요청)[가이은는]?(?:더)?우선(.*)$/.exec(s)
  if (latest) {
    const ending = latest[1]
    if (/^(?:이야|이다|입니다)$/.test(ending)) return 'precedence'
    if (/(?:[?？]|않나요?|아닌가요?)$/.test(ending) && /^(?:이지않(?:나|아|니|나요|아요)|아니(?:야|냐|에요)|아닌가요?)[?？]*$/.test(ending)) return 'precedence'
  }
  return null
}

// 과거에 얽매이느냐는 반문은 지난 대화의 설명과 구분한다. 발화 전체가
// 선택적인 위키 질문, 본인의 우선순위 반문, 현재 행동에 대한 반문으로 끝나야 한다.
const wikiQuestion = /^(?:(?:근데|그런데)[,，]?)?위키(?:가|는|에서는?)?(?:그런?(?:거|것|걸)|(?:기존|이전)(?:지시|조건|제한))(?:를|을|은|는|도)?(?:철수|철회|해제)(?:안(?:하나|하니|해|하나요)|하지않(?:나|아|니|나요))[?？]+$/
const pastQuestion = /^(?:왜|계속|아직도|언제까지)?과거(?:의?(?:지시|조건|제한))?에(?:만)?(?:계속|또|아직도)?얽매(?:일(?:거임|거야|거냐|건가요?|거예요)|이는(?:거야|건가요?)|여(?:있어|있니|있나요)?)[?？]+$/

function questionsPrecedence(s) {
  if (!s.includes('얽매')) return false
  const parts = s.split(/(?<=[?？])(?![?？])/u)
  if (parts.length === 3 && wikiQuestion.test(parts[0])) parts.shift()
  return parts.length === 2 && pastQuestion.test(parts[1]) && directCue(parts[0]) === 'precedence'
}

const checksOnly = /^(?:계속|자꾸|또)?(?:검사|검증|검토|테스트|확인|분석)만(?:계속|반복)?하(?:네|잖아)$/
const completionQuestion = /^(?:아직)?(?:일부|조금|부분적으로)만?(?:구현|수정)(?:했는데|해놓고|해두고)[,，]?(?:벌써|정말)?(?:100[%％]|전부|모두|다)(?:끝났|완료됐|구현됐|완성됐)(?:다고(?:생각해|생각하니|봐|보는거야)|어|나|나요)[?？]+$/

// 완료 여부만 묻거나 시험만 요청한 경우는 제외한다. 다른 조건이 한 절이라도 더 있으면 합치지 않는다.
function challengesCompletion(s) {
  const parts = s.split(/(?<=[.!?。！？])(?![.!?。！？])|\n+/u)
  if (parts.length !== 2) return false
  const [first, second] = parts
  return (completionQuestion.test(first) && checksOnly.test(second)) ||
    (checksOnly.test(first.replace(/[.!。！]+$/u, '')) && completionQuestion.test(second))
}

// 출처가 생략된 짧은 말은 역할 표지나 전달 설명을 떼어 낸 개별 절에서 찾지 않는다.
function wholeCue(s) {
  if (/^왜계속확인만하느냐[?？]*$/.test(s)) return 'refocus'
  if (s === '최신지시가우선' || s === '이전지시보다방금말한게우선이야' || questionsPrecedence(s)) return 'precedence'
  return directCue(s)
}

// 실행 전까지 넘길 때는 인용·역할 표지나 뒤따른 중단 조건을 지우기 전의 발화 전체를 대조한다.
// 발신자와 세션 경계는 훅에서 확인한다. 계정에 관한 말은 이번 질문의 안내로만 쓴다.
export function feedbackCue(prompt) {
  if (typeof prompt !== 'string' || isNoise(prompt)) return null
  const s = compactFeedback(prompt.normalize('NFC').trim())
  // 짧은 지적은 기존 질문 안내를 유지하고, 다음 행동에서는 두 방향을 구분한다.
  if (/^(?:계속|자꾸|또)?(?:구현|수정|코딩)만(?:계속|반복)?하(?:네|잖아)$/.test(s)) return 'reconsider'
  if (checksOnly.test(s) || challengesCompletion(s)) return 'refocus'
  return wholeCue(s)
}

// 도구 종류는 예정된 행동만 가리킨다. 실행 여부나 결과, 추가 권한을 뜻하지 않는다.
const actionNotes = {
  refocus: {
    read: '어떤 동작이 아직 안 되는지, 어떤 사실을 더 알면 해결 방법이 달라질지 확인하세요.',
    edit: '미완료 동작을 특정하고 권한 안에서 가장 작은 수정으로 실제 장애물을 해소한 뒤 사용자 관점에서 다시 확인하세요.',
    test: '필수 검증은 지키고, 추가 시험은 결과에 따라 실제 장애물을 해결할 수정 방향이 달라질 때만 하세요.',
    commit: '사용자가 요청한 동작을 어디까지 확인했고 무엇을 재검증해야 하는지 구분하세요.',
    delegate: '위임이 실제 장애물 해결을 앞당길지 사용자 대기 시간과 조율 비용을 견주어 보세요.',
    command: '이 명령이 미완료 동작을 특정하거나 실제 장애물을 해결할 방법을 바꿀 근거를 줄지 확인하세요.',
  },
  reconsider: {
    read: '현재 가정과 다른 설명을 가려 낼 근거부터 찾으세요.',
    edit: '어긋난 가정을 먼저 검증하고 그 결과에 따라 수정 범위를 정하세요.',
    test: '어떤 결과가 현재 가정을 뒤집을지 정하고 원인을 가릴 작은 검증을 고르세요.',
    commit: '처음 가정을 다시 검증한 결과에 비춰 이 변경이 사용자 목표에 맞는지 확인하세요.',
    delegate: '같은 가정으로 일을 늘리기 전에 독립적인 검증이 재작업 비용을 줄일지 판단하세요.',
    command: '명령의 영향과 되돌릴 비용을 살피고 먼저 검증할 가정을 고르세요.',
  },
  precedence: {
    read: '같은 대상에 지금 유효한 지시의 출처와 시점을 확인하세요.',
    edit: '같은 권한과 범위에서 사용자가 직접 바꾼 조건만 반영하고 남은 제한을 지키세요.',
    test: '최신 지시가 바꾼 검증 범위와 여전히 필요한 검증을 구분하세요.',
    commit: '변경 범위와 대상이 최신 직접 지시와 기존 권한에 모두 맞는지 확인하세요.',
    delegate: '위임 범위와 중단 조건을 최신 직접 지시와 대조하고 모호한 변경은 먼저 확인하세요.',
    command: '이 명령에 적용되는 최신 직접 지시를 대조하고 질문만으로 기존 제한을 풀지 마세요.',
  },
  broaden: {
    read: '다른 상황에서도 다음 행동을 고르는 데 쓸 수 있는 근거를 찾으세요.',
    edit: '사용자 목표와 비용이 달라질 때도 적절한 행동을 고를 수 있도록 공통 원칙을 반영하세요.',
    test: '목표와 오판 비용이 다른 상황에서 조사·구현·검증의 선택이 적절히 달라지는지 확인하세요.',
    commit: '이 변경이 사용자가 넓힌 범위에 맞는지 다른 사례에서도 확인한 근거를 살피세요.',
    delegate: '병렬 규모를 정하기 전에 사용자 대기 시간과 조율 비용, 확인된 기기 여력을 함께 따져 보세요.',
    command: '이 행동의 기대 효과를 사용자의 기다림과 재작업 비용, 미뤄질 일에 비춰 판단하세요.',
  },
}

export function beforeActionGuidance(cue, kind) {
  if (typeof cue !== 'string' || typeof kind !== 'string' || !Object.hasOwn(actionNotes, cue)) return ''
  const group = kind === 'build' ? 'test' : kind === 'push' ? 'commit' : kind
  return Object.hasOwn(actionNotes[cue], group) ? actionNotes[cue][group] : ''
}

function feedbackForLine(line) {
  const s = compactFeedback(line)
  const cue = directCue(s)
  if (cue) return feedbackNotes[cue]
  if (/^(?:내가|제가)?다른(?:pc|컴퓨터|기기|노트북)(?:에는?|엔|에서는?)다른계정(?:을|으로)?(?:세팅|설정|등록|로그인)해(?:놨|뒀|놓았|두었)(?:는데|어|잖아|거든)요?$/i.test(s)) return accounts
  return ''
}

function isReportedSpeech(text) {
  return /(?:번역|영작|맞춤법|문장|문구|예시|예문|예제|인용|(?:과거|예전|지난번?|이전)\s*(?:사례|대화|논의)|문서(?:에|의|상|로|\s*설명)|(?:라|다|냐|자)고\s*(?:물|했|말|들었|적혀|보고|전달|기록|설명)|메타\s*질문|피드백인지|질문을?\s*분류)/.test(text)
}

// 금지한 수를 새 상하한이나 병렬화의 근거로 쓰지 않는다. 지시 기억에는 관여하지 않는다.
const quantity = new RegExp(count)
function inactiveLimit(line) {
  const s = line.replace(/\s+/gu, '')
  if (!/(?:에이전트|작업자|워커|병렬|동시작업|상한|하한|제한|지시|전환)/.test(s) && !quantity.test(s)) return false
  if (/(?:지[는도]?|진)(?:마|말|않)|(?:면|서는)안(?:돼|되|됩)|금지|(?:할|쓸|늘릴|줄일|바꿀)필요[가는]?없/.test(s)) return true
  if (/(?:아니(?:야|다|에요|었어|잖아)|아냐|아님|아닙니다|아닌데|적이?없어)[.!。！]*$/.test(s)) return true
  if (/(?:라|다)고(?:한|해|했|함|되어|들|적|쓰|써)/.test(s)) return true
  return /(?:과거|예전|지난번|이전에|아까|어제)/.test(s) && /(?:했|됐|바꿨|줄였|늘렸)(?:어|다|지|어요|습니다)[.!。！]*$/.test(s)
}

// 직접 지적 뒤에 붙은 별도 조건과 금지 뒤의 새 부탁을 분리한다.
function clausesOf(text) {
  return text.split(/\n+|(?<!아니라|아니고|아닌|만 말고|만말고)[,，](?!\d)|(?<=지 말고|지말고|마시고|않고|않아|마세요|지 마|지마)\s+|(?<=하고|보고|살피고|따지고)\s+(?=작업자|워커|에이전트|병렬)/u)
}

// 실행 조건의 변경은 지시 해석기가 맡는다. 여기서는 독립된 중단 요청과 충돌하는 안내만 거른다.
const stopRequest = /^(?:(?:아니|지금은?|이제는?|일단|잠깐|잠시|우선)[,，]?){0,3}(?:작업(?:을|은)?)?(?:멈춰|멈추세요|그만해?|됐어|(?:중단|중지|종료|취소)(?:해|하세요)?)(?:줘|주세요|요)?[.!。！]*$/

// 따로 전달할 피드백만 덜어 낸다. 나머지 문장의 기한, 한도, 비용 판단은 그대로 둔다.
function questionParts(prompt) {
  const empty = { text: '', direct: '', canRefocus: false }
  if (typeof prompt !== 'string' || isNoise(prompt)) return empty
  const compact = compactFeedback(prompt.normalize('NFC').trim())
  if (challengesCompletion(compact)) return { ...empty, direct: incompleteWork }
  const cue = wholeCue(compact)
  if (cue) return { ...empty, direct: feedbackNotes[cue] }
  if (/^[ \t]*(?:\[|# AGENTS\.md\b|Message Type:|(?:인용|예시|quote|사례|문서|(?:과거|이전|지난)\s*(?:논의|대화))\s*[:：][ \t]*$)/im.test(prompt)) return empty
  const text = currentQuestion(prompt)
  if (!text) return empty
  const reported = isReportedSpeech(text) || /(?:과거|예전|지난번)/.test(text)
  const clauses = clausesOf(text)
  if (clauses.some(line => stopRequest.test(line.replace(/\s+/gu, '')))) return empty
  const canRefocus = !reported && !/(?:읽기\s*전용|읽어만\s*봐|(?:고치|바꾸|건드리)지\s*(?:마|말|않)|(?:수정|구현|편집|변경|실행)(?:은|을)?\s*(?:하지\s*(?:마|말|않)|금지|없이|하면\s*안)|(?:검사|검토|검증|테스트|확인|분석|읽기|보기|설명|답변|조사|점검|조회|리뷰)만\s*(?:(?:계속|반복(?:해서)?)\s*)?(?:해|하세요|하자|하라고|하면))/.test(text)
  const notes = new Set()
  const rest = clauses.filter(line => {
    if (isReportedSpeech(line)) return false
    const note = feedbackForLine(line)
    if (!note) return !inactiveLimit(line)
    if (!reported && (note !== refocus || canRefocus)) notes.add(note)
    return false
  })
  return { text: rest.join('\n').trim(), direct: [...notes].join(' '), canRefocus: canRefocus && !notes.has(refocus) }
}

// 출처와 작업자 여부는 훅에서 확인한다. 이 턴에만 쓸 고정 문구를 돌려준다.
export function directFeedbackGuidance(prompt) {
  return questionParts(prompt).direct
}

// 작업자 수가 별도로 전달되는 경우에도 남겨야 하는 판단이다.
function decisionGuidance(text, parallelWork, canRefocus) {
  const timing = timingGuidance(text)
  if (timing) return timing
  if (canRefocus && /(?:일을?\s*안\s*하|제자리|헛돌|진전이?\s*없|(?:검사|검증|검토|테스트|확인|분석)만\s*(?:계속|하네|하잖아|반복)|(?:같은|계속|자꾸).{0,16}반복|\bgoing in circles\b)/i.test(text)) return refocus
  if (/(?:구현|수정|코딩)만\s*(?:계속|하|반복)|(?:가정|전제|설계|방향).{0,12}(?:다시\s*(?:봐|검토)|재검토|틀렸)|(?:예상과|기대와)\s*(?:달라|다른|다르)/.test(text)) return reconsider
  if (asksForEvidence(text)) return evidence
  if (/(?:행동\s*(?:제어|철학)|마인드셋|리소스\s*사용\s*철학|\bmindset\b)/i.test(text)) return workingPrinciple
  if (/(?:메모리|(?<![가-힣])램|\b(?:RAM|CPU|GPU)\b|서버|기기|컴퓨터|컴터)(?:이|가|은|는)?\s*(?:부족|여유|사용량|때문|터질|부하|여력|용량)/i.test(text)) return capacity
  if (/(?:할당량|쿼[터타]|구독\s*(?:주기|사이클|잔여|잔량)|자원\s*(?:활용|배분)|(?:물질|물리)(?:적(?:인)?)?\s*(?:자원|리소스)|API\s*(?:비용|사용료)|(?:리셋|초기화).{0,28}(?:쓰|사용|써)|\bquota\b)/i.test(text)) return capacity
  if (/(?:기회비용|어디(?:에서|서)?부터|뭐부터|다음\s*행동|먼저\s*(?:할|해야)|꼭\s*필요|우선순위|\bworth (?:it|doing)\b)/i.test(text)) return tradeoff
  if (parallelWork && /(?:시간을?\s*(?:아끼|절약|단축|줄이)|대기\s*시간|조율\s*비용)/.test(text)) return parallel
  return ''
}

// 별도 모델을 호출하지 않는다. 이미 평가한 정정도 활용한다.
// 말에 단서가 없어도 세션과 작업자 시작 때 판단 원칙은 항상 전달한다.
export function questionGuidance(prompt, feedback, { skipWorkerLimit = false } = {}) {
  const { text, direct, canRefocus } = questionParts(prompt)
  if (!text) return ''
  const parallelWork = workerCount.test(text) || /(?:병렬(?:화|로|\s*(?:실행|작업|처리|검토|에이전트))|동시\s*(?:실행|작업|에이전트)|\bparallelize\b|\bin parallel\b)/i.test(text)
  const decision = canRefocus && requestsAllocation(prompt) ? allocation : decisionGuidance(text, parallelWork, canRefocus)
  // 같은 수량 표현만으로 병렬화나 정정 안내를 한 번 더 만들지 않는다.
  if (skipWorkerLimit) return decision
  const correction = feedback?.correction === true
  const limit = limitGuidance(text, parallelWork, correction)
  if (limit) {
    const notes = [limit]
    if (limit === revise) {
      if (!decision.endsWith(reconcile)) notes.push(reconcile)
    } else if (parallelWork && decision !== parallel) notes.push('독립된 일과 확인된 여력, 조율 비용에 맞춰 병렬 규모를 정하세요.')
    if (decision) notes.push(decision)
    return notes.join(' ')
  }
  if (decision) return decision
  if (parallelWork) return parallel
  if (correction && !direct && canRefocus) return '이번 말이 정정이라면 최신 지시에서 바뀐 부분만 고치고 실제 장애물이 해소됐는지 확인하세요.'
  return ''
}

export function actionGuidance(kind) {
  switch (kind) {
    case 'test':
    case 'build':
      return '어떤 결과가 나오면 다음 행동이 달라질까요? 필수 검증은 지키고, 예상과 다르면 가설을 재검토하세요. 원인이 드러나면 허용된 범위에서 작은 수정으로 넘어갈지 판단하세요.'
    case 'commit':
      return '변경이 최신 지시의 범위와 목표에 맞는지 확인하세요. 예고한 검사, 실행한 검사, 통과한 검사와 아직 확인하지 못한 동작을 구분하세요.'
    case 'install':
    case 'push':
    case 'pr':
      return '최신 지시의 적용 대상과 권한, 필수 검증, 다른 사람에게 미칠 영향과 되돌릴 비용을 확인하세요. 실행 예고와 실제 적용을 구분하고 대상에서 결과를 검증하세요.'
    default: return ''
  }
}
