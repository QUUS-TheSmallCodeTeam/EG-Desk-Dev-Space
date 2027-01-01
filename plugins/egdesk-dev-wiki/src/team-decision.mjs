import { askDecision } from './bridge-client.mjs'
import { privateDecisionText } from './decision-privacy.mjs'
import { scrubPersonal } from './sanitizer.mjs'

const DISPATCH_MS = 580
const WAKE_MS = 2200
const PROTECTED = /(?:(?:\b|_)(?:password|passwd|secret|token|api[_-]?key|credential|authorization)(?:\b|_)\s*(?:[:=]|\s)|\b(?:ssh|postgres(?:ql)?|mysql|redis):\/\/|~\/|(?:^|[\s"'=])\/(?:private|tmp|var|Volumes|mnt)\/|(?:^|[^\d])(?:\+\d{1,3}[ .-]?)?\d{2,4}[ .-]\d{3,4}[ .-]\d{4}(?!\d)|(?:성명|이름|주소|연락처|계좌번호|여권번호|생년월일)\s*[:：]|[가-힣]{2,4}\s+(?:님|씨)(?:[\s,.!?]|$))/iu
export const teamPrivateText = text => typeof text !== 'string' || !text.isWellFormed() ||
  privateDecisionText(text) || scrubPersonal(text) !== text || PROTECTED.test(text) || /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\t\n\r]/gu, ''))

const commandPages = [
  { id: 'merge', text: 'This executable operation changes the shared main Git branch by merging a pull request or pushing to main.' },
  { id: 'deploy', text: 'This executable operation deploys the public production application or changes live runtime configuration.' },
  { id: 'db', text: 'This executable operation changes the production database schema or data. Local, testing and staging are excluded.' },
  { id: 'both', text: 'This operation deploys or merges to production main and also changes the production database.' },
]

const wakePages = [
  { id: 'request', text: 'Wake the receiving conversation because the sender directly asks the recipient to answer a question or do something. A reported or quoted request does not count.' },
  { id: 'urgent', text: 'Wake the receiving conversation because it must act on an incident now or a result the recipient has been waiting for is ready and unblocks its work.' },
]

async function pick(env, latestMessage, pages, timeoutMs) {
  if (env.EGDESK_DEV_WIKI_TEAM_DECISION === 'off' || teamPrivateText(latestMessage)) return null
  const answer = await askDecision(env, { v: 1, stage: 'body', timeoutMs, latestMessage, pages }, { timeoutMs, signal: AbortSignal.timeout(timeoutMs) })
  const values = answer.ok && answer.picks.length === 1 && answer.picks[0]
  return values && pages.length === Object.keys(values.pages).length &&
    pages.every(page => Number.isFinite(values.pages[page.id])) ? values : null
}

export function commandScores(env, text, timeoutMs = DISPATCH_MS) {
  return pick(env, text, commandPages, timeoutMs)
}

export function commandChoice(scores) {
  if (!scores) return []
  const { merge, deploy, db, both } = scores.pages
  const intents = []
  if (merge + deploy + both >= 0.65) intents.push({ kind: merge > deploy + both ? 'merge' : 'deploy', resource: 'main' })
  if (db + both >= 0.65) intents.push({ kind: 'database', resource: 'db' })
  return intents
}

export function wakeScores(env, text) {
  return pick(env, text, wakePages, WAKE_MS)
}

export function wakeChoice(scores) {
  if (!scores) return true
  return scores.pages.request >= 0.43 || scores.pages.urgent >= 0.49
}
