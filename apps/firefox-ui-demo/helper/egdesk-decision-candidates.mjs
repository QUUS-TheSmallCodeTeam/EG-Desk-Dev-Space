import { candidatesFromOntologyGraph, DM_QUOTED_EVENT_FLAG, dmQuotedEventFlagOn, QUOTED_EVENT_RECORD_KINDS, quotedEventCombineGuards, quotedEventGuardOf, quotedEventRecordMs, quotedEventTimeMs } from './egdesk-context-setup.mjs'
export { DM_QUOTED_EVENT_FLAG, dmQuotedEventFlagOn, QUOTED_EVENT_RECORD_KINDS }
const QUOTED_EVENT_COLLECTIONS = new WeakMap()
export const quotedEventCollectionOf = candidates => (Array.isArray(candidates) ? QUOTED_EVENT_COLLECTIONS.get(candidates) ?? null : null)
import { boardSearchText } from './egdesk-desk-store.mjs'
import { topicSummaryLine } from './egdesk-place-topics.mjs'
import { attachOntologyEvidenceFingerprints, bindOntologyEvidenceFingerprintCollection, buildOntologyEvidenceFingerprintCallRecord, compareOntologyEvidenceFingerprint, ONTOLOGY_EVIDENCE_FINGERPRINT_FLAG, ONTOLOGY_EVIDENCE_FINGERPRINT_REJECT_REASONS, ontologyEvidenceFingerprintAppliedRevision, ontologyEvidenceFingerprintCollectionOf, ontologyEvidenceFingerprintOn, ontologyEvidenceMetaOf, ontologyItemFingerprint, safeOntologyEvidenceFingerprintId, sanitizeOntologyEvidenceFingerprintCallRecord } from './egdesk-evidence-fp.mjs'
export { buildOntologyEvidenceFingerprintCallRecord, compareOntologyEvidenceFingerprint, ONTOLOGY_EVIDENCE_FINGERPRINT_FLAG, ONTOLOGY_EVIDENCE_FINGERPRINT_REJECT_REASONS, ontologyEvidenceFingerprintAppliedRevision, ontologyEvidenceFingerprintCollectionOf, ontologyEvidenceFingerprintOn, ontologyEvidenceMetaOf, ontologyItemFingerprint, safeOntologyEvidenceFingerprintId, sanitizeOntologyEvidenceFingerprintCallRecord }

// Candidate collection for the pre-turn context setup (DECISION_MODEL_CONTEXT_SETUP.md §3.1).
// Code only, no model: titles, short summaries and time slices of
//   - the sources and attachments the person selected for this message,
//   - a metadata-only handle for recent speech in a consenting verified Agent DM,
//   - the Board this message is sent from (desk store),
//   - the ontology graph (snapshots and nodes).
// Every source is optional and read inside its own try: a missing or broken
// store only means fewer candidates. Full text is loaded lazily (loadText)
// and only for the items the decision model selects. A thread identifier alone never authorizes transcript access.

const text = value => (typeof value === 'string' ? value.trim() : '')
const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const ID = /^[A-Za-z0-9._:-]{1,200}$/

export const DEFAULT_RECENT_MESSAGES = 12

