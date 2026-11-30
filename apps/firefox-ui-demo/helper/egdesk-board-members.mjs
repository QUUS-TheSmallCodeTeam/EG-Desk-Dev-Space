// CHAT-10: a Board room's members as the chat store keeps them (v3
// room_members), for the screen. The Desk pref kept them as names; the store
// is now where they live, so a restart or another window reads the same room.
//   GET  /chat/board/members?clientThreadId=  → { clientThreadId, members, saved }
//   POST /chat/board/members { clientThreadId, members } → { accepted, clientThreadId, members }
// Local-store reads/writes only: no engine, no turn, no account check. A room
// that has never been sent is created by the first write (like /chat/share),
// and reads as { members: [], saved: false } until then. `saved` describes
// the roster, not the presence of a native chat conversation.
import { chatError } from './codex-chat-values.mjs'

export const BOARD_MEMBERS_PATH = '/chat/board/members'
const ROOM_FIELDS = new Set(['clientThreadId', 'members'])
// Round k (L77, flag EGDESK_BOARD_THREAD_BIND=on, default off): a Board Thread's bound Board rides on the same route.
// Flag off: the answer and the accepted fields are exactly as before.
const ROOM_FIELDS_BIND = new Set(['clientThreadId', 'members', 'boardId'])
const bindOn = () => process.env.EGDESK_BOARD_THREAD_BIND === 'on'
export function boardIdValue(value) {
  if (value === null) return null
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || value.includes('\0')) throw chatError('INVALID_BOARD_MEMBERS', 'boardId must be a Board ID or null', 400)
  return value
}

function roomId(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300 || value.includes('\0')) {
    throw chatError('INVALID_BOARD_MEMBERS', 'clientThreadId of the Board room is required', 400)
  }
  return value
}

function boardStore(chat) {
  if (typeof chat?.assertStore !== 'function') throw chatError('CHAT_ACTION_UNAVAILABLE', 'This bridge does not keep Board members', 501)
  const store = chat.assertStore()
  for (const method of ['getConversation', 'createConversation', 'listRoomMembers', 'setRoomMembers']) {
    if (typeof store?.[method] !== 'function') throw chatError('CHAT_ACTION_UNAVAILABLE', 'This bridge does not keep Board members', 501)
  }
  return store
}

const storeFailure = (error, what) => {
  if (error?.code === 'INVALID_CHAT_RECORD' || error?.code === 'ROOM_MEMBER_LIMIT') return chatError('INVALID_BOARD_MEMBERS', error.message, 400)
  if (typeof error?.httpStatus === 'number' && error.httpStatus < 500 && typeof error.code === 'string') return error
  return chatError('CHAT_STORE_UNAVAILABLE', `Local chat history could not ${what} the Board members`, 503)
}

/** The room's saved members in order; a room never saved reads as empty. */
export function readBoardMembers(chat, clientThreadId) {
  const id = roomId(clientThreadId)
  const store = boardStore(chat)
  try {
    if (!store.getConversation(id)) return { clientThreadId: id, members: [], saved: false, rosterSaved: false, ...(bindOn() ? { boardId: null } : {}) }
    const answer = store.listRoomMembers(id)
    // A first engine send can create a conversation without ever setting its roster.
    // Once explicitly cleared, an empty list is authoritative and must not be reseeded.
    const rosterSaved = answer.members.length > 0 || store.hasExplicitEmptyRoster?.(id) === true
    return { ...answer, saved: rosterSaved, rosterSaved, ...(bindOn() && typeof store.getRoomBoard === 'function' ? { boardId: store.getRoomBoard(id) } : {}) }
  } catch (error) { throw storeFailure(error, 'read') }
}

// Round l (L126, flag EGDESK_BOARD_TOPIC, default off): an Agent taken out of the roster, or a room moved to another Board, takes its topic records with it.
// Returns null (nothing to do) while the flag is off; otherwise a function run after the roster is saved.
function topicErasePlan(chat, store, room) {
  if (process.env.EGDESK_BOARD_TOPIC !== 'on' || typeof chat?.eraseBoardTopics !== 'function') return null
  let boardId = null, oldIds = []
  try { boardId = store.getRoomBoard?.(room) ?? null; oldIds = (store.listRoomMembers(room)?.members ?? []).map(m => m.profileId).filter(Boolean) } catch { return null }
  if (!boardId) return null
  return (members, nextBoardId = boardId) => {
    try {
      const keep = new Set((members ?? []).map(m => m.profileId).filter(Boolean))
      const gone = nextBoardId !== boardId ? oldIds : oldIds.filter(id => !keep.has(id))
      if (gone.length) chat.eraseBoardTopics({ room, boardId, profileIds: gone })
    } catch { /* the next consent check erases it */ }
  }
}

/** Replace the room's members (in order) in one write; the room is created when new. */
export function writeBoardMembers(chat, body) {
  const fields = bindOn() ? ROOM_FIELDS_BIND : ROOM_FIELDS
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields.has(key))) {
    throw chatError('INVALID_BOARD_MEMBERS', 'Send {clientThreadId, members}', 400)
  }
  const id = roomId(body.clientThreadId)
  // Flag on: {clientThreadId, boardId} alone binds (or, with null, unbinds) the room's Board and leaves the roster as it is.
  if (bindOn() && Object.hasOwn(body, 'boardId')) {
    const boardId = boardIdValue(body.boardId)
    if (Object.hasOwn(body, 'members') && !Array.isArray(body.members)) throw chatError('INVALID_BOARD_MEMBERS', 'members must be a list', 400)
    const store = boardStore(chat)
    if (typeof store.setRoomBoard !== 'function') throw chatError('CHAT_ACTION_UNAVAILABLE', 'This bridge does not keep Board Thread Boards', 501)
    const now = typeof chat.now === 'function' ? chat.now() : Date.now()
    try {
      if (!store.getConversation(id)) store.createConversation({ clientThreadId: id, createdAt: now })
      const before = topicErasePlan(chat, store, id)
      const roster = Object.hasOwn(body, 'members') ? store.setRoomMembers({ clientThreadId: id, members: body.members, ts: now }) : store.listRoomMembers(id)
      store.setRoomBoard({ clientThreadId: id, boardId, ts: now })
      before?.(roster.members, boardId)
      return { accepted: true, ...roster, boardId }
    } catch (error) { throw storeFailure(error, 'save') }
  }
  if (!Array.isArray(body.members)) throw chatError('INVALID_BOARD_MEMBERS', 'members must be a list', 400)
  const store = boardStore(chat)
  const now = typeof chat.now === 'function' ? chat.now() : Date.now()
  try {
    if (!store.getConversation(id)) store.createConversation({ clientThreadId: id, createdAt: now })
    const before = topicErasePlan(chat, store, id)
    const saved = store.setRoomMembers({ clientThreadId: id, members: body.members, ts: now })
    before?.(saved.members)
    return { accepted: true, ...saved }
  } catch (error) { throw storeFailure(error, 'save') }
}
