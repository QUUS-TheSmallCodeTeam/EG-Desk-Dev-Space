import { createHash } from 'node:crypto'
import { answerIssues, ownAnswerParts, reviewEligible, statusQuestion } from './answer-check.mjs'
import { forModel } from './conversation.mjs'
import { handedOver, leftToPerson } from './handed-over.mjs'
import { containsSecret } from './sanitizer.mjs'
import { alwaysAttached, decidedByUser } from './formatter.mjs'
import { words } from './selector.mjs'
import { asksForWords } from './stop-request.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { questionsIn, spokenAnswer } from './spoken-answer.mjs'

export const CONTINUATION_LIMIT = 8
const MODEL_MS = 5100
// 실제 대화에서 뽑은 답으로 정한 문턱. 도는 일이 있으면 그 결과가 올 때 다시 깨어나므로 더 분명할 때만 짚는다.
const floors = { left: 0.65, leftWhileRunning: 0.8, handoff: 0.8, repeated_question: 0.93, draft: 0.93, rule: 0.93, delayed: 0.4, unexplained_name: 0.3,
  unchecked: 0.55, uncheckedAfterLooking: 0.7 }
/** 사람이 마지막으로 말한 뒤 도구를 이만큼 썼으면 찾아본 답으로 본다. 그 답에 남은 짐작은 더 분명할 때만 짚는다. */
export const LOOKED = 10
/** '그거 해 줘'처럼 이만큼 짧은 말은 앞 답을 가리킨다. 긴 말에 직전 답을 붙이면 거기 적힌 '마쳤다'를 지금 일로 읽어 남은 일을 놓친다. */
export const POINTS_BACK = 30
/** 앱 중계는 요청 하나에 기준 열 개를 받고 한꺼번에 여섯까지 모델에 보낸다. 남은 일과 되물음의 몫 둘을 빼고 넷까지 나란히 보낸다. 답 여럿이 같이 끝나 자리가 없으면 중계에서 줄을 선다. */
const RULES_PER_ASK = 10, RULE_ASKS = 4
const workKinds = new Set(['deferred', 'handoff', 'repeated_question', 'waiting'])
const observeKinds = new Set(['delayed'])
/**
 * 물음마다 바탕이 된 결정. 사람이 그 결정을 거뒀거나 말로 바꿨으면 그 물음의 답으로 AI를 다시 돌리지 않는다.
 * title은 물음을 쓸 때의 제목이다. 사람이 말로 정한 쪽은 그 사람의 말로만 고쳐지므로, 제목이 달라졌으면 다른 결정이 된 것이다.
 */
const CARRY_ON = { id: 'note/99e917816df8', title: '남은 일이 있으면 묻지 말고 잇는다' }
const PLAIN_FACTS = { id: 'note/f7907714a961', title: '지금 상태는 문서 말고 직접 확인한다' }
const grounds = { waiting: CARRY_ON, deferred: CARRY_ON, handoff: CARRY_ON, repeated_question: CARRY_ON,
  unchecked: PLAIN_FACTS, unexplained_name: PLAIN_FACTS,
  draft: { id: 'rule/reader-first-writing', title: '글에는 독자가 알 사실과 할 일만 적기' } }
