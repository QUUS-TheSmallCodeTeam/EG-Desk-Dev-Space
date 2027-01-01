import { isNoise } from './selector.mjs'
import { feedbackCue, resourceInstruction, splitResourceClauses } from './resource-guidance.mjs'
import { hasAssistantCitation, hasIndirectNotice } from './conversation.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'

const indirectHeading = /^(?:AGENTS\.md\b|T3 Code\b|Act as the .*sub-agent\b|(?:문서|예시|인용|위임(?:\s*(?:내용|작업))?|알림|예약|자동\s*턴|작업자|에이전트|시스템|사용자|assistant|user|system)(?:\s*[:：]|\s*\n))/i

// 발신 권한은 호출자가 확인한다. 인용이 섞이면 맨 위의 Markdown 인용과
// 그 바로 아래에 직접 쓴 한 덩어리만 허용한다. 위임 본문에는 적용하지 않는다.
function directiveSpeech(prompt) {
  if (typeof prompt !== 'string') return null
  if (!/^[ \t]*>/m.test(prompt)) return { ownText: prompt, reply: false }
  if (isNoise(prompt) || hasAssistantCitation(prompt) || hasIndirectNotice(prompt)) return null
  const raw = prompt.replace(/\r\n/g, '\n')
  // 조각의 앞뒤 공백을 지우기 전에 들여쓴 코드와 불분명한 경계를 거른다.
  if (/^(?: {4}| *\t)|\x60{3}|~{3}|[\r\u2028\u2029]|\p{Default_Ignorable_Code_Point}/mu.test(raw)) return null
  const text = raw.trim()
  const { classification, pieces, ownText, quoteText } = splitSpeechPieces(text)
  const [quote, own] = pieces
  if (classification !== 'human_own' || pieces.length !== 2 || !quoteText ||
      quote.kind !== 'quote' || own.kind !== 'own' || quote.utf16Start !== 0 ||
      quote.utf16End !== own.utf16Start || own.utf16End !== text.length) return null
  // 인용 첫 줄의 화자 표기 한 번만 걷어낸 뒤 전달·알림과 재인용을 다시 확인한다.
  // 표기만 있거나 바로 뒤에 별도 표지가 오면 기존 판정을 유지한다.
  const visible = quoteText.normalize('NFKC')
  const quoted = visible.replace(/^(?:다른[ \t]*)?작업자[ \t]*:[ \t]*(?=[\p{L}\p{N}])/u, '')
  if (quoted !== visible && indirectHeading.test(quoted)) return null
  if (/^[ \t]*>/m.test(quoted) || hasIndirectNotice(quoted)) return null
  return { ownText, reply: true }
}

// 대화에서 바로 앞선 작업자 수 기준만 다룬다. 원문이나 다른 목적의 조건은 옮기지 않는다.
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 9999
function valid(state) {
  if (!state || !['agents', 'codex'].includes(state.scope)) return false
  const { mode, min, max } = state
  switch (mode) {
    case 'min': return count(min) && max === null
    case 'max': return min === null && count(max)
    case 'range': return count(min) && count(max) && min <= max
    case 'withdrawn':
    case 'clarify': return min === null && max === null
    default: return false
  }
}

export function workerNotice(state) {
  if (!valid(state)) return ''
  const subject = state.scope === 'codex' ? '동시 Codex 에이전트' : '동시 에이전트'
  switch (state.mode) {
    case 'max': return `${subject}는 최대 ${state.max}개입니다. 상한까지 채울 의무는 없습니다.`
    case 'min': return `${subject}는 최소 ${state.min}개입니다. 이 하한을 상한으로 삼지 마세요.`
    case 'range': return `${subject}는 최소 ${state.min}개, 최대 ${state.max}개입니다.`
    case 'withdrawn': return `${subject} 수 제한은 철회됐습니다. 다른 조건은 유지하세요.`
    case 'clarify': return `${subject} 수의 범위나 상하한이 불분명합니다. 이전 제한을 그대로 적용하지 말고 실행 전에 사용자에게 확인하세요.`
  }
}

function result(scope, mode, min = null, max = null) {
  const next = { mode, min, max, scope }
  return { next, notice: workerNotice(next) }
}

// 숫자나 동사를 문장 안에서 따로 줍지 않는다. 대상, 수량, 서술어가 모두 맞아야 한다.
const native = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열']
const number = `(0|[1-9][0-9]{0,3}|${native.join('|')})`
const valueOf = word => native.indexOf(word) + 1 || Number(word)
const bound = new RegExp(`^(?:(적어도|최소한?|하한선?|많아야|최대|상한선?)(?:은|는|이|가|을|를)?)?${number}(개|명)(이상|이하|까지만|까지|만)?`)
const interval = new RegExp(`^${number}(개|명)?(?:~|부터)${number}(개|명)(?:까지)?(?:만)?`)
const reinterpret = new RegExp(`^${number}(?:개|명)(?:은|는|이|가)?(상한|최대|하한|최소)(?:이|가)?(?:아니라|말고)(상한|최대|하한|최소)(?:이야|야|이다|입니다)?$`)

function readBound(text) {
  const match = bound.exec(text)
  if (!match) return null
  const [, prefix, word, unit, suffix] = match
  const n = valueOf(word)
  if (!count(n) || (!prefix && !suffix)) return null
  const lower = /^(적어도|최소|하한)/.test(prefix)
  if (prefix && suffix && lower !== (suffix === '이상')) return null
  const side = lower || suffix === '이상' ? 'min' : 'max'
  if (n === 0 && side === 'min') return null
  return { side, n, unit, rest: text.slice(match[0].length) }
}

const subject = /^(전체|코덱스|codex)?(?:동시(?:실행)?|병렬)?(?:서브|하위)?(?:에이전트|작업자|워커|agents?|workers?)(?:수|숫자|인원)?(?:은|는|을|를|가|이|도|로)?/
const thisTurn = /이번(?:엔|에는|턴(?:에만|에는|만|은|에(?!이전트))?|요청에만)/
const turnPrefix = new RegExp(`^${thisTurn.source}[,:]?`)
const lead = new RegExp(`^(?:(?:아니|이제부터|이제|지금부터|지금|앞으로는|앞으로|그럼|그러면|${thisTurn.source}|다시|정정)[,:]?)+`)
const parallel = /^(?:동시에|동시실행|동시|한번에|병렬로|병렬)/
const particle = /^(?:으로|로|은|는|을|를|이|가)/
const command = /^(?:동시에|병렬로|한번에)?(?:해|하자|해라|써|쓰자|써라|돌려|돌려라|돌리자|띄워|붙여|배정해|늘려|줄여|제한해|정해|맞춰|바꿔|변경해|유지해|사용해|실행해|가동해|운영해|돌아가게해|돌아야해|돌아야돼|나눠|진행해|야|다|입니다)?(?:줘|봐|주세요|줘요|봐요|요|보자)?$/
const rhetorical = /^(?:돌아가|돌아|돌려|써|있어|해|되어|돼)야(?:하는거|되는거|하는게|되는게)?(?:아니냐|아니야|아냐|아닌가|아닌가요|하지않아|하지않나|하지않냐|하지|지않아|지않나|지않냐)$/
const recheck = /^(?:이?라(?:고)?(?:했지|하지않았어|하지않았나|했잖아)|(?:돌리는게|쓰는게|하는게)?(?:맞지|맞아)|아니야|아니냐|아냐)?$/
const release = new RegExp(`^(?:이전|기존|아까|그)?(?:${number}(?:개|명))?(상한선?|하한선?|최대|최소|제한|한도|제약|지시)(?:을|를|은|는|만)?(?:없애|풀어|거둬|철회|해제|취소|없어|없음)(?:해|할게|해줘|줘|주세요|요)?$`)

