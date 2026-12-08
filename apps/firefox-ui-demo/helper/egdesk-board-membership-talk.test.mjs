import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOARD_MEMBERSHIP_TALK_TEXT, MEMBERSHIP_BOARD_QUESTION, MEMBERSHIP_CARD_QUESTION, askBoardMembership, createBoardMembershipTalk, membershipCards, membershipUndoable, objectParticle } from './egdesk-board-membership-talk.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { membershipTalkEnabled, membershipTalkFacts, membershipTalkRequest, membershipTalkTarget, planMembershipChange } from '../overlay/resources/EGDeskBoardMembership.sys.mjs'
import { createBoardMembershipTalkController } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK. Fake decision client, no real model; made-up Boards, cards and sentences.
const BOARDS = [{ id: 'b-plan', title: '가을 기획' }, { id: 'b-ship', title: '출고 점검' }]
const SELF = { id: 'egd-chat-card-3', kind: 'chat', focused: false, self: true, boardId: null, title: '주간 회의 메모' }
const FOCUS = { id: 'egd-card-7', kind: 'browser', focused: true, self: false, boardId: 'b-plan', title: '배송 조회' }
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
// answers: [intent, card, board] or a function returning them; each may be [value, confidence]
const fake = (answers, calls = []) => ({ decide: async req => { calls.push(req)
  const [intent, card = 'unclear', board = 'unnamed'] = (typeof answers === 'function' ? answers() : answers).map(a => (Array.isArray(a) ? a : [a]))
  return { answers: { board_membership_intent: choice(...intent), board_membership_intent_card: choice(...(Array.isArray(card) ? card : [card])), board_membership_intent_board: choice(...(Array.isArray(board) ? board : [board])) } } } })
const membershipNow = cards => Object.fromEntries(cards.map(card => [card.id, card.boardId]))
const ask = (over = {}) => askBoardMembership({ message: '이 카드를 출고 점검 Board에 넣어줘', cards: [SELF, FOCUS], boards: BOARDS, membership: membershipNow([SELF, FOCUS]), client: fake(['add', 'card_1', 'board_2']), ...over })

test('1: add: the picked card joins the picked Board with a receipt; the request holds the message, cards as numbers and Board names, never a card name or id', async () => {
  const calls = []
  const r = await ask({ client: fake(['add', 'card_1', 'board_2'], calls) })
  assert.deepEqual([r.status, r.cardId, r.boardId, r.prevBoardId], ['add', 'egd-chat-card-3', 'b-ship', null])
  assert.equal(r.receiptText, '카드 주간 회의 메모를 보드 출고 점검에 넣었습니다')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].questions.map(q => q.name), ['board_membership_intent', 'board_membership_intent_card', 'board_membership_intent_board'])
  assert.deepEqual(calls[0].questions.map(q => q.choices.map(c => c.value)), [['add', 'remove', 'undo', 'none'], ['card_1', 'card_2', 'unclear'], ['board_1', 'board_2', 'unnamed']])
  assert.equal(calls[0].input, "Cards:\n1. kind: chat; this conversation's own chat card; not focused; in no Board\n2. kind: browser; another card; focused now; in Board 1\n\nBoards:\n1. 가을 기획\n2. 출고 점검\n\nMessage:\n이 카드를 출고 점검 Board에 넣어줘")
  const sent = JSON.stringify(calls[0])
  for (const hidden of ['주간 회의 메모', '배송 조회', 'egd-chat-card-3', 'egd-card-7', 'b-ship', 'b-plan']) assert.equal(sent.includes(hidden), false, `${hidden} stays on the device`)
  const move = await ask({ client: fake(['add', 'card_2', 'board_2']) }) // D-V1: joining one Board leaves the other
  assert.deepEqual([move.status, move.cardId, move.boardId, move.prevBoardId, move.receiptText], ['add', 'egd-card-7', 'b-ship', 'b-plan', '카드 배송 조회를 보드 출고 점검에 넣었습니다'])
})

test('2: remove: out of the card\'s own Board; a named Board must be that Board', async () => {
  const out = await ask({ message: '이 브라우저 카드는 Board에서 빼줘', client: fake(['remove', 'card_2', 'unnamed']) })
  assert.deepEqual([out.status, out.cardId, out.boardId, out.prevBoardId, out.receiptText], ['remove', 'egd-card-7', null, 'b-plan', '카드 배송 조회를 보드 가을 기획에서 뺐습니다'])
  assert.equal((await ask({ client: fake(['remove', 'card_2', 'board_1']) })).status, 'remove')
  assert.equal((await ask({ client: fake(['remove', 'card_2', 'board_2']) })).status, 'none') // not the Board it is in
  assert.equal((await ask({ client: fake(['remove', 'card_1', 'unnamed']) })).status, 'none') // in no Board
})

test('3: not a membership request, unsure, unclear card or Board, failed, already there: no change, no receipt', async () => {
  const calls = []
  for (const answers of [['none'], ['add', 'unclear', 'board_2'], ['add', 'card_9', 'board_2'], ['add', 'card_1', 'unnamed'], ['add', 'card_1', 'board_9'], ['add', 'card_2', 'board_1'], ['undo']]) {
    const r = await ask({ client: fake(answers, calls) })
    assert.equal(r.status, 'none', JSON.stringify(answers)); assert.equal(r.receiptText, undefined); assert.equal(r.cardId, undefined)
  }
  for (const answers of [[['add', 0.5], 'card_1', 'board_2'], ['add', ['card_1', 0.5], 'board_2'], ['add', 'card_1', ['board_2', 0.5]], ['remove', 'card_2', ['unnamed', 0.5]]]) {
    const r = await ask({ client: fake(answers, calls) })
    assert.equal(r.status, 'uncertain', JSON.stringify(answers)); assert.equal(r.receiptText, undefined); assert.equal(r.cardId, undefined)
  }
  assert.equal((await ask({ client: { decide: async () => { throw new Error('x') } } })).status, 'fallback')
  assert.equal((await ask({ client: null })).status, 'fallback')
  const before = calls.length
  assert.equal((await ask({ cards: [], client: fake(['add', 'card_1', 'board_1'], calls) })).reason, 'nothing_to_change') // no focused card, no chat card: not asked
  assert.equal((await ask({ cards: [SELF], boards: [], client: fake(['add', 'card_1', 'board_1'], calls) })).reason, 'nothing_to_change')
  assert.equal(calls.length, before)
  // only the focused card and the conversation's own card are ever offered
  assert.deepEqual(membershipCards([SELF, FOCUS, { id: 'x', kind: 'file', focused: true, self: false, boardId: null, title: '셋째' }, { id: 'y', kind: 'file', title: '넷째' }]).map(c => c.id), ['egd-chat-card-3', 'egd-card-7'])
  assert.deepEqual(membershipCards([{ id: 'y', kind: 'file', focused: false, self: false, title: '넷째' }, { id: 'z', kind: '??', focused: true, title: '다섯째' }]).map(c => [c.id, c.kind]), [['z', 'card']])
})