const NAME = /\b(?:[A-Z][A-Z0-9]{1,20}(?:[-_][A-Za-z0-9]{1,20})*|[A-Za-z]+[-_][A-Za-z0-9_-]{2,36}|[A-Za-z]+[0-9][A-Za-z0-9]{0,18})\b|(?<!\w)#[0-9]{2,10}\b/g
// 글자만으로 된 약어, 제품과 사람의 이름, PR 번호, 판 번호는 사람이 이미 쓰는 말이다.
const COMMON_NAME = /^(?:[A-Z]+|T3|EG-?Desk|HJY-Academy|#\d+|v\d+)$/i
/** 사람이 이름을 알려 달라고 한 말. 그 답에는 이름이 그대로 있어야 한다. */
const asksForName = /(?:무슨|어느|어떤|뭔)\s*(?:파일|폴더|함수|커밋|브랜치|가지|명령|모듈|이름|모델|작업자|도구|서버|저장소|버전)|(?:이름|파일|폴더|함수|커밋|브랜치|명령어?|모듈|모델|경로)(?:\s*(?:번호|이름|주소))?(?:이|가|은|는|을|를|도|만)?\s*(?:뭐|뭔|무엇|어디|알려|적어|말해|보여)/u
/** 코드를 두고 한 말: 코드 파일이나 함수의 이름, 코드 조각을 적었거나 코드의 짜임을 물었다. 이 사람에게는 안쪽 이름이 자기 일의 말이다. */
const talksCode = /`[^`\n]+`|^\s*(?:```|~~~)|[\w-]\.(?:[cm]?[jt]sx?|py|rs|css|html|json|ya?ml|toml|sh|sql)\b|\b[a-z]{2,}(?:[A-Z][a-z0-9]+)+\b|\b[a-z0-9]+(?:_[a-z0-9]+)+\b|\b\w+\(\)|함수|변수|메서드|메소드|클래스|리팩[터토]|디버[그깅]|스택\s*트레이스|소스\s*코드|코드(?:를|가|는|은)?\s*(?:어떻게|왜|설명|보여|읽어)/mu
const workRunning = work => work === true || work?.tasks > 0 || work?.crons > 0 || work?.delegated > 0
const sentences = new Intl.Segmenter('ko', { granularity: 'sentence' })
const sentenceTexts = part => part.split(/\r?\n/).flatMap(line => [...sentences.segment(line)].map(item => item.segment.trim())).filter(Boolean)
const guardedAction = /(?:\b(?:install(?:ation)?|deploy(?:ment)?|delet(?:e|ion)|spend|pay(?:ment)?|merge\s+(?:into\s+)?main)\b|설치|배포|삭제|유료\s*(?:호출|결제)|비용\s*(?:지출|결제)|main\s*(?:에\s*)?(?:병합|머지))/iu
/** 답에서 사람에게 묻는 문장과 그 자리. lead는 무엇을 두고 묻는지 알려 주는 바로 앞의 글로, 물음이 제 문단으로 떨어져 있으면 앞 문단의 끝이다. */
const asksIn = answer => ownAnswerParts(answer).map(sentenceTexts).flatMap((part, i, all) => questionsIn(part).map(ask =>
  ({ ...ask, paragraph: i + 1, lead: ask.before || (all.slice(0, i).findLast(one => one.length) ?? []).slice(-2).join(' ') })))
/** 짚힌 문장에 실제로 보이는 안쪽 이름. 링크의 주소에만 있거나 남에게 줄 글(인용, 붙여 둔 글)에 든 것은 사용자가 읽을 이름이 아니다. */
function innerNames(text, terms, answer) {
  if (!splitSpeechPieces(answer).pieces.some(piece => piece.kind === 'own' && piece.text.includes(text))) return []
  const read = text.replace(/\]\([^)\n]*\)/g, ']').replace(/https?:\/\/\S+/g, ' ')
  return terms.filter(name => !COMMON_NAME.test(name) && new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(read))
}
const hash = text => createHash('sha256').update(text).digest('hex')
export const answerReviewHash = text => hash(text.trim().normalize('NFC'))
const waitingOnStartedWork = /(?:작업자|하위\s*작업|위임|백그라운드|CI|subagent|background task)[^.!?\n]{0,65}(?:진행\s*중|기다리|끝나면|오면|running|in progress|wait)/iu
const waitingForResult = /(?:기다리|대기\s*중|결과가\s*(?:오면|나오면)|끝날\s*때까지|waiting\s+(?:for|on)|once\s+.+\s+finishes)/iu
const runningCheck = /(?:지금|현재)\s*[^.!?\n]{0,60}(?:돌고\s*있|돌리고\s*있|실행\s*중|진행\s*중)|(?:전체\s*)?(?:시험|테스트|검증)만\s*남았고[^.!?\n]{0,85}(?:까지\s*돌았|돌리고\s*있)|(?:작업|실험|시험|검증|검토|써\s*보는\s*일)[^.!?\n]{0,30}(?:끝나\s*가고|진행\s*중\s*입)/u
const resumedWork = /(?:^|\s)(?:재개|계속|걍\s*해|그냥\s*해|작업을?\s*이어서|고쳐야지|제거하라고|완료해|finish|continue|resume)(?:\s|[.!?？]|$)/iu
const oldDeadline = /(?:이전|기존|과거|옛날|새)\s*(?:라운드의\s*)?(?:종료\s*지시|마감)|마감\s*(?:규칙|제한|시각만)/u
const idleAtDeadline = /(?:못\s*(?:했|했습니다)|재개할\s*수\s*없|시작하지\s*못|(?:시각|시간)만\s*알려)/u
const comparisonRequest = /(?:읽|대조|비교|견줘|보라니|봤으|보았|봐야).*?(?:[.!?]|$)/u
const requestsChange = /(?:고쳐|채워|구현해|바꿔|실행해|수정해|계속해|마쳐|끝내)/u

