import { createHash } from 'node:crypto'
import { DECISION_LIMITS } from './egdesk-decision-client.mjs'

// Shared builders and readers for decision questions. The rules here are the
// ones every EG-Desk decision follows:
// - Option values are short, human-readable and unique (the model reads the
//   value and description as part of the prompt; opaque ids read worse).
//   Callers keep their own map from option value back to the item.
// - A refusal, missing or invalid answer reads as 'unknown', never as 'no'.
// - Thresholds are placeholders until advisory-mode logs calibrate them.

export const DEFAULT_DECISION_THRESHOLDS = Object.freeze({
  relevant: 0.5, // attach a context item
  relevantStrict: 0.8, // attach a planned or hypothetical item to a present-tense question
  choice: 0.75, // act on a choice answer (its confidence)
  margin: 0.2, // top-1 minus top-2 probability before acting
  done: 0.85, // the browsing goal is reached
  pageState: 0.7, // route on a page state
  transition: 0.80, // propose a timeline transition
  saveBranch: 0.7, // offer to keep a what-if branch
})

export function decisionThresholds(overrides = {}) {
  const out = { ...DEFAULT_DECISION_THRESHOLDS }
  for (const [key, value] of Object.entries(overrides || {})) {
    if (Object.hasOwn(out, key) && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) out[key] = value
  }
  return Object.freeze(out)
}

const safeText = value => {
  if (typeof value === 'string') return value
  if (value == null) return ''
  try { return String(value) } catch { return '' }
}
const probOk = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

export function compactText(value, max) {
  const cap = typeof max === 'number' && Number.isFinite(max) && max > 0 ? Math.floor(max) : 120
  const text = safeText(value).replace(/\s+/g, ' ').trim()
  if (text.length <= cap) return text
  let end = Math.max(1, cap - 1)
  if (end > 0 && end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--
  return `${text.slice(0, end).trimEnd()}…`
}

export function sha256Hex(text) {
  let raw = ''
  if (typeof text === 'string') raw = text
  else { try { raw = String(text) } catch { raw = '' } }
  return createHash('sha256').update(raw).digest('hex')
}

/**
 * uniqueOptions(entries, { maxLabel? }) → [{ value, description, item }]
 * entries: [{ label, description?, item }]. Values are compacted labels made
 * unique with ' (2)', ' (3)' … so the decision model can tell them apart.
 */
export function uniqueOptions(entries, { maxLabel = 120 } = {}) {
  if (!Array.isArray(entries)) return []
  const labelCap = typeof maxLabel === 'number' && Number.isFinite(maxLabel) && maxLabel >= 7 ? Math.floor(maxLabel) : 120
  const used = new Set()
  return entries.map(entry => {
    const row = entry && typeof entry === 'object' ? entry : {}
    const base = compactText(row.label, labelCap - 6) || 'item'
    let value = base
    for (let index = 2; used.has(value); index++) value = `${base} (${index})`
    used.add(value)
    return { value, ...(row.description ? { description: compactText(row.description, 240) } : {}), item: row.item }
  })
}

export function predicateQuestion(name, instructions) {
  return { type: 'predicate', name, instructions }
}

export function choiceQuestion(name, instructions, options) {
  if (!Array.isArray(options) || options.length < DECISION_LIMITS.choicesMin || options.length > DECISION_LIMITS.choicesMax) {
    throw new RangeError(`${name} needs ${DECISION_LIMITS.choicesMin} to ${DECISION_LIMITS.choicesMax} options`)
  }
  return { type: 'choice', name, instructions,
    choices: options.map(option => {
      if (!option || typeof option !== 'object') throw new TypeError(`${name} option must be an object`)
      return { value: option.value, ...(option.description ? { description: option.description } : {}) }
    }) }
}

export function scoreQuestion(name, instructions, levels) {
  if (!Array.isArray(levels) || levels.length < DECISION_LIMITS.levelsMin || levels.length > DECISION_LIMITS.levelsMax) {
    throw new RangeError(`${name} needs ${DECISION_LIMITS.levelsMin} to ${DECISION_LIMITS.levelsMax} levels`)
  }
  return { type: 'score', name, instructions, levels: levels.map(level => {
    if (!level || typeof level !== 'object') throw new TypeError(`${name} level must be an object`)
    return { label: level.label, ...(level.description ? { description: level.description } : {}) }
  }) }
}

// Options from a { value: description } table, in table order.
export function tableOptions(table) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) return []
  return Object.entries(table).map(([value, description]) => ({ value, description }))
}