test('4: undo is a fact check: only the last change, within 3 human messages, the card still open and still where the change left it', () => {
  const last = { action: 'add', cardId: 'c1', boardId: 'b-ship', prevBoardId: 'b-plan', turnsSince: 1 }
  const at = { c1: 'b-ship' }
  assert.equal(membershipUndoable({ last, membership: at, boards: BOARDS }), true)
  assert.equal(membershipUndoable({ last: { ...last, turnsSince: 3 }, membership: at, boards: BOARDS }), true)
  assert.equal(membershipUndoable({ last: { ...last, turnsSince: 4 }, membership: at, boards: BOARDS }), false)
  assert.equal(membershipUndoable({ last: { ...last, turnsSince: 0 }, membership: at, boards: BOARDS }), false)
  assert.equal(membershipUndoable({ last: { ...last, action: 'undo' }, membership: at, boards: BOARDS }), false)
  assert.equal(membershipUndoable({ last, membership: { c1: 'b-plan' }, boards: BOARDS }), false) // moved by hand since
  assert.equal(membershipUndoable({ last, membership: {}, boards: BOARDS }), false) // the card is closed
  assert.equal(membershipUndoable({ last: { ...last, prevBoardId: 'b-gone' }, membership: at, boards: BOARDS }), false)
  assert.equal(membershipUndoable({ last: { action: 'remove', cardId: 'c1', boardId: null, prevBoardId: 'b-plan', turnsSince: 2 }, membership: { c1: null }, boards: BOARDS }), true)
  assert.equal(membershipUndoable({ last: null, membership: at, boards: BOARDS }), false)
  assert.deepEqual(['메모', '회의', '기획', 'Plan 1', 'Plan 2', 'Report', ''].map(objectParticle), ['를', '를', '을', '을', '를', '을(를)', '을(를)'])
})

// The screen's part as the surface does it: facts from the open views and Boards, a fresh answer applied through the View bar menu's membership rules.
function desk() {
  const projections = {
    p1: { id: 'p1', boardId: 'b-plan', title: '가을 기획', members: [{ sourceId: 'egd-card-7', viewId: 'egd-card-7', kind: 'card', record: { id: 'egd-card-7', type: 'browser' } }, { sourceId: 'egd-card-8', viewId: 'egd-card-8', kind: 'card', record: { id: 'egd-card-8', type: 'file' } }], idMap: { 'egd-card-7': 'egd-card-7', 'egd-card-8': 'egd-card-8' }, offset: { x: 0, y: 0 } },
    p2: { id: 'p2', boardId: 'b-ship', title: '출고 점검', members: [], idMap: {}, offset: { x: 0, y: 0 } },
  }
  const titles = { 'egd-chat-card-3': ['chat', '주간 회의 메모'], 'egd-card-7': ['browser', '배송 조회'], 'egd-card-8': ['file', '견적서'], 'egd-card-9': ['memo', '할 일'] }
  const state = { projections, focusedId: 'egd-card-7', selfId: 'egd-chat-card-3' }
  const ownerOf = id => Object.values(state.projections).find(p => p.members.some(m => m.viewId === id))?.id ?? null
  return {
    state, ownerOf,
    where: () => Object.fromEntries(Object.keys(titles).map(id => [id, ownerOf(id)])),
    facts: () => membershipTalkFacts({ projections: state.projections, views: Object.entries(titles).map(([id, [kind, title]]) => ({ id, kind, title, projectionId: ownerOf(id), eligible: true })), focusedId: state.focusedId, selfId: state.selfId }),
    apply(result) {
      if (result.apply !== true) return false
      const target = membershipTalkTarget(result, state.projections)
      if (!target) return false
      const change = planMembershipChange(state.projections, target.action === 'remove' ? { action: 'remove', viewId: target.viewId, projectionId: ownerOf(target.viewId) } : { action: 'add', projectionId: target.projectionId, viewId: target.viewId, kind: 'card', record: { id: target.viewId } })
      for (const patch of change.patches) { state.projections[patch.id].members = patch.members; state.projections[patch.id].idMap = patch.idMap }
      return change.changed
    },
  }
}
function storeFor(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-board-membership-talk-')
  const open = () => openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  let store = open()
  t.after(() => { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) })
  return { get store() { return store }, reopen() { store.close(); store = open(); return store } }
}
let n = 0
const say = (store, clientThreadId) => { n += 1; store.acceptRequest({ clientThreadId, requestId: `req-${n}`, fingerprint: `f-${n}`, ts: 10 + n, localMessageId: `msg-${n}`, message: { id: `msg-${n}`, text: 'fixture', role: 'user' } }) }
const body = (d, runId, over = {}) => ({ message: '이 카드를 출고 점검 Board에 넣어줘', clientThreadId: 'dm1', ...d.facts(), turn: { conversationId: 'c1', runId, answerId: `ans-${runId}` }, ...over })

