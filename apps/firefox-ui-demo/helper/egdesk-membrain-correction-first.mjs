// What the person corrected in this conversation goes first in the attached material (flag EGDESK_MEMBRAIN_CORRECTION_FIRST, default off; only with EGDESK_MEMBRAIN_AUTO).
// The memory is written after the answer and takes a while. Until then an older record, a file or a Board may still hold the old value; the person's own words stand in for the record.
// Facts only: which message was said, whether its record is finished, and what the change log says it replaced. Nothing here judges a sentence, and nothing is stored: the words waiting
// here live in this process and end with the record, with a request to forget, or with the conversation.

export const CORRECTION_FIRST_FLAG = 'EGDESK_MEMBRAIN_CORRECTION_FIRST'
export const CORRECTION_ITEM_PREFIX = 'said:'
export const CORRECTION_ITEM_TITLE = '이 대화에서 하신 말씀'
export const CORRECTION_MAX_ITEMS = 3
export const CORRECTION_TEXT_CHARS = 500
// An English note to the engine (not person-facing copy).
// It does not say that everything after them is older: a file may have been changed since. Where the times are known, correctionRuleOf tells them.
export const CORRECTION_RULE = 'The first item(s) are what the person said or corrected in this conversation, newest first. Where another item gives a different value for the same thing, the first item(s) hold, unless that item is known to come from after the person said it. Never state an older value as the current one; if it matters, say it as what it was before.'

const MAX_CONVERSATIONS = 200
const MAX_WAITING = 6
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * createCorrectionLog({ now }) → the messages of each conversation whose record is not finished.
 * sent: a message went to the engine (only the newest one nobody has looked at yet is kept beside it). heard: the recorder took it up. settled(…, keep): the record ended; keep = it did not
 * reach the memory. unclear: a fact was heard in it but not placed. replaces: the recorded facts it was judged to replace. open: what may stand in for the memory, newest first, without the message being sent now.
 */
export function createCorrectionLog({ now = Date.now } = {}) {
  const rooms = new Map()
  const room = id => {
    if (typeof id !== 'string' || !id) return null
    const list = rooms.get(id) ?? []
    rooms.delete(id); rooms.set(id, list)
    while (rooms.size > MAX_CONVERSATIONS) rooms.delete(rooms.keys().next().value)
    return list
  }
  const find = (list, text) => list.find(item => item.text === text)
  const add = (list, item) => { list.push(item); while (list.length > MAX_WAITING) list.shift(); return item }
  return {
    sent(id, text, { requestId = null } = {}) {
      const list = room(id)
      if (!list || !text) return
      const last = list.filter(item => item.state === 'sent').at(-1)
      list.splice(0, list.length, ...list.filter(item => item.text !== text && (item.state !== 'sent' || item === last)))
      add(list, { text, at: now(), state: 'sent', requestId, answerId: null, replaces: [] })
    },
    heard(id, text, { answerId = null } = {}) {
      const list = room(id)
      if (!list || !text) return
      const item = find(list, text) ?? add(list, { text, at: now(), requestId: null, replaces: [] })
      item.state = 'heard'; item.unclear = false; item.answerId = answerId || item.answerId || null
    },
    replaces(id, text, factIds) { const item = find(rooms.get(id) ?? [], text); if (item) item.replaces = factIds.filter(value => typeof value === 'string' && value) },
    unclear(id, text) { const item = find(rooms.get(id) ?? [], text); if (item) item.unclear = true },
    isUnclear: (id, text) => find(rooms.get(id) ?? [], text)?.unclear === true,
    settled(id, text, keep = false) {
      const list = rooms.get(id), item = list && find(list, text)
      if (!item) return
      if (keep) item.state = 'unrecorded'
      else list.splice(list.indexOf(item), 1)
    },
    clear(id) { rooms.delete(id) },
    // Asked to forget something: the words waiting in any conversation may be that very thing, and nothing here judges a sentence.
    clearAll() { rooms.clear() },
    open(id, except = '') {
      return (rooms.get(id) ?? []).filter(item => item.text !== except).slice(-CORRECTION_MAX_ITEMS).reverse()
        .map(item => ({ id: `${CORRECTION_ITEM_PREFIX}${item.requestId || item.answerId || item.at}`, at: item.at, text: item.text.slice(0, CORRECTION_TEXT_CHARS), replaces: item.replaces.map(factId => `ontology:${factId}`) }))
    },
  }
}

