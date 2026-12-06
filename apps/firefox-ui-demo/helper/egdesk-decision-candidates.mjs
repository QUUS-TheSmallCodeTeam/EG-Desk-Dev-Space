import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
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
 * ontologySnapshotParts (round l, L145; flag EGDESK_ONTOLOGY_SNAPSHOT_PARTS, default off): a snapshot's text and summary also list its parts.
 * ontologyAgentScope (round l, L104; absent while the flag is off): { agentProfileId } of this turn's Agent; its Agent-only ontology records join the common ones.
 * Never throws. ontologyStore may be a function returning the store (the
 * bridge opens it lazily).
 */
export async function collectDecisionCandidates({ body = {}, clientThreadId = null, excludeMessageId = null, chatStore = null, deskStore = null, ontologyStore = null,
  ontologySelfSkip = false, ontologyAgentScope = null, ontologySnapshotParts = false, ontologyConflictRead = false, ontologyAmbiguityHint = false, ontologyEvidenceFingerprint = false, memoryEvidenceFor = null, speech = null } = {}) {
  const sources = { selected: 0, messages: 0, board: 0, ontology: 0 }
  const take = async (name, read) => {
    try { const list = await read(); sources[name] = list.length; return list }
    catch { sources[name] = -1; return [] }
  }
  const selected = await take('selected', () => selectionCandidates(body, memoryEvidenceFor))
  const board = await take('board', () => boardCandidates(deskStore, body?.boardId))
  // No unconsented transcript, title preview, speaker text or fallback on Board/advisory.
  const messages = await take('messages', () => { const c = speech?.candidate(); return c ? [c] : [] })
  const ontology = await take('ontology', async () => {
    const store = typeof ontologyStore === 'function' ? ontologyStore() : ontologyStore
    if (!store || typeof store.readGraph !== 'function') return []
    const graph = await store.readGraph(); const opts = { selfSkip: ontologySelfSkip === true, ...(ontologySnapshotParts === true ? { snapshotParts: true } : {}), ...(ontologyConflictRead === true ? { conflictRead: true } : {}), ...(ontologyAmbiguityHint === true ? { ambiguityHint: true } : {}), ...(ontologyAgentScope ? { agentScope: ontologyAgentScope } : {}) }; const list = candidatesFromOntologyGraph(graph, opts); return ontologyEvidenceFingerprint === true ? attachOntologyEvidenceFingerprints(graph, list, ontologyAgentScope, opts) : list
  })
  const candidates = [...selected, ...board, ...messages, ...ontology]; return { candidates: ontologyEvidenceFingerprint === true ? bindOntologyEvidenceFingerprintCollection(candidates, ontology, { body }) : candidates, sources }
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
