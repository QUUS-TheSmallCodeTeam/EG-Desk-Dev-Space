// Round k (L77): a Board Thread bound to a Board (flag EGDESK_BOARD_THREAD_BIND, default off).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { openChatStore } from './egdesk-chat-store.mjs'
import { readBoardMembers, writeBoardMembers } from './egdesk-board-members.mjs'
import { CodexChatRuntime, placeOriginChoice } from './codex-chat-runtime.mjs'
import * as BT from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const here = new URL('.', import.meta.url)
const read = rel => readFileSync(new URL(rel, here), 'utf8')
const T = 1_800_000_000_000

function withFlag(value, fn) {
  const before = process.env.EGDESK_BOARD_THREAD_BIND
  if (value === undefined) delete process.env.EGDESK_BOARD_THREAD_BIND; else process.env.EGDESK_BOARD_THREAD_BIND = value
  try { return fn() } finally { if (before === undefined) delete process.env.EGDESK_BOARD_THREAD_BIND; else process.env.EGDESK_BOARD_THREAD_BIND = before }
}
function storeChat(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-board-bind-test-')
  const store = openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  t.after(() => { store.close(); assert.equal(realpathSync.native(dataDir), dataDir); rmSync(dataDir, { recursive: true, force: true }) })
  return { store, chat: { assertStore: () => store, now: () => T }, dataDir }
}

test('origin order: the room Board, then the card Board, body.boardId, the project Board, originBoardId', () => {
  assert.equal(placeOriginChoice({ boundBoardId: 'room', cardBoardId: 'card', boardId: 'b', projectBoardId: 'p', originBoardId: 'o' }), 'room')
  assert.equal(placeOriginChoice({ cardBoardId: 'card', boardId: 'b', projectBoardId: 'p', originBoardId: 'o' }), 'card')
  assert.equal(placeOriginChoice({ boardId: 'b', projectBoardId: 'p', originBoardId: 'o' }), 'b')
  assert.equal(placeOriginChoice({ projectBoardId: 'p', originBoardId: 'o' }), 'p')
  assert.equal(placeOriginChoice({ originBoardId: 'o' }), 'o')
  assert.equal(placeOriginChoice({}), null)
  for (const bad of ['', '  ', 'x'.repeat(513), 'a\0b', 5]) assert.equal(placeOriginChoice({ boundBoardId: bad, cardBoardId: 'card' }), 'card')
})

test('new Board Thread: the DM card Board, else the Board being worked on; flag off binds nothing', () => {
  assert.equal(BT.boardForNewThread({ on: true, cardBoardId: 'card', workingBoardId: 'work' }), 'card')
  assert.equal(BT.boardForNewThread({ on: true, cardBoardId: null, workingBoardId: 'work' }), 'work')
  assert.equal(BT.boardForNewThread({ on: true }), null)
  assert.equal(BT.boardForNewThread({ on: false, cardBoardId: 'card', workingBoardId: 'work' }), null)
  assert.equal(BT.boardForNewThread({ cardBoardId: 'card' }), null)
})

test('screen decisions: the room Board comes first even from the right panel; a DM is never bound; flag off shows nothing', () => {
  const room = { type: 'group', boundBoardId: 'a' }
  assert.equal(BT.turnOriginBoard({ on: true, thread: room, cardBoardId: 'c' }), 'a')
  assert.equal(BT.turnOriginBoard({ on: true, thread: room, cardBoardId: null }), 'a')
  assert.equal(BT.turnOriginBoard({ on: true, thread: { type: 'group' }, cardBoardId: 'c' }), 'c')
  assert.equal(BT.turnOriginBoard({ on: true, thread: { type: 'dm', boundBoardId: 'a' }, cardBoardId: 'c' }), 'c')
  assert.equal(BT.turnOriginBoard({ on: false, thread: room, cardBoardId: 'c' }), 'c')
  const titles = { a: 'A사 Board' }
  assert.deepEqual(BT.boardBindChip(room, titles, true), { label: 'A사 Board', title: 'A사 Board에 묶인 보드 스레드입니다. 눌러서 다른 보드로 바꾸거나 풀 수 있습니다', bound: true, boardId: 'a' })
  assert.equal(BT.boardBindChip({ type: 'group' }, titles, true).label, BT.BOARD_BIND_TEXT.chipNone)
  assert.equal(BT.boardBindChip({ type: 'group', boundBoardId: 'gone' }, titles, true).label, BT.BOARD_BIND_TEXT.chipUnknown)
  assert.equal(BT.boardBindChip(room, titles, false), null)
  assert.equal(BT.boardBindChip({ type: 'dm' }, titles, true), null)
  assert.equal(BT.boardListLabel(room, titles, true), '보드 · A사 Board')
  assert.equal(BT.boardListLabel(room, titles, false), null)
  assert.equal(BT.boardListLabel({ type: 'group', boundBoardId: 'gone' }, titles, true), null)
  const choices = BT.boardBindChoices(room, { a: 'A사 Board', b: '전산' })
  assert.deepEqual(choices.map(c => [c.id, c.current]), [['a', true], ['b', false]])
  assert.deepEqual(BT.boardBindRequest('room-1', 'a'), { clientThreadId: 'room-1', boardId: 'a' })
  assert.deepEqual(BT.boardBindRequest('room-1', null), { clientThreadId: 'room-1', boardId: null })
  assert.equal(BT.boardIdFromAnswer({ members: [] }), undefined)
  assert.equal(BT.boardIdFromAnswer({ boardId: null }), null)
  assert.equal(BT.boardIdFromAnswer({ boardId: 'a' }), 'a')
  assert.equal(BT.boardThreadBindEnabled({ capabilities: { boardThreadBind: true } }), true)
  assert.equal(BT.boardThreadBindEnabled({ capabilities: {} }), false)
  assert.equal(BT.boardThreadBindEnabled(null), false)
})