/** recordedCorrections(graph, conversationId) → the standing facts a message of this conversation put in the place of another one, read from the change log, newest first: [{ candidateId, at, replaces: [] }]. */
export function recordedCorrections(graph, conversationId) {
  if (!record(graph) || typeof conversationId !== 'string' || !conversationId) return []
  const standing = new Set((Array.isArray(graph.nodes) ? graph.nodes : []).filter(node => node?.type === 'fact' && !node.supersededBy).map(node => node.id))
  const out = []
  for (const row of Array.isArray(graph.membrainLog) ? graph.membrainLog : []) {
    if (!record(row) || row.revertedAt || row.provenance?.conflict !== 'replace' || row.provenance.turn?.conversationId !== conversationId) continue
    for (const item of Array.isArray(row.added) ? row.added : []) {
      if (item?.collection === 'nodes' && item.record?.type === 'fact' && standing.has(item.key)) out.push({ candidateId: `ontology:${item.key}`, at: Date.parse(row.at) || 0, replaces: [] })
    }
  }
  return out.sort((a, b) => b.at - a.at)
}

/** The corrections of one conversation for one turn, newest first, at most CORRECTION_MAX_ITEMS. */
export const correctionsForTurn = ({ waiting = [], recorded = [] } = {}) => [...waiting, ...recorded].sort((a, b) => b.at - a.at).slice(0, CORRECTION_MAX_ITEMS)

/**
 * correctionsFirst(corrections, eligible, all, candidateOf) → { rows, correction: { first, leftOut } | null }
 * eligible: the rows chosen for the material, in order. all: every candidate of the turn. candidateOf: makes a candidate of the person's words.
 * The corrections go before every other row, newest first, and a recorded value one is known to replace is left out. They only go along with something else that may still hold the older value
 * (or in the place of one): alone, the conversation itself already holds them. Their words are never in the catalog the decision model reads.
 */
export function correctionsFirst(corrections, eligible, all, candidateOf) {
  const list = (Array.isArray(corrections) ? corrections : []).filter(record).slice(0, CORRECTION_MAX_ITEMS)
  if (!list.length || !eligible.length) return { rows: eligible, correction: null }
  const replaced = new Set(list.flatMap(item => (Array.isArray(item.replaces) ? item.replaces : [])))
  const recorded = new Set(list.map(item => item.candidateId).filter(Boolean))
  const rest = eligible.filter(row => !replaced.has(row.candidate.id) && !recorded.has(row.candidate.id))
  const leftOut = eligible.filter(row => replaced.has(row.candidate.id)).map(row => row.candidate.id)
  const lead = []
  for (const item of list) {
    const row = eligible.find(entry => entry.candidate.id === item.candidateId) ?? null
    if (!row && !rest.length && !leftOut.length) continue
    const candidate = row?.candidate ?? (item.candidateId ? all.find(entry => entry.id === item.candidateId) ?? null
      : candidateOf({ id: item.id, kind: 'conversation', title: CORRECTION_ITEM_TITLE, timeSlice: 'present', loadText: () => `The person said at ${new Date(item.at).toISOString()}:\n${item.text}` }))
    if (candidate) lead.push({ candidate, probability: row?.probability ?? null, reason: 'corrected', unknown: false, ...(item.at > 0 ? { saidAt: item.at } : {}) })
  }
  return { rows: [...lead, ...rest], correction: { first: lead.length, leftOut } }
}
const timed = (id, at) => `${String(id).replace(/[[\]\s]+/g, ' ').slice(0, 200)} ${new Date(at).toISOString()}`
/** The rule for the attached items ('' without a correction). A file changed after the person said one of them is named with both times: the change may be the newer value, or may not have touched it. */
export function correctionRuleOf(items) {
  const said = items.filter(item => item.reason === 'corrected')
  if (!said.length) return ''
  const times = said.filter(item => item.saidAt)
  const first = Math.min(...times.map(item => item.saidAt))
  const later = times.length ? items.filter(item => item.reason !== 'corrected' && item.candidate.changedAt > first) : []
  return `\n\n${CORRECTION_RULE}` + (later.length ? `\nSaid or recorded: ${times.map(item => timed(item.candidate.id, item.saidAt)).join('; ')}. File changed after at least one of these: ${later.map(item => timed(item.candidate.id, item.candidate.changedAt)).join('; ')}.`
    + ' The change may have brought a newer value or may not have touched it: where such a file differs from what the person said before the change, call neither the older one; say both values and when each is from.' : '')
}
