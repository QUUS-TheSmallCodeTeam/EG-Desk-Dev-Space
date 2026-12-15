// Place topics (round j, L70; flag EGDESK_PLACE_TOPICS, default off): what has been talked about in a place (a Board).
// The link between a place and a topic is never made by hand. When a turn that started on a Board ends, the ontology items the decision model
// attached to that turn (id `ontology:...`, with their time slice) are written down as that Board's topic evidence: turn id, time, count.
// MemBrain owns the ontology itself; this only records which of its items came up where. Pure functions, no I/O.

import { isOntologySelfDescription } from './egdesk-context-setup.mjs'

const text = value => (typeof value === 'string' ? value.trim() : '')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const clampLimit = (limit, fallback) => (typeof limit === 'number' && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : fallback)

export const PLACE_TOPICS_FLAG = 'EGDESK_PLACE_TOPICS'
export const PLACE_TOPIC_PREFIX = 'ontology:'
export const PLACE_TOPIC_SNAPSHOT_PREFIX = 'ontology-snapshot:' // L74: an ontology snapshot (e.g. 회사 서버 · 현재) is a topic too
const topicPrefixOf = id => (id.startsWith(PLACE_TOPIC_PREFIX) ? PLACE_TOPIC_PREFIX : id.startsWith(PLACE_TOPIC_SNAPSHOT_PREFIX) ? PLACE_TOPIC_SNAPSHOT_PREFIX : '')
export const PLACE_TOPIC_LIMIT = 30 // topics kept per Board (least recently talked about leaves first)
export const PLACE_TOPIC_TURNS_KEPT = 5 // turn ids kept per topic
export const PLACE_TOPIC_SHOWN = 4 // topic cards on the Board region, and topics in the pre-turn summary
export const PLACE_TOPIC_SLICES = Object.freeze(['past', 'present', 'planned', 'hypothetical', 'unknown'])
// The one place for the words people read (not yet approved: reported to Main).
export const PLACE_TOPIC_TEXT = Object.freeze({
  summaryLabel: '이 보드의 주제',
  groupLabel: '이 보드의 주제',
  chipHint: '기억 지도에서 열기',
  slices: Object.freeze({ past: '과거', present: '현재', planned: '계획', hypothetical: '가정', unknown: '시점 불명' }),
})

export const placeTopicsEnabled = value => value === true || value === 'on'

export const PLACE_TOPIC_SELF_TYPES = Object.freeze([
  'representative', 'output', 'action', 'canonical_entity', 'product_concept',
  'relation_map', 'primitive', 'actor', 'reference', 'runtime_surface', 'place',
])
export const PLACE_TOPIC_SELF_IDS = Object.freeze([
  'time.present', 'time.future', 'time.past', 'time.multiverse',
  'output.structured', 'action.execution',
  'entity.chat_memory', 'entity.desktop_runtime', 'entity.llm_chat_session',
  'egdesk.agenda', 'egdesk.card', 'egdesk.desk', 'egdesk.run_bubble', 'egdesk.run_playback',
  'egdesk.world', 'egdesk.ontology.index', 'egdesk.ontology.schema', 'egdesk.ontology.canvas_rendering_plan',
  'map.llm_chat_runtime_assembly', 'map.local_runtime_inventory',
  'source.ref', 'actor.runtime',
  'history.chat', 'history.git', 'history.tool', 'logs.execution', 'revisions.file',
  'candidate.future', 'goal', 'plan', 'task', 'vision',
  'repo.code', 'surface.browser', 'surface.cloud', 'surface.files',
  'desktop', 'terminal',
  'architecture.runtime', 'operation.layer', 'reality.base', 'alternate.plan', 'simulated.state',
])
const PLACE_TOPIC_SELF_ID_SET = new Set(PLACE_TOPIC_SELF_IDS)
const PLACE_TOPIC_SELF_PREFIXES = Object.freeze([
  'ontology.', 'projection.', 'facet.', 'facets/', 'axis.', 'axes/', 'binding.',
  'view.', 'egdesk.', 'time.', 'output.', 'entity.', 'map.', 'history.',
  'logs.', 'revisions.', 'surface.', 'board:',
])

/** True when an ontology node describes EG-Desk/ontology meta concepts rather than a user discussion topic. */
export function isPlaceTopicSelfNode(node) {
  if (!record(node)) return false
  if (isOntologySelfDescription(node)) return true
  return typeof node.type === 'string' && PLACE_TOPIC_SELF_TYPES.includes(node.type)
}

/** Fallback id check used when SELF_SKIP=on and a node is not resolved from the ontology graph. */
export function isPlaceTopicSelfConceptId(conceptId) {
  const id = text(conceptId)
  if (!id) return false
  if (PLACE_TOPIC_SELF_ID_SET.has(id)) return true
  return PLACE_TOPIC_SELF_PREFIXES.some(prefix => id.startsWith(prefix))
}