test('5: screen facts: the focused card and the chat card only, names kept for the receipt; an answer maps to the menu action of an open Board', () => {
  const d = desk()
  const facts = d.facts()
  assert.deepEqual(facts.cards, [{ id: 'egd-chat-card-3', kind: 'chat', focused: false, self: true, boardId: null, title: '주간 회의 메모' }, { id: 'egd-card-7', kind: 'browser', focused: true, self: false, boardId: 'b-plan', title: '배송 조회' }])
  assert.deepEqual(facts.boards, BOARDS)
  assert.deepEqual(facts.membership, { 'egd-chat-card-3': null, 'egd-card-7': 'b-plan', 'egd-card-8': 'b-plan', 'egd-card-9': null })
  d.state.focusedId = 'egd-chat-card-3' // typing in the chat card: one candidate
  assert.deepEqual(d.facts().cards.map(c => [c.id, c.focused, c.self]), [['egd-chat-card-3', true, true]])
  const noSelf = membershipTalkFacts({ projections: d.state.projections, views: [{ id: 'egd-card-9', kind: 'memo', title: '할 일', projectionId: null, eligible: true }, { id: 'egd-card-7', kind: 'browser', title: '배송 조회', projectionId: 'p1', eligible: false }], focusedId: 'egd-card-7', selfId: null })
  assert.deepEqual(noSelf.cards, []); assert.deepEqual(noSelf.membership, { 'egd-card-9': null }) // a card that may not change its Board is never offered
  assert.deepEqual(membershipTalkTarget({ cardId: 'egd-card-7', boardId: 'b-ship' }, d.state.projections), { action: 'add', viewId: 'egd-card-7', projectionId: 'p2' })
  assert.deepEqual(membershipTalkTarget({ cardId: 'egd-card-7', boardId: null }, d.state.projections), { action: 'remove', viewId: 'egd-card-7' })
  assert.equal(membershipTalkTarget({ cardId: 'egd-card-7', boardId: 'b-closed' }, d.state.projections), null)
  assert.equal(membershipTalkTarget({ boardId: 'b-ship' }, d.state.projections), null)
  const run = { status: 'completed', conversationId: 'c1', runId: 'r1', answerId: 'a1' }
  const thread = { messages: [{ role: 'user', text: '먼저' }, { role: 'assistant', text: 'x' }, { role: 'user', text: ' 이 카드 빼줘 ' }] }
  const req = membershipTalkRequest({ run, thread, dm: true, clientThreadId: 'dm1', facts })
  assert.deepEqual([req.message, req.clientThreadId, req.turn], ['이 카드 빼줘', 'dm1', { conversationId: 'c1', runId: 'r1', answerId: 'a1' }])
  assert.equal(membershipTalkRequest({ run, thread, dm: false, clientThreadId: 'dm1', facts }), null) // a Board Thread is never asked
  assert.equal(membershipTalkRequest({ run: { ...run, status: 'running' }, thread, dm: true, clientThreadId: 'dm1', facts }), null)
  assert.equal(membershipTalkRequest({ run, thread, dm: true, clientThreadId: 'dm1', facts: { cards: [], boards: [], membership: { a: null } } }), null)
  assert.equal(membershipTalkEnabled({ capabilities: { boardMembershipByTalk: true } }), true); assert.equal(membershipTalkEnabled({ capabilities: {} }), false)
})

test('6: store flow: add then remove, every other card and conversation untouched, nothing joins without the person\'s words, the same turn after a bridge restart is applied once', async t => {
  const h = storeFor(t); const d = desk()
  for (const id of ['dm1', 'dm2']) h.store.createConversation({ clientThreadId: id, title: 't', createdAt: 1 })
  const calls = []
  const talk = answers => createBoardMembershipTalk({ enabled: () => true, client: fake(answers, calls), store: () => h.store })
  const start = d.where()
  say(h.store, 'dm1')
  assert.deepEqual(await talk(['none']).intent(body(d, 'r0')), { status: 'none' }) // an ordinary message: nothing joins on its own (D-V2)
  assert.deepEqual(d.where(), start); assert.deepEqual(h.store.listCardBoardTalk('dm1'), [])
  say(h.store, 'dm1')
  const first = await talk(['add', 'card_1', 'board_2']).intent(body(d, 'r1'))
  assert.deepEqual(first, { status: 'add', cardId: 'egd-chat-card-3', boardId: 'b-ship', receiptText: '카드 주간 회의 메모를 보드 출고 점검에 넣었습니다', apply: true })
  assert.equal(d.apply(first), true)
  assert.deepEqual(d.where(), { ...start, 'egd-chat-card-3': 'p2' }) // the other cards stay where they were
  assert.deepEqual(talk(['none']).receipts('dm2'), [])
  assert.deepEqual(talk(['none']).receipts('dm1'), [{ runId: 'r1', answerId: 'ans-r1', action: 'add', cardId: 'egd-chat-card-3', boardId: 'b-ship', text: first.receiptText }])
  h.reopen() // bridge restart: empty memory, the same turn asked again by the screen
  const asked = calls.length
  const again = await talk(['add', 'card_2', 'board_2']).intent(body(d, 'r1'))
  assert.deepEqual([again.apply, again.cardId, again.boardId, again.receiptText], [false, 'egd-chat-card-3', 'b-ship', first.receiptText]); assert.equal(calls.length, asked)
  assert.equal(d.apply(again), false); assert.deepEqual(d.where(), { ...start, 'egd-chat-card-3': 'p2' })
  assert.equal(talk(['none']).receipts('dm1').length, 1)
  const live = talk(['remove', 'card_2', 'unnamed']); say(h.store, 'dm1') // same bridge, same turn twice (redraw): one request, applied once
  const a = await live.intent(body(d, 'r2')); const b = await live.intent(body(d, 'r2'))
  assert.deepEqual([a.status, a.cardId, a.boardId, a.apply, b.apply], ['remove', 'egd-card-7', null, true, false]); assert.equal(calls.length, asked + 1)
  assert.equal(a.receiptText, '카드 배송 조회를 보드 가을 기획에서 뺐습니다')
  d.apply(a); d.apply(b)
  assert.deepEqual(d.where(), { 'egd-chat-card-3': 'p2', 'egd-card-7': null, 'egd-card-8': 'p1', 'egd-card-9': null })
  say(h.store, 'dm1') // unclear card: nothing happens, nothing is recorded
  assert.deepEqual(await talk(['add', 'unclear', 'board_1']).intent(body(d, 'r3')), { status: 'none' })
  assert.equal(h.store.listCardBoardTalk('dm1').length, 2)
})

