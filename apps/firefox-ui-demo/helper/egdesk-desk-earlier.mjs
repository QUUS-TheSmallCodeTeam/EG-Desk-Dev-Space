/**
 * What stood on the Desk when it was last used before today, so that "go on
 * with what I did yesterday" has an answer. The Desk store already keeps the
 * last point of each day (egdesk-recovery-journal.mjs); this only reads it.
 *
 * An Agent gets the names and ids of the cards closed since, and opens one
 * again by its id. What was in the card goes from the store to the Desk and
 * never passes the Agent.
 */
import { whenSaid } from '../overlay/resources/EGDeskAgentDesk.sys.mjs'

// Cards that come back as they were. A terminal comes back empty, and a conversation is opened from where conversations are listed.
const KINDS = new Set(['browser', 'memo', 'file', 'widget', 'ontology', 'result'])
const SHOWN = 12
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value)
const line = (...values) => {
  for (const value of values) {
    const text = typeof value === 'string' ? value.split('\n').map(part => part.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).find(Boolean) : ''
    if (text) return text.slice(0, 96)
  }
  return ''
}
const hostOf = uri => { try { return new URL(uri).hostname } catch { return '' } }

function nameOf({ type, runtimeState: kept, sourceRef }) {
  if (type === 'memo') return line(kept.text) || '빈 메모'
  if (type === 'file') return line(kept.name, kept.root?.name) || '파일'
  if (type === 'ontology') return '기억 지도'
  return line(kept.title, kept.spec?.title, sourceRef?.title, type === 'browser' ? hostOf(kept.uri) : '') || type
}

/** The cards of a saved Desk that can be opened again one by one. Those of a saved Board come back with their Board. */
export function cardsToReopen(state) {
  const ofBoards = new Set(Object.values(plain(state?.boardProjections?.projections) ? state.boardProjections.projections : {})
    .flatMap(board => (Array.isArray(board?.members) ? board.members : []).map(member => member?.viewId)))
  return (Array.isArray(state?.cards) ? state.cards : [])
    .filter(card => plain(card) && typeof card.id === 'string' && KINDS.has(card.type) && plain(card.runtimeState) && !ofBoards.has(card.id))
    .map(card => ({ id: card.id, kind: card.type, title: nameOf(card) }))
}

/** store: () => the open Desk store, or null while there is none. */
export function createEarlierDesk({ store, now = Date.now } = {}) {
  let kept = null // the last point before one midnight: it does not change while the day lasts

  function lastDay() {
    const today = new Date(now())
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
    if (kept?.midnight === midnight) return kept
    const desk = store?.()
    if (!desk) return null
    for (let before, page; !page || page.hasMore; before = page.nextBefore) {
      page = desk.generations({ limit: 50, ...(before ? { before } : {}) })
      const point = page.generations.find(item => item.createdAt < midnight)
      if (!point) continue
      kept = { midnight, generation: point.generation, at: point.createdAt, cards: cardsToReopen(desk.generation(point.generation).state) }
      return kept
    }
    return null
  }
  const read = () => { try { return lastDay() } catch { return null } } // no history is no reason to hold back the Desk of now

  return {
    /** For the answer about the Desk of now: when it was last used before today, and which of its cards are gone since. */
    since(cardsNow) {
      const day = read()
      if (!day) return null
      const here = new Set((Array.isArray(cardsNow) ? cardsNow : []).map(card => card?.id))
      const gone = day.cards.filter(card => !here.has(card.id))
      return { when: whenSaid(day.at, now()), stillOpen: day.cards.length - gone.length, closedSince: gone.slice(0, SHOWN), ...(gone.length > SHOWN ? { more: gone.length - SHOWN } : {}) }
    },
    /** Where a card named by its id was kept, or null. */
    find(id) {
      const day = read()
      return day?.cards.some(card => card.id === id) ? { generation: day.generation, when: whenSaid(day.at, now()) } : null
    },
  }
}