test('Board menu: the Board Thread already bound is opened (newest first), none means a new one', () => {
  const threads = [{ id: 't1', type: 'group', boundBoardId: 'a', updatedAt: 1 }, { id: 't2', type: 'group', boundBoardId: 'a', updatedAt: 5 },
    { id: 't3', type: 'group', boundBoardId: 'b', updatedAt: 9 }, { id: 'd', type: 'dm', boundBoardId: 'a', updatedAt: 99 }]
  assert.equal(BT.boardThreadForBoard(threads, 'a').id, 't2')
  assert.equal(BT.boardThreadForBoard(threads, 'zz'), null)
  assert.equal(BT.boardThreadForBoard(threads, 'a', false), null)
  assert.equal(BT.boardThreadForBoard(threads, null), null)
  assert.equal(BT.BOARD_BIND_TEXT.newThreadTitle('A사'), 'A사 보드 대화')
})

test('new Board Thread title: a Board whose name already ends in the word Board is named once (the rule of boardWord)', async () => {
  const title = BT.BOARD_BIND_TEXT.newThreadTitle
  assert.equal(title('물류 Board'), '물류 Board 대화')
  assert.equal(title('물류 board'), '물류 board 대화')
  assert.equal(title('물류 BOARD  '), '물류 BOARD 대화')
  assert.equal(title('Dashboard'), 'Dashboard 대화', 'the same rule as boardWord: the name ends in the word')
  assert.equal(title('Board 물류'), 'Board 물류 보드 대화', 'only the end of the name counts')
  assert.equal(title('물류'), '물류 보드 대화')
  assert.equal(title('A사'), 'A사 보드 대화')
  assert.equal(title('물류 보드'), '물류 보드 대화')
  assert.equal(title('보드'), '보드 대화')
  const { boardWord } = await import('./egdesk-board-membership-talk.mjs')
  for (const name of ['물류 Board', '물류 board', 'Dashboard', 'Board 물류', '물류', 'A사']) {
    assert.equal(title(name) === `${name} 대화`, boardWord(name) === name, name)
  }
})

test('store: the room Board is saved as a history event, the newest wins, null unbinds, nothing else changes', t => {
  const { store, dataDir } = storeChat(t)
  store.createConversation({ clientThreadId: 'room-1', createdAt: T })
  assert.equal(store.getRoomBoard('room-1'), null)
  assert.equal(store.getRoomBoard('nobody'), null)
  assert.deepEqual(store.setRoomBoard({ clientThreadId: 'room-1', boardId: 'a', ts: T + 1 }), { clientThreadId: 'room-1', boardId: 'a', changed: true })
  assert.equal(store.getRoomBoard('room-1'), 'a')
  assert.equal(store.setRoomBoard({ clientThreadId: 'room-1', boardId: 'a', ts: T + 2 }).changed, false)
  store.setRoomBoard({ clientThreadId: 'room-1', boardId: 'b', ts: T + 3 })
  assert.equal(store.getRoomBoard('room-1'), 'b')
  store.setRoomBoard({ clientThreadId: 'room-1', boardId: null, ts: T + 4 })
  assert.equal(store.getRoomBoard('room-1'), null)
  assert.throws(() => store.setRoomBoard({ clientThreadId: 'room-1', boardId: '', ts: T }))
  assert.throws(() => store.setRoomBoard({ clientThreadId: 'nobody', boardId: 'a', ts: T }))
  const events = store.listEvents('room-1', {}).events.filter(e => e.event === 'board.bound')
  assert.deepEqual(events.map(e => e.details.boardId), ['a', 'b', null])
  assert.equal(store.listRoomMembers('room-1').members.length, 0, 'the roster is untouched')
  store.close = (close => () => close())(store.close)
  assert.ok(dataDir)
})

