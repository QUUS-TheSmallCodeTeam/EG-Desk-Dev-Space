// Ontology window: MemBrain log, revert and provenance for the screen (round l, L109; flag EGDESK_ONTOLOGY_WINDOW_LOG, default off).
// No person-facing words live here (they are ONTOLOGY_WINDOW_LOG_TEXT in the window's module); only closed reason codes.

import { UPKEEP_SOURCE } from './egdesk-memory-expiry.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'

export const ontologyWindowLogEnabled = value => value === 'on'
export const SNIPPET_MAX = 40
export const ROOM_MAX = 40

const oneLine = (value, max) => {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  let end = max
  if (end > 0 && end < clean.length) {
    const prev = clean.charCodeAt(end - 1)
    const next = clean.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return clean.slice(0, end)
}

/** What the confirmation path adds to the change record's provenance for the screen: the room's name and a short piece of the message (each at most 40 characters). */
export function windowLogProvenance(options) {
  const { roomName, message } = options && typeof options === 'object' ? options : {}
  const safeRoom = typeof roomName === 'string' ? maskSecrets(roomName) : roomName
  const safeMessage = typeof message === 'string' ? maskSecrets(message) : message
  const room = oneLine(safeRoom, ROOM_MAX), snippet = oneLine(safeMessage, SNIPPET_MAX)
  return { ...(room ? { roomName: room } : {}), ...(snippet ? { messageSnippet: snippet } : {}) }
}

/** L132: the name a room shows on screen. A room with no stored title (an Agent DM the surface named 'Claude 134' itself) takes its engine's name, the words a restored untitled room gets in the surface (defaultRoomEngineLabel). → string ('' when neither is known) */
export function windowLogRoomName(options) {
  const { title, engineId } = options && typeof options === 'object' ? options : {}
  const own = oneLine(title, ROOM_MAX)
  if (own) return own
  return engineId === 'claude' ? 'Claude' : engineId === 'antigravity' ? 'Antigravity' : engineId === 'codex' ? 'Codex' : ''
}

/** L135: the room name for a run. A Board member run (run.board.roomClientThreadId) uses the room conversation's title, because the member's own thread has none; without one it is windowLogRoomName of the run's own conversation, as before. → string ('' when unknown) */
export function windowLogRunRoomName(options) {
  const { run, titleOf, boardTitleOf = null } = options && typeof options === 'object' ? options : {}
  const id = run?.clientThreadId ?? null
  if (!id) return ''
  const safeTitle = key => { try { return typeof titleOf === 'function' ? titleOf(key) : null } catch { return null } }
  const roomId = run?.board?.roomClientThreadId
  const roomTitle = typeof roomId === 'string' && roomId ? oneLine(safeTitle(roomId), ROOM_MAX) : ''
  // Main (real window 03:43): a Board room's conversation has no stored title either (the screen builds 'A사 Board 대화'); the bound Board's own name is the place.
  let boardTitle = ''
  if (!roomTitle && typeof roomId === 'string' && roomId && typeof boardTitleOf === 'function') { try { boardTitle = oneLine(boardTitleOf(roomId), ROOM_MAX) } catch { boardTitle = '' } }
  return windowLogRoomName({ title: roomTitle || boardTitle || safeTitle(id), engineId: run?.engine?.id })
}

const REASONS = Object.freeze({ ONTOLOGY_CHANGED_SINCE: 'changed_since', ONTOLOGY_CHANGE_REFUSED: 'refused' })
// What the memory upkeep did in the background (flag EGDESK_MEMORY_UPKEEP) has its own newest slot too: it never stands before the person's own newest change.
export const UPKEEP_LOG_KINDS = Object.freeze(new Set(['expire_overdue', 'memory_shelve', 'memory_restore', 'memory_disagreement']))
// A value it replaced is a 'fact_note' like any other: there the source says whose it is.
const isUpkeepRow = item => UPKEEP_LOG_KINDS.has(item?.kind) || (item?.provenance?.source === UPKEEP_SOURCE && item.provenance.auto === true)
const slotOf = item => (isPlaceObservation(item) ? 'place' : isUpkeepRow(item) ? 'upkeep' : 'own')
const isPlaceObservation = item => item?.kind === 'place_topics' || item?.kind === 'place_sync'
export const NON_MUTATING_AUDIT_KINDS = Object.freeze(new Set(['dream_gate', 'dream_empty', 'dream_rejected', 'dream_failed', 'dream_timeout']))
export function isReversibleLogEntry(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  if (item.kind === 'forbid' || NON_MUTATING_AUDIT_KINDS.has(item.kind)) return false
  if (item.redacted === true) return false
  if (item.removed !== undefined && item.removed !== null && !Array.isArray(item.removed)) return false
  if ((item.removed ?? []).some(row => !row?.record)) return false
  return true
}

/** The newest record beside this one in its slot that can still be taken back. The window takes back that one and no earlier one of the slot, so nothing else may be offered. */
export function newestInSlot(log, item) {
  const slot = slotOf(item)
  return log.findLast(row => isReversibleLogEntry(row) && !row.revertedAt && slotOf(row) === slot) ?? null
}

/** Reverts one change from the window. Background place observation logs (`place_topics`, `place_sync`) have their own newest slot, and non-mutating DREAM audit rows never block reverting the newest user/MemBrain record; the store's own rule (rows changed since -> refused) still applies. -> { status: 'reverted', ... } | { status: 'refused', reason } */
export function windowLogRevert(options) {
  const { store, changeId, now = Date.now } = options && typeof options === 'object' ? options : {}
  if (typeof changeId !== 'string' || !changeId.trim() || changeId.length > 80 || /[\u0000-\u001f\u007f]/.test(changeId)) return { status: 'refused', reason: 'bad_request' }
  if (!store || typeof store.changeLog !== 'function' || typeof store.revertChange !== 'function') return { status: 'refused', reason: 'store_unavailable' }
  let log
  try { log = store.changeLog() } catch { return { status: 'refused', reason: 'store_unavailable' } }
  if (!Array.isArray(log)) return { status: 'refused', reason: 'store_unavailable' }
  const known = log.find(item => item?.changeId === changeId)
  if (!known) return { status: 'refused', reason: 'unknown' }
  if (known.revertedAt) return { status: 'refused', reason: 'already_reverted' }
  if (!isReversibleLogEntry(known)) return { status: 'refused', reason: 'refused' }
  if (newestInSlot(log, known)?.changeId !== changeId) return { status: 'refused', reason: 'not_latest' }
  try {
    const ts = typeof now === 'function' ? now() : Date.now()
    const revertedAt = Number.isFinite(ts) ? new Date(ts).toISOString() : new Date().toISOString()
    const result = store.revertChange(changeId, { provenance: { source: 'window-log-revert', revertedAt } })
    return { ...(result && typeof result === 'object' && !Array.isArray(result) ? result : {}), status: 'reverted' }
  } catch (error) {
    const code = typeof error?.code === 'string' && Object.hasOwn(REASONS, error.code) ? REASONS[error.code] : 'revert_failed'
    return { status: 'refused', reason: code }
  }
}
