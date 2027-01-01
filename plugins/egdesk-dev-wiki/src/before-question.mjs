// 질문 카드가 뜨기 직전에 본다. 사용자가 이 대화에서 이미 답했거나 위키에 정해 둔 물음이면 카드 대신 그 답을 AI에게 한 번 돌려준다.
// 다른 대화에서 답한 것은 물음과 보기가 글자까지 같을 때만 돌려주고, 그 밖의 답과 다른 대화가 같은 것을 묻고 있는 것은 카드를 막지 않고 글로만 알린다.
// 같은 물음을 다시 부르면 AI가 읽고도 물어야 한다고 본 것이므로 그냥 지나간다. 물음과 답의 원문은 저장하지 않고 지문만 남긴다.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { askedBefore, asksLeave, excerpt } from './asked-before.mjs'
import { knownQuestionNote } from './completion-review.mjs'
import { spokenHistory } from './conversation.mjs'
import { decidedByUser } from './formatter.mjs'
import { findRepo } from './readers.mjs'
import { cleanText } from './sanitizer.mjs'
import { t3Answers } from './t3-question-cards.mjs'
import { teamDirectory } from './team-connection.mjs'
import { talkFile, talkFolder } from './team-later.mjs'

const REREAD = 30 * 60_000 // 같은 답을 이만큼 안에 돌려줬으면 말만 바꿔 다시 묻는 것으로 본다.
const RETURNED = 'choice:returned:'