test('7: undo: within 3 turns back to where the card was; a second undo, one after the 3rd turn, or one after a move by hand changes nothing', async t => {
  const h = storeFor(t); const d = desk()
  h.store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
  const turn = async (runId, answers) => { say(h.store, 'dm1'); const r = await createBoardMembershipTalk({ enabled: () => true, client: fake(answers), store: () => h.store }).intent(body(d, runId)); d.apply(r); return r }
  assert.equal((await turn('r1', ['add', 'card_2', 'board_2'])).status, 'add'); assert.equal(d.ownerOf('egd-card-7'), 'p2')
  assert.equal((await turn('r2', ['none'])).status, 'none'); assert.equal((await turn('r3', ['none'])).status, 'none')
  d.state.focusedId = 'egd-card-9' // the focus moved on: the last change is still the one taken back
  const undo = await turn('r4', ['undo']) // the 3rd human message after the change
  assert.deepEqual(undo, { status: 'undo', cardId: 'egd-card-7', boardId: 'b-plan', receiptText: '카드 배송 조회의 소속을 되돌렸습니다: 보드 가을 기획', apply: true })
  assert.equal(d.ownerOf('egd-card-7'), 'p1')
  assert.equal((await turn('r5', ['undo'])).status, 'none'); assert.equal(d.ownerOf('egd-card-7'), 'p1') // an undo is not undone
  d.state.focusedId = 'egd-card-9'
  assert.equal((await turn('r6', ['add', 'card_2', 'board_1'])).status, 'add'); assert.equal(d.ownerOf('egd-card-9'), 'p1')
  h.reopen() // the count of turns is read from the store, so it holds over a restart
  const back = await turn('r7', ['undo'])
  assert.deepEqual([back.status, back.cardId, back.boardId, back.receiptText], ['undo', 'egd-card-9', null, '카드 할 일의 소속을 되돌렸습니다: 소속 없음']); assert.equal(d.ownerOf('egd-card-9'), null)
  assert.equal((await turn('r8', ['add', 'card_2', 'board_2'])).status, 'add')
  for (const id of ['r9', 'r10', 'r11']) await turn(id, ['none'])
  assert.equal((await turn('r12', ['undo'])).status, 'none'); assert.equal(d.ownerOf('egd-card-9'), 'p2') // 4th turn: too late
  assert.equal((await turn('r13', ['remove', 'card_2', 'unnamed'])).status, 'remove'); assert.equal(d.ownerOf('egd-card-9'), null)
  d.apply({ apply: true, cardId: 'egd-card-9', boardId: 'b-plan' }) // the person moved it by hand through the menu
  assert.equal((await turn('r14', ['undo'])).status, 'none'); assert.equal(d.ownerOf('egd-card-9'), 'p1')
})

test('8: flag off: no request, no write, no receipt, no route; an unsaved record means no change', async t => {
  const h = storeFor(t); const d = desk(); h.store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
  const before = JSON.stringify(h.store.listEvents('dm1'))
  const calls = []
  const off = createBoardMembershipTalk({ enabled: () => false, client: fake(['add', 'card_1', 'board_2'], calls), store: () => h.store })
  assert.deepEqual(await off.intent(body(d, 'r1')), { status: 'none', reason: 'off' })
  assert.equal(calls.length, 0); assert.deepEqual(off.receipts('dm1'), []); assert.deepEqual(h.store.listCardBoardTalk('dm1'), [])
  assert.equal(JSON.stringify(h.store.listEvents('dm1')), before)
  const on = createBoardMembershipTalk({ enabled: () => true, client: fake(['add', 'card_1', 'board_2'], calls), store: () => h.store })
  assert.deepEqual(await on.intent(body(d, 'r1', { clientThreadId: 'never-made' })), { status: 'none' }) // the record could not be kept: nothing is applied
  assert.deepEqual(await on.intent({ message: 'x' }), { status: 'none', reason: 'invalid_input' })
  // without the object the handler has no such route at all; with it the route answers
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const request = (method, path, payload) => { const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : []); return Object.assign(req, { method, url: path, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token }, socket: { remoteAddress: '127.0.0.1' } }) }
  const sent = []
  for (const [method, path] of [['POST', '/ontology/board-membership-intent'], ['GET', '/ontology/board-membership-receipts?clientThreadId=dm1']]) {
    await handleOntologyHttp(request(method, path, method === 'POST' ? body(d, 'r1') : null), new URL(`http://127.0.0.1:39218${path}`), { binding, store: null, send: (s, data) => sent.push([s, data.code]) })
  }
  assert.deepEqual(sent, [[404, 'ONTOLOGY_ROUTE_NOT_FOUND'], [404, 'ONTOLOGY_ROUTE_NOT_FOUND']])
  const live = []
  say(h.store, 'dm1')
  await handleOntologyHttp(request('POST', '/ontology/board-membership-intent', body(d, 'r5')), new URL('http://127.0.0.1:39218/ontology/board-membership-intent'), { binding, store: null, boardMembershipTalk: on, send: (s, data) => live.push([s, data.status, data.apply]) })
  await handleOntologyHttp(request('GET', '/ontology/board-membership-receipts?clientThreadId=dm1'), new URL('http://127.0.0.1:39218/ontology/board-membership-receipts?clientThreadId=dm1'), { binding, store: null, boardMembershipTalk: on, send: (s, data) => live.push([s, data.receipts.length]) })
  assert.deepEqual(live, [[200, 'add', true], [200, 1]])
})

