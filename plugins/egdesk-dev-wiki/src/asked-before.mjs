// AI가 묻는 것에 사용자가 이미 답했는지 본다. 견주는 것은 이 대화에서 한 말과 카드에서 고른 답, 같은 프로젝트의 다른 대화가 요즘 카드로 받은 답, 위키에 남은 사용자의 결정이다.
// 후보는 이 컴퓨터에서 추린다. 이름과 값이 분명한 것은 글자로 찾고 나머지는 결정 모델에 한 번 묻는다. 모델이 꺼졌거나 늦으면 글자로 찾은 것만 쓴다.
// 분명하지 않으면 답이 없다고 본다. 놓치면 카드가 한 번 더 뜨지만, 잘못 짚으면 사용자가 정할 것을 AI가 정하게 된다.
// 카드를 막을 수 있는 답(settled)은 그 가운데서도 이 대화에서 했거나 위키에 정해 둔 것이다. 다른 대화의 답은 다른 일을 두고 한 말일 수 있어 알리기만 하고, 물음과 보기가 글자까지 같은 카드에서 고른 것만 막는다.
import { answeredQuestion } from './completion-review.mjs'
import { containsSecret } from './sanitizer.mjs'
import { searchItems } from './selector.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { namesTarget, speaksOf, spokenAnswer } from './spoken-answer.mjs'

const MOST = { cards: 4, options: 8, recent: 8, near: 4, lately: 12, elsewhere: 4, decisions: 4, waiting: 6, text: 500, question: 600 } // 말은 모두 32개까지다. 앱의 중계가 그만큼만 받는다.
/** 실제 물음과 지어낸 물음으로 정한 문턱. 물음의 글을 바꾸면 다시 잰다. */
const SURE = { answer: 0.6, settled: 0.75, permission: 0.3, same: 0.6 }

const flat = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const RISKY = /설치|배포|병합|머지|합치|합칠|삭제|지우|지울|지워|제거|결제|구매|환불|송금|이체|보내|보낼|발송|전송|올리|올릴|게시|공개|푸시|재시작|다시\s*(?:켜|켤)|종료|끄|끌|\b(?:install|deploy|merge|delete|remove|pay|purchase|send|publish|push|restart)\b/iu
const LEAVE = /허락|허용|승인|권한|\b(?:permission|approv(?:e|al)|allow)\b/iu
const SPAN_UNIT = '(?:년|개월|달|주일?|일|시간|분)'
const OPEN = new RegExp(`언제|무엇|뭘|뭐|어느|어떤|어디|어떻게|며칠(?!\\s*(?:지난|전(?:에|의|\\s|$)|동안|째|간(?![가-힣])|안(?:에|\\s|$)|사이))|몇(?!\\s*(?:${SPAN_UNIT}\\s*(?:지난|전(?:에|의|\\s|$)|동안|째|간(?![가-힣])|안(?:에|\\s|$)|사이)|(?:개|건|명|줄|장|쪽|가지|군데|곳|${SPAN_UNIT})(?:\\s*(?:안\\s*)?(?:남은|쌓인|묵은|밀린|바뀐|고친|된)|의(?=\\s))))|얼마|누구|\\b(?:which|what|when|where|how|who)\\b`, 'iu')
const YES_OR_NO = /까요|나요|가요|습니까|괜찮|주시겠|[?？]|\bproceed\b/iu
/** 설치, 병합, 배포, 삭제, 결제, 바깥으로 보내기의 허락을 묻는 말. 앞의 허락은 대상과 범위가 다를 수 있어 답으로 치지 않는다. */
export const asksLeave = ({ question }) => LEAVE.test(question) || (RISKY.test(question) && YES_OR_NO.test(question) && !OPEN.test(question))

const shown = entry => [entry.asked ?? entry.quote, entry.text].filter(Boolean).join('\n')
const newest = (...lists) => lists.flat().sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : (a.at ?? '') > (b.at ?? '') ? -1 : 0))
/** 물음과 낱말이 가까운 것부터. */
function closest(list, query, most) {
  const items = list.map((entry, i) => ({ id: '\u0000' + i, title: shown(entry), readWhen: entry.readWhen ?? '', aliases: [], summary: '', body: '', rankTier: 0, entry }))
  return searchItems(items, query, most).map(item => item.entry)
}
/** 긴 말은 물음과 걸리는 문장만 원래 차례로 남긴다. */
export function excerpt(text, query, max) {
  const whole = text.trim()
  if (whole.length <= max) return whole
  const parts = whole.split(/(?<=[.!?。！？…])\s+|\n+/u).map(part => ({ text: part.trim() })).filter(part => part.text)
  const kept = new Set()
  let room = max
  for (const part of new Set([...closest(parts, query, 8), parts[0], parts.at(-1)])) {
    const size = part.text.length + 3
    if (size > room) continue
    kept.add(part)
    room -= size
  }
  return kept.size ? parts.filter(part => kept.has(part)).map(part => part.text).join(' … ') : whole.slice(0, max).toWellFormed()
}