function buildNodeMap(graph) {
  if (!record(graph) || !Array.isArray(graph.nodes)) return null
  const byId = new Map()
  for (const node of graph.nodes) if (record(node) && typeof node.id === 'string') byId.set(node.id, node)
  return byId
}

/** True when a place topic (`ontology:<id>`) is a system self-description concept. Snapshot topics (`ontology-snapshot:...`) are never skipped. */
export function isPlaceTopicSelfTopic(topic, graph = null) {
  const id = text(typeof topic === 'string' ? topic : topic?.id)
  if (!id.startsWith(PLACE_TOPIC_PREFIX)) return false
  const conceptId = id.slice(PLACE_TOPIC_PREFIX.length)
  const nodesById = graph instanceof Map ? graph : buildNodeMap(graph)
  if (nodesById?.has(conceptId)) return isPlaceTopicSelfNode(nodesById.get(conceptId))
  return isPlaceTopicSelfConceptId(conceptId)
}

/** Drops system self-description topics when `selfSkip` is true; returns the input order unchanged while false. */
export function filterPlaceTopics(topics, options = {}) {
  const { selfSkip = false, graph = null } = record(options) ? options : {}
  const list = Array.isArray(topics) ? topics : []
  if (selfSkip !== true) return list
  const nodesById = buildNodeMap(graph)
  return list.filter(topic => !isPlaceTopicSelfTopic(topic, nodesById))
}

/** The ontology items (concepts `ontology:...` and snapshots `ontology-snapshot:...`) among a turn's selected items (decision model result.selected): [{ id, title, timeSlice }] without repeats. */
export function placeTopicPicks(selected, options = null) {
  const selfSkip = options?.selfSkip === true
  const nodesById = selfSkip ? buildNodeMap(options?.graph) : null
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(selected) ? selected : []) {
    if (!record(item)) continue
    const id = text(item.id)
    const prefix = topicPrefixOf(id)
    if (!prefix || id.length > 200 || id.length === prefix.length || /[\0\n]/.test(id) || seen.has(id)) continue
    if (selfSkip && isPlaceTopicSelfTopic(id, nodesById)) continue
    seen.add(id)
    const slice = PLACE_TOPIC_SLICES.includes(item.timeSlice) ? item.timeSlice : 'unknown'
    out.push({ id, title: text(item.title).slice(0, 200) || id.slice(prefix.length), timeSlice: slice })
  }
  return out
}

/** Reads a stored value back; anything broken is dropped, never thrown. → [{ id, title, timeSlice, count, firstAt, lastAt, turns: [{ turnId, at }] }] */
export function normalizeTopics(raw) {
  let value = raw
  if (typeof raw === 'string') { try { value = JSON.parse(raw) } catch { return [] } }
  const list = Array.isArray(value?.topics) ? value.topics : []
  const out = []
  for (const item of list) {
    if (!record(item)) continue
    const id = text(item.id)
    const prefix = topicPrefixOf(id)
    if (!prefix || id.length > 200 || id.length === prefix.length || /[\0\n]/.test(id)) continue
    const turns = (Array.isArray(item.turns) ? item.turns : []).filter(turn => record(turn) && text(turn.turnId)).map(turn => ({
      turnId: text(turn.turnId).slice(0, 200), at: Number.isFinite(turn.at) ? turn.at : 0 })).slice(-PLACE_TOPIC_TURNS_KEPT)
    out.push({ id, title: text(item.title).slice(0, 200) || id.slice(prefix.length),
      timeSlice: PLACE_TOPIC_SLICES.includes(item.timeSlice) ? item.timeSlice : 'unknown',
      count: Number.isSafeInteger(item.count) && item.count > 0 ? item.count : 1,
      firstAt: Number.isFinite(item.firstAt) ? item.firstAt : 0, lastAt: Number.isFinite(item.lastAt) ? item.lastAt : 0, turns })
  }
  return out
}

/** Adds one turn's picks. A repeated turn id counts once. → the new list (most recent first), at most `limit` long. */
export function mergeTopics(existing, picks, options = {}) {
  const { turnId, at, limit = PLACE_TOPIC_LIMIT } = record(options) ? options : {}
  const max = clampLimit(limit, PLACE_TOPIC_LIMIT)
  const turn = text(turnId)
  const when = Number.isFinite(at) ? at : 0
  const list = normalizeTopics({ topics: existing })
  if (!turn) return list.sort(byRecent).slice(0, max)
  for (const rawPick of Array.isArray(picks) ? picks : []) {
    if (!record(rawPick)) continue
    const id = text(rawPick.id)
    const prefix = topicPrefixOf(id)
    if (!prefix || id.length > 200 || id.length === prefix.length || /[\0\n]/.test(id)) continue
    const title = text(rawPick.title).slice(0, 200) || id.slice(prefix.length)
    const timeSlice = PLACE_TOPIC_SLICES.includes(rawPick.timeSlice) ? rawPick.timeSlice : 'unknown'
    const found = list.find(item => item.id === id)
    if (found) {
      if (found.turns.some(item => item.turnId === turn)) continue
      found.count += 1; found.lastAt = when; found.title = title || found.title; found.timeSlice = timeSlice
      found.turns = [...found.turns, { turnId: turn, at: when }].slice(-PLACE_TOPIC_TURNS_KEPT)
    } else list.push({ id, title, timeSlice, count: 1, firstAt: when, lastAt: when, turns: [{ turnId: turn, at: when }] })
  }
  return list.sort(byRecent).slice(0, max)
}
const byRecent = (a, b) => b.lastAt - a.lastAt || b.count - a.count || a.id.localeCompare(b.id)

