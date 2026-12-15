import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// Undoing or redoing manual card placement by talking (flag EGDESK_TALK_UNDO_LAYOUT, default off; DM conversations only; round z+ Z-S4 / G2-10).
// After a human message's answer is finished, the decision model answers one choice question (talk_undo_layout_intent):
// does the message ask to undo the most recent manual card placement on the Desk, redo one just undone, or neither?
// Code decides only facts (whether undo/redo history exists). No keyword list or regex decides intent.
// Only the person's message and closed layout-history facts (canUndo, canRedo, lastLabel) leave the device; never card names, IDs, URLs, or coordinates.

export const TALK_UNDO_LAYOUT_TEXT = Object.freeze({
  undone: '최근 카드 배치를 되돌렸습니다.',
  redone: '되돌린 카드 배치를 다시 실행했습니다.',
  emptyUndo: '되돌릴 최근 배치 기록이 없습니다.',
  emptyRedo: '다시 실행할 최근 배치 기록이 없습니다.',
  staleUndo: '되돌릴 배치가 그 뒤에 바뀌어서 건너뛰었습니다.',
  staleRedo: '다시 실행할 배치가 그 뒤에 바뀌어서 건너뛰었습니다.',
})

export const TALK_UNDO_LAYOUT_LABELS = Object.freeze(['move', 'resize', 'arrange', 'group'])

export const TALK_UNDO_LAYOUT_QUESTION = 'Does the Message ask the assistant to UNDO or REDO a recent manual card placement, move, resize, or layout change on the Desk? Answer undo_layout when the Message asks to cancel or revert the most recent manual card placement, move, resize, or layout change back to the layout before that change. Answer redo_layout when the Message asks to re-apply, redo, or restore a card placement, move, resize, or layout change that was just undone on the Desk, including colloquial requests to restore or return to the previously moved or changed arrangement, especially when Facts show undo is no and redo is yes. Answer none for everything else, including pure negations asking not to undo or redo card layout or to leave the current layout as is, quoted or hypothetical examples of undo or redo requests, undoing text edits, cancelling a memory record, changing or undoing Board membership, switching Boards, deleting, removing, or undoing a memo card, requesting a new card move, resize, or arrangement, reverting git or code changes, or general conversation. Use Facts only to distinguish undo_layout from redo_layout when the Message is about Desk card layout; still answer undo_layout or redo_layout for a clear layout undo or redo request even when both Facts are no, and never let Facts turn a non-layout message into undo_layout or redo_layout.'

const safeLabel = value => (typeof value === 'string' && TALK_UNDO_LAYOUT_LABELS.includes(value) ? value : 'none')
const idOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')

/** Request input for the decision model: closed layout-history facts and the person's message. Never card names, IDs, URLs, or coordinates. */
export function talkUndoLayoutInput({ message, canUndo = false, canRedo = false, lastLabel = null } = {}) {
  const msg = typeof message === 'string' ? message.trim() : ''
  return `Facts:\n- A recent manual card layout change can be undone: ${canUndo === true ? 'yes' : 'no'}\n- A recently undone card layout change can be redone: ${canRedo === true ? 'yes' : 'no'}\n- Last manual layout step kind: ${safeLabel(lastLabel)}\n\nMessage:\n${msg}`
}

const question = choiceQuestion('talk_undo_layout_intent', TALK_UNDO_LAYOUT_QUESTION, [
  { value: 'undo_layout', description: 'The Message asks to cancel or revert the most recent manual card placement, move, resize, or layout change on the Desk back to the earlier layout before that change.' },
  { value: 'redo_layout', description: 'The Message asks to re-apply, redo, or restore an undone manual card layout change on the Desk, including colloquial requests to return to the previously moved or changed arrangement, especially when undo is no and redo is yes.' },
  { value: 'none', description: 'The Message is about anything else: pure negations not to undo or redo layout, quoted examples, text undo, cancelling a memory record, Board membership changes or undo, switching Boards, deleting or undoing a memo card, a new card move or arrangement, reverting git or code, or general conversation.' },
])