/**
 * readPredicate(answers, name, threshold) → { state: 'yes'|'no'|'unknown', probability }
 */
export function readPredicate(answers, name, threshold) {
  if (!answers || typeof answers !== 'object' || typeof name !== 'string' || !Object.hasOwn(answers, name)) {
    return { state: 'unknown', probability: null }
  }
  const answer = answers[name]
  if (!answer || typeof answer !== 'object' || answer.type !== 'predicate' || !probOk(answer.probability) || typeof threshold !== 'number' || !Number.isFinite(threshold)) {
    return { state: 'unknown', probability: null }
  }
  return { state: answer.probability >= threshold ? 'yes' : 'no', probability: answer.probability }
}

/**
 * readChoice(answers, name, { minConfidence, minMargin? }) →
 *   { state: 'accepted'|'uncertain'|'unknown', value, confidence, margin, ranked }
 * ranked: the top probabilities (at most 3) for escalation messages.
 * An exact tie between the top two options is uncertain even at zero margin.
 */
export function readChoice(answers, name, { minConfidence, minMargin = 0 } = {}) {
  const unknown = { state: 'unknown', value: null, confidence: null, margin: null, ranked: [] }
  if (!answers || typeof answers !== 'object' || typeof name !== 'string' || !Object.hasOwn(answers, name)) return unknown
  const answer = answers[name]
  if (!answer || typeof answer !== 'object' || answer.type !== 'choice') return unknown
  if (typeof answer.choice !== 'string' || !probOk(answer.confidence) || !Array.isArray(answer.probabilities)) return unknown
  for (const row of answer.probabilities) {
    if (!row || typeof row !== 'object' || typeof row.value !== 'string' || !probOk(row.probability)) return unknown
  }
  const ranked = answer.probabilities.slice(0, 3).map(row => ({ value: row.value, probability: row.probability }))
  const top = answer.probabilities[0]?.probability ?? answer.confidence
  const second = answer.probabilities[1]?.probability ?? 0
  const margin = Math.max(0, top - second)
  const [first, runnerUp] = ranked
  const tiedAtTop = Number.isFinite(runnerUp?.probability) && first?.probability === runnerUp.probability &&
    first.value !== runnerUp.value
  const barsOk = typeof minConfidence === 'number' && Number.isFinite(minConfidence) && typeof minMargin === 'number' && Number.isFinite(minMargin)
  const accepted = barsOk && !tiedAtTop && answer.confidence >= minConfidence && margin >= minMargin
  return { state: accepted ? 'accepted' : 'uncertain', value: answer.choice, confidence: answer.confidence, margin, ranked }
}

// Moved here from egdesk-membrain-create.mjs (round l, L129) so the plan-change judgments can use it without an import cycle; create.mjs re-exports every name.
export const RECENT_MAX = 3
export const RECENT_CHARS = 500
const sliceSurrogateSafe = (text, max) => {
  if (text.length <= max) return text
  let end = max
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1), next = text.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return text.slice(0, end)
}
export function cleanRecent(recent) {
  if (!Array.isArray(recent)) return []
  return recent.filter(item => typeof item === 'string' && item.trim()).map(item => sliceSurrogateSafe(item.trim(), RECENT_CHARS)).slice(-RECENT_MAX)
}
export const RECENT_HEADING = "Earlier messages of the person in this conversation (context only to tell which thing the Message is about; never the thing to record, never the ground for what the Message states; oldest first):"
export const RECENT_ONLY_THIS = ' Judge only the Message itself; the earlier messages are no ground for this answer.'
export const decisionInput = (message, recent) => {
  const earlier = cleanRecent(recent)
  return `Message:\n${safeText(message).trim()}` + (earlier.length ? `\n\n${RECENT_HEADING}\n${earlier.map(item => `- ${item}`).join('\n')}` : '')
}
