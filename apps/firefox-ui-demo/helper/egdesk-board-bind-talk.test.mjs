import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { BIND_NONE, BIND_QUESTION, BOARD_BIND_TALK_TEXT, askBoardBind, bindCandidates, createBoardBindTalk, undoable } from './egdesk-board-bind-talk.mjs'
import { createBoardBindTalkController, boardBindHeadName, boardBindTalkEnabled, boardBindTalkRequest } from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Flag EGDESK_BOARD_BIND_BY_TALK. Fake decision client, no real model; made-up Boards and sentences.
const BOARDS = [{ id: 'b-plan', title: '가을 기획' }, { id: 'b-ship', title: '출고 점검' }, { id: 'b-idea', title: '아이디어 모음' }]
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (value, calls = [], confidence) => ({ decide: async req => { calls.push(req); return { answers: { thread_board_bind: choice(typeof value === 'function' ? value() : value, confidence) } } } })
const ask = (over = {}) => askBoardBind({ message: '이 대화를 출고 점검 Board로 옮겨줘', boards: BOARDS, currentBoardId: 'b-plan', client: fake('to_2'), ...over })

test('1: change: the picked Board with a receipt; the request holds the message, Board names by number and the connected one only', async () => {
  const calls = []
  const r = await ask({ client: fake('to_2', calls) })
  assert.equal(r.status, 'bind'); assert.equal(r.boardId, 'b-ship'); assert.equal(r.prevBoardId, 'b-plan')
  assert.equal(r.receiptText, '이 대화를 보드 출고 점검에 연결했습니다')
  assert.equal(calls.length, 1); assert.equal(calls[0].questions.length, 1)
  assert.equal(calls[0].questions[0].name, 'thread_board_bind')
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['to_1', 'to_2', 'to_3', 'disconnect', 'undo', 'none'])
  assert.equal(calls[0].input, 'Boards:\n1. 가을 기획\n2. 출고 점검\n3. 아이디어 모음\n\nConnected now: 1. 가을 기획\n\nMessage:\n이 대화를 출고 점검 Board로 옮겨줘')
  assert.equal(JSON.stringify(calls[0]).includes('b-ship'), false, 'Board ids stay on the device')
  const first = await ask({ currentBoardId: null, client: fake('to_1', calls) })
  assert.equal(first.status, 'bind'); assert.equal(first.prevBoardId, null); assert.match(calls[1].input, /Connected now: none/)
})

test('2: disconnect; not a Board request, unsure, failed, already connected, nothing to disconnect: no change, no receipt', async () => {
  const cut = await ask({ message: 'Board 연결 끊어줘', client: fake('disconnect') })
  assert.deepEqual([cut.status, cut.boardId, cut.prevBoardId, cut.receiptText], ['clear', null, 'b-plan', BOARD_BIND_TALK_TEXT.cleared])
  for (const r of [await ask({ client: fake('none') }), await ask({ client: fake('to_1') }), await ask({ client: fake('to_9') }), await ask({ currentBoardId: null, client: fake('disconnect') }), await ask({ client: fake('undo') })]) {
    assert.equal(r.status, 'none'); assert.equal(r.receiptText, undefined); assert.equal(r.boardId, undefined)
  }
  const unsure = await ask({ client: fake('to_2', [], 0.5) })
  assert.equal(unsure.status, 'uncertain'); assert.equal(unsure.boardId, undefined)
  assert.equal((await ask({ client: { decide: async () => { throw new Error('x') } } })).status, 'fallback')
  assert.equal((await ask({ client: null })).status, 'fallback')
  const calls = []
  assert.equal((await ask({ boards: [], currentBoardId: null, client: fake('to_1', calls) })).status, 'none'); assert.equal(calls.length, 0) // nothing could change: not asked
})