// A memory handle is a selector, never a grant. Its client label/URL must not
// fall back to an ordinary source, even when the host declines the read.
const MEMORY_ROW = /^memrow:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function selectionCandidates(body, memoryEvidenceFor) {
  const out = []
  const seen = new Set()
  const memoryHandles = new Set()
  for (const [field, list] of [['selectedSources', body?.selectedSources], ['attachments', body?.attachments]]) {
    if (!Array.isArray(list)) continue
    for (const [index, item] of list.entries()) {
      if (!record(item)) continue
      const handle = text(item.id)
      if (handle.startsWith('memrow:') || item.kind === 'memory-evidence') {
        if (field !== 'selectedSources' || !MEMORY_ROW.test(handle) || !memoryEvidenceFor || memoryHandles.size >= 8 || memoryHandles.has(handle)) continue
        memoryHandles.add(handle)
        const access = memoryEvidenceFor(handle)
        if (access) out.push({ id: 'memory-selection:' + index, kind: 'source', title: '선택한 장부 행',
          summary: '연결한 원본 기록', timeSlice: 'unknown', mandatory: true,
          mayRead: access.mayRead, loadText: access.loadText, noteSent: access.noteSent })
        continue
      }
      const title = text(item.label) || text(item.title) || text(item.name) || text(item.url)
      if (!title) continue
      const key = text(item.id) || `${field}-${index}`
      const id = `selected:${ID.test(key) ? key : `${field}-${index}`}`
      if (seen.has(id)) continue
      seen.add(id)
      out.push({ id, kind: 'source', title: clip(title, 200), summary: text(item.kind) ? `selected ${text(item.kind)}` : 'selected by the person',
        timeSlice: 'present', ...(text(item.url) ? { sourceRef: clip(text(item.url), 500) } : {}) })
    }
  }
  // Explicit selection wins, even if it is no longer usable. Never silently substitute another grant.
  if (!body?.selectedSources?.length && !body?.attachments?.length && !body?.contextSnapshotIds?.length) {
    const access = memoryEvidenceFor?.discover?.(body.message)
    if (access) out.push({ id: 'memory-lookup:0', kind: 'source', title: '이 대화에서 허용한 기억',
      summary: '질문과 일치하는 원본 기록', timeSlice: 'unknown', mandatory: true,
      mayRead: access.mayRead, loadText: access.loadText, noteSent: access.noteSent })
  }
  return out
}

function boardText(head) {
  const value = head?.body
  if (typeof value === 'string') return value
  if (record(value) && typeof value.text === 'string') return value.text
  try { return value === undefined ? '' : JSON.stringify(value) } catch { return '' }
}

function boardCandidates(deskStore, boardId) {
  if (!deskStore || typeof deskStore.board !== 'function' || !text(boardId)) return []
  const board = deskStore.board(boardId)
  if (!record(board)) return []
  const full = boardText(board.head)
  return [{ id: `board:${ID.test(text(board.id)) ? board.id : 'current'}`, kind: 'board', title: clip(text(board.title) || 'Board', 200),
    summary: clip(full.replace(/\s+/g, ' ').trim(), 300), timeSlice: 'present', ...(full ? { loadText: () => full } : {}) }]
}

/**
 * collectDecisionCandidates({ body, clientThreadId, excludeMessageId?, chatStore?, deskStore?, ontologyStore?, maxMessages? })
 * excludeMessageId: the message being sent (already saved), left out of the recent messages.
 * → { candidates, sources: { selected, messages, board, ontology } (counts; -1 when a store failed) }
 * ontologyConflictRead (round o, lane CONFLICTREAD; flag EGDESK_MEMBRAIN_CONFLICT): superseded facts are left out and contradicting facts carry a disagreement note.
 * ontologyExcludeExpired (flag EGDESK_MEMORY_UPKEEP): memories whose date has passed, or that the upkeep put away, are left out.
 * ontologySnapshotParts (round l, L145; flag EGDESK_ONTOLOGY_SNAPSHOT_PARTS, default off): a snapshot's text and summary also list its parts.
 * ontologyWhenToRead (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, default off): the person's rules and guidelines say when they are to be read (egdesk-context-when-to-read.mjs).
 * ontologyAgentScope (round l, L104; absent while the flag is off): { agentProfileId } of this turn's Agent; its Agent-only ontology records join the common ones.
 * agentMemory (flag EGDESK_WIKI_AGENT_READ, default off: absent, and then not counted in sources): () => this turn's Agent's own memory as candidates (egdesk-wiki-agent-read.mjs).
 * Never throws. ontologyStore may be a function returning the store (the
 * bridge opens it lazily).
 */