test('9: screen controller: only a turn seen running in this window is asked, once; a fresh change is applied once, a recorded one only shown', async () => {
  const applied = []
  const answers = [{ status: 'add', cardId: 'c1', boardId: 'b-ship', receiptText: 'R1', apply: true }, { status: 'none' }, { status: 'remove', cardId: 'c2', boardId: null, receiptText: 'R2', apply: false }, { status: 'add', boardId: 'b-ship', receiptText: 'bad', apply: true }]
  const fetched = []
  const doFetch = async (url, init) => { fetched.push([String(url), init?.method || 'GET'])
    if (String(url).includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (String(url).includes('board-membership-receipts')) return { ok: true, json: async () => ({ receipts: [{ runId: 'r1', answerId: 'a1', action: 'add', cardId: 'c1', boardId: 'b-ship', text: 'R1' }] }) }
    return { ok: true, json: async () => answers.shift() } }
  const c = createBoardMembershipTalkController({ fetch: doFetch, apply: result => applied.push(result) })
  await c.ensure('dm1/old', { clientThreadId: 'dm1' }) // found finished (restart, reopened conversation): never asked
  assert.equal(c.due('dm1/old'), false); assert.equal(c.entry('dm1/old'), null); assert.equal(fetched.filter(([url]) => url.endsWith('board-membership-intent')).length, 0)
  for (const key of ['dm1/r1', 'dm1/r2', 'dm1/r3', 'dm1/r4', 'dm1/r5']) c.watch(key)
  assert.equal(c.due('dm1/r1'), true)
  await c.ensure('dm1/r1', { clientThreadId: 'dm1' }); await c.ensure('dm1/r1', { clientThreadId: 'dm1' })
  assert.equal(c.due('dm1/r1'), false)
  await c.ensure('dm1/r2', { clientThreadId: 'dm1' }); await c.ensure('dm1/r3', { clientThreadId: 'dm1' }); await c.ensure('dm1/r4', { clientThreadId: 'dm1' })
  c.skip('dm1/r5'); assert.equal(c.due('dm1/r5'), false)
  assert.deepEqual(applied, [{ status: 'add', cardId: 'c1', boardId: 'b-ship' }])
  assert.equal(c.entry('dm1/r1').text, 'R1'); assert.equal(c.entry('dm1/r2').status, 'none'); assert.equal(c.entry('dm1/r3').text, 'R2'); assert.equal(c.entry('dm1/r4').status, 'none')
  assert.equal(fetched.filter(([url, method]) => url.endsWith('/ontology/board-membership-intent') && method === 'POST').length, 4)
  assert.equal(c.receiptFor('dm1', 'a1'), null); await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(c.receiptFor('dm1', 'a1'), { text: 'R1', action: 'add' })
})

test('10: off path in the code: asker, capability and screen pieces sit behind the flag; the receipt follows the receipt block; egress is declared; texts in one place', () => {
  const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const boardMembershipOn = \(\) => process\.env\.EGDESK_BOARD_MEMBERSHIP_BY_TALK === 'on'\nconst boardMembershipTalk = boardMembershipOn\(\)\n  \? createBoardMembershipTalk\(/)
  assert.match(server, /\.\.\.\(boardMembershipTalk && decisionUsable\(\) \? \{ boardMembershipByTalk: true \} : \{\}\),/)
  assert.match(server, /\.\.\.\(boardMembershipTalk \? \{ boardMembershipTalk \} : \{\}\),/)
  const http = readFileSync(new URL('./egdesk-ontology-http.mjs', import.meta.url), 'utf8')
  assert.equal((http.match(/else if \(boardMembershipTalk && req\.method/g) || []).length, 2)
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /return on \|\| state\.codex\?\.boardMembershipTalkUi !== undefined \? \{ boardMembershipTalkUi: on \} : \{\};/) // no key without the capability
  assert.match(surface, /if \(codex\.boardMembershipTalkUi === true && run && run\.runId && typeof boardMembershipTalkChat !== 'undefined' && !BoardThread\.isBoardRoom\(activeThread\)\) \{/)
  assert.ok(surface.indexOf('let boardMembershipTalkChat = null;') > 0 && surface.indexOf('let boardMembershipTalkChat = null;') < surface.indexOf('boardMembershipTalkChat.receiptFor('))
  assert.match(surface, /if \(receiptBlock\) receiptBlock\.appendChild\(memberTalkLine\);\n\s+else messageStack\.insertBefore\(memberTalkLine, memberTalkAfter \? memberTalkAfter\.nextSibling : /)
  // MERGE5: lane TALKFX keeps the same call and holds its result in 'applied' so the look can mark the card; either form is the menu's own functions.
  assert.match(surface, /(?:return|const applied =) target\.action === 'remove' \? removeViewFromBoard\(view\) : addViewToBoard\(view, target\.projectionId\); \/\/ \(EGDESK_BOARD_MEMBERSHIP_BY_TALK\)/) // the menu's own functions
  assert.equal((surface.match(/boardMembershipTalkUi/g) || []).length, 7) // round p lane LONGTASK: +1, longTaskDraw reads the flag to look up the judgment entry (read only); lane DESKCHECK: +1, memoAnchorScopeFollowsCard reads the same flag (a memo keeps its card through a Board change); lane RCPTNOW: +1, receiptNowJoin returns at once without it
  const sites = EGRESS_SITES['egdesk-board-membership-talk.mjs']
  assert.equal(sites.length, 3); assert.match(sites[0], /^run_text:/); assert.match(sites[1], /^board_names:/); assert.match(sites[2], /^card_facts:.*never a card name, a memo/)
  const check = readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8')
  assert.match(check, /'EGDESK_BOARD_MEMBERSHIP_BY_TALK', \/\//)
  const T = BOARD_MEMBERSHIP_TALK_TEXT
  for (const text of [T.added('가', '나'), T.removed('가', '나'), T.undoneTo('가', '나'), T.undoneNone('가')]) assert.equal(/[\u2014]/.test(text), false)
  assert.deepEqual([T.added('책', '나'), T.removed('메모', '나')], ['카드 책을 보드 나에 넣었습니다', '카드 메모를 보드 나에서 뺐습니다'])
})

const BASE_COMMIT = '8c5bc242' // int/n right before this lane
// Round n (Main): later lanes change the same files, so the byte checks read the lane's own commit, not the moving tree (static proof of a clean, gated lane).
const LANE_COMMIT = 'bec0f377'
test('11: off: with the lane\'s lines taken out the surface script is the base script; the stylesheet and the other screen modules\' earlier text are untouched', t => {
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const show = rel => { const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir, encoding: 'utf8' }).trim(); return execGitSyncCached(['show', `${BASE_COMMIT}:${path.relative(root, appDir)}/${rel}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }) }
  const read = rel => { const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir, encoding: 'utf8' }).trim(); return execGitSyncCached(['show', `${LANE_COMMIT}:${path.relative(root, appDir)}/${rel}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }) }
  let base
  try { base = { js: show('overlay/JS/eg-desk-surface.uc.js'), css: show('overlay/CSS/eg-desk-surface.uc.css'), membership: show('overlay/resources/EGDeskBoardMembership.sys.mjs'), membrain: show('overlay/resources/EGDeskMembrainOntology.sys.mjs') } }
  catch { t.skip('git or the base commit is not available'); return }
  const lane = /EGDESK_BOARD_MEMBERSHIP_BY_TALK|[bB]oardMembershipTalk|memberTalk|membershipTalk/
  assert.equal(base.js.split('\n').some(line => lane.test(line)), false)
  assert.equal(read('overlay/JS/eg-desk-surface.uc.js').split('\n').filter(line => !lane.test(line)).join('\n'), base.js) // only whole added lines, nothing changed in place
  assert.equal(read('overlay/CSS/eg-desk-surface.uc.css'), base.css) // no new CSS
  assert.ok(read('overlay/resources/EGDeskBoardMembership.sys.mjs').startsWith(base.membership)) // appended only
  assert.ok(read('overlay/resources/EGDeskMembrainOntology.sys.mjs').startsWith(base.membrain))
})

test('round n: a Board whose name already ends in Board is named once', () => {
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('Codex 149', '물류 Board'), '카드 Codex 149를 물류 Board에 넣었습니다')
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.removed('메모', 'Sales board'), '카드 메모를 Sales board에서 뺐습니다')
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.undoneTo('메모', '물류 Board'), '카드 메모의 소속을 되돌렸습니다: 물류 Board')
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('책', '물류 보드'), '카드 책을 물류 보드에 넣었습니다')
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('책', '나'), '카드 책을 보드 나에 넣었습니다')
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('책', 'Boardroom'), '카드 책을 보드 Boardroom에 넣었습니다')
})

