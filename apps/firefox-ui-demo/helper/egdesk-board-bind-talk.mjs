import { publicText, safeSlice } from './codex-chat-values.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// A Board Thread's Board is changed by talking; nobody configures (flag EGDESK_BOARD_BIND_BY_TALK, default off; needs EGDESK_BOARD_THREAD_BIND).
// After a human message's answer is finished, the decision model answers one question (thread_board_bind): does the message ask to connect this
// conversation to one of the listed Boards, to disconnect it, to undo the last such change, or none of these? Sure enough: the screen saves the
// Board through the same path the Board menu used (POST /chat/board/members {clientThreadId, boardId}) and one quiet receipt line sits under
// the answer. Code decides only facts (is the Board listed, is it already connected, is the last change within 3 turns). No word list decides.

const safeText = value => (typeof value === 'string' ? value : '')

// Every new person-facing sentence of this flow (one place; not approved yet). None depends on a last syllable.
export const BOARD_BIND_TALK_TEXT = Object.freeze({
  bound: title => {
    const clean = safeText(title)
    return `이 대화를 ${/(?:board|보드)$/iu.test(clean.normalize('NFC').trim()) ? clean : `보드 ${clean}`}에 연결했습니다` // round n: no duplicate '보드 물류 보드' / '보드 물류 Board'
  },
  cleared: '이 대화의 보드 연결을 끊었습니다',
  undoneTo: title => `이 대화의 보드 연결을 되돌렸습니다: ${safeText(title)}`,
  undoneNone: '이 대화의 보드 연결을 되돌렸습니다: 연결 없음',
})

export const BIND_UNDO_TURNS = 3
export const BIND_MAX_BOARDS = 40
export const BIND_TITLE_CHARS = 80
export const BIND_DISCONNECT = 'disconnect'
export const BIND_UNDO = 'undo'
export const BIND_NONE = 'none'
export const BIND_QUESTION = 'Does the Message explicitly ask the assistant to change WHICH BOARD this conversation is connected to: to connect, bind, or move this conversation\'s Board link to one of the listed Boards (answer to_N with that Board\'s number; for contrastive negation such as "not A, connect to B", choose B), to disconnect this conversation from its Board (disconnect), or to take back the last such conversation-Board connection change (undo)? Answer none when the Message is about anything else, including opening, switching the screen to, or viewing a Board, creating, renaming, closing, or deleting a Board, a question about a Board, work to do on a Board, moving cards or content between Boards, pure negations asking NOT to connect or change this conversation\'s Board, quoting or mentioning such phrases without asking to change the connection, or undoing something else (such as card layout, card Board membership, memos, or code edits). Boards and the current connection are given only so you know what exists.'

const boardIdOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
const titleOf = value => safeSlice(safeText(value).normalize('NFC').replace(/\s+/g, ' ').trim(), BIND_TITLE_CHARS)
const normalizedBoardTitle = title => safeText(title).normalize('NFKC').toLowerCase()
const boardTitleAmbiguous = (boards, target) => {
  const key = normalizedBoardTitle(target?.title)
  return boards.filter(item => normalizedBoardTitle(item.title) === key).length > 1
}
const safeReadChoice = (answers, name, opts) => {
  const ans = answers && typeof answers === 'object' && Object.hasOwn(answers, name) ? answers[name] : null
  if (ans?.type !== 'choice' || !Array.isArray(ans.probabilities)) return { state: 'unknown', value: null, confidence: null, margin: null, ranked: [] }
  return readChoice({ [name]: ans }, name, opts)
}

/** The Boards that can be asked about: [{ id, title }] with a valid id and a name, first BIND_MAX_BOARDS, ids once. */
export function bindCandidates(boards) {
  const out = []
  const seen = new Set()
  for (const board of Array.isArray(boards) ? boards : []) {
    const title = titleOf(board?.title)
    if (!boardIdOk(board?.id) || !title || seen.has(board.id)) continue
    seen.add(board.id); out.push({ id: board.id, title })
    if (out.length >= BIND_MAX_BOARDS) break
  }
  return out
}

/** The question's input: the person's message, the Boards' names by number and which one is connected now. Never a card name or a memo. */
export function bindInput(options = {}) {
  const { message = '', boards: rawBoards = [], currentBoardId = null } = options && typeof options === 'object' ? options : {}
  const boards = Array.isArray(rawBoards) ? rawBoards.filter(b => b && typeof b === 'object') : []
  const at = boards.findIndex(board => board.id === currentBoardId)
  const list = boards.length ? boards.map((board, i) => `${i + 1}. ${publicText(safeText(board.title), Infinity)}`).join('\n') : '(none)'
  const now = currentBoardId === null ? 'none' : at >= 0 ? `${at + 1}. ${publicText(safeText(boards[at].title), Infinity)}` : 'a Board that is not listed'
  return `Boards:\n${list}\n\nConnected now: ${now}\n\nMessage:\n${publicText(safeText(message).trim(), Infinity)}`
}

