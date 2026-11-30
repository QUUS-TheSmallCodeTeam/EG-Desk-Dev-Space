// Ontology window: MemBrain log, revert and provenance for the screen (round l, L109; flag EGDESK_ONTOLOGY_WINDOW_LOG, default off).
// No person-facing words live here (they are ONTOLOGY_WINDOW_LOG_TEXT in the window's module); only closed reason codes.

export const ontologyWindowLogEnabled = value => value === 'on'
export const SNIPPET_MAX = 40
export const ROOM_MAX = 40

const oneLine = (value, max) => (typeof value === 'string' ? value.replace(/[\r\n\0\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** What the confirmation path adds to the change record's provenance for the screen: the room's name and a short piece of the message (each at most 40 characters). */
export function windowLogProvenance({ roomName, message } = {}) {
  const room = oneLine(roomName, ROOM_MAX), snippet = oneLine(message, SNIPPET_MAX)
  return { ...(room ? { roomName: room } : {}), ...(snippet ? { messageSnippet: snippet } : {}) }
}

/** L132: the name a room shows on screen. A room with no stored title (an Agent DM the surface named 'Claude 134' itself) takes its engine's name, the words a restored untitled room gets in the surface (defaultRoomEngineLabel). → string ('' when neither is known) */
export function windowLogRoomName({ title, engineId } = {}) {
  const own = oneLine(title, ROOM_MAX)
  if (own) return own
  return engineId === 'claude' ? 'Claude' : engineId === 'codex' ? 'Codex' : ''
}

const REASONS = Object.freeze({ ONTOLOGY_CHANGED_SINCE: 'changed_since', ONTOLOGY_CHANGE_REFUSED: 'refused' })

/** Reverts one change from the window. Only the newest change that is not reverted yet goes; the store's own rule (rows changed since → refused) still applies. → { status: 'reverted', ... } | { status: 'refused', reason } */
export function windowLogRevert({ store, changeId, now = Date.now } = {}) {
  if (!store || typeof changeId !== 'string' || !changeId || changeId.length > 80) return { status: 'refused', reason: 'bad_request' }
  let log
  try { log = store.changeLog() } catch { return { status: 'refused', reason: 'store_unavailable' } }
  const known = log.find(item => item?.changeId === changeId)
  if (!known) return { status: 'refused', reason: 'unknown' }
  if (known.revertedAt) return { status: 'refused', reason: 'already_reverted' }
  const newest = [...log].reverse().find(item => !item?.revertedAt)
  if (newest?.changeId !== changeId) return { status: 'refused', reason: 'not_latest' }
  try { return { status: 'reverted', ...store.revertChange(changeId, { provenance: { source: 'window-log-revert', revertedAt: new Date(now()).toISOString() } }) } }
  catch (error) { return { status: 'refused', reason: REASONS[error?.code] ?? 'revert_failed' } }
}