test('12: generic Board references ("이 보드에서 빼줘") resolve via unnamed to remove while naming a different Board stays none; board question and choices distinguish title vs generic reference', async () => {
  assert.match(MEMBERSHIP_BOARD_QUESTION, /explicitly names that listed Board by its title/)
  assert.match(MEMBERSHIP_BOARD_QUESTION, /this Board/)
  assert.match(MEMBERSHIP_BOARD_QUESTION, /이 보드/)

  const calls = []
  const deictic = await ask({ message: '지금 이 보드에서 이 브라우저 카드만 빼줘', client: fake(['remove', 'card_2', 'unnamed'], calls) })
  assert.equal(calls.length, 1, 'decision model is called directly with no keyword/regex bypass')
  const boardQuestion = calls[0].questions.find(q => q.name === 'board_membership_intent_board')
  assert.equal(boardQuestion.instructions, MEMBERSHIP_BOARD_QUESTION)
  assert.equal(boardQuestion.choices.find(c => c.value === 'board_1')?.description, 'The Message explicitly names Board 1 by its title.')
  assert.equal(boardQuestion.choices.find(c => c.value === 'board_2')?.description, 'The Message explicitly names Board 2 by its title.')
  assert.equal(boardQuestion.choices.find(c => c.value === 'unnamed')?.description, "The Message does not name any listed Board by title (including generic references such as 'this Board', 'the Board', or 'current Board').")
  assert.deepEqual([deictic.status, deictic.cardId, deictic.boardId, deictic.prevBoardId, deictic.receiptText], ['remove', 'egd-card-7', null, 'b-plan', '카드 배송 조회를 보드 가을 기획에서 뺐습니다'])

  const shortDeictic = await ask({ message: '이 보드에서만 빼줘', client: fake(['remove', 'card_2', 'unnamed']) })
  assert.deepEqual([shortDeictic.status, shortDeictic.cardId, shortDeictic.boardId, shortDeictic.prevBoardId], ['remove', 'egd-card-7', null, 'b-plan'])

  // Regression: explicitly naming a different Board when removing still changes nothing (owner is b-plan, named is board_2 = b-ship).
  const otherBoard = await ask({ message: '출고 점검 보드에서 빼줘', client: fake(['remove', 'card_2', 'board_2']) })
  assert.equal(otherBoard.status, 'none')
  assert.equal(otherBoard.cardId, undefined)
  assert.equal(otherBoard.receiptText, undefined)

  // Safety invariant: add with unnamed still changes nothing.
  const addUnnamed = await ask({ message: '이 보드에 넣어줘', client: fake(['add', 'card_1', 'unnamed']) })
  assert.equal(addUnnamed.status, 'none')
  assert.equal(addUnnamed.cardId, undefined)
})

test('13: card question explains privacy-omitted titles and unique focused-kind match while preserving privacy and unclear safety invariants', async () => {
  assert.match(MEMBERSHIP_CARD_QUESTION, /Card titles are omitted from the Cards list for privacy/)
  assert.match(MEMBERSHIP_CARD_QUESTION, /names a specific card title together with a card kind/)
  assert.match(MEMBERSHIP_CARD_QUESTION, /sole listed card of that kind and is focused now/)
  assert.match(MEMBERSHIP_CARD_QUESTION, /when no listed card matches that kind/)
  assert.match(MEMBERSHIP_CARD_QUESTION, /when multiple listed cards have the same kind so it is ambiguous/)

  // B1: named browser card with privacy-omitted card titles in membershipInput
  const b1Calls = []
  const b1Focus = { id: 'egd-card-b1', kind: 'browser', focused: true, self: false, boardId: 'b-plan', title: 'status-board 내부 제목' }
  const b1 = await askBoardMembership({
    message: '지금 이 보드에서 status-board 브라우저 카드만 빼줘',
    cards: [SELF, b1Focus],
    boards: BOARDS,
    membership: membershipNow([SELF, b1Focus]),
    client: fake(['remove', 'card_2', 'unnamed'], b1Calls),
  })
  assert.equal(b1Calls.length, 1, 'decision model is called directly with no keyword/regex bypass')
  assert.equal(b1Calls[0].questions.find(q => q.name === 'board_membership_intent_card')?.instructions, MEMBERSHIP_CARD_QUESTION)
  assert.equal(b1Calls[0].input.includes('status-board 내부 제목'), false, 'focused card title never leaves the device')
  assert.equal(b1Calls[0].input.includes(SELF.title), false, 'chat card title never leaves the device')
  assert.deepEqual([b1.status, b1.cardId, b1.boardId, b1.prevBoardId, b1.receiptText], ['remove', 'egd-card-b1', null, 'b-plan', '카드 status-board 내부 제목을 보드 가을 기획에서 뺐습니다'])

  // B2: named memo card with privacy-omitted card titles in membershipInput
  const b2Calls = []
  const b2Focus = { id: 'egd-card-b2', kind: 'memo', focused: true, self: false, boardId: 'b-plan', title: '주간 데모 체크리스트' }
  const b2 = await askBoardMembership({
    message: '주간 데모 체크리스트 메모 카드 닫지 말고 이 보드에서만 빼줘',
    cards: [SELF, b2Focus],
    boards: BOARDS,
    membership: membershipNow([SELF, b2Focus]),
    client: fake(['remove', 'card_2', 'unnamed'], b2Calls),
  })
  assert.equal(b2Calls.length, 1)
  const cardsSection = b2Calls[0].input.split('\n\nBoards:')[0]
  assert.equal(cardsSection.includes('주간 데모 체크리스트'), false, 'memo card title is never included in Cards section')
  assert.equal(cardsSection.includes(SELF.title), false, 'chat card title is never included in Cards section')
  assert.match(cardsSection, /2\. kind: memo; another card; focused now; in Board 1/)
  assert.deepEqual([b2.status, b2.cardId, b2.boardId, b2.prevBoardId, b2.receiptText], ['remove', 'egd-card-b2', null, 'b-plan', '카드 주간 데모 체크리스트를 보드 가을 기획에서 뺐습니다'])

  // Safety invariant: unclear card still changes nothing even with a named kind.
  const unclear = await askBoardMembership({
    message: 'status-board 터미널 카드만 빼줘',
    cards: [SELF, b1Focus],
    boards: BOARDS,
    membership: membershipNow([SELF, b1Focus]),
    client: fake(['remove', 'unclear', 'unnamed']),
  })
  assert.equal(unclear.status, 'none')
  assert.equal(unclear.reason, 'card_unclear')
  assert.equal(unclear.cardId, undefined)
})