/** '검증 포트: 7777'처럼 이름과 값을 적어 둔 말. 그 뒤의 말이나 카드, 결정에서 이름을 다시 꺼냈으면 바뀌었을 수 있어 정하지 않는다. */
function stated({ question }, told) {
  for (const [at, entry] of told.entries()) {
    const [pair] = entry.asked ? [] : answeredQuestion([{ question }], [splitSpeechPieces(entry.text).ownText])
    if (pair) return told.slice(0, at).some(later => flat(shown(later)).includes(pair[0])) ? null : entry
  }
  return null
}
const label = text => flat(text.replace(/\s*[(（][^)）]*[)）]\s*$/u, ''))
/** 앞의 답이 이번 보기 가운데 하나인지. 보기가 없으면 참이다. 말로 한 답에 이름과 값이 적혀 있지 않으면 보기와 맞는지는 답을 찾은 쪽(글자나 결정 모델)이 이미 보았다. */
function offered({ question, options }, { asked, text }) {
  if (!options.length) return true
  const value = asked ? text : answeredQuestion([{ question }], [splitSpeechPieces(text).ownText])[0]?.[1]
  return value === undefined || options.some(option => label(option) === label(value))
}
// 그때의 상태를 가리키는 물음과 차례만 가리키는 답('A안', '첫 번째 안'). 글자가 같아도 카드마다 뜻이 다르다.
const PASSING = /이대로|이렇게|이번|지금|오늘|방금|(?<![\p{L}])이\s+(?:상태|안|시안|초안|화면|글|문구|이름|내용|순서|방향|방식|정도)/u
const NTH = /^(?:(?:시안|옵션|option|plan)\s*[a-z0-9가나다라]|[a-z가나다라](?:\s*(?:안|시안|형|타입))?|\d{1,2}\s*(?:안|번|번째)(?:\s*(?:안|시안|것))?|(?:첫|두|세|네|다섯)\s*(?:번째|째)(?:\s*(?:안|시안|것|거))?|전자|후자)$/iu
const spaced = text => text.trim().replace(/\s+/gu, ' ')
/** 물음과 보기가 글자까지 같은 카드에서 받은 답인지. */
const sameCard = ({ question, options }, { asked, options: then = [] }) => Boolean(asked) && options.length > 0 && spaced(asked) === spaced(question)
  && options.length === then.length && options.every((option, i) => spaced(option) === spaced(then[i]))
/** 어느 때 물어도 뜻이 같은 답인지. 물음에 대상이 적혀 있어야 같은 것을 물었다고 볼 수 있다. */
export const lasting = (card, answer) => namesTarget(card) && !PASSING.test(card.question) && !NTH.test(answer.text.trim())
/** 이 카드를 띄우지 않고 그 답으로 이어 가도 되는지. */
const settles = ({ card, answer }) => (answer.from === 'decision' ? namesTarget(card)
  : lasting(card, answer) && offered(card, answer) && ((answer.from ?? 'here') === 'here' || sameCard(card, answer)))
/** 글자까지 같은 카드에 이미 고른 답. 그 뒤의 말이나 카드, 결정에서 같은 대상을 다시 꺼냈으면 바뀌었을 수 있어 정하지 않는다. */
function chosen(card, told) {
  const at = told.findIndex(entry => sameCard(card, entry))
  if (at < 0 || !settles({ card, answer: told[at] })) return null
  return told.slice(0, at).some(later => speaksOf(card, shown(later))) ? null : told[at]
}
const judged = found => found.map(one => (one.answer ? { ...one, settled: settles(one) } : one))