// 단순한 과거 서술과 현재의 상한 해석을 직접 반박하는 말을 구분한다.
const capReport = /(?:이|쓰|돌리|하)?라(?:고)?했(?:더니|는데)(?:왜)?(?:딱|꼭)?/
function rejectsCap(first) {
  if (first.side !== 'min') return false
  const report = capReport.exec(first.rest)
  if (report?.index !== 0) return false
  const cap = readBound(first.rest.slice(report[0].length))
  return cap?.side === 'max' && cap.n === first.n && cap.unit === first.unit &&
    /^(?:맞추|쓰|돌리|하|띄우)(?:는게(?:어딧|어딨|어디있|말이되)(?:냐|어|니|나요)|(?:느|고있)?냐)$/.test(cap.rest)
}

function workerScope(target, previous) {
  if (target?.[1] === '전체') return 'agents'
  if (target?.[1]) return 'codex'
  return previous?.scope ?? 'agents'
}

const releaseSide = kind => /^(상한|최대)/.test(kind) ? 'max' : /^(하한|최소)/.test(kind) ? 'min' : null

function withdraw(scope, previous, [, word, kind]) {
  if (previous && previous.scope !== scope) return result(scope, 'clarify')
  if (!previous) return result(scope, 'withdrawn')
  const side = releaseSide(kind)
  let upper = side === 'max'
  let lower = side === 'min'
  if (word) {
    const n = valueOf(word)
    if (!upper && !lower) {
      upper = previous.max === n
      lower = previous.min === n
    }
    if (upper === lower || (upper ? previous.max : previous.min) !== n) return result(scope, 'clarify')
  }
  if (!upper && !lower) return result(scope, 'withdrawn')
  if (previous.mode === 'clarify') return result(scope, 'clarify')
  if ((upper && previous.max === null) || (lower && previous.min === null)) return null
  if (upper && previous.min !== null) return result(scope, 'min', previous.min)
  if (lower && previous.max !== null) return result(scope, 'max', null, previous.max)
  return result(scope, 'withdrawn')
}

function single(scope, previous, side, n, removed = null) {
  if (previous && previous.scope !== scope) return result(scope, 'clarify')
  let min = side === 'min' ? n : null
  let max = side === 'max' ? n : null
  // 명시된 구간의 반대쪽 끝만 유지한다. 단독 상한을 하한으로 정정한 경우에는 합치지 않는다.
  const opposite = side === 'min' ? 'max' : 'min'
  if (previous?.mode === 'range' && previous[opposite] !== removed) {
    min ??= previous.min
    max ??= previous.max
    if (min > max) return result(scope, 'clarify')
    return result(scope, 'range', min, max)
  }
  return result(scope, side, min, max)
}

// 마침표 뒤의 단순한 진행 요청만 분리한다. 남은 지시와 이어지는 말 모두
// 문장 전체가 맞아야 하며, 숫자나 다른 주체를 포함하는 첨언은 생략하지 않는다.
const continuation = /^(?:그리고,?)?(?:(?:하던|기존|남은)?(?:검토|리뷰|점검|작업|일)(?:을|를)?)?(?:(?:계속(?:해서)?|이어서)(?:진행|검토|리뷰|점검|작업)?해|이어가|진행해)(?:줘요?|주세요|요)?[.!。！]*$/

// 우선순위 반문과 함께 온 발언에서는 병렬을 막은 이유만 따로 물을 수 있다.
// 일반 상태 질문에서 기간이나 권한 단서를 버린 뒤 수량만 적용하지 않는다.
const whyBlockParallel = /^(?:왜병렬을?|병렬을?왜)막(?:느냐|냐|아|나요)[?？]$/
const runningCount = /^(?:지금|현재)?몇(?:개가?|명이?)돌(?:아가)?고있(?:어|어요|니|냐|나|나요)[?？]$/

// 병렬 실행을 요구하는 반문과 그 자리에서 같은 수의 상한 해석을 반박한 경우만 잇는다.
function readParallelCorrection(clauses) {
  const [question, correction] = clauses
  if (!question.question || !question.target ||
      clauses.some(c => c.temporary || c.ongoing || /하위|서브/.test(c.target?.[0] ?? ''))) return null
  if (question.target[1] && correction.target?.[1] && workerScope(question.target) !== workerScope(correction.target)) return null
  const work = question.text.replace(/^(?:기다리(?:지말고|는대신)|기다(?:리는|릴)(?:게|것이)아니라)[,，]?/, '')
  if (!question.concurrent && !parallel.test(work)) return null
  const verb = work.replace(parallel, '').replace(/^(?:진행|실행|작업)(?=해야)/, '')
  const limit = readBound(correction.text)
  if (!rhetorical.test(verb) || !limit || !rejectsCap(limit)) return null
  const target = correction.target?.[1] ? correction.target : question.target
  return { clauses: [{ ...correction, target, parallelCorrection: true }] }
}