/** 쪽들을 글(text)과 가까운 차례로 세운다. 함께 나온 낱말마다 드문 말일수록, 본문보다 읽을 때가, 읽을 때보다 제목이 무겁다. 같으면 들어온 차례다. */
function nearest(pages, text) {
  const said = new Set(words(text))
  const shared = pages.map(page => new Map([[`${page.summary}\n${page.body}`, 1], [page.readWhen ?? '', 2], [[page.title, ...(page.aliases ?? [])].join('\n'), 3]]
    .flatMap(([part, weight]) => words(part).filter(word => said.has(word)).map(word => [word, weight]))))
  const rarity = word => Math.log(1 + pages.length / shared.filter(found => found.has(word)).length)
  const scores = new Map(pages.map((page, i) => [page, [...shared[i]].reduce((sum, [word, weight]) => sum + weight * rarity(word), 0)]))
  return pages.toSorted((a, b) => scores.get(b) - scores.get(a))
}

/**
 * 답을 대조할 기준. 늘 붙는 글과 사람이 정한 것을 모두 지금 판으로 넣는다. 이 대화가 받은 적 없는 결정도 답이 어길 수 있기 때문이다.
 * 사람이 정한 것이 마흔 자리를 넘을 때만 이번 말과 답(spoken)에서 먼 것이 빠진다. 마지막 요청에 자리가 남으면 이 대화가 최근에 받은 규칙으로 채운다.
 * unseen은 그 기준과 정정 가운데 이 대화가 아직 받지 못한 쪽들이다. 그 기준에 걸리면 이 쪽들을 함께 붙인다.
 */
export function answerRuleSummaries(store, sessionId, spoken) {
  const delivered = store.deliveries(sessionId, 'main').reverse()
  const seen = new Map(delivered.toReversed().map(({ key, rev }) => [key, rev]))
  const pages = store.listPages()
  const standing = new Map(pages.filter(page => !page.corrects && !page.provenance?.directive).map(page => [page.id, page]))
  const recent = delivered.flatMap(({ key }) => standing.get(key) ?? [])
  const all = [...new Set([...recent, ...standing.values()])], always = all.filter(alwaysAttached)
  const kept = [...always, ...nearest(all.filter(page => decidedByUser(page) && !alwaysAttached(page)), spoken)].slice(0, RULES_PER_ASK * RULE_ASKS)
  const rules = new Set([...kept, ...recent.filter(page => page.kind === 'rule')])
  return [...rules].slice(0, RULES_PER_ASK * Math.max(1, Math.ceil(kept.length / RULES_PER_ASK))).flatMap(page => {
    const corrections = pages.filter(item => item.corrects === page.id && item.correctionState === 'pending')
    const rule = [page.title, !page.body?.includes(page.summary) && page.summary, page.body, ...corrections.map(item => '우선 적용할 정정: ' + item.summary)].filter(Boolean).join('\n')
    return containsSecret(rule) ? [] : [{ id: page.id, text: forModel(rule, 700), unseen: [page, ...corrections].filter(({ id, rev }) => seen.get(id) !== rev) }]
  })
}

