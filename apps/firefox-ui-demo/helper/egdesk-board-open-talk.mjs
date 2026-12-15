import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// Opening a saved Board by talking (flag EGDESK_BOARD_OPEN_BY_TALK, default off; DM conversations only; round p lane BOARDOPEN).
// After a human message's answer is finished, the decision model answers one question (board_open_pick): does the message ask to open or switch the
// screen to one of the listed saved Boards, or to go back to the Board that was in view before the last switch made this way, or none of these?
// Sure enough: the screen opens that Board through the very function the left rail's Board chip calls (the surface's switchAgenda), so what happens to
// the open Chat card is exactly what the rail does today. Nothing else changes; no receipt sentence is made (the rail's current mark and the top bar
// name change on screen) and nothing is stored. Code decides only facts (is the Board listed, is it already in view, is the last switch within 3 turns
// and still the Board in view). No word list decides. Board names go to the decision model as the Board bind flow already sends them.

// A findable record of what was opened would be one new person-facing sentence; none is shown by default (승인 대기).
export const BOARD_OPEN_TALK_TEXT = Object.freeze({ receipt: null })

export const OPEN_BACK_TURNS = 3
export const OPEN_MAX_BOARDS = 40
export const OPEN_TITLE_CHARS = 80
export const OPEN_BACK = 'back'
export const OPEN_NONE = 'none'
export const OPEN_QUESTION = 'Does the Message ask the assistant to OPEN or SWITCH the screen to one of the listed saved Boards, that is, to go to that Board (answer open_N with that Board\'s number; for contrastive negation such as "not A, open B", choose B), or to go back to the Board that was in view before the last switch made this way (back)? Answer none when the Message is about anything else, including a question about a Board, work to do on a Board, running a task or command in a Board\'s project, putting a card or this conversation into a Board, showing a card, creating, renaming, closing or deleting a Board, pure negations asking NOT to open or switch a Board, quoting or mentioning such phrases without asking to open a Board, undoing something else (such as card layout, memos, or code edits), and when it does not make clear which listed Board it means. Boards and what is in view are given only so you know what exists.'

const idOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
const titleOf = value => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, OPEN_TITLE_CHARS) : '')
const normalizedBoardTitle = title => (typeof title === 'string' ? title.normalize('NFKC').toLowerCase() : '')
const boardTitleAmbiguous = (boards, target) => {
  const key = normalizedBoardTitle(target?.title)
  return boards.filter(item => normalizedBoardTitle(item.title) === key).length > 1
}

/** The Boards that can be meant: [{ id, title }] with a valid id and a name, first OPEN_MAX_BOARDS, ids once. */
export function openCandidates(boards) {
  const out = []
  const seen = new Set()
  for (const board of Array.isArray(boards) ? boards : []) {
    const title = titleOf(board?.title)
    if (!idOk(board?.id) || !title || seen.has(board.id)) continue
    seen.add(board.id); out.push({ id: board.id, title })
    if (out.length >= OPEN_MAX_BOARDS) break
  }
  return out
}

/** Is the last switch made this way still open to going back: within OPEN_BACK_TURNS human messages, the Board it opened is still in view, the one before is still listed. */
export function backable({ last, currentBoardId = null, boards = [] } = {}) {
  if (!last || typeof last !== 'object' || !idOk(last.boardId) || !idOk(last.prevBoardId)) return false
  if (!Number.isInteger(last.turnsSince) || last.turnsSince < 1 || last.turnsSince > OPEN_BACK_TURNS) return false
  return Array.isArray(boards) && last.boardId === currentBoardId && boards.some(board => board?.id === last.prevBoardId)
}

/** The question's input: the Boards' names by number, which one is in view, and (only while going back is possible) the one before. Never a card name or a memo. */
export function openInput({ message, boards, currentBoardId = null, prevBoardId = null } = {}) {
  const items = Array.isArray(boards) ? boards : []
  const numberOf = id => items.findIndex(board => board?.id === id)
  const name = id => { const at = id === null ? -1 : numberOf(id); return id === null ? 'none' : at >= 0 ? `${at + 1}. ${items[at].title}` : 'a Board that is not listed' }
  const list = items.length ? items.map((board, i) => `${i + 1}. ${board.title}`).join('\n') : '(none)'
  const before = prevBoardId === null ? '' : `\n\nBefore the last switch made by talk: ${name(prevBoardId)}`
  const msg = typeof message === 'string' ? message.trim() : ''
  return `Boards:\n${list}\n\nIn view now: ${name(currentBoardId)}${before}\n\nMessage:\n${msg}`
}