const keyOf = (...parts) => RETURNED + createHash('sha256').update(parts.filter(Boolean).join('\n').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')).digest('hex')
const sourceOf = ({ answer, waiting }) => (answer ? keyOf(answer.at, answer.id, answer.asked, answer.text) : keyOf(waiting.thread, waiting.request))
const quoted = (text, max) => { const line = cleanText(text, max, { singleLine: true }); return `“${line}${line.length < max ? '' : '…'}”` }
function when(at) {
  const day = new Date(at ?? NaN)
  return Number.isNaN(day.getTime()) ? '' : `${day.getMonth() + 1}/${day.getDate()} ${[day.getHours(), day.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')}`
}
const elsewhere = title => (title ? `다른 대화 「${title}」` : '다른 대화')

/** 쪽에 적힌 결정만 준다. 범위와 까닭, 근거, 읽을 때는 정한 것이 아니다. */
function decidedText({ summary, body }) {
  const end = body.lastIndexOf('\n까닭: ')
  return (end < 0 ? body : body.slice(0, end)).replace(/^지시 범위: [^\n]*\n/u, '').trim() || summary
}
/** 정정이 달린 쪽은 그 정정으로 본다. */
function current(pages) {
  const corrected = new Set(pages.filter(page => page.correctionState === 'pending').map(page => page.corrects))
  return pages.filter(page => !corrected.has(page.id))
}
/** 위키에 남은 사람의 결정. */
const decisionsIn = pages => current(pages).filter(decidedByUser)
  .map(page => ({ at: page.laterSaidAt ?? page.saidAt, text: `${page.title}. ${decidedText(page)}`, readWhen: page.readWhen, from: 'decision', id: page.id }))

/** 사용자가 이미 답한 것. T3 대화는 T3의 기록에서, 그 밖의 대화는 엔진이 남긴 이 대화의 기록(file)에서 읽는다. */
export function answersSoFar({ env, delivery, channel, root }, { pages, file, now }) {
  const t3 = t3Answers(env, { session: delivery.sessionId, channel, repo: findRepo(root), now })
  return { said: spokenHistory(t3 ? undefined : file, { env }), elsewhere: [], waiting: [], ...t3, decisions: decisionsIn(pages) }
}

/** 사용자가 언제 어디서 무엇이라고 답했는지, 또는 어느 대화가 언제부터 묻고 있는지. */
export function sourceLine({ card, answer, waiting }) {
  if (waiting) return `${waiting.here ? '이 대화의 다른 카드가' : elsewhere(waiting.title) + '가'} ${when(waiting.at)}부터 묻고 있음: ${quoted(waiting.question, 160)}`
  const { at, text, asked, from, title, id } = answer
  const words = quoted(excerpt(text, [card.question, ...card.options].join('\n'), 280), 300)
  if (from === 'decision') return `사용자가 정해 둔 것 (${[when(at), `위키 [${id}]`].filter(Boolean).join(', ')}): ${words}`
  const place = from === 'card' ? elsewhere(title) : from === 'assigner' ? '이 일을 맡긴 대화' : '이 대화'
  return `사용자의 답 (${[when(at), place].filter(Boolean).join(', ')}${asked ? `, AI가 ${quoted(asked, 120)}라고 물은 카드` : ''}): ${words}`
}
const lines = found => found.map(one => `- AI의 물음: ${quoted(one.card.question, 160)}\n  ${sourceLine(one)}`)

const FROM_ELSEWHERE = '다른 대화에서 한 답은 이 일을 두고 한 말이 아닐 수 있습니다.'
const fromElsewhere = found => found.some(one => ['card', 'assigner'].includes(one.answer?.from))
const returnNote = found => [
  '이 질문 카드는 사용자에게 띄우지 않았습니다. 사용자가 이미 답한 물음입니다. 고장이나 거절이 아닙니다.', ...lines(found),
  fromElsewhere(found) && FROM_ELSEWHERE,
  '사용자의 답대로 이어서 하세요. 묻는 것이 다르거나 그 뒤로 사정이 달라졌으면 같은 카드를 한 번 더 부르세요. 그때는 그대로 뜹니다.',
].filter(Boolean).join('\n')
const besideNote = found => [
  found.some(one => one.answer) ? '이 카드의 물음 가운데 사용자가 이미 답한 것이 있습니다. 카드에서 방금 받은 답과 다르면 방금 받은 답을 따르세요.' : '사용자가 같은 것을 묻는 카드를 하나 더 보고 있습니다.',
  ...lines(found),
  fromElsewhere(found) && FROM_ELSEWHERE,
].filter(Boolean).join('\n')

const markFile = ({ env, delivery }) => talkFile(teamDirectory(env), 'asked', delivery.sessionId + '\n' + delivery.agentKey)
/** 돌려줬다고 적는다. 다른 훅이 위키 색인에 오래 쓰고 있으면 대화마다의 작은 파일에 적는다. 어디에도 적지 못했으면 false다. */
function remember(context, keys, rev) {
  const { store, delivery, env } = context
  try {
    store.deliver({ sessionId: delivery.sessionId, agentKey: delivery.agentKey, items: keys.map(key => ({ key, rev })) })
    return true
  } catch { /* 색인이 잠겨 있다. */ }
  try {
    talkFolder(teamDirectory(env))
    fs.appendFileSync(markFile(context), keys.map(key => JSON.stringify([key, rev]) + '\n').join(''), { mode: 0o600 })
    return true
  } catch { return false }
}
function remembered(context, now) {
  const { store, delivery } = context
  const rows = store.deliveries(delivery.sessionId, delivery.agentKey).filter(({ key }) => key.startsWith(RETURNED)).map(({ key, rev }) => [key, rev])
  try {
    rows.push(...fs.readFileSync(markFile(context), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(([, rev]) => now - rev < REREAD))
  } catch { /* 색인에 적은 대화에는 이 파일이 없다. */ }
  return new Map(rows.sort((a, b) => a[1] - b[1]))
}

/**
 * 질문 카드를 띄우기 직전에 할 말. returned면 카드 대신 돌려주고, 아니면 카드는 뜨고 글만 붙는다.
 * whole은 카드의 물음을 빠짐없이 읽었다는 뜻이고, file과 history는 T3 밖의 대화에서 이 대화의 것으로 확인된 기록이다.
 */
export async function beforeCard(context, { questions, whole, file, history, decider, until, now = Date.now() }) {
  const pages = context.store.listPages()
  const known = answersSoFar(context, { pages, file, now })
  const told = remembered(context, now)
  const heard = Math.max(0, ...[known.said[0], known.elsewhere[0]].map(one => Date.parse(one?.at) || 0))
  if (questions.some(({ question }) => told.get(keyOf(question)) >= heard)) return { text: '' }
  const found = await askedBefore({ cards: questions, ...known, decider, until, now })
  const covered = found.filter(one => one.answer || one.waiting)
  const fresh = covered.filter(one => !(now - told.get(sourceOf(one)) < REREAD))
  if (fresh.length) {
    const settled = whole && covered.filter(one => one.settled).length === questions.length
    // 돌려줬다고 적지 못했으면 같은 카드를 다시 부를 때 띄울 수 없다. 카드를 막지 않고 글만 붙인다.
    const returned = remember(context, [...(settled ? questions.map(({ question }) => keyOf(question)) : []), ...(settled ? covered : fresh).map(sourceOf)], now) && settled
    return returned ? { returned, text: returnNote(covered) } : { text: besideNote(fresh) }
  }
  if (covered.length) return { text: '' }
  return { text: knownQuestionNote(questions.filter(card => !asksLeave(card)), { ...history,
    pages: current(pages).filter(page => !page.provenance?.directive && !page.corrects && (decidedByUser(page) || page.kind === 'rule')).map(page => ({ ...page, body: decidedText(page) })) }) }
}

/** 답을 끝내며 되물은 것(asks) 가운데 사용자가 이미 답한 것. known에 누가 언제 무엇이라고 답했는지가 든다. */
export async function askedAgain(context, asks, { file, decider, until, now = Date.now() }) {
  const cards = new Map(asks.slice(-4).map(ask => [{ question: ask.question, before: ask.before, lead: ask.lead, options: [] }, ask]))
  const found = await askedBefore({ cards: [...cards.keys()], ...answersSoFar(context, { pages: context.store.listPages(), file, now }), waiting: [], decider, until, now })
  return found.filter(one => one.answer).map(one => ({ ...cards.get(one.card), known: sourceLine(one) }))
}