export function answerReviewInput(prompt, answer, rules = [], { earlier = [], background, at = Date.now() } = {}) {
  if (!prompt || containsSecret(prompt) || containsSecret(answer)) return null
  const locations = answer.trim().split(/\r?\n[ \t]*\r?\n/g).flatMap((part, i) =>
    sentenceTexts(part).map((text, j) => ({ text, paragraph: i + 1, position: j + 1 })))
  // The relay takes 200 sentences. Past that, keep the opening and the end, where the status and handoff usually appear.
  const shown = locations.length > 200 ? [...locations.slice(0, 12), ...locations.slice(-188)] : locations
  const paragraphs = shown.map(({ text }) => forModel(text, 400).trim() || '[생략]')
  const latestMessage = forModel(prompt, 2000).trim()
  const earlierMessages = earlier.slice(0, 6).map(text => containsSecret(text) ? '' : forModel(text, 1200)).filter(Boolean)
  const seen = [latestMessage, ...earlierMessages].join('\n').toLowerCase()
  const terms = [...new Set(paragraphs.join('\n').match(NAME) ?? [])]
    .filter(term => !seen.includes(term.toLowerCase())).slice(0, 18)
  return latestMessage && paragraphs.length ? { shown, body: { latestMessage, paragraphs,
    rules: rules.map(rule => rule.text), earlierMessages, background, at: new Date(at).toISOString(), terms } } : null
}

export function localReviewIssues(answer, { earlier = [], prompt = '', background = false } = {}) {
  const parts = answer.trim().split(/\r?\n[ \t]*\r?\n/g)
  const running = workRunning(background)
  const scopedComparison = comparisonRequest.test(prompt) && !requestsChange.test(prompt)
  const issues = ownAnswerParts(answer).flatMap((part, i) => sentenceTexts(part).flatMap((detail, j) =>
    answerIssues(detail).map(issue => ({ ...issue, paragraph: i + 1, position: j + 1, detail })))).filter(({ kind, detail, paragraph }) => {
    const part = detail
    if (workKinds.has(kind) && guardedAction.test(part.replace(/(?:설치|배포)\s*없이/g, ''))) return false
    if (kind === 'handoff' && handedOver.test(part)) return !leftToPerson(parts.slice(Math.max(0, paragraph - 2), paragraph).join('\n'), prompt)
    if (kind === 'waiting') return !running && !runningCheck.test(part) && !waitingOnStartedWork.test(part) && !scopedComparison
    if (kind === 'deferred') return !runningCheck.test(part) && !waitingOnStartedWork.test(part) && !(running && waitingForResult.test(part)) && !scopedComparison
    return true
  })
  if (!running && !runningCheck.test(answer) && resumedWork.test(prompt) && oldDeadline.test(answer) && idleAtDeadline.test(answer) &&
      !issues.some(issue => issue.kind === 'deferred')) {
    const idle = parts.findIndex(part => idleAtDeadline.test(part))
    issues.push({ kind: 'deferred', paragraph: idle + 1, detail: sentenceTexts(parts[idle]).find(text => idleAtDeadline.test(text)) ?? parts[idle], supersededDeadline: true })
  }
  const own = ownAnswerParts(answer), said = [prompt, ...earlier]
  const duplicate = own.findIndex(part => answeredQuestion([{ question: part }], said).length)
  if (duplicate >= 0) issues.push({ kind: 'repeated_question', paragraph: duplicate + 1, detail: parts[duplicate] })
  else {
    // '어느 쪽으로 할까요'처럼 이름 없이 되묻는 말은 문장마다 앞말과 견준다.
    const again = asksIn(answer).find(ask => spokenAnswer(ask, said.map(text => ({ text }))))
    if (again) issues.push({ kind: 'repeated_question', paragraph: again.paragraph, position: again.position, detail: again.question })
  }
  return issues
}

