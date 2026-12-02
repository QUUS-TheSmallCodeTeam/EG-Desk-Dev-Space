// Developer-only QA log of the talk judgments (round p, lane TALKQA). Flag EGDESK_TALK_JUDGMENT_LOG=on, default off. It is not a capability and is in no bundle.
// With it on the bridge hands every talk flow a `log` callback, and each judgment writes ONE stderr line: `[qa-talk] ` + JSON with these closed fields only:
// useCase (the flow's own name), value (the option the decision model picked), confidence, state (accepted, uncertain, ...) and ms (how long the decision call took).
// Never the message, a Board name, a card name, a memo text or any other free text. Off: no callback exists and nothing is wrapped.
export const QA_TALK_LOG_FLAG = 'EGDESK_TALK_JUDGMENT_LOG'
export const QA_TALK_LOG_PREFIX = '[qa-talk] '
export const QA_TALK_LOG_KEYS = Object.freeze(['useCase', 'value', 'confidence', 'state', 'ms'])

export const qaTalkLogOn = (env = process.env) => env?.[QA_TALK_LOG_FLAG] === 'on'

const closedWord = (value, max = 48) => (typeof value === 'string' && value.length <= max && /^[A-Za-z0-9_.:-]+$/.test(value) ? value : null)
const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** One log line (no line break) for a judgment receipt, or null. Only the five closed fields; anything else of the receipt is dropped. */
export function qaTalkLogLine(receipt) {
  if (!receipt || typeof receipt !== 'object') return null
  const value = typeof receipt.value === 'number' && Number.isFinite(receipt.value) ? receipt.value : closedWord(receipt.value)
  const row = { useCase: closedWord(receipt.useCase), value, confidence: number(receipt.confidence), state: closedWord(receipt.state), ms: number(receipt.usage?.ms) }
  return QA_TALK_LOG_PREFIX + JSON.stringify(row)
}

/** The callback given to the talk flows: one stderr line per judgment, never throws. */
export function createQaTalkLog({ write = line => process.stderr.write(`${line}\n`) } = {}) {
  return receipt => { try { const line = qaTalkLogLine(receipt); if (line) write(line) } catch { /* log only */ } }
}

/** Wraps a Decision client so each answer carries the duration of the call as usage.ms (the receipt keeps result.usage, the log reads ms from it). The request and the answer are otherwise untouched. */
export function qaTimedClient(client, { now = Date.now } = {}) {
  return Object.create(client, { decide: { enumerable: true, value: async request => {
    const start = now()
    const result = await client.decide(request)
    if (!result || typeof result !== 'object') return result
    return { ...result, usage: { ...(result.usage && typeof result.usage === 'object' ? result.usage : {}), ms: Math.max(0, now() - start) } }
  } } })
}
