// Place topics in the ontology graph (round l, L103; flag EGDESK_PLACE_TOPICS_GRAPH, default off; works only while EGDESK_PLACE_TOPICS is on too).
// Round j keeps a Board's topics in the Desk store. This also writes them to the ontology as observation edges (topic --discussed_at--> board:<id>),
// so the place and its topics show in the graph. The Desk record stays the source: a Board that is renamed, trashed or deleted is brought in step by syncPlaceGraph.
// Never throws; a graph write is never worth a failed turn or a failed Board save.
import { conceptIdOfTopic, filterPlaceTopics, snapshotIdOfTopic, placeTopicsEnabled } from './egdesk-place-topics.mjs'

export const PLACE_TOPICS_GRAPH_FLAG = 'EGDESK_PLACE_TOPICS_GRAPH'
export const placeTopicsGraphEnabled = (graphValue, topicsValue) => placeTopicsEnabled(graphValue) && placeTopicsEnabled(topicsValue)
export const PLACE_GRAPH_RELATION = 'discussed_at'
export const PLACE_GRAPH_NODE_PREFIX = 'board:'
// EGDESK_PERF_BOARD_SCALE-BEGIN
export const PERF_BOARD_SCALE_FLAG = 'EGDESK_PERF_BOARD_SCALE'
function syncPlaceGraphBatched(store, source, filterOpts = null) {
  const boards = aliveBoards(source)
  const result = store.syncPlaces({ boards, perfBoardScale: true })
  const batch = deskObservationItems(source, boards, Date.now(), filterOpts)
  if (batch.length) {
    if (typeof store.applyPlaceObservationsBatch === 'function') store.applyPlaceObservationsBatch(batch)
    else {
      const pending = typeof store.pendingPlaceObservations === 'function' ? store.pendingPlaceObservations(batch) : batch
      for (const item of pending) store.applyPlaceObservations(item)
    }
  }
  return result
}
// EGDESK_PERF_BOARD_SCALE-END

const target = topic => { const conceptId = conceptIdOfTopic(topic), snapshotId = snapshotIdOfTopic(topic); return conceptId ? { conceptId } : snapshotId ? { snapshotId } : null }
const open = value => { try { return typeof value === 'function' ? value() : value } catch { return null } }
const safeGraphOf = store => { try { return typeof store?.readGraph === 'function' ? store.readGraph() : null } catch { return null } }
const resolveSelfSkip = flag => (flag === true ? true : flag === false ? false : process.env.EGDESK_ONTOLOGY_SELF_SKIP === 'on')
const deskTopics = (source, boardId, filterOpts = null) => {
  const raw = source.placeTopics?.(boardId)
  const list = Array.isArray(raw) ? raw.filter(topic => topic && typeof topic === 'object') : []
  const kept = filterOpts?.selfSkip === true ? filterPlaceTopics(list, filterOpts) : list
  return kept
    .map(topic => ({ ...target(topic), title: topic.title, count: topic.count, firstAt: topic.firstAt, lastAt: topic.lastAt, turns: topic.turns }))
    .filter(topic => topic.conceptId || topic.snapshotId)
}
const deskObservationItems = (source, boards, at = Date.now(), filterOpts = null) => {
  const items = []
  for (const [boardId, title] of boards) {
    if (!title.trim()) continue
    const topics = deskTopics(source, boardId, filterOpts)
    if (topics.length) items.push({ boardId, boardTitle: title, topics, fromDesk: true, at })
  }
  return items
}

/** After a turn: the picks go to the graph with the same turn id (a repeated turn counts once). → the store result or null. */
export function recordPlaceTopicsGraph(options = {}) {
  try {
    const { ontology, desk, boardId, picks, turnId, at, selfSkip } = options && typeof options === 'object' ? options : {}
    const store = open(ontology), source = open(desk)
    if (!store || typeof store.applyPlaceObservations !== 'function' || !source || typeof boardId !== 'string' || !boardId.trim()) return null
    const board = source.board?.(boardId)
    if (!board || (board.lifecycle && board.lifecycle !== 'active')) return null
    if (typeof source.boardAgentAskLifecycle === 'function') {
      let life = 'active'
      try { life = source.boardAgentAskLifecycle(boardId, 'get')?.lifecycle ?? 'active' } catch { life = 'purge' }
      if (life !== 'active') return null
    }
    const title = typeof board.title === 'string' ? board.title : ''
    if (!title.trim()) return null
    const skipOn = resolveSelfSkip(selfSkip)
    const safePicks = Array.isArray(picks) ? picks.filter(pick => pick && typeof pick === 'object') : []
    const list = skipOn ? filterPlaceTopics(safePicks, { selfSkip: true, graph: safeGraphOf(store) }) : safePicks
    const topics = list.map(pick => ({ ...target(pick), title: pick.title })).filter(topic => topic.conceptId || topic.snapshotId)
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
export function syncPlaceGraph(options = {}) {
  try {
    const { ontology, desk, selfSkip } = options && typeof options === 'object' ? options : {}
    const store = open(ontology), source = open(desk)
    if (!store || typeof store.syncPlaces !== 'function' || !source) return null
    const skipOn = resolveSelfSkip(selfSkip)
    const filterOpts = skipOn ? { selfSkip: true, graph: safeGraphOf(store) } : null
    // EGDESK_PERF_BOARD_SCALE-BEGIN
    const perfArg = options?.perfBoardScale
    if (perfArg === true || (perfArg === undefined && !['off', '0', 'false', 'no', 'disabled'].includes(String(process.env.EGDESK_PERF_BOARD_SCALE ?? '').trim().toLowerCase()))) return syncPlaceGraphBatched(store, source, filterOpts)
    // EGDESK_PERF_BOARD_SCALE-END
    const boards = aliveBoards(source)
    const result = store.syncPlaces({ boards })
    const items = deskObservationItems(source, boards, Date.now(), filterOpts)
    const pending = typeof store.pendingPlaceObservations === 'function' ? store.pendingPlaceObservations(items) : items
    for (const item of pending) store.applyPlaceObservations(item)
    return result
  } catch { return null }
}
