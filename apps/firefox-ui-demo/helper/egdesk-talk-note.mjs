// What the engine is told about requests that EG-Desk itself handles after the answer (round n, lane talknote).
// Main's real window (Codex DM, EGDESK_BOARD_MEMBERSHIP_BY_TALK on): the person said "put this chat card into the 물류 Board"; the engine answered that no such function
// exists, and right under that answer EG-Desk's own receipt said the card was put into the Board. The engine did not know that EG-Desk reads the person's message once the
// answer has ended and applies such a request itself. The saved procedure already tells its engine (PROCEDURE_TALK_TOOL_NOTE, egdesk-procedure-talk.mjs).
//
// Round n (lane talknote2), seen with a real model: to "put this chat card into the 물류 Board" the engine answered that it would request it. The engine requests
// nothing (the screen reads the message by itself), and the sentence repeated what the receipt under the answer shows. So the block now says: for that part of the
// message state no outcome and no promise, request nothing, and answer the rest as usual; a message that is only such a request gets one short neutral acknowledgement.
//
// No new flag: a sentence is present only while the flag of its own talk flow is on, and only in the kind of conversation where the screen runs that flow:
//   EGDESK_BOARD_MEMBERSHIP_BY_TALK                             a conversation that is not a Board Thread or Board chat (the screen asks only there)
//   EGDESK_SHOW_BY_TALK                                         a conversation that is not a Board Thread or Board chat (round o: the screen brings a card into view; the engine neither promises nor reports it)
//   EGDESK_BOARD_OPEN_BY_TALK                                   a conversation that is not a Board Thread or Board chat (round p: the screen opens or switches to a saved Board; the engine neither promises nor reports it)
//   EGDESK_MEMORY_SHOW_BY_TALK                                  a conversation that is not a Board Thread or Board chat (round p: the screen opens the Ontology window on a remembered thing; the engine neither promises nor reports it)
//   EGDESK_MEMO_BY_TALK                                         a conversation that is not a Board Thread or Board chat (round p: the screen makes a memo card; the engine neither promises nor reports it)
//   EGDESK_BOARD_BIND_BY_TALK with EGDESK_BOARD_THREAD_BIND     a Board Thread or Board chat
//   EGDESK_PROCEDURE_BY_TALK with EGDESK_BROWSER_PROCEDURES     every conversation (the screen acts only where a procedure was run or saved)
//   EGDESK_CHAT_SETTINGS_BY_TALK                                every conversation
//   EGDESK_MEMBRAIN_AUTO with EGDESK_MEMBRAIN_ONTOLOGY          every conversation
// EGDESK_RUN_PROJECT_BY_TALK has no sentence: that pick is applied before the send, so the engine already works in the chosen project.
// With none of them on the block is absent and the engine's request is byte for byte what it was.
//
// Egress: this text goes to the run's own engine (Codex or Claude) as one entry of the turn's additionalContext (kind 'application'), the way the stopped-command and
// posted-answer notes go. It is fixed words only: no message, no Board name, no card name, no setting value. Nothing goes to the decision model, so
// helper/egdesk-decision-egress.mjs has no entry for it. Whether a message IS such a request stays the decision model's judgment after the turn; code states facts here.
export const TALK_NOTE_KEY = 'egdesk_talk_requests'
export const TALK_NOTE_HEAD = 'EG-Desk fact about this conversation: once your answer has ended, the screen itself reads the person\'s message and handles the kinds of request listed below. You request nothing and apply nothing. The screen shows what came of it in its own receipt line (or one question) under your answer, and it may not apply the change when it is not sure.'
export const TALK_NOTE_MEMBERSHIP = '- Putting this conversation\'s chat card or the card in focus into a Board, taking it out of a Board, or taking that back.'
export const TALK_NOTE_SHOW = '- Showing a card that is on the Desk (bringing it into view and marking it).'
export const TALK_NOTE_OPEN = '- Opening or switching to a saved Board, or going back to the Board that was in view before.'
export const TALK_NOTE_FLOW = '- Laying out a diagram of a remembered thing on the Desk.'
export const TALK_NOTE_MEMSHOW = '- Showing what is remembered about a thing (opening the memory map on it).'
export const TALK_NOTE_MEMO = '- Keeping something as a memo card on the Desk, or taking back the memo just kept.'
export const TALK_NOTE_BIND = '- Connecting this conversation to a Board, disconnecting it, or taking that back.'
export const TALK_NOTE_PROCEDURE = '- Correcting a saved browser procedure of this conversation (removing a step, changing a confirmation), or taking that back.'
export const TALK_NOTE_SETTINGS = '- Answering more carefully or faster in this conversation.'
export const TALK_NOTE_MEMORY = '- Keeping something in memory, or cancelling or correcting what was just recorded.'
export const TALK_NOTE_TAIL = 'For that part of the message: do not promise or report an outcome, do not say that you will request, pass on or apply it, do not say that it is done or will be done, do not say that you cannot do it or that no such function exists, and do not use tools to do it yourself. Do not repeat what the receipt shows. Answer the rest of the message as usual. When the message is only such a request, answer with one short neutral acknowledgement that states no outcome.'