function statements(prompt, delegated = false) {
  if (typeof prompt !== 'string' || isNoise(prompt)) return null
  if (/\bAGENTS\b/.test(prompt)) return null
  const text = prompt.normalize('NFC').trim().toLowerCase()
  if (/[\p{Quotation_Mark}\x60<>\[\]#{}]|\p{Default_Ignorable_Code_Point}|\d[\s.,:]+\d/u.test(text)) return null
  if (/예약|자동\s*턴|예시|예를\s*들|인용|번역|과거|예전|샘플|가정|제안|다른\s*(?:목적|작업|세션)|claude|클로드|gemini|제미나이|antigravity|안티그래비티|agents\.md|scheduled|automation|t3 code/.test(text)) return null
  const parts = text.split(/(?<=[.!?。！？])\s*|\n+/u).map(s => s.replace(/\s+/g, '')).filter(Boolean)
  const continued = parts.length > 1 && continuation.test(parts.at(-1))
  if (continued) parts.pop()
  const strict = continued || delegated
  if (strict && parts.some(s => /[?？]|하위|서브|자식|라(?:고)?했/.test(s))) return null
  if (!strict && parts.length >= 2 && parts.length <= 3) {
    const priority = parts.findIndex(s => /[?？]$/.test(s) && feedbackCue(s) === 'precedence')
    if (priority !== -1) {
      const rest = parts.filter((s, i) => i !== priority && !whyBlockParallel.test(s))
      if (rest.length !== 1 || rest[0].length > 256 || /하위|서브|자식/.test(rest[0])) return null
      const clause = readClause(rest[0], 0)
      const limit = readBound(clause.text)
      if (!clause.target || clause.question || clause.temporary || clause.ongoing || !limit || !isCommand(limit.rest)) return null
      return { clauses: [clause], withPriorityQuestion: true }
    }
  }
  // 앞뒤에 붙인 상태·이유 질문은 해당 문장의 말투를 바꾸지 않는다.
  const pairedReport = parts.length > 1 && parts.some(s => capReport.test(s))
  const relevant = strict || pairedReport ? parts : parts.filter(s => !/[?？]$/.test(s) || !/뭐하|뭐해|기다리|병렬|램|메모리|부하|때문|걱정|그런거/.test(s)
    || /[0-9]|[몇한두세네섯곱덟홉열](?:명|개)|상한|하한|제한|라고했|하지마|계속|이어서|이어가|진행|위임|권한|하위|자식/.test(s))
  if (!relevant.length || relevant.length > 2 || relevant.some(s => s.length > 256)) return null
  const clauses = relevant.map(readClause)
  if (pairedReport) return readParallelCorrection(clauses)
  // 첫 질문에 주체나 조건이 없고 다음 반문이 대상을 직접 밝힐 때만
  // 현재 인원 질문을 분리한다. 확인할 범위는 두 번째 문장에서 읽는다.
  if (parts.length === 2 && runningCount.test(parts[0])) {
    const next = clauses[1]
    if (!next?.target || !next.question || next.temporary || next.ongoing || /하위|서브/.test(next.target[0])) return null
    const limit = readBound(next.text)
    if (!limit || !rhetorical.test(predicate(limit.rest))) return null
    return { clauses: [next] }
  }
  if (continued && !clauses.some(c => c.target || /^(?:기존|이전|그)?(?:상한|하한)/.test(c.text) || readBound(c.text)?.unit === '명')) return null
  return { clauses, continued }
}

function readClause(sentence, index) {
  if (index === 1) sentence = sentence.replace(/^(?:그리고|대신),?/, '')
  let text = sentence.replace(/[.!?。！？]+$/, '').replace(lead, '')
  let concurrent = parallel.test(text)
  let target = subject.exec(text)
  if (!target && concurrent) {
    text = text.replace(parallel, '')
    target = subject.exec(text)
  }
  if (target) {
    text = text.slice(target[0].length).replace(lead, '')
    concurrent ||= /동시|병렬/.test(target[0]) || parallel.test(text)
    text = text.replace(parallel, '')
  }
  return {
    target, text, concurrent, question: /[?？]$/.test(sentence),
    temporary: thisTurn.test(sentence), ongoing: /지금부터|이제부터|앞으로/.test(sentence),
  }
}

const predicate = tail => tail.replace(particle, '').replace(turnPrefix, '')
const isCommand = tail => command.test(predicate(tail))
function asksAgain(tail, question, previous) {
  const ending = predicate(tail)
  return rhetorical.test(ending) || (question && previous && recheck.test(ending))
}

function resolveRange(scope, previous, question, min, max, tail) {
  if (!count(min) || !count(max)) return null
  if (asksAgain(tail, question, previous)) return result(scope, 'clarify')
  if (question || !isCommand(tail)) return null
  if (min > max || (previous && scope !== previous.scope)) return result(scope, 'clarify')
  return result(scope, 'range', min, max)
}

// 두 문장 중 하나라도 다른 일이나 질문이면 나머지 문장만 따로 적용하지 않는다.
function replaceBound(clauses, previous) {
  if (clauses.some(c => c.question) || (!previous && !clauses.some(c => c.target))) return null
  const [first, second] = clauses.map(c => release.exec(c.text))
  const removal = first ?? second
  if (!removal) return null
  const named = clauses.filter(c => c.target?.[1])
  const scope = workerScope(named[0]?.target, previous)
  if (named.some(c => workerScope(c.target, previous) !== scope)) return null
  if (first && second) {
    // 한시 조건이 끝난 뒤에도 같은 세션 구간의 양 끝을 명시해 철회한 경우만 함께 해제한다.
    if (previous?.mode !== 'range' || previous.scope !== scope) return null
    if (clauses.some(c => /하위|서브/.test(c.target?.[0] ?? '') || /없어|없음/.test(c.text))) return null
    const firstSide = releaseSide(first[2])
    const secondSide = releaseSide(second[2])
    if (!firstSide || !secondSide || firstSide === secondSide) return null
    if ((first[1] && previous[firstSide] !== valueOf(first[1])) ||
        (second[1] && previous[secondSide] !== valueOf(second[1])))
      return result(scope, 'clarify')
    return result(scope, 'withdrawn')
  }
  const change = readBound(clauses[first ? 1 : 0].text)
  if (!change || !isCommand(change.rest)) return null
  const [, word, kind] = removal
  const opposite = change.side === 'min' ? 'max' : 'min'
  const released = releaseSide(kind)
  if (released !== opposite && !(/^(제한|한도|제약)$/.test(kind) && previous?.mode === opposite)) return null
  if (word && previous?.[opposite] !== valueOf(word)) return result(scope, 'clarify')
  return single(scope, previous, change.side, change.n, previous?.[opposite])
}

function resolveClause({ target, text, concurrent, question, parallelCorrection }, previous) {
  const removal = release.exec(text)
  if (removal && !question && (target || previous)) return withdraw(workerScope(target, previous), previous, removal)
  const correction = reinterpret.exec(text)
  if (correction && !question && (target || previous)) {
    const [, word, before, after] = correction
    const lower = /하한|최소/
    if (lower.test(before) === lower.test(after)) return null
    return single(workerScope(target, previous), previous, lower.test(after) ? 'min' : 'max', valueOf(word), valueOf(word))
  }

  const span = interval.exec(text)
  const first = readBound(text)
  if (!span && !first) return null
  text = span ? text.slice(span[0].length) : first.rest
  if (!target) {
    target = subject.exec(text.replace(/^의/, ''))
    if (target) text = text.replace(/^의/, '').slice(target[0].length)
  }
  if (!target && !previous && !(concurrent && first?.unit === '명')) return null
  const scope = workerScope(target, previous)
  if (span) {
    const [, lo, unit, hi, otherUnit] = span
    if (unit && unit !== otherUnit) return null
    return resolveRange(scope, previous, question, valueOf(lo), valueOf(hi), text)
  }
  if (parallelCorrection || (previous && rejectsCap(first))) {
    if (parallelCorrection && previous && previous.scope !== scope) return null
    const removed = parallelCorrection && previous?.mode === 'range' && previous.max < first.n ? previous.max : first.n
    return single(scope, previous, 'min', first.n, removed)
  }
  const replacement = /^(?:이?아니라|이?말고|가아니라|하라는게아니라|쓰라는게아니라|대신),?/.exec(text)
  const second = readBound(replacement ? text.slice(replacement[0].length) : text.replace(/^(?:,|이고|에서|에|그리고)/, ''))
  if (second) {
    if (first.unit !== second.unit) return null
    if (replacement || first.side === second.side) {
      if (question || !isCommand(second.rest)) return null
      if (!replacement) return result(scope, 'clarify')
      return single(scope, previous, second.side, second.n, first.side === second.side ? null : first.n)
    }
    const min = first.side === 'min' ? first.n : second.n
    const max = first.side === 'max' ? first.n : second.n
    return resolveRange(scope, previous, question, min, max, second.rest)
  }
  if (asksAgain(text, question, previous)) return result(scope, 'clarify')
  if (question || !isCommand(text)) return null
  return single(scope, previous, first.side, first.n)
}

/** 사용자 발언에 근거가 없으면 null. 한 턴짜리 조건의 수명은 상태 밖에서 전달한다. */
export function resolveWorkerDirective(prompt, previous = null) {
  const speech = directiveSpeech(prompt)
  if (!speech) return null
  let parsed = statements(speech.ownText)
  if (!speech.reply && parsed?.clauses.length === 2) {
    const worker = splitResourceClauses(prompt)?.worker
    if (worker) parsed = statements(worker)
  }
  if (!parsed) return null
  const { clauses, continued } = parsed
  if (!valid(previous) || previous.mode === 'withdrawn') previous = null
  const temporary = clauses.some(c => c.temporary)
  if (temporary && clauses.some(c => c.ongoing)) return null
  const resolved = clauses.length === 1 ? resolveClause(clauses[0], previous) : replaceBound(clauses, previous)
  if ((speech.reply || continued || parsed.withPriorityQuestion) && resolved?.next.mode === 'clarify') return null
  return temporary && resolved ? { ...resolved, temporary: true } : resolved
}

// 전체 또는 동시 인원을 명시한 독립 행만 상한 확인의 근거로 삼는다.
// 앞뒤 행이 대상을 좁히거나 지시의 효력을 바꿀 수 있으면 수치를 고르지 않는다.
const delegatedCapSubject = /^(?:(?:전체(?:동시)?|동시)(?:codex|코덱스)?|(?:전체)?(?:codex|코덱스)동시)에이전트(?:수|인원)?(?:은|는|이|가|을|를)?[:：]?/
const delegatedCapVerb = new RegExp(`^(?:최대|상한(?:은|을)?)?${number}(?:명으로|개로)제한(?:해(?:줘|주세요)?|하세요|하라|한다)?$`)
const uncertainDelegationContext = [
  // 다른 인원 조건, 소과제 또는 별개의 실행 대상
  /에이전트|작업자|워커|agents?\b|workers?\b|상한|하한|최대|최소|적어도|많아야/,
  new RegExp(`${number}명`),
  /소과제|하위|서브|자식|다른(?:작업|세션)|(?:이|이번|해당)(?:과제|작업)(?:에|만)|claude|클로드|gemini|제미나이|antigravity|안티그래비티/,
  // 전달 문구, 과거 설명, 철회, 부정 또는 가정
  /예(?:시|제|문|를들|[:：)])|가령|샘플|인용|번역|원문|발췌|설명용|과거|예전|이전|지난번|지시|지침|라고|라는|했었|example|quote|previous/,
  /철회|취소|해제|무효|무시|폐기|정정|없애|풀어|아니|말고|적용하지|따르지|실행하지|하지마|안해도/,
  /가정|만약|조건부|경우|(?:면|때만?)[,:：.。]?$/,
]

// 하한과 같은 수는 충돌이 아니다. 기한, 조건, 개인별 배정, 호스트의 요약이
// 섞였을 때에는 별도의 상한을 두려는 의도인지도 추측하지 않는다.
const uncertainReminderContext = [
  /마감|기한|시한|종료시(?:각|간)|deadline|\d[:：]\d|(?:오늘|내일|\d(?:시|분|일))까지/,
  /조건|가능하면|개별|개인별|각각|각자|마다|(?:과제|작업|담당자|사람|인)(?:별|당)|한정|에만|에서만/,
  /호스트|위임(?:요약|결과)|^\[?위임(?:[:：\]]|$)|요약[:：]?$|t3code|delegatedtask|summary|자동턴|예약|알림|^actasthe.*sub-agent/,
]

function delegatedCap(task) {
  const text = task.normalize('NFC').toLowerCase()
  if (!/전체|동시/.test(text) || isNoise(task)) return null
  if (/[\p{Quotation_Mark}\p{Default_Ignorable_Code_Point}\x60<>?？]|~{3}/u.test(text)) return null
  const lines = text.split(/\r?\n/).filter(line => line.trim())
  if (lines.length < 2 && task.length > 1024) return null
  let requested = null
  let canRemind = true
  for (const line of lines) {
    const compact = line.replace(/[ \t]+/g, '')
    const target = delegatedCapSubject.exec(compact)
    if (!target) {
      if (uncertainDelegationContext.some(pattern => pattern.test(compact))) return null
      if (uncertainReminderContext.some(pattern => pattern.test(compact))) canRemind = false
      continue
    }
    // 들여쓴 코드, 분리된 숫자, 두 번째 조건은 버리지 않고 본문 전체를 보류한다.
    if (requested || line.length > 256 || /^(?: {4}| *\t)|\d\s+\d/.test(line)) return null
    const tail = compact.slice(target[0].length).replace(/[.!。！]$/, '').replace(/^(상한|최대)[:：]/, '$1')
    const limit = readBound(tail)
    const verb = delegatedCapVerb.exec(tail)
    if (!verb && (limit?.side !== 'max' || !isCommand(limit.rest))) return null
    if (thisTurn.test(tail)) canRemind = false
    const scope = /codex|코덱스/.test(target[0]) ? 'codex' : 'agents'
    // 긴 본문에서 구간 충돌까지 판단하는 대상은 기존의 동시 Codex 지시로 한정한다.
    const embeddedCodex = lines.length > 1 && scope === 'codex' && target[0].includes('동시')
    requested = { scope, min: null, max: verb ? valueOf(verb[1]) : limit.n, embeddedCodex }
  }
  return requested && { ...requested, canRemind }
}

// 위임 본문은 사용자 지시를 갱신하지 않는다. 이전 범위나 수량을 물려받지 않고
// 같은 대상에 명시한 두 구간이 겹치지 않을 때만 수치를 대조한다.
export function workerDelegationCheck(state, task) {
  if (!valid(state) || state.mode === 'withdrawn') return { notice: '', conflict: false }
  const check = { notice: '위임할 인원과 전체 동시 인원 기준을 대조하세요. 하위 과제 수는 별도로 확인하세요.', conflict: false }
  if (state.mode === 'clarify' || typeof task !== 'string' || task.length > 8192) return check
  const cap = state.min !== null ? delegatedCap(task) : null
  if (state.mode === 'min' && cap?.canRemind && cap.scope === state.scope && cap.max === state.min) {
    return {
      conflict: false, capReminder: true,
      notice: workerNotice(state) + ' 실행 전에 추가 상한이 실제 사용자 지시인지 확인하세요.',
    }
  }
  const clauses = task.length <= 1024 ? statements(task, true)?.clauses : null
  const clause = clauses?.length === 1 ? clauses[0] : null
  let requested
  if (clause?.target && !(clause.temporary && clause.ongoing)) requested = resolveClause(clause, null)?.next
  else if (cap?.embeddedCodex) requested = cap
  if (requested?.scope !== state.scope) return check
  if (state.min !== null && requested.max !== null && requested.max < state.min)
    return { conflict: true, notice: '위임 내용의 최대 ' + requested.max + '개가 최소 ' + state.min + '개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.' }
  if (state.max !== null && requested.min !== null && requested.min > state.max)
    return { conflict: true, notice: '위임 내용의 최소 ' + requested.min + '개가 최대 ' + state.max + '개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.' }
  return check
}

// 알림이나 전달된 본문은 읽기 전용 요청의 다음 발화로도 세지 않는다.
function directActionText(prompt) {
  if (typeof prompt !== 'string' || isNoise(prompt)) return null
  const text = prompt.normalize('NFC').trim()
  if (/[\p{Quotation_Mark}<>\[\]#{}]|\p{Default_Ignorable_Code_Point}/u.test(text)) return null
  if (indirectHeading.test(text)) return null
  return text
}

const actionLead = /^(?:(?:아니|그래|좋아|그럼|그러면|그리고|단|일단|우선|지금은?|이제는?|아직은?|제발|좀|이번(?:엔|에는|만|(?:턴|요청)(?:은|에만|에는|만)?))[,，]?){1,5}/
const requestEnding = /(?:줘요?|주세요|(?<=[해춰려가])(?:봐요?|보자|라)|(?<!세)요|(?<=마)라)$/
const workSubject = /^(?:다시)?(?:(?:전체|모든|하던|진행중인|하는|하고있는)?작업(?!하지)|(?:하던|하는|하고있는)(?:일|거|것))(?:은|는|을|를)?/
const pauseAction = /^(?:다|모두|전부|좀)?(?:멈춰|멈추자|멈추세요|(?:멈추고|중단하고)?(?:기다려|기다리세요|대기해)|그만(?:해)?|스톱|스탑|(?:일시)?(?:정지|중지|중단|보류|대기)(?:해|하세요|하자)?)$/
const noWork = /^(?:(?:더이상|더)?(?:작업|진행)|아무것도)하지(?:마|마세요|말아|말라)$/
const resumeAction = /^(?:다시시작해|(?:다시)?(?:재개(?:해|하세요|하자)?|(?:계속(?:해서)?|이어서|마저)?진행(?:해|하자|하세요|해도돼)|(?:계속|이어서|마저)(?:작업)?(?:해|하자|하세요|해도돼)|이어가|계속|계속진행))$/

function workAction(text) {
  const work = text.replace(workSubject, '').replace(actionLead, '')
  if (resumeAction.test(work)) return 'resume'
  if (/^(?:(?:잠깐|잠시)만?){1,3}$/.test(work)) return 'pause'
  const stop = work.replace(/^(?:잠깐|잠시)만?[,，]?/, '').replace(workSubject, '').replace(actionLead, '')
  if (pauseAction.test(stop) || noWork.test(stop)) return 'pause'
  return null
}

const editVerb = /(?:(?:코드|파일)(?:는|은|을|를)?|아무것도)?(?:절대로?)?(?:(?:수정|변경|편집)(?:은|을)?(?:하지)?|건드리지|바꾸지|고치지)/
const forbidEdit = new RegExp(`^${editVerb.source}(?:마|마세요|말아|말자|말라|금지)$`)
const readPrefix = new RegExp(`^(?:${editVerb.source}말고|(?:수정|변경|편집)없이|읽기전용으로만?)[,，]?`)
const readRequest = /^(?:읽기전용(?:이야|으로만?)?|(?:검토|확인|분석|조사|점검|조회|리뷰|설명|답변|읽기|보기)만(?:해|하세요|하자)?|읽어만봐|(?:원인|상태|내용)만(?:확인|파악)해)$/
const readTask = /^(?:해|봐|진행해|(?:검토|확인|분석|조사|점검|조회|리뷰|설명|답변)해|읽어|살펴봐)$/

// 진행 상황을 묻는 독립 문장만 허용한다. 보고할 내용 속의 동사는 지시가 아니다.
const progressRequest = /^(?:(?:지금까지|현재까지|여태)(?:한일|한작업|진행한작업|작업한내용|진행한내용)|(?:현재|지금)?(?:작업|진행)?(?:상황|현황|상태|진척도))(?:만|을|를)?(?:간단히)?(?:알려|보고해|말해|설명해|보여|정리해)$/
const progressQuestion = /^(?:(?:지금|현재)(?:까지)?)?(?:(?:작업은|진행은)?어디까지(?:했|됐|왔|진행했|진행됐)(?:어|나|나요|지|니|냐)|(?:진행상황|현황|상태)(?:은|는|이|가)?(?:어때|어떻게돼|뭐야))$/

// 파일 이름 안의 동사나 마침표는 해석하지 않는다. 대상을 지우면 한정된 명령이 전체 지시로 바뀔 수 있다.
const inlineName = /\x60[\p{L}\p{N}._\/-]{1,192}\x60(?:[ \t]*파일)?/gu
const fileRequest = /^해당파일(?:은|는|을|를|만)?(?:좀)?(?:고쳐|바꿔|수정해|편집해|확인해|검토해|설명해|살펴봐|열어|읽어|보여)$/
const inspectionTarget = /(?:(?:해당|이|그)파일(?:은|는|을|를)?|이건|그건|이걸|그걸)/
const ownInspection = new RegExp(`^(?:${inspectionTarget.source}?(?:내가|제가)|(?:내가|제가)${inspectionTarget.source})(?:직접)?(?:볼게|살펴볼게|확인할게|확인해볼게|검토할게)$`)

// 문장 전체를 확인한다. 한정된 대상이나 조건이 남으면 일부 동사만 떼어 적용하지 않는다.
function actionRequest(text) {
  if (text.length > 512) return null
  const actions = new Set()
  let aside = false
  const compact = text.replace(inlineName, '해당파일').replace(/[^\S\n]+/g, '')
  if (compact.includes('`')) return null
  // 파일에 대한 직접 부탁은 여기서 한시적인 조건만 만료시킨다. 새 일을 시킨 말로 중단을 푸는 것은 stop-request.mjs의 startsWork가 본다.
  if (fileRequest.test(compact.replace(/[.!。！]+$/, '').replace(actionLead, '').replace(requestEnding, ''))) return actions
  // 마침표 뒤의 줄바꿈은 문장 경계만 찾기 전에 구분자로 소비한다.
  for (const sentence of compact.split(/\n+|(?<=[해줘봐마춰])[,，]|(?<=[.!?。！？])(?=[^.!?。！？])/)) {
    if (!sentence) continue
    const request = sentence.replace(/[.!?。！？]+$/, '').replace(requestEnding, '')
    const question = /[?？]/.test(sentence)
    if (progressRequest.test(request) || progressQuestion.test(request) || (!question && ownInspection.test(request))) {
      aside = true
      continue
    }
    if (question) return null
    const clause = request.replace(actionLead, '')
    const pair = /^(.+만)하고[,，]?(.+)$/.exec(clause)
    if (forbidEdit.test(clause) || readRequest.test(clause) ||
        (pair && readRequest.test(pair[1]) && forbidEdit.test(pair[2]))) {
      actions.add('readOnly')
      continue
    }
    const rest = clause.replace(readPrefix, '')
    if (rest !== clause) {
      actions.add('readOnly')
      if (readRequest.test(rest) || readTask.test(rest)) continue
    }
    const action = workAction(rest)
    if (!action) return null
    actions.add(action)
  }
  if (actions.has('resume') && (actions.has('pause') || aside)) return null
  return actions
}

// 피드백은 독립된 한 문장일 때만 분리한다. 나머지 문장 전체가 기존
// 중단·읽기 전용 문법에 맞아야 하며, 이 경로에서 재개를 추출하지 않는다.
function restrictionWithFeedback(raw) {
  if (raw.length > 512 || /\x60|^(?: {4}| *\t)/m.test(raw) || hasIndirectNotice(raw)) return null
  const parts = raw.normalize('NFC').split(/\n+|(?<=[.!?。！？])(?=[^.!?。！？])/u).map(s => s.trim()).filter(Boolean)
  if (parts.length !== 2) return null
  const index = parts.findIndex(sentence => {
    const line = sentence.replace(/\s+/gu, '').replace(/^(?:아니|그게아니라)[,，]?/, '')
    if (!/^(?:너는|지금)?왜.+[?？]$/.test(line) && !/하(?:네|잖아)[.!。！…]*$/.test(line)) return false
    const cue = feedbackCue(sentence)
    return cue === 'refocus' || cue === 'reconsider'
  })
  if (index < 0) return null
  const actions = actionRequest(parts[1 - index])
  return actions?.size && !actions.has('resume') ? actions : null
}

/** 같은 직접 지시도 확인 시각을 갱신하도록 돌려준다. 읽기 전용의 만료는 수정 승인을 뜻하지 않는다. */
export function resolveActionDirective(prompt, previous = null) {
  const speech = directiveSpeech(prompt)
  if (!speech) return null
  const text = directActionText(speech.ownText)
  if (!text) return null
  let actions = actionRequest(text)
  if (!actions && !speech.reply && /크\s*레\s*딧/.test(text)) {
    const pause = splitResourceClauses(prompt)?.pause
    if (pause) actions = actionRequest(pause)
  }
  // 반복 행동을 지적한 말에서 제한을 확인할 수 없으면 한시 조건도 유지한다.
  if (!actions && /왜|하\s*(?:네|잖아)/.test(text) && /만\s*(?:(?:계속|반복)\s*)?하/.test(text)) {
    actions = restrictionWithFeedback(speech.ownText)
    if (!actions) return null
  }
  // 인용 밖에서 직접 발화를 확인하지 못하면 기존 한시 조건도 그대로 둔다.
  if (speech.reply && !actions?.size) return null
  if (!actions && text.includes('`')) return null
  if (!actions?.size && previous?.readOnly !== true) return null
  // 병렬 인원만 바로잡는 발화로 읽기 전용 조건을 만료시키지 않는다.
  if (!actions && statements(text)?.clauses[0]?.parallelCorrection) return null
  const paused = actions?.has('pause') || (previous?.paused === true && !actions?.has('resume'))
  const readOnly = actions?.has('readOnly') ?? false
  if (!previous && !paused && !readOnly) return null
  return { paused, readOnly }
}

const instructionClauses = text => text.replace(/[.!。！]+$/, '').split(/[!。！]+|\.+(?!\d)|\n+|(?<=[해춰마줘봐요단용])[,，]/u)
  .map(s => s.trim()).filter(Boolean)

/** 나눈 문장 가운데 그것만으로 작업 조건을 정하는 말이 있는지. '표에 마감일 칸을 넣어 줘'에는 없다. */
export const setsAnyCondition = (prompt, basis) => instructionClauses(prompt.normalize('NFC')).some(clause =>
  resolveDeadlineDirective(clause, basis) || actionRequest(clause)?.size || resolveWorkerDirective(clause) ||
  resourceInstruction(clause, { includeCreditHold:true, includeCodexTier:true }))

/** 마감이나 작업자 수만 정하는 말인지. '내일까지 표를 고쳐 줘'처럼 할 일이 함께 있으면 아니다. */
export const setsConditionsOnly = prompt => !!resolveWorkerDirective(prompt) ||
  deadlineSubject.test(prompt.normalize('NFC').replace(/\s+/g, '').replace(actionLead, ''))

// All clauses must be direct, complete instructions in their own right.
// This path combines settings and restrictions. It cannot grant spending,
// resume paused work, or turn an example into an instruction.
export function splitWorkingInstructions(prompt, basis = {}) {
  if (typeof prompt !== 'string' || prompt.length > 1024) return null
  const raw = prompt.replace(/\r\n/g, '\n')
  if (/^(?: {4}| *\t)|[\x60?？\r\u2028\u2029]|\p{Default_Ignorable_Code_Point}/mu.test(raw)) return null
  const text = directActionText(raw)
  if (!text || hasAssistantCitation(text) || hasIndirectNotice(text)) return null
  const parts = instructionClauses(text)
  if (parts.length < 2 || parts.length > 4) return null
  const result = {}
  for (const [i,part] of parts.entries()) {
    const clause = i ? part.replace(/^그리고(?:[ \t]+|[,，][ \t]*)/u, '') : part
    if (!clause || !directActionText(clause)) return null
    const deadline = resolveDeadlineDirective(clause, basis)
    if (deadline) {
      if (result.deadline || deadline.kind !== 'set') return null
      result.deadline = clause
      continue
    }
    const actions = actionRequest(clause)
    if (actions?.size) {
      if (result.action || actions.has('resume')) return null
      result.action = clause
      continue
    }
    const worker = resolveWorkerDirective(clause)
    if (worker) {
      if (result.worker || !['min','max','range'].includes(worker.next.mode)) return null
      result.worker = clause
      continue
    }
    const change = resourceInstruction(clause, { includeCreditHold:true, includeCodexTier:true })
    if (!change || !Object.keys(change).length || Object.keys(change).some(k => Object.hasOwn(result.resources ?? {},k)) ||
        !(change.codexTier || change.creditHold === true || change.serialHeavy === true) ||
        change.entitlement === true || change.creditHold === false || change.serialHeavy === false) return null
    Object.assign(result.resources ??= {},change)
  }
  return result.deadline || result.resources?.codexTier ? result : null
}

// 대화의 작업 기한만 해석한다. 발화 시각은 호출자가 주며 기기 시각이나 시간대에 의존하지 않는다.
const kstOffset = 9 * 3600_000
const deadlineWindow = 30 * 86400_000
function deadlineInstant(value) {
  if (typeof value !== 'string' || value.length !== 24) return NaN
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN
}

const koreaTime = /^(?:한국(?:표준)?(?:시각|시간|시)|서울(?:시각|시간)|\(kst\)|kst)(?:기준(?:으로)?|으로)?,?/i
const deadlineDay = /^(?:(오늘|내일|모레|같은날|당일)|(?:(\d{4})년)?(\d{1,2})월(\d{1,2})일)/
const deadlineClock = /^(오전|오후)?(\d{1,2})(?:시(?:(\d{1,2})분|(반))?|:(\d{2}))(?:\(kst\)|kst)?$/i

/** 빈칸 없이 이은 날과 시각("오늘오후6시")을 읽는다. 지났거나 오전인지 오후인지 모르는 시각이면 null이다. */
export function deadlineTime(when, now, activeUntil) {
  if (!Number.isFinite(now)) return null
  const text = when.replace(koreaTime, '')
  const day = deadlineDay.exec(text)
  if (!day) return null
  const clock = deadlineClock.exec(text.slice(day[0].length).replace(koreaTime, ''))
  if (!clock) return null
  const [, period, hour, minutes, half, colon] = clock
  let h = Number(hour)
  const m = half ? 30 : Number(minutes ?? colon ?? 0)
  if (period) {
    if (h < 1 || h > 12) return null
    h = h % 12 + (period === '오후' ? 12 : 0)
  } else if (!colon && h >= 1 && h <= 12) return null
  if (h > 23 || m > 59) return null

  const [, relative, year, month, date] = day
  const local = new Date(now + kstOffset)
  if (relative === '같은날' || relative === '당일') {
    if (!activeUntil) return null
    local.setTime(activeUntil + kstOffset)
  } else if (relative) {
    local.setUTCDate(local.getUTCDate() + ['오늘', '내일', '모레'].indexOf(relative))
  } else {
    // 연말을 넘어 당장 다가오는 월일만 허용한다. 잘못된 날짜의 자동 이월은 거부한다.
    const monthIndex = Number(month) - 1
    const y = year ? Number(year) : local.getUTCFullYear() + (monthIndex < local.getUTCMonth() ? 1 : 0)
    local.setUTCFullYear(y, monthIndex, Number(date))
    if (local.getUTCFullYear() !== y || local.getUTCMonth() !== monthIndex || local.getUTCDate() !== Number(date)) return null
  }
  const until = local.setUTCHours(h, m, 0, 0) - kstOffset
  return until > now && until - now <= deadlineWindow ? new Date(until).toISOString() : null
}

const deadlineSubject = /^(?:기존|현재)?(?:(?:이|이번)?(?:대화|작업)의?)?(?:마감(?:시간|시각|일시|기한)?|기한|종료시각)(?:은|는|을|를|만)?/
const deadlineChange = /^(.*?)(?:으로|로|까지)(?:바꿔|변경해|조정해|정정해|정해|설정해|앞당겨|당겨|미뤄|연장해|해)$/
const deadlineHint = /오늘|내일|모레|같은날|당일|오전|오후|정오|자정|요일|\d+(?:시(?!간)|:\d|일)/
const deadlineShare = /^(?:(?:남은|남아있는|잔여)(?:구독[분량]?|사용량|할당량|한도|자원|리소스)?|(?:구독|할당량)?(?:잔량|잔여량|잔여율))(\d{1,3})(?:%|％|퍼센트)(?:를|을)?/
const useShare = /^(?:다|모두|전부|남김없이)?(?:써서|쓰고|(?:소진|사용|활용)(?:해서|하고|하여)),?/
const deadlineWork = /^(?:(?:계속(?:해서)?(?:작업|진행)?|작업|진행)(?:해|하세요|하자)|이어가)$/
const deadlineGoal = /^([가-힣a-z0-9][가-힣a-z0-9·_+-]{0,79}?)(?:(?:완성|완료|마무리|구현|개선|수정|해결|검증|정리)(?:해|하세요|하자)|끝내|마쳐|만들어|고쳐)$/i

// 날짜나 수치만 골라 적용하지 않는다. 기한 변경과 새 목표를 구분해 잔여율의 범위를 정한다.
function deadlineClause(line) {
  const text = line.replace(actionLead, '').replace(requestEnding, '')
  const subject = deadlineSubject.exec(text)
  if (subject) {
    const rest = text.slice(subject[0].length)
    if (/^(?:(?:철회|해제|취소)(?:해|할게|한다|하세요)?|없애|풀어)$/.test(rest))
      return { kind: 'withdraw', until: null, remaining: null }
    const change = deadlineChange.exec(rest)
    if (change && deadlineHint.test(change[1])) return { when: change[1], timeOnly: true }
    if (/^(?:바꿔|변경해|조정해|정정해|연장해|앞당겨|미뤄)$/.test(rest)) return { kind: 'clarify' }
  }

  // 잔여율이 기한 앞에 올 때도 사용 명령과 목표가 모두 있어야 한다.
  const first = deadlineShare.exec(text)
  const rest = first ? text.slice(first[0].length) : text
  const spent = first && useShare.exec(rest)
  const by = /^(.+?)까지(만)?,?(.+)$/.exec(spent ? rest.slice(spent[0].length) : rest)
  if (!by || !deadlineHint.test(by[1])) return null
  const [, when, only, task] = by
  const share = first ?? deadlineShare.exec(task)
  let work = share && !first ? task.slice(share[0].length) : task
  if (/(?:알려|보여|보고해|조회해|확인해|계산해|설명해)$/.test(work)) return null
  if (/(?:할당량|구독|사용량|잔량|리셋|초기화|몇퍼센트|인지|는지).*(?:정리해|검증해)$/.test(work)) return null
  if (!/(?:해|하세요|하자|이어가|끝내|마쳐|만들어|고쳐)$/.test(work)) return null
  if (share) {
    if (Number(share[1]) > 100 || /^0\d/.test(share[1])) return { kind: 'clarify' }
    if (!spent) {
      if (!useShare.test(work)) return { kind: 'clarify' }
      work = work.replace(useShare, '')
    }
  }
  if (/(?:%|％|퍼센트|까지|\d+시)/.test(work)) return { kind: 'clarify' }
  // 할 일을 따로 말하지 않은 '끝내줘'는 이 대화의 작업을 가리킨다. 기한은 날짜와 시각만으로 정한다.
  const finish = /^(?:해|끝내|마쳐|(?:완성|완료|마무리)해)$/.test(work)
  const goal = deadlineGoal.exec(work)
  if (!deadlineWork.test(work) && !goal && !finish) return null
  if (goal && /^(?:그거|이거|그것|이것|그일|그작업)(?:을|를)?$/.test(goal[1])) return { kind: 'clarify' }
  return {
    when, remaining: share ? Number(share[1]) : null,
    timeOnly: !share && !goal && (!!only || finish || /^(?:계속|이어가)/.test(work)),
  }
}

/** 대화의 직접 명령을 판정한다. 잔여율은 사용자 진술이며 예약·재개·결제 권한을 뜻하지 않는다. */
export function resolveDeadlineDirective(prompt, { now, current } = {}) {
  // 상단 인용의 날짜와 잔여율을 아래 답글의 조건으로 보충하지 않는다.
  const speech = directiveSpeech(prompt)
  if (!speech || speech.ownText.length > 512 || /^(?: {4}| *\t)|\x60|[?？]/m.test(speech.ownText)) return null
  const text = directActionText(speech.ownText)
  if (!text || hasIndirectNotice(text) || hasAssistantCitation(text)) return null
  const dated = text.replace(/(\d{4})-(\d\d)-(\d\d)(?=[ \t]|T\d)/g, '$1년$2월$3일').replace(/일T(?=\d\d:)/g, '일')
  if (/\d\s+\d|[\u2028\u2029]/u.test(dated)) return null
  const compact = dated.replace(/[^\S\n]+/gu, '')
  if (/예약|알림|자동턴|위임|전달|인용|번역|영작|예시|예를들|역할극|다른(?:대화|작업|세션)|(?:작업자|워커|에이전트)(?:에게|한테|의)|(?:라|다|냐|자)고(?:했|하|말|들|적|물)/.test(compact)) return null
  // '까지 마쳐·마무리해'의 '지 마'는 하지 말라는 말이 아니다.
  if (/만약|가정|(?:지[는도]?|진)(?:마(?!무리|쳐)|말|않)|금지|말고|아니라|(?:하|되|라|다|으|나)면|경우에|(?:일|할|될)때만/.test(compact)) return null
  const parts = compact.split(/[!。！]+|\.+(?!\d)|\n+/u).filter(Boolean)
  if (parts.length === 2 && /^(?:인원|작업자수|에이전트수)(?:은|는)?그대로(?:유지해|둬)?$/.test(parts[1])) parts.pop()
  const clauses = parts.map(deadlineClause)
  if (!clauses.length || clauses.some(c => !c)) return null
  if (clauses.length !== 1) return { kind: 'clarify' }
  const [clause] = clauses
  if (clause.kind) return clause
  const start = deadlineInstant(now)
  const at = deadlineInstant(current?.at)
  const end = deadlineInstant(current?.until)
  const active = at <= start && start < end && end - at <= deadlineWindow
  const until = deadlineTime(clause.when, start, active ? end : null)
  if (!until) return { kind: 'clarify' }
  const keep = clause.timeOnly && active && Number.isInteger(current.remaining) && current.remaining >= 0 && current.remaining <= 100
  return { kind: 'set', until, remaining: keep ? current.remaining : clause.remaining ?? null }
}

// 통째로 해석할 수 없는 후속 지시에서는 앞선 조건을 제외만 한다.
// 질문, 전달문, 인용 안의 동사나 수치로 새 조건을 만들거나 취소하지 않는다.
const cancelRecovery = /^(?:(?:이전|기존|아까|방금|이번|그|이|하던|진행하던|진행중인|모든|남은)?(?:작업|일|요청|지시|계획|거|것)(?:은|는|을|를)?|모두|전부|전체|다){0,3}(?:취소|철회|없던걸로|없던것으로)(?:해|할게|하자|하세요|한다)?$/
const reviseCondition = /바꾸|바꿔|변경|조정|정정|수정|취소|철회|해제|무효|무시|없애|없어|풀어|보류|다시정|원래대로|이전대로|말고|아니야|하지마|쓰지마|돌리지마|금지/
const mentionsSpeed = /(?:코덱스|codex)(?:는|를|의)?(?:속도|모드|더빠르|더빠르게|더느리)|^속도(?:는|를|지시)|standard|스탠다드|fast|패스트/i

function checkRecoveryRemainder(text, result) {
  const speech = directiveSpeech(text)
  if (!speech) return true
  const { classification, ownText } = splitSpeechPieces(speech.ownText)
  if (classification !== 'human_own') return true
  for (const part of ownText.normalize('NFC').split(/\n+|(?<=[.!?。！？])\s*/u)) {
    const line = part.trim()
    if (!line || /[?？\x60\p{Quotation_Mark}]/u.test(line) || indirectHeading.test(line)) continue
    const s = line.replace(/\s+/gu, '').replace(/[.!。！]+$/, '').replace(actionLead, '').replace(requestEnding, '')
    if (/예시|인용|번역|전달|예약|다른(?:대화|작업|세션)|(?:라|다|냐|자)고(?:했|하|말|들|적|물)|(?:언제|몇시|어떻게|어떤|맞아|맞지|였지|인가요|할까|알려|확인해)$/.test(s)) continue
    if (cancelRecovery.test(s) || resolveActionDirective(line)) return false
    const change = reviseCondition.test(s)
    const clock = /(?:\d{1,2}시|\d{1,2}:\d\d|오전|오후|내일|오늘|모레|자정|정오)/.test(s)
    const deadline = deadlineSubject.test(s) || /마감|(?:^|\s|작업)(?:기한|시한)|종료\s*시[각간]/.test(line)
    if ((deadline && (change || clock || /옮겨|옮기|이동|미뤄|연장|당겨|늦춰|앞당|줄여|늘려|정해/.test(s))) ||
        (clock && (change || /까지|까지만|까진/.test(s)))) delete result.deadline
    if (mentionsSpeed.test(s) && (change || /소진|다쓰면|전환|설정|낮춰|올려|줄여|늘려|돌려|진행해|사용해|써$|로해$/.test(s))) delete result.tier
  }
  return true
}

/** 호출자가 출처를 검증한 한 차례의 발화만 순서대로 읽는다. 원문과 지출·전환 권한은 반환하지 않는다. */
export function resolveMissingConditions(inputs, now) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 32 ||
      !Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())) return null
  const result = {}
  let previous = now - deadlineWindow
  for (const input of inputs) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null
    const { at, text } = input
    const stamp = deadlineInstant(at)
    if (!Number.isFinite(stamp) || stamp < previous || stamp > now || typeof text !== 'string' ||
        !text.trim() || !text.isWellFormed() || text.includes('\0')) return null
    previous = stamp
    if (isNoise(text) || hasIndirectNotice(text) || hasAssistantCitation(text)) continue
    if (resolveActionDirective(text)) return null

    // 각 발화 당시의 마감으로 상대 날짜와 잔여율을 계산하고, 복구 시점의 만료는 마지막에 본다.
    const deadline = resolveDeadlineDirective(text, { now: at, current: result.deadline })
    if (deadline?.kind === 'set') {
      result.deadline = { at, until: deadline.until, remaining: deadline.remaining }
      continue
    }
    if (deadline) delete result.deadline
    if (deadline?.kind === 'withdraw') continue

    const resource = resourceInstruction(text, { includeCreditHold: true, includeCodexTier: true })
    if (resource?.codexTier === 'standard') result.tier = { at, mode: 'standard' }
    else if (resource && (Object.hasOwn(resource, 'codexTier') || Object.hasOwn(resource, 'entitlement'))) delete result.tier
    else if (!resource && !checkRecoveryRemainder(text, result)) return null
  }
  if (result.deadline && deadlineInstant(result.deadline.until) <= now) delete result.deadline
  return result.deadline || result.tier ? result : null
}
