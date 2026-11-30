// Round k integration (Main): Board consent (L78) reaches a Board Thread through the Board it is bound to (L77).
import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

const body = (id, features) => ({ version: 1, agenda: { id, title: id, ...(features ? { consent: { features, grantedAt: 1 } } : {}) }, cards: [], shapes: [] })
const desk = boards => ({ board: id => (boards[id] ? { head: { body: boards[id] } } : null) })
const runtime = (boards, rooms) => Object.assign(Object.create(CodexChatRuntime.prototype), {
  decisionContext: { placeSource: () => desk(boards) },
  store: { getRoomBoard: room => rooms[room] ?? null },
})
const withEnv = (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  try { return fn() } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
}

test('a Board Thread bound to a Board with consent gets that consent; unbound or binding off gets none', () => {
  const chat = runtime({ a: body('a', ['decisionFirst']), b: body('b') }, { 'room-a': 'a', 'room-b': 'b' })
  const thread = room => ({ board: { room } })
  withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, () => {
    assert.equal(chat.boardConsentAllows({}, thread('room-a'), 'decisionFirst'), true)
    assert.equal(chat.boardConsentAllows({}, thread('room-a'), 'nunchiBrowser'), false)
    assert.equal(chat.boardConsentAllows({}, thread('room-b'), 'decisionFirst'), false)
    assert.equal(chat.boardConsentAllows({}, thread('room-x'), 'decisionFirst'), false)
    // A DM (no context.board) never borrows a Board's consent from a binding.
    assert.equal(chat.boardConsentAllows({}, { clientThreadId: 'room-a' }, 'decisionFirst'), false)
    // A Board chat's own body.boardId comes first.
    assert.equal(chat.boardConsentAllows({ boardId: 'b' }, thread('room-a'), 'decisionFirst'), false)
    assert.equal(chat.boardConsentAllows({ boardId: 'a' }, thread('room-b'), 'decisionFirst'), true)
  })
  withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: undefined }, () => {
    assert.equal(chat.boardConsentAllows({}, thread('room-a'), 'decisionFirst'), false)
  })
  withEnv({ EGDESK_BOARD_CONSENT: undefined, EGDESK_BOARD_THREAD_BIND: 'on' }, () => {
    assert.equal(chat.boardConsentAllows({}, thread('room-a'), 'decisionFirst'), false)
  })
})