const on = (env, name) => env?.[name] === 'on'

/**
 * The block for one turn, or null when no talk flow of this kind of conversation is on.
 * boardRoom: the turn belongs to a Board Thread or a Board chat (a fact the runtime already holds).
 * efforts: the turn's engine has an answer strength the screen can change (Antigravity has none).
 * usable: the Decision model can be asked right now (mode 'on' or 'advisory' and a saved key). Default true; the runtime passes the fact.
 */
export function talkRequestsNote({ env = process.env, boardRoom = false, usable = true, efforts = true } = {}) {
  // Round o (fixready): the screen applies nothing while the Decision model is off or has no saved key, so then nothing is promised to the engine (as with every flag off).
  if (usable !== true) return null
  if (efforts !== true) env = { ...env, EGDESK_CHAT_SETTINGS_BY_TALK: 'off' } // the engine has no answer strength to choose: the screen never asks for a change there
  const lines = []
  if (!boardRoom && on(env, 'EGDESK_BOARD_MEMBERSHIP_BY_TALK')) lines.push(TALK_NOTE_MEMBERSHIP)
  if (!boardRoom && on(env, 'EGDESK_SHOW_BY_TALK')) lines.push(TALK_NOTE_SHOW)
  if (!boardRoom && on(env, 'EGDESK_BOARD_OPEN_BY_TALK')) lines.push(TALK_NOTE_OPEN)
  if (!boardRoom && on(env, 'EGDESK_MEMORY_FLOW_BY_TALK')) lines.push(TALK_NOTE_FLOW)
  if (!boardRoom && on(env, 'EGDESK_MEMORY_SHOW_BY_TALK')) lines.push(TALK_NOTE_MEMSHOW)
  if (!boardRoom && on(env, 'EGDESK_MEMO_BY_TALK')) lines.push(TALK_NOTE_MEMO)
  if (boardRoom && on(env, 'EGDESK_BOARD_BIND_BY_TALK') && on(env, 'EGDESK_BOARD_THREAD_BIND')) lines.push(TALK_NOTE_BIND)
  if (on(env, 'EGDESK_PROCEDURE_BY_TALK') && on(env, 'EGDESK_BROWSER_PROCEDURES')) lines.push(TALK_NOTE_PROCEDURE)
  if (on(env, 'EGDESK_CHAT_SETTINGS_BY_TALK')) lines.push(TALK_NOTE_SETTINGS)
  if (on(env, 'EGDESK_MEMBRAIN_AUTO') && on(env, 'EGDESK_MEMBRAIN_ONTOLOGY')) lines.push(TALK_NOTE_MEMORY)
  return lines.length ? [TALK_NOTE_HEAD, ...lines, TALK_NOTE_TAIL].join('\n') : null
}
