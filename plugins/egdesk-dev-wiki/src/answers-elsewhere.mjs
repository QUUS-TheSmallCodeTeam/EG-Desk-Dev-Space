// 사용자가 요즘 같은 프로젝트의 다른 대화에서 카드로 고른 답 가운데, 지금 맡은 일과 이어지는 것을 일을 시작하는 글에 한두 줄 붙인다.
// 카드가 뜬 뒤에 알려 주면 늦다. AI가 묻기 전에 알아야 사용자가 같은 것을 또 고르지 않는다.
// 결정 모델이 켜져 있으면 위키 쪽을 고르는 물음에 후보로 함께 보내고, 꺼졌거나 늦으면 물음의 대상이 맡은 말에 나오는 것만 고른다.
import { createHash } from 'node:crypto'
import { asksLeave, lasting } from './asked-before.mjs'
import { findRepo } from './readers.mjs'
import { cleanText } from './sanitizer.mjs'
import { belongsTo } from './spoken-answer.mjs'
import { cardsElsewhere } from './t3-question-cards.mjs'

const MOST = { candidates: 12, lines: 2 }
const UNDECIDED = /^(?:나중에|취소|보류|건너뛰|아직|모르|글쎄|상관\s*없|알아서|later|skip|cancel|not now)/iu
const flat = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** 요즘 고른 답을 위키 쪽과 같은 모양으로. 나중 것부터다. 허락, 대상 없는 물음, 그때의 상태나 차례만 가리키는 답은 뜻이 옮겨지지 않아 뺀다. */
export function answersElsewhere({ env, delivery, channel, root }, now = Date.now()) {
  if (!delivery.recording) return []
  const seen = new Set()
  return cardsElsewhere(env, { session: delivery.sessionId, channel, repo: findRepo(root), now }).flatMap(one => {
    const card = { question: one.asked, options: one.options }, same = flat(one.asked)
    if (seen.has(same)) return []
    seen.add(same)
    if (asksLeave(card) || !lasting(card, one) || UNDECIDED.test(one.text)) return []
    return [{ id: 'answer/' + createHash('sha256').update([one.at, one.asked, one.text].join('\n')).digest('hex').slice(0, 16), card, answer: one,
      title: `사용자가 다른 대화에서 답한 물음: ${one.asked}`, readWhen: '이 물음의 대상을 만지거나 정할 때', summary: one.text, body: `AI의 물음: ${one.asked}\n사용자의 답: ${one.text}`, aliases: [] }]
  }).slice(0, MOST.candidates)
}

/** 이어지는 것. ids는 결정 모델이 고른 쪽의 이름들이고, 모델에 묻지 않았으면 없다. */
export const relatedAnswers = (answers, { ids, text }) => answers.filter(one => (ids ? ids.includes(one.id) : belongsTo(one.card, text))).slice(0, MOST.lines)

const quoted = (text, max) => { const line = cleanText(text, max, { singleLine: true }); return `“${line}${line.length < max ? '' : '…'}”` }
/** 붙일 글. 같은 답은 한 대화에 한 번만 붙인다. */
export function answersNote({ delivery }, related) {
  const lines = related.filter(one => delivery.once('choice:answer:' + one.id)).map(({ answer }) => {
    const day = new Date(answer.at)
    return `- ${day.getMonth() + 1}/${day.getDate()} 다른 대화${answer.title ? ` 「${answer.title}」` : ''}에서 ${quoted(answer.asked, 160)}에 고른 답: ${quoted(answer.text, 200)}`
  })
  return lines.length ? ['사용자가 요즘 다른 대화의 카드에서 이미 답한 것입니다. 이 일에도 맞으면 다시 묻지 말고 따르세요.', ...lines].join('\n') : ''
}