/**
 * askTalkUndoLayout({ message, canUndo, canRedo, lastLabel, client, thresholds?, timeoutMs?, signal? })
 *  -> { status: 'undo_layout'|'redo_layout'|'empty'|'none'|'uncertain'|'fallback', action?, receiptText?, message?, reason?, receipt? }
 * One choice question. Unsure, unreadable, or failed answers never change layout; no keyword matching ever substitutes for the decision model.
 */
export async function askTalkUndoLayout({ message, canUndo = false, canRedo = false, lastLabel = null, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text || text.length > 4000) return { status: 'none', reason: 'invalid_input' }
  const thresholds = decisionThresholds(overrides)
  let result
  try {
    result = await client.decide({
      input: talkUndoLayoutInput({ message: text, canUndo: canUndo === true, canRedo: canRedo === true, lastLabel }),
      questions: [question],
      timeoutMs,
      signal,
    })
  } catch {
    return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' }
  }
  const read = readChoice(result?.answers, 'talk_undo_layout_intent', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.talk_undo_layout', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  if (read.value === 'undo_layout') {
    if (canUndo !== true) return { status: 'empty', action: 'undo_layout', reason: 'no_undo_history', message: TALK_UNDO_LAYOUT_TEXT.emptyUndo, receipt }
    return { status: 'undo_layout', action: 'undo_layout', receiptText: TALK_UNDO_LAYOUT_TEXT.undone, receipt }
  }
  if (read.value === 'redo_layout') {
    if (canRedo !== true) return { status: 'empty', action: 'redo_layout', reason: 'no_redo_history', message: TALK_UNDO_LAYOUT_TEXT.emptyRedo, receipt }
    return { status: 'redo_layout', action: 'redo_layout', receiptText: TALK_UNDO_LAYOUT_TEXT.redone, receipt }
  }
  return { status: 'none', receipt }
}

/** Once per turn: first call returns apply=true; repeats for the same turn return apply=false without calling the decision model again. */
export function createTalkUndoLayout({ enabled = () => false, client, thresholds, log, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = {}) {
  const seen = new Map()
  const keep = (key, value) => {
    seen.delete(key)
    seen.set(key, value)
    if (seen.size > 200) seen.delete(seen.keys().next().value)
  }
  return {
    async intent(body, { signal } = {}) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const room = typeof body?.clientThreadId === 'string' && body.clientThreadId.trim() && body.clientThreadId.length <= 300 && !body.clientThreadId.includes('\0') ? body.clientThreadId : null
      const runId = idOk(body?.turn?.runId) ? body.turn.runId : null
      if (!room || !runId) return { status: 'none', reason: 'invalid_input' }
      const key = JSON.stringify([room, runId])
      if (seen.has(key)) return { ...seen.get(key), apply: false }
      const pending = { status: 'none' }
      keep(key, pending)
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none' } }
      }
      const result = await askTalkUndoLayout({
        message: body.message,
        canUndo: body.canUndo === true,
        canRedo: body.canRedo === true,
        lastLabel: body.lastLabel ?? null,
        client,
        thresholds: resolvedThresholds,
        timeoutMs,
        signal,
      })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (pub.status === 'undo_layout' || pub.status === 'redo_layout') {
        const out = { status: pub.status, action: pub.action, receiptText: pub.receiptText }
        keep(key, out)
        return { ...out, apply: true }
      }
      if (pub.status === 'empty') {
        const out = { status: 'empty', action: pub.action, reason: pub.reason, message: pub.message }
        keep(key, out)
        return { ...out, apply: true }
      }
      if ((pub.status === 'fallback' || pub.status === 'uncertain') && seen.get(key) === pending) seen.delete(key)
      return { status: 'none' }
    },
  }
}