/**
 * 답에서 다시 볼 자리들. partly는 멈추거나 빼라고 한 일이 아직 남아 있다는 뜻이다(stop-request.mjs의 partlyHeld).
 * 결정 모델이 꺼져 있거나 제때 답하지 않으면 이 컴퓨터 안에서 찾은 것만 쓴다.
 * spoken은 사람이 이 대화에서 한 말들을 준다. 안쪽 이름이 걸렸을 때만 불러, 사람이 먼저 쓴 이름을 뺀다.
 * above는 사람이 이번 말을 할 때 읽고 있던 답을 준다. 이번 말이 짧을 때만, 남은 일을 묻는 요청에만 함께 보낸다.
 * missed는 결정 모델의 답을 받지 못해 끝내 대조하지 못한 기준의 수를 받는다.
 * again은 답에서 되물은 것 가운데 이미 답을 받은 것을 그 답(known)과 함께 찾는다(before-question.mjs의 askedAgain). 위키와 다른 대화의 답은 여기서만 본다.
 */
export async function checkCompletion({ answer, prompt, earlier, background, rules, decider, until, at, partly = false, tools = 0, above, again, spoken, missed }) {
  if (prompt && !reviewEligible(prompt)) return []
  const asks = again ? asksIn(answer) : []
  const input = decider && answerReviewInput(prompt, answer, rules, { earlier, background, at })
  const soon = () => Math.min(until, Date.now() + MODEL_MS)
  // 기준의 글이 곁에 있으면 다 한 일도 남은 일로 읽힌다. 남은 일을 묻는 요청과 기준에 대조하는 요청들을 나눠 함께 보낸다.
  const ask = (given, more) => decider.reviewAnswer({ ...input.body, rules: given, ...more, until: soon() })
  const previousAnswer = input && [...input.body.latestMessage].length <= POINTS_BACK && above?.()
  const [told, review, ...compared] = await Promise.all([asks.length ? again(asks, soon()).catch(() => []) : [], input && ask([], previousAnswer && { previousAnswer }),
    ...(input ? Array.from({ length: Math.ceil(rules.length / RULES_PER_ASK) }, (_, i) => ask(input.body.rules.slice(i * RULES_PER_ASK, (i + 1) * RULES_PER_ASK))) : [])])
  const uncompared = compared.reduce((sum, part, i) => sum + (part ? 0 : Math.min(RULES_PER_ASK, rules.length - i * RULES_PER_ASK)), 0)
  if (uncompared) missed?.(uncompared)
  const broken = compared.flatMap((part, i) => (part?.findings ?? []).filter(({ kind }) => kind === 'rule').map(one => ({ ...one, rule: one.rule + i * RULES_PER_ASK })))
  const known = told.slice(0, 1).map(({ question, paragraph, position, known }) => ({ kind: 'repeated_question', paragraph, position, detail: question, known }))
  const local = [...known, ...localReviewIssues(answer, { prompt, earlier, background }).filter(({ kind }) => !known.length || kind !== 'repeated_question')]
  // 모델 없이는 답에 남았다고 적힌 일이 부탁받은 보고인지, 사용자가 빼라고 한 일인지 가리지 못한다.
  // 이미 답한 것을 되물었는지는 어떤 부탁이었는지와 상관없다. '화면 좀 봐 줘'에도 짚는다.
  const alone = partly || statusQuestion(prompt) || asksForWords(prompt) ? local.filter(({ kind }) => kind === 'repeated_question' || !workKinds.has(kind)) : local
  if (!input) return alone
  const found = [...(review?.findings ?? []).filter(({ kind }) => kind !== 'rule'), ...broken.filter(({ rule }) => rules[rule])]
    .filter(({ sentence }) => input.shown[sentence - 1]).sort((a, b) => b.probability - a.probability)
  const unknownNames = text => {
    if (asksForName.test(prompt) || [prompt, ...earlier ?? []].some(said => talksCode.test(said))) return []
    const names = innerNames(text, input.body.terms, answer), said = names.length ? (spoken?.() ?? []).join('\n').toLowerCase() : ''
    return names.filter(name => !said.includes(name.toLowerCase()))
  }
  const issue = ({ kind, sentence, rule }) => {
    const { paragraph, position, text } = input.shown[sentence - 1]
    return { kind, paragraph, position, detail: text, ...(kind === 'rule' && { rule: rules[rule].id, unseen: rules[rule].unseen }), ...(observeKinds.has(kind) && { observe: true }),
      ...(kind === 'unexplained_name' && { names: unknownNames(text) }) }
  }
  const issues = found.filter(item => !workKinds.has(item.kind) && item.probability >= floors[item.kind]).map(issue).filter(({ names }) => names?.length !== 0)
  if (!review?.findings) return [...alone, ...issues]
  if (review.allowedStop >= 0.5) return issues
  // 확인하고 다시 답하는 것도 일이다. 사용자가 멈추거나 기다리라고 한 답에는 시키지 않는다.
  if (review.unchecked?.probability >= (tools < LOOKED ? floors.unchecked : floors.uncheckedAfterLooking) && input.shown[review.unchecked.sentence - 1]) {
    issues.unshift(issue({ kind: 'unchecked', sentence: review.unchecked.sentence }))
  }
  const sure = kind => found.find(item => item.kind === kind && item.probability >= floors[kind])
  const asked = sure('repeated_question')
  const work = [asked && !known.length ? issue(asked) : local.find(({ kind }) => kind === 'repeated_question')]
  // 남은 일이 있는지는 답을 통째로 보고 정한다. 문장 하나는 어디를 보고 그렇게 여겼는지 알려 줄 자리다.
  if (review.left >= (workRunning(background) ? floors.leftWhileRunning : floors.left)) {
    const place = sure('handoff') ?? found.find(({ kind }) => kind === 'deferred')
    if (place) work.push(issue(place))
  } else if (review.left === undefined) work.push(...alone.filter(({ kind }) => workKinds.has(kind))) // 답을 통째로 묻지 않는 앞선 판의 앱
  // 다시 하라는 말을 받고도 지난 마감을 들어 멈춘 답. 모델은 새 마감을 사람만 줄 수 있는 것으로 읽는다.
  else work.push(alone.find(item => item.supersededDeadline))
  return [...work.filter(Boolean), ...issues]
}

