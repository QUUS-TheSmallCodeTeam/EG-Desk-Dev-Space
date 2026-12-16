import { publicText } from './codex-chat-values.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// Keeping something as a memo by talking (flag EGDESK_MEMO_BY_TALK, default off; DM conversations only; round p lane MEMOBYTALK).
// After a human message's answer is finished, the decision model answers one question (memo_by_talk_intent): does the message ask to keep
// something as a memo card (the person's own words, the answer given before the message, or the answer to this message), to take back the memo just kept, or none of these? Sure enough:
// the screen creates a memo card with that text through the function the person's own 'new memo' uses, and one quiet receipt line sits under the
// answer. The text of the memo never travels: the screen takes it from its own conversation (words or answer) and this module only says which.
// Nothing becomes a memo on its own: without the person's words nothing is created. Code decides only facts (is there an answer to this message, is there an earlier answer, is the last memo
// within 3 turns and still open). No word list decides. The decision model sees the message and three yes/no facts; no card name or memo text.

// Every new person-facing sentence of this flow (one place; not approved yet: 승인 대기).
export const MEMO_BY_TALK_TEXT = Object.freeze({
  created: '메모로 남겼습니다',
  undone: '메모를 지웠습니다',
})

export const MEMO_UNDO_TURNS = 3
export const MEMO_QUESTION = 'Does the Message ask the assistant to KEEP SOMETHING AS A MEMO card on the Desk, or to take back the memo that was just kept? Answer words when the Message asks to keep the person\'s own words as a memo (for example the text it gives to note down), before when it asks to keep an answer the assistant gave EARLIER in this conversation (the answer that came before this Message, for example "keep that answer just above"), answer when it asks to keep the answer to this very Message (the answer the assistant is giving now to what this Message asks), undo when it asks to remove the memo that was just kept, and none when the Message is about anything else, including remembering something for later conversations, a question about memos, editing a memo that is already open, work to do with a card, pure negations asking NOT to keep or make a memo, quoting or mentioning such phrases without asking to keep a memo, or undoing something else (such as card layout, Board changes, or code edits). Facts about what exists are given only so you know what can be kept or removed.'

const idOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')

/** The request's input: two facts and the person's message. No card name, no memo text, no answer text. */
export function memoInput({ message, hasAnswer, hasBefore = false, canUndo } = {}) {
  const msg = typeof message === 'string' ? publicText(message.trim(), Infinity) : ''
  return `Facts:\n- An answer to the Message has been given: ${hasAnswer ? 'yes' : 'no'}\n- An answer the assistant gave before the Message exists in this conversation: ${hasBefore ? 'yes' : 'no'}\n- A memo kept by talk in the last ${MEMO_UNDO_TURNS} messages is still open: ${canUndo ? 'yes' : 'no'}\n\nMessage:\n${msg}`
}

const questionFor = ({ hasAnswer, hasBefore = false, canUndo }) => choiceQuestion('memo_by_talk_intent', MEMO_QUESTION, [
  { value: 'words', description: 'The Message asks to keep the person\'s own words as a memo.' },
  ...(hasBefore ? [{ value: 'before', description: 'The Message asks to keep the answer the assistant gave before this Message as a memo.' }] : []),
  ...(hasAnswer ? [{ value: 'answer', description: 'The Message asks to keep the answer to this very Message as a memo.' }] : []),
  ...(canUndo ? [{ value: 'undo', description: 'The Message asks to remove the memo that was just kept (not undoing card layout, Board changes, or code edits).' }] : []),
  { value: 'none', description: 'The Message is about something else, including pure negations not to make a memo, quotes, or undoing something else.' },
])

/**
 * Is the last talk-made memo still open to take back: a create (not an undo) within MEMO_UNDO_TURNS human messages whose memo is still open.
 * `open` is the list of memo ids open on the screen now.
 */
export function memoUndoable({ last, open = [] } = {}) {
  if (!last || last.action !== 'create' || !idOk(last.memoId)) return false
  if (!Number.isInteger(last.turnsSince) || last.turnsSince < 1 || last.turnsSince > MEMO_UNDO_TURNS) return false
  return Array.isArray(open) && open.includes(last.memoId)
}

/**
 * askMemoByTalk({ message, hasAnswer, memoId, open, last, client, thresholds?, timeoutMs?, signal? })
 *  → { status: 'create'|'undo'|'none'|'uncertain'|'fallback', source?: 'words'|'before'|'answer', memoId?, receiptText?, receipt? }
 * One question. Unsure, unreadable or failed answers never change anything; neither does an answer the facts do not allow.
 */