test('the store file version stays 5', t => {
  const { store, dataDir } = storeChat(t)
  store.createConversation({ clientThreadId: 'room-1', createdAt: T })
  store.setRoomBoard({ clientThreadId: 'room-1', boardId: 'a', ts: T })
  const src = read('egdesk-chat-store.mjs')
  assert.match(src, /^const VERSION = 5\b/m)
  assert.ok(dataDir)
})

test('members route: flag off answers and refuses exactly as before', t => {
  const { chat } = storeChat(t)
  withFlag(undefined, () => {
    assert.equal(Object.hasOwn(readBoardMembers(chat, 'room-1'), 'boardId'), false)
    writeBoardMembers(chat, { clientThreadId: 'room-1', members: [{ kind: 'user', role: 'owner' }] })
    assert.equal(Object.hasOwn(readBoardMembers(chat, 'room-1'), 'boardId'), false)
    assert.throws(() => writeBoardMembers(chat, { clientThreadId: 'room-1', boardId: 'a' }), error => error.code === 'INVALID_BOARD_MEMBERS')
    assert.throws(() => writeBoardMembers(chat, { clientThreadId: 'room-1', members: [], boardId: 'a' }), error => error.code === 'INVALID_BOARD_MEMBERS')
    assert.equal(chat.assertStore().getRoomBoard('room-1'), null)
  })
})

test('members route: flag on reads and writes the Board, alone or with the roster', t => {
  const { chat } = storeChat(t)
  withFlag('on', () => {
    assert.equal(readBoardMembers(chat, 'room-1').boardId, null) // a room never saved
    const first = writeBoardMembers(chat, { clientThreadId: 'room-1', boardId: 'a' }) // creates the room, no roster
    assert.equal(first.accepted, true); assert.equal(first.boardId, 'a'); assert.deepEqual(first.members, [])
    assert.equal(readBoardMembers(chat, 'room-1').boardId, 'a')
    assert.equal(readBoardMembers(chat, 'room-1').rosterSaved, false, 'binding alone does not count as a saved roster')
    writeBoardMembers(chat, { clientThreadId: 'room-1', members: [{ kind: 'user', role: 'owner' }] }) // a roster write keeps the Board
    assert.equal(readBoardMembers(chat, 'room-1').boardId, 'a')
    assert.equal(readBoardMembers(chat, 'room-1').members.length, 1)
    writeBoardMembers(chat, { clientThreadId: 'room-1', boardId: 'b', members: [{ kind: 'user', role: 'owner' }] })
    assert.equal(readBoardMembers(chat, 'room-1').boardId, 'b')
    assert.equal(writeBoardMembers(chat, { clientThreadId: 'room-1', boardId: null }).boardId, null)
    assert.equal(readBoardMembers(chat, 'room-1').boardId, null)
    for (const bad of [5, '', '  ', 'x'.repeat(513), 'a\0b', {}]) assert.throws(() => writeBoardMembers(chat, { clientThreadId: 'room-1', boardId: bad }), error => error.code === 'INVALID_BOARD_MEMBERS')
    assert.equal(readBoardMembers(chat, 'room-1').members.length, 1, 'a refused bind leaves the roster')
  })
})

const runtimeWith = store => new CodexChatRuntime({ request: async () => ({}), respond() {}, store })
const fakeStore = rooms => ({ getRoomBoard: id => rooms[id] ?? null })

test('runtime: a Board turn starts from the room Board (lead and member), others as before; flag off ignores the store', () => {
  const chat = runtimeWith(fakeStore({ room: 'a' }))
  const lead = { board: { room: 'room', profileId: 'p1', reason: 'lead' } }
  const member = { board: { room: 'room', profileId: 'p2', reason: 'mentioned' }, clientThreadId: 'room~member' }
  withFlag('on', () => {
    assert.equal(chat.placeOriginOf({ placeBoardId: 'card' }, lead), 'a')
    assert.equal(chat.placeOriginOf({}, member), 'a')
    assert.equal(chat.placeOriginOf({ placeBoardId: 'card', boardId: 'x' }, { board: { room: 'other' } }), 'card', 'a room without a Board falls back')
    assert.equal(chat.placeOriginOf({ placeBoardId: 'card' }, { clientThreadId: 'room' }), 'card', 'a DM turn never reads a room Board')
    assert.equal(chat.placeOriginOf({}, { project: { boardId: 'p' } }), 'p')
    assert.equal(chat.boundBoardOf({ board: { room: 'room' } }), 'a')
    assert.equal(runtimeWith(null).boundBoardOf(lead), null)
    assert.equal(runtimeWith({ getRoomBoard() { throw new Error('store down') } }).placeOriginOf({ placeBoardId: 'card' }, lead), 'card')
  })
  for (const off of [undefined, '', 'off']) withFlag(off, () => {
    assert.equal(chat.placeOriginOf({ placeBoardId: 'card' }, lead), 'card')
    assert.equal(chat.placeOriginOf({}, lead), null)
    assert.equal(chat.boundBoardOf(lead), null)
  })
})