export async function collectDecisionCandidates({ body = {}, clientThreadId = null, excludeMessageId = null, chatStore = null, deskStore = null, ontologyStore = null,
  ontologySelfSkip = false, ontologyAgentScope = null, ontologySnapshotParts = false, ontologyConflictRead = false, ontologyExcludeExpired = false, ontologyAmbiguityHint = false, ontologyEvidenceFingerprint = false, ontologyWhenToRead = false, memoryEvidenceFor = null, speech = null,
  dmQuotedEvent = false, quotedEventSource = null, agentMemory = null } = {}) {
  const sources = { selected: 0, messages: 0, board: 0, ontology: 0 }
  const take = async (name, read) => {
    try { const list = await read(); sources[name] = list.length; return list }
    catch { sources[name] = -1; return [] }
  }
  const selected = await take('selected', () => selectionCandidates(body, memoryEvidenceFor))
  const board = await take('board', () => boardCandidates(deskStore, body?.boardId))
  // No unconsented transcript, title preview, speaker text or fallback on Board/advisory.
  const messages = await take('messages', () => { const c = speech?.candidate(); return c ? [c] : [] })
  const remembered = agentMemory ? await take('agentMemory', agentMemory) : []
  const ontology = await take('ontology', async () => {
    const store = typeof ontologyStore === 'function' ? ontologyStore() : ontologyStore
    if (!store || typeof store.readGraph !== 'function') return []
    const graph = await store.readGraph(); const opts = { selfSkip: ontologySelfSkip === true, ...(ontologySnapshotParts === true ? { snapshotParts: true } : {}), ...(ontologyConflictRead === true ? { conflictRead: true } : {}), ...(ontologyExcludeExpired === true ? { excludeExpired: true } : {}), ...(ontologyAmbiguityHint === true ? { ambiguityHint: true } : {}), ...(ontologyWhenToRead === true ? { whenToRead: true } : {}), ...(ontologyAgentScope ? { agentScope: ontologyAgentScope } : {}) }; const list = candidatesFromOntologyGraph(graph, opts); return ontologyEvidenceFingerprint === true ? attachOntologyEvidenceFingerprints(graph, list, ontologyAgentScope, opts) : list
  })
  const candidates = (list => ontologyEvidenceFingerprint === true ? bindOntologyEvidenceFingerprintCollection(list, ontology, { body }) : list)([...selected, ...board, ...messages, ...remembered, ...ontology])
  if (dmQuotedEvent !== true) return { candidates, sources }
  const quotedEvents = await collectQuotedEventsForDm({ dmId: clientThreadId, isBoard: Boolean(text(body?.boardId)), quotedEventSource })
  QUOTED_EVENT_COLLECTIONS.set(candidates, quotedEvents)
  return { candidates, sources, quotedEvents }
}

