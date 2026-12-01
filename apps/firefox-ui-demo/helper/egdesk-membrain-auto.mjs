import { choiceQuestion, compactText, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// MemBrain records on its own (round l/m follow-up, flag EGDESK_MEMBRAIN_AUTO, default off).
// The person gives quality feedback by talking; nobody configures or confirms anything. When MemBrain's proposal comes out, the same
// confirm path (job, hash check, change log, revert) runs without a click and the screen shows one quiet receipt line.
// The next messages (3 at most) may cancel or correct the record: the decision model answers one question; no word list decides.

// Every new person-facing sentence of this flow (one place; not approved yet). Neither depends on a last syllable.
export const MEMBRAIN_AUTO_TEXT = Object.freeze({
  recorded: summary => `온톨로지에 기록했어요: ${summary}`,
  reverted: '방금 기록을 되돌렸어요',
  undone: summary => `기록을 되돌렸어요: ${summary}`, // the receipt of an earlier record that was reverted (shown again under its own answer)
})

export const AUTO_CORRECTION_TURNS = 3
export const AUTO_TEXT_CHARS = 200
export const AUTO_CANCEL = 'cancel'
export const AUTO_CORRECT = 'correct'
export const AUTO_KEEP = 'keep'
export const AUTO_CORRECTION_QUESTION = 'The assistant has just recorded the item shown under "Recorded just now" into the person\'s knowledge base. Is the Message telling the assistant to undo that record (cancel), to fix it because it is wrong, for example about the wrong thing or with wrong content (correct), or is it about something else, so the record stays (keep)? Judge only from the Message and the record; a message that merely goes on talking is keep.'
const OPTIONS = [
  { value: AUTO_CANCEL, description: 'The Message asks to undo or forget what was just recorded.' },
  { value: AUTO_CORRECT, description: 'The Message says what was just recorded is wrong (wrong thing or wrong content) and should be redone.' },
  { value: AUTO_KEEP, description: 'The Message is about something else, or goes on without questioning the record.' },
]

/** Short line for the receipt: the thing's name, with a clip of the text for a fact; a new thing has only the clip. */
export function autoSummary({ title, kind, message } = {}) {
  const name = compactText(title, 40)
  const clip = compactText(message, 40)
  if (name && kind !== 'fact') return name
  if (name) return clip ? `${name} (${clip})` : name
  return clip || '새 기록'
}

/** The record as the decision model reads it: the subject's name and the first 200 characters of the recorded text. */
export function recordedInput({ title, message } = {}) {
  return `Recorded just now:\n- Subject: ${compactText(title, 80) || '(a new thing)'}\n- Text: ${compactText(message, AUTO_TEXT_CHARS)}`
}

/**
 * askCorrection({ record, message, client, thresholds?, timeoutMs?, signal? }) → { status: 'cancel'|'correct'|'keep'|'uncertain'|'fallback', receipt? }
 * One choice question (membrain_correction). An unsure, unreadable or failed answer is never an action.
 */
export async function askCorrection({ record, message, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client) return { status: 'fallback', reason: 'not_configured' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: `${recordedInput(record)}\n\nMessage:\n${String(message || '').trim()}`, questions: [choiceQuestion('membrain_correction', AUTO_CORRECTION_QUESTION, OPTIONS)], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const read = readChoice(result?.answers, 'membrain_correction', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.correction', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  return { status: [AUTO_CANCEL, AUTO_CORRECT].includes(read.value) ? read.value : AUTO_KEEP, receipt }
}