test('14: Z-DM-HARDEN-B P1 #1: undo works when cards=[] or boards=[] (no RangeError), add/remove return none on empty lists, and closed-board canRemove is guarded', async () => {
  // Case A: cards=[] with canUndo=true (focus moved to non-eligible view)
  const callsEmptyCards = []
  const lastAdd = { action: 'add', cardId: 'egd-card-9', boardId: 'b-ship', prevBoardId: 'b-plan', cardTitle: '할 일', turnsSince: 1 }
  const undoNoCards = await askBoardMembership({
    message: '방금 옮긴 거 되돌려줘',
    cards: [],
    boards: BOARDS,
    membership: { 'egd-card-9': 'b-ship' },
    last: lastAdd,
    client: fake(['undo'], callsEmptyCards),
  })
  assert.equal(callsEmptyCards.length, 1)
  assert.deepEqual(callsEmptyCards[0].questions.map(q => q.name), ['board_membership_intent', 'board_membership_intent_board'])
  assert.deepEqual([undoNoCards.status, undoNoCards.cardId, undoNoCards.boardId, undoNoCards.prevBoardId, undoNoCards.receiptText], ['undo', 'egd-card-9', 'b-plan', 'b-ship', '카드 할 일의 소속을 되돌렸습니다: 보드 가을 기획'])
  // add/remove when cards=[] safely returns none (not uncertain/throw)
  const addNoCards = await askBoardMembership({ message: '보드에 넣어줘', cards: [], boards: BOARDS, membership: { 'egd-card-9': 'b-ship' }, last: lastAdd, client: fake(['add', 'unclear', 'board_1']) })
  assert.equal(addNoCards.status, 'none')

  // Case B: boards=[] with canUndo=true (prevBoardId: null, all boards closed after add)
  const callsEmptyBoards = []
  const lastFromNone = { action: 'add', cardId: SELF.id, boardId: 'b-closed', prevBoardId: null, cardTitle: SELF.title, turnsSince: 1 }
  const undoNoBoards = await askBoardMembership({
    message: '방금 보드에 넣은 거 취소해줘',
    cards: [{ ...SELF, boardId: 'b-closed' }],
    boards: [],
    membership: { [SELF.id]: 'b-closed' },
    last: lastFromNone,
    client: fake(['undo'], callsEmptyBoards),
  })
  assert.equal(callsEmptyBoards.length, 1)
  assert.deepEqual(callsEmptyBoards[0].questions.map(q => q.name), ['board_membership_intent', 'board_membership_intent_card'])
  assert.deepEqual([undoNoBoards.status, undoNoBoards.cardId, undoNoBoards.boardId, undoNoBoards.prevBoardId, undoNoBoards.receiptText], ['undo', SELF.id, null, 'b-closed', '카드 주간 회의 메모의 소속을 되돌렸습니다: 소속 없음'])
  const removeNoBoards = await askBoardMembership({ message: '이 카드 빼줘', cards: [{ ...SELF, boardId: 'b-closed' }], boards: [], membership: { [SELF.id]: 'b-closed' }, last: lastFromNone, client: fake(['remove', 'card_1', 'unnamed']) })
  assert.equal(removeNoBoards.status, 'none')

  // Case C: both cards=[] and boards=[] with canUndo=true (prevBoardId: null) → sole board_membership_intent question
  const callsBothEmpty = []
  const undoBothEmpty = await askBoardMembership({
    message: '되돌려줘',
    cards: [],
    boards: [],
    membership: { 'egd-card-9': 'b-closed' },
    last: { action: 'add', cardId: 'egd-card-9', boardId: 'b-closed', prevBoardId: null, cardTitle: '할 일', turnsSince: 1 },
    client: fake(['undo'], callsBothEmpty),
  })
  assert.equal(callsBothEmpty.length, 1)
  assert.deepEqual(callsBothEmpty[0].questions.map(q => q.name), ['board_membership_intent'])
  assert.deepEqual([undoBothEmpty.status, undoBothEmpty.cardId, undoBothEmpty.boardId, undoBothEmpty.receiptText], ['undo', 'egd-card-9', null, '카드 할 일의 소속을 되돌렸습니다: 소속 없음'])

  // Case D: closed-board canRemove guard (card has boardId not in boards and boards=[], no undo → nothing_to_change without calling model)
  const callsClosed = []
  const closedOnly = await askBoardMembership({
    message: '이 카드 빼줘',
    cards: [{ ...FOCUS, boardId: 'b-closed' }],
    boards: [],
    membership: { [FOCUS.id]: 'b-closed' },
    last: null,
    client: fake(['remove', 'card_1', 'unnamed'], callsClosed),
  })
  assert.deepEqual(closedOnly, { status: 'none', reason: 'nothing_to_change' })
  assert.equal(callsClosed.length, 0)
})

test('15: Z-DM-HARDEN-B P1 #2: createBoardMembershipTalk forwards FOREGROUND_DECISION_TIMEOUT_MS by default and respects custom timeoutMs', async t => {
  const h = storeFor(t); const d = desk()
  h.store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
  const defaultCalls = []
  const defaultTalk = createBoardMembershipTalk({ enabled: () => true, client: fake(['none'], defaultCalls), store: () => h.store })
  say(h.store, 'dm1')
  await defaultTalk.intent(body(d, 'r-timeout-default'))
  assert.equal(defaultCalls.length, 1)
  assert.equal(defaultCalls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)

  const customCalls = []
  const customTalk = createBoardMembershipTalk({ enabled: () => true, client: fake(['none'], customCalls), store: () => h.store, timeoutMs: 2500 })
  say(h.store, 'dm1')
  await customTalk.intent(body(d, 'r-timeout-custom'))
  assert.equal(customCalls.length, 1)
  assert.equal(customCalls[0].timeoutMs, 2500)
})