// General DM quoted-time original event candidates (provisional flag EGDESK_DM_QUOTED_EVENT, default off).
// QuotedEvent permission boundary: same permitted general DM only; never Board; never searches or mixes other rooms; separates plan / report / execution.
export function dmQuotedEventCandidates(quotedEventOptions = {}) {
  const { dmId = null, allowed = false, events = [], records = [], isBoard = false, maxEvents = 24, maxRecordsPerKind = 8 } = record(quotedEventOptions) ? quotedEventOptions : {}
  const quotedEventMaxEvents = typeof maxEvents === 'number' && Number.isFinite(maxEvents) ? Math.min(240, Math.max(0, Math.floor(maxEvents))) : 24
  const quotedEventMaxRecords = typeof maxRecordsPerKind === 'number' && Number.isFinite(maxRecordsPerKind) ? Math.min(240, Math.max(0, Math.floor(maxRecordsPerKind))) : 8
  const quotedEventDmId = !isBoard && typeof dmId === 'string' && text(dmId) && dmId.length <= 512 && !dmId.includes('\0') ? text(dmId) : null
  const quotedEventAllowed = () => { try { return Boolean(quotedEventDmId) && (typeof allowed === 'function' ? allowed() === true : allowed === true) } catch { return false } }
  if (!quotedEventAllowed()) return { dmId: quotedEventDmId, allowed: quotedEventAllowed, events: [] }
  const quotedEventById = new Map()
  const quotedEventOut = []
  for (const rawQuotedEvent of Array.isArray(events) ? events : []) {
    if (!record(rawQuotedEvent)) continue
    const quotedEventId = text(rawQuotedEvent.id)
    if (!quotedEventId || quotedEventId.length > 200 || quotedEventId.includes('\0') || quotedEventById.has(quotedEventId) || quotedEventOut.length >= quotedEventMaxEvents) continue
    if (text(rawQuotedEvent.dmId) !== quotedEventDmId) continue
    const quotedEventMayRead = quotedEventCombineGuards(quotedEventGuardOf(rawQuotedEvent.mayRead), quotedEventGuardOf(rawQuotedEvent.allowed))
    if (quotedEventMayRead && !quotedEventMayRead()) continue
    const quotedEventObservedMs = quotedEventTimeMs(rawQuotedEvent.observedAt)
    const quotedEventBoundaryMs = quotedEventTimeMs(rawQuotedEvent.windowEnd) ?? quotedEventObservedMs
    const quotedEventEntry = {
      id: quotedEventId, dmId: quotedEventDmId, title: clip(text(rawQuotedEvent.title) || text(rawQuotedEvent.quote) || quotedEventId, 160),
      quote: clip(text(rawQuotedEvent.quote), 300), summary: clip(text(rawQuotedEvent.summary) || text(rawQuotedEvent.quote), 300),
      observedAt: quotedEventObservedMs !== null ? new Date(quotedEventObservedMs).toISOString() : null,
      windowEnd: quotedEventBoundaryMs !== null ? new Date(quotedEventBoundaryMs).toISOString() : null,
      sourceRef: text(rawQuotedEvent.sourceRef) ? clip(text(rawQuotedEvent.sourceRef), 300) : null,
      mayRead: quotedEventMayRead,
      records: { plan: [], report: [], execution: [] }, // quotedEvent separated buckets
    }
    quotedEventById.set(quotedEventId, { entry: quotedEventEntry, boundaryMs: quotedEventBoundaryMs, seen: { plan: new Set(), report: new Set(), execution: new Set() } })
    quotedEventOut.push(quotedEventEntry)
  }
  const addQuotedEventRecord = (rawQuotedEventRec, parentQuotedEventId = null, defaultQuotedEventKind = null) => {
    if (!record(rawQuotedEventRec)) return
    if (text(rawQuotedEventRec.dmId) !== quotedEventDmId) return
    const quotedEventId = text(rawQuotedEventRec.eventId) || parentQuotedEventId
    const quotedEventTarget = quotedEventId ? quotedEventById.get(quotedEventId) : null
    if (!quotedEventTarget) return
    if (quotedEventTarget.entry.mayRead && !quotedEventTarget.entry.mayRead()) return
    const quotedEventRecMayRead = quotedEventCombineGuards(quotedEventTarget.entry.mayRead, quotedEventGuardOf(rawQuotedEventRec.mayRead), quotedEventGuardOf(rawQuotedEventRec.allowed))
    if (quotedEventRecMayRead && !quotedEventRecMayRead()) return
    const quotedEventKind = text(rawQuotedEventRec.recordKind) || text(rawQuotedEventRec.kind) || defaultQuotedEventKind
    if (!QUOTED_EVENT_RECORD_KINDS.includes(quotedEventKind)) return
    const quotedEventRecId = text(rawQuotedEventRec.id)
    if (!quotedEventRecId || quotedEventRecId.length > 200 || quotedEventRecId.includes('\0') || quotedEventTarget.seen[quotedEventKind].has(quotedEventRecId)) return
    if (quotedEventTarget.entry.records[quotedEventKind].length >= quotedEventMaxRecords) return
    const quotedEventRecTimeMs = quotedEventRecordMs(rawQuotedEventRec)
    if (quotedEventKind === 'execution') {
      if (rawQuotedEventRec.isCurrentState === true || (rawQuotedEventRec.timeSlice === 'present' && rawQuotedEventRec.historicalInterval !== true)) return
      if (quotedEventTarget.boundaryMs !== null && quotedEventRecTimeMs !== null && quotedEventRecTimeMs > quotedEventTarget.boundaryMs) return
    }
    quotedEventTarget.seen[quotedEventKind].add(quotedEventRecId)
    quotedEventTarget.entry.records[quotedEventKind].push({
      id: quotedEventRecId, dmId: quotedEventDmId, eventId: quotedEventId, recordKind: quotedEventKind,
      title: clip(text(rawQuotedEventRec.title) || quotedEventRecId, 160), summary: clip(text(rawQuotedEventRec.summary), 300),
      at: quotedEventRecTimeMs !== null ? new Date(quotedEventRecTimeMs).toISOString() : null,
      sourceRef: text(rawQuotedEventRec.sourceRef) ? clip(text(rawQuotedEventRec.sourceRef), 300) : quotedEventTarget.entry.sourceRef,
      mayRead: quotedEventRecMayRead,
      loadText: typeof rawQuotedEventRec.loadText === 'function' ? rawQuotedEventRec.loadText : null, })
  }
  for (const rawQuotedEvent of Array.isArray(events) ? events : []) {
    if (!record(rawQuotedEvent) || text(rawQuotedEvent.dmId) !== quotedEventDmId) continue
    const quotedEventId = text(rawQuotedEvent.id)
    if (!quotedEventById.has(quotedEventId)) continue
    if (Array.isArray(rawQuotedEvent.records)) { for (const r of rawQuotedEvent.records) addQuotedEventRecord(r, quotedEventId) }
    else if (record(rawQuotedEvent.records)) { for (const k of QUOTED_EVENT_RECORD_KINDS) { if (!Object.hasOwn(rawQuotedEvent.records, k)) continue; for (const r of Array.isArray(rawQuotedEvent.records[k]) ? rawQuotedEvent.records[k] : []) addQuotedEventRecord(r, quotedEventId, k) } }
  }
  for (const rawQuotedEventRec of Array.isArray(records) ? records : []) addQuotedEventRecord(rawQuotedEventRec)
  return { dmId: quotedEventDmId, allowed: quotedEventAllowed, events: quotedEventOut }
}