const optionsFor = boards => [
  ...boards.map((board, i) => ({ value: `to_${i + 1}`, description: `The Message explicitly asks to connect, bind, or change this conversation's link to Board ${i + 1} (not to open, view, or switch the screen to that Board, and not a negated Board).` })),
  { value: BIND_DISCONNECT, description: 'The Message asks to disconnect this conversation from its Board.' },
  { value: BIND_UNDO, description: 'The Message asks to take back the last change of this conversation\'s Board connection (not undoing card layout, card Board membership, memos, or code edits).' },
  { value: BIND_NONE, description: 'The Message is about something else, including opening, switching the screen to, or viewing a Board, creating, renaming, closing, or deleting a Board, work on cards or content, pure negations, quotes, or undoing something else.' },
]

/** Is the last talk-made change still open to undo: a change (not an undo) within BIND_UNDO_TURNS human messages whose Board is still the connected one. */
export function undoable(options = {}) {
  const { last = null, currentBoardId = null, boards = [] } = options && typeof options === 'object' ? options : {}
  if (!last || typeof last !== 'object' || (last.action !== 'bind' && last.action !== 'clear')) return false
  if (!Number.isInteger(last.turnsSince) || last.turnsSince < 1 || last.turnsSince > BIND_UNDO_TURNS) return false
  if ((last.boardId ?? null) !== currentBoardId) return false
  const prev = last.prevBoardId ?? null
  return prev === null || (Array.isArray(boards) && boards.some(board => board?.id === prev))
}

/**
 * askBoardBind({ message, boards, currentBoardId, last, client, thresholds?, timeoutMs?, signal? })
 *  → { status: 'bind'|'clear'|'undo'|'none'|'uncertain'|'fallback', boardId?, prevBoardId?, receiptText?, receipt? }
 * One choice question (thread_board_bind). Unsure, unreadable or failed answers never change anything; neither does a request the facts
 * do not allow (the Board already connected, nothing connected to disconnect, no change to take back).
 */