export async function askMemoByTalk({ message, hasAnswer: givenAnswer, hasBefore: givenBefore, memoId, open = [], last = null, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text || text.length > 4000 || !idOk(memoId)) return { status: 'none', reason: 'invalid_input' }
  const hasAnswer = givenAnswer === true
  const hasBefore = givenBefore === true
  const canUndo = memoUndoable({ last, open })
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: memoInput({ message: text, hasAnswer, hasBefore, canUndo }), questions: [questionFor({ hasAnswer, hasBefore, canUndo })], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const read = readChoice(result?.answers, 'memo_by_talk_intent', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.memo_by_talk', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  if (read.value === 'undo') return canUndo ? { status: 'undo', memoId: last.memoId, receiptText: MEMO_BY_TALK_TEXT.undone, receipt } : { status: 'none', receipt }
  if (read.value === 'words' || (read.value === 'answer' && hasAnswer) || (read.value === 'before' && hasBefore)) return { status: 'create', source: read.value, memoId, receiptText: MEMO_BY_TALK_TEXT.created, receipt }
  return { status: 'none', receipt }
}

const CHANGES = new Set(['create', 'undo'])
const targetOf = store => { try { return typeof store === 'function' ? store() : store } catch { return null } }
const openOf = value => (Array.isArray(value) ? value.filter(idOk).slice(0, 200) : [])

/** The persisted receipts of one conversation: [{ runId, answerId, action, memoId, text }] (empty without a store). */
export function listMemoTalkReceipts({ store, clientThreadId } = {}) {
  try {
    const rows = targetOf(store)?.listMemoTalk?.(clientThreadId)
    return Array.isArray(rows) ? rows.filter(r => r && typeof r === 'object').map(r => ({ runId: r.runId, answerId: r.answerId ?? null, action: r.action, memoId: r.memoId, text: r.text })) : []
  } catch { return [] }
}

/** Once per turn: the first answer is applied by the screen, a repeat (reload, bridge restart) only shows the same receipt. */
export function createMemoByTalk({ enabled = () => false, client, thresholds, log, store = null, now = Date.now, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = {}) {
  const seen = new Map()
  const keep = (key, value) => {
    seen.delete(key)
    seen.set(key, value)
    if (seen.size > 200) seen.delete(seen.keys().next().value)
  }
  const safeNow = () => {
    const t = typeof now === 'function' ? Number(now()) : Date.now()
    return Number.isFinite(t) ? t : Date.now()
  }
  return {
    receipts: clientThreadId => (enabled() ? listMemoTalkReceipts({ store, clientThreadId }) : []),
    async intent(body, { signal } = {}) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const room = typeof body?.clientThreadId === 'string' && body.clientThreadId.trim() && body.clientThreadId.length <= 300 && !body.clientThreadId.includes('\0') ? body.clientThreadId : null
      const runId = idOk(body?.turn?.runId) ? body.turn.runId : null
      if (!room || !runId) return { status: 'none', reason: 'invalid_input' }
      const answerId = idOk(body?.turn?.answerId) ? body.turn.answerId : null
      const key = JSON.stringify([room, runId])
      if (seen.has(key)) return { ...seen.get(key), apply: false }
      // The store is the record: a turn that already made or removed a memo is never applied twice, also after a bridge restart.
      let rawRows = []
      try { const s = typeof store === 'function' ? store() : store; rawRows = s?.listMemoTalk?.(room) ?? [] } catch { return { status: 'none' } }
      const rows = Array.isArray(rawRows) ? rawRows.filter(row => row && typeof row === 'object') : []
      const kept = rows.find(row => row.runId === runId)
      if (kept) return { status: kept.action, memoId: kept.memoId, receiptText: kept.text, apply: false }
      const pending = { status: 'none' }
      keep(key, pending) // a second request of the same turn never asks again while the first is being answered
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none' } }
      }
      const result = await askMemoByTalk({ message: body.message, hasAnswer: body.hasAnswer === true, hasBefore: body.hasBefore === true, memoId: body.memoId, open: openOf(body.open), last: rows.at(-1) ?? null, client, thresholds: resolvedThresholds, timeoutMs, signal })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (!CHANGES.has(pub.status)) { const none = { status: 'none' }; if (pub.status !== 'none' && seen.get(key) === pending) seen.delete(key); return none }
      const out = { status: pub.status, memoId: pub.memoId, receiptText: pub.receiptText, ...(pub.source ? { source: pub.source } : {}) }
      // Without the record the memo could be made twice after a restart and could not be taken back: no record, no change.
      let saved
      try {
        const s = typeof store === 'function' ? store() : store
        saved = s?.recordMemoTalk?.({ clientThreadId: room, runId, answerId, action: pub.status, memoId: pub.memoId, text: pub.receiptText, ts: safeNow() })
      } catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none', reason: 'not_stored' } }
      if (!saved) { if (seen.get(key) === pending) seen.delete(key); return { status: 'none', reason: 'not_stored' } }
      if (saved.inserted === false) {
        const existing = typeof saved.action === 'string' && typeof saved.memoId === 'string' && typeof saved.text === 'string'
          ? { status: saved.action, memoId: saved.memoId, receiptText: saved.text }
          : out
        keep(key, existing)
        return { ...existing, apply: false }
      }
      keep(key, out)
      return { ...out, apply: true }
    },
  }
}
