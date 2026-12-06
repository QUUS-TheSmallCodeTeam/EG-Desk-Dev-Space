// Place topics in the ontology graph (round l, L103; flag EGDESK_PLACE_TOPICS_GRAPH, default off; works only while EGDESK_PLACE_TOPICS is on too).
// Round j keeps a Board's topics in the Desk store. This also writes them to the ontology as observation edges (topic --discussed_at--> board:<id>),
// so the place and its topics show in the graph. The Desk record stays the source: a Board that is renamed, trashed or deleted is brought in step by syncPlaceGraph.
// Never throws; a graph write is never worth a failed turn or a failed Board save.
import { conceptIdOfTopic, snapshotIdOfTopic, placeTopicsEnabled } from './egdesk-place-topics.mjs'

export const PLACE_TOPICS_GRAPH_FLAG = 'EGDESK_PLACE_TOPICS_GRAPH'
export const placeTopicsGraphEnabled = (graphValue, topicsValue) => placeTopicsEnabled(graphValue) && placeTopicsEnabled(topicsValue)
export const PLACE_GRAPH_RELATION = 'discussed_at'
export const PLACE_GRAPH_NODE_PREFIX = 'board:'
// EGDESK_PERF_BOARD_SCALE-BEGIN
export const PERF_BOARD_SCALE_FLAG = 'EGDESK_PERF_BOARD_SCALE'
function syncPlaceGraphBatched(store, source) {
  const boards = aliveBoards(source)
  const result = store.syncPlaces({ boards, perfBoardScale: true })
  const present = typeof store.placeBoardIds === 'function'
    ? store.placeBoardIds()
    : new Set(store.placeNodes().map(node => node.boardId))
  const batch = []
  for (const [boardId, title] of boards) {
    if (present.has(boardId) || !title.trim()) continue
    const topics = (source.placeTopics?.(boardId) ?? []).map(topic => ({ ...target(topic), title: topic.title, count: topic.count, firstAt: topic.firstAt, lastAt: topic.lastAt, turns: topic.turns })).filter(topic => topic.conceptId || topic.snapshotId)
    if (topics.length) batch.push({ boardId, boardTitle: title, topics, fromDesk: true, at: Date.now() })
  }
  if (batch.length) {
    if (typeof store.applyPlaceObservationsBatch === 'function') store.applyPlaceObservationsBatch(batch)
    else for (const item of batch) store.applyPlaceObservations(item)
  }
  return result
}
// EGDESK_PERF_BOARD_SCALE-END

const target = topic => { const conceptId = conceptIdOfTopic(topic), snapshotId = snapshotIdOfTopic(topic); return conceptId ? { conceptId } : snapshotId ? { snapshotId } : null }
const open = value => { try { return typeof value === 'function' ? value() : value } catch { return null } }

/** After a turn: the picks go to the graph with the same turn id (a repeated turn counts once). → the store result or null. */
export function recordPlaceTopicsGraph({ ontology, desk, boardId, picks, turnId, at } = {}) {
  try {
    const store = open(ontology), source = open(desk)
    if (!store || typeof store.applyPlaceObservations !== 'function' || !source || typeof boardId !== 'string') return null
    const board = source.board?.(boardId)
    const title = typeof board?.title === 'string' ? board.title : ''
    if (!title) return null
    const topics = (Array.isArray(picks) ? picks : []).map(pick => ({ ...target(pick), title: pick.title })).filter(topic => topic.conceptId || topic.snapshotId)
    if (!topics.length) return null
    return store.applyPlaceObservations({ boardId, boardTitle: title, topics, turnId, at })
  } catch { return null }
}

const aliveBoards = source => {
  const map = new Map()
  for (const board of source.listBoards?.()?.boards ?? []) {
    const id = board?.boardId ?? board?.id
    if (typeof id !== 'string' || board.lifecycle === 'trash' || board.lifecycle === 'purge') continue
    let life = 'active'
    try { life = source.boardAgentAskLifecycle?.(id, 'get')?.lifecycle ?? 'active' } catch { life = 'purge' }
    if (life !== 'active' || (board.lifecycle && board.lifecycle !== 'active')) continue
    map.set(id, typeof board.title === 'string' ? board.title : '')
  }
  return map
}

/** Renames and removals (and the return of a restored Board with the topics the Desk still holds). → { changed } or null. */
export function syncPlaceGraph({ ontology, desk } = {}) {
  try {
    const store = open(ontology), source = open(desk)
    if (!store || typeof store.syncPlaces !== 'function' || !source) return null
    // EGDESK_PERF_BOARD_SCALE-BEGIN
    const perfArg = arguments[0]?.perfBoardScale
    if (perfArg === true || (perfArg === undefined && process.env.EGDESK_PERF_BOARD_SCALE === 'on')) return syncPlaceGraphBatched(store, source)
    // EGDESK_PERF_BOARD_SCALE-END
    const boards = aliveBoards(source)
    const result = store.syncPlaces({ boards })
    const present = new Set(store.placeNodes().map(node => node.boardId))
    for (const [boardId, title] of boards) {
      if (present.has(boardId) || !title.trim()) continue
      const topics = (source.placeTopics?.(boardId) ?? []).map(topic => ({ ...target(topic), title: topic.title, count: topic.count, firstAt: topic.firstAt, lastAt: topic.lastAt, turns: topic.turns })).filter(topic => topic.conceptId || topic.snapshotId)
      if (topics.length) store.applyPlaceObservations({ boardId, boardTitle: title, topics, fromDesk: true, at: Date.now() })
    }
    return result
  } catch { return null }
}