test('16: Z-DM-HARDEN-B P1 #7 & P2: two-board destination rule, prompt exclusions, abort/client/duplicate-title guards, and choice/input boundaries', async () => {
  // Prompt hardening invariants
  assert.match(MEMBERSHIP_BOARD_QUESTION, /destination Board to put or move the card into \(not the source Board it is leaving and not a negated Board\)/)
  assert.match(MEMBERSHIP_BOARD_QUESTION, /For remove, choose the Board it is being taken out of only if explicitly named by title/)

  // Two boards mentioned: move ("A에서 B로 옮겨줘") and correction ("A 말고 B에 넣어줘") go directly to decision model with updated board question
  for (const message of ['이 브라우저 카드를 가을 기획 보드에서 출고 점검 보드로 옮겨줘', '가을 기획 보드 말고 출고 점검 보드에 넣어줘']) {
    const calls = []
    const r = await ask({ message, client: fake(['add', 'card_2', 'board_2'], calls) })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].questions.find(q => q.name === 'board_membership_intent_board')?.instructions, MEMBERSHIP_BOARD_QUESTION)
    assert.deepEqual([r.status, r.cardId, r.boardId, r.prevBoardId], ['add', 'egd-card-7', 'b-ship', 'b-plan'])
  }

  // Cross-talk, pure negation, non-membership undo reach model directly and return none
  for (const message of ['출고 점검 보드 프로젝트에서 테스트 돌려줘', '이 카드 보드에 넣지 마', '방금 수정한 코드 되돌려줘']) {
    const calls = []
    const r = await ask({ message, client: fake(['none'], calls) })
    assert.equal(calls.length, 1)
    const intentQ = calls[0].questions.find(q => q.name === 'board_membership_intent')
    assert.match(intentQ?.instructions || '', /running a task or command in a Board's project/)
    assert.match(intentQ?.instructions || '', /pure negations asking not to change a card's Board/)
    assert.match(intentQ?.instructions || '', /undoing something else \(such as code edits, messages, or card layout\)/)
    assert.equal(r.status, 'none')
  }

  // Pre-aborted signal, mid-flight abort, and non-function client.decide
  const ac = new AbortController(); ac.abort()
  const abortCalls = []
  assert.deepEqual(await ask({ signal: ac.signal, client: fake(['add', 'card_1', 'board_2'], abortCalls) }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)
  const midAc = new AbortController()
  const midAbort = await ask({ signal: midAc.signal, client: { decide: async () => { midAc.abort(); throw new Error('aborted') } } })
  assert.deepEqual(midAbort, { status: 'fallback', reason: 'aborted' })
  assert.deepEqual(await ask({ client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await ask({ client: { decide: 'not-a-fn' } }), { status: 'fallback', reason: 'not_configured' })

  // Duplicate board titles: add or titled remove to ambiguous title returns none (board_ambiguous); unnamed remove and unique board add still work
  const dupBoards = [
    { id: 'b-dup-1', title: '출고 점검' },
    { id: 'b-dup-2', title: '출고  점검' },
    { id: 'b-uniq', title: '가을 기획' },
  ]
  const focusInDup = { ...FOCUS, boardId: 'b-dup-1' }
  const addDup = await ask({ cards: [SELF, focusInDup], boards: dupBoards, membership: membershipNow([SELF, focusInDup]), client: fake(['add', 'card_1', 'board_1']) })
  assert.equal(addDup.status, 'none'); assert.equal(addDup.reason, 'board_ambiguous')
  const removeTitledDup = await ask({ cards: [SELF, focusInDup], boards: dupBoards, membership: membershipNow([SELF, focusInDup]), client: fake(['remove', 'card_2', 'board_1']) })
  assert.equal(removeTitledDup.status, 'none'); assert.equal(removeTitledDup.reason, 'board_ambiguous')
  const removeUnnamedDup = await ask({ message: '이 보드에서 빼줘', cards: [SELF, focusInDup], boards: dupBoards, membership: membershipNow([SELF, focusInDup]), client: fake(['remove', 'card_2', 'unnamed']) })
  assert.deepEqual([removeUnnamedDup.status, removeUnnamedDup.cardId, removeUnnamedDup.prevBoardId], ['remove', FOCUS.id, 'b-dup-1'])
  const addUnique = await ask({ cards: [SELF, focusInDup], boards: dupBoards, membership: membershipNow([SELF, focusInDup]), client: fake(['add', 'card_1', 'board_3']) })
  assert.deepEqual([addUnique.status, addUnique.boardId], ['add', 'b-uniq'])

  // Message & board-count boundaries
  assert.deepEqual(await ask({ message: '   ' }), { status: 'none', reason: 'invalid_input' })
  assert.deepEqual(await ask({ message: null }), { status: 'none', reason: 'invalid_input' })
  assert.deepEqual(await ask({ message: '가'.repeat(4001) }), { status: 'none', reason: 'invalid_input' })
  assert.equal((await ask({ message: '가'.repeat(4000), client: fake(['none']) })).status, 'none')
  const manyBoards = Array.from({ length: 45 }, (_, i) => ({ id: `b-${i + 1}`, title: `보드 ${i + 1}` }))
  const manyCalls = []
  await ask({ boards: manyBoards, client: fake(['none'], manyCalls) })
  assert.equal(manyCalls[0].questions.find(q => q.name === 'board_membership_intent_board').choices.length, 41)

  // readChoice margin/tie/refusal/missing & custom thresholds
  const customAnswer = answer => ({ decide: async () => ({ answers: { board_membership_intent: answer, board_membership_intent_card: choice('card_1'), board_membership_intent_board: choice('board_2') } }) })
  const narrow = { type: 'choice', choice: 'add', confidence: 0.80, probabilities: [{ value: 'add', probability: 0.80 }, { value: 'none', probability: 0.70 }] }
  const tie = { type: 'choice', choice: 'add', confidence: 0.50, probabilities: [{ value: 'add', probability: 0.50 }, { value: 'none', probability: 0.50 }] }
  assert.equal((await ask({ client: customAnswer(narrow) })).status, 'uncertain')
  assert.equal((await ask({ client: customAnswer(tie) })).status, 'uncertain')
  assert.equal((await ask({ client: customAnswer({ type: 'refusal' }) })).status, 'uncertain')
  assert.equal((await ask({ client: { decide: async () => ({ answers: {} }) } })).status, 'uncertain')
  assert.equal((await ask({ client: customAnswer(narrow), thresholds: { choice: 0.75, margin: 0.05 } })).status, 'add')
})
