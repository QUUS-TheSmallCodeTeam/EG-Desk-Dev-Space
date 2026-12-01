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
  // Round n (receipt summary made of the recorded values): the joiners and the three plan states. None depends on a last syllable.
  pair: (name, value) => `${name}: ${value}`,
  list: ', ',
  more: count => `외 ${count}개`,
  moved: (from, to) => `${from} → ${to}`,
  complete: '완료',
  cancel: '취소',
  change: '변경',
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

/**
 * Lane ONTOLINK (flag EGDESK_MEMBRAIN_AUTO): what the receipt of a record opens in the ontology window. Read only from what the change-log row already stores
 * (no new field is written): the thing a fact is about, the snapshot a plan change touched or a create made, else the row's subject.
 * recordTarget(row) → { conceptId?, snapshotId? } or null when the row names nothing that can be opened.
 */
export const RECORD_TARGET_ID_CHARS = 200
export function recordTarget(row) {
  if (!row || typeof row !== 'object') return null
  const id = value => (typeof value === 'string' && value && value.length <= RECORD_TARGET_ID_CHARS ? value : '')
  const added = (Array.isArray(row.added) ? row.added : []).filter(item => item && item.record && typeof item.record === 'object')
  let conceptId = '', snapshotId = ''
  if (row.kind === 'fact_note') conceptId = id(added.find(item => item.collection === 'nodes' && item.record.type === 'fact')?.record.about)
  else if (row.kind === 'agent_note') conceptId = id(added.find(item => item.collection === 'nodes')?.key)
  else snapshotId = id(row.snapshotId) || id(added.find(item => item.collection === 'snapshots')?.record.snapshotId)
  conceptId ||= id(row.subjectId)
  return conceptId || snapshotId ? { ...(conceptId ? { conceptId } : {}), ...(snapshotId ? { snapshotId } : {}) } : null
}

export const RECEIPT_NAME_CHARS = 40
export const RECEIPT_VALUE_CHARS = 40
export const RECEIPT_LIST_MAX = 3
export const RECEIPT_CHARS = 90

/**
 * recordSummary(row, { graph?, hash? }) → the short receipt line made only of what the change-log row stored (names, parts, the from/to of a moved part), or ''.
 * row is one entry of the ontology store's change log. graph (optional) only resolves the label of a thing the row names by id. hash (optional) is the hash function of
 * provenance.messageHash: a stored value that is byte for byte the person's own message is not repeated (the name alone is the line).
 * Nothing here reads meaning out of words: stored values are joined and clipped. '' means the row holds no such value and the caller falls back to the earlier line.
 */
export function recordSummary(row, { graph = null, hash = null } = {}) {
  if (!row || typeof row !== 'object') return ''
  const T = MEMBRAIN_AUTO_TEXT
  const name = value => compactText(value, RECEIPT_NAME_CHARS)
  const added = (Array.isArray(row.added) ? row.added : []).filter(item => item && item.record && typeof item.record === 'object')
  const nodeLabel = id => {
    const made = added.find(item => item.collection === 'nodes' && item.key === id)?.record
    const node = made ?? (Array.isArray(graph?.nodes) ? graph.nodes.find(item => item?.id === id) : null)
    return typeof node?.label === 'string' ? node.label : ''
  }
  const listed = parts => {
    const shown = parts.slice(0, RECEIPT_LIST_MAX).join(T.list)
    return parts.length > RECEIPT_LIST_MAX ? `${shown} ${T.more(parts.length - RECEIPT_LIST_MAX)}` : shown
  }
  const clip = text => compactText(text, RECEIPT_CHARS)
  if (row.kind === 'fact_note') {
    const said = typeof row.provenance?.messageHash === 'string' ? row.provenance.messageHash : null
    const parts = []
    for (const item of added) {
      if (item.collection !== 'nodes' || item.record.type !== 'fact') continue
      const about = name(nodeLabel(item.record.about))
      if (!about) continue
      const value = typeof item.record.value === 'string' ? item.record.value.trim() : ''
      const own = !value || (said && typeof hash === 'function' && hash(value) === said)
      // the person's own words are not repeated: the stored label of the record (thing and kind of record) is the line
      parts.push(own ? (name(item.record.label) || about) : T.pair(about, compactText(value, RECEIPT_VALUE_CHARS)))
    }
    return parts.length ? clip(listed(parts)) : ''
  }
  if (row.kind === 'create_present' || row.kind === 'create_plan' || row.kind === 'create_past') {
    const snapshot = added.find(item => item.collection === 'snapshots')?.record
    const title = name(snapshot?.label)
    if (!title) return ''
    const parts = added.filter(item => item.collection === 'occurrences' && item.record.parentRef != null).map(item => name(item.record.label || nodeLabel(item.record.conceptId))).filter(Boolean)
    return clip(parts.length ? T.pair(title, listed(parts)) : title)
  }
  if (row.kind === 'agent_note') {
    const note = name(added.find(item => item.collection === 'nodes')?.record.label)
    const state = T[row.transition]
    return note ? clip(typeof state === 'string' ? T.pair(note, state) : note) : ''
  }
  if (row.kind === 'complete' || row.kind === 'cancel' || row.kind === 'change') {
    const changes = Array.isArray(row.changes) ? row.changes : []
    const stored = changes.find(item => item?.collection === 'snapshots' && item.key === row.snapshotId)
    const live = Array.isArray(graph?.snapshots) ? graph.snapshots.find(item => item?.snapshotId === row.snapshotId) : null
    const title = name(stored?.before?.label ?? live?.label)
    if (!title) return ''
    const moved = changes.find(item => item?.collection === 'occurrences' && typeof item.before?.conceptId === 'string' && typeof item.after?.conceptId === 'string')
    const from = moved ? name(moved.before.label || nodeLabel(moved.before.conceptId)) : ''
    const to = moved ? name(moved.after.label || nodeLabel(moved.after.conceptId)) : ''
    const tail = [T[row.kind], from && to ? T.moved(from, to) : ''].filter(Boolean).join(T.list)
    return clip(T.pair(title, tail))
  }
  return ''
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