export async function collectQuotedEventsForDm(quotedEventOptions = {}) {
  const { dmId, isBoard, quotedEventSource } = record(quotedEventOptions) ? quotedEventOptions : {}
  const quotedEventDmId = !isBoard && typeof dmId === 'string' && text(dmId) && dmId.length <= 512 && !dmId.includes('\0') ? text(dmId) : null
  const quotedEventAllowed = () => { try { return Boolean(quotedEventDmId) && record(quotedEventSource) && (typeof quotedEventSource.allowed === 'function' ? quotedEventSource.allowed() === true : quotedEventSource.allowed === true) } catch { return false } }
  if (!quotedEventAllowed()) return { dmId: quotedEventDmId, allowed: quotedEventAllowed, events: [] }
  try {
    const quotedEventEvents = typeof quotedEventSource.listEvents === 'function' ? await quotedEventSource.listEvents(quotedEventDmId) : Array.isArray(quotedEventSource.events) ? quotedEventSource.events : []
    const quotedEventRecords = typeof quotedEventSource.listRecords === 'function' ? await quotedEventSource.listRecords(quotedEventDmId) : Array.isArray(quotedEventSource.records) ? quotedEventSource.records : []
    return dmQuotedEventCandidates({ dmId: quotedEventDmId, allowed: quotedEventAllowed, events: quotedEventEvents, records: quotedEventRecords, isBoard })
  } catch { return { dmId: quotedEventDmId, allowed: quotedEventAllowed, events: [] } }
}