/** 바탕이 된 결정이 더는 서 있지 않은 물음의 종류들. 그 쪽이 있은 적 없는 저장소에서는 그대로 묻는다. */
export function retiredKinds(store) {
  const pages = store.listPages()
  const retired = ({ id, title }) => {
    const page = pages.find(item => item.id === id)
    if (!page) return !['missing', 'open'].includes(store.closedHere(id).how)
    return (decidedByUser(page) && page.title !== title) ||
      pages.some(item => item.corrects === id && item.correctionState === 'pending' && decidedByUser(item))
  }
  return new Set(Object.keys(grounds).filter(kind => retired(grounds[kind])))
}

export function sortReviewIssues(issues, answer, state, retired = new Set()) {
  const parts = answer.trim().split(/\r?\n[ \t]*\r?\n/g)
  let reason = null, revise = false
  const accepted = []
  const places = new Set()
  for (const issue of issues) {
    const place = `${issue.paragraph}:${issue.position}`
    if (issue.observe || retired.has(issue.kind) || accepted.length === 2 || places.has(place)) continue
    if (workKinds.has(issue.kind)) {
      const detail = issue.detail ?? parts[issue.paragraph - 1] ?? ''
      const name = detail.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
        .replace(/(?:테스트|시험)/gu, '검증')
        .replace(/^(?:아직|별도로|남은일은|남은작업은)/u, '')
        .replace(/(?:(?:이|가|은|는|을|를|만)?(?:아직)?남(?:아있|았)습니다|(?:는다음에|은다음에|을다음에|를다음에)(?:하겠습니다|진행하겠습니다))$/u, '')
      const key = hash(name)
      if (reason || state.continued >= CONTINUATION_LIMIT || state.reasons.includes(key) ||
          (state.answerHash && !state.toolUsed)) continue
      reason = key
    } else {
      if (state.revised) continue
      revise = true
    }
    accepted.push(issue)
    places.add(place)
  }
  return { issues: accepted, reason, revise }
}

