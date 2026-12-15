import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// Showing a card by talking (flag EGDESK_SHOW_BY_TALK, default off; DM conversations only, round o lane SHOWBYTALK).
// After a human message's answer is finished, the decision model answers one question (show_card_pick): does the message ask to be shown one of the
// listed cards that is on the Desk, and which? Sure enough: the screen brings that card into view (the smallest camera pan; this is navigation the
// person asked for) and rings it once. Nothing else changes; no receipt sentence is made (the result is on screen) and nothing is recorded.
// Code decides only facts (is the card listed). No word list decides. The decision model sees the cards as numbers with their kind, focus and whether
// it is this conversation's own chat card; a card's name never leaves the device (same rule as helper/egdesk-board-membership-talk.mjs).

// A findable record of what was shown would be one new person-facing sentence; none is shown by default (승인 대기).
export const SHOW_BY_TALK_TEXT = Object.freeze({ receipt: null })

export const SHOW_MAX_CARDS = 30
export const SHOW_KINDS = Object.freeze(['browser', 'terminal', 'settings', 'ontology', 'chat', 'input-evidence', 'result', 'memo', 'file', 'card'])
export const SHOW_QUESTION = 'Does the Message ask the assistant to SHOW the person a card that is on the Desk, that is, to bring it into view or say where it is on the screen? Name that card with its number (card_N). Answer none when the Message is about anything else, including work to do with a card, putting a card into a Board, opening or switching to a Board, viewing what is remembered about a concept in the memory map, opening a new card, closing or arranging cards, pure negations asking not to show a card, quoted or hypothetical examples of show requests, or a card that is not listed, and when multiple unfocused cards have the same kind so it is ambiguous which listed card is meant or it does not make clear which listed card it means. Cards are given only as numbers with their kind so you know what exists.'

const idOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
const sameCardDescriptor = (a, b) => a.kind === b.kind && a.self === b.self && a.focused === b.focused
const cardDescriptorAmbiguous = (cards, target) => cards.filter(item => sameCardDescriptor(item, target)).length > 1

/** The cards that can be meant: [{ id, kind, focused, self }] with a valid id, ids once, first SHOW_MAX_CARDS. No name is kept. */
export function showCards(cards) {
  const out = []
  const seen = new Set()
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!idOk(card?.id) || seen.has(card.id)) continue
    seen.add(card.id)
    out.push({ id: card.id, kind: SHOW_KINDS.includes(card.kind) ? card.kind : 'card', focused: card.focused === true, self: card.self === true })
    if (out.length >= SHOW_MAX_CARDS) break
  }
  return out
}

/** The request's input: the cards by number (kind, own chat card or not, focused or not) and the person's message. Never a card name. */
export function showInput({ message, cards } = {}) {
  const list = Array.isArray(cards) ? cards : []
  const lines = list.map((card, i) => `${i + 1}. kind: ${card.kind}; ${card.self ? "this conversation's own chat card" : 'another card'}; ${card.focused ? 'focused now' : 'not focused'}`).join('\n')
  return `Cards:\n${lines}\n\nMessage:\n${String(message ?? '').normalize('NFC').trim()}`
}

const questionFor = cards => choiceQuestion('show_card_pick', SHOW_QUESTION, [
  ...cards.map((card, i) => ({ value: `card_${i + 1}`, description: `The Message asks to be shown card ${i + 1}.` })),
  { value: 'none', description: 'The Message asks to be shown no listed card (including pure negations, quoted examples, opening a Board, viewing a concept in the memory map, or when multiple unfocused cards of the same kind make the target ambiguous).' },
])

/**
 * askShowCard({ message, cards, client, thresholds?, timeoutMs?, signal? }) → { status: 'show'|'none'|'uncertain'|'fallback', cardId?, receipt? }
 * One question. An unsure, unreadable or failed answer shows nothing; neither does 'none' or a number that is not listed.
 */
export async function askShowCard({ message, cards: givenCards, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.normalize('NFC').trim() : ''
  const cards = showCards(givenCards)
  if (!text || text.length > 4000) return { status: 'none', reason: 'invalid_input' }
  if (!cards.length) return { status: 'none', reason: 'no_cards' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: showInput({ message: text, cards }), questions: [questionFor(cards)], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const read = readChoice(result?.answers, 'show_card_pick', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.show_card', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  const pick = /^card_([1-9]\d?)$/.exec(String(read.value))
  const card = pick ? cards[Number(pick[1]) - 1] : null
  if (!card) return { status: 'none', receipt }
  if (cardDescriptorAmbiguous(cards, card)) return { status: 'none', reason: 'card_ambiguous', receipt }
  return { status: 'show', cardId: card.id, receipt }
}

/** Once per turn: the first answer is applied by the screen, a repeat only says the same without applying. Nothing is stored. */
export function createShowByTalk({ enabled = () => false, client, thresholds, log, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = {}) {
  const seen = new Map()
  const inFlight = new Map()
  const keep = (key, value) => { seen.set(key, value); if (seen.size > 200) seen.delete(seen.keys().next().value) }
  return {
    async intent(body, { signal } = {}) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const room = typeof body?.clientThreadId === 'string' && body.clientThreadId.trim() && body.clientThreadId.length <= 300 && !body.clientThreadId.includes('\0') ? body.clientThreadId : null
      const runId = typeof body?.turn?.runId === 'string' && body.turn.runId.trim() && body.turn.runId.length <= 300 && !body.turn.runId.includes('\0') ? body.turn.runId : null
      if (!room || !runId) return { status: 'none', reason: 'invalid_input' }
      const key = `${room}\0${runId}`
      if (seen.has(key)) return { ...seen.get(key), apply: false }
      if (inFlight.has(key)) return { ...(await inFlight.get(key)), apply: false }
      let settle
      const pending = new Promise(resolve => { settle = resolve })
      inFlight.set(key, pending)
      let decided = { status: 'none' }
      try {
        let resolvedThresholds
        try { resolvedThresholds = typeof thresholds === 'function' ? thresholds() : thresholds } catch { resolvedThresholds = undefined }
        const result = await askShowCard({ message: body.message, cards: body.cards, client, thresholds: resolvedThresholds, timeoutMs, signal })
        const { receipt, ...pub } = result
        if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
        if (pub.status !== 'show') {
          if (pub.status !== 'fallback' && pub.status !== 'uncertain') keep(key, decided)
          return decided
        }
        decided = { status: 'show', cardId: pub.cardId }
        keep(key, decided)
        return { ...decided, apply: true }
      } finally {
        inFlight.delete(key)
        settle(decided)
      }
    },
  }
}