const optionsFor = (boards, canBack) => [
  ...boards.map((board, i) => ({ value: `open_${i + 1}`, description: `The Message asks to open or switch to Board ${i + 1} (not a negated Board).` })),
  ...(canBack ? [{ value: OPEN_BACK, description: 'The Message asks to go back to the Board that was in view before the last switch made by talk (not undoing card layout, memos, or code edits).' }] : []),
  { value: OPEN_NONE, description: 'The Message asks to open no listed Board (including pure negations, quotes, running a project task, or undoing something else).' },
]

/**
 * askBoardOpen({ message, boards, currentBoardId, last, client, thresholds?, timeoutMs?, signal? })
 *  → { status: 'open'|'back'|'none'|'uncertain'|'fallback', boardId?, prevBoardId?, receipt? }
 * One choice question (board_open_pick). Unsure, unreadable or failed answers open nothing; neither does a Board already in view, an unlisted number
 * or a 'back' the facts do not allow.
 */
export async function askBoardOpen({ message, boards: given, currentBoardId = null, last = null, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.trim() : ''
  const boards = openCandidates(given)
  const current = idOk(currentBoardId) ? currentBoardId : null
  if (!text || text.length > 4000) return { status: 'none', reason: 'invalid_input' }
  const canBack = backable({ last, currentBoardId: current, boards })
  // Nothing could open whatever the answer: nothing is asked.
  if (!boards.some(board => board.id !== current) && !canBack) return { status: 'none', reason: 'nothing_to_open' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: openInput({ message: text, boards, currentBoardId: current, prevBoardId: canBack ? last.prevBoardId : null }), questions: [choiceQuestion('board_open_pick', OPEN_QUESTION, optionsFor(boards, canBack))], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const read = readChoice(result?.answers, 'board_open_pick', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.board_open', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  if (read.value === OPEN_BACK) return canBack ? { status: 'back', boardId: last.prevBoardId, prevBoardId: current, receipt } : { status: 'none', receipt }
  const picked = typeof read.value === 'string' ? /^open_([1-9]\d{0,2})$/.exec(read.value) : null
  const board = picked ? boards[Number(picked[1]) - 1] : null
  if (board && boardTitleAmbiguous(boards, board)) return { status: 'none', reason: 'board_ambiguous', receipt }
  if (!board || board.id === current) return { status: 'none', receipt }
  return { status: 'open', boardId: board.id, prevBoardId: current, receipt }
}

/**
 * Once per turn: the first answer is applied by the screen, a repeat only says the same without applying. Nothing is stored on disk; only the last
 * switch of each conversation is kept in memory for the 3-turn 'back' (a bridge restart forgets it, then 'back' is simply not offered).
 */
export function createBoardOpenTalk({ enabled = () => false, client, thresholds, log, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = {}) {
  const seen = new Map()
  const rooms = new Map() // room -> { turns, seq, lastSeq, last: { boardId, prevBoardId, turn } | null }
  const keep = (key, value) => {
    seen.delete(key)
    seen.set(key, value)
    if (seen.size > 200) seen.delete(seen.keys().next().value)
  }
  const roomOf = room => {
    let entry = rooms.get(room)
    if (!entry) {
      entry = { turns: 0, seq: 0, lastSeq: 0, last: null }
    } else {
      rooms.delete(room)
    }
    rooms.set(room, entry)
    if (rooms.size > 200) rooms.delete(rooms.keys().next().value)
    return entry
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
      keep(key, pending) // in-flight guard while the first request is being answered
      const entry = roomOf(room)
      const requestSeq = ++entry.seq
      const snapshotTurn = entry.turns + 1
      const last = entry.last ? { boardId: entry.last.boardId, prevBoardId: entry.last.prevBoardId, turnsSince: snapshotTurn - entry.last.turn } : null
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none' } }
      }
      const result = await askBoardOpen({ message: body.message, boards: body.boards, currentBoardId: body.currentBoardId, last, client, thresholds: resolvedThresholds, timeoutMs, signal })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (pub.status !== 'open' && pub.status !== 'back') {
        if (pub.status === 'fallback' || pub.status === 'uncertain') {
          if (seen.get(key) === pending) seen.delete(key)
          return { status: 'none' }
        }
        entry.turns += 1
        const none = pub.reason === 'board_ambiguous' ? { status: 'none', reason: 'board_ambiguous' } : { status: 'none' }
        keep(key, none)
        return none
      }
      entry.turns += 1
      if (requestSeq >= entry.lastSeq) {
        entry.lastSeq = requestSeq
        entry.last = pub.status === 'back' ? null : { boardId: pub.boardId, prevBoardId: pub.prevBoardId, turn: entry.turns } // going back is not itself taken back
      }
      const out = { status: pub.status, boardId: pub.boardId }
      keep(key, out)
      return { ...out, apply: true }
    },
  }
}
