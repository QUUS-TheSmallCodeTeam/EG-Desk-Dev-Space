import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// The person gives quality feedback by talking; nobody configures (flag EGDESK_CHAT_SETTINGS_BY_TALK, default off).
// After a human message's answer is finished, the decision model answers one question: does the message ask this conversation to answer
// more carefully or faster (reasoning effort)? Sure enough: the conversation's effort moves one step (the same value range the AI settings
// panel offers) and one quiet receipt line sits under the answer. The model is never changed by talk (cost). No word list decides.

// Every new person-facing sentence of this flow (one place; not approved yet).
export const CHAT_SETTINGS_TALK_TEXT = Object.freeze({
  more: '이 대화는 더 꼼꼼하게 답하도록 바꿨습니다',
  faster: '이 대화는 더 빠르게 답하도록 바꿨습니다',
})

export const SETTINGS_MORE = 'more_careful'
export const SETTINGS_FASTER = 'faster'
export const SETTINGS_NONE = 'none'
export const SETTINGS_QUESTION = 'Does the Message ask the assistant to change HOW CAREFULLY or HOW FAST it answers in this conversation from now on (its reasoning effort), for example to be more thorough and careful (more_careful) or to answer quicker and lighter (faster)? Answer none when the Message is about anything else, including a request to be careful or quick only about one specific thing in the content, a topic, or a question about the settings. Current Settings are given only so you know what exists.'
const OPTIONS = [
  { value: SETTINGS_MORE, description: 'The Message asks for more thorough, careful, deeper answers in this conversation.' },
  { value: SETTINGS_FASTER, description: 'The Message asks for quicker, lighter answers in this conversation.' },
  { value: SETTINGS_NONE, description: 'The Message is about something else.' },
]
const ID = /^[A-Za-z0-9._:-]{1,64}$/

/** The effort one step up or down the offered list ('same' at the end of the range or when the current value is not on the list). */
export function stepEffort({ levels, current, direction } = {}) {
  if (!Array.isArray(levels) || !levels.every(v => typeof v === 'string' && ID.test(v)) || new Set(levels).size !== levels.length) return { effort: null, edge: false }
  const at = levels.indexOf(current)
  if (at < 0) return { effort: null, edge: false }
  const next = at + (direction === 'up' ? 1 : -1)
  return next < 0 || next >= levels.length ? { effort: current, edge: true } : { effort: levels[next], edge: false }
}

/** The question's input: the person's message and the current setting only (engine name, current effort, offered levels). */
export function settingsInput({ message, engine, effort, levels } = {}) {
  return `Current Settings:\n- Engine: ${engine}\n- Effort: ${effort}\n- Offered efforts (low to high): ${levels.join(', ')}\n\nMessage:\n${String(message).trim()}`
}

/**
 * askSettingsIntent({ message, engine, effort, levels, client, thresholds?, timeoutMs?, signal? })
 *  → { status: 'raise'|'lower'|'none'|'uncertain'|'fallback', effort?, edge?, receiptText?, receipt? }
 * One choice question (chat_settings_intent). Unsure, unreadable or failed answers never change anything.
 */
export async function askSettingsIntent({ message, engine, effort, levels, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client) return { status: 'fallback', reason: 'not_configured' }
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text || text.length > 4000 || !ID.test(String(engine)) || !Array.isArray(levels) || levels.length < 2 || levels.length > 8 || !levels.includes(effort)
    || stepEffort({ levels, current: effort, direction: 'up' }).effort === null) return { status: 'none', reason: 'invalid_input' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: settingsInput({ message: text, engine, effort, levels }), questions: [choiceQuestion('chat_settings_intent', SETTINGS_QUESTION, OPTIONS)], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const read = readChoice(result?.answers, 'chat_settings_intent', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.settings_intent', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  if (read.value !== SETTINGS_MORE && read.value !== SETTINGS_FASTER) return { status: 'none', receipt }
  const up = read.value === SETTINGS_MORE
  const step = stepEffort({ levels, current: effort, direction: up ? 'up' : 'down' })
  // At the end of the range nothing changes and nothing is said.
  if (step.edge) return { status: 'none', edge: true, effort, receipt }
  return { status: up ? 'raise' : 'lower', effort: step.effort, receiptText: up ? CHAT_SETTINGS_TALK_TEXT.more : CHAT_SETTINGS_TALK_TEXT.faster, receipt }
}

/** The persisted receipts of one conversation: [{ runId, answerId, effort, text }] (empty without a store). */
export function listSettingsReceipts({ store, conversationId } = {}) {
  try { const s = typeof store === 'function' ? store() : store; const rows = s?.listSettingsTalk?.(conversationId); return Array.isArray(rows) ? rows.map(r => ({ runId: r.runId, answerId: r.answerId ?? null, effort: r.effort, text: r.text })) : [] } catch { return [] }
}

/** Once per turn: the first answer is applied, a repeat (reload) only shows the same receipt. */
export function createSettingsTalk({ enabled = () => false, client, thresholds, log, store = null, now = Date.now } = {}) {
  const seen = new Map()
  const target = () => { try { return typeof store === 'function' ? store() : store } catch { return null } }
  return {
    receipts: conversationId => (enabled() ? listSettingsReceipts({ store: target, conversationId }) : []),
    async intent(body) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const key = typeof body?.turn?.conversationId === 'string' && typeof body?.turn?.runId === 'string' ? `${body.turn.conversationId}/${body.turn.runId}` : null
      if (!key) return { status: 'none', reason: 'invalid_input' }
      if (seen.has(key)) { const old = seen.get(key); return { ...old, apply: false } }
      // The same record outlives a reload and a bridge restart: a turn that already changed the effort is never changed twice.
      const kept = (() => { try { return target()?.listSettingsTalk?.(body.turn.conversationId)?.find(row => row.runId === body.turn.runId) ?? null } catch { return null } })()
      if (kept) return { status: kept.text === CHAT_SETTINGS_TALK_TEXT.faster ? 'lower' : 'raise', effort: kept.effort, receiptText: kept.text, apply: false }
      const result = await askSettingsIntent({ ...body, client, thresholds: typeof thresholds === 'function' ? thresholds() : thresholds })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (pub.status === 'fallback' || pub.status === 'uncertain') return { status: 'none' }
      const out = { status: pub.status, ...(pub.effort ? { effort: pub.effort } : {}), ...(pub.receiptText ? { receiptText: pub.receiptText } : {}) }
      if (out.status === 'raise' || out.status === 'lower') { try { target()?.recordSettingsTalk?.({ conversationId: body.turn.conversationId, runId: body.turn.runId, answerId: typeof body.turn.answerId === 'string' ? body.turn.answerId : null, effort: out.effort, text: out.receiptText, ts: now() }) } catch { /* the line still shows live */ } }
      seen.set(key, out); if (seen.size > 200) seen.delete(seen.keys().next().value)
      return { ...out, apply: out.status === 'raise' || out.status === 'lower' }
    },
  }
}
