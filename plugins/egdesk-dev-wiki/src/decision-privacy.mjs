import { containsSecret, scrubPersonal } from './sanitizer.mjs'

const identityNumber = /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?[1-8]\d{6}(?!\d)/u
export const privateDecisionText = value => typeof value === 'string' && (containsSecret(value) || identityNumber.test(value))

/** Apply the privacy check before the loopback relay sees the request.
 * The relay independently checks and masks whatever it receives. */
export function decisionWire(body) {
  if ([body.work, ...(body.works ?? []), body.latestMessage, ...(body.pieces ?? []).map(piece => piece.text),
    ...(body.paragraphs ?? []), ...(body.rules ?? []),
    ...(body.cards ?? []).flatMap(({ question, options }) => [question, ...options])].some(privateDecisionText)) return null
  const older = value => !value || privateDecisionText(value) ? '' : scrubPersonal(value)
  const result = { ...body }
  for (const key of ['previousAnswer', 'replyingTo']) if (typeof result[key] === 'string') result[key] = older(result[key])
  if (Array.isArray(result.earlierMessages)) result.earlierMessages = result.earlierMessages.map(older).filter(Boolean)
  // 주제를 잇는 답은 자리 번호로 돌아오므로 뺀 말의 자리도 남긴다.
  if (Array.isArray(result.topicMessages)) result.topicMessages = result.topicMessages.map(older)
  for (const key of ['works', 'paragraphs', 'rules']) if (Array.isArray(result[key])) result[key] = result[key].map(scrubPersonal)
  if (Array.isArray(result.replies)) result.replies = result.replies.flatMap(({ quote, reply }) => {
    const safe = older(reply)
    return safe ? [{ quote: older(quote), reply: safe }] : []
  })
  // 답은 자리 번호로 돌아온다. 뺀 말도 자리는 남긴다.
  if (Array.isArray(result.cards)) result.cards = result.cards.map(({ question, options }) => ({ question: scrubPersonal(question), options: options.map(scrubPersonal) }))
  if (Array.isArray(result.said)) result.said = result.said.map(item => ({ ...item, ...(item.asked && { asked: older(item.asked) }), text: older(item.text) }))
  if (Array.isArray(result.waiting)) result.waiting = result.waiting.map(({ question, options }) => ({ question: older(question), options: options.map(older).filter(Boolean) }))
  for (const key of ['work', 'latestMessage']) if (typeof result[key] === 'string') result[key] = scrubPersonal(result[key])
  if (result.pieces) result.pieces = result.pieces.map(piece => ({ ...piece, text: scrubPersonal(piece.text) }))
  if (result.pages?.some(page => privateDecisionText(page.text))) return null
  if (result.pages) result.pages = result.pages.map(page => ({ ...page, text: scrubPersonal(page.text) }))
  return Buffer.from(JSON.stringify(result))
}