test('3: undo is a fact check: only the last change, within 3 human messages, while its Board is still the connected one', () => {
  const last = { action: 'bind', boardId: 'b-ship', prevBoardId: 'b-plan', turnsSince: 1 }
  assert.equal(undoable({ last, currentBoardId: 'b-ship', boards: BOARDS }), true)
  assert.equal(undoable({ last: { ...last, turnsSince: 3 }, currentBoardId: 'b-ship', boards: BOARDS }), true)
  assert.equal(undoable({ last: { ...last, turnsSince: 4 }, currentBoardId: 'b-ship', boards: BOARDS }), false)
  assert.equal(undoable({ last: { ...last, turnsSince: 0 }, currentBoardId: 'b-ship', boards: BOARDS }), false)
  assert.equal(undoable({ last: { ...last, action: 'undo' }, currentBoardId: 'b-ship', boards: BOARDS }), false)
  assert.equal(undoable({ last, currentBoardId: 'b-idea', boards: BOARDS }), false)
  assert.equal(undoable({ last: { ...last, prevBoardId: 'b-gone' }, currentBoardId: 'b-ship', boards: BOARDS }), false)
  assert.equal(undoable({ last: { action: 'clear', boardId: null, prevBoardId: 'b-plan', turnsSince: 2 }, currentBoardId: null, boards: BOARDS }), true)
  assert.equal(undoable({ last: null, currentBoardId: null, boards: BOARDS }), false)
  assert.equal(bindCandidates([...BOARDS, { id: 'b-plan', title: 'x' }, { id: '', title: 'y' }, { id: 'b-z', title: '  ' }]).length, 3)
})

function storeFor(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-board-bind-talk-')
  const open = () => openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  let store = open()
  t.after(() => { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) })
  return { get store() { return store }, reopen() { store.close(); store = open(); return store } }
}
let n = 0
const say = (store, clientThreadId) => { n += 1; store.acceptRequest({ clientThreadId, requestId: `req-${n}`, fingerprint: `f-${n}`, ts: 10 + n, localMessageId: `msg-${n}`, message: { id: `msg-${n}`, text: 'fixture', role: 'user' } }) }
const body = (runId, over = {}) => ({ message: '이 대화를 출고 점검 Board로 옮겨줘', clientThreadId: 'room1', boards: BOARDS, turn: { conversationId: 'c1', runId, answerId: `ans-${runId}` }, ...over })
// the screen's part: a fresh change is saved through the Board members route's store call
const apply = (store, room, r) => { if (r.apply === true) store.setRoomBoard({ clientThreadId: room, boardId: r.boardId, ts: 1 }) }

test('4: store flow: change, the other room untouched, the same turn after a bridge restart is not applied twice, receipts by answer', async t => {
  const h = storeFor(t)
  for (const id of ['room1', 'room2']) h.store.createConversation({ clientThreadId: id, title: 't', createdAt: 1 })
  h.store.setRoomBoard({ clientThreadId: 'room2', boardId: 'b-idea', ts: 1 })
  const calls = []
  const talk = value => createBoardBindTalk({ enabled: () => true, client: fake(value, calls), store: () => h.store })
  say(h.store, 'room1')
  const first = await talk('to_2').intent(body('r1'))
  assert.deepEqual(first, { status: 'bind', boardId: 'b-ship', receiptText: BOARD_BIND_TALK_TEXT.bound('출고 점검'), apply: true })
  apply(h.store, 'room1', first)
  assert.equal(h.store.getRoomBoard('room1'), 'b-ship'); assert.equal(h.store.getRoomBoard('room2'), 'b-idea')
  assert.deepEqual(talk('none').receipts('room2'), [])
  assert.deepEqual(talk('none').receipts('room1'), [{ runId: 'r1', answerId: 'ans-r1', action: 'bind', boardId: 'b-ship', text: '이 대화를 보드 출고 점검에 연결했습니다' }])
  h.reopen() // bridge restart: empty memory, the same turn asked again by the screen
  const again = await talk('to_3').intent(body('r1'))
  assert.equal(again.apply, false); assert.equal(again.boardId, 'b-ship'); assert.equal(again.receiptText, first.receiptText); assert.equal(calls.length, 1)
  apply(h.store, 'room1', again); assert.equal(h.store.getRoomBoard('room1'), 'b-ship')
  assert.equal(talk('none').receipts('room1').length, 1)
  const live = talk('to_3'); say(h.store, 'room1') // same bridge, same turn twice (redraw): one request, applied once
  const a = await live.intent(body('r2')); const b = await live.intent(body('r2'))
  assert.equal(a.apply, true); assert.equal(b.apply, false); assert.equal(calls.length, 2)
})

