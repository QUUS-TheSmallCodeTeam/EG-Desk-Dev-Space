import { publicText, safeSlice } from './codex-chat-values.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// A card's Board is changed by talking; nobody configures (flag EGDESK_BOARD_MEMBERSHIP_BY_TALK, default off; DM conversations only).
// After a human message's answer is finished, the decision model answers one request (board_membership_intent and its two parts): does the
// message ask to put one of the listed cards into one of the listed Boards, to take it out of its Board, to take back the last such change,
// or none of these? Sure enough: the screen changes the membership through the same path the View bar's Board menu uses (D-V1: joining one
// Board leaves the other) and one quiet receipt line sits under the answer. Nothing joins a Board on its own (D-V2): without the person's
// words nothing changes. Code decides only facts (is the card listed, is the Board open, is the last change within 3 turns). No word list decides.
// The decision model sees the cards as numbers with their kind, focus and Board number; a card's name never leaves the device.

const CODA_DIGIT = new Set(['0', '1', '3', '6', '7', '8'])
/** The object particle after a name: 을 after a final consonant, 를 after none; a name that ends in neither Hangul nor a digit gets both. */
export function objectParticle(name) {
  const last = String(name ?? '').normalize('NFC').trim().replace(/[\s"'”’)\]]+$/u, '').slice(-1)
  if (!last) return '을(를)'
  const code = last.charCodeAt(0)
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? '을' : '를'
  if (last >= '0' && last <= '9') return CODA_DIGIT.has(last) ? '을' : '를'
  return '을(를)'
}

/** '보드 <name>', or the name alone when it already ends in Board/보드 (round n review / D2-1: no duplicate '보드 물류 보드' / '보드 물류 Board'). */
export function boardWord(name) {
  const text = String(name ?? '')
  return /(?:board|보드)$/iu.test(text.normalize('NFC').trim()) ? text : `보드 ${text}`
}

// Every new person-facing sentence of this flow (one place; not approved yet).
export const BOARD_MEMBERSHIP_TALK_TEXT = Object.freeze({
  added: (card, board) => `카드 ${card}${objectParticle(card)} ${boardWord(board)}에 넣었습니다`,
  removed: (card, board) => `카드 ${card}${objectParticle(card)} ${boardWord(board)}에서 뺐습니다`,
  undoneTo: (card, board) => `카드 ${card}의 소속을 되돌렸습니다: ${boardWord(board)}`,
  undoneNone: card => `카드 ${card}의 소속을 되돌렸습니다: 소속 없음`,
})

export const MEMBERSHIP_UNDO_TURNS = 3
export const MEMBERSHIP_MAX_BOARDS = 40
export const MEMBERSHIP_MAX_CARDS = 2
export const MEMBERSHIP_TITLE_CHARS = 80
export const MEMBERSHIP_KINDS = Object.freeze(['browser', 'terminal', 'settings', 'ontology', 'chat', 'input-evidence', 'result', 'memo', 'file', 'card'])
export const MEMBERSHIP_QUESTION = 'Does the Message ask the assistant to change WHICH BOARD A CARD BELONGS TO: to put a card into a Board or move it to another Board (add), to take a card out of its Board (remove), or to take back the last such change (undo)? Answer none when the Message is about anything else, including a question about a Board or a card, work to do with a card, running a task or command in a Board\'s project, connecting this conversation to a Board, opening, closing or arranging cards, pure negations asking not to change a card\'s Board, or undoing something else (such as code edits, messages, or card layout). Cards and Boards are given only so you know what exists.'
export const MEMBERSHIP_CARD_QUESTION = 'Which listed card does the Message mean as the card whose Board should change (card_N with that card\'s number)? "This card" in a conversation means the conversation\'s own chat card unless the Message points at the focused card or names a kind. Card titles are omitted from the Cards list for privacy, so when the Message names a specific card title together with a card kind (such as browser, memo, terminal, or file), choose that card if it is the sole listed card of that kind and is focused now. Answer unclear when the Message asks for no such change, when no listed card matches that kind, when multiple listed cards have the same kind so it is ambiguous, when it does not make clear which listed card it means, or when it means a card that is not listed.'
export const MEMBERSHIP_BOARD_QUESTION = 'Which listed Board does the Message explicitly name by its own title for that change (board_N with that Board\'s number)? Choose board_N only when the Message explicitly names that listed Board by its title. For add or move, choose the destination Board to put or move the card into (not the source Board it is leaving and not a negated Board). For remove, choose the Board it is being taken out of only if explicitly named by title. Answer unnamed when the Message does not name any listed Board by title (including generic or deictic references such as "this Board", "the Board", "current Board", or "이 보드"), asks for no such change, or names a Board that is not listed.'

const idOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
const titleOf = value => safeSlice(String(value ?? '').replace(/\s+/g, ' ').trim(), MEMBERSHIP_TITLE_CHARS)

/** The Boards that can be asked about: [{ id, title }] with a valid id and a name, first MEMBERSHIP_MAX_BOARDS, ids once. */
export function membershipBoards(boards) {
  const out = []
  const seen = new Set()
  for (const board of Array.isArray(boards) ? boards : []) {
    const title = titleOf(board?.title)
    if (!idOk(board?.id) || !title || seen.has(board.id)) continue
    seen.add(board.id); out.push({ id: board.id, title })
    if (out.length >= MEMBERSHIP_MAX_BOARDS) break
  }
  return out
}

/** The cards that can be meant: the focused card and the conversation's own chat card only: [{ id, kind, focused, self, boardId, title }], ids once. */
export function membershipCards(cards) {
  const out = []
  const seen = new Set()
  for (const card of Array.isArray(cards) ? cards : []) {
    const title = titleOf(card?.title)
    if (!idOk(card?.id) || !title || seen.has(card.id)) continue
    if (card.focused !== true && card.self !== true) continue
    seen.add(card.id)
    out.push({ id: card.id, kind: MEMBERSHIP_KINDS.includes(card.kind) ? card.kind : 'card', focused: card.focused === true, self: card.self === true, boardId: idOk(card.boardId) ? card.boardId : null, title })
    if (out.length >= MEMBERSHIP_MAX_CARDS) break
  }
  return out
}

/** The request's input: the person's message, the cards by number (kind, own chat card or not, focused or not, Board number) and the Boards' names by number. Never a card name. */
export function membershipInput({ message, cards, boards } = {}) {
  const boardNo = id => { const at = boards.findIndex(board => board.id === id); return id === null ? 'in no Board' : at >= 0 ? `in Board ${at + 1}` : 'in a Board that is not listed' }
  const cardLines = cards.length ? cards.map((card, i) => `${i + 1}. kind: ${card.kind}; ${card.self ? "this conversation's own chat card" : 'another card'}; ${card.focused ? 'focused now' : 'not focused'}; ${boardNo(card.boardId)}`).join('\n') : '(none)'
  const boardLines = boards.length ? boards.map((board, i) => `${i + 1}. ${publicText(String(board.title ?? ''), Infinity)}`).join('\n') : '(none)'
  return `Cards:\n${cardLines}\n\nBoards:\n${boardLines}\n\nMessage:\n${publicText(String(message).trim(), Infinity)}`
}

const questionsFor = (cards, boards) => [
  choiceQuestion('board_membership_intent', MEMBERSHIP_QUESTION, [
    { value: 'add', description: 'The Message asks to put a card into a Board or move it to another Board.' },
    { value: 'remove', description: 'The Message asks to take a card out of its Board.' },
    { value: 'undo', description: 'The Message asks to take back the last change of a card\'s Board (not undoing code edits, messages, or card layout).' },
    { value: 'none', description: 'The Message is about something else (including questions, running work in a Board\'s project, pure negations not to change a card\'s Board, or undoing non-membership changes).' },
  ]),
  ...(cards.length > 0 ? [choiceQuestion('board_membership_intent_card', MEMBERSHIP_CARD_QUESTION, [
    ...cards.map((card, i) => ({ value: `card_${i + 1}`, description: `The Message means card ${i + 1}.` })),
    { value: 'unclear', description: 'No listed card is clearly meant.' },
  ])] : []),
  ...(boards.length > 0 ? [choiceQuestion('board_membership_intent_board', MEMBERSHIP_BOARD_QUESTION, [
    ...boards.map((board, i) => ({ value: `board_${i + 1}`, description: `The Message explicitly names Board ${i + 1} by its title.` })),
    { value: 'unnamed', description: "The Message does not name any listed Board by title (including generic references such as 'this Board', 'the Board', or 'current Board')." },
  ])] : []),
]

const normalizedBoardTitle = title => String(title ?? '').normalize('NFKC').toLowerCase()
const boardTitleAmbiguous = (boards, target) => {
  const key = normalizedBoardTitle(target?.title)
  return boards.filter(item => normalizedBoardTitle(item.title) === key).length > 1
}

/**
 * Is the last talk-made change still open to undo: a change (not an undo) within MEMBERSHIP_UNDO_TURNS human messages whose card is still open and still
 * where the change left it, and whose Board before is none or still open. `membership` is { cardId: boardId|null } of the cards open now.
 */
export function membershipUndoable({ last, membership = {}, boards = [] } = {}) {
  if (!last || (last.action !== 'add' && last.action !== 'remove') || !idOk(last.cardId)) return false
  if (!Number.isInteger(last.turnsSince) || last.turnsSince < 1 || last.turnsSince > MEMBERSHIP_UNDO_TURNS) return false
  if (!membership || typeof membership !== 'object' || Array.isArray(membership) || !Object.hasOwn(membership, last.cardId)) return false
  if ((membership[last.cardId] ?? null) !== (last.boardId ?? null)) return false
  const prev = last.prevBoardId ?? null
  return prev === null || boards.some(board => board.id === prev)
}

/**
 * askBoardMembership({ message, cards, boards, membership, last, client, thresholds?, timeoutMs?, signal? })
 *  → { status: 'add'|'remove'|'undo'|'none'|'uncertain'|'fallback', cardId?, boardId?, prevBoardId?, cardTitle?, receiptText?, receipt? }
 * One request (board_membership_intent with its card and Board parts). Unsure, unreadable or failed answers never change anything; neither does an
 * unclear card or Board, nor a request the facts do not allow (the card already in that Board, a card in no Board to take out, no change to take back).
 */
export async function askBoardMembership({ message, cards: givenCards, boards: givenBoards, membership = {}, last = null, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.trim() : ''
  const boards = membershipBoards(givenBoards)
  const cards = membershipCards(givenCards)
  if (!text || text.length > 4000) return { status: 'none', reason: 'invalid_input' }
  const canUndo = membershipUndoable({ last, membership, boards })
  const canAdd = cards.some(card => boards.some(board => board.id !== card.boardId))
  const canRemove = cards.some(card => card.boardId !== null && boards.some(board => board.id === card.boardId))
  // Nothing could change whatever the answer: nothing is asked.
  if (!canAdd && !canRemove && !canUndo) return { status: 'none', reason: 'nothing_to_change' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: membershipInput({ message: text, cards, boards }), questions: questionsFor(cards, boards), timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const readOf = name => readChoice(result?.answers, name, { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const read = readOf('board_membership_intent')
  const receipt = { useCase: 'chat.board_membership', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  if (read.value === 'undo') {
    if (!canUndo) return { status: 'none', receipt }
    const prev = last.prevBoardId ?? null
    const cardTitle = cards.find(card => card.id === last.cardId)?.title || titleOf(last.cardTitle)
    if (!cardTitle) return { status: 'none', receipt }
    const boardTitle = prev === null ? null : boards.find(board => board.id === prev).title
    return { status: 'undo', cardId: last.cardId, boardId: prev, prevBoardId: last.boardId ?? null, cardTitle, receiptText: prev === null ? BOARD_MEMBERSHIP_TALK_TEXT.undoneNone(cardTitle) : BOARD_MEMBERSHIP_TALK_TEXT.undoneTo(cardTitle, boardTitle), receipt }
  }
  if (read.value !== 'add' && read.value !== 'remove') return { status: 'none', receipt }
  if (cards.length === 0 || boards.length === 0) return { status: 'none', receipt }
  // The card must be clear. An unsure or 'unclear' answer changes nothing.
  const cardRead = readOf('board_membership_intent_card')
  const cardPick = cardRead.state === 'accepted' ? /^card_(\d{1,2})$/.exec(String(cardRead.value)) : null
  const card = cardPick ? cards[Number(cardPick[1]) - 1] : null
  if (!card) return { status: cardRead.state === 'accepted' ? 'none' : 'uncertain', reason: 'card_unclear', receipt }
  const boardRead = readOf('board_membership_intent_board')
  if (boardRead.state !== 'accepted') return { status: 'uncertain', reason: 'board_unclear', receipt }
  const boardPick = /^board_(\d{1,3})$/.exec(String(boardRead.value))
  const board = boardPick ? boards[Number(boardPick[1]) - 1] : null
  if (board && boardTitleAmbiguous(boards, board)) return { status: 'none', reason: 'board_ambiguous', receipt }
  if (read.value === 'add') {
    if (!board || board.id === card.boardId) return { status: 'none', receipt }
    return { status: 'add', cardId: card.id, boardId: board.id, prevBoardId: card.boardId, cardTitle: card.title, receiptText: BOARD_MEMBERSHIP_TALK_TEXT.added(card.title, board.title), receipt }
  }
  const owner = card.boardId === null ? null : boards.find(item => item.id === card.boardId)
  // Taking out: the card must be in an open Board, and a Board the Message names must be that one.
  if (!owner || (boardPick && board?.id !== owner.id) || (!boardPick && boardRead.value !== 'unnamed')) return { status: 'none', receipt }
  return { status: 'remove', cardId: card.id, boardId: null, prevBoardId: owner.id, cardTitle: card.title, receiptText: BOARD_MEMBERSHIP_TALK_TEXT.removed(card.title, owner.title), receipt }
}

const CHANGES = new Set(['add', 'remove', 'undo'])
const targetOf = store => { try { return typeof store === 'function' ? store() : store } catch { return null } }
const membershipOf = value => {
  const out = Object.create(null)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [id, boardId] of Object.entries(value).slice(0, 400)) if (idOk(id)) out[id] = idOk(boardId) ? boardId : null
  return out
}

/** The persisted receipts of one conversation: [{ runId, answerId, action, cardId, boardId, text }] (empty without a store). */
export function listBoardMembershipReceipts({ store, clientThreadId } = {}) {
  try {
    const rows = targetOf(store)?.listCardBoardTalk?.(clientThreadId)
    return Array.isArray(rows) ? rows.map(r => ({ runId: r.runId, answerId: r.answerId ?? null, action: r.action, cardId: r.cardId, boardId: r.boardId ?? null, text: r.text })) : []
  } catch { return [] }
}

/** Once per turn: the first answer is applied by the screen, a repeat (reload, bridge restart) only shows the same receipt. */
export function createBoardMembershipTalk({ enabled = () => false, client, thresholds, log, store = null, now = Date.now, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = {}) {
  const seen = new Map()
  const keep = (key, value) => { seen.set(key, value); if (seen.size > 200) seen.delete(seen.keys().next().value) }
  return {
    receipts: clientThreadId => (enabled() ? listBoardMembershipReceipts({ store, clientThreadId }) : []),
    async intent(body) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const room = typeof body?.clientThreadId === 'string' && body.clientThreadId.trim() && body.clientThreadId.length <= 300 && !body.clientThreadId.includes('\0') ? body.clientThreadId : null
      const runId = idOk(body?.turn?.runId) ? body.turn.runId : null
      if (!room || !runId) return { status: 'none', reason: 'invalid_input' }
      const answerId = idOk(body?.turn?.answerId) ? body.turn.answerId : null
      const key = `${room}\0${runId}`
      if (seen.has(key)) return { ...seen.get(key), apply: false }
      // The store is the record: a turn that already changed a card's Board is never applied twice, also after a bridge restart.
      let rows = []
      try { rows = targetOf(store)?.listCardBoardTalk?.(room) ?? [] } catch { return { status: 'none' } }
      const kept = rows.find(row => row.runId === runId)
      if (kept) {
        const existing = { status: kept.action, cardId: kept.cardId, boardId: kept.boardId ?? null, receiptText: kept.text }
        keep(key, existing)
        return { ...existing, apply: false }
      }
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { return { status: 'none' } }
      }
      keep(key, { status: 'none' })
      const result = await askBoardMembership({ message: body.message, cards: body.cards, boards: body.boards, membership: membershipOf(body.membership), last: rows.at(-1) ?? null, client, thresholds: resolvedThresholds, timeoutMs })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (!CHANGES.has(pub.status)) {
        const none = { status: 'none' }
        if (pub.status === 'none') keep(key, none)
        else seen.delete(key)
        return none
      }
      const out = { status: pub.status, cardId: pub.cardId, boardId: pub.boardId, receiptText: pub.receiptText }
      // Without the record the change could be applied twice after a restart and could not be taken back: no record, no change.
      let saved
      try {
        saved = targetOf(store)?.recordCardBoardTalk?.({ clientThreadId: room, runId, answerId, action: pub.status, cardId: pub.cardId, boardId: pub.boardId, prevBoardId: pub.prevBoardId, cardTitle: pub.cardTitle, text: pub.receiptText, ts: now() })
      } catch { seen.delete(key); return { status: 'none' } }
      if (!saved) { seen.delete(key); return { status: 'none' } }
      if (saved.inserted === false) {
        const existing = typeof saved.action === 'string' && typeof saved.cardId === 'string' && typeof saved.text === 'string'
          ? { status: saved.action, cardId: saved.cardId, boardId: saved.boardId ?? null, receiptText: saved.text }
          : out
        keep(key, existing)
        return { ...existing, apply: false }
      }
      keep(key, out)
      return { ...out, apply: true }
    },
  }
}