// Place layer (flag EGDESK_PLACE_CONTEXT, default off; DECISION_MODEL_CONTEXT_SETUP.md #context-layers). Code only widens the list to what the
// Agent may see; the decision model picks among these with the same rel_i question as every other candidate. Nothing is chosen by code.
// placeSource: { boardPath(id), visibleBoardsForAgent(profileId), board(id) } (the desk store). Text is Board path, card names and notes
// (boardSearchText), never page text, login screens or conversation text. A DM turn has no origin Board but gets the same list.
export const PLACE_CANDIDATE_LIMIT = 24
export const PLACE_PATH_SEPARATOR = ' › '
// topicsOf (round j, L70, flag EGDESK_PLACE_TOPICS; absent while off, then nothing changes): boardId → recorded topics. The origin Board and the visible Boards above it
// get an `이 장소의 주제: …` line first in their summary; the decision model still decides what to attach.
export function placeCandidates({ placeSource = null, profileId = null, originBoardId = null, limit = PLACE_CANDIDATE_LIMIT, topicsOf = null } = {}) {
  try {
    if (!placeSource || !text(profileId) || typeof placeSource.visibleBoardsForAgent !== 'function' || typeof placeSource.board !== 'function') return []
    const visible = placeSource.visibleBoardsForAgent(profileId)
    if (!Array.isArray(visible)) return []
    const ids = [...new Set(visible.filter(id => typeof id === 'string' && id))]
    // The turn's own Board (if the Agent may see it) comes first; the rest keep the store's order.
    const origin = text(originBoardId)
    if (origin && ids.includes(origin)) ids.splice(ids.indexOf(origin), 1), ids.unshift(origin)
    let topicBoards = new Set()
    if (typeof topicsOf === 'function' && origin) {
      try { const p = placeSource.boardPath?.(origin); if (Array.isArray(p)) topicBoards = new Set(p.map(item => item?.boardId).filter(item => typeof item === 'string')) } catch { topicBoards = new Set() }
      if (!topicBoards.size) topicBoards = new Set([origin])
    }
    const out = []
    for (const id of ids.slice(0, Math.max(0, limit))) {
      try {
        const board = placeSource.board(id)
        if (!record(board)) continue
        let path = []
        try { const p = placeSource.boardPath?.(id); if (Array.isArray(p)) path = p.map(item => text(item?.title)).filter(Boolean) } catch { path = [] }
        const title = clip((path.length ? path.join(PLACE_PATH_SEPARATOR) : text(board.title)) || 'Board', 200)
        const search = boardSearchText(record(board.head?.body) ? board.head.body : {})
        const full = [search.cards && `카드: ${search.cards.replace(/\n/g, ' · ')}`, search.notes && `메모: ${search.notes.replace(/\n/g, ' / ')}`].filter(Boolean).join('\n')
        // The attached text always names the place: an empty Board would otherwise reach the engine as a bare id (round j, Main).
        const attached = [`${origin === id ? '이번 장소' : '장소'}: ${title}`, full].filter(Boolean).join('\n')
        let topicLine = ''
        if (topicBoards.has(id)) { try { topicLine = topicSummaryLine(topicsOf(id)) } catch { topicLine = '' } }
        out.push({ id: `place:${ID.test(id) ? id : out.length}`, kind: 'board', title, summary: clip([origin === id ? '이번 장소' : '', topicLine].filter(Boolean).join(' · '), 300), // round k (decision 3): card names and notes stay out of what the decision provider sees; `attached` below still carries them to the engine
          timeSlice: 'present', loadText: () => attached })
      } catch { /* one unreadable Board is only one candidate fewer */ }
    }
    return out
  } catch { return [] }
}