export async function askBoardBind(options = {}) {
  const { message, boards: given, currentBoardId = null, last = null, client, thresholds: overrides, timeoutMs, signal } = options && typeof options === 'object' ? options : {}
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.trim() : ''
  const boards = bindCandidates(given)
  const current = boardIdOk(currentBoardId) ? currentBoardId : null
  if (!text || text.length > 4000) return { status: 'none', reason: 'invalid_input' }
  const canUndo = undoable({ last, currentBoardId: current, boards })
  // Nothing could change whatever the answer: nothing is asked.
  if (!boards.some(board => board.id !== current) && current === null && !canUndo) return { status: 'none', reason: 'nothing_to_change' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: bindInput({ message: text, boards, currentBoardId: current }), questions: [choiceQuestion('thread_board_bind', BIND_QUESTION, optionsFor(boards))], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const read = safeReadChoice(result?.answers, 'thread_board_bind', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.board_bind', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  if (read.value === BIND_DISCONNECT) {
    if (current === null) return { status: 'none', receipt }
    return { status: 'clear', boardId: null, prevBoardId: current, receiptText: BOARD_BIND_TALK_TEXT.cleared, receipt }
  }
  if (read.value === BIND_UNDO) {
    if (!canUndo) return { status: 'none', receipt }
    const prev = last.prevBoardId ?? null
    const title = prev === null ? null : boards.find(board => board.id === prev).title
    return { status: 'undo', boardId: prev, prevBoardId: current, receiptText: prev === null ? BOARD_BIND_TALK_TEXT.undoneNone : BOARD_BIND_TALK_TEXT.undoneTo(title), receipt }
  }
  const picked = typeof read.value === 'string' ? /^to_(\d{1,3})$/.exec(read.value) : null
  const board = picked ? boards[Number(picked[1]) - 1] : null
  if (board && boardTitleAmbiguous(boards, board)) return { status: 'none', reason: 'board_ambiguous', receipt }
  if (!board || board.id === current) return { status: 'none', receipt }
  return { status: 'bind', boardId: board.id, prevBoardId: current, receiptText: BOARD_BIND_TALK_TEXT.bound(board.title), receipt }
}

const CHANGES = new Set(['bind', 'clear', 'undo'])
const targetOf = store => { try { return typeof store === 'function' ? store() : store } catch { return null } }

/** The persisted receipts of one Board Thread: [{ runId, answerId, action, boardId, text }] (empty without a store). */
export function listBoardBindReceipts(options = {}) {
  const { store, clientThreadId } = options && typeof options === 'object' ? options : {}
  try {
    const rows = targetOf(store)?.listBoardBindTalk?.(clientThreadId)
    return Array.isArray(rows) ? rows.filter(r => r && typeof r === 'object').map(r => ({ runId: r.runId, answerId: r.answerId ?? null, action: r.action, boardId: r.boardId ?? null, text: r.text })) : []
  } catch { return [] }
}

/** Once per turn: the first answer is applied by the screen, a repeat (reload, bridge restart) only shows the same receipt. */
export function createBoardBindTalk(options = {}) {
  const { enabled = () => false, client, thresholds, log, store = null, now = Date.now, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = options && typeof options === 'object' ? options : {}
  const seen = new Map()
  const inFlight = new Map()
  const keep = (key, value) => { seen.delete(key); seen.set(key, value); if (seen.size > 200) seen.delete(seen.keys().next().value) }
  return {
    receipts: clientThreadId => (enabled() ? listBoardBindReceipts({ store, clientThreadId }) : []),
    async intent(body) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const room = typeof body?.clientThreadId === 'string' && body.clientThreadId.trim() && body.clientThreadId.length <= 300 && !body.clientThreadId.includes('\0') ? body.clientThreadId : null
      const runId = boardIdOk(body?.turn?.runId) ? body.turn.runId : null
      if (!room || !runId) return { status: 'none', reason: 'invalid_input' }
      const answerId = boardIdOk(body?.turn?.answerId) ? body.turn.answerId : null
      const key = `${room}\0${runId}`
      if (seen.has(key)) return { ...seen.get(key), apply: false }
      if (inFlight.has(key)) {
        const settled = await inFlight.get(key)
        return { ...settled, apply: false }
      }
      // The store is the record: a turn that already changed the Board is never applied twice, also after a bridge restart.
      let rows = []
      let currentBoardId = null
      try {
        const s = typeof store === 'function' ? store() : store
        const rawRows = s?.listBoardBindTalk?.(room)
        rows = Array.isArray(rawRows) ? rawRows.filter(row => row && typeof row === 'object') : []
        currentBoardId = s?.getRoomBoard?.(room) ?? null
      } catch { return { status: 'none' } }
      const kept = rows.find(row => row.runId === runId)
      if (kept) return { status: kept.action, boardId: kept.boardId ?? null, receiptText: kept.text, apply: false }
      const work = (async () => {
        let resolvedThresholds = thresholds
        if (typeof thresholds === 'function') {
          try { resolvedThresholds = thresholds() } catch { return { status: 'none' } }
        }
        const result = await askBoardBind({ message: body.message, boards: body.boards, currentBoardId, last: rows.at(-1) ?? null, client, thresholds: resolvedThresholds, timeoutMs })
        const { receipt, ...pub } = result
        if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
        if (!CHANGES.has(pub.status)) {
          const none = pub.reason === 'board_ambiguous' ? { status: 'none', reason: 'board_ambiguous' } : { status: 'none' }
          if (pub.status === 'none') keep(key, none)
          return none
        }
        const out = { status: pub.status, boardId: pub.boardId, receiptText: pub.receiptText }
        // Without the record the change could be applied twice after a restart and could not be taken back: no record, no change.
        let saved
        try {
          const s = typeof store === 'function' ? store() : store
          saved = s?.recordBoardBindTalk?.({ clientThreadId: room, runId, answerId, action: pub.status, boardId: pub.boardId, prevBoardId: pub.prevBoardId, text: pub.receiptText, ts: now() })
        } catch { return { status: 'none', reason: 'not_stored' } }
        if (!saved) return { status: 'none', reason: 'not_stored' }
        if (saved.inserted === false) {
          const existing = typeof saved.action === 'string' && typeof saved.text === 'string'
            ? { status: saved.action, boardId: saved.boardId ?? null, receiptText: saved.text }
            : out
          keep(key, existing)
          return { ...existing, apply: false }
        }
        keep(key, out)
        return { ...out, apply: true }
      })()
      inFlight.set(key, work)
      try { return await work }
      finally { if (inFlight.get(key) === work) inFlight.delete(key) }
    },
  }
}