test('Board turn fields carry placeBoardId to every member, boardId is not made from the room Board', () => {
  assert.deepEqual(BT.boardTurnFields({ message: 'hi', placeBoardId: 'card', other: 1 }), { message: 'hi', placeBoardId: 'card' })
  const runtimeSrc = read('codex-chat-runtime.mjs')
  const fn = runtimeSrc.slice(runtimeSrc.indexOf('  boundBoardOf(context)'), runtimeSrc.indexOf('  placeTopicsOn('))
  assert.doesNotMatch(fn, /body\.boardId\s*=|boardId:/, 'the room Board never becomes body.boardId (the six conditions on it stay)')
})

test('screen wiring: capability field in both updates, redraw by update(), texts in one constant, flag-guarded', () => {
  const surface = read('../overlay/JS/eg-desk-surface.uc.js')
  assert.equal((surface.match(/\.\.\.bridgeBoardThreadBindField\(bridgeState\),/g) || []).length, 2)
  assert.match(surface, /function bridgeBoardThreadBindField\(bridgeState\) \{[^}]*BoardThread\.boardThreadBindEnabled\(bridgeState\)/)
  assert.match(surface, /const bindOn = codex\.boardThreadBindUi === true;/)
  assert.match(surface, /BoardThread\.boardBindChip\(thread, bindTitles, bindOn\)/)
  assert.match(surface, /state\.codex\?\.boardThreadBindUi === true && projection\.boardId \? item\(BoardThread\.BOARD_BIND_TEXT\.menuOpen/)
  assert.match(surface, /if \(state\.codex\.boardThreadBindUi === true && target\?\.type === 'group'\) \{/)
  assert.match(surface, /BoardThread\.boardForNewThread\(\{ on: true, cardBoardId, workingBoardId: activeBoardIdNow\(\) \}\)/)
  assert.match(surface, /if \(boardBindUnsaved\.has\(clientThreadId\)\) await bindBoardToThread\(/)
  for (const phrase of Object.values(BT.BOARD_BIND_TEXT).filter(value => typeof value === 'string' && value !== BT.BOARD_BIND_TEXT.close)) assert.equal(surface.includes(`'${phrase}'`) || surface.includes(`"${phrase}"`), false, `${phrase} is only in BOARD_BIND_TEXT`)
  // TDZ: the list label is a function, not a const read before the engine badge decisions the surface-state test cuts out
  assert.doesNotMatch(surface, /const boardListText\b/)
  // the render helpers sit before their first use
  assert.ok(surface.indexOf('const renderBoardBindChip = ') < surface.indexOf('renderBoardBindChip(activeThread)'))
  assert.ok(surface.indexOf('const boardListTextOf = ') < surface.indexOf('boardListTextOf(thread) ? el('))
  // new text has no em dash
  assert.equal(JSON.stringify(Object.values(BT.BOARD_BIND_TEXT).map(v => typeof v === 'function' ? v('x') : v)).includes('—'), false)
})

test('bridge: capability listed only with the flag; the real-engine check does not reproduce it', () => {
  const server = read('codex-bridge-server.mjs')
  assert.match(server, /process\.env\.EGDESK_BOARD_THREAD_BIND === 'on' \? \{ boardThreadBind: true \} : \{\}/)
  assert.match(read('egdesk-real-engine-check.mjs'), /'EGDESK_BOARD_THREAD_BIND',/)
})

test('L87: a live member turn (context.board = the run record, room named roomClientThreadId) reaches the bound Board', () => {
  const chat = runtimeWith(fakeStore({ room: 'a' }))
  const member = { board: { roomClientThreadId: 'room', profileId: 'p2', reason: 'mentioned' }, clientThreadId: 'board-member:abc' }
  withFlag('on', () => {
    assert.equal(chat.boundBoardOf(member), 'a')
    assert.equal(chat.placeOriginOf({ placeBoardId: 'card' }, member), 'a')
    assert.equal(chat.boundBoardOf({ board: { roomClientThreadId: 'room' }, clientThreadId: 'room' }), 'a')
  })
  withFlag(undefined, () => assert.equal(chat.boundBoardOf(member), null))
})