test('5: undo: within 3 turns back to the Board before; a second undo, or one after the 3rd turn, changes nothing; disconnect is undone too', async t => {
  const h = storeFor(t)
  h.store.createConversation({ clientThreadId: 'room1', title: 't', createdAt: 1 })
  h.store.setRoomBoard({ clientThreadId: 'room1', boardId: 'b-plan', ts: 1 })
  const turn = async (runId, value) => { say(h.store, 'room1'); const r = await createBoardBindTalk({ enabled: () => true, client: fake(value), store: () => h.store }).intent(body(runId)); apply(h.store, 'room1', r); return r }
  assert.equal((await turn('r1', 'to_2')).status, 'bind')
  assert.equal((await turn('r2', 'none')).status, 'none'); assert.equal((await turn('r3', 'none')).status, 'none')
  const undo = await turn('r4', 'undo') // the 3rd human message after the change
  assert.deepEqual(undo, { status: 'undo', boardId: 'b-plan', receiptText: BOARD_BIND_TALK_TEXT.undoneTo('가을 기획'), apply: true })
  assert.equal(h.store.getRoomBoard('room1'), 'b-plan')
  assert.equal((await turn('r5', 'undo')).status, 'none'); assert.equal(h.store.getRoomBoard('room1'), 'b-plan') // an undo is not undone
  assert.equal((await turn('r6', 'disconnect')).status, 'clear'); assert.equal(h.store.getRoomBoard('room1'), null)
  h.reopen() // the count of turns is read from the store, so it holds over a restart
  const back = await turn('r7', 'undo'); assert.equal(back.status, 'undo'); assert.equal(back.boardId, 'b-plan'); assert.equal(h.store.getRoomBoard('room1'), 'b-plan')
  assert.equal((await turn('r8', 'to_3')).status, 'bind')
  for (const id of ['r9', 'r10', 'r11']) await turn(id, 'none')
  assert.equal((await turn('r12', 'undo')).status, 'none'); assert.equal(h.store.getRoomBoard('room1'), 'b-idea') // 4th turn: too late
  const none = await turn('r13', 'undo'); assert.equal(none.status, 'none')
  h.store.createConversation({ clientThreadId: 'room3', title: 't', createdAt: 1 }); h.store.setRoomBoard({ clientThreadId: 'room3', boardId: null, ts: 1 })
  say(h.store, 'room3')
  const clearedUndo = createBoardBindTalk({ enabled: () => true, client: fake((() => { let i = 0; return () => ['to_1', 'undo'][i++] })()), store: () => h.store })
  const c1 = await clearedUndo.intent(body('x1', { clientThreadId: 'room3' })); apply(h.store, 'room3', c1); say(h.store, 'room3')
  const c2 = await clearedUndo.intent(body('x2', { clientThreadId: 'room3' }))
  assert.deepEqual([c2.status, c2.boardId, c2.receiptText], ['undo', null, BOARD_BIND_TALK_TEXT.undoneNone])
})