/** The topics to show: most recently talked about first. */
export function shownTopics(topics, limit = PLACE_TOPIC_SHOWN) { return normalizeTopics({ topics }).sort(byRecent).slice(0, clampLimit(limit, PLACE_TOPIC_SHOWN)) }
// Round j (Main, iso): the route gives more than the screen shows, so that same-name cards are folded before 4 are kept
// (it returned the 4 newest, and folding '회사 서버' into '회사 서버 · 계획' left 3 cards).
export const PLACE_TOPIC_ROUTE_LIMIT = 12
const sliceLabel = slice => (typeof slice === 'string' && Object.hasOwn(PLACE_TOPIC_TEXT.slices, slice) ? PLACE_TOPIC_TEXT.slices[slice] : null)
const timedTopic = topic => isSnapshotTopic(topic) || (topic?.timeSlice !== 'unknown' && Boolean(sliceLabel(topic?.timeSlice)))
/** The screen's folding (topicChips) for the summary line: a name shown with its time leaves out the same name without one; the same name and time once. */
export function foldTopics(topics) {
  const list = Array.isArray(topics) ? topics.filter(record) : []
  const timedNames = new Set(list.filter(timedTopic).map(topicName))
  const seen = new Set()
  const out = []
  for (const topic of list) {
    const name = topicName(topic)
    if (!timedTopic(topic) && timedNames.has(name)) continue
    const sliceKey = sliceLabel(topic.timeSlice) ? topic.timeSlice : 'unknown'
    const key = `${name}\u0000${sliceKey}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(topic)
  }
  return out
}

export const isSnapshotTopic = topic => text(topic?.id).startsWith(PLACE_TOPIC_SNAPSHOT_PREFIX)
// A snapshot title already ends in its time (`회사 서버 · 현재`); the topic name is what stands before that tail. The same rule as the screen side.
const SNAPSHOT_TAIL = /\s*[·・]\s*(?:과거|현재|미래|계획|가정|시점 불명|past|present|future|planned|hypothetical)\s*$/i
export function topicName(topic) {
  const title = text(topic?.title).normalize('NFC')
  // Round j (Main, iso): an `ontology:` item with a known time (a snapshot's own document node) drops its tail too, as on the screen.
  const timed = topic?.timeSlice !== 'unknown' && Boolean(sliceLabel(topic?.timeSlice))
  return isSnapshotTopic(topic) || timed ? (title.replace(SNAPSHOT_TAIL, '').trim() || title) : title
}
/** `회사 서버 · 현재` : the name and its time slice (the card text). A snapshot's own time tail is not said twice. */
export function topicLabel(topic) { return `${topicName(topic)} · ${sliceLabel(topic?.timeSlice) || PLACE_TOPIC_TEXT.slices.unknown}` }

/** The line added to a place candidate's summary: `이 장소의 주제: A (현재), B (계획)`. '' without topics. */
export function topicSummaryLine(topics, limit = PLACE_TOPIC_SHOWN) {
  const shown = foldTopics(shownTopics(topics, PLACE_TOPIC_ROUTE_LIMIT)).slice(0, clampLimit(limit, PLACE_TOPIC_SHOWN))
  if (!shown.length) return ''
  return `${PLACE_TOPIC_TEXT.summaryLabel}: ${shown.map(topic => `${topicName(topic)} (${sliceLabel(topic?.timeSlice) || PLACE_TOPIC_TEXT.slices.unknown})`).join(', ')}`
}

/** The concept id the ontology window knows (`ontology:server` → `server`). '' for a snapshot topic. */
export function conceptIdOfTopic(topic) { const id = text(topic?.id); return id.startsWith(PLACE_TOPIC_PREFIX) ? id.slice(PLACE_TOPIC_PREFIX.length) : '' }
/** The ontology snapshot id (`ontology-snapshot:company-server@present` → `company-server@present`). '' for a concept topic. */
export function snapshotIdOfTopic(topic) { const id = text(topic?.id); return id.startsWith(PLACE_TOPIC_SNAPSHOT_PREFIX) ? id.slice(PLACE_TOPIC_SNAPSHOT_PREFIX.length) : '' }