const ASK_ME = /물어\s*(?:봐|보(?!지\s*(?:말|마|않)))|질문해\s*(?:줘|주세요)|카드(?:로|를)?\s*(?:띄워|보여)|(?:내가|제가|직접)\s*(?:고를|정할|결정할|볼)|(?:고를|골라\s*줄)게|\bask me\b/iu
/** 답한 뒤에 물어보라고 한 말. 글자로만 찾을 때는 무엇을 두고 한 말인지 가리지 못하므로 답이 없다고 본다. */
const wantsAsking = (answer, said) => said.some(({ at, text, asked }) => !asked && (at ?? '') > (answer.at ?? '') && ASK_ME.test(text))

/** 결정 모델에 보낼 후보. 이 대화에서 요즘 한 말과 다른 대화가 요즘 받은 답은 그대로, 더 앞의 것과 결정은 물음과 가까운 것만 넣어 오래된 것부터 놓는다. '미니맵'을 '작은 지도'라고 물으면 겹치는 낱말이 없다. */
export function candidates(cards, { said = [], elsewhere = [], decisions = [] }) {
  const query = cards.flatMap(({ lead = '', question, options }) => [lead, question, ...options]).join('\n')
  const picked = new Set([...said.slice(0, MOST.recent), ...closest(said, query, MOST.near),
    ...elsewhere.slice(0, MOST.lately), ...closest(elsewhere, query, MOST.elsewhere), ...closest(decisions, query, MOST.decisions)])
  return { query, entries: [...picked].sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? -1 : (a.at ?? '') > (b.at ?? '') ? 1 : 0)) }
}

/**
 * 물음마다 { answer: 답이 든 말, settled: 그 답으로 카드를 막아도 되는지 } 또는 { waiting: 같은 것을 묻고 있는 카드 } 또는 { leave: true }(허락을 묻는 카드), 없으면 {}.
 * cards는 { question, options, before, lead }이다. before는 물음과 한 문단에서, lead는 문단을 넘어서라도 바로 앞에 쓴 글이다. 글자로 찾을 때는 before만 본다.
 * said, elsewhere, decisions는 나중 것부터의 { at, text, asked?, from }이고 waiting은 { at, question, options }이다.
 */
export async function askedBefore({ cards, said = [], elsewhere = [], decisions = [], waiting = [], decider, until, now = Date.now() }) {
  const asked = cards.slice(0, MOST.cards).filter(({ question }) => !containsSecret(question)), told = newest(said, elsewhere, decisions)
  const found = asked.map(card => {
    if (asksLeave(card)) return { card, leave: true }
    const answer = stated(card, told) ?? chosen(card, told)
    return { card, ...(answer && !wantsAsking(answer, said) && { answer }) }
  })
  const open = found.filter(one => !one.leave && !one.answer)
  if (!open.length) return judged(found)
  const { query, entries } = candidates(open.map(one => one.card), { said, elsewhere, decisions })
  const boards = waiting.slice(0, MOST.waiting)
  const read = (entries.length || boards.length) && await decider?.askedBefore({
    at: new Date(now).toISOString(), until,
    cards: open.map(({ card }) => ({ question: [card.lead, card.question].filter(Boolean).join(' ').slice(-MOST.question), options: card.options.slice(0, MOST.options).map(option => option.slice(0, 200)) })),
    said: entries.map(entry => ({ ...(entry.at && { at: entry.at }), from: entry.from ?? 'here',
      ...((entry.asked ?? entry.quote) && { asked: excerpt(entry.asked ?? entry.quote, query, 300) }), text: excerpt(entry.text, query, MOST.text) })),
    waiting: boards.map(board => ({ question: board.question.slice(0, MOST.question), options: (board.options ?? []).slice(0, MOST.options).map(option => option.slice(0, 200)) })),
  })
  const spoken = !read && newest(said, elsewhere)
  // 대상이 없는 물음은 글자가 같아도 같은 것을 물었다고 볼 수 없다.
  const sameWords = card => (namesTarget(card) ? spoken : spoken.filter(entry => !entry.asked))
  for (const [i, one] of open.entries()) {
    const row = read?.[i]
    if (row) {
      if (row.permission > SURE.permission) one.leave = true
      else if (entries[row.said] && row.probability >= SURE.answer && row.settled >= SURE.settled) one.answer = entries[row.said]
      else if (boards[row.waiting] && row.same >= SURE.same) one.waiting = boards[row.waiting]
    } else {
      const list = sameWords(one.card), answer = list[spokenAnswer(one.card, list)?.at]
      if (answer && !wantsAsking(answer, said)) one.answer = answer
      else if (namesTarget(one.card)) one.waiting = boards.find(board => flat(board.question) === flat(one.card.question))
    }
  }
  return judged(found)
}
