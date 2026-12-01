// What the engine is told about requests that EG-Desk itself handles after the answer (round n, lane talknote).
// Main's real window (Codex DM, EGDESK_BOARD_MEMBERSHIP_BY_TALK on): the person said "put this chat card into the 물류 Board"; the engine answered that no such function
// exists, and right under that answer EG-Desk's own receipt said the card was put into the Board. The engine did not know that EG-Desk reads the person's message once the
// answer has ended and applies such a request itself. The saved procedure already tells its engine (PROCEDURE_TALK_TOOL_NOTE, egdesk-procedure-talk.mjs).
//
// No new flag: a sentence is present only while the flag of its own talk flow is on, and only in the kind of conversation where the screen runs that flow:
//   EGDESK_BOARD_MEMBERSHIP_BY_TALK                             a conversation that is not a Board Thread or Board chat (the screen asks only there)
//   EGDESK_BOARD_BIND_BY_TALK with EGDESK_BOARD_THREAD_BIND     a Board Thread or Board chat
//   EGDESK_CHAT_SETTINGS_BY_TALK                                every conversation
// EGDESK_RUN_PROJECT_BY_TALK has no sentence: that pick is applied before the send, so the engine already works in the chosen project.
// With none of them on the block is absent and the engine's request is byte for byte what it was.
//
// Egress: this text goes to the run's own engine (Codex or Claude) as one entry of the turn's additionalContext (kind 'application'), the way the stopped-command and
// posted-answer notes go. It is fixed words only: no message, no Board name, no card name, no setting value. Nothing goes to the decision model, so
// helper/egdesk-decision-egress.mjs has no entry for it. Whether a message IS such a request stays the decision model's judgment after the turn; code states facts here.
export const TALK_NOTE_KEY = 'egdesk_talk_requests'
export const TALK_NOTE_HEAD = 'EG-Desk fact about this conversation: EG-Desk itself reads the person\'s message once your answer has ended, handles the requests listed below on its own, and shows a receipt line (or one question) under your answer.'
export const TALK_NOTE_MEMBERSHIP = '- Putting this conversation\'s chat card or the card in focus into a Board, taking it out of a Board, or taking that back.'
export const TALK_NOTE_BIND = '- Connecting this conversation to a Board, disconnecting it, or taking that back.'
export const TALK_NOTE_SETTINGS = '- Answering more carefully or faster in this conversation.'
export const TALK_NOTE_TAIL = 'For such a request do not say that you cannot do it or that no such function exists, do not use tools to do it yourself, and do not say it is already done. Acknowledge it in a few words and leave it to EG-Desk. Answer everything else in the message as usual.'

const on = (env, name) => env?.[name] === 'on'

/**
 * The block for one turn, or null when no talk flow of this kind of conversation is on.
 * boardRoom: the turn belongs to a Board Thread or a Board chat (a fact the runtime already holds).
 */
export function talkRequestsNote({ env = process.env, boardRoom = false } = {}) {
  const lines = []
  if (!boardRoom && on(env, 'EGDESK_BOARD_MEMBERSHIP_BY_TALK')) lines.push(TALK_NOTE_MEMBERSHIP)
  if (boardRoom && on(env, 'EGDESK_BOARD_BIND_BY_TALK') && on(env, 'EGDESK_BOARD_THREAD_BIND')) lines.push(TALK_NOTE_BIND)
  if (on(env, 'EGDESK_CHAT_SETTINGS_BY_TALK')) lines.push(TALK_NOTE_SETTINGS)
  return lines.length ? [TALK_NOTE_HEAD, ...lines, TALK_NOTE_TAIL].join('\n') : null
}
