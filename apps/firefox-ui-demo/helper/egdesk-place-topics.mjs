// Place topics (round j, L70; flag EGDESK_PLACE_TOPICS, default off): what has been talked about in a place (a Board).
// The link between a place and a topic is never made by hand. When a turn that started on a Board ends, the ontology items the decision model
// attached to that turn (id `ontology:...`, with their time slice) are written down as that Board's topic evidence: turn id, time, count.
// MemBrain owns the ontology itself; this only records which of its items came up where. Pure functions, no I/O.

const text = value => (typeof value === 'string' ? value.trim() : '')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export const PLACE_TOPICS_FLAG = 'EGDESK_PLACE_TOPICS'
export const PLACE_TOPIC_PREFIX = 'ontology:'
export const PLACE_TOPIC_LIMIT = 30 // topics kept per Board (least recently talked about leaves first)
export const PLACE_TOPIC_TURNS_KEPT = 5 // turn ids kept per topic
export const PLACE_TOPIC_SHOWN = 4 // topic cards on the Board region, and topics in the pre-turn summary
export const PLACE_TOPIC_SLICES = Object.freeze(['past', 'present', 'planned', 'hypothetical', 'unknown'])
// The one place for the words people read (not yet approved: reported to Main).
export const PLACE_TOPIC_TEXT = Object.freeze({
  summaryLabel: '이 장소의 주제',
  groupLabel: '이 장소의 주제',
  chipHint: '온톨로지에서 열기',
  slices: Object.freeze({ past: '과거', present: '현재', planned: '계획', hypothetical: '가정', unknown: '시점 불명' }),
})

export const placeTopicsEnabled = value => value === true || value === 'on'

/** The ontology items among a turn's selected items (decision model result.selected): [{ id, title, timeSlice }] without repeats. */
export function placeTopicPicks(selected) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(selected) ? selected : []) {
    if (!record(item)) continue
    const id = text(item.id)
    if (!id.startsWith(PLACE_TOPIC_PREFIX) || id.length > 200 || id.length === PLACE_TOPIC_PREFIX.length || /[\0\n]/.test(id) || seen.has(id)) continue
    seen.add(id)
    const slice = PLACE_TOPIC_SLICES.includes(item.timeSlice) ? item.timeSlice : 'unknown'
    out.push({ id, title: text(item.title).slice(0, 200) || id.slice(PLACE_TOPIC_PREFIX.length), timeSlice: slice })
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
    if (!id.startsWith(PLACE_TOPIC_PREFIX) || id.length > 200) continue
    const turns = (Array.isArray(item.turns) ? item.turns : []).filter(turn => record(turn) && text(turn.turnId)).map(turn => ({
      turnId: text(turn.turnId).slice(0, 200), at: Number.isFinite(turn.at) ? turn.at : 0 })).slice(-PLACE_TOPIC_TURNS_KEPT)
    out.push({ id, title: text(item.title).slice(0, 200) || id.slice(PLACE_TOPIC_PREFIX.length),
      timeSlice: PLACE_TOPIC_SLICES.includes(item.timeSlice) ? item.timeSlice : 'unknown',
      count: Number.isSafeInteger(item.count) && item.count > 0 ? item.count : 1,
      firstAt: Number.isFinite(item.firstAt) ? item.firstAt : 0, lastAt: Number.isFinite(item.lastAt) ? item.lastAt : 0, turns })
  }
  return out
}

/** Adds one turn's picks. A repeated turn id counts once. → the new list (most recent first), at most `limit` long. */
export function mergeTopics(existing, picks, { turnId, at, limit = PLACE_TOPIC_LIMIT } = {}) {
  const turn = text(turnId)
  const when = Number.isFinite(at) ? at : 0
  const list = normalizeTopics({ topics: existing })
  if (!turn) return list.sort(byRecent).slice(0, limit)
  for (const pick of Array.isArray(picks) ? picks : []) {
    const found = list.find(item => item.id === pick.id)
    if (found) {
      if (found.turns.some(item => item.turnId === turn)) continue
      found.count += 1; found.lastAt = when; found.title = pick.title || found.title; found.timeSlice = pick.timeSlice
      found.turns = [...found.turns, { turnId: turn, at: when }].slice(-PLACE_TOPIC_TURNS_KEPT)
    } else list.push({ id: pick.id, title: pick.title, timeSlice: pick.timeSlice, count: 1, firstAt: when, lastAt: when, turns: [{ turnId: turn, at: when }] })
  }
  return list.sort(byRecent).slice(0, limit)
}
const byRecent = (a, b) => b.lastAt - a.lastAt || b.count - a.count || a.id.localeCompare(b.id)

/** The topics to show: most recently talked about first. */
export function shownTopics(topics, limit = PLACE_TOPIC_SHOWN) { return normalizeTopics({ topics }).sort(byRecent).slice(0, limit) }

/** `회사 서버 · 현재` : the title and its time slice (the card text). */
export function topicLabel(topic) { return `${topic.title} · ${PLACE_TOPIC_TEXT.slices[topic.timeSlice] || PLACE_TOPIC_TEXT.slices.unknown}` }

/** The line added to a place candidate's summary: `이 장소의 주제: A (현재), B (계획)`. '' without topics. */
export function topicSummaryLine(topics, limit = PLACE_TOPIC_SHOWN) {
  const shown = shownTopics(topics, limit)
  if (!shown.length) return ''
  return `${PLACE_TOPIC_TEXT.summaryLabel}: ${shown.map(topic => `${topic.title} (${PLACE_TOPIC_TEXT.slices[topic.timeSlice] || PLACE_TOPIC_TEXT.slices.unknown})`).join(', ')}`
}

/** The concept id the ontology window knows (`ontology:server` → `server`). */
export function conceptIdOfTopic(topic) { return text(topic?.id).slice(PLACE_TOPIC_PREFIX.length) }