const fieldName = text => text.trim().normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
function askedField(text) {
  const line = text.trim().replace(/^[-*#\s]+/u, '')
  const match = /^(?:what (?:is|was) (?:the )?|which )?([^?？.!\n:]{2,48}?)(?:이|가|은|는)?\s*(?:무엇(?:인가요|입니까|이야)?|뭐(?:예요|야)?|어디(?:인가요|야)?|어느\s*것(?:인가요)?|알려\s*주실래요|알려\s*주세요)?\s*[?？]$/iu.exec(line)
  return fieldName(match?.[1] ?? '')
}

// Only an explicit, uniquely valued name/value statement is strong enough
// to surface locally. A correction, omission, or competing value is ambiguous.
export function answeredQuestion(questions, texts) {
  const values = new Map()
  for (const text of texts) {
    if (typeof text !== 'string' || containsSecret(text)) continue
    for (const line of text.split('\n')) {
      const pair = /^\s*(?:[-*]\s+)?(?:\*\*)?([^:=\n]{2,48}?)(?:\*\*)?\s*[:=]\s*([^\n]{1,120})$/u.exec(line)
        ?? /^\s*([^.!?？:=\n]{2,30}?)(?:은|는)\s+([^.!?？:=\n]{1,92}?)(?:으?로\s+(?:해(?:\s*줘)?|하자|정했어)|(?:이)?(?:야|입니다))[.!]?$/u.exec(line)
      if (!pair || /[?？]|(?:미정|모름|없음|나중|확인\s*필요|undecided|unknown)/iu.test(pair[2])) continue
      const key = fieldName(pair[1])
      if (!key) continue // 기호만 적힌 줄이다. 이름 없는 물음("골라 주세요")과 짝이 되지 않게 한다.
      if (!values.has(key)) values.set(key, new Set())
      values.get(key).add(pair[2].trim())
    }
  }
  return questions.flatMap(({ question, header }) => {
    if (typeof question !== 'string') return []
    const key = askedField(question) || (typeof header === 'string' ? fieldName(header) : '')
    const found = values.get(key)
    return found?.size === 1 ? [[key, [...found][0]]] : []
  })
}

export const QUESTION_TOOLS = /^(?:AskUserQuestion|request_user_input(?:_async)?|(?:functions|message_user)(?:__|[._])request_user_input(?:_async)?|(?:mcp__)?t3[-_]code(?:__|[._])(?:ask_user|request_user_input))$/u

/** 엔진마다 다른 질문 카드를 한 모양으로 읽는다. Codex의 request_user_input_async는 물음을 title에, 고를 것을 글자로만 담는다. */
export function questionInput(input) {
  const questions = input?.questions ?? [input]
  const text = value => typeof value === 'string' ? value.trim() : ''
  return Array.isArray(questions) ? questions.slice(0, 4).flatMap(item => {
    const question = text(item?.question) || text(item?.title)
    return question ? [{ question, header: text(item.header),
      options: (Array.isArray(item.options) ? item.options : []).map(option => text(option?.label ?? option)).filter(Boolean) }] : []
  }) : []
}

export function knownQuestionNote(questions, { prompt, earlier = [], pages = [] }) {
  const wiki = pages.flatMap(page => [page.summary, page.body, `${page.title}: ${page.summary}`]).filter(Boolean)
  const matches = answeredQuestion(questions, [prompt, ...earlier, ...wiki])
  return matches.length ? '질문에 해당하는 답이 이미 있습니다. 요청에 그대로 적용되는지 먼저 대조하세요.\n' +
    matches.map(([name, value]) => `- ${name} = ${forModel(value, 120)}`).join('\n') : ''
}