test('6: flag off: no request, no write, no receipt; an unsaved record means no change', async t => {
  const h = storeFor(t); h.store.createConversation({ clientThreadId: 'room1', title: 't', createdAt: 1 })
  const before = JSON.stringify(h.store.listEvents('room1'))
  const calls = []
  const off = createBoardBindTalk({ enabled: () => false, client: fake('to_2', calls), store: () => h.store })
  assert.deepEqual(await off.intent(body('r1')), { status: 'none', reason: 'off' })
  assert.equal(calls.length, 0); assert.deepEqual(off.receipts('room1'), []); assert.deepEqual(h.store.listBoardBindTalk('room1'), []); assert.equal(h.store.getRoomBoard('room1'), null)
  assert.deepEqual(JSON.stringify(h.store.listEvents('room1')), before)
  const noRoom = createBoardBindTalk({ enabled: () => true, client: fake('to_2', calls), store: () => h.store })
  assert.deepEqual(await noRoom.intent(body('r1', { clientThreadId: 'never-made' })), { status: 'none', reason: 'not_stored' }) // the record could not be kept: nothing is applied
  assert.deepEqual(await noRoom.intent({ message: 'x' }), { status: 'none', reason: 'invalid_input' })
})

test('7: screen: the request is for a finished Board Thread turn only; the head shows the name as words; the controller applies a fresh change to the turn\'s own thread', async () => {
  const run = { status: 'completed', conversationId: 'c1', runId: 'r1', answerId: 'a1' }
  const room = { type: 'group', boundBoardId: 'b-plan', messages: [{ role: 'user', text: '먼저' }, { role: 'assistant', text: 'x' }, { role: 'user', text: ' Board 연결 끊어줘 ' }] }
  const titles = { 'b-plan': '가을 기획', 'b-ship': '출고 점검' }
  assert.deepEqual(boardBindTalkRequest({ run, thread: room, clientThreadId: 'room1', boardTitles: titles }),
    { message: 'Board 연결 끊어줘', clientThreadId: 'room1', boards: [{ id: 'b-plan', title: '가을 기획' }, { id: 'b-ship', title: '출고 점검' }], turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  assert.equal(boardBindTalkRequest({ run: { ...run, status: 'running' }, thread: room, clientThreadId: 'room1', boardTitles: titles }), null)
  assert.equal(boardBindTalkRequest({ run, thread: { ...room, type: 'dm' }, clientThreadId: 'room1', boardTitles: titles }), null)
  assert.equal(boardBindTalkRequest({ run, thread: room, clientThreadId: '', boardTitles: titles }), null)
  assert.deepEqual(boardBindHeadName(room, titles), { title: '가을 기획', boardId: 'b-plan' })
  assert.equal(boardBindHeadName({ ...room, boundBoardId: null }, titles), null); assert.equal(boardBindHeadName({ ...room, type: 'dm' }, titles), null); assert.equal(boardBindHeadName(room, titles, false), null)
  assert.equal(boardBindTalkEnabled({ capabilities: { boardBindByTalk: true, boardThreadBind: true } }), true)
  assert.equal(boardBindTalkEnabled({ capabilities: { boardBindByTalk: true } }), false); assert.equal(boardBindTalkEnabled({ capabilities: { boardThreadBind: true } }), false)
  const applied = []
  const answers = [{ status: 'bind', boardId: 'b-ship', receiptText: 'R1', apply: true }, { status: 'none' }, { status: 'clear', boardId: null, receiptText: 'R2', apply: true }, { status: 'bind', boardId: 'b-ship', receiptText: 'R1', apply: false }]
  const fetched = []
  const doFetch = async (url, init) => { fetched.push([String(url), init?.method || 'GET'])
    if (String(url).includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (String(url).includes('board-bind-receipts')) return { ok: true, json: async () => ({ receipts: [{ runId: 'r1', answerId: 'a1', action: 'bind', boardId: 'b-ship', text: 'R1' }] }) }
    return { ok: true, json: async () => answers.shift() } }
  const c = createBoardBindTalkController({ fetch: doFetch, apply: (boardId, threadId) => applied.push([threadId, boardId]) })
  for (const key of ['room1/r1', 'room1/r2', 'room2/r1', 'room1/r9']) c.watch(key) // turns seen running in this window
  await c.ensure('room1/r1', { clientThreadId: 'room1' }, 'threadA'); await c.ensure('room1/r1', { clientThreadId: 'room1' }, 'threadA')
  await c.ensure('room1/r2', { clientThreadId: 'room1' }, 'threadA')
  await c.ensure('room2/r1', { clientThreadId: 'room2' }, 'threadB') // another Board Thread: its own thread id
  await c.ensure('room1/r9', { clientThreadId: 'room1' }, 'threadA') // a repeat the bridge already recorded
  assert.deepEqual(applied, [['threadA', 'b-ship'], ['threadB', null]])
  assert.equal(c.entry('room1/r1').text, 'R1'); assert.equal(c.entry('room1/r2').status, 'none'); assert.equal(c.entry('room1/r9').text, 'R1')
  assert.equal(c.receiptFor('room1', 'a1'), null); await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(c.receiptFor('room1', 'a1'), { text: 'R1', action: 'bind' })
  assert.ok(fetched.some(([url, method]) => url.endsWith('/ontology/board-bind-intent') && method === 'POST'))
})

test('8: off path in the code: the bridge makes the asker and lists the capability only with both flags; the screen keeps the chip unless the capability is there; egress is declared', () => {
  const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const boardBindOn = \(\) => process\.env\.EGDESK_BOARD_BIND_BY_TALK === 'on' && process\.env\.EGDESK_BOARD_THREAD_BIND === 'on'\nconst boardBindTalk = boardBindOn\(\)\n  \? createBoardBindTalk\(/)
  assert.match(server, /\.\.\.\(boardBindTalk && decisionUsable\(\) \? \{ boardBindByTalk: true \} : \{\}\),/)
  const http = readFileSync(new URL('./egdesk-ontology-http.mjs', import.meta.url), 'utf8')
  assert.equal((http.match(/else if \(boardBindTalk && req\.method/g) || []).length, 2)
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /const bindTalkOn = bindOn && codex\.boardBindTalkUi === true;/)
  assert.ok(surface.indexOf('const bindTalkOn = ') < surface.indexOf('const renderBoardBindChip = '))
  assert.equal((surface.match(/if \(bindOn && !bindTalkOn && codex\.boardBindMenu\?\.threadId === activeThread\.id\)/g) || []).length, 2)
  assert.match(surface, /if \(codex\.boardBindTalkUi === true && run && BoardThread\.isBoardRoom\(activeThread\)\) \{/)
  assert.ok(surface.indexOf('let boardBindTalkChat = null;') < surface.indexOf('boardBindTalkChat.receiptFor('))
  const sites = EGRESS_SITES['egdesk-board-bind-talk.mjs']
  assert.equal(sites.length, 2); assert.match(sites[0], /^run_text:/); assert.match(sites[1], /^board_names:.*never a card name, a memo/)
  for (const text of [BOARD_BIND_TALK_TEXT.bound('가'), BOARD_BIND_TALK_TEXT.cleared, BOARD_BIND_TALK_TEXT.undoneTo('가'), BOARD_BIND_TALK_TEXT.undoneNone]) assert.equal(/[\u2014]/.test(text), false)
})

test('round o FIXREADY: the Board chip and menu hide only while the bridge reports the bind flow usable (capability), otherwise they stay', async () => {
  const { readFileSync } = await import('node:fs')
  // decision off or no key: the bridge omits boardBindByTalk, so the screen's talk field is false and the chip and menu stay
  assert.equal(boardBindTalkEnabled({ capabilities: { boardThreadBind: true } }), false)
  assert.equal(boardBindTalkEnabled({ capabilities: { boardBindByTalk: true, boardThreadBind: true } }), true)
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /const bindTalkOn = bindOn && codex\.boardBindTalkUi === true;/)
  assert.match(surface, /boardBindTalkUi: typeof BoardThread !== 'undefined' && typeof BoardThread\.boardBindTalkEnabled === 'function' && BoardThread\.boardBindTalkEnabled\(bridgeState\)/)
  const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /\.\.\.\(boardBindTalk && decisionUsable\(\) \? \{ boardBindByTalk: true \} : \{\}\),/)
})

test('Z-BB-MS-tune: question and choice descriptions explicitly exclude Board open/view/switch and Board lifecycle actions while keeping model-only routing', async () => {
  const answerNoneAt = BIND_QUESTION.indexOf('Answer none when')
  assert.ok(answerNoneAt >= 0, 'Answer none when clause present')
  const answerNoneClause = BIND_QUESTION.slice(answerNoneAt)
  for (const exclusion of [
    'opening, switching the screen to, or viewing a Board',
    'creating, renaming, closing, or deleting a Board',
    'a question about a Board',
    'work to do on a Board',
    'moving cards or content between Boards',
  ]) {
    assert.ok(answerNoneClause.includes(exclusion), `BIND_QUESTION Answer none clause excludes: ${exclusion}`)
  }

  const crossBoards = [{ id: 'b-dev', title: '개발 보드' }, { id: 'b-logi', title: '물류 보드' }]
  const openCalls = []
  const openRes = await askBoardBind({
    message: '물류 보드 열어줘',
    boards: crossBoards,
    currentBoardId: 'b-dev',
    client: fake(BIND_NONE, openCalls),
  })
  assert.equal(openRes.status, 'none')
  assert.equal(openRes.boardId, undefined)
  assert.equal(openCalls.length, 1, 'decision model is still asked directly with no keyword/regex short-circuit')
  const sentQuestion = openCalls[0].questions[0]
  assert.equal(sentQuestion.instructions, BIND_QUESTION)
  const to2 = sentQuestion.choices.find(c => c.value === 'to_2')
  const noneChoice = sentQuestion.choices.find(c => c.value === BIND_NONE)
  assert.ok(to2?.description.includes('connect, bind, or change this conversation\'s link to Board 2'))
  assert.ok(to2?.description.includes('not to open, view, or switch the screen to that Board'))
  assert.ok(noneChoice?.description.includes('opening, switching the screen to, or viewing a Board'))
  assert.ok(noneChoice?.description.includes('creating, renaming, closing, or deleting a Board'))

  // Genuine conversation-Board connection changes keep routing cleanly through the model
  const bindDev = await askBoardBind({ message: '이 대화 개발 보드에 연결해줘', boards: crossBoards, currentBoardId: 'b-logi', client: fake('to_1') })
  assert.equal(bindDev.status, 'bind'); assert.equal(bindDev.boardId, 'b-dev')
  const bindLogi = await askBoardBind({ message: '이 대화 물류 보드에 연결해줘', boards: crossBoards, currentBoardId: 'b-dev', client: fake('to_2') })
  assert.equal(bindLogi.status, 'bind'); assert.equal(bindLogi.boardId, 'b-logi')
  const cut = await askBoardBind({ message: '이 대화 보드 연결 끊어줘', boards: crossBoards, currentBoardId: 'b-logi', client: fake('disconnect') })
  assert.equal(cut.status, 'clear'); assert.equal(cut.boardId, null)
  const undo = await askBoardBind({
    message: '방금 보드 연결 되돌려줘',
    boards: crossBoards,
    currentBoardId: 'b-logi',
    last: { action: 'bind', boardId: 'b-logi', prevBoardId: 'b-dev', turnsSince: 1 },
    client: fake('undo'),
  })
  assert.equal(undo.status, 'undo'); assert.equal(undo.boardId, 'b-dev')
})

test('Z-TALK-REL-A: 4s timeout, abort/client guards, board_ambiguous (NFKC+lower), not_stored retry, inserted:false, empty answerId', async t => {
  // Non-function client.decide and signal?.aborted guards
  assert.deepEqual(await ask({ client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await ask({ client: { decide: 123 } }), { status: 'fallback', reason: 'not_configured' })
  const preAborted = new AbortController(); preAborted.abort()
  const abortCalls = []
  assert.deepEqual(await ask({ client: fake('to_2', abortCalls), signal: preAborted.signal }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)
  const midAbort = new AbortController()
  assert.deepEqual(await ask({ client: { decide: async () => { midAbort.abort(); throw new Error('aborted') } }, signal: midAbort.signal }), { status: 'fallback', reason: 'aborted' })

  // NFKC + lowercase duplicate board titles -> board_ambiguous
  const dupBoards = [{ id: 'b-1', title: '물류 Board' }, { id: 'b-2', title: '물류 board' }, { id: 'b-3', title: 'ＡＢ' }, { id: 'b-4', title: 'ab' }]
  const amb1 = await ask({ boards: dupBoards, currentBoardId: null, client: fake('to_1') })
  assert.equal(amb1.status, 'none'); assert.equal(amb1.reason, 'board_ambiguous'); assert.ok(amb1.receipt)
  const amb2 = await ask({ boards: dupBoards, currentBoardId: null, client: fake('to_3') })
  assert.equal(amb2.status, 'none'); assert.equal(amb2.reason, 'board_ambiguous'); assert.ok(amb2.receipt)

  // Default FOREGROUND_DECISION_TIMEOUT_MS, not_stored clears seen for retry, inserted:false -> apply:false
  const calls = []
  let writeMode = 'null'
  const mockStore = {
    listBoardBindTalk: () => [],
    getRoomBoard: () => 'b-plan',
    recordBoardBindTalk: () => {
      if (writeMode === 'null') return null
      if (writeMode === 'throw') throw new Error('disk full')
      if (writeMode === 'dup') return { runId: 'r1', action: 'bind', boardId: 'b-ship', text: BOARD_BIND_TALK_TEXT.bound('출고 점검'), inserted: false }
      return { runId: 'r1', action: 'bind', boardId: 'b-ship', text: BOARD_BIND_TALK_TEXT.bound('출고 점검'), inserted: true }
    },
  }
  const talk = createBoardBindTalk({ enabled: () => true, client: fake('to_2', calls), store: mockStore })
  assert.deepEqual(await talk.intent(body('r1')), { status: 'none', reason: 'not_stored' })
  assert.equal(calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)
  writeMode = 'throw'
  assert.deepEqual(await talk.intent(body('r1')), { status: 'none', reason: 'not_stored' })
  writeMode = 'dup'
  const dup = await talk.intent(body('r1'))
  assert.equal(dup.status, 'bind'); assert.equal(dup.boardId, 'b-ship'); assert.equal(dup.apply, false)
  assert.equal(calls.length, 3)

  // Empty answerId '' normalized to null so real openChatStore persists cleanly
  const h = storeFor(t)
  h.store.createConversation({ clientThreadId: 'room-empty', title: 't', createdAt: 1 })
  say(h.store, 'room-empty')
  const live = createBoardBindTalk({ enabled: () => true, client: fake('to_2'), store: () => h.store })
  const res = await live.intent(body('r-empty', { clientThreadId: 'room-empty', turn: { conversationId: 'c1', runId: 'r-empty', answerId: '' } }))
  assert.equal(res.status, 'bind'); assert.equal(res.apply, true)
  assert.deepEqual(h.store.listBoardBindTalk('room-empty')[0].answerId, null)

  // Prompt covers pure/contrastive negation, quoting, and non-bind undo crosstalk
  assert.match(BIND_QUESTION, /contrastive negation/i)
  assert.match(BIND_QUESTION, /pure negations/i)
  assert.match(BIND_QUESTION, /quoting/i)
  assert.match(BIND_QUESTION, /undoing something else/i)
})
